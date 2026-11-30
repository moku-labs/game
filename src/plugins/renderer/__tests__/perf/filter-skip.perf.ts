import * as pixi from "pixi.js";
import { describe, expect, it } from "vitest";
import { createOffTargetFilterSystem } from "../../host/filter-skip";
import type { PixiModule } from "../../types";
import { OFF, pushOf, stageOf } from "../filter-skip-stage";
import { BUDGET, NOISE } from "./budgets";
import { bytesPerCall } from "./fixtures";

// ---------------------------------------------------------------------------
// Perf: the filter system of F252 over the real pixi.js systems, no GPU. Every filter of every drawn frame goes through
// its push and pop: a filter whose area is off the target is diverted to the scratch target without allocating, and a
// filter Pixi skips for another reason costs no more than in Pixi's own system.
// ---------------------------------------------------------------------------

const OffTarget = createOffTargetFilterSystem(pixi as unknown as PixiModule);

describe("the filter system of F252", () => {
  // Bug: the divert builds its bind options, captures the binding into a new object or grows its stacks every frame.
  it("diverts a filter whose area is off the target without allocating", () => {
    const stage = stageOf(OffTarget);
    const push = pushOf(stage, OFF);

    const bytes = bytesPerCall(() => {
      stage.filters.push(push);
      stage.filters.pop();
    });

    expect(bytes).toBeLessThanOrEqual(BUDGET.filterOffTarget + NOISE);
  });

  // Bug: the check every push makes (the bound target, the area, the list) allocates on the common path.
  it("adds nothing to the bytes of a push and pop Pixi skips for its own reasons", () => {
    const ours = stageOf(OffTarget);
    const own = stageOf(pixi.FilterSystem);
    const oursPush = pushOf(ours, OFF, false);
    const ownPush = pushOf(own, OFF, false);

    const added =
      bytesPerCall(() => {
        ours.filters.push(oursPush);
        ours.filters.pop();
      }) -
      bytesPerCall(() => {
        own.filters.push(ownPush);
        own.filters.pop();
      });

    expect(added).toBeLessThanOrEqual(BUDGET.filterPushCheck + NOISE);
  });
});
