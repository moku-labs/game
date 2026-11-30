import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sha256 } from "../../scan/pack/cache";
import type { PagePart, Pixels } from "../../scan/pack/encode";
import { packAssets } from "../../scan/pack/pack";
import { scanAssets } from "../../scan/scan";
import { audioBytes, makeTree, removeTree, webpVp8lBytes } from "./scan-fixtures";

// ---------------------------------------------------------------------------
// T1 of change 2026-11-29-astc-large-art: a pack of a game with no `astc` writes the same files, the same cache keys
// and the same manifest as before the change. The golden was recorded on main d740b9e8, before any ASTC code. The WebP encode is replaced by a hash of its input, so the
// golden holds the packer's own decisions (groups, trims, names, keys, manifest), not the bytes of one libwebp.
// Record it again only when the pack is meant to change: delete the JSON, run this file twice.
// ---------------------------------------------------------------------------

/** The golden file beside this test. */
const GOLDEN = new URL("scan-pack-golden.json", import.meta.url);

/** What the golden holds: the sources of the fixture and everything the pack wrote from them. */
type Golden = {
  sources: Record<string, string>;
  outputs: Record<string, string>;
  cache: string[];
  manifest: string;
  result: { pages: number; loose: number; bytes: number; cacheHits: number; notes: string[] };
};

vi.mock("../../scan/pack/encode", async importOriginal => {
  const original = await importOriginal<typeof import("../../scan/pack/encode")>();
  // eslint-disable-next-line unicorn/consistent-function-scoping -- vi.mock is hoisted above the module scope.
  const hashed = (tag: string, bytes: Uint8Array): Uint8Array =>
    new TextEncoder().encode(`${tag}:${sha256(bytes)}`);

  return {
    ...original,
    loadEncoder: async () => {
      const encoder = await original.loadEncoder();

      return {
        ...encoder,
        version: "golden",
        page: async (width: number, height: number, parts: readonly PagePart[]) =>
          hashed(`page ${width}x${height}`, original.composePage(width, height, parts)),
        webp: async (bytes: Uint8Array) => hashed("webp", bytes),
        webpOf: async (pixels: Pixels) =>
          hashed(`webpOf ${pixels.width}x${pixels.height}`, pixels.data)
      };
    }
  };
});

const folders: string[] = [];

afterEach(async () => {
  await Promise.all(folders.splice(0).map(folder => removeTree(folder)));
});

/**
 * Draws a PNG whose pixels depend on their place, with a transparent margin when one is asked.
 *
 * @param width - Width in pixels.
 * @param height - Height in pixels.
 * @param margin - Transparent rows and columns around the picture.
 * @returns The PNG bytes.
 */
async function picture(width: number, height: number, margin = 0): Promise<Uint8Array> {
  const data = new Uint8Array(width * height * 4);

  for (let row = margin; row < height - margin; row += 1) {
    for (let column = margin; column < width - margin; column += 1) {
      data.set(
        [(column * 9) % 256, (row * 17) % 256, (width * 5) % 256, 255],
        (row * width + column) * 4
      );
    }
  }

  return new Uint8Array(
    await sharp(data, { raw: { width, height, channels: 4 } })
      .png()
      .toBuffer()
  );
}

/**
 * Makes the sources of the fixture: an atlas group with a trimmed member, an fx group, a mipmapped picture, a nine-slice,
 * a WebP copied as it is, a sound, and a second feature whose one picture is a group of one.
 *
 * @returns POSIX path to the bytes.
 */
async function freshSources(): Promise<Record<string, Uint8Array | string>> {
  return {
    "features/ui/assets.ts":
      'export const a = { kind: "bundles", map: { ui: { tier: "core", mipmaps: ["items/**"] } } };\n',
    "features/ui/assets/a.png": await picture(40, 30),
    "features/ui/assets/b.png": await picture(20, 20, 4),
    "features/ui/assets/panel{nine=4}.png": await picture(32, 32),
    "features/ui/assets/fx-glow.png": await picture(16, 16),
    "features/ui/assets/fx-spark.png": await picture(12, 16, 2),
    "features/ui/assets/items/cup.png": await picture(24, 24),
    "features/ui/assets/bg.webp": webpVp8lBytes(1100, 50),
    "features/ui/assets/click.mp3": audioBytes(64),
    "features/board/assets/tile.png": await picture(10, 10)
  };
}

/**
 * Reads every file under a folder, by POSIX path.
 *
 * @param folder - The folder.
 * @returns Path to the SHA-256 of its bytes.
 */
async function hashesUnder(folder: string): Promise<Record<string, string>> {
  const hashes: Record<string, string> = {};
  const entries = await readdir(folder, { recursive: true, withFileTypes: true });

  for (const entry of entries) {
    if (!entry.isFile()) continue;

    const file = path.join(entry.parentPath, entry.name);

    hashes[path.relative(folder, file).split(path.sep).join("/")] = sha256(await readFile(file));
  }

  return Object.fromEntries(
    Object.entries(hashes).toSorted(([left], [right]) => left.localeCompare(right))
  );
}

/**
 * Packs the fixture with a cache and reads back what it wrote.
 *
 * @param sources - The fixture tree.
 * @returns The golden of this run.
 */
async function packFixture(sources: Record<string, Uint8Array | string>): Promise<Golden> {
  const root = await makeTree(sources);
  const scratch = await mkdtemp(path.join(tmpdir(), "moku-golden-"));
  const out = path.join(scratch, "out");
  const cache = path.join(scratch, "cache");

  folders.push(root, scratch);

  const { manifest } = await scanAssets({
    root,
    manifest: path.join(scratch, "scan", "manifest.json"),
    keys: path.join(scratch, "scan", "assets.ts"),
    write: false
  });
  const result = await packAssets({
    root,
    manifest,
    out,
    manifestFile: path.join(out, "manifest.json"),
    cache
  });

  const cached = await readdir(cache);

  return {
    sources: Object.fromEntries(
      Object.entries(sources).map(([file, bytes]) => [file, Buffer.from(bytes).toString("base64")])
    ),
    outputs: await hashesUnder(out),
    cache: cached.toSorted(),
    manifest: await readFile(path.join(out, "manifest.json"), "utf8"),
    result: {
      pages: result.pages,
      loose: result.loose,
      bytes: result.bytes,
      cacheHits: result.cacheHits,
      notes: result.notes
    }
  };
}

describe("T1: a pack without astc", () => {
  // Bug caught: the ASTC change moves a group, a name, a cache key or a manifest field of a game that marks nothing,
  // so every unmarked picture is packed again and every CDN name changes.
  it("writes the outputs, cache keys and manifest of the golden recorded before the change", async () => {
    // No golden: this run records it and fails, so a deleted golden never passes in silence.
    if (!existsSync(GOLDEN)) {
      const recorded = await packFixture(await freshSources());

      writeFileSync(GOLDEN, `${JSON.stringify(recorded, undefined, 2)}\n`);
      throw new Error("T1: the golden was missing and is recorded now; check it in and run again.");
    }

    const golden = JSON.parse(readFileSync(GOLDEN, "utf8")) as Golden;
    const sources = Object.fromEntries(
      Object.entries(golden.sources).map(([file, base64]) => [
        file,
        new Uint8Array(Buffer.from(base64, "base64"))
      ])
    );
    const packed = await packFixture(sources);

    expect(packed.outputs).toEqual(golden.outputs);
    expect(packed.cache).toEqual(golden.cache);
    expect(packed.manifest).toBe(golden.manifest);
    expect(packed.result).toEqual(golden.result);
    // The fixture reaches every path a pack takes: pages of two groups, a trim, mips, a copy, a sound.
    expect(Object.keys(golden.outputs).length).toBeGreaterThan(6);
  });
});
