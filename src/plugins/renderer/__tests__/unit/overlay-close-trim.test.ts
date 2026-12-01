import * as pixi from "pixi.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { endStage, type OverlayStage, startOverlayStage } from "../overlay-harness";

// ---------------------------------------------------------------------------
// Unit test, real Pixi pool (F255): a window that closes leaves idle render targets in the pool that are below the
// `aboveMb` of a plain rest (default 16 MiB). The first rest after the window is gone gives them back all the same;
// without a close the policy is unchanged.
// ---------------------------------------------------------------------------

const running: OverlayStage[] = [];

afterEach(() => {
  for (const stage of running.splice(0)) endStage(stage);
  pixi.TexturePool.clear(true);
  vi.unstubAllGlobals();
});

/**
 * A render target of `size` x `size` px, listed as a GPU texture and handed back to the pool, as a filter pass of the
 * window leaves it. Sizes differ, so the pool hands out a new texture and not the one that waits.
 *
 * @param stage - The running stage.
 * @param size - Width and height; 512 is 1 MiB.
 * @returns The target's source.
 */
function leaveIdleTarget(stage: OverlayStage, size: number): pixi.TextureSource {
  const texture = pixi.TexturePool.getOptimalTexture({ width: size, height: size, resolution: 1 });
  const managed = stage.drawn.stage.last().renderer.texture.managedTextures;

  managed.push(texture.source);
  pixi.TexturePool.returnTexture(texture);

  return texture.source;
}

/**
 * Draws frames until the screen rests, at the clock moment 0.
 *
 * @param stage - The running stage.
 */
function settle(stage: OverlayStage): void {
  stage.drawn.mock.setNow(0);
  stage.frames(6);
}

describe("the pool trim after an overlay closed (F255)", () => {
  it("gives back idle targets below aboveMb at the first rest after the overlay is gone, and keeps a bound one (F187)", async () => {
    const stage = await startOverlayStage();

    running.push(stage);

    const shop = stage.overlay({ dim: 0.56 });

    stage.level(shop, 1, true);
    stage.frames(3);

    const idle = leaveIdleTarget(stage, 512);
    const bound = leaveIdleTarget(stage, 256);
    const group = new pixi.BindGroup({ 0: bound });

    stage.drawn.mock.world.ecs.despawn(shop);
    settle(stage);
    stage.drawn.mock.setNow(999);
    stage.frame();

    expect(idle.destroyed).toBe(false);

    stage.drawn.mock.setNow(1000);
    stage.frame();

    expect(idle.destroyed).toBe(true);
    expect(bound.destroyed).toBe(false);
    group.destroy();
  });

  it("trims nothing at rest while the overlay stays: growth below aboveMb is not worth it", async () => {
    const stage = await startOverlayStage();

    running.push(stage);

    const shop = stage.overlay({ dim: 0.56 });

    stage.level(shop, 1, true);
    stage.frames(3);

    const idle = leaveIdleTarget(stage, 512);

    settle(stage);
    stage.drawn.mock.setNow(5000);
    stage.frame();

    expect(idle.destroyed).toBe(false);
  });
});
