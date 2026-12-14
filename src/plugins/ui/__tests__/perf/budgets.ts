/**
 * @file ui plugin — the heap budgets of the perf tests, in bytes per call. Each line says what the
 * call kept before its fix (change 2026-10-18-cheap-idle-tick, Node 24.21 on the Mac) and why a
 * line above 0 stays there.
 */

/** What a measurement of a call that keeps nothing may read: the agreement of `alloc` itself. */
export const NOISE_BYTES = 1;

/** Bytes per call each fixture may keep allocated. */
export const BUDGET = {
  /**
   * U1: the full hosting step of an idle frame, three hosts naming two world projections of 40
   * views each, and the slot of the inset. Was 29 087 B at HEAD (19 444 B once `world` kept its
   * key objects): a key object, an entry pair and a list of views per view, every frame. Now the
   * step compares two version numbers and walks nothing.
   */
  hostViewsIdle: 0,
  /**
   * U1, U2: `ui.reconcile` and `ui.solve` of an idle frame over ten roots, one of them in a slot.
   * Was 30 524 B at HEAD: the hosting step, a set and a filtered copy of the roots, two sets of
   * the solve, the slot's content box with its frame, the counters object, the viewport box, and
   * the closure context of the popup step. F23 (change 2026-10-18-hud-blink) adds one identity
   * compare of the layer list a frame, for the roots a new scene kept: still 0 B.
   */
  reconcileIdle: 0,
  /**
   * F50 (change 2026-10-21-text-wrap-box): the same idle frame with eight more names that wrap at
   * the box their row leaves them, three lines each. Nothing is measured or solved again: 0 B.
   */
  reconcileBoxIdle: 0,
  /**
   * U3: a press and a release on one button of the 200-element board, each with the reconcile and
   * the solve of its frame. Was 872 602 B at HEAD: both frames re-ran the board's view and diffed
   * all of it. Now 3 849 B, the restyle of the one button, twice: its style resolved (a new
   * resolved style; LATER, a memo by style and flags), its visual and input values built and
   * written, its rest recorded with `world`, and its rest pose computed again (LATER, rects and
   * poses in place). The pressed look changes the fill only, so no motion starts. The line keeps
   * 50 B over the measure for the drift of two windows.
   */
  pressRelease: 3900,
  /**
   * The scroll step (change 2026-10-19-horizontal-scroll) over the order strip, an x scroll of
   * 306 u, while the finger holds it and moves 3.7 u a frame: the sample into the ring, the
   * follow, and `Scroll`, `ScrollState` and the content's `Transform` written. 0 B: the patches
   * are kept in the layout state and every number written is a whole unit, so `Object.assign`
   * boxes none; the exact offset stays on the element's motion record.
   */
  scrollHeld: 0,
  /** The same strip flinging at 1.3 u a ms, a 16.7 ms frame: the decay and the three writes. 0 B. */
  scrollFling: 0,
  /** The same strip in a glide from 900 to 1100 over 400 ms: the eased offset and the three writes. 0 B. */
  scrollGlide: 0,
  /** The same strip standing: one tag check and nothing written. 0 B. */
  scrollStill: 0,
  /**
   * F141 (change 2026-11-04-f141-f147-f148-ui-text): the settle of a render that gives the standing
   * strip a new `offset` prop with `jump`, 1000 and 1082 in turn: one prop read, the offset set and
   * the motion stopped in place, and the three writes through the kept patches. The render's own
   * description nodes are the game's and stay out. 0 B.
   */
  scrollJump: 0,
  /**
   * F170 (change 2026-11-12-scroll-glide-control): the settle of a render that gives the strip a
   * new `offset` prop with `glideMs={150}`, no `jump`: the props read, a glide of 150 ms started in
   * place on the motion, and the writes through the kept patches. 0 B.
   */
  scrollGlideMsSettle: 0,
  /**
   * F174: the settle of a render with a new `aim`, a string the render made, and the same `offset`
   * prop: the aim compared with `Object.is` and kept by reference, a glide to the prop started in
   * place. 0 B.
   */
  scrollAimSettle: 0,
  /**
   * F174: the settle of a render with a new `aim` that is a number, not an integer (1.5 over 2.5):
   * the aim compared with `Object.is` and kept in the motion without a box. 0 B.
   */
  scrollNumberAimSettle: 0,
  /** F171: the settle of a render with `jump` while the strip glides to its prop: it stands at the target. 0 B. */
  scrollJumpEndsGlide: 0,
  /**
   * F170: the settle of a solve with a new range while the strip glides to its prop with
   * `glideMs={150}`: the glide started again in place from where the strip stands. 0 B.
   */
  scrollResizeReaim: 0,
  /**
   * F177 (change 2026-11-13-f177-scroll-lock): a frame of the locked strip with `Pressed` on it,
   * the finger moving: the press counts as none and the step returns at its idle check. 0 B.
   */
  scrollLockedHeld: 0,
  /** F177: a frame of the locked strip that stands, no finger: the idle check alone. 0 B. */
  scrollLockedStill: 0,
  /**
   * F177: the settle of a render that locks the strip the finger holds: the finger let go with no
   * velocity, `Scrollable` and `ScrollState` written from the patches. 0 B.
   */
  scrollLockDrop: 0,
  /**
   * F299 (change 2026-12-04-f299-soft-scroll-edges): a frame of the strip springing back from 30 u
   * past an end: the exact step of the spring, numbers on the motion record, and `ScrollState` and
   * the content's pose written through the kept patches. 0 B.
   */
  scrollSpring: 0,
  /** F299: a frame of the strip the finger holds 100 to 103.7 u past its end: the rubber band. 0 B. */
  scrollHeldPastEnd: 0,
  /**
   * F300 (change 2026-12-05-f300-scroll-rest): a frame where a finger fling stops: the mark of the
   * motion cleared, its rest count grown, and `ScrollState` written through the kept patch with
   * `rests`. Numbers on the motion record only. 0 B.
   */
  scrollRest: 0,
  /**
   * F42 (change 2026-10-21-exit-restore-fixes): `still` of one leaving element per frame, three motions held, one of
   * them endless (a hot pulse). Was an `every` with an arrow; now an array `for…of` and a set lookup. 0 B.
   */
  exitStill: 0,
  /**
   * F48 (change 2026-10-21-hooks-after-sync): one element queued by its `Box` hook, then the system `ui.enter`
   * of phase `sync` drains the queue. The queue is one array emptied in place, walked by index. 0 B.
   */
  enterQueue: 0,
  /**
   * Spec 31 (change 2026-10-25-f61-sliced-mount): `ui`'s part of a scene build, asked once a frame
   * while a build runs, over the ten roots at rest and no root built aside. Two flags a root, the
   * world asked about none. 0 B.
   */
  asideBuiltIdle: 0,
  /**
   * Spec 31: the same part while the names of the box files are built aside, solved: the world
   * asked about the one root that has work left, none. 0 B.
   */
  asideBuiltBuilding: 0,
  /**
   * Spec 31: `ui.enter` while every element of the names waits for the swap: each one looked up
   * in the world's build and written back in place in the queue. 0 B.
   */
  enterHeld: 0,
  /**
   * Spec 31: `ui.reconcile` and `ui.solve` of a frame while the names are built aside: the walk
   * that looks for a committed root asks the world about the one root built aside. 0 B.
   */
  reconcileBuilding: 0,
  /**
   * Spec 33 A (change 2026-10-25-f61-s3-big-mount): `ui.reconcile` and `ui.solve` of a frame while
   * the names are built aside and their parts are all made and applied: the drain walks the roots
   * and finds the names' queue empty, kept for reuse, and no application open. 0 B.
   */
  reconcileParked: 0,
  /** Spec 33 A: `ui`'s part of the same build, the empty queue and the closed application read. 0 B. */
  asideBuiltParked: 0,
  /**
   * Spec 33 A: `ui.reconcile` and `ui.solve` of an idle frame after a build in parts was committed:
   * no build runs, and the names' root keeps its empty queue. One number decides the drain and the
   * application step. 0 B.
   */
  reconcileAfterParts: 0,
  /**
   * Spec 33 B+D (change 2026-10-25-f61-s3-big-mount): `ui.reconcile` and `ui.solve` of an idle
   * frame with two windows held warm and at rest beside the ten roots, a shop with a windowed list
   * and a settings sheet. The walk for a released root reads the membership version and the
   * budget, the drain and the application step one size, and the scrolls of the held windows are
   * neither moved nor ranged. 0 B.
   */
  reconcileWarmRest: 0,
  /**
   * Spec 33 B+D: `ui.enter` while the enters of the two held windows wait in its queue: two
   * numbers, the queue not walked. 0 B.
   */
  enterWarmRest: 0,
  /**
   * F85 (change 2026-10-25-f83-f85-ui-exits-shape): the check every write of an element with a
   * `change` hook of its visual asks first, on each of the four visuals (the XP arc's `Shape`, a
   * coin `Sprite`, a panel `NineSlice`, a label `Text`, fractional numbers in all), none moved.
   * Its first form, one `for…in` over any value, kept 96 B on the arc alone: a generic read of a
   * fractional number boxes it, 16 B each. Each visual now has a comparator that reads its fields
   * by name, one shape of value per read site, so the numbers are compared unboxed. 0 B.
   */
  lookMoved: 0,
  /**
   * F85: ui's part of a render that moves the XP arc's sweep, its element hooked by `change.Shape`:
   * the look check, the values handed to the play (one object of the reconciler, filled in place)
   * and the notes of the pass. A numbers-only change writes no other fields, so no patch is built;
   * the hook's own motion is not in the window. 0 B.
   */
  lookWrite: 0,
  /**
   * F-STYLE-OVER-MOTION: two panels with no `change` hook written again in one pass, one resized (whole `w`, `h`),
   * one faded by its style (`alpha` 1 or 0.5): the patch of the fields each render changed (`keptChangedPatch`, kept by
   * component name and by the set of changed fields) and the record of what ui wrote, in place. A `Shape` is compared
   * field by field unboxed; the one changed fractional field is read once and boxed: 16 B, measured. The record kept by
   * name alone (the review's case) rebuilt itself at every pass: 112 B; with one generic read per field: 40 B.
   */
  changedPatch: 16,
  /**
   * F99 (change 2026-10-27-f99-f98-layout-guide): the system `ui.anchor` over two anchors whose
   * targets stand: the tutorial's window on a world sprite, and a window on a seat of the strip
   * inside a container drawn at half its size. Each target's root pose is walked into the anchor's
   * kept pose, the parent's pose mapped, the rest compared; nothing is written. 0 B.
   */
  anchorStill: 0,
  /**
   * F99: the same pass while the sprite moves between two fractional places, one a frame: the
   * window, its rim and its button take the new rects in place (`previous` by value), and the
   * window's `Box` and `Transform` and the children's `Box` are written field by field on the
   * stored values, which are only marked changed: no `ecs.set` with a patch of doubles, which
   * boxes 16 B a field. No Yoga run: the size stands. 0 B.
   */
  anchorMoving: 0,
  /**
   * F99 review: the same follow of a moving view by an anchor whose loop sways it forever (an
   * additive `x` track). The follow holds `x` and `y` from the loop once, when it starts moving
   * (`world.projection.mute`), and writes them in place every frame; the hold is let go in the
   * frame the anchor stands. Was a `setRest` and a 0 ms rest track every frame. 0 B.
   */
  anchorMovingLoop: 0,
  /**
   * F249 (change 2026-12-01-f249-anchor-keeps-tween): `applyAnchored` of the image, the rectangle
   * and the nine-slice under an anchor on the world piece, each moved between 64 u and 80 u square
   * in turn: the commit, the moved write and the repose. Run alone: 1 896 B with the whole write
   * before the fix and 1 896 B with the rect fields alone after it; after the other windows of the
   * file in the same run, 2 568 B before and 1 720 B after. Before the fix, one child at a time: the
   * image 952 B, the nine-slice 936 B, the rectangle 152 B; `visualOf` builds a new `Sprite` and a
   * new `NineSlice` value at every write, while the `Shape` is kept (F244). Rebased on two sizes 1b (#276, the sprite's
   * `detail`), the whole file in one run: 2 584 B with the whole write, 2 024 B with the rect fields alone. The line keeps
   * 6 B over the measure.
   */
  movedWrite: 2030,
  /**
   * F-FOLLOW-QUIET-VISUAL (change 2026-12-13-follow-quiet-visual): `applyAnchored` of the window on the world piece
   * (a rectangle with a `change.Shape` hook) and the image inside it (a `change.Sprite` hook), each moved quietly
   * between 64 u and 80 u square in turn, as an anchor whose size follows its targets moves them. Both take the moved
   * write of `movedWrite`: the rect fields at once, no hook. Before the fix each call played both hooks and left two
   * rest tracks the window never steps: the heap ran out. After it: 2 232 B run alone, 2 360 B after the other windows
   * of the file, most of it the new `Sprite` value `visualOf` builds at every write (see `movedWrite`). The line keeps
   * 10 B over the measure.
   */
  movedQuietHooked: 2370,
  /**
   * F-FOLLOW-QUIET-ENTER (change 2026-12-14-follow-quiet-enter): one whole frame of 16 ms in which the world piece takes
   * the other of 64 u and 80 u square, and two windows on it follow quietly: the entering one, while a track of its
   * whole `Shape` (as its enter `toRest`) runs for longer than the measure, with a hand inside it swaying under an
   * additive loop, and one whose size pulses under an absolute loop. The first quiet move after the enter played lands
   * `w` and `h` and starts a 0 ms track of them, which takes them from the running track; later frames land them with no
   * track (no loop and no settle marks the element). Measured on the Mac: 4 599 B a frame run alone, 4 647 B after the
   * other windows of the file; 4 703 B alone with no take (the track wrote the old size back and the follow landed it
   * again every frame); 5 320 B alone with the mark set at every view handle (a take every frame). Most of it is the
   * frame's own reconcile, Yoga and `visualOf`. The line keeps 13 B over the measure in the file.
   */
  movedQuietEntering: 4660,
  /**
   * F98 (change 2026-10-27-f99-f98-layout-guide): the system `ui.guide` over the guide of a rest
   * node standing on a world sprite: the target's root pose walked into the guide's kept pose, the
   * window padded and the four rects of the veil written in place, the viewport read, nothing
   * written on the stored components, the lock window handed to `input` once. 0 B.
   */
  guideStill: 0,
  /**
   * F98: the same pass while the sprite moves between two fractional places, one a frame: the
   * window and the four rects take the new numbers in place, and the veil's `Transform` and `Shape`
   * fields are written on the stored values, which are only marked changed. The lock keeps the same
   * window object. 0 B.
   */
  guideMoving: 0,
  /**
   * F135 (change 2026-11-01-f135-bound-format): the remeasure of a text with a built-in bind, which a
   * rolling counter asks at every change of its shown string. A format of a game costs it one more
   * compare: it reads no `Text.style` and asks no format, and nothing is built. 0 B.
   */
  remeasureBound: 0,
  /**
   * F182 (change 2026-11-14-f182-text-when): `ui.reconcile` and `ui.solve` of an idle frame over the
   * ten roots and ten texts whose style names its key in `when`, the viewport standing. Nothing is
   * resolved, written, measured or solved again. 0 B.
   */
  textWhenIdle: 0,
  /**
   * F182: the remeasure of one such text before the entity carries a style of its own: the key is
   * one property read of the resolved style, and nothing is built. 0 B.
   */
  textWhenRemeasure: 0,
  /**
   * F205 (change 2026-11-16-f205-overlay-fade): the level of a fading overlay caught up in its mount frame, once per
   * overlay mount, never per frame: 64 B, the level patch and the options of the rest of the track. The track
   * that mount starts allocates its own record in anim too; nothing of this runs again in later frames.
   */
  fadeMount: 64,
  /**
   * hp-2ab (change 2026-11-27-hp-2ab-style-layout): an element's node taken from the spare and put back, over the
   * same placement, removal and map writes on a node that stays (`node-spare.fixture.ts`). The spare's own work keeps
   * nothing: each of its steps added to the control left it unchanged. The line is the drift of V8's map tables
   * between two windows of the same control: 910 B and 966 B on the Mac.
   */
  spareOverPlacement: 64,
  /**
   * hp-2ab: what one element's node cost before the spare, over the control: Yoga's node wrapper and its 48-slot kept
   * record, made and freed. Measured 1 263 B on the Mac; the line holds the floor the spare must save.
   */
  spareSaves: 1000,
  /**
   * F-ERROR-CAUSE: fifty rows placed again through `placeChildren`, each insert checked against `parents` and called
   * inside a `try`, over the same Yoga calls and map writes with neither (`place-check.fixture.ts`). Measured 0 B on
   * the Mac (Node, warm): 15 914 B a re-placement both ways, all of it Yoga's own wrappers. The line is the drift of
   * two windows, as `spareOverPlacement`.
   */
  placeCheckOverControl: 64,
  /**
   * hp-2ab: `resolve` of a defined row style (`resolve.fixture.ts`): 96 B, the resolved object and nothing else. Was
   * 1 401 B before the change (a rest copy of the style, an entries array per variant, a copy of every padding). The
   * line keeps 32 B for the drift of two windows.
   */
  resolveDefined: 128,
  /**
   * hp-2ab: `resolve` of the same style written inline, its build taken out: 424 B, the resolved object, a frozen copy
   * of the game's padding, and what the fixture's mix of style shapes costs the merge. Was 889 B. The line keeps 32 B
   * for the drift of two windows.
   */
  resolveInline: 456
} as const;
