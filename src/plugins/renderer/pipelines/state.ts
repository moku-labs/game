/**
 * @file renderer/pipelines — state factory of the run of the Worker (F258).
 */
import type { PipelinesState } from "./types";

/**
 * Creates the state of a renderer whose Worker never ran: no run, no latch, nothing held, no Worker, no timer.
 *
 * @returns The pipelines branch of the plugin state.
 */
export function createPipelinesState(): PipelinesState {
  return {
    state: "none",
    prefixReached: false,
    holding: false,
    worker: undefined,
    url: undefined,
    fetching: undefined,
    timers: { prefix: undefined, run: undefined },
    generation: 0,
    codes: undefined,
    pixi: undefined,
    total: 0,
    failed: 0,
    reason: undefined,
    startedAt: Number.NaN,
    prefixMs: Number.NaN,
    endMs: Number.NaN,
    spent: 0,
    since: Number.NaN,
    unwatch: undefined,
    recorder: undefined
  };
}
