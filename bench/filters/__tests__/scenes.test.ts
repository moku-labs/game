import { readFile } from "node:fs/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { run } from "../../../src/control.ts";
import type { Assets } from "../../../src/index.ts";
import { fakeClock } from "../../../src/testing.ts";
import { diskIo, openPage, type Watched, watch } from "../../../tests/integration/drawn-helpers";
import { benchScene } from "../features/bench/bench.dev";
import { CASE_SCENES, scaleScene, scaleUpScene } from "../features/bench/scenes/cases";
import { PV_SCENES } from "../features/bench/scenes/pv";
import { TRANS_SCENES, TRANSITION_MS, transitionLeave } from "../features/bench/scenes/trans";
import type { Stage } from "../features/bench/scenes/types";
import game from "../index";
import { ARM_SETS, ARMS, PV_ARMS } from "../lib/a26";
import {
  type BenchHost,
  benchFrame,
  createBenchApi,
  createBenchState,
  followAddress
} from "../plugins/bench/api";

/** The bench folder: the manifest and the files of the game. */
const FOLDER = new URL("../", import.meta.url);

/** Every scene the spec and R11 name. */
const EVERY_SCENE = [
  "ballast",
  "slope-0",
  "slope-1",
  "slope-2",
  "slope-4",
  "slope-8",
  "slope-0-mask",
  "slope-1-mask",
  "slope-2-mask",
  "slope-4-mask",
  "slope-8-mask",
  "full",
  "fade",
  "entry",
  "glow",
  "sweep",
  "fog",
  "fog-local",
  "flip",
  "scale",
  "scale-up",
  "lens",
  "promo",
  "rows",
  "rows-live",
  "rest",
  "rows-enter",
  "set-flash",
  "set-grade",
  "set-vignette",
  "set-grade-full",
  "sweep-grade",
  "set-reveal-line",
  "set-reveal-round",
  "set-dissolve",
  "set-shine",
  "set-aura",
  "set-fold",
  "set-pixelate",
  "set-gradient-map",
  "set-wave",
  "set-mirror",
  "set-shadow",
  "set-outline",
  "set-bloom",
  "set-bloom-held",
  "set-bloom-one",
  "sweep-blur",
  "sweep-blur-q4",
  "trans-fade",
  "trans-slide",
  "trans-wipe",
  "trans-iris",
  "trans-dissolve"
] as const;

/** The running game of a test. */
type App = ReturnType<typeof game.screen>["app"];

const running: App[] = [];

afterEach(async () => {
  for (const app of running.splice(0)) await app.stop();

  vi.unstubAllGlobals();
});

/**
 * Starts the bench on the fake page, over Pixi's own objects, and waits for its first scene.
 *
 * @param onPage - Runs once the fake page stands, before the app starts.
 * @returns The app and its frame driver.
 */
async function open(onPage?: () => void): Promise<{ app: App; driver: Watched }> {
  const page = openPage();

  onPage?.();

  const clock = fakeClock(1_000_000);
  const manifest = JSON.parse(
    await readFile(new URL("generated/manifest.json", FOLDER), "utf8")
  ) as Assets.Manifest;
  const { app } = game.screen({
    manifest,
    io: diskIo(FOLDER, manifest),
    renderer: page.renderer,
    clock
  });

  running.push(app);
  await app.start();
  app.flow.run().catch(() => undefined);

  // The fake canvas has no WebGPU context: the picture of a transition cannot be copied, and the engine gives the
  // transition up (the switch itself goes on). The copy is the engine's own test, `renderer/__tests__`.
  Object.assign(page.stage.last().canvas, { getContext: () => undefined });

  const driver = watch(app, page, clock);

  for (let frame = 0; frame < 200 && app.bench.current() === undefined; frame += 1) {
    await driver.frames(1);
  }

  return { app, driver };
}

/** The warnings a run may log: the fake GPU has no texture system, and the bench is over budget on purpose. */
const EXPECTED = new Set([
  "renderer:upload-failed",
  "effects:pass-budget",
  "effects:full-screen-filters"
]);

/**
 * The warnings and errors the app logged, in words, but for the ones a bench is meant to cause.
 *
 * @param app - The app.
 * @returns Their events.
 */
function complaints(app: App): string[] {
  return app.log
    .trace()
    .filter(entry => entry.level === "warn" || entry.level === "error")
    .map(entry => entry.event)
    .filter(event => !EXPECTED.has(event));
}

/** The scenes whose loop turns after 4 s (`scale-up`, `rows-enter`) or whose first step comes at 2 s (`scale`). */
const LONG_LOOPS: ReadonlySet<string> = new Set(["scale", "scale-up", "rows-enter"]);

/**
 * Frames of 16 ms that take a scene once past the turn of its loop: 4.2 s for a long loop, 2.1 s for every other (the
 * longest of them turns at 2 s). The file ran 3–6 minutes when every scene got 4.2 s.
 *
 * @param name - The scene.
 * @returns The frames to step.
 */
function loopFrames(name: string): number {
  return LONG_LOOPS.has(name) ? 260 : 130;
}

describe("every scene", () => {
  // Bug: a scene of the spec is missing from the table, a filter is not registered in the feature,
  // or a tick throws on a stale entity once its loop turns.
  it.each(EVERY_SCENE)("%s mounts, draws and loops without a complaint", async name => {
    const { app, driver } = await open();

    app.bench.show(name, { k: 2 });
    await driver.frames(2);
    expect(app.bench.current()?.scene).toBe(name);
    // Two sprites of the ballast, and the views of the scene on top.
    expect(app.world.ecs.count()).toBeGreaterThan(name === "ballast" ? 1 : 2);

    await driver.frames(loopFrames(name));
    expect(complaints(app)).toEqual([]);
  });

  // Bug: the pv schedule and the pv scenes drift apart: an arm is missing on the phone or never mounts.
  it("the pv schedule names every pv scene, in its order", () => {
    expect(PV_ARMS).toEqual(PV_SCENES.map(scene => scene.name));
    // F126 stage 5: the six `pv-blur-source-*` arms joined the 76.
    expect(PV_ARMS).toHaveLength(82);
  });

  // Bug: a pv arm throws on mount or on its tick, or a filter of it is not in the feature.
  it.each(PV_ARMS)("%s mounts, draws and moves without a complaint", async name => {
    const { app, driver } = await open();

    app.bench.show(name, { k: 0 });
    await driver.frames(40);
    expect(app.bench.current()?.scene).toBe(name);
    expect(complaints(app)).toEqual([]);
  });

  // Bug: a baked arm draws a filter, a resting filter is not kept, or the window's frost is kept: the table compares
  // the wrong things.
  it.each([
    ["pv-glow-baked-move-8", 1],
    ["pv-glow-filter-rest-8", 1],
    ["pv-tilt-mesh-move-8", 1],
    ["pv-blur-filter-rest-8", 9],
    // F126 stage 5: the same eight windows over the picture under `Source()` break no canvas pass.
    ["pv-blur-source-rest-8", 1],
    ["pv-blur-source-move-8", 1],
    ["pv-blur-source-live-8", 1]
  ] as const)("%s draws %i canvas passes", async (name, passes) => {
    const { app, driver } = await open();

    app.bench.show(name, { k: 0 });
    await driver.frames(40);
    expect(app.renderer.stats().canvasPasses).toBe(passes);
  });

  // Bug: the glass set misses an arm of the comparison, or holds another case's.
  it("the glass set holds every pv-blur arm and nothing else", () => {
    expect(ARM_SETS.glass).toEqual(PV_ARMS.filter(arm => arm.startsWith("pv-blur-")));
    expect(ARM_SETS.glass).toEqual(
      expect.arrayContaining([
        "pv-blur-filter-rest-8",
        "pv-blur-baked-rest-8",
        "pv-blur-source-live-1"
      ])
    );
    expect(ARM_SETS.glass).toHaveLength(14);
  });

  // Bug: Pixi is not there yet when the arm mounts, and the mesh arm draws nothing at all.
  it("the mesh arms put a perspective mesh on screen", async () => {
    const { app, driver } = await open();

    app.bench.show("pv-tilt-mesh-rest-8", { k: 0 });
    await driver.frames(2);
    // The full-screen picture and the 8 meshes.
    expect(app.renderer.stats().views).toBe(9);
  });

  // Bug: the schedule of the phone names a scene the table does not have: the arm is lost on the run.
  it("the schedule of the phone names only scenes of the table", async () => {
    const { app } = await open();

    expect(app.bench.names()).toEqual(expect.arrayContaining([...ARMS]));
  });
});

describe("the canvas estimate", () => {
  // Bug: a breaker kept as a picture, or two applies counted as two breaks: the slope's N is wrong.
  it.each([0, 1, 2, 4, 8])("slope-%i gives 1 + N, with and without the mask", async count => {
    const { app, driver } = await open();

    app.bench.show(`slope-${count}`, { k: 0 });
    await driver.frames(3);
    expect(app.renderer.stats().canvasPasses).toBe(1 + count);

    app.bench.show(`slope-${count}-mask`);
    await driver.frames(3);
    expect(app.renderer.stats().canvasPasses).toBe(1 + count);
  });

  // Bug: the full-screen filter is kept as a picture, and its break never shows.
  it("full gives 2", async () => {
    const { app, driver } = await open();

    app.bench.show("full", { k: 0 });
    await driver.frames(3);
    expect(app.renderer.stats().canvasPasses).toBe(2);
  });

  // Bug: the views of the arm before stay on screen and add their breaks to this one.
  it("a new scene leaves nothing of the one before", async () => {
    const { app, driver } = await open();

    app.bench.show("slope-8", { k: 0 });
    await driver.frames(3);
    app.bench.show("slope-0");
    await driver.frames(3);
    expect(app.renderer.stats().canvasPasses).toBe(1);
  });
});

describe("the rows on their shaders", () => {
  // Bug: a kept filter written every frame, or a `cache: false` one, still breaks the canvas pass or costs a filter pass:
  // the A26 line reads 9.
  it("rows and rows-live run no filter pass and no canvas break once their numbers were written", async () => {
    vi.stubGlobal("__MOKU_GAME_AGENT__", true);

    const { app, driver } = await open();

    app.bench.show("rows", { k: 0 });
    await driver.frames(20);

    const entries = app.renderer.sync.debug.why();

    expect(entries).toHaveLength(8);
    expect(entries.every(entry => entry.quad === true)).toBe(true);
    expect(app.renderer.stats().canvasPasses).toBe(1);
    expect(app.renderer.stats().kept.retakes).toBe(0);

    app.bench.show("rows-live");
    await driver.frames(20);

    expect(app.renderer.sync.debug.why().every(entry => entry.quad === true)).toBe(true);
    expect(app.renderer.stats().canvasPasses).toBe(1);
  });

  // Bug: the frame of the entry cannot be told in a row, and the gate on it reads the wrong frame.
  it("rows-enter marks its entry and its leaving", async () => {
    vi.stubGlobal("__MOKU_GAME_AGENT__", true);

    const { app, driver } = await open();

    app.bench.show("rows-enter", { k: 0 });

    expect(app.bench.read().marks).toEqual([]);

    // One turn of writes and rests, and the calm after it.
    await driver.frames(290);

    const [entry, leaving] = app.bench.read().marks;

    expect(entry?.label).toBe("rows-enter entry");
    expect(leaving?.label).toBe("rows-enter leaving");
    expect(leaving?.frame).toBeGreaterThan(entry?.frame ?? 0);
  });

  // Bug: a run of arms drops the held time of its address: the compare on the phone reads a moving value.
  it("an address holds a run of arms, and the next one lets them go", () => {
    const state = createBenchState();
    const host = {
      ecs: { despawnOwnedBy: vi.fn(), spawn: vi.fn(() => 1) },
      screen: () => ({ width: 1, height: 1 }),
      monitor: { frames: () => ({ written: 0 }), mark: vi.fn() },
      stats: () => ({ textureMb: 0, textureMbSplit: { targets: 0 }, kept: { mb: 0 } })
    } as unknown as BenchHost;

    followAddress(state, host, "#arms=ballast&hold=500");

    expect(state.hold).toBe(500);

    state.scene = undefined;
    followAddress(state, host, "#ballast");

    expect(state.hold).toBeUndefined();
  });

  // Bug: the memory an arm added is read against the wrong start: the kept pictures of the arm before count as its own.
  it("a row keeps the memory of its start beside the memory of its end", () => {
    const state = createBenchState();
    const memory = { textureMb: 10, targets: 3, kept: 1 };
    const host = {
      ecs: { despawnOwnedBy: vi.fn(), spawn: vi.fn(() => 1) },
      screen: () => ({ width: 1, height: 1 }),
      monitor: {
        frames: () => ({
          written: 0,
          size: 0,
          capacity: 0,
          newest: -1,
          columns: { frame: new Uint32Array(0) },
          passes: { size: 0 }
        }),
        mark: vi.fn()
      },
      stats: () => ({
        textureMb: memory.textureMb,
        textureMbSplit: { art: 0, targets: memory.targets, kept: memory.kept },
        kept: { mb: memory.kept, pictures: 0, evicted: 0, refused: 0 }
      })
    } as unknown as BenchHost;
    const api = createBenchApi(state, host);

    api.show("ballast", { k: 0 });
    memory.textureMb = 14;
    memory.kept = 4;

    const row = api.read();

    expect(row.before).toEqual({ textureMb: 10, targetsMb: 3, keptMb: 1 });
    expect([row.stats.textureMb, row.stats.keptMb]).toEqual([14, 4]);
  });

  // Bug: the value keeps moving under a compare of pixels.
  it("a held scene writes one number", async () => {
    const state = createBenchState();
    const tick = vi.fn();

    state.mounted = { tick };
    state.hold = 500;
    benchFrame(state, {} as BenchHost, 900);
    benchFrame(state, {} as BenchHost, 933);

    expect(tick.mock.calls).toEqual([[500], [500]]);
  });
});

describe("the ballast", () => {
  // Bug: the ballast adds a break, and the slope is measured on a wrong N.
  it("runs under any scene, K sprites, and adds no canvas pass", async () => {
    const { app, driver } = await open();

    app.bench.show("slope-2", { k: 0 });
    await driver.frames(2);

    const without = app.world.ecs.count();

    app.bench.show("slope-2", { k: 5 });
    await driver.frames(3);
    expect(app.world.ecs.count()).toBe(without + 5);
    expect(app.renderer.stats().canvasPasses).toBe(3);
  });

  // Bug: the ballast is spawned again with every arm: the GPU clock falls between two arms.
  it("stays through a change of arm, and K holds when the next scene names none", async () => {
    const { app, driver } = await open();

    app.bench.show("slope-1", { k: 4 });
    await driver.frames(2);

    const ballast = app.bench.ballast();

    app.bench.show("full");
    await driver.frames(2);
    expect(app.bench.current()?.k).toBe(4);
    expect(app.bench.ballast()).toEqual(ballast);
  });

  // Bug: `#ballast` on a bare address opens an empty screen.
  it("the ballast scene names its own K when none was given", async () => {
    const { app, driver } = await open();

    app.bench.show("full", { k: 0 });
    app.bench.show("ballast");
    await driver.frames(2);
    expect(app.bench.current()?.k).toBeGreaterThan(0);
  });
});

describe("the scene from the address", () => {
  // Bug: the page opens the default scene whatever the address says.
  it("opens the scene of the #token, K with it, and follows a change of the token", async () => {
    const listeners = new Map<string, () => void>();
    const { app, driver } = await open(() => {
      vi.stubGlobal("location", { hash: "#slope-2&k=3" });
      vi.stubGlobal("addEventListener", (name: string, listener: () => void) =>
        listeners.set(name, listener)
      );
      vi.stubGlobal("removeEventListener", () => undefined);
    });

    expect(app.bench.current()).toMatchObject({ scene: "slope-2", k: 3 });

    vi.stubGlobal("location", { hash: "#full" });
    listeners.get("hashchange")?.();
    await driver.frames(1);
    expect(app.bench.current()?.scene).toBe("full");
  });

  // Bug: a typo in the address leaves a dead page with no word.
  it("warns and opens the ballast for a scene the table does not have", async () => {
    const { app } = await open(() => vi.stubGlobal("location", { hash: "#slope-3" }));

    expect(app.bench.current()?.scene).toBe("ballast");
    expect(complaints(app)).toEqual(["bench:unknown-scene"]);
  });

  // Bug: a typo in the editor's command falls silently into another scene.
  it("show throws for a scene the table does not have, and names the known ones", async () => {
    const { app } = await open();

    expect(() => app.bench.show("slope-3")).toThrow(/No scene "slope-3"[\s\S]*slope-4/);
  });
});

describe("the arms", () => {
  // Bug: the arms never turn, or the row of an arm is lost when it ends.
  it("turns the arms on their slot and keeps one row per finished slot", async () => {
    const { app, driver } = await open();

    app.bench.play(["slope-0", "slope-1"], 0.1, 2);
    await driver.frames(4);
    expect(app.bench.current()?.scene).toBe("slope-0");

    await driver.frames(4);
    expect(app.bench.current()?.scene).toBe("slope-1");

    await driver.frames(6);
    expect(app.bench.current()?.scene).toBe("slope-0");
    expect(app.bench.rows().map(row => [row.scene, row.slot, row.k])).toEqual([
      ["slope-0", 0, 2],
      ["slope-1", 1, 2]
    ]);
    expect(app.bench.rows()[1]?.stats.canvasPasses).toBe(2);
  });

  // Bug: a scene picked by hand during a run is overrun by the next turn of the arms.
  it("a scene shown by hand ends the arms", async () => {
    const { app, driver } = await open();

    app.bench.play(["slope-0", "slope-1"], 0.05);
    app.bench.show("full");
    await driver.frames(10);
    expect(app.bench.current()?.scene).toBe("full");
  });
});

describe("the editor", () => {
  // Bug: the command of the editor reaches no scene, or runs in a release build.
  it("switches the scene through its dev command, and refuses in a release build", async () => {
    const { app } = await open();

    await expect(run(app, benchScene, { scene: "full" })).rejects.toThrow();

    vi.stubGlobal("__MOKU_GAME_DEV__", true);
    await run(app, benchScene, { scene: "full", k: 1 });
    expect(app.bench.current()).toMatchObject({ scene: "full", k: 1 });
  });
});

/** What a scene asked of the fake stage: a resolution, or the write of one view. */
type Asked = number | undefined | { entity: number; patch: object };

/**
 * A stage with no views, on a page of resolution 2, that writes down what it is asked.
 *
 * @param asked - Takes what is asked, in order.
 * @returns The stage.
 */
function recordingStage(asked: Asked[]): Stage {
  const views = { spawned: 0 };

  return {
    width: 390,
    height: 844,
    n: undefined,
    spawn: () => {
      views.spawned += 1;

      return views.spawned;
    },
    child: () => 0,
    set: (entity, _component, patch) => {
      asked.push({ entity, patch });
    },
    despawn: () => undefined,
    now: () => 0,
    setResolution: resolution => {
      asked.push(resolution);

      return 2;
    },
    mark: () => undefined,
    perspective: () => undefined,
    scene: () => "bench",
    switchScene: () => true
  };
}

describe("the scale scene", () => {
  // Bug: the steps are absolute, not of the page's resolution, or the last step stays on the next arm.
  it("steps the page's resolution 1, 0.85, 0.75, 0.85 every 2 s, and hands it back when left", () => {
    const asked: Asked[] = [];
    const mounted = scaleScene.mount(recordingStage(asked));

    asked.length = 0;

    for (const elapsed of [0, 1999, 2000, 4000, 6000, 8000]) mounted?.tick?.(elapsed);

    expect(asked).toEqual([2, 1.7, 1.5, 1.7, 2]);
    mounted?.leave?.();
    expect(asked.at(-1)).toBeUndefined();
  });
});

describe("the scale-up scene", () => {
  // Bug: the fill changes with the step up or after it, so the pictures are never taken low and owe
  // nothing at the step up; it changes every frame, so they stay live; or a loop writes the fill the
  // loop before wrote, so nothing changes. A long frame that jumps a mark loses that mark.
  it("changes every picture once a loop, after the step down and before the step up", () => {
    const asked: Asked[] = [];
    const mounted = scaleUpScene.mount(recordingStage(asked));

    asked.length = 0;

    // The frame at 4300 is a long one: the new loop and its fill change arrive in it together.
    for (const elapsed of [0, 299, 300, 1999, 2000, 3999, 4300, 4316, 5999, 6000, 6016]) {
      mounted?.tick?.(elapsed);
    }

    const writes = asked.filter(call => typeof call === "object");
    const everyPicture = Array.from({ length: 40 }, () => "fill");

    expect(asked.map(call => (typeof call === "object" ? "fill" : call))).toEqual([
      1.5,
      ...everyPicture,
      2,
      1.5,
      ...everyPicture,
      2
    ]);
    expect(new Set(writes.slice(0, 40).map(write => write.entity)).size).toBe(40);
    expect(writes[0]?.patch).not.toEqual(writes[40]?.patch);
  });

  // Bug: the low step stays on the next arm.
  it("hands the resolution back when left", () => {
    const asked: Asked[] = [];
    const mounted = scaleUpScene.mount(recordingStage(asked));

    mounted?.tick?.(0);
    mounted?.leave?.();
    expect(asked.at(-1)).toBeUndefined();
  });
});

/**
 * The writes an arm of `Bloom` makes in each of some frames, on a recording stage.
 *
 * @param name - The arm.
 * @param times - The arm's time at each frame, ms.
 * @returns For each frame, its writes: the entity and the patch.
 */
function writesOf(name: string, times: readonly number[]): Array<Array<[number, object]>> {
  const asked: Asked[] = [];
  const mounted = CASE_SCENES.find(scene => scene.name === name)?.mount(recordingStage(asked));

  return times.map(elapsed => {
    asked.length = 0;
    mounted?.tick?.(elapsed);

    return asked.flatMap(call =>
      typeof call === "object" ? [[call.entity, call.patch] as [number, object]] : []
    );
  });
}

describe("the Bloom arms", () => {
  // Bug: the held arm keeps writing its strength, so it measures the moving case and not the kept pictures; it never
  // writes it, so its pictures are the spawn's; or it draws no frame at rest, and there is nothing to measure.
  it("set-bloom-held writes the 12 strengths once, to 0.6, then only moves its small sprite", () => {
    const [first, ...rest] = writesOf("set-bloom-held", [0, 33, 66, 2000]);
    const strengths = (first ?? []).filter(([, patch]) => "strength" in patch);

    expect(new Set(strengths.map(([entity]) => entity)).size).toBe(12);
    expect(strengths.every(([, patch]) => "strength" in patch && patch.strength === 0.6)).toBe(
      true
    );
    expect(first).toHaveLength(13);
    expect(rest.map(frame => frame.map(([, patch]) => Object.keys(patch)))).toEqual([
      [["x"]],
      [["x"]],
      [["x"]]
    ]);
  });

  // Bug: the one arm moves more than one tile, or another tile in each frame, so no tile stays a kept picture.
  it("set-bloom-one writes the strength of one tile in every frame, always the same one", () => {
    const frames = writesOf("set-bloom-one", [0, 33, 66, 2000]);

    expect(frames.map(frame => frame.length)).toEqual([1, 1, 1, 1]);
    expect(new Set(frames.map(frame => frame[0]?.[0])).size).toBe(1);
    expect(frames.every(frame => "strength" in (frame[0]?.[1] ?? {}))).toBe(true);
  });
});

/** What a trans arm asked of a fake stage, in order. */
type TransAsked = { call: string; label?: string; entity?: number };

/**
 * A stage for a `trans-*` arm: it counts the views spawned, answers the gate as told and keeps the clock where the test puts it.
 *
 * @param asked - Takes what is asked, in order.
 * @param gate - The gate of the graph: `false` while shut.
 * @param gate.open - Whether the next answer is taken.
 * @param clock - The game clock.
 * @param clock.ms - The epoch milliseconds.
 * @returns The stage.
 */
function transStage(asked: TransAsked[], gate: { open: boolean }, clock: { ms: number }): Stage {
  let spawned = 0;

  return {
    ...recordingStage([]),
    spawn: () => {
      spawned += 1;
      asked.push({ call: "spawn", entity: spawned });

      return spawned;
    },
    child: () => {
      spawned += 1;
      asked.push({ call: "spawn", entity: spawned });

      return spawned;
    },
    despawn: entity => {
      asked.push({ call: "despawn", entity });
    },
    now: () => clock.ms,
    mark: label => {
      asked.push({ call: "mark", label });
    },
    scene: () => "bench",
    switchScene: () => {
      asked.push({ call: "switch" });

      return gate.open;
    }
  };
}

describe("the trans arms", () => {
  const wipe = TRANS_SCENES.find(scene => scene.name === "trans-wipe");

  // Bug: an arm of the schedule is missing from the table, or two kinds share an arm.
  it("has one arm for each of the five kinds", () => {
    expect(TRANS_SCENES.map(scene => scene.name)).toEqual([
      "trans-fade",
      "trans-slide",
      "trans-wipe",
      "trans-iris",
      "trans-dissolve"
    ]);
  });

  // Bug: the arm on screen measures another kind than its name: the scenes leave with the one the last arm wrote.
  it("makes the scenes leave with the transition of the arm on screen, 400 ms, no veil and no loader", () => {
    for (const scene of TRANS_SCENES) {
      scene.mount(transStage([], { open: true }, { ms: 0 }));

      expect(transitionLeave()).toEqual({
        cover: false,
        loader: false,
        transition: { kind: scene.name.slice("trans-".length), ms: 400 }
      });
    }
  });

  // Bug: the switch is asked for at the arm's first frame, inside the frames the summary drops; or never again after
  // the first turn; or a turn asks twice.
  it("asks for one switch a turn, 300 ms into it, and marks it when the gate took the answer", () => {
    const asked: TransAsked[] = [];
    const mounted = wipe?.mount(transStage(asked, { open: true }, { ms: 0 }));

    asked.length = 0;

    for (const elapsed of [0, 299, 300, 316, 1000, 1299, 1300, 1316]) mounted?.tick?.(elapsed);

    expect(asked).toEqual([
      { call: "switch" },
      { call: "mark", label: "switch" },
      { call: "switch" },
      { call: "mark", label: "switch" }
    ]);
  });

  // Bug: a shut gate (the engine still builds the scene before) loses the turn's switch, or marks a switch that never started.
  it("asks again each frame while the gate is shut, and marks only the answer that was taken", () => {
    const asked: TransAsked[] = [];
    const gate = { open: false };
    const mounted = wipe?.mount(transStage(asked, gate, { ms: 0 }));

    asked.length = 0;
    mounted?.tick?.(400);
    mounted?.tick?.(416);
    expect(asked).toEqual([{ call: "switch" }, { call: "switch" }]);

    gate.open = true;
    asked.length = 0;
    mounted?.tick?.(432);
    mounted?.tick?.(448);
    expect(asked).toEqual([{ call: "switch" }, { call: "mark", label: "switch" }]);
  });

  // Bug: the old room stays under the new one (every turn adds 40 views), the swap is not marked, or the end is marked
  // before the transition's 400 ms are over, or never.
  it("swaps the room whole in the swap, marks it, and marks the end 400 ms later", () => {
    const asked: TransAsked[] = [];
    const clock = { ms: 1000 };
    const mounted = wipe?.mount(transStage(asked, { open: true }, clock));
    const before = asked.filter(entry => entry.call === "spawn").length;

    asked.length = 0;
    mounted?.swapped?.("bench-b");

    const gone = asked.filter(entry => entry.call === "despawn").map(entry => entry.entity);
    const made = asked.filter(entry => entry.call === "spawn").length;

    // Every view of the room that stood is taken off, and a whole room put in its place.
    expect(gone).toEqual(Array.from({ length: before }, (_unused, index) => index + 1));
    expect(made).toBe(before);
    expect(asked.at(-1)).toEqual({ call: "mark", label: "swap" });

    asked.length = 0;
    clock.ms += TRANSITION_MS - 1;
    mounted?.tick?.(0);
    expect(asked.filter(entry => entry.call === "mark")).toEqual([]);

    clock.ms += 1;
    mounted?.tick?.(0);
    mounted?.tick?.(0);
    expect(asked.filter(entry => entry.call === "mark")).toEqual([{ call: "mark", label: "end" }]);
  });
});

describe("a real switch", () => {
  // Bug: the arm never moves the graph: the engine does not switch, so no picture is taken and no swap happens; or the
  // marks come out of order, and the rows cannot be read frame by frame.
  it("trans-wipe switches the engine's scene every turn, and marks switch, swap and end in that order", async () => {
    vi.stubGlobal("__MOKU_GAME_AGENT__", true);

    const { app, driver } = await open();

    app.bench.show("trans-wipe", { k: 0 });
    expect(app.scenes.current()).toBe("bench");

    // 0.3 s in, the first turn asks for the switch; the room of the other scene stands from the swap.
    await driver.frames(60);
    expect(app.scenes.current()).toBe("bench-b");

    // The second turn switches back, and its transition ends 1.75 s in.
    await driver.frames(50);
    expect(app.scenes.current()).toBe("bench");

    expect(app.bench.read().marks.map(mark => mark.label)).toEqual([
      "switch",
      "swap",
      "end",
      "switch",
      "swap",
      "end"
    ]);
    expect(complaints(app)).toEqual([]);
  });

  // Bug: the old room is left on the screen at a swap: the room count grows with every switch.
  it("keeps one room on the screen through the switches", async () => {
    const { app, driver } = await open();

    app.bench.show("trans-fade", { k: 0 });

    // Settled: the first switch is over (0.3 s + its 0.4 s), the scene is the other one.
    await driver.frames(70);
    expect(app.scenes.current()).toBe("bench-b");

    const room = app.world.ecs.count();

    // Settled again after the second switch (1.3 s + 0.4 s), and after the fourth one (3.3 s + 0.4 s).
    await driver.frames(60);
    expect(app.scenes.current()).toBe("bench");
    expect(app.world.ecs.count()).toBe(room);
    await driver.frames(130);
    expect(app.scenes.current()).toBe("bench");
    expect(app.world.ecs.count()).toBe(room);
  });
});
