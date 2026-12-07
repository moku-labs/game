import { createHash } from "node:crypto";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, describe, expect, it } from "vitest";
import { parseManifest } from "../../manifest";
import { runCli, type ScanUi } from "../../scan/cli";
import type { LooseHashes } from "../../scan/pack/copy";
import { type PackResult, packAssets } from "../../scan/pack/pack";
import { type MarkedShared, markShared, sharedId } from "../../scan/pack/shared";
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

/** The full SHA-256 of a written file, as `markShared` gets it (64 hex chars). */
const WEBP = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

/** What every picture of the unit cases wrote: the same WebP, no KTX2. */
const SAME: LooseHashes = { webp: WEBP, ktx2: undefined };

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

/** An atlas frame of the unit cases: the same 64×32 picture cut out of a page, no `path`. */
const FRAME: ManifestFile = {
  key: "frame",
  width: 64,
  height: 32,
  mb: 0,
  atlas: { page: "f/main-0", x: 0, y: 0, width: 64, height: 32 }
};

/** One unit case: two pictures in two bundles and what each of them wrote. */
type Pair = {
  first: ManifestFile;
  second: ManifestFile;
  names?: [string, string];
  hashes?: [LooseHashes, LooseHashes];
};

/**
 * Marks two pictures, each in a bundle of its own.
 *
 * @param pair - The pictures, their bundle names (`one`, `two` by default) and their hashes (`SAME` by default).
 * @returns What `markShared` gave back.
 */
function markPair(pair: Pair): MarkedShared {
  const [firstName, secondName] = pair.names ?? ["one", "two"];
  const [firstHashes, secondHashes] = pair.hashes ?? [SAME, SAME];
  const first = { ...pair.first, key: `${firstName}.${pair.first.key}` };
  const second = { ...pair.second, key: `${secondName}.${pair.second.key}` };
  const bundles = { [firstName]: bundleOf([first]), [secondName]: bundleOf([second]) };

  return markShared(
    bundles,
    new Map([
      [first, firstHashes],
      [second, secondHashes]
    ])
  );
}

describe("T1: markShared", () => {
  // Bug caught: two bundles with the same loose picture load it twice; or each gets an id of its own.
  it("marks the same loose picture of two bundles with one twin id", () => {
    const marked = markPair({ first: loose("room"), second: loose("room") });
    const room = twinOf(marked.bundles, "one.room");

    expect(room).toBe(sharedId(loose("room"), SAME));
    expect(twinOf(marked.bundles, "two.room")).toBe(room);
    expect({ pictures: marked.pictures, textures: marked.textures }).toEqual({
      pictures: 2,
      textures: 1
    });
  });

  // Bug caught: textures that load differently share one texture: a nine-slice drawn as a plain picture, a picture
  // without its mips, at another size, of another drawn size, with another KTX2; a sharer draws the other key's large
  // copy; a frame of a page or a copy in a `<bundle>@large` gets a twin.
  it.each<[string, Pair]>([
    [
      "another nine",
      {
        first: loose("panel", { nine: { left: 8, top: 8, right: 8, bottom: 8 } }),
        second: loose("panel", { nine: { left: 9, top: 8, right: 8, bottom: 8 } })
      }
    ],
    ["mips on one only", { first: loose("cup", { mips: true }), second: loose("cup") }],
    ["another source size", { first: loose("wide", { width: 128 }), second: loose("wide") }],
    [
      "another drawn size",
      { first: loose("bow", { drawn: 42 }), second: loose("bow", { drawn: 56 }) }
    ],
    [
      "another KTX2",
      {
        first: loose("ktx"),
        second: loose("ktx"),
        hashes: [
          { ...SAME, ktx2: "7d".repeat(32) },
          { ...SAME, ktx2: "8e".repeat(32) }
        ]
      }
    ],
    [
      "a large copy (drawnLarge)",
      {
        first: loose("pair", { drawn: 42, drawnLarge: 128 }),
        second: loose("pair", { drawn: 42, drawnLarge: 128 })
      }
    ],
    [
      "a <bundle>@large",
      { first: loose("pair#large"), second: loose("pair#large"), names: ["one@large", "two@large"] }
    ],
    ["an atlas frame", { first: FRAME, second: FRAME }]
  ])("marks nothing for %s", (_name, pair) => {
    const marked = markPair(pair);

    for (const bundle of Object.values(marked.bundles)) {
      for (const file of bundle.files) expect(file.twin, file.key).toBeUndefined();
    }

    expect(marked.pictures).toBe(0);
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

  // Bug caught: the id is built from the ten hex chars of the file names, so two different files whose names share
  // those ten chars (a birthday collision across a large pack) get one texture and one draws the other's picture.
  it("marks nothing for two files whose ten-char name hashes are equal but whose full hashes differ", () => {
    const marked = markPair({
      first: loose("room"),
      second: loose("room"),
      hashes: [
        { webp: `5e0a71bd42${"a".repeat(54)}`, ktx2: undefined },
        { webp: `5e0a71bd42${"b".repeat(54)}`, ktx2: undefined }
      ]
    });

    expect(marked.pictures).toBe(0);
    expect(twinOf(marked.bundles, "one.room")).toBeUndefined();
  });

  // Bug caught: the id is cut to the old ten chars, or built from a name hash, or not lower-case hex.
  it("writes an id of 32 lower-case hex chars", () => {
    expect(sharedId(loose("x"), SAME)).toMatch(/^[\da-f]{32}$/);
  });

  // Bug caught: the documented example of sharedId names a digest the code does not give.
  it("gives the id of its JSDoc example", () => {
    expect(
      sharedId(
        { key: "ep01.ward-room", width: 64, height: 32, mb: 0.008 },
        { webp: WEBP, ktx2: undefined }
      )
    ).toBe("c8423ffe3d60277648e074fc6511a0e5");
  });

  // Bug caught: the id ignores a field it is built from, so two pictures that load differently share.
  it("builds the id from the written hashes, the source size, drawn, mips and nine", () => {
    const base = sharedId(loose("x"), SAME);

    expect(sharedId(loose("y"), SAME)).toBe(base);
    expect(
      new Set([
        base,
        sharedId(loose("x"), { webp: `${WEBP.slice(0, -1)}e`, ktx2: undefined }),
        sharedId(loose("x"), { ...SAME, ktx2: "7d".repeat(32) }),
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
): Promise<PackResult & { text: string; out: string }> {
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

  return { ...result, out, text: await readFile(path.join(out, "manifest.json"), "utf8") };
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
  // Bug caught: the pass runs before every bundle is packed, writes no field, or one the runtime parser drops; the id
  // is built from the ten-char name hash instead of the full hash of the file; or the two frames of one page with the
  // same pixels get a twin.
  it("writes the same twin on both, which the runtime reads back, and none on two frames of a page", async () => {
    const sky = await png(1100, 8, 5);
    const same = await png(60, 40, 1);
    const { text, shared, out } = await packTree({
      "features/ui/assets/sky.png": sky,
      "features/ui/assets/a.png": same,
      "features/ui/assets/b.png": same,
      "features/shop/assets/sky.png": sky
    });
    const parsed = parseManifest(JSON.parse(text));
    const twin = parsedTwin(parsed, "ui", "ui.sky");

    const skyFile = parsed.bundles.ui?.files.find(entry => entry.key === "ui.sky");
    const written = await readFile(path.join(out, skyFile?.path ?? "missing"));

    expect(twin).toMatch(/^[\da-f]{32}$/);
    // The id comes from the full SHA-256 of the WebP on disk, not from the ten chars of its name.
    expect(twin).toBe(
      sharedId(skyFile as ManifestFile, {
        webp: createHash("sha256").update(written).digest("hex"),
        ktx2: undefined
      })
    );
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
