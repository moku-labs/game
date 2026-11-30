import { describe, expect, it } from "vitest";
import { alloc } from "../../../../../tests/perf/alloc";
import { Sprite } from "../../components";
import { BUDGET, NOISE } from "./budgets";
import { bytesPerCall, storedSprite } from "./fixtures";
import { pickBoard, startFallback } from "./pick-fixtures";

// ---------------------------------------------------------------------------
// Perf: the pick of two sizes (spec 37, change 2026-11-30-two-sizes T18). It runs when a view is built, its key or
// `detail` changes, its key resolves again or it is hung elsewhere, never per frame; a window of 200 items picks once
// each. A sprite that wants its large copy while it loads draws the small one: its alpha tween asks for both keys.
// ---------------------------------------------------------------------------

describe("the pick of two sizes", () => {
  for (const depth of [3, 8, 15]) {
    // Bug: the pick makes a rest copy per link, an object per layout or a set entry per view, and a window that opens
    // 200 items collects garbage.
    it(`allocates nothing for 200 views under a chain of ${depth} links`, async ({ annotate }) => {
      const board = await pickBoard(depth);
      // A call picks 200 views: 2000 calls are 400 000 picks, past V8's warm-up as the 100 000 calls of a single walk.
      const bytes = alloc(board.call, 2000);

      await annotate(`pick x200, depth ${depth}: ${bytes} B a board, ${bytes / 200} B a pick`);
      expect(board.large()).toBe(100);
      expect(bytes).toBeLessThanOrEqual(BUDGET.pickBoard + NOISE);
    });
  }
});

describe("the alpha tween of a sprite drawing the small copy for its large one", () => {
  // Bug: the fallback builds the large key, a result object or a warning per frame.
  it("allocates nothing a frame", async ({ annotate }) => {
    const { mock, entity } = await startFallback();
    const sprite = storedSprite(mock, entity);
    const bytes = bytesPerCall(() => {
      sprite.alpha = sprite.alpha === 0.5 ? 0.6 : 0.5;
      mock.modules.sync.pass();
    });

    await annotate(`fallback tween frame: ${bytes} B`);
    expect(mock.world.ecs.get(entity, Sprite)?.alpha).toBeGreaterThan(0);
    expect(bytes).toBeLessThanOrEqual(BUDGET.spriteFallbackTween + NOISE);
  });
});
