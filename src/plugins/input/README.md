# input

> Standard plugin — the finger of the game. Behaviour is data: a view carries `Tappable`, `Pressable`, `Draggable`, `DropTarget`, `Swipeable` or `Traceable`, and the engine turns a gesture into one `Answer` for `flow.gate`.

The drop TARGET names the intent. The engine owns the pointer capture, the lifting, the target lookup, the closed gate and the way home through `world.projection.settle`. A game writes no drag code.

`app.input.*` is the same door for a test, an agent and the finger: both build the answer with the same functions of `answers.ts`.

## Behaviour as data

| Name | Kind | Defaults | Meaning |
|---|---|---|---|
| `Tappable({ intent, payload?, point? })` | component | `{ intent: "", payload: {} }`, no `point` key | A tap answers `{ intent, payload }`. With `point: true` a finger tap answers `{ intent, payload: { ...payload, point: { x, y } } }`: the press-down point in the view's own units, the units of its hit box (a ui `button`: (0, 0) its top-left corner, (width, height) its bottom-right). A non-object payload becomes `{}` first. A long press never carries it |
| `Pressable({ intent, payload? })` | component | same | A long press answers `{ intent, payload }` |
| `Draggable({ payload?, carry?, aim? })` | component | `{ payload: {}, carry: [] }`, no `aim` | The view can be carried. It names no intent. `carry` lists projection keys of the same projection that ride along on top of it. `aim`, a point of the view in its own units: the hover and the drop look under it instead of under the finger |
| `DropTarget({ intent, payload? })` | component | same as `Tappable` | A drop here answers THIS intent |
| `Swipeable({ intent, payload? })` | component | same as `Tappable` | A swipe answers `{ intent, payload: { ...payload, direction } }` |
| `Traceable({ intent, payload? })` | component | same as `Tappable` | A finger drawn through these views answers once, on the release: `{ intent, payload: { path: [payload, …] } }` |
| `Touchable` | tag | | Takes a press with no gesture component: a tap runs the `onTap` listeners and answers nothing. `ui` tags the buttons that write local state and name no intent |
| `Held` | tag | | On the carried view, from grab to release |
| `Hovered` | tag | | On the topmost drop target under the finger during a drag. At most one, never the held view |
| `Pressed` | tag | | On the pressed view, until a tap, a long press, a grab, a swipe or a cancel |
| `Traced` | tag | | On every view of the trace in progress. A popped cell loses it; every exit from the trace clears it |
| `PointerOver` | tag | | On the topmost view a press would take, while a mouse or a pen moves over it with no press. At most one. A touch never hovers. `ui` reads it as `is.hover` |
| `Pointer` | resource | `{ x: 0, y: 0, down: false, justPressed: false, justReleased: false, id: -1 }` | Reference coordinates. `justPressed` and `justReleased` last one frame. `id` the followed `pointerId`, `-1` at rest; it changes, with `down` still true and `justPressed` true again, when a resting finger gives way |

Payloads are plain JSON objects of model keys, never entity ids. An empty `intent` is a dev warning through `ctx.log.warn` that names the projection. `Draggable` plus `Swipeable` on one view: `Draggable` wins, one warning per press. `Traceable` wins over every other gesture component on one view, one warning per press; a trace is not a tap, so the `onTap` listeners never run for it. A `Draggable` view with no projection key cannot be carried — `mute`, `lift` and `settle` belong to a projection — so the grab is refused with one warning.

```ts
// game side: behaviour inside a projection `view`
view: item => [
  sprite({ texture: `board.item-${item.kind}-${item.level}`, at: cellCenter(item.cell) }),
  Draggable({ payload: { from: item.cell } }),
  DropTarget({ intent: "merge", payload: { to: item.cell } })
]
```

Custom behaviour is an ordinary game system on `Held`, `Hovered`, `Pressed`, `Traced`, `PointerOver` and `Pointer`: highlight legal cells, tilt the held item, light the item under the mouse. The lifted size of the held item is config: `heldScale`.

## API

| Method | Behaviour |
|---|---|
| `tap(target, point?)` | Reads `Tappable` and answers `{ intent, payload }`. On a view with `point: true` a given point, already in the view's own units, is added as `payload.point` as it is. Without a point (ui's keyboard taps give none) no `point` key |
| `press(target)` | The same with `Pressable` |
| `drag(from, to)` | Reads `Draggable` of `from` and `DropTarget` of `to`, answers `{ intent: target.intent, payload: { ...draggable.payload, ...target.payload } }` |
| `swipe(target, direction)` | Reads `Swipeable`, answers `{ intent, payload: { ...payload, direction } }` |
| `trace(path)` | Reads the `Traceable` of every target, in order, answers `{ intent, payload: { path: [payload, …] } }`. An empty list, a target with no `Traceable` and two intents warn and return `false` |
| `onTap(fn)` | Registers a listener called with the tapped entity before the `Tappable` answer; returns the remover |
| `onPointer(fn)` | Registers a listener called with the raw sample inside the DOM listener, for `down`, `up` and `cancel`; returns the remover |
| `onKey(fn)` | Registers a listener called with `{ key, shift }` on every key; returning `true` marks it handled; returns the remover |
| `pressKey(key, { shift })` | Runs the `onKey` listeners headless, the way a DOM `keydown` does; returns whether one handled the key |
| `cursor()` | The CSS cursor input last wrote on the canvas (`"pointer"` over a control, `""` elsewhere) |
| `listeners()` | How many `onTap`, `onPointer` and `onKey` listeners and `controls.add` registrations are alive now (6 in a started app: ui's own). input's own DOM listeners are not counted. A count, no allocation: a screen entered and left returns it to where it was, a count that grows per visit is a listener left behind. `onStop` drops the three listener lists |
| `controls.add(component)` | Counts a component type of another plugin as a control for the cursor; returns the remover. `ui` registers `LocalWrite` in `onStart` and removes it in `onStop` |
| `lock.window(rect)` | The input lock of a guide: a press outside `rect` (`{ x, y, w, h }`, reference units) reaches no view and answers the guide's `blocked`; `null` locks everything, `undefined` lifts the lock. Kept by reference. See [The lock of a guide](#the-lock-of-a-guide) |

`tap`, `press`, `drag`, `swipe` and `trace` return what `flow.gate.answer` returned, synchronously. Nothing moves: no coordinates, no frames, no `Held`, no `settle`. `target` is `{ projection, key }` — resolved through `world.projection.entityOf`, so a view in the despawn queue is never addressed — or an `Entity`. A missing view or a missing component warns through `ctx.log.warn`, returns `false` and never calls the gate. Nothing throws.

`onTap` is the seam `ui` uses for a button that carries `LocalWrite` and no intent: the listeners run on every tap — the finger's and `app.input.tap`'s — in registration order, before the answer. A listener that throws is logged through `ctx.log.error` with its entity and the exception as the third argument, and the listeners after it still run.

`onPointer` is the one synchronous door, the seam `ui` uses to open the keyboard of a text field: iOS shows no keyboard for a `focus()` made in the next frame. The listeners run inside the DOM listener, right after the sample is queued, for `pointerdown`, `pointerup` and `pointercancel` only; never for a move, a leave or a lost capture, and never from `app.input.tap`, `press`, `drag` or `swipe`, which have no DOM moment. The sample is raw: `kind`, `pointerType`, `pointerId`, `clientX`, `clientY`; a listener converts with `renderer.viewport.toReference` itself. Input still decides nothing there: the machine sees the same sample right after the listeners, as the early drain of a `live` world, or in the frame step. A listener that throws is logged through `ctx.log.error` with the sample kind, and the rest still run.

```ts
// ui opens the keyboard the moment the finger lifts on a text field, inside the DOM listener.
const off = ctx.require(inputPlugin).onPointer(sample => {
  if (sample.kind === "up" && fieldAt(sample.clientX, sample.clientY) !== undefined) element.focus({ preventScroll: true });
  if (sample.kind === "down" && fieldAt(sample.clientX, sample.clientY) === undefined) element.blur();
});
```

`onKey` is the seam `ui` uses for keyboard focus; input itself knows no focus and no key meaning. While the canvas is attached, one `keydown` listener on `window` hands `{ key: event.key, shift: event.shiftKey }` to every listener in registration order. A listener that returns `true` marks the key handled and input calls `preventDefault()`, so Tab stays on the canvas. A listener that throws is logged through `ctx.log.error` with its key, and the rest still run. `app.input.pressKey("Escape")` runs the same listeners without a keyboard.

The window listener leaves a key typed into a text field to the browser. The test reads the event target alone; input knows no text field and no `ui`:

| Target of the event | Key | Result |
|---|---|---|
| an editable element (`<input>`, `<textarea>` or content-editable) | any but Enter and Escape | skipped: the listeners never see it, the browser keeps the key |
| an editable element | Enter with `isComposing` or `keyCode === 229` | skipped: an IME commit, not a submit |
| an editable element | Enter or Escape otherwise | passed to the listeners; a handled one gets `preventDefault()` |
| anything else | any | passed to the listeners |

`app.input.pressKey("Enter")` runs the listeners headless as before, so a test submits a field with it.

```ts
// a view spawned by the last commit exists after the next reconcile
app.time.step(16);
expect(
  app.input.drag({ projection: "board.items", key: "i5" }, { projection: "board.items", key: "i7" })
).toBe(true);
```

## The frame step

The DOM handlers turn a pointer event into a raw sample and queue it. A down, an up or a cancel then goes to the `onPointer` listeners, and in a `live` world the queue is drained at once, by steps 1 and 2 below: the pressed view is tagged `Pressed` and a release answers the gate at the event itself, before the next frame. So the press look starts in the next frame and a node that awaits nothing commits before it. A move waits in the queue for the frame, unless a down, an up or a cancel comes after it first: the drain takes the whole queue, in order. The flags that early drain wrote stay for the whole next frame: its step 1 is skipped, so game systems of that frame read `justPressed` and `justReleased`. Everything else runs in one `time.onFrame("input")` callback, registered in `onInit` — before `world` registers its own `input` callback in its `onStart` — so `Pointer`, `Held`, `Hovered` and `Pressed` are fresh when game systems of phase `input` read them.

| Step | What happens |
|---|---|
| 0 | `renderer.host.canvas()` is compared with the attached canvas. A new one is a WebGPU device restore: the listeners move, and a gesture in progress gets a cancel, so a drag settles home |
| 1 | `justPressed` and `justReleased` of `Pointer` are cleared, unless a down, an up or a cancel was drained at its event since the last frame |
| 2 | The queued samples are drained in order, each through `renderer.viewport.toReference`. A move of an idle mouse or pen moves `PointerOver` |
| 3 | `time.delta` is added to `pressedMs`, and the long press fires |
| 4 | While dragging: the held view is checked, a carried view that left is let go, the held `Transform` is written and `Hovered` moves. While tracing: a cell of the path that left ends the trace with no answer |

Determinism: no `Date.now`, no `performance.now`, no `event.timeStamp`. Every duration is a sum of `time.delta`, so `time.step(dt)` drives the machine in a test and `time.setScale` and a pause apply to it.

| World mode | The frame step |
|---|---|
| `live` | the five steps above |
| `paused` | drops the queued samples; a running drag ends as a cancel and the whole stack settles home; a trace ends with no answer and `Traced` goes; a press goes idle; `PointerOver` goes; `Pointer.down` becomes false and `Pointer.id` `-1` |
| `fast` | samples are dropped. With nothing in the hand no tag and no resource is written at all; a gesture that was running when the mode turned is let go like a cancel, so `Held`, `Traced`, the mutes, the lifts and the pointer gate are never left behind |

## Gesture state machine

One followed pointer. A finger that has not started a gesture gives way: while it is pressed, inside the tap slop, without a long press and not tracing, the next finger that goes down takes the pointer over, wherever the first one rests, and the first press is cancelled (it answers nothing). A finger that started a gesture — a drag, a pan or any move past the slop, a long press, a trace — keeps it and the second finger is ignored.

| State | Input | Condition | Next |
|---|---|---|---|
| `idle` | `down` | a view under the finger takes the press | `pressed` |
| `idle` | `down` | nothing under the finger | `pressed` with no entity |
| `pressed`, not moved past `tapSlopPx` | `down` of another pointer | | the old press is cancelled (`Pressed` removed, nothing answered) and its capture released; the new pointer is taken as from `idle` (`Pointer.id` becomes its id, `justPressed` is true, no `justReleased`) |
| `idle` | `down` | the view carries `Traceable` | `tracing`: the path is that one cell, tagged `Traced`; `flow.gate.pointer(true)` |
| `pressed` | `move` | `Draggable`, distance from `start` > `dragStartPx` | `dragging` |
| `pressed` | frame | `Pressable`, `pressedMs` ≥ `longPressMs`, inside `tapSlopPx` | `longPressed`, answered |
| `pressed` | `up` | inside `tapSlopPx` | `idle`: every `onTap` listener runs, then `Tappable` is answered. A `Touchable` view without `Tappable` answers nothing |
| `pressed` | `up` | `Swipeable`, distance ≥ `swipeMinPx`, `pressedMs` ≤ `swipeMaxMs` | `idle`, answered |
| `longPressed` | `up` | | `idle`: the release of a long press is not a tap |
| `dragging` | `up` | | `idle`, released |
| `dragging` | frame | the held view is `Exiting` or gone | `idle`, given up |
| `dragging` | frame | a carried view is `Exiting` or gone | `dragging`: that view is let go, the drag goes on |
| `tracing` | `move` | | `tracing`: the segment is sampled, the path reduced, `Traced` moves |
| `tracing` | `up` | | `idle`: the segment to the release point is sampled, the path answered, `Traced` cleared, `flow.gate.pointer(false)` |
| `tracing` | frame | a cell of the path is `Exiting` or gone | `idle`, no answer |
| any but `idle` | `cancel` | `pointercancel` or a lost capture | `idle`, no answer |

A view tagged `Exiting` — in the despawn queue, playing its exit — is never pressed, hovered or dropped on. A view with only a `DropTarget` takes no press; a view with only `Touchable` does.

A press inside a scroll: `ui` puts the internal `Scrollable` (`{ axis, moving }`, not exported from the root) on every scroll container. **Hand-off:** the move that takes a press past `tapSlopPx` reads its dominant axis from the start (`|dx| ≥ |dy|` is x) and gives the press to the innermost `Scrollable` of that axis on the pressed view's own `Parent` chain, the view itself included. A view drawn over a scroll from another root, a popup or HUD button over a list, hangs in no chain of it and keeps its press. The view under the finger loses `Pressed`, and the press is a scroll gesture from then on: its release answers nothing and runs no `onTap` listener, also when the finger came back inside the slop. It happens once per press. A `Draggable` or `Swipeable` view keeps its drag or swipe, and with no scroll of that axis the press stays where it is, so a tap inside the slop stays an ordinary tap. **Catch:** the hit test runs first; when the view it finds is a `Scrollable` that is `moving` (a fling or a glide), or hangs in one by its `Parent` chain, the press goes to that scroll. A button of another root drawn over a moving scroll keeps its tap. The finger only stops the scroll: the release answers nothing, runs no `onTap` listener, and a later move does not hand the press on. A scroll tagged `Exiting` takes neither. **Lock:** a `Scrollable` with `locked` true (the `scroll`'s `locked` prop) takes no finger: the hand-off that finds it as the innermost scroll of the axis drops the press (the view loses `Pressed`, the release answers nothing) and looks no further, so an outer scroll of the same axis does not pan; the catch passes over it, so the view under the finger keeps its press and its tap while the scroll glides or flings; and a press held on it, on its own background or held when the lock comes, is dropped once the step's samples are drained and stays dropped until the finger lifts.

A move past `tapSlopPx` marks the press as moved for good: a finger that panned past the slop and came back to its start has still started a gesture. A pointer that gave way is not remembered: its later samples are dropped only while another pointer is followed, and at rest they pass as any sample does. `Pointer.id` is written at the end of every drain, at the event or in the frame step, after the gesture: a tap whose down and up arrive in one frame reads `id: -1` with `justPressed` and `justReleased` both true, and a drag given up while the finger stays down (the held view left) reads `id: -1` with `down` true. A system that follows the finger starts over when `id` changes:

```ts
// A background that follows the finger, started over on a change of finger.
const Backdrop = tag("Backdrop");
const PanFinger = resource("panFinger", { id: -1, x: 0 });

export const pan = system({
  name: "pan",
  phase: "input",
  query: [mut(Transform), Backdrop],
  run: (entities, ctx) => {
    const pointer = ctx.res(Pointer);
    const finger = ctx.res(PanFinger);
    const fresh = pointer.justPressed || pointer.id !== finger.id;

    if (pointer.down && !fresh) {
      for (const [, transform] of entities) transform.x += pointer.x - finger.x;
    }
    finger.id = pointer.id;
    finger.x = pointer.x;
  }
});
// A thumb resting on the backdrop gives way to a finger that presses an item: Pointer.id becomes
// the finger's id in that frame and the backdrop does not jump. A thumb that already panned past
// the slop keeps the pointer: the second finger is ignored until it lifts.
```

## Hover

Every raw sample carries its device: `pointerType` is `"mouse"`, `"touch"` or `"pen"`. A browser that cannot tell counts as a mouse.

| Sample | What happens to `PointerOver` |
|---|---|
| `move` of a mouse or a pen, no gesture running, no button down | hit test with the filter of a press; the view found gets the tag, the one before loses it |
| `move` during a press or a drag | nothing: the tag stays where it was |
| any sample of a touch | the tag goes. A touch never hovers |
| `pointercancel`, `pointerleave` of the canvas | the tag goes |
| lost capture | nothing: the browser sends one after every click |

A lost capture never moves `Pointer`: WebKit sends it about 9 ms after `pointerup` at `clientX/Y` 0, 0, and the lift would read as a drag to the corner. It cancels only a press that is still followed; after the lift it does nothing (F143).
| world mode `paused` | the tag goes |

The hit test runs once per drain, at the last hover move of that drain. A clear that comes after it in the same frame wins; a hover move after a clear wins.

At most one view carries `PointerOver`. It is not `Hovered`: that one marks the drop target under a drag.

### The cursor

After the frame's hover hit test, input writes `canvas.style.cursor`: `cursor.control` (`"pointer"`) while the view under the mouse is a control — it carries `Tappable`, `Draggable`, `Pressable`, `Swipeable` or a component another plugin registered through `controls.add`, such as ui's `LocalWrite` — and `cursor.idle` (`""`, the page's own cursor) everywhere else, on leave, on a touch and while the world is paused. A disabled or covered ui control has lost its `Tappable`, so it shows `idle`. The style is written only when it changes, and detach puts back what the canvas had. `app.input.cursor()` reads what is set.

Every queued sample calls `time.wake()`, so a finger on the screen always runs at the full frame rate, whatever the idle cap says.

## The lock of a guide

While a tutorial `guide` stands, `ui` locks the finger outside the guide's window:
`ctx.require(inputPlugin).lock.window(window)`, the window in reference units, edges included.
input keeps the object by reference, so `ui` writes the same rect in place every frame and the lock
follows a moving target. `null` locks everything (a guide with no target shown); `undefined` lifts
the lock (the guide ended). `onStop` forgets it.

| A point outside the window | What happens |
|---|---|
| A press | Reaches no view: no `Pressed`, no `Tappable` answer, no `onTap` listener (so no `LocalWrite`), no long press, no drag, no swipe, no trace, and a moving scroll is not stopped. The pointer is taken as over empty space. It answers `flow.gate.state().blocked`, the `blocked` answer of the running guide, with its payload, when the guide names one; otherwise it is dropped. Its release answers nothing more. |
| A drop of a drag that started inside | Finds no drop target: the stack settles home and nothing is answered. |
| A trace sample | Finds no cell, as over a gap. |
| A hover | Finds no view: no `PointerOver`, the idle cursor. |

Inside the window everything works as before, and the gate's narrow still refuses every answer but
the guide's `allow` and `blocked`. A press it refuses there, another intent or the allowed intent
with another payload (a drop on the wrong cell), answers the guide's `blocked` in its place, once,
with its payload; without `blocked` it answers nothing. A press at a closed gate is held as it is,
not converted. The `Pointer` resource reports the finger everywhere: a game
system that reads it is not locked.

- **One frame of lag.** The frame step of input runs in phase `input`, before `layout`, where `ui`
  places the window: a press reads the window of the frame before.
- **The doors.** `tap`, `press`, `drag`, `swipe` and `trace` do no hit test: the lock never applies
  to them, so a test or an agent addresses any view.
- **The keyboard.** The lock is a lock of the pointer. A focused element answers through the gate
  as it does without a guide, so only `allow` and `blocked` pass there, and a press of it the
  narrow refuses answers `blocked` as a pointer press does.
- **Cost.** The check reads four numbers of the window before the hit test and allocates nothing;
  without a lock it is one comparison.

## The drag

| Step | What happens |
|---|---|
| grab | tag `Held`; the rest scale is read; a view with a `Parent` leaves it (below); the scale becomes rest scale × `heldScale` (below); `world.projection.mute(entity, Transform, ["x", "y"])`, plus `"scale"` when `heldScale` is not 1; `lift(entity, true)`; `flow.gate.pointer(true)`; the offset to the press point is read last, so a view that is still sliding is picked up where it is, and the view keeps the spot pressed under the finger however far the move that started the drag went: a press, one long move and a release in one frame drop under the finger (F224) |
| move | `world.ecs.set(entity, Transform, …)` once per frame, from the last sample |
| hover | the topmost drop target under the finger, or under the aim point, gets `Hovered`; the old one loses it |
| release | the drop target under the finger, or under the aim point, posed at the release point before the rest scale comes back; both components read NOW; the rest scale is written back; a view that left a parent is hung back under it; with a target: `flow.gate.answer(dropAnswer(...))`. Then always, in this order: `unmute()`; `settle(entity)`, always: an accepted answer may still be refused by the node with no state change, and a commit that follows retargets from where the view is; `lift(entity, false)`; the tags go; `flow.gate.pointer(false)` |
| abort | the held view is `Exiting` or gone: `unmute()`, a view that still exists gets the rest scale back and, when it left a parent, is hung back under it, the tags go, `flow.gate.pointer(false)`. No answer, no `settle`, no `lift(false)`: the exit motion and its layer belong to the projection |

The carried view keeps the pressed spot under the finger from the first drag frame: the move that starts the drag carries the view the whole way from the press, however far it went (F224).

### A carried stack

`Draggable({ payload: { from: "c7" }, carry: ["c8", "c9"] })` takes the cards on top of a solitaire card along. The keys belong to the projection of the held view and are resolved once, at the grab. A key with no live view, the held view's own key and a view with no `Transform` are skipped with one warning each (`input: carried key has no view`); the rest is carried. Only the held view carries `Held`.

| Step | Order |
|---|---|
| grab | tag `Held` → rest scale → the held view leaves its parent → **each carried view**: its parent is remembered, its root pose is muted (`x`, `y`, `rotation`, `scale`), it hangs under the held view at the local pose that keeps it in place → `heldScale` → mute and `lift` the held view → `flow.gate.pointer(true)` → grab offset |
| move | one `Transform` write per frame, on the held view; the carried views ride in its wrapper and in the lift layer, with no write and no `lift` call |
| hover and drop lookup | skip the held view AND every carried view: a carried view hangs under the held one and is hit before it where they overlap |
| release | target and components read → rest scale back → **each carried view leaves the held view** at its root pose, is hung back under its old parent and is lifted → the held view is hung back → answer → `unmute` held, then each carried view → `settle` held, then each → `lift(false)` held, then each → tags, `flow.gate.pointer(false)` |
| abort | each carried view leaves the held view first, is unmuted and, when it stays on the board, sent home; then the held steps above |

A carried view must leave the held view before its `settle`: settled while still parented, its root rest reads as a local pose under the held view and it lands at rest plus the held rest. The cancel, a lost capture, a paused and a fast world send the whole stack home with one settle duration. A carried view that leaves mid-drag is let go and the drag goes on. `dropAnswer` and `app.input.drag(from, to)` are unchanged: the carried keys are not in the answer.

### The aim

A board item drawn above the finger is dropped where its picture is: `Draggable({ payload: { from: "c7" }, aim: { x: 25, y: 12 } })`. The point is in the view's own units, the units of its hit box (the `Transform` puts the `pivot` there; a `Sprite` anchored at its centre has its box from `-w/2`). The engine poses it the way the finger moves the view — rotation, pivot and the lifted scale of `heldScale` included — and, at the release, from where the finger let go, so a finger that lifts in the frame it moved still drops under the picture. No `aim`, the default, or `aim: null` looks under the finger; the default has no `aim` key, so a view without one is stored, snapshotted and described exactly as before the aim existed. The carried views and the held view are never targets, with or without an aim.

A projection takes an aim away by not giving it: `Draggable({ payload })` names no aim, and the hover and the drop read the aim from the view's rest pose (`world.projection.restOf`), the last output of its `view`. The projection's write merges into the stored component, so the stored `Draggable` keeps the old `aim` key until something replaces the whole value; the drop never reads it. An entity no projection made reads its stored `Draggable`.

### A view with a parent

A view hosted inside another entity, such as a board inside a `ui` slot, is carried in root space. At the grab the parent is remembered, the root pose (`rootPoseOf` of `renderer`) is written into the `Transform` and the `Parent` is removed. The finger then moves the view 1:1 whatever the scale of the slot, and `lift` reaches the lift layer, which `renderer` ignores under a `Parent`. The mute covers `x`, `y`, `rotation` and `scale`, so no motion writes a parent-local value into the root pose. On the release, the cancel and the abort, the `Parent` comes back with `localPoseOf(parent, current root pose)`, so the motion home starts under the finger. A parent that left the world meanwhile is forgotten and the view keeps its root pose. `Held` stays on the view for the whole drag: `ui` does not re-host a held view.

A view with no `Layer` of its own, such as a child element of a JSX projection, would be drawn nowhere out of its parent. So the grab gives it the `Layer` of the top of its `Parent` chain, and the view is drawn in its root's layer for the whole carry. When it is hung back under its parent, that `Layer` is taken off again (F165). A view that has a `Layer` keeps it untouched. A view whose parent left the world keeps the root's layer, so it is still drawn. A `ui` element is sent home by `ui` itself when its `Held` goes: `settle` reaches only world views.

### The lifted look

`heldScale` draws the view in the hand bigger: its rest scale in root space times `heldScale`, from the grab to the release. The rest scale is `world.projection.restOf(entity, Transform)` composed through the `Parent` chain, read before the view leaves its parent. So a board item resting at 0.5 on screen with `heldScale: 1.08` is carried at 0.54, also when a press squashed it to 0.94 just before the drag. A view with no recorded rest starts from its scale at the grab. `scale` is muted with the position, so no projection motion writes over it while the view is carried. The release, the cancel and the abort write the rest scale back before the view is hung back under its parent, so the local pose is unscaled and the way home starts at the view's own size.

A timeline step of `anim` does not read the mute. A game whose look tween may still run at the grab cancels it when the view gets `Held`. The default `1` writes no scale, and a view that keeps its place mutes only `x` and `y`.

```ts
// a merge game: the item in the hand is 8% bigger
createApp({ plugins: [...screen], pluginConfigs: { input: { heldScale: 1.08 } } });
```

## The trace

`Traceable({ intent: "word", payload: { cell: "b3" } })` on every cell of a word grid. The finger goes down on a cell, goes through its neighbours and lets go: one answer, `{ intent: "word", payload: { path: [{ cell: "b3" }, { cell: "c3" }, { cell: "d3" }] } }`. A down and an up on one cell is a path of one.

| Rule | What happens |
|---|---|
| hit test | `renderer.sync.hitTest`, never a Pixi event. The first cell is the one the press found with its full box; every later cell takes a sample only inside a circle of radius `traceInset` × the short side of `renderer.sync.hitBoxOf(cell)`, at the box centre, so a diagonal crosses no corner of a neighbour |
| segment | the frame keeps only the last move, so the segment from the previous frame point is sampled every `traceStepPx` and each sample is hit-tested. Keep the step below the shortest cell span |
| path | the last cell: nothing; the cell before the last: the last one pops (`Traced` goes); an older cell: ignored; a new cell: appended (`Traced` lands); a gap: nothing |
| one intent | a cell of another intent closes the path with one warning (`input: trace mixes intents`). A closed path neither grows nor pops; the release still answers it |
| release | every cell's `Traceable` is read now, in path order, and answered once through `traceAnswer`, the function `app.input.trace` uses too |
| no answer | a cancel, a lost capture, a paused or fast world, a cell of the path that leaves: `Traced` is cleared, `flow.gate.pointer(false)` |

`flow.gate.pointer(true)` lasts from the down to the release, as for a drag. No device clock: the segment is pure math on reference points.

The grab never reads the gate: a gate that closes for a moment on a transit node does not cancel a running drag. `unmute()` comes before `settle`, otherwise the settle motion could not write the position. A release at a closed gate returns `false` and the view starts to settle; when the gate opens inside that frame and takes the answer, the projection retargets the motion from the current values, so the item is not lost and nothing jumps. `flow.gate.pointer(true)` lasts from grab to release, so an `over` node never appears mid-drag.

## Configuration

| Key | Type | Default | Meaning |
|---|---|---|---|
| `tapSlopPx` | `number` | `12` | Largest move, in reference px, that still counts as a tap or a long press |
| `longPressMs` | `number` | `450` | Hold time, in ms of `time`, after which a `Pressable` answers |
| `dragStartPx` | `number` | `8` | Move, in reference px, that turns a press on a `Draggable` into a drag |
| `swipeMinPx` | `number` | `48` | Shortest swipe, in reference px |
| `swipeMaxMs` | `number` | `300` | Longest swipe, in ms of `time`, from pointer down to pointer up |
| `cursor` | `{ control: string; idle: string }` | `{ control: "pointer", idle: "" }` | CSS cursor over a control and everywhere else |
| `heldScale` | `number` | `1` | How much bigger than its rest size the view in the hand is drawn, from the grab to the release. `1` changes nothing |
| `traceStepPx` | `number` | `32` | Reference px between two hit tests along the finger's path inside one frame of a trace |
| `traceInset` | `number` | `0.4` | Radius of the trace hit circle, as a share of the short side of the cell's hit box |

```ts
createApp({ plugins: [...screen], pluginConfigs: { input: { longPressMs: 300 } } });
// a word grid with 40 px cells
createApp({ plugins: [...screen], pluginConfigs: { input: { traceStepPx: 16 } } });
```

## The log of a lost tap

A dev or agent debug build (`__MOKU_GAME_DEV__` or `__MOKU_GAME_AGENT__`, as on the phone debug build) tells a button that showed its press look and did nothing (F122).
Each line names the view by its projection key (the entity when it has none). A good tap writes
nothing and allocates nothing; a production build drops the code.

| Line | Level | When | Payload |
|---|---|---|---|
| `input: pressed, but the tap was not counted` | warn | A pressed view that carries `Tappable` lets the press go without a tap | `{ view, reason }`: `moved-off` (released past `tapSlopPx`, no swipe answered), `scroll` (the press went to the scroll it pans), `cancelled` (`pointercancel`, or the canvas changed), `capture-lost`, `other-finger` (a second finger took the resting press over), `paused`, `fast` (the world stopped under the finger), `view-gone` (the view left before the release) |
| `input: counted, but the gate took nothing` | warn | An answer `flow.gate` refused at an open gate | `{ view, intent, gate }`: `no-edge` (the resting node does not list the intent), `refused` (a guide's narrow dropped it and names no `blocked`), `blocked` (it answered the guide's `blocked` in its place) |
| `input: counted, the gate is closed: held for the next gate` | debug | An answer at a closed gate: it is held, and `flow` warns `flow:answer-dropped` if no gate takes it | `{ view, intent }` |

## Events

None. An answer goes down to `flow.gate` as a direct call; pointer work never goes through the event bus. Game systems read the tags and the resource.

## Doors

`control.ts` holds three commands of the editor's write door, `@moku-labs/game/control`, dev builds
only. Each goes through `app.input`, so the gate decides and the session stays clean (effect `route`).
The tap command, `game.tap`, lives in ui, since it finds an element by its ui key; it reads a
projection target with `readTarget` of `target.ts`, which holds no command, so an `/inspect` source
reads a target without pulling command bodies into its bundle.

| Key in `commands` | id | Input | Does |
|---|---|---|---|
| `drag` | `game.drag` | `{ from: "json", to: "json" }` | `input.drag(from, to)`, both `{ projection, key }` |
| `trace` | `game.trace` | `{ path: "json" }` | `input.trace(path)`, a list of `{ projection, key }` |
| `key` | `game.key` | `{ key: "string", shift: "boolean?" }` | `input.pressKey(key, { shift })` |

## Dependencies

`time`, `flow`, `world`, `renderer`.

| Plugin | Used for |
|---|---|
| `time` | `onFrame("input", fn)`, `time.delta` of the callback, and `wake()` on every pointer sample |
| `flow` | `gate.answer`, `gate.pointer`, and `gate.state()` for a press the lock of a guide keeps from every view or the narrow of an open gate refuses |
| `world` | `ecs.get/set/add/remove/has/tag/untag/resource/mode`; `projection.mute/lift/settle/keyOf/entityOf/restOf`; the `Exiting` tag |
| `renderer` | `sync.hitTest`, `sync.hitBoxOf`, `viewport.toReference`, `host.canvas`, the `Transform` and `Parent` components, the pose helpers `rootPoseOf`, `localPoseOf`, `poseUnder`, `parentOf` and `applyPose` of `renderer/sync/pose` |

No `pixi.js` import: the canvas is a DOM element and hit tests go through `renderer`.

## Lifecycle

`onInit` registers the frame step. `onStart` puts `pointerdown`, `pointermove`, `pointerup`, `pointercancel`, `lostpointercapture` and `pointerleave` on `renderer.host.canvas()` and sets `touch-action: none`, and puts one `keydown` listener on `window`. The `pointerdown` listener calls `preventDefault()`: without it the compatibility `mousedown` blurs a text field right after an `onPointer` listener focused it. The engine uses no `click`, so nothing is lost. Without a DOM the renderer has no canvas: nothing is attached, the plugin is inert, and `app.input.*` still answers the gate. In an agent build (dev and `--debug`) `onStart` also registers `listeners()` with the renderer monitor's leak counts, `renderer.monitor.counts.register("inputListeners", …)`: the renderer cannot depend on input, so input pushes it, and `sample.counts.inputListeners` follows it once a second; the renderer's `onStop` drops the registration. `onStop` removes the six listeners, the `keydown` listener, the frame callback, the `onTap`, `onKey` and `onPointer` listeners and the mutes a drag still holds on the held view and on every carried view, forgets the path of a trace and the lock of a guide, and restores the touch action.

## Not in V2

Pinch, gamepad and two gestures at once.
