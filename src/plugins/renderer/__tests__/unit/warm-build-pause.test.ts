import * as pixi from "pixi.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LayerSpec } from "../../../world/types";
import { startWarmRun, type WarmRun } from "../warm-harness";

// ---------------------------------------------------------------------------
// Unit test of the build pause of the pipeline warm-up (F258): no probe is
// drawn while world builds a scene or a warm window (`projection.left()` is
// finite), nor in the first drawn frame after a scene build (the scene's first
// frame); frames keep being asked for while probes wait, so the warm-up goes
// on after the build under `onDemand` too.
// ---------------------------------------------------------------------------

const running: WarmRun[] = [];

afterEach(() => {
  for (const run of running.splice(0)) run.mock.stop();
  vi.restoreAllMocks();
});

/** The owner of the builds of these tests. */
const OWNER = { kind: "plugin", name: "scenes" } as const;

/** The layers of the coming scene. */
const LAYERS: readonly LayerSpec[] = [{ name: "items", sort: "order" }];

/**
 * Starts a renderer with the warm-up on and keeps it for the cleanup.
 *
 * @param config - Config overrides.
 * @param config.onDemand - Draw only frames that change or are asked for.
 * @param config.warm - Probes a frame.
 * @returns The running renderer.
 */
async function started(config: { onDemand?: boolean; warm?: number } = {}): Promise<WarmRun> {
  const run = await startWarmRun(config);

  running.push(run);

  return run;
}

/**
 * Starts a scene build with no projection of its own, as `scenes` does for a node whose views come later.
 *
 * @param run - The running renderer.
 */
function startBuild(run: WarmRun): void {
  expect(run.mock.world.projection.build([], OWNER, LAYERS, 4)).toBe(true);
}

/**
 * The swap of a scene build, as `scenes` makes it.
 *
 * @param run - The running renderer.
 */
function commit(run: WarmRun): void {
  run.mock.world.projection.setLayers(LAYERS);
  run.mock.world.projection.commit();
}

describe("the warm-up while world builds", () => {
  // Bug: a probe compiles a pipeline in a frame the build already fills: the A26 frames over 50 ms on the splash.
  it("draws no probe while a scene build runs, and every frame of the build is asked for under onDemand", async () => {
    const run = await started({ onDemand: true });

    expect(run.frame().probes).toEqual(["sprite"]);

    startBuild(run);

    const during = Array.from({ length: 4 }, () => run.frame());

    expect(during).toEqual(Array.from({ length: 4 }, () => ({ drawn: true, probes: [] })));
    expect(run.mock.modules.demand.frame().reason).toBe("request");
  });

  // Bug: a probe compiles in the scene's first frame, the frame the player sees the new screen in.
  it("draws none in the first frame after a scene build, and resumes in the frame after", async () => {
    const run = await started();

    run.frame();
    startBuild(run);
    run.frames(2);

    expect(run.frame(() => commit(run)).probes).toEqual([]);
    expect(run.frame().probes).toEqual(["sprite"]);
    expect(run.probes).toHaveLength(2);
  });

  // Bug: under onDemand a build that ends with no visible change asks for no frame, and the probes stop for good.
  it("under onDemand, a build that ends with no visible change still resumes the probes", async () => {
    const run = await started({ onDemand: true });

    run.frame();
    startBuild(run);
    run.frames(3);

    const ended = run.frame(() => run.mock.world.projection.discard());

    expect(ended).toEqual({ drawn: true, probes: [] });
    expect(run.frame()).toEqual({ drawn: true, probes: ["sprite"] });
    // The chain of asked frames holds to the end of the queue, then the still screen draws nothing.
    expect(run.frames(30)).toBe(22);
    expect(run.probes).toHaveLength(24);
  });

  // Bug: the end of a warm window is taken for the end of a scene build, and a probe frame is lost at each window.
  it("two back-to-back warm windows lose no probe frame to a skip", async () => {
    const run = await started();
    const budget = { left: Number.POSITIVE_INFINITY };

    vi.spyOn(run.mock.world.projection, "left").mockImplementation(() => budget.left);

    const probesOf = (left: number): string[] => {
      budget.left = left;

      return run.frame().probes;
    };

    expect([probesOf(9), probesOf(Number.POSITIVE_INFINITY)]).toEqual([[], ["sprite"]]);
    expect([probesOf(9), probesOf(Number.POSITIVE_INFINITY)]).toEqual([[], ["sprite"]]);
  });

  // Bug: a filter `effects` hands over in the frame the scene is committed compiles in the scene's first frame.
  it("a filter queued in the frame a scene build ends is not drawn in the scene's first frame", async () => {
    const run = await started({ warm: 8 });

    run.frames(3);
    expect(run.probes).toHaveLength(24);

    startBuild(run);
    run.frames(2);

    const first = run.frame(() => {
      run.mock.api.sync.filters.warm(new pixi.AlphaFilter());
      commit(run);
    });

    expect(first.probes).toEqual([]);
    // Four variants and the plain draw, which rides in the frame of the fourth.
    expect(run.frame().probes).toEqual(["filter", "filter", "filter", "filter", "filter"]);
  });
});
