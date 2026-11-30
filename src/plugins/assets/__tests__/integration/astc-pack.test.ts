import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";
import { blockBytes, readKtx2 } from "../../ktx2";
import type { AstcEncoder } from "../../scan/pack/astc";
import type { Pixels } from "../../scan/pack/encode";
import { checkAstcOutputs, checkPacked, type PackResult, packAssets } from "../../scan/pack/pack";
import { scanAssets } from "../../scan/scan";
import type { Manifest, ManifestBundle, ManifestFile } from "../../types";
import { makeTree, removeTree } from "../unit/scan-fixtures";

// ---------------------------------------------------------------------------
// Change 2026-11-29-astc-large-art, the pack of marked pictures with a fake ASTC encoder: a marked picture is loose,
// gets its WebP and a KTX2 of premultiplied levels of the right sizes, named in the manifest, cached, kept on a second
// pack; a failing encode names its key and level; `astc: false` writes WebP only; no marked picture, no lookup.
// ---------------------------------------------------------------------------

const folders: string[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(folders.splice(0).map(folder => removeTree(folder)));
});

/** What a fake encoder saw and how it answers. */
type Fake = AstcEncoder & { seen: Pixels[]; concurrent: { now: number; max: number } };

/**
 * Builds an encoder that answers zero blocks of the right length and records every level, and how many encodes ran
 * at once.
 *
 * @param version - Its version, part of the cache key.
 * @param fail - Throws for a level whose width is this.
 * @returns The fake.
 */
function fakeEncoder(version = "fake 1", fail?: number): Fake {
  const seen: Pixels[] = [];
  const concurrent = { now: 0, max: 0 };

  return {
    version,
    seen,
    concurrent,
    encode: async level => {
      concurrent.now += 1;
      concurrent.max = Math.max(concurrent.max, concurrent.now);
      seen.push(level);
      await new Promise(resolve => setTimeout(resolve, 1));
      concurrent.now -= 1;

      if (level.width === fail) throw new Error("the fake refuses this level");

      return new Uint8Array(blockBytes(level.width, level.height));
    }
  };
}

/**
 * Draws a PNG whose every pixel comes from a function of its place.
 *
 * @param width - Width in pixels.
 * @param height - Height in pixels.
 * @param pixel - RGBA of a place.
 * @returns The PNG bytes.
 */
async function drawn(
  width: number,
  height: number,
  pixel: (x: number, y: number) => readonly number[]
): Promise<Uint8Array> {
  const data = new Uint8Array(width * height * 4);

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) data.set(pixel(x, y), (y * width + x) * 4);
  }

  return new Uint8Array(
    await sharp(data, { raw: { width, height, channels: 4 } })
      .png()
      .toBuffer()
  );
}

/** A gradient whose columns and rows all differ. */
function gradient(width: number, height: number): Promise<Uint8Array> {
  return drawn(width, height, (x, y) => [x % 256, y % 256, (x + y) % 256, 255]);
}

/** A temp folder the run deletes. */
async function temp(): Promise<string> {
  const folder = await mkdtemp(path.join(tmpdir(), "moku-astc-pack-"));

  folders.push(folder);

  return folder;
}

/**
 * Writes a game whose feature `ui` declares the bundle map given.
 *
 * @param map - The source of the bundle map, or none.
 * @param files - The files under `features/ui/assets/`.
 * @returns The root.
 */
async function game(map: string | undefined, files: Record<string, Uint8Array>): Promise<string> {
  const tree: Record<string, Uint8Array | string> = {};

  if (map !== undefined)
    tree["features/ui/assets.ts"] = `export const a = { kind: "bundles", map: ${map} };\n`;
  for (const [file, bytes] of Object.entries(files)) tree[`features/ui/assets/${file}`] = bytes;

  const root = await makeTree(tree);

  folders.push(root);

  return root;
}

/** Scans a tree without writing. */
async function scanOf(root: string): Promise<Manifest> {
  const scratch = await temp();

  const { manifest } = await scanAssets({
    root,
    manifest: path.join(scratch, "manifest.json"),
    keys: path.join(scratch, "assets.ts"),
    write: false
  });

  return manifest;
}

/** One pack and where it went. */
type Packed = PackResult & { out: string; source: Manifest };

/**
 * Packs the scan of a tree.
 *
 * @param root - The game.
 * @param options - What the pack is given besides the scan.
 * @param options.astcEncoder - The ASTC encoder, absent for astcenc from PATH.
 * @param options.astc - False for --no-astc.
 * @param options.cache - The cache folder, `false` (the default) for none.
 * @param options.density - Canvas px a unit.
 * @param options.out - A folder to pack into again; a new one by default.
 * @returns The result and its folder.
 */
async function packOf(
  root: string,
  options: {
    astcEncoder?: AstcEncoder;
    astc?: boolean;
    cache?: string | false;
    density?: number;
    out?: string;
  } = {}
): Promise<Packed> {
  const source = await scanOf(root);
  const out = options.out ?? (await temp());
  const result = await packAssets({
    root,
    manifest: source,
    out,
    manifestFile: path.join(out, "manifest.json"),
    cache: options.cache ?? false,
    density: options.density,
    astcEncoder: options.astcEncoder,
    astc: options.astc
  });

  return { ...result, out, source };
}

/** The bundle `ui` of a manifest. */
function uiOf(manifest: Manifest): ManifestBundle {
  const bundle = manifest.bundles.ui;

  if (bundle === undefined) throw new Error('no bundle "ui"');

  return bundle;
}

/** One file of the bundle `ui`. */
function fileOf(manifest: Manifest, key: string): ManifestFile {
  const file = uiOf(manifest).files.find(entry => entry.key === key);

  if (file === undefined) throw new Error(`no file "${key}"`);

  return file;
}

/** The `astc` object of a packed file, or a failure. */
function astcOf(
  manifest: Manifest,
  key: string
): { path: string; mb: number; width: number; height: number } {
  const astc = fileOf(manifest, key).astc;

  if (typeof astc !== "object") throw new Error(`"${key}" has no KTX2`);

  return astc;
}

/** Every file under the pack folder, by POSIX path. */
async function filesUnder(folder: string): Promise<string[]> {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true });

  return entries
    .filter(entry => entry.isFile())
    .map(entry =>
      path.relative(folder, path.join(entry.parentPath, entry.name)).split(path.sep).join("/")
    )
    .toSorted();
}

/** Reads one pixel of decoded pixels. */
function pixelAt(pixels: Pixels, x: number, y: number): number[] {
  const at = (y * pixels.width + x) * 4;

  return [...pixels.data.subarray(at, at + 4)];
}

describe("the pack of marked pictures", () => {
  // Bug caught: a marked picture of atlas size lands on the `main` page, where no KTX2 can be cut from (T3); or the
  // KTX2 is not written, not named per P2, not in the manifest with its block MB and content size, or counted wrong
  // (T14).
  it("writes a WebP and a KTX2 per marked picture, named in the manifest and counted", async () => {
    const encoder = fakeEncoder();
    const root = await game(
      '{ ui: { tier: "core", astc: ["art/**"], mipmaps: ["art/hall.png"] } }',
      {
        "art/card.png": await gradient(300, 300),
        "art/hall.png": await gradient(64, 32),
        "icon.png": await gradient(300, 300),
        "badge.png": await gradient(40, 40),
        "wide.png": await gradient(1100, 20)
      }
    );
    const packed = await packOf(root, { astcEncoder: encoder });
    const card = fileOf(packed.manifest, "ui.art.card");
    const hall = astcOf(packed.manifest, "ui.art.hall");
    const outputs = await filesUnder(packed.out);

    // T3: the marked 300×300 picture is loose; the unmarked one of the same size is on the page.
    expect(card.atlas).toBeUndefined();
    expect(fileOf(packed.manifest, "ui.icon").atlas?.page).toBe("ui/main-0");
    // P2: a .webp and a .ktx2, each named by the hash of its own bytes.
    expect(card.path).toMatch(/^ui\/ui\.art\.card-[\da-f]{10}\.webp$/);
    expect(astcOf(packed.manifest, "ui.art.card").path).toMatch(
      /^ui\/ui\.art\.card-[\da-f]{10}\.ktx2$/
    );
    expect(outputs).toEqual(
      expect.arrayContaining([card.path, astcOf(packed.manifest, "ui.art.card").path, hall.path])
    );
    // M: the block MB of every level and the content size; the file mb stays RGBA.
    expect(astcOf(packed.manifest, "ui.art.card")).toMatchObject({
      mb: 0.086,
      width: 300,
      height: 300
    });
    expect(card.mb).toBe(0.343);
    expect(fileOf(packed.manifest, "ui.icon")).not.toHaveProperty("astc");
    expect(fileOf(packed.manifest, "ui.badge")).not.toHaveProperty("astc");
    // An unmarked loose picture of the same pack gets its WebP only.
    expect(fileOf(packed.manifest, "ui.wide").path).toMatch(/\.webp$/);
    expect(fileOf(packed.manifest, "ui.wide")).not.toHaveProperty("astc");
    // P11: two pictures, the bytes of both files.
    const sizes = await Promise.all(
      [astcOf(packed.manifest, "ui.art.card").path, hall.path].map(async file => {
        const bytes = await readFile(path.join(packed.out, file));

        return bytes.length;
      })
    );
    const ktx2Bytes = sizes.reduce((sum, size) => sum + size, 0);

    expect(packed.astc).toEqual({
      pictures: 2,
      ktx2Mb: Math.round((ktx2Bytes / 1_048_576) * 1000) / 1000
    });
    // P4b: one encode at a time across the bundle's Promise.all.
    expect(encoder.concurrent.max).toBe(1);
  });

  // Bug caught: the second pack prunes the .ktx2 because the keep list reads only `path`, so the device fetches a 404.
  it("keeps the KTX2 on a second pack into the same folder", async () => {
    const root = await game('{ ui: { tier: "core", astc: true } }', {
      "card.png": await gradient(40, 40)
    });
    const first = await packOf(root, { astcEncoder: fakeEncoder() });
    const ktx2 = astcOf(first.manifest, "ui.card").path;

    await packOf(root, { astcEncoder: fakeEncoder(), out: first.out });

    expect(existsSync(path.join(first.out, ...ktx2.split("/")))).toBe(true);
  });

  // Bug caught: the chain stops early, a level is sized from the unpadded picture (Pixi uploads the padded chain), or
  // a level holds other bytes than its blocks (T4).
  it("writes a 703×701 picture with mips as 704×704 and the chain down to 1×1", async () => {
    const encoder = fakeEncoder();
    const root = await game('{ ui: { tier: "core", astc: true, mipmaps: true } }', {
      "card.png": await gradient(703, 701)
    });
    const packed = await packOf(root, { astcEncoder: encoder });
    const file = readKtx2(
      new Uint8Array(await readFile(path.join(packed.out, astcOf(packed.manifest, "ui.card").path)))
    );
    const sides = [704, 352, 176, 88, 44, 22, 11, 5, 2, 1];

    expect(encoder.seen.map(level => [level.width, level.height])).toEqual(
      sides.map(side => [side, side])
    );
    expect([file.width, file.height]).toEqual([704, 704]);
    expect(file.levels.map(level => level.length)).toEqual(
      sides.map(side => blockBytes(side, side))
    );
    expect(astcOf(packed.manifest, "ui.card")).toMatchObject({ width: 703, height: 701 });
  });

  // Bug caught: the padding is left transparent black, so a linear sampler at the content edge bleeds it in (T6).
  it("pads level 0 by repeating the last column and row", async () => {
    const encoder = fakeEncoder();
    const root = await game('{ ui: { tier: "core", astc: true } }', {
      "card.png": await gradient(703, 701)
    });

    await packOf(root, { astcEncoder: encoder });

    const level = encoder.seen[0];

    if (level === undefined) throw new Error("no level");

    for (const y of [0, 350, 700, 703])
      expect(pixelAt(level, 703, y)).toEqual(pixelAt(level, 702, y));
    expect(pixelAt(level, 10, 703)).toEqual(pixelAt(level, 10, 700));
  });

  // Bug caught: the levels are premultiplied before sharp resizes them; sharp premultiplies again around the resize
  // and the 1×1 level comes out (255, 0, 0, 128), a bright red fringe on every soft edge (T5).
  it("premultiplies after the resize: half red, half clear gives (128, 0, 0, 128) at 1×1", async () => {
    const encoder = fakeEncoder();
    const half = await drawn(4, 4, x => (x < 2 ? [255, 0, 0, 255] : [0, 0, 0, 0]));
    const root = await game('{ ui: { tier: "core", astc: true, mipmaps: true } }', {
      "half.png": half
    });

    await packOf(root, { astcEncoder: encoder });

    const [red, green, blue, alpha] = pixelAt(
      encoder.seen[2] ?? { width: 0, height: 0, data: new Uint8Array() },
      0,
      0
    );

    expect(encoder.seen[2]).toMatchObject({ width: 1, height: 1 });
    expect(Math.abs((red ?? 0) - 128)).toBeLessThanOrEqual(3);
    expect([green, blue]).toEqual([0, 0]);
    expect(Math.abs((alpha ?? 0) - 128)).toBeLessThanOrEqual(3);
  });

  // Bug caught: level 0 reaches the encoder straight, so the GPU, which blends premultiplied, draws it too bright.
  it("hands level 0 over premultiplied: (200, 100, 50, 128) arrives as (100, 50, 25, 128)", async () => {
    const encoder = fakeEncoder();
    const root = await game('{ ui: { tier: "core", astc: true } }', {
      "glass.png": await drawn(4, 4, () => [200, 100, 50, 128])
    });

    await packOf(root, { astcEncoder: encoder });

    expect(
      pixelAt(encoder.seen[0] ?? { width: 0, height: 0, data: new Uint8Array() }, 0, 0)
    ).toEqual([100, 50, 25, 128]);
  });

  // Bug caught: a failing encode is swallowed and the picture ships without its KTX2, or the pack writes half its
  // folder before it fails (T5b).
  it("fails with the key and the level of a failing encode and writes nothing", async () => {
    const root = await game('{ ui: { tier: "core", astc: true, mipmaps: true } }', {
      "card.png": await gradient(16, 16)
    });
    const out = path.join(await temp(), "out");

    await expect(
      packAssets({
        root,
        manifest: await scanOf(root),
        out,
        manifestFile: path.join(out, "manifest.json"),
        cache: false,
        astcEncoder: fakeEncoder("fake 1", 4)
      })
    ).rejects.toThrow(
      '  astcenc failed on "ui.card" level 2: the fake refuses this level. Check the picture opens, or leave it out of "astc".\n'
    );
    expect(existsSync(out)).toBe(false);
  });

  // Bug caught: the KTX2 of a shrunk picture is made from the source pixels (four times the memory it should save) or
  // its content size is the source size, so the frame stretches the padding in (T5c).
  it("makes a shrunk marked picture's KTX2 from its shrunk pixels, keyed by its scale", async () => {
    const encoder = fakeEncoder();
    const root = await game('{ ui: { tier: "core", astc: true, drawn: { "bg.png": 200 } } }', {
      "bg.png": await gradient(1600, 1200)
    });
    const cache = await temp();
    const packed = await packOf(root, { astcEncoder: encoder, density: 3, cache });

    expect(astcOf(packed.manifest, "ui.bg")).toMatchObject({ width: 600, height: 450 });
    expect(fileOf(packed.manifest, "ui.bg")).toMatchObject({ width: 1600, height: 1200 });
    expect(encoder.seen.map(level => [level.width, level.height])).toEqual([[600, 452]]);

    // Another density is another scale: the entry of the first is not taken.
    await packOf(root, { astcEncoder: encoder, density: 2, cache });

    expect(encoder.seen).toHaveLength(2);
  });

  // Bug caught: the cache re-encodes every pack (an hour of astcenc on the game), or replays an entry for another
  // encoder version or with its .ktx2 gone (T9).
  it("replays a cached KTX2, and encodes again for another version or a lost .ktx2", async () => {
    const root = await game('{ ui: { tier: "core", astc: true } }', {
      "card.png": await gradient(40, 40)
    });
    const cache = await temp();
    const first = fakeEncoder();

    await packOf(root, { astcEncoder: first, cache });

    const again = fakeEncoder();

    await packOf(root, { astcEncoder: again, cache });

    expect(first.seen).toHaveLength(1);
    expect(again.seen).toHaveLength(0);

    const other = fakeEncoder("fake 2");

    await packOf(root, { astcEncoder: other, cache });

    expect(other.seen).toHaveLength(1);

    for (const name of await readdir(cache)) {
      if (name.endsWith(".ktx2")) await rm(path.join(cache, name));
    }

    const lost = fakeEncoder();

    await packOf(root, { astcEncoder: lost, cache });

    expect(lost.seen).toHaveLength(1);
  });

  // Bug caught: --no-astc still looks for astcenc (a web deploy without it fails), writes a .ktx2, or leaves the scan's
  // `astc: true` in the packed manifest, which a reader of the field takes for a KTX2 (T15).
  it("packs WebP only with astc false: no lookup, no .ktx2, no astc field", async () => {
    vi.stubEnv("PATH", "");

    const encoder = fakeEncoder();
    const root = await game('{ ui: { tier: "core", astc: true } }', {
      "card.png": await gradient(300, 300),
      "page.png": await gradient(40, 40)
    });
    const packed = await packOf(root, { astc: false });
    const viaSeam = await packOf(root, { astc: false, astcEncoder: encoder });

    const written = await filesUnder(packed.out);

    expect(written.some(file => file.endsWith(".ktx2"))).toBe(false);
    expect(fileOf(packed.manifest, "ui.card")).not.toHaveProperty("astc");
    expect(fileOf(packed.manifest, "ui.card").atlas).toBeUndefined();
    expect(packed.astc).toEqual({ pictures: 0, ktx2Mb: 0 });
    expect(checkPacked(packed.source, packed.manifest, false)).toEqual([]);
    expect(encoder.seen).toHaveLength(0);
    expect(fileOf(viaSeam.manifest, "ui.card")).not.toHaveProperty("astc");
  });

  // Bug caught: a pack that needs astcenc without it writes the WebP half and ships no KTX2 in silence; or a game that
  // marks nothing needs astcenc on its CI (T8).
  it("fails before writing anything when astcenc is not on PATH, and never looks without a marked picture", async () => {
    vi.stubEnv("PATH", "/nowhere");

    const marked = await game('{ "ui": { tier: "core", astc: ["art/**"] } }', {
      "art/card.png": await gradient(8, 8)
    });
    const plain = await game(undefined, { "card.png": await gradient(8, 8) });
    const out = path.join(await temp(), "out");

    await expect(
      packAssets({
        root: marked,
        manifest: await scanOf(marked),
        out,
        manifestFile: path.join(out, "manifest.json"),
        cache: false
      })
    ).rejects.toThrow(
      '[game] assets: "astc" in bundle "ui" needs ARM astcenc.\n' +
        "  Install it from https://github.com/ARM-software/astc-encoder/releases onto PATH, or build with --no-astc."
    );
    expect(existsSync(out)).toBe(false);
    const unmarked = await packOf(plain);

    expect(unmarked.astc).toEqual({ pictures: 0, ktx2Mb: 0 });
  });
});

describe("the checks of a pack with astc (P10)", () => {
  // Bug caught: a pack that lost the KTX2 of a marked picture passes its checks, and the device falls back in silence.
  it("reports a marked file without a KTX2, an astc field after --no-astc, and a KTX2 not among the outputs", async () => {
    const root = await game('{ ui: { tier: "core", astc: true } }', {
      "card.png": await gradient(40, 40)
    });
    const packed = await packOf(root, { astcEncoder: fakeEncoder() });
    const card = fileOf(packed.manifest, "ui.card");
    const withoutKtx2: Manifest = {
      version: 2,
      bundles: {
        ui: {
          ...uiOf(packed.manifest),
          files: [{ key: card.key, path: card.path ?? "", width: 40, height: 40, mb: card.mb }]
        }
      }
    };

    expect(checkPacked(packed.source, packed.manifest)).toEqual([]);
    expect(checkPacked(packed.source, withoutKtx2, true)).toEqual([
      'the texture "ui.card" is marked for astc, but the pack has no KTX2 for it.'
    ]);
    expect(checkPacked(packed.source, packed.manifest, false)).toEqual([
      'the texture "ui.card" carries astc, but the pack ran with --no-astc.'
    ]);
    expect(checkAstcOutputs(packed.manifest, new Map())).toEqual([
      `the KTX2 "${astcOf(packed.manifest, "ui.card").path}" of "ui.card" is not among the files of the pack.`
    ]);
  });
});
