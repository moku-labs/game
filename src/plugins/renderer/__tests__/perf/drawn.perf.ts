import { describe, expect, it } from "vitest";
import { BUDGET, NOISE } from "./budgets";
import { drawnBoard, drawnPairBoard } from "./drawn-fixtures";
import { bytesPerCall } from "./fixtures";

// ---------------------------------------------------------------------------
// Perf: the dev check of the drawn size (change 2026-11-29-pack-drawn-size, R9), once a second in a dev build: what one
// walk over a board of 200 views costs while no key warns.
// ---------------------------------------------------------------------------

describe("the dev check of the drawn size", () => {
  // Bug: the walk makes an iterator, a closure or a list per key or view, and a dev build of a large board collects
  // garbage every second.
  it("allocates nothing for a walk over 200 views", async () => {
    const walk = await drawnBoard();

    expect(bytesPerCall(walk)).toBeLessThanOrEqual(BUDGET.drawnWalk + NOISE);
  });

  // Bug: a view of a pair is measured through a lookup that builds a key or reads a limit through a new object
  // (change 2026-11-30-two-sizes-1b T17).
  it("allocates nothing for a walk over 200 pair views, a large copy loaded or not", async () => {
    const walk = await drawnPairBoard();

    expect(bytesPerCall(walk)).toBeLessThanOrEqual(BUDGET.drawnWalkPairs + NOISE);
  });
});
