import vm from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { commands } from "../../../src/plugins/flow/doors/commands";
import { read } from "../../../src/plugins/flow/doors/read";
import { run } from "../../../src/plugins/flow/doors/run";
import { sources } from "../../../src/plugins/flow/doors/sources";
import {
  comparePixels,
  pageCheckpoint,
  pageCompare,
  pageLog,
  pagePause,
  pageReady,
  pageScript,
  pageStart,
  pageStep,
  pageTimings,
  pageVerify
} from "../../../src/visual/page-script";
import type { VisualApp } from "../../../src/visual/types";
import {
  enterPage,
  forgetYielder,
  installCodec,
  pictureOf,
  pngOf,
  startPageGame,
  webpOf
} from "./page";

// ---------------------------------------------------------------------------
// Unit (no browser): the page functions run here against the tiny game, with
// requestAnimationFrame running browser frames of 25 ms unless the game is
// paused, and a fake image codec; the pixel math runs on small RGBA buffers;
// the page script installs in a fresh context
// ---------------------------------------------------------------------------

/** The frame the leg steps: 60 fps, the frame of the headless leg's settle. */
const FRAME_MS = 1000 / 60;

const URL = "http://localhost:3000/";

let stops: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const stop of stops) await stop();
  stops = [];
  vi.unstubAllGlobals();
  // A page loads fresh for every run: the check's read mark never outlives its page.
  Reflect.deleteProperty(globalThis, "__mokuVisualTrace");
  forgetYielder();
});

/**
 * Starts the page game and stops it after the test.
 *
 * @param options - What the renderer reports and captures.
 * @returns The page game.
 */
async function pageGame(options: Parameters<typeof startPageGame>[0] = {}) {
  const started = await startPageGame(options);
  const leave = enterPage();

  stops.push(async () => {
    leave();
    await started.stop();
  });

  return started;
}

/**
 * Puts a game that rests nowhere in the page: running, no gate, at a path.
 *
 * @param run - What `doors.run` does.
 */
function stuckGame(run: () => Promise<unknown> = () => Promise.resolve({})) {
  vi.stubGlobal("game", {
    flow: { state: () => ({ running: true, pending: {}, path: "board/deliver" }) },
    anim: { finishAll: () => {} },
    renderer: { capture: () => Promise.resolve(undefined) }
  });
  vi.stubGlobal("doors", { read: () => ({}), run, sources: {}, commands: {} });
  vi.stubGlobal("requestAnimationFrame", (callback: (time: number) => void) => {
    setTimeout(() => callback(0), 0);

    return 0;
  });
}

/**
 * Builds a row of pixels.
 *
 * @param pixels - The RGBA of each pixel.
 * @returns The picture, one pixel high.
 */
function row(...pixels: number[][]) {
  return { width: pixels.length, height: 1, data: new Uint8ClampedArray(pixels.flat()) };
}

/**
 * Waits until the game has run a number of frames, whoever steps them.
 *
 * @param app - The page game.
 * @param count - How many frames.
 * @returns A promise that settles after the last of them.
 */
function afterFrames(app: VisualApp, count: number): Promise<void> {
  return new Promise(resolve => {
    let left = count;
    const off = app.time.onFrame("signals", () => {
      left -= 1;

      if (left > 0) return;

      off();
      resolve();
    });
  });
}

/**
 * Puts doors in the page whose `restore` first waits for frames, or forever.
 *
 * @param app - The page game.
 * @param frames - How many frames the restore waits; `undefined` waits forever.
 */
function slowRestore(app: VisualApp, frames: number | undefined): void {
  vi.stubGlobal("doors", {
    read,
    sources,
    commands,
    run: (target: VisualApp, command: { id: string }, input: object) => {
      if (command.id !== "game.restore")
        return Reflect.apply(run, undefined, [target, command, input]);
      if (frames === undefined) return new Promise(() => {});

      return afterFrames(app, frames).then(() =>
        Reflect.apply(run, undefined, [target, command, input])
      );
    }
  });
}

/** The restore of a start with 7 coins at Home, as the leg sends it. */
const restore = {
  test: "open-popup",
  where: "the start",
  name: "restore" as const,
  input: { repro: { player: { coins: 7 }, checkpoint: "home", route: [] } },
  settleFrames: 600
};

describe("comparePixels", () => {
  it("finds nothing in two equal pictures, and draws the baseline faded", () => {
    const picture = row([0, 0, 0, 255], [255, 255, 255, 255]);
    const found = comparePixels(picture, row([0, 0, 0, 255], [255, 255, 255, 255]), 24);

    expect(found).toMatchObject({ sameSize: true, differing: 0, total: 2 });
    expect([...found.diff]).toEqual([191, 191, 191, 255, 255, 255, 255, 255]);
  });

  it("lets a channel off by the threshold pass, and counts one off by more, in red", () => {
    const baseline = row([100, 100, 100, 255], [100, 100, 100, 255]);
    const under = comparePixels(baseline, row([124, 100, 100, 255], [100, 76, 100, 255]), 24);
    const over = comparePixels(baseline, row([125, 100, 100, 255], [100, 100, 100, 255]), 24);

    expect(under.differing).toBe(0);
    expect(over.differing).toBe(1);
    expect([...over.diff].slice(0, 4)).toEqual([255, 0, 0, 255]);
    expect([...over.diff].slice(4)).toEqual([216, 216, 216, 255]);
  });

  it("counts the alpha channel as a channel", () => {
    expect(comparePixels(row([0, 0, 0, 255]), row([0, 0, 0, 200]), 24).differing).toBe(1);
  });

  it("refuses pictures of two sizes", () => {
    const found = comparePixels(row([0, 0, 0, 255]), row([0, 0, 0, 255], [0, 0, 0, 255]), 24);

    expect(found).toMatchObject({ sameSize: false, differing: 0, total: 0 });
  });
});

describe("pageReady", () => {
  it("waits for both handles of the page contract", () => {
    expect(pageReady()).toBe(false);

    vi.stubGlobal("game", {});
    expect(pageReady()).toBe(false);

    vi.stubGlobal("doors", {});
    expect(pageReady()).toBe(true);
  });
});

describe("pageStart", () => {
  it("waits for the page's graph to rest at a gate, and answers the renderer's kind", async () => {
    await pageGame({ kind: "webgl" });

    expect(await pageStart({ url: URL, settleFrames: 600 })).toEqual({ ok: true, value: "webgl" });
  });

  it("gives up when the graph never rests at a gate", async () => {
    const { app } = await pageGame({ runGraph: false });
    const answer = await pageStart({ url: URL, settleFrames: 3 });

    expect(answer).toEqual({
      ok: false,
      error: `[game] The page at ${URL} did not rest at a gate in 3 frames.\n  The graph stands at "${app.flow.state().path}"; start the app and run its graph in the dev page.`
    });
  });

  it("answers why when the page has no game and doors", async () => {
    expect(await pageStart({ url: URL, settleFrames: 3 })).toEqual({
      ok: false,
      reason:
        "[game] The page exposes no game and doors.\n  Set globalThis.game and globalThis.doors in the dev page."
    });
  });
});

describe("pageStep", () => {
  it("runs a command through the doors and settles at the next gate", async () => {
    const { app } = await pageGame();

    expect(await pageStart({ url: URL, settleFrames: 600 })).toMatchObject({ ok: true });
    expect(await pageStep(restore)).toEqual({ ok: true, value: undefined });
    expect(read(app, sources.model).player).toEqual({ coins: 7 });

    const tap = { ...restore, where: "step 1 (tap)", name: "tap", input: { key: "open" } } as const;

    expect(await pageStep(tap)).toEqual({ ok: true, value: undefined });
    expect(app.flow.state().pending.gate).toBeDefined();
    expect(app.flow.state().path).not.toBe("home");
  });

  it("taps a popup's button right after the tap that opened it", async () => {
    const { app } = await pageGame();
    const tap = { ...restore, where: "step 1 (tap)", name: "tap", input: { key: "open" } } as const;

    await pageStart({ url: URL, settleFrames: 600 });
    await pageStep(restore);
    await pageStep(tap);

    expect(await pageStep({ ...tap, where: "step 2 (tap)", input: { key: "claim" } })).toEqual({
      ok: true,
      value: undefined
    });
    expect(read(app, sources.model).player).toEqual({ coins: 12 });
  });

  it("answers the reason when the command throws", async () => {
    await pageGame();
    await pageStart({ url: URL, settleFrames: 600 });

    const answer = await pageStep({ ...restore, name: "tap", input: { key: "missing" } });

    expect(answer).toMatchObject({ ok: false });
    expect(answer.ok ? "" : Reflect.get(answer, "reason")).toContain(
      'No element with the key "missing" is on screen.'
    );
  });

  it("answers the settle error that names the test, the step and the path", async () => {
    stuckGame();

    const answer = await pageStep({
      test: "reward-popup",
      where: "step 2 (answer)",
      name: "answer",
      input: { intent: "deliver" },
      settleFrames: 3
    });

    expect(answer).toEqual({
      ok: false,
      error:
        '[game] Visual test "reward-popup", step 2 (answer) did not settle in 3 frames.\n  The graph stands at "board/deliver"; add a step that answers what it waits for.'
    });
  });
});

describe("pagePause", () => {
  const place = { test: "open-popup", where: "the start" };

  it("pauses the game for the leg and steps it to the start time, never more than a frame of 1000/60 at once", async () => {
    const { app } = await pageGame();

    await pageStart({ url: URL, settleFrames: 600 });

    const deltas: number[] = [];
    const from = app.time.snapshot().elapsed;

    app.time.onFrame("input", time => deltas.push(time.delta));

    expect(await pagePause({ ...place, startMs: 1000 })).toEqual({ ok: true, value: 1000 });
    expect(app.lifecycle.reasons()).toEqual(["visual"]);
    expect(app.time.isPaused()).toBe(true);
    expect(app.time.snapshot().elapsed).toBe(1000);
    expect(deltas).toHaveLength(Math.ceil((1000 - from) / FRAME_MS));
    expect(Math.max(...deltas)).toBeLessThanOrEqual(FRAME_MS);
  });

  it("lands on the same game time whatever time the page's own frames left behind", async () => {
    const { app } = await pageGame();

    app.time.step(83.236_666);

    expect(await pagePause({ ...place, startMs: 1000 })).toEqual({ ok: true, value: 1000 });
    expect(app.time.snapshot().elapsed).toBe(1000);
  });

  it("steps to the next multiple of the start time when the page took longer", async () => {
    const { app } = await pageGame();

    app.time.step(1500);

    expect(await pagePause({ ...place, startMs: 1000 })).toEqual({ ok: true, value: 2000 });
  });

  it("answers the reason when the page has no game and doors", async () => {
    expect(await pagePause({ ...place, startMs: 1000 })).toEqual({
      ok: false,
      reason:
        "[game] The page exposes no game and doors.\n  Set globalThis.game and globalThis.doors in the dev page."
    });
  });
});

describe("pageStep while the leg holds the pause", () => {
  it("moves game time only by stepped frames of 1000/60, never by the browser's frames", async () => {
    const { app } = await pageGame();
    const deltas: number[] = [];

    await pageStart({ url: URL, settleFrames: 600 });
    await pagePause({ test: "open-popup", where: "the start", startMs: 1000 });
    app.time.onFrame("input", time => deltas.push(time.delta));

    expect(await pageStep(restore)).toEqual({ ok: true, value: undefined });
    expect(
      await pageStep({ ...restore, where: "step 1 (tap)", name: "tap", input: { key: "open" } })
    ).toEqual({ ok: true, value: undefined });
    expect(deltas.length).toBeGreaterThan(0);
    expect(new Set(deltas)).toEqual(new Set([FRAME_MS]));
    expect(app.time.isPaused()).toBe(true);
  });

  it("keeps the clock where the headless leg's stands through the pause and the steps (F227)", async () => {
    const { app } = await pageGame();

    await pageStart({ url: URL, settleFrames: 600 });
    await pagePause({ test: "open-popup", where: "the start", startMs: 1000 });
    await pageStep(restore);
    await pageStep({ ...restore, where: "step 1 (tap)", name: "tap", input: { key: "open" } });
    await pageStep({
      ...restore,
      where: "step 2 (step)",
      name: "step",
      input: { frames: 60, deltaMs: 16 }
    });

    expect(app.clock.now()).toBe(1000);
  });

  it("steps frames while a command waits for them", async () => {
    const { app } = await pageGame();

    await pageStart({ url: URL, settleFrames: 600 });
    await pagePause({ test: "open-popup", where: "the start", startMs: 1000 });
    slowRestore(app, 3);

    expect(await pageStep(restore)).toEqual({ ok: true, value: undefined });
    expect(read(app, sources.model).player).toEqual({ coins: 7 });
  });

  it("answers the error that names the step when a command does not finish in settleFrames frames", async () => {
    const { app } = await pageGame();

    await pageStart({ url: URL, settleFrames: 600 });
    await pagePause({ test: "open-popup", where: "the start", startMs: 1000 });
    slowRestore(app, undefined);

    expect(await pageStep({ ...restore, settleFrames: 3 })).toEqual({
      ok: false,
      error:
        '[game] Visual test "open-popup", the start did not finish in 3 frames.\n  The graph stands at "home"; the command waits for something the stepped frames never bring.'
    });
  });
});

/** What the cold window of `coldWindow` did, and where its graph stands. */
type ColdWindow = {
  released: boolean;
  uploadsLeft: number;
  postIn: number;
  steps: number;
  stepsWhileLoading: number;
  path: string;
  gate: readonly string[];
};

/**
 * Puts a page in which a window rests at its `ready` gate, `shop/wait` (F248). Its bundle loads in real time until the
 * test sets `released`; its textures then go up in `uploads` stepped frames, and a post waiting for the warm view
 * comes `postIn` stepped frames after that. The frame of the last of them posts `ready`, and the window opens at the
 * gate `shop/close`. The doors read `game.warming` from that.
 *
 * @param uploads - The stepped frames the upload takes once the bundle loaded.
 * @param postIn - The stepped frames the post of `ready` waits for the warm view after the upload.
 * @returns What the page did, and the switch that ends the load.
 */
function coldWindow(uploads: number, postIn = 0): ColdWindow {
  const page: ColdWindow = {
    released: false,
    uploadsLeft: uploads,
    postIn,
    steps: 0,
    stepsWhileLoading: 0,
    path: "shop/wait",
    gate: ["ready"]
  };
  const warming = { id: "game.warming" };
  /**
   * Runs one stepped frame of the page: an upload, or a frame of the warm view, and the post on the last of them.
   */
  const frame = (): void => {
    page.steps += 1;

    if (!page.released) {
      page.stepsWhileLoading += 1;
    } else if (page.uploadsLeft > 0) {
      page.uploadsLeft -= 1;
    } else if (page.postIn > 0) {
      page.postIn -= 1;
    }

    if (page.released && page.uploadsLeft === 0 && page.postIn === 0) {
      page.path = "shop/close";
      page.gate = ["close"];
    }
  };

  vi.stubGlobal("game", {
    flow: { state: () => ({ running: true, pending: { gate: page.gate }, path: page.path }) },
    anim: { finishAll: () => {} },
    renderer: { capture: () => Promise.resolve(undefined) }
  });
  vi.stubGlobal("doors", {
    read: (_game: unknown, source: unknown) =>
      source === warming
        ? {
            loading: page.released ? [] : ["shop"],
            uploading: page.released && page.uploadsLeft > 0 ? ["shop"] : [],
            posting: page.released && page.uploadsLeft === 0 && page.postIn > 0
          }
        : {},
    run: (_game: unknown, command: { id: string }) => {
      if (command.id === "game.step") frame();

      return Promise.resolve({});
    },
    sources: { warming },
    commands: { tap: { id: "game.tap" }, step: { id: "game.step" } }
  });
  vi.stubGlobal("requestAnimationFrame", (callback: (time: number) => void) => {
    setTimeout(() => callback(0), 0);

    return 0;
  });

  return page;
}

/**
 * Waits real time, the browser's frames running.
 *
 * @param ms - How long.
 * @returns A promise that settles after it.
 */
function realTime(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/** The tap that opens the shop window, as the leg sends it. */
const openShop = {
  test: "shop",
  where: "step 1 (tap)",
  name: "tap" as const,
  input: { key: "shop" },
  settleFrames: 600
};

describe("the settle at the ready gate of a cold window (F248)", () => {
  // Bug: the settle counted the graph settled as soon as the gate was set, with the window's bundle still loading;
  // the `ready` post then landed inside whichever later step the disk, the cache and the CPU let it reach.
  it("waits in real time with no frame stepped while the bundle loads, then steps until the gate takes its edge", async () => {
    const page = coldWindow(2);
    const seen = { done: false };
    const answer = pageStep(openShop).then(found => {
      seen.done = true;

      return found;
    });

    await realTime(40);

    expect(seen.done).toBe(false);
    expect(page.steps).toBe(0);

    page.released = true;

    expect(await answer).toEqual({ ok: true, value: undefined });
    expect(page.stepsWhileLoading).toBe(0);
    expect(page.path).toBe("shop/close");
    // Two frames of upload, then one frame more for the ui of the gate: the same count whenever the load ended.
    expect(page.steps).toBe(3);
  });

  // Bug: the settle returned at a gate whose `ready` waits for the warm view (F202): the next step took the edge.
  it("steps on while the post of ready waits for the warm view in work", async () => {
    const page = coldWindow(0, 3);

    page.released = true;

    expect(await pageStep(openShop)).toEqual({ ok: true, value: undefined });
    expect(page.path).toBe("shop/close");
    expect(page.steps).toBe(4);
  });

  // Bug: a bundle that never loads (a file the dev server does not serve) holds the leg forever, or fails it with no
  // name of what it waited for.
  it("answers the error that names the bundle still loading after readyMs, with no frame stepped", async () => {
    const page = coldWindow(2);

    expect(await pageStep({ ...openShop, readyMs: 40 })).toEqual({
      ok: false,
      error:
        '[game] Visual test "shop", step 1 (tap) did not settle: the warm of shop still loads after 0.04 s.\n  The graph stands at "shop/wait"; check that the dev server serves the files of shop.'
    });
    expect(page.steps).toBe(0);
  });
});

/**
 * Counts the browser frames the page asks for from here on.
 *
 * @returns The count, read after the step.
 */
function countFrames(): { frames: number } {
  const counted = { frames: 0 };

  vi.stubGlobal("requestAnimationFrame", (callback: (time: number) => void) => {
    counted.frames += 1;
    setTimeout(() => callback(0), 0);

    return 0;
  });

  return counted;
}

describe("the yield after a stepped frame (F311)", () => {
  // Bug: every stepped frame waited one real frame of the browser (~14 ms), half of a night of the pixel leg, though
  // the paused game moves nothing in it; and a yield that never waits for the browser starves an upload that does.
  it("waits for a browser frame only while the assets owe a ready, and yields a task after every other frame", async () => {
    const page = coldWindow(2);
    const counted = countFrames();

    page.released = true;

    expect(await pageStep(openShop)).toEqual({ ok: true, value: undefined });
    // Three stepped frames: the first leaves an upload owed, the second opens the gate, the third builds its ui.
    expect(page.steps).toBe(3);
    expect(counted.frames).toBe(1);
  });

  // Bug: every yield built a channel and a listener of its own, some 3000 a run.
  it("yields through one channel for the whole page", async () => {
    const page = coldWindow(3);
    const made = { channels: 0 };

    vi.stubGlobal(
      "MessageChannel",
      class extends MessageChannel {
        constructor() {
          super();
          made.channels += 1;
        }
      }
    );
    page.released = true;

    expect(await pageStep(openShop)).toEqual({ ok: true, value: undefined });
    expect(made.channels).toBe(1);
  });

  // Bug: the leg could not tell where the time of a test went, so no later speed-up could be proven.
  it("answers the frames stepped and the time of each phase the page spent", async () => {
    const page = coldWindow(1);

    page.released = true;
    await pageStep(openShop);

    const answer = await pageTimings({ test: "shop", where: "the end" });

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.steps).toBe(page.steps);
    expect(answer.value.frameMs).toBeGreaterThan(0);
    expect(answer.value).toEqual({
      steps: 2,
      commandMs: expect.any(Number),
      stepMs: expect.any(Number),
      frameMs: expect.any(Number),
      loadMs: 0,
      captureMs: 0
    });
  });
});

describe("the check of skipped frames", () => {
  it("turns verifyFrames on, then fails the step after which the page logged a missed frame, with its line", async () => {
    const { app } = await pageGame();

    await pageStart({ url: URL, settleFrames: 600 });

    expect(await pageVerify({ test: "open-popup", where: "the start" })).toEqual({
      ok: true,
      value: undefined
    });
    expect(app.renderer.sync.debug.state().verifyFrames).toBe(true);

    app.log.warn("renderer:missed-frame", { frame: 3, pixels: 120, marked: [5] });

    expect(await pageStep(restore)).toEqual({
      ok: false,
      reason: 'renderer:missed-frame {"frame":3,"pixels":120,"marked":[5]}'
    });
    // The log is read from there on: the next step is clean.
    expect(await pageStep(restore)).toEqual({ ok: true, value: undefined });
  });

  it("fails a checkpoint on a missed mark", async () => {
    installCodec();

    const { app } = await pageGame();

    await pageStart({ url: URL, settleFrames: 600 });
    await pageVerify({ test: "open-popup", where: "the start" });
    app.log.warn("renderer:missed-mark", { entity: 9, label: "Display#9 stove" });

    expect(
      await pageCheckpoint({
        test: "open-popup",
        where: "step 1 (checkpoint)",
        settleFrames: 60,
        finish: true
      })
    ).toEqual({
      ok: false,
      reason: 'renderer:missed-mark {"entity":9,"label":"Display#9 stove"}'
    });
  });

  // A kept picture that no longer matches its live frame shows the player an old screen (spec 23 P13.3).
  it("fails a checkpoint on a stale picture", async () => {
    installCodec();

    const { app } = await pageGame();

    await pageStart({ url: URL, settleFrames: 600 });
    await pageVerify({ test: "open-popup", where: "the start" });
    app.log.warn("renderer:stale-picture", { entity: 12 });

    expect(
      await pageCheckpoint({
        test: "open-popup",
        where: "step 1 (checkpoint)",
        settleFrames: 60,
        finish: true
      })
    ).toEqual({ ok: false, reason: 'renderer:stale-picture {"entity":12}' });
  });

  // Bug: the K5 oracles compare the engine with itself, so a filter broken for good, a warm-up probe that threw inside
  // Pixi, or an oracle whose read failed passed every step in silence (the merge game's lost Glow).
  it.each([
    ["effects:broken", { filter: "effects.glow", reason: "apply" }],
    ["renderer:warm-failed", { subject: "filter", variant: "texture" }],
    ["renderer: pixel read failed", { error: {} }]
  ])("fails a step on %s, an error that no frame oracle can see", async (event, data) => {
    const { app } = await pageGame();

    await pageStart({ url: URL, settleFrames: 600 });
    await pageVerify({ test: "open-popup", where: "the start" });
    app.log.error(event, data);

    expect(await pageStep(restore)).toEqual({
      ok: false,
      reason: `${event} ${JSON.stringify(data)}`
    });
  });

  // Bug: a filter that broke while the page loaded, before the check turned on, is never read: every checkpoint after
  // it is drawn without the filter and passes.
  it("fails the start on an error the page logged before the check turned on", async () => {
    const { app } = await pageGame();

    await pageStart({ url: URL, settleFrames: 600 });
    app.log.warn("renderer:missed-frame", { frame: 2, pixels: 40, marked: [] });
    app.log.error("effects:broken", { filter: "effects.glow", reason: "apply" });

    expect(await pageVerify({ test: "open-popup", where: "the start" })).toEqual({
      ok: false,
      reason: 'effects:broken {"filter":"effects.glow","reason":"apply"}'
    });
  });

  // Bug: the log keeps only its newest lines (@moku-labs/common, F194): a cursor that counts lines stops growing once
  // the oldest are dropped, and every line after it is never read.
  it("fails the step on a missed frame logged after the oldest lines were dropped", async () => {
    const { app } = await pageGame();
    const trace = app.log.trace.bind(app.log);

    await pageStart({ url: URL, settleFrames: 600 });
    for (let line = 0; line < 30; line += 1) app.log.info("game:early", { line });
    await pageVerify({ test: "open-popup", where: "the start" });
    for (let line = 0; line < 50; line += 1) app.log.info("game:line", { line });
    app.log.warn("renderer:missed-frame", { frame: 4, pixels: 9, marked: [] });
    // The trace keeps its newest 20 lines, as a full trace keeps its newest 1000.
    vi.spyOn(app.log, "trace").mockImplementation(() => trace().slice(-20));

    expect(await pageStep(restore)).toEqual({
      ok: false,
      reason: 'renderer:missed-frame {"frame":4,"pixels":9,"marked":[]}'
    });
  });

  it("reads nothing of the log while the check is off", async () => {
    const { app } = await pageGame();

    await pageStart({ url: URL, settleFrames: 600 });
    app.log.warn("renderer:missed-frame", { frame: 3, pixels: 120, marked: [] });

    expect(await pageStep(restore)).toEqual({ ok: true, value: undefined });
  });
});

describe("pageLog", () => {
  const place = { test: "open-popup", where: "the start" };

  // Bug: every read adds a sink, or takes the trace again, so one error is listed once per read.
  it("answers the errors the trace held, then each later one once, and no warning", async () => {
    const { app } = await pageGame();

    app.log.error("game:loading", { key: "a" });

    expect(await pageLog(place)).toEqual({
      ok: true,
      value: [{ event: "game:loading", data: { key: "a" } }]
    });

    app.log.warn("game:slow");
    app.log.error("game:late", { key: "b" });

    expect(await pageLog(place)).toEqual({
      ok: true,
      value: [{ event: "game:late", data: { key: "b" } }]
    });
    expect(await pageLog(place)).toEqual({ ok: true, value: [] });
  });

  // Bug: data that does not serialise throws into the page's own log, or the whole answer is lost on its way out.
  it("keeps an entry whose data does not serialise, with the fields that do", async () => {
    const { app } = await pageGame();
    const loop: Record<string, unknown> = {};
    const { proxy, revoke } = Proxy.revocable({}, {});

    loop.self = loop;
    revoke();
    await pageLog(place);
    app.log.error("game:odd", { key: "c300", id: 7n, loop });
    app.log.error("game:revoked", proxy);

    const answer = await pageLog(place);

    expect(answer).toEqual({
      ok: true,
      value: [
        {
          event: "game:odd",
          data: { key: "c300", id: "7n", loop: "[not plain data]" }
        },
        { event: "game:revoked", data: "[not plain data]" }
      ]
    });
    expect(() => JSON.stringify(answer)).not.toThrow();
  });

  it("answers the reason when the page has no game and doors", async () => {
    expect(await pageLog(place)).toEqual({
      ok: false,
      reason: expect.stringContaining("The page exposes no game and doors.")
    });
  });
});

describe("pageCheckpoint", () => {
  // F87: the page landed every motion at every checkpoint, so a hint that fades out never showed on a snapshot.
  it("keeps the motions running with finish: false: finishAll is not called, the popup still swings", async () => {
    installCodec();

    const { app, game } = await pageGame({ screen: () => pngOf(1, 1) });
    const seen = { landed: 0 };

    vi.stubGlobal("game", {
      ...game,
      anim: {
        ...game.anim,
        finishAll: () => {
          seen.landed += 1;
          app.anim.finishAll();
        }
      }
    });

    await pageStart({ url: URL, settleFrames: 600 });
    await pageStep(restore);
    await pageStep({ ...restore, name: "tap", input: { key: "open" } });

    const answer = await pageCheckpoint({
      test: "open-popup",
      where: "step 2",
      settleFrames: 600,
      finish: false
    });

    expect(answer.ok).toBe(true);
    expect(seen.landed).toBe(0);
    expect(app.anim.active()).toBeGreaterThan(0);
  });

  it("lands every motion, then captures the screen as lossless WebP and reads the state through the doors", async () => {
    installCodec();

    const screen = pngOf(2, 1, index => (index === 0 ? [200, 20, 30, 255] : [10, 20, 30, 255]));
    const { app, game } = await pageGame({ screen: () => screen });
    const seen: { landed?: number } = {};

    vi.stubGlobal("game", {
      ...game,
      anim: {
        ...game.anim,
        finishAll: () => {
          seen.landed = app.anim.active();
          app.anim.finishAll();
        }
      }
    });

    await pageStart({ url: URL, settleFrames: 600 });
    await pageStep(restore);
    await pageStep({ ...restore, name: "tap", input: { key: "open" } });

    const answer = await pageCheckpoint({
      test: "open-popup",
      where: "step 2",
      settleFrames: 600,
      finish: true
    });

    expect(seen.landed).toBeGreaterThan(0);
    expect(app.anim.active()).toBe(0);
    expect(answer).toMatchObject({
      ok: true,
      value: { state: { path: app.flow.state().path, player: { coins: 7 } } }
    });

    const shot = answer.ok ? (answer.value.screen ?? "") : "";

    expect(shot.startsWith("data:image/webp;base64,")).toBe(true);
    expect(pictureOf(shot)).toEqual(pictureOf(screen));
    expect(Object.keys(answer.ok ? answer.value.state : {}).toSorted()).toEqual([
      "path",
      "player",
      "rng",
      "session"
    ]);
  });

  it("answers the reason when the capture throws", async () => {
    await pageGame({
      screen: () => {
        throw new Error("Pixi could not read the frame.");
      }
    });
    await pageStart({ url: URL, settleFrames: 600 });

    expect(
      await pageCheckpoint({ test: "t", where: "step 1", settleFrames: 600, finish: true })
    ).toEqual({
      ok: false,
      reason: "Pixi could not read the frame."
    });
  });

  it("answers the settle error when the graph does not rest", async () => {
    stuckGame();

    const answer = await pageCheckpoint({
      test: "t",
      where: "step 1 (checkpoint)",
      settleFrames: 2,
      finish: true
    });

    expect(answer).toMatchObject({ ok: false });
    expect(answer.ok ? "" : Reflect.get(answer, "error")).toContain("did not settle in 2 frames");
  });
});

describe("pageCompare", () => {
  const place = { test: "t", where: "step 1 (checkpoint)", threshold: 24 };

  it("answers same-size pictures with no diff picture when nothing differs", async () => {
    installCodec();

    const answer = await pageCompare({ ...place, expected: webpOf(2, 2), actual: webpOf(2, 2) });

    expect(answer).toEqual({ ok: true, value: { sameSize: true, differing: 0, total: 4 } });
  });

  it("answers the count and a lossless WebP diff picture, red where the pixels differ", async () => {
    installCodec();

    const changed = webpOf(2, 1, index => (index === 1 ? [200, 20, 30, 255] : [10, 20, 30, 255]));
    const answer = await pageCompare({ ...place, expected: webpOf(2, 1), actual: changed });

    expect(answer).toMatchObject({ ok: true, value: { sameSize: true, differing: 1, total: 2 } });

    const diff = answer.ok ? answer.value.diff : undefined;

    expect(diff?.startsWith("data:image/webp;base64,")).toBe(true);
    expect(pictureOf(diff ?? "").data).toEqual([194, 196, 199, 255, 255, 0, 0, 255]);
  });

  it("answers the reason when the browser encodes no WebP", async () => {
    installCodec({ encodes: "image/png" });

    const changed = webpOf(1, 1, () => [200, 20, 30, 255]);
    const answer = await pageCompare({ ...place, expected: webpOf(1, 1), actual: changed });

    expect(answer).toEqual({
      ok: false,
      reason: "The browser does not encode WebP: it answered image/png."
    });
  });

  it("answers sameSize false for pictures of two sizes", async () => {
    installCodec();

    const answer = await pageCompare({ ...place, expected: webpOf(2, 2), actual: webpOf(2, 1) });

    expect(answer).toEqual({ ok: true, value: { sameSize: false, differing: 0, total: 0 } });
  });

  it("answers the reason when the browser gives no 2D context", async () => {
    installCodec();
    vi.stubGlobal(
      "OffscreenCanvas",
      class {
        getContext() {
          // eslint-disable-next-line unicorn/no-null -- the DOM answers null when there is no 2D context
          return null;
        }
      }
    );

    const answer = await pageCompare({ ...place, expected: webpOf(1, 1), actual: webpOf(1, 1) });

    expect(answer).toEqual({
      ok: false,
      reason: "The browser gave no 2D context for an OffscreenCanvas."
    });
  });

  it("answers the reason when a picture does not decode", async () => {
    installCodec();
    vi.stubGlobal("createImageBitmap", () =>
      Promise.reject(new Error("The source image could not be decoded."))
    );

    const answer = await pageCompare({ ...place, expected: webpOf(1, 1), actual: webpOf(1, 1) });

    expect(answer).toEqual({ ok: false, reason: "The source image could not be decoded." });
  });
});

describe("pageScript", () => {
  it("installs every page function in a fresh context, where one sent alone still runs", async ctx => {
    ctx.skip(
      /\bcov_\w+\(/u.test(String(pageStep)),
      "coverage instruments the page functions, so they cannot leave this process"
    );

    const context = vm.createContext({
      setTimeout,
      performance,
      MessageChannel,
      requestAnimationFrame: (callback: (time: number) => void) => setTimeout(() => callback(0)),
      game: {
        flow: { state: () => ({ running: true, pending: { gate: "home" }, path: "home" }) },
        anim: {},
        renderer: {},
        log: {
          trace: () => [{ level: "error", event: "game:late", data: { keys: ["a"], id: 7n } }],
          addSink: () => {}
        }
      },
      doors: { read: () => ({}), run: () => Promise.resolve({}), sources: {}, commands: {} }
    });

    vm.runInContext(pageScript(), context);

    for (const name of [
      "pageReady",
      "pageStart",
      "pagePause",
      "pageStep",
      "pageCheckpoint",
      "pageCompare"
    ]) {
      expect(typeof context[name]).toBe("function");
    }

    // Playwright sends the one function a call names, by its source: it finds the others there.
    const step = vm.runInContext(`(${String(pageStep)})`, context);

    expect(await step({ ...restore, settleFrames: 3 })).toEqual({ ok: true, value: undefined });
    expect(vm.runInContext("pageReady()", context)).toBe(true);

    // The log, read by its source alone, as Playwright sends it.
    const log = vm.runInContext(`(${String(pageLog)})`, context);

    expect(await log(restore)).toMatchObject({
      ok: true,
      value: [{ event: "game:late", data: { keys: ["a"], id: "7n" } }]
    });
  });
});
