/**
 * @file anim/tween — type definitions of the one track table: what a track holds while it runs
 * and the handle a caller drives it with.
 */
import type { AnyComponent } from "../../world/ecs/types";
import type { Ease, Entity, MotionHandle, TrackSegment } from "../../world/types";

/**
 * One running track: the numeric fields of one component of one entity moving from the values
 * read at the end of the delay to the exact target, straight or through keyframe segments. A
 * track with repeats walks again from its first segment each time a run ends. Once the frame step
 * dropped an ended track, its record is kept and written again by a later start of as many slots
 * (`pool.ts`), so every start gets a new `id`, and a handle answers only while the id is its own.
 */
export type Track = {
  /** Unique per start: a record reused by a later track gets a new one. */
  id: number;
  entity: Entity;
  component: AnyComponent;
  /**
   * The target fields, every one the track started with: a field a newer absolute track took over stays here and is
   * dead by its slot (`live`). A frame reads the slots (`names`, `targets`, `live`) instead.
   */
  to: Record<string, number>;
  /**
   * The key of the owner, bases and offsets tables per field, built once when the track starts.
   * It keeps a field `to` lost, which nothing reads again.
   */
  keys: Record<string, string>;
  ms: number;
  ease: Ease;
  delayMs: number;
  /**
   * `[0]`: the milliseconds the track has run, its delay included; `[1]`: the normalised time of
   * the write that runs. Cells and not fields, so a frame writes them in place: a double stored in
   * an object field is a new heap number.
   */
  readonly clock: Float64Array;
  /**
   * The time between the starts of two runs of a track with `every`, in ms of game time; `0` for a track without. Its
   * runs start on the shared grid `k × every + offset`, the offset its `delayMs` taken modulo `every`.
   */
  every: number;
  /**
   * True while a track with `every` waits for its next run: it writes nothing and `active()` does not count it. Only
   * `setResting` (`advance.ts`) changes it, so the count of the state follows every change.
   */
  resting: boolean;
  /**
   * `[0]`: the game time the next run of a track with `every` starts at; `[1]`: the game time the running run
   * started at. A view of the record's shared buffer, like `clock`.
   */
  readonly wave: Float64Array;
  /** True once the start values are read, when the delay ends, never earlier. */
  begun: boolean;
  /** The target fields in slot order: every field `to` held when the track started. */
  names: readonly string[];
  /**
   * How many slots are still live: `names.length` at the start, one less for every field a
   * newer absolute track took. At 0 the track has nothing to drive and ends. The typed arrays
   * below (`clock` to `partialMoved`) are views of one shared buffer.
   */
  kept: number;
  /** The key of each slot: the strings of `keys`, by slot. */
  slotKeys: string[];
  /** The target of each slot. */
  readonly targets: Float64Array;
  /** The start value of each slot, read when the delay ends. */
  readonly starts: Float64Array;
  /** `1` while the track drives the slot, `0` once a newer absolute track took its field. */
  readonly live: Uint8Array;
  /** `1` for a slot the frame that runs moved: a write of only some fields reads it. */
  readonly moved: Uint8Array;
  /**
   * Per slot, the numbers of the write that runs: first what the slot contributes, then what the
   * field reads, the base plus every offset. Kept here so no number crosses a call boxed.
   */
  readonly values: Float64Array;
  /** `1` for a slot that is a colour field (`isColorField`): it mixes per channel and rounds (F219). */
  readonly colors: Uint8Array;
  /**
   * Per slot, the value this track last left in the field or found there, `NaN` while unknown: at
   * the start and while another writer holds the field. A frame whose value moved off it writes
   * without reading the field back.
   */
  readonly seen: Float64Array;
  muted: () => ReadonlySet<string>;
  additive: boolean;
  /** True for a track a timeline step advances by hand; the frame step leaves it alone. */
  driven: boolean;
  /** The frame step the track was born in. That step does not advance it a second time. */
  bornFrame: number;
  ended: boolean;
  /**
   * The keyframe segments the track walks over `ms`, or `undefined` for a straight track. A
   * segment without an ease runs on the track's `ease`.
   */
  segments: readonly TrackSegment[] | undefined;
  /**
   * The runs still to go after the one that plays: `0` for a track that runs once, `Infinity`
   * for a loop (`repeat: "forever"`), which never ends by itself.
   */
  repeatsLeft: number;
  /**
   * True while a loop stands on its first key and has written it: the hold writes once, and the
   * walk clears it, so the next hold writes the first key again.
   */
  held: boolean;
  /**
   * The fields an additive track skipped at its last write because another writer owned them.
   * When such a field is given back, the track adds to the value it finds there and not to the
   * base it kept. Empty for a track that owns its fields.
   */
  masked: Set<string>;
  /** Started with `reduced: "keep"`: reduced motion neither shortens nor holds it. */
  keep: boolean;
  /**
   * What the track writes that could show its view again, handed to `renderer.sync.loopsHeld` by an endless track
   * (spec 26 R1.7.4): `"alpha"`, `"place"` (where the view is or how large), `"both"`, or `undefined` for a write
   * that cannot (a tint, a fill colour). Computed once when the track is made.
   */
  reveals: "alpha" | "place" | "both" | undefined;
  /**
   * The patch the track writes when a frame moves every slot, one per track with every field of
   * `to` in it: a frame fills it in place instead of building one. A field the track lost keeps its
   * key here, set to `undefined`, and the track writes its patch of the moved fields from then on,
   * so the lost field is never written back.
   */
  patch: Record<string, unknown>;
  /**
   * The patch of a frame that moves only some fields (another writer holds one, or one stands
   * still): exactly the fields `partialMoved` flags, filled in place by the next frame that moves
   * the same ones and built again when they change, so a field the track lost, which never moves
   * again, is never in it. `undefined` until the first such frame.
   */
  partial: Record<string, unknown> | undefined;
  /** The `moved` flags `partial` was built for, by slot. */
  readonly partialMoved: Uint8Array;
};

/**
 * A motion handle that can also be advanced by hand: what the timeline cursor needs, so a track
 * born inside a frame step still consumes the remainder of that step's delta.
 */
export type StepMotion = MotionHandle & {
  /**
   * Advances the track by one delta.
   *
   * @param deltaMs - Milliseconds of game time to consume.
   * @returns The milliseconds left over past the end of the track.
   */
  advance(deltaMs: number): number;
};
