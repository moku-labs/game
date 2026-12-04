import { describe, expect, it } from "vitest";
import { alloc } from "../../../../../tests/perf/alloc";
import { BUDGET } from "./budgets";
import { wavesFixture } from "./fixtures";

/** The bytes per call two windows of `alloc` may differ by: its own tolerance. */
const NOISE = 1;

/** A window ten times the default, so a stray compile weighs nothing in a step that keeps 0 B. */
const IDLE_CALLS = 100_000;

describe("anim waves (every, F294): heap bytes per frame step of 40 warm tracks", () => {
  // Bug: a resting wave reads the grid through an object (a snapshot of Time, a boxed number) every frame.
  it("rests 40 waves between their runs and allocates nothing", () => {
    expect(alloc(wavesFixture("rest", false), IDLE_CALLS)).toBeLessThanOrEqual(
      BUDGET.wavesResting + NOISE
    );
  });

  // Bug: the start of a run allocates (a grid point boxed, a new record, a resting count kept in an object).
  it("starts 40 runs keeping only the numbers that cross into world", () => {
    expect(alloc(wavesFixture("start", false))).toBeLessThanOrEqual(BUDGET.wavesStarting + NOISE);
  });

  it("starts 40 runs of views nobody sees keeping at most the read-back of the end pose", () => {
    expect(alloc(wavesFixture("start", true))).toBeLessThanOrEqual(
      BUDGET.wavesStartingHeld + NOISE
    );
  });

  // Bug: a walking run times itself through a boxed number crossing a call.
  it("walks 40 runs keeping only the numbers that cross into world", () => {
    expect(alloc(wavesFixture("run", false))).toBeLessThanOrEqual(BUDGET.wavesRunning + NOISE);
  });

  it("walks 40 runs of views nobody sees and allocates nothing", () => {
    expect(alloc(wavesFixture("run", true), IDLE_CALLS)).toBeLessThanOrEqual(
      BUDGET.wavesRunningHeld + NOISE
    );
  });
});
