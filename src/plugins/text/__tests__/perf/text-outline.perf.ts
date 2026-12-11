import { describe, expect, it } from "vitest";
import { alloc } from "../../../../../tests/perf/alloc";
import { BUDGET, NOISE_BYTES } from "./budgets";
import { outlineRetextFixture } from "./fixtures";

// F-TEXT-OUTLINE: one call is the display adapter's update of a ticking outlined score, the same shape with a new
// string, so the objects in its container are written again (a retext). The bench beside it times the field layer
// against the 8 copies of a font that cannot hold the width.

describe("text outline: heap per retext", () => {
  // The bug: telling the layer from the copies keeps something per draw (a paint read through a closure, a spot,
  // a new paint), garbage on every tick of an outlined counter.
  it("a retext of a label whose outline is one field layer allocates nothing", async ({
    annotate
  }) => {
    const fixture = outlineRetextFixture("layer");
    const bytes = alloc(fixture.update);

    await annotate(`text adapter, retext of an outlined score, field layer: ${bytes} B a call`);
    // The path measured is the layer: the layer and the glyphs, no copies.
    expect(fixture.children).toBe(2);
    expect(bytes).toBeLessThanOrEqual(BUDGET.textOutlineRetext + NOISE_BYTES);
  }, 60_000);

  // The bug: the check of the child at the outline's place costs the copies' path what the layer's saves.
  it("a retext of a label whose outline is the copies allocates nothing either", async ({
    annotate
  }) => {
    const fixture = outlineRetextFixture("copies");
    const bytes = alloc(fixture.update);

    await annotate(`text adapter, retext of an outlined score, 8 copies: ${bytes} B a call`);
    expect(fixture.children).toBe(9);
    expect(bytes).toBeLessThanOrEqual(BUDGET.textOutlineRetext + NOISE_BYTES);
  }, 60_000);
});
