import { describe, expect, it, vi } from "vitest";
import type { NodeInfo } from "../../../flow/types";
import { ready } from "../../bundles";
import { createHandlers } from "../../handlers";
import { READY_WARM_CAP_MS, READY_WARMING_CAP_MS } from "../../ready";
import { createMockAssets, graphOf, leaving, type MockAssets, manifestOf } from "./mock-assets";

// ---------------------------------------------------------------------------
// Unit (spec 33, slice F, F202, W5; F258, F268): the `ready` effect waits for the warm view the world builds aside. While
// `world.projection.left()` is finite or a warm record waits (`waiting()`) a `ready` answers `false`, and its post waits
// until the build ended, at most `READY_WARM_CAP_MS` of game clock after the bundles settled; the system `assets.ready`
// (phase `sync`) posts it. Once the view rests, `renderer.sync.warming()` is waited for too, at most
// `READY_WARMING_CAP_MS` (F-READY-CAP).
// ---------------------------------------------------------------------------

const manifest = manifestOf({
  board: { feature: "board", tier: "scene", keys: ["board.cell", "board.item"] }
});

/** A finite `left()`: a warm view is in work. */
const BUILDING = 3;

/**
 * Starts the mock plugin, connected.
 *
 * @returns The started mock.
 */
async function started(): Promise<MockAssets> {
  const mock = createMockAssets({ manifest });

  mock.connect();
  await mock.start();

  return mock;
}

/** The rest a gated window waits on: it lists `ready`, so the event of its ask goes to it (F204). */
const WAIT: NodeInfo = {
  path: "wait",
  flow: "main",
  node: "wait",
  rest: true,
  over: false,
  checkpoint: false,
  barrier: false
};

/**
 * Runs the `ready` handler the plugin registered, as `fx(ready(bundles))` in the body of the rest `wait` does.
 *
 * @param mock - The started mock.
 * @param mode - The node's mode.
 * @returns What the handler answered.
 */
function askReady(
  mock: MockAssets,
  mode: "live" | "fast" = "live",
  bundles: string | readonly string[] = "board"
): unknown {
  const graph = graphOf({ main: { wait: { rest: true } } });

  graph.flows.main?.nodes.wait?.outcomes.push("ready");
  mock.flow.graph = graph;
  mock.assetsCtx.state.current = WAIT;

  return mock.flow.handlers
    .get("ready")
    ?.run(ready(bundles), { signal: new AbortController().signal, mode });
}

/**
 * Lets every queued microtask run.
 *
 * @returns A promise that resolves after the queue drained.
 */
function tick(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0));
}

describe("the ready effect waits for a warm view in work (F202)", () => {
  // Bug: the open motion of a gated window starts while its view is still built aside: the swap lands mid-build and
  // the frame of the open is long (A26: worst 35–59 ms against 28–37 with the wait).
  it("answers false while a warm view is in work and posts once the build ended", async () => {
    const mock = await started();

    await mock.api.warm("board");
    mock.world.left = BUILDING;

    expect(askReady(mock)).toBe(false);

    mock.world.sync(0);
    mock.world.sync(16);

    expect(mock.flow.posted).toEqual([]);

    mock.world.left = Number.POSITIVE_INFINITY;
    mock.world.sync(32);

    expect(mock.flow.posted).toEqual([{ type: "ready" }]);
    expect(askReady(mock)).toBe(true);
  });

  // Bug: a build that never ends (a record stuck in work) holds the window shut for good; or the capped post repeats
  // every frame, or the re-ask answers false again and the node never moves on.
  it("posts at the cap with the build still in work, answers the re-ask true, and posts once", async () => {
    const mock = await started();

    await mock.api.warm("board");
    mock.world.left = BUILDING;

    expect(askReady(mock)).toBe(false);

    mock.world.sync(1000);
    mock.world.sync(1000 + READY_WARM_CAP_MS - 1);

    expect(mock.flow.posted).toEqual([]);

    mock.world.sync(1000 + READY_WARM_CAP_MS);

    expect(mock.flow.posted).toEqual([{ type: "ready" }]);
    expect(askReady(mock)).toBe(true);

    mock.world.sync(1000 + READY_WARM_CAP_MS + 16);
    mock.world.sync(1000 + 3 * READY_WARM_CAP_MS);

    expect(mock.flow.posted).toHaveLength(1);

    // The build ends: the next one is waited for again.
    mock.world.left = Number.POSITIVE_INFINITY;
    mock.world.sync(1000 + 3 * READY_WARM_CAP_MS + 16);
    mock.world.left = BUILDING;

    expect(askReady(mock)).toBe(false);
  });

  // Bug: a record discarded while the bundles of the open still load (a pause, a scene build, a restore) leaves the
  // `ready` waiting for the cap, or posts it before the bundles are there.
  it("posts in the frame after the build ended when it waited for the bundles and the build", async () => {
    const mock = await started();

    mock.io.control.gated = true;
    mock.world.left = BUILDING;

    expect(askReady(mock)).toBe(false);

    await tick();
    mock.io.release(() => true);
    await tick();

    expect(mock.api.isLoaded("board")).toBe(true);
    expect(mock.flow.posted).toEqual([]);

    mock.world.sync(0);
    mock.world.left = Number.POSITIVE_INFINITY;
    mock.world.sync(16);

    expect(mock.flow.posted).toEqual([{ type: "ready" }]);
  });

  // Bug: a fast walk (a restore's replay) rests on a warm build a world that is not live never runs.
  it("waits for no warm view in fast mode", async () => {
    const mock = await started();

    await mock.api.warm("board");
    mock.world.left = BUILDING;

    expect(askReady(mock, "fast")).toBe(true);
  });
});

describe("the ready effect waits for the pipeline warm-up (F258)", () => {
  // Bug: the open of a gated window shows while the pipeline probes still draw: its first frames take the compile hits.
  // Bug (F-READY-CAP): the safety net cuts a real cold-open warm-up, or warns about one that ended in time.
  it("answers false while warming() is true and posts once it ends, up to the warm-up cap, with no warn", async () => {
    const mock = await started();

    await mock.api.warm("board");
    mock.renderer.warming = true;

    expect(askReady(mock)).toBe(false);

    // Far past the build's cap, a frame short of the warm-up's: still waiting.
    mock.world.sync(0);
    mock.world.sync(10 * READY_WARM_CAP_MS);
    mock.world.sync(READY_WARMING_CAP_MS - 1);

    expect(mock.flow.posted).toEqual([]);

    mock.renderer.warming = false;
    mock.world.sync(READY_WARMING_CAP_MS + 16);
    mock.world.sync(READY_WARMING_CAP_MS + 32);

    expect(mock.flow.posted).toEqual([{ type: "ready" }]);
    expect(askReady(mock)).toBe(true);
    expect(mock.log.warn).not.toHaveBeenCalledWith(
      "assets:ready-warming-capped",
      expect.anything()
    );
  });

  // Bug (F-READY-CAP, A Memory Missing's album): a hand-over token of `filters.expect()` never closed keeps warming()
  // true for ever, and the node resting on ready waited for ever (1200 frames on an empty page in the editor).
  it("posts at the warm-up cap with a token never closed, warns once, and waits for it no more", async () => {
    const mock = await started();

    await mock.api.warm("board");
    mock.renderer.warming = true;

    expect(askReady(mock)).toBe(false);

    mock.world.sync(1000);
    mock.world.sync(1000 + READY_WARMING_CAP_MS - 1);

    expect(mock.flow.posted).toEqual([]);

    mock.world.sync(1000 + READY_WARMING_CAP_MS);

    expect(mock.flow.posted).toEqual([{ type: "ready" }]);
    expect(mock.log.warn).toHaveBeenCalledWith(
      "assets:ready-warming-capped",
      expect.objectContaining({ waitedMs: READY_WARMING_CAP_MS })
    );

    // Still warming: the next ask goes on at once, and nothing posts or warns again.
    expect(askReady(mock)).toBe(true);

    mock.world.sync(1000 + 3 * READY_WARMING_CAP_MS);

    expect(mock.flow.posted).toHaveLength(1);
    expect(
      vi.mocked(mock.log.warn).mock.calls.filter(([name]) => name === "assets:ready-warming-capped")
    ).toHaveLength(1);

    // The token closed; a new warm-up is waited for again.
    mock.renderer.warming = false;

    expect(askReady(mock)).toBe(true);

    mock.renderer.warming = true;

    expect(askReady(mock)).toBe(false);
  });

  // Bug: `ready([])` answers true at once: a node that only waits for the warm-up opens on the probes.
  it("waits for the warm-up alone with no bundles", async () => {
    const mock = await started();

    mock.renderer.warming = true;

    expect(askReady(mock, "live", [])).toBe(false);

    mock.world.sync(0);

    expect(mock.flow.posted).toEqual([]);

    mock.renderer.warming = false;
    mock.world.sync(16);

    expect(mock.flow.posted).toEqual([{ type: "ready" }]);
  });

  // Bug: the warm-up check holds a node that has nothing to wait for (every call of a game would rest).
  it("answers true at once when nothing warms, with no bundles too", async () => {
    const mock = await started();

    await mock.api.warm("board");

    expect(askReady(mock)).toBe(true);
    expect(askReady(mock, "live", [])).toBe(true);
  });

  // Bug: a fast walk (a restore's replay) rests on a warm-up that the walk's own frames never run.
  it("waits for no warm-up in fast mode", async () => {
    const mock = await started();

    await mock.api.warm("board");
    mock.renderer.warming = true;

    expect(askReady(mock, "fast")).toBe(true);
    expect(askReady(mock, "fast", [])).toBe(true);
  });

  // Bug: the bundles settle and post at once while the probes still draw (the missing-bundle path skips the check).
  it("posts only after the bundles loaded and the warm-up ended", async () => {
    const mock = await started();

    mock.io.control.gated = true;
    mock.renderer.warming = true;

    expect(askReady(mock)).toBe(false);

    await tick();
    mock.io.release(() => true);
    await tick();

    expect(mock.api.isLoaded("board")).toBe(true);

    mock.world.sync(0);
    mock.world.sync(16);

    expect(mock.flow.posted).toEqual([]);

    mock.renderer.warming = false;
    mock.world.sync(32);

    expect(mock.flow.posted).toEqual([{ type: "ready" }]);
  });

  // Bug: a warm-up that fails or stops mid-wait (stop, device lost) leaves the node resting for good.
  it("posts when the warm-up fails mid-wait: warming() turns false for good", async () => {
    const mock = await started();

    await mock.api.warm("board");
    mock.renderer.warming = true;
    askReady(mock);

    mock.world.sync(0);
    mock.world.sync(5000);
    mock.renderer.warming = false;
    mock.world.sync(5016);

    expect(mock.flow.posted).toEqual([{ type: "ready" }]);
  });

  // Bug: a build in work holds the wait for the probes too: probes are paused during a build, so a `ready` that waits
  // for them without the cap never posts.
  it("posts at the cap with warming() true and a build that never ends, then answers the re-ask true", async () => {
    const mock = await started();

    await mock.api.warm("board");
    mock.world.left = BUILDING;
    mock.renderer.warming = true;

    expect(askReady(mock)).toBe(false);

    mock.world.sync(1000);
    mock.world.sync(1000 + READY_WARM_CAP_MS - 1);

    expect(mock.flow.posted).toEqual([]);

    mock.world.sync(1000 + READY_WARM_CAP_MS);

    expect(mock.flow.posted).toEqual([{ type: "ready" }]);

    // Still not at rest, still warming: the node's re-ask goes on.
    expect(askReady(mock)).toBe(true);

    mock.world.sync(1000 + 5 * READY_WARM_CAP_MS);

    expect(mock.flow.posted).toHaveLength(1);
  });

  // Bug: the waived state of the cap also blocks the warm-up wait once the view rests: the next ask opens on the probes.
  it("waits for the warm-up alone once the capped build ended with probes left", async () => {
    const mock = await started();

    await mock.api.warm("board");
    mock.world.left = BUILDING;
    mock.renderer.warming = true;
    askReady(mock);
    mock.world.sync(0);
    mock.world.sync(READY_WARM_CAP_MS);

    expect(mock.flow.posted).toEqual([{ type: "ready" }]);

    // The build ends; the probes go on.
    mock.world.left = Number.POSITIVE_INFINITY;
    mock.world.sync(READY_WARM_CAP_MS + 16);

    expect(askReady(mock)).toBe(false);

    mock.world.sync(READY_WARM_CAP_MS + 32);
    mock.world.sync(READY_WARM_CAP_MS + READY_WARMING_CAP_MS);

    expect(mock.flow.posted).toHaveLength(1);

    mock.renderer.warming = false;
    mock.world.sync(READY_WARM_CAP_MS + READY_WARMING_CAP_MS + 16);

    expect(mock.flow.posted).toHaveLength(2);
  });

  // Bug: the cap's start stays at the first build frame when the view rested in between: a second build, long after,
  // posts at its first frame, before it had its 400 ms.
  it("starts the cap again for a build that follows a rest spent on the warm-up", async () => {
    const mock = await started();

    await mock.api.warm("board");
    mock.world.left = BUILDING;
    mock.renderer.warming = true;
    askReady(mock);
    mock.world.sync(0);

    // The build ends at 300 ms while probes are left: the wait goes on with no cap.
    mock.world.left = Number.POSITIVE_INFINITY;
    mock.world.sync(300);
    mock.world.sync(1000);

    // A new build starts; the cap counts from its first frame.
    mock.world.left = BUILDING;
    mock.world.sync(1016);
    mock.world.sync(1016 + READY_WARM_CAP_MS - 1);

    expect(mock.flow.posted).toEqual([]);

    mock.world.sync(1016 + READY_WARM_CAP_MS);

    expect(mock.flow.posted).toEqual([{ type: "ready" }]);
  });
});

describe("a warm record waiting under a motion does not hold the ready effect (F272)", () => {
  // Bug (F272, 0.15.204–0.15.207): `ready` read `waiting()`, which is true for any warm record held under any owned
  // motion (a sheet's or the loader's, behind a ring's pulse). Every `ready` asked while something moved waited the
  // 400 ms cap: the memory showed at ~690 ms instead of 320 ms after the board's way back.
  it("answers true at once with its bundles there while an unrelated record waits", async () => {
    const mock = await started();

    await mock.api.warm("board");
    mock.world.waiting = true;

    expect(askReady(mock)).toBe(true);
    expect(mock.flow.posted).toEqual([]);
  });

  // Bug: the missing-bundle path held its post until the waiting record was built, or the cap.
  it("posts as soon as the bundles loaded while an unrelated record waits", async () => {
    const mock = await started();

    mock.io.control.gated = true;
    mock.world.waiting = true;

    expect(askReady(mock)).toBe(false);

    await tick();
    mock.io.release(() => true);
    await tick();

    expect(mock.flow.posted).toEqual([{ type: "ready" }]);
  });

  // Bug: a ready that waits for a build in work (`left()` finite) stops waiting for it once a record waits too.
  it("still waits for a build in work and posts when it ends", async () => {
    const mock = await started();

    await mock.api.warm("board");
    mock.world.waiting = true;
    mock.world.left = BUILDING;

    expect(askReady(mock)).toBe(false);

    mock.world.sync(0);

    expect(mock.flow.posted).toEqual([]);

    mock.world.left = Number.POSITIVE_INFINITY;
    mock.world.sync(16);

    expect(mock.flow.posted).toEqual([{ type: "ready" }]);
  });
});

describe("a ready that rests holds what it named through that rest (F250)", () => {
  // Bug: the shop's gate asks ready for its board pictures, which are loaded, while its open view is built aside, so
  // it rests on `wait`. The release of that rest found nothing holding them: once the shop's held pane stopped drawing
  // them they went with the reason "leave", and the open loaded them back (A26: 11.68 MB uploaded at every open).
  it("keeps a loaded leave bundle at the release of the rest its ready waits on, with no view drawing it", async () => {
    const mock = createMockAssets({ manifest: leaving(manifest, "board") });

    mock.connect();
    await mock.start();
    await mock.api.warm("board");
    mock.world.left = BUILDING;

    expect(askReady(mock)).toBe(false);

    // The gate rests on `wait`: flow:rest, then the load stage of `wait`, which runs the release.
    createHandlers(mock.ctx)["flow:rest"]({ path: "wait", checkpoint: false });
    mock.flow.stack = [{ flow: "main", node: "wait", input: 0 }];
    await mock.flow.enter[0]?.callback(WAIT, {
      mode: "live",
      signal: new AbortController().signal
    });

    expect(mock.api.isLoaded("board")).toBe(true);
    expect(mock.emitted.filter(entry => entry.name === "assets:bundle-unloaded")).toEqual([]);
  });

  it("keeps it the same way while the ready waits for the pipeline warm-up with the view at rest (F258)", async () => {
    const mock = createMockAssets({ manifest: leaving(manifest, "board") });

    mock.connect();
    await mock.start();
    await mock.api.warm("board");
    mock.renderer.warming = true;

    expect(askReady(mock)).toBe(false);

    createHandlers(mock.ctx)["flow:rest"]({ path: "wait", checkpoint: false });
    mock.flow.stack = [{ flow: "main", node: "wait", input: 0 }];
    await mock.flow.enter[0]?.callback(WAIT, {
      mode: "live",
      signal: new AbortController().signal
    });

    expect(mock.api.isLoaded("board")).toBe(true);
  });

  it("lets it go at a later rest once no ready names it any more", async () => {
    const mock = createMockAssets({ manifest: leaving(manifest, "board") });

    mock.connect();
    await mock.start();
    await mock.api.warm("board");
    mock.world.left = BUILDING;
    askReady(mock);

    // Two rests with no ready asking again: the hold ages out (F190) and the release takes the bundle.
    for (let index = 0; index < 2; index += 1) {
      createHandlers(mock.ctx)["flow:rest"]({ path: "wait", checkpoint: false });
      mock.flow.stack = [{ flow: "main", node: "wait", input: 0 }];
      await mock.flow.enter[0]?.callback(WAIT, {
        mode: "live",
        signal: new AbortController().signal
      });
    }

    expect(mock.api.isLoaded("board")).toBe(false);
  });
});
