import * as pixi from "pixi.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { flowPlugin } from "../../../flow";
import type { EnterCallback, NodeInfo } from "../../../flow/runner/types";
import { Layer } from "../../../world/ecs/define";
import type { LayerSpec } from "../../../world/types";
import { Sprite, Transform } from "../../components";
import { stopWarm } from "../../sync/warm";
import { createShotRenderer, settle } from "../shots-gpu";
import { startWarmRun, type WarmRun } from "../warm-harness";

// ---------------------------------------------------------------------------
// Unit test of the wait for the first screen (F281): on a cold iPhone every
// program holds the GPU queue ~0.6 s, so before the first screen only the
// sprite and the text compile. The rest, and the two filters of `shots`,
// follow it; nothing is dropped, and the wait always ends.
// ---------------------------------------------------------------------------

const running: WarmRun[] = [];

afterEach(() => {
  for (const run of running.splice(0)) run.mock.stop();
});

const OWNER = { kind: "plugin", name: "scenes" } as const;

const LAYERS: readonly LayerSpec[] = [{ name: "items", sort: "order" }];

/** A tiny BMFont in the text format: one glyph, "0". */
const FONT = [
  'info face="probe" size=32',
  "common lineHeight=32 base=26 scaleW=64 scaleH=64 pages=1",
  'page id=0 file="probe.png"',
  "chars count=1",
  "char id=48 x=0 y=0 width=16 height=16 xoffset=0 yoffset=0 xadvance=16 page=0 chnl=15"
].join("\n");

/** Every content subject with the text, drawn in each of its targets (the text in a fifth). */
const ALL = [
  "sprite",
  "text",
  "sprite-add",
  "sprite-screen",
  "graphics",
  "particles-normal",
  "particles-add"
];

/**
 * Starts a renderer that has shown nothing yet, with a font installed.
 *
 * @param onDemand - Draw only frames that change or are asked for.
 * @returns The running renderer.
 */
async function started(onDemand = false): Promise<WarmRun> {
  const run = await startWarmRun({ onDemand }, undefined, false);

  running.push(run);
  run.mock.api.sync.fonts.install("ui.fonts.probe", FONT, pixi.Texture.WHITE as never);

  return run;
}

/**
 * Builds and commits a scene with no view, as `scenes` does: four frames of build, then its first frame.
 *
 * @param run - The running renderer.
 * @returns The probes of the scene's first frame.
 */
function showScene(run: WarmRun): string[] {
  expect(run.mock.world.projection.build([], OWNER, LAYERS, 4)).toBe(true);
  run.frames(4);

  return run.frame(() => {
    run.mock.world.projection.setLayers(LAYERS);
    run.mock.world.projection.commit();
  }).probes;
}

/**
 * The subjects of the probes drawn, each once, in order.
 *
 * @param run - The running renderer.
 * @returns The subjects.
 */
function subjects(run: WarmRun): string[] {
  return [...new Set(run.probes)];
}

describe("the warm-up before the first screen", () => {
  // Bug: graphics and particles compile before the splash, 634 and 612 ms of nothing on an iPhone (F281).
  it("draws the sprite and the text alone, and the rest after the scene's first frame", async () => {
    const run = await started();

    run.frames(30);
    expect(subjects(run)).toEqual(["sprite", "text"]);

    expect(showScene(run)).toEqual([]);
    expect(subjects(run)).toEqual(["sprite", "text"]);

    run.frames(40);
    expect(subjects(run)).toEqual(ALL);
  });

  // Bug: the wait drops a draw, or the progress or `warming()` ends early and a compile lands in play.
  it("keeps the count of draws and `warming()` to the same end", async () => {
    const run = await started();

    run.frames(30);
    expect(run.mock.api.sync.warming()).toBe(true);
    expect(run.progress().at(-1)).toEqual({ done: 9, total: 29 });

    showScene(run);
    run.frames(40);
    expect(run.mock.api.sync.warming()).toBe(false);
    expect(run.progress().at(-1)).toEqual({ done: 29, total: 29 });
    expect(run.probes).toHaveLength(29);
  });

  // Bug: a filter handed over before the splash compiles ahead of it, or is answered without a draw.
  it("holds a filter too, and answers it after its draws", async () => {
    const run = await started();
    let answer: boolean | undefined;

    run.mock.api.sync.filters.warm(new pixi.AlphaFilter()).then(warmed => {
      answer = warmed;
    });
    run.frames(30);
    await settle();
    expect(run.probes).not.toContain("filter");
    expect(answer).toBeUndefined();

    showScene(run);
    run.frames(40);
    await settle();
    expect(answer).toBe(true);
  });

  // Bug: a game with no scene never warms, or `ready` in its first node rests for good; or a still screen stops asking.
  it("ends by itself without a screen, also under onDemand", async () => {
    const run = await started(true);

    run.frames(100);
    expect(subjects(run)).toEqual(["sprite", "text"]);

    run.frames(80);
    expect(subjects(run)).toEqual(ALL);
    expect(run.mock.api.sync.warming()).toBe(false);
  });

  // Bug: a screen shown without a scene build (a restore, a block swap) waits out the cap, or compiles in its own frame.
  it("opens with a view no build made, and draws nothing in that view's first frame", async () => {
    const run = await started();

    run.frames(30);
    run.mock.world.ecs.spawn(OWNER, [
      Layer({ name: "items" }),
      Transform(),
      Sprite({ texture: "ui.probe" })
    ]);
    expect(run.frame().probes).toEqual([]);

    expect(run.frame().probes).toEqual(["sprite-add"]);
  });

  // Bug: the start after a stop finds the wait open, and a page that starts the game again compiles before its splash.
  it("waits again after a stop", async () => {
    const run = await started();

    showScene(run);
    stopWarm(run.mock.ctx.state.sync);

    expect(run.mock.ctx.state.sync.warm).toMatchObject({ open: false, heldFrames: 0 });
  });

  // Bug: a Pixi that cannot build the probes holds the shots for good in a game with no screen.
  it("ends when the warm-up is abandoned", async () => {
    const run = await startWarmRun({}, "ParticleContainer", false);

    running.push(run);
    run.frame();

    expect(run.mock.modules.sync.holding()).toBe(false);
  });

  // Bug: a restore waits for a first screen that stood long ago, and a game without views compiles in play.
  it("does not wait again after a restore", async () => {
    const run = await started();

    showScene(run);
    run.frames(60);
    run.mock.modules.sync.rebuildAll();
    run.probes.length = 0;
    run.frames(40);

    expect(subjects(run)).toEqual(ALL);
  });
});

/**
 * Enters a node as the loop of `flow` does, at its "scene" stage.
 *
 * @param run - The running renderer.
 * @param node - What differs from a rest without a scene.
 * @param mode - How the graph runs.
 */
function enter(run: WarmRun, node: Partial<NodeInfo>, mode: "live" | "fast" = "live"): void {
  const onEnter = vi.mocked(run.mock.ctx.require(flowPlugin).onEnter);
  const callback: EnterCallback | undefined = onEnter.mock.calls.find(
    ([stage]) => stage === "scene"
  )?.[1];
  const gate: NodeInfo = {
    path: "gate",
    flow: "main",
    node: "gate",
    rest: true,
    over: false,
    checkpoint: false,
    barrier: false
  };

  expect(callback).toBeDefined();
  callback?.({ ...gate, ...node }, { mode, signal: new AbortController().signal });
}

describe("the nodes of the graph", () => {
  it("end the wait at a live rest without a scene", async () => {
    const run = await started();

    expect(run.mock.modules.sync.holding()).toBe(true);
    enter(run, {});
    expect(run.mock.modules.sync.holding()).toBe(false);
  });

  // Bug: any node entered on the way to the splash ends the wait, and the splash stands behind graphics again.
  it.each<[string, Partial<NodeInfo>, "live" | "fast"]>([
    ["a rest on its scene", { scene: "splash" }, "live"],
    ["a transit without a scene", { rest: false }, "live"],
    ["a rest without a scene on a fast walk", {}, "fast"]
  ])("keep it at %s", async (_name, node, mode) => {
    const run = await started();

    enter(run, node, mode);
    expect(run.mock.modules.sync.holding()).toBe(true);
  });
});

describe("the shot filters", () => {
  // Bug: the two filters compile before the first frame, ahead of the splash's own programs (F281).
  it("compile after the first screen's frame, once", async () => {
    const { mock, gpu } = createShotRenderer({ warm: 1 });

    await mock.start();
    // The frames of the wait, without the probes: the fake Pixi builds none, which ends the wait.
    mock.modules.shots.after(true);
    expect(gpu().compiles).toHaveLength(0);

    mock.ctx.state.sync.warm.open = true;
    mock.runPhase("render");
    mock.runPhase("render");
    expect(gpu().compiles).toHaveLength(2);
    mock.stop();
  });

  // Bug: a compile due on a device that went starts twice, or never, on the restored one.
  it("are due again on the new device when the first one is lost before the screen", async () => {
    const { mock, gpus } = createShotRenderer({ warm: 1 });

    await mock.start();
    mock.modules.shots.forget();
    mock.ctx.state.sync.warm.open = true;
    mock.runPhase("render");
    expect(gpus.flatMap(gpu => gpu.compiles)).toHaveLength(0);

    mock.modules.shots.start();
    expect(gpus.flatMap(gpu => gpu.compiles)).toHaveLength(2);
    mock.stop();
  });

  // Bug: with the warm-up off there is no wait to end, and the filters never compile.
  it("compile at the start with `warm: 0`", async () => {
    const { mock, gpu } = createShotRenderer({ warm: 0 });

    await mock.start();
    expect(gpu().compiles).toHaveLength(2);
    mock.stop();
  });
});
