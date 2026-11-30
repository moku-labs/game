/**
 * @file assets packer, build time — writes the KTX2 file of a marked picture: the KTX 2.0 identifier, a header of
 * `vkFormat` 157 (ASTC 4×4 UNORM), the level index, a data format descriptor of one premultiplied ASTC 4×4 block with
 * linear transfer, no key/value data, no supercompression, and the levels smallest first, each at an offset aligned
 * to 16 bytes. Pure over bytes; the runtime reads it with `readKtx2` of `../../ktx2`.
 */
import { KTX2_IDENTIFIER, LEVEL_ENTRY_BYTES, LEVEL_INDEX_AT, VK_FORMAT_ASTC_4X4 } from "../../ktx2";

/** What one KTX2 file holds: the padded size of level 0 and the block bytes of every level, largest first. */
export type Ktx2Input = { width: number; height: number; levels: readonly Uint8Array[] };

/** Bytes of the data format descriptor: its total size, then one basic block with one sample. */
const DFD_BYTES = 44;

/** Bytes of the basic descriptor block inside it: 24 of header and 16 of the one sample. */
const DFD_BLOCK_BYTES = 40;

/** Level data of a block format starts at a multiple of the block size (16) and of 4. */
const LEVEL_ALIGN = 16;

/** `KHR_DF_MODEL_ASTC`. */
const MODEL_ASTC = 162;

/** `KHR_DF_PRIMARIES_BT709`. */
const PRIMARIES_BT709 = 1;

/** `KHR_DF_TRANSFER_LINEAR`: the blocks are `astc-4x4-unorm`, never sRGB. */
const TRANSFER_LINEAR = 1;

/** `KHR_DF_FLAG_ALPHA_PREMULTIPLIED`. */
const FLAG_PREMULTIPLIED = 1;

/** The one sample of an ASTC block: 128 bits, stored as length minus one. */
const SAMPLE_BITS_MINUS_ONE = 127;

/**
 * Rounds a byte offset up to the next multiple of the level alignment.
 *
 * @param offset - Any offset.
 * @returns The aligned offset.
 * @example
 * ```ts
 * alignUp(132); // 144
 * ```
 */
function alignUp(offset: number): number {
  return Math.ceil(offset / LEVEL_ALIGN) * LEVEL_ALIGN;
}

/**
 * Writes the data format descriptor: one basic block, ASTC 4×4, 16 bytes a block, premultiplied alpha, linear.
 *
 * @param view - The file.
 * @param at - Where the descriptor starts.
 */
function writeDescriptor(view: DataView, at: number): void {
  view.setUint32(at, DFD_BYTES, true);
  // vendor 0 (Khronos), descriptor type 0 (basic), version 2, block size
  view.setUint32(at + 4, 0, true);
  view.setUint16(at + 8, 2, true);
  view.setUint16(at + 10, DFD_BLOCK_BYTES, true);
  view.setUint8(at + 12, MODEL_ASTC);
  view.setUint8(at + 13, PRIMARIES_BT709);
  view.setUint8(at + 14, TRANSFER_LINEAR);
  view.setUint8(at + 15, FLAG_PREMULTIPLIED);
  // texel block dimensions minus one: 4×4×1×1
  view.setUint8(at + 16, 3);
  view.setUint8(at + 17, 3);
  // bytes of plane 0; the other seven planes stay 0
  view.setUint8(at + 20, 16);
  // the one sample: bit offset 0, 128 bits, channel ASTC data (0), position 0, lower 0, upper 0xFFFFFFFF
  view.setUint16(at + 28, 0, true);
  view.setUint8(at + 30, SAMPLE_BITS_MINUS_ONE);
  view.setUint32(at + 40, 0xff_ff_ff_ff, true);
}

/**
 * Writes the KTX2 file of one marked picture.
 *
 * @param input - The padded size of level 0 and the block bytes of its levels, largest first.
 * @returns The file.
 * @example
 * ```ts
 * writeKtx2({ width: 4, height: 4, levels: [new Uint8Array(16)] }).length; // 176: index and descriptor to 148, the block at 160
 * ```
 */
export function writeKtx2(input: Ktx2Input): Uint8Array {
  const count = input.levels.length;
  const dfdAt = LEVEL_INDEX_AT + count * LEVEL_ENTRY_BYTES;
  const offsets: number[] = Array.from({ length: count }, () => 0);
  let end = dfdAt + DFD_BYTES;

  // KTX2 stores the smallest level first.
  for (let index = count - 1; index >= 0; index -= 1) {
    const at = alignUp(end);

    offsets[index] = at;
    end = at + (input.levels[index]?.length ?? 0);
  }

  const file = new Uint8Array(end);
  const view = new DataView(file.buffer);

  file.set(KTX2_IDENTIFIER, 0);
  // vkFormat, typeSize, pixelWidth, pixelHeight, pixelDepth, layerCount, faceCount, levelCount, supercompression
  for (const [index, value] of [
    VK_FORMAT_ASTC_4X4,
    1,
    input.width,
    input.height,
    0,
    0,
    1,
    count,
    0
  ].entries()) {
    view.setUint32(12 + index * 4, value, true);
  }

  // The index of the other parts: the descriptor, no key/value data, no supercompression data.
  view.setUint32(48, dfdAt, true);
  view.setUint32(52, DFD_BYTES, true);

  for (const [index, bytes] of input.levels.entries()) {
    const entry = LEVEL_INDEX_AT + index * LEVEL_ENTRY_BYTES;
    const offset = offsets[index] ?? 0;

    view.setBigUint64(entry, BigInt(offset), true);
    view.setBigUint64(entry + 8, BigInt(bytes.length), true);
    view.setBigUint64(entry + 16, BigInt(bytes.length), true);
    file.set(bytes, offset);
  }

  writeDescriptor(view, dfdAt);

  return file;
}
