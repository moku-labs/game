/**
 * @file assets packer, build time — the KTX2 of a picture marked for ASTC (P2–P4, P8). Its levels are made from
 * straight colour (the shrunk pixels its WebP is made from, when drawn-size shrank it), level 0 padded to a multiple
 * of 4 by repeating its last column and row, the chain resized by sharp from the straight padded level 0, and every
 * level premultiplied last; then each level is encoded through the pack's one queue and the file is written by
 * `writeKtx2`, through the cache.
 */
import { BLOCK_SIDE, blockBytes, levelSize } from "../../ktx2";
import type { ManifestFile } from "../../types";
import type { AstcEncoder, Serial } from "./astc";
import { type AstcEntry, astcCacheKey, readAstcCache, writeAstcCache } from "./cache";
import type { PackOutput } from "./copy";
import type { Encoder, Pixels } from "./encode";
import { writeKtx2 } from "./ktx2";
import { contentHash, fullHash, looseName } from "./names";

/** Bytes per pixel of the decoded images: RGBA. */
const CHANNELS = 4;

/** The bytes of one megabyte. */
const BYTES_PER_MB = 1_048_576;

/** Megabytes are kept to three decimals. */
const PARTS_PER_MB = 1000;

/** The largest value of one colour channel. */
const MAX_CHANNEL = 255;

/**
 * Rounds a size in megabytes to three decimals, the precision the manifest and the report keep.
 *
 * @param megabytes - A size in MB.
 * @returns The size to three decimals.
 * @example
 * ```ts
 * roundMb(1.23456); // 1.235
 * ```
 */
export function roundMb(megabytes: number): number {
  return Math.round(megabytes * PARTS_PER_MB) / PARTS_PER_MB;
}

/**
 * Turns bytes into megabytes kept to three decimals.
 *
 * @param bytes - A size in bytes.
 * @returns The size in MB, rounded to three decimals.
 * @example
 * ```ts
 * bytesToMb(1_572_864); // 1.5
 * ```
 */
export function bytesToMb(bytes: number): number {
  return roundMb(bytes / BYTES_PER_MB);
}

/** The ASTC part of one pack run: the encoder, its queue and what it wrote so far. */
export type AstcRun = {
  encoder: AstcEncoder;
  serial: Serial;
  /** Marked pictures written as KTX2 so far. */
  pictures: number;
  /** Bytes of those KTX2 files. */
  ktx2Bytes: number;
};

/** What the pack of a marked picture reads of the pack run. */
export type MarkedContext = {
  encoder: Encoder;
  cache: string | false;
  problems: string[];
  astc: AstcRun;
};

/** A marked picture: its key, the size it is packed at, its scale, its bytes and their hash. */
export type MarkedSource = {
  key: string;
  width: number;
  height: number;
  mips?: true;
  file: ManifestFile;
  bytes: Uint8Array;
  sha: string;
  scale: number;
};

/** The `astc` object of a packed manifest entry. */
export type PackedAstc = { path: string; mb: number; width: number; height: number };

/**
 * Rounds a side up to a whole number of ASTC blocks.
 *
 * @param side - A side in pixels.
 * @returns The padded side.
 * @example
 * ```ts
 * pad4(703); // 704
 * ```
 */
export function pad4(side: number): number {
  return Math.ceil(side / BLOCK_SIDE) * BLOCK_SIDE;
}

/**
 * Pads level 0 to a multiple of 4 on both sides by repeating its last column and its last row, so a sampler reading
 * the edge of the content frame meets its own colour. A size that is a multiple of 4 already is returned as it is.
 *
 * @param pixels - The straight pixels of the content.
 * @returns The padded pixels.
 * @example
 * ```ts
 * padToBlocks({ width: 3, height: 4, data: new Uint8Array(48) }).width; // 4
 * ```
 */
export function padToBlocks(pixels: Pixels): Pixels {
  const width = pad4(pixels.width);
  const height = pad4(pixels.height);

  if (width === pixels.width && height === pixels.height) return pixels;

  const data = new Uint8Array(width * height * CHANNELS);

  for (let row = 0; row < height; row += 1) {
    const fromRow = Math.min(row, pixels.height - 1);

    for (let column = 0; column < width; column += 1) {
      const from = (fromRow * pixels.width + Math.min(column, pixels.width - 1)) * CHANNELS;

      data.set(pixels.data.subarray(from, from + CHANNELS), (row * width + column) * CHANNELS);
    }
  }

  return { width, height, data };
}

/**
 * Premultiplies straight RGBA: `c' = round(c × a / 255)` for red, green and blue; alpha stays.
 *
 * @param pixels - Straight pixels.
 * @returns New premultiplied pixels.
 * @example
 * ```ts
 * premultiply({ width: 1, height: 1, data: Uint8Array.of(200, 100, 50, 128) }).data; // [100, 50, 25, 128]
 * ```
 */
export function premultiply(pixels: Pixels): Pixels {
  const data = new Uint8Array(pixels.data.length);

  for (let at = 0; at < data.length; at += CHANNELS) {
    const alpha = pixels.data[at + 3] ?? 0;

    data[at] = Math.round(((pixels.data[at] ?? 0) * alpha) / MAX_CHANNEL);
    data[at + 1] = Math.round(((pixels.data[at + 1] ?? 0) * alpha) / MAX_CHANNEL);
    data[at + 2] = Math.round(((pixels.data[at + 2] ?? 0) * alpha) / MAX_CHANNEL);
    data[at + 3] = alpha;
  }

  return { width: pixels.width, height: pixels.height, data };
}

/**
 * Counts the levels of a padded level 0: one without mips, else down to 1×1.
 *
 * @param width - Width of level 0.
 * @param height - Height of level 0.
 * @param mips - True for the full chain.
 * @returns How many levels.
 * @example
 * ```ts
 * levelCount(704, 704, true); // 10
 * ```
 */
export function levelCount(width: number, height: number, mips: boolean): number {
  return mips ? Math.floor(Math.log2(Math.max(width, height))) + 1 : 1;
}

/**
 * Makes the levels of a marked picture: level 0 padded, the chain resized by sharp from the straight padded level 0
 * (sharp premultiplies around a resize on its own), then every level premultiplied.
 *
 * @param encoder - The pack's encoder, which resizes.
 * @param straight - The straight pixels of the content.
 * @param mips - True for the full chain.
 * @returns The premultiplied levels, largest first.
 */
export async function astcLevels(
  encoder: Encoder,
  straight: Pixels,
  mips: boolean
): Promise<Pixels[]> {
  const base = padToBlocks(straight);
  const levels: Pixels[] = [base];

  for (let index = 1; index < levelCount(base.width, base.height, mips); index += 1) {
    const size = levelSize(base.width, base.height, index);

    levels.push(await encoder.resize(base, size.width, size.height));
  }

  return levels.map(level => premultiply(level));
}

/**
 * Reads the straight pixels a marked picture's KTX2 is made from: its decoded source, or, when drawn-size shrank it,
 * the source resized to its target, the pixels its WebP is made from.
 *
 * @param encoder - The pack's encoder.
 * @param source - The marked picture.
 * @returns The straight pixels.
 */
async function straightOf(encoder: Encoder, source: MarkedSource): Promise<Pixels> {
  const pixels = await encoder.decode(source.bytes);
  const shrunk = source.width !== source.file.width || source.height !== source.file.height;

  return shrunk ? await encoder.resize(pixels, source.width, source.height) : pixels;
}

/**
 * Reads the message of anything that was thrown.
 *
 * @param failure - What the `catch` caught.
 * @returns The message.
 */
function messageOf(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure);
}

/**
 * The problem of one level the encoder could not encode (P4): a bare sentence for the pack's list.
 *
 * @param key - The picture.
 * @param level - The level, 0 for the largest.
 * @param reason - The first line of astcenc's stderr, or what is wrong with its output.
 * @returns The sentence.
 * @example
 * ```ts
 * encodeProblem("ui.bg", 2, "no output file");
 * // 'astcenc failed on "ui.bg" level 2: no output file. Check the picture opens, or leave it out of "astc".'
 * ```
 */
export function encodeProblem(key: string, level: number, reason: string): string {
  return `astcenc failed on "${key}" level ${level}: ${reason}. Check the picture opens, or leave it out of "astc".`;
}

/**
 * Encodes the levels of a marked picture, one call per level, and writes its KTX2. A failing level is a problem of the
 * pack, and the picture gets no KTX2.
 *
 * @param context - The pack run.
 * @param source - The marked picture.
 * @returns The cache entry and the KTX2 bytes, or `undefined` after a problem.
 */
async function encodeMarked(
  context: MarkedContext,
  source: MarkedSource
): Promise<{ entry: AstcEntry; ktx2: Uint8Array } | undefined> {
  // Decode the picture and build its levels.
  const straight = await straightOf(context.encoder, source);
  const levels = await astcLevels(context.encoder, straight, source.mips === true);
  const blocks: Uint8Array[] = [];

  // Encode each level, stopping at the first problem.
  for (const [index, level] of levels.entries()) {
    let encoded: Uint8Array;

    try {
      encoded = await context.astc.encoder.encode(level);
    } catch (error) {
      context.problems.push(encodeProblem(source.key, index, messageOf(error)));

      return undefined;
    }

    const expected = blockBytes(level.width, level.height);

    if (encoded.length !== expected) {
      context.problems.push(
        encodeProblem(source.key, index, `${encoded.length} bytes of blocks, not ${expected}`)
      );

      return undefined;
    }

    blocks.push(encoded);
  }

  // Assemble the cache entry and the KTX2 file.
  const base = levels[0] ?? straight;
  const entry: AstcEntry = {
    width: base.width,
    height: base.height,
    contentWidth: straight.width,
    contentHeight: straight.height,
    levels: blocks.map(bytes => bytes.length)
  };

  return { entry, ktx2: writeKtx2({ width: base.width, height: base.height, levels: blocks }) };
}

/**
 * Packs the KTX2 of one marked picture, from the cache when its entry is there, else encoded through the pack's one
 * queue (the decode and the levels too, so two large pictures are never in memory at once), then stored.
 *
 * @param context - The pack run.
 * @param bundle - Name of the bundle.
 * @param source - The marked picture.
 * @returns The `astc` object of its entry, the file it writes and the full SHA-256 of that file, or `undefined` after a
 *   problem.
 */
export async function packMarked(
  context: MarkedContext,
  bundle: string,
  source: MarkedSource
): Promise<{ astc: PackedAstc; output: PackOutput; fullHash: string } | undefined> {
  // Look the entry up in the cache, else encode it through the pack's one queue and store it.
  const key = astcCacheKey({
    sharp: context.encoder.version,
    encoder: context.astc.encoder.version,
    mips: source.mips === true,
    scale: source.scale,
    key: source.key,
    source: source.sha
  });
  const made =
    (await readAstcCache(context.cache, key)) ??
    (await context.astc.serial(async () => {
      const encoded = await encodeMarked(context, source);

      if (encoded !== undefined) {
        await writeAstcCache(context.cache, key, encoded.entry, encoded.ktx2);
      }

      return encoded;
    }));

  if (made === undefined) return undefined;

  // Count the picture in the run and describe its entry.
  const { entry, ktx2 } = made;
  const hash = contentHash(ktx2);
  const path = looseName(bundle, source.key, hash, "ktx2");
  const bytes = entry.levels.reduce((sum, length) => sum + length, 0);

  context.astc.pictures += 1;
  context.astc.ktx2Bytes += ktx2.length;

  return {
    astc: {
      path,
      mb: bytesToMb(bytes),
      width: entry.contentWidth,
      height: entry.contentHeight
    },
    output: { path, bytes: ktx2 },
    fullHash: fullHash(ktx2)
  };
}
