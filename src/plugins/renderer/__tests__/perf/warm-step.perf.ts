import { describe, expect, it } from "vitest";
import { warmStep } from "../../sync/warm";
import { BUDGET, NOISE } from "./budgets";
import { bytesPerCall } from "./fixtures";
import { heldStage, warmStage } from "./warm-step.fixture";

// ---------------------------------------------------------------------------
// Perf: the warm-up step of every drawn frame (F258) and the read `ready` makes every frame while it waits. The step
// runs in every drawn frame of a session: with no probe queued, while a build holds the probes back, and after the run
// ended; none of them may allocate.
// ---------------------------------------------------------------------------

describe("the warm-up step", () => {
  // Bug: the read of world's build state, or the progress check, makes an object in every frame of a game.
  it("allocates nothing with no probe queued", async () => {
    const { sctx } = await warmStage("empty");

    expect(bytesPerCall(() => warmStep(sctx))).toBeLessThanOrEqual(BUDGET.warmStepEmpty + NOISE);
  });

  // Bug: a frame of a scene build pays for the pause: a payload sent again, a frame request that allocates.
  it("allocates nothing while a scene build holds the probes back", async () => {
    const { sctx } = await warmStage("paused");

    expect(bytesPerCall(() => warmStep(sctx))).toBeLessThanOrEqual(BUDGET.warmStepPaused + NOISE);
  });

  // Bug: the last pair of a run is sent again, as a fresh payload, in every frame after the run ended.
  it("allocates nothing after the run ended and its last pair was sent", async () => {
    const { mock, sctx } = await warmStage("ended");
    const sent = mock.emitted.length;

    expect(bytesPerCall(() => warmStep(sctx))).toBeLessThanOrEqual(BUDGET.warmStepEnded + NOISE);
    expect(mock.emitted).toHaveLength(sent);
  });

  // Bug: the hold of the pipeline Worker (F258) pays per frame: a payload sent again, a read that allocates.
  it.each([
    "starting",
    "compiling",
    "prefix"
  ] as const)("allocates nothing while the Worker holds the probes (%s)", async state => {
    const { mock, sctx } = await heldStage(state);
    const sent = mock.emitted.length;

    expect(bytesPerCall(() => warmStep(sctx))).toBeLessThanOrEqual(BUDGET.warmStepHeld + NOISE);
    expect(bytesPerCall(() => mock.api.sync.warming())).toBeLessThanOrEqual(BUDGET.warming + NOISE);
    expect(mock.emitted).toHaveLength(sent);
  });

  // Bug: `ready` asks every frame while it waits, and the answer builds something.
  it("warming() allocates nothing", async () => {
    const { mock } = await warmStage("paused");

    expect(bytesPerCall(() => mock.api.sync.warming())).toBeLessThanOrEqual(BUDGET.warming + NOISE);
  });
});
