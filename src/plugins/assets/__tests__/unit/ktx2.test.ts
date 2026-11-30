import { describe, expect, it } from "vitest";
import { blockBytes, readKtx2 } from "../../ktx2";
import { writeKtx2 } from "../../scan/pack/ktx2";

// ---------------------------------------------------------------------------
// T7 of change 2026-11-29-astc-large-art: the KTX2 file of a marked picture. The writer of the pack and the reader
// of the runtime agree on the header, the level index and the order of the levels; the reader refuses what the
// renderer cannot upload as `astc-4x4-unorm`.
// ---------------------------------------------------------------------------

/**
 * Makes the block bytes of one level, each byte telling its level and place, so a swapped level is seen.
 *
 * @param width - Width of the level.
 * @param height - Height of the level.
 * @param tag - The level number.
 * @returns The bytes.
 */
function level(width: number, height: number, tag: number): Uint8Array {
  const bytes = new Uint8Array(blockBytes(width, height));

  for (let index = 0; index < bytes.length; index += 1) bytes[index] = (tag * 31 + index) % 256;

  return bytes;
}

/** A 8×4 picture with its chain: 8×4, 4×2, 2×1, 1×1. */
function chain(): Uint8Array[] {
  return [level(8, 4, 0), level(4, 2, 1), level(2, 1, 2), level(1, 1, 3)];
}

/** Reads a 32-bit field of a file. */
function u32(bytes: Uint8Array, at: number): number {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(at, true);
}

/** Writes a 32-bit field of a copy of a file. */
function withU32(bytes: Uint8Array, at: number, value: number): Uint8Array {
  const copy = new Uint8Array(bytes);

  new DataView(copy.buffer).setUint32(at, value, true);

  return copy;
}

describe("T7: writeKtx2 and readKtx2", () => {
  // Bug caught: the reader takes the data order (smallest first) for the level order, so the GPU gets the 1×1
  // level as its base and the picture is one colour.
  it("round-trips the size, the level count and every level's bytes, levels[0] largest", () => {
    const levels = chain();
    const file = writeKtx2({ width: 8, height: 4, levels });
    const read = readKtx2(file);

    expect(read.width).toBe(8);
    expect(read.height).toBe(4);
    expect(read.levels.map(bytes => [...bytes])).toEqual(levels.map(bytes => [...bytes]));
  });

  // Bug caught: a header field off by one place, so Pixi or another KTX2 tool reads another format or no levels.
  it("writes vkFormat 157, the padded size, one face, the level count and no supercompression", () => {
    const file = writeKtx2({ width: 8, height: 4, levels: chain() });

    expect([...file.subarray(0, 12)]).toEqual([
      0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a
    ]);
    // vkFormat, typeSize, pixelWidth, pixelHeight, pixelDepth, layerCount, faceCount, levelCount, supercompression
    expect([12, 16, 20, 24, 28, 32, 36, 40, 44].map(at => u32(file, at))).toEqual([
      157, 1, 8, 4, 0, 0, 1, 4, 0
    ]);
  });

  // Bug caught: a level stored at an offset that is not a multiple of 16, which the KTX2 rule for block formats
  // forbids; or the data stored largest first against the KTX2 order.
  it("stores the levels smallest first, each at an offset aligned to 16 bytes", () => {
    const file = writeKtx2({ width: 8, height: 4, levels: chain() });
    const offsets = [0, 1, 2, 3].map(index => u32(file, 80 + index * 24));

    expect(offsets.every(offset => offset % 16 === 0)).toBe(true);
    expect(offsets[3]).toBeLessThan(offsets[0] ?? 0);
  });

  // Bug caught: the descriptor names another model, block or alpha mode, so a KTX2 tool reads the file as
  // straight alpha or as a 1×1 block format.
  it("describes premultiplied ASTC 4×4 blocks of 16 bytes in its data format descriptor", () => {
    const file = writeKtx2({ width: 4, height: 4, levels: [level(4, 4, 0)] });
    const dfd = u32(file, 48);

    expect(u32(file, 52)).toBe(44);
    expect(u32(file, dfd)).toBe(44);
    // colour model, primaries, transfer, flags; then the block dimensions minus one
    expect([...file.subarray(dfd + 12, dfd + 20)]).toEqual([162, 1, 1, 1, 3, 3, 0, 0]);
    expect(file[dfd + 20]).toBe(16);
  });

  // Bug caught: the reader takes any file, so a broken or foreign KTX2 reaches the GPU instead of the WebP.
  it("refuses a bad identifier, another vkFormat, a supercompressed file and a short level", () => {
    const good = writeKtx2({ width: 8, height: 4, levels: chain() });
    const shortLevel = withU32(good, 80 + 8, blockBytes(8, 4) - 16);

    expect(() => readKtx2(good.slice(1))).toThrow("ktx2: not a KTX 2.0 file");
    expect(() => readKtx2(withU32(good, 12, 37))).toThrow(
      "ktx2: vkFormat 37 is not ASTC 4×4 (157)"
    );
    expect(() => readKtx2(withU32(good, 44, 2))).toThrow(
      "ktx2: supercompression 2 is not supported"
    );
    expect(() => readKtx2(shortLevel)).toThrow("ktx2: level 0 holds 16 bytes, not 32");
    expect(() => readKtx2(withU32(good, 40, 0))).toThrow("ktx2: no level");
    expect(() => readKtx2(good.subarray(0, -16))).toThrow("ktx2: level 0 lies outside the file");
  });

  // Bug caught: a file whose level 0 is not whole blocks (5×4, 8×6) is read, and WebGPU rejects the texture with a
  // validation error at upload instead of the loader falling back to the WebP.
  it("refuses a level 0 whose width or height is not a multiple of 4", () => {
    const good = writeKtx2({ width: 8, height: 4, levels: chain() });

    expect(() => readKtx2(withU32(good, 20, 5))).toThrow(
      "ktx2: level 0 is 5×4, not a multiple of 4"
    );
    expect(() => readKtx2(withU32(good, 24, 6))).toThrow(
      "ktx2: level 0 is 8×6, not a multiple of 4"
    );
  });

  // Bug caught: a file with a zero side passes the multiple-of-4 check (0 % 4 is 0) and reaches the GPU as an empty
  // texture instead of the loader falling back to the WebP.
  it("refuses a level 0 with a zero width or height", () => {
    const good = writeKtx2({ width: 8, height: 4, levels: chain() });

    expect(() => readKtx2(withU32(good, 20, 0))).toThrow("ktx2: level 0 is 0×4");
    expect(() => readKtx2(withU32(good, 24, 0))).toThrow("ktx2: level 0 is 8×0");
  });
});
