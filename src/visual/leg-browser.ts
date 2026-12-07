/**
 * @file visual — the browser leg: Chrome with WebGPU on a Mac, driven by Playwright. It loads
 * `playwright-core` with a dynamic import only here, opens the dev page once per test, waits until
 * the page has loaded what it asked for, turns on the renderer's check of skipped frames
 * (`debug.verifyFrames`), pauses the game and steps it to the start time, plays the
 * test inside the page through `globalThis.game` and `globalThis.doors` on stepped frames, and at
 * each checkpoint checks the page's state against `state.json` and its picture against
 * `screen.webp`. The error-level entries of the page's log, its load included, join those of the
 * headless leg in the result. The WebGL leg opens the page with `?renderer=webgl` and keeps its pictures in
 * `screen.webgl.webp`. The pixels are compared in the page (`page-script.ts`); the files are written by
 * `files.ts`. A failure of the page itself fails the leg; a failure of a step ends its test only.
 */
import { VISUAL_CLOCK } from "../plugins/clock/fake";
import type { RendererKind } from "../plugins/renderer/types";
import { stableJson } from "./compare";
import { baselineFile, compareBaseline, isLfsPointer, readScreen, writeScreen } from "./files";
import { messageOf, reasonOf, stepFailure } from "./leg-headless";
import { createLogCheck, type LogCheck, withPageLog } from "./log-check";
import type { PageAnswer, PageCompared } from "./page-script";
import {
  pageCheckpoint,
  pageCompare,
  pageLog,
  pagePause,
  pageReady,
  pageScript,
  pageStart,
  pageStep,
  pageTimings,
  pageVerify
} from "./page-script";
import { type CheckpointEntry, stepEntry } from "./steps";
import type {
  CheckpointResult,
  ChromeBrowser,
  ChromeContext,
  ChromePage,
  Chromium,
  ContextOptions,
  LaunchOptions,
  PixelCheck,
  PixelFound,
  VisualPage,
  VisualRenderer,
  VisualRun,
  VisualSetup,
  VisualTest,
  VisualTestResult,
  VisualTolerance
} from "./types";

/**
 * The two flags that keep Chrome off the macOS keychain (F186): a Chrome without them asks the
 * keychain for "Chrome Safe Storage" and opens a dialog over the screen. Every Chrome the engine,
 * its tests or its scripts launch carries them.
 */
export const NO_KEYCHAIN_FLAGS = ["--use-mock-keychain", "--password-store=basic"] as const;

/** The Chrome flags of every launch of the leg: WebGPU on Metal, on any GPU, and no macOS keychain. */
const CHROME_FLAGS = [
  "--enable-unsafe-webgpu",
  "--use-angle=metal",
  "--enable-gpu",
  "--ignore-gpu-blocklist",
  ...NO_KEYCHAIN_FLAGS
] as const;

/** The page width in CSS px when the setup names none: a phone. */
const DEFAULT_WIDTH = 390;

/** The device scale when the setup names none. */
const DEFAULT_SCALE = 2;

/**
 * How long the page may take to expose `game` and `doors`, and to stop loading, in milliseconds; also the most real
 * time a settle waits for a warm of the assets to load at a `ready` gate (F248).
 */
const READY_MS = 15_000;

/**
 * The game time every test starts at, in milliseconds: the page reaches it on stepped frames after
 * the pause, whatever its own start took. A page whose clock is past it starts at the next
 * multiple.
 */
const START_MS = 5000;

/** The name of each backend in a message. */
const BACKEND: Record<VisualRenderer, string> = { webgpu: "WebGPU", webgl: "WebGL" };

/** What to do about a page that draws with another backend than the leg asked for. */
const OTHER_BACKEND_FIX: Record<VisualRenderer, string> = {
  webgpu:
    "The WebGPU baselines need a Chrome with WebGPU on a Mac: use one, or run with --no-pixels.",
  webgl:
    "The WebGL baselines need a page that passes renderer=webgl from its query to the renderer: serve one, or run without --webgl."
};

/** The baseline picture of a checkpoint, and the two the leg leaves beside it on a difference. */
type ScreenFiles = { baseline: string; actual: string; diff: string };

/** The real time Bun spent in the phases of one test outside the page, in milliseconds (F311). */
type LegTimes = { openMs: number; compareMs: number };

/** The times of one test the page and Bun measured, all but its total. */
type TestTimes = Omit<NonNullable<VisualTestResult["timings"]>, "totalMs">;

/**
 * What one test plays on: its page, the test, the run options, the collector of the page's log and the times of its
 * phases outside the page.
 */
type Play = { page: ChromePage; test: VisualTest; run: VisualRun; log: LogCheck; times: LegTimes };

/** A launch that worked, or the first line of why it did not. */
type Attempt = { browser: ChromeBrowser } | { reason: string };

/**
 * Names the URL a leg opens: the dev page as it is for WebGPU, with `renderer=webgl` in its query
 * for WebGL.
 *
 * @param url - The URL of the dev page.
 * @param renderer - The backend of the leg.
 * @returns The URL to open.
 * @example
 * ```ts
 * rendererUrl("http://localhost:3000/", "webgl"); // "http://localhost:3000/?renderer=webgl"
 * ```
 */
export function rendererUrl(url: string, renderer: VisualRenderer): string {
  if (renderer === "webgpu") return url;

  const withRenderer = new URL(url);

  withRenderer.searchParams.set("renderer", renderer);

  return withRenderer.href;
}

/**
 * Names the pictures of a checkpoint for a backend: `screen.webp` and its actual and diff for
 * WebGPU, the same names with `.webgl` before the end for WebGL. A packed run reads the same
 * baseline and marks its actual and diff with `.packed`, so a packed difference is not taken for a
 * difference of the sources.
 *
 * @param renderer - The backend of the leg.
 * @param packed - True for a run on the packed build.
 * @returns The file names of the baseline, the actual and the diff.
 * @example
 * ```ts
 * screenFiles("webgl", true); // { baseline: "screen.webgl.webp", actual: "screen.webgl.packed.actual.webp", diff: "screen.webgl.packed.diff.webp" }
 * ```
 */
export function screenFiles(renderer: VisualRenderer, packed: boolean): ScreenFiles {
  const stem = renderer === "webgpu" ? "screen" : `screen.${renderer}`;
  const kept = packed ? `${stem}.packed` : stem;

  return { baseline: `${stem}.webp`, actual: `${kept}.actual.webp`, diff: `${kept}.diff.webp` };
}

/**
 * Reads the first line of a Playwright error, without the name of the call that failed.
 *
 * @param error - What Playwright threw.
 * @returns The line, without a final period.
 * @example
 * ```ts
 * firstLine(new Error("page.goto: net::ERR_CONNECTION_REFUSED at http://localhost:3000/\nCall log:")); // "net::ERR_CONNECTION_REFUSED at http://localhost:3000/"
 * ```
 */
function firstLine(error: unknown): string {
  const [line = ""] = messageOf(error).split("\n");

  return line.replace(/^[\w.]+: /u, "").replace(/\.$/u, "");
}

/**
 * Loads `chromium` from `playwright-core`, the optional peer, with a dynamic import: the package
 * never reaches a bundle that does not run the pixel leg.
 *
 * @returns The `chromium` of Playwright.
 * @throws {Error} When `playwright-core` is not installed.
 */
export async function loadChromium(): Promise<Chromium> {
  try {
    const playwright = await import("playwright-core");

    return playwright.chromium;
  } catch {
    throw new Error(
      "[game] The pixel leg needs playwright-core.\n  Add it: bun add -d playwright-core, or run with --no-pixels."
    );
  }
}

/**
 * Launches one Chrome, keeping why it did not start.
 *
 * @param chromium - The `chromium` of Playwright.
 * @param options - The launch options.
 * @returns The browser, or the reason.
 */
async function attempt(chromium: Chromium, options: LaunchOptions): Promise<Attempt> {
  try {
    return { browser: await chromium.launch(options) };
  } catch (error) {
    return { reason: firstLine(error) };
  }
}

/**
 * Launches Chrome with the WebGPU flags and without the macOS keychain: the Chrome of `page.browser` when the setup names
 * one, else Playwright's own Chromium, else the system Chrome. Playwright's Chromium comes first
 * because its version is pinned by `playwright-core`, so the baselines do not move with a Chrome
 * update.
 *
 * @param chromium - The `chromium` of Playwright.
 * @param browser - The `browser` of the page, if any.
 * @returns The browser.
 * @throws {Error} When the named Chrome, or every default one, does not launch.
 */
export async function launchChrome(
  chromium: Chromium,
  browser: VisualPage["browser"]
): Promise<ChromeBrowser> {
  const args = [...CHROME_FLAGS];

  if (browser !== undefined) {
    const given = await attempt(chromium, { ...browser, args });

    if ("browser" in given) return given.browser;

    throw new Error(
      `[game] Chrome did not launch from page.browser: ${given.reason}.\n  Fix page.browser, or run with --no-pixels.`
    );
  }

  const own = await attempt(chromium, { args });

  if ("browser" in own) return own.browser;

  const system = await attempt(chromium, { channel: "chrome", args });

  if ("browser" in system) return system.browser;

  throw new Error(
    `[game] No Chrome launched: ${own.reason}.\n  Install Playwright's Chromium (bunx playwright-core install chromium), set page.browser, or run with --no-pixels.`
  );
}

/**
 * The init script that puts the moment of the headless leg's clock on the page before it loads
 * (F86): a dev page then runs its app on a fake clock standing there, as the headless leg does.
 *
 * @param moment - The moment, epoch milliseconds.
 * @returns The script.
 * @example
 * ```ts
 * clockScript(1_000_000); // 'globalThis["__mokuVisualClock"] = 1000000;'
 * ```
 */
export function clockScript(moment: number): string {
  return `globalThis[${JSON.stringify(VISUAL_CLOCK)}] = ${JSON.stringify(moment)};`;
}

/**
 * Sizes the page: `page.width` CSS px wide (390), as tall as the inert frame of the game is at
 * that width, so the reference frame of the page equals the one of the headless leg; a phone
 * with touch at `page.deviceScaleFactor` (2). Builds one app of the setup, never started, to read
 * its inert frame.
 *
 * @param setup - The setup, for a fresh app.
 * @param page - The page.
 * @returns The options of the browser context.
 */
export function pageSize(setup: VisualSetup, page: VisualPage): ContextOptions {
  const width = page.width ?? DEFAULT_WIDTH;
  const frame = setup.app().renderer.viewport.size();

  return {
    viewport: { width, height: Math.round((width * frame.height) / frame.width) },
    deviceScaleFactor: page.deviceScaleFactor ?? DEFAULT_SCALE,
    isMobile: true,
    hasTouch: true
  };
}

/**
 * Decides the pixel outcome of a checkpoint: two sizes are `"different"` at `"size"`; else the
 * share of differing pixels is `"different"` over `tolerance.ratio`, `"same"` at or under it.
 *
 * @param compared - What the page counted.
 * @param tolerance - The tolerance of the run.
 * @returns The outcome, with `pixelRatio` or `first` on a difference.
 * @example
 * ```ts
 * pixelOutcome({ sameSize: true, differing: 2, total: 1000 }, { ratio: 0.001, threshold: 24 }); // { outcome: "different", pixelRatio: 0.002 }
 * ```
 */
export function pixelOutcome(compared: PageCompared, tolerance: VisualTolerance): PixelCheck {
  if (!compared.sameSize) return { outcome: "different", first: "size" };

  const pixelRatio = compared.differing / compared.total;

  return pixelRatio > tolerance.ratio ? { outcome: "different", pixelRatio } : { outcome: "same" };
}

/**
 * Adds what the browser leg found to the checkpoint result of the headless leg. A state the page
 * reached differently is a state difference. `first` stays the state's before the describe's,
 * then names `"size"`. A pixel difference gets a verdict: `"rendering"` when the state and the
 * describe were the same in this run, the regression a renderer change makes, `"behaviour"`
 * otherwise.
 *
 * @param result - The checkpoint result of the headless leg.
 * @param found - What the browser leg found there.
 * @returns The checkpoint result with its pixel fields.
 * @example
 * ```ts
 * const headless = { name: "open", state: "same", describe: "same", pixels: "skipped" } as const;
 * withPixels(headless, { state: { outcome: "same" }, pixels: { outcome: "different", pixelRatio: 0.004 } });
 * // { name: "open", state: "same", describe: "same", pixels: "different", pixelRatio: 0.004, verdict: "rendering" }
 * ```
 */
export function withPixels(result: CheckpointResult, found: PixelFound): CheckpointResult {
  // State and first: the page's state joins the headless one; the state's first wins.
  const pageDiffers = found.state?.outcome === "different";
  const state = pageDiffers ? "different" : result.state;
  const stateFirst = result.state === "different" ? result.first : found.state?.first;
  const describeFirst = result.state === "different" ? undefined : result.first;
  const first = stateFirst ?? describeFirst ?? found.pixels.first;

  // Merged base: the headless result with the pixel outcome added.
  const merged: CheckpointResult = {
    name: result.name,
    state,
    describe: result.describe,
    pixels: found.pixels.outcome
  };

  if (first !== undefined) merged.first = first;

  if (found.pixels.outcome !== "different") return merged;

  // Verdict: pixels differ, so name the ratio and whether the state moved too.
  if (found.pixels.pixelRatio !== undefined) merged.pixelRatio = found.pixels.pixelRatio;

  merged.verdict = state === "same" && result.describe === "same" ? "rendering" : "behaviour";

  return merged;
}

/**
 * Runs one page function and takes its answer. A page that breaks, and a failure the function
 * answered as a reason, become the error of the step; a whole message is thrown as it is.
 *
 * @param page - The page.
 * @param fn - The page function.
 * @param argument - Its argument, with the test and the step.
 * @returns The value the function answered.
 * @throws {Error} When the page broke or the function failed.
 */
async function callPage<A extends { test: string; where: string }, T>(
  page: ChromePage,
  fn: (argument: A) => Promise<PageAnswer<T>>,
  argument: A
): Promise<T> {
  const answer = await page.evaluate(fn, argument).catch((error: unknown) => {
    throw stepFailure(argument.test, argument.where, firstLine(error));
  });

  if (answer.ok) return answer.value;

  throw "error" in answer
    ? new Error(answer.error)
    : stepFailure(argument.test, argument.where, answer.reason);
}

/**
 * Waits in the page for its graph to rest at its first gate, and reads the renderer kind.
 *
 * @param page - The page, its handles exposed.
 * @param url - The URL of the dev page, for the message.
 * @param run - The run options, for `settleFrames`.
 * @returns The renderer kind.
 * @throws {Error} When the graph does not rest at a gate, or the page breaks.
 */
async function startPage(page: ChromePage, url: string, run: VisualRun): Promise<RendererKind> {
  const settleFrames = run.settleFrames;
  const started = await page
    .evaluate(pageStart, { url, settleFrames })
    .catch((error: unknown) => ({ ok: false, reason: firstLine(error) }) as const);

  if (started.ok) return started.value;

  throw new Error(
    "error" in started
      ? started.error
      : `[game] The page at ${url} did not start.\n  ${reasonOf(started.reason)}`
  );
}

/**
 * Opens the dev page for one test: the page script first, then the URL, then the wait for
 * `game` and `doors`, for the graph at its first gate, the check that it draws with the backend
 * of the leg, and the wait until no request ran for half a second, so no load is left for the
 * stepped frames.
 *
 * @param context - The browser context.
 * @param url - The URL of the page the leg opens.
 * @param run - The run options, for `settleFrames` and `renderer`.
 * @param moment - The moment the headless leg's clock stands at, for the page's clock (F86).
 * @returns The open page.
 * @throws {Error} When the page does not open, never exposes `game` and `doors`, does not start,
 *   draws with another backend or never stops loading. The page is closed then.
 */
async function openPage(
  context: ChromeContext,
  url: string,
  run: VisualRun,
  moment: number
): Promise<ChromePage> {
  const page = await context.newPage();

  try {
    await page.addInitScript({ content: pageScript() });
    await page.addInitScript({ content: clockScript(moment) });
    await page.goto(url).catch((error: unknown) => {
      throw new Error(
        `[game] The page at ${url} did not open: ${firstLine(error)}.\n  Serve the dev page (moku-game dev), or run with --no-pixels.`
      );
    });
    await page.waitForFunction(pageReady, undefined, { timeout: READY_MS }).catch(() => {
      throw new Error(
        `[game] The page at ${url} exposes no game and doors.\n  Serve the dev page (moku-game dev) and set globalThis.game and globalThis.doors in it.`
      );
    });

    const kind = await startPage(page, url, run);

    if (kind !== run.renderer) {
      throw new Error(
        `[game] The page at ${url} draws with ${kind}, not ${BACKEND[run.renderer]}.\n  ${OTHER_BACKEND_FIX[run.renderer]}`
      );
    }

    await page.waitForLoadState("networkidle", { timeout: READY_MS }).catch(() => {
      throw new Error(
        `[game] The page at ${url} did not stop loading in ${READY_MS / 1000} s.\n  Let it finish its requests: the leg pauses the game once nothing loads.`
      );
    });

    return page;
  } catch (error) {
    await page.close();

    throw error;
  }
}

/**
 * Checks the picture of a checkpoint against `screen.webp` (`screen.webgl.webp` in the WebGL
 * leg): a missing baseline, or `--update`, writes it; a difference writes `screen.actual.webp`,
 * and `screen.diff.webp` when the sizes match, named the same way. A packed run writes none of
 * them but the differences, named `screen.packed.actual.webp`: it never writes a baseline.
 *
 * @param play - The test being played.
 * @param file - Names a file of the checkpoint.
 * @param where - The step, for the message.
 * @param screen - The picture the page took.
 * @returns The pixel outcome.
 * @throws {Error} When the run is packed and the baseline is missing.
 */
async function checkScreen(
  play: Play,
  file: (name: string) => string,
  where: string,
  screen: string
): Promise<PixelCheck> {
  const { run } = play;
  const names = screenFiles(run.renderer, run.packed);
  const baseline = run.update ? undefined : await readScreen(file(names.baseline));

  if (baseline === undefined && run.packed) {
    throw new Error(
      `[game] visual: no baseline ${names.baseline} for --packed.\n  Run without --packed first to write it.`
    );
  }

  if (baseline === undefined) {
    await writeScreen(file(names.baseline), screen);

    return { outcome: "written" };
  }

  const compared = await callPage(play.page, pageCompare, {
    test: play.test.name,
    where,
    expected: baseline,
    actual: screen,
    threshold: run.tolerance.threshold
  });
  const found = pixelOutcome(compared, run.tolerance);

  if (found.outcome === "different") {
    await writeScreen(file(names.actual), screen);

    if (compared.diff !== undefined) await writeScreen(file(names.diff), compared.diff);
  }

  return found;
}

/**
 * Plays a checkpoint in the page and checks what it found: the state against `state.json` the
 * headless leg wrote, the picture against the baseline of the leg's backend.
 *
 * @param play - The test being played.
 * @param entry - The checkpoint: its name, and whether it lands the motions.
 * @param where - The step, for the message.
 * @returns What the browser leg found there.
 * @throws {Error} When the page did not settle, gave no picture, or broke.
 */
async function checkpoint(play: Play, entry: CheckpointEntry, where: string): Promise<PixelFound> {
  const { test, run } = play;
  const { name } = entry;
  const shot = await callPage(play.page, pageCheckpoint, {
    test: test.name,
    where,
    settleFrames: run.settleFrames,
    finish: entry.finish,
    readyMs: READY_MS
  });

  if (shot.screen === undefined) {
    throw new Error(
      `[game] Visual test "${test.name}", ${where}: the page gave no picture.\n  Serve a dev build with ${BACKEND[run.renderer]}: renderer.capture() answers only there.`
    );
  }

  const file = (kind: string): string => baselineFile(run.dir, test.name, name, kind);
  const since = performance.now();
  const state = await compareBaseline(file("state.json"), stableJson(shot.state));
  const pixels = await checkScreen(play, file, where, shot.screen);

  play.times.compareMs += performance.now() - since;

  return { state, pixels };
}

/**
 * Takes the errors the page logged since the last read, as errors of the place the collector
 * stands at.
 *
 * @param play - The test being played.
 * @param where - The step, for the message.
 * @throws {Error} When the page broke or gave no log.
 */
async function drainLog(play: Play, where: string): Promise<void> {
  const logged = await callPage(play.page, pageLog, { test: play.test.name, where });

  for (const { event, data, thrown } of logged) {
    play.log.add(event, thrown === undefined ? data : new Error(thrown));
  }
}

/**
 * Plays the start and the steps of a test in the open page, the way the headless leg does: take
 * the errors the page logged while it loaded, turn on the check of skipped frames (unless `--no-verify-frames`), pause the game and step it to the
 * start time, restore the start, run each command and settle on stepped frames, and check each
 * checkpoint. A missed frame or mark the page logs fails the step it happened in; the errors it
 * logs are taken after the start and after every step.
 *
 * @param play - The test being played.
 * @param found - Where what each checkpoint found goes, as soon as it is known.
 */
async function playSteps(play: Play, found: Map<string, PixelFound>): Promise<void> {
  const { test, run, log } = play;
  const repro = { ...test.start, route: [] };
  const base = { test: test.name, settleFrames: run.settleFrames, readyMs: READY_MS };

  await drainLog(play, "the start");

  if (run.verifyFrames)
    await callPage(play.page, pageVerify, { test: test.name, where: "the start" });

  await callPage(play.page, pagePause, {
    test: test.name,
    where: "the start",
    startMs: START_MS
  });
  await callPage(play.page, pageStep, {
    ...base,
    where: "the start",
    name: "restore",
    input: { repro }
  });
  await drainLog(play, "the start");

  for (const [index, step] of test.steps.entries()) {
    const entry = stepEntry(test.name, step, index);
    const where = `step ${index + 1} (${entry.kind === "checkpoint" ? "checkpoint" : entry.name})`;

    log.at(where);

    if (entry.kind === "checkpoint") {
      found.set(entry.name, await checkpoint(play, entry, where));
    } else {
      await callPage(play.page, pageStep, { ...base, where, name: entry.name, input: entry.input });
    }

    await drainLog(play, where);
  }
}

/**
 * Plays one test in a page of its own and adds the pixel fields and the page's log to its headless
 * result. A test that fails keeps what the checkpoints it reached found and what the page logged,
 * and carries the error.
 *
 * @param context - The browser context.
 * @param play - The test and the run options; the page is opened here.
 * @param play.test - The test.
 * @param play.run - The run options.
 * @param target - The page the leg opens: its URL, and the moment of the headless leg's clock.
 * @param target.url - The URL.
 * @param target.moment - The moment, epoch milliseconds.
 * @param headless - The result of the test in the headless leg.
 * @param opening - When the context of the test began to open, from `performance.now()`: its time counts as opening.
 * @returns The result of the test with its pixel fields and the log of both legs.
 * @throws {Error} When the page fails to open: that fails the leg.
 */
async function browserTest(
  context: ChromeContext,
  play: Omit<Play, "page" | "log" | "times">,
  target: { url: string; moment: number },
  headless: VisualTestResult,
  opening: number
): Promise<VisualTestResult> {
  const page = await openPage(context, target.url, play.run, target.moment);
  const log = createLogCheck(play.test.allowErrors ?? []);
  const opened: Play = {
    ...play,
    page,
    log,
    times: { openMs: performance.now() - opening, compareMs: 0 }
  };
  const found = new Map<string, PixelFound>();
  let failed: string | undefined;
  let timings: TestTimes | undefined;

  try {
    await playSteps(opened, found);
  } catch (error) {
    failed = messageOf(error);

    // What led to the failure; a dead page gives no log, and the error of its step stays.
    await drainLog(opened, "the end").catch(() => {});
  } finally {
    timings = await testTimes(opened);
    await page.close();
  }

  const checkpoints = headless.checkpoints.map(result => {
    const there = found.get(result.name);

    return there === undefined ? result : withPixels(result, there);
  });

  const logged = withPageLog({ ...headless, checkpoints }, log.found(failed !== undefined));
  const result =
    timings === undefined ? logged : { ...logged, timings: { totalMs: 0, ...timings } };

  return failed === undefined ? result : { ...result, error: failed };
}

/**
 * Reads the times of a test: the page's phases from the page, the opening and the compares from Bun.
 *
 * @param play - The test being played.
 * @returns The times, or `undefined` when the page is dead and gave none.
 */
async function testTimes(play: Play): Promise<TestTimes | undefined> {
  const page = await callPage(play.page, pageTimings, {
    test: play.test.name,
    where: "the end"
  }).catch(() => {});

  return page === undefined ? undefined : { ...play.times, ...page };
}

/**
 * Adds the times of every test the pixel leg played (F311).
 *
 * @param results - The results of the run.
 * @returns The sums, or `undefined` when no test has times: the pixel leg did not run.
 * @example
 * ```ts
 * const timings = { totalMs: 10, openMs: 4, steps: 3, commandMs: 0, stepMs: 1, frameMs: 2, loadMs: 0, captureMs: 1, compareMs: 1 };
 * sumTimings([{ name: "a", checkpoints: [], timings }, { name: "b", checkpoints: [], timings }])?.steps; // 6
 * ```
 */
export function sumTimings(
  results: readonly VisualTestResult[]
): VisualTestResult["timings"] | undefined {
  let sum: NonNullable<VisualTestResult["timings"]> | undefined;

  for (const { timings } of results) {
    if (timings === undefined) continue;

    sum ??= {
      totalMs: 0,
      openMs: 0,
      steps: 0,
      commandMs: 0,
      stepMs: 0,
      frameMs: 0,
      loadMs: 0,
      captureMs: 0,
      compareMs: 0
    };

    for (const key of Object.keys(sum) as (keyof typeof sum)[]) sum[key] += timings[key];
  }

  return sum;
}

/**
 * Plays one test in a browser context of its own, closed after it: no test boots on the local storage, the cookies or
 * the caches a test before it left (F308: with save `"local"` the second test started on the first one's save).
 *
 * @param browser - The browser of the leg.
 * @param options - The options of every context: the size of the page.
 * @param play - Plays the test in the context.
 * @returns What `play` answers.
 */
async function inFreshContext<Result>(
  browser: ChromeBrowser,
  options: ContextOptions,
  play: (context: ChromeContext) => Promise<Result>
): Promise<Result> {
  const context = await browser.newContext(options);

  try {
    return await play(context);
  } finally {
    await context.close();
  }
}

/**
 * Refuses a run whose picture baselines are Git LFS pointers (F311): every checkpoint would fail on a picture that is
 * not one. `--update` reads no baseline, so it is not refused.
 *
 * @param tests - The selected tests.
 * @param run - The run options, for the folder, the backend and whether it updates.
 * @throws {Error} At the first pointer, naming it.
 */
async function refuseLfsPointers(tests: readonly VisualTest[], run: VisualRun): Promise<void> {
  if (run.update) return;

  const { baseline } = screenFiles(run.renderer, run.packed);

  for (const test of tests) {
    for (const [index, step] of test.steps.entries()) {
      const entry = stepEntry(test.name, step, index);

      if (entry.kind !== "checkpoint") continue;

      const file = baselineFile(run.dir, test.name, entry.name, baseline);

      if (await isLfsPointer(file)) {
        throw new Error(
          `[game] visual: ${file} is a Git LFS pointer, not a picture.\n  Fetch the pictures with git lfs pull, or run with --no-pixels.`
        );
      }
    }
  }
}

/**
 * Runs the browser leg over the tests the headless leg played, one page per test, and answers
 * their results with the pixel fields and the log of both legs. The page opens with `?renderer=webgl` in the WebGL leg. A
 * test the headless leg failed is left as it is. The browser closes at the end, also after an
 * error.
 *
 * @param setup - The setup: its `page`, and its app for the size of the page.
 * @param tests - The selected tests.
 * @param run - The run options.
 * @param headless - The results of the headless leg, in the order of `tests`.
 * @param load - Loads `chromium`; `playwright-core` by default.
 * @returns One result per test, in order.
 * @throws {Error} When the setup has no page, a picture baseline is a Git LFS pointer, `playwright-core` or Chrome is
 *   missing, or the page does not open, expose `game` and `doors`, start, draw with the backend of the leg or stop
 *   loading.
 */
export async function runBrowserLeg(
  setup: VisualSetup,
  tests: readonly VisualTest[],
  run: VisualRun,
  headless: readonly VisualTestResult[],
  load: () => Promise<Chromium> = loadChromium
): Promise<VisualTestResult[]> {
  const page = setup.page;

  if (page === undefined) {
    throw new Error(
      "[game] The pixel leg needs the dev page.\n  Pass page: { url } in the setup, or run with --no-pixels."
    );
  }

  await refuseLfsPointers(tests, run);

  // The page of every test: its size, its URL, and the moment the headless leg's clock stands at (F86).
  const chromium = await load();
  const options = pageSize(setup, page);
  const target = { url: rendererUrl(page.url, run.renderer), moment: setup.app().clock.now() };
  const browser = await launchChrome(chromium, page.browser);

  try {
    const results: VisualTestResult[] = [];

    for (const test of tests) {
      const before = headless.find(result => result.name === test.name) ?? {
        name: test.name,
        checkpoints: []
      };

      if (before.error !== undefined) {
        results.push(before);
        continue;
      }

      const since = performance.now();
      const played = await inFreshContext(browser, options, context =>
        browserTest(context, { test, run }, target, before, since)
      );

      results.push(
        played.timings === undefined
          ? played
          : { ...played, timings: { ...played.timings, totalMs: performance.now() - since } }
      );
    }

    return results;
  } finally {
    await browser.close();
  }
}
