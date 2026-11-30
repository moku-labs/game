/**
 * @file assets plugin — the KTX2 file of a marked picture, read at run time: ASTC 4×4 blocks (`vkFormat` 157), no
 * supercompression, every mip level. Pure over bytes; the levels are views into the fetched buffer, no copy. The
 * packer writes the file (`scan/pack/ktx2.ts`) with the constants of this module. Engine-private: only the pack
 * writes it and only `loadFile` reads it.
 */

/** The 12 bytes every KTX 2.0 file starts with: `«KTX 20»\r\n\x1A\n`. */
export const KTX2_IDENTIFIER: readonly number[] = [
  0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a
];

/** `VK_FORMAT_ASTC_4x4_UNORM_BLOCK`, the one format the file holds. */
export const VK_FORMAT_ASTC_4X4 = 157;

/** Where the level index starts: the identifier, the nine header fields and the index of the other parts. */
export const LEVEL_INDEX_AT = 80;

/** Bytes of one entry of the level index: offset, length and uncompressed length, 64 bits each. */
export const LEVEL_ENTRY_BYTES = 24;

/** Bytes of one ASTC block, whatever its size. */
const BLOCK_BYTES = 16;

/** Pixels on a side of an ASTC 4×4 block. */
export const BLOCK_SIDE = 4;

/** Where `vkFormat` sits in the header. */
const FORMAT_AT = 12;

/** Where `pixelWidth` sits in the header. */
const WIDTH_AT = 20;

/** Where `pixelHeight` sits in the header. */
const HEIGHT_AT = 24;

/** Where `levelCount` sits in the header. */
const LEVEL_COUNT_AT = 40;

/** Where `supercompressionScheme` sits in the header. */
const SCHEME_AT = 44;

/** Where the length of a level sits inside its entry of the level index, after the 8 bytes of its offset. */
const LENGTH_AT = 8;

/** What a KTX2 file of the pack holds: the padded size of level 0 and the block bytes of every level, largest first. */
export type Ktx2Levels = { width: number; height: number; levels: Uint8Array[] };

/**
 * Counts the block bytes of one level: 16 bytes per 4×4 pixels, a partial block counted whole.
 *
 * @param width - Width of the level in pixels.
 * @param height - Height of the level in pixels.
 * @returns The bytes.
 * @example
 * ```ts
 * blockBytes(5, 5); // 64
 * ```
 */
export function blockBytes(width: number, height: number): number {
  return Math.ceil(width / BLOCK_SIDE) * Math.ceil(height / BLOCK_SIDE) * BLOCK_BYTES;
}

/**
 * Gives the size of one mip level of a level 0: each side halved per level, never below 1.
 *
 * @param width - Width of level 0.
 * @param height - Height of level 0.
 * @param level - The level, 0 for the largest.
 * @returns Its width and height.
 * @example
 * ```ts
 * levelSize(704, 704, 7); // { width: 5, height: 5 }
 * ```
 */
export function levelSize(
  width: number,
  height: number,
  level: number
): { width: number; height: number } {
  return { width: Math.max(1, width >> level), height: Math.max(1, height >> level) };
}

/**
 * Builds the error of a file the reader refuses.
 *
 * @param what - What is wrong, in a few words.
 * @returns The error, its message starting with `ktx2:`.
 */
function refused(what: string): Error {
  return new Error(`ktx2: ${what}`);
}

/**
 * Tells whether a file starts with the KTX 2.0 identifier.
 *
 * @param bytes - The file.
 * @returns True when it does.
 */
function hasIdentifier(bytes: Uint8Array): boolean {
  return bytes.length >= LEVEL_INDEX_AT && KTX2_IDENTIFIER.every((byte, at) => bytes[at] === byte);
}

/**
 * Reads the KTX2 file of a marked picture. It checks the identifier, `vkFormat` 157, no supercompression, at least one
 * level, a level 0 of whole 4×4 blocks, and that each level holds exactly its block bytes inside the file; the data
 * format descriptor and the key/value data are not read.
 *
 * @param bytes - The whole file.
 * @returns The padded size of level 0 and the levels, largest first, as views into `bytes`.
 * @throws {Error} `ktx2: <what>` for a file it refuses.
 * @example
 * ```ts
 * const file = readKtx2(new Uint8Array(await response.arrayBuffer()));
 * file.levels.length; // 10 for a 704×704 picture with its chain
 * ```
 */
export function readKtx2(bytes: Uint8Array): Ktx2Levels {
  if (!hasIdentifier(bytes)) throw refused("not a KTX 2.0 file");

  // Read the header fields.
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const format = view.getUint32(FORMAT_AT, true);
  const width = view.getUint32(WIDTH_AT, true);
  const height = view.getUint32(HEIGHT_AT, true);
  const count = view.getUint32(LEVEL_COUNT_AT, true);
  const scheme = view.getUint32(SCHEME_AT, true);

  if (format !== VK_FORMAT_ASTC_4X4) {
    throw refused(`vkFormat ${format} is not ASTC 4×4 (${VK_FORMAT_ASTC_4X4})`);
  }

  if (scheme !== 0) throw refused(`supercompression ${scheme} is not supported`);
  if (count < 1) throw refused("no level");

  if (bytes.length < LEVEL_INDEX_AT + count * LEVEL_ENTRY_BYTES) {
    throw refused("the level index is cut off");
  }

  // A level 0 with no pixels has no blocks to upload.
  if (width < 1 || height < 1) throw refused(`level 0 is ${width}×${height}`);

  // WebGPU refuses a block-compressed texture whose level 0 is not whole blocks: the loader falls back to WebP instead.
  if (width % BLOCK_SIDE !== 0 || height % BLOCK_SIDE !== 0) {
    throw refused(`level 0 is ${width}×${height}, not a multiple of ${BLOCK_SIDE}`);
  }

  const levels: Uint8Array[] = [];

  // Check each level against its expected bytes.
  for (let index = 0; index < count; index += 1) {
    const entry = LEVEL_INDEX_AT + index * LEVEL_ENTRY_BYTES;
    const offset = Number(view.getBigUint64(entry, true));
    const length = Number(view.getBigUint64(entry + LENGTH_AT, true));
    const size = levelSize(width, height, index);
    const expected = blockBytes(size.width, size.height);

    if (length !== expected) throw refused(`level ${index} holds ${length} bytes, not ${expected}`);
    if (offset + length > bytes.length) throw refused(`level ${index} lies outside the file`);

    levels.push(bytes.subarray(offset, offset + length));
  }

  return { width, height, levels };
}
