/**
 * @file assets packer, build time — the ASTC 4×4 encoder of the pack: the seam `AstcEncoder`, the lookup of ARM
 * astcenc on `PATH`, the real encoder over its command line, and the queue that runs one encode at a time across the
 * whole pack. Node APIs only (`node:child_process` `execFile`, never a shell), so the pack runs under Node and Bun.
 * astcenc is not an npm package: a game that marks pictures installs it from ARM's releases.
 */
import { execFile } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { blockBytes } from "../../ktx2";
import type { Pixels } from "./encode";

/**
 * Turns one premultiplied RGBA level into ASTC 4×4 blocks (16 bytes per 4×4 pixels, rows top-down).
 * The packer finds ARM astcenc itself; a test or a build tool passes its own.
 *
 * @example
 * ```ts
 * const fake: AstcEncoder = { version: "fake 1", encode: async level => new Uint8Array(Math.ceil(level.width / 4) * Math.ceil(level.height / 4) * 16) };
 * await packAssets({ root, manifest, out: "dist/assets", manifestFile: "dist/assets/manifest.json", cache: false, astcEncoder: fake });
 * // every marked picture gets a .ktx2 of zero blocks; astcenc is never looked for
 * ```
 */
export type AstcEncoder = {
  /** What the cache key names the encoder by: the first line of `astcenc -version`, or a test's own word. */
  version: string;
  /**
   * Encodes one level.
   *
   * @param level - The premultiplied RGBA pixels of the level, rows top-down.
   * @returns Its ASTC 4×4 blocks, `ceil(width / 4) × ceil(height / 4) × 16` bytes, block rows top-down.
   */
  encode(level: Pixels): Promise<Uint8Array>;
  /**
   * Decodes the blocks of one level; `--astc-try` needs it to compare a page with its WebP (F275).
   *
   * @param blocks - The blocks, as `encode` answered them.
   * @param width - Width of the level.
   * @param height - Height of the level.
   * @returns The premultiplied RGBA pixels of the level.
   */
  decode?(blocks: Uint8Array, width: number, height: number): Promise<Pixels>;
};

/** The real encoder of a pack: an `AstcEncoder` that owns a temp folder, removed by `dispose`. */
export type OwnedAstcEncoder = AstcEncoder & {
  /** Removes the temp folder of the encoder; safe to call when nothing was encoded. */
  dispose(): Promise<void>;
};

/** What a finished process gave back. */
export type ProcessResult = { code: number; stdout: string; stderr: string };

/** Runs one program with its arguments, never through a shell, and answers how it ended. */
export type RunProcess = (file: string, args: readonly string[]) => Promise<ProcessResult>;

/** The names ARM's releases give the encoder, in the order the lookup tries them. */
export const ASTCENC_NAMES: readonly string[] = [
  "astcenc",
  "astcenc-neon",
  "astcenc-avx2",
  "astcenc-sse4.1"
];

/** The magic number every `.astc` file starts with, little-endian. */
const ASTC_MAGIC = 0x5c_a1_ab_13;

/** Bytes of the header of an `.astc` file. */
const ASTC_HEADER_BYTES = 16;

/** The quality preset of every encode; part of the cache key. */
export const ASTC_PRESET = "thorough";

/** The block of every encode; part of the cache key. */
export const ASTC_BLOCK = "4x4";

/**
 * Finds ARM astcenc: the first of `ASTCENC_NAMES` found as an executable file in a folder of `PATH`.
 *
 * @param pathVariable - The value of `PATH`, folders split by `path.delimiter`.
 * @param isExecutable - Tells whether a path is an executable file; a test passes its own.
 * @returns The path of the encoder, or `undefined` when none is there.
 * @example
 * ```ts
 * findAstcenc("/opt/homebrew/bin:/usr/bin", file => file === "/opt/homebrew/bin/astcenc"); // "/opt/homebrew/bin/astcenc"
 * ```
 */
export function findAstcenc(
  pathVariable: string | undefined,
  isExecutable: (file: string) => boolean
): string | undefined {
  const folders = (pathVariable ?? "").split(path.delimiter).filter(folder => folder !== "");

  for (const name of ASTCENC_NAMES) {
    for (const folder of folders) {
      const file = path.join(folder, name);

      if (isExecutable(file)) return file;
    }
  }

  return undefined;
}

/**
 * Tells whether a path is a file this process may run.
 *
 * @param file - The path.
 * @returns True for an executable file.
 */
export function isExecutableFile(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);

    return statSync(file).isFile();
  } catch {
    return false;
  }
}

/**
 * Runs a program through `execFile`, never a shell, and turns a non-zero exit into a result instead of a throw.
 *
 * @param file - The program.
 * @param args - Its arguments.
 * @returns The exit code and what it printed.
 */
export async function runProcess(file: string, args: readonly string[]): Promise<ProcessResult> {
  try {
    const { stdout, stderr } = await promisify(execFile)(file, [...args], { encoding: "utf8" });

    return { code: 0, stdout, stderr };
  } catch (error) {
    const failed = error as {
      code?: unknown;
      stdout?: unknown;
      stderr?: unknown;
      message?: unknown;
    };

    return {
      code: typeof failed.code === "number" ? failed.code : 1,
      stdout: typeof failed.stdout === "string" ? failed.stdout : "",
      stderr: typeof failed.stderr === "string" ? failed.stderr : String(failed.message ?? error)
    };
  }
}

/**
 * Reads the first line of a text that is not empty.
 *
 * @param text - What a process printed.
 * @returns The line, trimmed, or `""`.
 * @example
 * ```ts
 * firstLine("\nastcenc v5.7.1, 64-bit neon\n"); // "astcenc v5.7.1, 64-bit neon"
 * ```
 */
function firstLine(text: string): string {
  return (
    text
      .split("\n")
      .map(line => line.trim())
      .find(line => line !== "") ?? ""
  );
}

/**
 * Reads a 24-bit little-endian number of an `.astc` header.
 *
 * @param bytes - The file.
 * @param at - Where the number starts.
 * @returns The number.
 */
function uint24(bytes: Uint8Array, at: number): number {
  return (bytes[at] ?? 0) | ((bytes[at + 1] ?? 0) << 8) | ((bytes[at + 2] ?? 0) << 16);
}

/**
 * Checks the header of an `.astc` file against the level it was made from: the magic, the 4×4×1 block and the size.
 *
 * @param bytes - The file astcenc wrote.
 * @param width - Width of the level.
 * @param height - Height of the level.
 * @returns What is wrong, or `undefined` for a right header.
 * @example
 * ```ts
 * astcHeaderProblem(new Uint8Array(16), 8, 8); // "bad .astc header (magic)"
 * ```
 */
export function astcHeaderProblem(
  bytes: Uint8Array,
  width: number,
  height: number
): string | undefined {
  if (bytes.length < ASTC_HEADER_BYTES) return "bad .astc header (too short)";

  const magic = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0, true);

  if (magic !== ASTC_MAGIC) return "bad .astc header (magic)";
  if (bytes[4] !== 4 || bytes[5] !== 4 || bytes[6] !== 1) {
    return `bad .astc header (block ${bytes[4]}x${bytes[5]}x${bytes[6]})`;
  }

  const size = { width: uint24(bytes, 7), height: uint24(bytes, 10) };

  if (size.width !== width || size.height !== height) {
    return `bad .astc header (size ${size.width}×${size.height}, not ${width}×${height})`;
  }

  if (bytes.length - ASTC_HEADER_BYTES !== blockBytes(width, height)) {
    return `bad .astc file (${bytes.length - ASTC_HEADER_BYTES} bytes of blocks, not ${blockBytes(width, height)})`;
  }

  return undefined;
}

/**
 * Writes an `.astc` file: the header `astcHeaderProblem` reads, then the blocks.
 *
 * @param blocks - The blocks of the level.
 * @param width - Width of the level.
 * @param height - Height of the level.
 * @returns The file.
 * @example
 * ```ts
 * astcHeaderProblem(astcFile(new Uint8Array(16), 4, 4), 4, 4); // undefined
 * ```
 */
export function astcFile(blocks: Uint8Array, width: number, height: number): Uint8Array {
  const file = new Uint8Array(ASTC_HEADER_BYTES + blocks.length);

  new DataView(file.buffer).setUint32(0, ASTC_MAGIC, true);
  file.set([4, 4, 1], 4);

  for (const [at, size] of [
    [7, width],
    [10, height],
    [13, 1]
  ] as const) {
    file.set([size & 0xff, (size >> 8) & 0xff, (size >> 16) & 0xff], at);
  }

  file.set(blocks, ASTC_HEADER_BYTES);

  return file;
}

/**
 * Reads a file that a process should have written.
 *
 * @param file - Its path.
 * @returns The bytes, or `undefined` when it is not there.
 */
async function readIfThere(file: string): Promise<Uint8Array | undefined> {
  try {
    return new Uint8Array(await readFile(file));
  } catch {
    return undefined;
  }
}

/**
 * Builds the real encoder over ARM astcenc: it reads the version once, makes one temp folder on the first encode, and
 * runs `<astcenc> -cl <in.png> <out.astc> 4x4 -thorough -silent` (LDR linear) per level. The level's PNG and the
 * `.astc` file have names of their own per encode and are removed in a `finally`; `dispose` removes the folder.
 *
 * @param binary - The path of astcenc, as `findAstcenc` found it.
 * @param run - Runs a process; `runProcess` in a pack, a fake in a test.
 * @param png - Writes the lossless PNG of a level (`Encoder.png`).
 * @param read - Reads the PNG of a decoded level (`Encoder.decode`); without it the encoder has no `decode`.
 * @returns The encoder.
 * @throws {Error} When `-version` does not run.
 * @example
 * ```ts
 * const astcenc = await createAstcenc("/opt/homebrew/bin/astcenc", runProcess, encoder.png);
 * astcenc.version; // "astcenc v5.7.1, 64-bit neon"
 * ```
 */
export async function createAstcenc(
  binary: string,
  run: RunProcess,
  png: (pixels: Pixels) => Promise<Uint8Array>,
  read?: (bytes: Uint8Array) => Promise<Pixels>
): Promise<OwnedAstcEncoder> {
  const version = await run(binary, ["-version"]);

  if (version.code !== 0) {
    const reason = firstLine(version.stderr) || `exit ${version.code}`;

    throw new Error(`"${binary} -version" failed: ${reason}`);
  }

  const made: { folder: Promise<string> | undefined; count: number } = {
    folder: undefined,
    count: 0
  };
  const folder = (): Promise<string> => {
    made.folder ??= mkdtemp(path.join(os.tmpdir(), "moku-astc-"));

    return made.folder;
  };

  // Write the blocks as an .astc file, run astcenc and read its PNG back.
  const decodeWith = async (
    readPng: (bytes: Uint8Array) => Promise<Pixels>,
    blocks: Uint8Array,
    width: number,
    height: number
  ): Promise<Pixels> => {
    made.count += 1;

    const base = path.join(await folder(), String(made.count));
    const input = `${base}.astc`;
    const output = `${base}.png`;

    try {
      await writeFile(input, astcFile(blocks, width, height));

      const result = await run(binary, ["-dl", input, output, "-silent"]);

      if (result.code !== 0) throw new Error(firstLine(result.stderr) || `exit ${result.code}`);

      const file = await readIfThere(output);

      if (file === undefined) throw new Error("no decoded file");

      return await readPng(file);
    } finally {
      await rm(input, { force: true });
      await rm(output, { force: true });
    }
  };

  return {
    version: firstLine(version.stdout) || firstLine(version.stderr),

    encode: async (level: Pixels): Promise<Uint8Array> => {
      made.count += 1;

      const base = path.join(await folder(), String(made.count));
      const input = `${base}.png`;
      const output = `${base}.astc`;

      try {
        await writeFile(input, await png(level));

        const result = await run(binary, [
          "-cl",
          input,
          output,
          ASTC_BLOCK,
          `-${ASTC_PRESET}`,
          "-silent"
        ]);

        if (result.code !== 0) throw new Error(firstLine(result.stderr) || `exit ${result.code}`);

        const file = await readIfThere(output);

        if (file === undefined) throw new Error("no output file");

        const problem = astcHeaderProblem(file, level.width, level.height);

        if (problem !== undefined) throw new Error(problem);

        return file.subarray(ASTC_HEADER_BYTES);
      } finally {
        await rm(input, { force: true });
        await rm(output, { force: true });
      }
    },

    ...(read === undefined
      ? {}
      : {
          decode: (blocks: Uint8Array, width: number, height: number): Promise<Pixels> =>
            decodeWith(read, blocks, width, height)
        }),

    dispose: async (): Promise<void> => {
      if (made.folder === undefined) return;

      await rm(await made.folder, { recursive: true, force: true });
    }
  };
}

/**
 * Lets the queue go on after a task, whether it resolved or rejected: the caller of the task gets its result.
 */
function settled(): void {
  // Deliberately empty: the next task waits for this one to end, not for its result.
}

/** Runs tasks one at a time, in the order they were handed over. */
export type Serial = <Result>(task: () => Promise<Result>) => Promise<Result>;

/**
 * Creates a queue that runs one task at a time: the encodes of a pack, so astcenc, which uses every core itself, never
 * runs twice at once and the pictures of `packLoose`'s `Promise.all` decode one after another.
 *
 * @returns The queue.
 * @example
 * ```ts
 * const serial = createSerial();
 * await Promise.all([serial(() => encode(a)), serial(() => encode(b))]); // b starts after a ended
 * ```
 */
export function createSerial(): Serial {
  let last: Promise<unknown> = Promise.resolve();

  return <Result>(task: () => Promise<Result>): Promise<Result> => {
    const next = last.then(task, task);

    last = next.then(settled, settled);

    return next;
  };
}
