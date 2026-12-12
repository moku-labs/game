# scenes

> Standard plugin — a scene is a declaration, not a manager. A bundle, the bundles of state it names, named layers, a list of projections, optional music. A node names its scene; the switch runs inside `flow.onEnter("scene")`, and the veil over the scene being left goes up at `flow.onEnter("begin")`, before anything is downloaded.

There is no scene life cycle to learn. The four mechanisms already exist: bundles in `assets`, layers and projections in `world`, the switch moment in `flow`. This plugin is the sentence that joins them.

```ts
// features/board/view/scene.ts
export const boardScene = defineScene("board", {
  bundle: "board",
  layers: { background: {}, cells: {}, items: { sort: "y" }, lifted: {}, fx: {} },
  projections: [boardCells, boardItems, boardGenerators]
});

// features/board/nodes/await-intent.ts — the node names the scene
export const awaitIntent = defineNode({ scene: "board", rest: true, outcomes: { merge: type() } });

// features/board/index.ts — the feature lists it
export const boardFeature = defineFeature("board", {
  flows: [boardFlow],
  scenes: [boardScene],
  projections: [boardCells, boardItems, boardGenerators],
  assets: boardAssets
});
```

## `defineScene(id, scene)`

| Key | Type | Meaning |
|---|---|---|
| `bundle` | `BundleKey` | The bundle the scene needs. Awaited before anything is mounted |
| `bundles` | `(state: SceneState<Player, Session>) => BundleKey[]` | Optional. The bundles that depend on the committed state, such as the episode the session plays. Awaited with `bundle`, every time a node enters the scene |
| `layers` | `Record<string, { sort? }>` | Layer name to its sort rule. The order of the lines is draw order, bottom first. A layer `ui` is appended |
| `projections` | `ProjectionSpec[]` | The projections the scene mounts. Their `layer` and `lift` are checked against the keys of `layers` and `ui` |
| `music` | `AudioKey` | Optional. The audio keys of the game (`G["assets"]`). Carried in `scenes:changed`, so `audio` needs no lookup |
| `leave` | `SceneLeave` or `(sw: LeaveSwitch) => SceneLeave \| undefined` | Optional. What a live switch shows over this scene when it is left: a veil and a loader, merged field by field over `config.leave`; `false` shows nothing. `leave.transition` adds a [transition](#a-transition-between-scenes) from the last frame of this scene to the next one. A function is asked per switch with `{ from, to }`; with it the scene is no longer plain data. See [What a switch shows over the scene being left](#what-a-switch-shows-over-the-scene-being-left) |
| `enter` | `SceneEnter` | Optional. What a live switch to this scene shows: `{ cover: { color?, alpha? }, transition? }`, the colour and the alpha of the veil over the scene being left, and a [transition](#a-transition-between-scenes) that replaces the one the scene being left writes. See [A switch to the scene: `enter`](#a-switch-to-the-scene-enter) |

The layer names are inferred from the keys of `layers`, and `NoInfer` keeps `projections` out of that inference: a wrong `layer` or `lift` is an error on the projection that is wrong, with no generic at the call site. The same check runs at run time for a caller without types:

```
[game] Scene "board": projection "board.items" names layer "itemz".
  Declare it in layers or fix the name.
```

## The appended `ui` layer

Every scene gets `{ name: "ui", sort: "order" }` on top of the layers it declared, so the HUD and the popups always have a place to mount and a game never has to remember the line. A scene that declares `ui` itself keeps the place it wrote it in and gets no second one — that is how a game puts an `fx` layer over the HUD. The layer check runs after the append, so a projection may name `ui` as its `layer` or its `lift` without declaring it, and a name that is neither declared nor `ui` is still rejected, by the compiler and at run time.

```ts
defineScene("board", { bundle: "board", layers: { cells: {}, items: { sort: "y" } }, projections: [hudPanel] }).layers;
// [{ name: "cells", sort: "none" }, { name: "items", sort: "y" }, { name: "ui", sort: "order" }]
```

`sort` left out means `"none"`, except on a layer named `ui`, which sorts by `Order`: the roots of a scene draw there
in the order of its `projections`, and a popup over them. A scene that writes `ui: { sort: "none" }` keeps insertion
order. An integer-like layer name such as `"1"` throws: JavaScript lists integer keys first, so the draw order would not be the one that was written. The result is frozen data (plain data, unless `leave` is a function of the switch: that function is kept as it was written), so it is a helper and not an API member; `defineGame<Types>()` returns it typed as `DefineScene<AssetKey, BundleKey, Player, Session>`.

## The HUD layer: `{ above: "overlays" }`

A layer that says `above: "overlays"` is the scene's HUD layer: it is drawn above every overlay and is never part of the picture an overlay keeps (renderer, "Overlays and the HUD"). A scene that declares a HUD layer and no `ui` gets `ui` right under the HUD layer, not on top: popups are overlays and draw under the HUD. Layers declared after the HUD layer (a drag layer such as `lifted`) stay above it. The roots of the HUD layer never take the keyboard: Escape and the phone's Back press go to the top sheet under it (ui, "Keyboard focus"). A scene without `above` gives the same list as before.

```ts
defineScene("ward", { bundle: "ui", layers: { scene: {}, hud: { above: "overlays" } }, projections }).layers;
// [{ name: "scene", sort: "none" }, { name: "ui", sort: "order" }, { name: "hud", sort: "none", above: "overlays" }]
```

Three mistakes throw:

```
[game] Scene "ward": two layers say above "overlays" ("hud", "top").
  Keep one HUD layer.
[game] Scene "ward": the layer "ui" comes after the HUD layer "hud".
  Declare ui before it: popups are overlays and draw under the HUD.
[game] Scene "ward": the layer "hud" has above "ui".
  Use "overlays" or leave it out.
```

## Bundles of state: `bundles`

A scene may name bundles that depend on the committed state. `bundles` receives `SceneState`: the frozen `player` and `session` of `model.store.snapshot()`, in a frozen wrapper, never the draft of the node being entered. Through `defineGame` it is typed with the game's `Player` and `Session` and must return the game's bundle keys, so `() => ["ep03"]` and `session.level` do not compile. The loose `defineScene` reads the state as `Json`; annotate the parameter (`({ session }: SceneState<Json, { episode: string }>) => …`) and the session type is inferred from it.

```ts
// features/location/view/ward.ts: the room is the art of the episode the session plays.
export const wardScene = defineScene("ward", {
  bundle: "location",
  bundles: ({ session }) => [session.episode], // "ep01" | "ep02"
  layers: { room: {}, glow: {} },
  projections: [wardRoom, wardGlows]
});
```

`bundles` is pure and cheap, and reads nothing but the state it gets: the engine asks each scene once per committed state and reuses the answer until a commit replaces `player` or `session` (the switch, the re-read and the progress table share one memo; the look-ahead of `assets` keeps its own). A throw is never kept: the next node asks again. A throw rejects the node, so `flow` rolls it back with the world untouched. A result that is not a list of names throws:

```
[game] Scene "ward": bundles() must return a list of bundle names.
  Return the bundle keys the scene needs, such as ["ep01"].
```

The list the scene names is its `bundle` first, then what `bundles` returns, in order, each name once (`namedBundles` in `bundles.ts`, which `assets` reads the same way). A scene without `bundles` names its `bundle` alone and has no `bundles` key: a flat game's scene objects are the same as before.

## API

| Method | Behaviour |
|---|---|
| `current()` | Id of the mounted scene. `undefined` before the first switch and after stop |
| `expect(id)` | The scene the next node without its own `scene` mounts: a rest node, or a transit node in live mode. The restore door calls it with the scene of a bookmark. An id no feature declared throws `[game] Scene "<id>" is not registered.` |

Nothing else is public. A scene is switched by the graph, never by a call: the plugin answers one question and takes one order, for the restore door.

```ts
// A fresh page restores a bookmark taken at the Settings popup over Home.
app.scenes.expect("home");
await app.flow.restore(bookmark); // resolves when the popup's gate is open
app.scenes.current(); // "home"
```

## The switch

`Stage` in `flow` is `"begin"`, `"load"`, then `"scene"`, each awaited before the node body. At `"begin"` a live switch only shows its look over the scene being left and returns (see [What a switch shows over the scene being left](#what-a-switch-shows-over-the-scene-being-left)); the node preload of `assets` at `"load"` is done when the switch starts. The scene still awaits its own bundles, because they may not be in that preload. There are two paths: the **switch** to another scene, and the **re-read** at a node that keeps the mounted scene.

| Step | What happens |
|---|---|
| 1 | `node.over`: the target is the pending scene, whatever is mounted, and the record is cleared. Nothing pending: return. An over transit node in fast mode always returns and leaves the record alone. An over node that names a scene is a `ctx.log.warn` |
| 2 | Fast mode on a transit node: record the scene as pending and return |
| 3 | Live mode on a transit node: the target is `node.scene`, and the record is left alone. Without a scene of its own the target is what was recorded or expected, and the record is cleared |
| 4 | On a rest node: the target is `node.scene` or what was recorded or expected; the record is cleared |
| 5 | No target: return. A rest node with no scene and nothing mounted is a warning |
| 6 | The target is already mounted: return |
| 7 | No such scene: throw `[game] Scene "bord" is not registered.` The static check of `flow` normally catches it first |
| 8 | `named` = the scene's `bundle` and its `bundles` of the committed state. A throw rejects before any load |
| 9 | `assets.load` for every name at once, all awaited, raced against the node's abort signal. The first failure rejects |
| 10 | Live mode only: `assets.warm` for every name at once, all awaited, raced against the abort. The textures go to the GPU `renderer.uploads` a drawn frame while the old scene is still on screen, so the frame that shows the new scene uploads nothing (F61: on a Galaxy A26 the first switch to a board took one frame of 284 ms with 8 uploads in it). Textures already on the GPU, headless, no device or `uploads: 0` answer at once. A warm that fails is a warning, never a rejection. A fast walk skips this step |
| 11 | Aborted, or the plugin stopped during the warm (a stop answers a waiting upload instead of rejecting it): return. Nothing was touched, the old scene is still there |
| 12 | Live mode, the world running live and a drawing renderer (`renderer.host.ready()`): the scene is built aside, see [The next scene built aside](#the-next-scene-built-aside). It ends in the block of step 13, with `projection.commit()` in the place of `mount` |
| 13 | One synchronous block: `setLayers` → `unmount` what only the old scene lists → `mount` the new scene's list (a projection both list stays, see below) → `current` → `world.ecs.setScene(id)` → `named` → `assets.sceneBundles(named)` → `time.wake()` → `time.sceneChanged()` → `scenes:changed` |

**The scene of the systems.** `world.ecs.setScene(id)` in the block of step 13 tells the world which scene is mounted, so a system with `scenes: ["board"]` runs while the board is mounted, and while it leaves: the world keeps the scene before as leaving until nothing carries `Exiting` any more (world README, "When a system runs"). A failed or aborted switch returns before the block, so the world keeps the old scene.

**The re-read.** At any other node (no target, or the mounted scene: a rest node, a live transit node, an over node) a mounted scene with `bundles` is read again from the committed state. The same list, in the same order: nothing happens. Another list: every name is awaited. In live mode the node then waits, as a switch does (step 10), for `assets.warm` of the bundles the list names and the one before did not, so their textures go through the upload queue, `renderer.uploads` a drawn frame, before the node rests and not inside the frame that first draws them (F254: a 6 MiB panorama at a memory cut took 6 long frames on the A26). A bundle named before is not warmed again; a fast walk does not warm; a warm that fails is a warning; headless, no device or `uploads: 0` answer at once. Then `named` is replaced and `assets.sceneBundles(named)` is told. No mount, no `scenes:changed`, no `time.wake()`, no `time.sceneChanged()`. An abort, or a stop, during the loads or the warm keeps the old list. A scene without `bundles` is never re-read, and a transit node of a fast walk neither switches nor re-reads.

| Case | Behaviour |
|---|---|
| Node without `scene` | The current scene lives on. A popup stands on the scene under it |
| `over` node | Takes the pending scene, whatever is mounted, and clears the record: a restore at a popup after `expect` builds the scene under it, whether the popup is a rest node or a transit node that waits for its answer. The pending scene is already mounted: nothing is built. Nothing pending: it never switches, and after it closes the node under it is active again on the same scene. An over transit node of a fast walk mounts nothing and keeps the record. A scene recorded by a fast walk at a transit node is taken by an over rest node too |
| Transit node in live mode, no `scene` | Mounts the pending scene and clears the record: a restore at a transit node on a fresh page builds the expected scene. Nothing pending: nothing happens, and no warning |
| Abort during the load | The callback returns. A rejection would be a node failure; `flow` handles the abort itself |
| Bundle load fails | The callback rejects. `flow` rolls back, emits `flow:error` and re-enters the rest node, whose scene is still mounted |
| `mount` throws | Same path as a failed load |
| A `view` throws in the build start of a live switch | Same path: the world drops what the build spawned first, so nothing is mounted |
| Shared projection in both scenes | Stays mounted when both declare its layers alike: the same entities, no exit and no enter, its motions run on, and its screen roots move to their place in the new list. Declared otherwise: unmounted and mounted again ("A projection both scenes list") |
| Fast walk | Transit nodes only record. The switch happens once per rest point, and a headless run really mounts |
| `restore`, rollback, deep link | Same path: the node is entered and the scene is built from the declaration. A restore target that names no scene keeps the current scene, so checkpoints name theirs |
| Restore at a scene with `bundles` | The store holds the bookmark's state before the node's stages run, so the switch reads `bundles` from the restored session: the ward of `ep02` is mounted once `location` and `ep02` are in, before the gate opens, and `ep01` is never fetched. `flow.restore` of a rest node resolves before the stages; `await app.flow.walk([])` returns with the scene standing |
| Safe-node recovery | The recovery edge is committed before the stages. A safe node that keeps the scene re-reads `bundles` from the recovered state and awaits what its `recover` named before the gate opens, without mounting again; one that mounts a scene reads it on the switch path. A `bundles` that throws at the safe node is fatal |
| Headless, plain Bun | Everything runs. Layers are stored, projections mount, entities exist per layer. No pixels, because `renderer` is inert |
| Leaving a scene | `unmount` flushes the motions and the despawn queue of every projection only the old scene lists, at once |

A load that fails after the abort is logged with `ctx.log.warn` and never thrown: nobody waits for it any more.

## The next scene built aside

A live switch with a drawing renderer builds the next scene while the old one stays current, drawn
and alive, and swaps it in one frame (spec 31, F61 S2). What a game sees:

- **The switch ends later.** The steps up to the warm are as before. Then the logic of the coming
  scene runs over the next frames: its projections' `view` at the build start, the elements of its
  JSX by root and by part, its layout once and its first application in parts, and the renderer
  makes its Pixi views, all off the stage, in the budget of each frame after the live work: `buildMs`, by default two thirds of the frame interval the loop runs at when
  the build starts (11.1 ms at 60 Hz, 5.56 ms at 120 Hz). Their first draw is the swap frame. On a phone
  the swap comes some frames later than the old one-block switch did, up to about 0.15 s after the
  tap.
- **The old scene stays.** Until the swap `app.scenes.current()` answers the old scene, nothing of
  the new one is drawn, hit, found with `ui.find` or shown by the `ui`, `locate` and `render` doors,
  and its `enter` motions and hooks wait. The projections only the old scene lists keep what they
  showed when the switch began, as in a one-block switch: the state of the next node never reaches
  them, and they leave with the swap. The gate stays closed, as during the bundle wait: the
  first tap after the switch lands on a complete scene.
- **The swap.** The first frame `world.projection.built()` answers true, the `signals` callback of
  the build runs the block of step 13 with `projection.commit()` in the place of `mount`, in the same
  order, and `scenes:changed` is emitted there; under a floor on the swap (`loader.holdMs`, see
  [What a switch shows over the scene being left](#what-a-switch-shows-over-the-scene-being-left)) it
  is the first such frame the floor passed in. The next frame is the swap frame: the old roots play
  their exit, the held enters of the new scene start and every view of it is hung in one block. A
  build with nothing left for `ui` and the renderer (a scene of kept projections only) commits at
  once, inside the switch, with no frame between, unless a floor holds it.
- **The coming bundles are held** from the build start (`assets.sceneComing(named)`), so neither the
  budget nor a `"leave"` release takes them while the old scene is up; `assets.sceneBundles` stays at
  the swap, so the old scene's bundles stay held until its exit is over (F51b).
- **An abort** of the node during the build (a restore, the inbox, a stop of the runner) discards
  it: the world despawns what it made with no motion, the coming list is emptied and the switch
  returns. The current scene, the layers, the scene of the world's systems, the named bundles and
  the mounted projections were never touched. A stop of the plugin drops the frame callback and
  lets the switch return; `world.onStop` clears the rest.
- **One block instead.** A fast walk (a restore, a test walk), a world that runs fast or paused by
  the time the build would start (the restore of a repro enters its checkpoint live and walks its
  route fast), a renderer without a device (headless, a lost device) and a switch where a
  projection both scenes list is declared on other layer rules (the world answers `build` with
  false, see "A projection both scenes list") take the one-block path. The last one is warned in a
  dev build, `scenes:build-skipped` with the scene and its projections. A world that stops running
  live during a build skips its `layout` phase, where `ui` lays the coming scene out: the build is
  discarded and the scene mounted in one block, so a walk that waits for the gate never waits for
  good.

```ts
// The default: two thirds of each frame, read at the start of every build (11.1 ms at 60 Hz, 5.56 ms at 120 Hz).
createApp({ plugins: [...screen, boardFeature], pluginConfigs: { scenes: { buildMs: "auto" } } });

// A game on a slow phone gives the next scene a fixed 3 ms of each frame: the switch takes a frame or two more.
createApp({ plugins: [...screen, boardFeature], pluginConfigs: { scenes: { buildMs: 3 } } });
```

**Tests of a game.** A live-renderer test that steps a fixed number of frames after a switch, or
awaits the gate without stepping frames, sees the switch later: step frames until `scenes:changed`
or the gate opens. "Drawn in the first frame after the switch" reads "drawn in the first frame after
the commit". A headless test and a fast walk keep their timing.

**Known limit.** When a scene stays mounted and the committed state changes what `bundles` names (a restore of another episode while the ward is up), the projections reconcile on `model:committed` before the scene stage awaits the new bundle, so the new art may be missing for the frames of that load (the texture lookup of `assets` warns and loads it). A switch never shows a scene before its bundles are in.

## What a switch shows over the scene being left

From the start of a live switch to its swap, the renderer draws a veil over the scene being left and, when the switch
is slow, a loader above the veil (spec 33, slice A2). The player sees an answer to the tap in the next frame, also on a
first visit whose textures still go to the GPU; the swap happens under the veil, which then fades out over the new
scene.

```ts
// What a game gets when it writes nothing.
pluginConfigs.scenes.leave = { cover: { color: 0x000000, alpha: 0.45, inMs: 50, outMs: 150 }, loader: { afterMs: 400 } };

// Per scene, merged field by field over the config; `false` turns a part or the whole off.
defineScene("board", { ..., leave: { cover: { color: 0x0b1020, alpha: 0.6 }, loader: { texture: "ui.loader.ring" } } });
defineScene("ward", { ..., leave: false });
// Or a function of the switch: the memory dissolves into the ward under the veil alone, and keeps the loader elsewhere.
defineScene("memory", { ..., leave: sw => (sw.to === "ward" ? { loader: false } : undefined) });
```

| Part | Field | Default | Meaning |
|---|---|---|---|
| `cover` | `color` | `0x000000` | The colour of the veil |
| | `alpha` | `0.45` | The alpha it fades in to, 0 to 1 |
| | `inMs` | `50` | Clock milliseconds from 0 to `alpha`, from the switch start |
| | `outMs` | `150` | Clock milliseconds back to 0, from the swap. `cover.alpha: 0` still times a layer loader's fade over it; a ring or a texture goes at once |
| `loader` | `afterMs` | `400` | Clock milliseconds after the switch start the loader waits for; a switch done sooner shows none. `0` shows it from the first drawn frame |
| | `holdMs` | `0` | Milliseconds after the switch start, on the clock or in game time, before the swap may happen: a floor, see **The floor** below |
| | `texture` | none | An asset key: the game's texture turns at the centre of the frame, once a second |
| | `projection` | none | A registered projection: kept built and hidden while the scene stands, shown once the loader is due, its layer drawn above the veil; it fades out with the veil after the swap |
| `transition` | `SceneTransition \| false` | none | A picture of the last frame of the scene being left drawn over the next scene from the swap, see [A transition between scenes](#a-transition-between-scenes). A level that writes one replaces the one below whole (no field merge); `false` turns it off for this scene |

With neither `texture` nor `projection` the loader is a white ring the engine draws.

- **The scene being left decides.** Its `leave` over `config.leave` over the engine's default, field by field: a scene
  that writes `cover: { color }` keeps the config's alpha and times. This merge is the plugin's own, on top of the
  kernel's shallow merge of `pluginConfigs`: a game's `pluginConfigs.scenes.leave` replaces the whole default object
  at the kernel, and scenes then takes every field the game left out from its fallback (`FALLBACK_LEAVE` in
  `leave.ts`, the same value as the default config in `index.ts`). `false` at a level turns both parts off there; a
  part written over `false` starts from the engine's default. `texture` and `projection` are one choice: a level that
  names either replaces both of the level below, and with both named the projection is drawn. The type of `texture` is
  the game's asset key through `defineGame`.
- **A function of the switch (F160).** `leave` may be `(sw: LeaveSwitch) => SceneLeave | undefined`, with `sw` a new
  frozen `{ from, to }`: the ids of the scene being left and of the scene being switched to. Its result stands where the
  static `leave` of the scene stands, merged over `config.leave`; `undefined` means the scene wrote nothing, so
  `config.leave` shows alone. The engine calls it once per switch that shows a look, when the look starts (`to` is the
  scene switched to), and once when the scene stands live, for the loader it holds (`to` is the scene itself, see the loader hold
  below). A fast walk, a world that does not run live and a headless app call nothing. The first scene of a run shows
  no look, but is asked once for its hold when it stands live. No call is made in a frame, and the `scene` stage of a
  node does not ask again for a switch whose look its `begin` stage found to be nothing. The result is checked like a value written in the scene; a function that throws or a
  result of the wrong shape is logged (`scenes:leave-failed`, with the scene and `to`, and the error as the third argument) and the scene is read
  as having written nothing, so the switch goes on with the config's look. `config.leave` stays a value: a function
  there throws at `createApp`.
- **When.** Only a real scene change on a live run, while the world runs live, with a drawing renderer
  (`renderer.host.ready()`): the switches that build aside. A fast walk (a restore, a test walk), a node entered live
  while the world walks fast or stands paused (the restore of a repro), a headless app and the first scene of a run
  show nothing, and so does a switch whose look resolves to nothing.
- **The start.** The look is handed to `renderer.sync.leave.show` at the `begin` stage of the node (spec 33, slice A3),
  the first stage of entering it, before the `load` stage of `assets` downloads the coming scene's bundles: the veil is
  in the next frame, also on a cold first visit (with slice A2 alone it came only after that download, as measured on
  the A26). The `begin` stage reads the target by the rules of steps 1 to 4 without touching the pending record, and starts
  the look only for a real change to a registered scene; it never waits. The `scene` stage of the same node takes the
  look over, so a switch shows one look. A switch the `begin` stage did not see shows it at its own start, right after
  `bundles` was read.
- **The swap.** Once the scene stands (the block of step 13, a commit or a one-block mount), `renderer.sync.leave.land`:
  the veil fades out over `outMs` above the new scene, then leaves the stage. A ring or a texture loader goes at once;
  a loader projection fades out with the veil (F107 part 3, below). A swap before the look's first step, which runs in
  the `render` phase of a frame, shows nothing of the look, unless a floor holds it.
- **The floor.** `holdMs` keeps the old scene until that many milliseconds after the switch start, counted on the clock
  of the look or in game time (`time.elapsed`), whichever passes first, so a loader that opens over 260 ms is seen opening however fast the next scene comes. The scene builds at
  once and the commit waits, and the swap also has one drawn frame of the look behind it, even when one long frame ate
  the whole floor. A switch slower than the floor gets nothing added, and `holdMs: 0` lifts the floor of the level below.
  A switch with no look, `loader: false`, a fast walk, a world that does not run live and a headless app have none. A
  world that leaves live during the wait ends it with a one-block mount, and an abort discards the build as always. A
  build the world refuses (`scenes:build-skipped`) swaps in one block without waiting. Input stays closed: the gate
  opens after the swap, as for any switch. The loop is kept awake during the wait, as it may stop at `idleFps: 0`. On a device the
  two run together. A test with a drawing renderer on a fake clock that stands, as the pixel leg of a visual test, gets
  the swap after `holdMs` of stepped frames (F156). `buildMs` in the log of an agent
  build counts the wait.
- **Without a swap.** An abort of the node (a restore, the inbox, a stop of the runner) drops the veil and the loader
  at once, from the abort listener of the switch; a switch that throws (a failed load, a `bundles` or a `view` that
  throws) drops them before its rejection. A `load` stage that throws (a download that failed) never reaches the
  switch: `flow` aborts the node with reason `"failed"` before it rolls back, so the abort listener drops the look at
  once, before the rest node is entered again, before a safe node's `recover` waits at its gate, and before `run()`
  rejects on a fatal failure. The `begin` stage of the next node drops a look left over all the same (a backstop). A
  look the `scene` stage of its node does not use (the expected scene changed between the stages) is dropped there,
  and one `begin` started for another scene than the one the switch mounts is dropped and shown again for it. A stop
  of the plugin forgets the look; the renderer drops it at its own stop.
- **No tap.** The veil and the loader take no tap: the hit test walks the scene's layers only. The gate is closed during
  a switch anyway.
- **A loader projection** draws in a layer of its own that the scene being left declares (`loading: {}`).
  - **Held while the scene stands (F103).** Once a scene stands (a one-block mount or the commit of a scene built
    aside), the projection its `leave` loader names (the scene's `leave` over `config.leave`; a `leave` function is asked
    for it with `to` the scene itself) is held for its next
    switch: `world.projection.hold([name], owner)` under the scenes owner. `world` builds the view of its `from`'s first
    item in idle frames and keeps it hidden, so nothing of it shows over the scene. Only a projection the scene does not
    list, whose spec's `layer` the scene declares (read from the `projections` of the features), and that no other
    owner shows is held; a fast walk, a world that does not run live and a headless app hold none. A hold `world`
    refuses (a `lift` the scene does not declare) is warned `scenes:loader-unmounted`.
  - **Shown when due.** The renderer calls the loader's `due` in the first frame `afterMs` after the switch start. A
    held loader is shown there (`world.projection.show(name)`): the next frame's reconcile shows the view built ahead,
    the same entity, no spawn, and `due` answers the layer of its spec, as the view has no `Layer` before that
    reconcile. A loader the scene did not hold (the first switch after a fast walk, a scene that stood headless) is
    mounted there instead (A2), so a switch done sooner never runs its `from` and `view`, and `due` answers the layer
    of its first view. The renderer draws the whole layer above the veil.
  - **The switch it reads (F107 part 1).** Its `from(player, session, sw)` gets the switch as its third argument, a
    `SceneSwitch` `{ from, to, progress }` that scenes hands it with `world.projection.feed`; a `from` with two
    parameters reads the state alone, as before. Right after the hold, while the ward stands, it is
    `{ from: "ward", to: "ward", progress: 0 }`: the view built ahead is built for it, and so is the loader held again
    after a fade. At the switch start it is `{ from: "ward", to: "board", progress }`, before the loader is due: a held
    loader only stores it and its show writes the difference into the view built ahead once, the same entity; a loader
    mounted at its due (A2) reads it at the mount. `progress` is the share of the bundles the scene being switched to
    names (`bundle` and `bundles` for the committed state), 0 to 1: the mean of each bundle's share, counted in
    integer thousandths (`Math.floor(1000 * loaded / total)` of its last `assets:bundle-progress`, 1000 once it is
    loaded: already at the start, on its last file, or when the `scene` stage has its loads in, which is when a bundle
    with no file, which sends no progress, counts), so the last value is exactly 1, before the warm and the build. It is
    fed again only when it grew by 0.01 or reached 1: a bundle of 200 files feeds 101 values. scenes does not listen to
    `assets:bundle-loaded`: the kernel awaits each handler of an event in plugin order, so a scenes handler there
    would install the fonts of `text`, a later plugin, one microtask later. The hook allocates nothing for an event
    below the step (0 B, `__tests__/perf/progress.perf.ts`; 45 to 53 ns a call on the Mac, `progress.bench.ts`); a
    step fed to a shown loader costs one reconcile of it (world README, "Feeding a projection"). A `bundles` that
    throws at `begin` gives progress 1, and the `scene` stage throws it as before. The
    swap and the drop end the feeding; a loader fading out keeps the last value. Only a loader scenes holds, or one
    with no view yet, is fed: a projection another owner shows never is.
  - **After the swap (F107 part 3).** The loader fades out with the veil above the new scene and is unmounted in the
    frame the veil's `outMs` ran out, counted in frames of `time` before its time scale (a game time frozen at scale 0
    counts one frame of the loop's rate per frame), in the `signals` phase, before that frame is drawn. When the new
    scene leaves with the same loader, it is held again at that moment instead; a loader the new scene leaves with that
    is another one is held at once. A look without a veil, or with `outMs: 0`, takes it down at the land. The next
    switch that starts while it still fades unmounts it (or holds it again) at once, before its own look shows.
  - **A switch whose look differs from the held loader (F160).** When the `leave` function of the scene being left
    gives a look without the held loader for this switch (`loader: false`, a ring, a texture or another projection),
    the held loader is not shown: its `due` is never called. At the swap the new scene holds its own loader, which
    unmounts the old one or holds it again; another projection is mounted when due, as after a fast walk.
  - **A held loader the next switch does not use** goes at the swap: the new scene does not declare its layer, leaves
    with another loader or with nothing (`leave: false`), or stands in a fast walk or headless. One the scene being
    switched to lists is unmounted before that scene is built or mounted, so the scene mounts it as its own.
  - **A drop** (an abort, a throw) unmounts a loader that was shown or mounted at once, and the scene that still
    stands holds its loader again for its next switch. A loader the switch did not show stays held.
  - **A projection mounted already** (by another owner) is never held, and is drawn as it is when due, never unmounted
    by the switch. These draw the engine's ring instead, warned: a projection one of the two scenes lists
    (`scenes:loader-listed`, at the switch start), one the scene being left cannot mount, an unknown name or a layer it
    does not declare (`scenes:loader-unmounted`), and one whose layer a projection of the scene being left draws in too
    (`scenes:loader-layer-shared`: the whole layer would rise above the veil; it is unmounted again). A loader the
    scene did not hold whose `from` gives no item has no view and no layer: the ring too.

```ts
// A game's loading screen: its own layer in every scene it leaves from, after 250 ms.
export const loadingScreen = projection({ name: "loading", layer: "loading", from: () => ({ id: "loading" }), view: () => <LoadingScreen /> });
// One that names where the switch goes and fills its bar: { to: "board", progress: 0.5 } halfway through ward → board.
export const loadingBar = projection({
  name: "loading",
  layer: "loading",
  from: (_player: Player, _session: Session, sw: SceneSwitch | undefined) => ({ to: sw?.to ?? "", progress: sw?.progress ?? 0 }),
  view: bar => <LoadingBar to={bar.to} progress={bar.progress} />
});
defineScene("ward", { bundle: "ward", layers: { room: {}, loading: {} }, projections: [wardRoom] });
createApp({ pluginConfigs: { scenes: { leave: { loader: { afterMs: 250, projection: "loading" } } } } });
// A circle that opens over 260 ms from the first drawn frame, however fast the next scene comes.
createApp({ pluginConfigs: { scenes: { leave: { loader: { afterMs: 0, holdMs: 260, projection: "opening" } } } } });
```

A `leave` value of the wrong shape throws where it was written: in the config at `createApp`, in a scene at `defineScene`. The result of a `leave` function is not known there: it is checked at the switch, logged and replaced by the config's look:

```
[game] scenes.leave.cover.alpha is 2.
  Give the alpha the veil fades in to, a number from 0 to 1.
[game] Scene "board": leave.loader.afterMs is -1.
  Give the milliseconds the loader waits for, 0 or more.
[game] Scene "board": leave.loader.holdMs is -1.
  Give the milliseconds the swap waits for, 0 or more.
```

## A switch to the scene: `enter`

The scene being left decides the look of a switch; the scene being entered may set the colour and the alpha of its
veil (F107 part 2), so every way into a scene dims the scene being left in that scene's own colour.

```ts
// Every switch to the night dims the scene being left in navy at 70 %.
defineScene("night", { bundle: "night", layers: { sky: {} }, projections: [nightSky], enter: { cover: { color: 0x0b1020, alpha: 0.7 } } });
// ward → night, the ward leaving with the engine's veil: { color: 0x0b1020, alpha: 0.7, inMs: 50, outMs: 150 }
```

- **Field by field, on top.** A veil the scene being left resolved (its `leave` over `config.leave` over the engine's)
  takes `enter.cover.color` and `enter.cover.alpha`, each one only when written, into a new object: the engine's
  frozen fallback is never written into. `inMs` and `outMs` stay the left scene's; `enter.cover` has no other field
  (the type refuses one).
- **Never on.** A veil the scene being left turned off (`cover: false`, or `leave: false`) stays off: `enter` never
  turns one on, and it says nothing about the loader.
- **A transition on top.** `enter.transition` replaces whatever transition the scene being left resolved, whole, and
  `false` of the scene being left (`transition: false`, `leave: false`) is final: see
  [A transition between scenes](#a-transition-between-scenes). `enter.transition: false` is refused.
- **Absent by default.** A scene without `enter` changes nothing; `defineScene` copies `enter` onto the scene only when
  it was given. A wrong value throws at `defineScene`, by the rules of `leave.cover`:

```
[game] Scene "night": enter.cover.alpha is 2.
  Give the alpha the veil fades in to, a number from 0 to 1.
```

## A transition between scenes

A live switch may play a transition (spec 36): the renderer keeps one picture of the last frame of the scene being left,
veil and loader as they were drawn, and draws it over the new scene from the swap for `ms`, then it is gone. The old scene
stays live and playable until the swap; the new one takes taps from the swap on, the picture takes none.

```ts
// The board leaves with a wipe from right to left.
defineScene("board", { ..., leave: { transition: { kind: "wipe", angle: Math.PI } } });
// Every way into the night is an iris of 500 ms, whatever scene it comes from.
defineScene("night", { ..., enter: { transition: { kind: "iris", ms: 500 } } });
// A game-wide default.
createApp({ pluginConfigs: { scenes: { leave: { transition: { kind: "fade" } } } } });
// Per pair, through the `leave` function.
defineScene("memory", { ..., leave: sw => (sw.to === "ward" ? { transition: { kind: "dissolve", edgeColor: 0xffd27a } } : undefined) });
// Off for this scene.
defineScene("map", { ..., leave: { transition: false } });
```

Every kind takes `ms`, `ease` and `reduced`, and the fields of its own kind. A field the kind does not take throws.

| `kind` | What the player sees | Own fields (default) |
|---|---|---|
| `fade` | The picture fades out | none |
| `slide` | The picture slides off the screen | `to`: `"left"` \| `"right"` \| `"up"` \| `"down"` (`"left"`) |
| `wipe` | An edge sweeps the picture away | `angle`: radians, 0 sweeps from left to right (`0`); `soft`: 0..1 of the screen (`0.04`) |
| `iris` | The picture closes into a point | `x`, `y`: 0..1 of the screen (`0.5`, `0.5`); `soft`: 0..1 (`0.05`) |
| `dissolve` | Noise eats the picture away, with a rim | `scale`: cells across, above 0 (`8`); `edge`: rim width 0..1 (`0.08`); `edgeColor`: `0xRRGGBB` (`0xffffff`) |

| Common field | Default | Meaning |
|---|---|---|
| `ms` | `400` | Clock milliseconds the picture takes to go: above 0, at most 5000 |
| `ease` | `"inOut"` | A curve name (`"linear"`, `"in"`, `"out"`, `"inOut"`, `"inCubic"`, `"outCubic"`, `"inOutCubic"`, `"inBack"`, `"outBack"`) or a function of the time 0..1 |
| `reduced` | `"cut"` | With reduced motion on: `"cut"` swaps at once with no transition, `"keep"` plays it as written |

- **Which one plays.** The `enter.transition` of the scene being entered, else the `leave.transition` of the scene being
  left, else `config.leave.transition`, else none. A level replaces the one below whole: no field is merged. `false`
  that the scene being left resolves to (`leave: false`, `transition: false`, or the config's `false` while the scene
  writes none) gives none, and `enter` never turns a transition on over it, as it never turns a veil on over `cover:
  false`.
- **Its own look.** A resolved transition makes a look by itself: with `cover: false, loader: false` and a transition,
  nothing is drawn before the swap, and the picture plays at it. Fast mode, a headless app, the first scene of a run and
  a switch that mounts in one block (the world refused to build aside, or stopped running live) play none, and the
  switch is as without it. So does a device with no WebGPU.
- **Defaults are filled in a new object.** The renderer is handed a frozen copy with every default; the game's own
  object is never written into.
- **The swap waits one frame.** When the new scene is built and a floor (`loader.holdMs`) passed, the switch asks the
  renderer for the picture (`sync.leave.capture()`): `"wait"` keeps the old scene on and the loop awake, and the next
  drawn frame is copied on the GPU (no render pass); `"ready"` commits the swap and calls `sync.leave.play()` in the
  same `signals` phase right after it, so the swap frame already draws the picture over the new scene; `"none"` (WebGL,
  a lost device, reduced motion that cuts) commits at once as without a transition. A renderer that still says
  `"wait"` after 3 frames is given up on: the switch commits without the transition and the picture is freed. An abort
  while it waits drops the look and the picture.
- **The loader is in the picture.** After a played transition the veil and a ring or a texture loader are gone at once,
  and the loader projection of the switch is unmounted at once (as with a veil of `outMs: 0`), not faded out over the
  new scene.
- **Reduced motion.** The renderer decides: with reduced motion on (`anim` tells it) a transition with `reduced: "cut"`
  is not played, and one with `"keep"` is. `scenes` reads no motion setting.
- **Wipe, iris and dissolve need a member of the effects set.** They are drawn with the bodies of `RevealLine`,
  `RevealRound` and `Dissolve`, which `effects` hands over only when a feature lists them in `filters`
  (`defineFeature("board", { filters: [RevealLine, RevealRound], ... })`), so a game without them carries no shader
  text. A kind whose member is not listed plays as `fade`, and a dev build warns once per kind
  (`renderer:transition-body-missing`) with the member to list.
- **A wrong value throws where it was written**, with the check of `leave`: at `createApp` for the config, at
  `defineScene` for a scene's `leave` and `enter`; the result of a `leave` function is checked at the switch and logged
  as `scenes:leave-failed` while the config's look shows:

```
[game] Scene "board": leave.transition.ms is 5001.
  Give the milliseconds the transition takes, more than 0 and at most 5000.
[game] scenes.leave.transition.soft is 1.5.
  Give the softness of the edge, a number from 0 to 1.
[game] Scene "board": leave.transition.angle is 1.
  A "slide" transition takes kind, ms, ease, reduced and to; leave "angle" out.
```

## A projection both scenes list

A projection the leaving scene and the coming scene both list stays mounted when both declare its
`layer`, and its `lift` when it has one, alike: the same `sort`, the same `above`, every field of
the entry the same. A HUD the ward and the board share is not torn down and built again on every
change: its entities keep their ids, its elements play no exit and no enter (a `"mount"` motion
plays only for a view that comes or goes with its screen), its running motions run on, and its keys
answer the same entities. It is not reconciled by the switch either: it follows the commits as it
always does. The container of a layer both scenes declare stays with every view in it. Only its
place is written again, by `mount`. A projection whose layer the coming scene declares otherwise (a
`ui` layer sorted `"none"` on the ward and `"order"` on the board) is unmounted and mounted again,
as before: the renderer sorts a view under the rule of its layer when it builds it, and a kept view
would stand at its old place.

The order rules of a switch, settled with this change:

1. **The list decides the place.** Every projection of the coming scene draws its screen roots at
   `Order` k − n − 1, the k-th of n: −n … −1, in list order. A kept projection takes the place of its
   line in the new list, on its entity and in its rest pose; `ui` gives its root element that `Order`
   in the first layout phase that runs after the switch (one switch made while the world is paused
   lands when it runs again), so its focus ring and its hit test follow.
2. **The layers keep the scene's order.** `setLayers` comes first: a layer both scenes declare keeps
   its container and its views, and the containers stand in the coming scene's draw order.
3. **A layer sorted by `"order"` draws in list order.** The `ui` layer sorts by `Order` unless the
   scene says otherwise, so there the last listed root draws on top and is hit first, kept or not,
   exactly as before.
4. **The keyboard goes to the root listed last.** With no popup open, Escape and the phone's Back
   press go to the last screen root in draw order outside the HUD layer, read by layer and
   `Order`, never by the moment a root was mounted. "The root mounted last" of a game's notes is the
   root listed last: a kept root listed last takes the keyboard, one listed earlier gives it up to
   the root after it.
5. **A layer sorted by `"none"` draws in build order.** There the views draw in the order they were
   built: a kept projection keeps its place, and the views the switch builds come above it. Before
   this change every projection was built again in list order. A scene that needs the list order in
   such a layer sorts it by `"order"`; a world view draws at the `Order` its own view gives it.
6. **The rest is as before.** What only the leaving scene lists is unmounted first, its views
   despawned in the same call with the cause `"mount"`. What only the coming scene lists is mounted
   in list order and reconciled at once, direct, its views coming with the cause `"mount"`.

A label the coming scene spawns shows its string in its first frame (text, "The spawn frame"), so a
HUD that is not shared does not blink either.

## Static validation of scene ids

`flow` owns it and this plugin contributes nothing. `validateGraph` reads the scene ids from the `scenes` key of the registered feature descriptions, so a node whose `scene` is not among them, and an `over` node that names a scene, join the single `run()` error. It runs only when at least one feature brought a `scenes` key, so a `logicOnly` headless app is not checked. The throw of step 7 and the warning of step 1 are the second line of defence.

## Configuration

| Key | Type | Default | Meaning |
|---|---|---|---|
| `buildMs` | `number \| "auto"` | `"auto"` | Milliseconds per frame the next scene's building work may take on a live switch, after the live work. `"auto"` is two thirds of the frame interval the loop runs at, `(1000 / time.rate().fps) * 2 / 3`, read once at the build start: 11.1 ms at 60 Hz, 5.56 ms at 120 Hz (two thirds of a 60 Hz frame, ≈ 11.1 ms, if `time` answers no usable rate). A number is a fixed budget |

| `leave` | `SceneLeave` | `{ cover: { color: 0x000000, alpha: 0.45, inMs: 50, outMs: 150 }, loader: { afterMs: 400 } }` | What a live switch shows over the scene being left, for every scene; a scene's `leave` is merged over it field by field, and a field the config leaves out keeps the engine's default (the kernel merges `pluginConfigs` shallowly and replaces the whole object; the field-by-field merge is the plugin's own). `false` turns a part or the whole off. `transition` is the game-wide transition (none by default), see [A transition between scenes](#a-transition-between-scenes). See [What a switch shows over the scene being left](#what-a-switch-shows-over-the-scene-being-left) |

A `buildMs` that is neither `"auto"` nor a finite number above 0 throws in `onInit`, so `createApp` throws:

```
[game] scenes.buildMs is 0.
  Give "auto" or the milliseconds a frame may spend on the next scene, a finite number above 0 such as 4.
```

A `leave` of the wrong shape throws there too, and a function is refused there: `config.leave` is a value. A scene is data in a feature. A transition the game draws itself (its
own view built and warmed ahead) is later work (spec 33, slice C).

## Events

| Event | Payload | When |
|---|---|---|
| `scenes:changed` | `{ from, to, music }` | After the mounts, once per real switch; at the commit of a scene built aside |

It listens to `assets:bundle-progress` while a switch feeds its loader projection (see "The switch it reads"); without
one, the hook returns at once.

`music` is the new scene's key, so `audio` needs no lookup API: it fades the old track out and the new one in straight from the payload. A scene without music carries `undefined`. Nobody answers the event.

## Dependencies

`flow`, `world`, `assets`, `time`, `clock`, `model`, `renderer`. The layers go through `world.projection`, which `renderer.sync` reads; `renderer` tells whether it draws, which picks the path of a switch, and keeps the performance log.

| Plugin | Used for |
|---|---|
| `flow` | `onEnter("begin", fn)` for the look, `onEnter("scene", fn)` for the switch, `features.all()`: the scenes, and the `layer` of a loader projection's spec |
| `world` | `projection.hold` of the loader projection of a scene that stands and `projection.show` of it once its loader is due; `projection.feed` of the switch it reads, right after the hold and from the switch start to its swap or drop; `projection.mount`, `projection.entitiesOf` and `ecs.get(entity, Layer)` of a loader projection the scene did not hold, once its loader is due; `projection.unmount` of a loader at a drop, after the veil's fade, and of a held loader the next switch does not use; `ecs.mode()`, which keeps the look to a world that runs live; `projection.setLayers`, `projection.mount` (which keeps a projection a scene before mounted), `projection.unmount` of what only the leaving scene lists; `projection.build`, `built`, `commit`, `discard` for a scene built aside, and `ecs.mode()`, which keeps a build to a world that runs live; `ecs.setScene` of the mounted scene |
| `assets` | `load(bundle)`; `warm(bundle)` before a live switch; `isLoaded(bundle)` at the switch start and the hook `assets:bundle-progress` for the progress a loader projection reads; `sceneComing(named)` at the start of a build and `sceneComing([])` on its discard; `sceneBundles(named)` after a switch and after a re-read that changed the list, so a bundle the mounted scene names is never a budget victim nor released on `"leave"`, and one the scene before named stays until its elements played their exit |
| `renderer` | `host.ready()`, which picks the path of a live switch and whether it shows a look; `sync.leave.show` at its start, `sync.leave.land` after its swap and `sync.leave.drop` on an abort or a throw; `sync.leave.capture()` while a look with a transition holds the swap and `sync.leave.play()` right after the swap that commits with it; `monitor.event("scene:build", …)` at a build start and `monitor.event("scene", …)` at the swap, with `buildFrames`, `buildMs` and `budgetMs` (the budget of a frame it ran with) for a scene built aside: the performance log of an agent build names the switch |
| `time` | `wake()` on a switch, so a scene built while the loop idles is drawn at the full frame rate; `sceneChanged()`, so the adaptive frame rate judges the new screen on its own frames with its back-off started over; `onFrame("signals", …)` while a build runs, removed at its commit or discard, and while a loader projection fades out with the veil, removed in the frame its `outMs` ran out; `rate().fps` at a build start, for the budget of `"auto"`, and for a fade frame at time scale 0; `agentClock()`, the page clock of a build's `buildMs` in an agent build; `snapshot().frame` and `snapshot().elapsed` at the start of a look with a floor, the game time of every frame a floor holds a built scene and at a build with nothing left, and `wake()` every frame a floor holds a built scene |
| `clock` | `now()`, the clock of the look, which a floor on the swap (`loader.holdMs`) is counted on, beside the game time |
| `model` | `store.snapshot()`, the committed state `bundles` reads |

## Lifecycle

`onInit` checks `buildMs` and `leave`. `onStart` reads the `scenes` key of every registered feature — a duplicate id throws and names both features — and registers the `onEnter("begin")` and `onEnter("scene")` callbacks, keeping one remover for both. `onStop` runs that remover, drops a running build's frame callback and lets its switch return, forgets the look of a running switch (its abort listener goes), a loader fading out (its frame callback goes) and the held loader, and forgets the scenes, the pending scene and the named list. Nothing is unmounted at stop: a teardown context may not call another plugin's API, and `world.onStop` clears every entity and forgets the mounted scene.

## Not in V2

`flow.fx.handle("scene")`: no node needs a switch in the middle of its body. A transition the game draws itself between two scenes is later work.
