# flow

> Very Complex plugin — the deterministic business-logic graph of a game: edge tables are data, nodes are small functions with plain `await` bodies, exactly one node is active, state commits only on edges, and a rest-to-rest transition is a transaction.

Position is data — node id, input and state — which is what gives checkpoints, rollback, fast
walk, bookmarks, inspection and hot reload. Five modules do the work and the plugin root composes
them: `runner` owns the one loop, `gate` is the single entry of player answers, `inbox` holds world
events, `fx` is the gateway to everything that is not logic, `features` is the registry of what the
game brings.

The runner's methods sit on the plugin root, the other four modules stay grouped:

```ts
app.flow.run();                              // runner
app.flow.gate.answer({ intent: "play" });    // gate
app.flow.inbox.post({ type: "purchased" });  // inbox
app.flow.fx.handle("sfx", playSound);        // fx
app.flow.features.all();                     // features
```

Only the public half of each module reaches the root. `gate.open`, `inbox.take`, `fx.run` and
`features.seal` are injected into the runner and stay there.

## API

| Method | Behaviour |
|---|---|
| `run(): Promise<void>` | Validates the graph, seals `features`, loads the save and enters `mainFlow.start`. Called once, by the consumer's `onStart`. Rejects on a fatal error; resolves when `onStop` aborts the loop. |
| `onEnter(stage, fn): () => void` | Registry for the plugins above, three stages run in this order before the node body, each callback awaited: `scenes` reacts at `"begin"` (the veil over the scene being left, in the next frame), `assets` preloads at `"load"`, `scenes` switches at `"scene"`. A `"begin"` callback must not wait: it starts what reacts at once and returns, since the loads start only after it. Once the node is aborted (a restore, a stop) no further stage starts. A stage that throws ends the node: its signal is aborted with reason `"failed"` before the rollback, so what an earlier stage started for it (the veil of `scenes`) goes at once, also before a safe node's `recover` and on a fatal failure. The callback gets `NodeInfo`, which carries `scene` when the node was defined with `defineNode({ scene: "board", ... })`; a game that passes `scenes: "home" | "board"` to `defineGame` gets the id checked by the compiler. A node without `scene` keeps the current scene; an `over` node must not name one. |
| `walk(route, options?): Promise<FlowState>` | Fast walk: every node's logic runs for real, effects answer instantly, `route` supplies the player's answers. `options.from` enters a bookmark first. A rest node is entered before the switch to fast mode. A transit node is entered after the switch, without waiting for its gate. |
| `bookmark(): Bookmark` | Where the graph stands as serialisable data: the last rest node, or the transit node that waits at the gate for an answer. Its `version` is the save schema version of its trees, so a restore after the game's schema moved on runs the migrations. See [Bookmark and restore](#bookmark-and-restore). Flow does not know scenes: the optional `scene` field is written by the `game.bookmark` door only. |
| `restore(bookmark): Promise<boolean>` | Replaces state and enters the bookmark's node. Ignores `scene`. For a rest node it resolves `true` before the scene stage of the restored node runs; `walk([])` waits for the gate it opens after that stage. For a transit node it resolves `true` once that node opened its gate. It resolves `false` when the loop ends first, by a stop or a fatal error: nothing is entered then and the state is kept. A rest point that an edge committed before the restore still reaches (a barrier node waiting for the disk) is not the bookmark's and answers nothing. See [Bookmark and restore](#bookmark-and-restore). |
| `describe(): FlowGraph` | The whole graph as JSON, built without running the game. After `run()` sealed the features it is rendered once and the same frozen graph answers every call. |
| `state(): FlowState` | `{ running, path, stack, pending, mode }`, frozen. The same object comes back while the graph did not move: no edge, no gate opened or closed, no mode switch. |
| `history(): readonly JournalEntry[]` | Edges since the last checkpoint. |
| `fail(error): boolean` | Fails the node the loop stands on, as a throw in its body would. `false` when no node runs. See [A failure from outside the node](#a-failure-from-outside-the-node). |
| `setMode(mode): void` | `"live"` or `"fast"`. Legal before `run()` and while the loop rests. It throws while a transit node waits at the gate, also right after a `restore` into one. |
| `edgeTimes(): Readonly<EdgeTiming> \| undefined` | Agent builds (dev pages and `--debug` builds) with `time.agentClock()`: the ring of the last 256 edges and the page-clock milliseconds of each part. `undefined` in a release build. The renderer's monitor drains it every frame. See [The edge timer](#the-edge-timer). |
| `gate.answer(answer): boolean` | The one entry of player answers. The gate closes before the answer is handed on, so a double tap hits a closed door. An answer to a closed gate is refused and held for the next gate. See [The gate hold](#the-gate-hold). |
| `gate.pointer(active): void` | While true, entering an `over` node waits: a popup never appears mid-drag. |
| `gate.state()` | `{ open, allowed, narrowed, blocked? }`. `blocked` is there while a `guide` names the answer of a press outside its window: `input` answers it. |
| `inbox.post(event): void` | Queues a world event. It is delivered only to a rest node whose `inbox` lists the type. |
| `fx.handle(kind, fn, options?)` | Registers the single handler of one effect kind. `{ runInFast: true }` makes it run in fast mode too. The handler's `signal` ends with the node, or earlier on `fx.cancel` and, for a popup, at the body's return. A descriptor with `answers` (a popup) and a `guide` get a signal of their own, so the handler knows when to take down what it showed. See [The signal of an effect handler](#the-signal-of-an-effect-handler). |
| `fx.dispatch(descriptor): void` | Fire-and-forget delivery, `runInFast` handlers only in fast mode. Handler errors are logged, never thrown. |
| `fx.onHint(listener): () => void` | Hears every released hint after the commit of its edge, in release order, next to any `handle` owner of the kind. Silent in fast mode. `world` routes hints to projection motions with it. |
| `features.register(name, description)` | Called from a feature plugin's `onInit`. After `run()` it throws. |
| `features.all()`, `features.contributions(slot)` | What the game brought, each entry `{ name, description }` plus `parent` for a sub-feature, and the sub-flows of one slot in `order`. |

## Bookmark and restore

A bookmark is a node plus a state that really existed there. Two kinds of node can be named.

| The graph stands | `bookmark()` gives |
|---|---|
| At a rest node | That node and the committed state. No `rest`. |
| In a transit node that waits at the gate for an effect that takes answers (a `popup`, or a hand-written descriptor with `answers`) | That node, its input, and the state committed when it was entered. `rest: { path, input }` names the rest point before it. |
| In a transit node that awaits anything else (an animation, a request) | The last rest node and the committed state, as before. |

`rest` is left out when no rest node came before the transit node: the graph started at it, or a
restore entered it.

What the waiting node wrote before its gate is not in the bookmark. Those writes are in its open
transaction. The node writes them again when it is restored.

```ts
// The mini game with its info popup open.
const bookmark = app.flow.bookmark();
bookmark.path; // "info/show"
bookmark.rest; // { path: "home", input: null }
bookmark.session; // { opened: 0 }: the node counts the popup when it runs again

// A fresh page.
await app.flow.restore(bookmark);
app.flow.state().pending.gate; // ["ok", "close"]
```

| | A rest node | A transit node |
|---|---|---|
| Accepted | A checkpoint always. A plain rest node while the graph hash matches. | Only while the graph hash matches. It is never a checkpoint, also with `checkpoint: true`. |
| The graph changed | A plain rest node is refused. | `restore` enters `rest` instead when that is a checkpoint, and logs the info entry `flow:restore-fell-back` with `{ from, to }`. Without `rest` it is refused. A renamed or removed node is a changed graph too: a bookmark with `rest` whose path names no node takes the same fallback, and without `rest` it is refused as no node of the graph. |
| What runs | The node is entered again, with the bookmark's input. | The node runs again from its first line, live, with the bookmark's input. Its effects before the gate play again. A failure retries this node. |
| `restore` resolves | `true` when the node is entered, before its scene stage. `false` when the loop ends first: the node is not entered. | `true` when the node opened its gate, or at the rest node or the end of the loop it reaches without one. `false` when the loop ends before the node is entered: it never runs. |
| `flow:rest` | Emitted once. `checkpoint` is the node's flag. | Emitted once, with `checkpoint: false`. |
| `walk(route, { from })` | Enters before the switch to fast mode, then walks. The stages of the node see the mode of the caller. | Enters after the switch to fast mode, without waiting for the gate. The node runs in fast mode, so its popup is not shown while the walk plays. The route answers it; a popup the walk ends at is shown when live mode comes back. |

A repro (`runRepro`, `reproBookmark`, `game.restore` with `repro`) starts at a rest node only. A
`checkpoint` that names a transit node is refused.

Known limits:

- A node that shows two popups in a row comes back at the first.
- A popup over a popup comes back alone.
- Every effect before the gate runs again, a request too.
- The wait of `restore` has no timeout. A transit node that opens no gate, never rests and never
  ends keeps the promise pending.
- The gate being open is not the draw. The popup shows on the next frame.
- `setMode` throws at a transit node that waits at the gate, also right after a `restore` into one.
- A transit restore hands the provider a document from between two rest points: the rest point
  is marked on restore, so that a later rollback does not drop the restored document. A page
  kill right after it loads that state at the start node.
- A body that was aborted (by `restore`, by a world event, by `onStop`) can start no effect any
  more. Its `fx(...)` call rejects with the abort reason: `"restore"`, `"inbox"` or `"stop"`. Its
  `fx.start(...)` call starts nothing and throws nothing.

## The gate hold

An answer that arrives while the gate is closed is refused: `gate.answer` returns `false`. It is
held and offered once to the next gate that opens. That gate takes it when it lists the intent and
a running `guide` lets it through. Otherwise the answer is dropped: a held answer is never turned
into a guide's `blocked`, which `input` gives only for a press the open gate refused.

| `holdMs` | How long the answer is held | Two answers at a closed gate |
|---|---|---|
| `0`, the default | The frame it was given in; an answer given after that frame's `signals` phase, or between two frames (a tap resolved at its DOM event), is held through the next frame | The first wins |
| Above `0` | Until it is older than `holdMs` | The last wins |
| `Infinity` | Until the next gate opens | The last wins |

The gate keeps one answer: with `holdMs` above `0` a newer refused answer replaces the held one. A
queue would replay answers given against a board the player no longer sees.

The age is counted in game time, `time.snapshot().elapsed`, from the moment of the refusal. A
paused game ages nothing.

A dev or agent debug build (`__MOKU_GAME_DEV__` or `__MOKU_GAME_AGENT__`) warns `flow:answer-dropped` with `{ intent, payload, reason }`
for an answer no gate will take (F122): `refusedNext` (the next gate does not list it, or a guide
drops it), `expired` (the hold outlived its time), `replaced` (with `holdMs` above `0`, a newer
answer took its place), `jumped` (a bookmark or the safe node dropped it), `fast` (fast mode holds
nothing) or `stopped` (no frame source runs). A second answer at `holdMs: 0` is not told: the
first one is held, and its fate is. The view is named by the `input` debug line given at the
refusal, `input: counted, the gate is closed: held for the next gate`.

```ts
// The move animation closes the gate for about a second. A tap during it is played afterwards.
createApp({ pluginConfigs: { flow: { mainFlow, safeNode: "home", holdMs: 1100 } } });
```

These hold nothing or drop the answer, whatever `holdMs` is:

- Fast mode and a game without a frame source hold nothing.
- A gate that opens in fast mode drops the held answer without offering it. A fast walk answers
  its own gates.
- Entering a bookmark drops it. The press belongs to the position the restore left.
- Giving up on a transition drops it, before the graph goes to `safeNode`. A retry keeps it.
- A stop drops it. The next `run()` starts with nothing held.

### A flight that does not close the gate

A node that awaits its flight keeps the gate closed for as long as the flight runs, and the gate
holds one answer only. Commit at once and start the flight instead:

```ts
// Before: the node waits for the flight; two merges inside 400 ms lose the first one.
run: async ({ input, player, fx, out }) => {
  await fx(play(mergeFlight, { item: { projection: "board.items", key: input.from } }));
  mergeItems(player.board, input.from, input.to);
  return out.done();
}
// After: the flight starts, the merge commits on this edge, the next drop is taken in the next frame.
run: ({ input, player, fx, out }) => {
  fx.start(play(mergeFlight, { item: { projection: "board.items", key: input.from } }));
  mergeItems(player.board, input.from, input.to);
  return out.done();
}
```

A timeline fixes its targets when it starts, so the item it flies keeps flying after the commit
removed it from its projection, while its exit plays. `fx.start` refuses only a descriptor with
`answers` and a `guide`; `play(...)` is neither. `mergeItems` is the game's own rule.

The second form needs no timeline: the item's projection draws the flight from state with a
`change` hook, `motion: { change: { Transform: view => view.toRest(Transform, { ms: 350 }) } }`.

## When a node fails

A node that throws, an `onEnter` stage that rejects, an edge that leads nowhere, a `to()` mapper
that throws or returns a value that is not JSON, and an edge beyond the cap of edges without a
rest node all fail the transition. The runner discards the transaction, drops the hints, shuts the
gate and rolls the state back to the last rest point. A node whose `onEnter` stage rejects is first
aborted with reason `"failed"`: what an earlier stage started for it, listening to its signal, ends
before the rollback, in all three rows below. A stage that rejects with the abort itself after a
stop or a restore (the `AbortError` of a cancelled download, or the signal's reason) is that abort,
not a failure: the node is left as an aborted one, with no rollback, no failure counted and no
`flow:error`. A real error that arrives after the abort is still a failure.

| Failures in a row | Where the graph goes | `retry` |
|---|---|---|
| Up to `retries` | Back to the last rest point. The player answers again. | `true` |
| One more | To `safeNode` | `false` |
| Any, inside `safeNode` | Nowhere. `run()` rejects. | no event |

A `restore` leaves the safe node. A failure of the restored node is retried, as any failure is.

Every failure writes one error entry to the log, then emits `flow:error`:

```ts
app.log.trace().filter(entry => entry.event === "flow:error");
// [{ level: "error", event: "flow:error", ts: 1790000000000,
//    data: { path: "board/place", rolledBackTo: "home", retry: false, error: { message, stack } } }]
```

A thrown value that is no `Error` is logged as `new Error(String(value))`. The event carries the
value as it was thrown. The fatal failure inside the safe node is no log entry and no event.

**A failure from outside the node.** `flow.fail(error)` fails the node the loop stands on, for a
failure its body cannot see: `ui` calls it when the view of a scene root throws (`ui:root-failed`),
also while the node's `onEnter` stages build its scene. The node is aborted with reason `"failed"`
(a scene built aside is discarded) and goes the way of a throw: rollback and `flow:error` with this
error, `retry: true` and the rest node again while the failures in a row stay within `retries`, else
`retry: false`, `safeNode` and its `recover`. It answers `true` when the node took the failure. It
answers `false` and does nothing when no node runs: before `run()`, after a stop, between nodes,
during the safe node's `recover`, or when the node was already aborted (a second `fail` in the same
turn counts once).

```ts
app.flow.fail(new Error("ward: no patient")); // true: flow:error at "ward", the node entered again while within retries
app.flow.fail(new Error("late")); // false after app.stop(): nothing happens
```

**A mapper that throws.** The mapper of a `to()` edge is game code. When it throws, the node whose
edge it maps fails like any other: rollback, retry, then the safe node; `run()` goes on. The error
names the edge and the target:

```text
[game] The mapper of edge "load.failed" threw: no tab.
  Return plain JSON from to("retry", ...).
```

**Edges without a rest node.** The runner counts the edges it takes since it last arrived at a rest
node. The cap is `max(64, 4 × n)`, where `n` counts the nodes of the expanded graph from the main
flow: a node is one, a sub-flow counts its own nodes once per entry that uses it, and a slot counts
one for its own edge plus the nodes of all its contributions. A flow that leads back into itself
counts one where it does. The edge that would go past the cap fails its node:

```text
[game] 64 edges without a rest node, at "sub/quick".
  Put a rest node in the loop.
```

The static check of `run()` refuses a cycle of transit nodes, but it cannot see every one: a cycle
through a sub-flow that rests only on another branch, or through a slot, which never rests. Such a
loop would freeze the game; with the cap it is a failure the safe node recovers from. The count
starts again at every rest node, at a rollback, at a restore and at `run()`. A legal graph comes to
rest long before the cap. If the safe node's own path leads back into the loop, each pass fails
again: a stream of `flow:error`, not a hang.

**`recover`.** When the graph goes to `safeNode`, the state is the one of the rest point that
failed. Without `recover` the safe node opens its gate on that state. A rest node brings `recover`
to put it right first:

```ts
// "home" is flow.safeNode. The board failed twice: the session still describes the board.
const home = defineNode({
  rest: true,
  checkpoint: true,
  outcomes: { play: type() },
  recover: ({ session }) => {
    session.screen = "home";
  }
});
```

| | `recover` |
|---|---|
| Runs | In the safe node, once, after the last failure. Before the `onEnter` stages and before the gate. |
| Does not run | On a retry. After a `restore`. In a node that is not the safe node: `run()` logs `flow:graph-warning`. |
| Gets | `{ player, session, rng, fx, signal, now, failed }`: the node context without `input` and `out`, and `failed`, the failure that made the loop give up (see below). |
| Writes | One transaction. It is committed as an edge of the node onto itself: `flow:edge` with `outcome: "recover"`, then `flow:rest`. A later rollback returns to this state. |
| Throws | `run()` rejects, as for any failure inside the safe node. |
| On a transit node | A compile error, and an error of `run()`. |

**`failed`.** `recover` learns which node failed and why: `failed.path` is the path of the node whose
failure used the retries up (the `path` of the `flow:error` with `retry: false`), `failed.error` is
what it failed with, the same value the event carries (the error given to `flow.fail`, or what the
body threw). The key is absent when no failure led to the recovery. A later give-up carries its own
failure, never the earlier one. A game uses it to switch off what keeps failing, so the loop does not
come back to the same node:

```ts
recover: ({ session, failed }) => {
  session.windows = {};
  // The reward tick of the ward threw every time: leave it out from now on.
  if (failed?.path === "ward/tick/reward") session.rewardOff = true;
}
```

## Doors for the editor

The editor, MCP tools and e2e scripts reach a running game through two doors: `/inspect` reads,
`/control` writes in dev builds only. Flow hosts the machinery in `doors/`, because it owns the
graph, the journal and the taint. A source or a command is data: an id, a title, an input schema
and one function. Each lives with the plugin that owns its data, in that plugin's `inspect.ts` and
`control.ts`.

| Function | Door | Behaviour |
|---|---|---|
| `defineSource(source)` | `/inspect` | Checks the id (`game.position`: camelCase words joined by dots) and freezes the descriptor. |
| `read(app, source, input?)` | `/inspect` | Calls the source's `read` once. Never changes the game. The input may be left out when every field of the schema is optional. |
| `watch(app, source, input, fn)` | `/inspect` | Reads on the first `signals` phase, then again when the source's change key moved: `"frame"` every frame, `"commit"` when `model.store.snapshot()` is a new object, `"edge"` when `flow.state()` is. Both are memoised, so an unchanged frame allocates nothing. Returns the stop function. |
| `defineCommand(command)` | `/control` | Checks the id and freezes the descriptor. |
| `run(app, command, input?)` | `/control` | Runs every command when `__MOKU_GAME_DEV__` or `__MOKU_GAME_CONTROL__` is `true`; with `__MOKU_GAME_AGENT__` alone (a `--debug=read` page) the `read` and `cosmetic` ones, and throws `controlReadOnly(id)` (`reason: "read-only"`) for the others; with no flag throws `[game] Control commands run in dev builds only.` Resolves `{ value, state }`, where `state` is the envelope `{ path, frame, tainted }` read after the command. |

An input schema maps field names to `"string"`, `"number"`, `"boolean"` or `"json"`; a kind with a
trailing `?` is optional. The command reads its input already typed:

```ts
export const jumpToLevel = defineCommand({
  id: "mini.jumpToLevel",
  title: "Go to level",
  input: { level: "number" },
  effect: "route",
  run: (app, { level }) => {
    if (typeof __MOKU_GAME_DEV__ === "undefined" || !__MOKU_GAME_DEV__) throw controlRefused();
    return app.flow.walk([{ at: "home", intent: "play", payload: { level } }]);
  }
});
```

**The flags.** `__MOKU_GAME_DEV__` is a global the engine never replaces; undefined means
production. A dev build defines it `true` in the bundler, or sets `globalThis.__MOKU_GAME_DEV__ =
true` before the engine runs. `__MOKU_GAME_AGENT__` (a debug page with the editor's agent) and
`__MOKU_GAME_CONTROL__` (`--debug`, which includes control; `--debug=read` leaves it `false`) follow the same rules. `isDev()`, `isAgent()` and
`isControl()` read them at call time. Bun does not inline them across modules, so every command
body writes the guard of its effect inline: the agent form for `read` and `cosmetic`
(`(DEV off) && (AGENT off)`), the control form for `route`, `cheat` and `raw` (`(DEV off) &&
(CONTROL off)`); the example above keeps the dev guard, so it runs in dev and is refused on a debug
page. A `define` of `false` folds the condition and the minifier drops the body. The forms are in
[docs/doors.md](../../../docs/doors.md#turn-the-dev-build-on). Every body logs the debug entry `moku:dev`, and a Bun
build test proves the marker is gone from `src/plugins/flow/control.ts` with `false` and present
with `true`. Bun does not tree-shake a second time after it drops a body, so a module-level helper
that only a dropped body called (the JSON readers, `reproBookmark`) stays in the bundle, unreachable.

**Effects and taint.** `route` goes through the graph and keeps the session clean. `cheat` and
`raw` taint the session of that app and are journaled `{ id, input, frame }` before they run, the
last 500 kept. Both live per app object, so two apps in one process never share them.

Flow sources:

| id | Input | Output | Changes |
|---|---|---|---|
| `game.graph` | — | `flow.describe()` | edge |
| `game.position` | — | `{ path, flow, node, waiting }` | edge |
| `game.history` | `{ last: "number?" }` | the journal, or its last entries | edge |
| `game.tainted` | — | whether a cheat or raw command ran | frame |
| `game.cheats` | — | the cheat journal, frozen | frame |
| `game.log` | `{ level: "string?" }` | `log.trace()`: every entry, or the entries at `level` and above. Another level than `debug`, `info`, `warn`, `error` throws | frame |

Flow commands:

| id | Input | Effect | Does |
|---|---|---|---|
| `game.answer` | `{ intent: "string", payload: "json?" }` | route | `flow.gate.answer` |
| `game.walk` | `{ route: "json" }` | route | `flow.walk` with the route read from JSON |
| `game.bookmark` | — | read | `flow.bookmark()`, plus `scene: scenes.current()` when the app has `scenes` and a scene is mounted |
| `game.restore` | `{ bookmark: "json?", repro: "json?" }`, exactly one | raw | with the screen plugins, `assets.load` of every bundle the mounted scene and `bookmark.scene` name for the bookmark's state first, so a mounted scene never draws the restored state before its bundles are in (F199); `scenes.expect(bookmark.scene)` when the bookmark has a scene, then `flow.restore(bookmark)`; or `flow.restore(reproBookmark(app, repro))` then `flow.walk(repro.route)` |
| `game.saveExport` | — | read | `model.store.snapshot()` and `model.store.schemaVersion()`: `{ player, session, rng, version }`, the save a tester's progress moves with |
| `game.saveImport` | `{ save: "json" }` | raw | the save of `game.saveExport` restored at the main flow's start, migrated from its `version` first (none: taken as this build's; newer or no migration step: refused, the game stays where it stood), after the bundles the mounted scene names for it are loaded (as `game.restore`), where a fresh start with it lands: a rest start is entered, a transit start runs again on the imported trees (its rng included) up to the first gate it opens; then `model.store.flush()`; a value without `player`, `session` and `rng` throws |

The `scene` of a bookmark is what makes a restore at a popup work in a fresh page. A node without
a scene of its own keeps the mounted scene: a rest node (`settings/open`, the Settings popup over
Home), or a transit node that waits for an effect that takes answers (`info/show`, the info popup
of the mini game). In a fresh page nothing is mounted, so the restore door names the scene first
and the node mounts it. On a page that shows another scene an `over` node replaces it with the
bookmark's scene. A refused restore leaves the mounted scene as the expected one, so no later node
switches to the scene of the refused bookmark. A `scene` that is not a string makes `game.restore`
refuse the bookmark, and so does a `rest` that is not `{ path, input }`. Flow imports the
`ScenesApi` type only, never the scenes plugin.

`game.bookmark` at a waiting transit node answers with that node's `path` and with `rest`.
`game.restore` of such a bookmark answers once the node's gate is open, so the state it returns
already has `pending.gate`. No `walk([])` is needed after it.

A walk on a live app that ends at a popup's gate shows that popup once the mode is live again
(F238): a `.dev` command may post an event and `await app.flow.walk([])`, and the popup the graph
reaches is drawn. The popups the route answers on its way are never shown, and a headless walk,
which stays fast, shows nothing.

## Effects in a node

A node reaches everything that is not logic through the `fx` of its context. There are three
calls, and `fx.cancel` ends an awaited one early. `recover` gets the same `fx`.

| Call | The handler runs | The body | Use it for |
|---|---|---|---|
| `await fx(descriptor)` | Now | Waits for the handler. With `answers` it waits for the player's answer. While the frame loop runs, the body goes on in the `signals` phase after the handler ended, so effects that end in one frame resume in the order they started; `schedule` goes on at once, since its handler only writes a moment (a transit node that arms the clock costs no frame). A popup the body did not wait for is closed when the body returns: see [Ending a popup](#ending-a-popup). | A popup, a `guide`, `schedule`, an animation the next line depends on |
| `fx.start(descriptor)` | Now | Goes on at once. The call returns nothing. | A tap sound, a haptic tick, an animation nothing waits for |
| `fx.emit(hint)` | After the commit of the edge | Goes on at once. | What shows a change that must be real first: a sparkle on the merged cell |
| `fx.cancel(promise)` | Its signal is aborted now | Goes on at once. Returns `true` when the promise was an open effect of this node; it then resolves `undefined`. | A popup that has to go while the node goes on |

```ts
const place = defineNode({
  input: type<{ cell: string }>(),
  outcomes: { placed: type() },
  run: async ({ fx, session, input, out }) => {
    fx.start(sfx("ui.tap"));                                   // started now, not awaited
    session.marks.push(input.cell);
    await fx({ kind: "drop", payload: { cell: input.cell } }); // awaited: the edge waits for it
    fx.emit(hint("placed", { cell: input.cell }));             // released after the commit

    return out.placed();
  }
});
```

`fx.start` takes the path of an awaited effect. Only the end of the effect is nobody's wait.

| | `fx.start(descriptor)` |
|---|---|
| Mode | As for an awaited effect. In fast mode only a `runInFast` handler runs. |
| Signal | The node's. It aborts when the node is aborted. A node that ended never aborts it. |
| A handler that fails | Never fails the node. The log gets one error entry `flow:fx-start-failed` with `{ path, kind }`. While the frame loop runs it is written in the `signals` phase of the next frame. |
| A `cosmetic` descriptor (`sfx`, `play`, `haptic`) that fails | Never fails the node. The log gets one warn entry `flow:fx-cosmetic-failed` with `{ kind, message }` and no `flow:fx-start-failed`. |
| `answers`, `guide` | Throws `[game] fx.start() got the effect …`. An answer has to be awaited: write `await fx(...)`. |
| After the abort of the node | Starts nothing and throws nothing. A rejection that comes after the abort is not logged: the handler was told to stop. |
| The handler's value | Dropped. |

```ts
app.log.trace().filter(entry => entry.event === "flow:fx-start-failed");
// [{ level: "error", event: "flow:fx-start-failed", ts: 1790000000000,
//    data: { path: "board/place", kind: "load", error: { message, stack } } }]
```

A hint is not a started effect. `fx.emit` waits for the commit and a failed node drops its hints.
`fx.start` runs at once and a failed node does not take it back.

### Ending a popup

A body may show a popup and not wait for its answer: it races the popup against a load, or it
leaves on another outcome. When the body returns, with an outcome or a failure, every popup it left
open is closed in the order it was shown: the handler's signal is aborted, so the popup unmounts,
and the gate shuts, so the next rest node opens its own. The same holds for `recover`. Other
awaited effects (an `fx(play(...))` nobody waited for) are left running. A body that the inbox, a
restore or a stop already left closes nothing when it returns late: the abort took its popups down,
and the gate belongs to the node entered after it.

`fx.cancel(promise)` ends one awaited effect early, and the node stays. It takes the promise
`fx(...)` returned, not one built from it with `.then`.

```ts
run: async ({ fx, out }) => {
  const shown = fx(popup(Loading, {}));
  const there = await Promise.race([shown.then(() => "back" as const), fx(load("board"))]);

  if (there === "back") return out.back();

  fx.cancel(shown); // true: Loading unmounts, its gate shuts, `shown` resolves undefined
  await fx(popup(Tip, {})); // the next popup opens the gate for its own answers

  return out.ready();
}
```

| `fx.cancel(promise)` with | Result |
|---|---|
| An open effect of this node with `answers` | `true`. The signal aborts, the gate shuts, the promise resolves `undefined`. |
| An open effect of this node without `answers` (`deal`, `play`) | `true`. The signal aborts, the promise resolves `undefined`; the gate is not touched. |
| An effect that settled, or was cancelled already | `false`. Nothing happens, so a cancel and then a return close once. |
| A `guide`, an effect of another node, any other promise | `false`. A guide ends where the runner lifts its narrow. |
| Any promise after the node's abort | `false`. |

A cancelled promise resolves `undefined` although the descriptor's type may promise an answer: a
body that cancels an effect does not read its value.

**A cosmetic effect that fails.** A descriptor with `cosmetic: true` (`sfx`, `play`, `haptic`,
`music`) never fails its node: `await fx(...)` resolves `undefined` and the body goes on. The
failure is not silent. The log gets one warn entry, for an awaited effect and for a started one:

```ts
app.log.trace().filter(entry => entry.event === "flow:fx-cosmetic-failed");
// [{ level: "warn", event: "flow:fx-cosmetic-failed", ts: 1790000000000,
//    data: { kind: "play", message: "[game] Animation \"deal\" is not registered.\n  Add it to the animations key of a feature." } }]
```

| | `flow:fx-cosmetic-failed` |
|---|---|
| `message` | The text of what the handler threw or rejected with: `Error.message`, or `String(value)` for a value that is no error. A warn entry carries no error object. |
| When | At the moment the failure arrives. It does not wait for the `signals` phase. |
| How often | Once per failure. The same sound that fails twice is two entries. |
| A `play` of an animation no feature lists | This entry in a release build. A dev build writes the error entry `anim:not-registered` with `{ animation }` instead: `anim` resolves the effect. |
| After the abort of the node | Nothing is written: the handler was told to stop, so its rejection is no failure. |
| A hint (`fx.emit`) and `fx.dispatch` | Not this entry. A handler that fails there writes the error entry `flow:fx-handler-failed` with `{ kind }`. |
| A cosmetic effect with `answers` | Not this entry: the error entry `flow:fx-handler-failed` with `{ kind }`, and the wait for the answer goes on. |

**An answered effect whose handler fails.** The handler of a descriptor with `answers` (a `popup`)
only shows the UI; the answer comes through the gate. Yet a broken UI must not leave the node
waiting at a gate nobody can answer. A handler that throws, or rejects before the answer, rejects
`await fx(...)` with its error: the node fails, and the runner takes its failure path (rollback,
`flow:error` with `retry: true` and the rest node again, then `flow.safeNode` and its `recover`).
The rejection resumes the body in the next `signals` phase while the frame loop runs, as every
completion does, so effects resume in start order. A rejection after the answer is ignored: the
handler was told to stop. `ui` rejects the wait of a popup whose root throws (`ui:root-failed`).

### What an effect resolves with

`await fx(descriptor)` is typed by the descriptor. The built-in helpers declare what they resolve:

| Helper | `await fx(...)` resolves | Why |
|---|---|---|
| `schedule(moment?)`, `guide(options)` | `void` | The handler returns nothing |
| `load(bundle)` | `Assets.LoadResult \| undefined` | `{ loaded, mb }` from `assets`; `undefined` in an app without `assets`, the app of `game.headless()` included |
| `popup(component, props)` | `Answered<outcome names>` | The gate's answer, one of the component's outcomes, with `at`: `clock.now()` when the answer arrived, in live and fast mode, so `until = answer.at + 780`. A payload-less answer has no `payload` key |
| `music(key)`, `sfx(key)`, `haptic(kind)`, `play(animation, slots)` | `void` | Cosmetic: nothing to read |
| A descriptor written by hand, `{ kind: "drop" }` | `unknown` | Nobody declared it |

A game declares its own effect with `defineEffect<Payload, Result>(kind, options)`, exported from the
package root:

```ts
// shared/effects.ts of a game: the page read, typed once.
export const envRead = defineEffect<{ notice: boolean }, EnvReadResult>("view-env.read", { fast: "run" });

// In a node: no guard.
const env = await fx(envRead({ notice: false })); // EnvReadResult

// In the plugin that owns it, in onStart; the remover is called in onStop.
ctx.state.off = envRead.handle(ctx.require(flowPlugin).fx, payload => readPage(payload.notice));
```

Only `{ fast: "run" }` without `cosmetic` resolves `Result`: the handler runs in a fast walk too, and
the effect's owner promises it is registered in every app that awaits the effect, the headless app of
the tests included. Every other declaration resolves `Result | undefined`, because the gateway
resolves `undefined` there: a fast walk skips the handler, and a cosmetic effect whose handler failed
resolves `undefined`. An app with no handler for the kind resolves `undefined` whatever the
declaration. `defineEffect<void, Result>` declares an effect without a payload: its constructor takes
no argument and its handler gets `undefined`. `handle` registers through `fx.handle`, so a second
handler for the same kind throws.

A popup's answer names an outcome of its component, so comparing it with an intent the component
does not declare is a compile error. `NodeFx` is generic: a hand-written fake of it is typed with
`NodeFx` (`Object.assign(run, { emit, start, cancel }) as NodeFx`), or replaced by `fakeFx` of
`@moku-labs/game/testing`, whose `cancel` resolves an effect it returned that has not settled
`undefined` and returns `true`, and returns `false` for any other promise.

## The signal of an effect handler

A handler lives above the graph and usually shows something: a popup, a tutorial hand, a sound.
It learns from its `signal` when that something has to go.

| Descriptor | Signal | Aborted when |
|---|---|---|
| With `answers` (`popup`) | A child of the node's | The answer arrives, `fx.cancel`, the body's return while it is open, or the node is aborted |
| `guide` | A child of the node's | The runner lifts the narrow on node exit, or the node is aborted |
| Everything else, awaited (`play`, `load`) | A child of the node's | `fx.cancel`, or the node is aborted |
| Started with `fx.start` (`sfx`) | The node's own | The node is aborted |

A child signal never reaches back: a popup that ends leaves the node running, and the node walks
on to its edge. The node's abort reason (`"stop"`, `"restore"`, `"inbox"`) is forwarded to the
child, so a handler can tell a stop from an answer.

```ts
app.flow.fx.handle("popup", (descriptor, { signal }) => {
  const root = mount(descriptor.payload);

  signal.addEventListener("abort", () => unmount(root));
});
```

## The guide of a node

A tutorial step is data when the node derives it from state: `defineNode({ guide })` takes the
committed `player` and `session` and returns the `GuideOptions` that stand while the node does, or
`undefined` for none. The step lives in the game's state, so no save field and no `run` keep it.

```ts
// The board rests; the tutorial's step is in the session.
const awaitIntent = defineNode({
  rest: true,
  outcomes: { merge: type<{ from: string; to: string }>(), tutorialBlocked: type() },
  guide: ({ session }) =>
    session.tutorial === 2
      ? {
          allow: { intent: "merge", payload: { from: "c2", to: "c3" } },
          target: [{ projection: "board.items", key: "c2" }, { projection: "board.items", key: "c3" }],
          blocked: { intent: "tutorialBlocked" }
        }
      : undefined
});
```

| When | What happens |
|---|---|
| The node is entered | After its `onEnter` stages, before its gate opens or its body runs, `guide` is called with the committed state. A result narrows the gate to `allow` and `blocked` and goes to the `guide` handler (`ui` draws the veil and locks input outside the window); `undefined` shows nothing. |
| A commit while the node waits at its open gate | `guide` is called again (the hook on `model:committed`). A result equal to the last one (deep JSON equality) changes nothing; a new one ends the guide shown and shows the new one; `undefined` lifts it. The commit of an edge never derives: the loop lifts the narrow before it commits the edge that leaves the node. In the engine today a node waits with its transaction open, so every commit is an edge: a guide follows its state through the edges that lead back into its node (`merge` → `apply` → `awaitIntent` derives the next step). The hook serves a commit that is no edge. |
| The node is left | The narrow is lifted and the handler's signal aborted, as for an awaited `guide`. |
| A restore | The bookmark's node is entered again, so its guide is derived again. A bookmark keeps no guide. |
| Fast mode | The narrow applies; nothing is drawn (the `guide` handler of `ui` does not run in fast mode). When the mode goes back to live while the node stands (a walk ends, `setMode("live")`), the guide is shown: the lock and the veil appear as on a live entry, around the window of a target that is laid out, over the whole screen while none is. |
| `guide` throws | The node fails: rollback, retry, then the safe node, as for a body that throws. On entry the node is aborted with `"failed"` before its gate opens; after a commit, the wait at its gate and its body end the same way. The message keeps the thrown text: `[game] The guide of node "board/awaitIntent" threw: no step.` / `Return GuideOptions or undefined from guide.` |
| A dev build, `blocked` names no outcome | The node fails: `[game] The guide of node "path" blocks with "intent", which is no outcome of the node.` / `Add it to outcomes or drop blocked.` The gate lists only the node's outcomes, so such a press would be refused every time. |
| The `guide` handler fails | The log gets the error entry `flow:guide-handler-failed` `{ path }`; the node goes on. |

Any node may carry `guide`; it is meant for a rest node. The awaited `await fx(guide(options))` of a
body keeps working, with the same options. `GuideOptions`:

| Option | Meaning |
|---|---|
| `allow` | The one answer the gate lets through (its payload compared by deep equality when given). |
| `target?` | `{ projection, key }` or a list of them: the window is cut over the target, or over the union of the shown ones, and follows them every frame. Without one the veil covers the screen and every press is outside. |
| `pad?` | Outward padding of the window, screen reference units, 0 when left out. |
| `veil?` | `{ color?, alpha? }` (black at 0.6 when left out), or `false`: nothing drawn, the lock stays. `alpha: 0` draws nothing visible and locks. |
| `blocked?` | The answer, with its payload, a press outside the window gives instead of being lost. A press inside the window that the narrow drops gives it too: another intent, or the allowed intent with another payload (a drop on the wrong cell). A press at a closed gate is held as it is, not converted. The gate takes it beside `allow`; it must be an outcome of the node that waits. |
| `hand?`, `text?`, `highlight?` | Deprecated: not drawn by the engine, kept in the descriptor for a game's own handler; draw them in an `<anchor>` on the targets. They go in the next minor version. |

## What a feature brings

`features.register(name, description)` stores the description untouched. `nodes`, `flows` and
`contribute` are the logic keys `logicOnly` keeps; `animations` (`anim`), `ui` (`ui`), `strings`
(`i18n`), `textStyles` and `textFormats` (`text`) are the V3 interface keys, typed next to the V2 screen keys
(`projections`, `systems`, `components`, `scenes`, `assets`). `emitters` and `filters` are the
V5 keys `effects` reads. `logicOnly` drops every key that is not logic, so a headless test
composes a feature without its screen set.

`GameTypes.emitters` is the emitter id union of a game. `EmitterIdOf<Types>` reads it and falls
back to `string`, as `TextStylesOf` does for `textStyles`.

`GameTypes.textFormats` is the union of the game's number format names. `TextFormatsOf<Types>` reads
it and falls back to `never`: a game that passed none has the four built-in formats, and a name it
never declared does not compile. `textFormats` is structural (`FeatureTextFormats`), as
`textStyles` is: `flow` carries the map, `text` checks it at start.

`systemsRun`, the key of 0.15.3, is gone: the type refuses it (`never`). A system now runs while
its query has an entity, and `scenes` on `system()` limits it to some scenes; delete the key. The
rule and the migration are in the world README, "When a system runs".

### Sub-features

A feature may declare sub-features: `defineFeature("episodes", { features: [episodesKitFeature,
ep01Feature, ep02Feature] })`. A sub-feature is an ordinary feature plugin, in a folder of its own
inside its parent's folder. Its flow id must still differ from its name: `defineFeature("ep01", {
flows: [ep01Flow] })` with `ep01Flow = defineFlow("ep01Story", …)`, as in the episodes game
(`tests/fixtures/episodes-game`).

- The plugin carries its children in `features` (`[]` for a leaf); its `logicOnly` carries their
  `logicOnly`, and keeps the `features` key of the description, so a headless registry knows the
  parents too.
- `defineFeature` throws for an entry of `features` it did not make (a game in JavaScript, or one
  that casts), naming its index. It copies the list: a later push to the game's array changes
  nothing.
- The parent's `onInit` checks with `ctx.has` that the app composes every child, in any order,
  and throws at `createApp` for the first one missing:
  `[game] Feature "episodes" declares the sub-feature "ep01", but the app does not compose it.`
- `flattenFeatures(list)` turns a list of trees into the flat plugin list `createApp` takes:
  depth-first, a parent before its children, in declaration order. `defineGameApp` does it; a raw
  `createApp` calls it, also with `logicOnly` trees. A flat list comes back unchanged. An entry at
  any depth that is not a feature throws, with its path (`list[0].features[1]`).
- `features.register` records the parent of each declared child and refuses a child that a second
  feature declares, naming both: a sub-feature has one parent. `features.all()` gives `parent` for a
  sub-feature, whatever the registration order, and no `parent` key for a top-level feature.

```ts
const app = createApp({
  plugins: flattenFeatures([homeFeature.logicOnly, episodesFeature.logicOnly]),
  pluginConfigs: { flow: { mainFlow } }
});
app.flow.features.all().find(entry => entry.name === "ep01")?.parent; // "episodes"
```

### Which feature is on the stack

Feature `F` is on the stack when at least one frame of `flow.state().stack` (every frame,
the outer frames of the sub-flows that will be returned to included) addresses an entry whose
`owner` in `flow.describe()` is `F`:
`describe().flows[frame.flow]?.nodes[frame.node]?.owner === F`. The owner is the feature that
lists the node in `nodes`, or else the flow in `flows`. No API is added for it: `assets` reads it
to release a `"leave"` bundle.

- Only `F` itself counts: a node of a sub-feature does not keep its parent on the stack, and a
  node of the parent does not keep a child. A parent that enters its child through a sub-flow node
  is on the stack in the outer frame anyway.
- A flow contributed to a slot (`contribute`) that its feature does not list in `flows` has no
  owner. List it in `flows`. The owner rule is part of the graph hash, so it does not change.
- `flow:rest` fires after the edge committed and `stack` moved to the rest node, before that
  node's `begin`, `load` and `scene` stages: the scene mounted at that moment is still the one of
  the node before.

The `onEnter` stages of a node read the state it is entered with: the state the edge into it
committed, the bookmark's state after a restore, and the state the safe node's `recover`
committed after a give-up.

## Slots

A slot is an extension point of a flow: a node whose body runs the flows features contribute to it.
The flow that holds the slot declares it and routes its outcomes; the features fill it.

```ts
// The main flow leaves room for an episode step. A contribution may send the player to the shop.
const episodeStep = slot("episodeStep", { shop: type<{ tab: string }>() });

const mainFlow = defineFlow("main", {
  nodes: { home, episodeStep, shopSheet },
  start: "home",
  edges: {
    home: { play: "episodeStep" },
    episodeStep: {
      done: "home",
      shop: to("shopSheet", (handBack: { tab: string }) => ({ ...handBack, from: "story" }))
    },
    shopSheet: { back: "episodeStep" }
  }
});

// A feature fills the slot. contribution() checks the outcomes of storyFlow against the slot.
const storyFeature = defineFeature("storyFeature", {
  flows: [storyFlow],
  contribute: { ...contribution(episodeStep, { flow: storyFlow, order: 10 }) }
});
```

- **Outcomes.** Every slot has the outcome `done`. `slot(name, outcomes)` declares more, each with
  the type of its payload, as a node declares its outcomes. The flow that holds the slot gives each
  one an edge: the compiler requires it, and checks the annotated parameter of a `to()` mapper
  against the payload. `done` cannot be declared: it is a compile error, and a `TypeError` when
  `slot()` runs past a cast. A slot without declared outcomes is the same plain data as before, so
  `describe()` and the graph hash of an existing game do not change.
- **Contributions.** They run in `order`, lowest first. `when(snapshot)` skips one; it reads the
  committed state, also what an earlier contribution of the same slot wrote. A contribution may
  hold a slot of its own.
- **`done` and a declared outcome.** A contribution that exits `done` hands over to the next
  contribution whose `when` holds; with none left the slot takes its `done` edge. A contribution that
  exits an outcome the slot declares leaves the slot at once, with its payload: the later
  contributions do not run, and the slot takes its own edge of that outcome. A slot that declares
  no outcome treats every exit as `done`.
- **The next entry** of a slot starts again at its first contribution. There is no resume index
  and the bookmark keeps none: the progress of a story lives in the game state its `when` reads.
- **Journal.** The slot's own edge is an edge like any other: a journal entry and a `flow:edge`
  with the slot's path, the outcome (`done` or the declared name) and the payload. A named leave
  is two edges: the contribution's last edge, which leads back to the slot, then the slot's edge.
- **Checks at `run()`.** It refuses a contribution of a slot that declares outcomes when the flow
  declares an outcome the slot does not, and one slot name declared with different outcomes in two
  flows. It warns (`flow:graph-warning`) when a contribution declares named outcomes but its slot
  declares none, so the slot ignores them, and when a slot that declares outcomes has two or more
  contributions without `when`: a named exit leaves the slot, so the later one runs only when the
  earlier one exits `done`. A slot never counts as a rest node: a loop through it must rest
  elsewhere, and the cap of edges without a rest node (above) catches one that does not.
- **`contribution(slot, { flow, order, when? })`** returns `{ [slot.name]: { flow, order, when? } }`
  to spread into `contribute`, with no `when` key when none was given. The compiler checks every
  outcome of the flow: `done`, or an outcome the slot declares whose payload fits. A slot that
  declares none takes any flow, and a flow without outcomes fits any slot. A raw `contribute: {
  episodeStep: { flow, order } }` stays valid: `run()` checks it by name only.
- **A table built from names.** An edge table a helper builds in a loop (one builder per episode)
  has `string` keys, so the compiler cannot prove a named exit or its payload there. Declare such a
  table literally, or give its rows a type with `satisfies`.

## Configuration

| Key | Type | Default | Meaning |
|---|---|---|---|
| `mainFlow` | `AnyFlow \| undefined` | `undefined` | The top-level flow. Required before `run()`. |
| `safeNode` | `string \| undefined` | `undefined` | Checkpoint entered after a failed retry. `undefined` is the main flow's `start`. Its `recover` runs first. See [When a node fails](#when-a-node-fails). |
| `retries` | `number` | `1` | Retries of a failed transition before `safeNode`. |
| `settleTimeoutMs` | `number` | `2000` | How long `onStop` waits for the active node to settle after abort, in real milliseconds. |
| `journalLimit` | `number` | `500` | Journal entries kept between checkpoints. |
| `holdMs` | `number` | `0` | How long an answer a closed gate refused is kept for the next gate, in milliseconds of game time. `0` is the frame it was given in, `Infinity` is until the next gate opens. See [The gate hold](#the-gate-hold). |

```ts
const app = createApp({
  plugins: [boardFeature],
  pluginConfigs: { flow: { mainFlow, safeNode: "home" } },
  onStart: ctx => {
    ctx.flow.run().catch(showFatal);
  }
});
```

The graph is started by the consumer, never by the plugin: an endless awaited loop in `onStart`
would never let `app.start()` resolve.

## Events

| Event | Payload | When |
|---|---|---|
| `flow:edge` | `{ flow, node, outcome, payload, next, patches, index, now }` | After the commit of an edge. A slot emits its own `done` edge after its last contribution ended, also when it had none; each one is a journal entry. A contribution that exits an outcome its slot declares makes the slot emit its own edge of that outcome right after the contribution's last edge: `node` is the slot node, `outcome` the declared name, `payload` the contribution's. The recovery of the safe node is an edge too: `node` and `next` are the safe node, `outcome` is `"recover"`. `now` is the node's moment: `clock.now()` read once after the node's `onEnter` stages, the moment its scene stands; the body reads the same moment as `now`. |
| `flow:rest` | `{ path, checkpoint }` | On entering a rest node, also one that starts a slot contribution (`"afterOrder/show"`). The save goes to the provider and `bookmark()` names this node. Also once when a bookmark is entered, for a transit node too: `path` is then no rest node and `checkpoint` is false. And once after the recovery of the safe node, before that node is entered. |
| `flow:error` | `{ path, error, rolledBackTo, retry }` | After a rollback. The log has the same failure first, as the error entry `flow:error`. See [When a node fails](#when-a-node-fails). |

No engine plugin hooks these events in V1. They are for the game, for projections and for devtools.

Rare notifications for the plugins above — preload, editor, analytics. None expects an answer: the
loop itself never uses the event bus.

## The edge timer

An agent build (`__MOKU_GAME_AGENT__`, set by `moku-game dev` and `moku-game build --debug`) times every edge on the
page clock of `time.agentClock()`. `flow.edgeTimes()` answers the ring of the last 256 edges, `Flow.EdgeTiming`: the
edge of index `i`, counted from 0 since the app started, sits in slot `i % capacity`, and `written` counts every edge
timed. It is a live view, the same object every call and never reset by a stop: read it, never write it, and copy
what is kept past the frame.

| Column | Per edge |
|---|---|
| `node`, `outcome`, `next` | The path of the node that took the edge, the outcome and the path it leads to. |
| `at` | The page clock at the start of the edge. |
| `ms` | The whole edge: the commit, the journal and the `flow:edge` emit. |
| `commitMs` | `transaction.commit()`, with the `model:committed` listener that runs inside it. |
| `hooksMs` | The `flow:edge` emit, with the listener that runs inside it. The bus awaits each listener, so only the first one and its part up to its first `await` run inside the emit. |
| `bodyMs` | The node body's first synchronous slice: from the call to its first `await`, the whole body for one that awaits nothing. NaN when no body ran: a node without `run`, a slot's edge, a substituted sub-flow, the recovery edge of the safe node, and the edge of a world event that ended a rest node. |
| `wallMs` | From the node's entry (before its `onEnter` stages) to the start of its edge: stages, body and the wait at the gate. NaN for an edge no node entry led to: a slot's edge, a substituted sub-flow, the recovery edge. |

The timer allocates nothing per edge: a clock read stays in a local or goes into a typed array, and the strings are
stored by reference. Every measurement point sits inside the inline guard
`typeof __MOKU_GAME_AGENT__ !== "undefined" && __MOKU_GAME_AGENT__`, so a release bundle folds it away and drops
`runner/timing.ts`; `edgeTimes()` answers `undefined` there.

## Lifecycle

- **onInit** `connectFlow` posts `clock.onElapsed` into the inbox, flushes effect completions and
  ages the gate hold in `time.onFrame("signals")`, with the frame and the elapsed game time of
  that frame, and registers the `schedule` effect handler with `{ runInFast: true }`. `onInit` has no access to the plugin's own API, so it builds its own
  module objects over `ctx.state` — the modules keep their data there, so it is the same gate and
  the same fx the API uses. In an agent build with `time.agentClock()` it starts the edge timer of
  `edgeTimes()`.
- **hooks** `lifecycle:changed`: `resumed` pokes the clock; a `"background"` push starts
  `model.store.flush()` and keeps its promise in `state.runner.flushing` for `onStop`.
  `model:committed`: while a node with a `guide` waits at its open gate, a commit that is no edge
  derives its guide again (`state.runner.guide`, cleared when the node is left, at a restore and
  when the loop starts).
- No `onStart`. The game calls `flow.run()` itself.
- **onStop** is `({ config, state }) => stopRunner({ config, state })`: aborts the active node,
  wakes a pending pointer wait, awaits settle up to `settleTimeoutMs` of real time, with or without
  a frame loop, and discards an open transaction. `flow` stops before `model`, so `model` still
  flushes afterwards. The background flush started by the hook never rejects: the store logs its failure, and the flush in the `onStop` of `model` reports a lasting one. When the deadline wins, the stop stays on record, so a loop that wakes later still stops.
- A throw inside the `lifecycle:changed` hook reaches the framework `onError`, which writes the
  error entry `"game: a hook failed"` to the log.

## Dependencies

`time` for the `signals` phase, `isRunning()`, the `elapsed` the gate hold is aged with,
`wake()` on every edge (an edge is the moment the
screen has something new to show, so the idle cap is lifted for it) and, in an agent build,
`agentClock()` at init, the page clock of the edge timer, `lifecycle` for the hook,
`model` for the store and the `model:committed` hook that derives a node's guide again, `clock` for
`now`, `onElapsed`, `poke` and the `schedule` effect. A node
never touches the clock: it writes `await fx(schedule(rules.nextDue(player, tables)))`, or `await fx(schedule())` to cancel the pending timer.
