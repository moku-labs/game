# platform

> Standard plugin — the phone is a provider. A game passes a `PlatformProvider`; the plugin turns its pause and resume into the `"background"` reason of `lifecycle`, its Back press into the Back chain, the `haptic` effect into a tick, and `keepAwake: true` into a screen that stays on while the game runs. `open(url)` and `copy(text)` reach outside the game, through the provider or the page. `languages()` lists the phone's languages and `device()` answers its model and RAM, both with or without a provider. `notify` schedules local reminders through the provider and answers `unsupported` without one. Opt-in and last in the array: `[...screen, effectsPlugin, audioPlugin, platformPlugin]`.

```ts
// config.ts of a game: name the capabilities; the engine page builds the provider from them
// (systemShellOf of @moku-labs/game/app/system over @moku-labs/system) and passes it to the plugin.
export default {
  page: { title: "Timber Town" },
  system: ["lifecycle", "back", "haptics", "keepAwake"]
} satisfies GameConfig;

// a test or a custom page passes its own provider through the screen seam
const { app } = game.screen({ platform: fromSystem(systemApp) });

// a node or an animation, the same on the web and in the shell
await fx(haptic("success"));                                   // flow effect, handled here
defineAnimation("board.merge", { slots: {}, build: () => sequence(tween(...), haptic("light")) });
```

## The provider

Six members, and three optional ones. The engine owns the type; a game fills it, usually from `@moku-labs/system`. Every `on*` returns its remover, and the plugin calls each remover on stop.

| Member | What the plugin does with it |
|---|---|
| `onPause(fn)` | `fn` pushes `"background"` on `lifecycle`. `renderer` pushes the same reason on `visibilitychange`; `lifecycle` dedupes, so one pause. On iOS the provider's pause comes about 1.5 s earlier |
| `onResume(fn)` | `fn` pops `"background"` |
| `onBack(fn)` | `fn` runs the Back chain below and returns `true`: the engine took the press, so the provider does not run its own default (Android: leave the app) |
| `haptic(kind)` | Called with one of the seven `HAPTIC_KINDS` of `anim`: `light`, `medium`, `heavy`, `selection`, `success`, `warning`, `error` |
| `keepAwake(on)` | `true` on start and on every resume, `false` on a push that pauses and on stop. Only with `keepAwake: true` in config |
| `exit()` | The last step of the Back chain |
| `open?(url)` | Optional. `open()` hands it an `https:` or `mailto:` URL it already checked. Absent: the page opens it |
| `copy?(text)` | Optional. `copy()` awaits it; only `true` counts as copied. Absent: the page's clipboard copies |
| `notify?` | Optional. `app.platform.notify` forwards to it. Absent: every reminder call answers `unsupported` |

`fromSystem` fills `open` only when `config.ts` names `opener`, and `copy` only when it names `clipboard`; otherwise it leaves them out, so the page path below runs. The page fallback (`window.open`, `navigator.clipboard`) is for the web page and the editor only; in the native shell name `opener` and `clipboard` in `config.system`, or the first call warns `platform:native-fallback` with `{ plugin: "opener" }` (or `"clipboard"`) once.

A provider method that throws is caught and logged with `ctx.log.error("platform: the provider failed", { method })` with the exception as the third argument; it never throws into the frame. A failed `keepAwake` leaves the plugin's flag where it was.

## The Back chain

One press, three steps; the first step that takes the press wins. A guide that narrows the open gate takes the press before step 1.

| Step | Test | `back()` returns |
|---|---|---|
| guide | `flow.gate.state()` is `open` and `narrowed`: a guide owns the screen. The press is offered as `flow.gate.answer({ intent: "back" })`, which only a guide whose `allow` is `{ intent: "back" }` takes. Escape is never pressed and the app is never left | `"intent"`, taken or not |
| 1 | `input.pressKey("Escape")` is true: ui tapped the `escape` button of its top root | `"popup"` |
| 2 | `flow.gate.answer({ intent: "back" })` is true: the resting node lists `back`, the gate is closed, or a guide narrows it | `"intent"` |
| 3 | nothing took it: `provider.exit()` | `"exit"` |

While a guide stands, Back does nothing unless the guide allows `back`: it never becomes the guide's `blocked`, even when the guided screen has an `escape` button, and it does not end the editing of a text field. A popup in flight closes the gate, so its `escape` button still takes Back over a guided node.

Without a provider `back()` presses nothing and returns `"none"`. Every popup with an `escape` button closes on Back for free. Escape also ends the editing of a ui text field, so a press while a field is edited ends the edit and answers `"popup"`. A game that wants a confirm on Home lists `back` on its home node and opens the popup there; step 3 is then never reached from Home.

```ts
const home = defineNode({ rest: true, outcomes: { play: type(), back: type() } }); // Back asks first

app.platform.back(); // "intent": Home rests and lists "back"
```

## Exit

`exit()` is the last step of the Back chain alone: the provider leaves the app. A provider `exit` that throws is logged like the one of `back()`; without a provider it does nothing.

```ts
// merge-game's exit plugin answers the fx "exit" of the Leave button.
ctx.require(flowPlugin).fx.handle("exit", () => ctx.require(platformPlugin).exit());
```

## Open and copy

`open(url)` opens a page in the system browser or a letter in the mail app. Only `https:` and `mailto:` open; any other scheme (`http:`, `tel:`, `javascript:`, `file:`, `data:`, …) or a string that is no URL opens nothing and warns `platform: open refuses the url` with `{ scheme }`, the scheme as `new URL` parses it (`" javascript:x"` reads `javascript:`), `"unknown"` for no URL. The URL itself is never logged: a letter's body can carry the player id.

| Where | `open(url)` | `copy(text)` |
|---|---|---|
| Provider with the method (the native shell) | `provider.open(href)`, the URL as parsed; a throw logs `platform: the provider failed` `{ method: "open", scheme }` and an Error with the name and the stack frames of the throw but a withheld message, which may quote the URL | `await provider.copy(text)`, `true` only when it answers `true`; a throw or a rejection logs `platform: the provider failed` `{ method: "copy" }` with the same withheld Error and answers `false` |
| The page | `https:` in a new tab, `window.open(url, "_blank", "noopener,noreferrer")`; `mailto:` in the same window, `window.open(url, "_self")`, which hands the letter to the mail app and leaves the page in place. A throw logs `platform: open failed` `{ scheme }` with the same withheld Error | `navigator.clipboard.writeText(text)`: `true` once written; a refusal (`NotAllowedError`: no tap activation, denied) warns `platform: copy was refused` `{ name }` and answers `false` |
| Headless, no provider method | `platform: nothing opens urls here` (info) | `false` |

Neither throws, `copy` never rejects, and the copied text is never logged.

**Call them from the tap.** On the web a browser lets a page open a tab or write the clipboard only shortly after a tap. Call `open` and `copy` from the intent handler of the tap, or an fx handler it runs, in the same frame or the next. A spike on 2026-12-05 found WebKit still takes a copy one and two frames after the tap, and refuses it about a second after; a call after a long `await` may be refused.

```ts
// The Settings screen of a game: privacy, support mail and «Copy ID».
app.platform.open("https://kitto.studio/en/privacy/"); // the system browser opens the page
app.platform.open("mailto:help@kitto.studio?subject=Support"); // the mail app opens a letter
await app.platform.copy("7f3kQ2xLm9PbR4tVw8Yz1A"); // true: the player id is on the clipboard
app.platform.open("tel:+100"); // nothing opens; warns "platform: open refuses the url" { scheme: "tel:" }
```

## Notify

`app.platform.notify` holds the local reminders: the phone shows them by its own timer, with no server and no remote push. Seven calls: `permission()`, `requestPermission()`, `schedule(reminder)`, `cancel(ids?)`, `pending()`, `takeTap()` and `onTap(fn)`. The types (`Reminder`, `ReminderTap`, `NotifyResult`, `NotifyApi`) are the engine's own, so the `.d.mts` of the root never names `@moku-labs/system`.

| Where | The five result calls | `takeTap()` | `onTap(fn)` |
|---|---|---|---|
| Provider with `notify` (the native shell, `config.system` names `"notify"`) | forwarded, answered as the provider answers: `{ ok: true, value }` or `{ ok: false, reason, message? }` | the tapped reminder, once, else `null` | the provider's remover |
| A throw or a rejection of the provider | logs `platform: the provider failed` `{ method: "notify" }`, answers `{ ok: false, reason: "error", message }` | logs, answers `null` | logs, returns a remover that does nothing |
| No provider, or one without `notify` (the web page, the editor, headless) | `{ ok: false, reason: "unsupported" }`, one frozen answer | `null` | never calls `fn`; the remover does nothing |

No call throws or rejects. The provider is read at the call, as for `open` and `copy`. `fromSystem` fills `notify` only when `config.ts` names `"notify"`; it drops the system's `provider` field from every answer and answers `takeTap()` `null` for any refusal (`unsupported` on the web and the desktop). On Android set `native.android.notificationIcon` to a white-on-transparent PNG: without it the status bar draws the app icon as a solid shape, a plain build warns and a `--store` build refuses.

```ts
// A game's reminders plugin: on the way to the background, and on the way back.
const notify = ctx.require(platformPlugin).notify;
await notify.permission(); // { ok: true, value: "granted" }
await notify.schedule({ id: "energy.full", title: "Mira", at: 1797315600000, data: { kind: "energy" } }); // { ok: true, value: undefined }
await notify.cancel(["energy.full"]); // { ok: true, value: undefined }
// On the web page every one of them: { ok: false, reason: "unsupported" }
const off = notify.onTap(tap => record(tap.id)); // record("energy.full") after a tap on that reminder
```

## Languages

`languages()` answers the phone's languages as BCP 47 tags, the most wanted first. The first source that has a tag after cleaning wins:

| Order | Source | Read when |
|---|---|---|
| 1 | `config.languages` | Always: a test or a preview names the list |
| 2 | `__MOKU_NATIVE__.languages` | The global is a native shell of `version: 1`. A shell that lists languages declares the field as `null` and fills it by `ready`; a shell without the field never lists any |
| 3 | `navigator.languages` | In a page only, that is with a `document` |
| 4 | `navigator.language`, as a list of one | In a page only |
| 5 | `[]` | Nothing named a language |

The `navigator` is not read without a `document`: Node reports the host machine's locale there, and a headless app must not depend on the host.

Cleaning keeps strings only, drops empty ones and drops a tag already listed in another case, so the first spelling stays; no tag is changed otherwise. Matching a tag to a language of the game (`ru-UA` to `ru`) is the game's rule. Every call reads the sources anew and returns a new array, so call it when a screen needs it, not every frame.

**The wait.** A native shell may not have its list when the page starts. When `config.languages` has no tag, the global is a shell of `version: 1` with a `ready` promise, and the shell declares `languages` as `null`, a list not filled yet, `onStart` returns a promise that settles with `ready`, or after 500 ms (a proposed bound, not measured); a `ready` that rejects settles it at once. `app.start()` awaits it, so the first node already reads the shell's list. A shell without the field, or with a list already there, even an empty one, is not waited for. It waits with and without a provider. A shell that answers later is seen by the next call. No event announces a change of language.

```ts
// A game's env.read handler, on a phone set to Russian (Ukraine), Ukrainian, then English.
ctx.require(platformPlugin).languages(); // ["ru-UA", "uk-UA", "en-US"]

// A headless test names the list itself.
const app = createApp({ plugins: [...screen, platformPlugin], pluginConfigs: { platform: { languages: ["ru-UA", "ru-ua", "en-US"] } } });
app.platform.languages(); // ["ru-UA", "en-US"]
```

## Device

`device()` answers the phone's model and RAM, now and synchronously: `{ readonly model: string | null; readonly ramGb: number | null }` (`Platform.Device`). Each field takes the first source that has a value, so an old shell can give one field and the page the other:

| Field | Order | Source |
|---|---|---|
| `model` | 1 | `__MOKU_NATIVE__.device.model`: the global is a native shell of `version: 1` (no other member is needed, so the iOS shell, which has no `display`, counts) and the model is a string that is not empty after `trim()`. Returned trimmed, its case kept (`"SM-A266B"`, `"iPhone15,2"`) |
| | 2 | The Android model token of `navigator.userAgent`: the text between the last `;` before ` Build/` and ` Build/`, not empty, without `)`. Safari and Node give none |
| | 3 | `null` |
| `ramGb` | 1 | `__MOKU_NATIVE__.device.ramGb`, a finite number above 0: the installed RAM, rounded up by the shell (the A26 with 6 GB installed reads 6) |
| | 2 | `navigator.deviceMemory`, a finite number above 0. The browser's value is coarse: Chrome reports it rounded to a power of two and capped (the A26 with 6 GB installed reads 4); Safari has none; it can be fractional |
| | 3 | `null` |

An old shell has `device: null` until its `ready` and no `ramGb`: each field falls through on its own, and the next call sees a device the shell filled later. Every call reads anew and returns a new frozen object with exactly these two keys, so call it once at start, not every frame. It works without a provider, and headless it answers `{ model: null, ramGb: null }` unless a shell global is stubbed. The renderer's performance log reads the same reader (`readDevice()` in `time/device.ts`, which also says where each value came from; it lives in `time` because the renderer cannot depend on `platform`) for its header, so the log and the game agree.

```ts
// Analytics at start, on a Galaxy A26 in the native shell (6 GB installed).
app.platform.device(); // { model: "SM-A266B", ramGb: 6 }
// The A26's Chrome, no shell: Chrome's reduced user agent ("Android 10; K") has no model,
// the browser rounds the RAM down. An Android WebView's user agent ("SM-A266B Build/…; wv") names it.
app.platform.device(); // { model: null, ramGb: 4 }
// Safari has neither; an iPhone in the shell gives both (the values here are illustrative).
app.platform.device(); // { model: null, ramGb: null }
app.platform.device(); // { model: "iPhone15,2", ramGb: 6 }
```

## Haptics

`haptic(kind)` is `anim`'s: a descriptor a node awaits with `fx(...)` and a step a timeline reaches through `flow.fx.dispatch`. This plugin registers the handler of the kind `"haptic"` on start, with `runInFast: false`: a fast walk is silent. The handler resolves at once. The payload is plain JSON, so the kind is checked against `HAPTIC_KINDS` before it reaches the provider; an unknown or missing kind plays nothing and, in a dev build (`__MOKU_GAME_DEV__`), warns once per kind with `platform: unknown haptic kind`.

## Config

| Key | Default | Meaning |
|---|---|---|
| `provider` | `undefined` | The provider. Absent: the provider part of the plugin is inert, as on the web without a bridge and in headless tests |
| `keepAwake` | `false` | Keep the screen on while the game runs |
| `haptics` | `undefined` | The player's haptics switch: a reader of the committed player. Absent: every tick plays. `false` plays no tick |
| `languages` | `undefined` | BCP 47 tags `languages()` answers instead of the phone's. Absent, or a list with no tag: the shell, else the page |

## Player switch

`haptics` reads the committed player on every tick, so a commit that flips the switch takes effect on the next tick. Strictly `false` plays no tick and the provider is not called; any other answer plays. A reader that throws never mutes the phone: the tick plays and `platform: the haptics function failed` is logged once per app. The kit of `defineGame` hands `haptics` typed with the game's player, and `defineGameApp` lets a game write it under `pluginConfigs.platform`, as it does `languages` (`provider` and `keepAwake` stay the shell's).

```ts
// kit.ts of a game
export const { haptics } = defineGame<{ player: Player; session: Session /* ... */ }>();

// the game definition: the «Вибрация» switch of the settings popup
pluginConfigs: { platform: { haptics: haptics(player => player.settings.vibration) } }
```

## Inert without a provider

No subscription, no haptic handler, no keep-awake: a `haptic` effect has no handler, so `flow` resolves it at once and the same node code runs on the web. `back()` answers `"none"`. `open` and `copy` still work through the page, and `languages()` works as with a provider, the wait for a native shell included, and so does `device()`. `notify` answers `unsupported`, `takeTap()` `null`.

## Lifecycle

`onStart` subscribes to the provider, registers the haptic handler and, with `keepAwake` and the game not paused, keeps the screen on, all synchronously. Then it returns the [wait for the shell's languages](#languages) when there is something to wait for, and nothing otherwise. `onStop` calls every remover in that order, then lets the screen sleep when it was kept on. The `lifecycle:changed` hook acts only between the two.

## Dependencies

`lifecycle` (`push`, `pop`, `isPaused`, the hook), `flow` (`gate.answer`, `fx.handle`), `input` (`pressKey`), `model` (`store.snapshot`, for `haptics`). All four sit below `platform` in the array. The wait for the shell is `whenShellReady` of `time/native.ts`; `shellOfVersionOne()` of `time/shell.ts` finds the shell global for `languages.ts` and for `readDevice()` of `time/device.ts`, which `device()` calls. No package dependency: lint rule L13 refuses `@moku-labs/system`, `@moku-labs/native` and `@tauri-apps/*` anywhere under `src/`.

## Events

None. The pause travels as `lifecycle:changed`; Back as an Escape press or a gate answer.
