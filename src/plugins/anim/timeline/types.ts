/**
 * @file anim/timeline — type definitions: the step tree a choreography is, the cursor that walks
 * it and the runtime the cursor reaches the world through.
 */
import type { Json } from "../../model/types";
import type { AnyComponent, AnyComponentValue, ComponentType } from "../../world/ecs/types";
import type { Ease, Entity, ReducedMotion, TrackOptions, TrackSegment } from "../../world/types";
import type { StepMotion } from "../tween/types";
import type { SlotRecord, Target, TimelineEndReason } from "../types";
import type { HAPTIC_KINDS } from "./steps";

/**
 * The value of the component a step names, with its shape erased: the value type of
 * `AnyComponent`. A step is built against the real component, so `set(target, Sprite, patch)`
 * checks the patch; the step tree and the runtime then carry the component erased, which lets one
 * choreography mix components.
 *
 * @example
 * ```ts
 * const patch: ErasedFields = { texture: "hud.coin-gold" };
 * ```
 */
export type ErasedFields = AnyComponent extends ComponentType<infer Value> ? Value : never;

/**
 * A sound, owned by `anim` and handled by `audio`. It is a `flow` descriptor and a timeline step
 * at once: `fx(sfx("board.merge"))` in a node, or `sfx("board.merge")` inside a `sequence`. A
 * sound with an `id` is named: a second one with the same id fades the first out over `fadeMs`,
 * and `stopSfx(id)` stops it. The payload carries `id`, `fadeMs` and `loop` only when they were
 * given.
 *
 * @example
 * ```ts
 * const descriptor: SfxDescriptor = {
 *   kind: "sfx", payload: { key: "rain.room", bus: "sfx", id: "rain", loop: true }, cosmetic: true
 * };
 * ```
 */
export type SfxDescriptor = {
  readonly kind: "sfx";
  readonly payload: {
    readonly key: string;
    readonly bus: string;
    /** Name of the sound: one sound per id plays, and `stopSfx(id)` stops it. */
    readonly id?: string;
    /** Fade of the sound with the same id this one replaces; `audio`'s `sfxFadeMs` when absent. */
    readonly fadeMs?: number;
    /** The sound loops until `stopSfx(id)` or until its scene leaves; set only with an `id`. */
    readonly loop?: true;
  };
  readonly cosmetic: true;
  /** Never set: `await fx(sfx(...))` resolves nothing. */
  readonly $result?: () => void;
};

/**
 * Stops the named sound an `sfx(key, { id })` started, owned by `anim` and handled by `audio`.
 * Like `sfx` it is a descriptor and a timeline step at once; an id nothing plays is silent.
 *
 * @example
 * ```ts
 * const descriptor: StopSfxDescriptor = {
 *   kind: "stopSfx", payload: { id: "voice", fadeMs: 200 }, cosmetic: true
 * };
 * ```
 */
export type StopSfxDescriptor = {
  readonly kind: "stopSfx";
  readonly payload: {
    readonly id: string;
    /** Fade-out of the sound; `audio`'s `sfxFadeMs` when absent. */
    readonly fadeMs?: number;
  };
  readonly cosmetic: true;
  /** Never set: `await fx(stopSfx(...))` resolves nothing. */
  readonly $result?: () => void;
};

/**
 * One haptic tick a device can play: the impact, selection and notification families of Tauri.
 * `HAPTIC_KINDS` lists the same seven at runtime.
 *
 * @example
 * ```ts
 * const kind: HapticKind = "success";
 * ```
 */
export type HapticKind = (typeof HAPTIC_KINDS)[number];

/**
 * A haptic tick, owned by `anim` and handled by `platform`. Like `sfx` it is a descriptor and a
 * timeline step at once.
 *
 * @example
 * ```ts
 * const descriptor: HapticDescriptor = {
 *   kind: "haptic", payload: { kind: "light" }, cosmetic: true
 * };
 * ```
 */
export type HapticDescriptor = {
  readonly kind: "haptic";
  readonly payload: { readonly kind: HapticKind };
  readonly cosmetic: true;
  /** Never set: `await fx(haptic(...))` resolves nothing. */
  readonly $result?: () => void;
};

/**
 * The three descriptors `anim` owns. As a step, the descriptor is dispatched through
 * `flow.fx.dispatch` when the step is reached; a kind nobody handles is silent.
 *
 * @example
 * ```ts
 * const step: FxStep = { kind: "haptic", payload: { kind: "light" }, cosmetic: true };
 * ```
 */
export type FxStep = SfxDescriptor | StopSfxDescriptor | HapticDescriptor;

/**
 * The descriptor `play(animation, slots)` builds. The payload names the animation, so the
 * handler resolves the definition from the registry instead of carrying a function.
 *
 * @example
 * ```ts
 * const descriptor: PlayDescriptor = {
 *   kind: "play",
 *   payload: { animation: "hud.coinsFly", slots: { from: { projection: "hud", key: "coins" } } },
 *   cosmetic: true
 * };
 * ```
 */
export type PlayDescriptor = {
  readonly kind: "play";
  readonly payload: { readonly animation: string; readonly slots: Json };
  readonly cosmetic: true;
  /** Never set: `await fx(play(...))` resolves nothing. */
  readonly $result?: () => void;
};

/**
 * One step of a choreography: plain frozen data with no callback inside, so a step tree can be
 * read, logged and compared. A `spawn` step carries the component values of a temporary entity,
 * made when the step is reached and despawned when the timeline ends.
 *
 * @example
 * ```ts
 * const step: Step = { kind: "wait", ms: 120 };
 * ```
 */
export type Step =
  | { readonly kind: "sequence"; readonly steps: readonly Step[] }
  | { readonly kind: "parallel"; readonly steps: readonly Step[] }
  | { readonly kind: "wait"; readonly ms: number }
  | { readonly kind: "mark"; readonly name: string }
  | {
      readonly kind: "tween";
      readonly target: Target;
      readonly component: AnyComponent;
      readonly to: Readonly<Record<string, number>>;
      readonly ms: number;
      readonly ease: Ease;
      readonly delayMs: number;
      readonly additive: boolean;
      /** `"root"`: the `Transform` fields are a root pose, turned local when the track starts. */
      readonly space: "local" | "root";
      /** `"keep"`: reduced motion plays the track as written; `"cut"` lands it at once. */
      readonly reduced: ReducedMotion;
      /**
       * The keyframe segments the track walks over `ms`, frozen; only on a step built with them.
       * In the root space each segment's target is turned local when the track starts, like `to`.
       */
      readonly segments?: readonly TrackSegment[];
      /**
       * The runs after the first one, or `"forever"` for a step that never ends by itself; only on
       * a step built with it.
       */
      readonly repeat?: number | "forever";
      /**
       * With `repeat: "forever"`, the ms of game time from the start of one run to the start of
       * the next, on the grid every track shares; only on a step built with it.
       */
      readonly every?: number;
    }
  | {
      readonly kind: "set";
      readonly target: Target;
      readonly component: AnyComponent;
      readonly patch: Readonly<ErasedFields>;
    }
  | {
      readonly kind: "frames";
      readonly target: Target;
      readonly keys: readonly string[];
      readonly fps: number;
      readonly loop: boolean;
    }
  | {
      readonly kind: "spawn";
      readonly id: string;
      readonly components: readonly AnyComponentValue[];
      readonly layer: string;
      readonly order: number;
    }
  | FxStep
  | { readonly kind: "use"; readonly id: string; readonly step: Step };

/**
 * Reserved for Spine and the other external players: `external` throws, and this is the shape it
 * would take. Exported as a type only.
 *
 * @example
 * ```ts
 * const player: ExternalPlayer = { name: "spine", play: () => undefined };
 * ```
 */
export type ExternalPlayer = { readonly name: string; play(clip: string): unknown };

/**
 * Where one step of a running timeline stands. One mutable record per step of the tree, built
 * when the timeline starts.
 */
export type Cursor = {
  readonly step: Step;
  readonly children: readonly Cursor[];
  /** Position in a `sequence`, and the last written key of a `frames` step. */
  index: number;
  /**
   * `[0]`: the consumed milliseconds of a `wait` or a `frames` step. A cell and not a field, so a
   * frame writes it in place: a double stored in an object field is a new heap number.
   */
  readonly clock: Float64Array;
  motion: StepMotion | undefined;
  started: boolean;
  ended: boolean;
  /** The entity a running `frames` step holds against its `Frames` loop, until the step ends. */
  held: Entity | undefined;
};

/**
 * What the cursor reaches the rest of the engine through. Injected, so `timeline` never imports
 * the run-time code of `tween` or of another plugin.
 */
export type TimelineRuntime = {
  /**
   * Resolves a target to an entity.
   *
   * @param target - The projection key, the entity or the spawned id a step names.
   * @param spawned - The spawn table of the timeline that asks; a spawned id resolves only there.
   * @returns The entity, or `undefined` when no live view, element or spawned entity holds it.
   */
  entityOf(target: Target, spawned?: ReadonlyMap<string, Entity>): Entity | undefined;

  /**
   * Spawns a temporary entity owned by `anim`. The timeline that spawned it despawns it when it
   * ends, whichever way it ends.
   *
   * @param components - The component values the entity starts with, `Layer` and `Order` included.
   * @returns The new entity.
   */
  spawn(components: readonly AnyComponentValue[]): Entity;

  /**
   * Reads a component of an entity, which is also the liveness check of a step.
   *
   * @param entity - The entity to read.
   * @param component - The component to read.
   * @returns The stored value, or `undefined`.
   */
  read(entity: Entity, component: AnyComponent): Readonly<ErasedFields> | undefined;

  /**
   * Writes a patch through `ecs.set`, so `changed()` sees it.
   *
   * @param entity - The entity to write.
   * @param component - The component to write.
   * @param patch - The fields to overwrite.
   */
  write(entity: Entity, component: AnyComponent, patch: Partial<ErasedFields>): void;

  /**
   * Turns the root-space target of a `tween` step into the local target under the entity's
   * parent, through `localPoseOf` of `renderer`.
   *
   * @param entity - The entity the step moves.
   * @param component - The component the step drives; only `Transform` is converted.
   * @param to - The numeric target fields, in root space.
   * @returns The target fields in the space of the entity's parent.
   */
  toLocal(
    entity: Entity,
    component: AnyComponent,
    to: Readonly<Record<string, number>>
  ): Record<string, number>;

  /**
   * Starts one track on the tween core.
   *
   * @param entity - The entity to animate.
   * @param component - The component to animate.
   * @param to - The numeric target fields.
   * @param options - Duration, easing, delay and the additive flag.
   * @returns The motion of the track, advanceable by hand.
   */
  start(
    entity: Entity,
    component: AnyComponent,
    to: Record<string, number>,
    options: TrackOptions
  ): StepMotion;

  /**
   * Hands a descriptor step to `flow.fx.dispatch`.
   *
   * @param descriptor - The `sfx` or `haptic` step that was reached.
   */
  dispatch(descriptor: FxStep): void;

  /**
   * Reports a mark: the event, the `onMark` listeners and the timeline's own list.
   *
   * @param animation - Id of the animation the mark belongs to.
   * @param name - Name of the mark.
   */
  mark(animation: string, name: string): void;

  /**
   * Lifts the idle frame rate, because something started to move.
   */
  wake(): void;

  /**
   * Claims the sprite of an entity for a running `frames` step: the `Frames` loop of the entity
   * writes nothing while any claim is open.
   *
   * @param entity - The entity the step writes.
   */
  holdFrames(entity: Entity): void;

  /**
   * Gives one claim back. At the last one the `Frames` loop writes its current key again on its
   * next step, so the sprite does not stay on the step's last key.
   *
   * @param entity - The entity the step wrote.
   */
  releaseFrames(entity: Entity): void;
};

/**
 * What the cursor functions carry down the tree: the runtime, the animation id marks are
 * reported under, the list of marks reached so far, the entities the timeline spawned, by id, and
 * the entities its key targets named when it started.
 */
export type CursorCtx = {
  /** The runtime of the frame step that walks the tree now. */
  rt: TimelineRuntime;
  /** Swapped for the nested id while a `use` step walks its tree, and set back after. */
  animation: string;
  readonly marks: string[];
  readonly spawned: Map<string, Entity>;
  /** The entities the key targets named when the timeline started, by target object. */
  readonly targets: ReadonlyMap<Target, Entity>;
};

/**
 * One running timeline: its cursor, the marks it reached, the entities it counts on, the entities
 * its key targets named at its start, the entities it spawned and despawns at its end, and the
 * resolver of its `done` promise.
 */
export type RunningTimeline = {
  readonly id: number;
  readonly animation: string;
  /** The slot values exactly as `play` received them, by reference: `timelines()` shows them. */
  readonly slots: SlotRecord;
  /** The frame count of anim (`State.frame`) when the timeline started. */
  readonly startFrame: number;
  readonly cursor: Cursor;
  readonly marks: string[];
  readonly entities: readonly Entity[];
  /** The entities its `{ projection, key }` targets named when it started, by target object. */
  readonly targets: ReadonlyMap<Target, Entity>;
  /** The entities its `spawn` steps made, by spawn id. Despawned when the timeline ends. */
  readonly spawned: Map<string, Entity>;
  readonly resolve: () => void;
  ended: boolean;
  /** The one cursor context of the timeline, made at its start and reused by every frame. */
  readonly cctx: CursorCtx;
};

/**
 * One slot of the ring of ended timelines. The sixteen records are made once with the state and
 * written in place at every end, so an end allocates no record. Private: the API answers
 * `EndedTimelineInfo` copies.
 */
export type EndedRecord = {
  timeline: number;
  animation: string;
  startFrame: number;
  endFrame: number;
  reason: TimelineEndReason;
};
