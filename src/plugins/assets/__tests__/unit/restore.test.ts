import { describe, expect, it } from "vitest";
import { withDeps } from "../../lifecycle";
import { noteLoss, stepRestore } from "../../restore";
import { loadBundle } from "../../tiers";
import { createMockAssets, manifestOf } from "./mock-assets";

// ---------------------------------------------------------------------------
// F293: after a lost GPU device, the bundles with pictures are loaded again once the renderer draws: their freed images
// (F189) cannot go onto the new device. One field read a frame otherwise.
// ---------------------------------------------------------------------------

const manifest = manifestOf({
  boot: { feature: "ui", tier: "boot", keys: ["ui.logo"] },
  board: { feature: "board", tier: "scene", keys: ["board.cell"] },
  sounds: { feature: "board", tier: "scene", keys: ["board.chime"] }
});

/**
 * Lets the microtask queue and the fake fetches run.
 *
 * @returns A promise that resolves after the queue drained.
 */
function tick(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0));
}

/**
 * Starts the plugin with the boot and board bundles loaded, and `sounds` loaded with no picture left in it.
 *
 * @returns The mock and its domain context.
 */
async function loaded() {
  const mock = createMockAssets({ manifest });

  mock.connect();
  await mock.start();

  const ctx = withDeps(mock.ctx);

  await loadBundle(ctx, "board", undefined, "request");
  await loadBundle(ctx, "sounds", undefined, "request");

  // A bundle of sounds alone: nothing of it is on the GPU.
  const sounds = ctx.state.records.get("sounds");

  sounds?.textures.clear();
  sounds?.pages.clear();
  mock.renderer.ready = true;

  return { mock, ctx };
}

describe("assets after a lost device (F293)", () => {
  // Bug: the bundles reload while the renderer is still lost: their textures are made on no device, and the restore
  // after it draws the freed pictures transparent.
  it("waits for the renderer to draw again, then loads every bundle with pictures again, once", async () => {
    const { mock, ctx } = await loaded();
    const before = ctx.state.records.get("board")?.textures.get("board.cell");

    mock.renderer.ready = false;
    noteLoss(ctx.state);
    stepRestore(ctx);
    await tick();

    expect(ctx.state.records.get("board")?.textures.get("board.cell")).toBe(before);

    mock.renderer.ready = true;
    stepRestore(ctx);
    await tick();

    const after = ctx.state.records.get("board")?.textures.get("board.cell");

    expect(after).toBeDefined();
    expect(after).not.toBe(before);
    expect(ctx.state.records.get("boot")?.status).toBe("loaded");
    expect(ctx.state.reloadAfterLoss).toBe(false);

    stepRestore(ctx);
    await tick();

    expect(ctx.state.records.get("board")?.textures.get("board.cell")).toBe(after);
  });

  // Bug: a bundle of sounds alone was unloaded and fetched again after a loss: the music it holds stopped.
  it("leaves a bundle with no picture alone", async () => {
    const { mock, ctx } = await loaded();
    noteLoss(ctx.state);
    stepRestore(ctx);
    await tick();

    const unloaded = mock.emitted
      .filter(entry => entry.name === "assets:bundle-unloaded")
      .map(entry => (entry.payload as { bundle: string }).bundle);

    expect(unloaded).toContain("board");
    expect(unloaded).not.toContain("sounds");
  });

  // Bug: a headless game (no io) noted the loss and reloaded bundles it never loaded.
  it("notes nothing headless", () => {
    const mock = createMockAssets({ manifest });
    const ctx = withDeps(mock.ctx);

    noteLoss(ctx.state);

    expect(ctx.state.reloadAfterLoss).toBe(false);
  });
});
