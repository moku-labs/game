/**
 * @file renderer — the stages of the warm-up step's perf and bench files (F258): a renderer whose warm-up never queued
 * a probe, one whose probes wait while a scene builds, and one whose run ended and was reported. Not a test file.
 */
import { withDeps } from "../../lifecycle";
import type { SyncCtx } from "../../sync/types";
import { warmStep } from "../../sync/warm";
import { createMockRenderer, type MockRenderer } from "../mock-renderer";

/** A started renderer and the sync context its step runs with. */
export type WarmStage = { mock: MockRenderer; sctx: SyncCtx };

/** The owner of the scene build of the paused stage. */
const OWNER = { kind: "plugin", name: "scenes" } as const;

/** The most steps a run of the fake Pixi takes to end: 24 content probes at `warm: 1`, with room. */
const MAX_STEPS = 64;

/**
 * A started renderer over the fake Pixi, in one of the three moments of the warm-up step.
 *
 * @param moment - `"empty"`: `warm: 0`, nothing ever queued; `"paused"`: the content probes queued while a scene builds,
 *   the pair sent once; `"ended"`: the run drawn or abandoned, its last pair sent.
 * @returns The renderer and the sync context.
 */
export async function warmStage(moment: "empty" | "paused" | "ended"): Promise<WarmStage> {
  const mock = createMockRenderer({ config: { warm: moment === "empty" ? 0 : 1 } });

  await mock.start();

  const { host, viewport, demand, kept } = mock.modules;
  const sctx: SyncCtx = { ctx: withDeps(mock.ctx), deps: { host, viewport, demand, kept } };
  const { warm } = mock.ctx.state.sync;

  if (moment === "paused") {
    mock.world.projection.build([], OWNER, [{ name: "items", sort: "none" }], 4);
    // The first paused step sends the run's first pair; every later one sends nothing.
    warmStep(sctx);

    if (warm.head >= warm.queue.length) throw new Error("warm fixture: no probe waits");
  }

  if (moment === "ended") {
    for (let step = 0; step < MAX_STEPS && warm.head < warm.queue.length; step += 1) warmStep(sctx);
    warmStep(sctx);

    if (warm.head < warm.queue.length) throw new Error("warm fixture: the run did not end");
  }

  return { mock, sctx };
}
