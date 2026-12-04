/**
 * @file world/projection — type definitions: layers, projection specs, views, motion hooks,
 * the tween driver seam and the module API.
 */
import type { Hint } from "../../flow/types";
import type { Json, Root, Snapshot } from "../../model/types";
import type {
  AnyComponent,
  AnyComponentValue,
  ComponentHandle,
  ComponentType,
  EcsApi,
  Entity,
  Owner,
  TagType
} from "../ecs/types";
import type { WorldCtx } from "../types";

/**
 * How a layer orders the entities drawn in it.
 *
 * @example
 * ```ts
 * const sort: LayerSort = "y";
 * ```
 */
export type LayerSort = "none" | "y" | "order";

/**
 * One named layer of a scene. The order of the list is draw order. `above: "overlays"` marks the HUD layer of the
 * scene: drawn above every overlay, never kept in a picture.
 *
 * @example
 * ```ts
 * const layer: LayerSpec = { name: "items", sort: "y" };
 * const hud: LayerSpec = { name: "hud", sort: "none", above: "overlays" };
 * ```
 */
export type LayerSpec = { name: string; sort: LayerSort; above?: "overlays" };

/**
 * Easing of a tween: one of the named curves the driver knows, or a function that gets the
 * normalised time and returns the eased fraction.
 *
 * @example
 * ```ts
 * const ease: Ease = "outBack";
 * ```
 */
export type Ease =
  | "linear"
  | "in"
  | "out"
  | "inOut"
  | "inCubic"
  | "outCubic"
  | "inOutCubic"
  | "inBack"
  | "outBack"
  | ((t: number) => number);

/**
 * What every motion returns: it can be finished, cancelled and asked whether it still runs.
 * V3 `anim` hands out the same shape.
 *
 * @example
 * ```ts
 * const handle: MotionHandle = view.toRest(Transform);
 * handle.active(); // true until the last frame wrote the exact target
 * ```
 */
export type MotionHandle = { finish(): void; cancel(): void; active(): boolean };

/**
 * What a motion hook returns. `void` means the hook wrote the component directly.
 *
 * @example
 * ```ts
 * const motion: Motion = undefined; // the hook called view.set and is already done
 * ```
 */
// biome-ignore lint/suspicious/noConfusingVoidType: a hook may return nothing; `void` names that honestly
export type Motion = MotionHandle | void;

/**
 * Why a motion hook plays: `"mount"` when the view or element comes or goes with its screen (a scene mount or
 * unmount, a load, a restore, a paused or fast world), `"change"` when a commit changed a live screen (a new key,
 * a key that left, a new element in a live tree, a popup). `"discard"` when an aborted scene build dropped the view
 * before it was ever drawn (`projection.discard()`): it plays no exit, so a game's hook never sees it; the removal
 * hook of `ui` reads it through `causeOf` and drops the root at once.
 *
 * @example
 * ```ts
 * const cause: MotionCause = "change";
 * ```
 */
export type MotionCause = "mount" | "change" | "discard";

/**
 * What reduced motion does to one track: `"cut"` (the default) lands it on its target at the next frame step, or holds
 * a loop on its first key; `"keep"` plays it as written. The engine never guesses which tracks are fades: the author
 * marks them.
 *
 * @example
 * ```ts
 * const fade: ReducedMotion = "keep";
 * ```
 */
export type ReducedMotion = "cut" | "keep";

/**
 * Only the numeric fields of a component value: what a tween can interpolate. An optional number counts too, and its
 * entry is a plain required `number`, so a tween names it with a number and never with `undefined`.
 *
 * @example
 * ```ts
 * type Numbers = NumericFields<{ x: number; texture: string }>; // { x: number }
 * type Stretch = NumericFields<{ x: number; scaleX?: number }>; // { x: number; scaleX: number }
 * ```
 */
export type NumericFields<Value extends object> = {
  [Key in keyof Value as Exclude<Value[Key], undefined> extends number ? Key : never]-?: Exclude<
    Value[Key],
    undefined
  >;
};

/**
 * One keyframe segment of a track: the fraction of the track's `ms` it ends at (`0..1`), the
 * curve it eases with (the track's `ease` when left out) and the numeric fields it reaches. A
 * field it does not name holds where the segment before left it.
 *
 * @example
 * ```ts
 * // The swing of a popup board: past the rest pose at 42 % of the track, then home.
 * const segments: TrackSegment[] = [
 *   { at: 0.42, ease: "out", to: { y: 974, rotation: 0.087 } },
 *   { at: 1, ease: "inOut", to: { y: 960, rotation: 0 } }
 * ];
 * ```
 */
export type TrackSegment = { at: number; ease?: Ease; to: Record<string, number> };

/**
 * Options of `ViewHandle.tween`. An additive tween adds its delta over the value the absolute
 * writer of the field holds, instead of owning the field. `segments` turns the tween into a
 * keyframe walk: the segments run one after another over `ms` on one clock, and `to` is where the
 * last one ends. `repeat` runs the walk again from its first segment when it ends: a number
 * counts the extra runs, `"forever"` never ends. `reduced: "keep"` plays the track as written under
 * reduced motion. `label` names the track for inspection. The world passes it to the driver
 * unchanged; without a driver the target is written once.
 *
 * @example
 * ```ts
 * const options: TweenOptions = { ms: 350, ease: "out", delayMs: 40 };
 * const named: TweenOptions = { ms: 350, label: "hud.card.enter" };
 * const fade: TweenOptions = { ms: 250, reduced: "keep" }; // still fades under reduced motion
 * const walk: TweenOptions = { ms: 1000, segments: [{ at: 0.42, to: { y: 974 } }, { at: 1, to: { y: 960 } }] };
 * const sway: TweenOptions = { ms: 2400, additive: true, repeat: "forever", segments: [{ at: 0.5, to: { rotation: 0.05 } }, { at: 1, to: { rotation: 0 } }] };
 * const spark: TweenOptions = { ms: 620, additive: true, repeat: "forever", every: 3500, delayMs: 200, segments: [{ at: 0.5, to: { y: -40 } }, { at: 1, to: { y: 0 } }] }; // a wave at 200, 3700, 7200, …; the walk ends where it starts
 * ```
 */
export type TweenOptions = {
  ms: number;
  ease?: Ease;
  delayMs?: number;
  additive?: boolean;
  segments?: readonly TrackSegment[];
  repeat?: number | "forever";
  /**
   * With `repeat: "forever"`, the time from the start of one run to the start of the next, in ms of game time; runs
   * start on a grid shared by every track (`k × every + delayMs`), and between runs the track rests: it writes
   * nothing and `anim.active()` does not count it. At least `ms`. `delayMs` is a finite number, taken modulo `every`.
   * Let the walk end where it starts (an additive one at offset 0): between two runs the track rests on its last
   * pose, so a walk that ends elsewhere leaves the view off its pose and jumps at the next wave.
   */
  every?: number;
  reduced?: ReducedMotion;
  /** A name for the track, shown by inspection (`motionIdsOf`, `game.explain`). `defineMotion` sets it from its `id`. */
  label?: string;
};

/**
 * Options of `ViewHandle.toRest`. Defaults: the plugin's `settleMs` and ease `"out"`. `delayMs`
 * lets a hook wait, for example for a flight to land, before the view comes home. `reduced: "keep"`
 * lets the way home run its length under reduced motion. `label` names the track for inspection.
 *
 * @example
 * ```ts
 * const options: RestOptions = { ms: 200, delayMs: 120 };
 * const fadeIn: RestOptions = { ms: 200, reduced: "keep" };
 * const named: RestOptions = { ms: 200, label: "hud.card.exit" };
 * ```
 */
export type RestOptions = {
  ms?: number;
  ease?: Ease;
  delayMs?: number;
  reduced?: ReducedMotion;
  /** A name for the track, shown by inspection (`motionIdsOf`, `game.explain`). `defineMotion` sets it from its `id`. */
  label?: string;
};

/**
 * What the driver is told about one track: how long it runs, how it eases, how long it waits,
 * whether it adds to the field or owns it, and the keyframe segments it walks. A track with
 * segments walks them over `ms` on one clock and claims every field a segment names; its target
 * `to` is the last segment's target. A track with `repeat` starts its walk again when it ends
 * (a number counts the extra runs, `"forever"` never ends); the instant driver ignores it and
 * writes the end pose once. `reduced: "keep"` tells the driver the author kept the track under
 * reduced motion; the instant driver ignores that too. `label` names the track for inspection:
 * the world keeps it with the track and `motionIdsOf` answers it while the track runs.
 *
 * @example
 * ```ts
 * const options: TrackOptions = { ms: 250, ease: "outBack", delayMs: 0, additive: false };
 * const kept: TrackOptions = { ms: 250, ease: "out", reduced: "keep" };
 * const walk: TrackOptions = { ms: 1000, segments: [{ at: 0.42, to: { y: 974 } }, { at: 1, to: { y: 960 } }] };
 * const twice: TrackOptions = { ms: 400, ease: "inOut", delayMs: 0, additive: true, repeat: 1 };
 * const named: TrackOptions = { ms: 250, label: "hud.card.enter" };
 * const breath: TrackOptions = { ms: 1000, additive: true, repeat: "forever", every: 3500 }; // runs at 0, 3500, 7000, …
 * ```
 */
export type TrackOptions = {
  ms: number;
  ease?: Ease;
  delayMs?: number;
  additive?: boolean;
  segments?: readonly TrackSegment[];
  repeat?: number | "forever";
  /**
   * With `repeat: "forever"`, the time from the start of one run to the start of the next, in ms of game time; runs
   * start on a grid shared by every track (`k × every + delayMs`), and between runs the track rests: it writes
   * nothing and `anim.active()` does not count it. The instant driver ignores it, like `repeat`. Let the walk end
   * where it starts (an additive one at offset 0): between two runs the track rests on its last pose, so a walk
   * that ends elsewhere leaves the view off its pose and jumps at the next wave.
   */
  every?: number;
  reduced?: ReducedMotion;
  /** A name for the track, shown by inspection (`motionIdsOf`, `game.explain`). `defineMotion` sets it from its `id`. */
  label?: string;
};

/**
 * The tween engine behind `ViewHandle.tween`, `toRest` and `all`. `anim` installs one with
 * `setDriver`; without it the world writes every target at once.
 *
 * A track reads its start values when its delay ends, writes the exact target on its last frame
 * and goes through `ecs.set`, so `changed()` sees it. Muted fields are never written, also not on
 * `finish()`.
 *
 * A driver with additive tracks keeps the value under them: an additive track adds an offset to
 * it, and an absolute track of 0 ms to a field moves it. Such a driver reports the offsets with
 * `offsetsOf`, so the world can compare the value under a loop with the rest pose.
 *
 * @example
 * ```ts
 * // `anim` hands the world its own tween core in `onStart`.
 * const driver: TweenDriver = {
 *   track: startTrack,
 *   cancelAll: cancelTracksOf,
 *   // A card sways 0.04 rad to one side right now: { rotation: 0.04 }
 *   offsetsOf: addedOffsets
 * };
 * const off = ctx.require(worldPlugin).projection.setDriver(driver);
 *
 * off(); // `anim` stopped: the world writes instantly again
 * ```
 */
export type TweenDriver = {
  /**
   * Starts one track on one component of one entity.
   *
   * Ownership: the world may write `to` and `options` again for its next start once the track ended, so a driver reads
   * them during this call and copies what it keeps. `muted` may be read only while its track runs.
   *
   * @param entity - The entity to animate.
   * @param component - The component to animate.
   * @param to - The numeric target fields.
   * @param options - Duration, easing, delay and the additive flag.
   * @param muted - The fields another writer owns, read at every write.
   * @returns The motion handle of the track.
   */
  track(
    entity: Entity,
    component: AnyComponent,
    to: Record<string, number>,
    options: TrackOptions,
    muted: () => ReadonlySet<string>
  ): MotionHandle;

  /**
   * Ends every track of one entity. Called when a view despawns and on every flush.
   *
   * @param entity - The entity whose tracks end.
   */
  cancelAll(entity: Entity): void;

  /**
   * What the running additive tracks add to each field of one component of one entity right now:
   * the offset of a loop. The world takes it off the stored value before it compares a view with
   * its rest pose, so a view that only sways is home. Optional: a driver without additive tracks
   * leaves it out, and the world reads that as no offset.
   *
   * @param entity - The entity to ask about.
   * @param component - The component to ask about.
   * @returns Field name to the sum of the offsets on it. A field no additive track adds to is
   *   left out.
   */
  offsetsOf?(entity: Entity, component: AnyComponent): Readonly<Record<string, number>>;
};

/**
 * One node of an element description, as `ui` builds it. The world never imports `ui`: it knows
 * the shape structurally, carries it in `Tree` and hands it back unchanged.
 *
 * @example
 * ```ts
 * const node: DescriptionNode = { type: "box", props: { gap: 8 }, children: [] };
 * ```
 */
export type DescriptionNode = {
  type: string;
  key?: string;
  props: object;
  children: readonly unknown[];
};

/**
 * What one `view(item)` call returns: the components of the item, or one description node that
 * the world wraps as `Tree`.
 *
 * @example
 * ```ts
 * const components: ViewOutput = [Level({ level: 2 })];
 * ```
 */
export type ViewOutput = readonly AnyComponentValue[] | DescriptionNode;

/**
 * What a motion hook is handed: the one view it animates. A view never holds a reference to
 * another view — `peer` answers with the other key's item, never with its entity.
 *
 * @example
 * ```ts
 * const enter = (view: ViewHandle<Item>, item: Item): Motion => {
 *   view.set(Transform, { scale: 0 });
 *   return view.toRest(Transform, { ms: 250 });
 * };
 * ```
 */
export type ViewHandle<Item> = {
  readonly entity: Entity;
  readonly key: string;
  get<Value extends object>(component: ComponentType<Value>): Readonly<Value> | undefined;
  rest<Value extends object>(component: ComponentType<Value>): Readonly<Value> | undefined;
  set<Value extends object>(component: ComponentType<Value>, patch: Partial<Value>): void;
  tween<Value extends object>(
    component: ComponentType<Value>,
    to: Partial<NumericFields<Value>>,
    options: TweenOptions
  ): MotionHandle;
  toRest<Value extends object>(
    component: ComponentType<Value>,
    options?: RestOptions
  ): MotionHandle;
  all(handles: readonly Motion[]): MotionHandle;
  peer(key: string): Item | undefined;
};

/**
 * One `motion.change` hook, keyed by component name. `previous` and `next` are both passed, so a
 * rollback that lowers a level can pick another motion than a level-up.
 *
 * @example
 * ```ts
 * const slide: ChangeHook<Item> = view => view.toRest(Transform, { ms: 350 });
 * ```
 */
export type ChangeHook<Item> = (
  view: ViewHandle<Item>,
  previous: Item,
  next: Item,
  hint?: Hint
) => Motion;

/**
 * The `change` table of a projection: one hook per component name.
 *
 * @example
 * ```ts
 * const change: ChangeHooks<Item> = { Transform: view => view.toRest(Transform) };
 * ```
 */
export type ChangeHooks<Item> = { readonly [component: string]: ChangeHook<Item> };

/**
 * The motion hooks of a projection. Every one is optional; without a hook the component diff is
 * written directly. `loop` starts what moves a view for its whole life (an additive sway, a spin):
 * it is played wherever `enter` plays, next to it, and its motion is kept apart from the view's
 * other motions, so a change never cancels it; it ends when the view dies. A view that entered
 * directly (a mount, a load, a restore, a paused or fast world) plays no `enter`, and a direct
 * reconcile ends every track of a view: the loop is then started by the first frame in which the
 * world is live and a tween driver is installed, once.
 *
 * `enter` and `exit` get the cause as their fourth argument; a world projection plays them only for
 * `"change"`; `ui` plays them for both.
 *
 * @example
 * ```ts
 * const motion: ProjectionMotion<Item> = {
 *   change: { Transform: view => view.toRest(Transform, { ms: 350 }) }
 * };
 * // A card that stands at rest when its screen mounts and grows in when a commit adds it.
 * const growing: ProjectionMotion<Item> = {
 *   enter: (view, _item, _hint, cause) => (cause === "mount" ? undefined : view.toRest(Transform, { ms: 200 }))
 * };
 * // An order card that sways forever once it entered.
 * const swaying: ProjectionMotion<Item> = {
 *   loop: view =>
 *     view.tween(Transform, { rotation: 0.05 }, { ms: 1200, additive: true, repeat: "forever" })
 * };
 * ```
 */
export type ProjectionMotion<Item> = {
  /** The id `defineMotion` was given; `anim` also labels the tracks of the motion with it. */
  readonly id?: string;
  enter?(view: ViewHandle<Item>, item: Item, hint?: Hint, cause?: MotionCause): Motion;
  loop?(view: ViewHandle<Item>): Motion;
  exit?(view: ViewHandle<Item>, item: Item, hint?: Hint, cause?: MotionCause): Motion;
  readonly change?: ChangeHooks<Item>;
  settle?(view: ViewHandle<Item>, components: readonly string[]): Motion;
};

/**
 * The motion hooks with the item type erased, as the world stores them.
 *
 * @example
 * ```ts
 * const stored: AnyProjectionMotion = { change: {} };
 * ```
 */
export type AnyProjectionMotion = {
  enter?(view: ViewHandle<unknown>, item: unknown, hint?: Hint, cause?: MotionCause): Motion;
  loop?(view: ViewHandle<unknown>): Motion;
  exit?(view: ViewHandle<unknown>, item: unknown, hint?: Hint, cause?: MotionCause): Motion;
  readonly change?: ChangeHooks<never>;
  settle?(view: ViewHandle<unknown>, components: readonly string[]): Motion;
};

/**
 * One pair of `ProjectionSpec.initialOnly`: a component and the fields of it that `view` gives a
 * view once, when it is born. The field names are checked against the component's own value. A
 * third element, `when`, covers only the views whose item answers true at their birth; `Item` is
 * the item `from` gives, so `when` reads its fields checked. The answer is fixed for the life of
 * the view. Without `when` the pair covers every view.
 *
 * @example
 * ```ts
 * // The arc of every ring is the system's.
 * const arc: InitialOnlyPair<ShapeValue> = [Shape, ["sweep"]];
 * // Only the hand of the stopwatch turns with the clock; its bolt keeps the rotation `view` gives.
 * type Part = { id: string; role: "bolt" | "restHand" };
 * const hand: InitialOnlyPair<TransformValue, Part> = [Transform, ["rotation"], part => part.role === "restHand"];
 * hand[2]?.({ id: "hand", role: "restHand" }); // true
 * hand[2]?.({ id: "bolt", role: "bolt" }); // false
 * ```
 */
export type InitialOnlyPair<Value extends object, Item = unknown> =
  | readonly [ComponentHandle<Value>, readonly (keyof Value & string)[]]
  | readonly [
      ComponentHandle<Value>,
      readonly (keyof Value & string)[],
      (item: NoInfer<Item>) => boolean
    ];

/**
 * The `initialOnly` list of a projection: one pair for each value type of `Values`, each pair
 * checked against its own component, and each `when` typed with the item `Item` of `from`.
 * `projection()` infers `Values` from the list and `Item` from `from`, so `[[Shape, ["swep"]]]`
 * and a `when` that reads a field the item lacks are type errors.
 *
 * @example
 * ```ts
 * type Part = { id: string; role: "bolt" | "restHand" };
 * const fields: InitialOnly<[ShapeValue, TransformValue], Part> = [
 *   [Shape, ["sweep", "alpha"]],
 *   [Transform, ["rotation"], part => part.role === "restHand"]
 * ];
 * ```
 */
export type InitialOnly<Values extends readonly object[], Item = unknown> = {
  readonly [Index in keyof Values]: InitialOnlyPair<Values[Index], Item>;
};

/**
 * The `when` of an `initialOnly` pair with the item type erased, as the world stores it. A method
 * signature, so a `when` typed for a game's item still reaches the erased spec.
 */
type AnyWhen = { bivariant(item: unknown): boolean }["bivariant"];

/**
 * One `initialOnly` pair of an erased spec: the component, its field names no longer tied to it,
 * and the `when` if any.
 */
export type AnyInitialOnlyPair = readonly [ComponentHandle<object>, readonly string[], AnyWhen?];

/**
 * A scene switch, as a plugin hands it to a projection with `projection.feed`: the scene left, the scene entered, and
 * the share of the switch's bundles loaded, 0 to 1. The projection's `from` reads it as its third argument. `scenes`
 * feeds its leave loader one: `{ from: current, to: current, progress: 0 }` while the scene stands, then the switch.
 *
 * @example
 * ```ts
 * // 300 ms into the ward → board switch, half of the board's bundles are loaded.
 * const sw: SceneSwitch = { from: "ward", to: "board", progress: 0.5 };
 * ```
 */
export type SceneSwitch = {
  readonly from: string;
  readonly to: string;
  readonly progress: number;
};

/**
 * One projection: keyed items of the model turned into entities. `Item` is inferred from the
 * return of `from`; `layer` and `lift` keep their literal types so a scene can check them.
 * `Values` are the value types of the `initialOnly` pairs, inferred by `projection()`; an
 * annotation that leaves it out accepts any field name.
 *
 * @example
 * ```ts
 * const spec: ProjectionSpec<Item, "items", "lifted", Player, Session> = {
 *   name: "board.items",
 *   layer: "items",
 *   lift: "lifted",
 *   from: player => player.board.items,
 *   key: item => item.id,
 *   view: item => [Item({ level: item.level })]
 * };
 * ```
 */
export type ProjectionSpec<
  Item,
  LayerName extends string,
  LiftName extends string,
  Player,
  Session,
  Values extends readonly object[] = readonly Record<string, unknown>[]
> = {
  readonly name: string;
  readonly layer: LayerName;
  readonly lift?: LiftName;
  /**
   * The items of the projection, read from the committed state: a list, keyed by `key`, or one plain object, a screen
   * drawn under the name of the projection; `undefined` or `null` shows nothing. The third argument is the switch
   * another plugin last handed this projection with `projection.feed`, `undefined` for a projection never fed: the
   * leave loader of a scene reads where the switch goes and how far it loaded. A `from` with two parameters reads the
   * state alone, as before.
   *
   * @param player - The `player` root of the committed state.
   * @param session - The `session` root of the committed state.
   * @param sw - The switch last fed, or `undefined`.
   * @returns The items, or the one item of a screen.
   * @example
   * ```ts
   * // The leave loader of a game: where the switch goes and its progress.
   * export const loading = projection({
   *   name: "screens.loading",
   *   layer: "veil",
   *   from: (_player: Player, _session: Session, sw: SceneSwitch | undefined) => ({
   *     to: sw?.to ?? "",
   *     progress: sw?.progress ?? 0
   *   }),
   *   view: loader => loaderView(loader)
   * });
   * // `scenes` fed it { from: "ward", to: "board", progress: 0.5 }: the item is { to: "board", progress: 0.5 }.
   * ```
   */
  from(player: Player, session: Session, sw: SceneSwitch | undefined): readonly Item[] | Item;
  /** Omitted when `from` returns one plain object: the key is then the name of the projection. */
  key?(item: Item): string;
  view(item: Item): ViewOutput;
  readonly motion?: ProjectionMotion<Item>;
  /**
   * Fields another writer owns once a view is born. `view` gives them their first value when the
   * view spawns; from then on nothing of the projection writes or compares them: not a changed
   * item, not a motion or its finish, not the check at the end of a motion (no
   * `world:view-corrected`), not a rollback, `settle(entity)`, a restore or a load. These are the
   * rules of `mute()`, for every view of the projection and for its whole life. A `mute()` on the
   * view adds to them, and its release keeps them. Left out, the projection writes every field.
   *
   * A third element, `when(item)`, covers only some views: it is asked once, at the birth of a
   * view (for a view a warm window builds, on the warm item), and the answer holds for the life of
   * the view. A `when` that throws is a failed birth, `world:projection-failed`, as a `view` that
   * throws. A dev build warns `world:initial-only-changed` once per view when a later item would
   * answer otherwise; nothing changes in the view. `replace` asks the new spec's `when` on the item
   * each live view shows.
   *
   * @example
   * ```ts
   * // The timer ring of a chest: born full, then the system `board.rings` draws its arc from `Now`.
   * export const marks = projection({
   *   name: "board.marks",
   *   layer: "marks",
   *   from: (player: Player) => player.board.timers,
   *   key: timer => timer.id,
   *   view: timer => [Shape({ kind: "arc", w: 28, h: 28, strokeWidth: 2.2, sweep: 1 })],
   *   motion: {
   *     enter: view => {
   *       view.set(Shape, { alpha: 0 });
   *       return view.toRest(Shape, { ms: 200 });
   *     }
   *   },
   *   initialOnly: [[Shape, ["sweep"]]]
   * });
   * // The fade ends with the 0.42 the system wrote: no full ring, no `world:view-corrected`.
   * ```
   * @example
   * ```ts
   * // The stopwatch: its bolt tweens home with the enter motion, its hand turns with `Now`.
   * export const stopwatch = projection({
   *   name: "board.stopwatch",
   *   layer: "marks",
   *   from: (player: Player) => player.board.stopwatch.parts,
   *   key: part => part.id,
   *   view: part => [Transform({ x: part.x, y: part.y, rotation: part.rotation })],
   *   motion: { enter: view => view.toRest(Transform, { ms: 300 }) },
   *   initialOnly: [[Transform, ["rotation"], part => part.role === "restHand"]]
   * });
   * // The hand keeps the angle `board.hand` writes through the enter, a lift and the way home;
   * // the bolt still ends at its rest rotation.
   * ```
   */
  readonly initialOnly?: InitialOnly<Values, Item>;
  /**
   * The item a closed window of this projection is kept built for, so it opens in the frame after the tap. While
   * `from` does not show its key (`key(item)`, or the name of the projection without `key`), or shows it with another
   * content, the engine builds its view aside in the idle time of frames, one step a frame, and holds it hidden: never
   * drawn, never hit, `entityOf` does not answer for it. After a commit it reads `warm` again: the same content
   * changes nothing, the same key writes the difference into the held view, another key builds it again. When `from`
   * shows that key the held view is shown at once: the same entity, only what differs from the warm item is written
   * (no `change` hook), and the `enter` and `loop` hooks play as for a new view. A close plays the exit as before; the
   * view is then built again in idle frames. Only on a drawing renderer and a live world (a pause or a fast walk drops
   * the view in work, to be built again after it), and not in the frames of a motion that owns its fields (a loop and
   * a motion that repeats forever do not count); a `warm` or a `view` that throws is logged as
   * `world:projection-failed` and nothing is held until the next commit. The cost is the memory of the held view.
   *
   * A gated window (F202) keeps one key from its dim into its open: `from` shows the dim item first, then the open
   * one. A `warm` that answers the open item while the dim shows has it built under the dim, also through the press
   * motion of the tapped button; the commit of the open item swaps the views in one frame (the dim view leaves with
   * the cause `"discard"` and no exit, the held one is shown as above), and a `ready` of the open waits for the build.
   * A commit of the dim's content as a new object swaps nothing. Left out, nothing is warmed.
   *
   * @param player - The `player` root of the committed state.
   * @param session - The `session` root of the committed state.
   * @returns One item of the type `from` gives; `undefined` holds nothing.
   * @example
   * ```ts
   * // The settings sheet of a game: its main page is built while the board shows.
   * export const settingsSheet = projection({
   *   name: "settings.sheet",
   *   layer: "ui",
   *   from: (player: Player, session: Session) =>
   *     session.sheet?.kind === "settings" ? [settingsModel(player, session, tables)] : [],
   *   key: sheet => sheet.id,
   *   view: sheet => settingsView(sheet),
   *   warm: (player, session) => settingsModel(player, { ...session, sheet: { kind: "settings", page: "main" } }, tables)
   * });
   * // The tap commits session.sheet = { kind: "settings", page: "main" }: the next frame shows the held sheet,
   * // nothing is built and its Tree is not written again.
   * ```
   */
  warm?(player: Player, session: Session): NoInfer<Item>;
};

/**
 * A projection spec with its item and layer types erased, as the world stores it.
 *
 * @example
 * ```ts
 * const stored: AnyProjectionSpec = {
 *   name: "board.items",
 *   layer: "items",
 *   from: () => [],
 *   key: () => "",
 *   view: () => []
 * };
 * ```
 */
export type AnyProjectionSpec = {
  readonly name: string;
  readonly layer: string;
  readonly lift?: string;
  /** The items of `ProjectionSpec.from`, their type erased; the third argument is the switch last fed. */
  from(player: Json, session: Json, sw: SceneSwitch | undefined): unknown;
  key?(item: unknown): string;
  view(item: unknown): ViewOutput;
  readonly motion?: AnyProjectionMotion;
  /** The `initialOnly` pairs, their field names no longer tied to the component, each with its `when` if any. */
  readonly initialOnly?: readonly AnyInitialOnlyPair[];
  /** The item a closed window is kept built for, its type erased as `from`'s. */
  warm?(player: Json, session: Json): unknown;
};

/**
 * Why a reconcile runs. Merged over the frame; the cause table decides play or direct. A
 * `"restore"` and a `"load"` replace the state, so their reconcile also brings every live view to
 * its rest pose, whether its item changed or not, and every element to the rest pose its owner
 * recorded with `setRest`. A `"rollback"` commits the state of the last rest point: a live view
 * whose item did not change and that stands off its rest pose is settled, as `settle(entity)`
 * does. An element another plugin owns is not.
 *
 * @example
 * ```ts
 * const cause: Cause = "edge";
 * ```
 */
export type Cause = "edge" | "rollback" | "restore" | "load" | "mount" | "rerun";

/**
 * One live or exiting view: the entity of one key of one projection, its rest pose and the
 * motions that still run on it.
 */
export type View = {
  entity: Entity;
  projection: string;
  key: string;
  /** `{ projection, key }`, made once with the view: what `keyOf` answers, every call the same object. */
  readonly address: ProjectionKey;
  item: unknown;
  /** The last output of `view(item)`, by component name: what the picture equals at rest. */
  rest: Map<string, AnyComponentValue>;
  handles: MotionHandle[];
  lifted: boolean;
  /** `lift(false)` is waiting for the last motion to end. */
  dropWhenStill: boolean;
  /**
   * The `loop` hook of the view is still to be started. Set when the view enters in a direct
   * reconcile, which plays no hook, and whenever a flush ends its tracks, the loop among them.
   * The sweep starts the loop and clears the flag, only while the world is live and a tween
   * driver is installed. It is the only trigger, so a loop starts once.
   */
  loopOwed: boolean;
  exiting: boolean;
  /** How the view came, then how it leaves. */
  cause: MotionCause;
  /**
   * The `initialOnly` seed the view was born with, the table of its answers: what the release of a
   * `mute()` keeps. `undefined` for a view no pair covers. A `replace` moves it to the new spec's.
   */
  seed: MuteTable | undefined;
  /** The answers of the `when`s at the birth (or the last `replace`): bit i for the i-th pair with a `when`. */
  mask: number;
  /** A dev build warned `world:initial-only-changed` for this view: it warns once. */
  maskWarned: boolean;
};

/**
 * One mounted projection: its owner, the live views by key, the despawn queue, the items of the
 * last reconcile, its place in the list of its scene and the layer list of that scene.
 *
 * @example
 * ```ts
 * const mounted: Mounted = {
 *   owner: { kind: "projection", name: "board.items" },
 *   live: new Map(),
 *   queue: [],
 *   items: new Map(),
 *   order: -1,
 *   layers: Object.freeze([{ name: "items", sort: "y" }])
 * };
 * ```
 */
export type Mounted = {
  owner: Owner;
  live: Map<string, View>;
  queue: View[];
  items: Map<string, unknown>;
  /**
   * The `Order` a screen root of this projection draws at in its layer: its place in the list `mount` was given,
   * minus the length of that list (the roots of one scene take −n … −1, in list order).
   */
  order: number;
  /**
   * The layer list (`setLayers`) of the scene the projection was mounted into or kept by last, compared by
   * identity: a `mount` under the same list is a second mount of one scene, a `mount` under a new one keeps it.
   */
  layers: ReadonlyArray<LayerSpec>;
  /**
   * The state of its last reconcile: a play reconcile against the same `player` and `session` trees changes nothing
   * and is passed over (the frame after a scene mounted it direct). Absent before the first reconcile.
   */
  seen?: Snapshot;
};

/**
 * One track the projection started on the driver. The world keeps the component name and the
 * handle, so it knows which components are driven without knowing how the driver runs them.
 */
export type Track = {
  entity: Entity;
  component: string;
  handle: MotionHandle;
  /**
   * Whether the track adds to its fields instead of owning them, as the loop of a view does. An
   * additive track drives no component: a settle may bring the component home under it.
   */
  additive: boolean;
  /**
   * Whether the track repeats forever (`repeat: "forever"`): it never ends, so the warm step does not wait for it to
   * end, as for a loop.
   */
  forever: boolean;
  /** The name `TrackOptions.label` gave the track, for inspection (`motionIdsOf`); `undefined` for an unlabelled one. */
  label: string | undefined;
};

/**
 * The rest pose of one entity, by component name: the last output of `view(item)` for a view, or
 * what `setRest` recorded for an element another plugin owns.
 */
export type RestPose = Map<string, AnyComponentValue>;

/**
 * Where a keyed element lives: a plugin above registered it with `registerKey`, so `entityOf`
 * and `keyOf` answer for it next to the views.
 *
 * @example
 * ```ts
 * const key: ProjectionKey = { projection: "hud", key: "coins" };
 * ```
 */
export type ProjectionKey = { projection: string; key: string };

/**
 * What an `<anchor>` sits on and `app.ui.rectOf` measures: a view or a ui element by its
 * projection and key. A ui element is keyed under the projection of its root.
 *
 * @example
 * ```ts
 * // The first seat of the board's order strip, the tutorial's window sits on it.
 * const seat: AnchorTarget = { projection: "board.strip", key: "seat0" };
 * ```
 */
export type AnchorTarget = { projection: string; key: string };

/**
 * What the next reconcile has to do: why it runs, which roots changed and whether `view` is
 * forced for every item.
 *
 * @example
 * ```ts
 * const dirty: Dirty = { causes: ["edge"], roots: new Set(["player"]), force: false };
 * ```
 */
export type Dirty = { causes: Cause[]; roots: Set<Root>; force: boolean };

/**
 * Component name to the fields another writer owns, of one entity. A frozen table, and a frozen
 * set in one, is the `initialOnly` seed every view of one projection shares: nothing writes into
 * it, and `mute()` copies it before it adds a field.
 */
export type MuteTable = ReadonlyMap<string, ReadonlySet<string>>;

/**
 * The `initialOnly` of one spec, checked: its pairs, where the pairs with a `when` are, and the
 * frozen seed of every answer mask a view was born with so far. Views with the same answers share
 * one seed. A mask that covers no pair has `undefined`: no seed.
 */
export type SeedBook = {
  /** The spec's `initialOnly` pairs, checked at `register` or `replace`: every one has a field, every `when` is a function. */
  readonly pairs: readonly AnyInitialOnlyPair[];
  /** The indices in `pairs` of the pairs with a `when`, in order: the i-th is bit i of a mask. */
  readonly asks: readonly number[];
  /** Answer mask to its frozen seed, filled the first time a view is born with that mask; `undefined` covers no pair. */
  readonly seeds: Map<number, MuteTable | undefined>;
};

/**
 * A mute's fields joined with a type's owned fields, and the owned set they were joined with.
 */
export type JoinedFields = {
  readonly owned: ReadonlySet<string>;
  readonly joined: ReadonlySet<string>;
};

/**
 * projection module state.
 */
export type ProjectionState = {
  specs: Map<string, AnyProjectionSpec>;
  layers: readonly LayerSpec[];
  mounted: Map<string, Mounted>;
  byEntity: Map<Entity, View>;
  dirty: Dirty | undefined;
  hints: Hint[];
  /** The tracks the projection started, with the handle that says whether they still run. */
  tracks: Track[];
  /** The tween engine `anim` installed, or `undefined`: then every target is written at once. */
  driver: TweenDriver | undefined;
  /**
   * The rest pose of an entity that is not a view, recorded by its owner through `setRest`. The
   * entry of an entity that is gone is dropped by the sweep and by the converge step.
   */
  rests: Map<Entity, RestPose>;
  /** The track records the sweep dropped once their track ended, kept for the next start (F244 В, `driver.ts`). */
  freeTracks: Track[];
  /** The handle `viewOf` keeps per element, with the view record it plays on, while its pose and key stand. */
  elementHandles: Map<Entity, { view: View; handle: ViewHandle<unknown> }>;
  /** The patch of the fields that are no number a `toRest` writes, kept per component name with its fields. */
  othersPatches: Map<string, { names: string[]; patch: Record<string, unknown> }>;
  /** Projection name to key to the entity a plugin above registered under it. */
  keys: Map<string, Map<string, Entity>>;
  /**
   * The reverse of `keys`, so `keyOf` answers for a registered element too. The entry of an
   * entity that is gone is dropped with its rest pose, and its side of `keys` with it.
   */
  keysByEntity: Map<Entity, ProjectionKey>;
  /**
   * Entity to component name to the fields another writer owns: what `mute()` handed over, and
   * the shared `initialOnly` seed a view of such a projection is born with. A view a listener of
   * its spawn muted keeps that table, and the seed joins it.
   */
  mutes: Map<Entity, MuteTable>;
  /**
   * How many live `mute()` calls hold each field, by the field set a mute wrote: a field leaves its set only when the
   * last of them is released, so mutes on one field nest.
   */
  muteCounts: WeakMap<ReadonlySet<string>, Map<string, number>>;
  /** The `initialOnly` seed book of each registered spec that has the option, checked at `register` and `replace`. */
  initialOnly: WeakMap<AnyProjectionSpec, SeedBook>;
  /** The owned fields of each component type as a set, by the type's frozen `owned` list: made once. */
  ownedSets: WeakMap<readonly string[], ReadonlySet<string>>;
  /** The muted and the owned fields joined, by the mute's field set: dropped when `mute()` or its release changes it. */
  joinedMutes: WeakMap<ReadonlySet<string>, JoinedFields>;
  /** The `onConverged` listeners: the owners of elements, told after a restore or a load. */
  converged: Array<() => void>;
  offHints: Array<() => void>;
  /** The cause of every view despawned since the last sweep, so a removal hook can still ask. */
  leaving: Map<Entity, MotionCause>;
  /**
   * Moves on every time a view enters `live`, leaves it, or leaves `leaving`, and on a clear:
   * `ui` hosts the views of a projection again only when it moved (`projection.membershipVersion()`).
   */
  membershipVersion: number;
  /**
   * A live view may hold a running handle: set by every view handle made, cleared by a sweep that
   * walked the live views and found none moving. While it is false the sweep walks no live view.
   */
  moving: boolean;
  /** Views were marked as owing their loop since the last start of the owed loops. */
  owedLoops: number;
  /**
   * The despawn count of the ecs when the sweep last looked for dead elements; -1 after a new
   * key, so the next sweep looks.
   */
  sweptDespawns: number;
  /** The running build of the next scene; absent when none runs, never written as `undefined`. */
  building?: Building;
  /** The `onBuild` checks: every one answers true before `built()` does. Kept across builds. */
  buildChecks: Array<() => boolean>;
  /**
   * The game clock at the start of this frame (world's `input` phase), or at the start of a scene build in its own
   * frame: what `left()` counts from, for a scene build and a warm window alike.
   */
  frameStart: number;
  /** The warm record of every mounted projection that declares `warm` or is held, by projection name. */
  warm: Map<string, WarmRecord>;
  /** The same records in mounted order: the order the warm step takes them in. */
  warmList: WarmRecord[];
  /**
   * Every entity a warm record holds hidden: its view, the entities `adopt` marked for it, and the elements a plugin
   * registered a key for under its projection while it is closed. One lookup in `isBuilding`. An entity that is gone
   * leaves it in the sweep after its despawn.
   */
  warmHeld: Set<Entity>;
  /** The record whose held view is being built now; absent when none is, never written as `undefined`. */
  warmActive?: WarmRecord;
  /**
   * The keys an element of a held view registered while a live element of its projection holds the same key, by
   * projection, then key (F202: the open view of a gated window built under its dim). The live element keeps the key
   * in `keys` until the show of the record, which moves these over; a drop of the record forgets them.
   */
  heldKeys: Map<string, Map<string, Entity>>;
  /**
   * The entity `adopt` was last handed while no build and no warm record was in work: an element ui made for a root
   * held warm, read by the `registerKey` that follows its spawn. `-1` for none.
   */
  warmLoose: Entity;
  /**
   * The warm step may find work: a record went cold, or a commit came since the step last found none. A frame at rest
   * reads it and `warmActive` and returns.
   */
  warmStale: boolean;
  /** Milliseconds per frame the building of a warm view may take, read from the frame rate when the work starts. */
  warmBudgetMs: number;
  /**
   * The projections `hold` mounted and `show` has not released: a reconcile shows none of their items, and their
   * record keeps `from`'s first item built and hidden. `unmount`, the clear and `onStop` forget a name.
   */
  held: Set<string>;
  /**
   * The names `show` released, and the shown ones `feed` changed, since the last reconcile: the next reconcile
   * reconciles them by name. A name is on it once.
   */
  showing: string[];
  /**
   * The switch `feed` last handed each projection, by name: what `from` reads as its third argument. The public
   * `unmount`, the clear and `onStop` forget it; a `hold` or a `mount` that places a mounted name again keeps it.
   */
  fed: Map<string, SceneSwitch>;
  /**
   * The switch a held projection's warm step reads `from` with, by name: set by the first `feed` after `hold`, so a
   * later feed never makes the held item differ; dropped by `hold`, `show` and every unmount. Without one the warm step
   * reads `fed`, the value stored when `hold` ran.
   */
  heldFed: Map<string, SceneSwitch>;
};

/**
 * Where a warm record stands: nothing held (`"cold"`), its view held and still built by ui and the renderer
 * (`"building"`), held and done (`"ready"`), or shown by `from` (`"shown"`), when the view lives in `mounted`.
 */
export type WarmPhase = "cold" | "building" | "ready" | "shown";

/**
 * The warm window of one mounted projection: the item `warm` gave, or `from`'s first item while the projection is held,
 * and the view of it held hidden until `from` shows its key. A record lives while its projection is mounted; its view
 * is spawned, patched and dropped in place.
 */
export type WarmRecord = {
  /** The projection. */
  name: string;
  /** The key of the held item; absent while nothing is held. */
  key?: string;
  /** The item the held view was built or last patched for; absent while nothing is held. */
  item?: unknown;
  /** The held view: never in `mounted.live` until `from` shows its key; absent while nothing is held. */
  view?: View;
  /**
   * The held view's entity, the entities `adopt` marked for it and the elements registered under its projection while
   * it is closed; emptied when the view is shown or dropped. An entity that is gone leaves it in the sweep.
   */
  entities: Set<Entity>;
  phase: WarmPhase;
  /**
   * The state the item was last read against: the step reads it again only after a commit, a `hold` or a `show`.
   * Kept when `warm`, `from` or `view` threw, so a throw is logged once per commit and not every frame.
   */
  seen?: Snapshot;
  /**
   * The record holds the next view of a key `from` shows live with another content (F202: the open view of a gated
   * window, built under its dim): it is stepped and polled also while a motion that owns its fields runs.
   */
  next: boolean;
  /**
   * The step read the record under a motion that owns its fields and passed it over: it is stepped from `pending`,
   * without a second read, in the first step with no such motion.
   */
  waiting: boolean;
  /** The read a waiting record is stepped from; absent for a read that gave no item. */
  pending?: WarmRead;
};

/** What the warm step read for a record: the item and its key. */
export type WarmRead = { item: unknown; key: string };

/**
 * The build of the next scene aside (spec 31): its projections mounted into a table of their own, so a name never has
 * two records in `mounted`, and every entity the build spawned, so `isBuilding` answers with one lookup. Absent while
 * no build runs.
 */
export type Building = {
  /** The projection list of the coming scene, in its order: the places of its screen roots. */
  names: readonly string[];
  /** The layer list of the coming scene, as the caller handed it: the build checked the names against it. */
  layers: ReadonlyArray<LayerSpec>;
  /** Who owns the entities of the projections the build mounts. */
  owner: Owner;
  /** The projections only the coming list names, mounted aside until the commit moves them into `mounted`. */
  mounted: Map<string, Mounted>;
  /** Every entity of the build: the views it spawned and the entities `adopt` marked. */
  entities: Set<Entity>;
  /** Milliseconds per frame the building work may take. */
  budgetMs: number;
  /**
   * Whether a reconcile passed over a mounted projection the coming list drops, which keeps what it showed when the
   * switch began: `"change"`, or `"rerun"` when that reconcile forced `view`. The commit and the discard then mark the
   * world dirty, so one still mounted reads the store in the next frame. Absent while none was passed over.
   */
  held?: "change" | "rerun";
};

/**
 * The world-owned components the projection writes. Injected, because a module never imports a
 * sibling module's run-time code.
 *
 * @example
 * ```ts
 * const injected: WorldComponents = { Layer, Order, Exiting };
 * ```
 */
export type WorldComponents = {
  Layer: ComponentType<{ name: string }>;
  Order: ComponentType<{ value: number }>;
  Exiting: TagType;
  Tree: ComponentType<{ node: DescriptionNode }>;
};

/**
 * What `index.ts` injects into the projection factory: the sibling module and the world-owned
 * components, because a module never imports a sibling's run-time code.
 */
export type ProjectionDeps = {
  ecs: EcsApi;
  components: WorldComponents;
};

/**
 * Domain context of the projection module: the plugin context and the injected sibling.
 */
export type ProjectionCtx = { readonly ctx: WorldCtx; readonly deps: ProjectionDeps };

/**
 * The counters of one reconcile, without the mode.
 *
 * @example
 * ```ts
 * const counts: Counts = {
 *   projections: 1,
 *   entered: 0,
 *   changed: 1,
 *   exited: 1,
 *   revived: 0,
 *   queued: 1,
 *   hintsRouted: 1,
 *   hintsDropped: 0
 * };
 * ```
 */
export type Counts = {
  projections: number;
  entered: number;
  changed: number;
  exited: number;
  revived: number;
  queued: number;
  hintsRouted: number;
  hintsDropped: number;
};

/**
 * What one reconcile run is asked to do.
 */
export type ReconcileOptions = {
  names?: readonly string[];
  direct: boolean;
  force: boolean;
  /**
   * Whether every live view is written to its rest pose when the reconcile ends, also a view
   * whose item did not change, and with it every element whose owner recorded a rest pose. Set
   * for a restore and a load, and only together with `direct`: the flush of a direct reconcile
   * ends every motion first.
   */
  converge: boolean;
  /**
   * Whether a live view whose item did not change is settled when it stands off its rest pose.
   * Set when a rollback is among the causes: the failed node committed nothing, so no entry
   * brings back a view it moved. A play reconcile cancels the motions of the view and plays its
   * settle; a direct one writes the rest pose after the flush.
   */
  settle: boolean;
  /**
   * The table of mounted projections to reconcile: `mounted` when left out, the table of the running build for the
   * build start. A reconcile of `mounted` that is not limited by `names` reconciles the building table too, direct.
   */
  table?: Map<string, Mounted>;
  /**
   * Whether a throw of an entry (a `view` that throws) leaves the reconcile instead of being logged: the build start
   * drops what it spawned and throws it on.
   */
  strict?: boolean;
};

/**
 * projection module API, `app.world.projection`: the bridge from the model to entities.
 *
 * @example
 * ```ts
 * // A test mounts the board and asks which entity carries one model key.
 * app.world.projection.mount(["board.items"], { kind: "plugin", name: "test" });
 * app.world.projection.entityOf("board.items", "i7"); // 1048576
 * ```
 */
export type ProjectionApi = {
  /**
   * Stores a projection spec. Nothing is drawn until `mount`.
   *
   * @param spec - The projection, built with `projection()`.
   * @throws {Error} When a projection of that name is already registered.
   * @example
   * ```ts
   * // A test registers one projection by hand instead of composing a feature.
   * app.world.projection.register(boardItems);
   * app.world.projection.entityOf("board.items", "i7"); // undefined: nothing is mounted yet
   * ```
   */
  register(spec: AnyProjectionSpec): void;

  /**
   * Swaps the stored spec of a registered projection. A mounted one has its layers checked against
   * the current scene and runs the new `view` for every item on the next frame, directly. An
   * unmounted one is only stored; its next `mount` uses it. The new spec's `initialOnly` `when`s
   * are asked on the item each live view shows now, before any view moves to the fields of its new
   * answers. Nothing changes when the call throws, also when a `when` throws.
   *
   * @param spec - The new projection, under the name it was registered with.
   * @throws {Error} When no projection of that name is registered, when a mounted one names a
   * `layer` or `lift` the scene does not declare, when its `initialOnly` is refused, or what a
   * `when` throws.
   * @example
   * ```ts
   * // The dev hot swap in `ui`: the saved `view.ts` exports a new `boardItems`.
   * const world = ctx.require(worldPlugin);
   * world.projection.replace(boardItems); // the next frame draws every item with the new view
   * world.projection.replace(shopItems); // throws: Projection "shop.items" is not registered
   * ```
   */
  replace(spec: AnyProjectionSpec): void;

  /**
   * Stores the layer list of the scene. The order of the list is draw order; every call stores a
   * new frozen array.
   *
   * @param list - The layers, in draw order.
   * @example
   * ```ts
   * // `scenes` switches to the board scene.
   * const world = ctx.require(worldPlugin);
   * world.projection.setLayers([
   *   { name: "board", sort: "none" },
   *   { name: "items", sort: "y" },
   *   { name: "lifted", sort: "none" }
   * ]);
   * ```
   */
  setLayers(list: ReadonlyArray<LayerSpec>): void;

  /**
   * The current layer list, empty before the first `setLayers`. A new list is a new reference, so
   * a reader compares by identity.
   *
   * @returns The layers, in draw order.
   * @example
   * ```ts
   * // `renderer.sync` rebuilds its containers only when the scene really changed.
   * const current = app.world.projection.layers();
   * if (current !== lastLayers) rebuildContainers(current); // [{ name: "board", sort: "none" }, ...]
   * ```
   */
  layers(): ReadonlyArray<LayerSpec>;

  /**
   * Marks projections mounted under an owner and reconciles them at once, direct: a scene brings
   * its own transition. A screen root draws at the `Order` of its place in the list, −n … −1. A
   * projection a scene before mounted (under another layer list, `setLayers`) stays mounted when
   * the new list declares its `layer` and `lift` alike: its views keep their entities and their
   * motions, no hook runs, and its screen roots take the `Order` of their place in this list. One
   * whose layer the new list declares otherwise is unmounted and mounted again. One mounted under
   * the current layer list already is a second mount of one scene: it warns
   * `world:already-mounted` and changes nothing. Nothing is mounted when the call throws.
   *
   * @param names - Names of the projections to mount.
   * @param owner - Who owns the entities of these projections.
   * @throws {Error} For an unknown name, or a `layer` or `lift` the scene does not declare.
   * @example
   * ```ts
   * // `scenes` mounts the board scene it just switched to: its HUD screen is listed last, at -1.
   * const world = ctx.require(worldPlugin);
   * world.projection.mount(["board.items", "hud"], { kind: "plugin", name: "scenes" });
   * world.projection.entityOf("board.items", "i7"); // 1048576, the picture is already there
   *
   * // The shop lists the HUD too and declares `ui` alike: the shop's layers, the board's items
   * // out, the shop's list in.
   * world.projection.setLayers([{ name: "ui", sort: "order" }]);
   * world.projection.unmount(["board.items"]);
   * world.projection.mount(["hud", "shop.shelf"], { kind: "plugin", name: "scenes" });
   * world.ecs.get(world.projection.entityOf("hud", "hud") ?? 0, Order)?.value; // -2: the same entity, first of two
   * ```
   */
  mount(names: readonly string[], owner: Owner): void;

  /**
   * Unmounts projections: every motion of their views is finished, and the live views and the
   * despawn queue are despawned in the same call.
   *
   * @param names - Names of the projections to unmount.
   * @example
   * ```ts
   * // `scenes` leaves the board scene.
   * const world = ctx.require(worldPlugin);
   * world.projection.unmount(["board.cells", "board.items"]);
   * world.projection.entityOf("board.items", "i7"); // undefined
   * ```
   */
  unmount(names: readonly string[]): void;

  /**
   * Mounts projections held: the checks and the places of `mount`, but a held projection shows none of its items, and
   * every name is reconciled at once, direct, so one that showed views drops them. Its `from`'s first item (keyed by
   * `key`, or by the name of the projection) is kept built and hidden instead, as a warm window keeps its item: in the
   * idle time of frames, under the warm budget, never drawn, never hit; `isBuilding` answers true for its view and for
   * what `adopt` marks, `entityOf` and `entitiesOf` nothing. A commit writes into the held view as into a warm one; a
   * restore, a load, a forced rerun and the start of a scene build drop it as they drop a warm one, to be built again.
   * It stays held until `show` or `unmount`. A projection that declares `warm` holds `from`'s item while it is held,
   * and warms its own item again once shown and closed. Only a drawing renderer and a live world build it, as for a
   * warm window; elsewhere nothing is built and `show` spawns the view. Nothing is held when the call throws.
   *
   * @param names - Names of the projections to hold.
   * @param owner - Who owns the entities of these projections.
   * @throws {Error} For an unknown name, or a `layer` or `lift` the scene does not declare.
   * @example
   * ```ts
   * // `scenes`: the ward stands; its leave loader `loading` is built ahead for the next switch, hidden.
   * const world = ctx.require(worldPlugin);
   * world.projection.hold(["loading"], { kind: "plugin", name: "scenes" });
   * world.projection.entitiesOf("loading"); // []: nothing shows over the ward
   * world.projection.isBuilding(1_048_620); // true a frame later: the loader's root, built in idle frames
   * ```
   */
  hold(names: readonly string[], owner: Owner): void;

  /**
   * Shows a held projection: it is held no more, and the next reconcile (the `input` phase of the next frame) shows its
   * `from`'s item, also while a scene is built aside. The held view is adopted: the same entity, no spawn. An item with
   * the content of the held one runs no `view` and writes nothing; another one has the difference written directly,
   * with no `change` hook. The `enter` and `loop` hooks play as for a new view; a world that is not live shows it
   * direct. A held view still in work is shown as it stands, and ui builds the rest of its root in one block. With no
   * held view (a headless app, a paused world) the reconcile spawns it as a mount does. A name that is not held:
   * nothing.
   *
   * @param name - The held projection.
   * @example
   * ```ts
   * // `scenes`, in the renderer's `due` of a switch that took 400 ms: the loader built while the ward stood is shown.
   * const world = ctx.require(worldPlugin);
   * world.projection.show("loading");
   * world.projection.entityOf("loading", "loading"); // undefined until the next frame's reconcile
   * world.projection.entityOf("loading", "loading"); // 1_048_620 the next frame: the same root, no spawn
   * world.projection.show("hud"); // nothing: the HUD is not held
   * ```
   */
  show(name: string): void;

  /**
   * Hands a projection the scene switch its `from` reads as its third argument (`scenes` feeds its leave loader).
   * A value equal field by field to the one stored (`from`, `to` and `progress`, each with `===`) changes nothing and
   * allocates nothing. Any other value is stored as it is, not copied: feed a new object for a new value, never one
   * changed in place (its fields are read-only). Then what happens depends on the projection:
   * - Held (`hold`): nothing more. The held view keeps the value of the first feed after `hold` (or the one stored
   *   when `hold` ran), also through a commit, so a feed never builds it again; `show` reads the latest value and
   *   writes the difference into the held view once.
   * - Mounted and shown: the next reconcile (the `input` phase of the next frame) reads its `from` again by name, with
   *   no commit. A changed item is a change of a live view under the rules of any commit: an `enter` that still plays
   *   is cancelled, a `change` hook runs. It costs one reconcile of that projection.
   * - Not mounted, or unknown: only stored; a later `mount` or `hold` reads it.
   *
   * `unmount` forgets the value of its names, and so do the clear and `onStop`; a `hold` or a `mount` that places a
   * mounted name again keeps it.
   *
   * @param name - The projection.
   * @param sw - The switch: the scene left, the scene entered and the share of its bundles loaded.
   * @example
   * ```ts
   * // `scenes`, 300 ms into the ward → board switch: the shown loader gets half of the board's bundles loaded.
   * ctx.require(worldPlugin).projection.feed("screens.loading", { from: "ward", to: "board", progress: 0.5 });
   * // The next frame's reconcile calls the loader's from(player, session, { from: "ward", to: "board", progress: 0.5 }).
   * ctx.require(worldPlugin).projection.feed("screens.loading", { from: "ward", to: "board", progress: 0.5 });
   * // An equal value: no reconcile, 0 B.
   * ```
   */
  feed(name: string, sw: SceneSwitch): void;

  /**
   * A drop with no commit: cancels the view's motions and plays settle for every loose component.
   * A view that loops comes home too, and its loop runs on. In mode `paused` or `fast` the rest
   * pose is written at once. No-op for an entity that is not a live view.
   *
   * @param entity - The entity of the view that was dropped.
   * @example
   * ```ts
   * // `input` released the finger over nothing, so the gate refused the answer.
   * const world = ctx.require(worldPlugin);
   * world.projection.settle(held); // the item glides back to its cell over settleMs
   * ```
   */
  settle(entity: Entity): void;

  /**
   * Hands a set of fields to another writer. Tracks never write them, also not on `finish()`.
   * Mutes of one field nest: the field is handed back when the last of them is released. On a view
   * whose projection names `initialOnly` fields the mute adds to them, and the remover keeps them.
   *
   * @param entity - The entity of the view.
   * @param component - The component whose fields are taken over.
   * @param fields - The field names the caller owns.
   * @returns The remover; safe after the entity left, and a no-op when called twice.
   * @example
   * ```ts
   * // `input` owns the position of the held view while the finger drags it.
   * const world = ctx.require(worldPlugin);
   * const release = world.projection.mute(held, Transform, ["x", "y"]);
   *
   * release(); // the finger let go
   *
   * // A system turns the hand of a clock; a drag of that clock mutes the rotation too.
   * const turn = world.projection.mute(hand, Transform, ["rotation"]);
   * const drag = world.projection.mute(hand, Transform, ["x", "y", "rotation"]);
   *
   * drag(); // "rotation" stays muted: `turn` still holds it
   * turn(); // now tracks write it again
   * ```
   */
  mute(entity: Entity, component: ComponentType<object>, fields: readonly string[]): () => void;

  /**
   * Moves a view into or out of its projection's `lift` layer. `lift(entity, false)` on a view
   * that still moves takes effect when its last motion ends, so a settling view stays above the
   * board until it is home. A reconcile or a `settle(entity)` that ends the motions of the view
   * applies the pending drop itself.
   *
   * @param entity - The entity of the view.
   * @param on - True to lift, false to drop back.
   * @example
   * ```ts
   * // `input` lifts the item the finger picked up so it draws above the board.
   * const world = ctx.require(worldPlugin);
   * world.projection.lift(held, true);
   *
   * world.projection.lift(held, false); // on release: takes effect when the settle motion ends
   * ```
   */
  lift(entity: Entity, on: boolean): void;

  /**
   * The projection and key of an entity. Also answers for a view in the despawn queue, for the view
   * a warm window holds hidden and for an element registered with `registerKey`. A view answers the
   * address it keeps for its life, the same frozen object every call, so asking every frame
   * allocates nothing.
   *
   * @param entity - The entity to ask about.
   * @returns The projection name and the key, or `undefined`.
   * @example
   * ```ts
   * // `renderer.sync` labels its display objects for the inspector.
   * app.world.projection.keyOf(1_048_576); // { projection: "board.items", key: "i7" }
   * app.world.projection.keyOf(1_048_576) === app.world.projection.keyOf(1_048_576); // true
   * app.world.projection.keyOf(42); // undefined: not a view
   * ```
   */
  keyOf(entity: Entity): ProjectionKey | undefined;

  /**
   * A number that moves every time a view enters the live views of a mounted projection, leaves
   * them (an exit or a despawn), or is forgotten after its despawn, and when the projections are
   * cleared. An equal number means the same views live as at the last read, so a plugin that
   * works on the live views (`ui` hosting them in an element) skips its step while it holds.
   * Reading it allocates nothing.
   *
   * @returns The version; 0 for a world where no view ever came or went.
   * @example
   * ```ts
   * // ui, at the start of its hosting step: nothing to do while no view came or went.
   * const version = ctx.require(worldPlugin).projection.membershipVersion(); // 7, as on the last frame
   * if (version === state.hostedMembership) return;
   * ```
   */
  membershipVersion(): number;

  /**
   * How the view of an entity came, or how it is leaving: `"mount"` when a direct reconcile or an unmount moved it,
   * `"change"` when a live commit did, `"discard"` when `discard()` dropped the build it belonged to. A despawned view
   * still answers until the next sweep, so a hook on its removal can ask. `undefined` for an entity no projection made.
   *
   * @param entity - A view, or a view in its removal hook.
   * @returns The cause, or `undefined`.
   * @example
   * ```ts
   * // ui, in the `Tree` removal hook of a screen root whose scene was switched away:
   * ctx.require(worldPlugin).projection.causeOf(root); // "mount"
   * ```
   */
  causeOf(entity: Entity): MotionCause | undefined;

  /**
   * The components a motion still drives on an entity: its running tracks, in start order, each
   * name once. An entity no motion drives answers `[]`: a resting view, an entity that is not a
   * view, a stale id. Every call hands out a new array.
   *
   * @param entity - The entity to ask about.
   * @returns The component names, or `[]`.
   * @example
   * ```ts
   * // The editor explains a coin in flight: its Transform still tweens, its Sprite rests.
   * app.world.projection.motionsOf(coin); // ["Transform"]
   * app.time.step(400);
   * app.world.projection.motionsOf(coin); // []
   * ```
   */
  motionsOf(entity: Entity): readonly string[];

  /**
   * The labels of the running tracks on an entity, as inspection shows them: the `label` of every
   * track that still runs, in start order, each once. A track without a label adds none. An
   * entity no labelled motion drives answers `[]`. Every call hands out a new array.
   *
   * @param entity - The entity to ask about.
   * @returns The labels, or `[]`.
   * @example
   * ```ts
   * // A coin whose enter motion was defined with `defineMotion({ id: "hud.coin", transition: { ms: 400 }, ... })`
   * // is mid-flight, and its enter track is labelled "hud.coin.enter".
   * app.world.projection.motionIdsOf(coin); // ["hud.coin.enter"]
   * app.time.step(500);
   * app.world.projection.motionIdsOf(coin); // []
   * ```
   */
  motionIdsOf(entity: Entity): readonly string[];

  /**
   * The rest value of one component of an entity: what a view holds when nothing animates it, or
   * what `setRest` recorded for an element. Read-only and owner-free, so a plugin that owns no
   * entity can aim at one.
   *
   * @param entity - A projection view or a registered element.
   * @param component - The component whose rest value is asked.
   * @returns The rest value, or `undefined` when the entity has none recorded.
   * @example
   * ```ts
   * // `anim` builds a coin flight toward the counter: `at(target)` is the counter's rest pose.
   * const world = ctx.require(worldPlugin);
   * const counter = world.projection.entityOf("hud", "coins") ?? 0;
   *
   * world.projection.restOf(counter, Transform); // { x: 40, y: 120, rotation: 0, scale: 1, pivot: { x: 0, y: 0 } }
   * ```
   */
  restOf<Value extends object>(entity: Entity, component: ComponentType<Value>): Value | undefined;

  /**
   * The entity of one key of one projection: a live view, never the despawn queue and never the
   * view a warm window holds hidden, or an element a plugin above registered under that key.
   *
   * @param projection - Name of the projection.
   * @param key - The model key.
   * @returns The entity, or `undefined`.
   * @example
   * ```ts
   * // `input` resolves the target of a scripted drag.
   * const world = ctx.require(worldPlugin);
   * world.projection.entityOf("board.items", "i7"); // 1048576
   * world.projection.entityOf("board.items", "gone"); // undefined
   * ```
   */
  entityOf(projection: string, key: string): Entity | undefined;

  /**
   * The live view entities of a mounted projection, in the order of its model keys. A view that
   * plays its exit is left out, and so are the view a warm window holds hidden and an element
   * registered with `registerKey`. A projection
   * the running build mounts answers its building views (`isBuilding` tells them apart), so a host
   * of the coming scene can take them before the swap. Every call hands out a new array.
   *
   * @param name - Name of the projection.
   * @returns The entities, or `[]` when the projection is neither mounted nor being built.
   * @example
   * ```ts
   * // `ui` hosts the board inside a slot and parents every board item to it on reconcile.
   * const world = ctx.require(worldPlugin);
   * world.projection.entitiesOf("board.items"); // [1048580, 1048581]
   * world.projection.entitiesOf("shop.items"); // []: not mounted
   * ```
   */
  entitiesOf(name: string): readonly Entity[];

  /**
   * Installs the tween engine every `ViewHandle.tween`, `toRest` and `all` then runs on. Without
   * one the world writes every target at once and hands back an inactive handle.
   *
   * @param driver - The engine that runs the tracks. It reads the `to` and `options` of `track` during the call and
   *   copies what it keeps; it reads `muted` only while its track runs.
   * @returns The remover; it puts the instant writes back.
   * @example
   * ```ts
   * // `anim` installs its tween core when it starts and takes it back when it stops.
   * const world = ctx.require(worldPlugin);
   * ctx.state.removeDriver = world.projection.setDriver(createDriver(ctx, ctx.state));
   *
   * ctx.state.removeDriver(); // onStop: motions are instant again
   * ```
   */
  setDriver(driver: TweenDriver): () => void;

  /**
   * A view handle for an entity that is not a projection view, so an element another plugin owns
   * can be animated the same way. `set`, `get`, `tween`, `toRest` and `all` work; `rest` answers
   * what `setRest` recorded; `peer` answers `undefined`.
   *
   * @param entity - The entity of the element.
   * @param owner - Who is asking; without it only the kind of the owner is checked.
   * @returns The handle, or `undefined` for a projection view and for a foreign entity.
   * @example
   * ```ts
   * // `ui` plays the `motion` prop of an element it owns.
   * const world = ctx.require(worldPlugin);
   * const handle = world.projection.viewOf(button, { kind: "plugin", name: "ui" });
   *
   * handle?.tween(Transform, { scale: 1.1 }, { ms: 120, ease: "outBack" });
   * ```
   */
  viewOf(entity: Entity, owner: Owner): ViewHandle<unknown> | undefined;

  /**
   * Records what one component of an element looks like at rest, so `toRest` knows where home is.
   * It is also where a restore and a load put the element: after their reconcile every track on
   * the entity is ended and every recorded component it still carries is written, muted fields
   * left out. So the owner records the pose it draws the element with, every time that changes.
   * The pose of an entity that is gone is dropped in the next live frame.
   *
   * @param entity - The entity of the element.
   * @param component - The component whose rest value is recorded.
   * @param value - The value the element holds when nothing animates.
   * @example
   * ```ts
   * // `ui` laid the coin counter out and tells the world where it belongs.
   * const world = ctx.require(worldPlugin);
   * world.projection.setRest(counter, Transform, { x: 40, y: 120, rotation: 0, scale: 1, pivot: { x: 0, y: 0 } });
   *
   * world.projection.viewOf(counter, { kind: "plugin", name: "ui" })?.rest(Transform); // { x: 40, y: 120, rotation: 0, scale: 1, pivot: { x: 0, y: 0 } }
   * ```
   */
  setRest<Value extends object>(
    entity: Entity,
    component: ComponentType<Value>,
    value: Value
  ): void;

  /**
   * Gives an entity a projection and key of its own, so `entityOf` and `keyOf` answer for it next
   * to the live views. That is how an element becomes a target for `anim`, `input` and `guide`.
   * A key whose entity is gone is dropped in the next live frame, also when the remover was never
   * called. An element registered while the projection's warm window holds a view not shown belongs
   * to the held root (a row its list ranged in after it was built) when the projection shows no
   * live view, or when `adopt` was handed it since its spawn (ui adopts every element of a held
   * root): it is held with the window, `isBuilding` answers true and `entityOf` nothing until the
   * open. An element of a live view of the projection answers. While a live element holds the same
   * key, the held element waits: `entityOf` answers the live one until the held view is shown in
   * its place, then the held one (F202, the open view of a gated window built under its dim).
   *
   * @param projection - Name the element is addressed under.
   * @param key - Key the element is addressed under.
   * @param entity - The entity of the element.
   * @returns The remover; it drops the key again.
   * @throws {Error} When a live view of that projection already holds the key.
   * @example
   * ```ts
   * // `ui` publishes the coin counter of the HUD.
   * const world = ctx.require(worldPlugin);
   * const drop = world.projection.registerKey("hud", "coins", counter);
   *
   * world.projection.entityOf("hud", "coins"); // the entity of the counter
   * drop(); // the element left the screen
   *
   * // A row the shop's list ranges in while the shop is closed and held warm.
   * world.projection.registerKey("shop.sheet", "w15", row);
   * world.projection.entityOf("shop.sheet", "w15"); // undefined until the shop opens
   *
   * // The vitrine dims; its open view, built under the dim, has a scrim keyed as the dim's.
   * world.projection.adopt(openScrim);
   * world.projection.registerKey("vitrine", "scrim", openScrim);
   * world.projection.entityOf("vitrine", "scrim"); // dimScrim, until the open swaps the views
   * ```
   */
  registerKey(projection: string, key: string, entity: Entity): () => void;

  /**
   * Calls a listener after a reconcile a restore or a load caused. By then every live view and
   * every element with a recorded rest pose stands on that pose, and every track on them is
   * ended, also a loop the owner of an element started. The owner puts back what only it knows.
   *
   * @param listener - Called once after each such reconcile.
   * @returns The remover; calling it twice is safe.
   * @example
   * ```ts
   * // `ui` builds its roots again after a restore, so each element stands as freshly mounted.
   * const world = ctx.require(worldPlugin);
   * const off = world.projection.onConverged(() => jsx.converged());
   *
   * off(); // onStop: `ui` is gone
   * ```
   */
  onConverged(listener: () => void): () => void;

  /**
   * Marks every mounted projection dirty and forces `view` for every item, so the next frame
   * rebuilds the picture directly.
   *
   * @example
   * ```ts
   * // The ui hot swap replaced the saved `hud` projection: every mounted view runs `view` again.
   * const world = ctx.require(worldPlugin);
   * world.projection.replace(hud);
   * world.projection.rerunAll(); // the next frame draws the new view, with no motion
   * ```
   */
  rerunAll(): void;

  /**
   * Starts building the next scene aside, while the current one stays mounted, drawn and alive. The projections only
   * the coming list names are mounted at once, direct, against the committed state, into a table of their own: their
   * views are spawned and flagged building (`isBuilding`), and their screen roots take the `Order` of their place in
   * the coming list. `entityOf` does not answer for them until `commit`. A projection the current scene mounts and
   * the coming list declares alike (F23) is not touched now. Answers `false` and touches nothing when a listed
   * projection is mounted now under other layer rules: building it beside its live twin would need two records under
   * one name, so the caller takes the one-block path (`setLayers`, `unmount`, `mount`). Nothing is built when the call
   * throws: the entities a throwing `view` left behind are despawned first.
   *
   * @param names - The projection list of the coming scene, in its order.
   * @param owner - Who owns the entities of the projections the build mounts.
   * @param layers - The layer list of the coming scene: the names are checked against it, not the current list.
   * @param budgetMs - Milliseconds per frame the building work of the other plugins may take, read through `left`.
   * @returns True when the build runs, false when a listed projection is mounted now under other layer rules.
   * @throws {Error} When a build already runs, for an unknown name, for a `layer` or `lift` the coming list does not
   *   declare, and when a `view` throws.
   * @example
   * ```ts
   * // `scenes` leaves the ward, whose HUD draws in `ui` sorted by order.
   * const projection = ctx.require(worldPlugin).projection;
   *
   * // The shop sorts `ui` otherwise: nothing is built, `scenes` mounts the shop in one block.
   * projection.build(
   *   ["hud", "shop.shelf"],
   *   { kind: "plugin", name: "scenes" },
   *   [{ name: "ui", sort: "none" }],
   *   4
   * ); // false
   *
   * // The board declares `ui` alike: the HUD stays, the board items are built aside.
   * projection.build(
   *   ["board.items", "hud"],
   *   { kind: "plugin", name: "scenes" },
   *   [{ name: "items", sort: "y" }, { name: "ui", sort: "order" }],
   *   4
   * ); // true
   * projection.entityOf("board.items", "i7"); // undefined until the commit
   *
   * // A second build before the commit or the discard of the first:
   * projection.build(["shop.shelf"], { kind: "plugin", name: "scenes" }, [{ name: "ui", sort: "none" }], 4);
   * // throws: A scene is already being built
   * ```
   */
  build(
    names: readonly string[],
    owner: Owner,
    layers: ReadonlyArray<LayerSpec>,
    budgetMs: number
  ): boolean;

  /**
   * Whether the running build is done: true when a build runs and every `onBuild` check answers true, false without a
   * build. A caller polls it once a frame; it is never an event.
   *
   * @returns True when the build can be committed.
   * @example
   * ```ts
   * // `scenes`, in its `signals` callback while the board builds:
   * const projection = ctx.require(worldPlugin).projection;
   * projection.built(); // false on the first build frame: the renderer still creates views
   * projection.built(); // true two frames later: commit now
   * ```
   */
  built(): boolean;

  /**
   * The swap of a build: its projections become mounted, each at the `Order` of its place in the coming list as
   * `mount` would write it, a kept projection (F23) takes its new place, every building flag clears and the table is
   * dropped. Each moved and kept projection takes the layer list `setLayers` stored just before, so the next scene
   * compares it by identity as after a `mount`. The loops of the moved views start in the next live sweep. Does nothing
   * without a build.
   *
   * @example
   * ```ts
   * // `scenes`, in the frame `built()` first answers true: the layers, the leaving list out, the build in.
   * const projection = ctx.require(worldPlugin).projection;
   * projection.setLayers([{ name: "items", sort: "y" }, { name: "ui", sort: "order" }]);
   * projection.unmount(["ward.beds"]);
   * projection.commit();
   * projection.entityOf("board.items", "i7"); // 1048600: mounted now
   * projection.built(); // false: nothing builds any more
   * ```
   */
  commit(): void;

  /**
   * Drops the running build: every entity it spawned, its views and the entities `adopt` marked, is despawned at once
   * with no motion, and the table is dropped. A dropped view leaves with the cause `"discard"`, which a removal hook
   * reads through `causeOf`. The mounted projections, the layer list and the scene of the world are not touched. Does
   * nothing without a build.
   *
   * @example
   * ```ts
   * // `scenes`: a restore aborted the node while the board was built.
   * const projection = ctx.require(worldPlugin).projection;
   * projection.discard();
   * projection.causeOf(1_048_600); // "discard", until the next sweep
   * projection.isBuilding(1_048_600); // false
   * ```
   */
  discard(): void;

  /**
   * Milliseconds of building budget left in this frame, for what is built aside or held warm: the budget minus the
   * game clock time since the frame started (read at the start of world's `input` phase). The budget is the scene
   * build's `budgetMs`, or while a warm window is built two thirds of the frame interval the loop runs at,
   * `(1000 / fps) * 2 / 3`. The clock counts whole milliseconds. Negative once the frame spent more; `Infinity` while
   * nothing is built, also while warm windows rest built, and in a world that is not live: a pause or a fast walk drops
   * the warm window in work. Allocates nothing.
   *
   * @returns The milliseconds left, or `Infinity`.
   * @example
   * ```ts
   * // A renderer build step creates held views while the frame has budget, at least one a frame.
   * const projection = ctx.require(worldPlugin).projection;
   * projection.left(); // 3: 1 ms of the 4 ms budget is spent
   * projection.left(); // -1 after 4 ms more of views: the rest waits for the next frame
   * projection.left(); // ≈ 9.1 at 60 fps, 2 ms into a frame that builds the warm settings sheet
   * ```
   */
  left(): number;

  /**
   * Whether a warm record is held back under a motion that owns its fields: the warm step read its item and does not
   * build it until no such motion runs (the dim's fade-in of a gated window, the tapped button's press tween). True
   * from the frame the step passes the record over until it builds it, or the record is dropped. Any window's record
   * counts, behind any such motion (a sheet's behind a ring's pulse): it tells that warm work is deferred, not which
   * window the next step shows, so `ready` does not wait for it (F272). `left()` stays infinite while it waits. Index
   * loop over the warm records; allocates nothing.
   *
   * @returns True while any warm record waits for a motion to end.
   * @example
   * ```ts
   * // A plugin that defers its own work while a warm record waits for the dim to fade in.
   * const projection = ctx.require(worldPlugin).projection;
   * projection.waiting(); // true while the dim's fade-in holds the ladder's warm record
   * projection.waiting(); // false once the fade-in ended and the record was built
   * ```
   */
  waiting(): boolean;

  /**
   * Whether a scene build aside runs: true from `build` to its `commit` or `discard`. A warm window in work is not a
   * scene build, so it answers false while only one builds (`left()` is finite then all the same). Not the
   * any-entity form of `isBuilding(entity)`, which answers true for warm-held views too. One field read; allocates
   * nothing.
   *
   * @returns True while a scene builds aside.
   * @example
   * ```ts
   * // The renderer holds its warm-up while the next scene builds aside.
   * const projection = ctx.require(worldPlugin).projection;
   * projection.building(); // true while the board scene builds aside, false once it is committed
   * ```
   */
  building(): boolean;

  /**
   * Whether an entity is built aside or held warm: a view the running build spawned, the view a warm window holds
   * hidden (`warm` of a projection), an entity `adopt` marked for either, or an element registered with `registerKey`
   * for the root a warm window holds. Such an entity is not drawn, not hit and not found until it is shown. A view is flagged before the `onAdded` hooks of its components, so a hook can ask.
   * Two set lookups; false after the commit of the build and once `from` shows the warm view. Allocates nothing.
   *
   * @param entity - The entity to ask about.
   * @returns True for an entity built aside or held warm.
   * @example
   * ```ts
   * // The renderer pass sorts the views of the coming scene out of its live work.
   * const projection = ctx.require(worldPlugin).projection;
   * projection.isBuilding(1_048_600); // true: a board item the build spawned
   * projection.isBuilding(1_048_576); // false: a ward bed on screen
   * projection.isBuilding(1_048_640); // true: the settings sheet, held warm while closed
   *
   * // A game plugin keeps one board root: the root of the board built aside is not a second one.
   * ctx.require(worldPlugin).ecs.onAdded(Tree, entity => {
   *   if (projection.isBuilding(entity)) return; // true for the board's root, built while the ward shows
   * });
   * ```
   */
  isBuilding(entity: Entity): boolean;

  /**
   * Registers one part of the build that has to be done before the swap: `built()` answers true only when every
   * registered check does. A registration stays across builds. The same checks tell when a warm window's held view is
   * built, and a world with no check (no drawing plugin) warms nothing.
   *
   * @param check - Answers true when the caller's part of the running build is done.
   * @returns The remover; calling it twice is safe.
   * @example
   * ```ts
   * // The renderer, at start: its part is done when no building view waits for its Pixi object.
   * const off = ctx.require(worldPlugin).projection.onBuild(() => state.aside.count === 0);
   *
   * off(); // onStop: the renderer is gone
   * ```
   */
  onBuild(check: () => boolean): () => void;

  /**
   * Marks an entity another plugin spawned for a root built aside or held warm, so `isBuilding` answers for the whole
   * tree and a discard despawns it with the rest. It joins the running scene build, else the warm window being built
   * now. When neither runs it marks nothing, but a `registerKey` of the same entity that follows holds it with the
   * window its projection holds (a row of a held root's list, ranged in after the window was built). The commit of
   * the build, and the open of the window, clear the mark with every other.
   *
   * @param entity - The entity to mark.
   * @example
   * ```ts
   * // `ui` spawns an element of a building root and marks it right away.
   * const world = ctx.require(worldPlugin);
   * const button = world.ecs.spawn({ kind: "plugin", name: "ui" }, []);
   * world.projection.adopt(button);
   * world.projection.isBuilding(button); // true until the commit, or until the warm sheet it belongs to opens
   * ```
   */
  adopt(entity: Entity): void;
};

/**
 * projection methods the plugin root drives from the frame and the hooks. Not public.
 */
export type ProjectionInternal = {
  /**
   * Records a commit. In fast mode it reconciles at once, direct.
   *
   * @param roots - The state roots the commit touched.
   * @param cause - Why the commit happened.
   */
  markDirty(roots: readonly Root[], cause: Cause): void;

  /**
   * Reconciles when the world is dirty. Runs at the start of `time` phase `input`.
   */
  reconcileIfDirty(): void;

  /**
   * Records the moment a frame starts, for the budget `left()` counts down. Runs first in `time`
   * phase `input`, with the moment `Now` gets; one number written.
   *
   * @param now - The game clock at the start of the frame.
   */
  startFrame(now: number): void;

  /**
   * One step of the warm windows, in `time` phase `input` after the reconcile: the checks of the
   * record being built are polled, or the next record is built, patched or dropped. Only in a
   * live world with no scene build, a drawing plugin and no motion that owns its fields; at rest
   * it reads two fields and returns.
   */
  stepWarm(): void;

  /**
   * Empties the hint buffer. Runs once per frame, reconcile or not.
   */
  dropHints(): void;

  /**
   * Buffers one released hint.
   *
   * @param hint - The hint `flow.fx` released after a commit.
   */
  pushHint(hint: Hint): void;

  /**
   * Sweeps the views whose motions ended: the despawn queue, the convergence check and the
   * pending drops. Then it drops the rest pose and the registered key of every element whose
   * entity is gone, and starts the loop of every live view that owes one. It runs once per
   * frame and does nothing unless the world is live. The tracks themselves are advanced by the
   * driver.
   */
  sweep(): void;

  /**
   * Finishes every motion and flushes every despawn queue. Called when the mode turns `fast`.
   */
  flushAll(): void;

  /**
   * Drops the views of a projection whose owner despawned its entities.
   *
   * @param owner - The owner that left.
   */
  ownerLeft(owner: Owner): void;

  /**
   * Drops every view, track, mute and spec.
   */
  clear(): void;
};
