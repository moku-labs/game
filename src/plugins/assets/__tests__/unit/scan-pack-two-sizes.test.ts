import { existsSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, describe, expect, it } from "vitest";
import { runCli, type ScanUi } from "../../scan/cli";
import { textureMb } from "../../scan/image-size";
import { checkPacked, type PackResult, packAssets } from "../../scan/pack/pack";
import { scanAssets } from "../../scan/scan";
import type { Manifest, ManifestBundle, ManifestFile } from "../../types";
import { createMockAssets } from "./mock-assets";
import { makeTree, removeTree, stringsTools } from "./scan-fixtures";

// ---------------------------------------------------------------------------
// Change 2026-11-30-two-sizes, the pack (R3, T5, T5b, T6): a picture with two drawn sizes packs its small copy where
// it lives today, keeping `drawnLarge`, and its large copy under `<k>#large` into `<b>@large`, on its own pages; a
// pack that shrinks nothing writes no large copy and an empty `<b>@large`.
// ---------------------------------------------------------------------------

const folders: string[] = [];

/** A colour of a drawn test image. */
type Colour = { r: number; g: number; b: number };

const BLUE: Colour = { r: 20, g: 40, b: 230 };
const GREY: Colour = { r: 120, g: 120, b: 120 };
const RED: Colour = { r: 220, g: 30, b: 30 };

/** The bundle map of the items: every item drawn 42 units on the board and 128 in its window. */
const ITEMS =
  'export const a = { kind: "bundles", map: { ui: { tier: "core", drawn: { "items/*.png": [42, 128] } } } };\n';

/**
 * Draws an opaque PNG of one colour.
 *
 * @param side - Width and height in pixels.
 * @param colour - Its colour.
 * @returns The PNG bytes.
 */
async function png(side: number, colour: Colour): Promise<Uint8Array> {
  const image = sharp({
    create: { width: side, height: side, channels: 4, background: { ...colour, alpha: 1 } }
  });

  return new Uint8Array(await image.png().toBuffer());
}

/**
 * Makes a temp folder that the test run deletes.
 *
 * @returns Its path.
 */
async function temp(): Promise<string> {
  const folder = await mkdtemp(path.join(tmpdir(), "moku-pack-pairs-"));

  folders.push(folder);

  return folder;
}

/** What one pack of a tree gave, with its folders and the scan it packed. */
type Packed = PackResult & { out: string; source: Manifest };

/**
 * Writes a tree, scans it without writing and packs it at a density.
 *
 * @param files - The tree.
 * @param density - Canvas px a unit, or none.
 * @returns The pack result, its folder and the scan.
 */
async function packTree(
  files: Record<string, Uint8Array | string>,
  density: number | undefined
): Promise<Packed> {
  const root = await makeTree(files);
  const scratch = await temp();

  folders.push(root);

  const { manifest: source } = await scanAssets({
    root,
    manifest: path.join(scratch, "manifest.json"),
    keys: path.join(scratch, "assets.ts"),
    write: false
  });
  const out = path.join(scratch, "out");
  const result = await packAssets({
    root,
    manifest: source,
    out,
    manifestFile: path.join(out, "manifest.json"),
    cache: false,
    density
  });

  return { ...result, out, source };
}

/**
 * Reads one bundle of a manifest.
 *
 * @param manifest - The manifest.
 * @param name - The bundle.
 * @returns The bundle; a failure that names it when it is missing.
 */
function bundleOf(manifest: Manifest, name: string): ManifestBundle {
  const bundle = manifest.bundles[name];

  if (bundle === undefined) throw new Error(`no bundle "${name}"`);

  return bundle;
}

/**
 * Reads the entry of a key in a bundle.
 *
 * @param manifest - The manifest.
 * @param name - The bundle.
 * @param key - The key.
 * @returns The entry; a failure that names the key when it is missing.
 */
function entryOf(manifest: Manifest, name: string, key: string): ManifestFile {
  const file = bundleOf(manifest, name).files.find(entry => entry.key === key);

  if (file === undefined) throw new Error(`no file "${key}" in "${name}"`);

  return file;
}

/**
 * Rounds megabytes to the three decimals of the manifest.
 *
 * @param megabytes - The sum.
 * @returns The rounded value.
 */
function round(megabytes: number): number {
  return Math.round(megabytes * 1000) / 1000;
}

afterEach(async () => {
  await Promise.all(folders.splice(0).map(folder => removeTree(folder)));
});

describe("T5: the pack of two 192-px items drawn [42, 128] at density 3 (R3)", () => {
  it("packs the small copies at 126 px in ui and the large copies at the source size in ui@large", async () => {
    // Bug caught: the large copy is shrunk to the small size, written into ui, loses its source size, or the small
    // entry drops drawnLarge, so stage 2 cannot tell the picture has a large copy.
    const result = await packTree(
      {
        "features/ui/assets.ts": ITEMS,
        "features/ui/assets/items/bow.png": await png(192, BLUE),
        "features/ui/assets/items/cup.png": await png(192, RED)
      },
      3
    );

    for (const key of ["ui.items.bow", "ui.items.cup"]) {
      expect(entryOf(result.manifest, "ui", key)).toMatchObject({
        width: 192,
        height: 192,
        drawn: 42,
        drawnLarge: 128,
        atlas: { page: "ui/main-0", width: 126, height: 126, sourceWidth: 192, sourceHeight: 192 }
      });

      const large = entryOf(result.manifest, "ui@large", `${key}#large`);

      expect(large).toMatchObject({
        width: 192,
        height: 192,
        drawn: 128,
        atlas: { page: "ui@large/main-0", width: 192, height: 192 }
      });
      expect(large).not.toHaveProperty("drawnLarge");
      expect(large.atlas).not.toHaveProperty("sourceWidth");
    }

    expect(bundleOf(result.manifest, "ui").files).toHaveLength(2);
    // `ui` stays on the budget, so its large copies do too.
    expect(bundleOf(result.manifest, "ui@large")).toMatchObject({ tier: "lazy" });
    expect(bundleOf(result.manifest, "ui@large")).not.toHaveProperty("release");
  });

  it("counts the large copies apart: large 2 and their MB, shrunk 2, and no note of the same file", async () => {
    // Bug caught: the large pass counts as shrunk, or names every pair as one file kept under two keys.
    const result = await packTree(
      {
        "features/ui/assets.ts": ITEMS,
        "features/ui/assets/items/bow.png": await png(192, BLUE),
        "features/ui/assets/items/cup.png": await png(192, RED)
      },
      3
    );

    expect(result.large).toBe(2);
    expect(result.largeMb).toBe(round(2 * textureMb(192, 192)));
    expect(result.shrunk).toBe(2);
    expect(result.savedMb).toBe(round(2 * (textureMb(192, 192) - textureMb(126, 126))));
    expect(result.notes).toEqual([]);
  });

  it("writes one pair item's large copy loose as ui@large/<k>~large-<hash>.webp, and it loads", async () => {
    // Bug caught: the "#" of the key stays in the file name, and the browser fetches the URL cut at the fragment.
    const result = await packTree(
      {
        "features/ui/assets.ts": ITEMS,
        "features/ui/assets/items/bow.png": await png(192, BLUE),
        "features/ui/assets/bg.png": await png(32, GREY)
      },
      3
    );
    const large = entryOf(result.manifest, "ui@large", "ui.items.bow#large");
    const file = large.path ?? "";
    const written = await sharp(path.join(result.out, ...file.split("/"))).metadata();
    const mock = createMockAssets({ manifest: result.manifest });

    expect(file).toMatch(/^ui@large\/ui\.items\.bow~large-[0-9a-f]{10}\.webp$/);
    expect({ width: written.width, height: written.height }).toEqual({ width: 192, height: 192 });

    await mock.start();
    await mock.api.load("ui@large");

    expect(mock.io.fetched.some(url => url.endsWith(file))).toBe(true);
    expect(mock.api.texture("ui.items.bow#large")).toBeDefined();
  });
});

describe("T5b: the pack of two 512-px pictures drawn [42, 128] at density 3 (R3)", () => {
  it("shrinks each large copy to 384 px that still answers 512, and checkPacked accepts it", async () => {
    // Bug caught: the large copy is written at the source size although 128 units need only 384 px, or its frame
    // forgets the source size it holds and the swap changes the view's bounds.
    const result = await packTree(
      {
        "features/ui/assets.ts": ITEMS,
        "features/ui/assets/items/bow.png": await png(512, BLUE),
        "features/ui/assets/items/cup.png": await png(512, RED)
      },
      3
    );

    for (const key of ["ui.items.bow#large", "ui.items.cup#large"]) {
      expect(entryOf(result.manifest, "ui@large", key)).toMatchObject({
        width: 512,
        height: 512,
        drawn: 128,
        atlas: { width: 384, height: 384, sourceWidth: 512, sourceHeight: 512 }
      });
    }

    expect(checkPacked(result.source, result.manifest)).toEqual([]);
    expect(result.largeMb).toBe(round(2 * textureMb(384, 384)));
  });
});

describe("T6: a pack without a density (R3)", () => {
  it("writes no large copy and no drawnLarge, and ui@large with no files and mb 0", async () => {
    // Bug caught: a large copy of the full source is written although nothing shrank, or ui@large is left out and a
    // release build throws on the first scene that names it.
    const result = await packTree(
      {
        "features/ui/assets.ts": ITEMS,
        "features/ui/assets/items/bow.png": await png(192, BLUE),
        "features/ui/assets/items/cup.png": await png(192, RED)
      },
      undefined
    );

    expect(bundleOf(result.manifest, "ui@large")).toEqual({
      feature: "ui",
      tier: "lazy",
      mb: 0,
      files: []
    });
    expect(entryOf(result.manifest, "ui", "ui.items.bow")).not.toHaveProperty("drawnLarge");
    expect(result.large).toBe(0);
    expect(result.largeMb).toBe(0);
    expect(existsSync(path.join(result.out, "ui@large"))).toBe(false);
  });
});

/**
 * Packs a tree through the command line and keeps its lines.
 *
 * @param density - The `--density` flag, or none.
 * @returns The lines the run printed.
 */
async function cliLines(density: string | undefined): Promise<string[]> {
  const root = await makeTree({
    "features/ui/assets.ts": ITEMS,
    "features/ui/assets/items/bow.png": await png(192, BLUE),
    "features/ui/assets/items/cup.png": await png(192, RED)
  });
  const scratch = await temp();
  const lines: string[] = [];
  const ui: ScanUi = {
    info: message => lines.push(message),
    warn: message => lines.push(message),
    error: message => lines.push(message)
  };
  const flags = density === undefined ? [] : ["--density", density];

  folders.push(root);

  const argv = [
    "--root",
    root,
    "--keys",
    path.join(scratch, "assets.ts"),
    "--pack",
    path.join(scratch, "out")
  ];

  expect(await runCli([...argv, ...flags, "--no-cache"], stringsTools(), ui)).toBe(0);

  return lines;
}

describe("runCli --pack of a game with two sizes (R3)", () => {
  it("ends the summary with the large copies and their MB, and leaves the part out when there is none", async () => {
    // Bug caught: the cost of the large copies is never shown, so nobody sees what @large adds to the release.
    const dense = await cliLines("3");
    const none = await cliLines(undefined);
    const mb = round(2 * textureMb(192, 192));

    expect(dense.find(line => line.startsWith("wrote "))).toMatch(
      new RegExp(String.raw`, shrunk 2 \(−[\d.]+ MB\), large copies 2 \(${mb} MB\)\. cache: off\.$`)
    );
    expect(none.find(line => line.startsWith("wrote "))).not.toContain("large copies");
  });
});
