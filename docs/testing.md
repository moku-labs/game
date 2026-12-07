# Testing

Headless tests, visual tests, the test layout of this repository and its lint rules.

## The apps of a game

A test makes its app from the game's `index.ts`. `game.headless()` composes the logic only; `game.screen()` composes the screen set, the features and the game's plugins. Both return `{ app, clock, provider }`, the app not started, on a fake clock at `startMoment` and a fresh in-memory save unless a seam passes one. See [The game shell](./shell.md#tests-gameheadless-and-gamescreen).

```ts
// a test of the mini game in tests/fixtures/mini-game
import { createHeadless } from "@moku-labs/game/testing";
import game from "../../index";
import ready from "../scenarios/ready";

const { app } = game.headless({ seed: 7, player: ready(1_000_000).player });
const run = await createHeadless(app);

run.state().path; // "home"
app.model.store.snapshot().player; // { count: 3 }
await run.stop();
```

`app.model.store.snapshot()` of `game.headless()` and `game.screen()` is typed by the game's player
and session (`WithGameState` of `@moku-labs/game/app`): `snapshot().player.count` is a `number`, and a
field the player does not have is a compile error. A game's own `playerOf`/`sessionOf` casts can go.

A screen test passes the parsed manifest and a file seam, `game.screen({ manifest, io }).app`. Without a mount the renderer is inert, so it runs in plain Bun.

## Testing entry

`@moku-labs/game/testing` re-exports the headless helpers, the isolated feature tests and `fakeFx`, the `fx` of a node context for a unit test. It imports no `node:` module, so a test that runs in a browser can import it. The visual tests live in `@moku-labs/game/visual`, see [Visual tests](#visual-tests).

| Export | Signature | Purpose |
|---|---|---|
| `createHeadless` | `(app: HeadlessApp) => Promise<HeadlessGame>` | Sets flow mode `"fast"`, starts the app, starts `flow.run()` unless the app already did, and waits for the first rest point |
| `runRepro` | `(app: HeadlessApp, repro: Repro) => Promise<ReproResult>` | Restores a state and a checkpoint, then walks a route |
| `stepFrames` | `(app: HeadlessApp, count: number, deltaMs: number) => void` | Calls `app.time.step(deltaMs)` `count` times |
| `fakeClock` | `(start = 0) => FakeClock` | A `ClockSource` with `advance(ms)` and `set(moment)` |
| `memory` | `(fixture?: { state: SaveDoc; version: number }) => PlayerStateProvider & { calls: ProviderCall[] }` | In-memory save provider. It keeps what it was committed and records every call |
| `saveOf` | `(player: Json, seed?: number) => SaveDoc` | Builds a save document for a fixture |
| `isolate` | `(feature: FeaturePlugin, options: IsolateOptions<Nodes>) => (seams?: IsolateSeams) => App` | Composes one feature with the shared layer and nothing else of the game. Returns a factory of apps, not started. See [Isolated feature tests](#isolated-feature-tests) |
| `fakeFx` | `(options?: FakeFxOptions) => FakeFx` | The `fx` of a node context for a test that calls `node.run(context)` itself. Records `awaited`, `started` and `emitted`; `options.answer(descriptor)` answers an awaited effect; `options.path` names the node in a refused `fx.start` |
| `stub` | `(outcome: string, payload?: Json) => Stub` | Replaces a node or a sub-flow of the isolated flow: it ends at once with this outcome and payload |

A `HeadlessGame` has `walk(route)`, `answer(answer)`, `state()`, `history()` and `stop()`. The types `HeadlessApp`, `HeadlessGame`, `Repro`, `ReproResult`, `IsolateOptions`, `IsolateSeams`, `Stub`, `StubsOf`, `FakeFx` and `FakeFxOptions` come from the same entry.

### Isolated feature tests

`isolate(feature, options)` plays one feature without the rest of the game. It composes `options.shared` and the feature as `logicOnly`, then `options.plugins`. The feature's flow becomes a node of a harness main flow `isolated`. Each node listed in `stubs` is replaced by a stub that ends with the given outcome.

```ts
// features/board/__tests__/fixtures/board-only.ts
export const boardOnly = isolate(boardFeature, {
  shared: sharedLayer,
  flow: boardFlow,
  stubs: { settings: stub("closed"), energy: stub("later"), giveToOrder: stub("orderComplete", { rewardId: "r1" }) },
  player: fresh
});

// features/board/__tests__/isolated/tap.isolated.ts
const game = await createHeadless(boardOnly({ player: { ...fresh, energy: 0 } }));
await game.walk([{ at: "board/awaitIntent", intent: "tap" }]); // noEnergy, the stubbed energy ends with later
game.state().path; // "board/awaitIntent"
await game.walk([{ at: "board/awaitIntent", intent: "give" }]);
game.state().path; // "exited": the flow left with orderComplete { rewardId: "r1" }
await game.stop();
```

| Option | Default | What |
|---|---|---|
| `flow` | required | The feature's flow |
| `as` | `flow.id` | The key the game's main flow holds the flow under. The harness uses it as the node name, so paths read as in the game: `as: "info"` for `info: infoFlow` gives `info/show` |
| `shared` | none | The shared layer, composed as `logicOnly` before the feature |
| `stubs` | `{}` | Node name of `flow` to `stub(outcome, payload?)` |
| `plugins` | `[]` | More plugins the feature needs headless |
| `player` | required | The player a new save starts from |
| `session` | `{}` | The session at start |
| `seed` | `1` | The rng seed |

The factory takes the seams of one app: `player`, `session`, `seed` and `clock`, for example `boardOnly({ clock: fakeClock(1_000_000) })`. They win over the options.

- **Exits.** For a flow with outcomes, every exit lands on the rest node `exited`. The journal keeps the outcome and its payload. `{ at: "exited", intent: "again" }` enters the flow once more. A flow without outcomes gets no `exited` node.
- **A node that is not stubbed runs for real.** That holds for the flow of another feature too: the board reaches `settingsFlow` by object, so it runs although the settings feature is not composed. Stub what the test does not want to run.
- **A stub is a sub-flow.** It holds one transit node `end` with the input and outcomes of the replaced node. So a route may still substitute it for one visit: `{ at: "board/energy", result: { outcome: "watch" } }`.
- **A checkpoint compacts `history()`.** After the walk returns to a checkpoint the journal starts again there. Assert on `state()`, on the bookmark, or on the `flow:edge` events of a plugin passed in `plugins`.
- **Typed stubs.** A stub key that is not a node of the flow, and an outcome the node does not declare, are compile errors. `isolate()` refuses them at run time too: `[game] isolate: no node "enrgy" in flow "board".` and `[game] stub at "energy" ends with "done", which "energy" does not declare.`
- **Typed snapshot.** The types of `player` and `session` type the app's `model.store.snapshot()`, inferred, as `game.headless()` does: `homeOnly().model.store.snapshot().player.count` is a `number`, and a field the player lacks does not compile. A `Model.Json` player or session reads `Model.Json`. No cast in the test.
- **Names.** A feature and a flow share one namespace: name the feature `boardScreen` when its flow is `board`. With stubs the flow is rebuilt, so `describe()` names no owner feature for its nodes.

## Visual tests

`@moku-labs/game/visual` re-exports the visual tests. Its runner reads and writes baseline files, so it runs in node and bun only.

| Export | Signature | Purpose |
|---|---|---|
| `defineVisualTest` | `(name: string, test: { start: VisualStart; steps: readonly VisualStep[]; webgl?: boolean; allowErrors?: readonly AllowedError[] }) => VisualTest` | A visual test as frozen data: where it starts, its steps, whether it also runs in the WebGL leg, and the log errors it may log |
| `runVisualTests` | `(setup: VisualSetup, tests: readonly VisualTest[], options?: VisualOptions) => Promise<VisualReport>` | Plays the tests and compares every checkpoint with its baseline files |
| `parseVisualArgv` | `(argv: readonly string[]) => { update?; pixels?; packed?; verifyFrames?; logErrors?; only?; dir?; renderer? }` | Reads `--update`, `--no-pixels`, `--pixels`, `--webgl`, `--packed`, `--no-verify-frames`, `--no-log-errors`, `--only <name>` and `--dir <path>` from a command line. `--pixels` runs the pixel leg off a Mac too; the last of `--pixels` and `--no-pixels` wins. `--webgl` runs only the tests with `webgl: true`, on the page with `?renderer=webgl`: such a test writes its picture to `screen.webgl.webp` and shares `state.json` and `describe.json` with the WebGPU leg |

The types `VisualTest`, `AllowedError`, `LoggedError`, `VisualStart`, `VisualStep`, `VisualSetup`, `VisualApp`, `VisualPage`, `VisualOptions`, `VisualRenderer`, `VisualTolerance`, `VisualReport`, `VisualTestResult` and `CheckpointResult` come from the same entry.

A visual test is data: where the game starts, then steps. A step is a `/control` command by its short name (`answer`, `tap`, `drag`, `key`, `fill`, `walk`, `restore`, `step`, `pause`, `resume`, `reducedMotion`) with that command's input, or a checkpoint. A checkpoint lands every motion (`anim.finishAll()`) before its snapshot. `{ checkpoint: "name", finish: false }` does not: the snapshot shows the motions where the same frames left them in both legs, so a hint that fades out at the end of its animation is still on it.

```ts
// tests/visual/reward-popup.visual.ts
import { defineVisualTest } from "@moku-labs/game/visual";

export const rewardPopup = defineVisualTest("reward-popup", {
  start: { player: fixtures.ready, checkpoint: "home" },
  steps: [
    { tap: { key: "play" } },
    { answer: { intent: "deliver", payload: { orderId: "o1" } } },
    { checkpoint: "open" },
    { tap: { key: "claim" } },
    { checkpoint: "claimed" },
    // The toast fades out at the end of its animation: caught while it still shows.
    { checkpoint: "toast", finish: false }
  ]
});

// tests/visual/run.ts, `bun tests/visual/run.ts --update`
const report = await runVisualTests({ app: () => game.screen({ manifest, io }).app, page: { url: "http://localhost:3000/" } }, [rewardPopup]);
process.exitCode = report.ok ? 0 : 1;
```

A game runs its visual tests with the bin, no script of its own: `moku-game visual`. It reads `tests/visual/index.ts`, whose default export is the two arguments of `runVisualTests`, `{ app: VisualSetup, tests }`, and keeps the baselines in `tests/visual/baselines/`. When the pixel leg runs and no `--url` is given, it writes its own page into `.moku/visual/`, runs Bun again under that page's bunfig as `dev` does, so `--serve-plugin` and `--preload` apply, and the child serves the page on a free port and stops it after; the page of `dev` and of the editor stays as it is. The exit code is 1 when a checkpoint differs. See [the shell](./shell.md#visual).

```ts
// tests/visual/index.ts of a game, run with `moku-game visual`, `moku-game visual --update --only reward-popup`
export default { app: { app: () => game.screen({ manifest, io }).app }, tests: [rewardPopup] };
```

A checkpoint settles the motions (unless it says `finish: false`) and saves three baseline files next to the test: `<dir>/<test>/<checkpoint>/state.json`, `describe.json` and `screen.webp`. A missing file is written; `--update` rewrites them; any other file is compared. The headless leg plays every test in plain Bun and compares `state.json` and `describe.json` exactly, so it runs in `bun run test`. The pixel leg plays the same steps on the dev page in Chrome with WebGPU, or with WebGL under `--webgl`, on a Mac only, and compares `screen.webp` with a tolerance; a pixel difference with the same state and describe is reported as a rendering regression. The pixel leg also turns on `renderer.sync.debug.verifyFrames` through the door `game.debug`: every frame the renderer skips (`renderer.onDemand`) is compared with the same frame drawn live, and the first `renderer:missed-frame`, `renderer:missed-mark` or `renderer:stale-picture` the page logs fails the step it happened in, as does the first `effects:broken`, `renderer:warm-failed` or `renderer: pixel read failed` (one logged while the page loaded fails the start); `--no-verify-frames` leaves the check off. `--packed` runs the pixel leg on `dist/assets` from `moku-game pack` and compares it with the baselines of the sources; it never writes one. Build the pack first: `moku-game pack && moku-game visual --packed`. A packed run refuses `--update`, `--url` and `--no-pixels`, a missing baseline fails the test, and a difference goes to `screen.packed.actual.webp`. The page is the contract: a dev build that sets `globalThis.game` to the app and `globalThis.doors` to `{ read, watch, sources, run, commands }`. No CI job runs pixels.

#### The log

A test fails on an error-level log entry (`log.error`) of the headless leg, from the fresh app to its stop, and of the page in the pixel leg, from its load to its last step. A warning does not fail it. The errors do not end the test: the checkpoints after them are compared as always, and the messages come after the lines of the test. Equal entries of one place are one line with a count. The run goes red also with `--update`, which writes the files as before. An error both legs logged at the same place is listed once, as the headless leg's; an error only the page logged has `the page, ` before its place. The page's uncaught errors and its console are not read by this check. The frame check of the pixel leg (`verifyFrames`) is apart from it: it ends the test at the step. A line it stops at that is itself an error (`effects:broken`, `renderer: pixel read failed`) is also listed here, and `allowErrors` does not let that test pass.

```
[game] Visual test "visitors-strip-staff-ready" logged 2 errors.
  step 4 (answer): anim:target-missing {"projection":"board.items","key":"c300"}
  the page, step 4 (answer): anim:target-missing {"projection":"board.items","key":"c301"}
  Fix the cause, or list the error in allowErrors of the test.
```

`allowErrors` lists the errors a test may log, each with its `why`. `data` matches a part of the entry's data, deep, as `log.expect().toHaveEvent` does; without it every entry of the event is allowed. An empty `event` or `why` is refused. The list covers both legs. An entry neither leg logged fails the test too, so the list shrinks when the cause is gone; a test that ended early in either leg is not asked. With `--no-pixels` only the headless leg runs, so an entry that only the page logs counts as never logged there.

```ts
export const strip = defineVisualTest("visitors-strip-staff-ready", {
  start: { player: fixtures.ready, checkpoint: "home" },
  steps: [{ answer: { intent: "staff" } }, { checkpoint: "ready" }],
  allowErrors: [
    { event: "anim:target-missing", data: { key: "c300" }, why: "the strip is rebuilt while the card flies" }
  ]
});
```

`VisualTestResult.log` holds `{ errors, unused }` when one of them is not empty. `--no-log-errors` (`logErrors: false`) prints the same messages and fails nothing.

#### Pixels

The pixel leg runs on a Mac only. `pixels` is on by default when the setup has a `page` and the platform is `darwin`, and off everywhere else. No CI job runs it: a Linux runner has no WebGPU worth trusting.

- **`playwright-core`** is an optional peer dependency. The leg loads it with a dynamic import, so a game that never runs pixels never installs it. Add it with `bun add -d playwright-core`. Without it the run stops with "The pixel leg needs playwright-core"; `--no-pixels` runs the headless leg alone.
- **The browser.** `page.browser` when the setup names one (`{ channel }` or `{ executablePath }`). Otherwise Playwright's own Chromium, whose version `playwright-core` pins, so a Chrome update never moves the baselines: install it with `bunx playwright-core install chromium`. Otherwise the system Google Chrome. Chrome starts with WebGPU on Metal; a page that draws with a renderer other than the requested one fails the leg.
- **The page.** 390 CSS px wide at a device scale of 2, as tall as the game's inert frame: 520 for a 4:3 portrait game, so `screen.webp` is 780 × 1040.
- **Game time.** The leg drives the clock itself, so two runs draw the same pixels: a dash phase, a pulse or a particle reads the same time. It waits until the page has loaded what it asked for (no request for half a second), runs `pause`, then steps the game to 5 s of game time, the last frame shorter so it lands exactly. From there every frame of the restore, of every settle and of a checkpoint is a `step` of 1000/60 ms, the frame of the headless leg; the browser's own frames move no game time. A gate whose `ready` the assets still owe is no rest (F248): while a warm of a cold window's bundles loads, the settle steps no frame and waits in real time, at most 15 s, then fails naming the bundles; the upload and the wait for the warm view step frames as usual until the gate takes its edge, so every run reaches the next rest on the same frame. It reads the dev source `game.warming`. After a stepped frame the leg waits for the browser's next frame only while the assets owe a `ready`; otherwise it yields one task (F311), since a paused game moves nothing in a browser frame. The picture is the stage after the last stepped frame. A `resume` step hands the clock back to the browser.
- **The clock.** The headless leg runs on the fake clock of its app (`startMoment` for `game.screen()` and `game.headless()`), which stands still: stepped frames move game time, not `clock.now()`. The pixel leg reads that moment from `setup.app()` and puts it on the page before it loads; the dev page then runs on a fake clock standing at the same moment instead of the device clock. A timer of the model (an energy refill `at`, a cooldown) is in the same state in both legs and in the baselines.
- **The picture.** The page takes `game.renderer.capture()` and reads its `png`, a PNG data URL. Lossless WebP: the page encodes it with `convertToBlob({ type: "image/webp", quality: 1 })`, which Chrome encodes without loss, so the baseline holds the captured pixels exactly.
- **`--update`** rewrites `state.json`, `describe.json` and `screen.webp` of every test it runs. A pixel difference writes `screen.actual.webp` and `screen.diff.webp` beside the baseline, red where a pixel differs. Git ignores both.
- **Git LFS.** A game that keeps its pictures in Git LFS holds pointer files until `git lfs pull`. The leg checks the picture baselines of the tests it runs before Chrome starts and refuses the first pointer by name; `--update` reads no baseline and is not refused.
- **Times (F311).** After each test the leg prints where its time went, and the sum of the leg last: `home: 8.0 s · open 2.5 · commands 0.5 · 285 steps 0.4 · frames 4.0 · loads 0.0 · capture 0.3 · compare 0.1 · calls 0.2`. `open` is a fresh context and page up to the first gate, `commands` the commands' own work, `steps` the stepped frames, `frames` the yields after them, `loads` the waits for a warm, `capture` the pictures and the state read, `compare` the baselines, `calls` the rest, the calls between Bun and the page. The same numbers are `timings` of each test in the report, and their sum is `report.timings`.
- **Tolerance.** A pixel differs when one of its channels moves by more than 24. A checkpoint differs when more than 0.1% of its pixels do, 1.5% in a `--packed` run: the compression of the pack moves up to 1.3% of a screen the sources draw the same, more on a screen full of item art. Both are `tolerance` in the options, which a packed run keeps when given.

The mini game keeps its visual tests in `tests/visual/`: one `*.visual.ts` per test, the list in `tests.ts`, the script in `run.ts` and the baselines next to them. The script imports the runner from `src/visual`, so a stale `dist/` never writes baselines. `bun run test` runs the headless leg through `tests/integration/visual-headless.test.ts`. The engine commits the headless baselines only, `state.json` and `describe.json`; the pixel baselines of a real game live with the game, as in the merge game of [moku-labs/demos](https://github.com/moku-labs/demos). The pixel leg plays on the dev page of `moku-game dev`; `bun run mini:visual` starts it on a free port and stops it at the end:

```sh
bun run mini:visual                                  # compare with the baselines
bun run mini:visual --no-pixels --update             # write the headless baselines again
bun run mini:visual --only info-popup --no-pixels    # one test, headless only
bun run mini:visual --url http://localhost:3000/     # a page already served by bun run mini:dev
```

The exit code is 1 when a checkpoint differs. The same tests run through the bin with `tests/visual/index.ts`: `bun tests/fixtures/moku-game.ts visual --root tests/fixtures/mini-game --tests tests/visual/index.ts --dir tests/visual --no-pixels`; `tests/integration/app-visual.test.ts` runs it headless.

### The overdraw heat map

A debug or dev build draws its overdraw with `app.renderer.sync.debug.overdraw(true)`, or the door `game.debug { overdraw: true }` from the editor: a pixel's brightness counts the layers drawn there, 1/16 white a layer and white at sixteen. While it is on every frame is drawn (also with `renderer.onDemand`), kept pictures draw live and filters are off, so the map shows what a frame would draw without them; between frames the tree is the game's, and off draws the game again from the next frame. A texel a texture leaves transparent counts nothing. The map exists on the canvas alone: `renderer.capture()` and a checkpoint's `screen.webp` render the game, never the map. The performance log marks the frames (a `debug` event, `header.debug.overdraw`), so a recording made with the map on is not read as real cost.

The engine's own browser leg proves it on the real GPU: `bun tests/visual/overdraw.visual.ts` stacks three white sprites with three tints from the left edge of a 480 × 640 page and reads the canvas from Chrome's screenshot, on WebGPU and on WebGL. The strip under three sprites must be three times as bright as the strip under one, flat grey whatever the tints (`[[45,45,45],[30,30,30],[15,15,15]]`), and the tints must come back when the map is off. It exits 1 when a run fails, like `bun tests/visual/kept-pictures.visual.ts`.

`bun tests/visual/hud-under.visual.ts` proves `Overlay({ hud: "under" })` the same way, on WebGPU and on WebGL: under an overlay with `dim: 0.82, dimColor: 0x1e161a` a white HUD square reads `rgb(71, 64, 67)`, the white veiled like the scene beside it (`c·(1−a) + d·a`), the overlay's panel keeps its own colour, and with `hud: "all"` the square is white again. It exits 1 when a run fails.

The test of the browser leg itself opens a real Chrome only on request: `MOKU_VISUAL_BROWSER=1 bunx vitest run tests/unit/visual/browser.test.ts`. It also proves the WebP is lossless: random opaque pixels come back byte for byte. Without the variable it skips with its reason, so `bun run test` opens no browser.


## Scripts

```sh
bun run build              # build with tsdown: dist/index.mjs, testing.mjs, app.mjs, app/page.mjs, app/system.mjs, cli.mjs, visual.mjs, assets.mjs, inspect.mjs, control.mjs, hot.mjs, lint.mjs, project.mjs, jsx-runtime.mjs, jsx-dev-runtime.mjs
bun run typecheck          # tsc --noEmit
bun run lint               # biome check . && eslint .
bun run lint:fix           # biome check --write . && eslint --fix .
bun run format             # biome format --write .
bun run test               # all tests, vitest run
bun run test:unit          # vitest project "unit"
bun run test:integration   # vitest project "integration"
bun run test:coverage      # both projects with coverage, 90% thresholds
bun run validate           # publint and attw with the esm-only profile
bun run mini:pack          # moku-game pack of the mini game: tests/fixtures/mini-game/dist/assets
bun run mini:dev           # moku-game dev of the mini game, from the source: http://localhost:3000/
bun run mini:visual        # the mini game's visual tests, both legs: --update, --only <name>, --no-pixels, --webgl, --url <dev page>
bun run release:setup      # moku-release setup
bun run release:doctor     # moku-release doctor
bun run release            # moku-release
```

## Test layout

| Path | Holds |
|---|---|
| `tests/unit/` | Framework-level unit tests: root index, setup, the isolated feature tests in `tests/unit/testing/`, the game shell in `tests/unit/app/` |
| `tests/integration/` | Framework-level scenarios across plugins; the mini game in its folder, the page bundle and the local save in `tests/integration/app/`; the `moku-game` commands in `app-*.test.ts` |
| `tests/fixtures/mini-game/` | The mini game in the layout of a game, written on the public API only: `index.ts`, `config.ts`, `tests/scenarios/`, one rest node, one popup flow, two features, one bundle. Not published |
| `tests/fixtures/moku-game.ts` | The `moku-game` bin on the source: `bun tests/fixtures/moku-game.ts dev --root tests/fixtures/mini-game` |
| `tests/visual/` | The visual tests of the mini game and their headless baselines: `<test>/<checkpoint>/state.json`, `describe.json` |
| `src/plugins/<name>/__tests__/unit/` | Unit tests of one plugin |
| `src/plugins/<name>/__tests__/integration/` | Integration tests of one plugin |
| `src/plugins/flow/__tests__/types/` | Type-level tests of the graph typing |

Plugin tests never go into the root `tests/` folder. Coverage thresholds are 90% for lines, functions, branches and statements.

## Lint rules

The project rules live in [`eslint.config.ts`](../eslint.config.ts).

| Rule | Says | Applies to |
|---|---|---|
| L1 | A module imports a sibling module only as `import type` from its `types.ts`. The plugin `index.ts` injects sibling APIs | Modules of `model` and `flow` |
| L2 | No static import of `pixi.js` or `yoga-layout`. They are loaded lazily with `import()` | `src/**` |
| L3 | Determinism: no `Date.now`, `performance.now`, `new Date`, `Math.random`, `setTimeout`, `setInterval` | `model`, `flow`, `clock` except `clock/system.ts` |
| L5 | No module-scope state: no top-level `let`, no top-level `Map`, `Set`, `WeakMap`, `WeakSet`. No allowlist | `src/**` |
| L6 | Plugin wiring files need no JSDoc on small inline arrows. Every function declaration and every exported type needs JSDoc with description, params and returns | `src/plugins/*/index.ts` |
| L7 | The public contract carries the docs: every member of a `…Api` type in `types.ts` has JSDoc and a scenario `@example` (when it is called, literal arguments, the result). A member another plugin calls is shown from that plugin's point of view; there is no private tier and no exemption. The implementation of an API method has no JSDoc. Elsewhere an example is allowed, never required | `src/plugins/**/types.ts` |
| L8 | No signature echo: an `@example` whose whole body is one call with bare identifiers is an error | `src/**` |
| L9 | The JSX runtime module is reached only through `src/jsx-runtime.ts` and `src/jsx-dev-runtime.ts`, and those two import nothing else | `src/**` outside `ui` |
| L13 | `@moku-labs/system` is imported only in `src/app/system.ts` and `@moku-labs/native` only in `src/app/native.ts`, the two optional peers of the game shell. `@tauri-apps/*` nowhere. Type imports and `import()` count | every file under `src/`, tests included |

A game gets L2, L3, L4, L5, L13, the dev-only imports and the layout rules (layers, feature doors, test suffixes) from the oxlint plugin `@moku-labs/game/lint`, see [Lint for games](./lint.md). Its tests run the real oxlint on fixtures: `tests/unit/lint-plugin.test.ts`.
