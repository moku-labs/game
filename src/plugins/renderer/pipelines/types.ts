/**
 * @file renderer/pipelines — the types of the runner and its Worker (F258): the run's state in the renderer state, the
 * two messages between the page and the Worker, and the scope the Worker entry runs in.
 */
import type { PipelineFile, RecordedPipeline } from "./format";

/**
 * Where the run of the Worker stands. `"none"`: no run (a condition failed, no file, a stamp that does not match): the
 * warm-up runs as before. `"starting"`: the file is fetched. `"compiling"`: the Worker compiles. `"prefix"`: it compiled
 * the file's prefix. `"done"`: it compiled every program. `"failed"`: it stopped before (skipped, lost, an error, a cap,
 * another Pixi or WebGL at ready). `"recording"`: no Worker, the page records the programs it creates
 * (`?record-pipelines`, an agent build, PR 1b).
 */
export type RunState =
  | "none"
  | "starting"
  | "compiling"
  | "prefix"
  | "done"
  | "failed"
  | "recording";

/**
 * What the door command `game.pipelinesTake` answers (F258, R12): `"recording"` with no file while the page still
 * records, `"ready"` with the file once the run is complete, or with `null` when nothing was recorded (no WebGPU device,
 * a renderer that did not start, a page without `?record-pipelines`). `tap` is true when no scene build ended after a
 * `ready` within 120 s: the prefix is everything recorded by then, and the game needs a tap to pass its start.
 *
 * @example
 * ```ts
 * const taken: PipelinesTaken = { state: "recording", file: null, tap: false };
 * ```
 */
export type PipelinesTaken = {
  state: "recording" | "ready";
  file: PipelineFile | null;
  tap: boolean;
};

/**
 * The recording of one page (`?record-pipelines`, agent builds): every shader module, bind group layout, pipeline layout
 * and pipeline the engine's device created, deduplicated and in call order, the objects mapped to their indexes, and how
 * far the run is. Not public.
 */
export type Recorder = {
  /** The module codes, each once. */
  modules: { code: string }[];
  /** The index of each code in `modules`. */
  moduleCodes: Map<string, number>;
  /** The bind group layouts, each set of entries once. */
  groups: { entries: GPUBindGroupLayoutEntry[] }[];
  /** The index of each set of entries (its JSON) in `groups`. */
  groupKeys: Map<string, number>;
  /** The pipeline layouts, each list of group indexes once. */
  layouts: { bindGroupLayouts: number[] }[];
  /** The index of each list (joined) in `layouts`. */
  layoutKeys: Map<string, number>;
  /** The pipelines, in call order, each once. */
  pipelines: RecordedPipeline[];
  /** The JSON of each pipeline recorded. */
  pipelineKeys: Set<string>;
  /** The index of every module, bind group layout and pipeline layout the device made. */
  indexes: WeakMap<object, number>;
  /** Takes the wraps off the device; `undefined` before they are on. */
  remove: (() => void) | undefined;
  /** `undefined` before the engine asked for its device, `true` with one, `false` without (nothing is recorded). */
  device: boolean | undefined;
  /** The sampler limit of the recording adapter (`samplerLimit`). */
  samplers: number;
  /** The clock when the recording started. */
  startedAt: number;
  /** A `ready` went through: `warming()` answered false. */
  readySeen: boolean;
  /** The first scene build after that `ready` ended: its drawn frames are counted. */
  counting: boolean;
  /** Drawn frames counted since that build ended. */
  frames: number;
  /** `pipelines.length` at the mark: the prefix before the batchers move; `undefined` before the mark. */
  mark: number | undefined;
  /** The mark came from the 120 s cap: no scene build ended after a `ready`. */
  tap: boolean;
};

/**
 * What the page posts to the Worker, once: the parsed file and the canvas format of the page.
 */
export type StartMessage = { file: PipelineFile; canvas: GPUTextureFormat };

/**
 * Why a Worker compiled nothing: the page's canvas format is not the file's, the adapter's sampler limit is not the
 * file's, no adapter, no device, or a throw outside a compile.
 */
export type SkipReason = "canvas" | "samplers" | "adapter" | "device" | "error";

/**
 * What the Worker posts: the prefix compiled, at most once, then one end.
 */
export type WorkerMessage =
  | { prefix: true }
  | { end: "done"; failed: number }
  | { end: "skipped"; reason: SkipReason }
  | { end: "lost" };

/**
 * The scope the Worker entry installs itself on: the worker's global scope, or a test's stand-in.
 */
export type PipelineScope = {
  addEventListener(type: "message", listener: (event: MessageEvent<StartMessage>) => void): void;
  postMessage(message: WorkerMessage): void;
};

/**
 * Why a run ended where it did, in the `renderer:pipelines` log line: a `SkipReason` of the Worker, `"lost"` (its
 * device), `"no-file"`, `"bad-file"`, `"fetch-cap"`, `"engine"` and `"canvas"` (a stamp of another build or format),
 * `"worker"` (no Worker could be made), `"error"` and `"messageerror"` (the Worker's), `"prefix-cap"` and `"run-cap"`,
 * `"pixi"` and `"webgl"` (at ready), `"inert"` and `"start-failed"` (the host's start).
 */
export type RunReason =
  | SkipReason
  | "lost"
  | "no-file"
  | "bad-file"
  | "fetch-cap"
  | "engine"
  | "worker"
  | "messageerror"
  | "prefix-cap"
  | "run-cap"
  | "pixi"
  | "webgl"
  | "inert"
  | "start-failed";

/** A handle of the page's timer. */
export type TimerHandle = ReturnType<typeof globalThis.setTimeout>;

/**
 * The run of the Worker in the renderer state (spec 38). Not public.
 */
export type PipelinesState = {
  state: RunState;
  /**
   * The Worker compiled the file's prefix (or the whole file): `warming()` then waits only for the hand-over tokens.
   * Never cleared while the app lives (R7).
   */
  prefixReached: boolean;
  /** The warm step holds every probe: the state is `"starting"`, `"compiling"` or `"prefix"`. One field read a frame. */
  holding: boolean;
  /** The Worker of the run; terminated at its end and at the stop. */
  worker: Worker | undefined;
  /** The Blob URL the Worker was made from; revoked at the end of the run. */
  url: string | undefined;
  /** The fetch of the file while it runs; aborted at the stop. */
  fetching: AbortController | undefined;
  /** The caps of the run, armed while the page is visible. */
  timers: { prefix: TimerHandle | undefined; run: TimerHandle | undefined };
  /** Moves at every end and stop: an async step of an older run does nothing. */
  generation: number;
  /** The module codes of the loaded file, in an agent build: `renderer:late-pipeline` tells whether one was recorded. */
  codes: Set<string> | undefined;
  /** `stamp.pixi` of the loaded file, checked against the page's Pixi at ready. */
  pixi: string | undefined;
  /** The pipelines of the loaded file. */
  total: number;
  /** The compiles that failed in the Worker. */
  failed: number;
  /** Why the run ended where it did. */
  reason: RunReason | undefined;
  /** The clock (`clock.now()`) when the run started, NaN before. */
  startedAt: number;
  /** Clock ms from the start to the prefix, NaN before it. */
  prefixMs: number;
  /** Clock ms from the start to the end, NaN before it. */
  endMs: number;
  /** Visible ms the Worker ran before `since`; the caps count these. */
  spent: number;
  /** The clock when the page last turned visible during the Worker's run; NaN while hidden or with no Worker. */
  since: number;
  /** Removes the `visibilitychange` listener of the run. */
  unwatch: (() => void) | undefined;
  /** The recording of a `?record-pipelines` page of an agent build (PR 1b); `undefined` otherwise. */
  recorder: Recorder | undefined;
};
