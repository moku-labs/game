/**
 * @file The public types of the game shell: `@moku-labs/game/app` (the game as one data object and
 * its two apps), `@moku-labs/game/app/page` (the page that runs it) and
 * `@moku-labs/game/app/system` (the native shell behind it). Only types: no value, no `node:`
 * module and no `@moku-labs/system` type, so a web-only game typechecks without the optional peers.
 */
import type { AnyPluginInstance } from "@moku-labs/core";
import type {
  Assets,
  Audio,
  audioPlugin,
  Clock,
  createApp,
  effectsPlugin,
  Flow,
  I18n,
  Model,
  Platform,
  platformPlugin,
  Renderer,
  screen
} from "../index";
import type { memory } from "../plugins/model/store/providers/memory";

// ─── config.ts: the page, the native app, the shell ───────────

/**
 * The name of a system capability the game shell wires. Eight are `@moku-labs/system` plugins, as
 * the system package names them; `clipboard` and `opener` carry `app.platform.copy` and
 * `app.platform.open` in the native shell, and `notify` carries `app.platform.notify`, the local
 * reminders. `"purchases"` is not one: it turns on store purchases (Google Play Billing) in the
 * native Android build, iOS later, and the page loads no module for it. The game builds the
 * provider itself with `storePurchases(table)` from the root `@moku-labs/game`.
 *
 * @example
 * ```ts
 * const wanted: SystemName[] = ["lifecycle", "back", "haptics", "keepAwake", "clipboard", "opener", "notify", "purchases"];
 * ```
 */
export type SystemName =
  | "lifecycle"
  | "back"
  | "haptics"
  | "keepAwake"
  | "store"
  | "clipboard"
  | "opener"
  | "notify"
  | "purchases";

/**
 * Where the player's save lives: in memory for this page only, in `localStorage`, or in the
 * system store (idb on the web, the Tauri store in the native shell).
 *
 * @example
 * ```ts
 * const save: SaveKind = "local"; // progress survives a reload of the page
 * ```
 */
export type SaveKind = "memory" | "local" | "store";

/**
 * One `Info.plist` value of `native.ios.infoPlist`: a string, a boolean, an array or a dictionary,
 * nested as deep as the key needs. A number, `null` or `undefined` is refused when the config is read.
 *
 * @example
 * ```ts
 * // config.ts of a game that talks to the Mac on the local network.
 * const transport: PlistValue = { NSAllowsLocalNetworking: true }; // <dict><key>NSAllowsLocalNetworking</key><true/></dict>
 * ```
 */
export type PlistValue =
  | string
  | boolean
  | readonly PlistValue[]
  | { readonly [key: string]: PlistValue };

/**
 * What `config.ts` of a game holds: plain data, no call. The page, the native build and the shell
 * read it; the game logic never does.
 *
 * @example
 * ```ts
 * // config.ts of a game
 * import type { GameConfig } from "@moku-labs/game/app";
 * export default {
 *   page: { title: "Лесной городок", lang: "ru", background: "#10161d", orientation: "portrait", icons: { favicon: "assets/icon.png" }, boot: { image: "assets/boot.png" } },
 *   native: {
 *     name: "Лесной городок",
 *     identifier: "com.mokulabs.timber",
 *     icon: "assets/icon.png",
 *     signing: {
 *       android: { keystorePath: "~/keys/upload.jks", keystorePasswordEnv: "TIMBER_KEYSTORE_PASSWORD", keyAlias: "upload" },
 *       apple: { teamId: "ABCDE12345" }
 *     },
 *     ios: { infoPlist: { ITSAppUsesNonExemptEncryption: false }, privacyManifest: "ios/PrivacyInfo.xcprivacy" },
 *     dev: { identifier: "com.mokulabs.timber.dev", icon: "assets/icon-dev.png" } // name: "Лесной городок DEV"
 *   },
 *   system: ["lifecycle", "back", "haptics", "keepAwake"],
 *   save: "memory",
 *   assets: { layers: { shared: "ui" } }
 * } satisfies GameConfig;
 * ```
 */
export type GameConfig = {
  /** The HTML page the game runs in. */
  page: {
    /** The page title. Required, never empty. */
    title: string;
    /** The `lang` of the page. Default `"en"`. */
    lang?: string;
    /** CSS colour of the page behind the canvas, also the native window. Default `"#000000"`. */
    background?: string;
    /** The orientation the native build locks. Default `"portrait"`. */
    orientation?: "portrait" | "landscape" | "any";
    /** Icon files, relative to the game folder. None by default. */
    icons?: { favicon?: string; appleTouch?: string };
    /** Raw tags written into `<head>`, verbatim, in order. None by default. */
    head?: readonly string[];
    /**
     * The boot picture: an `<img>` centred over the canvas from the first paint, faded out after
     * the first scene drew, then removed. Absent by default: the page shows only `background`
     * until the first scene. `image` is a file relative to the game folder, never absolute, never
     * `..`; `width` is its CSS width, default `"40vmin"`; `fadeMs` the fade, default `300`, `0`
     * removes the picture in that frame.
     *
     * With `frame` and `rect` the picture stands where the game draws it instead: `frame` is the
     * canvas the place is given in, laid over the game frame like CSS `cover`, and `rect` is where
     * the picture lies on that canvas. The game frame is the one the renderer fits into the window
     * with `aspect` and `orientation`. A native build with a placement shows the same picture at the
     * same place before the page exists (the launch still: on Android 11 and later with no system
     * splash, not yet on iOS) and drops it on the first scene frame.
     *
     * @example
     * ```ts
     * // config.ts of A Memory Missing: the logo from the icon tap to the splash scene's first frame.
     * export default {
     *   page: { title: "A Memory Missing", background: "#F4E6CA", boot: { image: "assets/boot.png", width: "52vmin" } }
     * } satisfies GameConfig; // the logo fades over 300 ms, the default
     * ```
     * @example
     * ```ts
     * // config.ts of A Memory Missing: the studio still at the title ring's place from the first paint;
     * // a native build shows it before the page exists and drops it on the first scene frame.
     * page: { title: "A Memory Missing", background: "#F4E6CA", boot: {
     *   image: "assets/splash/studio.webp",
     *   frame: { width: 1024, height: 1536 }, rect: { x: 215, y: 402, width: 600, height: 640 },
     *   aspect: { min: 0.4, max: 2.6 }, fadeMs: 0
     * } }
     * // on a 384 × 832 window the picture stands at left 31.125, top 217.75, 325 × 346.667 CSS px
     * ```
     */
    boot?: {
      /** The picture file, relative to the game folder. With `frame`, a `.png` or `.webp`: the native launch still takes only those. */
      image: string;
      /** The CSS width of a centred picture. Default `"40vmin"`. Not read when `frame` is set. */
      width?: string;
      /** The fade-out after the first scene drew, ms. Default `300`; `0` removes the picture in that frame. */
      fadeMs?: number;
      /**
       * The canvas the place is given in, in its own pixels, such as the size of the splash art the
       * game draws over its frame. It covers the game frame, centred (CSS `cover`). Set together
       * with `rect`. Unset: the picture is centred by `width`.
       */
      frame?: { width: number; height: number };
      /** Where the picture lies on `frame`, in its pixels, inside it. Set together with `frame`. */
      rect?: { x: number; y: number; width: number; height: number };
      /**
       * The long side / short side range the game frame is fitted with. Default `{ min: 4 / 3, max: 21 / 9 }`,
       * the renderer's own: a game that sets `renderer.aspect` in `index.ts` repeats it here. Only with
       * `frame`. The page reads the window as `100vw` × `100vh`: the box the renderer measures in a
       * native WebView and a desktop window; in a mobile browser tab with a collapsing toolbar
       * `100vh` can be taller than that box, and the picture stands a little off.
       */
      aspect?: { min: number; max: number };
      /**
       * The orientation the game is designed for, `orientation` of `defineGameApp`, repeated here
       * the way `aspect` is. Default: `page.orientation` when it is `"portrait"` or `"landscape"`,
       * else `"portrait"`, so a landscape game with `page.orientation: "any"` must set it. Only
       * with `frame`.
       */
      orientation?: "portrait" | "landscape";
    };
  };
  /** The native app. Left out, the game has no native build. */
  native?: {
    /** The app name under the icon. */
    name: string;
    /** The bundle identifier, reverse DNS. */
    identifier: string;
    /** A 1024 px PNG, relative to the game folder. A placeholder by default. */
    icon?: string;
    /** The native targets a build makes. The target of the command by default. */
    targets?: readonly ("ios" | "android" | "macos")[];
    /** How a store build signs. Names and identifiers only, never a secret. None by default. */
    signing?: {
      /** The upload key of a release build on Android. `--store` refuses Android without it. */
      android?: {
        /** The keystore file: absolute, `~/...`, or relative to the game folder. */
        keystorePath: string;
        /** The name of the env var with the keystore password, never the password. */
        keystorePasswordEnv: string;
        /** The name of the env var with the key password. The keystore's one by default. */
        keyPasswordEnv?: string;
        /** The alias of the key in the keystore. */
        keyAlias: string;
      };
      /**
       * The Apple team, and the App Store Connect team key an iOS build signs with from the
       * command line, where `xcodebuild` sees no Xcode account. The key is named by its two ids and
       * the path of its `.p8` file, all three or none, never the key itself. Without them a build
       * reads `APPLE_API_KEY`, `APPLE_API_ISSUER` and `APPLE_API_KEY_PATH` from the env as Tauri
       * does. `--store` refuses iOS without the block, `--upload` without a key.
       *
       * @example
       * ```ts
       * // config.ts of A Memory Missing: `tauri ios build` signs with the team key, and
       * // `moku-game native build ios --store --build-number 12 --upload` sends the .ipa to TestFlight.
       * signing: {
       *   apple: { teamId: "ABCDE12345", apiKeyId: "ABC123DEF4", apiIssuer: "69a6de7e-1234-47e3-e053-5b8c7c11a4d1", apiKeyPath: "~/keys/AuthKey_ABC123DEF4.p8" }
       * } // on a Mac with the home /Users/anya, tauri runs with APPLE_API_KEY "ABC123DEF4" and APPLE_API_KEY_PATH "/Users/anya/keys/AuthKey_ABC123DEF4.p8"
       * ```
       */
      apple?: {
        /** The Apple Developer team id. */
        teamId: string;
        /** The key id of the App Store Connect key, such as `"ABC123DEF4"`. With the two others. */
        apiKeyId?: string;
        /** The issuer id of the team in App Store Connect, a UUID. With the two others. */
        apiIssuer?: string;
        /**
         * The `.p8` file of the key: absolute, `~/...` from the home folder, or relative to the game
         * folder. Keep it outside the repo. With the two others.
         */
        apiKeyPath?: string;
      };
    };
    /** What an iOS app adds to its bundle. None by default. */
    ios?: {
      /** The lowest iOS the app runs on, `x.y` or `x.y.z`. Default `"26.0"`. */
      minimumVersion?: string;
      /** Keys merged into `Info.plist`. `page.orientation` wins a key it shares. */
      infoPlist?: Readonly<Record<string, PlistValue>>;
      /** The privacy manifest, relative to the game folder. The bundle holds it as `PrivacyInfo.xcprivacy`. */
      privacyManifest?: string;
      /** A 1024 px PNG for iOS, relative to the game folder. `native.icon` by default. */
      icon?: string;
    };
    /**
     * What an Android app takes of its own. None by default.
     *
     * @example
     * ```ts
     * // config.ts of A Memory Missing: a redrawn Android icon, the full-bleed one on iOS.
     * native: { name: "A Memory Missing", identifier: "com.mokulabs.memory", ios: { icon: "assets/icon-ios.png" }, android: { icon: "assets/icon-android.png" } }
     * // `moku-game native build android` hands native app.icon "assets/icon-android.png"
     * ```
     */
    android?: {
      /** A 1024 px PNG for Android, relative to the game folder. `native.icon` by default. */
      icon?: string;
      /**
       * The status-bar icon of a local reminder: a white-on-transparent PNG, relative to the game
       * folder. Read only on an Android build whose `system` names `"notify"`. Without it Android
       * draws the app icon as a solid shape: a plain build warns, a `--store` build refuses.
       */
      notificationIcon?: string;
    };
    /**
     * The test app of `--store --dev`: signed as the store app, with the overlay and no link to the
     * editor, beside the players' app on a phone. Left out, `--dev` is refused.
     */
    dev?: {
      /** Its bundle identifier, ending in `.dev`, never `identifier` itself. Required in the block. */
      identifier: string;
      /** The app name under the icon. `"<name> DEV"` by default. */
      name?: string;
      /**
       * Its own 1024 px PNG, relative to the game folder. A test app takes `dev.<platform>.icon`, then
       * this, then `native.<platform>.icon`, then `native.icon`.
       */
      icon?: string;
      /** Its own iOS icon, a 1024 px PNG. Beats `dev.icon` on iOS. */
      ios?: { icon?: string };
      /** Its own Android icon, a 1024 px PNG. Beats `dev.icon` on Android. */
      android?: { icon?: string };
    };
  };
  /** The system plugins the shell wires. Default `[]`, a web page with no shell. */
  system?: readonly SystemName[];
  /** Where the save lives. Default `"memory"`. */
  save?: SaveKind;
  /** The asset build. Default: no layers. */
  assets?: {
    /** Asset layers by name: `{ shared: "ui" }` packs the shared layer from `features/ui`. */
    layers?: Readonly<Record<string, string>>;
    /**
     * How many canvas px a unit the pack is made for. With it, a bundle's `drawn` sizes shrink
     * the larger pictures at `moku-game pack` and `build`. Left out, nothing shrinks. A finite
     * number above 0.
     *
     * @example
     * ```ts
     * // The A26 phone draws 1.90 px a unit; 3 covers the large phones with a margin.
     * const assets: NonNullable<GameConfig["assets"]> = { density: 3 };
     * ```
     */
    density?: number;
  };
  /** The debug page. Read only on a page with the agent. Default: `{ overlay: "closed" }`. */
  debug?: {
    /**
     * How the editor's overlay shows when a debug page starts: `"closed"` (default), the `"pill"`, or `"open"` (the
     * card). Only a page with the agent reads it.
     */
    overlay?: OverlayStart;
  };
};

/**
 * `page.boot` of `config.ts` with every default filled, as `resolveConfig` returns it.
 *
 * @example
 * ```ts
 * resolveConfig({ page: { title: "T", boot: { image: "assets/boot.png" } } }).page.boot; // { image: "assets/boot.png", width: "40vmin", fadeMs: 300 }
 * const boot = { image: "assets/boot.webp", frame: { width: 1024, height: 1536 }, rect: { x: 215, y: 402, width: 600, height: 640 } };
 * resolveConfig({ page: { title: "T", orientation: "any", boot } }).page.boot?.place; // { frame: { width: 1024, height: 1536 }, rect: { x: 215, y: 402, width: 600, height: 640 }, aspect: { min: 4 / 3, max: 21 / 9 }, orientation: "portrait" }
 * ```
 */
export type ResolvedPageBoot = {
  /** The picture file, relative to the game folder. */
  image: string;
  /** The CSS width of the picture. Not read when `place` is set. */
  width: string;
  /** The fade-out after the first scene drew, ms. */
  fadeMs: number;
  /**
   * Where the picture stands on the game frame: present only when the config names `frame`. The
   * page writes its CSS from it, and a native build its launch still.
   */
  place?: {
    /** The canvas the place is given in, laid over the game frame like CSS `cover`. */
    frame: { width: number; height: number };
    /** Where the picture lies on `frame`. */
    rect: { x: number; y: number; width: number; height: number };
    /** The long side / short side range the game frame is fitted with. */
    aspect: { min: number; max: number };
    /** The orientation the game is designed for. */
    orientation: "portrait" | "landscape";
  };
};

/**
 * How the editor's overlay shows when a debug page starts, `config.ts` `debug.overlay`.
 *
 * @example
 * ```ts
 * // QA builds of the game start with the small pill shown.
 * const start: OverlayStart = "pill";
 * ```
 */
export type OverlayStart = "closed" | "pill" | "open";

/**
 * `GameConfig` with every default filled, as `resolveConfig` returns it. The page, the CLI and the
 * shell read this one, never the raw config. `page.boot` is the one key left out when the game
 * names no boot picture.
 *
 * @example
 * ```ts
 * const settings: ResolvedGameConfig = {
 *   page: { title: "mini-game", lang: "en", background: "#000000", orientation: "portrait", icons: {}, head: [] },
 *   native: undefined, system: [], save: "memory", assets: { layers: {} }, debug: { overlay: "closed" }
 * };
 * settings.page.boot; // undefined: no boot picture, the page as before
 * ```
 */
export type ResolvedGameConfig = {
  /** The page, every field set; `boot` only when the game names a boot picture. */
  page: Required<Omit<GameConfig["page"], "boot">> & { boot?: ResolvedPageBoot };
  /** The native app, or `undefined` for a game with no native build. */
  native: GameConfig["native"];
  /** The system plugins the shell wires. */
  system: readonly SystemName[];
  /** Where the save lives. */
  save: SaveKind;
  /** The asset build: the layers, and the density when the config sets one. */
  assets: { layers: Readonly<Record<string, string>>; density?: number };
  /** The debug page: how the overlay shows at its start. */
  debug: { overlay: OverlayStart };
};

// ─── index.ts: the game as one data object ────────────────────

/**
 * The engine part of a screen app, in dependency order: the screen set, `audio`, `effects`,
 * `platform`. The game's features and plugins come after it.
 */
type ScreenSet = readonly [
  ...typeof screen,
  typeof audioPlugin,
  typeof effectsPlugin,
  typeof platformPlugin
];

/**
 * The screen app of a game whose own plugins are `Plugins`, as `createApp` types it.
 *
 * @example
 * ```ts
 * type App = ScreenAppOf<readonly [typeof scorePlugin]>; // app.ui, app.platform, app.score
 * ```
 */
export type ScreenAppOf<Plugins extends readonly AnyPluginInstance[]> = ReturnType<
  typeof createApp<[...ScreenSet, ...Plugins]>
>;

/**
 * The headless app of a game whose headless plugins are `Plugins`, as `createApp` types it.
 *
 * @example
 * ```ts
 * type App = HeadlessAppOf<readonly []>; // app.time, .lifecycle, .model, .clock, .flow, .log, .env
 * ```
 */
export type HeadlessAppOf<Plugins extends readonly AnyPluginInstance[]> = ReturnType<
  typeof createApp<[...Plugins]>
>;

/** Every `pluginConfigs` key of the screen app of a game, as `createApp` accepts them. */
type AllConfigs<Plugins extends readonly AnyPluginInstance[]> = NonNullable<
  NonNullable<Parameters<typeof createApp<[...ScreenSet, ...Plugins]>>[0]>["pluginConfigs"]
>;

/** The plugin configs the shell writes as a whole, or in part: they leave the game's type. */
type SeamOwned = "model" | "clock" | "platform" | "flow" | "renderer" | "assets" | "audio";

/**
 * The `pluginConfigs` a game writes in `defineGameApp`: every plugin of its screen app, without
 * the keys the shell writes from the seams. `clock` is gone; `platform` keeps `haptics` and
 * `languages` only; `model` keeps `schemaVersion` and `migrations`; `flow` loses `mainFlow` and
 * `safeNode`; `renderer` loses `mount`; `assets` loses `manifest` and `io`; `audio` loses
 * `context`. A seam-owned key is a compile error, never a value the shallow merge would drop.
 *
 * @example
 * ```ts
 * defineGameApp({ flow: mainFlow, player, session, pluginConfigs: { ui: { tapTargetPt: 48 } } }); // passes
 * defineGameApp({ flow: mainFlow, player, session, pluginConfigs: { clock: {} } }); // compile error: the shell owns clock
 * ```
 */
export type GamePluginConfigs<Plugins extends readonly AnyPluginInstance[] = readonly []> = Omit<
  AllConfigs<Plugins>,
  SeamOwned
> & {
  /** The save schema of the game. The shell writes the provider, the seed and the starting state. */
  model?: Pick<Partial<Model.Config>, "schemaVersion" | "migrations">;
  /** The runner limits. The shell writes `mainFlow` and `safeNode` from the definition. */
  flow?: Omit<Partial<Flow.Config>, "mainFlow" | "safeNode">;
  /** The canvas. The shell writes `mount`; a seam's `loadPixi` and `preference` win. */
  renderer?: Omit<Partial<Renderer.Config>, "mount">;
  /** The texture budget and the CDN prefix. The shell writes `manifest` and `io`. */
  assets?: Omit<Partial<Assets.Config>, "manifest" | "io">;
  /** Buses, volumes, music. The shell writes `context`; a seam's `journal` wins. */
  audio?: Omit<Partial<Audio.Config>, "context">;
  /**
   * The player switch for haptics, and a language list for `app.platform.languages()` instead of
   * the phone's. The shell writes `provider` and `keepAwake` from the seams.
   */
  platform?: Pick<Partial<Platform.Config>, "haptics" | "languages">;
};

/**
 * What `defineGameApp` takes: the whole game as one data object. Nothing here is a seam: the
 * clock, the save provider, the manifest and the platform come from `headless()` and `screen()`.
 *
 * @example
 * ```ts
 * // tests/fixtures/mini-game/index.ts
 * const definition: GameDefinition = {
 *   flow: mainFlow, safeNode: "home", player: { count: 0 }, session: { opened: 0 },
 *   features: [homeFeature, infoFeature], headless: { features: [infoFeature] }
 * };
 * ```
 */
export type GameDefinition<
  Plugins extends readonly AnyPluginInstance[] = readonly [],
  HeadlessPlugins extends readonly AnyPluginInstance[] = readonly [],
  Player extends Model.Json = Model.Json,
  Session extends Model.Json = Model.Json,
  Strings extends I18n.StringTable = I18n.StringTable
> = {
  /** The main flow. */
  flow: Flow.AnyFlow;
  /**
   * The generated `Strings` type of the game, as a type tag: `strings: type<Strings>()`. Only the
   * compiler reads it: `app.i18n.isKey(value)` of the game's app then narrows to a key of the table.
   * Left out, `isKey` narrows to `string`.
   */
  strings?: Flow.TypeTag<Strings>;
  /** The checkpoint entered after a failed retry. Default: the start of the main flow. */
  safeNode?: string;
  /**
   * The player a new save starts from. A function is called with the new player's id each time a
   * new player is made: the first launch and `save.reset()`; a stored save never calls it.
   */
  player: Player | ((id: string) => Player);
  /** The session at every start. */
  session: Session;
  /** The orientation the layout is designed for. Default `"portrait"`. Not `page.orientation` of `config.ts`, which locks the native build. */
  orientation?: Renderer.Orientation;
  /** The short side of the design frame, in reference units. Default 1080. */
  referenceSide?: number;
  /** The long side the layout needs, in reference units. Default 1920. */
  referenceLong?: number;
  /**
   * The rng seed of a new save, pinned everywhere. Left out: 42 headless and in tests; the real
   * page draws a seed and an id from `crypto` for each new player.
   */
  seed?: number;
  /** The shared layer: composed first among the features. */
  shared?: Flow.FeaturePlugin;
  /**
   * The features of the screen app, in order, after `shared`. The headless app composes their
   * logic too, unless `headless.features` names its own list. A feature that declares sub-features
   * (`defineFeature(name, { features })`) brings them: list the parent only; the shell composes the
   * tree depth first, a parent before its children.
   */
  features?: readonly Flow.FeaturePlugin[];
  /** The game's own plugins, after the features. Their APIs land on `screen().app`. */
  plugins?: Plugins;
  /**
   * What the headless app composes: the logic of these features and these plugins, nothing else.
   * `headless.features` left out is the definition's `features`; `headless: { features: [] }`
   * composes no feature. `shared` and `plugins` are never taken by default. A parent brings the
   * logic of its sub-features, depth first; `headless.features` may name a sub-feature alone.
   */
  headless?: { features?: readonly Flow.FeaturePlugin[]; plugins?: HeadlessPlugins };
  /** Plugin configs of the game. Seam-owned keys are not accepted. */
  pluginConfigs?: NoInfer<GamePluginConfigs<Plugins>>;
};

/**
 * The in-memory save provider a seam gets when it passes none: it records every call.
 *
 * @example
 * ```ts
 * const { app, provider } = game.headless();
 * await createHeadless(app); // flow.run() loads the save and commits a new player at once
 * provider.calls.map(call => call.method); // ["load", "commit"]
 * ```
 */
export type MemoryProvider = ReturnType<typeof memory>;

/** The app with `model.store.snapshot()` typed by the game's player and session. */
type WithGameSnapshot<App, Player, Session> = App extends {
  model: { store: { snapshot(): unknown } };
}
  ? Omit<App, "model"> & {
      model: Omit<App["model"], "store"> & {
        store: Omit<App["model"]["store"], "snapshot"> & {
          snapshot(): Model.SnapshotOf<Player, Session>;
        };
      };
    }
  : App;

/** The app with `i18n` typed by the game's strings table; an app without i18n, or the wide table, is left as it is. */
type WithGameStrings<App, Strings extends I18n.StringTable> = App extends { i18n: I18n.I18nApi }
  ? I18n.StringTable extends Strings
    ? App
    : Omit<App, "i18n"> & { i18n: I18n.I18nApi<I18n.TextKey<Strings>> }
  : App;

/**
 * The app of one game with `model.store.snapshot()` typed by the game's player and session, and
 * `i18n.isKey` by the game's strings table. Only the type: the store and the i18n API are the
 * engine's, and every other member is the app's own.
 *
 * @example
 * ```ts
 * const { app } = game.headless();
 * app.model.store.snapshot().player.count; // 0, typed number
 * // A game whose index.ts passes strings: type<Strings>(): the screen app narrows a saved key.
 * game.screen().app.i18n.isKey("ui.toast.saved"); // true once started, typed I18n.TextKey<Strings>
 * ```
 */
export type WithGameState<
  App,
  Player,
  Session,
  Strings extends I18n.StringTable = I18n.StringTable
> = WithGameStrings<WithGameSnapshot<App, Player, Session>, Strings>;

/**
 * What one call of `headless()` or `screen()` gives: the app, not started, and the clock and save
 * provider it runs on, so a test can move the time and read the save.
 *
 * @example
 * ```ts
 * const { app, clock, provider } = game.headless({ seed: 7 });
 * ```
 */
export type GameHandle<App, Source, Provider> = {
  /**
   * The app, not started.
   *
   * @example
   * ```ts
   * const { app } = game.headless();
   * await app.start(); // the caller starts it, and runs the graph
   * ```
   */
  app: App;
  /**
   * The clock source the app runs on: the fake clock at `startMoment` unless a seam passed one.
   *
   * @example
   * ```ts
   * const { clock } = game.headless();
   * clock.advance(60_000); // clock.now() is 1060000
   * ```
   */
  clock: Source;
  /**
   * The save provider the app runs on: a fresh memory provider unless a seam passed one.
   *
   * @example
   * ```ts
   * const { provider } = game.headless();
   * provider.calls; // []: flow.run() loads the save, start() does not
   * ```
   */
  provider: Provider;
};

/**
 * What a test or the page may pin on a headless app. Every field is optional; the definition and
 * the engine defaults fill the rest.
 *
 * @example
 * ```ts
 * game.headless({ seed: 7, player: { count: 3 } });
 * ```
 */
export type HeadlessSeams<Player, Session, Source, Provider> = {
  /**
   * The rng seed of a new save. Default: the definition's seed, else 42 (the real page passes
   * `"from-save"` to `screen()` and draws from `crypto`).
   *
   * @example
   * ```ts
   * game.headless({ seed: 7 }); // a new save draws from seed 7
   * ```
   */
  seed?: number;
  /**
   * The clock source. Default: `fakeClock(startMoment)`; the page passes the device clock.
   *
   * @example
   * ```ts
   * game.headless({ clock: fakeClock(5000) }).clock.now(); // 5000
   * ```
   */
  clock?: Source;
  /**
   * The save provider. Default: a fresh `memory()`.
   *
   * @example
   * ```ts
   * game.headless({ provider: memory({ state: saveOf({ count: 3 }, 42), version: 1 }) }); // a returning player
   * ```
   */
  provider?: Provider;
  /**
   * The player a new save starts from. Default: the definition's player.
   *
   * @example
   * ```ts
   * game.headless({ player: { count: 3 } }); // a new save counts 3
   * ```
   */
  player?: Player;
  /**
   * The session at start. Default: the definition's session.
   *
   * @example
   * ```ts
   * game.headless({ session: { opened: 2 } });
   * ```
   */
  session?: Session;
};

/**
 * What a test or the page may pin on a screen app: the headless seams, and the manifest, the
 * file seam, the platform and the screen-on switch, the audio and the renderer seams.
 *
 * @example
 * ```ts
 * game.screen({ manifest: "/manifest.json", renderer: { mount: "#game" } });
 * ```
 */
export type ScreenSeams<Player, Session, Source, Provider> = Omit<
  HeadlessSeams<Player, Session, Source, Provider>,
  "seed"
> & {
  /**
   * The rng seed of a new save. Default: the definition's seed, else 42. `"from-save"`: a new
   * player draws its seed and a random id from `crypto`, as the real page does; a definition that
   * pins its `seed` keeps it.
   *
   * @example
   * ```ts
   * game.screen({ seed: "from-save" }); // the page with no ?player= scenario
   * ```
   */
  seed?: number | "from-save";
  /**
   * The manifest the assets plugin reads: a URL on the page, the parsed file in a test.
   *
   * @example
   * ```ts
   * game.screen({ manifest: await readManifest() }); // tests/integration/mini-helpers.ts
   * ```
   */
  manifest?: string | Assets.Manifest;
  /**
   * The file seam of the assets plugin. Left out, the browser fetch, or headless in a test.
   *
   * @example
   * ```ts
   * game.screen({ manifest, io: folderIo().io }); // the fixture's files, read from disk
   * ```
   */
  io?: Assets.AssetsIo;
  /**
   * The platform provider. Left out, the platform plugin is inert and `back()` answers `"none"`.
   *
   * @example
   * ```ts
   * const { app } = game.screen({ platform: provider });
   * await app.start();
   * void app.flow.run();
   * app.platform.back(); // "exit" once the graph rests on Home: Home does not list "back"
   * ```
   */
  platform?: Platform.PlatformProvider;
  /**
   * Keeps the screen on while the game runs. Default `false`.
   *
   * @example
   * ```ts
   * await game.screen({ platform: provider, keepAwake: true }).app.start(); // provider.keepAwake(true)
   * ```
   */
  keepAwake?: boolean;
  /**
   * The audio seams: the context factory, and how many started sounds the journal keeps.
   *
   * @example
   * ```ts
   * game.screen({ audio: { context: () => fakeContext, journal: 200 } }); // the dev page keeps 200
   * ```
   */
  audio?: { context?: () => Audio.AudioContextLike; journal?: number };
  /**
   * The renderer seams: where the canvas goes, how Pixi loads, which backend it asks for.
   *
   * @example
   * ```ts
   * game.screen({ renderer: { mount: "#game", preference: "webgl" } }); // the page under ?renderer=webgl
   * ```
   */
  renderer?: {
    mount?: string | HTMLElement;
    loadPixi?: () => Promise<Renderer.PixiModule>;
    preference?: "webgpu" | "webgl";
  };
};

/**
 * The game, as `defineGameApp` returns it: two ways to make its app. `headless()` composes the
 * logic only, for tests; `screen()` composes the engine's screen set, the features and the game's
 * plugins, for the page and the screen tests. Neither starts the app.
 *
 * @example
 * ```ts
 * import game from "../index";
 * const { app, clock, provider } = game.headless({ seed: 7 });
 * ```
 */
export type GameApp<
  Plugins extends readonly AnyPluginInstance[] = readonly [],
  HeadlessPlugins extends readonly AnyPluginInstance[] = readonly [],
  Player extends Model.Json = Model.Json,
  Session extends Model.Json = Model.Json,
  Strings extends I18n.StringTable = I18n.StringTable
> = {
  /**
   * Makes the logic app: the core plugins, the logic of `headless.features` and the
   * `headless.plugins`. A definition without `headless.features` gives the logic of its
   * `features`. No screen plugin, no `shared`, no game plugin unless listed. Each call gives a
   * fresh app, clock and provider.
   *
   * @param seams - What the test pins: seed, clock, provider, player, session.
   * @returns The app, not started, and its clock and provider.
   * @example
   * ```ts
   * const { app, clock } = game.headless({ seed: 7 });
   * clock.now(); // 1000000, the fake clock at startMoment
   * const run = await createHeadless(app);
   * run.state().path; // "home"
   * ```
   */
  headless<
    Source extends Clock.ClockSource = Clock.FakeClock,
    Provider extends Model.PlayerStateProvider = MemoryProvider
  >(
    seams?: HeadlessSeams<Player, Session, Source, Provider>
  ): GameHandle<
    WithGameState<HeadlessAppOf<HeadlessPlugins>, Player, Session, Strings>,
    Source,
    Provider
  >;

  /**
   * Makes the screen app: the screen set, `audio`, `effects`, `platform`, then `shared`, the
   * features and the game's plugins, in that order. Without a mount the renderer is inert, so the
   * same app runs in a test. Each call gives a fresh app, clock and provider.
   *
   * @param seams - What the test or the page pins, the headless seams and the screen seams.
   * @returns The app, not started, and its clock and provider.
   * @example
   * ```ts
   * const { app } = game.screen({ manifest: await readManifest(), io: folderIo().io });
   * await app.start();
   * void app.flow.run(); // the page runs the graph; the mini game starts on its Home checkpoint
   * app.flow.state().path; // "home" once the runner rests
   * ```
   */
  screen<
    Source extends Clock.ClockSource = Clock.FakeClock,
    Provider extends Model.PlayerStateProvider = MemoryProvider
  >(
    seams?: ScreenSeams<Player, Session, Source, Provider>
  ): GameHandle<WithGameState<ScreenAppOf<Plugins>, Player, Session, Strings>, Source, Provider>;
};

// ─── /app/page: the page that runs a game ─────────────────────

/**
 * Any game, whatever its plugins and state: what the page takes.
 *
 * @example
 * ```ts
 * const page: AnyGameApp = game; // the default export of a game's index.ts
 * ```
 */
export type AnyGameApp = GameApp<
  readonly AnyPluginInstance[],
  readonly AnyPluginInstance[],
  Model.Json,
  Model.Json
>;

/**
 * The screen app of a game, as `game.screen().app` types it.
 *
 * @example
 * ```ts
 * type MiniApp = ScreenAppOfGame<typeof game>; // has app.flow, app.ui, app.platform
 * ```
 */
export type ScreenAppOfGame<Game extends AnyGameApp> = ReturnType<Game["screen"]>["app"];

/**
 * One prepared save of the dev page, picked with `?player=<name>`: the default export of
 * `tests/scenarios/<name>.ts`. It gets the device time, so a timer can be due already.
 *
 * @example
 * ```ts
 * // tests/scenarios/full.ts of a game: `?player=full` opens on a full board, a refill due in 60 s.
 * const full: Scenario<Player> = now => ({ player: { ...startingPlayer, board: fullBoard, refillAt: now + 60_000 } });
 * export default full;
 * ```
 */
export type Scenario<Player = Model.Json, Session = Model.Json> = (now: number) => {
  player: Player;
  session?: Session;
};

/**
 * A dev agent the page starts after the app: the default export of an agent module the CLI names,
 * the editor's among them. It gets the running app, the page title and the game's `.dev` modules.
 *
 * @example
 * ```ts
 * // .moku/main.ts, written by moku-game dev: the editor's agent module's default export.
 * await startPage(game, config, { agents: [agent0] }); // agent0({ app, name: "mini-game", modules: [] })
 * ```
 */
export type PageAgent<App = ScreenAppOfGame<AnyGameApp>> = (page: {
  app: App;
  name: string;
  modules: readonly object[];
}) => void | Promise<void>;

/**
 * Builds the system shell from the resolved config: what `systemShellOf` of
 * `@moku-labs/game/app/system` returns over the loaders of the page. The page reaches the shell
 * only through this.
 *
 * @example
 * ```ts
 * const factory: SystemShellFactory = systemShellOf({ system: () => import("@moku-labs/system"), back: () => import("@moku-labs/system/back") });
 * await startPage(game, config, { system: factory }); // the page builds the shell of config.system: ["back"]
 * ```
 */
export type SystemShellFactory = (
  config: ResolvedGameConfig,
  report: (problem: string) => void
) => Promise<SystemShell>;

/**
 * What the generated `.moku/main.ts` hands the page besides the game and its config.
 *
 * @example
 * ```ts
 * const system = systemShellOf({ system: () => import("@moku-labs/system"), haptics: () => import("@moku-labs/system/haptics") });
 * const options: PageOptions = { scenarios: { ready }, system, agents: [agent0], devModules: [devModule0] };
 * ```
 */
export type PageOptions = {
  /** Prepared saves by name, for `?player=`. Dev only; the builds pass none. */
  scenarios?: Readonly<Record<string, Scenario>>;
  /** The system shell factory, when `config.ts` names a system plugin or the store save. */
  system?: SystemShellFactory;
  /** Agents started after the app: on the dev page and on a debug page. */
  agents?: readonly PageAgent[];
  /** The game's `.dev` modules, handed to the agents: dev and debug pages. */
  devModules?: readonly object[];
};

/**
 * What `startPage` resolves to: the running screen app, and the system app for
 * `globalThis.system` (`undefined` without a shell).
 *
 * @example
 * ```ts
 * const { app } = await startPage(game, config);
 * app.flow.state().path; // "home" once the runner rests
 * ```
 */
export type StartedPage<Game extends AnyGameApp> = {
  /** The screen app, started. */
  app: ScreenAppOfGame<Game>;
  /** The `@moku-labs/system` app, or `undefined` without a shell. Typed `unknown`: see `SystemShell.handle`. */
  system: unknown;
};

// ─── /app/system: the native shell ────────────────────────────

/**
 * The modules of `@moku-labs/system` the page loads, one loader per name of `config.ts`: the
 * package itself always, and the entry of each plugin the game names, the store for a store save.
 * The generated `main.ts` writes only the loaders of the names, so the page bundles only those
 * plugins and never meets the native package of another. Typed `unknown`: a system type here would
 * land in the `.d.mts` of every game and break the typecheck of a web-only one.
 *
 * @example
 * ```ts
 * // A page of its own for a game whose config.ts names haptics, with a memory save.
 * const modules: SystemModules = {
 *   system: () => import("@moku-labs/system"),
 *   haptics: () => import("@moku-labs/system/haptics")
 * };
 * await startPage(game, config, { system: systemShellOf(modules) }); // the bundle holds no store plugin
 * ```
 */
export type SystemModules = {
  /** `@moku-labs/system` itself, for its `createApp`. Always there. */
  system: () => Promise<{ createApp: unknown }>;
  /** `@moku-labs/system/lifecycle`, when the game names `lifecycle`. */
  lifecycle?: () => Promise<{ lifecyclePlugin: unknown }>;
  /** `@moku-labs/system/back`, when the game names `back`. */
  back?: () => Promise<{ backPlugin: unknown }>;
  /** `@moku-labs/system/haptics`, when the game names `haptics`. */
  haptics?: () => Promise<{ hapticsPlugin: unknown }>;
  /** `@moku-labs/system/keep-awake`, when the game names `keepAwake`. */
  keepAwake?: () => Promise<{ keepAwakePlugin: unknown }>;
  /** `@moku-labs/system/clipboard`, when the game names `clipboard`. */
  clipboard?: () => Promise<{ clipboardPlugin: unknown }>;
  /** `@moku-labs/system/opener`, when the game names `opener`. */
  opener?: () => Promise<{ openerPlugin: unknown }>;
  /** `@moku-labs/system/notify`, when the game names `notify`. */
  notify?: () => Promise<{ notifyPlugin: unknown }>;
  /** `@moku-labs/system/store`, when the game names `store` or its save is `"store"`. */
  store?: () => Promise<{ storePlugin: unknown }>;
};

/**
 * The system shell: the `@moku-labs/system` app the config names, and what the engine takes from
 * it. The factory of `systemShellOf` builds it; the page starts it before the game and stops it
 * after.
 *
 * @example
 * ```ts
 * const build = systemShellOf({ system: () => import("@moku-labs/system"), store: () => import("@moku-labs/system/store") });
 * const shell = await build(resolveConfig({ page: { title: "T" }, save: "store" }), problem => problems.push(problem));
 * game.screen({ platform: shell.platform, provider: shell.save });
 * ```
 */
export type SystemShell = {
  /**
   * The `@moku-labs/system` app, for `globalThis.system`. Typed `unknown`: a system type here
   * would land in the `.d.mts` of every game and break the typecheck of a web-only one.
   *
   * @example
   * ```ts
   * Reflect.set(globalThis, "system", shell.handle); // e2e: system.haptics.selection()
   * ```
   */
  handle: unknown;
  /**
   * The engine's platform provider over the system app. A capability the config does not name is
   * inert.
   *
   * @example
   * ```ts
   * shell.platform.haptic("success"); // the shell plays system.haptics.notify("success")
   * ```
   */
  platform: Platform.PlatformProvider;
  /**
   * The save provider over the system store, set when `config.save` is `"store"`.
   *
   * @example
   * ```ts
   * game.screen({ provider: shell.save }); // the save survives a restart of the native app
   * ```
   */
  save: Model.PlayerStateProvider | undefined;
  /**
   * Starts the system app. The page starts it before the game, so keep-awake finds it running.
   *
   * @returns Resolves when the system app runs.
   * @example
   * ```ts
   * await shell.start();
   * await app.start();
   * ```
   */
  start(): Promise<void>;
  /**
   * Stops the system app.
   *
   * @returns Resolves when the system app stopped.
   * @example
   * ```ts
   * await app.stop();
   * await shell.stop();
   * ```
   */
  stop(): Promise<void>;
};
