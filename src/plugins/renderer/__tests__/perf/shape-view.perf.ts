import { describe, expect, it } from "vitest";
import { BUDGET, NOISE } from "./budgets";
import { bytesPerCall, startArcs, startDots } from "./fixtures";

// ---------------------------------------------------------------------------
// Perf: a shape whose numbers move (hot path 5). A slot timer's ring that sweeps on and a pager dot that tweens its
// width are shape views: a frame writes Pixi's vertices into the buffers the view made once, and allocates nothing.
// ---------------------------------------------------------------------------

describe("a moving shape", () => {
  // Bug: a sweep builds a path, a polyline or a closure a frame, as the `Graphics` it replaced did.
  // The test's own write of a fraction into the stored value boxes a number: it is weighed alone and taken off.
  it("allocates nothing a frame: a ring that sweeps on moves its vertices", async () => {
    const { mock, ring } = await startArcs();
    const write = (): void => {
      ring.sweep = ring.sweep === 0.42 ? 0.43 : 0.42;
    };
    const written = bytesPerCall(write);

    expect(
      bytesPerCall(() => {
        write();
        mock.modules.sync.pass();
      }) - written
    ).toBeLessThanOrEqual(BUDGET.arcSweep + NOISE);
  });

  // Bug: a width tween reallocates the dot's buffers or builds its outline as objects.
  // Whole widths: the test's own write of a fraction boxes it out of the pass (the ring's fractions cover that path).
  it("allocates nothing a frame: a pager dot that tweens its width moves its vertices", async () => {
    const { mock, dot } = await startDots();

    expect(
      bytesPerCall(() => {
        dot.w = dot.w === 12 ? 13 : 12;
        mock.modules.sync.pass();
      })
    ).toBeLessThanOrEqual(BUDGET.dotTween + NOISE);
  });
});
