import { describe, expect, it } from "vitest";
import { allocCold } from "../../../../../tests/perf/alloc";
import { BUDGET, NOISE_BYTES } from "./budgets";
import { startPerfUi } from "./fixtures";

// ---------------------------------------------------------------------------
// The queue of `enter-queue.perf.ts` while V8 runs it unoptimized, as a phone runs engine code in its first seconds.
// ---------------------------------------------------------------------------

describe("ui enter queue: heap per frame, cold", () => {
  it("drains the queue with no boxed number outside the optimizing tiers", async ({ annotate }) => {
    // Bug caught: the frame's fractional delta passed on as a number to a call V8 does not inline, 16 B an element. The
    // warm test sees it only in a run whose V8 happened not to inline the call (once on CI, #295).
    const ui = await startPerfUi();
    const row = ui.app.ui.find("r0") ?? 0;
    const bytes = allocCold(() => {
      ui.boxed(row);
      ui.enter();
    });

    await annotate(`Box queued + ui.enter, one element, cold: ${bytes} B a frame`);
    expect(row).not.toBe(0);
    expect(bytes).toBeLessThanOrEqual(BUDGET.enterQueue + NOISE_BYTES);

    await ui.app.stop();
  });
});
