# @moku-labs/game

**A 2D puzzle engine where the game is a graph, and the screen is just an opinion about it.**

You write small nodes and edge tables. The engine runs them, saves on the edges and replays the whole game without a screen. It ships no genre rules.

<br/>

[![npm](https://img.shields.io/npm/v/@moku-labs/game?logo=npm&color=cb3837&label=npm)](https://www.npmjs.com/package/@moku-labs/game)
[![types](https://img.shields.io/badge/types-included-3178c6?logo=typescript&logoColor=white)](#requirements)
[![node](https://img.shields.io/badge/node-%3E%3D24-339933?logo=node.js&logoColor=white)](#requirements)
[![bun](https://img.shields.io/badge/bun-%3E%3D1.4.2-2da44e?logo=bun&logoColor=white)](#requirements)
[![for @moku-labs/core](https://img.shields.io/badge/for-%40moku--labs%2Fcore-0b7285)](https://github.com/moku-labs/core)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue)](./LICENSE)

<br/>

[Why](#why) · [Status](#status) · [Install](#install) · [Quick start](#quick-start) · [Game shell](#game-shell) · [How it works](#how-it-works) · [Plugins](#plugins) · [Docs](#docs)

---

## Why

- **The game is a graph.** Flows are edge tables. Nodes are small functions with plain `await` bodies. One node is active at a time.
- **State commits only on edges.** A node works on drafts. The runner commits them when the node returns an outcome. A node that throws changes nothing.
- **Position is data.** Node path, input and state describe the whole game. Checkpoints, rollback, bookmarks and repro runs come for free.
- **The screen is a projection.** Rendering reads committed state and never owns it. The same game plays whole in plain Bun, with no screen at all.
- **Deterministic by construction.** Time is an input named `now`. Randomness is a saved `rng` stream. A lint rule refuses `Date.now` and `Math.random` in game logic.
- **Data, not classes.** Animations, strings, styles, scenes and effects are frozen data. An AI agent can write them. So can you, on a bad day.

## Status

> [!NOTE]
> **`0.4`: working, still young.** It runs on our machines, two emulators and one very patient fixture game. The API may still change before `1.0`.

| Milestone | What it added |
|---|---|
| V1 | The logic: `time`, `lifecycle`, `model`, `clock`, `flow`. A game plays to the end headless. |
| V2 | The screen: an own small ECS, a lazy Pixi v8 renderer, gestures, typed assets, scenes. |
| V3 | The interface: animations, strings, MSDF text, screens in JSX, sound. |
| V4 | Two doors for the editor: read a running game, drive a dev build. The editor itself lives elsewhere. |
| V5 | Particles, WGSL filters, sprite frames, the production asset pack, a text field, visual tests. |
| V6 | `platform`: Back button, haptics, keep-awake. Filters on WebGL. The game as a Tauri app on iOS and Android. |

Strings are ICU messages with durations, translator notes, a pseudo-locale, and export and import for translators.

Rendering is WebGPU first, with Pixi's WebGL fallback. A device with neither gets an honest "unsupported device" screen.

## Install

```sh
bun add @moku-labs/game pixi.js
```

> [!IMPORTANT]
> Bun only. ESM only. There is no CJS build. `pixi.js` `^8.22.0` is a peer dependency. Screens are `.tsx`, so a game sets `"jsx": "react-jsx"` and `"jsxImportSource": "@moku-labs/game"`.

A game in a native shell adds the optional peers: `bun add @moku-labs/system` for the system plugins and the store save, `bun add -d @moku-labs/native` for the native build. A web-only game installs neither.

## Quick start

A dice game in a folder: one rest node, one working node, one flow, then the game and its page as data.

```ts
// state.ts: bind the helpers to the types of the game
import { defineGame } from "@moku-labs/game";

export const { defineNode, defineFlow } = defineGame<{
  player: { coins: number };
  session: { rolls: number };
  assets: string;
  strings: Record<string, unknown>;
}>();
```

```ts
// flow.ts: nodes and the edge table, checked by the compiler
import { type } from "@moku-labs/game";
import { defineFlow, defineNode } from "./state";

const home = defineNode({ outcomes: { roll: type() }, rest: true, checkpoint: true });

const roll = defineNode({
  outcomes: { done: type() },
  run: ({ player, session, rng, out }) => {
    player.coins += rng.stream("dice").range(1, 6);
    session.rolls += 1;
    return out.done();
  }
});

export const mainFlow = defineFlow("main", {
  nodes: { home, roll },
  start: "home",
  edges: { home: { roll: "roll" }, roll: { done: "home" } }
});
```

A game in two files: `index.ts` is the game as one data object, `config.ts` the page as plain data.

```ts
// index.ts: the game as one data object
import { defineGameApp } from "@moku-labs/game/app";
import { mainFlow } from "./flow";

export default defineGameApp({
  flow: mainFlow,
  safeNode: "home",
  player: { coins: 0 },
  session: { rolls: 0 }
});
```

```ts
// config.ts: the page, as plain data
import type { GameConfig } from "@moku-labs/game/app";

export default { page: { title: "Dice" } } satisfies GameConfig;
```

`page.boot: { image: "assets/boot.png" }` shows a picture from the first paint until the first scene drew, then fades it out; with `frame` and `rect` it stands where the game draws it, and a native build shows the same still before the page exists (Android 11 and later with no system splash; not yet iOS). Every key of `config.ts`: [docs/shell.md](./docs/shell.md).

Tests make the app with `game.headless()` or `game.screen()`, not started, on a fake clock and an in-memory save:

```ts
// game.test.ts: play it with no screen
import { createHeadless } from "@moku-labs/game/testing";
import game from "./index";

const { app } = game.headless();
const run = await createHeadless(app);

await run.walk([{ at: "home", intent: "roll" }, { at: "home", intent: "roll" }]);
app.model.store.snapshot().session; // { rolls: 2 }
```

`bunx moku-game dev` serves it with hot reload on `http://localhost:3000/`. The full version, with a reset node and a vitest file, is in [docs/quick-start.md](./docs/quick-start.md). A bigger game, the merge game, lives in [moku-labs/demos](https://github.com/moku-labs/demos) with its tests.

A game with a screen gets two more things from the package. The body font `fonts/font-body.*` (Pangolin, SIL OFL 1.1) is the default of the built-in text style `body` once copied into `features/ui/assets/`. `moku-game keys` writes the typed asset keys, the manifest and the strings, and `moku-game dev` writes them again when an asset or a strings file is saved. Both are in [docs/quick-start.md](./docs/quick-start.md#a-screen-the-body-font-and-the-asset-keys).

## Game shell

The engine bin `moku-game` serves, builds and packs a game folder. A game writes no page, no server, no bridge and no `bunfig.toml`.

| Path | Holds |
|---|---|
| `index.ts` | `export default defineGameApp({ ... })` |
| `config.ts` | `page`, `native`, `system`, `save`, `assets`: plain data that `satisfies GameConfig` |
| `core/`, `shared/`, `features/`, `plugins/` | The kit, the shared layer, the features (a feature may hold sub-features, `features/episodes/ep01/`), the game's plugins |
| `tests/` | The tests. `tests/scenarios/<name>.ts` are the saves of `?player=<name>` on the dev page |
| `.moku/` | What `moku-game` writes. Add `.moku/` to `.gitignore` |

```json
{
  "scripts": {
    "dev": "moku-game dev",
    "build": "moku-game build",
    "native:ios-sim": "moku-game native build ios --simulator"
  }
}
```

| Command | Does |
|---|---|
| `moku-game dev [--port 3000] [--packed]` | Serves the game with hot reload. Prints the bound URL, also for `--port 0`. On the raw files it runs the scan of `keys` at start and on a save of an asset or a strings file. Restarts its server when the installed engine changes |
| `moku-game build [--out dist/web] [--debug[=full] [--editor host:port\|lan]] [--build-number <n>]` | Packs the assets and builds the page; `--build-number <n>` (an integer from 1 to 2100000000) makes the page read `process.env.MOKU_PUBLIC_BUILD_NUMBER` as `"<n>"`, and `native build --store` passes it; `--debug` adds the editor's page agent (read and cosmetic commands), `--debug=full` every command; `--editor` names where the agent finds the editor (default `127.0.0.1:47600`), `lan` this computer's LAN IPv4 at port 47600 and `lan:<port>` at that port, for a phone on the same Wi-Fi. A debug page is never shipped: a release page that carries the agent is refused |
| `moku-game native build <target> [--simulator] [--debug[=full] [--editor host:port\|lan]]` | Builds the native app: `ios`, `macos`, `android`; `--debug` builds an Android or iOS debug app beside the store app. An iOS debug build for a device exports for `debugging` and then prints the two `xcrun devicectl` lines that install its `.ipa` from `dist-native/ios-debug` on an iPhone by cable |
| `moku-game native build <target> --store --build-number <n>` | A store build: an `.aab` on `android`, an `.ipa` for App Store Connect on `ios`. The version comes from `package.json`, the signing from `native.signing`. Everything wrong is refused at once, before anything compiles |
| `moku-game native build <target> --store --dev --build-number <n> [--editor host:port\|lan]` | The test app of `native.dev`: store-signed, under its own `.dev` id, with the overlay, in `dist-native-dev`; no editor link, unless `--editor` gives one; the link on a dev build is iOS only for now (the build then asks for the local network) |
| `moku-game native build ios --store [--dev] --build-number <n> --upload` | The iOS store build, then the upload of its `.ipa` to App Store Connect with the App Store Connect key of `native.signing.apple`, or of `APPLE_API_KEY`, `APPLE_API_ISSUER`, `APPLE_API_KEY_PATH`; TestFlight shows it after Apple processes it |
| `moku-game native dev <target>` | Runs the native shell on the dev server |
| `moku-game native doctor`, `native clean` | Checks or removes the native project; `clean` also the test and iOS debug projects |
| `moku-game keys [--check]` | Writes `generated/assets.ts`, the strings and `generated/manifest.json` |
| `moku-game pack [--no-cache]` | Packs the assets into `dist/assets` |
| `moku-game visual [--update] [--only <name>] [--no-pixels] [--packed]` | Runs the visual tests of `tests/visual/index.ts` against `tests/visual/baselines/`. The pixel leg runs on a Mac, on a page served for the run. `--packed` runs the pixel leg on `dist/assets` from `moku-game pack` and compares it with the baselines of the sources; it never writes one. Exit 1 when a checkpoint differs or a test logs an error, in either leg, that its `allowErrors` does not list; `--no-log-errors` prints such errors only |
| `moku-game pipelines [--out <file>]` | macOS only. Records the GPU programs of the game in WebKit and writes `generated/pipelines.json`, the file the page compiles in a Worker during the start (F258). It serves its own dev page from `.moku/pipelines/`, opens it with `?record-pipelines` in a small WebKit host (compiled with `xcrun swiftc` into `~/Library/Caches/moku-game/` on first use) and prints `pipelines: <n> programs, <p> before the first screen, <k> KB → generated/pipelines.json`. Exit 3 when no complete recording came in 240 s, exit 1 without a WebGPU device. Ctrl+C or a stop signal stops the WebKit host too, and a host whose run was killed leaves within a second. Run it again after an engine or Pixi update: a file of another engine or Pixi is not used. `moku-game build` checks the file for you (F258): a file that does not parse or was recorded by another engine or Pixi is recorded again first on macOS (`↻ pipelines: recording again (WebKit)…`; a failed recording prints why and the build goes on without the file), and off a Mac a stale file is left out with a warning. A game with no file builds without it and records nothing. Only a fresh file is copied beside the page |

Every command takes `--root <dir>`, `--preload <path>` and `--serve-plugin <path>`.

`config.ts` names the system plugins the page wires, `system: ["lifecycle", "back", "haptics", "keepAwake"]` (`"clipboard"` and `"opener"` carry `app.platform.copy` and `app.platform.open` in the native shell, `"notify"` the local reminders of `app.platform.notify`; and `"purchases"`, which turns on store purchases through Google Play Billing in the native Android build: no page module, the game builds the provider with `storePurchases(table)`), and the save, `save: "memory" | "local" | "store"`. A `system` list and the `"store"` save need the optional peer `@moku-labs/system`; `moku-game native` needs `@moku-labs/native`. The game imports neither. The `native` keys are `name`, `identifier`, `icon`, `targets`, `signing` (`android`, `apple`: env var names and identifiers, never a secret), `ios` (`minimumVersion`, `"26.0"` by default, `infoPlist`, `privacyManifest`) and `dev` (`identifier`, ending in `.dev`, `name`, `icon`: the test app of `--store --dev`). The whole shell is in [docs/shell.md](./docs/shell.md).

## How it works

```mermaid
flowchart LR
  P["Player answer<br/>gate.answer"] --> R["Rest node<br/>waits"]
  W["World event<br/>inbox.post"] --> R
  R --> N["Transit node<br/>works on drafts"]
  N --> E["Edge<br/>commit, journal, flow:edge"]
  E --> R
  E --> M["model<br/>committed state and save"]
  M --> S["Screen<br/>projection, JSX"]
  classDef u fill:#0b7285,stroke:#08525f,color:#fff;
  classDef m fill:#1864ab,stroke:#0d3d6e,color:#fff;
  class P,W,S u
  class R,N,E,M m
```

A rest node waits. A player answer comes through the gate. A world event comes through the inbox. Nothing else moves the graph.

| Term | Meaning |
|---|---|
| Node | `defineNode({ input?, outcomes, run })`. Returns `out.name(data)`. |
| Rest node | `rest: true`. The graph waits here. Entering it marks a rest point. |
| `checkpoint` | A rest node where the journal is compacted. `safeNode` points at one. |
| `barrier` | The save is written durably after this node. Rollback cannot cross it. |
| Flow | `defineFlow(id, { nodes, start, edges })`. A flow with `outcomes` is a node of another flow. |
| Edge target | A node name, `exit("outcome")` to leave a sub-flow, or `to("node", mapper)`. |
| Slot | `slot("name")`, or `slot("name", { shop: type<{ tab: string }>() })` with named outcomes. Features contribute sub-flows to it with `contribution(slot, { flow, order })`. A contribution that exits a declared outcome leaves the slot at once through the slot's edge. |
| Feature | `defineFeature(name, { nodes?, flows?, contribute?, features? })`. A plugin that adds to the graph. `features` declares the sub-features of the feature; `flattenFeatures` turns the tree into the plugin list. |
| Effect | `await fx(descriptor)` for awaited effects, `fx.emit(hint(...))` for cosmetic ones. |
| Transition | Rest node to rest node, as one transaction. An error rolls back and retries. |

The full contract, with the node context, `over` and `inbox`, is in [docs/quick-start.md](./docs/quick-start.md#the-contract).

## Plugins

Six logic plugins run in every app. The nine screen plugins come as one list, `screen`. Three more are opt-in.

```ts
createApp({ plugins: [...screen, effectsPlugin, audioPlugin, platformPlugin] });
```

| Plugin | Set | What it does |
|---|---|---|
| [`time`](./src/plugins/time/README.md) | logic | One frame loop, six phases, `step` for tests |
| [`lifecycle`](./src/plugins/lifecycle/README.md) | logic | A stack of pause reasons |
| [`model`](./src/plugins/model/README.md) | logic | Player and session state, the save, `rng` streams, migrations |
| [`clock`](./src/plugins/clock/README.md) | logic | Trusted `now()` and timers stored as moments |
| [`flow`](./src/plugins/flow/README.md) | logic | The graph: runner, gate, inbox, effects, features |
| [`save`](./src/plugins/save/README.md) | logic | `reset`: start over on a new player, a fresh seed and id |
| [`world`](./src/plugins/world/README.md) | screen | A small ECS and projections from committed state |
| [`renderer`](./src/plugins/renderer/README.md) | screen | Pixi v8, loaded lazily, synced from the ECS |
| [`input`](./src/plugins/input/README.md) | screen | Gestures as data: tap, press, drag, swipe |
| [`assets`](./src/plugins/assets/README.md) | screen | Manifest, load tiers, typed keys, the production pack; bundles per feature and sub-feature, `release: "leave"`, `mipmaps`, `drawn` (a picture packed at the size it is drawn at), `astc` (a picture also packed as ASTC 4×4 KTX2 for a phone, WebP elsewhere; needs ARM astcenc, or `--no-astc`) |
| [`scenes`](./src/plugins/scenes/README.md) | screen | A scene as a declaration: bundle, `bundles(state)`, layers, music |
| [`anim`](./src/plugins/anim/README.md) | screen | Choreography as data: tweens, timelines, motions |
| [`i18n`](./src/plugins/i18n/README.md) | screen | Strings as data, ICU messages, compiled per locale; a sub-feature's strings travel with its bundle |
| [`text`](./src/plugins/text/README.md) | screen | MSDF text, styles, inline tags and icons |
| [`ui`](./src/plugins/ui/README.md) | screen | Screens in JSX, Yoga layout, popups, styles |
| [`effects`](./src/plugins/effects/README.md) | opt-in | Particles and filters as components, WGSL and GLSL; the effect set `Flash`, `Grade`, `Vignette`, `RevealLine`, `RevealRound`, `Dissolve`, `Shine`, `Aura`, `Fold`, `Bloom`, `Pixelate`, `GradientMap`, `Wave`, `Mirror`, `Shadow` ready to list ([set](./src/plugins/effects/set/README.md)) |
| [`audio`](./src/plugins/audio/README.md) | opt-in | Music and sound effects on three buses |
| [`platform`](./src/plugins/platform/README.md) | opt-in | The phone: Back button, haptics, keep-awake; `open(url)` for `https:` and `mailto:`, `copy(text)`; `languages()`, the phone's language list; `device()`, its model and RAM |

`log` and `env` come from [`@moku-labs/common`](https://github.com/moku-labs/common). The dependency graph and every root export are in [docs/plugins.md](./docs/plugins.md).

### Scale on one axis

`Transform` takes `scaleX` and `scaleY` on top of `scale`: a view is drawn `scale × scaleX` wide and `scale × scaleY` tall, and a view that sets neither is drawn as it always was. A style, a tween, a segment and a motion loop take them like `scale`. A missing factor counts as 1, so a tween of `scaleX` starts from 1.

```tsx
// A ribbon that unfurls from its left edge: it starts almost flat and a tween brings `scaleX` to 1.
<stack key="ribbon" style={{ origin: "topLeft", scaleX: 0.01 }} />;
view.tween(Transform, { scaleX: 1 }, { ms: 260, segments: [{ at: 0.65, to: { scaleX: 1.08 } }, { at: 1, to: { scaleX: 1 } }] });
```

### Entry points

| Import | Runs in | For |
|---|---|---|
| `@moku-labs/game` | anywhere | The engine: plugins, helpers, components |
| `@moku-labs/game/app` | anywhere | `defineGameApp`, `startMoment` and the types of `index.ts` and `config.ts`. See [The game shell](./docs/shell.md) |
| `@moku-labs/game/app/page` | the browser | `startPage`, the page the generated `.moku/main.ts` calls |
| `@moku-labs/game/app/system` | the browser, the native shell | The system shell over the optional peer `@moku-labs/system` |
| `@moku-labs/game/cli` | Node and Bun | `runCli`, the bin `moku-game`; `preparePage`, the dev page for the editor; `watchKeys`, which keeps `generated/` fresh next to it |
| `@moku-labs/game/testing` | anywhere | Headless and isolated games, the fake clock, the in-memory save |
| `@moku-labs/game/visual` | Node and Bun | Visual tests: baselines of state, describe and pixels |
| `@moku-labs/game/assets` | Node and Bun | Asset keys, the manifest, strings, the pack |
| `@moku-labs/game/inspect` | anywhere | Read a running game |
| `@moku-labs/game/control` | dev builds | Drive a running game |
| `@moku-labs/game/hot` | the Bun dev server | The Bun plugin that hot swaps views. `moku-game dev` lists it. See [Hot swap](./docs/hot-swap.md) |
| `@moku-labs/game/lint` | oxlint | The game lint rules, as an oxlint JS plugin |
| `@moku-labs/game/project` | Node and Bun | Where every engine id of a game is defined, line fresh at the call. The bin `moku-game-index`. See [Project index](./docs/project-index.md) |
| `@moku-labs/game/jsx-runtime`, `/jsx-dev-runtime` | anywhere | The JSX runtime. A game never imports it by hand. |

### Purchases

`storePurchases` is a provider, not a plugin: the game keeps its own `purchases` plugin and takes the store from the root `@moku-labs/game`. The table maps each game id to one store id, the same in Google Play and the App Store, and a kind (`consumable` or `once`).

```ts
import { storePurchases, type PurchasesTable } from "@moku-labs/game";

const table = {
  c100: { store: "crystals.100", kind: "consumable" },
  starter: { store: "offer.starter.v2", kind: "once", deprecated: ["offer.starter"] }
} satisfies PurchasesTable;
const provider = storePurchases(table, { warn: (message, detail) => log.warn(message, detail) }) ?? unavailableStore; // null in the browser
```

- **The table is checked on every platform.** A store id, and each id in `deprecated`, matches `STORE_ID_PATTERN` (`/^[a-z][a-z0-9_.]{0,39}$/`) and is used once across the table, and each kind is known; otherwise `storePurchases` throws with one line per problem, in browser dev too. `validatePurchasesTable` gives the lines without throwing.
- **The provider speaks game ids.** `products`, `buy` (`"started" | "deferred" | "cancelled" | "failed"`), `pending`, `onDelivered` and `finish(transactionId)`. `products` and `pending` never reject; delivery is at least once (see below), and deliveries made while nobody listens wait for the next listener. `buy` has no timeout: the store sheet waits for the player, and a timeout would answer `"failed"` for a payment that may still complete.
- **A listener that throws loses nothing.** Every `onDelivered` listener is called, also after one threw; the throw goes to `warn`. A delivery every listener threw on stays first in the queue and goes to the next listener that subscribes.
- **One provider per shell.** A second `storePurchases` over the same shell with an equal table answers the same provider, so a page has one window listener and one set of delivered transactions; another table throws. Make one provider and share it.
- **A removed product moves to `deprecated`, never out of the table.** A paid purchase under a store id the table lacks cannot reach the game, so it is never finished: Google Play refunds it after 3 days, the App Store keeps it in the queue for good. The provider tells `warn` (`"purchases: store id not in the table"`, once per store id) and skips it. A row's `deprecated` maps the old id to the row's game id, and `finish` uses the row's kind.
- **The delivered set lives in memory only.** After a relaunch an unfinished purchase is delivered again, so delivery is at least once: the game grants by `transactionId` and keeps the ids it granted in its save.
- **The 24 h hold.** A deferred purchase (iOS Ask to Buy) that only the shell's journal knows stays in `pending()` for `holdMs` (`DEFAULT_HOLD_MS`, 24 h), so the shop does not sell it twice; a pending purchase the store lists, and a paid one not yet finished, stay as long as they exist. The hold ends early when the purchase arrives (a delivery or a paid record of the same product, at or after the journal record's `since`), and a journal record dated more than `holdMs` ahead (a clock set back) has expired too.
- **Do not turn on multi-quantity in Play Console.** A purchase is one unit: the shell does not read `quantity`, so a player who buys three gets one.
- **Kind `once` is not ready yet.** Google Play keeps listing an acknowledged purchase, and `records()` does not say "acknowledged", so after a relaunch it is delivered again and stays in `pending()` for good. `storePurchases` tells `warn` the `once` rows. This is fixed before the first `once` product ships; until then make every product `consumable`.
- **Shell contract v1.** `__MOKU_NATIVE__` of `version: 1` with `purchases.products(storeIds)`, `buy(storeId, kind)`, `records()` and `finish(transactionId, kind)`, and the window event `moku-native:purchase` (`detail: { store, transactionId }`). A record is `{ store, state: "pending" | "purchased", transactionId, since, source: "store" | "journal" }`. Native deletes the journal record of a deferred purchase when the purchase arrives; the engine does not rely on it. A shell that lacks any of it counts as no shell.

### Lint for games

`@moku-labs/game/lint` is an oxlint JS plugin, `moku-game`. It checks the engine rules in a game: lazy Pixi and Yoga, no native package in the logic, the editor only in dev files, no module-scope state, determinism, pure rules and JSX keys the project index can follow. Four layout rules check a game on the layered layout: the order of the layers, the doors of the features at any depth, the sub-features a feature declares and the suffix of each test file. Eleven rules in all; a flat game lints exactly as in 0.14.12.

```json
// .oxlintrc.json
{
  "jsPlugins": ["@moku-labs/game/lint"],
  "rules": {
    "moku-game/lazy-imports": "error",
    "moku-game/native-imports": "error",
    "moku-game/dev-imports": "error",
    "moku-game/no-module-state": "error",
    "moku-game/determinism": "error",
    "moku-game/rules-siblings": "error",
    "moku-game/static-keys": "error",
    "moku-game/layer-imports": "error",
    "moku-game/feature-door": "error",
    "moku-game/sub-features": "error",
    "moku-game/test-suffix": "error"
  }
}
```

Each rule takes `{ "files": [...], "ignores": [...] }`. `layer-imports`, `feature-door`, `sub-features` and `rules-siblings` also take `root` and `tsconfig`; `test-suffix` takes `root` and `suffixes`. The defaults follow the layout of a game. See [Lint for games](./docs/lint.md).

## Docs

| Page | What is inside |
|---|---|
| [Quick start](./docs/quick-start.md) | The full dice game, step by step |
| [The game shell](./docs/shell.md) | `defineGameApp`, `config.ts`, the page, the save, system and native, the `moku-game` commands |
| [Plugins](./docs/plugins.md) | The dependency graph, the plugin table, every root export |
| [Interface in JSX](./docs/jsx.md) | Tags, components, styles, popups |
| [Doors for the editor](./docs/doors.md) | `/inspect` and `/control`, base sources and commands |
| [Hot swap](./docs/hot-swap.md) | Save a view, see it in the running page, no reload |
| [Events](./docs/events.md) | Every event and its payload |
| [Configuration](./docs/configuration.md) | Every config field and its default |
| [Lint for games](./docs/lint.md) | The `moku-game` oxlint rules, their options and defaults |
| [Project index](./docs/project-index.md) | `openProject`, the key scheme, `find` and `watch`, the `moku-game-index` bin |
| [Testing](./docs/testing.md) | `game.headless()` and `game.screen()`, headless, isolated and visual tests, all scripts, test layout, lint rules |
| [`llms.txt`](./llms.txt) | The engine in one page, for an AI that writes a game |

Each plugin has its own README, linked in the table above. The kernel is specified in the [Moku Core specification](https://github.com/moku-labs/core/tree/main/specification).

## Development

```sh
bun run build            # tsdown into dist/
bun run typecheck        # tsc --noEmit
bun run lint             # biome check . && eslint .
bun run test             # vitest, unit and integration
bun run test:coverage    # with the 90% threshold
bun run validate         # publint and attw
bun run mini:dev         # moku-game dev of the mini game of tests/fixtures
bun run mini:pack        # moku-game pack of the mini game
bun run mini:visual      # visual tests of the mini game
bun run release          # moku-release
```

Every script is in [docs/testing.md](./docs/testing.md#scripts).

### Hot swap

A save of a view file swaps it in the running page, with the same state. `moku-game dev` lists the plugin in the bunfig it writes, so a game sets nothing. A game with a server of its own lists it in its `bunfig.toml`:

```toml
[serve.static]
plugins = ["@moku-labs/game/hot"]
```

A save of a logic file reloads the page. What swaps and what reloads: [docs/hot-swap.md](./docs/hot-swap.md).

## Requirements

- **Node `>= 24`** and **Bun `>= 1.4.2`**. Use `bun` only.
- **TypeScript** in strict mode, with `exactOptionalPropertyTypes` and `noUncheckedIndexedAccess`.
- **`pixi.js` `^8.22.0`** as a peer dependency. `playwright-core` for visual tests, `sharp` for the asset pack, `typescript` for the project index, `@moku-labs/system` for the system shell and `@moku-labs/native` for the native build are optional peers. `yoga-layout` is loaded lazily by `ui`. The string compiler uses `@formatjs/icu-messageformat-parser` at build time only.
- **[`@moku-labs/core`](https://github.com/moku-labs/core)** is the kernel. **[`@moku-labs/common`](https://github.com/moku-labs/common)** brings `log` and `env`.

## License

[MIT](./LICENSE) © [moku-labs](https://github.com/moku-labs)
