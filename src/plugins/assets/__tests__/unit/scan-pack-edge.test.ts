import { describe, expect, it } from "vitest";
import { edgeError } from "../../scan/pack/edge";

// ---------------------------------------------------------------------------
// Change 2026-12-02-f275-astc-atlas: the edge metric, the one of the 132-page run: over greys 244 and 24, premultiplied,
// the mean absolute error of the channels over the pixels with 0 < alpha < 247, the worse of the two greys.
// ---------------------------------------------------------------------------

/** One row of premultiplied pixels. */
const row = (...pixels: ReadonlyArray<readonly [number, number, number, number]>) => ({
  width: pixels.length,
  height: 1,
  data: Uint8Array.from(pixels.flat())
});
const whole = (width: number) => ({ x: 0, y: 0, width, height: 1 });

describe("edgeError", () => {
  it("reads the soft pixels only: clear, opaque and alpha 247 and up are left out", () => {
    const original = row(
      [0, 0, 0, 0],
      [100, 100, 100, 100],
      [200, 200, 200, 247],
      [90, 90, 90, 255]
    );
    const other = row([50, 50, 50, 50], [106, 100, 100, 100], [0, 0, 0, 247], [0, 0, 0, 255]);

    // One soft pixel, one channel off by 6 of three.
    expect(edgeError(original, other, whole(4))).toBe(2);
  });

  it("counts alpha 246 and 1", () => {
    const original = row([1, 1, 1, 1], [200, 200, 200, 246]);
    const other = row([1, 1, 1, 1], [203, 203, 203, 246]);

    expect(edgeError(original, other, whole(2))).toBe(1.5);
  });

  // Bug caught: an error of alpha alone is invisible on one grey and counted on none.
  it("takes the worse of the two greys", () => {
    // Alpha 10 lower: over grey g every channel gains g × 10 / 255.
    expect(edgeError(row([50, 50, 50, 100]), row([50, 50, 50, 90]), whole(1))).toBeCloseTo(
      (244 * 10) / 255,
      4
    );
  });

  it("answers undefined for a frame without a soft pixel, and reads only its frame", () => {
    const original = row([9, 9, 9, 255], [100, 100, 100, 100]);

    expect(edgeError(original, original, { x: 0, y: 0, width: 1, height: 1 })).toBeUndefined();
    expect(
      edgeError(original, row([9, 9, 9, 255], [103, 103, 103, 100]), {
        x: 1,
        y: 0,
        width: 1,
        height: 1
      })
    ).toBe(3);
  });
});
