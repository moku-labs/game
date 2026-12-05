/**
 * @file flow/doors — the flags of a page and the errors a door throws. `__MOKU_GAME_DEV__` is a
 * global the engine never replaces: `moku-game dev` defines it `true` (bunfig `define`) and sets
 * `globalThis.__MOKU_GAME_DEV__` in `.moku/dev.ts` before the engine runs; `moku-game build`
 * defines it `false`; undefined means a production build.
 *
 * Bun does not inline `isDev()` across modules (checked on Bun 1.3.14), so a branch that must
 * vanish from a production bundle writes the guard inline:
 * `if (typeof __MOKU_GAME_DEV__ === "undefined" || !__MOKU_GAME_DEV__) throw controlRefused();`.
 * A `define` of `false` folds that condition, and the minifier drops the code behind it.
 * `__MOKU_GAME_AGENT__` and `__MOKU_GAME_CONTROL__` follow the same rules: a define of `false`
 * folds their guard.
 */

declare global {
  /**
   * The dev flag of a game. A game never re-declares it: `moku-game dev` sets it, `moku-game
   * build` defines it `false`, and a test stubs it.
   *
   * @example
   * ```ts
   * // .moku/dev.ts, written by moku-game dev, the first import of the dev page: /control commands run from here on.
   * globalThis.__MOKU_GAME_DEV__ = true;
   * ```
   */
  var __MOKU_GAME_DEV__: boolean | undefined;

  /**
   * The agent flag: the editor's page agent is on the page, and measurement code runs. `moku-game dev` and
   * `moku-game build --debug` set it, `moku-game build` defines it `false`. A game never re-declares it.
   *
   * @example
   * ```ts
   * // The in-memory agent.ts of `moku-game build --debug`, the first import of its main.ts.
   * globalThis.__MOKU_GAME_AGENT__ = true;
   * ```
   */
  var __MOKU_GAME_AGENT__: boolean | undefined;

  /**
   * The control flag: every /control command runs, the state-changing ones too (`route`, `cheat`, `raw`).
   * `moku-game dev` and `moku-game build --debug` set it; `--debug=read` and `moku-game build` define it `false`.
   *
   * @example
   * ```ts
   * // The in-memory agent.ts of `moku-game build --debug`.
   * globalThis.__MOKU_GAME_CONTROL__ = true;
   * ```
   */
  var __MOKU_GAME_CONTROL__: boolean | undefined;

  /**
   * The id of the build the page came from: `"dev"` on the dev page, `"debug-20261014T153012Z"` on a
   * debug build of either profile, undefined on a release build.
   *
   * @example
   * ```ts
   * // The overlay shows which build runs on the phone.
   * globalThis.__MOKU_GAME_BUILD__; // "debug-20261014T153012Z"
   * ```
   */
  var __MOKU_GAME_BUILD__: string | undefined;

  /**
   * The engine the page runs: the id of `engineFingerprint` (E), its version plus a hash of its bundled `dist` and of
   * any patch of that version. Set on the dev page, on a debug build, and on a release build whose engine the build could fingerprint. The editor's
   * overlay and the header of the performance log (spec 11) read it; the engine's plugins never do.
   *
   * @example
   * ```ts
   * // The overlay names the engine the phone runs.
   * globalThis.__MOKU_GAME_ENGINE__; // "0.14.12+9c41e0.patch.3f2a7b"
   * ```
   */
  var __MOKU_GAME_ENGINE__: string | undefined;

  /**
   * Whether the page ships the game's pipeline file (`generated/pipelines.json`, served as `pipelines.json`): `true`
   * when the build copied it, or the dev page was written while the game had it; `false` otherwise. The renderer's
   * pipeline runner fetches the file only when it is `true`, so a game without one starts exactly as before.
   *
   * @example
   * ```ts
   * // A game that has generated/pipelines.json, after `moku-game build`.
   * globalThis.__MOKU_GAME_PIPELINES__; // true
   * ```
   */
  var __MOKU_GAME_PIPELINES__: boolean | undefined;

  /**
   * Where the page agent of a debug build finds the editor: `host:port`, written by `--editor` (default
   * `"127.0.0.1:47600"`). Exactly `"off"` on the page of a test app (`native build --store --dev`): the agent opens no
   * socket and the overlay works alone, a contract with `@moku-labs/editor` 0.10.19 and later. Any other string is an
   * address. Undefined on the dev page, whose agent talks to the server that served it, and on a release build.
   *
   * @example
   * ```ts
   * // moku-game build --debug --editor 192.168.1.20:47600
   * globalThis.__MOKU_GAME_EDITOR__; // "192.168.1.20:47600"
   * // moku-game native build android --store --dev --build-number 13
   * globalThis.__MOKU_GAME_EDITOR__; // "off"
   * ```
   */
  var __MOKU_GAME_EDITOR__: string | undefined;

  /**
   * The app id of a debug build, so the editor pairs a device stream with its project: `native.identifier` of
   * `config.ts`, with `.debug` in the native debug app (`MOKU_NATIVE_PROFILE=debug`), which installs under that id, and
   * `native.dev.identifier` in a test app (`MOKU_NATIVE_PROFILE=dev`).
   * Undefined on a debug build of a game with no native section, on the dev page and on a release build.
   *
   * @example
   * ```ts
   * // moku-game native build android --debug, a game with native: { identifier: "com.mokulabs.timber" }
   * globalThis.__MOKU_GAME_APP__; // "com.mokulabs.timber.debug"
   * ```
   */
  var __MOKU_GAME_APP__: string | undefined;

  /**
   * The link key of a debug build made with `--editor`: `<id>.<key>`, 16 and 64 hex digits. The editor's page agent
   * proves with it, without sending it, that this computer made the build, and links over the LAN without the code.
   * Undefined on every other page: no `--editor`, a test app, a release build, the dev page. A secret: never log it.
   *
   * @example
   * ```ts
   * // moku-game build --debug --editor 192.168.1.20:47600
   * globalThis.__MOKU_GAME_LINK_KEY__; // "3f2a7b9c41e0d255.8c1f…"
   * ```
   */
  var __MOKU_GAME_LINK_KEY__: string | undefined;

  /**
   * The overlay channel of the page agent: the editor's page agent sets it when it starts and deletes it when it stops.
   * `open()` shows the card; `open({ mode: "pill" })` the small pill; `toggle()` switches between hidden and the last
   * visible mode; `isOpen()` is true for the pill or the card. A game never sets it: it calls `app.debug.overlay`.
   *
   * @example
   * ```ts
   * // The editor's page agent, at start:
   * globalThis.__MOKU_GAME_OVERLAY__ = { open: options => overlay.show(options?.mode ?? "card"), close, toggle, isOpen };
   * ```
   */
  var __MOKU_GAME_OVERLAY__:
    | {
        open(options?: { mode?: "pill" | "card" }): void;
        close(): void;
        toggle(): void;
        isOpen(): boolean;
      }
    | undefined;
}

/**
 * The error `run` throws on a `--debug=read` page for a command that changes the game: its `reason`
 * tells it apart from any other failure.
 *
 * @example
 * ```ts
 * // The editor greys the command out instead of reporting a failure.
 * const refused: ControlReadOnlyError = controlReadOnly("game.tap");
 * refused.reason; // "read-only"
 * ```
 */
export type ControlReadOnlyError = Error & { readonly reason: "read-only" };

/**
 * Reads the dev flag at call time. Undefined means off: production is the default.
 *
 * @returns True only when `__MOKU_GAME_DEV__` is exactly `true`.
 * @example
 * ```ts
 * // The dev page set the flag in .moku/dev.ts before the engine started.
 * globalThis.__MOKU_GAME_DEV__ = true;
 * isDev(); // true
 * ```
 */
export function isDev(): boolean {
  return typeof __MOKU_GAME_DEV__ !== "undefined" && __MOKU_GAME_DEV__ === true;
}

/**
 * Reads the agent flag at call time, for a runtime check; a branch that must leave a bundle
 * writes the inline guard instead.
 *
 * @returns True only when `__MOKU_GAME_AGENT__` is exactly `true`.
 * @example
 * ```ts
 * isAgent(); // true on the page of moku-game build --debug, false on a release page
 * ```
 */
export function isAgent(): boolean {
  return typeof __MOKU_GAME_AGENT__ !== "undefined" && __MOKU_GAME_AGENT__ === true;
}

/**
 * Reads the control flag at call time, for a runtime check; a branch that must leave a bundle
 * writes the inline guard instead.
 *
 * @returns True only when `__MOKU_GAME_CONTROL__` is exactly `true`.
 * @example
 * ```ts
 * isControl(); // true on the page of moku-game build --debug, false on a --debug=read page
 * ```
 */
export function isControl(): boolean {
  return typeof __MOKU_GAME_CONTROL__ !== "undefined" && __MOKU_GAME_CONTROL__ === true;
}

/**
 * The error a control command throws when its body runs outside the builds its guard allows. It
 * carries `reason: "dev-only"`, so an editor tells a refusal by the body's guard apart from a
 * failure, as `reason: "read-only"` tells the refusal of `run` on a `--debug=read` page.
 *
 * @example
 * ```ts
 * const refused: ControlRefusedError = controlRefused();
 * refused.reason; // "dev-only"
 * ```
 */
export type ControlRefusedError = Error & { readonly reason: "dev-only" };

/**
 * Builds the error a control command throws outside a dev build. It carries `reason: "dev-only"`.
 *
 * @returns The error, ready to throw.
 * @example
 * ```ts
 * // A production build called a /control command.
 * controlRefused().message; // "[game] Control commands run in dev builds only.\n  Define __MOKU_GAME_DEV__ as true in the dev build."
 * controlRefused().reason; // "dev-only"
 * ```
 */
export function controlRefused(): ControlRefusedError {
  return Object.assign(
    new Error(
      "[game] Control commands run in dev builds only.\n  Define __MOKU_GAME_DEV__ as true in the dev build."
    ),
    { reason: "dev-only" as const }
  );
}

/**
 * Builds the error `run` throws on a `--debug=read` page for a command whose effect is `route`,
 * `cheat` or `raw`. It carries `reason: "read-only"`, so an editor tells it apart from a failure.
 *
 * @param id - The id of the refused command.
 * @returns The error, ready to throw.
 * @example
 * ```ts
 * // The editor on a --debug=read page.
 * try { await run(app, commands.tap, { key: "play" }); } catch (error) { Reflect.get(Object(error), "reason"); // "read-only" }
 * ```
 */
export function controlReadOnly(id: string): ControlReadOnlyError {
  return Object.assign(
    new Error(
      `[game] The command ${id} changes the game: this debug build runs read and cosmetic commands only.\n  Build with moku-game build --debug to run it.`
    ),
    { reason: "read-only" as const }
  );
}

/**
 * Builds the error a door source or command throws when the opt-in plugin it uses is not
 * installed.
 *
 * @param id - The id of the source or the command.
 * @param plugin - The export name of the plugin it uses.
 * @param kind - What the door descriptor is. A source by default.
 * @returns The error, ready to throw.
 * @example
 * ```ts
 * notInstalled("game.sounds", "audioPlugin").message; // "[game] The source game.sounds needs audioPlugin.\n  Add audioPlugin to createApp({ plugins })."
 * notInstalled("game.mute", "audioPlugin", "command").message; // "[game] The command game.mute needs audioPlugin.\n  Add audioPlugin to createApp({ plugins })."
 * ```
 */
export function notInstalled(
  id: string,
  plugin: string,
  kind: "source" | "command" = "source"
): Error {
  return new Error(
    `[game] The ${kind} ${id} needs ${plugin}.\n  Add ${plugin} to createApp({ plugins }).`
  );
}
