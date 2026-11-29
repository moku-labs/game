import { describe, expect, it } from "vitest";
import { SHRINK_AT, scaleOf, targetOf } from "../../scan/pack/shrink";
import type { ManifestFile } from "../../types";

/** A texture of the scan, with the drawn size the scan wrote when it has one. */
function texture(key: string, width: number, height: number, drawn?: number): ManifestFile {
  return {
    key,
    path: `features/ui/assets/${key.slice(3)}.png`,
    width,
    height,
    mb: 0,
    ...(drawn === undefined ? {} : { drawn })
  };
}

describe("scaleOf (R1)", () => {
  it("scales a picture to drawn × density over its longer side", () => {
    // Bug caught: the shorter side, or a missing density factor, packs the picture at the wrong size.
    expect(scaleOf(texture("ui.room", 1024, 768, 128), 3)).toBe(0.375);
  });

  it("reads { perUnit: 4 } as the scan writes it, the longer side over 4", () => {
    // Bug caught: a perUnit limit that is not density / perUnit packs a nine-slice blurred or wasted.
    expect(scaleOf(texture("ui.frame", 1024, 768, 1024 / 4), 3)).toBe(0.75);
  });

  it("keeps a picture whole above SHRINK_AT and shrinks it at the boundary", () => {
    // Bug caught: a `<` for the `≤` of R1 keeps a picture at exactly 0.95 whole, or a missing
    // threshold resamples a picture to save nothing.
    expect(SHRINK_AT).toBe(0.95);
    expect(scaleOf(texture("ui.a", 100, 100, 96), 1)).toBe(1);
    expect(scaleOf(texture("ui.a", 100, 100, 95), 1)).toBe(0.95);
  });

  it("keeps 1 with no density, no drawn size, a source smaller than its drawn size, or in fx", () => {
    // Bug caught: an upscale, a shrink without density, or a shrunk particle texture whose emitter
    // sizes it by the texture width.
    expect(scaleOf(texture("ui.room", 1024, 768, 128), undefined)).toBe(1);
    expect(scaleOf(texture("ui.room", 1024, 768), 3)).toBe(1);
    expect(scaleOf(texture("ui.dot", 64, 64, 128), 3)).toBe(1);
    expect(scaleOf(texture("ui.fx-rays", 1024, 1024, 64), 3)).toBe(1);
    expect(scaleOf(texture("ui.fx.leaf", 1024, 1024, 64), 3)).toBe(1);
  });
});

describe("targetOf (R2)", () => {
  it("rounds each side of the scaled size and never goes below 1 px", () => {
    // Bug caught: a floor or a ceil moves the size a pixel; a 0 px side cannot be laid out or cut.
    expect(targetOf(1024, 768, 0.375)).toEqual({ width: 384, height: 288 });
    expect(targetOf(3, 1, 0.1)).toEqual({ width: 1, height: 1 });
    expect(targetOf(1001, 10, 0.5)).toEqual({ width: 501, height: 5 });
  });
});
