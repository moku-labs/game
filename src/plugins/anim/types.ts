/**
 * @file anim plugin — shared types: the public API a game reads, the authoring data of a
 * choreography, the plugin state and the kernel slice the domain files run on.
 */
import type { Log } from "@moku-labs/common/browser";
import type { PluginCtx } from "@moku-labs/core";
import type { Require } from "../../config";
import type { Api as FlowApi, TypeTag } from "../flow/types";
import type { SyncApi } from "../renderer/sync/types";
import type { Time, Api as TimeApi } from "../time/types";
import type { Ease, Entity, MotionHandle, Api as WorldApi } from "../world/types";
import type { EndedRecord, RunningTimeline, Step } from "./timeline/types";
import type { TrackTable } from "./tween/table";
import type { Track } from "./tween/types";

/**
 * What a step and a slot are pointed at: the projection key of a live view or of an element a
 * plugin above registered with `registerKey`, an entity, or the id of an entity a `spawn` step of
 * the same timeline made (`spawned(id)`). A node passes keys, never entities.
 *
 * @example
 * ```ts
 * const counter: Target = { projection: "hud", key: "coins" };
 * const flyingCoin: Target = spawned("coin1"); // { spawned: "coin1" }
 * ```
 */
export type Target = { projection: string; key: string } | Entity | { spawned: string };

/**
 * The pose `at(target)` answers with: where the target rests in root (reference) space, its rest
 * `Transform` composed through the `Parent` chain, or the identity pose when nothing is there. The per-axis factors
 * of the target (`scaleX`, `scaleY`) are not carried: `at()` answers the uniform `scale` only.
 *
 * @example
 * ```ts
 * const pose: Pose = { x: 540, y: 960, rotation: 0, scale: 1 };
 * ```
 */
export type Pose = { x: number; y: number; rotation: number; scale: number };

/**
 * The slot declaration of an animation: one type tag per slot, each carrying one target or a
 * list of targets.
 *
 * @example
 * ```ts
 * const slots: SlotTags = { items: type<Target[]>(), card: type<Target>() };
 * ```
 */
export type SlotTags = Readonly<Record<string, TypeTag<Target> | TypeTag<Target[]>>>;

/**
 * The targets `play` and `use` take, read off the slot tags of the animation.
 *
 * @example
 * ```ts
 * type Slots = SlotValues<{ card: TypeTag<Target> }>; // { card: Target }
 * ```
 */
export type SlotValues<Tags extends SlotTags> = { [Name in keyof Tags]: SlotValue<Tags[Name]> };

/**
 * What one slot tag stands for: a list of targets when the tag declared one, a single target
 * otherwise. Distributive on purpose, so the erased `SlotTags` widens to both.
 *
 * @example
 * ```ts
 * type One = SlotValue<TypeTag<Target>>; // Target
 * ```
 */
export type SlotValue<Tag> = Tag extends TypeTag<Target[]> ? Target[] : Target;

/**
 * The slots of a running animation with their tags erased, as `build` and the `play` handler
 * read them.
 *
 * @example
 * ```ts
 * const slots: SlotRecord = { card: { projection: "hud", key: "order" } };
 * ```
 */
export type SlotRecord = SlotValues<SlotTags>;

/**
 * What `build` is handed next to the slots: `at` reads where a target rests at play time, in root
 * space (its rest `Transform` composed through the `Parent` chain, every pivot applied), so a
 * choreography can fly one element to where another one rests, even inside a scaled slot. A view
 * that has a `Parent` itself is aimed at that pose with a `tween` in `space: "root"`.
 *
 * `reducedMotion` is the live reduced-motion switch (`setReducedMotion`) read once, when the play
 * starts, so `build` can choose a designed variant: fades in place, waits, marks, every track
 * `reduced: "keep"`. The engine never guesses: a tween of that variant that is not marked `keep`
 * is still cut. A switch while the timeline runs does not rebuild it. An absent `reducedMotion` reads as
 * `false`, so a hand-written `{ at }` passes; a nested `use` sees it only when the outer tools are
 * passed on.
 *
 * @example
 * ```ts
 * const giftFade = defineAnimation("puzzles.giftFade", {
 *   slots: { hero: type<Target>() },
 *   build: ({ hero }, { reducedMotion }) =>
 *     reducedMotion
 *       ? tween(hero, Shape, { alpha: 0 }, { ms: 200, reduced: "keep" })
 *       : tween(hero, Transform, { y: -300 }, { ms: 600 })
 * });
 * app.anim.setReducedMotion(true);
 * app.anim.play(giftFade, { hero }); // build got reducedMotion: true: the hero fades in place over 200 ms
 * ```
 */
export type BuildTools = {
  at(target: Target): Pose;
  /** Whether reduced motion was on when this play started. Absent reads as `false`. */
  readonly reducedMotion?: boolean;
};

/**
 * One animation: an id, the slots it takes and the pure function that builds its step tree. The
 * same definition may play twice at once, because `build` runs per play.
 *
 * @example
 * ```ts
 * const coinsFly: AnimationDefinition<{ from: TypeTag<Target> }> = defineAnimation("hud.coinsFly", {
 *   slots: { from: type<Target>() },
 *   build: ({ from }) => tween(from, Transform, { scale: 0.4 }, { ms: 600 })
 * });
 * coinsFly.id; // "hud.coinsFly"
 * ```
 */
export type AnimationDefinition<Tags extends SlotTags = SlotTags> = {
  readonly id: string;
  readonly slots: Tags;
  build(slots: SlotValues<Tags>, tools: BuildTools): Step;
};

/**
 * What `defineAnimation` is given: the slots the animation takes and the pure function that
 * builds its step tree.
 *
 * @example
 * ```ts
 * const spec: AnimationSpec<{ card: TypeTag<Target> }> = {
 *   slots: { card: type<Target>() },
 *   build: ({ card }) => tween(card, Transform, { scale: 1.2 }, { ms: 120 })
 * };
 * ```
 */
export type AnimationSpec<Tags extends SlotTags> = {
  readonly slots: Tags;
  build(slots: SlotValues<Tags>, tools: BuildTools): Step;
};

/**
 * An animation with its slot tags erased, as the registry stores it.
 *
 * @example
 * ```ts
 * const stored: AnyAnimationDefinition = { id: "hud.coinsFly", slots: {}, build: () => wait(0) };
 * ```
 */
export type AnyAnimationDefinition = AnimationDefinition<SlotTags>;

/**
 * What `play` hands back: the motion contract over the whole step tree, the promise of its end
 * and the marks it reached so far.
 *
 * @example
 * ```ts
 * const deliverOrder = defineAnimation("orders.deliver", { slots: { card: type<Target>() },
 *   build: ({ card }) => sequence(tween(card, Transform, { x: 100 }, { ms: 100 }), mark("done")) });
 * const handle: PlayHandle = app.anim.play(deliverOrder, { card: { projection: "board.items", key: "a" } });
 * handle.marks(); // []: nothing reached yet
 * ```
 */
export type PlayHandle = MotionHandle & {
  readonly done: Promise<void>;
  marks(): readonly string[];
};

/**
 * A listener of `onMark`: the animation id and the name of the mark that was reached.
 *
 * @example
 * ```ts
 * const reached: string[] = [];
 * const listener: MarkListener = (_animation, mark) => reached.push(mark);
 * ```
 */
export type MarkListener = (animation: string, mark: string) => void;

/**
 * anim plugin events.
 *
 * @example
 * ```ts
 * // A feature plugin logs every mark a choreography reaches.
 * createPlugin("rewardLog", {
 *   depends: [animPlugin],
 *   hooks: ctx => ({ "anim:mark": ({ mark }) => ctx.log.info("mark", { mark }) })
 * }); // a reached mark("done") step logs { mark: "done" }
 * ```
 */
export type Events = {
  /** A `mark` step was reached, or jumped by `finish()`. */
  "anim:mark": { animation: string; mark: string };
  /** A timeline started: it is in `timelines()` and `play` has not returned yet. */
  "anim:started": { animation: string; timeline: number };
  /** A timeline was cancelled with `handle.cancel()`. `anim:finished` does not follow. */
  "anim:cancelled": { animation: string; timeline: number };
  /**
   * A timeline ended or was finished, with `reason: "ended"` when its tree ran through and
   * `"finished"` for `finish()`, `finishAll()` and the abort of the node that played it. Not
   * emitted on `cancel()`.
   */
  "anim:finished": { animation: string; timeline: number; reason: "ended" | "finished" };
};

/**
 * Why a timeline ended: it ran through its tree, it was finished early, or it was cancelled.
 *
 * @example
 * ```ts
 * // A timeline that played to its last step, then one a node's abort finished early.
 * const ran: TimelineEndReason = "ended";
 * const aborted: TimelineEndReason = "finished";
 * ```
 */
export type TimelineEndReason = "ended" | "finished" | "cancelled";

/**
 * One running timeline as `timelines()` reports it.
 *
 * @example
 * ```ts
 * // The delivery of order card "a", one frame in, with nothing reached yet.
 * const info: RunningTimelineInfo = {
 *   timeline: 4, animation: "orders.deliver", startFrame: 0,
 *   slots: { card: { projection: "board.items", key: "a" } }, entities: [1_048_576], marks: []
 * };
 * ```
 */
export type RunningTimelineInfo = {
  /** The timeline number: the one `anim:started` and `anim:finished` carry. Ids are shared with tracks. */
  readonly timeline: number;
  /** The animation id. */
  readonly animation: string;
  /** The anim frame count when it started. */
  readonly startFrame: number;
  /** The targets as `play` received them: the very object, not a copy. Do not mutate it. */
  readonly slots: SlotRecord;
  /** The entities its targets resolved to at the start, each counted in `Animation`. A copy. */
  readonly entities: readonly Entity[];
  /** The marks reached so far. A copy. */
  readonly marks: readonly string[];
};

/**
 * One ended timeline of the ring `timelines()` keeps.
 *
 * @example
 * ```ts
 * const info: EndedTimelineInfo = {
 *   timeline: 4, animation: "orders.deliver", startFrame: 0, endFrame: 2, reason: "ended"
 * };
 * ```
 */
export type EndedTimelineInfo = {
  /** The timeline number it ran under. */
  readonly timeline: number;
  /** The animation id. */
  readonly animation: string;
  /** The anim frame count when it started. */
  readonly startFrame: number;
  /** The anim frame count when it ended. */
  readonly endFrame: number;
  /** How it ended. */
  readonly reason: TimelineEndReason;
};

/**
 * What `timelines()` and the `game.timelines` source answer: the timelines that run now, in start
 * order, and the last sixteen that ended, oldest first.
 *
 * @example
 * ```ts
 * const idle: TimelinesSnapshot = { running: [], ended: [] };
 * ```
 */
export type TimelinesSnapshot = {
  /** The running timelines, in start order. */
  readonly running: readonly RunningTimelineInfo[];
  /** The last ended timelines, oldest first, at most 16. */
  readonly ended: readonly EndedTimelineInfo[];
};

/**
 * One key of a keyframe track in `defineMotion`: where on the track it sits (`at`, 0..1 of
 * `transition.ms`), the curve of the segment that ends on it (default `"inOut"`) and the pose.
 * `dx` and `dy` are offsets from the rest pose in reference units; `rotation` (radians), `scale`,
 * `scaleX`, `scaleY` and `alpha` are absolute. `scaleX` and `scaleY` stretch one axis on top of `scale`; a view
 * that sets neither rests at 1. A field the key leaves out holds the previous key's value.
 *
 * An enter walk starts on the first key and ends on the rest pose at `at: 1`; an exit walk starts
 * where the view is and ends on the last key, the pose the element leaves in.
 *
 * In a loop (`loop: { track }`) every Transform field is an offset added to the rest pose: `dx`, `dy`, `rotation`,
 * `scale`, `scaleX` and `scaleY` (`scale: 0.05` grows a scale-1 view to 1.05, `scaleX: 0.05` widens it alone). `alpha`
 * stays absolute. The loop stands on its first key until that key's `at`, and its last key repeats its first one.
 *
 * @example
 * ```ts
 * // A popup board at 42 % of its swing: 14 u below its rest, tilted 5°, slightly larger.
 * const key: MotionKeyframe = { at: 0.42, ease: "out", Transform: { dy: 14, rotation: 0.087, scale: 1.04 } };
 * // A ribbon at 65 % of its unfurl: 8 % wider than its rest, as tall as it rests.
 * const unfurl: MotionKeyframe = { at: 0.65, Transform: { scaleX: 1.08 } };
 * ```
 */
export type MotionKeyframe = {
  readonly at: number;
  readonly ease?: Ease;
  readonly Transform?: {
    readonly dx?: number;
    readonly dy?: number;
    readonly rotation?: number;
    readonly scale?: number;
    readonly scaleX?: number;
    readonly scaleY?: number;
  };
  readonly Shape?: { readonly alpha?: number };
  readonly Sprite?: { readonly alpha?: number };
  readonly NineSlice?: { readonly alpha?: number };
};

/**
 * The value of the `Frames` component: a frame loop that lives as long as its entity. `keys` and
 * `fps` mean what they mean on the `frames` step; `loop: false` stops on the last key and
 * `playing: false` holds the key on the screen. A new `keys` array restarts at key 0, the same
 * array keeps its phase.
 *
 * @example
 * ```ts
 * const spin: FramesValue = { keys: ["items.coin-0", "items.coin-1"], fps: 12, loop: true, playing: true };
 * ```
 */
export type FramesValue = {
  keys: readonly string[];
  fps: number;
  loop: boolean;
  playing: boolean;
};

/**
 * Where the `Frames` loop of one entity stands. `keys` is the array last seen, for the restart
 * check; `index` is the key the clock last landed on, `-1` before the first one; `written` is
 * false while that key still has to reach the sprite.
 */
export type FrameLoop = {
  keys: readonly string[];
  elapsed: number;
  index: number;
  written: boolean;
};

/**
 * anim plugin config. The timings live in the steps and in `defineMotion`, not here: a
 * choreography that reads its duration from a config cannot be read as text.
 *
 * @example
 * ```ts
 * createApp({ plugins: [...screen], pluginConfigs: { anim: { maxTracks: 500, reducedMotion: true } } });
 * ```
 */
export type Config = {
  /** Dev guard: one warning each time the running track count rises past this number. */
  maxTracks: number;
  /**
   * Start value of reduced motion: every track but a loop takes 0 ms and every loop stands on
   * its first key. `app.anim.setReducedMotion(on)` switches it while the game runs.
   */
  reducedMotion: boolean;
};

/**
 * anim plugin state: the one track table, the field bookkeeping of the retarget policy and the
 * offsets accumulator, the running timelines and the animation registry.
 */
export type State = {
  /** The one track table: the running tracks by id, over `trackList`. Start order is advance order. */
  tracks: TrackTable;
  /**
   * The tracks of the table in start order, as a dense list the frame step walks by index. An ended
   * track stays in it until the next frame step drops it.
   */
  trackList: Track[];
  /** Ids of tracks and timelines. */
  nextId: number;
  /** `"<entity>:<component>:<field>"` to the id of the absolute track that drives the field. */
  owner: Map<string, number>;
  /**
   * Per field key, the delta each additive track contributes, in a one-number cell per track that
   * a frame writes in place.
   */
  offsets: Map<string, Map<number, Float64Array>>;
  /**
   * Per field key, the value the offsets are added to, in a one-number cell a frame writes in
   * place. Dropped when no track drives the field.
   */
  bases: Map<string, Float64Array>;
  /**
   * Per entity, its running additive tracks. `offsetsOf` of the driver reads it, so the cost of
   * one answer is the loops of that entity and not every track of the game.
   */
  additive: Map<Entity, Set<Track>>;
  /** The running timelines, by id. */
  timelines: Map<number, RunningTimeline>;
  /**
   * The timelines in start order, as a dense list the frame step walks by index. An ended timeline
   * stays in it until the next frame step drops it.
   */
  timelineList: RunningTimeline[];
  /**
   * The ring of the last 16 ended timelines. Its 16 records are made with the state and written
   * in place at every end, never replaced.
   */
  ended: EndedRecord[];
  /** The ring slot the next end writes, 0..15. */
  endedNext: number;
  /** How many slots of the ring hold a real record, 0..16. */
  endedCount: number;
  /** The `animations` of every feature, read in `onStart`. */
  registry: Map<string, AnyAnimationDefinition>;
  /** `onMark` subscribers, in subscription order. */
  markListeners: Set<MarkListener>;
  /** Counter of the frame steps. A track born in the running step is not advanced by it. */
  frame: number;
  /**
   * The length of the dense track list when the last frame step left it: a track at this index or past it was born
   * after that step, and `sampleBorn` writes its first sample before the frame is drawn (F241).
   */
  bornFrom: number;
  /** True while the track count is over `maxTracks`, so the warning is one per crossing. */
  overMaxTracks: boolean;
  /** The animations already warned for a looping `frames` step that blocks the rest of a `sequence` (dev). */
  warnedLoops: Set<string>;
  /** The records of the tracks the frame step dropped, by slot count, kept for the next start (F244 В, `tween/pool.ts`). */
  freeTracks: Track[][];
  /** The one-number cells the bases and offsets gave back, kept for the next ones (F244 В, `tween/pool.ts`). */
  freeCells: Float64Array[];
  /**
   * `[0]`: the bases let go and kept absent in their table; `[1]`: the owner entries at id 0. The frame step drops
   * them once either reaches 512 (`tween/cells.ts`).
   */
  absent: Int32Array;
  /** The live reduced-motion switch. The frozen `Config.reducedMotion` only seeds it. */
  reducedMotion: boolean;
  /**
   * The live `Time` object `time` hands the frame step, one object written in place every frame: the grid of the tracks
   * with `every` reads `elapsed` off it, a number read with no allocation. `undefined` before the first frame step and
   * after the stop, when the grid reads game time 0.
   */
  gameTime: Readonly<Time> | undefined;
  /** How many filed tracks rest between two runs of their `every` now; `active()` leaves them out. */
  resting: number;
  /** Remover of `world.projection.setDriver`. */
  removeDriver: (() => void) | undefined;
  /** Remover of `time.onFrame("animate")`. */
  offFrame: (() => void) | undefined;
  /** Remover of the world system that samples the tracks born since the step (F241). */
  offSample: (() => void) | undefined;
  /** Remover of the world system that samples the tracks the enter hooks of phase `layout` started (F241). */
  offPose: (() => void) | undefined;
  /** Remover of `flow.fx.handle("play")`. */
  offPlay: (() => void) | undefined;
  /** Bound in `onInit`, so the teardown context can end everything with the state alone. */
  finishAll: (() => void) | undefined;
  /** One loop per entity that carries `Frames`, kept by the two world hooks. */
  frameLoops: Map<Entity, FrameLoop>;
  /** How many running `frames` steps write this entity now. Its loop writes nothing above 0. */
  framesHeld: Map<Entity, number>;
  /**
   * Per entity that carries `Frames`, the remover of its `world.projection.mute` on
   * `Sprite.texture`: the loop owns that field, so a projection never corrects it back.
   */
  frameMutes: Map<Entity, () => void>;
  /** Removers of the `onAdded` and `onRemoved` hooks on `Frames`. */
  offFrames: Array<() => void>;
  /**
   * The renderer's `sync.loopsHeld`, bound in `onStart`: an endless loop of an entity it answers true for writes
   * nothing while its clock runs on (spec 22 O9), told what the loop reveals (spec 26 R1.7). `undefined` before the
   * start and after the stop: nothing is held.
   */
  loopsHeld: SyncApi["loopsHeld"] | undefined;
};

/**
 * anim plugin API, `app.anim`: play a choreography, end everything, count what runs and listen
 * to the marks. A choreography may spawn temporary entities; they live exactly as long as its
 * timeline.
 *
 * @example
 * ```ts
 * // A choreography runs in game time: two frames of 50 ms play the 100 ms slide of a card.
 * const deliverOrder = defineAnimation("orders.deliver", { slots: { card: type<Target>() },
 *   build: ({ card }) => sequence(tween(card, Transform, { x: 100 }, { ms: 100 }), mark("done")) });
 * app.anim.play(deliverOrder, { card: { projection: "board.items", key: "a" } });
 * app.time.step(50); // app.anim.active() is 1: the card slides
 * app.time.step(50); // app.anim.active() is 0: the card rests at x 100
 * ```
 */
export type AnimApi = {
  /**
   * Builds the step tree of an animation with the given targets and starts it. The tree runs
   * from the next frame step on, in game time, so `time.setScale` and a pause apply to it. `at`
   * inside `build` answers where a target rests in root space, even inside a scaled slot. A
   * `tween` with `space: "root"` lands a hosted view on such a pose: a board item inside the board
   * slot flies onto an order card of the HUD.
   *
   * @param animation - What `defineAnimation` returned.
   * @param slots - One target, or a list of targets, per declared slot.
   * @returns The handle of the running timeline.
   * @throws {Error} When the tree spawns one id twice.
   * @example
   * ```ts
   * // The player delivers order card "a": it slides to x 100 in 100 ms, then reaches "done".
   * const deliverOrder = defineAnimation("orders.deliver", { slots: { card: type<Target>() },
   *   build: ({ card }) => sequence(tween(card, Transform, { x: 100 }, { ms: 100 }), mark("done")) });
   * const handle = app.anim.play(deliverOrder, { card: { projection: "board.items", key: "a" } });
   * app.time.step(100);
   * handle.marks(); // ["done"], and handle.done resolves
   * ```
   */
  play<Tags extends SlotTags>(
    animation: AnimationDefinition<Tags>,
    slots: SlotValues<Tags>
  ): PlayHandle;

  /**
   * Ends every track and every timeline now: each writes its exact target, the marks of a
   * running timeline are jumped in tree order, every entity a timeline spawned is despawned and
   * every pending `done` resolves.
   *
   * @example
   * ```ts
   * // A /control tool skips the delivery mid-flight: the card lands on x 100 at once.
   * const deliverOrder = defineAnimation("orders.deliver", { slots: { card: type<Target>() },
   *   build: ({ card }) => sequence(tween(card, Transform, { x: 100 }, { ms: 100 }), mark("done")) });
   * app.anim.play(deliverOrder, { card: { projection: "board.items", key: "a" } });
   * app.time.step(50);
   * app.anim.finishAll(); // app.anim.active() is 0
   * ```
   */
  finishAll(): void;

  /**
   * How many tracks are in the table, the delayed ones and the running loops included. A loop
   * never ends by itself, so a screen at rest counts one track per loop lane it shows. A `Frames`
   * component is not a track: a spinning coin counts nothing. A track with `every` that rests
   * between its runs is not counted.
   *
   * @returns The number of running tracks.
   * @example
   * ```ts
   * // The assertion every motion test ends with: the screen came to rest.
   * const deliverOrder = defineAnimation("orders.deliver", { slots: { card: type<Target>() },
   *   build: ({ card }) => sequence(tween(card, Transform, { x: 100 }, { ms: 100 }), mark("done")) });
   * app.anim.play(deliverOrder, { card: { projection: "board.items", key: "a" } });
   * app.time.step(100);
   * app.anim.active(); // 0
   * ```
   */
  active(): number;

  /**
   * What plays now and what ended last: every running timeline with the targets it was played
   * with, and the last 16 that ended with the reason of each end. Every call builds new plain
   * objects and copies `entities` and `marks`; `slots` is the very object `play` received, so do
   * not mutate it. A reader pays for the copies, the frame step does not. Stopping the app empties
   * the ring.
   *
   * @returns The running timelines in start order and the ended ones, oldest first.
   * @example
   * ```ts
   * // A test asks what the delivery did, one frame in and at its end.
   * const deliverOrder = defineAnimation("orders.deliver", { slots: { card: type<Target>() },
   *   build: ({ card }) => sequence(tween(card, Transform, { x: 100 }, { ms: 100 }), mark("done")) });
   * app.anim.play(deliverOrder, { card: { projection: "board.items", key: "a" } });
   * app.time.step(50);
   * app.anim.timelines().running[0]?.animation; // "orders.deliver"
   * app.time.step(50);
   * app.anim.timelines().running; // []
   * app.anim.timelines().ended[0]?.reason; // "ended"
   * ```
   */
  timelines(): TimelinesSnapshot;

  /**
   * Whether reduced motion is on. It starts at `Config.reducedMotion` and `setReducedMotion`
   * switches it.
   *
   * @returns True while every new track takes 0 ms and every loop stands on its first key.
   * @example
   * ```ts
   * // A settings popup shows the switch as the player left it.
   * app.anim.reducedMotion(); // false: the start value of Config.reducedMotion
   * ```
   */
  reducedMotion(): boolean;

  /**
   * Switches reduced motion. While it is on, every track started from then on takes 0 ms: enter
   * and exit, state changes, change and settle motions, drag returns and timeline tweens land on
   * their target at the next frame, and their marks and sounds still fire. Every loop stands on
   * its first key, a running one at once. Tracks already running keep their length. A `Frames`
   * loop stops on the frame it shows and walks on from that frame when the switch goes off.
   *
   * @param on - True for less motion, false for the full motion.
   * @example
   * ```ts
   * // The player turns on "Less motion" in the settings popup.
   * app.anim.setReducedMotion(true);
   * app.anim.reducedMotion(); // true: a popup opened now stands in its rest pose next frame
   * ```
   */
  setReducedMotion(on: boolean): void;

  /**
   * Registers a listener called for every mark a timeline reaches, next to the `anim:mark`
   * event. A listener that throws is logged and the listeners after it still run.
   *
   * @param fn - Called with the animation id and the mark name.
   * @returns The remover; calling it twice is a no-op.
   * @example
   * ```ts
   * // A test waits for the "done" mark instead of counting frames.
   * const ping = defineAnimation("fx.ping", { slots: {}, build: () => sequence(wait(100), mark("done")) });
   * const reached: string[] = [];
   * app.anim.onMark((animation, name) => reached.push(`${animation}:${name}`));
   * app.anim.play(ping, {});
   * app.time.step(100); // reached: ["fx.ping:done"]
   * ```
   */
  onMark(fn: MarkListener): () => void;

  /**
   * Swaps a registered animation for a new definition of the same id. The dev hot swap of `ui`
   * calls it when a saved `animations.ts` exports one. The next `play` effect of a node builds
   * the new definition; a timeline that runs now keeps the tree it was built with.
   *
   * @param definition - The new definition; its id names the animation it replaces.
   * @throws {Error} When no feature registered an animation with that id.
   * @example
   * ```ts
   * // The ui hot swap: a save of `board/animations.ts` brings a bigger merge burst.
   * const mergeBurst = defineAnimation("board.mergeBurst", { slots: { cell: type<Target>() },
   *   build: ({ cell }) => tween(cell, Transform, { scale: 1.4 }, { ms: 300 }) });
   * ctx.require(animPlugin).replace(mergeBurst);
   * // A node then runs fx(play(mergeBurst, { cell: { projection: "board.items", key: "i3" } })):
   * // the play effect builds the new tree, and item i3 grows to scale 1.4 in 300 ms.
   * ```
   */
  replace(definition: AnyAnimationDefinition): void;
};

/**
 * What a system may do with anim, read with `res(AnimPlayer)`: play. A system that needs more
 * than play is a plugin. Play on a change, never on every frame: keep the handle in a resource, or
 * take away the tag that asked for the play.
 *
 * @example
 * ```ts
 * // A fresh item pops once: the system plays, then takes the Fresh tag away.
 * const popIn = system({ name: "popIn", phase: "input", query: [Fresh], run: (items, { world, res }) => {
 *   for (const [entity] of items) {
 *     res(AnimPlayer).play(pop, { thing: entity });
 *     world.untag(entity, Fresh);
 *   }
 * } });
 * ```
 */
export type AnimPlayerValue = {
  /**
   * Plays an animation from a system, the way `app.anim.play` does. The registered animation of
   * `animation.id` wins when a feature brought one, so a hot swap reaches the system. Played from
   * phase `input`, the tree moves in `animate` of the same frame; from a later phase it moves
   * from the next frame.
   *
   * @param animation - What `defineAnimation` returned.
   * @param slots - One target, or a list of targets, per declared slot.
   * @returns The handle: `cancel()`, `finish()`, `active()`, `done`, `marks()`.
   * @throws {Error} Before `anim` started: `[game] AnimPlayer is not ready: anim has not started.`
   * @example
   * ```ts
   * const lift = defineAnimation("look.hover", { slots: { thing: type<Target>() },
   *   build: ({ thing }) => tween(thing, Transform, { scale: 1.1 }, { ms: 100 }) });
   * // Inside a system of phase "input": entity 1048576 is the item under the pointer.
   * const handle = res(AnimPlayer).play(lift, { thing: 1_048_576 });
   * handle.active(); // true until the lift lands 100 ms later, then false
   * ```
   */
  play<Tags extends SlotTags>(
    animation: AnimationDefinition<Tags>,
    slots: SlotValues<Tags>
  ): PlayHandle;
};

/**
 * Resolved dependency APIs. `renderer` is not among them: `anim` writes its `Sprite` and reads
 * its `Transform` through the component objects, which are plain data, composes the root pose
 * of `at` with the pure `rootPoseOf` of `renderer/sync/pose.ts`, and turns the target of a
 * `tween` in `space: "root"` local with the pure `localPoseOf` of the same module.
 */
export type Deps = { time: TimeApi; flow: FlowApi; world: WorldApi };

/**
 * What the kernel context offers before the deps are attached.
 *
 * `index.ts` writes `events` with an annotated `register` (core spec `14-EVENT-REGISTRATION.md`
 * row 8), so the own events reach the context the kernel hands the factories and `emit` is the
 * kernel's own, anim-typed one. No member of the context is cast.
 */
export type KernelSlice = PluginCtx<Config, State, Events> & {
  readonly global: object;
  readonly log: Log.LogApi;
  readonly require: Require;
};

/**
 * Domain context of the anim plugin: the kernel slice and the three resolved dependencies.
 */
export type AnimCtx = KernelSlice & { readonly deps: Deps };

export type {
  Cursor,
  ErasedFields,
  ExternalPlayer,
  FxStep,
  HapticDescriptor,
  HapticKind,
  PlayDescriptor,
  RunningTimeline,
  SfxDescriptor,
  Step,
  StopSfxDescriptor,
  TimelineRuntime
} from "./timeline/types";
export type { StepMotion, Track } from "./tween/types";
