/**
 * @file visual — `runVisualTests`, the runner a game's script calls, and `parseVisualArgv`, its
 * command line. It resolves the options, selects the tests (in the WebGL leg, the ones with
 * `webgl: true`), runs the headless leg and then, with `pixels` on, the browser leg, prints one line per checkpoint through the branded console of
 * `@moku-labs/common/cli` and answers one report. The game's script sets the exit code.
 */
import { createBrandConsole } from "@moku-labs/common/cli";
import { checkVisualTest } from "./define";
import { runBrowserLeg, sumTimings } from "./leg-browser";
import { runHeadlessLeg } from "./leg-headless";
import { logMessages, withPageLog } from "./log-check";
import type {
  CheckpointResult,
  VisualFlags,
  VisualOptions,
  VisualReport,
  VisualRun,
  VisualSetup,
  VisualTest,
  VisualTestResult
} from "./types";

/** The folder of the visual tests, relative to where the script runs. */
const DEFAULT_DIR = "tests/visual";

/** The most frames a settle runs: ten seconds at 60 fps. */
const DEFAULT_SETTLE_FRAMES = 600;

/** A pixel differs above a channel delta of 24; one in a thousand may. */
const DEFAULT_TOLERANCE = { ratio: 0.001, threshold: 24 } as const;

/**
 * The pack's compression moves up to 1.3 % of a screen the sources draw the same (F259 noise measure); a different
 * picture, such as another moment of a motion, moves more.
 */
const PACKED_TOLERANCE = { ratio: 0.015, threshold: 24 } as const;

/** The flags without a value, and what each one sets. */
const SWITCHES: Readonly<Record<string, VisualFlags>> = {
  "--update": { update: true },
  "--no-pixels": { pixels: false },
  "--pixels": { pixels: true },
  "--webgl": { renderer: "webgl" },
  "--packed": { packed: true },
  "--no-verify-frames": { verifyFrames: false },
  "--no-log-errors": { logErrors: false }
};

/** Why a packed run may not write baselines. */
const PACKED_UPDATE =
  "[game] visual: --packed only reads baselines.\n  Write them from the sources: run with --update and without --packed.";

/** Why a packed run needs the pixel leg. */
const PACKED_PIXELS =
  "[game] visual: --packed needs the pixel leg.\n  Run it on a Mac or pass --pixels, or drop --packed.";

/** The lines the runner writes: a `BrandConsole` fits. */
type ReportConsole = {
  check(ok: boolean, label: string): void;
  error(message: string): void;
  line(text: string): void;
};

/**
 * Reads the value after a flag that takes one.
 *
 * @param argv - The arguments.
 * @param index - The index of the flag.
 * @param placeholder - What the value is, for the message: `<name>`.
 * @returns The value.
 * @throws {Error} When the flag is last, or another flag follows it.
 */
function valueAfter(argv: readonly string[], index: number, placeholder: string): string {
  const value = argv[index + 1];

  if (value !== undefined && !value.startsWith("--")) return value;

  const flag = argv[index];

  throw new Error(`[game] The flag ${flag} needs a value.\n  Write it as ${flag} ${placeholder}.`);
}

/**
 * Reads the flags of the visual tests from a command line: `--update`, `--no-pixels`, `--pixels`,
 * `--webgl`, `--packed`, `--no-verify-frames`, `--no-log-errors`, `--only <name>` (repeatable) and
 * `--dir <path>`.
 * `--pixels` forces the pixel leg on off a Mac; the last of `--pixels` and `--no-pixels` wins.
 * `--no-verify-frames` keeps the browser leg from checking the frames the renderer skips;
 * `--no-log-errors` prints the errors a test logged without failing it. An argument it does not know is left
 * to the script that got it, so a test runner's own arguments pass through. `moku-game visual`
 * reads its flags with it.
 *
 * @param argv - The arguments after the script name.
 * @returns The flags that were given, and nothing else.
 * @throws {Error} When `--only` or `--dir` has no value.
 * @example
 * ```ts
 * // `bun tests/visual/run.ts --update --only reward-popup`
 * parseVisualArgv(["--update", "--only", "reward-popup"]); // { update: true, only: ["reward-popup"] }
 * parseVisualArgv(["--no-pixels", "--dir", "shots"]); // { pixels: false, dir: "shots" }
 * parseVisualArgv(["--webgl"]); // { renderer: "webgl" }
 * parseVisualArgv(["--pixels"]); // { pixels: true }
 * parseVisualArgv(["--packed"]); // { packed: true }
 * parseVisualArgv(["--no-verify-frames"]); // { verifyFrames: false }
 * parseVisualArgv(["--no-log-errors"]); // { logErrors: false }
 * ```
 */
export function parseVisualArgv(argv: readonly string[]): VisualFlags {
  const flags: VisualFlags = {};
  const only: string[] = [];

  for (const [index, argument] of argv.entries()) {
    const switched = SWITCHES[argument];

    if (switched !== undefined) Object.assign(flags, switched);
    if (argument === "--only") only.push(valueAfter(argv, index, "<name>"));
    if (argument === "--dir") flags.dir = valueAfter(argv, index, "<path>");
  }

  return only.length === 0 ? flags : { ...flags, only };
}

/**
 * Fills in the options of a run: an explicit option wins over a flag of `argv`, a flag over the
 * default. `pixels` is on by default only with a `page` on a Mac; `renderer` is `"webgpu"`;
 * `verifyFrames` and `logErrors` are on.
 *
 * @param setup - The setup, for its `page`.
 * @param options - The options the script passed.
 * @returns The options with every default filled in.
 * @throws {Error} When a flag of `argv` misses its value, or a packed run asks for `update` or
 *   has no pixel leg.
 */
export function resolveVisualOptions(setup: VisualSetup, options: VisualOptions = {}): VisualRun {
  const flags = parseVisualArgv(options.argv ?? process.argv.slice(2));
  const only = options.only ?? flags.only;
  const run: VisualRun = {
    dir: options.dir ?? flags.dir ?? DEFAULT_DIR,
    update: options.update ?? flags.update ?? false,
    pixels:
      options.pixels ?? flags.pixels ?? (setup.page !== undefined && process.platform === "darwin"),
    packed: options.packed ?? flags.packed ?? false,
    verifyFrames: options.verifyFrames ?? flags.verifyFrames ?? true,
    logErrors: options.logErrors ?? flags.logErrors ?? true,
    renderer: options.renderer ?? flags.renderer ?? "webgpu",
    settleFrames: options.settleFrames ?? DEFAULT_SETTLE_FRAMES,
    tolerance: options.tolerance ?? { ...DEFAULT_TOLERANCE }
  };

  // A packed run compares the pack with the sources' baselines: its default allows the compression.
  if (options.tolerance === undefined && run.packed) run.tolerance = { ...PACKED_TOLERANCE };

  if (run.packed && run.update) throw new Error(PACKED_UPDATE);
  if (run.packed && !run.pixels) throw new Error(PACKED_PIXELS);

  return only === undefined ? run : { ...run, only };
}

/**
 * Keeps the tests the WebGL leg plays: the ones with `webgl: true`. The WebGPU leg plays every
 * test.
 *
 * @param tests - The tests `only` selected.
 * @param run - The run options, for `renderer` and `only`.
 * @returns The tests of the leg.
 * @throws {Error} When `only` names a test without `webgl: true` in the WebGL leg.
 */
function legTests(tests: readonly VisualTest[], run: VisualRun): VisualTest[] {
  if (run.renderer === "webgpu") return [...tests];

  const withoutLeg = run.only === undefined ? undefined : tests.find(test => !test.webgl);

  if (withoutLeg !== undefined) {
    throw new Error(
      `[game] The visual test "${withoutLeg.name}" has no WebGL leg.\n  Pass webgl: true to its defineVisualTest, or run without --webgl.`
    );
  }

  return tests.filter(test => test.webgl);
}

/**
 * Picks the tests a run plays: all of them, or the ones `only` names, in the order given.
 *
 * @param tests - Every test of the script.
 * @param only - The names to run, if any.
 * @returns The selected tests.
 * @throws {Error} When a test is not well formed, two tests share a name, or `only` names no
 *   test.
 */
function selectTests(tests: readonly VisualTest[], only?: readonly string[]): VisualTest[] {
  for (const test of tests) checkVisualTest(test.name, test.steps, test.allowErrors);

  const names = tests.map(test => test.name);
  const twice = names.find((name, index) => names.indexOf(name) !== index);

  if (twice !== undefined) {
    throw new Error(
      `[game] Two visual tests are named "${twice}".\n  Give every visual test its own name.`
    );
  }

  const unknown = only?.find(name => !names.includes(name));

  if (unknown !== undefined) {
    throw new Error(
      `[game] No visual test is named "${unknown}".\n  Use one of: ${names.join(", ")}.`
    );
  }

  return only === undefined ? [...tests] : tests.filter(test => only.includes(test.name));
}

/**
 * Writes one comparison of a checkpoint for its line.
 *
 * @param kind - `state`, `describe` or `pixels`.
 * @param outcome - What the comparison found.
 * @param first - The path of the first difference, for `state` and `describe`.
 * @returns `state same`, or `state different at player.coins`.
 * @example
 * ```ts
 * outcomeText("state", "different", "player.coins"); // "state different at player.coins"
 * ```
 */
function outcomeText(kind: string, outcome: string, first?: string): string {
  return outcome === "different" && first !== undefined
    ? `${kind} ${outcome} at ${first}`
    : `${kind} ${outcome}`;
}

/**
 * Writes the pixel comparison of a checkpoint for its line: on a difference, the share of
 * differing pixels, or `at size`, and the verdict.
 *
 * @param result - The checkpoint's outcome.
 * @returns `pixels same`, or `pixels different 0.42% (rendering)`.
 * @example
 * ```ts
 * pixelText({ name: "open", state: "same", describe: "same", pixels: "different", pixelRatio: 0.0042, verdict: "rendering" });
 * // "pixels different 0.42% (rendering)"
 * ```
 */
function pixelText(result: CheckpointResult): string {
  if (result.pixels !== "different") return `pixels ${result.pixels}`;

  const share =
    result.pixelRatio === undefined ? "at size" : `${(result.pixelRatio * 100).toFixed(2)}%`;

  return `pixels different ${share} (${result.verdict ?? "behaviour"})`;
}

/**
 * Writes the line of one checkpoint. The first difference is the state's when the state
 * differs, the describe's otherwise.
 *
 * @param test - The test name.
 * @param result - The checkpoint's outcome.
 * @returns `reward-popup/open: state same · describe same · pixels skipped`.
 */
function checkpointLine(test: string, result: CheckpointResult): string {
  const stateFirst = result.state === "different" ? result.first : undefined;
  const describeFirst = result.state === "different" ? undefined : result.first;

  return [
    `${test}/${result.name}:`,
    outcomeText("state", result.state, stateFirst),
    "·",
    outcomeText("describe", result.describe, describeFirst),
    "·",
    pixelText(result)
  ].join(" ");
}

/**
 * Tells whether a checkpoint passed: no comparison found a difference.
 *
 * @param result - The checkpoint's outcome.
 * @returns True when nothing is `"different"`.
 */
function passed(result: CheckpointResult): boolean {
  return [result.state, result.describe, result.pixels].every(outcome => outcome !== "different");
}

/**
 * Tells whether a test passed: it played to its end, every checkpoint passed and, unless
 * `logErrors` is off, its log left nothing to report.
 *
 * @param result - The result of the test.
 * @param logErrors - Whether the log counts.
 * @returns True when the test passed.
 */
function testPassed(result: VisualTestResult, logErrors: boolean): boolean {
  if (result.error !== undefined) return false;
  if (logErrors && result.log !== undefined) return false;

  return result.checkpoints.every(checkpoint => passed(checkpoint));
}

/**
 * Writes milliseconds as seconds with one decimal.
 *
 * @param ms - The milliseconds.
 * @returns The seconds.
 * @example
 * ```ts
 * seconds(1250); // "1.3"
 * ```
 */
function seconds(ms: number): string {
  return (ms / 1000).toFixed(1);
}

/**
 * Writes the times of the pixel leg for one line (F311): the whole, then each phase in seconds, and what is left of the
 * whole as `calls`, the time between Bun and the page.
 *
 * @param label - The test, or `pixel leg` for the sum.
 * @param timings - The times.
 * @returns The line.
 * @example
 * ```ts
 * timingsLine("home", { totalMs: 8000, openMs: 2500, commandMs: 500, steps: 285, stepMs: 400, frameMs: 4000, loadMs: 0, captureMs: 300, compareMs: 100 });
 * // "home: 8.0 s · open 2.5 · commands 0.5 · 285 steps 0.4 · frames 4.0 · loads 0.0 · capture 0.3 · compare 0.1 · calls 0.2"
 * ```
 */
export function timingsLine(
  label: string,
  timings: NonNullable<VisualTestResult["timings"]>
): string {
  const { totalMs, openMs, commandMs, steps, stepMs, frameMs, loadMs, captureMs, compareMs } =
    timings;
  const callsMs = totalMs - openMs - commandMs - stepMs - frameMs - loadMs - captureMs - compareMs;

  return [
    `${label}: ${seconds(totalMs)} s`,
    `open ${seconds(openMs)}`,
    `commands ${seconds(commandMs)}`,
    `${steps} steps ${seconds(stepMs)}`,
    `frames ${seconds(frameMs)}`,
    `loads ${seconds(loadMs)}`,
    `capture ${seconds(captureMs)}`,
    `compare ${seconds(compareMs)}`,
    `calls ${seconds(Math.max(0, callsMs))}`
  ].join(" · ");
}

/**
 * Prints one line per checkpoint, the error of a test that ended early, and what its log left to
 * report: as an error, or as a plain line when `logErrors` is off.
 *
 * @param ui - Where the lines go.
 * @param results - The results of the run.
 * @param logErrors - Whether the log counts.
 */
function printResults(
  ui: ReportConsole,
  results: readonly VisualTestResult[],
  logErrors: boolean
): void {
  for (const result of results) {
    for (const checkpoint of result.checkpoints) {
      ui.check(passed(checkpoint), checkpointLine(result.name, checkpoint));
    }

    if (result.timings !== undefined) ui.line(timingsLine(result.name, result.timings));
    if (result.error !== undefined) ui.error(result.error);
    if (result.log === undefined) continue;

    for (const message of logMessages(result.name, result.log)) {
      if (logErrors) ui.error(message);
      else ui.line(message);
    }
  }
}

/**
 * Runs the browser leg after the headless one. When the leg fails as a whole, the lines of the
 * headless leg are printed before its error is thrown, so they are not lost; no allowed error is
 * unused then, since the page could have logged it.
 *
 * @param ui - Where the lines go.
 * @param setup - How to build a game, and the dev page.
 * @param tests - The selected tests.
 * @param run - The run options.
 * @param headless - The results of the headless leg.
 * @returns The results with their pixel fields.
 * @throws {Error} Whatever fails the browser leg.
 */
async function withPixelLeg(
  ui: ReportConsole,
  setup: VisualSetup,
  tests: readonly VisualTest[],
  run: VisualRun,
  headless: VisualTestResult[]
): Promise<VisualTestResult[]> {
  try {
    return await runBrowserLeg(setup, tests, run, headless);
  } catch (error) {
    const unplayed = headless.map(result => withPageLog(result));

    printResults(ui, unplayed, run.logErrors);

    throw error;
  }
}

/**
 * Runs visual tests: the headless leg over every selected test, then the browser leg over the
 * same tests when `pixels` is on (by default only with a `page` on a Mac). With `renderer:
 * "webgl"` (`--webgl`) only the tests with `webgl: true` run, the page opens with
 * `?renderer=webgl` and its pictures go to `screen.webgl.webp`; `state.json` and `describe.json`
 * are shared with the WebGPU leg and compared as always. A checkpoint saves
 * `state.json` and `describe.json` in `<dir>/<test>/<checkpoint>/`, and the browser leg
 * `screen.webp`, lossless: a missing file is written, `--update` rewrites every file of the tests
 * run, a JSON file is compared exactly. With `packed` (`--packed`) the pixel leg only reads: a
 * missing `screen.webp` fails the test, no picture is written, and a difference goes to
 * `screen.packed.actual.webp` and `screen.packed.diff.webp` (`screen.webgl.packed.*` in the WebGL
 * leg). The browser leg opens the dev page in Chrome with WebGPU
 * through `playwright-core`, pauses its game, plays each test there on stepped frames of 1000/60
 * ms, so two runs see the same game time, checks the page's state against `state.json` and
 * compares the picture in the page: a pixel differs above `tolerance.threshold`, and the screen
 * differs when more than `tolerance.ratio` of its pixels do; `screen.actual.webp` and
 * `screen.diff.webp` are written beside the baseline then. A pixel difference over the same state
 * and describe is a rendering regression (`verdict: "rendering"`). One line per checkpoint goes
 * to the branded console; the script sets the exit code from `ok`. A test that logs an error-level
 * entry in the headless leg or in the page of the browser leg fails, also with `--update`, unless its
 * `allowErrors` lists it; so does an allowed error neither leg logs. `logErrors: false` (`--no-log-errors`) prints both and fails nothing.
 *
 * @param setup - How to build a game: a fresh, unstarted app per test, and the dev page.
 * @param tests - Every visual test of the game.
 * @param options - Overrides of the flags of `argv` and of the defaults.
 * @returns The report: `ok` when no test failed, nothing is `"different"` and no log failed a test.
 * @throws {Error} When a test is not well formed, two tests share a name, `only` names no test,
 *   a flag misses its value, `packed` comes with `update` or without the pixel leg, a picture baseline is a Git LFS
 *   pointer (run `git lfs pull`), or the
 *   browser leg fails as a whole: no `page`, no
 *   `playwright-core`, no Chrome, or a page that does not open, expose `game` and `doors`, start,
 *   draw with the requested backend or stop loading. In the WebGL leg, also when `only` names a
 *   test without `webgl: true`.
 * @example
 * ```ts
 * // tests/visual/run.ts of a game, `bun tests/visual/run.ts --update` on a Mac
 * const report = await runVisualTests(
 *   { app: () => createScreenGame().app, page: { url: "http://localhost:3000/" } },
 *   [rewardPopup]
 * );
 * report.tests[0]?.checkpoints[0]; // { name: "open", state: "written", describe: "written", pixels: "written" }
 * ```
 */
export async function runVisualTests(
  setup: VisualSetup,
  tests: readonly VisualTest[],
  options: VisualOptions = {}
): Promise<VisualReport> {
  const run = resolveVisualOptions(setup, options);
  const selected = legTests(selectTests(tests, run.only), run);
  const ui = createBrandConsole();
  const headless = await runHeadlessLeg(setup, selected, run);
  const results = run.pixels ? await withPixelLeg(ui, setup, selected, run, headless) : headless;

  printResults(ui, results, run.logErrors);

  const ok = results.every(result => testPassed(result, run.logErrors));
  const timings = sumTimings(results);

  if (timings === undefined) return { ok, tests: results };

  ui.line(timingsLine("pixel leg", timings));

  return { ok, tests: results, timings };
}
