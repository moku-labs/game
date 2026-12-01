import * as pixi from "pixi.js";
import { describe, expect, it } from "vitest";
import { BUDGET, NOISE } from "./budgets";
import { bytesPerCall } from "./fixtures";
import { realHostWithState } from "./pool-close.fixture";

// ---------------------------------------------------------------------------
// Perf: the frame after a pool trim that held a target a shader still binds (F187). `afterFrame` looks at each held
// target every frame until its bind group lets go; that look allocates nothing. The frames that carry the close flag
// of a window (F255), and the write that sets it, allocate nothing either.
// ---------------------------------------------------------------------------

describe("the frame after a trim held a bound target (F187)", () => {
  it("allocates nothing while the target stays bound", () => {
    const { host } = realHostWithState();
    const texture = pixi.TexturePool.getOptimalTexture({ width: 64, height: 64, resolution: 1 });
    const group = new pixi.BindGroup({ 0: texture.source });

    pixi.TexturePool.returnTexture(texture);
    host.trimPool("scene");

    expect(bytesPerCall(() => host.afterFrame(true))).toBeLessThanOrEqual(
      BUDGET.poolHeldFrame + NOISE
    );
    expect(texture.source.destroyed).toBe(false);
    group.destroy();
  });
});

describe("the frames that carry the close flag of a window (F255)", () => {
  it("allocates nothing on a drawn frame with a close pending, nor without it", () => {
    const { host, state } = realHostWithState();

    host.afterFrame(true);
    host.windowClosed();

    expect(state.pool.closedAt).toBe(0);
    expect(bytesPerCall(() => host.afterFrame(true))).toBeLessThanOrEqual(
      BUDGET.poolClosedFrame + NOISE
    );
    // A drawn frame short of restMs after the close spends nothing.
    expect(state.pool.closedAt).toBe(0);

    const plain = realHostWithState();

    expect(bytesPerCall(() => plain.host.afterFrame(true))).toBeLessThanOrEqual(
      BUDGET.poolClosedFrame + NOISE
    );
  });

  it("allocates nothing to note a close", () => {
    const { host } = realHostWithState();

    expect(bytesPerCall(() => host.windowClosed())).toBeLessThanOrEqual(
      BUDGET.poolClosedFrame + NOISE
    );
  });
});
