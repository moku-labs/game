import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runCli, type ScanUi } from "../../scan/cli";
import { sha256 } from "../../scan/pack/cache";
import type { PagePart, Pixels } from "../../scan/pack/encode";
import { makeTree, removeTree, stringsTools } from "./scan-fixtures";

// ---------------------------------------------------------------------------
// T5c of change 2026-11-30-two-sizes: a game that declares no pair of drawn sizes packs at density 3 to the same
// packed manifest, the same pages and loose files, the same key module and the same CLI lines as before the change.
// The golden was recorded on 146e3fe1, before any two-sizes code. The WebP encode is replaced by a hash of its input,
// so the golden holds the packer's own decisions (groups, trims, shrinks, names, manifest), not the bytes of one
// libwebp. Record it again only when the pack is meant to change: delete the JSON, run this file twice.
// ---------------------------------------------------------------------------

/** The golden file beside this test. */
const GOLDEN = new URL("scan-pack-pairless-golden.json", import.meta.url);

/** What the golden holds: the sources of the fixture and everything the pack run wrote and printed. */
type Golden = {
  sources: Record<string, string>;
  outputs: Record<string, string>;
  manifest: string;
  keys: string;
  lines: string[];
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
        [(column * 11) % 256, (row * 7) % 256, (width * 3) % 256, 255],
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
 * Makes the sources of the fixture: items shrunk by a glob onto a page, a trimmed picture shrunk by its name, a
 * picture whose drawn size keeps it whole, a mipmapped picture shrunk loose, and a second feature with no sizes.
 *
 * @returns POSIX path to the bytes.
 */
async function freshSources(): Promise<Record<string, Uint8Array | string>> {
  return {
    "features/ui/assets.ts":
      'export const a = { kind: "bundles", map: { ui: { tier: "core", mipmaps: ["mips/**"], ' +
      'drawn: { "items/*.png": 42, "mips/*.png": 20 } } } };\n',
    "features/ui/assets/items/bow.png": await picture(192, 192),
    "features/ui/assets/items/cup.png": await picture(192, 160, 8),
    "features/ui/assets/icon{max=12}.png": await picture(60, 48, 6),
    "features/ui/assets/flag{max=20}.png": await picture(60, 60),
    "features/ui/assets/mips/gem.png": await picture(120, 120),
    "features/board/assets/tile.png": await picture(10, 10),
    "features/board/assets/rock.png": await picture(14, 12)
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
 * Packs the fixture through the command line at density 3 and reads back what it wrote and printed.
 *
 * @param sources - The fixture tree.
 * @returns The golden of this run.
 */
async function packFixture(sources: Record<string, Uint8Array | string>): Promise<Golden> {
  const root = await makeTree(sources);
  const scratch = await mkdtemp(path.join(tmpdir(), "moku-pairless-"));
  const out = path.join(scratch, "out");
  const keys = path.join(scratch, "assets.ts");
  const lines: string[] = [];
  const ui: ScanUi = {
    info: message => lines.push(`info ${message}`),
    warn: message => lines.push(`warn ${message}`),
    error: message => lines.push(`error ${message}`)
  };

  folders.push(root, scratch);

  const argv = ["--root", root, "--keys", keys, "--pack", out, "--density", "3", "--no-cache"];
  const code = await runCli(argv, stringsTools(), ui);

  expect(code).toBe(0);

  return {
    sources: Object.fromEntries(
      Object.entries(sources).map(([file, bytes]) => [file, Buffer.from(bytes).toString("base64")])
    ),
    outputs: await hashesUnder(out),
    manifest: await readFile(path.join(out, "manifest.json"), "utf8"),
    keys: await readFile(keys, "utf8"),
    lines: lines.map(line => line.replaceAll(scratch, "<scratch>"))
  };
}

describe("T5c: a pack with drawn sizes and no pair", () => {
  // Bug caught: the two-sizes change adds a bundle, a field, a file, a key or a summary part to a game that declares
  // no pair, so its pack, its CDN names or its generated keys change for nothing.
  it("writes the outputs, manifest, keys and CLI lines of the golden recorded before the change", async () => {
    // No golden: this run records it and fails, so a deleted golden never passes in silence.
    if (!existsSync(GOLDEN)) {
      const recorded = await packFixture(await freshSources());

      writeFileSync(GOLDEN, `${JSON.stringify(recorded, undefined, 2)}\n`);
      throw new Error(
        "T5c: the golden was missing and is recorded now; check it in and run again."
      );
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
    expect(packed.manifest).toBe(golden.manifest);
    expect(packed.keys).toBe(golden.keys);
    expect(packed.lines).toEqual(golden.lines);
    // The fixture reaches the shrink: a page frame and a loose file packed smaller than their sources.
    expect(golden.manifest).toContain('"sourceWidth"');
    expect(golden.lines.some(line => line.includes(", shrunk "))).toBe(true);
  });
});
