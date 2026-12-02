import { afterEach, describe, expect, it, vi } from "vitest";
import { BUDGET, NOISE } from "./budgets";
import { bytesPerCall, lookupHit, lookupLargeMiss, textureMarked } from "./fixtures";

// ---------------------------------------------------------------------------
// Perf: the hit path of the texture provider (change 2026-11-15-f184-budget-drawn). `renderer` asks it for every view
// after an invalidate, a scene full of sprites at once; F184 changed only the miss path, so the hit keeps nothing.
// ---------------------------------------------------------------------------

describe("lookupTexture, heap bytes per call", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // Bug: the loop guard moves into the hit path, or the hit builds a key list or a closure per call.
  it("a key of a loaded bundle: nothing", async () => {
    expect(bytesPerCall(await lookupHit())).toBeLessThanOrEqual(BUDGET.lookupHit + NOISE);
  });

  // F266: particles ask `app.assets.texture` on every spawn. Bug: the mark of the bundle allocates once it is set.
  it("app.assets.texture on a bundle marked before: nothing", async () => {
    expect(bytesPerCall(await textureMarked())).toBeLessThanOrEqual(BUDGET.textureMarked + NOISE);
  });

  // T12c (change 2026-11-30-two-sizes): every board item asks for its large copy whenever the renderer re-picks.
  // Bug: the miss builds the warning text or its fields again after the first warning, or a release build pays for it.
  it("a large copy of an unloaded @large bundle, dev build after its one warning: nothing", async () => {
    vi.stubGlobal("__MOKU_GAME_DEV__", true);

    expect(bytesPerCall(await lookupLargeMiss())).toBeLessThanOrEqual(
      BUDGET.lookupLargeMiss + NOISE
    );
  });

  it("a large copy of an unloaded @large bundle, release build: nothing", async () => {
    expect(bytesPerCall(await lookupLargeMiss())).toBeLessThanOrEqual(
      BUDGET.lookupLargeMiss + NOISE
    );
  });
});
