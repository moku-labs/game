import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createMockAssets,
  graphOf,
  type MockAssets,
  manifestOf
} from "../../../assets/__tests__/unit/mock-assets";
import { ready } from "../../../assets/bundles";
import type { NodeInfo } from "../../../flow/types";
import { type PipelinesPage, pipelinesPage, settlePage } from "../pipelines-harness";
import { startWarmRun, type WarmRun } from "../warm-harness";

// ---------------------------------------------------------------------------
// Integration (F258, R7): `assets`' `ready`, asked while the pipeline Worker compiles, posts once the Worker compiled
// the file's prefix, through the system `assets.ready` (`stepReady`), with the real renderer's `warming()` behind the
// fake renderer of the assets tests; the probes are still queued then.
// ---------------------------------------------------------------------------

const manifest = manifestOf({
  board: { feature: "board", tier: "scene", keys: ["board.cell"] }
});

/** The rest a gated splash waits on: it lists `ready`. */
const WAIT: NodeInfo = {
  path: "wait",
  flow: "main",
  node: "wait",
  rest: true,
  over: false,
  checkpoint: false,
  barrier: false
};

const running: WarmRun[] = [];

afterEach(() => {
  for (const run of running.splice(0)) run.mock.stop();
  vi.unstubAllGlobals();
});

/**
 * Runs the `ready` handler with no bundle, as `fx(ready([]))` in the body of the rest `wait` does: it waits for the
 * renderer's warm-up alone.
 *
 * @param assets - The started assets mock.
 * @returns What the handler answered.
 */
function askReady(assets: MockAssets): unknown {
  const graph = graphOf({ main: { wait: { rest: true } } });

  graph.flows.main?.nodes.wait?.outcomes.push("ready");
  assets.flow.graph = graph;
  assets.assetsCtx.state.current = WAIT;

  return assets.flow.handlers
    .get("ready")
    ?.run(ready([]), { signal: new AbortController().signal, mode: "live" });
}

describe("ready while the pipeline Worker compiles", () => {
  // Bug: `ready` waits for the whole Worker (22 s on an iPhone), or posts before the first screen's programs.
  it("posts at the prefix, with the probes still queued", async () => {
    const holder: { page?: PipelinesPage } = {};
    const run = await startWarmRun({ warm: 1 }, undefined, true, mock => {
      holder.page = pipelinesPage(mock);
    });

    running.push(run);
    await settlePage();

    const assets = createMockAssets({ manifest });

    assets.connect();
    await assets.start();
    Object.defineProperty(assets.renderer, "warming", { get: () => run.mock.api.sync.warming() });

    expect(askReady(assets)).toBe(false);

    run.frame();
    assets.world.sync(16);

    expect(assets.flow.posted).toEqual([]);

    holder.page?.worker().send({ prefix: true });
    assets.world.sync(32);

    expect(assets.flow.posted).toEqual([{ type: "ready" }]);
    expect(run.mock.ctx.state.sync.warm.done).toBeLessThan(run.mock.ctx.state.sync.warm.total);
  });
});
