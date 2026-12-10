/**
 * @file platform plugin — shared types: the provider seam a game fills, what one Back press ends
 * in, the config, the state and the public API.
 */
import type { Log } from "@moku-labs/common/browser";
import type { PluginCtx } from "@moku-labs/core";
import type { Require } from "../../config";
import type { HapticKind } from "../anim/timeline/types";
import type { Events as LifecycleEvents } from "../lifecycle/types";
import type { Json } from "../model/types";

export type { HapticKind } from "../anim/timeline/types";

/**
 * The seam a game fills, usually from `@moku-labs/system` in its own bridge. The engine never
 * imports a native package: the provider is built in the application layer. Every `on*` returns
 * its remover, which the plugin calls on stop.
 *
 * @example
 * ```ts
 * // A headless test drives the plugin with a fake of six functions.
 * const ticks: string[] = [];
 * const provider: PlatformProvider = {
 *   onPause: () => () => undefined,
 *   onResume: () => () => undefined,
 *   onBack: () => () => undefined,
 *   haptic: kind => ticks.push(kind),
 *   keepAwake: () => undefined,
 *   exit: () => undefined
 * };
 * createApp({ plugins: [...screen, platformPlugin], pluginConfigs: { platform: { provider } } });
 * ```
 */
export type PlatformProvider = {
  /** Calls `fn` when the app goes to the background. Returns the remover. */
  onPause(fn: () => void): () => void;
  /** Calls `fn` when the app comes back to the foreground. Returns the remover. */
  onResume(fn: () => void): () => void;
  /**
   * Calls `fn` on every press of the system Back button. `fn` returns whether the engine took the
   * press; `false` lets the provider do its default, which on Android leaves the app.
   */
  onBack(fn: () => boolean): () => void;
  /** Plays one haptic tick. */
  haptic(kind: HapticKind): void;
  /** Keeps the screen on while `on` is true. */
  keepAwake(on: boolean): void;
  /** Leaves the app. */
  exit(): void;
  /**
   * Opens a URL the plugin already checked (`https:` or `mailto:`) in the system browser or mail
   * app. Optional: without it the plugin opens it with `window.open`.
   */
  open?(url: string): void;
  /**
   * Puts the text on the clipboard; `true` once it is there. Optional: without it the plugin
   * writes through `navigator.clipboard`.
   */
  copy?(text: string): Promise<boolean>;
};

/**
 * What took one Back press: the Escape button of the top popup, the intent `back` of the resting
 * node (`"intent"` also when a guide owns the screen and takes the press itself), the provider
 * leaving the app, or nothing at all because the app has no provider.
 *
 * @example
 * ```ts
 * // Home rests and does not list "back": the provider leaves the app.
 * const result: BackResult = app.platform.back(); // "exit"
 * ```
 */
export type BackResult = "popup" | "intent" | "exit" | "none";

/**
 * Reads the player's haptics choice out of the committed player state: `false` plays no tick, any
 * other answer plays it. Called on every tick, so a commit that flips the switch takes effect on
 * the next one.
 *
 * @example
 * ```ts
 * const haptics: Haptics = player => (player as { settings: { vibration: boolean } }).settings.vibration;
 * ```
 */
export type Haptics = (player: Json) => boolean;

/**
 * `Haptics`, written against the player type of one game: `defineGame` hands it as `haptics`, so
 * the callback reads the game's player with no cast. The same function at run time.
 *
 * @example
 * ```ts
 * // index.ts of a game: `haptics` comes from the kit, so `player` is the game's Player.
 * pluginConfigs: { platform: { haptics: haptics(player => player.settings.vibration) } }
 * ```
 */
export type HapticsFor<Player> = (read: (player: Player) => boolean) => Haptics;

/**
 * What a game sets on `pluginConfigs.platform`: the provider seam its application layer fills
 * from the native shell, whether the screen stays on while the game runs, the player's haptics
 * switch, and a language list that stands in for the phone's.
 *
 * @example
 * ```ts
 * // app.ts of a game in the native shell; `provider` is the game's own bridge to the shell.
 * const config: Platform.Config = { provider, keepAwake: true, haptics: undefined, languages: undefined };
 * config.keepAwake; // true
 * ```
 */
export type Config = {
  /** The provider. `undefined`, the default: no pause, Back, haptics or keep-awake, as on the web without a bridge and in headless tests. */
  provider: PlatformProvider | undefined;
  /** Keep the screen on while the game runs. Default `false`. */
  keepAwake: boolean;
  /** The player's haptics switch, read on every tick. `undefined`, the default: every tick plays. */
  haptics: Haptics | undefined;
  /**
   * BCP 47 tags `languages()` answers instead of the phone's, the most wanted first: a test or a
   * preview sets it. `undefined`, the default, and a list with no tag: the shell, else the page.
   */
  languages: readonly string[] | undefined;
};

/**
 * platform plugin state: whether keep-awake is in force, the removers of the provider subscriptions and of the
 * haptic handler that stop calls, and the flags that make each warning fire once.
 */
export type State = {
  /** Whether `provider.keepAwake(true)` is in force. */
  awake: boolean;
  /** Removers of the provider subscriptions and of the haptic handler, called on stop. */
  offs: Array<() => void>;
  /**
   * What already warned, so each warns once: unknown haptic kinds in a dev build, and
   * `"system:opener"` / `"system:clipboard"` when the native shell falls back to the page.
   */
  warned: Set<string>;
  /** Whether the `haptics` function already warned that it threw, so it warns once per app. */
  warnedHaptics: boolean;
};

/**
 * What `device()` answers: the phone's model and RAM, each `null` when no source names it.
 *
 * @example
 * ```ts
 * // A Galaxy A26 in the native shell.
 * const device: Platform.Device = app.platform.device(); // { model: "SM-A266B", ramGb: 6 }
 * ```
 */
export type Device = {
  /** The model, as the shell or the user agent names it (`"SM-A266B"`, `"iPhone15,2"`); `null` when neither does. */
  readonly model: string | null;
  /** The RAM in GB: the shell's installed size rounded up, else the browser's coarse `deviceMemory`; `null` when neither has one. */
  readonly ramGb: number | null;
};

/**
 * platform plugin API, `app.platform`: the Back chain, the exit, the two calls outside the game,
 * `open` and `copy`, the phone's language list, and its model and RAM. The rest of the plugin runs on its own: the
 * provider's pause, resume and Back press, the `haptic` effect and keep-awake need no call.
 *
 * @example
 * ```ts
 * // An e2e test plays the Android Back button on Home, which rests without "back".
 * app.platform.back(); // "exit": the provider leaves the app
 * ```
 */
export type PlatformApi = {
  /**
   * Runs the Back chain once, exactly as a press of the system Back button does. The first step
   * that takes the press wins: Escape taps the `escape` button of the top ui root (`"popup"`),
   * then the intent `back` is answered to the resting node (`"intent"`), and otherwise the
   * provider leaves the app (`"exit"`). While the graph moves between nodes the gate is closed and
   * holds the answer for the next gate (one frame, or `flow.holdMs`), so the press answers
   * `"intent"` and never leaves the app. While a `guide` narrows the open gate, the guide owns the
   * screen: Back is offered to it as the intent `back` and answers `"intent"` whatever the guide
   * allows; Escape is not pressed and the app is not left. Escape also ends the editing of a ui
   * text field, so a press while a field is edited ends the edit and answers `"popup"`. Without a
   * provider nothing is pressed and the answer is `"none"`.
   *
   * @returns What took the press.
   * @example
   * ```ts
   * // An e2e test plays the Android Back button over the settings popup, then on Home.
   * app.platform.back(); // "popup": the settings popup was open and closed like Escape
   * // ...the runner settles on Home, which does not list "back"...
   * app.platform.back(); // "exit": the provider leaves the app
   * // On a tutorial step whose guide allows only "merge":
   * app.platform.back(); // "intent": nothing happens, the step still waits
   * ```
   */
  back(): BackResult;
  /**
   * Leaves the app through the provider, as the last step of `back()` does: no Escape, no intent
   * `back`. A provider `exit` that throws is logged, never thrown. Without a provider it does
   * nothing.
   *
   * @example
   * ```ts
   * // merge-game's exit plugin answers the fx "exit" of the Leave button.
   * ctx.require(flowPlugin).fx.handle("exit", () => ctx.require(platformPlugin).exit());
   * // a press of Leave: the provider leaves the app; on the web page without a provider, nothing
   * ```
   */
  exit(): void;
  /**
   * Opens a page in the system browser or a letter in the mail app. Only `https:` and `mailto:`
   * open: any other scheme, or a string that is no URL, opens nothing and warns
   * `platform: open refuses the url` with the scheme only, never the URL. The provider's `open`
   * opens it in the native shell; without one the page opens it, `https:` in a new tab
   * (`noopener,noreferrer`), `mailto:` in the same window, which hands the letter to the mail app;
   * headless, it only logs. A failure is logged, never thrown. On the web call it from the tap's
   * intent handler, in the same frame or the next: a browser refuses a popup long after the tap.
   *
   * @param url - The `https:` or `mailto:` URL.
   * @example
   * ```ts
   * // The Privacy button of a Settings screen.
   * ctx.require(platformPlugin).open("https://kitto.studio/en/privacy/"); // the system browser opens the page
   * ctx.require(platformPlugin).open("tel:+100"); // nothing opens; warns "platform: open refuses the url" { scheme: "tel:" }
   * ```
   */
  open(url: string): void;
  /**
   * Puts the text on the clipboard: through the provider's `copy` in the native shell, else
   * through `navigator.clipboard`, else nowhere. Answers `true` only when the text reached the
   * clipboard and `false` otherwise; it never rejects. A refusal of the browser (no tap
   * activation, denied) warns `platform: copy was refused` with the error name. The text is never
   * logged. On the web call it from the tap's intent handler: WebKit refuses a copy about a second
   * after the tap.
   *
   * @param text - The text to copy.
   * @returns Whether the text reached the clipboard.
   * @example
   * ```ts
   * // The Copy ID button of a Settings screen.
   * await ctx.require(platformPlugin).copy("7f3kQ2xLm9PbR4tVw8Yz1A"); // true: the player id is on the clipboard
   * ```
   */
  copy(text: string): Promise<boolean>;
  /**
   * The phone's languages as BCP 47 tags, the most wanted first, in the source's order. The first
   * source with a tag answers: `config.languages`, else the `languages` of the native shell, else,
   * in a page, `navigator.languages`, else `navigator.language`. Headless without a config list or
   * a shell it is empty. No entry is empty or repeated: a tag listed again in another case is
   * dropped. Matching a tag to a language of the game (`ru-UA` to `ru`) is the game's rule. Each
   * call reads anew and returns a new array, so it is not for every frame. When `config.languages`
   * names no tag, `app.start()` waits at most 500 ms for a native shell of version 1 with a `ready`
   * promise whose `languages` is still `null`. Works without a provider.
   *
   * @returns The tags; empty when no source names one.
   * @example
   * ```ts
   * // A game's env.read handler, on a phone set to Russian (Ukraine), Ukrainian, then English.
   * ctx.require(platformPlugin).languages(); // ["ru-UA", "uk-UA", "en-US"]
   * ```
   */
  languages(): readonly string[];
  /**
   * The phone's model and RAM, read now and synchronously, each field from the first source with a
   * value. `model`: the `device.model` of the native shell (`__MOKU_NATIVE__` of version 1, so the
   * iOS shell counts), trimmed and with its case kept, else, in a page, the model token of an
   * Android user agent, else `null`. `ramGb`: the shell's `device.ramGb`, the installed size
   * rounded up, else the browser's `navigator.deviceMemory`, else `null`. The browser's value is
   * coarse: Chrome reports `navigator.deviceMemory` rounded to a power of two and capped (the A26
   * with 6 GB installed reads 4); Safari has none; it can be fractional. A shell that is old, or
   * has not answered yet (`device` is `null`), falls through per field. Each call reads anew and
   * returns a new frozen object, so it is not for every frame: read it once at start. Works
   * without a provider and headless, where it answers `null` for both.
   *
   * @returns The model and the RAM; `null` for a field no source has.
   * @example
   * ```ts
   * // Analytics at start, on a Galaxy A26 in the native shell (6 GB installed).
   * ctx.require(platformPlugin).device(); // { model: "SM-A266B", ramGb: 6 }
   * // The same phone in Chrome, with no shell: the user agent names it, the browser rounds the RAM down.
   * ctx.require(platformPlugin).device(); // { model: "SM-A266B", ramGb: 4 }
   * // iPhone in the shell (the shape is real, the values here are illustrative) and Safari on a Mac.
   * ctx.require(platformPlugin).device(); // { model: "iPhone15,2", ramGb: 6 }
   * ctx.require(platformPlugin).device(); // { model: null, ramGb: null }
   * ```
   */
  device(): Device;
};

/**
 * What the kernel context offers the files of the plugin.
 *
 * `platform` owns no event, so `emit` is the kernel's and never called here.
 */
export type KernelSlice = PluginCtx<Config, State> & {
  readonly global: object;
  readonly log: Log.LogApi;
  readonly require: Require;
};

/**
 * Payload of the `lifecycle:changed` hook: the pause that releases keep-awake.
 */
export type LifecycleChanged = LifecycleEvents["lifecycle:changed"];

/**
 * A method of the provider, named in the log when it throws.
 */
export type ProviderMethod = keyof PlatformProvider;
