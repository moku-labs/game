/**
 * @file renderer/pipelines — the one rule of "the warm-up still runs" (F258, R7), read by `sync.warming()` (what
 * `assets`' `ready` waits for) and by the monitor's `renderer:late-pipeline` (a pipeline made after it is one the
 * warm-up missed). It lives outside both modules, which may not import each other's code.
 */
import type { WarmState } from "../sync/types";
import type { PipelinesState } from "./types";

/**
 * Tells whether the warm-up still runs, on a renderer that can warm. Once the Worker compiled the file's prefix (a
 * latch): only while a hand-over token of `filters.expect` is open; the probes the Worker holds back no longer count, a
 * failure after the latch included. Before it, while the file is fetched or compiled: always. Otherwise (no Worker, or
 * it failed before the prefix): while probes are queued and not drawn, or a token is open. A few field reads; allocates
 * nothing.
 *
 * @param warm - The warm-up's counts.
 * @param run - The run of the Worker.
 * @returns True while the warm-up runs.
 */
export function warmUpRuns(
  warm: Readonly<Pick<WarmState, "done" | "total" | "expected">>,
  run: Readonly<Pick<PipelinesState, "state" | "prefixReached">>
): boolean {
  if (run.prefixReached) return warm.expected > 0;
  if (run.state === "starting" || run.state === "compiling") return true;

  return warm.done < warm.total || warm.expected > 0;
}
