import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, describe, expect, it } from "vitest";
import { parseManifest } from "../../manifest";
import { runCli, type ScanUi } from "../../scan/cli";
import type { LooseHashes } from "../../scan/pack/copy";
import { type PackResult, packAssets } from "../../scan/pack/pack";
import { markShared, sharedId } from "../../scan/pack/shared";
import { scanAssets } from "../../scan/scan";
import type { Manifest, ManifestBundle, ManifestFile } from "../../types";
import { makeTree, removeTree, stringsTools } from "./scan-fixtures";

// ---------------------------------------------------------------------------
// Change 2026-12-06-f302-shared-twins, the pack (T1, T2): loose pictures with the same written files and load options
// get one `twin` id across bundles; any other option, a large copy, a `<b>@large` and an atlas frame get none; a pack
// without such pictures keeps its bytes and its summary.
// ---------------------------------------------------------------------------

const folders: string[] = [];

afterEach(async () => {
  await Promise.all(folders.splice(0).map(folder => removeTree(folder)));
});

/** What every picture of the unit cases wrote: the same WebP, no KTX2. */
const SAME: LooseHashes = { webp: "5e0a71bd42", ktx2: undefined };

/**
 * A loose picture of the unit cases: 64×32, with what a case changes.
 *
 * @param key - Its key.
 * @param extra - The fields a case changes.
 * @returns The packed entry.
 */
function loose(key: string, extra: Partial<ManifestFile> = {}): ManifestFile {
  return { key, path: `${key}-5e0a71bd42.webp`, width: 64, height: 32, mb: 0.008, ...extra };
}

/**
 * A bundle of the unit cases.
 *
 * @param files - Its files.
 * @returns The bundle.
 */
function bundleOf(files: ManifestFile[]): ManifestBundle {
  return { feature: "f", tier: "lazy", mb: 0, files };
}

/**
 * Reads the twin of a key in a set of bundles.
 *
 * @param bundles - The bundles.
 * @param key - The key.
 * @returns Its twin, or `undefined`.
 */
function twinOf(bundles: Record<string, ManifestBundle>, key: string): string | undefined {
  for (const bundle of Object.values(bundles)) {
    const file = bundle.files.find(entry => entry.key === key);

    if (file !== undefined) return file.twin;
  }

  throw new Error(`no file "${key}"`);
}

describe("T1: markShared", () => {
  // Bug caught: textures with other load options share one texture (a nine-slice drawn as a plain picture, a picture
  // without its mips, at another size); a sharer draws the other key's large copy; a frame of a page gets a twin.
  it("marks the same loose picture of two bundles alike, and nothing that differs in an option or is no plain loose file", () => {
    // Each pair below differs in one option only, and from the room in another, so it pairs with nothing.
    const one = bundleOf([
      loose("one.room"),
      loose("one.panel", { nine: { left: 8, top: 8, right: 8, bottom: 8 } }),
      loose("one.cup", { height: 31, mips: true }),
      loose("one.wide", { width: 128 }),
      loose("one.bow", { drawn: 42 }),
      loose("one.ktx", { height: 30 }),
      loose("one.pair", { drawn: 42, drawnLarge: 128 }),
      {
        key: "one.frame",
        width: 64,
        height: 32,
        mb: 0,
        atlas: { page: "one/main-0", x: 0, y: 0, width: 64, height: 32 }
      }
    ]);
    const two = bundleOf([
      loose("two.room"),
      loose("two.panel", { nine: { left: 9, top: 8, right: 8, bottom: 8 } }),
      loose("two.cup", { height: 31 }),
      loose("two.wide", { width: 96 }),
      loose("two.bow", { drawn: 56 }),
      loose("two.ktx", { height: 30 }),
      loose("two.pair", { drawn: 42, drawnLarge: 128 }),
      {
        key: "two.frame",
        width: 64,
        height: 32,
        mb: 0,
        atlas: { page: "two/main-0", x: 0, y: 0, width: 64, height: 32 }
      }
    ]);
    const largeOne = bundleOf([loose("one.pair#large")]);
    const largeTwo = bundleOf([loose("two.pair#large")]);
    const bundles = { one, two, "one@large": largeOne, "two@large": largeTwo };
    const hashes = new Map<ManifestFile, LooseHashes>();

    for (const bundle of Object.values(bundles)) {
      for (const file of bundle.files) hashes.set(file, SAME);
    }

    // The same WebP, but two different KTX2 files.
    hashes.set(one.files[5] as ManifestFile, { ...SAME, ktx2: "7d2c90f1ab" });
    hashes.set(two.files[5] as ManifestFile, { ...SAME, ktx2: "8e3d01a2bc" });

    const marked = markShared(bundles, hashes);
    const room = twinOf(marked.bundles, "one.room");

    expect(room).toMatch(/^[\da-f]{10}$/);
    expect(room).toBe(sharedId(loose("one.room"), SAME));
    expect(twinOf(marked.bundles, "two.room")).toBe(room);

    for (const key of ["panel", "cup", "wide", "bow", "ktx", "pair", "frame", "pair#large"]) {
      expect(twinOf(marked.bundles, `one.${key}`), key).toBeUndefined();
      expect(twinOf(marked.bundles, `two.${key}`), key).toBeUndefined();
    }

    expect({ pictures: marked.pictures, textures: marked.textures }).toEqual({
      pictures: 2,
      textures: 1
    });
  });

  // Bug caught: a lone picture gets a twin of its own, so every manifest changes; or a pack without pairs builds new
  // bundles for nothing.
  it("marks nothing and gives the bundles back as they were without a pair", () => {
    const bundles = {
      one: bundleOf([loose("one.room")]),
      two: bundleOf([loose("two.cup", { mips: true })])
    };
    const hashes = new Map<ManifestFile, LooseHashes>(
      Object.values(bundles).flatMap(bundle => bundle.files.map(file => [file, SAME] as const))
    );
    const marked = markShared(bundles, hashes);

    expect(marked).toEqual({ bundles, pictures: 0, textures: 0 });
    expect(marked.bundles).toBe(bundles);
  });

  // Bug caught: the id ignores a field it is built from, so two pictures that load differently share.
  it("builds the id from the written hashes, the source size, drawn, mips and nine", () => {
    const base = sharedId(loose("x"), SAME);

    expect(sharedId(loose("y"), SAME)).toBe(base);
    expect(
      new Set([
        base,
        sharedId(loose("x"), { webp: "5e0a71bd43", ktx2: undefined }),
        sharedId(loose("x"), { ...SAME, ktx2: "7d2c90f1ab" }),
        sharedId(loose("x", { height: 33 }), SAME),
        sharedId(loose("x", { drawn: 42 }), SAME),
        sharedId(loose("x", { mips: true }), SAME),
        sharedId(loose("x", { nine: { left: 1, top: 2, right: 3, bottom: 4 } }), SAME),
        sharedId(loose("x", { nine: { left: 4, top: 3, right: 2, bottom: 1 } }), SAME)
      ]).size
    ).toBe(8);
  });
});

/**
 * An opaque picture whose colours differ pixel by pixel, from a seed, as a PNG.
 *
 * @param width - Its width.
 * @param height - Its height.
 * @param seed - What makes two pictures differ.
 * @returns The PNG bytes.
 */
async function png(width: number, height: number, seed: number): Promise<Uint8Array> {
  const data = new Uint8Array(width * height * 4);

  for (let at = 0; at < width * height; at += 1) {
    data.set(
      [(at * 7 + seed) % 256, (at * 13 + seed * 3) % 256, (at + seed * 5) % 256, 255],
      at * 4
    );
  }

  return new Uint8Array(
    await sharp(data, { raw: { width, height, channels: 4 } })
      .png()
      .toBuffer()
  );
}

/**
 * Makes a temp folder that the test run deletes.
 *
 * @returns Its path.
 */
async function temp(): Promise<string> {
  const folder = await mkdtemp(path.join(tmpdir(), "moku-pack-shared-"));

  folders.push(folder);

  return folder;
}

/**
 * Writes a tree, scans it without writing and packs it.
 *
 * @param files - The tree.
 * @param density - Canvas px a unit, or none.
 * @returns The pack result and the text of the manifest it wrote.
 */
async function packTree(
  files: Record<string, Uint8Array | string>,
  density?: number
): Promise<PackResult & { text: string }> {
  const root = await makeTree(files);
  const scratch = await temp();

  folders.push(root);

  const { manifest } = await scanAssets({
    root,
    manifest: path.join(scratch, "manifest.json"),
    keys: path.join(scratch, "assets.ts"),
    write: false
  });
  const out = path.join(scratch, "out");
  const result = await packAssets({
    root,
    manifest,
    out,
    manifestFile: path.join(out, "manifest.json"),
    cache: false,
    density
  });

  return { ...result, text: await readFile(path.join(out, "manifest.json"), "utf8") };
}

/**
 * Reads the twin of a key of a written manifest, as the runtime reads it.
 *
 * @param manifest - The parsed manifest.
 * @param bundle - The bundle.
 * @param key - The key.
 * @returns Its twin, or `undefined`.
 */
function parsedTwin(manifest: Manifest, bundle: string, key: string): string | undefined {
  const file = manifest.bundles[bundle]?.files.find(entry => entry.key === key);

  if (file === undefined) throw new Error(`no file "${key}" in "${bundle}"`);

  return file.twin;
}

/**
 * The bundle map of a feature whose items are drawn 42 units small and 128 large.
 *
 * @param feature - The feature, which names its bundle.
 * @returns The source of its `assets.ts`.
 */
function pairedItems(feature: string): string {
  return `export const a = { kind: "bundles", map: { ${feature}: { tier: "core", drawn: { "items/*.png": [42, 128] } } } };\n`;
}

/**
 * Packs a tree through the command and keeps what it printed.
 *
 * @param files - The tree.
 * @returns The lines, each prefixed with its level.
 */
async function packLines(files: Record<string, Uint8Array>): Promise<string[]> {
  const root = await makeTree(files);
  const out = path.join(await temp(), "assets");
  const lines: string[] = [];
  const ui: ScanUi = {
    info: line => lines.push(`info ${line}`),
    warn: line => lines.push(`warn ${line}`),
    error: line => lines.push(`error ${line}`)
  };

  folders.push(root);

  expect(await runCli(["--root", root, "--pack", out, "--no-cache"], stringsTools(), ui)).toBe(0);

  return lines;
}

describe("T1: packAssets, the same loose picture in two bundles", () => {
  // Bug caught: the pass runs before every bundle is packed, writes no field, or one the runtime parser drops; or the
  // two frames of one page with the same pixels get a twin.
  it("writes the same twin on both, which the runtime reads back, and none on two frames of a page", async () => {
    const sky = await png(1100, 8, 5);
    const same = await png(60, 40, 1);
    const { text, shared } = await packTree({
      "features/ui/assets/sky.png": sky,
      "features/ui/assets/a.png": same,
      "features/ui/assets/b.png": same,
      "features/shop/assets/sky.png": sky
    });
    const parsed = parseManifest(JSON.parse(text));
    const twin = parsedTwin(parsed, "ui", "ui.sky");

    expect(twin).toMatch(/^[\da-f]{10}$/);
    expect(parsedTwin(parsed, "shop", "shop.sky")).toBe(twin);
    expect(parsedTwin(parsed, "ui", "ui.a")).toBeUndefined();
    expect(parsedTwin(parsed, "ui", "ui.b")).toBeUndefined();
    expect(shared).toEqual({ pictures: 2, textures: 1 });
  });

  // Bug caught: the small copy of a picture with two sizes shares, and its sharer draws the other bundle's large copy;
  // or the large copies of a `<b>@large` share across bundles.
  it("writes no twin on a picture with drawnLarge or on its large copy", async () => {
    const bow = await png(192, 192, 3);
    const { manifest, shared } = await packTree(
      {
        "features/ui/assets.ts": pairedItems("ui"),
        "features/ui/assets/items/bow.png": bow,
        "features/shop/assets.ts": pairedItems("shop"),
        "features/shop/assets/items/bow.png": bow
      },
      3
    );

    expect(manifest.bundles.ui?.files[0]).toMatchObject({ key: "ui.items.bow", drawnLarge: 128 });
    expect(manifest.bundles["ui@large"]?.files[0]?.path).toBeDefined();
    expect(manifest.bundles["shop@large"]?.files[0]?.path).toBeDefined();

    for (const bundle of Object.values(manifest.bundles)) {
      for (const file of bundle.files) expect(file.twin, file.key).toBeUndefined();
    }

    expect(shared).toEqual({ pictures: 0, textures: 0 });
  });
});

describe("T2: a pack without shared pictures", () => {
  // Bug caught: the field, or an empty one, leaks into every manifest, so every packed game changes its bytes.
  it("writes no twin into the manifest", async () => {
    const { text, shared } = await packTree({
      "features/ui/assets/sky.png": await png(1100, 8, 5),
      "features/shop/assets/sky.png": await png(1100, 8, 6)
    });

    expect(text).not.toContain('"twin"');
    expect(shared).toEqual({ pictures: 0, textures: 0 });
  });

  // Bug caught: the summary line is printed for every pack, or never.
  it("prints the share line only when the pack marked pictures", async () => {
    const sky = await png(1100, 8, 5);
    const marked = await packLines({
      "features/ui/assets/sky.png": sky,
      "features/shop/assets/sky.png": sky
    });
    const unmarked = await packLines({
      "features/ui/assets/sky.png": sky,
      "features/shop/assets/sky.png": await png(1100, 8, 6)
    });

    expect(marked).toContain("info 2 loose pictures share 1 texture (twin)");
    expect(unmarked.filter(line => line.includes("(twin)"))).toEqual([]);
  });
});
