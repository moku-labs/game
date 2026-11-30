import { existsSync } from "node:fs";
import { chmod, mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createAstcenc,
  findAstcenc,
  type ProcessResult,
  type RunProcess
} from "../../scan/pack/astc";
import type { Pixels } from "../../scan/pack/encode";
import { packAssets } from "../../scan/pack/pack";
import { scanAssets } from "../../scan/scan";
import { makeTree, removeTree } from "./scan-fixtures";

// ---------------------------------------------------------------------------
// Change 2026-11-29-astc-large-art, P4–P5: the lookup of ARM astcenc on PATH and the real encoder over its command
// line, driven by a fake process runner, and once by a fake astcenc script the pack finds on PATH (T5b, T8).
// ---------------------------------------------------------------------------

const folders: string[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(folders.splice(0).map(folder => removeTree(folder)));
});

/** A temp folder the run deletes. */
async function temp(): Promise<string> {
  const folder = await mkdtemp(path.join(tmpdir(), "moku-unit-encoder-"));

  folders.push(folder);

  return folder;
}

/** An 8×8 level of one colour. */
const LEVEL: Pixels = { width: 8, height: 8, data: new Uint8Array(8 * 8 * 4).fill(200) };

/** A PNG writer that writes four bytes: the encoder only hands its output to the process. */
const png = async (): Promise<Uint8Array> => Uint8Array.of(1, 2, 3, 4);

/**
 * Builds the 16-byte header of an `.astc` file.
 *
 * @param block - The block size, x then y then z.
 * @param width - Width in pixels.
 * @param height - Height in pixels.
 * @returns The header.
 */
function astcHeader(block: readonly number[], width: number, height: number): Uint8Array {
  const header = new Uint8Array(16);

  header.set([0x13, 0xab, 0xa1, 0x5c, ...block], 0);
  header.set([width & 0xff, width >> 8, 0, height & 0xff, height >> 8, 0, 1, 0, 0], 7);

  return header;
}

/**
 * Builds a process runner that answers `-version` and plays one encode.
 *
 * @param encode - What an encode does with the output path, and how it ends.
 * @returns The runner and the arguments it was called with.
 */
function fakeRun(
  encode: (output: string) => Promise<ProcessResult>
): RunProcess & { calls: string[][] } {
  const calls: string[][] = [];
  const run = async (file: string, args: readonly string[]): Promise<ProcessResult> => {
    calls.push([file, ...args]);

    if (args[0] === "-version")
      return { code: 0, stdout: "astcenc v5.7.1, 64-bit neon\n", stderr: "" };

    return await encode(args[2] ?? "");
  };

  return Object.assign(run, { calls });
}

/** The `moku-astc-*` folders under a temp folder. */
async function astcFolders(under: string): Promise<string[]> {
  const names = await readdir(under);

  return names.filter(name => name.startsWith("moku-astc-"));
}

describe("findAstcenc (P5)", () => {
  // Bug caught: the lookup reads only the first folder of PATH, misses the -neon/-avx2 names of ARM's zips, or takes a
  // folder for the program.
  it("finds the first of the four names in any folder of PATH, or nothing", () => {
    const files = new Set(["/b/astcenc-avx2", "/c/astcenc-neon"]);
    const isFile = (file: string): boolean => files.has(file);

    expect(findAstcenc(["/a", "/b", "/c"].join(path.delimiter), isFile)).toBe("/c/astcenc-neon");
    expect(findAstcenc(["/a", "/b"].join(path.delimiter), isFile)).toBe("/b/astcenc-avx2");
    expect(findAstcenc("", () => false)).toBeUndefined();
    expect(findAstcenc(undefined, () => true)).toBeUndefined();
  });
});

describe("createAstcenc with a fake process runner (P4, T5b)", () => {
  // Bug caught: the encoder runs another block, preset or profile than the cache key says, or a shell, or keeps the
  // 16 header bytes in the blocks.
  it("runs -cl 4x4 -thorough -silent once per level and answers the blocks without the header", async () => {
    vi.stubEnv("TMPDIR", await temp());

    const run = fakeRun(async output => {
      await writeFile(
        output,
        new Uint8Array([...astcHeader([4, 4, 1], 8, 8), ...new Uint8Array(64).fill(7)])
      );

      return { code: 0, stdout: "", stderr: "" };
    });
    const encoder = await createAstcenc("/bin/astcenc", run, png);
    const blocks = await encoder.encode(LEVEL);

    await encoder.dispose();

    expect(encoder.version).toBe("astcenc v5.7.1, 64-bit neon");
    expect(blocks).toEqual(new Uint8Array(64).fill(7));
    expect(run.calls[1]?.slice(0, 2)).toEqual(["/bin/astcenc", "-cl"]);
    expect(run.calls[1]?.slice(3)).toEqual([
      expect.stringMatching(/\.astc$/),
      "4x4",
      "-thorough",
      "-silent"
    ]);
  });

  // Bug caught: a failed encode leaves its PNG and .astc behind, or the folder outlives the pack (a game's 54 pictures
  // leave 500 MB in /tmp per pack); or the reason is lost.
  it("names the stderr line, a missing output and a bad header, and leaves no file behind", async () => {
    const under = await temp();

    vi.stubEnv("TMPDIR", under);

    const cases: Array<[(output: string) => Promise<ProcessResult>, string]> = [
      [
        async () => ({ code: 1, stdout: "", stderr: "ERROR: Failed to load image in.png\nmore\n" }),
        "ERROR: Failed to load image in.png"
      ],
      [async () => ({ code: 0, stdout: "", stderr: "" }), "no output file"],
      [
        async output => {
          await writeFile(output, astcHeader([6, 6, 1], 8, 8));

          return { code: 0, stdout: "", stderr: "" };
        },
        "bad .astc header (block 6x6x1)"
      ],
      [
        async output => {
          await writeFile(
            output,
            new Uint8Array([...astcHeader([4, 4, 1], 4, 8), ...new Uint8Array(32)])
          );

          return { code: 0, stdout: "", stderr: "" };
        },
        "bad .astc header (size 4×8, not 8×8)"
      ]
    ];

    for (const [encode, reason] of cases) {
      const encoder = await createAstcenc("/bin/astcenc", fakeRun(encode), png);

      await expect(encoder.encode(LEVEL)).rejects.toThrow(reason);

      const [folder] = await astcFolders(under);

      expect(await readdir(path.join(under, folder ?? ""))).toEqual([]);

      await encoder.dispose();

      expect(await astcFolders(under)).toEqual([]);
    }
  });
});

describe("the pack over astcenc from PATH (P4, P5)", () => {
  // Bug caught: the pack does not remove the encoder's folder when an encode fails, or wraps the reason in another
  // sentence than the one the game is told to fix.
  it("fails with the P4 problem of a failing astcenc and removes its temp folder", async () => {
    const bin = await temp();
    const under = await temp();
    const astcenc = path.join(bin, "astcenc");

    await writeFile(
      astcenc,
      '#!/bin/sh\nif [ "$1" = "-version" ]; then echo "astcenc fake"; exit 0; fi\necho "ERROR: fake failure" >&2\nexit 1\n'
    );
    await chmod(astcenc, 0o755);
    vi.stubEnv("PATH", `${bin}${path.delimiter}${process.env.PATH ?? ""}`);
    vi.stubEnv("TMPDIR", under);

    const card = await sharp({
      create: { width: 8, height: 8, channels: 4, background: "#ff0000" }
    })
      .png()
      .toBuffer();
    const root = await makeTree({
      "features/ui/assets.ts":
        'export const a = { kind: "bundles", map: { ui: { tier: "core", astc: true } } };\n',
      "features/ui/assets/card.png": new Uint8Array(card)
    });

    folders.push(root);

    const scratch = await temp();
    const { manifest } = await scanAssets({
      root,
      manifest: path.join(scratch, "manifest.json"),
      keys: path.join(scratch, "assets.ts"),
      write: false
    });
    const out = path.join(scratch, "out");

    await expect(
      packAssets({
        root,
        manifest,
        out,
        manifestFile: path.join(out, "manifest.json"),
        cache: false
      })
    ).rejects.toThrow(
      'astcenc failed on "ui.card" level 0: ERROR: fake failure. Check the picture opens, or leave it out of "astc".'
    );
    expect(await astcFolders(under)).toEqual([]);
    expect(existsSync(out)).toBe(false);
  });
});
