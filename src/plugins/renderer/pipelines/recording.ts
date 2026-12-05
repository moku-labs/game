/* eslint-disable unicorn/no-null -- the door answers JSON: a recording without a file answers `null` (spec R12). */
/**
 * @file renderer/pipelines — one recording run of a `?record-pipelines` page of an agent build (F258, R12), what
 * `moku-game pipelines` loads in WebKit. The runner stays `"none"` and no file is loaded; the state is `"recording"`
 * and the warm step holds every probe, as it would for the Worker, until the mark: `FIRST_WINDOW_FRAMES` drawn frames
 * after the first scene build that ends after a `ready` went through (`warming()` answered false), or, when none comes
 * within `START_CAP_MS`, at the first take after it. The pipelines recorded by then are the file's prefix. Then the
 * probes go and the warm-up creates the rest; the run is complete once every probe was drawn and no hand-over token is
 * open, after the first screen stood. The door command `game.pipelinesTake` reads it through the renderer API object.
 * Nothing here runs in a release build: every caller sits behind the agent guard.
 */
import type { OwnGpu } from "../host/types";
import type { WarmState } from "../sync/types";
import type { HostModule, RendererCtx } from "../types";
import { canvasFormat } from "./canvas";
import { samplerLimit } from "./device";
import { createRecorder, recordedFile, wrapDevice } from "./record";
import type { PipelinesState, PipelinesTaken } from "./types";

/** Drawn frames of the first screen the prefix takes in, after its scene build ended (10 s at 60 fps). */
export const FIRST_WINDOW_FRAMES = 600;

/** The longest the recording waits for a scene build after a `ready`, ms; then the mark is what was recorded. */
export const START_CAP_MS = 120_000;

/** What a take needs besides the state: the host whose Pixi stamps the file, and the wake of the held probes. */
export type TakeDeps = {
  host: Pick<HostModule, "pixi">;
  /** Asks for a frame: the probes go on (`demand.request()`). */
  wake(): void;
};

/** The take of every renderer API object of a recording page, for the door command. */
// eslint-disable-next-line no-restricted-syntax -- keyed by the renderer API object: each app has its own entry, which is what L5 protects.
const takes = /*#__PURE__*/ new WeakMap<object, () => PipelinesTaken>();

/**
 * Tells whether this page records the programs.
 *
 * @returns True with `record-pipelines` in the URL.
 */
function recordingPage(): boolean {
  return (
    typeof globalThis.location !== "undefined" &&
    new URLSearchParams(globalThis.location.search).has("record-pipelines")
  );
}

/**
 * The engine id of this build.
 *
 * @returns The id, or the empty string on a page without one: no runner takes such a file.
 */
function engineId(): string {
  return typeof __MOKU_GAME_ENGINE__ === "string" ? __MOKU_GAME_ENGINE__ : "";
}

/**
 * The version of the Pixi that draws.
 *
 * @param host - The host.
 * @returns `pixi.VERSION`, or the empty string before Pixi loaded.
 */
function pixiVersion(host: TakeDeps["host"]): string {
  const module = host.pixi();
  const version = module !== undefined && "VERSION" in module ? module.VERSION : undefined;

  return typeof version === "string" ? version : "";
}

/**
 * Starts the recording of a `?record-pipelines` page, right after the runner, which stays `"none"` on it: the state is
 * `"recording"` and the warm step holds every probe from now on.
 *
 * @param ctx - Domain context of the renderer plugin.
 */
export function startRecording(ctx: RendererCtx): void {
  const run = ctx.state.pipelines;

  if (run.state !== "none" || !recordingPage()) return;

  run.recorder = createRecorder(ctx.deps.clock.now());
  run.state = "recording";
  run.holding = true;
}

/**
 * Puts the recorder on the engine's own device, before `app.init` (`initTimed`), and on the device of every restore.
 * Without a device nothing is recorded: the probes are no longer held, and the take answers no file.
 *
 * @param run - The pipelines branch of the plugin state.
 * @param gpu - The engine's own adapter and device, or `undefined` when it got none.
 */
export function attachRecorder(run: PipelinesState, gpu: OwnGpu | undefined): void {
  const recorder = run.recorder;

  if (recorder === undefined) return;

  recorder.remove?.();
  recorder.remove = undefined;

  if (gpu === undefined) {
    // A restore that got no device keeps what the first one recorded.
    if (recorder.device !== true) abandonRecording(run);

    return;
  }

  recorder.device = true;
  recorder.samplers = samplerLimit(gpu.adapter.limits);
  recorder.remove = wrapDevice(recorder, gpu.device);
}

/**
 * Ends a recording whose renderer did not come up, or got no device: nothing is held, the take answers no file.
 *
 * @param run - The pipelines branch of the plugin state.
 */
export function abandonRecording(run: PipelinesState): void {
  if (run.recorder === undefined) return;

  run.recorder.device = false;
  run.holding = false;
}

/**
 * Notes what `warming()` answered: false lets a `ready` through, and the first scene build after it is the first screen.
 *
 * @param run - The pipelines branch of the plugin state.
 * @param warming - The answer.
 */
export function noteWarming(run: PipelinesState, warming: boolean): void {
  if (!warming && run.recorder !== undefined) run.recorder.readySeen = true;
}

/**
 * Sets the mark: the prefix is every pipeline recorded so far, and the probes are no longer held.
 *
 * @param run - The pipelines branch of the plugin state.
 * @param capped - True when no scene build ended after a `ready` in time.
 */
function markRecording(run: PipelinesState, capped: boolean): void {
  const recorder = run.recorder;

  if (recorder === undefined) return;

  recorder.mark = recorder.pipelines.length;
  recorder.tap = capped;
  run.holding = false;
}

/**
 * The recording's part of a drawn frame's warm step: once a scene build ended after a `ready`, it counts the frame and
 * asks for the next one, so a still screen gets its frames too; at `FIRST_WINDOW_FRAMES` it sets the mark, and the
 * frame it asks for draws the first probes. Nothing before or after.
 *
 * @param run - The pipelines branch of the plugin state.
 * @param sceneEnded - A scene build ended in this frame.
 * @param request - Asks for a frame.
 */
export function recordStep(run: PipelinesState, sceneEnded: boolean, request: () => void): void {
  const recorder = run.recorder;

  if (recorder === undefined || recorder.mark !== undefined || recorder.device !== true) return;
  if (!recorder.counting && !(recorder.readySeen && sceneEnded)) return;

  recorder.counting = true;
  recorder.frames += 1;

  if (recorder.frames >= FIRST_WINDOW_FRAMES) markRecording(run, false);

  request();
}

/**
 * Tells whether the warm-up created everything after the mark: every probe drawn, no hand-over token open, the first
 * screen stood (or nothing was queued at all).
 *
 * @param warm - The warm-up's state.
 * @returns True when the run is complete.
 */
function warmedUp(warm: Readonly<WarmState>): boolean {
  return warm.done >= warm.total && warm.expected === 0 && (warm.open || warm.total === 0);
}

/**
 * The take of `game.pipelinesTake`: `"recording"` while the run goes, `"ready"` with the file once it is complete, and
 * `"ready"` with no file when nothing could be recorded. The first take after `START_CAP_MS` without a scene build after
 * a `ready` sets the mark itself, with `tap: true`, and wakes the probes.
 *
 * @param ctx - Domain context of the renderer plugin.
 * @param deps - The host and the wake.
 * @returns What the door answers.
 */
export function takeRecording(ctx: RendererCtx, deps: TakeDeps): PipelinesTaken {
  const run = ctx.state.pipelines;
  const recorder = run.recorder;

  if (recorder === undefined || recorder.device === false) {
    return { state: "ready", file: null, tap: false };
  }

  if (recorder.mark === undefined) {
    const waits =
      recorder.device === undefined ||
      recorder.counting ||
      ctx.deps.clock.now() - recorder.startedAt < START_CAP_MS;

    if (waits) return { state: "recording", file: null, tap: false };

    markRecording(run, true);
    deps.wake();
  }

  if (!warmedUp(ctx.state.sync.warm)) return { state: "recording", file: null, tap: recorder.tap };

  return {
    state: "ready",
    file: recordedFile(recorder, {
      engine: engineId(),
      pixi: pixiVersion(deps.host),
      samplers: recorder.samplers,
      canvas: canvasFormat(ctx.deps.flow.features.all())
    }),
    tap: recorder.tap
  };
}

/**
 * Lets the door command reach the recording of a renderer through its API object, which is `app.renderer`.
 *
 * @param renderer - The renderer API object.
 * @param take - Its take.
 */
export function registerTake(renderer: object, take: () => PipelinesTaken): void {
  takes.set(renderer, take);
}

/**
 * The take of the renderer behind an API object (the body of `game.pipelinesTake`).
 *
 * @param renderer - `app.renderer`.
 * @returns What the door answers: `"ready"` with no file for a renderer that records nothing.
 */
export function takePipelines(renderer: object): PipelinesTaken {
  return takes.get(renderer)?.() ?? { state: "ready", file: null, tap: false };
}

/**
 * Stops the recording, from state alone: the wraps come off the device, the recording goes.
 *
 * @param run - The pipelines branch of the plugin state.
 */
export function stopRecording(run: PipelinesState): void {
  run.recorder?.remove?.();
  run.recorder = undefined;
}
