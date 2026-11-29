import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { loadEncoder, type Pixels } from "../../scan/pack/encode";

/** A transparent `size × size` image with an opaque white square `inset` px in. */
function whiteSquare(size: number, inset: number): Pixels {
  const data = new Uint8Array(size * size * 4);

  for (let row = inset; row < size - inset; row += 1) {
    for (let column = inset; column < size - inset; column += 1) {
      data.set([255, 255, 255, 255], (row * size + column) * 4);
    }
  }

  return { width: size, height: size, data };
}

describe("encoder.resize and encoder.webpOf, on the installed sharp (R3, R5)", () => {
  it("resizes to the exact size asked, with no dark fringe at the edge of a white square", async () => {
    // Bug caught: a resize of straight alpha blends the transparent black into the edge, a grey
    // ring around every shrunk sprite; a resize that keeps the aspect gives the wrong frame size.
    const encoder = await loadEncoder();
    const resized = await encoder.resize(whiteSquare(20, 5), 10, 10);
    const other = await encoder.resize(whiteSquare(20, 5), 7, 13);
    let edges = 0;
    let darkest = 255;

    for (let at = 0; at < resized.width * resized.height; at += 1) {
      const alpha = resized.data[at * 4 + 3] ?? 0;

      if (alpha === 0) continue;
      if (alpha < 255) edges += 1;

      for (let channel = 0; channel < 3; channel += 1) {
        darkest = Math.min(darkest, resized.data[at * 4 + channel] ?? 0);
      }
    }

    expect({ width: resized.width, height: resized.height }).toEqual({ width: 10, height: 10 });
    expect(resized.data).toHaveLength(10 * 10 * 4);
    expect({ width: other.width, height: other.height }).toEqual({ width: 7, height: 13 });
    expect(edges).toBeGreaterThan(0);
    // The rounding of the un-premultiply leaves 254 on the faint edge pixels; a fringe is ~128.
    expect(darkest).toBeGreaterThanOrEqual(250);
  });

  it("encodes pixels to a WebP of their size", async () => {
    // Bug caught: the raw input read with the wrong channel count or size makes a broken file.
    const encoder = await loadEncoder();
    const bytes = await encoder.webpOf(whiteSquare(12, 2));
    const meta = await sharp(bytes).metadata();

    expect(new TextDecoder().decode(bytes.subarray(8, 12))).toBe("WEBP");
    expect({ width: meta.width, height: meta.height, alpha: meta.hasAlpha }).toEqual({
      width: 12,
      height: 12,
      alpha: true
    });
  });
});
