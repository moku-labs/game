import { describe, expect, it } from "vitest";
import { sdfTextStage } from "../sdf-text-stage";
import { BUDGET, NOISE } from "./budgets";
import { bytesPerCall } from "./fixtures";

// ---------------------------------------------------------------------------
// Perf: a distance-field text laid out again by the renderer's pipe over the real pixi.js (A26 heap profile,
// 2026-10-18): the text gets no shader (its glyphs go to the SDF batch), so an update allocates only what Pixi lays out
// itself.
// ---------------------------------------------------------------------------

describe("an SDF text update", () => {
  it("makes no shader and allocates only Pixi's own layout", () => {
    const stage = sdfTextStage();
    let digit = 0;

    expect(
      bytesPerCall(() => {
        digit = (digit + 1) % 10;
        stage.update(digit === 0 ? "10" : String(digit));
      }, 20_000)
    ).toBeLessThanOrEqual(BUDGET.sdfTextUpdate + NOISE);
    expect(stage.made()).toBe(0);
  });
});

/** A gradient no stop of which passes through the boxed glyph "d", and one that cuts the glyph "a" into four. */
const gold = [
  [0, 0xff_f3_b8],
  [0.5, 0xf7_c6_4a],
  [1, 0xe7_9a_2c]
] as const;

/**
 * The bytes of one retext of a label of the boxed font between one glyph and two.
 *
 * @param glyph - The glyph.
 * @param gradient - Its gradient, if any.
 * @returns Bytes per retext.
 */
function retextBytes(glyph: string, gradient?: ReadonlyArray<readonly [number, number]>): number {
  const stage = sdfTextStage("webgpu", 1, {
    text: glyph,
    ...(gradient === undefined ? {} : { gradient })
  });
  const texts = [glyph, glyph + glyph];
  let at = 0;

  return bytesPerCall(() => {
    at = 1 - at;
    stage.update(texts[at] ?? glyph);
  }, 20_000);
}

// F286: the text pipe lays a painted text out as Pixi does and cuts its glyphs at the stops.
describe("an SDF text update of a gradient label", () => {
  it("allocates what a plain one does when no stop passes through a glyph", async ({
    annotate
  }) => {
    const plain = retextBytes("d");
    const painted = retextBytes("d", gold);

    await annotate(`retext, uncut: plain ${plain} B, gradient ${painted} B`);
    expect(painted).toBeLessThanOrEqual(plain + NOISE);
  });

  it("allocates one piece record more per piece of a cut glyph", async ({ annotate }) => {
    const plain = retextBytes("a");
    const painted = retextBytes("a", gold);

    // 1.5 glyphs a retext, each cut into four: 4.5 records more.
    await annotate(`retext, cut: plain ${plain} B, gradient ${painted} B`);
    expect(painted - plain).toBeLessThanOrEqual(BUDGET.sdfCutPiece * 4.5 + NOISE);
  });
});
