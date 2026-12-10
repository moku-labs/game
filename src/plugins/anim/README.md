# anim

The one tween core of the engine and the choreographies over it. **Complex tier**: flat files plus
the `tween/` and `timeline/` sub-directories.

A **track** drives the numeric fields of one component of one entity from the values it reads when
its delay ends to an exact target. A **timeline** is plain frozen data built by a pure function of
typed slots and walked step by step from `time.delta`. Three doors feed the same track table:
`ViewHandle.tween` / `toRest` / `all` of a projection, a `tween` step of a timeline, and the
`motion` prop of a UI element.

Animation is text: a TypeScript module next to the feature, no asset format, no callbacks. `mark`
is the only way out.

## Config

| Option | Type | Default | Meaning |
|---|---|---|---|
| `maxTracks` | `number` | `2000` | Dev guard. One `ctx.log.warn` each time the running track count rises past it. |
| `reducedMotion` | `boolean` | `false` | Start value of reduced motion (see below). The live value is state; `setReducedMotion(on)` switches it. |

Durations live in the steps and in `defineMotion` (`{ ms: 250, ease: "out" }`), never in the config:
`toRest` keeps world's `settleMs`.

## API — `app.anim`

| Member | Behaviour |
|---|---|
| `play(animation, slots)` | Builds the step tree now and starts it. Returns a `PlayHandle`: the `MotionHandle` contract over the whole tree plus `done` and `marks()`. |
| `finishAll()` | Every timeline ends at its own end, every track writes its exact target and every spawned entity is despawned. Called by the frame step in world mode `"fast"`. |
| `active()` | Tracks in the table, the delayed ones and the running loops included. `0` when nothing moves; a screen at rest with loops counts one track per loop lane. A `Frames` component counts nothing, nor does a track with `every` that rests between its runs. |
| `timelines()` | What plays now and what ended last, as new plain objects: `{ running, ended }`. `running` lists every running timeline in start order with its `timeline` number, `animation`, `startFrame`, `slots` (the very object `play` got, not a copy: do not mutate it), `entities` and `marks` (copies). `ended` is the ring of the last 16 ends, oldest first, each with `timeline`, `animation`, `startFrame`, `endFrame` and `reason`. See "Timelines and their events". |
| `onMark(fn)` | Direct subscription next to the event. Returns the remover. |
| `reducedMotion()` | Whether reduced motion is on. |
| `setReducedMotion(on)` | Switches reduced motion on or off for every track started afterwards. |
| `replace(definition)` | Dev hot swap: swaps the registered animation of `definition.id`. The next `play` effect builds the new tree; a running timeline keeps its own. An unknown id throws. |

## Events

| Event | Payload | When |
|---|---|---|
| `anim:mark` | `{ animation, mark }` | A `mark` step was reached, or jumped by `finish()`. |
| `anim:started` | `{ animation, timeline }` | A timeline started: it is in `timelines()` and `play` has not returned yet. Not emitted when `build` throws or the tree spawns one id twice. |
| `anim:cancelled` | `{ animation, timeline }` | A timeline was cancelled with `handle.cancel()`. |
| `anim:finished` | `{ animation, timeline, reason }` | A timeline ended or was finished. Never on `cancel()`. `reason` is `"ended"` when the cursor ran through the tree, `"finished"` for `handle.finish()`, `finishAll()` (also the fast frames of the world) and the abort of the node that played it. |

`timeline` is the number of the timeline. Ids are shared with tracks, so the numbers of two plays are
not consecutive; read the number of a play from `timelines().running`.

### Timelines and their events

Every end goes through one function that runs, in this order: the timeline leaves the table,
`Animation` is counted down, the entities it spawned are despawned, the end is written into the ring
that `timelines().ended` reads, the event is emitted (`anim:finished`, or `anim:cancelled` for a
cancel) and `done` resolves. A listener of the event therefore already finds the end in
`timelines().ended`.

The ring holds the last 16 ends. Its 16 records are made with the state and overwritten in place, so an
end allocates no record: the 17th end evicts the oldest. A `timelines()` call builds new plain objects (a
reader pays, the frame step does not) and copies `entities` and `marks`, so changing those changes
nothing in the engine. `slots` is the very object `play` received: do not mutate it. Stopping the plugin empties the ring (the records stay allocated).

`game.timelines` is the same answer as a source of the `/inspect` door (`sources.timelines`, changes
every frame, production-safe): `read(app, sources.timelines)` gives `app.anim.timelines()`. It throws
`[game] The source game.timelines needs animPlugin.` in an app without the plugin. The value is plain
JSON.

```ts
app.anim.play(deliverOrder, { card: { projection: "board.items", key: "a" } });
app.time.step(50);
app.anim.timelines().running[0]?.animation; // "orders.deliver"
app.time.step(50);
app.anim.timelines().ended[0]?.reason;      // "ended"
```

## Helpers (pure, exported from the package root)

```ts
defineAnimation(id, { slots, build })   // slots: { name: type<Target>() | type<Target[]>() }
sequence(...steps)  parallel(...steps)  stagger(items, ms, item => Step)  wait(ms)  mark(name)
tween(target, Component, to, { ms, ease?, delayMs?, additive?, space?, reduced?, segments?, repeat? })
set(target, Component, patch)
frames(target, { keys, fps, loop? })    // writes Sprite.texture, one key per frame
spawn(id, components, { layer?, order? }) // a temporary entity, made when the step is reached
spawned(id)                             // the target of an entity a spawn step of this timeline made
sfx(key, { bus?, id?, fadeMs? })        // a sound; with an id one sound plays per id (see below)
sfx(key, { id, loop: true, bus?, fadeMs? }) // a loop: plays until stopSfx(id) or its scene leaves; needs an id
stopSfx(id, { fadeMs? })                // stops the named sound of that id
haptic(kind)                            // sfx, stopSfx, haptic: descriptors anim owns; audio and
                                        // platform own the handlers
HAPTIC_KINDS                            // the kinds haptic takes: light, medium, heavy, selection,
                                        // success, warning, error; HapticKind is the same list as a type
use(animation, slots, tools?)           // nests one animation; pass the outer tools when it reads `at`
play(animation, slots)                  // the fx descriptor a node awaits
external(player, clip)                  // reserved for Spine: always throws
defineMotion({ id?, states?, keyframes?, transition?, loop?, on, when? })
cubicBezier(x1, y1, x2, y2)             // the CSS timing function as an `ease`: solved once into a
                                        // table, 0 B per eased time, within 1e-4 of the exact curve
```

A `Target` is a projection key `{ projection, key }`, an entity, or `spawned(id)`.

`sfx`, `stopSfx` and `haptic` are frozen plain descriptors, usable as `fx.start(...)` in a node and
as steps a timeline reaches; there they go through `flow.fx.dispatch`. A timeline that is finished
or cut fires no effect, `stopSfx` included: a game that must stop a voice then stops it from the
node, `fx.start(stopSfx("voice"))`. The hint form is `hint("stopSfx", { id: "voice" })`.

`sfx(key, { id })` names a sound: `audio` plays one sound per id, a new one with the same id fades
the old one out over `fadeMs` (`audio`'s `sfxFadeMs` when omitted), and `stopSfx(id, { fadeMs? })`
stops it. The payload carries `id` and `fadeMs` only when they are given, so `sfx("board.merge")` is
still `{ kind: "sfx", payload: { key: "board.merge", bus: "sfx" }, cosmetic: true }`.
`loop: true` makes the sound loop until `stopSfx(id)` or until its scene leaves, and it needs an `id`
(a loop without one does not compile); `sfx("rain.room", { id: "rain", loop: true })` is
`{ kind: "sfx", payload: { key: "rain.room", bus: "sfx", id: "rain", loop: true }, cosmetic: true }`.

`defineGame` spreads the kit of `anim`: `defineAnimation`, `play`, and `frames`, `sfx` and the
`Frames` component with their keys narrowed to the game's asset keys. `Frames({ keys: ["nope"] })`
from the kit does not compile. The objects are the same as the root exports.

`Component` in `tween` and `set` is any component handle `world.ecs` takes: the root `Transform`
and `Sprite`, and the kit's `Sprite` and `NineSlice` that `defineGame` narrows to the game's asset
keys. The kit component passes as it is: `tween(target, Sprite, { alpha: 0 }, { ms: 100 })`.

`build(slots, { at, reducedMotion })` runs once per play, so the same animation may play twice at once.
`reducedMotion` tells whether reduced motion was on when the play started (see "Reduced motion"). `at(target)`
resolves the target through `world.projection.entityOf` and answers its **root pose**: the rest
`Transform` composed through the `Parent` chain (`rootPoseOf` of `renderer`, every pivot applied), so
a flight lands on a cell inside a scaled board slot. An entity without a parent answers its rest
`Transform` as is. A target nothing resolves gives `{ x: 0, y: 0, rotation: 0, scale: 1 }` and one
warning.

## Targets

A timeline resolves every `{ projection, key }` target once, when it starts, to the entity that
holds the key then. Every step of the timeline writes that entity:

- The target is fixed at play. A step that starts after a commit removed the key still writes the
  view, and a view that plays its exit keeps being animated until it is despawned. A step on a view
  that is gone is skipped.
- A view despawned and spawned again under the same key is a new view and is not followed.
- A key nothing held when the timeline started is looked up when its step starts.
- An entity and `spawned(id)` resolve as before. `at(target)` in `build` is unchanged: it reads the
  rest poses when the tree is built.

## Colour fields

A tween of a colour field, the `tint` of a `Sprite` or a `NineSlice` and the `fill` and `stroke`
of a `Shape`, mixes `0xrrggbb` per channel and rounds each channel to a whole number (F219), as a
particle tint does: `0xffffff` to `0xc7c7c7` passes only greys, `0xe3e3e3` halfway on a linear
ease. Every other field, a game's own `fill` included, mixes as one number. A text has no colour
field: its colour lives in its style.

## Flights and the gate

A node that awaits a flight keeps the gate closed while the flight runs. For a flight that must not
close the gate, commit at once and start it with `fx.start(play(...))`, or draw it from state with a
`change` hook. See "A flight that does not close the gate" in the
[flow README](../flow/README.md#a-flight-that-does-not-close-the-gate).

## Keyframe motions

`defineMotion` takes keyframe tracks next to its states. `on.enter` and `on.exit` name either one.

```ts
const swing = defineMotion({
  keyframes: {
    swingIn: [
      { at: 0, Transform: { dy: -780, rotation: -0.035, scale: 0.8 } },
      { at: 0.42, Transform: { dy: 14, rotation: 0.087, scale: 1.04 } }
    ], // the missing last key is the rest pose
    swingOut: [
      { at: 0.25, Transform: { dy: 10, rotation: -0.035 } },
      { at: 1, Transform: { dy: -840, rotation: 0.052, scale: 0.9 } }
    ]
  },
  transition: { ms: 1000 },
  on: { enter: "swingIn", exit: "swingOut" }
});
```

- A key (`Anim.MotionKeyframe`): `at` 0..1, `ease?`, `Transform?: { dx, dy, rotation, scale, scaleX, scaleY }`,
  `Shape | Sprite | NineSlice?: { alpha }`. `dx`/`dy` are offsets from the rest pose in reference
  units; rotation (radians), scale, `scaleX`, `scaleY` and alpha are absolute. A field a key leaves out holds the
  previous key's value. A view that has no `scaleX` or `scaleY` rests at 1, so a tween of one starts
  from 1; in a loop `scaleX: 0.05` is an offset like `scale` and peaks a plain view at 1.05.
- `transition.ms` is the whole track. Each segment eases by the key it ends on, default `"inOut"`;
  `transition.ease` does not apply to a track.
- Enter: the view is set to the first key (held until its `at`) and walks the keys to the rest pose
  at `at: 1`. A key at `at: 1` only gives that last segment its curve.
- Exit: from where the view is, through the keys, ending on the last key; a last key before `at: 1`
  holds to the end.
- One tween with segments per component, composed with `view.all`, so the walk runs on one clock and
  owns its fields for the whole track. A component the view does not carry is left alone.
- Definition-time errors: a track with no key, an `at` outside 0..1, keys not strictly ascending, a
  name that is both a state and a track, and an `on.enter`/`on.exit` that names neither.

## When enter and exit play

Every enter and exit hook is told why it plays, as its fourth argument (`World.MotionCause`):
`"mount"` when the element comes or goes with its screen (a scene mount or unmount, a load, a
restore, a paused or fast world), `"change"` when a commit changed a live screen. A world projection
plays them only for `"change"`; `ui` plays them for both. `when: "change"` makes a motion play its
enter and exit only for a commit:

```ts
// An order card: grows in when a commit adds it, stands at rest when the board mounts.
const cardMotion = defineMotion({
  states: { small: { Transform: { scale: 0.8 }, Shape: { alpha: 0 } } },
  transition: { ms: 220, ease: "out" },
  on: { enter: "small", exit: "small" },
  when: "change"
});
```

- `"always"` is the default, as before. A hook called without a cause plays.
- With `"change"`, a hook called for `"mount"` returns nothing and leaves the view alone, so an
  element that mounts stands at rest and one that unmounts leaves without a motion.
- The loop is not concerned, and neither are the change hooks.
- Any other value throws `[game] Motion has when "<value>".`

## Loops

`loop: { track, ms? }` names a keyframe track that plays forever from the moment the element enters: an idle sway, a
spinning blade, a wobbling gift.

```ts
const orderCard = defineMotion({
  states: { small: { Transform: { scale: 0.8 } } },
  keyframes: {
    sway: [
      { at: 0, Transform: { rotation: 0 } },
      { at: 0.25, Transform: { rotation: 0.026 } },
      { at: 0.75, Transform: { rotation: -0.026 } },
      { at: 1, Transform: { rotation: 0 } }
    ]
  },
  transition: { ms: 250 }, // the pop-in
  loop: { track: "sway", ms: 2400 }, // one swing; ms defaults to transition.ms
  on: { enter: "small" }
});
```

- Every Transform key of a loop is an **offset added to the rest pose**: `dx`, `dy`, `rotation` and
  `scale` (`scale: 0.05` grows a scale-1 view to 1.05). `alpha` keys stay absolute. Enter and exit
  tracks keep their own rules above.
- The last key must repeat the first one, field by field; a Transform field the first key leaves out
  starts at no offset, an alpha it leaves out may not appear later. Otherwise `defineMotion` throws
  `[game] Motion loop "<name>" ends somewhere else than it starts.` A first key after `at: 0` is held
  from 0, so the cycle closes on the pose it opens with.
- `rotation` may end whole turns away from its start (a blade spins `0 → 2π`, or `0 → −2π` the other
  way; a tolerance of 1e-9 rad): the next cycle restarts at the start, which looks the same.
- `defineMotion` builds a separate `loop` hook; `enter` no longer starts it. `world` plays `loop`
  wherever it plays `enter`, outside the view's handles, so enter still resolves and the loop runs on.
  A direct reconcile (mount, load, restore, a paused or fast world) plays no `enter`, and its flush
  ends every track of a view. Such a projection view owes its loop: a view that entered directly,
  or whose tracks a flush ended, gets its loop from the next live frame, once. A UI element always
  plays it, and a changed `motion` prop swaps the loop.
- It is one additive track per component the keys name, with `repeat: "forever"`, so it layers over
  the rest pose, enter, change and settle motions: a new rest pose carries the loop along.
- The loop of a projection view runs while the world is `live` and `anim` is installed. It dies
  with its view. `finishAll()` ends it; the next flush of the world owes it again. A flush of the
  world (`flushAll` in fast mode, a load, a restore, a commit in a paused or fast world) ends it
  too, and it starts again in the next live frame. A fast frame of the flow that flushes no view
  leaves it standing where it is, and it runs on when the flow is live again. `active()` counts
  it.
- A field another writer owns is not written (`world.projection.mute`, the hand of a drag). When
  the field is given back and that writer moved it, the loop adds to the value it finds there, so
  the view does not jump back to where the loop started. A writer that only held the field moved
  nothing: the loop goes on over the value it had.
- The driver `anim` installs reports what its additive tracks add to a component right now:
  `offsetsOf(entity, component)` answers field name to offset, `{ rotation: 0.04 }` for a card in
  mid-sway, and `{}` for a component no additive track runs on. `world` takes that off the stored
  value before it compares a view with its rest pose. So a view that only sways is home: no
  settle starts for it. A view something moved is not, also in the swayed field, and the settle
  brings the value under the loop home while the loop runs on.
- A loop does not keep the clock awake: two seconds after the last `wake()` it steps at `time.idleFps`.
- `loop.ms` is one cycle; left out, it is `transition.ms`. A `loop.ms` that is not a finite number above 0 throws
  `[game] Motion loop "<name>" has ms <ms>.` A `loop.track` that names no keyframe track throws too.
- `defineMotion` stamps its loop hook with a fingerprint of the keys, the cycle and `loop.reduced`.
  Two motions built from equal data carry the same one, so `ui` keeps a loop running when a render
  builds its motion again. `printOf(hook)` (module `anim/motion`, for engine plugins) reads it; a
  hand-written hook and a loop whose keys hold a function ease carry none.

### Motion ids and track labels

`defineMotion({ id: "hud.card", … })` names the motion for inspection and changes nothing a player
sees. The motion it returns carries `id`, and every track a hook starts is labelled `<id>.enter`,
`<id>.exit`, `<id>.loop` or `<id>.change`: `world.projection.motionIdsOf(entity)` lists the labels of
the running tracks of an entity, `game.explain` shows them as `motionIds` and `game.ui` shows the id on
the element's `motion` field. The four strings are built once in `defineMotion`; a hook only passes
one on. A motion without `id` adds no `label` key to any options object it passes. An `id` that is not
a non-empty string throws `[game] defineMotion: id must be a non-empty string.`

The label is not part of the loop fingerprint, on purpose: it is not motion data. So an equal loop
built again under **another** `id` (a view body that builds its `defineMotion` at every render with an
id from its state) keeps the running loop track, and the track keeps its old `<id>.loop` label, while
the element's `motion` field in `game.ui` already shows the new id. A loop that really changes (other
keys, `loop.ms` or `loop.reduced`) starts a new track under the new label.

### Loops of views nobody sees

An endless track (a `motion.loop`, a `"forever"` tween) and an endless `Frames` loop write nothing to an
entity whose view the player cannot see: under an opaque overlay or in the blurred kept picture of one,
at alpha 0, under a view at alpha 0, or a leaf wholly off the screen. Before such a write `anim` asks
`renderer.sync.loopsHeld(entity, track.reveals)`, one of the two renderer members it calls (the other is `sync.leave.setReducedMotion`, see "Reduced motion"). `reveals` is what the
track writes that could show the view again, computed once when the track is made: `"alpha"` for an
`alpha` field, `"place"` for a field of `Transform` or a size of a Sprite, NineSlice or Shape, `"both"`
for both and for any other component (a game's own, a filter's values, a text's style: anim cannot know
what is made of it), nothing for a tint or a fill colour; an endless `Frames` loop passes `"place"`. A
loop that writes the view's own alpha or place is not held for its own alpha 0 or for being off the
screen: a blink whose trough is 0 keeps blinking. Its clock runs on, so when it writes again it stands
where it would have been; bases and offsets are left as they are. A timeline's endless `tween` step
(`repeat: "forever"`) is held the same way, its clock running on (F76). Finite tracks, a timeline's
finite steps included, and motions a node waits for always write.

## Repeat

A track with `repeat` (from `ViewHandle.tween` or a `tween` step) walks again from its first segment
when a run ends: a number counts the extra runs, `"forever"` never ends and its motion never resolves
until it is cancelled or finished. Time past the end of a run carries into the next run; a counted
track hands the time past its last run back like any other track.

### Waves: `every`

A track with `repeat: "forever"` may take `every` (ms of game time): it walks one run of `ms`, then
rests until the next point of a grid every track shares (F294). A generator badge breathes 1000 ms of
every 3500 ms, and the board rests between two breaths:

```ts
const badge = defineMotion({
  id: "board.badge",
  keyframes: { breathe: [
    { at: 0, Transform: { scale: 0 } },
    { at: 0.4, ease: "out", Transform: { scale: 0.08 } },
    { at: 1, Transform: { scale: 0 } }
  ] },
  loop: { track: "breathe", ms: 1000, every: 3500 },
  on: {}
});
// The view entered at game time 0:
app.time.step(500);  app.anim.active(); // 1: the first wave runs
app.time.step(1000); app.anim.active(); // 0: rest
app.time.step(2100); app.anim.active(); // 1: the second wave started at 3500
```

- The same option on `ViewHandle.tween` and on a timeline `tween` step:
  `view.tween(Transform, start, { ms: 620, repeat: "forever", every: 3500, delayMs: 200, segments })`.
- `every` is the time from the start of one run to the start of the next, in ms of game time: the
  time the frame step consumes (`time.step`, live frames), not `clock`.
- One grid for every view: runs start at game time `k × every + delayMs` (`delayMs` taken modulo
  `every`; for a wave it is its place on the grid, never a wait of its own). A track born between two
  grid points rests until the next one; one born on a grid point runs at once. So the waves of all
  views run together.
- A wave rests on the last pose of its walk until the next run, so an `every` walk should end where it
  starts (an additive walk at offset 0, a loop's closing key equal to its first): a walk that ends
  elsewhere leaves the view off its pose between waves and jumps at the next one.
- A resting track writes nothing, asks for no frame, is not advanced and `active()` does not count
  it. Its record stays: its handle is alive (`cancel()`, `finish()` work), its fields stay booked,
  `motionIdsOf` lists its label and `Animation` stays on its entity.
- When a run ends the track writes the end of its walk once (the closing key, the first key of a
  loop), also for a view nobody sees, then rests. While the player cannot see the view
  (`loopsHeld`), a running wave writes nothing, its time running on.
- A wave does not `wake()` the clock: like a loop it runs at `time.idleFps` when nothing else woke
  the screen.
- Game time that does not move (a pause, `setScale(0)`) moves no grid point, and no run is caught
  up: a long frame or a frame after a pause plays only the run it lands in.
- A fast world lands a running wave on the end of its walk and rests it; back live, it runs at the
  next grid point. A finish (`finish()`, `finishAll()`, a node's abort) ends it as any loop; a view
  whose loop a flush or `finishAll` ended gets it back from the next live frame and joins the grid.
- Errors when the track starts or the step is built: `every` without `repeat: "forever"`
  (`[game] A tween with every 3500 ms repeats forever.`), `every` that is not a number above 0
  (`[game] A tween has every 0.`), and `every` shorter than `ms`
  (`[game] A tween repeats every 500 ms but one run takes 620 ms.`), and a `delayMs` that is not finite
  (`[game] A tween with every 3500 ms has delayMs Infinity.`). A step names its component.
  `defineMotion` checks `loop.every` when it is called: `[game] Motion loop "breathe" has every 0.`
  and `[game] Motion loop "breathe" repeats every 500 ms but one cycle takes 1000 ms.` The print
  `printOf` reads includes `every`, and a loop without it keeps its print.

## Keyframes and repeat in a timeline

A `tween` step takes the two options `ViewHandle.tween` has, with the same names and meaning (F75):

```ts
tween(target, Component, to, {
  ms, ease?, delayMs?, additive?, space?, reduced?,
  segments?: [{ at: 0.5, ease?: "out", to: { y: -14 } }, { at: 1, to: { y: 0 } }],
  repeat?: 2, // or "forever"
  every?: 3500 // with "forever": a run every 3500 ms of game time (see "Waves: `every`")
});
```

- `segments` run one after another over `ms` on one clock; `at` is where a segment ends, as a
  fraction of `ms`. A field a segment does not name holds where the segment before left it. `to` is
  where the last segment ends. A segment without `ease` runs on the step's `ease`. Each segment names
  the numeric fields of the component, as `to` does.
- An additive walk (`additive: true`) names offsets over the pose under it: it starts at no offset,
  each segment gives the delta it adds, and the pose is left as it was when the walk ends.
- `repeat: N` runs the walk N more times, then the step ends and the next step of a sequence starts.
  `repeat: "forever"` never ends by itself: only a cancel or a finish of the play ends it, and a
  `parallel` around it lives as long.
- The options are frozen into the step when it is built, each segment and its `to` copied, and they
  are in the step data only when given: a step without them reads as before.
- With `space: "root"` every segment target is turned into the space of the target's `Parent` when
  the track starts, like `to`. An additive walk names offsets, not positions, so it stays in the
  local space: `additive: true` with `segments` and `space: "root"` throws when the step is built.
- Errors when the step is built, in the house format: an empty list, an `at` outside 0..1 (or not a
  number), `at` not strictly ascending, a last segment before `at: 1`
  (`[game] A tween of Transform ends its last segment at 0.5.`), an additive walk in the root space
  (`[game] An additive tween of Transform walks segments in the root space.`), and a `repeat` that
  is negative, not whole or not a number.
- `sequence` refuses a step that never ends with another step after it, since that step would never
  play: a forever tween, a `parallel` or a `sequence` that holds one, a `use` of one.
  `[game] Step 1 of a sequence never ends, so the steps after it would never play.` Last in a
  sequence, or anywhere in a `parallel`, it is fine. A looping `frames` step there never ends either:
  a dev build warns `anim:loop-blocks-sequence` with `{ animation }` once per animation as it plays,
  and the play runs on. It becomes an error once the games are fixed.
- A finish (`finish()`, `finishAll()`, the abort of a node) lands a forever step on its start pose: the
  pose its walk starts from, so an additive bounce leaves the view where it stands, and a forever step
  that never started writes nothing. A counted repeat lands on its end, as before. A keyframe step
  that never started lands on `to` and on the last value of every field its segments name; an additive
  one writes nothing, because its segments name offsets.
- A fast world (a fast walk of the flow, the headless game) finishes every timeline in its next frame
  step, so a forever step lands on its start pose at once and nothing waits for it. A node that awaits
  a forever play in a live world waits until it is aborted: start one with `fx.start(play(...))`, or
  from a system through `AnimPlayer`.
- Reduced motion (`reduced: "cut"`, the default): a forever step does not play at all. It writes
  nothing and the tree goes on at once. `reduced: "keep"` plays it as written. A counted repeat lands
  on its target at once, as every cut track does.
- A forever step does not keep the clock awake: two seconds after the last `wake()` the screen steps
  at `time.idleFps`, as with a view's loop.

## Reduced motion

`app.anim.setReducedMotion(true)` (or `Config.reducedMotion: true` to start with it) makes every track
started afterwards take 0 ms, its delay and repeats dropped: enter and exit, state changes, change and
settle motions, drag returns and timeline tweens land on their target at the next frame step. Marks,
sounds and `wait` steps of a timeline are untouched. Every loop stands on its first key, a running
one at once, and walks on from its first key when the switch goes off. A timeline's forever `tween`
step started under reduced motion does not play at all: it writes nothing and its step ends at once.
A loop that stands writes its first key once, not every frame. A wave of `every` stands on its first key and counts as
resting; switched off, it runs at its next grid point. Tracks already running keep their length. A `Frames` loop stops on
the frame it shows and walks on from that frame when the switch goes off.

The renderer knows the switch too: `anim` calls `renderer.sync.leave.setReducedMotion(on)` with the start value
when it starts and with the new value at every `setReducedMotion(on)`. A scene transition marked reduced
`"cut"` is then cut by the renderer: the scene changes at once, with no picture to play.

The author marks the tracks reduced motion keeps, a fade for one: the engine never guesses.
`reduced: "keep"` plays a track as written, with its length, delay and repeats, and a kept loop
walks. `"cut"` is the default. It is taken by a `tween` step, by `transition` and `loop` of
`defineMotion`, and by the options of `ViewHandle.tween` and `toRest`. Any other value of
`transition.reduced` or `loop.reduced` throws `[game] Motion has reduced "<value>".`

```ts
// A sheet: its slide is cut under reduced motion, its fade is kept.
const sheetFade = defineAnimation("sheet.fade", {
  slots: { sheet: type<Anim.Target>() },
  build: ({ sheet }) =>
    sequence(
      tween(sheet, Transform, { y: 0 }, { ms: 250 }),
      tween(sheet, Shape, { alpha: 1 }, { ms: 250, reduced: "keep" })
    )
});
```

`build` can choose a designed variant of its own: its tools carry `reducedMotion`, the live switch read
once when the play starts. A switch while the timeline runs does not rebuild it. The engine still
guesses nothing: a tween of the variant that is not marked `reduced: "keep"` is cut, and `wait`,
`mark` and `sfx` play as always. The nested `use(animation, slots, tools)` passes `reducedMotion` on with
the outer tools; without them the nested build sees none (false). An absent `reducedMotion` reads as
`false`, so `build(slots, { at })` called by hand in a test still compiles.

```ts
// Under reduced motion the sheet fades in place; otherwise it slides in.
const sheetIn = defineAnimation("sheet.in", {
  slots: { sheet: type<Anim.Target>() },
  build: ({ sheet }, { reducedMotion }) =>
    reducedMotion
      ? tween(sheet, Shape, { alpha: 1 }, { ms: 200, reduced: "keep" })
      : tween(sheet, Transform, { y: 0 }, { ms: 250 })
});
```

```ts
// web/main.ts follows the system setting
const query = matchMedia("(prefers-reduced-motion: reduce)");

app.anim.setReducedMotion(query.matches);
query.addEventListener("change", event => app.anim.setReducedMotion(event.matches));
```

## Tween space

A `tween` writes the target's own `Transform`, which is local to its `Parent`. `at()` answers a root
pose. To aim a hosted view at another element, name the root space:

```ts
// An order is delivered: the board item flies out of the scaled board slot onto the order card.
const deliverFly = defineAnimation("orders.deliverFly", {
  slots: { item: type<Target>(), card: type<Target>() },
  build: ({ item, card }, { at }) =>
    tween(item, Transform, { x: at(card).x, y: at(card).y, scale: at(card).scale }, {
      ms: 400, ease: "inCubic", space: "root"
    })
});
app.anim.play(deliverFly, {
  item: { projection: "board.items", key: "i1" },
  card: { projection: "hud", key: "card0" }
});
// 400 ms later the item covers the card at the card's size; its Transform stays slot-local
```

- `space: "local"` is the default: the fields are written into the `Transform` as they are.
- `space: "root"`: the `x`, `y`, `rotation`, `scale`, `scaleX` and `scaleY` of a `Transform` are a root pose (`scale` is divided by the parents' uniform scale, `scaleX` and `scaleY` by their per-axis factors). When the
  track starts, or when a finished timeline writes a step that never started, they are turned into
  the space of the target's `Parent` with `localPoseOf` of `renderer`. The target of every keyframe
  segment is turned the same way.
- A field the step does not name stays where it is. Under a turned parent, name `x` and `y`
  together.
- A target without a `Parent`, and a component other than `Transform`, move as in the local space.
- An additive keyframe walk refuses the root space: its segments name offsets.
- The step data carries the space: `{ kind: "tween", ..., space: "root" }`.

## Spawned entities

```ts
const coinsFly = defineAnimation("hud.coinsFly", {
  slots: { from: type<Target>(), to: type<Target>() },
  build: ({ from, to }, { at }) =>
    sequence(
      spawn("coin1", [
        Sprite({ texture: "ui.icon-coin", width: 64, height: 64, fit: "contain" }),
        Transform({ x: at(from).x, y: at(from).y })
      ], { order: 50 }),
      tween(spawned("coin1"), Transform, { x: at(to).x, y: at(to).y }, { ms: 600, ease: "inCubic" }),
      mark("landed")
    )
});
```

- `spawn(id, components, { layer?, order? })` is frozen plain data: the component values
  `world.ecs.spawn` takes, the layer (`"ui"` by default) and the order (`0` by default). `build`
  stays pure.
- The entity is made when the step is reached, owned by `anim` (`{ kind: "plugin", name: "anim" }`),
  with `Layer` and `Order` added from the options. Later steps aim at it with `spawned(id)`.
- Every entity a timeline spawned is despawned when the timeline ends, is finished (`finish()`,
  `finishAll()`, the abort of the node that played it) or is cancelled. Finishing a timeline
  before a `spawn` step is reached spawns nothing.
- Particles of a spawned `Emitter` in `space: "world"` (the default) outlive the timeline: when the
  entity goes, its live particles fly on until the last one lands (`effects`, an orphan). A 380 ms
  tap can throw stars at 140 ms that live 1250 ms. A `"local"` emitter dies with the entity.
- A spawned id names one entity of one timeline: two plays of the same animation each spawn their
  own. One timeline that spawns an id twice (nested `use` included) throws at build time:
  `[game] Animation "hud.coinsFly" spawns "coin1" twice.` A step aimed at an id no `spawn` step
  reached yet ends silently.
- `at(spawned(id))` answers the current `Transform` of the spawned entity, composed through its
  `Parent` chain. `build` runs before any step is reached, so inside `build` the id is not there
  yet: `at` gives the identity pose and one warning.
- Spawn ids are flat across nested `use`: an animation that spawns cannot be `use`d twice in one
  timeline. Name each spawned entity (`sparkle1` … `sparkle12`) in the animation that makes it.
- `Animation.playing` counts the tracks of a spawned entity, not its timeline: the entity lives
  exactly as long as the timeline.

## Frames component

A frame loop that lives as long as its entity. The `frames` step of a timeline plays a list of
texture keys once per play; the `Frames` component plays the same list for the whole life of the
entity, with no timeline around it: a spinning coin on the board, a flickering torch in a scene.

```ts
const coinSpin = ["items.coin-0", "items.coin-1", "items.coin-2", "items.coin-3"] as const;

coin: item => [Sprite({ texture: "items.coin-0" }), Frames({ keys: coinSpin, fps: 12 })];
// every 1000 / 12 ms Sprite.texture becomes the next key; after coin-3 it wraps to coin-0
```

- `Frames({ keys, fps, loop, playing })`, defaults `[]`, `12`, `true`, `true`. `keys` and `fps` mean
  what they mean on the `frames` step. `Anim.FramesValue` is the value type.
- The first key lands on the first frame step after the component appeared. Give the `Sprite` the
  first key, as above, so no other picture shows before it.
- A new `keys` array restarts at key 0. The same array never restarts, so a view that returns the
  same constant every reconcile keeps its phase. A `set` of `fps`, `loop` or `playing` keeps the
  position.
- `playing: false` holds the key on the screen; `playing: true` walks on from it. `loop: false`
  stops on the last key and writes nothing more until `keys` changes.
- No `Sprite` on the entity: nothing is written and nothing is logged; the key is written once a
  `Sprite` is there. An empty `keys` writes nothing.
- A running `frames` step on the same entity wins: it owns `Sprite.texture` while it runs, the loop
  keeps its clock, and on the first frame step after the step ended (by its last key, `finish()`,
  `finishAll()`, the abort of a node or `cancel()`) the loop writes its current key again.
- On a projection view `Frames` owns `Sprite.texture`: the loop mutes it with
  `world.projection.mute` while the entity carries `Frames`, so the end of a projection motion
  never snaps it back to the rest key; the mute goes when `Frames` is removed, the entity leaves or
  `anim` stops.
- Modes: `"paused"` moves nothing, `"fast"` stops the clock (a loop has no end to finish), `"live"`
  goes on from there. Reduced motion stops it on the frame it shows; switched off, it walks on from
  that frame.
- Not a track: `Animation` and `active()` do not count it, and it never calls `time.wake()`, so a
  screen with spinning coins steps at `time.idleFps` two seconds after the last wake.
- Writes go through `ecs.set`, so `changed(Sprite)` sees them and `renderer` swaps the texture. Plain
  JSON: `world.ecs.snapshot()` and `/inspect` show it. Never saved: components are not the model.

## Components

`Animation({ playing })` — how many tracks and running timelines name the entity. Added at the
first one, removed at zero. `anim` never reads it; the inspector and `ui.lint` do.

`Frames({ keys, fps, loop, playing })` — the frame loop above. A game writes it; `anim` reads it.

## AnimPlayer resource

A system cannot `require` a plugin, so `anim` hands it one method through the world:
`res(AnimPlayer).play(animation, slots)`. It is the `play` of `app.anim`, with one difference: the
registered animation of `animation.id` wins, as in the `play` effect, so a hot swap of
`animations.ts` reaches a system that holds the old definition object. `app.anim.play` keeps
building the object it is given. `Anim.AnimPlayerValue` is the value type.

```ts
// A fresh item pops once: the system plays, then takes the Fresh tag away.
const popIn = system({ name: "popIn", phase: "input", query: [Fresh], run: (items, { world, res }) => {
  for (const [entity] of items) {
    res(AnimPlayer).play(pop, { thing: entity });
    world.untag(entity, Fresh);
  }
} });
```

- Play on a change, never on every frame: keep the handle in a resource of the system and cancel it
  before the next play, or take away the tag that asked for the play.
- Play from phase `input`: the tree moves in `animate` of the same frame. From a later phase it
  moves from the next frame. Phase `sync` runs in fast mode too, where the next step finishes it.
- An endless animation is played once and held by its handle. A chest that is ready bounces until it
  is taken, from one system and one play, with no wake per cycle. The hop runs 520 ms of every
  2400 ms (`every`); between two hops the chest rests: nothing is written and `active()` does not
  count it:

```ts
// features/board/motion/animations.ts: one hop of 14 up every 2.4 s of game time, as offsets.
export const chestBounce = defineAnimation("board.chestBounce", {
  slots: { chest: type<Target>() },
  build: ({ chest }) =>
    tween(chest, Transform, { y: 0, scale: 0 }, {
      ms: 520, additive: true, repeat: "forever", every: 2400,
      segments: [
        { at: 0.37, ease: "out", to: { y: -14, scale: 0.06 } },
        { at: 0.74, ease: "in", to: { y: 0, scale: -0.03 } },
        { at: 1, ease: "out", to: { y: 0, scale: 0 } }
      ]
    })
});

// features/board/world/systems/chest.ts: a play when the chest becomes ready, a cancel when it is not.
const Bounces = resource("chestBounces", () => new Map<World.Entity, Anim.PlayHandle>());

const bounceChests = system({ name: "bounceChests", phase: "input", query: [ChestItem], run: (rows, { world, res }) => {
  const handles = res(Bounces);

  for (const [entity] of rows) {
    const ready = world.has(entity, Ready);
    const handle = handles.get(entity);

    if (ready && handle === undefined) handles.set(entity, res(AnimPlayer).play(chestBounce, { chest: entity }));
    if (!ready && handle !== undefined) {
      handle.cancel(); // the offsets go: the chest stands on its pose again
      handles.delete(entity);
    }
  }
} });
```

- The offsets of an additive walk are on the field named by the component: `y` and `scale` of
  `Transform`; `Transform` has no `dy`. Under an opaque sheet the chest stands still and hops on at
  its next grid point after the sheet closes (F76, F294). Under reduced motion and in a fast world the play
  ends at once; the system keeps the handle all the same, so it does not play again every frame.
- Before `anim` started, and after the world stopped, `play` throws
  `[game] AnimPlayer is not ready: anim has not started.` A system that plays in an app without
  `anim` is logged as `world:system-failed` with that sentence.

## How a frame runs

`time.onFrame("animate")`, registered in `onInit`, so it runs before world's own `animate`
callback and the sweep of the same frame sees the tracks it just advanced.

| World mode | The step |
|---|---|
| `"live"` | The timelines consume `time.delta` first — a track a step just started takes the remainder at once — then every other track advances, then every `Frames` loop. |
| `"paused"` | Nothing moves. |
| `"fast"` | `finishAll()`. The `Frames` loops stand. |

A system of phase `input` that plays through `res(AnimPlayer)` runs before this step, so its tree
moves in `animate` of the same frame.

A track born after the step (an `enter` hook plays in phase `layout` or `sync`), or inside it, writes
its sample at its start in a live world, from the system `anim.sample`, which `world` keeps
before `effects:filters` and `renderer.sync` in phase `sync` (F241): a walk that jumps to
its start offset stands there from the frame the view is first drawn, never one frame at rest. A
track an enter hook of phase `layout` started is written already by `anim.pose`, the first system of
phase `sync`, so the game's systems of `sync` read the element at its start pose too. The
next step advances it by one delta from there, so nothing runs a frame early. A track of 0 ms, one
in its delay and one a timeline step drives write nothing in that pass.

Additive tracks advance before the absolute ones, so the absolute owner of a field writes the sum
of this frame's offsets. An absolute track of 0 ms with no delay, no repeat and no keys writes its
target, with this frame's offsets, the moment it starts, so a pose set in phase `layout` is drawn
in that frame; the next step ends it. A track cut to 0 ms by reduced motion still lands at its
first step. Determinism: no `Date.now`, no `performance.now`, no `Math.random`, no
timers, no `pixi.js` import.

## Retarget and offsets

A new absolute track on a field cancels the older owner **of that field**; a track that loses every
field ends where it stands. The new track starts from the stored value, so a pose a game wrote
between the two tracks stands; on a field an additive track adds to, it starts from the base, so
an offset is never folded in. An additive track never owns a field: it contributes
`(to − from) × ease(t)` to the field's offsets, and every write of that field is `base + Σ offsets`.
An additive track with keyframe segments names its offsets directly: it starts at no offset and each
segment's value is the delta it adds, so it keeps its shape whatever pose it starts on. When the last
additive track leaves, the field is written once more without offsets.

## Lifecycle

- **onInit** — registers the one `animate` frame step.
- **onStart** — reads the `animations` of every feature into the registry (a duplicate id throws),
  writes `play` onto `world.ecs.resource(AnimPlayer)`, installs the `TweenDriver` through
  `world.projection.setDriver`, registers
  `flow.fx.handle("play", …, { runInFast: false })`, registers `ecs.onAdded` and `ecs.onRemoved`
  on `Frames` and seeds the loop table with the entities that carry it already. A `play` effect of
  an animation no feature lists logs the error `anim:not-registered` with `{ animation }` and
  resolves in a dev build, so a visual test fails on it; elsewhere the handler throws.
- **onStop** — finishes everything, so every pending `done` resolves and every `frames` step
  releases its hold, then removes the driver, the frame callback, the handler and the two `Frames`
  hooks and clears the tables. `AnimPlayer` is left to `world`, which drops every resource when it
  stops after `anim`.

## Doors

`inspect.ts` holds `game.timelines` (key `timelines` in `sources`) of the editor's read door,
`@moku-labs/game/inspect`: `anim.timelines()` every frame, production-safe, `[game] The source
game.timelines needs animPlugin.` without the plugin.

`control.ts` holds `game.reducedMotion` (key `reducedMotion` in `commands`) of the editor's write
door, `@moku-labs/game/control`, dev builds only. Input `{ on: "boolean" }`: it calls
`setReducedMotion(on)` and answers `reducedMotion()`. Effect `cosmetic`.

## Dependencies

`time` (the frame step, `delta`, `wake()`), `flow` (`fx.handle`, `fx.dispatch`, `features.all()`),
`world` (the driver seam, `projection.entityOf`, `restOf`, `mute` for `Sprite.texture`, the ecs with `spawn` and `despawn`,
`onAdded`, `onRemoved` and `query` for `Frames`, `resource` for `AnimPlayer`, the `Layer` and `Order` components), `renderer`
(its `Sprite`, `Transform` and `Parent` components and
the `rootPoseOf`, `localPoseOf` and `parentOf` pose helpers of `sync/pose.ts`; two API calls: `sync.loopsHeld`
before an endless loop writes, and `sync.leave.setReducedMotion(on)` at start and at every `setReducedMotion`, so a
scene transition marked reduced "cut" is cut).
