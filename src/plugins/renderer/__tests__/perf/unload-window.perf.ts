import { describe, expect, it } from "vitest";
import { BUDGET, NOISE } from "./budgets";
import { bytesPerCall } from "./fixtures";
import { unloadWindow } from "./unload-window.fixture";

// ---------------------------------------------------------------------------
// Perf: the window in which a destroyed texture waits for the end of its frame (F-UNLOAD-DRAWN), in a frame that
// unloads nothing: opened by the sync system and closed after the render, in every frame of a game.
// ---------------------------------------------------------------------------

describe("the window of the textures destroyed in a frame", () => {
  // Bug: the end of a frame walks or copies the waiting list though nothing waits.
  it("allocates nothing a frame while nothing is unloaded", async () => {
    const { mock, step } = await unloadWindow();

    expect(bytesPerCall(step)).toBeLessThanOrEqual(BUDGET.unloadWindow + NOISE);
    expect(mock.ctx.state.sync.going.open).toBe(false);
  });
});
