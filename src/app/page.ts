/**
 * @file The `@moku-labs/game/app/page` entry: `startPage`, the page of a game. The generated
 * `.moku/main.ts` calls it with the game, its config and what the CLI found: scenarios, the system
 * shell, the dev agents and the `.dev` modules. It reaches the shell only through
 * `options.system`, never by an import, so a web-only page bundles no system code. The write door
 * `/control` and the agents sit behind the inline dev or agent guard, the audio journal behind
 * the dev guard, so a production build drops them; a debug build keeps the door and the agents.
 */
import { read, sources, watch } from "../inspect";
import { fakeClock, isFakeClock, VISUAL_CLOCK } from "../plugins/clock/fake";
import { systemSource } from "../plugins/clock/system";
import type { ClockSource } from "../plugins/clock/types";
import { isControl } from "../plugins/flow/doors/dev";
import { memory } from "../plugins/model/store/providers/memory";
import type { PlayerStateProvider } from "../plugins/model/store/types";
import { fadeBoot, signalLaunch } from "./boot";
import { resolveConfig } from "./config";
import { pageSave } from "./save";
import type {
  AnyGameApp,
  GameConfig,
  OverlayStart,
  PageOptions,
  ResolvedGameConfig,
  ResolvedPageBoot,
  Scenario,
  ScreenAppOfGame,
  StartedPage,
  SystemShell
} from "./types";
import { guardZoom } from "./zoom";

/** The warn log a late problem goes to once the app exists. */
type WarnLog = { warn(event: string): void };

/** A reporter that keeps problems until the app exists, then hands them to its warn log. */
type LateReporter = {
  /** Reports one problem: kept until `attach`, then logged at once. */
  report: (problem: string) => void;
  /** Logs the kept problems, in order, and every later one at once. */
  attach: (log: WarnLog) => void;
};

/** The screen app of any game, as the page runs it. */
type PageApp = ScreenAppOfGame<AnyGameApp>;

/** How many started sounds the audio journal of the dev page keeps. */
const DEV_AUDIO_JOURNAL = 200;

/** The player and the session a `?player=` scenario returns. */
type ScenarioStart = ReturnType<Scenario>;

/** What the screen app of the page runs on, picked before it is made. */
type PageRuntime = {
  /** The resolved config. */
  settings: ResolvedGameConfig;
  /** The query of the page address. */
  query: URLSearchParams;
  /** The device clock. */
  clock: ClockSource;
  /** The system shell, or `undefined`. */
  shell: SystemShell | undefined;
  /** The save of the page. */
  provider: PlayerStateProvider;
  /** The start of a `?player=` scenario, or `undefined`. */
  start: ScenarioStart | undefined;
};

/**
 * Makes the reporter of the page: a problem found before the app exists (the scenario, the shell)
 * waits for the app's log.
 *
 * @returns The reporter.
 */
function lateReporter(): LateReporter {
  const kept: string[] = [];
  const sink: { log: WarnLog | undefined } = { log: undefined };

  return {
    report: problem => {
      if (sink.log === undefined) kept.push(problem);
      else sink.log.warn(problem);
    },
    attach: log => {
      sink.log = log;

      for (const problem of kept.splice(0)) log.warn(problem);
    }
  };
}

/**
 * Turns anything thrown into an `Error` for the log.
 *
 * @param thrown - What was thrown or rejected.
 * @returns The error itself, or an error with its text.
 * @example
 * ```ts
 * toError("no bridge").message; // "no bridge"
 * ```
 */
function toError(thrown: unknown): Error {
  return thrown instanceof Error ? thrown : new Error(String(thrown));
}

/**
 * The clock of the page: the device clock; on a dev page a visual test's pixel leg opened, the fake
 * clock its headless leg runs on, standing at the same moment (F86). The leg puts the moment on the
 * page before it loads, so the app never sees the device time.
 *
 * @returns The clock source of the page.
 */
function pageClock(): ClockSource {
  // The guard stays inline: a build defines the flag false and folds the fake clock away.
  if (typeof __MOKU_GAME_DEV__ !== "undefined" && __MOKU_GAME_DEV__) {
    const moment: unknown = Reflect.get(globalThis, VISUAL_CLOCK);

    if (typeof moment === "number") return fakeClock(moment);
  }

  return systemSource();
}

/**
 * Picks the start of the page from `?player=`: the named scenario's player and session, at the
 * device time. An unknown name is reported, and the page starts from the starting player.
 *
 * @param name - The value of `?player=`, or `null` without it.
 * @param scenarios - The scenarios of the page, by name.
 * @param now - The device time.
 * @param report - Where the unknown name goes.
 * @returns The player and session of the scenario, or `undefined`.
 */
function scenarioStart(
  name: string | null,
  scenarios: Readonly<Record<string, Scenario>>,
  now: number,
  report: (problem: string) => void
): ScenarioStart | undefined {
  if (name === null) return undefined;

  const scenario = scenarios[name];

  if (scenario !== undefined) return scenario(now);

  const known = Object.keys(scenarios).join(", ") || "none";

  report(
    `[game] No scenario "${name}".\n  Known: ${known}. The page starts from the starting player.`
  );

  return undefined;
}

/**
 * Makes the screen app of the page: the canvas on `#game`, the manifest next to the page, the
 * shell's platform, the save, the device clock, and the scenario's start when one is named.
 * Without a scenario, on the device clock, a new player's seed is drawn (`seed: "from-save"`).
 *
 * @param game - The game.
 * @param runtime - What the app runs on.
 * @returns The app, not started.
 */
function screenOf(game: AnyGameApp, runtime: PageRuntime): PageApp {
  const { settings, query, shell, start } = runtime;

  return game.screen({
    manifest: new URL("manifest.json", location.href).href,
    renderer: {
      mount: "#game",
      ...(query.get("renderer") === "webgl" ? { preference: "webgl" as const } : {})
    },
    ...(shell === undefined ? {} : { platform: shell.platform }),
    keepAwake: settings.system.includes("keepAwake"),
    provider: runtime.provider,
    // A new player draws its seed and id from `crypto`; a scenario and the visual leg stay pinned.
    ...(start === undefined && !isFakeClock(runtime.clock) ? { seed: "from-save" as const } : {}),
    ...(start === undefined ? {} : { player: start.player }),
    ...(start?.session === undefined ? {} : { session: start.session }),
    clock: runtime.clock,
    // The guard stays inline: a build defines the flag false and folds it (src/plugins/flow/doors/dev.ts).
    audio:
      typeof __MOKU_GAME_DEV__ !== "undefined" && __MOKU_GAME_DEV__
        ? { journal: DEV_AUDIO_JOURNAL }
        : {}
  }).app;
}

/**
 * Sets the three handles of the page on `globalThis`: `game` for e2e, `system` for the shell,
 * `doors` for the editor. `/control` is loaded on the dev page and on a debug page.
 *
 * @param app - The screen app.
 * @param shell - The system shell, or `undefined`.
 * @returns Resolves when the handles are set.
 */
async function setHandles(app: PageApp, shell: SystemShell | undefined): Promise<void> {
  Reflect.set(globalThis, "game", app);
  Reflect.set(globalThis, "system", shell?.handle);

  // The dev or agent guard stays inline: a build defines both flags and folds it.
  const control =
    (typeof __MOKU_GAME_DEV__ !== "undefined" && __MOKU_GAME_DEV__) ||
    (typeof __MOKU_GAME_AGENT__ !== "undefined" && __MOKU_GAME_AGENT__)
      ? await import("../control")
      : undefined;

  Reflect.set(globalThis, "doors", {
    read,
    watch,
    sources,
    ...(control === undefined ? {} : { run: control.run, commands: control.commands })
  });
}

/**
 * Follows the system setting of reduced motion, also when the player changes it while the page
 * runs.
 *
 * @param app - The screen app.
 */
function followReducedMotion(app: PageApp): void {
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");

  app.anim.setReducedMotion(reducedMotion.matches);
  reducedMotion.addEventListener("change", event => app.anim.setReducedMotion(event.matches));
}

/**
 * Follows the page out. On `pagehide` the save is flushed at once: the browser waits for no
 * promise there, so the write starts now, and the failure, if any, is already in the log. A page
 * going into the back/forward cache (`persisted`) may come back with its app running, so only a
 * page that is really left stops its app, once.
 *
 * @param app - The started screen app.
 */
function followPageHide(app: PageApp): void {
  const listener = (event: PageTransitionEvent): void => {
    app.model.store.flush().catch(() => {
      // The store logged a failing provider before it rethrew (src/plugins/model/store/api.ts).
    });

    if (event.persisted) return;

    // Core's stop does not guard a second call: the listener goes before the app stops.
    removeEventListener("pagehide", listener);
    app.stop().catch((error: unknown) => {
      app.log.error("[game] The page did not stop cleanly.", undefined, toError(error));
    });
  };

  addEventListener("pagehide", listener);
}

/**
 * Fades the boot picture once the first scene drew, when the page has one: a page with a
 * document and an `<img id="moku-boot">`. Without a document (a test) or the element, nothing is
 * added. A picture the config no longer names, on a page written before, goes without a fade in the
 * first scene frame.
 *
 * @param app - The started screen app: its renderer registered its render callback first.
 * @param boot - `page.boot` of the resolved config, or `undefined`.
 */
function followBoot(app: PageApp, boot: ResolvedPageBoot | undefined): void {
  if (typeof document === "undefined") return;

  const element = document.querySelector<HTMLImageElement>("#moku-boot");

  if (element === null) return;

  fadeBoot(app.time, app.scenes, element, boot?.fadeMs ?? 0);
}

/**
 * Tells a native shell with `app.launch` that the first scene drew, so it drops its launch
 * still: the shell injects `globalThis.__mokuLaunch`. Called on the object, so its receiver stays
 * (the Android bridge needs it). Anywhere else, or with a `__mokuLaunch` that has no callable
 * `ready`, nothing happens and nothing is logged.
 */
function launchReady(): void {
  const launch: unknown = Reflect.get(globalThis, "__mokuLaunch");

  if (!isLaunchBridge(launch)) return;

  launch.ready();
}

/**
 * Tells whether a value is the launch bridge a native shell injects: an object with a `ready`
 * function.
 *
 * @param value - `globalThis.__mokuLaunch`, unchecked.
 * @returns True for an object whose `ready` is a function.
 * @example
 * ```ts
 * isLaunchBridge({ ready: 5 }); // false
 * ```
 */
function isLaunchBridge(value: unknown): value is { ready(): void } {
  return (
    typeof value === "object" && value !== null && typeof Reflect.get(value, "ready") === "function"
  );
}

/**
 * Starts the agents, in order, after the app, in dev and in a debug build: each gets the app, the
 * page title and the game's `.dev` modules. A throwing agent is logged and the page keeps running.
 *
 * @param app - The running app.
 * @param settings - The resolved config.
 * @param options - The agents and the dev modules.
 * @returns Resolves when every agent started or failed.
 */
async function startAgents(
  app: PageApp,
  settings: ResolvedGameConfig,
  options: PageOptions
): Promise<void> {
  for (const agent of options.agents ?? []) {
    try {
      await agent({ app, name: settings.page.title, modules: options.devModules ?? [] });
    } catch (error) {
      app.log.error("[game] A page agent failed to start.", undefined, toError(error));
    }
  }
}

/**
 * Shows the editor's overlay the way `config.ts` `debug.overlay` asks, once the agents started: the agent's channel
 * exists only then.
 *
 * @param app - The running app.
 * @param overlay - `"closed"` makes no call, `"pill"` opens the pill, `"open"` the card.
 */
function openStartOverlay(app: PageApp, overlay: OverlayStart): void {
  if (overlay === "closed") return;

  app.debug.overlay.open({ mode: overlay === "pill" ? "pill" : "card" });
}

/**
 * Runs a game on its page: resolves `config.ts`, puts the zoom guard on the window, picks the
 * start (a `?player=` scenario runs on a fresh memory save, never on the stored one), builds the
 * system shell when the page has one,
 * picks the save, makes the screen app on `#game` over the device clock and the manifest next to
 * the page, sets `globalThis.game`, `system` and `doors`, follows reduced motion, starts the shell,
 * then the app, follows the boot picture of `page.boot` (it fades once the first scene drew, and
 * is removed), signals the launch in that same first scene frame (`globalThis.__mokuLaunch.ready()`,
 * which a native shell with `app.launch` injects so it drops its launch still; a failure is
 * logged), and runs the graph. A graph that stops is logged, never thrown. In dev and in a
 * debug build it then logs `page:build` (the build id, the engine id, the control profile),
 * starts the agents and shows the overlay as `config.ts` `debug.overlay` asks. Every problem goes
 * to the app's log. On `pagehide` it flushes the save, and stops the app when the page is really
 * left (`persisted` false); a page kept in the back/forward cache keeps its app running.
 *
 * @param game - The default export of the game's `index.ts`.
 * @param config - The default export of the game's `config.ts`.
 * @param options - What the CLI found: scenarios, the shell factory, agents, `.dev` modules.
 * @returns The running screen app, and the system app for `globalThis.system`.
 * @throws {Error} When `config.ts` holds a value TypeScript would refuse, or the save is `"store"`
 *   and the page has no system shell.
 * @example
 * ```ts
 * // Written by moku-game dev. Do not edit.
 * import "./script.ts";
 * import "./dev.ts";
 * import "./assets-stamp.ts";
 * import { startPage } from "@moku-labs/game/app/page";
 * import { systemShellOf } from "@moku-labs/game/app/system";
 * import game from "../index.ts";
 * import config from "../config.ts";
 * import scenario0 from "../tests/scenarios/empty.ts";
 * import scenario1 from "../tests/scenarios/full.ts";
 * import * as devModule0 from "../features/board/board.dev.ts";
 * import agent0 from "@moku-labs/editor/agent/page";
 *
 * performance.mark("moku:main");
 * await startPage(game, config, {
 *   scenarios: { "empty": scenario0, "full": scenario1 },
 *   system: systemShellOf({
 *     system: () => import("@moku-labs/system"),
 *     lifecycle: () => import("@moku-labs/system/lifecycle")
 *   }),
 *   agents: [agent0],
 *   devModules: [devModule0]
 * });
 * ```
 */
export async function startPage<Game extends AnyGameApp>(
  game: Game,
  config: GameConfig,
  options: PageOptions = {}
): Promise<StartedPage<Game>> {
  const settings = resolveConfig(config);
  const query = new URLSearchParams(location.search);

  // Before anything draws: iOS zooms the page under a pinch or a double tap on an overlay (F150).
  guardZoom(globalThis, () => performance.now());
  const { report, attach } = lateReporter();
  const clock = pageClock();
  const start = scenarioStart(query.get("player"), options.scenarios ?? {}, clock.now(), report);
  const shell = options.system === undefined ? undefined : await options.system(settings, report);
  const namespace = settings.native?.identifier ?? "moku-game";
  // A scenario plays on a fresh memory save: the stored player is never touched.
  const provider =
    start === undefined ? pageSave(settings.save, { namespace, shell, report }) : memory();
  const app = screenOf(game, { settings, query, clock, shell, provider, start });

  // The app exists now: the problems kept so far go to its log, the handles go on globalThis.
  attach(app.log);
  await setHandles(app, shell);
  followReducedMotion(app);

  // The shell starts first, so keep-awake finds it running.
  await shell?.start();
  await app.start();
  // After start: the renderer registered its render callback then, so the fade's runs after the draw.
  followBoot(app, settings.page.boot);
  // After the fade's callback: in the frame that removes the page's picture, the shell drops its still.
  signalLaunch(app.time, app.scenes, launchReady, error => {
    app.log.error("[game] The launch signal failed.", undefined, toError(error));
  });

  app.flow.run().catch((error: unknown) => {
    app.log.error("[game] The graph stopped.", undefined, toError(error));
  });

  // The agents come on the running game. The dev or agent guard stays inline: the build folds it.
  if (
    (typeof __MOKU_GAME_DEV__ !== "undefined" && __MOKU_GAME_DEV__) ||
    (typeof __MOKU_GAME_AGENT__ !== "undefined" && __MOKU_GAME_AGENT__)
  ) {
    app.log.info("page:build", {
      build: globalThis.__MOKU_GAME_BUILD__ ?? "dev",
      // eslint-disable-next-line unicorn/no-null -- the log line is JSON: `null` names no engine.
      engine: globalThis.__MOKU_GAME_ENGINE__ ?? null,
      control: isControl() ? "full" : "read"
    });
    await startAgents(app, settings, options);
    openStartOverlay(app, settings.debug.overlay);
  }

  // Last: an agent's own pagehide listener, added while it started, sees the running game first.
  followPageHide(app);

  return { app: app as ScreenAppOfGame<Game>, system: shell?.handle };
}
