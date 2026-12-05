/* eslint-disable unicorn/no-null -- the log line names a moment that never came `null` (delta spec R5). */
/**
 * @file renderer/pipelines — the runner of the Worker that compiles the game's GPU programs during the start (F258,
 * R5). `startRenderer` starts it first, before Pixi loads: it fetches `pipelines.json` next to the page, checks its
 * stamp against this build and this canvas, and hands it to a Worker made from the bundled source. While the run goes,
 * the warm step holds every probe (`holding`); the Worker's `prefix` message lets `warming()` end (`prefixReached`), its
 * end wakes the held probes, which then find their programs cached. Every way out ends the run once: the state, the
 * Worker terminated, the timers cleared, one `renderer:pipelines` log line, the probes woken. The caps count visible
 * time only, read from the document itself. Nothing here runs per frame.
 */
import type { HostModule, RendererCtx } from "../types";
import { canvasFormat } from "./canvas";
import { type PipelineFile, parsePipelineFile } from "./format";
import type { PipelinesState, RunReason, StartMessage, WorkerMessage } from "./types";
import { WORKER_SOURCE } from "./worker-source.generated";

/** The longest the fetch of the file may take, ms; then the run is `"none"`. */
export const FETCH_CAP_MS = 5000;

/** The longest the Worker may take to compile the prefix, in visible ms; then the run fails. */
export const PREFIX_CAP_MS = 30_000;

/** The longest the Worker may take to compile the whole file, in visible ms; then the run fails. */
export const RUN_CAP_MS = 120_000;

/** What the runner reads of the renderer besides its state: the host it checks at ready, and the wake of the probes. */
export type PipelineDeps = {
  host: Pick<HostModule, "ready" | "kind" | "pixi">;
  /** Asks for a frame: the held probes go on (`demand.request()`). */
  wake(): void;
};

/** How a run ended. */
type End = "none" | "done" | "failed";

/**
 * The engine id of this build, defined by `moku-game` on every page.
 *
 * @returns The id, or `undefined` when the page has none.
 */
function engineId(): string | undefined {
  return typeof __MOKU_GAME_ENGINE__ === "string" ? __MOKU_GAME_ENGINE__ : undefined;
}

/**
 * Tells whether this page records the programs (`?record-pipelines`): it then compiles them itself and loads no file.
 *
 * @returns True with the parameter in the URL.
 */
function recording(): boolean {
  return (
    typeof globalThis.location !== "undefined" &&
    new URLSearchParams(globalThis.location.search).has("record-pipelines")
  );
}

/**
 * Tells whether the runner tries a run: the WebGPU preference, a page with a document, `navigator.gpu` and `Worker`, a
 * mount, a warm-up to hold (`warm > 0`), an engine id, a page that ships the file (`__MOKU_GAME_PIPELINES__`), and no
 * recording. A game without the file fetches nothing.
 *
 * @param ctx - Domain context of the renderer plugin.
 * @returns True when it tries.
 */
function tries(ctx: RendererCtx): boolean {
  return (
    ctx.config.preference === "webgpu" &&
    typeof globalThis.document !== "undefined" &&
    typeof globalThis.navigator !== "undefined" &&
    globalThis.navigator.gpu !== undefined &&
    typeof globalThis.Worker === "function" &&
    ctx.config.mount !== undefined &&
    ctx.config.warm > 0 &&
    engineId() !== undefined &&
    typeof __MOKU_GAME_PIPELINES__ !== "undefined" &&
    __MOKU_GAME_PIPELINES__ === true &&
    !recording()
  );
}

/**
 * Clears the caps of the run.
 *
 * @param run - The run.
 */
function clearCaps(run: PipelinesState): void {
  if (run.timers.prefix !== undefined) globalThis.clearTimeout(run.timers.prefix);
  if (run.timers.run !== undefined) globalThis.clearTimeout(run.timers.run);

  run.timers.prefix = undefined;
  run.timers.run = undefined;
}

/**
 * Lets go of everything a run holds: the Worker terminated, its URL revoked, the fetch aborted, the caps cleared, the
 * visibility listener removed; the generation moves, so an async step of the run does nothing after it.
 *
 * @param run - The run.
 */
function release(run: PipelinesState): void {
  run.worker?.terminate();
  run.worker = undefined;

  if (run.url !== undefined) URL.revokeObjectURL(run.url);

  run.url = undefined;
  run.fetching?.abort();
  run.fetching = undefined;
  clearCaps(run);
  run.unwatch?.();
  run.unwatch = undefined;
  run.generation += 1;
}

/**
 * Milliseconds rounded for the log, `null` for a moment that never came.
 *
 * @param ms - The measured ms, NaN when none.
 * @returns The rounded ms, or `null`.
 * @example
 * ```ts
 * logMs(3612.4); // 3612
 * ```
 */
function logMs(ms: number): number | null {
  return Number.isNaN(ms) ? null : Math.round(ms);
}

/**
 * Ends the run once: everything it holds goes, the state and the reason are written, the `renderer:pipelines` line is
 * logged (a warning when it failed), and the probes it held get a frame.
 *
 * @param ctx - Domain context of the renderer plugin.
 * @param deps - The host and the wake.
 * @param end - Where it ended.
 * @param reason - Why, when not done.
 */
function endRun(ctx: RendererCtx, deps: PipelineDeps, end: End, reason?: RunReason): void {
  const run = ctx.state.pipelines;

  if (!run.holding) return;

  release(run);
  run.state = end;
  run.holding = false;
  run.reason = reason;
  run.endMs = ctx.deps.clock.now() - run.startedAt;
  if (end === "done") run.prefixReached = true;

  const detail = {
    state: end,
    ...(reason === undefined ? {} : { reason }),
    total: run.total,
    failed: run.failed,
    prefixMs: logMs(run.prefixMs),
    endMs: logMs(run.endMs)
  };

  if (end === "failed") ctx.log.warn("renderer:pipelines", detail);
  else ctx.log.info("renderer:pipelines", detail);

  // The probes waited for the Worker: one frame, and the warm step asks for the rest.
  deps.wake();
}

/**
 * Arms the caps of the run for the visible time it has left; nothing while the page is hidden.
 *
 * @param ctx - Domain context of the renderer plugin.
 * @param deps - The host and the wake.
 */
function armCaps(ctx: RendererCtx, deps: PipelineDeps): void {
  const run = ctx.state.pipelines;

  clearCaps(run);

  if (globalThis.document.hidden) return;

  run.since = ctx.deps.clock.now();

  if (!run.prefixReached) {
    run.timers.prefix = globalThis.setTimeout(
      () => endRun(ctx, deps, "failed", "prefix-cap"),
      Math.max(0, PREFIX_CAP_MS - run.spent)
    );
  }

  run.timers.run = globalThis.setTimeout(
    () => endRun(ctx, deps, "failed", "run-cap"),
    Math.max(0, RUN_CAP_MS - run.spent)
  );
}

/**
 * Counts the caps in visible time: a hidden page keeps what it spent and clears them, a visible one arms them again
 * for what is left. The runner listens itself: the host's own watch starts after its init.
 *
 * @param ctx - Domain context of the renderer plugin.
 * @param deps - The host and the wake.
 */
function watchVisible(ctx: RendererCtx, deps: PipelineDeps): void {
  const run = ctx.state.pipelines;
  const { document } = globalThis;
  const changed = (): void => {
    if (!document.hidden) {
      armCaps(ctx, deps);

      return;
    }

    if (!Number.isNaN(run.since)) run.spent += ctx.deps.clock.now() - run.since;

    run.since = Number.NaN;
    clearCaps(run);
  };

  document.addEventListener("visibilitychange", changed);
  run.unwatch = () => document.removeEventListener("visibilitychange", changed);
  armCaps(ctx, deps);
}

/**
 * Tells why the application cannot use the file's programs once it is up: WebGL drew instead of WebGPU, or another
 * Pixi than the recording one.
 *
 * @param host - The host.
 * @param pixi - `stamp.pixi` of the file.
 * @returns The reason, or `undefined` when they fit.
 */
function misfit(host: PipelineDeps["host"], pixi: string): RunReason | undefined {
  if (host.kind() !== "webgpu") return "webgl";

  const module = host.pixi();
  const version = module !== undefined && "VERSION" in module ? module.VERSION : undefined;

  return version === pixi ? undefined : "pixi";
}

/**
 * The Worker's messages: the prefix latches `warming()`; an end ends the run (`done`, or `failed` for a skip and a lost
 * device). A message after the run ended does nothing.
 *
 * @param ctx - Domain context of the renderer plugin.
 * @param deps - The host and the wake.
 * @param generation - The generation of the run that made the Worker.
 * @param message - The message.
 */
function onMessage(
  ctx: RendererCtx,
  deps: PipelineDeps,
  generation: number,
  message: WorkerMessage
): void {
  const run = ctx.state.pipelines;

  if (run.generation !== generation) return;

  if ("prefix" in message) {
    if (run.prefixReached) return;

    run.prefixReached = true;
    run.state = "prefix";
    run.prefixMs = ctx.deps.clock.now() - run.startedAt;

    if (run.timers.prefix !== undefined) globalThis.clearTimeout(run.timers.prefix);

    run.timers.prefix = undefined;

    return;
  }

  if (message.end === "done") {
    run.failed = message.failed;
    if (Number.isNaN(run.prefixMs)) run.prefixMs = ctx.deps.clock.now() - run.startedAt;
    endRun(ctx, deps, "done");

    return;
  }

  endRun(ctx, deps, "failed", message.end === "lost" ? "lost" : message.reason);
}

/**
 * Makes the Worker from the bundled source and hands it the file, once. A Worker that cannot be made fails the run.
 *
 * @param ctx - Domain context of the renderer plugin.
 * @param deps - The host and the wake.
 * @param start - The file and the canvas format.
 */
function startWorker(ctx: RendererCtx, deps: PipelineDeps, start: StartMessage): void {
  const run = ctx.state.pipelines;
  const generation = run.generation;

  try {
    run.url = URL.createObjectURL(new Blob([WORKER_SOURCE], { type: "text/javascript" }));
    run.worker = new Worker(run.url);
  } catch {
    endRun(ctx, deps, "failed", "worker");

    return;
  }

  run.state = "compiling";
  run.worker.addEventListener("message", (event: MessageEvent<WorkerMessage>) =>
    onMessage(ctx, deps, generation, event.data)
  );
  run.worker.addEventListener("error", () => {
    if (run.generation === generation) endRun(ctx, deps, "failed", "error");
  });
  run.worker.addEventListener("messageerror", () => {
    if (run.generation === generation) endRun(ctx, deps, "failed", "messageerror");
  });
  run.worker.postMessage(start);
  watchVisible(ctx, deps);
}

/**
 * Fetches and parses `pipelines.json` next to the page's `index.html`, at most `FETCH_CAP_MS`.
 *
 * @param run - The run: its controller is aborted by a stop.
 * @returns The file, or why there is none.
 */
async function fetchFile(run: PipelinesState): Promise<PipelineFile | RunReason> {
  const controller = new AbortController();
  const cap = globalThis.setTimeout(() => controller.abort(), FETCH_CAP_MS);

  run.fetching = controller;

  try {
    let response: Response;

    try {
      response = await globalThis.fetch(new URL("pipelines.json", globalThis.document.baseURI), {
        signal: controller.signal
      });
    } catch {
      return controller.signal.aborted ? "fetch-cap" : "no-file";
    }

    if (!response.ok) return "no-file";

    let json: unknown;

    try {
      json = await response.json();
    } catch {
      return controller.signal.aborted ? "fetch-cap" : "bad-file";
    }

    return parsePipelineFile(json) ?? "bad-file";
  } finally {
    globalThis.clearTimeout(cap);
    if (run.fetching === controller) run.fetching = undefined;
  }
}

/**
 * The fetch, the checks of the stamp and the Worker: an engine id or a canvas format that is not the file's ends the
 * run as `"none"`; a host already up that cannot use the programs fails it. A stop meanwhile makes nothing.
 *
 * @param ctx - Domain context of the renderer plugin.
 * @param deps - The host and the wake.
 * @returns Resolves once the Worker was made or the run ended.
 */
async function loadAndRun(ctx: RendererCtx, deps: PipelineDeps): Promise<void> {
  const run = ctx.state.pipelines;
  const generation = run.generation;
  const file = await fetchFile(run);

  if (run.generation !== generation) return;
  if (typeof file === "string") return endRun(ctx, deps, "none", file);
  if (file.stamp.engine !== engineId()) return endRun(ctx, deps, "none", "engine");

  const canvas = canvasFormat(ctx.deps.flow.features.all());

  if (file.stamp.canvas !== canvas) return endRun(ctx, deps, "none", "canvas");

  run.pixi = file.stamp.pixi;
  run.total = file.pipelines.length;

  if (typeof __MOKU_GAME_AGENT__ !== "undefined" && __MOKU_GAME_AGENT__) {
    run.codes = new Set(file.modules.map(module => module.code));
  }

  const unfit = deps.host.ready() ? misfit(deps.host, file.stamp.pixi) : undefined;

  if (unfit !== undefined) return endRun(ctx, deps, "failed", unfit);

  startWorker(ctx, deps, { file, canvas });
}

/**
 * Starts the run, first in `startRenderer`, before the host's init: `"starting"` at once when it tries (the warm step
 * holds every probe from now on), `"none"` otherwise. One run per start.
 *
 * @param ctx - Domain context of the renderer plugin.
 * @param deps - The host and the wake.
 */
export function startPipelines(ctx: RendererCtx, deps: PipelineDeps): void {
  const run = ctx.state.pipelines;

  if (run.state !== "none" || !tries(ctx)) return;

  run.state = "starting";
  run.holding = true;
  run.startedAt = ctx.deps.clock.now();
  // A throw after the fetch would hold the warm-up forever: no caps are armed before the Worker exists.
  const generation = run.generation;

  loadAndRun(ctx, deps).catch(() => {
    if (run.generation === generation) endRun(ctx, deps, "failed", "error");
  });
}

/**
 * The check at the host's ready: an application that drew with WebGL, or with another Pixi than the recording one,
 * cannot use the programs: the run fails, also one already done, and its prefix no longer ends `warming()`, also for
 * a run that failed after its prefix. A run
 * whose file has not come yet is checked when it comes.
 *
 * @param ctx - Domain context of the renderer plugin.
 * @param deps - The host and the wake.
 */
export function checkPipelines(ctx: RendererCtx, deps: PipelineDeps): void {
  const run = ctx.state.pipelines;

  if (run.pixi === undefined || run.state === "none") return;

  const unfit = misfit(deps.host, run.pixi);

  if (unfit === undefined) return;

  // The Worker's programs never fit this page: its prefix proves nothing, the probes warm as without the file.
  run.prefixReached = false;
  if (run.holding) {
    endRun(ctx, deps, "failed", unfit);
    return;
  }
  // A run that already failed (lost, error, a cap) only loses its latch; it was logged once.
  if (run.state === "failed") return;

  run.state = "failed";
  run.reason = unfit;
  ctx.log.warn("renderer:pipelines", {
    state: "failed",
    reason: unfit,
    total: run.total,
    failed: run.failed
  });
}

/**
 * Ends a run whose host did not come up: its init threw (`"start-failed"`, the start rethrows) or left it inert or
 * unsupported (`"inert"`). The run is `"none"`.
 *
 * @param ctx - Domain context of the renderer plugin.
 * @param deps - The host and the wake.
 * @param reason - Why.
 */
export function abandonPipelines(
  ctx: RendererCtx,
  deps: PipelineDeps,
  reason: "inert" | "start-failed"
): void {
  endRun(ctx, deps, "none", reason);
}

/**
 * Stops the run, from state alone (`onStop` has no context): the Worker terminated, the timers cleared, the fetch
 * aborted, the generation moved; the state starts over.
 *
 * @param run - The pipelines branch of the plugin state.
 */
export function stopPipelines(run: PipelinesState): void {
  release(run);
  run.state = "none";
  run.holding = false;
  run.prefixReached = false;
  run.codes = undefined;
  run.pixi = undefined;
  run.total = 0;
  run.failed = 0;
  run.reason = undefined;
  run.startedAt = Number.NaN;
  run.prefixMs = Number.NaN;
  run.endMs = Number.NaN;
  run.spent = 0;
  run.since = Number.NaN;
}
