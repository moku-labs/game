import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../../../../index";
import { read } from "../../../flow/doors/read";
import { sources } from "../../../flow/doors/sources";
import type { NodeInfo } from "../../../flow/types";
import { ready } from "../../bundles";
import { warmingSource } from "../../inspect";
import { createMockAssets, graphOf, type MockAssets, manifestOf } from "./mock-assets";

// ---------------------------------------------------------------------------
// Unit (F248): the dev source `game.warming` tells the pixel leg what a `ready` gate still waits for: the
// warms whose load runs (real time: fetch, decode), the warms whose textures wait for the upload of drawn frames, and
// a post that waits for the warm view in work (F202).
// ---------------------------------------------------------------------------

const manifest = manifestOf({
  board: { feature: "board", tier: "scene", keys: ["board.cell", "board.item"] },
  shop: { feature: "shop", tier: "lazy", keys: ["shop.stall"] }
});

/** The rest a gated window waits on: it lists `ready`. */
const WAIT: NodeInfo = {
  path: "wait",
  flow: "main",
  node: "wait",
  rest: true,
  over: false,
  checkpoint: false,
  barrier: false
};

/** What the source answers while nothing waits. */
const NOTHING = { loading: [], uploading: [], posting: false };

afterEach(() => {
  vi.unstubAllGlobals();
});

/**
 * Starts the mock plugin in a dev build, connected, its fetches held back.
 *
 * @returns The started mock and the app the door reads.
 */
async function devAssets(): Promise<{
  mock: MockAssets;
  app: ReturnType<typeof createApp> & { assets: MockAssets["api"] };
}> {
  vi.stubGlobal("__MOKU_GAME_DEV__", true);

  const mock = createMockAssets({ manifest });

  mock.connect();
  await mock.start();
  mock.io.control.gated = true;

  return { mock, app: { ...createApp(), assets: mock.api } };
}

/**
 * Runs the `ready` handler as `fx(ready(bundles))` in the body of the rest `wait` does.
 *
 * @param mock - The started mock.
 * @param bundles - The bundles asked for.
 * @returns What the handler answered.
 */
function askReady(mock: MockAssets, ...bundles: string[]): unknown {
  const graph = graphOf({ main: { wait: { rest: true } } });

  graph.flows.main?.nodes.wait?.outcomes.push("ready");
  mock.flow.graph = graph;
  mock.assetsCtx.state.current = WAIT;

  return mock.flow.handlers
    .get("ready")
    ?.run(ready(bundles), { signal: new AbortController().signal, mode: "live" });
}

/**
 * Lets every queued microtask and timer of 0 ms run.
 *
 * @returns A promise that resolves after the queue drained.
 */
function drain(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0));
}

describe("game.warming (F248)", () => {
  it("is a frame source with no input, in the base catalogue", () => {
    expect(warmingSource.id).toBe("game.warming");
    expect(warmingSource.changes).toBe("frame");
    expect(sources.warming).toBe(warmingSource);
  });

  // Bug: the pixel leg counted the graph settled at the gate of a cold window while its bundles still loaded, so the
  // `ready` post landed inside whichever later step the disk let it reach.
  it("names the bundles of a ready whose load runs, then whose upload waits, then none once warmed", async () => {
    const { mock, app } = await devAssets();
    const upload: { finish: (uploaded: boolean) => void } = { finish: () => {} };

    mock.renderer.upload.mockImplementation(
      () =>
        new Promise(resolve => {
          upload.finish = resolve;
        })
    );

    expect(askReady(mock, "shop", "board")).toBe(false);
    expect(read(app, warmingSource)).toEqual({
      loading: ["board", "shop"],
      uploading: [],
      posting: false
    });

    mock.io.release(url => url.includes("shop"));
    await drain();

    expect(read(app, warmingSource)).toEqual({
      loading: ["board"],
      uploading: ["shop"],
      posting: false
    });

    mock.renderer.upload.mockImplementation(() => Promise.resolve(true));
    mock.io.releaseAll();
    upload.finish(true);
    await drain();

    expect(read(app, warmingSource)).toEqual(NOTHING);
    expect(mock.flow.posted).toEqual([{ type: "ready" }]);
  });

  // Bug: a warm that failed stays named, so the leg waits the whole limit for a gate the failure already let go.
  it("names no bundle whose warm failed", async () => {
    const { mock, app } = await devAssets();

    mock.io.status.set("/features/board/assets/cell.png", 404);
    askReady(mock, "board");
    mock.io.releaseAll();
    await drain();

    expect(read(app, warmingSource)).toEqual(NOTHING);
    expect(mock.flow.posted).toEqual([{ type: "ready" }]);
  });

  // Bug: the settle returned at a gate whose `ready` waits for the warm view in work: the post came in a later step.
  it("answers posting while a ready waits for the warm view in work (F202)", async () => {
    const { mock, app } = await devAssets();

    mock.io.control.gated = false;
    await mock.api.warm("board");
    mock.world.left = 3;

    expect(askReady(mock, "board")).toBe(false);
    expect(read(app, warmingSource)).toEqual({ loading: [], uploading: [], posting: true });

    mock.world.left = Number.POSITIVE_INFINITY;
    mock.world.sync(16);

    expect(read(app, warmingSource)).toEqual(NOTHING);
  });

  // Bug: the reader of the warms ships in a release build, where nothing reads it.
  it("answers nothing in a build that is no dev build", async () => {
    const mock = createMockAssets({ manifest });

    mock.connect();
    await mock.start();
    mock.io.control.gated = true;
    askReady(mock, "board");

    expect(read({ ...createApp(), assets: mock.api }, warmingSource)).toEqual(NOTHING);
  });

  it("answers nothing in a game without assets", () => {
    vi.stubGlobal("__MOKU_GAME_DEV__", true);

    expect(read({ ...createApp(), assets: undefined }, warmingSource)).toEqual(NOTHING);
  });
});
