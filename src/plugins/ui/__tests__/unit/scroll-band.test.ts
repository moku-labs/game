import { describe, expect, it } from "vitest";
import { rubber, unrubber } from "../../layout/scroll";

// ---------------------------------------------------------------------------
// Unit: the rubber band of a soft scroll end (change 2026-12-04-f299-soft-scroll-edges).
// ---------------------------------------------------------------------------

describe("the rubber band", () => {
  it("shows 46.6 u past the end of a 306 u window for a finger 100 u past it", () => {
    // Bug caught: the constant 0.55 or the window enters the band the wrong way round, so the
    // strip gives too much or too little at its end.
    expect(rubber(100, 306)).toBeCloseTo(46.62, 2);
    expect(rubber(0, 306)).toBe(0);
  });

  it("takes a shown pull back to the finger's distance, so a caught spring stays under the finger", () => {
    // Bug caught: the inverse is off, so a finger that catches a spring jumps the content.
    for (const distance of [1, 37, 100, 610]) {
      expect(unrubber(rubber(distance, 306), 306)).toBeCloseTo(distance, 6);
    }
  });

  it("keeps a pull of the whole window one unit under it, so the inverse stays finite", () => {
    // Bug caught: a pull of the window or more divides by 0 or turns negative.
    expect(unrubber(306, 306)).toBe(unrubber(305, 306));
    expect(Number.isFinite(unrubber(400, 306))).toBe(true);
    expect(unrubber(400, 306)).toBeGreaterThan(0);
  });
});
