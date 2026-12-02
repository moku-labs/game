import { afterEach, describe, expect, it, vi } from "vitest";
import { BUDGET, NOISE } from "./budgets";
import {
  bytesPerCall,
  lookupHit,
  lookupLargeAlone,
  lookupLargeMiss,
  textureMarked,
  textureMarkedLarge
} from "./fixtures";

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

  it("app.assets.texture on a key its marked large copy answers: nothing", async () => {
    expect(bytesPerCall(await textureMarkedLarge())).toBeLessThanOrEqual(
      BUDGET.textureMarkedLarge + NOISE
    );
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

  // F262: a window that names only board@large asks for the board item's own key after every re-pick.
  // Bug: the miss builds `<key>#large` per call, or a status union boxes, instead of reading the map built once.
  it("a key whose base bundle is not loaded, answered by its large copy: nothing", async () => {
    expect(bytesPerCall(await lookupLargeAlone())).toBeLessThanOrEqual(
      BUDGET.lookupLargeAlone + NOISE
    );
  });
});
