import * as pixi from "pixi.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Config } from "../../types";
import {
  type PageOptions,
  type PipelinesPage,
  pipelinesPage,
  settlePage
} from "../pipelines-harness";
import { startWarmRun, type WarmRun } from "../warm-harness";

// ---------------------------------------------------------------------------
// Unit (F258, R6, R7): the page warm-up while the pipeline Worker runs, over the real Pixi of the warm harness. While
// the file is fetched or compiled the warm step draws no probe and asks for no frame (S1 B2: the probes overtook the
// Worker); the Worker's end asks for one frame and the probes go on. `warming()` is true until the Worker compiled the
// file's prefix, then waits only for the hand-over tokens, also after a failure that comes later.
// ---------------------------------------------------------------------------

const running: WarmRun[] = [];

afterEach(() => {
  for (const run of running.splice(0)) run.mock.stop();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/**
 * Counts the frame requests of `demand.request()` from now on: each one adds to `state.demand.requests`, which the
 * draw decision empties.
 *
 * @param state - The demand branch of the plugin state.
 * @param state.requests - The requests since the last decision.
 * @returns The count so far.
 */
function countRequests(state: { requests: number }): () => number {
  let value = state.requests;
  let count = 0;

  Object.defineProperty(state, "requests", {
    configurable: true,
    get: () => value,
    set: (next: number) => {
      if (next > value) count += 1;
      value = next;
    }
  });

  return () => count;
}

/** A warm run whose page runs a pipeline Worker. */
type WorkerRun = { run: WarmRun; page: PipelinesPage; requests(): number };

/**
 * Starts a renderer with the warm-up on and the page of a game that ships the fixture, and lets the fetch run.
 *
 * @param options - What the page serves and has.
 * @param config - Renderer config overrides.
 * @returns The run, the page and the count of frame requests since the start.
 */
async function started(
  options: PageOptions = {},
  config: Partial<Config> = {}
): Promise<WorkerRun> {
  const holder: { page?: PipelinesPage; requests?: () => number } = {};
  const run = await startWarmRun({ warm: 1, ...config }, undefined, true, mock => {
    holder.page = pipelinesPage(mock, options);
    holder.requests = countRequests(mock.ctx.state.demand);
  });

  running.push(run);
  await settlePage();

  const { page, requests } = holder;

  if (page === undefined || requests === undefined) throw new Error("the page was not made");

  return { run, page, requests };
}

describe("the warm step while the Worker runs (R6)", () => {
  // Bug: the probes overtake the Worker (S1 B1: promo 27.7 s instead of 11.5 s), or the held queue keeps asking for
  // frames under `onDemand`.
  it("draws no probe and asks for no frame while the Worker compiles", async () => {
    const { run, page, requests } = await started();

    expect(page.workers).toHaveLength(1);

    const before = requests();

    expect(run.frame().drawn).toBe(true);
    run.mock.api.sync.filters.warm(new pixi.AlphaFilter()).catch(() => undefined);
    expect(run.frame().drawn).toBe(true);
    page.worker().send({ prefix: true });
    expect(run.frame().drawn).toBe(true);

    expect(run.probes).toEqual([]);
    expect(requests()).toBe(before);
    expect(run.mock.ctx.state.sync.warm.total).toBeGreaterThan(0);
    expect(run.mock.ctx.state.sync.warm.done).toBe(0);
  });

  // Bug: the queue queued while the Worker ran never resumes under `onDemand`, or resumes with a frame per message.
  it.each<[string, (page: PipelinesPage) => void]>([
    ["done", page => page.worker().send({ end: "done", failed: 0 })],
    ["failed", page => page.worker().send({ end: "skipped", reason: "samplers" })]
  ])("asks for one frame at %s, and the probes are drawn from then on", async (_name, end) => {
    const { run, page, requests } = await started();
    const before = requests();

    end(page);

    expect(requests()).toBe(before + 1);

    run.frame();
    run.frame();

    expect(run.probes).toEqual(["sprite", "sprite"]);
  });

  // Bug: a page without the file keeps its probes held after the fetch failed.
  it("draws the probes after a run that ended none", async () => {
    const { run } = await started({ file: "missing" });

    run.frame();

    expect(run.probes).toEqual(["sprite"]);
  });
});

describe("warming() while the Worker runs (R7)", () => {
  // Bug: `ready` posts while the file is still fetched: the first screen compiles its programs cold on the page.
  it("is true while the file is fetched and while the Worker compiles", async () => {
    const fetching = await started({ hold: true });

    expect(fetching.run.mock.ctx.state.pipelines.state).toBe("starting");
    expect(fetching.run.mock.api.sync.warming()).toBe(true);

    fetching.page.release();
    await settlePage();

    expect(fetching.run.mock.ctx.state.pipelines.state).toBe("compiling");
    expect(fetching.run.mock.api.sync.warming()).toBe(true);
  });

  // Bug: `ready` waits for the whole Worker (22 s on the iPhone) instead of the first screen's programs.
  it("ends at the prefix with every probe still queued, and waits for an open token", async () => {
    const { run, page } = await started();
    const release = run.mock.api.sync.filters.expect();

    page.worker().send({ prefix: true });

    expect(run.mock.ctx.state.sync.warm.done).toBeLessThan(run.mock.ctx.state.sync.warm.total);
    expect(run.mock.api.sync.warming()).toBe(true);

    release();

    expect(run.mock.api.sync.warming()).toBe(false);
  });

  // Bug: a Worker that fails after the prefix brings the probe queue back into the answer, and a `ready` that posted
  // is followed by a long wait at the next gate.
  it("keeps the latch through a failure after the prefix", async () => {
    const { run, page } = await started();

    page.worker().send({ prefix: true });
    page.worker().send({ end: "lost" });

    expect(run.mock.ctx.state.pipelines.state).toBe("failed");
    expect(run.mock.ctx.state.sync.warm.done).toBeLessThan(run.mock.ctx.state.sync.warm.total);
    expect(run.mock.api.sync.warming()).toBe(false);
  });

  // Bug: a Worker that ends done before anyone saw the prefix still holds `ready` for the probes it made useless.
  it("latches at done", async () => {
    const { run, page } = await started();

    page.worker().send({ end: "done", failed: 0 });

    expect(run.mock.api.sync.warming()).toBe(false);
  });

  // Bug: a Worker that fails before the prefix lets `ready` post at once, with nothing compiled anywhere.
  it("falls back to the probes after a failure before the prefix", async () => {
    const { run, page } = await started();

    page.worker().send({ end: "skipped", reason: "samplers" });

    expect(run.mock.api.sync.warming()).toBe(true);

    for (let frame = 0; frame < 40 && run.mock.api.sync.warming(); frame += 1) run.frame();

    expect(run.mock.api.sync.warming()).toBe(false);
  });

  // Bug: a page without a file waits for a Worker that never comes.
  it("answers by the probes when the run is none", async () => {
    const { run } = await started({ file: "missing" });

    expect(run.mock.ctx.state.pipelines.state).toBe("none");
    expect(run.mock.api.sync.warming()).toBe(true);

    run.mock.api.sync.filters.warm(new pixi.AlphaFilter()).catch(() => undefined);

    for (let frame = 0; frame < 60 && run.mock.api.sync.warming(); frame += 1) run.frame();

    expect(run.mock.api.sync.warming()).toBe(false);
  });
});
