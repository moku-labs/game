/**
 * @file visual — the page script of the browser leg: plain functions that run inside the dev page.
 * They read only `globalThis.game`, `globalThis.doors` and what the browser offers, and they call
 * only each other: Playwright serialises the one function a call names and runs it in the page,
 * and `pageScript()` installs all of them there first, so the others are found by name. Nothing
 * in them may reach the scope of this module. Every function the leg calls answers instead of
 * throwing, so a failure comes back as a message and not as Playwright's own error.
 *
 * Game time is the leg's: once a test holds the pause, only the `step` command moves it, one frame
 * of 1000/60 ms at a time, and the browser's frames only let a load and a promise chain progress.
 * Two runs of a test see the same game time, so time-driven pixels are the same. The pictures
 * leave the page as lossless WebP.
 */
import type { Log } from "@moku-labs/common/browser";
import type { Warming } from "../plugins/assets/types";
import type { commands } from "../plugins/flow/doors/commands";
import type { read } from "../plugins/flow/doors/read";
import type { run } from "../plugins/flow/doors/run";
import type { sources } from "../plugins/flow/doors/sources";
import type { RendererKind } from "../plugins/renderer/types";
import type { StepInput, StepRunner } from "./steps";
import type { StepCommand, VisualApp, VisualState } from "./types";

/** The doors the dev page exposes as `globalThis.doors`, the way the fixture's `web/main.ts` does. */
type PageDoors = {
  read: typeof read;
  sources: typeof sources;
  run: typeof run;
  commands: typeof commands;
};

/** The two handles of the page contract. */
type PageHandles = { game: VisualApp; doors: PageDoors };

/** Which test and which step a page call runs for, so a message can name them. */
type Place = { test: string; where: string };

/**
 * What a page function answers: its value, or why it failed. `error` is the whole message of the
 * failure; `reason` is what went wrong, and the leg names the test and the step around it.
 */
export type PageAnswer<T> =
  | { ok: true; value: T }
  | { ok: false; error: string }
  | { ok: false; reason: string };

/** A picture as RGBA bytes, the way `ImageData` holds it. */
export type Pixels = { width: number; height: number; data: Uint8ClampedArray<ArrayBuffer> };

/**
 * What `comparePixels` found: whether the sizes match, how many pixels differ out of how many,
 * and the diff picture, red where a pixel differs over the baseline faded towards white.
 */
export type PixelDiff = {
  sameSize: boolean;
  differing: number;
  total: number;
  diff: Uint8ClampedArray<ArrayBuffer>;
};

/**
 * What `pageCompare` answers: the counts, and the diff picture as a lossless WebP data URL when
 * one differs.
 */
export type PageCompared = { sameSize: boolean; differing: number; total: number; diff?: string };

/**
 * What the page saw at a checkpoint: the state through the doors and the picture of the canvas as
 * a lossless WebP data URL.
 */
export type PageShot = { state: VisualState; screen: string | undefined };

/**
 * One error-level entry of the page's log: its event and its data as plain JSON, the `Error` the log merged into the
 * data still under `error`. `thrown` is the message of an entry whose data was an `Error` itself.
 */
export type PageLogged = { event: string; data?: unknown; thrown?: string };

/**
 * Tells whether the dev page exposes both handles yet. The leg waits on it after `goto`.
 *
 * @returns True once `globalThis.game` and `globalThis.doors` are set.
 */
export function pageReady(): boolean {
  return (
    Reflect.get(globalThis, "game") !== undefined && Reflect.get(globalThis, "doors") !== undefined
  );
}

/**
 * Tells the game of the page contract from any other value: an object with a graph, motions and
 * a renderer.
 *
 * @param value - What `globalThis.game` holds.
 * @returns True for the app the dev page set.
 */
function isPageGame(value: unknown): value is VisualApp {
  return (
    typeof value === "object" &&
    value !== null &&
    "flow" in value &&
    "anim" in value &&
    "renderer" in value
  );
}

/**
 * Tells the doors of the page contract from any other value.
 *
 * @param value - What `globalThis.doors` holds.
 * @returns True for an object with `read`, `run`, `sources` and `commands`.
 */
function isPageDoors(value: unknown): value is PageDoors {
  return (
    typeof value === "object" &&
    value !== null &&
    "read" in value &&
    "run" in value &&
    "sources" in value &&
    "commands" in value
  );
}

/**
 * Reads the two handles of the page contract.
 *
 * @returns The game and the doors.
 * @throws {Error} When the page set either of them to something else, or not at all.
 */
function pageHandles(): PageHandles {
  const game: unknown = Reflect.get(globalThis, "game");
  const doors: unknown = Reflect.get(globalThis, "doors");

  if (isPageGame(game) && isPageDoors(doors)) return { game, doors };

  throw new Error(
    "[game] The page exposes no game and doors.\n  Set globalThis.game and globalThis.doors in the dev page."
  );
}

/**
 * Waits for the next frame of the browser. It moves no game time while the leg holds the pause.
 *
 * @returns A promise that settles in the next `requestAnimationFrame`.
 */
function pageFrame(): Promise<void> {
  return new Promise(resolve => {
    requestAnimationFrame(() => {
      resolve();
    });
  });
}

/**
 * Yields the task queue once, so every promise chain that can move does.
 *
 * @returns A promise that settles in the next task.
 */
function pageTask(): Promise<void> {
  return new Promise(resolve => {
    setTimeout(resolve, 0);
  });
}

/**
 * Yields one task through a message channel (F311): every promise chain and every task already
 * queued, a decoded picture or an answered fetch, moves first, and no clamp of a nested
 * `setTimeout` adds its 4 ms. One channel serves the whole page: each message settles the oldest
 * yield still waiting.
 *
 * @returns A promise that settles in the next task.
 */
function pageYield(): Promise<void> {
  const yielder = pageYielder();

  return new Promise(resolve => {
    yielder.waiting.push(resolve);
    yielder.post.postMessage(0);
  });
}

/** The one channel of the page's yields, and the yields waiting for their message. */
type PageYielder = { post: MessagePort; waiting: Array<() => void> };

/**
 * Reads the channel of the page's yields, made the first time with its one listener.
 *
 * @returns The channel's sending port and the waiting yields.
 */
function pageYielder(): PageYielder {
  const kept: unknown = Reflect.get(globalThis, "__mokuVisualYield");

  if (typeof kept === "object" && kept !== null) return kept as PageYielder;

  const channel = new MessageChannel();
  const yielder: PageYielder = { post: channel.port2, waiting: [] };

  channel.port1.addEventListener("message", () => {
    yielder.waiting.shift()?.();
  });
  channel.port1.start();
  Reflect.set(globalThis, "__mokuVisualYield", yielder);

  return yielder;
}

/** The real time the page spent in each phase of the pixel leg, and the frames it stepped (F311). */
type PageTimes = {
  steps: number;
  commandMs: number;
  stepMs: number;
  frameMs: number;
  loadMs: number;
  captureMs: number;
};

/**
 * Reads the times of the page, set to zero the first time: one object per page, so every phase
 * adds to the same counters.
 *
 * @returns The counters.
 */
function pageTimes(): PageTimes {
  const kept: unknown = Reflect.get(globalThis, "__mokuVisualTimes");

  if (typeof kept === "object" && kept !== null) return kept as PageTimes;

  const times: PageTimes = {
    steps: 0,
    commandMs: 0,
    stepMs: 0,
    frameMs: 0,
    loadMs: 0,
    captureMs: 0
  };

  Reflect.set(globalThis, "__mokuVisualTimes", times);

  return times;
}

/**
 * Answers the times the page spent so far in its phases, the leg's report of one test (F311).
 *
 * @param _argument - The test and the step, for the leg's message.
 * @returns The frames stepped and the milliseconds of each phase.
 */
export async function pageTimings(_argument: Place): Promise<PageAnswer<PageTimes>> {
  return { ok: true, value: { ...pageTimes() } };
}

/**
 * Reads the message of whatever a page call threw.
 *
 * @param error - What was thrown.
 * @returns The message of an error, the value as text otherwise.
 * @example
 * ```ts
 * pageMessage(new Error("The source image could not be decoded.")); // "The source image could not be decoded."
 * ```
 */
function pageMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Copies a value into plain JSON, a bigint as its digits and an `n`. The log check of the headless
 * leg copies with it too, so an error both legs logged has the same data in both.
 *
 * @param value - Anything.
 * @returns The copy, or the stand-in for a value JSON cannot hold, such as a cycle or a function.
 * @example
 * ```ts
 * pagePlain({ id: 3n }); // { id: "3n" }
 * pagePlain(() => {}); // "[not plain data]"
 * ```
 */
export function pagePlain(value: unknown): unknown {
  if (value === undefined) return undefined;

  try {
    return JSON.parse(
      JSON.stringify(value, (_key, held: unknown) => (typeof held === "bigint" ? `${held}n` : held))
    );
  } catch {
    return "[not plain data]";
  }
}

/**
 * Copies an error entry of the page's log into what may leave the page, field by field, so one
 * field JSON cannot hold keeps the others readable. It never throws into the log.
 *
 * @param entry - The entry.
 * @returns The copy.
 * @example
 * ```ts
 * pageEntry({ level: "error", event: "game:odd", data: { key: "c300", id: 3n }, ts: 0 });
 * // { event: "game:odd", data: { key: "c300", id: "3n" } }
 * ```
 */
function pageEntry(entry: Log.LogEntry): PageLogged {
  const { event, data } = entry;

  try {
    if (data instanceof Error) return { event, thrown: data.message };
    if (typeof data !== "object" || data === null || Array.isArray(data)) {
      return { event, data: pagePlain(data) };
    }

    // JSON drops the fields of an Error: one under `error` is copied as the log merges it.
    const fields = Object.entries(data).map(([name, value]: [string, unknown]) =>
      name === "error" && value instanceof Error
        ? [name, { message: value.message, stack: value.stack }]
        : [name, pagePlain(value)]
    );

    return { event, data: Object.fromEntries(fields) };
  } catch {
    return { event, data: "[not plain data]" };
  }
}

/**
 * Runs one frame of the game through the `step` command: the six phases, the render included,
 * also while the game is paused.
 *
 * @param handles - The game and the doors.
 * @param deltaMs - The game time of the frame; 1000/60 ms when omitted, the frame of the
 *   headless leg.
 */
async function pageStepFrame(handles: PageHandles, deltaMs?: number): Promise<void> {
  const frameMs = 1000 / 60;
  const times = pageTimes();
  const since = performance.now();

  await handles.doors.run(handles.game, handles.doors.commands.step, {
    frames: 1,
    deltaMs: deltaMs ?? frameMs
  });

  times.steps += 1;
  times.stepMs += performance.now() - since;
}

/**
 * Runs one frame of a test: a stepped frame of 1000/60 ms, then a yield, so a load and a promise
 * chain progress before the graph is read. The yield is the browser's next frame only while the
 * assets owe a `ready` (an upload, the post of a warm view); otherwise one task (F311): the game
 * holds the pause, so a frame of the browser moves nothing of it, and waiting for one cost ~14 ms
 * a tick, half the leg.
 *
 * @param handles - The game and the doors.
 */
async function pageTick(handles: PageHandles): Promise<void> {
  await pageStepFrame(handles);

  const times = pageTimes();
  const since = performance.now();

  await (pageOwesReady(handles) ? pageFrame() : pageYield());

  times.frameMs += performance.now() - since;
}

/**
 * Reads what the warms of the assets in flight still wait for, through the door `game.warming` (F248). Doors
 * that list no such source warm nothing.
 *
 * @param handles - The game and the doors.
 * @returns The bundles still loading, the bundles waiting for the upload, and whether a `ready` waits for the warm view.
 */
function pageWarming(handles: PageHandles): Warming {
  const { game, doors } = handles;

  if (!("warming" in doors.sources)) return { loading: [], uploading: [], posting: false };

  return doors.read(game, doors.sources.warming);
}

/**
 * Waits in real time while a warm of the assets loads (F248): fetch and decode take the disk's, the cache's and the
 * CPU's time, not frames. No frame is stepped, so the game time stands, and the frames of the upload after it are the
 * same in every run. The browser's frames let the load progress.
 *
 * @param handles - The game and the doors.
 * @param readyMs - The most real time to wait, in milliseconds.
 * @param place - The test and the step, for the message.
 * @returns The error message when a warm still loads after `readyMs`, `undefined` once none loads.
 */
async function pageAwaitLoads(
  handles: PageHandles,
  readyMs: number,
  place: Place
): Promise<string | undefined> {
  let warming = pageWarming(handles);

  if (warming.loading.length === 0) return undefined;

  const since = performance.now();

  try {
    for (; warming.loading.length > 0; warming = pageWarming(handles)) {
      if (performance.now() - since >= readyMs) {
        const names = warming.loading.join(", ");

        return `[game] Visual test "${place.test}", ${place.where} did not settle: the warm of ${names} still loads after ${readyMs / 1000} s.\n  The graph stands at "${handles.game.flow.state().path}"; check that the dev server serves the files of ${names}.`;
      }

      await pageFrame();
    }

    return undefined;
  } finally {
    pageTimes().loadMs += performance.now() - since;
  }
}

/**
 * Tells whether a gate still owes its `ready` (F248): a warm loads or waits for its upload, or the post waits for the
 * warm view in work (F202). The gate then takes its edge after more frames, so the graph has not settled.
 *
 * @param handles - The game and the doors.
 * @returns True while the assets still owe a `ready`.
 */
function pageOwesReady(handles: PageHandles): boolean {
  const warming = pageWarming(handles);

  return warming.loading.length > 0 || warming.uploading.length > 0 || warming.posting;
}

/**
 * Runs frames until the graph rests at a gate or stops: at least one frame, at most `limit`, then
 * one frame more so the ui of a screen the gate opened is built. The settle of the headless leg,
 * on the same stepped frames. A gate the assets still owe a `ready` is no rest (F248): while a warm
 * loads no frame is stepped, at most `readyMs` of real time; its upload and the wait for the warm
 * view step frames as usual, until the gate takes its edge and the graph rests again.
 *
 * @param handles - The game and the doors.
 * @param limit - The most frames to run, `settleFrames` of the run.
 * @param place - The test and the step, for the message.
 * @param readyMs - The most real time a warm may load, in milliseconds.
 * @returns The error message when the graph did not rest, `undefined` when it did.
 */
async function pageSettle(
  handles: PageHandles,
  limit: number,
  place: Place,
  readyMs: number
): Promise<string | undefined> {
  const { game } = handles;

  for (let frame = 0; frame < limit; frame += 1) {
    const loading = await pageAwaitLoads(handles, readyMs, place);

    if (loading !== undefined) return loading;

    await pageTick(handles);

    const state = game.flow.state();

    if ((state.pending.gate !== undefined || !state.running) && !pageOwesReady(handles)) {
      await pageTick(handles);

      return undefined;
    }
  }

  return `[game] Visual test "${place.test}", ${place.where} did not settle in ${limit} frames.\n  The graph stands at "${game.flow.state().path}"; add a step that answers what it waits for.`;
}

/**
 * Runs one `/control` command through the doors, the way an editor does, and runs frames while it
 * waits for them: a `restore` resolves only once the graph rests, and that takes frames. A
 * command that waits for no frame is done before the first one.
 *
 * @param handles - The game and the doors.
 * @param command - The command by its short name, and its input.
 * @param command.name - The short name of the command.
 * @param command.input - Its input.
 * @param limit - The most frames to run, `settleFrames` of the run.
 * @param place - The test and the step, for the message.
 * @returns The error message when the command did not finish, `undefined` when it did.
 * @throws {unknown} Whatever the command threw.
 */
async function pageRun(
  handles: PageHandles,
  command: { name: StepCommand; input: StepInput },
  limit: number,
  place: Place
): Promise<string | undefined> {
  const { game, doors } = handles;
  const runners: Readonly<Record<StepCommand, StepRunner>> = doors.commands;
  const ran: { done: boolean; failure: { error: unknown } | undefined } = {
    done: false,
    failure: undefined
  };
  const since = performance.now();
  const finished = doors.run(game, runners[command.name], command.input).then(
    () => {
      ran.done = true;
    },
    (error: unknown) => {
      ran.done = true;
      ran.failure = { error };
    }
  );
  let frames = 0;

  await pageTask();
  // The command's own work: what it does before it waits for a frame, the restore of a start most of all.
  pageTimes().commandMs += performance.now() - since;

  while (!ran.done) {
    if (frames === limit) {
      return `[game] Visual test "${place.test}", ${place.where} did not finish in ${limit} frames.\n  The graph stands at "${game.flow.state().path}"; the command waits for something the stepped frames never bring.`;
    }

    await pageTick(handles);
    frames += 1;
  }

  await finished;

  if (ran.failure !== undefined) throw ran.failure.error;

  return undefined;
}

/**
 * Waits until the page's own graph runs and rests at a gate, the way the dev page starts it, and
 * reads the backend the renderer chose. The game runs on the browser's frames here: the leg
 * pauses it later, before the start of a test.
 *
 * @param argument - The page URL, for the message, and the most frames to wait.
 * @param argument.url - The URL of the dev page.
 * @param argument.settleFrames - The most frames to wait.
 * @returns The renderer kind, or why the page did not start.
 */
export async function pageStart(argument: {
  url: string;
  settleFrames: number;
}): Promise<PageAnswer<RendererKind>> {
  try {
    const { game } = pageHandles();

    for (let frame = 0; frame < argument.settleFrames; frame += 1) {
      const state = game.flow.state();

      if (state.running && state.pending.gate !== undefined) {
        return { ok: true, value: game.renderer.host.kind() };
      }

      await pageFrame();
    }

    return {
      ok: false,
      error: `[game] The page at ${argument.url} did not rest at a gate in ${argument.settleFrames} frames.\n  The graph stands at "${game.flow.state().path}"; start the app and run its graph in the dev page.`
    };
  } catch (error) {
    return { ok: false, reason: pageMessage(error) };
  }
}

/**
 * Holds the game for a test: the pause reason `visual` on the lifecycle, so the browser's frames no
 * longer move game time; then stepped frames up to the start time, 1000/60 ms each and the last
 * one shorter, so the game lands on it to the last bit. The page's own start took a different
 * time on every run; from here on every test starts at the same game time. Not the `pause`
 * command: its reason `devtools` makes every `game.step` move the clock with the frames (F169),
 * and the headless leg's clock never moves, so the page's clock ran ahead of it, by the frames up
 * to the start time and by every frame after (F227). Under `visual` the clock stands, as there.
 * The look of a scene switch the page made before the hold (a veil fading out, a loader, a
 * transition) steps on that clock, so it would stand over every picture of the test: the hold
 * takes it off at once (F301), and while the hold lasts the renderer shows no look and captures no
 * transition for a switch a step makes (F301b). The headless leg draws none, and no game time
 * moves for it.
 *
 * @param argument - The test and the step, and the game time a test starts at.
 * @param argument.startMs - The game time a test starts at, in milliseconds; a page whose clock
 *   is already past it starts at the next multiple of it.
 * @returns The game time the test starts at, or why the page failed.
 */
export async function pagePause(
  argument: Place & { startMs: number }
): Promise<PageAnswer<number>> {
  try {
    const handles = pageHandles();
    const { game } = handles;
    const { startMs } = argument;
    const frameMs = 1000 / 60;

    game.lifecycle.push("visual");
    // The look of the page's last switch steps on the clock, which stands from here on (F301).
    game.renderer.sync.leave.drop();

    const start = Math.max(startMs, Math.ceil(game.time.snapshot().elapsed / startMs) * startMs);

    for (
      let left = start - game.time.snapshot().elapsed;
      left > 0;
      left = start - game.time.snapshot().elapsed
    ) {
      await pageStepFrame(handles, Math.min(left, frameMs));
    }

    return { ok: true, value: game.time.snapshot().elapsed };
  } catch (error) {
    return { ok: false, reason: pageMessage(error) };
  }
}

/**
 * Tells whether a log line fails a visual test wherever the page logged it, its load included: a
 * filter broken for good (`effects:broken`), a warm-up probe whose render threw inside Pixi
 * (`renderer:warm-failed`), a read of the frame oracles that failed (`renderer: pixel read failed`).
 * No frame oracle can see them: the oracles compare the engine with itself.
 *
 * @param event - The event of the line.
 * @returns True for one of the three.
 * @example
 * ```ts
 * pageBroke("effects:broken"); // true
 * ```
 */
function pageBroke(event: string | undefined): boolean {
  return (
    event === "effects:broken" ||
    event === "renderer:warm-failed" ||
    event === "renderer: pixel read failed"
  );
}

/**
 * Tells whether a log line is a finding of the frame oracles: a skipped frame that differed from
 * the frame drawn live, a view written without a mark, a kept picture that no longer matches its
 * live frame (spec 23).
 *
 * @param event - The event of the line.
 * @returns True for one of the three.
 * @example
 * ```ts
 * pageOracle("renderer:stale-picture"); // true
 * ```
 */
function pageOracle(event: string | undefined): boolean {
  return (
    event === "renderer:missed-frame" ||
    event === "renderer:missed-mark" ||
    event === "renderer:stale-picture"
  );
}

/**
 * Turns on the pixel check of the frames the renderer skips, through the door `game.debug`, and
 * starts reading the log of the page after its last line: from here on, `pageMissed` fails a step on the
 * first line of the frame oracles or of `pageBroke`. A `pageBroke` line the page logged while it
 * loaded, before the check, fails the start.
 *
 * @param _argument - The test and the step, for the leg's message.
 * @returns Nothing, or why the page refused the switch or broke while it loaded.
 */
export async function pageVerify(_argument: Place): Promise<PageAnswer<undefined>> {
  try {
    const { game, doors } = pageHandles();

    await doors.run(game, doors.commands.debug, { verifyFrames: true });

    const entries = game.log.trace();

    Reflect.set(globalThis, "__mokuVisualTrace", { last: entries.at(-1) });

    for (const entry of entries) {
      if (pageBroke(entry.event)) {
        return { ok: false, reason: `${entry.event} ${JSON.stringify(entry.data)}` };
      }
    }

    return { ok: true, value: undefined };
  } catch (error) {
    return { ok: false, reason: pageMessage(error) };
  }
}

/**
 * Reads the log of the page since the last read, once `pageVerify` turned the check on, for the
 * first line of the frame oracles (`pageOracle`) or of an error no oracle can see (`pageBroke`).
 *
 * @param handles - The game and the doors.
 * @returns The line, as its event and its data, or `undefined` when none was logged.
 */
function pageMissed(handles: PageHandles): string | undefined {
  const mark: unknown = Reflect.get(globalThis, "__mokuVisualTrace");

  if (typeof mark !== "object" || mark === null) return undefined;

  const read = mark as { last: unknown };
  const entries = handles.game.log.trace();
  // The last line read, found from the end: the log keeps only its newest lines (@moku-labs/common, F194), so a
  // count would stop growing. A line dropped since is older than every line kept: then all of them are new.
  const from = entries.lastIndexOf(read.last as (typeof entries)[number]) + 1;

  read.last = entries.at(-1);

  for (let at = from; at < entries.length; at += 1) {
    const entry = entries[at];

    if (entry !== undefined && (pageOracle(entry.event) || pageBroke(entry.event))) {
      return `${entry.event} ${JSON.stringify(entry.data)}`;
    }
  }

  return undefined;
}

/**
 * Reads the error-level entries of the page's log since the last read. The first read takes the
 * ones the log holds, what the page logged while it loaded, and puts in the one sink that keeps
 * every later one: the trace is bounded, so it is never read again.
 *
 * @param _argument - The test and the step, for the leg's message.
 * @returns The entries, or why the page gave no log.
 */
export async function pageLog(_argument: Place): Promise<PageAnswer<PageLogged[]>> {
  try {
    const { game } = pageHandles();
    const kept: unknown = Reflect.get(globalThis, "__mokuVisualLog");

    if (Array.isArray(kept)) return { ok: true, value: kept.splice(0) };

    const entries: PageLogged[] = [];
    const write = (entry: Log.LogEntry): void => {
      if (entry.level === "error") entries.push(pageEntry(entry));
    };

    for (const entry of game.log.trace()) write(entry);

    game.log.addSink({ write });
    Reflect.set(globalThis, "__mokuVisualLog", entries);

    return { ok: true, value: entries.splice(0) };
  } catch (error) {
    return { ok: false, reason: pageMessage(error) };
  }
}

/**
 * Runs one `/control` command through the doors of the page, the way an editor does, with frames
 * stepped while it waits for them, then settles. The leg restores the start of a test with it
 * too, as the command `restore`. With the frame check on, a missed frame or mark logged in the
 * meantime fails the step.
 *
 * @param argument - The test and the step, the command by its short name, its input, the most
 *   frames to settle, and the most real time a warm may load.
 * @param argument.name - The short name of the command.
 * @param argument.input - Its input.
 * @param argument.settleFrames - The most frames to settle.
 * @param argument.readyMs - The most real time a warm of the assets may load while the settle
 *   waits for it (F248), in milliseconds; 15 s, the leg's `READY_MS`, when left out.
 * @returns Nothing, or why the command or the settle failed.
 */
export async function pageStep(
  argument: Place & {
    name: StepCommand;
    input: StepInput;
    settleFrames: number;
    readyMs?: number;
  }
): Promise<PageAnswer<undefined>> {
  try {
    const handles = pageHandles();
    const unfinished = await pageRun(handles, argument, argument.settleFrames, argument);
    const unsettled =
      unfinished ??
      (await pageSettle(handles, argument.settleFrames, argument, argument.readyMs ?? 15_000));

    if (unsettled !== undefined) return { ok: false, error: unsettled };

    const missed = pageMissed(handles);

    return missed === undefined ? { ok: true, value: undefined } : { ok: false, reason: missed };
  } catch (error) {
    return { ok: false, reason: pageMessage(error) };
  }
}

/**
 * Plays a checkpoint in the page: settle, land every track and loop unless the step says
 * `finish: false` (F87), two stepped frames, then the
 * picture of the whole canvas as lossless WebP and the state through the doors. The game is
 * paused, so the picture is the stage after the last stepped frame. With the frame check on, a
 * missed frame or mark logged in the meantime fails the checkpoint.
 *
 * @param argument - The test and the step, the most frames to settle, whether to land the
 *   motions, and the most real time a warm may load.
 * @param argument.settleFrames - The most frames to settle.
 * @param argument.finish - True to land every motion before the picture.
 * @param argument.readyMs - The most real time a warm of the assets may load while the settle
 *   waits for it (F248), in milliseconds; 15 s, the leg's `READY_MS`, when left out.
 * @returns The state and the picture, or why the checkpoint failed.
 */
export async function pageCheckpoint(
  argument: Place & { settleFrames: number; finish: boolean; readyMs?: number }
): Promise<PageAnswer<PageShot>> {
  try {
    const handles = pageHandles();
    const { game, doors } = handles;
    const unsettled = await pageSettle(
      handles,
      argument.settleFrames,
      argument,
      argument.readyMs ?? 15_000
    );

    if (unsettled !== undefined) return { ok: false, error: unsettled };

    // Land the motions unless the step keeps them running, then the two frames of the headless leg.
    if (argument.finish) game.anim.finishAll();

    await pageTick(handles);
    await pageTick(handles);

    const since = performance.now();
    const captured = await game.renderer.capture();
    const screen = captured === undefined ? undefined : await pageWebp(captured.png);
    const state = {
      path: doors.read(game, doors.sources.position).path,
      ...doors.read(game, doors.sources.model)
    };

    pageTimes().captureMs += performance.now() - since;
    const missed = pageMissed(handles);

    if (missed !== undefined) return { ok: false, reason: missed };

    return { ok: true, value: { state, screen } };
  } catch (error) {
    return { ok: false, reason: pageMessage(error) };
  }
}

/**
 * Measures how far apart two pixels are: the largest delta of their four channels.
 *
 * @param expected - The bytes of the baseline.
 * @param actual - The bytes of the capture.
 * @param at - The index of the pixel's first byte.
 * @returns The largest channel delta, from 0 to 255.
 * @example
 * ```ts
 * channelDelta(new Uint8ClampedArray([10, 20, 30, 255]), new Uint8ClampedArray([12, 20, 0, 255]), 0); // 30
 * ```
 */
function channelDelta(expected: Uint8ClampedArray, actual: Uint8ClampedArray, at: number): number {
  let delta = 0;

  for (let channel = at; channel < at + 4; channel += 1) {
    delta = Math.max(delta, Math.abs((expected[channel] ?? 0) - (actual[channel] ?? 0)));
  }

  return delta;
}

/**
 * Compares two pictures pixel by pixel. A pixel differs when the largest delta of its channels
 * exceeds `threshold`. The diff picture is red where a pixel differs and the baseline faded
 * three quarters towards white elsewhere. Two sizes are not compared.
 *
 * @param expected - The baseline.
 * @param actual - The capture.
 * @param threshold - The largest channel delta that still counts as the same pixel.
 * @returns The counts and the diff picture.
 * @example
 * ```ts
 * const black = { width: 1, height: 1, data: new Uint8ClampedArray([0, 0, 0, 255]) };
 * comparePixels(black, { ...black, data: new Uint8ClampedArray([30, 0, 0, 255]) }, 24).differing; // 1
 * ```
 */
export function comparePixels(expected: Pixels, actual: Pixels, threshold: number): PixelDiff {
  if (expected.width !== actual.width || expected.height !== actual.height) {
    return { sameSize: false, differing: 0, total: 0, diff: new Uint8ClampedArray(0) };
  }

  const total = expected.width * expected.height;
  const diff = new Uint8ClampedArray(total * 4);
  // Three parts white to one part baseline: (value + 3 × 255) / 4.
  const threeQuartersWhite = 3 * 255;
  let differing = 0;

  for (let at = 0; at < diff.length; at += 4) {
    if (channelDelta(expected.data, actual.data, at) > threshold) {
      differing += 1;
      diff.set([255, 0, 0, 255], at);
      continue;
    }

    for (let channel = at; channel < at + 3; channel += 1) {
      diff[channel] = ((expected.data[channel] ?? 0) + threeQuartersWhite) / 4;
    }

    diff[at + 3] = 255;
  }

  return { sameSize: true, differing, total, diff };
}

/**
 * Gets a 2D context of an `OffscreenCanvas`, the one canvas the compare draws on.
 *
 * @param width - Pixels across.
 * @param height - Pixels down.
 * @returns The canvas and its context.
 * @throws {Error} When the browser gives no 2D context.
 */
function pageCanvas(width: number, height: number) {
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d", { willReadFrequently: true });

  if (context === null) {
    throw new Error("The browser gave no 2D context for an OffscreenCanvas.");
  }

  return { canvas, context };
}

/**
 * Decodes a PNG or WebP data URL into its pixels, with no colour conversion.
 *
 * @param url - The data URL.
 * @returns The pixels.
 */
async function pageDecode(url: string): Promise<Pixels> {
  const response = await fetch(url);
  const blob = await response.blob();
  const bitmap = await createImageBitmap(blob, {
    colorSpaceConversion: "none",
    premultiplyAlpha: "none"
  });
  const { context } = pageCanvas(bitmap.width, bitmap.height);

  context.drawImage(bitmap, 0, 0);

  const image = context.getImageData(0, 0, bitmap.width, bitmap.height);

  return { width: image.width, height: image.height, data: image.data };
}

/**
 * Encodes pixels as a lossless WebP data URL: Chrome encodes WebP at quality 1 losslessly, so an
 * opaque picture decodes to the same bytes.
 *
 * @param pixels - The pixels.
 * @returns The data URL.
 * @throws {Error} When the browser answers another type: it encodes no WebP.
 */
async function pageEncode(pixels: Pixels): Promise<string> {
  const { canvas, context } = pageCanvas(pixels.width, pixels.height);

  context.putImageData(new ImageData(pixels.data, pixels.width, pixels.height), 0, 0);

  const blob = await canvas.convertToBlob({ type: "image/webp", quality: 1 });

  if (blob.type !== "image/webp") {
    throw new Error(`The browser does not encode WebP: it answered ${blob.type}.`);
  }

  const bytes = new Uint8Array(await blob.arrayBuffer());
  // Bytes per `fromCodePoint` call, so the spread stays under the engine's argument limit.
  const chunkBytes = 32_768;
  let binary = "";

  for (let start = 0; start < bytes.length; start += chunkBytes) {
    binary += String.fromCodePoint(...bytes.subarray(start, start + chunkBytes));
  }

  return `data:image/webp;base64,${btoa(binary)}`;
}

/**
 * Turns the PNG data URL of `renderer.capture()`, its `png`, into the lossless WebP of the
 * baselines.
 *
 * @param url - The PNG data URL.
 * @returns The WebP data URL of the same pixels.
 */
async function pageWebp(url: string): Promise<string> {
  return pageEncode(await pageDecode(url));
}

/**
 * Compares the baseline picture with the capture inside the page, on an `OffscreenCanvas`, so
 * the Bun side needs no image library. The diff picture comes back only when a pixel differs.
 *
 * @param argument - The test and the step, the two WebP data URLs and the channel threshold.
 * @param argument.expected - The baseline `screen.webp`.
 * @param argument.actual - The capture.
 * @param argument.threshold - The largest channel delta that still counts as the same pixel.
 * @returns The counts and the diff picture, or why the pictures could not be compared.
 */
export async function pageCompare(
  argument: Place & { expected: string; actual: string; threshold: number }
): Promise<PageAnswer<PageCompared>> {
  try {
    const [expected, actual] = await Promise.all([
      pageDecode(argument.expected),
      pageDecode(argument.actual)
    ]);
    const found = comparePixels(expected, actual, argument.threshold);
    const counts = { sameSize: found.sameSize, differing: found.differing, total: found.total };

    if (found.differing === 0) return { ok: true, value: counts };

    const diff = await pageEncode({
      width: expected.width,
      height: expected.height,
      data: found.diff
    });

    return { ok: true, value: { ...counts, diff } };
  } catch (error) {
    return { ok: false, reason: pageMessage(error) };
  }
}

/** Every function of the page script, in the order the page gets them. */
const pageFunctions: ReadonlyArray<{ readonly name: string }> = [
  pageReady,
  isPageGame,
  isPageDoors,
  pageHandles,
  pageFrame,
  pageTask,
  pageYield,
  pageYielder,
  pageTimes,
  pageTimings,
  pageMessage,
  pagePlain,
  pageEntry,
  pageStepFrame,
  pageTick,
  pageWarming,
  pageAwaitLoads,
  pageOwesReady,
  pageSettle,
  pageRun,
  pageStart,
  pagePause,
  pageBroke,
  pageOracle,
  pageVerify,
  pageMissed,
  pageLog,
  pageStep,
  pageCheckpoint,
  channelDelta,
  comparePixels,
  pageCanvas,
  pageDecode,
  pageEncode,
  pageWebp,
  pageCompare
];

/**
 * Writes the script that installs the page functions in the dev page, each under its own name on
 * `globalThis`. The leg adds it as an init script, so it runs before the page's own code, on
 * every load.
 *
 * @returns The source of the script.
 */
export function pageScript(): string {
  const lines = pageFunctions.flatMap(fn => [
    String(fn),
    `globalThis[${JSON.stringify(fn.name)}] = ${fn.name};`
  ]);

  return `(() => {\n${lines.join("\n")}\n})();\n`;
}
