import { describe, expect, it } from "vitest";
import {
  blankBuild,
  blankFillCase,
  blankResize,
  blankSteps,
  fillRetained,
  leafBuild
} from "./blank-view.fixture";
import { BUDGET, NOISE } from "./budgets";
import { bytesPerCall } from "./fixtures";

// ---------------------------------------------------------------------------
// Perf: a `Shape` built while it draws nothing holds one plain container of the wrapper pool (spec 26 R1.3a), on the
// real Pixi module. The steps a blank adds are weighed with Pixi's tree verbs left out; in a fill what Pixi allocates by itself is
// weighed alone and taken off.
// ---------------------------------------------------------------------------

/** Calls of a window for the steps that build and drop a view: a few hundred bytes each, kept in the young space. */
const BUILD_CALLS = 20_000;

/** Bytes two rounds of fills of 4096 views may differ by: V8's own, up to about 20 KB; a label per view moves 80 KB. */
const LABEL_BYTES = 40_000;

describe("a blank view", () => {
  // Bug: a blank's container is made new per trip instead of taken from the wrapper pool, its reasons build a list, or
  // `ensureWrapper` makes a context for a closure of a path it does not take (48 B, hidden by the subtraction before).
  it("allocates nothing in the steps a blank adds to a view's life", async () => {
    expect(bytesPerCall(await blankSteps())).toBeLessThanOrEqual(BUDGET.blankViewSteps + NOISE);
  });

  // Bug: a box built empty allocates more than the same box drawn (a container made over a pooled one, a record of
  // its own). Every build allocates its `View` record, its label and the closure of its filters: the case weighs the
  // blank's build and drop against the drawn leaf's.
  it("a view built blank allocates no more than the same view built drawn", async () => {
    const blank = await blankBuild();
    const leaf = await leafBuild();

    expect(bytesPerCall(blank, BUILD_CALLS) - bytesPerCall(leaf, BUILD_CALLS)).toBeLessThanOrEqual(
      BUDGET.blankViewBuild + NOISE
    );
  });

  // Bug: an object or a closure per write of a layout box whose size a tween moves while it stays empty.
  it("allocates nothing when a blank's box changes", async () => {
    expect(bytesPerCall(await blankResize())).toBeLessThanOrEqual(BUDGET.blankViewResize + NOISE);
  });

  // Bug: the fill builds an array, a pool key or a closure, or makes a drawing object over a pooled one. Pixi's
  // `addChildAt`, `removeChild` and the pool's `clear`, and V8's store of the entity table the fill moves its entity in,
  // are weighed alone and taken off.
  it("allocates nothing of its own the first fill of a blank from the pool", async () => {
    const { fill, steps } = await blankFillCase();
    const filled = bytesPerCall(fill);
    const pixi = bytesPerCall(steps);

    expect(filled - pixi).toBeLessThanOrEqual(BUDGET.blankViewFill + NOISE);
  });

  // Bug: the fill builds a label from its entity (`parent#<entity>`), a string per fill that the heap of a window
  // cannot tell from what Pixi allocates in the same call. The labels the fills leave stay with their views: with 4096
  // views of 4096 entities the heap moves by about 80 KB when the container takes a new label, by V8's own few KB when
  // it keeps the view's own.
  it("leaves no string of its own in the views it fills", async () => {
    expect(await fillRetained()).toBeLessThanOrEqual(LABEL_BYTES);
  });
});
