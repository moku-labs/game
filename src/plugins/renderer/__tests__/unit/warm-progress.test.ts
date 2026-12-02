import * as pixi from "pixi.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startWarmRun, type WarmRun } from "../warm-harness";

// ---------------------------------------------------------------------------
// Unit test of `renderer:warm-progress` (F258): at most one event per drawn
// frame, sent by the warm-up step when `done` or `total` changed; none while
// both stand, none with `renderer.warm: 0`; a failed or abandoned run sends
// `done === total`; a restore sends the new run's numbers. And `warming()`
// ends after a lost device whose hand-over settles late.
// ---------------------------------------------------------------------------

const running: WarmRun[] = [];

afterEach(() => {
  for (const run of running.splice(0)) run.mock.stop();
  vi.restoreAllMocks();
});

/**
 * Starts a renderer with the warm-up on and keeps it for the cleanup.
 *
 * @param warm - Probes a frame.
 * @param without - A class the module lacks.
 * @returns The running renderer.
 */
async function started(warm = 1, without?: string): Promise<WarmRun> {
  const run = await startWarmRun({ warm }, without);

  running.push(run);

  return run;
}

describe("renderer:warm-progress", () => {
  // Bug: a bar that jumps or stalls: an event per probe instead of per frame, or one on a frame that drew nothing.
  it("sends one event per frame that changed a number, and none on a frame that changed none", async () => {
    const run = await started();

    expect(run.frames(24)).toBe(24);
    expect(run.progress()).toEqual(
      Array.from({ length: 24 }, (_, index) => ({ done: index + 1, total: 24 }))
    );

    expect(run.frames(3)).toBe(3);
    expect(run.progress()).toHaveLength(24);

    run.mock.api.sync.filters.warm(new pixi.AlphaFilter());
    run.frame();
    expect(run.progress().at(-1)).toEqual({ done: 25, total: 29 });
  });

  // Bug: a game that turned the warm-up off gets a bar stuck at 0 of 0.
  it("sends none with warm: 0", async () => {
    const run = await started(0);

    run.mock.api.sync.filters.warm(new pixi.AlphaFilter()).catch(() => undefined);
    run.frames(5);

    expect(run.progress()).toEqual([]);
  });

  // Bug: a run that ended on a throw leaves the bar short of full for ever.
  it("a failed run sends its final done === total, then nothing", async () => {
    const run = await started(8);
    const broken = new pixi.AlphaFilter();

    run.stage.last().renderer.watchers.push(call => {
      if (call.container.label !== "renderer.warm") return;
      if (call.container.children[0]?.filters?.[0] === broken) throw new Error("no pipeline");
    });
    run.mock.api.sync.filters.warm(broken).catch(() => undefined);
    run.frames(4);

    expect(run.progress()).toEqual([
      { done: 8, total: 29 },
      { done: 16, total: 29 },
      { done: 24, total: 29 },
      { done: 29, total: 29 }
    ]);

    run.frames(2);
    expect(run.progress()).toHaveLength(4);
  });

  // Bug: a trimmed Pixi ends the warm-up silently and the bar waits at 0.
  it("an abandoned probe tree sends done === total", async () => {
    const run = await started(1, "ParticleContainer");

    run.frames(3);

    expect(run.progress()).toEqual([{ done: 24, total: 24 }]);
  });

  // Bug: the bar of a restored device keeps the old run's full numbers while the new probes are drawn.
  it("a restore sends the new run's numbers", async () => {
    const run = await started(8);

    run.frames(3);
    expect(run.progress().at(-1)).toEqual({ done: 24, total: 24 });

    run.mock.modules.sync.forget();
    run.mock.modules.sync.rebuildAll();
    run.frame();

    expect(run.progress().at(-1)).toEqual({ done: 8, total: 24 });
  });

  // Bug: a device lost while effects' checks run, and their late hand-over, leave `warming()` true for good.
  it("warming() ends after a device lost with an expect() token open and checks settling late", async () => {
    const run = await started(8);
    const handedOver = run.mock.api.sync.filters.expect();

    run.frames(3);
    expect(run.mock.api.sync.warming()).toBe(true);

    // What the host's loss and restore run: the old tree goes, the new one is built.
    run.mock.modules.sync.forget();
    expect(run.mock.api.sync.warming()).toBe(false);

    run.mock.modules.sync.rebuildAll();
    run.frames(3);
    expect(run.mock.api.sync.warming()).toBe(true);

    // The checks settle late: effects hands its filter over, then releases its token.
    run.mock.api.sync.filters.warm(new pixi.AlphaFilter());
    handedOver();
    expect(run.mock.api.sync.warming()).toBe(true);

    run.frame();
    expect(run.mock.api.sync.warming()).toBe(false);
  });
});
