import { describe, expect, it } from "vitest";
import { alloc } from "../../../../../tests/perf/alloc";
import { silencedTick } from "./fixtures";

// ---------------------------------------------------------------------------
// Perf: a haptic tick the player's switch silenced (E18). Ticks come with taps and merges, so the
// path that decides "no tick" must leave no garbage.
// ---------------------------------------------------------------------------

/** Calls of a window. */
const CALLS = 10_000;

describe("a silenced haptic tick, heap bytes per call", () => {
  // Bug: the handler builds the provider closure (or a result object) before it reads the switch.
  it("allocates nothing", () => {
    expect(alloc(silencedTick(), CALLS)).toBeLessThanOrEqual(1);
  });
});
