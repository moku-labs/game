/**
 * @file visual — the types of the visual tests: the descriptor a game writes, the setup and the
 * options of the runner, and the report it answers. The headless leg reads the descriptor and
 * writes `state.json` and `describe.json`; the browser leg reads `page`, `pixels`, `renderer` and
 * `tolerance`, writes `screen.webp` (`screen.webgl.webp` in the WebGL leg) and fills the pixel
 * fields of a checkpoint result. The Chrome types at the end
 * are the part of Playwright the browser leg calls, written out, so no type of `playwright-core`
 * enters the package.
 */
import type { AnimApi } from "../plugins/anim/types";
import type { Api as ClockApi } from "../plugins/clock/types";
import type { commands } from "../plugins/flow/doors/commands";
import type { ControlApp, InputOf } from "../plugins/flow/doors/types";
import type { HeadlessApp, Repro } from "../plugins/flow/headless";
import type { Api as FlowApi } from "../plugins/flow/types";
import type { InputApi } from "../plugins/input/types";
import type { Api as LifecycleApi } from "../plugins/lifecycle/types";
import type { Json, Api as ModelApi, RngState } from "../plugins/model/types";
import type { Api as RendererApi } from "../plugins/renderer/types";
import type { Api as TimeApi } from "../plugins/time/types";
import type { UiApi, UiNode } from "../plugins/ui/types";
import type { Api as WorldApi } from "../plugins/world/types";

/** The base commands of the `/control` door, keyed by their short names. */
type Catalogue = typeof commands;

/**
 * The commands a step may name: the catalogue of `/control` minus `bookmark` (it only reads),
 * `capture` (the runner captures by itself) and `debug` (debug drawing would enter a baseline). A
 * command the catalogue gains is a step with no change to the runner.
 *
 * @example
 * ```ts
 * const name: StepCommand = "tap"; // also "answer", "walk", "step", "reducedMotion", ...
 * ```
 */
export type StepCommand = Exclude<keyof Catalogue, "bookmark" | "capture" | "debug">;

/**
 * Where a visual test starts: what `game.restore` loads, a repro without its route. The player
 * is required; the session, the rng and the checkpoint are optional, as in a repro.
 *
 * @example
 * ```ts
 * // A save with a plank ready for the first order, entered at Home.
 * const start: VisualStart = { player: { coins: 40, orders: [] }, checkpoint: "home" };
 * ```
 */
export type VisualStart = Omit<Repro, "route">;

/**
 * One step of a visual test: a `/control` command by its short name with that command's input,
 * typed from the catalogue, or a checkpoint by its name. A checkpoint lands every motion
 * (`anim.finishAll()`) before its snapshot; with `finish: false` it does not, and the snapshot
 * shows the motions where they stand after the same frames in both legs (F87).
 *
 * @example
 * ```ts
 * // Tap Play, answer the order on the board, then compare the screen with its baseline.
 * const steps: VisualStep[] = [
 *   { tap: { key: "play" } },
 *   { answer: { intent: "deliver", payload: { orderId: "o1" } } },
 *   { checkpoint: "open" },
 *   // The hint that fades out at the end of its animation, caught while it still shows.
 *   { checkpoint: "hint", finish: false }
 * ];
 * ```
 */
export type VisualStep =
  | { checkpoint: string; finish?: boolean }
  | { [K in StepCommand]: { [P in K]: InputOf<Catalogue[K]["input"]> } }[StepCommand];

/**
 * A log error a visual test may log without failing: the event, the part of its `data` that has to match (as
 * `log.expect().toHaveEvent` matches; left out, every entry of the event is allowed) and why it is allowed. It covers
 * the headless leg and the page of the browser leg. One that no leg of the run logged fails the test.
 *
 * @example
 * ```ts
 * // The staff card leaves the board in the frame its flight starts.
 * const allowed: AllowedError = {
 *   event: "anim:target-missing",
 *   data: { key: "c300" },
 *   why: "the strip is rebuilt while the card flies"
 * };
 * ```
 */
export type AllowedError = {
  event: string;
  data?: Readonly<Record<string, Json>>;
  why: string;
};

/**
 * A visual test as `defineVisualTest` answers it: its name, where it starts, its steps, `webgl`, true when it also
 * runs in the WebGL leg, and `allowErrors` when it was given. Frozen data; nothing runs at definition.
 *
 * @example
 * ```ts
 * const test: VisualTest = defineVisualTest("reward-popup", {
 *   start: { player: { coins: 40 }, checkpoint: "home" },
 *   steps: [{ tap: { key: "play" } }, { checkpoint: "board" }]
 * });
 * test.name; // "reward-popup"
 * test.webgl; // false
 * Object.isFrozen(test.steps); // true
 * ```
 */
export type VisualTest = {
  readonly name: string;
  readonly start: Readonly<VisualStart>;
  readonly steps: readonly VisualStep[];
  readonly webgl: boolean;
  readonly allowErrors?: readonly AllowedError[];
};

/**
 * What the runner needs of an app: the control app, the plugins the base commands act on and
 * the plugins the readers read. Every app composed with the screen set fits.
 *
 * @example
 * ```ts
 * const app: VisualApp = createApp({ plugins: [...screen, boardFeature], pluginConfigs });
 * ```
 */
export type VisualApp = ControlApp & {
  readonly anim: AnimApi;
  readonly ui: UiApi;
  readonly renderer: RendererApi;
  readonly world: WorldApi;
  readonly model: ModelApi;
  readonly input: InputApi;
  readonly lifecycle: LifecycleApi;
  /** The clock: the pixel leg puts its moment on the page, so both legs see one `clock.now()`. */
  readonly clock: ClockApi;
};

/**
 * The dev page the browser leg opens: its URL, the viewport width in CSS px (390 by default), the
 * device scale (2 by default) and which Chrome to launch. The page height follows the inert frame
 * of the renderer: 520 for a 390 wide portrait game at the default 4:3. Without `browser` the leg
 * launches Playwright's own Chromium, and the system Chrome when that one is not installed.
 *
 * @example
 * ```ts
 * // The fixture's dev server, a 390 px wide phone at 2x, the system Chrome.
 * const page: VisualPage = { url: "http://localhost:3000/", browser: { channel: "chrome" } };
 * ```
 */
export type VisualPage = {
  url: string;
  width?: number;
  deviceScaleFactor?: number;
  browser?: { channel?: string; executablePath?: string };
};

/**
 * How the runner builds a game: a fresh app per test, not started, with the screen set
 * composed; the renderer stays inert in Bun. `page` is the dev page of the pixel leg.
 *
 * @example
 * ```ts
 * // tests/visual/run.ts of a game.
 * const setup: VisualSetup = { app: () => createScreenGame().app, page: { url: "http://localhost:3000/" } };
 * ```
 */
export type VisualSetup = {
  app: () => VisualApp;
  page?: VisualPage;
};

/**
 * How far a pixel may differ: `threshold` is the largest channel delta that still counts as the
 * same pixel, `ratio` the share of differing pixels a checkpoint tolerates.
 *
 * @example
 * ```ts
 * const tolerance: VisualTolerance = { ratio: 0.001, threshold: 24 }; // the defaults; a packed run: ratio 0.015
 * ```
 */
export type VisualTolerance = { ratio: number; threshold: number };

/**
 * The backend the browser leg draws with: `"webgpu"`, or `"webgl"` for the WebGL leg.
 *
 * @example
 * ```ts
 * const renderer: VisualRenderer = "webgl"; // what --webgl asks for
 * ```
 */
export type VisualRenderer = "webgpu" | "webgl";

/**
 * The options of a run. Each one left out comes from the command line (`argv`), then from its
 * default: `dir` `"tests/visual"`, `update` false, `pixels` true with a `page` on a Mac, `packed` false,
 * `renderer` `"webgpu"`, `settleFrames` 600, `tolerance` `{ ratio: 0.001, threshold: 24 }` (`ratio` 0.015 in a packed run),
 * `argv` `process.argv.slice(2)`. An option given here wins over a flag. `renderer: "webgl"`
 * runs only the tests with `webgl: true`, on the page with `?renderer=webgl`, and compares their
 * pictures with `screen.webgl.webp`. `packed: true` is a run on the packed build: it only reads
 * baselines, never writes one, and names its differences `screen.packed.actual.webp`.
 *
 * @example
 * ```ts
 * // The same as `bun tests/visual/run.ts --only reward-popup --no-pixels`.
 * const options: VisualOptions = { only: ["reward-popup"], pixels: false };
 * // The same as `bun tests/visual/run.ts --webgl`.
 * const webgl: VisualOptions = { renderer: "webgl" };
 * // The same as `bun tests/visual/run.ts --no-verify-frames`: skipped frames are not checked.
 * const unchecked: VisualOptions = { verifyFrames: false };
 * // The same as `bun tests/visual/run.ts --no-log-errors`: logged errors are printed and fail nothing.
 * const printed: VisualOptions = { logErrors: false };
 * ```
 */
export type VisualOptions = {
  dir?: string;
  update?: boolean;
  pixels?: boolean;
  /**
   * The pixel leg runs on the packed build: it compares each picture with the baseline the sources
   * wrote (`screen.webp`, `screen.webgl.webp`), writes none (a missing one fails the test), and
   * names a difference `screen.packed.actual.webp` and `screen.packed.diff.webp`. It changes the
   * rules and the file names only: the script serves the packed page itself (for example
   * `moku-game dev --packed`), else the pictures are the sources'. Not with `update`, and not
   * without the pixel leg: both throw. `false` by default, `true` with `--packed`.
   *
   * @example
   * ```ts
   * // The same as `bun tests/visual/run.ts --packed`: baselines are only read.
   * const packed: VisualOptions = { packed: true };
   * ```
   */
  packed?: boolean;
  /**
   * The browser leg turns on `debug.verifyFrames` and fails a test on the first
   * `renderer:missed-frame`, `renderer:missed-mark` or `renderer:stale-picture` of the page, and on
   * the first `effects:broken`, `renderer:warm-failed` or `renderer: pixel read failed`, also one
   * logged while the page loaded; `true` by default, `false` with `--no-verify-frames`.
   */
  verifyFrames?: boolean;
  /**
   * A test fails on an error-level log entry of the headless leg, or of the page of the browser leg, its load included,
   * that its `allowErrors` does not list, and on an entry of `allowErrors` no leg logged; `true` by default. `false`
   * (`--no-log-errors`) prints them and fails nothing.
   */
  logErrors?: boolean;
  renderer?: VisualRenderer;
  only?: readonly string[];
  settleFrames?: number;
  tolerance?: VisualTolerance;
  argv?: readonly string[];
};

/**
 * What a comparison with a baseline file found: the same content, a different one, or no
 * baseline (or `--update`), so the file was written.
 *
 * @example
 * ```ts
 * const outcome: Outcome = "written"; // the first run of a new checkpoint
 * ```
 */
export type Outcome = "same" | "different" | "written";

/**
 * The outcome of one checkpoint. `first` is the JSON path of the first difference, the state's
 * before the describe's. `pixels` is `"skipped"` when the pixel leg did not run; `pixelRatio`
 * and `verdict` come with a pixel difference.
 *
 * @example
 * ```ts
 * // The player's coins differ from the baseline; the layout is the same.
 * const result: CheckpointResult = {
 *   name: "claimed", state: "different", describe: "same", pixels: "skipped", first: "player.coins"
 * };
 * ```
 */
export type CheckpointResult = {
  name: string;
  state: Outcome;
  describe: Outcome;
  pixels: Outcome | "skipped";
  pixelRatio?: number;
  first?: string;
  verdict?: "rendering" | "behaviour";
};

/**
 * An error-level log entry of a visual test: where in the test it was logged (`"the start"`, `"step 4 (answer)"` or
 * `"the stop"`; with `the page, ` before it when only the page of the browser leg logged it), its event, its data as plain JSON without the `Error`, the message of that `Error`, and how many equal
 * entries were logged there.
 *
 * @example
 * ```ts
 * // A world system that threw in each of the 600 frames of a settle.
 * const logged: LoggedError = {
 *   where: "step 1 (walk)",
 *   event: "world:system-failed",
 *   data: { system: "puzzles.cometFlights", phase: "tick" },
 *   message: "boom",
 *   count: 600
 * };
 * ```
 */
export type LoggedError = {
  where: string;
  event: string;
  data?: unknown;
  message?: string;
  count: number;
};

/**
 * The outcome of one visual test: every checkpoint it reached, the error that ended it early, and `log`, present only
 * when the test logged an error it does not allow, or never logged one it allows. It holds both legs: an error the page
 * of the browser leg logged as well is listed once, as the headless leg's, and an allowed error is unused when neither
 * leg logged it. A test that ended early in either leg has no `unused`: the steps left out could have logged them.
 * `timings`, only after the pixel leg played the test (F311), is the real time of its phases in milliseconds: `totalMs`
 * the whole test; `openMs` a fresh context and page, the load and the boot of the game up to its first gate;
 * `commandMs` the commands' own work before their first frame (a restore, a tap); `stepMs` the `steps` frames stepped;
 * `frameMs` the yields after them; `loadMs` the waits for a warm that loads; `captureMs` the pictures taken and
 * encoded and the state read at the checkpoints; `compareMs` the baselines read, compared and written. What is left
 * of `totalMs` went to the calls between Bun and the page.
 *
 * @example
 * ```ts
 * const result: VisualTestResult = {
 *   name: "reward-popup",
 *   checkpoints: [{ name: "open", state: "same", describe: "same", pixels: "skipped" }]
 * };
 * ```
 */
export type VisualTestResult = {
  name: string;
  checkpoints: readonly CheckpointResult[];
  error?: string;
  log?: { errors: readonly LoggedError[]; unused: readonly AllowedError[] };
  timings?: {
    totalMs: number;
    openMs: number;
    steps: number;
    commandMs: number;
    stepMs: number;
    frameMs: number;
    loadMs: number;
    captureMs: number;
    compareMs: number;
  };
};

/**
 * What `runVisualTests` answers: `ok` is true when no test failed, no outcome is `"different"` and, unless `logErrors`
 * is false, no test has a `log`. `timings`, only after the pixel leg, sums the `timings` of every test (F311).
 *
 * @example
 * ```ts
 * const report: VisualReport = await runVisualTests(setup, [rewardPopup], { argv: [] });
 * process.exitCode = report.ok ? 0 : 1;
 * ```
 */
export type VisualReport = {
  ok: boolean;
  tests: readonly VisualTestResult[];
  timings?: NonNullable<VisualTestResult["timings"]>;
};

/** The options of a run with every default filled in; `only` left out selects every test. */
export type VisualRun = {
  dir: string;
  update: boolean;
  pixels: boolean;
  packed: boolean;
  verifyFrames: boolean;
  logErrors: boolean;
  renderer: VisualRenderer;
  only?: readonly string[];
  settleFrames: number;
  tolerance: VisualTolerance;
};

/** What the command line asked for: the flags it carried, nothing else. */
export type VisualFlags = {
  dir?: string;
  update?: boolean;
  pixels?: boolean;
  packed?: boolean;
  verifyFrames?: boolean;
  logErrors?: boolean;
  renderer?: VisualRenderer;
  only?: readonly string[];
};

/** What the settle loop needs of an app: the frame step and where the graph stands. */
export type SettleApp = {
  readonly time: Pick<TimeApi, "step">;
  readonly flow: Pick<FlowApi, "state">;
};

/** What the readers need of an app: the headless app plus the model, the world and the ui. */
export type ReaderApp = HeadlessApp & {
  readonly model: ModelApi;
  readonly world: WorldApi;
  readonly ui: UiApi;
};

/** The state a checkpoint saves in `state.json`: where the graph rests and the committed trees. */
export type VisualState = {
  path: string;
  player: Json;
  session: Json;
  rng: Readonly<RngState>;
};

/** One keyed view of a projection as `describe.json` keeps it: no entity id, no skipped component. */
export type VisualView = {
  projection: string;
  key: string;
  components: Record<string, Json>;
};

/** The screen a checkpoint saves in `describe.json`: the ui tree and the keyed views. */
export type VisualDescribe = { ui: UiNode; views: readonly VisualView[] };

/** What a comparison with one baseline file found, and the path of the first difference. */
export type Checked = { outcome: Outcome; first?: string };

/**
 * What the pixel comparison of a checkpoint found: `first` is `"size"` when the two pictures differ
 * in size, `pixelRatio` the share of differing pixels when it is over the tolerance.
 */
export type PixelCheck = Checked & { pixelRatio?: number };

/**
 * What the browser leg found at one checkpoint: the page's state against `state.json` (none when
 * the file is missing) and the pixels against `screen.webp`, or `screen.webgl.webp` in the WebGL
 * leg; a packed run reads the same baseline.
 */
export type PixelFound = { state: Checked | undefined; pixels: PixelCheck };

/** The options of `chromium.launch` the leg passes: the Chrome, and the WebGPU flags. */
export type LaunchOptions = { channel?: string; executablePath?: string; args: string[] };

/** The options of `browser.newContext` the leg passes: a phone-shaped page with touch. */
export type ContextOptions = {
  viewport: { width: number; height: number };
  deviceScaleFactor: number;
  isMobile: boolean;
  hasTouch: boolean;
};

/** The calls the leg makes on a Playwright page. */
export type ChromePage = {
  addInitScript(script: { content: string }): Promise<unknown>;
  goto(url: string): Promise<unknown>;
  waitForFunction(
    fn: () => boolean,
    argument: undefined,
    options: { timeout: number }
  ): Promise<unknown>;
  waitForLoadState(state: "networkidle", options: { timeout: number }): Promise<void>;
  evaluate<R, A>(fn: (argument: A) => R | Promise<R>, argument: A): Promise<R>;
  close(): Promise<void>;
};

/** The call the leg makes on a Playwright browser context. */
export type ChromeContext = { newPage(): Promise<ChromePage>; close(): Promise<void> };

/** The calls the leg makes on a Playwright browser. */
export type ChromeBrowser = {
  newContext(options: ContextOptions): Promise<ChromeContext>;
  close(): Promise<void>;
};

/** The call the leg makes on `chromium` of `playwright-core`. */
export type Chromium = { launch(options: LaunchOptions): Promise<ChromeBrowser> };
