# The game shell

A game is a folder. `index.ts` is the game as one data object. `config.ts` is the page, the native app, the system plugins and the save, as plain data. The engine bin `moku-game` serves, builds and packs the folder. A game writes no page, no server, no bridge and no `bunfig.toml`.

| Import | Runs in | Exports |
|---|---|---|
| `@moku-labs/game/app` | anywhere | `defineGameApp`, `startMoment`, the types `GameConfig`, `GameDefinition`, `GameApp`, `GameHandle`, `GamePluginConfigs`, `HeadlessSeams`, `ScreenSeams`, `MemoryProvider`, `Scenario`, `PageAgent`, `PlistValue`, `SaveKind`, `SystemName` |
| `@moku-labs/game/app/page` | the browser | `startPage`, the page the generated `.moku/main.ts` calls |
| `@moku-labs/game/app/system` | the browser, the native shell | `systemShellOf`, `fromSystem`, `storeSave`, `createSystemApp`, the types `SystemApp`, `SystemSlice`, `StoreSlice`, `SystemModules`. The one entry that names `@moku-labs/system`, in types only |
| `@moku-labs/game/cli` | Node and Bun | `runCli`, `preparePage`, `watchKeys`, the types `PreparePageOptions`, `PreparedPage`, `WatchKeysOptions`, `KeysWatcher` |
| bin `moku-game` | Bun | `dev`, `build`, `native`, `keys`, `pack`, `visual`, `help` |

`/app` imports no `node:` module, no `@moku-labs/system` and no `@moku-labs/native`. A web-only game never meets either package.

## The folder of a game

| Path | Holds |
|---|---|
| `index.ts` | `export default defineGameApp({ ... })`: the flow, the starting state, the features, the plugins and their configs |
| `config.ts` | `export default { page, native?, system?, save?, assets? } satisfies GameConfig`. Plain data, no call |
| `core/` | The kit (`defineGame`) and its types |
| `shared/` | The shared layer |
| `features/<f>/` | One feature: `flow/`, `rules/`, `views/`, `styles/`, `motion/`, `world/`, `assets/`, `strings/`, and a sub-feature folder `features/<f>/<sub>/` for each of its [sub-features](#sub-features) |
| `plugins/` | The game's own plugins |
| `generated/` | What `moku-game keys` writes, and `moku-game dev` writes again on save: `assets.ts`, `strings.ts`, `strings.<locale>.ts` and `manifest.json`, the dev manifest |
| `tests/` | The tests. `tests/scenarios/<name>.ts` are the prepared saves of `?player=<name>` |
| `.moku/` | What `moku-game` writes: the dev page, its `bunfig.toml`, the page of `visual` in `.moku/visual/`, the Tauri project. Git ignores it |
| `dist/assets/`, `dist/web/`, `dist-native/`, `dist-native-dev/` | The pack, the web build, the native apps, the test apps |

A game has no `web/`, no `native.ts`, no `platform-bridge.ts` and no `bunfig.toml`.

The scripts of the game's `package.json`:

```json
{
  "scripts": {
    "dev": "moku-game dev",
    "build": "moku-game build",
    "keys": "moku-game keys",
    "pack": "moku-game pack",
    "test:visual": "moku-game visual",
    "native:ios-sim": "moku-game native build ios --simulator"
  }
}
```

Add `.moku/` to `.gitignore`. `moku-game dev` warns until it is there: `[game] dev: add ".moku/" to .gitignore. moku-game writes its dev page there.`

## index.ts: the game

`defineGameApp(definition)` takes the whole game as one object and returns the game: `headless()` and `screen()`. It creates no app. Every type comes from the object: the plugin tuples, the player and the session. No generic at the call site.

```ts
// index.ts of the mini game in tests/fixtures/mini-game
import { defineGameApp } from "@moku-labs/game/app";
import { homeFeature } from "./features/home";
import { infoFeature } from "./features/info";
import { mainFlow } from "./flows/main";
import { startingPlayer, startingSession } from "./state";

export default defineGameApp({
  flow: mainFlow,
  safeNode: "home",
  player: startingPlayer,
  session: startingSession,
  features: [homeFeature, infoFeature],
  headless: { features: [infoFeature] }
});
```

| Key | Default | What |
|---|---|---|
| `flow` | required | The main flow |
| `safeNode` | the start of the main flow | The checkpoint entered after a failed retry |
| `player` | required | The player a new save starts from, or `id => player`: called with the new player's id at the first launch and at `save.reset()`, never for a stored save |
| `session` | required | The session at every start |
| `orientation` | `"portrait"` | The orientation the layout is designed for; not `page.orientation` of `config.ts`, which locks the native build |
| `referenceSide` | `1080` | The short side of the design frame, in reference units |
| `referenceLong` | `1920` | The long side the layout needs, in reference units |
| `seed` | `42` headless and in tests; the real page draws one | The rng seed of a new save, pinned everywhere when set |
| `shared` | none | The shared layer, composed first among the features |
| `features` | `[]` | The features of the screen app, in order, after `shared`. The top-level features only: a parent brings the sub-features it declares, and the shell composes the tree depth first, a parent before its children |
| `plugins` | `[]` | The game's own plugins, after the features. Their APIs land on `screen().app` |
| `headless` | `{}` | `{ features?, plugins? }`: what the headless app composes, nothing else. `features` left out takes the `features` of the game; `[]` means none. `shared` is not composed. Flattened like `features`; it may name a sub-feature alone |
| `pluginConfigs` | `{}` | The plugin configs of the game, without the keys the shell owns |

The shell writes some plugin configs from the seams. Those keys are not in the type of `pluginConfigs`: a seam-owned key is a compile error, never a value a shallow merge would drop.

| Plugin | The shell writes | The game keeps |
|---|---|---|
| `model` | `playerProvider`, `initialPlayer`, `initialSession`, `seed` | `schemaVersion`, `migrations` |
| `clock` | `source` | nothing |
| `flow` | `mainFlow`, `safeNode` | `retries`, `settleTimeoutMs`, `journalLimit`, `holdMs` |
| `platform` | `provider`, `keepAwake` | `haptics`, `languages` |
| `renderer` | `mount`; a seam's `loadPixi` and `preference` win | the rest |
| `assets` | `manifest`, `io` | `textureBudgetMb`, `preloadDepth`, `baseUrl` |
| `audio` | `context`; a seam's `journal` wins | the rest |

The graph is run by the page or by the test, never by the game. A game's exit plugin calls `ctx.require(platformPlugin).exit()` itself.

`defineGameApp` checks what TypeScript cannot stop, a definition from JavaScript or one that casts. `[game] defineGameApp needs flow.` A list entry that `defineFeature` did not make, at any depth of the tree: `[game] defineGameApp: features[2] is not a feature.`, `[game] defineGameApp: features[1].features[0] is not a feature.` A feature in the tree twice, listed by the game and by its parent or by two parents: `[game] defineGameApp: the feature "ep01" is listed twice: features[1].features[1] and features[2].` with `List a sub-feature only in the features of its parent.` A `shared` that declares sub-features: `[game] defineGameApp: shared declares sub-features.` with `The shared layer has none: declare them in a feature of features.`

### Sub-features

A feature can hold features of its own, each in a folder inside its folder. The episodes of a game live under one parent, and what they share is a sibling sub-feature, `<parent>-kit`:

```
features/episodes/
  index.ts           the parent's door: defineFeature("episodes", { features: [...] })
  flow/ views/ assets/ strings/
  episodes-kit/      what the episodes share: index.ts, flow/, views/, assets/
  ep01/              index.ts, assets.ts, assets/, strings/, flow/
  ep02/              index.ts, assets/, strings/, flow/
```

```ts
// features/episodes/index.ts: the parent imports every sub-feature from ./<folder> and lists it
import { defineFeature } from "@core/kit";
import { ep01Feature } from "./ep01";
import { ep02Feature } from "./ep02";
import { episodesKitFeature } from "./episodes-kit";
import { episodesFlow } from "./flow/episodes";

export const episodesFeature = defineFeature("episodes", {
  features: [episodesKitFeature, ep01Feature, ep02Feature],
  flows: [episodesFlow]
});

// features/episodes/ep01/index.ts: a sub-feature is named like its folder
export const ep01Feature = defineFeature("ep01", { flows: [ep01Flow], assets: ep01Assets });

// index.ts: the game names the parent only
export default defineGameApp({ flow: mainFlow, player, session, features: [homeFeature, episodesFeature] });
```

The shell composes `home`, `episodes`, `episodes-kit`, `ep01`, `ep02`, in that order, for `screen()` and for `headless()`. A sub-feature is an ordinary feature at run time: its flows, scenes, assets and strings register as a top-level feature's do, and `flow.features.all()` gives its entry a `parent`, `{ name: "ep01", description, parent: "episodes" }`. A parent's `onInit` throws when a sub-feature it declares is not composed: `[game] Feature "episodes" declares the sub-feature "ep01", but the app does not compose it.` with `Compose the whole tree: defineGameApp does it, a raw createApp takes flattenFeatures([...]).` A raw `createApp` passes `plugins: [...screen, ...flattenFeatures([homeFeature, episodesFeature])]`.

On disk a sub-feature is a folder inside a feature, not a kind folder, with a door `index.ts` and resources of its own: `assets/`, `assets.ts` or `strings/`. Its asset keys and its bundles start with its own name (`features/episodes/ep01/assets/ward/room.png` is `ep01.ward.room`, bundle `ep01`), and its strings go into `generated/strings.ep01.<locale>.ts`, which load with that bundle. A folder whose door the parent imports and lists but that has no resources is a code-only sub-feature: lint and the project index treat it as a unit, the scanner gives it no bundle. A feature name is used once in the game, at any depth; two folders with one name fail the scan, naming both. Lint keeps the declaration and the disk equal with [`moku-game/sub-features`](./lint.md#sub-features).

## Tests: game.headless() and game.screen()

| Method | Composes |
|---|---|
| `game.headless(seams?)` | The core plugins, `logicOnly` of `headless.features` (of `features` when left out), then `headless.plugins`. No screen plugin, no game plugin unless listed |
| `game.screen(seams?)` | The screen set, `audio`, `effects`, `platform`, then `shared`, the features and the game's plugins. Both flatten the feature tree: every feature, then its sub-features, depth first |

Both return `{ app, clock, provider }`, the app not started. Each call gives a fresh app, a fresh clock and a fresh save. The clock is `fakeClock(startMoment)` and the save a fresh `memory()` unless a seam passes one. `startMoment` is `1_000_000`.

```ts
// a test of the mini game, tests/integration/home.test.ts
import { startMoment } from "@moku-labs/game/app";
import { createHeadless } from "@moku-labs/game/testing";
import game from "../../index";

const { app, clock, provider } = game.headless();
const run = await createHeadless(app);

run.state().path; // "home"
clock.now() === startMoment; // true
provider.calls.map(call => call.method); // ["load", "commit"]: a new player
app.has("renderer"); // false
await run.stop();
```

Without a `renderer.mount` the renderer is inert, so the screen app runs in plain Bun too. A test passes the parsed manifest and a file seam:

```ts
const { app } = game.screen({ manifest, io });
await app.start();
void app.flow.run(); // the page runs the graph
app.renderer.host.kind(); // "none": no mount, no Pixi
app.platform.back(); // "none": no platform seam
```

| Seam | `headless` | `screen` | Default |
|---|---|---|---|
| `seed` | yes | yes | the definition's `seed`, else `42`. `screen` also takes `"from-save"`: a new player draws its seed and a random id from `crypto` unless the definition pins `seed`; the page passes it with no `?player=` scenario on the device clock |
| `clock` | yes | yes | `fakeClock(startMoment)`; the page passes the device clock |
| `provider` | yes | yes | a fresh `memory()` |
| `player`, `session` | yes | yes | the definition's |
| `manifest` | | yes | none. A URL on the page, the parsed file in a test |
| `io` | | yes | the browser fetch, or headless |
| `platform` | | yes | none: the platform plugin is inert, `back()` answers `"none"` |
| `keepAwake` | | yes | `false` |
| `audio` | | yes | `{ context?, journal? }` |
| `renderer` | | yes | `{ mount?, loadPixi?, preference? }` |

## config.ts: the page, native, system, save

```ts
// config.ts: plain data, no call
import type { GameConfig } from "@moku-labs/game/app";

export default {
  page: { title: "Лесной городок", lang: "ru", background: "#10161d", orientation: "portrait", icons: { favicon: "assets/icon.png" } },
  native: { name: "Лесной городок", identifier: "com.mokulabs.timber", icon: "assets/icon.png" },
  system: ["lifecycle", "back", "haptics", "keepAwake"],
  save: "memory",
  assets: { layers: { shared: "ui" } }
} satisfies GameConfig;
```

| Key | Default | What |
|---|---|---|
| `page.title` | required | The page title. Never empty |
| `page.lang` | `"en"` | The `lang` of the page |
| `page.background` | `"#000000"` | The colour behind the canvas, the `theme-color` meta and the native window. The canvas clear colour stays `pluginConfigs.renderer.background` |
| `page.orientation` | `"portrait"` | `"portrait"`, `"landscape"` or `"any"`. The native build locks it; the page writes nothing |
| `page.icons` | none | `{ favicon?, appleTouch? }`: files relative to the game, written as `<link>` tags |
| `page.head` | none | Raw tags for `<head>`, verbatim, in order |
| `page.boot` | none | `{ image, width?, fadeMs?, frame?, rect?, aspect?, orientation? }`: the boot picture, shown from the first paint until the first scene drew. `image` is a file relative to the game; `width` its CSS width, `"40vmin"`; `fadeMs` the fade, `300` (`0` removes it in that frame). The page writes `<img id="moku-boot">` before `#game`, centred, above the canvas; the build copies it beside the page like the icons. With `frame: { width, height }` and `rect: { x, y, width, height }` the picture stands where the game draws it instead: `frame` is the canvas the place is given in, laid over the game frame like CSS `cover`, `rect` the picture on it; the game frame is fitted with `aspect` (`{ min: 4 / 3, max: 21 / 9 }`, the renderer's default: a game with its own `renderer.aspect` repeats it here) and `orientation` (`page.orientation` when it is `"portrait"` or `"landscape"`, else `"portrait"`: a landscape game with `"any"` sets it). `width` is not read then, and `image` must be a `.png` or `.webp`. The CSS reads the window as `100vw` × `100vh`, the box the renderer measures in a native WebView and a desktop window; in a mobile browser tab with a collapsing toolbar `100vh` can be taller, and the picture stands a little off. A native build with a placement gets `app.launch`: the shell shows the same picture at the same place before the page exists (Android 11 and later, with no system splash icon; not yet iOS) and drops it when the page calls `globalThis.__mokuLaunch.ready()` in the first scene frame |
| `native` | none | `{ name, identifier, icon?, targets?, signing?, ios?, android?, dev? }`. `ios.icon` and `android.icon` give a platform its own icon, `native.icon` by default. `android.notificationIcon` is the status-bar icon of the local reminders, a white-on-transparent PNG, read only when `system` names `notify`. Left out, the game has no native build. See [Store builds](#store-builds) and [The test app](#the-test-app) |
| `system` | `[]` | The system plugins the shell wires: `lifecycle`, `back`, `haptics`, `keepAwake`, `store`, `clipboard`, `opener`, `notify`; and `purchases`, which turns on store purchases (Google Play Billing) in the native Android build, iOS later, and loads no page module: the game builds its provider with `storePurchases(table)` |
| `save` | `"memory"` | `"memory"`, `"local"` or `"store"` |
| `assets.layers` | `{}` | Asset layers by folder: `{ shared: "ui" }` becomes `--layer shared=ui` |
| `debug.overlay` | `"closed"` | How the editor's overlay shows when a debug page starts: `"closed"`, the `"pill"` or `"open"` (the card). The page calls `app.debug.overlay.open({ mode })` right after the agents started; only a page with the agent reads it |

A value TypeScript would refuse, in a file that skips `satisfies`, stops `moku-game` and the page:

- `[game] config.save is "disk".` with `Use "memory", "local" or "store".`
- `[game] config.system names "tray", which the game shell does not wire.`
- `[game] config.page.title is empty.`
- `[game] config.native.ios.icon is empty.` with `Name a 1024 px PNG, or leave the field out.`, and the same for `native.android.icon`, `native.dev.icon`, `native.dev.ios.icon` and `native.dev.android.icon`.
- `[game] config.native.android.notificationIcon is empty.` with `Name a white-on-transparent PNG, or leave the key out.`: also for a blank one.
- `[game] config.ts: debug.overlay must be "closed", "pill" or "open", got "card".`
- `[game] moku-game: page.background "url(x)" is not a CSS color.`, and the same for `page.lang`.
- `[game] moku-game: page.icons.favicon "assets/icon.png" is not a file in the game.`, and the same for `page.boot.image`.
- `[game] moku-game: page.boot.width "40vmin; color: red" is not a CSS length.`
- `[game] config.page.boot has no image.` with `Name a picture file of the game in page.boot.image.`
- `[game] config.page.boot.fadeMs is -1.` with `Use a number of milliseconds, 0 or more.`
- `[game] config.page.boot has a frame but no rect.`, and `has a rect but no frame.`: the two come together.
- `[game] config.page.boot.frame is 7.` with `Use { width, height }.`, and the same for `rect` (`{ x, y, width, height }`) and `aspect` (`{ min, max }`).
- `[game] config.page.boot.frame.width is 0.` with `Use a finite number of 0.000001 or more.`, and the same for `frame.height`, `rect.width`, `rect.height` and `aspect.min`: a smaller size prints as `0` in the CSS. A missing one reads `is undefined.`, an array `is ["5"].`
- `[game] config.page.boot.rect.x is -1.` with `Use a finite number of 0 or more.`, and the same for `rect.y`.
- `[game] config.page.boot.rect ends at x 1025, past frame.width 1024.` with `Keep the rect inside page.boot.frame.`, and the same at `y` past `frame.height`.
- `[game] config.page.boot.aspect.max is 0.3.` with `Use a finite number of aspect.min (0.4) or more.`
- `[game] config.page.boot.orientation is "any".` with `Use "portrait" or "landscape".`
- `[game] config.page.boot.aspect is set without a frame.`, and the same for `orientation`.
- `[game] config.page.boot.image "assets/boot.jpg" is not a .png or .webp file.`: with a `frame`, since the native launch still takes only those.
- `[game] build: page.boot.image and page.icons.favicon share the name "icon.png" beside the page.`: two files Bun left in the game would land on one name beside the built page.

## The page

`moku-game dev` and `moku-game build` write the page. Its `main.ts` calls `startPage(game, config, options)` of `@moku-labs/game/app/page`. The dev `main.ts` of the mini game:

```ts
// Written by moku-game dev. Do not edit.
import "./dev.ts";
import "./assets-stamp.ts";
import { startPage } from "@moku-labs/game/app/page";
import game from "../index.ts";
import config from "../config.ts";
import scenario0 from "../tests/scenarios/ready.ts";

await startPage(game, config, {
  scenarios: { "ready": scenario0 }
});
```

`startPage`, in order:

1. Resolves `config.ts`.
2. Picks the start. `?player=<name>` runs the scenario of that name on a fresh memory save, never on the stored one.
3. Builds the system shell when the page has one, then picks the save.
4. Makes the screen app: the canvas on `#game`, `manifest.json` next to the page, the device clock, the shell's platform, keep-awake when `system` lists `keepAwake`. `?renderer=webgl` asks Pixi for WebGL.
5. Sets `globalThis.game` (the app), `globalThis.system` (the system app, or `undefined`) and `globalThis.doors` (`read`, `watch`, `sources`; in dev also `run` and `commands`).
6. Follows the reduced-motion setting, also when it changes.
7. Starts the shell, then the app, then runs the graph. A graph that stops is logged as `[game] The graph stopped.`, never thrown.
8. In dev, starts the agents, each with `{ app, name, modules }`.
9. Follows the page out, after the agents: an agent's own `pagehide` listener runs first, on the running game. On `pagehide` it flushes the save, and stops the app when the page is really left (`persisted` false); a page kept in the back/forward cache keeps its app running. A stop that fails is logged as `[game] The page did not stop cleanly.`

A shell that knows the insets better than the WebView (a status bar the Android WebView reports late or not at all) sets the four CSS custom properties `--moku-safe-top`, `--moku-safe-right`, `--moku-safe-bottom` and `--moku-safe-left` on `:root` and sends the window event `moku-native:insets`; each left unset falls back to `--moku-device-safe-*` (the editor's device preset), then to `env(safe-area-inset-*, 0px)`, and the next frame lays out with them.

Every problem goes to the app's log. An unknown scenario logs `[game] No scenario "x".` and the page starts from the starting player.

A scenario is the default export of `tests/scenarios/<name>.ts`. It gets the device time, so a timer can be due already:

```ts
// tests/scenarios/ready.ts of the mini game: `?player=ready` opens with the counter at 3.
import type { Scenario } from "@moku-labs/game/app";
import type { Player } from "../../state";

const ready: Scenario<Player> = () => ({ player: { count: 3 } });

export default ready;
```

A test starts from the same save: `game.headless({ player: ready(startMoment).player })`.

## The save

| `save` | Where the player lives |
|---|---|
| `"memory"` | In memory, for this page only |
| `"local"` | `localStorage`, under `<native.identifier>:save`, or `moku-game:save` without `native`. A page that has no `localStorage` or refuses a write gets a memory save and logs `[game] localStorage is not available, so the save lives in memory.` |
| `"store"` | The system store: idb on the web, the Tauri store in the native app. It needs the system shell and `@moku-labs/system` |

A store save that cannot be read rejects the load: `[game] The save could not be read from the system store: …`. The game does not start over a real save as a new player. A refused write is logged, and the next write still goes.

## System and native: optional peers

`@moku-labs/system` and `@moku-labs/native` are optional peer dependencies. A web-only game installs neither.

| Package | When | Install |
|---|---|---|
| `@moku-labs/system` | `config.ts` names a `system` plugin, or `save` is `"store"` | `bun add @moku-labs/system@^0.3.11` |

`clipboard` needs `@tauri-apps/plugin-clipboard-manager`, `opener` needs `@tauri-apps/plugin-opener` and `notify` needs `@tauri-apps/plugin-notification` in the game's `package.json` (`bun add @tauri-apps/plugin-clipboard-manager @tauri-apps/plugin-opener @tauri-apps/plugin-notification` for the ones named). Their loaders reach those packages through a dynamic import, and `Bun.build` fails on an unresolved import even for a web build.
| `@moku-labs/native` | `moku-game native …` | `bun add -d @moku-labs/native@^0.3.31` |

The page imports the shell only when the game needs it. The generated `main.ts` then imports `systemShellOf` from `@moku-labs/game/app/system` and passes `systemShellOf({ ... })` to `startPage`. It writes one `import()` for the package and one per named plugin, in the order `lifecycle`, `back`, `haptics`, `keepAwake`, `clipboard`, `opener`, `notify`, `store`; the store when `system` names it or `save` is `"store"`. The engine holds no `import()` of the package, so the page bundles only the named plugins. A game with `system: ["haptics"]` and a memory save builds without `@tauri-apps/plugin-store`. The page fallback of `open` and `copy` (`window.open`, `navigator.clipboard`) is for the web page and the editor only; in the native shell name `opener` and `clipboard` in `config.system`.

```ts
// .moku/build/main.ts of a game whose config.ts names haptics, with a memory save
await startPage(game, config, {
  system: systemShellOf({
    system: () => import("@moku-labs/system"),
    haptics: () => import("@moku-labs/system/haptics")
  })
});
```

Without the package, a loader rejects: `[game] config.system needs @moku-labs/system.` A page of its own that names a plugin without its loader: `[game] config.system names "<name>", but main.ts has no loader for it.`, with a second line that says where to add it.

| `system` name | The engine gets |
|---|---|
| `lifecycle` | Pause and resume, the `"background"` reason of `lifecycle` |
| `back` | The hardware Back press and `exit()` |
| `haptics` | The `haptic` effect |
| `keepAwake` | The screen wake lock while the game runs |
| `store` | The store save |
| `clipboard` | `app.platform.copy(text)` through the system clipboard. Without it `copy` writes through `navigator.clipboard` |
| `opener` | `app.platform.open(url)` in the system browser or mail app. Without it `open` uses `window.open` |
| `notify` | `app.platform.notify`, the local reminders: `permission`, `requestPermission`, `schedule`, `cancel`, `pending`, `takeTap`, `onTap`. The answers carry no `provider` field, and `takeTap()` answers `null` for any refusal. Without it every reminder call answers `unsupported` |

A game that builds its own shell takes the parts from `@moku-labs/game/app/system`:

```ts
import { createSystemApp, fromSystem } from "@moku-labs/game/app/system";

const system = await createSystemApp(["lifecycle", "back", "haptics"], "com.mokulabs.timber", {
  system: () => import("@moku-labs/system"),
  lifecycle: () => import("@moku-labs/system/lifecycle"),
  back: () => import("@moku-labs/system/back"),
  haptics: () => import("@moku-labs/system/haptics")
});
await system.start();
const { app } = game.screen({ platform: fromSystem(system) }); // Back, pause, haptics reach the system app
```

`storeSave(store, key, report)` makes the save provider over a system store, for the `provider` seam.

`moku-game native` maps `config.ts` to the config of `@moku-labs/native`:

| Native config | From |
|---|---|
| `app.name`, `app.identifier`, `app.icon` | `native.name`, `native.identifier`, and the icon: `native.ios.icon` or `native.android.icon` for that platform, then `native.icon` (macOS: `native.icon`). An iOS debug app: `<name> (debug)`, `<identifier>.debug`, the same icon. A test app: `native.dev` (its icon order is under [The test app](#the-test-app)) |
| `app.orientation`, `app.backgroundColor` | `page.orientation`, `page.background` |
| `app.version` | `version` of the game's `package.json` when it is `x.y.z`, else left out and native falls back to `0.1.0` |
| `app.buildNumber` | `--build-number`, as a string, with `--store` only |
| `app.keepScreenOn` | `true` when `system` names `keepAwake`: the iOS idle timer stays off |
| `web.build` | `moku-game build`, with the runner flags; a debug app's adds `--debug` (or `--debug=read` for the read-only profile), and `--editor host:port` when one was given; a test app's adds `--debug`; the command of a store build, the test app's too, ends `--build-number <n>`, so the page reads it |
| `web.devCommand`, `web.devUrl` | `moku-game dev --port 5173`, `http://127.0.0.1:5173` |
| `web.dist` | `<game>/dist/web` |
| `system` | One row per name that needs a Tauri capability: `back`, `haptics`, `store`, `opener`, `clipboard` as native's `clipboard-manager` row, and `notify` as its `notification` row. A `"store"` save adds `store` |
| `capabilities.notification.icon` | An Android build whose `system` names `notify`: `native.android.notificationIcon`, absolute. The debug and test apps take the same icon. Left out otherwise, and native draws the app icon. A plain or debug Android build without it, or with a path that is not a file, warns and goes on; a `--store` build refuses it |
| `targets` | `native.targets`, else the target of the command |
| `projectDir`, `outDir` | `<game>/.moku/tauri`, `<game>/dist-native`. An iOS debug app: `<game>/.moku/tauri-debug`, and native delivers to `dist-native/ios-debug`. A test app: `<game>/.moku/tauri-dev`, `<game>/dist-native-dev`. Each extra project is a full Rust build of its own |
| `signing.android` | `native.signing.android` with an absolute keystore path. A debug app leaves it out and keeps the SDK key. A plain `native build android` with a password variable unset leaves it out too and warns: an unsigned `.apk`, no failure after the compile |
| `signing.apple` | `teamId` of `native.signing.apple`; on iOS `iosMinimumSystemVersion`, `native.ios.minimumVersion` or `"26.0"`; with `--store` on iOS `exportMethod: "app-store-connect"`. The App Store Connect key of `native.signing.apple` stays out of the native config: an iOS `build` or `dev` puts it into the env Tauri reads, `APPLE_API_KEY`, `APPLE_API_ISSUER` and `APPLE_API_KEY_PATH` (absolute), and puts the earlier env back after |
| `ios` | `infoPlist` and an absolute `privacyManifest` of `native.ios`, when set |

## Commands

```
moku-game <command> [options]

  dev [--port 3000] [--packed]          serve the game with hot reload
  build [--out dist/web] [--build-number <n>]  pack the assets and build the page
  native build <target> [--simulator]   build the native app (ios, macos, android)
  native build <target> --store --build-number <n>  a store build: an .aab on android, an .ipa on ios
  native build <target> --store --dev --build-number <n>  a store-signed test app from native.dev
  native build ios --store --build-number <n> --upload  a store build, then the upload to App Store Connect
  native dev <target>                   run the native shell on the dev server
  native doctor | native clean          check or remove the native project
  keys [--check]                        write generated/assets.ts and generated/manifest.json
  pack [--no-cache]                     pack the assets into dist/assets
  visual [--update] [--only <name>]     run tests/visual/index.ts: headless, pixels on a Mac
    [--no-pixels | --pixels] [--webgl] [--packed] [--no-verify-frames] [--no-log-errors] [--dir tests/visual/baselines]
    [--tests tests/visual/index.ts] [--url <url>]
  pipelines [--out generated/pipelines.json]  record the GPU programs in WebKit (macOS) for the start's Worker
  help                                  print this text

Every command: --root <dir> (default .), --preload <path>, --serve-plugin <path>.
```

| Flag | Command | Default | What |
|---|---|---|---|
| `--root <dir>` | every | `.` | The game folder, against the cwd |
| `--preload <path>` | every | none | A file Bun preloads. Repeats |
| `--serve-plugin <path>` | `dev`, `build`, `native`, `visual` | none | A Bun plugin the page bundles with, after the hot plugin. Repeats |
| `--port <n>` | `dev` | `3000` | An integer 0-65535. `0` takes a free port |
| `--packed` | `dev`, `visual` | off | Serves `<game>/dist/assets` instead of the raw files. `dev` does not watch the keys; `visual` runs the pixel leg on the pack and compares it with the baselines of the sources, never writing one |
| `--out <dir>` | `build` | `<game>/dist/web` | The output folder, replaced by the run |
| `--simulator` | `native build` | off | iOS: the simulator build |
| `--store` | `native build` | off | A store build for `ios` or `android`. See [Store builds](#store-builds) |
| `--dev` | `native build` | off | With `--store`: the test app of `native.dev`. See [The test app](#the-test-app) |
| `--build-number <n>` | `native build`, `build` | none | On `native build`: with `--store`, and required by it; native passes it on to the page build. On `build`: any page, no `--store` needed. An integer from 1 to 2100000000; the page reads it as `process.env.MOKU_PUBLIC_BUILD_NUMBER` |
| `--upload` | `native build ios` | off | With `--store`: after a green build, the `.ipa` goes to App Store Connect. See [Upload to TestFlight](#upload-to-testflight) |
| `--check` | `keys` | off | Fails when an output is out of date |
| `--no-cache` | `pack` | off | A cold pack |
| `--tests <file>` | `visual` | `<game>/tests/visual/index.ts` | The tests module, against the cwd |
| `--dir <path>` | `visual` | `<game>/tests/visual/baselines` | The baselines folder, against the cwd |
| `--update` | `visual` | off | Rewrites the baselines of every test it runs |
| `--only <name>` | `visual` | every test | Runs one test. Repeats |
| `--no-pixels`, `--pixels` | `visual` | pixels on a Mac only | The headless leg alone, or the pixel leg off a Mac too. The last one wins |
| `--webgl` | `visual` | off | The tests with `webgl: true`, on the page with `?renderer=webgl` |
| `--url <url>` | `visual` | the page served for the run | A page that is served already, such as `moku-game dev` |

The global flags go before or after the command word. The exit code is `0` on success, else `1` and a `[game] …` line, or the code of the scanner or the dev server.

### dev

`moku-game dev` writes the dev page into `<game>/.moku/`: `index.html`, `dev.ts`, `main.ts`, `bunfig.toml` and `assets-stamp.ts`. A file is written only when its text changed. It then runs Bun again under that bunfig, in the game folder, and serves the page. On the raw files it first [scans the keys](#dev-keeps-generated-fresh) and prints the lines of that scan. Then it prints the engine it serves, `engine <id>` and the patch file when there is one, and the child prints two lines; the second is the bound URL, plain, on its own line:

```
› engine 0.14.12+9c41e0
› mini-game: dev server, raw assets. Ctrl+C stops it.
http://127.0.0.1:3000/
```

- The server listens on `127.0.0.1` only, never on the network.
- `/` is the page, `/manifest.json` the dev manifest `generated/manifest.json` of the game, or `manifest.json` of `dist/assets` with `--packed`. Its paths are relative to the game folder, `features/...`. Any other path is a file of the game, or of `dist/assets` with `--packed`. A segment that starts with a dot, such as `.moku` or `..`, and `node_modules` answer 404. Every file answers with `Cache-Control: no-store`.
- The bunfig lists the engine's hot plugin first and defines `__MOKU_GAME_DEV__`, `__MOKU_GAME_AGENT__` and `__MOKU_GAME_CONTROL__` as `true`. `dev.ts` sets five globals: the build id `"dev"`, the engine id `__MOKU_GAME_ENGINE__`, CONTROL, AGENT and, last, DEV. `script.ts`, the first import of `main.ts`, marks `moku:script`; `main.ts` marks `moku:main` first after its imports. See [Hot swap](./hot-swap.md) and [Turn the dev build on](./doors.md#turn-the-dev-build-on).
- `main.ts` lists `tests/scenarios/*.ts`, sorted, by file stem. Test files, `.d.ts` and `index.ts` are skipped. A new or removed scenario file rewrites `main.ts`, and the page reloads. A `tests/scenarios/` folder created after the start needs a restart.
- Ctrl+C stops the server with exit code 0. A taken port: `[game] dev: port 3000 is in use.` with `Pass --port 0 for a free port.`
- **A new engine restarts the server.** `dev` watches the installed engine: its folder, every folder of its `dist/`, the patch file's folder, and the `package.json` and lock file of the install root. 300 ms after the last change it reads the engine's id again. A new version or dist (`bun install`, `bun patch --commit`) warns `[game] dev: the engine changed (<old id> -> <new id>), restarting the dev server.`, stops the child with SIGTERM, writes the page again with the new id and starts a new child, which prints the engine line and its two lines again. A new version adds `This process keeps the tools of <old> (the keys watch); restart moku-game dev to use <new>'s.`: only the child runs the new engine. With a fixed port the URL stays; with `--port 0` the new child binds a new free port and prints its URL, and the old one stops answering. A patch file that changed while the installed engine did not is one warning, `[game] dev: the engine's patch changed (<old> -> <new>), but the installed engine did not.` with `Run bun install; the dev server restarts by itself when the engine changes.` An engine run from its sources is not watched.

#### dev keeps `generated/` fresh

`dev` on the raw files watches the game folder. A game needs no `moku-game keys` by hand.

- **At start** it runs the scan of `keys` before the page is written: same flags, same outputs, same layers. So `generated/manifest.json` is there for the first request.
- **On save** of an asset file (`.png`, `.webp`, `.fnt`, `.mp3`, `.m4a`) or of a `strings/<locale>.json` it scans again, 100 ms after the last file event. It prints one line: `› keys: features/home/strings/en.json`, or `› keys: features/ui/assets/dot.png and 2 more`. A save of any other file costs a walk of the folder, not a scan. An output that did not change is not rewritten.
- **A folder that becomes or stops being a sub-feature** scans too: it gains or loses its door `index.ts`, its `assets/`, `assets.ts` or `strings/`, so keys and bundles move between owners with no asset or strings file saved. The line names the folder, `› keys: features/episodes/ep03/`.
- **The page** follows the output, see [Hot swap](./hot-swap.md#what-swaps-and-what-reloads). A changed or new string swaps: `generated/strings.<locale>.ts` and a sub-feature's `generated/strings.<feature>.<locale>.ts` are view modules. An asset file saved with new bytes swaps, and a new or removed one reloads the page: the watch rewrites `.moku/assets-stamp.ts`, which `main.ts` imports. Its shape is under [watchKeys](#watchkeys).
- **A failed scan** is one warning, `[game] keys: <the scanner's message>`, the first scan too. The server runs on, and the next save scans again.
- **A changed layer in `config.ts` needs a restart.** The config is read once, at start.
- `--packed` serves the pack and watches nothing. `visual` does not watch either: it stops without `generated/manifest.json`, or, with `--packed`, without `dist/assets/manifest.json`.

### build

`moku-game build` packs the assets with the layers of `config.ts`, then bundles the production page into `--out`: the HTML, `main.ts` and `script.ts` in memory, minified, for the browser, `__MOKU_GAME_DEV__`, `__MOKU_GAME_AGENT__` and `__MOKU_GAME_CONTROL__` defined `false`, no hot plugin. The page carries the two startup marks, `moku:script` and `moku:main`. It copies the pack beside the page, `manifest.json` next to `index.html`. It copies the game's `generated/pipelines.json` beside it as `pipelines.json` only when the file is fresh (F258): it parses, its `stamp.engine` is the engine id the page is built with and its `stamp.pixi` the Pixi the game resolves; the page defines `__MOKU_GAME_PIPELINES__` `true` only then. On macOS a stale file is recorded again first (`↻ pipelines: recording again (WebKit)…`, the work of `moku-game pipelines`, run as a child of the build, up to 240 s and a first-use Swift compile): a recording that fails prints `pipelines: recording failed (exit 3): building without generated/pipelines.json` and the build goes on without the file, never failing. On another OS a file that does not parse or is stale is not copied and the build warns, `generated/pipelines.json is stale (engine 0.15.227, building 0.15.231): building without it` (`Pixi 8.21.0, building 8.22.0` for a Pixi that moved, `does not parse` for a broken file); a game with no file builds as before on every OS, says nothing and records nothing: it turns the Worker on by running `moku-game pipelines` itself. Ctrl+C, SIGTERM or SIGHUP while the build records stops the build too, with exit 130, 143 or 129, before the page is written. On a macOS CI runner with a stale file in the repository the first build also compiles the host, and a page that never sets its doors waits up to ~250 s before the build goes on without the file. An engine run from its sources (`0.0.0+src`, a linked checkout) keeps that id whatever its shaders say: a shader change there does not make the file stale, so run `moku-game pipelines` again by hand. A build with no engine id ships no file. Outside that recording it writes nothing under `.moku/`; the recording writes its page into `.moku/pipelines/`. A release page whose `.js` carries `"/__editor/hello"` or `"[moku-editor]"`, the two strings of the editor's agent bundle, fails with `[game] build: the release page carries the editor agent ("/__editor/hello" in page/main-4f2a.js).` and `Import @moku-labs/editor only behind __MOKU_GAME_DEV__, or build a debug page with --debug.`, and its output folder is removed. `moku-game native build` without `--debug` runs this build, so every store app goes through the check.

Before the pack, the build reads git in the game folder (`git rev-parse HEAD`, `git status --porcelain --untracked-files=no`), and every release and `--debug` page, so every `native build`, carries `process.env.MOKU_PUBLIC_COMMIT`, the full 40-character lowercase hash of `HEAD`, and `process.env.MOKU_PUBLIC_DIRTY`, `"1"` when a tracked file differs from `HEAD` (untracked files are ignored) and `"0"` otherwise. Outside a repository, or without a `git` binary, both read `undefined`; the build prints nothing and does not fail. The dev page does not carry them. A value in the environment or in the game's `.env` wins, per variable, because `MOKU_PUBLIC_*` is inlined before the build's own define. The game cuts the length it shows: `commit.slice(0, 7)`.

A page built with `--build-number <n>` also carries `process.env.MOKU_PUBLIC_BUILD_NUMBER`, the number as a string of digits (`"12"`). `moku-game native build <ios|android> --store --build-number <n>` passes it, the test app of `--store --dev` too; a page built without the flag (`dev`, `build`, `build --debug`, `native build --debug`, a plain `native build`) reads `undefined`. A value in the environment or in the game's `.env` wins, as for the commit. The game reads it with `Number()`.

The page carries no scenario, no agent, no `.dev` module and no `/control`. Every link starts with `./`, so the build runs from any http sub-path and from the Tauri protocol, not from `file://`. It prints `built "<out>": <n> files, <kb> KB.` An `--out` that is the game, holds it, touches `dist/assets`, or lies in the game outside `dist/` is refused.

#### Debug build

`moku-game build --debug [--editor host:port]` builds a debug page for a phone: the production page plus the editor's page agent with every command, cheats too, never shipped to a store. `--debug=full`, the spelling of earlier releases, is an alias: it builds the same page and prints one line, `--debug already includes control; =full is no longer needed`. `--debug=read` builds the rare read-only page, for when someone asks for one: read and cosmetic commands only.

- **What it carries.** `main.ts` imports `script.ts` first, then `agent.ts`, which sets `__MOKU_GAME_BUILD__`, `__MOKU_GAME_ENGINE__`, `__MOKU_GAME_EDITOR__`, `__MOKU_GAME_APP__` when the game has one, CONTROL, AGENT `true` and DEV `false`; then the page entry, the game's `**/*.dev.ts` modules and `@moku-labs/editor/agent/page`, which `startPage` starts after the app. The defines match: DEV `false`, AGENT `true`, CONTROL `true` for `--debug` (every command) or `false` for `--debug=read` (read and cosmetic commands), and the strings. No hot swap, no frame recorder, no audio journal, no scenario. The title reads `<title> Debug`.
- **The build id** is `debug-<UTC stamp>` for both profiles, such as `debug-20261014T153012Z`; the CONTROL flag tells them apart. The page logs it first: `page:build` with `{ build, engine, control }`.
- **The app id** is `native.identifier` of `config.ts`, with `.debug` when native builds its debug app (`MOKU_NATIVE_PROFILE=debug`), the id that app installs under: `com.mokulabs.timber.debug`, and `native.dev.identifier` for a test app (`MOKU_NATIVE_PROFILE=dev`). It is defined and set as `__MOKU_GAME_APP__`, so the editor pairs a device stream with its project. A game with no native section has none.
- **The engine id** names the engine the page bundles: its version, a hash of its installed `dist/` and of the patch the install root declares for that version, `0.14.12+9c41e0.patch.3f2a7b`; `+src` when the game resolves the engine's sources. The dev page and `preparePage` carry the same id.
- **`--editor`** is where the agent's bridge dials, written as `__MOKU_GAME_EDITOR__`: `127.0.0.1:47600` by default (a phone reaches it through `adb reverse tcp:47600 tcp:47600`), or the computer's LAN address. A value that is not `host:port` is refused, and so is `--editor` without `--debug`.
- **The link key.** With `--editor` given, the page also carries `__MOKU_GAME_LINK_KEY__`, a random 256-bit key with a public id, new on every build, and this computer keeps it for 14 days in `~/.moku/link-keys/<id>.json` (folder 0700, file 0600; a contract with `@moku-labs/editor`). A phone with the build links to `moku-editor perf --lan` of this computer without the code; pairing never sends the key, the phone proves that it has it. No other page carries one: no `--editor`, a test app (`--store --dev`), a release or a store build. Whoever holds the build can read the key out of it, so keep the build, and `dist/`, out of Git, off any web server and to yourself. To revoke, delete the file, or the folder for all. When the store cannot be written (also on Windows) the build goes on without a key and warns. An older editor ignores the key.
- **The editor is the game's.** `@moku-labs/editor` must resolve from the game, else `[game] build --debug needs @moku-labs/editor in the game.` with `Install it: bun add -d @moku-labs/editor.`
- **One warning** goes before the size line: `build: a DEBUG page with the editor agent, control: every command, the state-changing ones too. Build debug-20261014T153012Z, engine 0.14.12+9c41e0, editor 127.0.0.1:47600. Never ship it to a store.`
- **A store page refuses it.** Tauri runs the web build with `MOKU_NATIVE_PROFILE=debug|store|dev`; `store` with `--debug` fails before anything is built.
- **A test app's page needs it.** Under `dev` a build without `--debug` fails with `[game] build: MOKU_NATIVE_PROFILE is dev: a dev page carries the overlay.`, and `--debug` builds a page with every command whose `__MOKU_GAME_EDITOR__` is `"off"`: the agent opens no socket and the overlay works alone. `--editor` and `--debug=read` are refused, and so is an `@moku-labs/editor` below 0.10.19, or one whose version cannot be read: an older one takes `"off"` for an address and dials for ever. The warning ends `This is a DEV page for the store test track: overlay, no editor link.`

### native

`moku-game native <verb> [<target>]` runs one verb of `@moku-labs/native` over the native config above. `build` and `dev` need a target, such as `ios`. `doctor` and `clean` take one or none. `clean` also cleans `.moku/tauri-dev` and `.moku/tauri-debug` when they exist, one native clean per folder; `doctor` stays on `.moku/tauri`, it checks the machine. Native prints its own progress and failures. An Android or iOS app composes native's `shell` system first, the one that sets `globalThis.__MOKU_NATIVE__` (on iOS only its `device`, which `app.platform.device()` reads; an older native leaves the row out on iOS). `native build android --debug [--editor host:port]` builds a debug app (`--debug=full` is the alias with its one line, `--debug=read` the read-only profile): native gets `debug: true` and installs it beside the store app with its own save (move a tester's progress with `game.saveExport` and `game.saveImport`); the web build is the [debug build](#debug-build) with the same profile and `--editor`; the engine renames nothing, native does. `native build ios --debug [--simulator] [--editor host:port]` builds the same app on iOS: the engine names it `<name> (debug)` and `<identifier>.debug`, in a project of its own, `.moku/tauri-debug`, since tauri refuses to rename an app in one tree, and native delivers to `dist-native/ios-debug`. Both warn once: `native: a DEBUG app with the editor agent, installed beside the store app. Never ship it to a store.` Other verbs refuse `--debug`, and so do the other targets for now. The save of a debug app keeps the `native.identifier` namespace, so a `game.saveExport` of one app imports into another.

### Store builds

```ts
// config.ts
native: {
  name: "Лесной городок",
  identifier: "com.mokulabs.timber",
  signing: {
    android: {
      keystorePath: "~/keys/timber-upload.jks",
      keystorePasswordEnv: "TIMBER_KEYSTORE_PASSWORD",
      keyAlias: "upload"
    },
    apple: {
      teamId: "ABCDE12345",
      apiKeyId: "ABC123DEF4",
      apiIssuer: "69a6de7e-1234-47e3-e053-5b8c7c11a4d1",
      apiKeyPath: "~/keys/AuthKey_ABC123DEF4.p8"
    }
  },
  ios: {
    infoPlist: { ITSAppUsesNonExemptEncryption: false },
    privacyManifest: "ios/PrivacyInfo.xcprivacy"
  }
}
```

```bash
moku-game native build android --store --build-number 12   # dist-native/android/*.aab
moku-game native build ios --store --build-number 12       # dist-native/ios/*.ipa, app-store-connect
moku-game native build ios --store --build-number 12 --upload  # the same, then to App Store Connect
```

| Field | What |
|---|---|
| `signing.android.keystorePath` | The keystore: absolute, `~/...` from the home folder, or relative to the game folder. The engine hands native an absolute path, since Gradle reads a relative one under `gen/android/app` |
| `signing.android.keystorePasswordEnv` | The name of the env var with the keystore password |
| `signing.android.keyPasswordEnv` | The name of the env var with the key password. The keystore's one by default |
| `signing.android.keyAlias` | The alias of the key |
| `signing.apple.teamId` | The Apple Developer team id |
| `signing.apple.apiKeyId` | The key id of the App Store Connect team key, such as `"ABC123DEF4"` |
| `signing.apple.apiIssuer` | The issuer id of the team in App Store Connect, a UUID |
| `signing.apple.apiKeyPath` | The `.p8` file of the key: absolute, `~/...` from the home folder, or relative to the game folder. Keep it outside the repo. The three key fields come all together or not at all |
| `ios.minimumVersion` | The lowest iOS, `"26.0"` or `"26.0.1"`. Default `"26.0"`, on every iOS build |
| `ios.infoPlist` | Keys merged into `Info.plist`: strings, booleans, arrays and dictionaries (`PlistValue`), nested as deep as a key needs. `page.orientation` wins a key it shares. A number or `null` is refused when the config is read |
| `ios.privacyManifest` | The privacy manifest, relative to the game folder. The bundle holds it as `PrivacyInfo.xcprivacy` |
| `ios.icon`, `android.icon` | A 1024 px PNG for that platform, relative to the game folder. `native.icon` by default. A store build takes only these two and `native.icon`, never a test app icon. An empty string is refused when the config is read |
| `android.notificationIcon` | The status-bar icon of the local reminders: a white-on-transparent PNG (a white silhouette of about 96 × 96 px is a good size; the size is not checked), relative to the game folder. Read only on Android, when `system` names `notify`; the debug and test apps take it too. Without it Android draws the app icon as a solid shape. An empty or blank string is refused when the config is read |

Every field is optional, and a half-filled `signing` block is refused when the config is read, an App Store Connect key named in part too: `[game] config.native.signing.apple has apiKeyId but no apiIssuer, apiKeyPath.` A game without them builds as before, except the iOS minimum.

**Secrets.** `config.ts` lands in the page bundle, so it holds names, never a secret: an env var's name, a path, a team id, the ids of a key. The password stays in the environment of the build, the `.p8` in its file outside the repo, and no message ever prints a password, a key id, an issuer or the path of an env key.

**The App Store Connect key.** `xcodebuild` on the command line does not see an Xcode account sign-in and fails with "No Accounts". An iOS build signs with a team key instead: `tauri ios build` adds `-allowProvisioningUpdates` and the key to `xcodebuild` when its env holds `APPLE_API_KEY` (the key id), `APPLE_API_ISSUER` (the issuer id) and `APPLE_API_KEY_PATH` (the `.p8`). With the three key fields in `native.signing.apple`, `native build ios` and `native dev ios` set these for the run, the path absolute, and put the earlier env back after. Without them the three variables a person sets reach Tauri as before; with both, `config.ts` wins.

The version comes from `package.json`, the number from `--build-number`, one number for both stores. A build number is never kept in `config.ts` or on the machine. `--store` on Android makes an `.aab`; on iOS it exports for App Store Connect.

`--store` is refused, before `config.ts` is read, outside `native build`, with `--debug`, `--editor` or `--simulator`, on a target other than `ios` or `android`, without `--build-number`, and with a number that is not an integer from 1 to 2100000000. `--build-number` and `--upload` without `--store` are refused too, and `--upload` on a target other than `ios`.

Then, before anything compiles, every problem comes at once in one `[game] native --store: …` error, a line per problem:

| Case | The line names |
|---|---|
| Android, no `native.signing.android` | The field |
| Android, the keystore is not a file | The resolved path |
| Android, a password variable is unset or empty | The variable's name, never a value |
| Android, `system` names `notify` and `android.notificationIcon` is not set | The field |
| Android, `system` names `notify` and the notification icon is not a file | The resolved path |
| iOS, no `native.signing.apple` | The field |
| iOS, the `.p8` of `signing.apple.apiKeyPath` is not a file | The resolved path |
| `--upload`, no key in `config.ts` and not all three of `APPLE_API_KEY`, `APPLE_API_ISSUER`, `APPLE_API_KEY_PATH` set | The fields and the variables, by name |
| `--upload` with the env key, the file of `APPLE_API_KEY_PATH` is not a file | The variable's name, never its value |
| `package.json` has no `version`, or it is not `x.y.z` | The value |
| The identifier ends in `.soak`, `.debug`, `.dev`, `.test` or `.staging`. With `--dev`: `native.dev.identifier` does not end in `.dev` | The identifier |

`--store` on iOS warns, and goes on, when `ios.privacyManifest` is left out and when `infoPlist` has no `ITSAppUsesNonExemptEncryption`.

A build without `--store` runs none of this. A plain or debug `native build android` of a game that names `notify` only warns, and goes on, when `android.notificationIcon` is not set or not a file. `moku-game native build ios` is a device build, with no store check and no store warning, and it asks for no App Store export.

### Upload to TestFlight

```bash
moku-game native build ios --store --build-number 12 --upload
moku-game native build ios --store --dev --build-number 13 --upload   # the test app, from dist-native-dev/ios
```

After a green build, `--upload` takes the newest `.ipa` of `dist-native/ios` (`dist-native-dev/ios` with `--dev`) and runs

```bash
xcrun altool --upload-app -f <ipa> -t ios --api-key <key id> --api-issuer <issuer id> --p8-file-path <.p8>
```

with the key of `config.ts`, else the three env vars. It prints `native: uploading <ipa> to App Store Connect.`, and on success `native: uploaded. TestFlight shows the build after Apple processes it.` It never prints a key id, an issuer or the path of the key.

| Case | What happens |
|---|---|
| No key in `config.ts` and not all three env vars | A store problem: refused before anything compiles |
| The build failed | No upload, exit 1 |
| No `.ipa` in the folder | `[game] native: no .ipa in <folder> to upload.`, exit 1 |
| altool exits with another code than 0 | `[game] native: the upload failed (altool exit <code>).`, exit 1. altool's own lines above it say why |

### The test app

A store-signed app for a tester on a test track, under an id of its own, so it can never replace the players' app. It carries the overlay and the game's `.dev` modules, and no link to the editor. A phone can hold three apps of one game:

| App | Command | Id | Signed with |
|---|---|---|---|
| The players' | `native build <target> --store --build-number <n>` | `native.identifier` | The store key |
| The test app | `native build <target> --store --dev --build-number <n>` | `native.dev.identifier` | The store key |
| The local debug app | `native build <target> --debug` | `<native.identifier>.debug` | The SDK key on Android, the team on iOS |

```ts
// config.ts
native: {
  name: "Лесной городок",
  identifier: "com.mokulabs.timber",
  icon: "assets/icon.png",
  dev: {
    identifier: "com.mokulabs.timber.dev",
    name: "Городок DEV",
    icon: "assets/icon-dev.png",
    android: { icon: "assets/icon-dev-android.png" }
  }
}
```

```bash
moku-game native build android --store --dev --build-number 13   # dist-native-dev/android/*.aab
moku-game native build ios --store --dev --build-number 13       # dist-native-dev/ios/*.ipa, app-store-connect
```

| Field | What |
|---|---|
| `dev.identifier` | Required in the block. Ends in `.dev`, and is not `native.identifier` |
| `dev.name` | The name under the icon. `"<name> DEV"` by default |
| `dev.icon` | A second 1024 px PNG, relative to the game folder. The platform's icon, then `native.icon`, by default. The engine draws nothing on an icon |
| `dev.ios.icon`, `dev.android.icon` | The test app's icon for that platform. Beats `dev.icon` there |

The test app's icon is the first one set of `dev.<platform>.icon`, `dev.icon`, `native.<platform>.icon`, `native.icon`. macOS has no platform field: `dev.icon`, then `native.icon`.

The block is checked when the config is read: `[game] config.native.dev…`. `--dev` without `--store` is refused before `config.ts` is read, `--dev` with no `native.dev` right after, `[game] native --dev: config.ts has no native.dev.`, and `--store --debug` stays refused: one word must not turn a players' build into a test build.

A test build runs every `--store` check, and the identifier row reads `native.dev.identifier`. It keeps `signing`, with `exportMethod` on iOS, and the web build is the [dev page](#debug-build). The project is `.moku/tauri-dev`, a full Rust build of its own, so `.moku/tauri` stays as it is; the apps land in `dist-native-dev`. The save keeps the `native.identifier` namespace, so a `game.saveExport` from the debug app imports into the test app.

### visual

`moku-game visual` runs the visual tests of a game with `runVisualTests` of `@moku-labs/game/visual`. The tests module, `tests/visual/index.ts`, default-exports the two arguments of the runner: `app`, a `VisualSetup` `{ app, page? }`, and `tests`, the list of `defineVisualTest` results. The command fills `page.url`; a `page` given here keeps its `width`, `deviceScaleFactor` and `browser`.

```ts
// tests/visual/index.ts
import { fixtureApp } from "../helpers/visual/fixture";
import { rewardPopup } from "./reward-popup.visual";

export default { app: { app: fixtureApp }, tests: [rewardPopup] };
```

- The flags of the runner are read by `parseVisualArgv`: `--update`, `--only`, `--no-pixels`, `--pixels`, `--webgl`, `--packed`, `--no-verify-frames`, `--no-log-errors`, `--dir`.
- A test that logs an error-level entry in the headless leg or in the page of the pixel leg fails unless its `allowErrors` lists it; `--no-log-errors` prints the errors and fails nothing. See [the log](./testing.md#the-log).
- The baselines live in `tests/visual/baselines/<test>/<checkpoint>/`.
- The pixel leg runs on a Mac only, unless `--pixels` or `--no-pixels` says otherwise. When it runs without `--url`, the command writes its own page into `.moku/visual/`: `index.html`, `dev.ts`, `main.ts` and `bunfig.toml`, which reach the game from two folders up. The page of `dev` and of the editor in `.moku/` stays as it is, so `visual` runs while either serves the game. Then, as `dev` does, the command runs Bun again under `.moku/visual/bunfig.toml`, in the same working directory, with the same arguments. So the page is bundled like the dev page: the hot plugin first, every `--serve-plugin`, every `--preload`, `__MOKU_GAME_DEV__` defined `true`. The hot plugin changes nothing in a run: no file changes while it plays. The child plays the tests and serves the page with the server of `dev`, on a free port of `127.0.0.1`. It stops the server at the end, or when the parent is gone. Ctrl+C and the stop signals go to the child, and the exit code is the child's. A run that serves no page plays in the bin's own process, or in a child with the preloads when `--preload` is given.
- Without `generated/manifest.json` a run that serves the page stops: `[game] visual: no generated/manifest.json in "<game>".` with `Run "moku-game keys" first.`
- `--packed` runs the pixel leg on `dist/assets` from `moku-game pack` and compares it with the baselines of the sources; it never writes one. The page is served from `dist/assets` and its `manifest.json`, as `dev --packed` serves it, so a run needs no `generated/manifest.json` but needs the pack: `[game] visual: no packed build in "<game>/dist/assets".` with `Run "moku-game pack" first.` A missing baseline fails the test (`[game] visual: no baseline screen.webp for --packed.`) and nothing is written to `screen*.webp`; a difference writes `screen.packed.actual.webp` and `screen.packed.diff.webp` (`screen.webgl.packed.*` with `--webgl`), and leaves `screen.webp` and `screen.actual.webp` alone. A packed run tolerates 1.5% of differing pixels instead of 0.1%, for the compression of the pack; a `tolerance` given in the options wins. `state.json` and `describe.json` are written and compared by the headless leg as always. `--packed` is refused, before any page is written, with `--update`, `--url` or without the pixel leg.
- The exit code is `0` when every checkpoint is the same or written, `1` when one differs or a test fails.
- A missing module or another default export, a bare app factory too: `[game] visual: tests/visual/index.ts must export default { app, tests }.` with `app is a VisualSetup { app, page? }: export default { app: { app: () => game.screen().app }, tests }.`

### keys and pack

`keys` and `pack` run the asset scanner of `@moku-labs/game/assets` with the game's paths and one `--layer` per `assets.layers` entry. `keys` writes `generated/assets.ts`, the compiled strings and the dev manifest `generated/manifest.json`: `strings.ts` and `strings.<locale>.ts` for the top-level features and the layers, `strings.<feature>.<locale>.ts` for every sub-feature with string files, and in the manifest a sub-feature's bundle carries its owner folder `dir` and its `parent` (`"ep01": { "feature": "ep01", "parent": "episodes", "dir": "features/episodes/ep01", … }`). A flat game's files keep their bytes. `pack` writes `dist/assets`; the packed bundles keep `dir`, `parent` and `release`. See [the asset keys](./quick-start.md#a-screen-the-body-font-and-the-asset-keys).

`dev` runs the scan of `keys` itself, at start and on save. `keys` is for a run without the dev server, and `keys --check` for CI.

## The editor: preparePage

The editor takes the same page from the engine. `preparePage(root, options?)` of `@moku-labs/game/cli` writes the dev page of `moku-game dev` and answers its paths and `engine`, the `EngineFingerprint` the page was written for: its `id` is the one the page shows in `globalThis.__MOKU_GAME_ENGINE__`. It also writes the first `assets-stamp.ts`, the empty one, when the game has none. It starts no server and no watcher, and throws the same `[game]` errors.

```ts
// The editor bin, started with --root games/timber:
const { preparePage } = await import(Bun.resolveSync("@moku-labs/game/cli", root));
const page = await preparePage("games/timber", { agents: ["@moku-labs/editor/agent/page"] });
// { html: "<cwd>/games/timber/.moku/index.html", bunfig: "<cwd>/games/timber/.moku/bunfig.toml", engine: { … } }
// page.engine.id: "0.14.12+9c41e0"
```

| Option | What |
|---|---|
| `agents` | Agent modules the page starts after the app, in order. Each default-exports a `PageAgent`. With agents, `main.ts` also imports the game's `**/*.dev.ts` modules and hands them to the agents |
| `preload` | Files Bun preloads in the serving process |
| `servePlugins` | Bun plugins the page bundles with, after the hot plugin |

### watchKeys

The editor never runs `moku-game dev`, so it starts the keys watch itself. `watchKeys(root, options?)` is the watch of [dev](#dev-keeps-generated-fresh): one scan before it resolves, then one per save of an asset or a strings file, and one when a folder becomes or stops being a sub-feature. A folder that is not a game rejects it with the `[game]` error `preparePage` throws for it.

```ts
// The editor bin, next to preparePage, started with --root games/timber:
const { preparePage, watchKeys } = await import(Bun.resolveSync("@moku-labs/game/cli", root));
await preparePage("games/timber", { agents: ["@moku-labs/editor/agent/page"] });
const keys = await watchKeys("games/timber", { onError: message => log.warn(message) });
// generated/ is fresh; a save of features/home/strings/en.json rewrites generated/strings.en.ts
keys.close(); // when the editor closes the game
```

| Part | What |
|---|---|
| `options.onError` | Called with the scanner's message when a scan fails, the first one too. The watch goes on. Default: a warning on the console, `[game] keys: <message>` |
| `keys.close()` | Stops the watch. A running scan finishes; no later one starts. A second call does nothing |

The layers of `config.ts` are read once. A changed layer needs a new `watchKeys`.

#### The stamp module

After a scan the watch writes `<game>/.moku/assets-stamp.ts` when an asset file changed. The page imports it, and the hot plugin hands its new default export to the running game. What the game does with it: [An asset file](./hot-swap.md#an-asset-file).

```ts
// <game>/.moku/assets-stamp.ts
// Written by moku-game dev. Do not edit.
export default {
  files: {
    "features/ui/assets/font-body.fnt": "1810:1791536000000",
    "features/ui/assets/fx-spark.webp": "2554:1791536552578"
  },
  changed: ["features/ui/assets/fx-spark.webp"]
};
```

| Field | What |
|---|---|
| `files` | Every watched asset file (`.png`, `.webp`, `.fnt`, `.mp3`, `.m4a`; no strings file, never a folder: a sub-feature's folder starts a scan but is not stamped), relative to the game with `/`, sorted. The value is `<size>:<mtimeMs>` |
| `changed` | The paths whose value differs from the batch before, sorted. A new file is listed. A removed file is not: it is missing from `files`. Empty in the first stamp of a run |

- The first scan of a run writes every file and an empty `changed`.
- A save of a strings file alone leaves the stamp as it is.
- `preparePage` writes the empty stamp, `{ files: {}, changed: [] }`, when the game has none.

### watchEngine

The editor's dev server also has to notice a new engine: Bun caches nothing across a restart, but a running server keeps the engine bundle it started with. `watchEngine(root, options?)` is the engine watch of [dev](#dev): it takes the fingerprint of the installed engine now (the `id` of `preparePage(...).engine`), watches the engine's folders, its patch and the install root's `package.json` and lock, and 300 ms after the last change reads the fingerprint again. It is sync and scans nothing. An engine run from its sources is not watched.

```ts
// The editor bin, next to preparePage, started with --root games/timber:
const { preparePage, watchEngine } = await import(Bun.resolveSync("@moku-labs/game/cli", root));
const page = await preparePage("games/timber", { agents: ["@moku-labs/editor/agent/page"] });
const engine = watchEngine("games/timber", { onChange: change => change.restart && restartPageServer() });
engine.close(); // when the editor closes the game
```

| Part | What |
|---|---|
| `options.onChange` | Called with `{ before, after, restart }`, two `EngineFingerprint`s. `restart: true` for a new version or dist: the page server must restart. `restart: false` for a patch file that changed while the installed engine did not: the install did not happen yet. Default: the warning lines of `moku-game dev` on the console |
| `options.onError` | Called with `[game] dev: the engine cannot be read (<message>). Waiting for the next change.` when the engine does not resolve during an install. The watch goes on. Default: a console warning |
| `engine.close()` | Stops the watch. A second call does nothing |

It throws the `[game] dev` error of `moku-game dev` when the game does not resolve `@moku-labs/game/hot`.

## A game against the engine working tree

The engine repository carries a recipe for a game that runs on its source instead of the installed package. It is not in the npm package.

```sh
moku-game dev --preload <tree>/scripts/tree/preload.ts --serve-plugin <tree>/scripts/tree/bundle.ts
```

In the engine repository the mini game runs the same way: `bun run mini:dev` serves `tests/fixtures/mini-game`, and `bun run mini:pack` packs it.
