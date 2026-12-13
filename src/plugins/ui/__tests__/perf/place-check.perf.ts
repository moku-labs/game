import { describe, expect, it } from "vitest";
import { alloc } from "../../../../../tests/perf/alloc";
import { BUDGET } from "./budgets";
import { startPlaceFixture } from "./place-check.fixture";

// ---------------------------------------------------------------------------
// F-ERROR-CAUSE. Every insert of a child's Yoga node is checked first: a node `parents` already places is refused
// with a readable error, since Yoga's insertChild aborts the wasm module on it. The check is one map lookup and a
// `try` around the call; neither may allocate on the path where Yoga answers.
// ---------------------------------------------------------------------------

describe("the placement check: heap per re-placement of fifty rows", () => {
  it("allocates nothing over the same Yoga calls and map writes with no check", async ({
    annotate
  }) => {
    // Bug caught: the check or its `try` allocates per insert (an error built ahead, a closure, a name string), so
    // every list a reconcile re-places pays for a failure that never happens.
    const place = await startPlaceFixture();
    const control = alloc(place.control);
    const checked = alloc(place.checked);

    await annotate(`control: ${control} B; placeChildren with the check: ${checked} B`);
    expect(checked - control).toBeLessThanOrEqual(BUDGET.placeCheckOverControl);
  });
});
