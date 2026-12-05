/* eslint-disable unicorn/no-null -- a log line is JSON: a moment that never came is null. */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Api as FlowApi } from "../../../flow/types";
import { FETCH_CAP_MS, PREFIX_CAP_MS, RUN_CAP_MS } from "../../pipelines/runner";
import type { Config } from "../../types";
import { createMockRenderer, type MockRenderer } from "../mock-renderer";
import {
  fixtureFile,
  type PageOptions,
  type PipelinesPage,
  pipelinesPage,
  settlePage
} from "../pipelines-harness";

// ---------------------------------------------------------------------------
// Unit (F258, R5): the runner of the pipeline Worker, over the mock renderer with a fake Worker and a fake fetch.
// It tries only on a page that can run the Worker and a file of this build and canvas; it ends every run once, with
// the Worker terminated and one `renderer:pipelines` line; a failed start, an inert host, another Pixi and a WebGL
// fallback end it; its caps count visible time only; a stop terminates it.
// ---------------------------------------------------------------------------

const opened: MockRenderer[] = [];

afterEach(() => {
  for (const mock of opened.splice(0)) mock.stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/**
 * Stops a renderer a test opened, once: the cleanup stops the others.
 *
 * @param mock - The renderer.
 */
function stop(mock: MockRenderer): void {
  opened.splice(opened.indexOf(mock), 1);
  mock.stop();
}

/** A renderer with the warm-up on, the page of a game that ships the fixture, not started. */
type Page = { mock: MockRenderer; page: PipelinesPage };

/**
 * Makes the renderer and its page.
 *
 * @param options - What the page serves and has.
 * @param config - Renderer config overrides; `warm: 1` unless given.
 * @param kind - The backend the fake Pixi reports.
 * @returns The renderer and the page.
 */
function open(
  options: PageOptions = {},
  config: Partial<Config> = {},
  kind: "webgpu" | "webgl" = "webgpu"
): Page {
  const mock = createMockRenderer({ config: { warm: 1, ...config }, kind });

  opened.push(mock);

  return { mock, page: pipelinesPage(mock, options) };
}

/**
 * Makes the renderer, starts it and lets the fetch and the parse run.
 *
 * @param options - What the page serves and has.
 * @param config - Renderer config overrides.
 * @returns The started renderer and the page.
 */
async function started(options: PageOptions = {}, config: Partial<Config> = {}): Promise<Page> {
  const opening = open(options, config);

  await opening.mock.start();
  await settlePage();

  return opening;
}

/**
 * Makes the renderer with a Pixi load the test lets go, starts it and lets the Worker be made: the host is not up yet.
 *
 * @param options - What the page serves and has.
 * @param kind - The backend the fake Pixi reports.
 * @param failInit - The application's init rejects (the unsupported screen).
 * @returns The renderer, the page, the start's promise and the gate of the Pixi load.
 */
async function beforeReady(
  options: PageOptions = {},
  kind: "webgpu" | "webgl" = "webgpu",
  failInit = false
): Promise<Page & { starting: Promise<void>; load(): void }> {
  const gate = Promise.withResolvers<void>();
  const mock = createMockRenderer({ config: { warm: 1 }, kind, failInit });

  opened.push(mock);

  const module = mock.pixi.module;

  Object.assign(mock.ctx.config, { loadPixi: () => gate.promise.then(() => module) });

  const page = pipelinesPage(mock, options);
  const starting = mock.start();

  await settlePage();

  return { mock, page, starting, load: () => gate.resolve() };
}

/**
 * The `renderer:pipelines` lines logged, at either level.
 *
 * @param mock - The renderer.
 * @returns `[level, detail]` of each.
 */
function lines(mock: MockRenderer): Array<[string, unknown]> {
  const of = (level: "info" | "warn"): Array<[string, unknown]> =>
    vi
      .mocked(mock.log[level])
      .mock.calls.filter(([message]) => message === "renderer:pipelines")
      .map(([, detail]) => [level, detail]);

  return [...of("info"), ...of("warn")];
}

describe("the runner tries only where the Worker can run", () => {
  // Bug: a page that cannot run the Worker (or records the programs) still fetches and holds its probes.
  it.each<[string, PageOptions, Partial<Config>]>([
    ["a page without an engine id", { engine: undefined }, {}],
    ["a page that ships no file (__MOKU_GAME_PIPELINES__ false)", { ships: false }, {}],
    ["a recording page", { search: "?record-pipelines" }, {}],
    ["warm: 0", {}, { warm: 0 }],
    ["the WebGL preference", {}, { preference: "webgl" }],
    ["a page without navigator.gpu", { gpu: false }, {}],
    ["a page without Worker", { worker: "none" }, {}]
  ])("stays none on %s: no fetch, no Worker, no hold", async (_name, options, config) => {
    const { mock, page } = await started(options, config);

    expect(mock.ctx.state.pipelines.state).toBe("none");
    expect(mock.ctx.state.pipelines.holding).toBe(false);
    expect(page.fetched).toEqual([]);
    expect(page.workers).toEqual([]);
    expect(lines(mock)).toEqual([]);
  });

  // Bug: a page without the file (or with a stale or foreign one) holds the probes or compiles programs it never uses.
  it.each<[string, PageOptions, string]>([
    ["no file", { file: "missing" }, "no-file"],
    ["a body that is no JSON", { file: "broken" }, "bad-file"],
    ["a file of another engine", { engine: "0.15.232+1a2b3c" }, "engine"],
    ["a file of another canvas format", { format: "rgba8unorm" }, "canvas"],
    [
      "a truncated file",
      { file: { ...fixtureFile(), modules: fixtureFile().modules.slice(0, 7) } },
      "bad-file"
    ]
  ])("ends none for %s, with no Worker", async (_name, options, reason) => {
    const { mock, page } = await started(options);

    expect(mock.ctx.state.pipelines.state).toBe("none");
    expect(mock.ctx.state.pipelines.holding).toBe(false);
    expect(page.workers).toEqual([]);
    expect(lines(mock)).toEqual([
      ["info", { state: "none", reason, total: 0, failed: 0, prefixMs: null, endMs: 0 }]
    ]);
  });

  // Bug: a game served under a sub-path fetches the file of the site's root, a 404, and never runs the Worker.
  it("fetches pipelines.json next to the page's index.html, under a sub-path too", async () => {
    const { page } = await started({ base: "https://cdn.test/games/ward/index.html?v=3" });

    expect(page.fetched).toEqual(["https://cdn.test/games/ward/pipelines.json"]);
  });
});

describe("a run", () => {
  // Bug: the Worker is made from a file of its own (a 404 in a bundled game), or posted the file twice.
  it("makes one Worker from a Blob URL and posts it the file and the canvas format once", async () => {
    const { mock, page } = await started();

    expect(page.workers).toHaveLength(1);
    expect(page.worker().url.startsWith("blob:")).toBe(true);
    expect(page.worker().posted).toHaveLength(1);
    expect(page.worker().posted[0]).toMatchObject({
      canvas: "bgra8unorm",
      file: { prefix: 3, stamp: { engine: "0.15.231+9c41e0" } }
    });
    expect(mock.ctx.state.pipelines.state).toBe("compiling");
    expect(mock.ctx.state.pipelines.holding).toBe(true);
  });

  // Bug: the latch or the end is never written, so `ready` waits for the whole Worker or the probes never resume.
  it("reaches prefix, latches, then done: the Worker terminated and one info line", async () => {
    const { mock, page } = await started();
    const run = mock.ctx.state.pipelines;

    mock.setNow(3600);
    page.worker().send({ prefix: true });

    expect(run.state).toBe("prefix");
    expect(run.prefixReached).toBe(true);
    expect(run.holding).toBe(true);

    mock.setNow(22_300);
    page.worker().send({ end: "done", failed: 2 });

    expect(run.state).toBe("done");
    expect(run.holding).toBe(false);
    expect(page.worker().terminated).toBe(true);
    expect(lines(mock)).toEqual([
      ["info", { state: "done", total: 6, failed: 2, prefixMs: 3600, endMs: 22_300 }]
    ]);
  });

  // Bug: a Worker that ends badly leaves the probes held, or ends silently with no reason in the log.
  it.each<[string, (page: PipelinesPage) => void, string]>([
    ["skipped", page => page.worker().send({ end: "skipped", reason: "samplers" }), "samplers"],
    ["lost", page => page.worker().send({ end: "lost" }), "lost"],
    ["an error event", page => page.worker().fire("error"), "error"],
    ["a messageerror event", page => page.worker().fire("messageerror"), "messageerror"]
  ])("fails on %s: terminated, a warning with the reason", async (_name, end, reason) => {
    const { mock, page } = await started();

    end(page);

    expect(mock.ctx.state.pipelines.state).toBe("failed");
    expect(mock.ctx.state.pipelines.holding).toBe(false);
    expect(page.worker().terminated).toBe(true);
    expect(lines(mock)).toEqual([
      ["warn", { state: "failed", reason, total: 6, failed: 0, prefixMs: null, endMs: 0 }]
    ]);
  });

  // Bug: a message after the end (or a second end) logs again or moves a finished run.
  it("ends once: a message after the end does nothing", async () => {
    const { mock, page } = await started();

    page.worker().send({ end: "done", failed: 0 });
    page.worker().send({ end: "lost" });
    page.worker().send({ prefix: true });

    expect(mock.ctx.state.pipelines.state).toBe("done");
    expect(lines(mock)).toHaveLength(1);
  });

  // Bug: a page that blocks Workers (CSP) throws out of the start, and the game never starts.
  it("fails when no Worker can be made, and the start goes on", async () => {
    const { mock, page } = await started({ worker: "throws" });

    expect(mock.ctx.state.pipelines.state).toBe("failed");
    expect(mock.modules.host.ready()).toBe(true);
    expect(page.workers).toEqual([]);
    expect(lines(mock)[0]?.[1]).toMatchObject({ state: "failed", reason: "worker" });
  });

  // Bug: a throw after the fetch leaves the run "starting" with the probes held and no cap armed: a stuck splash.
  it("fails with reason error when the start throws after the fetch: the probes are let go", async () => {
    const { mock, page } = await started({ hold: true });

    const flow = (mock.ctx.require as unknown as (plugin: { name: string }) => FlowApi)({
      name: "flow"
    });

    vi.spyOn(flow.features, "all").mockImplementation(() => {
      throw new Error("no features");
    });
    page.release();
    await settlePage();

    expect(mock.ctx.state.pipelines.state).toBe("failed");
    expect(mock.ctx.state.pipelines.holding).toBe(false);
    expect(page.workers).toEqual([]);
    expect(lines(mock)[0]?.[1]).toMatchObject({ state: "failed", reason: "error" });
  });

  // Bug: `renderer:late-pipeline` cannot say whether a late program was in the file (R8), or a release build keeps
  // every module's code in memory for nothing.
  it.each([
    [true, 8],
    [false, undefined]
  ])("keeps the module codes only in an agent build (agent %s)", async (agent, size) => {
    vi.stubGlobal("__MOKU_GAME_AGENT__", agent);

    const { mock } = await started();

    expect(mock.ctx.state.pipelines.codes?.size).toBe(size);
  });
});

describe("the fetch", () => {
  // Bug: a fetch that never answers holds every probe of the start forever.
  it("ends none after FETCH_CAP_MS, with no Worker", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    const { mock, page } = await started({ hold: true });

    expect(mock.ctx.state.pipelines.state).toBe("starting");

    vi.advanceTimersByTime(FETCH_CAP_MS);
    await settlePage();

    expect(mock.ctx.state.pipelines.state).toBe("none");
    expect(mock.ctx.state.pipelines.reason).toBe("fetch-cap");
    expect(page.workers).toEqual([]);
  });

  // Bug: a stop during the fetch makes a Worker afterwards that nothing ever terminates.
  it("makes no Worker when the app stopped during the fetch", async () => {
    const { mock, page } = await started({ hold: true });

    stop(mock);
    page.release();
    await settlePage();

    expect(page.workers).toEqual([]);
    expect(mock.ctx.state.pipelines.state).toBe("none");
  });
});

describe("the start and the ready of the host", () => {
  // Bug: a game on another Pixi than the recording one compiles programs its page never asks for, while `ready` waits.
  it("fails at ready with another Pixi: the Worker terminated", async () => {
    const opening = await beforeReady();

    expect(opening.page.workers).toHaveLength(1);

    Object.assign(opening.mock.pixi.module, { VERSION: "8.23.0" });
    opening.load();
    await opening.starting;

    expect(opening.mock.ctx.state.pipelines.state).toBe("failed");
    expect(opening.mock.ctx.state.pipelines.reason).toBe("pixi");
    expect(opening.page.worker().terminated).toBe(true);
  });

  // Bug: a page that fell back to WebGL waits for a Worker whose programs it can never use.
  it("fails at ready on a WebGL fallback: the Worker terminated", async () => {
    const opening = await beforeReady({}, "webgl");

    opening.load();
    await opening.starting;

    expect(opening.mock.ctx.state.pipelines.reason).toBe("webgl");
    expect(opening.page.worker().terminated).toBe(true);
  });

  // Bug: a prefix the Worker reached before ready survives a WebGL fallback: `ready` posts with the probes undrawn.
  it("drops the latch when a misfit is found at ready after the prefix", async () => {
    const opening = await beforeReady({}, "webgl");

    opening.page.worker().send({ prefix: true });
    expect(opening.mock.ctx.state.pipelines.prefixReached).toBe(true);

    opening.load();
    await opening.starting;

    expect(opening.mock.ctx.state.pipelines.prefixReached).toBe(false);
    expect(opening.mock.ctx.state.pipelines.reason).toBe("webgl");
  });

  // Bug: a Worker done before ready logs "done" on a page that can never use its programs, and keeps the latch.
  it("turns a run done before ready into failed on a misfit, with one more warning", async () => {
    const opening = await beforeReady({}, "webgl");

    opening.page.worker().send({ end: "done", failed: 0 });
    opening.load();
    await opening.starting;

    expect(opening.mock.ctx.state.pipelines.state).toBe("failed");
    expect(opening.mock.ctx.state.pipelines.prefixReached).toBe(false);
    expect(
      lines(opening.mock).map(([level, detail]) => [level, (detail as { state: string }).state])
    ).toEqual([
      ["info", "done"],
      ["warn", "failed"]
    ]);
  });

  // Bug: a run that failed after its prefix keeps the latch on a WebGL page: `ready` posts with the probes undrawn.
  it("drops the latch of a run that failed after its prefix when a misfit is found at ready", async () => {
    const opening = await beforeReady({}, "webgl");

    opening.page.worker().send({ prefix: true });
    opening.page.worker().send({ end: "lost" });
    expect(opening.mock.ctx.state.pipelines.prefixReached).toBe(true);

    opening.load();
    await opening.starting;

    expect(opening.mock.ctx.state.pipelines.state).toBe("failed");
    expect(opening.mock.ctx.state.pipelines.prefixReached).toBe(false);
    expect(lines(opening.mock)).toHaveLength(1);
  });

  // Bug: a file that comes after ready is not checked, and a WebGL page holds its probes for the whole Worker.
  it("checks a file that comes after ready, and makes no Worker for another Pixi", async () => {
    const { mock, page } = open({ hold: true });

    Object.assign(mock.pixi.module, { VERSION: "8.23.0" });
    await mock.start();
    page.release();
    await settlePage();

    expect(mock.ctx.state.pipelines.state).toBe("failed");
    expect(mock.ctx.state.pipelines.reason).toBe("pixi");
    expect(page.workers).toEqual([]);
  });

  // Bug: a host init that throws leaves the Worker running after the failed start, which no stop will ever end.
  it("terminates the Worker and rethrows when the host's init rejects", async () => {
    const opening = await beforeReady();

    opening.mock.modules.host.onReady(() => {
      throw new Error("a ready listener threw");
    });
    opening.load();

    await expect(opening.starting).rejects.toThrow("a ready listener threw");
    expect(opening.page.worker().terminated).toBe(true);
    expect(opening.mock.ctx.state.pipelines.state).toBe("none");
    expect(opening.mock.ctx.state.pipelines.reason).toBe("start-failed");
  });

  // Bug: a mount that matches nothing throws out of the start, and the fetch still makes a Worker afterwards.
  it("makes no Worker after a start that threw before the file came", async () => {
    const { mock, page } = open({}, { mount: "#nothing" });

    await expect(mock.start()).rejects.toThrow("matches no element");
    await settlePage();

    expect(page.workers).toEqual([]);
    expect(mock.ctx.state.pipelines.state).toBe("none");
  });

  // Bug: an unsupported device (the application's init failed) keeps a Worker compiling for a game that cannot draw.
  it("terminates the Worker and ends none when the host stays not ready", async () => {
    const opening = await beforeReady({}, "webgpu", true);

    opening.load();
    await opening.starting;

    expect(opening.mock.modules.host.ready()).toBe(false);
    expect(opening.page.worker().terminated).toBe(true);
    expect(opening.mock.ctx.state.pipelines.state).toBe("none");
    expect(opening.mock.ctx.state.pipelines.reason).toBe("inert");
  });
});

describe("the caps", () => {
  // Bug: a Worker that never reaches the prefix holds `ready` forever.
  it("fails after PREFIX_CAP_MS without the prefix", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    const { mock, page } = await started();

    vi.advanceTimersByTime(PREFIX_CAP_MS - 1);
    expect(mock.ctx.state.pipelines.state).toBe("compiling");

    vi.advanceTimersByTime(1);
    expect(mock.ctx.state.pipelines.state).toBe("failed");
    expect(mock.ctx.state.pipelines.reason).toBe("prefix-cap");
    expect(page.worker().terminated).toBe(true);
  });

  // Bug: a Worker that passed the prefix and then stalls holds the probes for the rest of the session.
  it("fails after RUN_CAP_MS without an end, the prefix reached", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    const { mock, page } = await started();

    page.worker().send({ prefix: true });
    vi.advanceTimersByTime(RUN_CAP_MS - 1);
    expect(mock.ctx.state.pipelines.state).toBe("prefix");

    vi.advanceTimersByTime(1);
    expect(mock.ctx.state.pipelines.reason).toBe("run-cap");
  });

  // Bug: a player who leaves the app during the splash comes back to a Worker the cap killed while it was hidden.
  it("counts visible time only: a hidden page pauses the caps", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    const { mock } = await started();
    const document = mock.dom?.document;

    if (document === undefined) throw new Error("no document");

    mock.setNow(10_000);
    vi.advanceTimersByTime(10_000);
    document.hidden = true;
    document.dispatch("visibilitychange");

    mock.setNow(70_000);
    vi.advanceTimersByTime(60_000);
    expect(mock.ctx.state.pipelines.state).toBe("compiling");

    document.hidden = false;
    document.dispatch("visibilitychange");
    vi.advanceTimersByTime(PREFIX_CAP_MS - 10_000 - 1);
    expect(mock.ctx.state.pipelines.state).toBe("compiling");

    vi.advanceTimersByTime(1);
    expect(mock.ctx.state.pipelines.reason).toBe("prefix-cap");
  });

  // Bug: the run's timers outlive its end and fail a finished run.
  it("clears its timers at the end", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    const { mock, page } = await started();

    page.worker().send({ end: "done", failed: 0 });
    vi.advanceTimersByTime(RUN_CAP_MS);

    expect(mock.ctx.state.pipelines.state).toBe("done");
    expect(lines(mock)).toHaveLength(1);
  });
});

describe("the stop", () => {
  // Bug: a stopped app leaves its Worker compiling, its timers and its visibility listener alive.
  it("terminates the Worker, clears the timers and the listener, and moves the generation", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    const { mock, page } = await started();
    const generation = mock.ctx.state.pipelines.generation;

    stop(mock);

    expect(page.worker().terminated).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    expect(mock.dom?.document.listeners.get("visibilitychange")?.size ?? 0).toBe(0);
    expect(mock.ctx.state.pipelines.generation).toBeGreaterThan(generation);
    expect(mock.ctx.state.pipelines.state).toBe("none");

    page.worker().send({ end: "done", failed: 0 });

    expect(lines(mock)).toEqual([]);
  });
});
