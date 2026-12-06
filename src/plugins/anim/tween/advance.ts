/**
 * @file anim/tween — the one track table: starting a track, the retarget policy per field, the
 * offsets accumulator of the additive tracks, the per-frame advance with its repeats and its waves
 * (`every`), reduced motion and the two ways out. Deterministic: a track's clock is the `delta` a
 * caller hands in; the grid of the waves is the game time of the frame (`state.gameTime`).
 */
import { isColorField, mixColor } from "../../renderer/color";
import { NineSlice, Shape, Sprite, Transform } from "../../renderer/components";
import { neutralOf } from "../../world/ecs/define";
import type { AnyComponent } from "../../world/ecs/types";
import { easeCell } from "../../world/projection/easing";
import { checkEvery } from "../../world/projection/every";
import type { Entity, TrackOptions, TrackSegment } from "../../world/types";
import { Animation, countPlaying } from "../components";
import type { AnimCtx } from "../types";
import {
  baseOf,
  baseOr,
  cellValue,
  claimOwner,
  deleteBase,
  ownerOf,
  pruneAbsent,
  releaseOwner,
  setBase,
  setOffset,
  sumOffsets
} from "./cells";
import { keyFor, releaseCell, releaseTrack, takeTrack } from "./pool";
import { slotCellsOf } from "./slots";
import type { StepMotion, Track } from "./types";

/**
 * The key one field of one component of one entity is booked under.
 *
 * @param entity - The entity.
 * @param component - Component name.
 * @param field - Field name.
 * @returns The key of the owner and offsets tables.
 * @example
 * ```ts
 * fieldKey(1_048_576, "Transform", "x"); // "1048576:Transform:x"
 * ```
 */
export function fieldKey(entity: Entity, component: string, field: string): string {
  return keyFor(entity, component, field);
}

/**
 * What the running additive tracks of one component of one entity add to each of its fields
 * right now: the offset of a loop. The `TweenDriver` seam hands it to `world`, which takes it off
 * the stored value before it compares a view with its rest pose. A field no additive track adds
 * to is left out.
 *
 * A field another writer owns keeps the offset of the last write of its track. That is what
 * stands in the field while the writer only holds it, and what the track adds again when the
 * field is given back. So a view the hand held still reads as home, and a view the hand put
 * somewhere reads as moved.
 *
 * @param actx - Domain context of the anim plugin.
 * @param entity - The entity to ask about.
 * @param component - The component to ask about.
 * @returns Field name to the sum of the offsets on it.
 */
export function addedOffsets(
  actx: AnimCtx,
  entity: Entity,
  component: AnyComponent
): Record<string, number> {
  const sums: Record<string, number> = {};

  // Only the additive tracks of this entity are walked: the world asks for every view it compares.
  for (const track of actx.state.additive.get(entity) ?? []) {
    if (track.component.componentName !== component.componentName) continue;

    for (let slot = 0; slot < track.names.length; slot++) {
      const field = track.names[slot];
      const key = track.slotKeys[slot];

      if (field !== undefined && key !== undefined) sums[field] = sumOffsets(actx, key);
    }
  }

  return sums;
}

/**
 * Files a new additive track under its entity, so `addedOffsets` finds it without a walk of the
 * whole track table.
 *
 * @param actx - Domain context of the anim plugin.
 * @param track - The additive track that starts.
 */
function fileAdditive(actx: AnimCtx, track: Track): void {
  const tracks = actx.state.additive.get(track.entity) ?? new Set<Track>();

  tracks.add(track);
  actx.state.additive.set(track.entity, tracks);
}

/**
 * Takes an ended additive track out of the table of its entity, and the entity with its last one.
 *
 * @param actx - Domain context of the anim plugin.
 * @param track - The track that ended.
 */
function unfileAdditive(actx: AnimCtx, track: Track): void {
  const tracks = actx.state.additive.get(track.entity);

  if (tracks?.delete(track) === true && tracks.size === 0) actx.state.additive.delete(track.entity);
}

/**
 * Reads the start values of a track, once, when its delay has ended. The base of a field an
 * additive track adds to is used, so an offset is never folded into a start value. With no offset
 * on the field the stored value is the truth: a pose written after the last track wrote stands
 * there, and it becomes the base (F127).
 *
 * @param actx - Domain context of the anim plugin.
 * @param track - The track that is about to write.
 * @param stored - The stored component value.
 */
function beginTrack(actx: AnimCtx, track: Track, stored: Readonly<Record<string, unknown>>): void {
  if (track.begun) return;

  track.begun = true;

  for (let slot = 0; slot < track.names.length; slot++) {
    const field = track.names[slot];
    const key = track.slotKeys[slot];

    if (track.live[slot] === 0 || field === undefined || key === undefined) continue;

    const base = baseOf(actx, key);
    const current = stored[field];
    // A field the value lacks starts from its neutral (`scaleX` is 1), else from the target: no jump.
    const read =
      typeof current === "number"
        ? current
        : (neutralOf(track.component, field) ?? track.targets[slot] ?? 0);

    // Only an offset stands between the field and its base; without one the field is read.
    if (base !== undefined && actx.state.offsets.has(key)) {
      track.starts[slot] = cellValue(base);
    } else {
      track.starts[slot] = read;
      setBase(actx, key, read);
    }
  }
}

/**
 * The value of a slot between two values at the eased time in `values[slot]`: a number mixed as
 * one, a colour per channel and rounded (F219), so white to grey passes only greys.
 *
 * @param track - The track, its eased time in `values[slot]`.
 * @param slot - The slot.
 * @param from - The value at eased time 0.
 * @param to - The value at eased time 1.
 * @returns The value of the slot now.
 */
function mixed(track: Track, slot: number, from: number, to: number): number {
  const t = track.values[slot] ?? 0;

  return track.colors[slot] === 1 ? mixColor(from, to, t) : from + (to - from) * t;
}

/**
 * Walks the keyframe segments of a track to its normalised time `clock[1]`, for one slot. Each
 * segment eases, with its own curve or the track's, from where the segment before left the
 * field; a segment that does not name the field holds it, and past the last segment the field
 * holds too. An additive walk starts at no offset, an absolute one at the start value. The value
 * lands in `values[slot]`.
 *
 * @param track - The track, with segments.
 * @param segments - Its segments, in order.
 * @param slot - The slot.
 */
function walkSlot(track: Track, segments: readonly TrackSegment[], slot: number): void {
  const values = track.values;
  const field = track.names[slot] ?? "";
  const fraction = track.clock[1] ?? 0;
  // An additive walk names offsets and starts at none; an absolute one starts at the start value.
  let from = track.additive ? 0 : (track.starts[slot] ?? 0);
  let fromAt = 0;

  // per frame: an indexed loop, no iterator.
  // eslint-disable-next-line unicorn/no-for-loop -- the hot path walks by index
  for (let index = 0; index < segments.length; index++) {
    const segment = segments[index];

    if (segment === undefined) continue;

    const target = segment.to[field] ?? from;

    if (fraction <= segment.at) {
      const span = segment.at - fromAt;

      values[slot] = span <= 0 ? 1 : (fraction - fromAt) / span;

      // On the key itself the value is the key's, exactly: no float drift from `from + Δ × 1`.
      if ((values[slot] ?? 0) >= 1) {
        values[slot] = target;

        return;
      }

      easeCell(segment.ease ?? track.ease, values, slot);
      values[slot] = mixed(track, slot, from, target);

      return;
    }

    from = target;
    fromAt = segment.at;
  }

  values[slot] = from;
}

/**
 * What one slot of a track contributes at its write: eased straight from the start to the target,
 * or along the keyframe segments, at the normalised time `clock[1]`; the exact target on the last
 * frame. An absolute track contributes the value, an additive one the offset over its origin: 0
 * for a keyframe walk of offsets, the start value for a straight track. The result lands in
 * `values[slot]`: the numbers of a frame live in the track's cells, so no number crosses a call
 * boxed.
 *
 * @param track - The track that writes.
 * @param slot - The slot.
 * @param final - True on the last frame, which reaches the exact target.
 */
function slotValue(track: Track, slot: number, final: boolean): void {
  const values = track.values;
  const segments = track.segments;
  const walksOffsets = track.additive && segments !== undefined;

  if (final) {
    values[slot] = track.targets[slot] ?? 0;
  } else if (segments === undefined) {
    const start = track.starts[slot] ?? 0;

    values[slot] = track.clock[1] ?? 0;
    easeCell(track.ease, values, slot);
    values[slot] = mixed(track, slot, start, track.targets[slot] ?? 0);
  } else {
    walkSlot(track, segments, slot);
  }

  if (track.additive && !walksOffsets)
    values[slot] = (values[slot] ?? 0) - (track.starts[slot] ?? 0);
}

/**
 * Tells whether another writer owns a field at this write, so the track leaves it alone. An
 * additive track remembers that it skipped the field: it has to find the value under it again
 * once the field is given back.
 *
 * @param track - The track that is about to write.
 * @param owned - The fields another writer owns now.
 * @param field - The field.
 * @returns True when the track must not write the field.
 */
function skipsOwned(track: Track, owned: ReadonlySet<string>, field: string): boolean {
  if (!owned.has(field)) return false;
  if (track.additive) track.masked.add(field);

  return true;
}

/**
 * How far a field may sit from the value the table last wrote into it and still count as
 * untouched by another writer. The same size as the rest tolerance of `world`.
 */
const UNTOUCHED = 1e-6;

/**
 * Books what an additive track adds to one field in this frame. On its first write after another
 * writer gave the field back it also moves the base of the field, when that writer moved the
 * field. While the field was owned, the track did not write it and the other writer put it where
 * it wanted, so the base the table kept is stale: a hand dragged a bobbing view away. The value
 * that stands in the field becomes what the base and the offsets add up to. So this write leaves
 * the field where it is, the track runs on from there, and a track that starts now to bring the
 * field home reads that value as its start. Without it the field would jump back to the old base
 * in one frame.
 *
 * A writer that only held the field left in it what the table last wrote: the base plus the
 * offsets as they stood. Then nothing moved the value under the track, and the base stays.
 *
 * @param actx - Domain context of the anim plugin.
 * @param track - The additive track.
 * @param slot - The slot of the field; `values[slot]` holds what the track adds to it now.
 * @param stored - The stored component value, before this write. Read only on a give-back.
 */
function addOffset(
  actx: AnimCtx,
  track: Track,
  slot: number,
  stored: Readonly<Record<string, unknown>>
): void {
  const key = track.slotKeys[slot] ?? "";
  const field = track.names[slot] ?? "";
  const written = baseOr(actx, key, 0) + sumOffsets(actx, key);

  setOffset(actx, key, track.id, track.values[slot] ?? 0);

  if (!track.masked.delete(field)) return;

  const left = stored[field];

  if (typeof left !== "number" || Math.abs(left - written) <= UNTOUCHED) return;

  setBase(actx, key, left - sumOffsets(actx, key));
}

/**
 * Books what one slot of a track contributes at this write, into the base of the field for an
 * absolute track or its offset for an additive one, then leaves in `values[slot]` what the field
 * reads now: the base plus every offset.
 *
 * @param actx - Domain context of the anim plugin.
 * @param track - The track that writes.
 * @param slot - The slot; `values[slot]` holds its contribution (`slotValue`).
 * @param stored - The stored component value, before this write.
 */
function bookSlot(
  actx: AnimCtx,
  track: Track,
  slot: number,
  stored: Readonly<Record<string, unknown>>
): void {
  const key = track.slotKeys[slot] ?? "";

  if (track.additive) addOffset(actx, track, slot, stored);
  else setBase(actx, key, track.values[slot] ?? 0);

  track.values[slot] = baseOr(actx, key, track.starts[slot] ?? 0) + sumOffsets(actx, key);
}

/**
 * Tells whether the value a track writes now moved off the one it last left in the field. An
 * unknown last value (`NaN`) never counts as moved: the field is read then.
 *
 * @param last - What the track last left in the field, `NaN` when unknown.
 * @param next - What it would write now.
 * @returns True when the two are known and differ.
 * @example
 * ```ts
 * movedOff(0.5, 0.75); // true
 * movedOff(Number.NaN, 0.75); // false
 * ```
 */
function movedOff(last: number, next: number): boolean {
  return !Number.isNaN(last) && !Number.isNaN(next) && last !== next;
}

/**
 * Tells whether a field already holds the value a track would write into it. Two NaN are the same
 * value, so a field that stands on NaN is not written again every frame. A value that is not a
 * number differs from every number.
 *
 * @param stored - What the field of the stored component holds.
 * @param next - What the track would write.
 * @returns True when writing `next` changes nothing.
 * @example
 * ```ts
 * same(0.6, 0.6); // true
 * same(Number.NaN, Number.NaN); // true
 * same("0.6", 0.6); // false
 * ```
 */
function same(stored: unknown, next: number): boolean {
  return stored === next || (Number.isNaN(stored) && Number.isNaN(next));
}

/**
 * Writes one frame of a track: the eased value for an absolute track, the contributed delta for
 * an additive one, and in both cases the base plus every offset of the field. A component the
 * entity no longer carries ends the track silently.
 *
 * An additive keyframe walk names offsets: it starts at no offset and each segment gives the
 * delta it adds over the base, so a loop keeps its shape whatever pose it started on. A straight
 * additive track still adds the way from its start value to its target.
 *
 * A field another writer owns is left alone. An additive track remembers that it skipped the
 * field, and adds to the value it finds there once the field is given back.
 *
 * A field whose value is the one the component holds is not written, and nothing is written when
 * no field changed, so a holding loop marks nothing changed. The bases and offsets are booked
 * every frame all the same.
 *
 * A frame that moves every field writes the track's own patch, filled in place. A frame that
 * leaves a field alone writes the track's patch of the fields it moves, kept for the next such
 * frame and built again only when the moved fields change, so no other field is written.
 *
 * @param actx - Domain context of the anim plugin.
 * @param track - The track to write, its normalised time in `clock[1]`.
 * @param final - True on the last frame, which writes the exact target.
 */
function writeFields(actx: AnimCtx, track: Track, final: boolean): void {
  const ecs = actx.deps.world.ecs;
  const stored = ecs.get(track.entity, track.component);

  if (stored === undefined) {
    endTrack(actx, track);

    return;
  }

  beginTrack(actx, track, stored);

  const owned = track.muted();
  // per frame: the slots of the track, its value cells and its own patch, all made when it
  // started; the numbers pass between the steps in `values`, so nothing new is made.
  const { names, live, moved, values, seen } = track;
  let count = 0;

  // eslint-disable-next-line unicorn/no-for-loop -- the slot indexes four arrays of the track
  for (let slot = 0; slot < names.length; slot++) {
    const field = names[slot];

    moved[slot] = 0;
    if (live[slot] === 0 || field === undefined) continue;

    if (skipsOwned(track, owned, field)) {
      // Another writer holds the field: what it holds is unknown again until it is read.
      seen[slot] = Number.NaN;
      continue;
    }

    slotValue(track, slot, final);
    bookSlot(actx, track, slot, stored);

    const next = values[slot] ?? 0;

    // per frame: a value that moved off the one this track last left in the field is written
    // without reading the field, which would box a number; a value that stands still is checked
    // against the field, so a writer that moved it in between is undone and a still field is not.
    if (!movedOff(seen[slot] ?? Number.NaN, next) && same(stored[field], next)) {
      seen[slot] = next;
      continue;
    }

    seen[slot] = next;
    moved[slot] = 1;
    count++;
  }

  if (count === 0) return;

  // The whole patch only when every slot moved: a slot a newer track took (`dropField`) keeps its key in the patch.
  const written = count === names.length ? track.patch : partialPatch(track);

  fillPatch(track, written);
  ecs.set(track.entity, track.component, written);
}

/**
 * Puts the values of the moved slots into a patch of the track: each moved field gets what the
 * frame left in `values` for it.
 *
 * @param track - The track that writes.
 * @param written - Its full patch, or its patch of the moved fields.
 */
function fillPatch(track: Track, written: Record<string, unknown>): void {
  const { names, moved, values } = track;

  // per frame: one indexed pass; a double written into the patch is the only box (budgets.ts).
  // eslint-disable-next-line unicorn/no-for-loop -- the slot indexes three arrays of the track
  for (let slot = 0; slot < names.length; slot++) {
    const field = names[slot];

    if (moved[slot] === 1 && field !== undefined) written[field] = values[slot] ?? 0;
  }
}

/**
 * The patch of a frame that moved only some of the fields of a track: the one the track keeps,
 * when the frame moved the same fields as the frame it was built for, otherwise a new one.
 *
 * @param track - The track that writes, its `moved` flags set by this frame.
 * @returns The patch of exactly the moved fields; their values are filled after.
 */
function partialPatch(track: Track): Record<string, unknown> {
  const { moved, partialMoved, partial } = track;

  if (partial === undefined) return keepPartial(track);

  // per frame: the same fields as last time keep the patch, so a hand that holds a field costs no object.
  // eslint-disable-next-line unicorn/no-for-loop -- the slot indexes two arrays of the track
  for (let slot = 0; slot < moved.length; slot++) {
    if (moved[slot] !== partialMoved[slot]) return keepPartial(track);
  }

  return partial;
}

/**
 * Builds the patch of the fields the frame moved and keeps it on the track, with the `moved`
 * flags it was built for. Runs only when the moved fields change.
 *
 * @param track - The track that writes.
 * @returns The new patch, its values still to fill.
 */
function keepPartial(track: Track): Record<string, unknown> {
  const built: Record<string, unknown> = {};

  for (let slot = 0; slot < track.names.length; slot++) {
    const field = track.names[slot];

    if (track.moved[slot] === 1 && field !== undefined) built[field] = 0;
  }

  track.partialMoved.set(track.moved);
  track.partial = built;

  return built;
}

/**
 * Releases the field bookkeeping of a track that is ending: the fields it owned, its own offsets
 * and the base of a field nothing drives any more.
 *
 * @param actx - Domain context of the anim plugin.
 * @param track - The track that ends.
 * @param stored - The stored component value, or `undefined` when the entity no longer carries it.
 * @returns The fields whose last additive track just left and that stand off their base, with
 *   the base to write them back to; `undefined` when no field has to be written.
 */
function releaseFields(
  actx: AnimCtx,
  track: Track,
  stored: Readonly<Record<string, unknown>> | undefined
): Record<string, number> | undefined {
  const owned = track.muted();
  let clean: Record<string, number> | undefined;

  // Per ended track: an indexed walk of its live slots; a slot a newer track took is that track's.
  for (let slot = 0; slot < track.names.length; slot++) {
    const field = track.names[slot];
    const key = track.slotKeys[slot];

    if (track.live[slot] === 0 || field === undefined || key === undefined) continue;

    const base = baseOf(actx, key);

    if (ownerOf(actx, key) === track.id) releaseOwner(actx, key);

    if (
      dropOffset(actx, track, key) &&
      base !== undefined &&
      stored !== undefined &&
      !owned.has(field) &&
      !same(stored[field], cellValue(base))
    ) {
      clean ??= {};
      clean[field] = cellValue(base);
    }

    if (ownerOf(actx, key) === undefined && !actx.state.offsets.has(key)) deleteBase(actx, key);
  }

  return clean;
}

/**
 * Drops the offset an ending track adds to one field and gives its cell back.
 *
 * @param actx - Domain context of the anim plugin.
 * @param track - The track that ends.
 * @param key - The field key.
 * @returns True when it was the field's last offset: the field stands on its base alone now.
 */
function dropOffset(actx: AnimCtx, track: Track, key: string): boolean {
  const offsets = actx.state.offsets.get(key);
  const offset = offsets?.get(track.id);

  if (offsets === undefined || offset === undefined) return false;

  releaseCell(actx.state, offset);
  offsets.delete(track.id);

  if (offsets.size > 0) return false;

  actx.state.offsets.delete(key);

  return true;
}

/**
 * Takes a track out of the table: it releases the fields it owned, drops its offsets, writes a
 * field whose last additive track just left once more without offsets, when it stands off its
 * base, and counts `Animation` down.
 *
 * @param actx - Domain context of the anim plugin.
 * @param track - The track that ends.
 */
function endTrack(actx: AnimCtx, track: Track): void {
  if (track.ended) return;

  track.ended = true;
  setResting(actx, track, false);
  actx.state.tracks.ended();
  if (track.additive) unfileAdditive(actx, track);

  const ecs = actx.deps.world.ecs;
  const clean = releaseFields(actx, track, ecs.get(track.entity, track.component));

  if (clean !== undefined) ecs.set(track.entity, track.component, clean);

  countPlaying(ecs, track.entity, -1);
  if (actx.state.tracks.size <= actx.config.maxTracks) actx.state.overMaxTracks = false;
}

/**
 * Drops one field from a track that lost it to a newer absolute writer. A track that loses every
 * field ends where it stands.
 *
 * @param actx - Domain context of the anim plugin.
 * @param track - The older owner.
 * @param field - The field the newer track took.
 */
function dropField(actx: AnimCtx, track: Track, field: string): void {
  const slot = track.names.indexOf(field);

  if (slot === -1 || track.live[slot] === 0) return;

  // Dead by slot: no key leaves `to` or the patch, so neither falls into dictionary mode. A track with a dead field
  // writes its patch of the moved fields only (`writeFields`), so the field the newer track took is never written back.
  track.live[slot] = 0;
  track.patch[field] = undefined;
  track.kept -= 1;
  if (track.kept === 0) endTrack(actx, track);
}

/**
 * Books every field of an absolute track and cancels the older owner of each, field by field: the
 * older owner drops the field as the walk reaches it, and ends with its last one.
 *
 * @param actx - Domain context of the anim plugin.
 * @param track - The new absolute track.
 */
function claimFields(actx: AnimCtx, track: Track): void {
  const { names, slotKeys } = track;

  // eslint-disable-next-line unicorn/no-for-loop -- the slot indexes two arrays of the track
  for (let slot = 0; slot < names.length; slot++) {
    const field = names[slot] ?? "";
    const key = slotKeys[slot] ?? "";
    const ownerId = ownerOf(actx, key);
    const older = ownerId === undefined ? undefined : actx.state.tracks.get(ownerId);

    claimOwner(actx, key, track.id);
    if (older !== undefined) dropField(actx, older, field);
  }
}

/**
 * Reports once each time the table grows past `maxTracks`, so a leak is visible in development
 * without one line per frame.
 *
 * @param actx - Domain context of the anim plugin.
 */
function warnIfCrowded(actx: AnimCtx): void {
  const tracks = actx.state.tracks.size;

  if (tracks <= actx.config.maxTracks) {
    actx.state.overMaxTracks = false;

    return;
  }

  if (actx.state.overMaxTracks) return;

  actx.state.overMaxTracks = true;
  actx.log.warn("anim:too-many-tracks", { tracks, maxTracks: actx.config.maxTracks });
}

/**
 * Opens a new frame step. A track born from here on is not advanced by this step a second time.
 *
 * @param actx - Domain context of the anim plugin.
 */
export function beginFrame(actx: AnimCtx): void {
  actx.state.frame += 1;
}

/**
 * The target of a new track: the fields the caller passed, plus every field a keyframe segment
 * names at the last value a segment gives it, so `claimFields` books the whole walk at once.
 *
 * @param to - The numeric target fields the caller passed.
 * @param segments - The keyframe segments of the track, if any.
 * @returns A new target record the track owns.
 * @example
 * ```ts
 * targetOf({ x: 10 }, [{ at: 0.5, to: { y: 50 } }, { at: 1, to: { x: 10 } }]); // { y: 50, x: 10 }
 * ```
 */
function targetOf(
  to: Record<string, number>,
  segments: readonly TrackSegment[] | undefined
): Record<string, number> {
  const target: Record<string, number> = {};

  for (const segment of segments ?? []) Object.assign(target, segment.to);

  return Object.assign(target, to);
}

/**
 * How many fields a target names.
 *
 * @param target - The target fields.
 * @returns The count.
 * @example
 * ```ts
 * fieldCount({ x: 1, y: 2 }); // 2
 * ```
 */
function fieldCount(target: Readonly<Record<string, number>>): number {
  let count = 0;

  // Per start: `for…in` reads the enum cache of the target's shape, no key array.
  for (const field in target) if (Object.hasOwn(target, field)) count++;

  return count;
}

/**
 * Tells whether a kept record's slots name the fields of a target, in its order.
 *
 * @param names - The slot names of the record.
 * @param target - The target fields of the track that starts.
 * @returns True when every slot names the target's field of its index.
 * @example
 * ```ts
 * sameNames(["x", "y"], { x: 1, y: 2 }); // true
 * ```
 */
function sameNames(names: readonly string[], target: Readonly<Record<string, number>>): boolean {
  let slot = 0;

  for (const field in target) {
    if (names[slot] !== field) return false;

    slot++;
  }

  return slot === names.length;
}

/**
 * A copy of a target, built field by field onto an empty object as the track table always built its records: so the
 * patch a frame fills has the shape whose number fields already hold boxes, and a double written into it is the one
 * box of the field (`budgets.ts`). A spread of the caller's literal would give it the literal's shape, whose fields
 * turn into in-place doubles, and every frame would box the number twice, once into the patch and once out of it.
 *
 * @param target - The target fields.
 * @returns A new record of the same fields and values.
 * @example
 * ```ts
 * fieldsOf({ x: 500, y: 300 }); // { x: 500, y: 300 }
 * ```
 */
function fieldsOf(target: Readonly<Record<string, number>>): Record<string, number> {
  const copy: Record<string, number> = {};

  return Object.assign(copy, target);
}

/**
 * A blank track record of one component with the slots of a target, made when no free record of its slot count is
 * kept. Every track is this one shape, so the frame step reads one hidden class; `fitTrack` writes the start.
 *
 * @param component - The component the track writes.
 * @param target - The target fields, which name the slots.
 * @returns The blank record, ended, of id 0.
 */
function blankTrack(component: AnyComponent, target: Readonly<Record<string, number>>): Track {
  const names = Object.keys(target);
  const record: Track = {
    id: 0,
    entity: 0,
    component,
    to: fieldsOf(target),
    keys: {},
    ms: 0,
    ease: "out",
    delayMs: 0,
    ...slotCellsOf(names.length),
    every: 0,
    resting: false,
    begun: false,
    names,
    kept: names.length,
    slotKeys: names.map(() => ""),
    muted: noneMuted,
    additive: false,
    driven: false,
    bornFrame: 0,
    ended: true,
    segments: undefined,
    repeatsLeft: 0,
    held: false,
    masked: new Set(),
    keep: false,
    reveals: undefined,
    patch: fieldsOf(target),
    partial: undefined
  };

  return record;
}

/** The empty set a blank record's `muted` answers until a start writes the caller's. */
const NONE_MUTED: ReadonlySet<string> = Object.freeze(new Set<string>());

/**
 * The muted fields of a blank record: none.
 *
 * @returns The shared empty set.
 */
function noneMuted(): ReadonlySet<string> {
  return NONE_MUTED;
}

/**
 * Gives a kept record the names of another target of the same slot count: new names, key table, target and patch.
 *
 * @param track - The kept record.
 * @param component - The component the track writes now.
 * @param target - The target fields of the track that starts.
 */
function renameTrack(
  track: Track,
  component: AnyComponent,
  target: Readonly<Record<string, number>>
): void {
  track.component = component;
  track.names = Object.keys(target);
  track.keys = {};
  track.to = fieldsOf(target);
  track.patch = fieldsOf(target);
  track.partial = undefined;
  track.partialMoved.fill(0);
}

/**
 * Writes the slots of a record for a track that starts: the key of each field on its entity, the target and the colour
 * flag of each slot, and the cells a frame reads back to their start (`live` 1, `seen` NaN, the rest 0). The names of
 * the record are the target's.
 *
 * @param track - The record of the track that starts.
 * @param entity - The entity it animates.
 * @param target - The target fields, in slot order.
 */
function fitSlots(track: Track, entity: Entity, target: Readonly<Record<string, number>>): void {
  const { names, slotKeys, keys, to, targets } = track;
  const component = track.component;
  const name = component.componentName;

  // Per start: an indexed pass over the slots; the key strings come out of the cache of `keyFor`.
  // eslint-disable-next-line unicorn/no-for-loop -- the slot indexes the cells of the track
  for (let slot = 0; slot < names.length; slot++) {
    const field = names[slot] ?? "";
    const key = keyFor(entity, name, field);

    slotKeys[slot] = key;
    keys[field] = key;
    targets[slot] = target[field] ?? 0;
    to[field] = target[field] ?? 0;
    track.colors[slot] = isColorField(component, field) ? 1 : 0;
  }

  track.clock.fill(0);
  track.wave.fill(0);
  track.starts.fill(0);
  track.values.fill(0);
  track.seen.fill(Number.NaN);
  track.live.fill(1);
  track.moved.fill(0);
}

/**
 * The record a track that starts is written into: a free one of its slot count, renamed when it named other fields,
 * else a blank one. A kept patch with a field a newer track took is made again: it holds that field as `undefined`.
 *
 * @param actx - Domain context of the anim plugin.
 * @param entity - The entity to animate.
 * @param component - The component to animate.
 * @param target - The target fields.
 * @returns The record, its slots written, the rest of the start still to write.
 */
function recordOf(
  actx: AnimCtx,
  entity: Entity,
  component: AnyComponent,
  target: Readonly<Record<string, number>>
): Track {
  const count = fieldCount(target);
  const kept = takeTrack(actx.state, count);
  const track = kept ?? blankTrack(component, target);

  if (kept !== undefined && (kept.component !== component || !sameNames(kept.names, target))) {
    renameTrack(kept, component, target);
  } else if (kept !== undefined && kept.kept < count) {
    kept.patch = fieldsOf(target);
  }

  if (track.masked.size > 0) track.masked.clear();
  fitSlots(track, entity, target);

  return track;
}

/**
 * Tells whether a field sizes a built-in visual: a loop of it may bring the view onto the screen. Pure.
 *
 * @param field - A field of a Sprite, a NineSlice or a Shape.
 * @returns True for `w`, `h`, `width` and `height`.
 * @example
 * ```ts
 * isSizeField("width"); // true
 * ```
 */
function isSizeField(field: string): boolean {
  return field === "w" || field === "h" || field === "width" || field === "height";
}

/**
 * What a track writes that could show its view again (spec 26 R1.7.4): `"alpha"`, `"place"` (any field of
 * `Transform`, a size of a built-in visual), both, or nothing. A component anim cannot read (a game's own, a filter's
 * values, a text's style) may show the view any way: `"both"`. Pure.
 *
 * @param component - The component the track writes.
 * @param fields - The fields it writes.
 * @returns What it reveals, or `undefined` for a write that cannot show the view (a tint, a fill colour).
 * @example
 * ```ts
 * revealsOf(Transform, { rotation: 0.5 }); // "place"
 * ```
 */
function revealsOf(
  component: AnyComponent,
  fields: Readonly<Record<string, number>>
): "alpha" | "place" | "both" | undefined {
  const visual = component === Sprite || component === NineSlice || component === Shape;

  if (component !== Transform && !visual) return "both";

  let alpha = false;
  let place = false;

  for (const field in fields) {
    if (field === "alpha") alpha = true;
    else if (component === Transform || isSizeField(field)) place = true;
  }

  if (alpha && place) return "both";
  if (alpha) return "alpha";

  return place ? "place" : undefined;
}

/**
 * How many runs a track has after its first one.
 *
 * @param repeat - The `repeat` of the track options.
 * @returns `Infinity` for `"forever"`, the whole number of extra runs, `0` for none.
 * @example
 * ```ts
 * repeatsOf(2.5); // 2
 * ```
 */
function repeatsOf(repeat: number | "forever" | undefined): number {
  if (repeat === "forever") return Number.POSITIVE_INFINITY;

  return repeat !== undefined && repeat > 0 ? Math.floor(repeat) : 0;
}

/**
 * Starts one track. The start values are read when the delay ends, never here. A track with
 * keyframe segments walks them over `ms` and books every field they name; one with `repeat`
 * walks again when a run ends. With reduced motion on, every track but a loop takes 0 ms, its
 * delay and its repeats dropped: it lands on its target at its first frame step. A track started
 * with `reduced: "keep"` keeps its length, its delay and its repeats. A timeline's loop under
 * reduced motion does not play at all: it is born ended, writes nothing, and its step goes on.
 * A track with `every` joins the shared grid of game time (`startWave`) and wakes no clock.
 *
 * @param actx - Domain context of the anim plugin.
 * @param entity - The entity to animate.
 * @param component - The component to animate.
 * @param to - The numeric target fields.
 * @param options - Duration (`ms`), easing (`ease`), `delayMs`, the `additive` flag, the keyframe `segments`, `repeat`,
 *   `every` (the period of a wave), the `reduced` rule and the `label`.
 * @param muted - The fields another writer owns, read at every write.
 * @param driven - True when a timeline step advances the track itself.
 * @returns The track, already ended when there was nothing to drive.
 * @throws {Error} When `every` is not a number of ms above 0, the track does not repeat forever,
 *   or one run is longer than `every`; nothing is filed then.
 */
export function startTrack(
  actx: AnimCtx,
  entity: Entity,
  component: AnyComponent,
  to: Record<string, number>,
  options: TrackOptions,
  muted: () => ReadonlySet<string>,
  driven = false
): Track {
  if (options.every !== undefined) {
    checkEvery(undefined, options.every, options.repeat, options.ms, options.delayMs);
  }

  const every = options.every ?? 0;
  const delayMs = options.delayMs ?? 0;
  const segments = options.segments;
  // A keyframe walk books every field its segments name: its target is built once, here.
  const target = segments === undefined ? to : targetOf(to, segments);
  const repeats = repeatsOf(options.repeat);
  const keep = options.reduced === "keep";
  const cut = actx.state.reducedMotion && !keep;
  const instant = cut && repeats !== Number.POSITIVE_INFINITY;
  // The record of a track the frame step dropped, or a blank one: a 0 ms rest move makes none once warm.
  const track = recordOf(actx, entity, component, target);
  const count = track.names.length;

  track.id = actx.state.nextId;
  track.entity = entity;
  track.ms = instant ? 0 : options.ms;
  track.ease = options.ease ?? "out";
  // A wave's delay is its place on the grid (`startWave`), never a wait of its own.
  track.delayMs = instant || every > 0 ? 0 : delayMs;
  track.every = every;
  track.begun = false;
  track.kept = count;
  track.muted = muted;
  track.additive = options.additive === true;
  track.driven = driven;
  track.bornFrame = actx.state.frame;
  // A view's loop stands on its first key under reduced motion; a timeline's would hold its play
  // open on a still pose for ever, so it is not started.
  track.ended = count === 0 || (cut && driven && repeats === Number.POSITIVE_INFINITY);
  track.segments = segments;
  track.repeatsLeft = instant ? 0 : repeats;
  track.held = false;
  track.keep = keep;
  track.reveals = revealsOf(component, target);

  actx.state.nextId += 1;
  if (track.ended) return track;

  // Read before any write: a caller's options object may be one it writes again for its next start.
  const lands = landsAtStart(track, options);

  if (track.additive) fileAdditive(actx, track);
  else claimFields(actx, track);

  actx.state.trackList.push(track);
  actx.state.tracks.filed();
  countPlaying(actx.deps.world.ecs, entity, 1);
  // A wave runs at the idle rate like a loop: it wakes no clock (F294, pick 3).
  if (every > 0) startWave(actx, track, delayMs);
  else actx.deps.time.wake();
  warnIfCrowded(actx);
  if (lands) writeFields(actx, track, true);

  return track;
}

/**
 * Tells whether a track writes its target as it starts: an absolute one of 0 ms with no delay,
 * no repeat and no keys, started so by its caller (not cut by reduced motion). A rest pose a
 * caller sets in phase `layout` so lands with the fields written beside it in that frame (F47);
 * the next frame step ends it, where its `Animation` count lands too.
 *
 * @param track - The track that starts.
 * @param options - What its caller asked for.
 * @returns True when it lands now.
 */
function landsAtStart(track: Track, options: TrackOptions): boolean {
  return (
    options.ms === 0 &&
    track.delayMs === 0 &&
    !track.additive &&
    !track.driven &&
    track.repeatsLeft === 0 &&
    track.segments === undefined
  );
}

/**
 * Tells whether a loop stands on its first key instead of walking: with reduced motion on, unless
 * the author kept it, or when it has no length to walk. It stays in the table either way, so it
 * never ends by itself.
 *
 * @param actx - Domain context of the anim plugin.
 * @param track - The track.
 * @returns True for a loop that holds.
 */
function holdsFirstKey(actx: AnimCtx, track: Track): boolean {
  return (
    track.repeatsLeft === Number.POSITIVE_INFINITY &&
    (track.ms <= 0 || isCutByReducedMotion(actx, track))
  );
}

/**
 * Tells whether reduced motion cuts a track now: the switch is on and the author did not keep the track.
 *
 * @param actx - Domain context of the anim plugin.
 * @param track - The track.
 * @returns True when reduced motion cuts it.
 */
function isCutByReducedMotion(actx: AnimCtx, track: Track): boolean {
  return actx.state.reducedMotion && !track.keep;
}

/**
 * Starts the next runs of a repeating track whose time went past the end of its run. The frame
 * that lands exactly on the end of a run still writes that end; the next run starts after it.
 * It reads the milliseconds since the delay ended off `clock[0]` and leaves the milliseconds into
 * the run that plays now in `clock[1]`, so no number crosses the call boxed.
 *
 * @param track - The track.
 */
function wrapRuns(track: Track): void {
  const clock = track.clock;
  const past = (clock[0] ?? 0) - track.delayMs;

  clock[1] = past;
  if (track.ms <= 0 || track.repeatsLeft === 0 || past <= track.ms) return;

  const runs = Math.min(Math.ceil(past / track.ms) - 1, track.repeatsLeft);

  track.repeatsLeft -= runs;
  clock[0] = (clock[0] ?? 0) - runs * track.ms;
  clock[1] = past - runs * track.ms;
}

/**
 * Keeps a loop on its first key: the first frame of the hold writes it, the frames after write
 * nothing, and a loop whose component left ends like any track.
 *
 * @param actx - Domain context of the anim plugin.
 * @param track - The loop that holds.
 */
function holdFirstKey(actx: AnimCtx, track: Track): void {
  track.clock[0] = track.delayMs;

  if (!track.held) {
    track.held = true;
    track.clock[1] = 0;
    writeFields(actx, track, false);
  } else if (actx.deps.world.ecs.get(track.entity, track.component) === undefined) {
    endTrack(actx, track);
  }
}

/**
 * Advances one track by one delta. A repeating track walks again from its first segment when a
 * run ends and ends after its last run; a loop never ends and, while it holds, stands on its
 * first key with its clock kept at the start, so it walks on from there once released. A track
 * with `every` moves on the grid of game time instead (`advanceWave`) and does not read the delta.
 *
 * @param actx - Domain context of the anim plugin.
 * @param track - The track to advance.
 * @param deltaMs - Milliseconds of game time to consume.
 * @returns The milliseconds left over past the end of the track.
 */
export function advanceTrack(actx: AnimCtx, track: Track, deltaMs: number): number {
  if (track.ended) return deltaMs;
  if (track.every > 0) {
    advanceWave(actx, track);

    // A wave never ends by itself: nothing is left over.
    return 0;
  }

  const clock = track.clock;

  // per frame: the clock is a cell, written in place.
  clock[0] = (clock[0] ?? 0) + deltaMs;

  if ((clock[0] ?? 0) - track.delayMs < 0) {
    // per frame: one map lookup. A track whose entity was despawned in its delay ends now and leaves
    // `active()`; one whose entity lives without the component waits on, and its first write decides.
    if (actx.deps.world.ecs.ownerOf(track.entity) === undefined) endTrack(actx, track);

    return 0;
  }

  if (holdsFirstKey(actx, track)) {
    holdFirstKey(actx, track);

    return 0;
  }

  track.held = false;

  wrapRuns(track);

  const run = clock[1] ?? 0;
  const fraction = track.ms <= 0 ? 1 : Math.min(run / track.ms, 1);
  const final = fraction >= 1 && (track.repeatsLeft === 0 || track.ms <= 0);

  if (isHeldLoop(actx, track, final)) return 0;

  clock[1] = fraction;
  writeFields(actx, track, final);
  if (!final) return 0;

  endTrack(actx, track);

  return Math.max(0, run - track.ms);
}

/**
 * How far below a grid point game time may stand and count as on it: the error a sum of frame deltas carries. 210
 * frames of 1000/60 ms add up to 3499.99999999999, and the run of 3500 starts on that frame.
 */
const ON_GRID = 1e-6;

/**
 * Changes whether a track rests between two runs, and the count of the resting tracks with it: the one place both
 * change, so `active()` never counts a track twice or leaks one. A flag that does not change leaves the count alone.
 *
 * @param actx - Domain context of the anim plugin.
 * @param track - The track.
 * @param on - True when it rests from now on.
 */
function setResting(actx: AnimCtx, track: Track, on: boolean): void {
  if (track.resting === on) return;

  track.resting = on;
  actx.state.resting += on ? 1 : -1;
}

/**
 * Places a track with `every` that starts on the shared grid of game time: its first run starts at the first grid
 * point `offset + k × every` at or after now, the offset its delay taken modulo `every`. Born between two grid points
 * it rests until the next one; born on one it runs at once.
 *
 * @param actx - Domain context of the anim plugin.
 * @param track - The filed track, its `every` set.
 * @param delayMs - The delay the caller gave: the track's place on the grid.
 */
function startWave(actx: AnimCtx, track: Track, delayMs: number): void {
  const every = track.every;
  const wave = track.wave;
  const time = actx.state.gameTime;
  // per frame: not `gameTime?.elapsed`, whose merge with `undefined` boxes the double.
  const now = time === undefined ? 0 : time.elapsed;
  const offset = ((delayMs % every) + every) % every;
  const first = offset + Math.ceil((now - ON_GRID - offset) / every) * every;

  if (first > now + ON_GRID) {
    wave[0] = first;
    setResting(actx, track, true);

    return;
  }

  wave[1] = first;
  wave[0] = first + every;
}

/**
 * Tells whether a resting wave still waits for its next grid point at the game time given.
 *
 * @param track - The track with `every`.
 * @param now - The game time of the frame, in ms.
 * @returns True while the track rests and its grid point is not reached.
 */
function waitsForGridPoint(track: Track, now: number): boolean {
  return track.resting && now + ON_GRID < (track.wave[0] ?? 0);
}

/**
 * Advances a track with `every` to the game time of the frame; the delta of the caller is not read, so no error of
 * the deltas adds up run by run. A resting track waits for its grid point; a running one walks its run from the grid
 * point it started on, writes the end of its walk once when the run is over and rests. Reduced motion stands it on
 * its first key. It never ends by itself.
 *
 * @param actx - Domain context of the anim plugin.
 * @param track - The track, not ended.
 */
function advanceWave(actx: AnimCtx, track: Track): void {
  const time = actx.state.gameTime;
  // per frame: not `gameTime?.elapsed`, whose merge with `undefined` boxes the double.
  const now = time === undefined ? 0 : time.elapsed;

  if (isCutByReducedMotion(actx, track)) {
    standWave(actx, track);

    return;
  }

  // per frame: a resting track costs one comparison until its grid point.
  if (waitsForGridPoint(track, now)) return;
  if (track.resting && !openWave(actx, track)) return;

  if (now - (track.wave[1] ?? 0) >= track.ms) {
    restWave(actx, track);

    // A frame longer than the rest: the next run starts in the same call.
    if (track.ended || !openWave(actx, track)) return;
  }

  writeWave(actx, track);
}

/**
 * Starts the run of a resting track that holds game time now: the run of the last grid point at or before now. A run
 * a long frame or a pause jumped over never plays. When the run that holds now is already over, the track rests on
 * until the next grid point.
 *
 * @param actx - Domain context of the anim plugin.
 * @param track - The resting track.
 * @returns True when a run started.
 */
function openWave(actx: AnimCtx, track: Track): boolean {
  const wave = track.wave;
  const time = actx.state.gameTime;
  // per frame: not `gameTime?.elapsed`, whose merge with `undefined` boxes the double.
  const now = time === undefined ? 0 : time.elapsed;
  const next = wave[0] ?? 0;

  if (now + ON_GRID < next) return false;

  wave[1] = next + Math.floor((now + ON_GRID - next) / track.every) * track.every;
  wave[0] = (wave[1] ?? 0) + track.every;

  if (now - (wave[1] ?? 0) >= track.ms) return false;

  track.held = false;
  setResting(actx, track, false);

  return true;
}

/**
 * Writes one frame of a running wave at its time since its grid point. A view the player cannot see writes nothing;
 * the time runs on all the same.
 *
 * @param actx - Domain context of the anim plugin.
 * @param track - The running track.
 */
function writeWave(actx: AnimCtx, track: Track): void {
  const time = actx.state.gameTime;
  // per frame: not `gameTime?.elapsed`, whose merge with `undefined` boxes the double.
  const now = time === undefined ? 0 : time.elapsed;

  track.clock[1] = Math.max(0, now - (track.wave[1] ?? 0)) / track.ms;

  if (isHeldLoop(actx, track, false)) return;

  writeFields(actx, track, false);
}

/**
 * Ends the run of a wave: it writes the end of its walk once, the closing key of a loop, also for a view the player
 * cannot see, so a view hidden mid-run rests on the end and not on a mid-walk pose, and the track rests. A fast world
 * rests a running wave so too. The track stays filed; a component that left ends it.
 *
 * @param actx - Domain context of the anim plugin.
 * @param track - The running track.
 */
function restWave(actx: AnimCtx, track: Track): void {
  track.clock[1] = 1;
  writeFields(actx, track, false);

  if (!track.ended) setResting(actx, track, true);
}

/**
 * Stands a wave on its first key under reduced motion: the first frame writes it, the frames after write nothing, and
 * the track counts as resting; a component that left ends it, as it ends a held loop. A grid point it stood through is gone, so once reduced motion is off the track runs at
 * the next grid point, never in the middle of a run.
 *
 * @param actx - Domain context of the anim plugin.
 * @param track - The track, cut by reduced motion.
 */
function standWave(actx: AnimCtx, track: Track): void {
  const wave = track.wave;
  const time = actx.state.gameTime;
  // per frame: not `gameTime?.elapsed`, whose merge with `undefined` boxes the double.
  const now = time === undefined ? 0 : time.elapsed;
  const next = wave[0] ?? 0;

  if (now + ON_GRID >= next) {
    wave[0] = next + (Math.floor((now + ON_GRID - next) / track.every) + 1) * track.every;
  }

  if (!track.held) {
    track.held = true;
    track.clock[1] = 0;
    writeFields(actx, track, false);
  } else if (actx.deps.world.ecs.get(track.entity, track.component) === undefined) {
    endTrack(actx, track);
  }

  if (!track.ended) setResting(actx, track, true);
}

/**
 * Tells whether an endless loop writes nothing this frame because the player cannot see it.
 *
 * @param actx - Domain context of the anim plugin.
 * @param track - The track that advances.
 * @param final - Whether this step lands the track.
 * @returns True when the loop is held.
 */
function isHeldLoop(actx: AnimCtx, track: Track, final: boolean): boolean {
  // An endless loop of a view the player cannot see writes nothing; its clock ran on, so it writes the phase of the
  // time when it is shown again (spec 22 O9, spec 26 R1.7). A timeline's endless track asks too (F76); a finite one,
  // which a node may wait for, never does. Bases and offsets stay.
  return (
    !final &&
    track.repeatsLeft === Number.POSITIVE_INFINITY &&
    actx.state.loopsHeld?.(track.entity, track.reveals) === true
  );
}

/**
 * Writes the exact target of a track and ends it. Muted fields are left alone here too. A
 * timeline's loop has no end to land on: it lands on its first key, the pose its walk starts
 * from, which is where a cut or a fast walk leaves it (F75).
 *
 * @param actx - Domain context of the anim plugin.
 * @param track - The track to finish.
 */
export function finishTrack(actx: AnimCtx, track: Track): void {
  if (track.ended) return;

  const final = !track.driven || track.repeatsLeft !== Number.POSITIVE_INFINITY;

  track.clock[1] = final ? 1 : 0;
  writeFields(actx, track, final);
  endTrack(actx, track);
}

/**
 * Ends a track where it stands, writing nothing.
 *
 * @param actx - Domain context of the anim plugin.
 * @param track - The track to cancel.
 */
export function cancelTrack(actx: AnimCtx, track: Track): void {
  endTrack(actx, track);
}

/**
 * The motion handle of a track: the `MotionHandle` contract of `world`, plus the hand advance the
 * timeline cursor drives a track it just started with.
 *
 * @param actx - Domain context of the anim plugin.
 * @param track - The track behind the handle.
 * @returns The handle.
 */
export function handleOf(actx: AnimCtx, track: Track): StepMotion {
  return new TrackMotion(actx, track);
}

/**
 * The handle of one start of a track: three fields and the methods of its prototype, no closure. The record behind it
 * may be written again by a later start once the frame step dropped it; the handle then answers as its own track
 * ended: never active, `finish` and `cancel` do nothing, `advance` hands the whole delta back. So a hook that keeps
 * a handle never reaches the next owner of the record.
 */
class TrackMotion implements StepMotion {
  /** Domain context of the anim plugin. */
  private readonly actx: AnimCtx;
  /** The record of the track. */
  private readonly track: Track;
  /** The id of this start: the record's while it is still this track. */
  private readonly id: number;

  /**
   * Opens the handle of a track that just started.
   *
   * @param actx - Domain context of the anim plugin.
   * @param track - The track.
   */
  constructor(actx: AnimCtx, track: Track) {
    this.actx = actx;
    this.track = track;
    this.id = track.id;
  }

  /** Writes the exact target and ends the track, while it is this handle's. */
  finish(): void {
    if (this.track.id === this.id) finishTrack(this.actx, this.track);
  }

  /** Ends the track where it stands, while it is this handle's. */
  cancel(): void {
    if (this.track.id === this.id) cancelTrack(this.actx, this.track);
  }

  /**
   * Tells whether the track still runs.
   *
   * @returns True while the record is this track's and it has not ended.
   */
  active(): boolean {
    return this.track.id === this.id && !this.track.ended;
  }

  /**
   * Advances the track by one delta, while it is this handle's.
   *
   * @param deltaMs - Milliseconds of game time to consume.
   * @returns The milliseconds left over past the end of the track; the whole delta for an ended one.
   */
  advance(deltaMs: number): number {
    return this.track.id === this.id ? advanceTrack(this.actx, this.track, deltaMs) : deltaMs;
  }
}

/**
 * Drops every ended track of the dense list in place, keeping the order of the rest, and keeps the record of each for
 * a later start (`pool.ts`). Allocates nothing: a list with nothing ended is only read.
 *
 * @param actx - Domain context of the anim plugin.
 * @param list - The dense list of the tracks, in start order.
 */
function dropEndedTracks(actx: AnimCtx, list: Track[]): void {
  let kept = 0;

  for (let index = 0; index < list.length; index++) {
    const track = list[index];

    if (track === undefined) continue;

    if (track.ended) {
      releaseTrack(actx.state, track);
      continue;
    }

    list[kept] = track;
    kept++;
  }

  // `pop` and not `length = kept`: a list cut to nothing would let its storage go.
  while (list.length > kept) list.pop();
}

/**
 * Advances every track the frame step owns: the additive ones first, so the absolute owner of a
 * field writes the sum of this frame's offsets and not the one of the frame before, then the
 * absolute ones. Each pass keeps the insertion order of the table.
 *
 * A track a timeline step drives is left alone: its own step already handed it the delta, which
 * is what lets the remainder past its end reach the next step of the same frame. A track born
 * inside the running frame step is skipped for the same reason. The tracks that ended leave the
 * dense list after both passes.
 *
 * @param actx - Domain context of the anim plugin.
 * @param deltaMs - Milliseconds of game time of the frame.
 */
export function advanceTracks(actx: AnimCtx, deltaMs: number): void {
  const list = actx.state.trackList;
  // A track started during the walk is past `count`; it was born in this step and waits anyway.
  const count = list.length;
  const frame = actx.state.frame;

  // per frame: two indexed passes over the dense list, no snapshot array and no filter closure.
  for (let index = 0; index < count; index++) {
    const track = list[index];

    if (track?.additive && opens(track, frame)) {
      advanceTrack(actx, track, deltaMs);
    }
  }

  for (let index = 0; index < count; index++) {
    const track = list[index];

    if (track !== undefined && !track.additive && opens(track, frame)) {
      advanceTrack(actx, track, deltaMs);
    }
  }

  dropEndedTracks(actx, list);
  pruneAbsent(actx);

  // The tracks born in this step (an `onMark` listener, a timeline) are the tail of the list: they are sampled too.
  let born = list.length;

  while (born > 0 && list[born - 1]?.bornFrame === frame) born -= 1;
  actx.state.bornFrom = born;
}

/**
 * Writes the first sample of every track born since the frame step, at its start, before the frame is drawn (F241):
 * an `enter` hook starts its tracks in phase `layout` or `sync`, after the step, and the next step would write them
 * first, so the view stood one frame at rest. A walk that jumps to its start offset stands there from the frame the
 * view is first drawn. The additive ones go first, as in the step. A track with a length of 0, one a timeline drives,
 * one that began or one still in its delay writes nothing here; the next step advances each from where it stands, so
 * no track runs a frame early. Nor does an additive track over a field a 0 ms owner has not landed yet: its base is not
 * written yet, and the step writes base and offset in one frame. It runs twice a frame, first in phase `sync`
 * (`anim.pose`) and in its tail (`anim.sample`); each call takes only the tracks born since the call before, so no
 * track is sampled twice.
 *
 * @param actx - Domain context of the anim plugin.
 */
export function sampleBorn(actx: AnimCtx): void {
  const list = actx.state.trackList;
  const from = Math.min(actx.state.bornFrom, list.length);

  // per frame: two indexed passes over the tracks born since the step, none at rest.
  for (let index = from; index < list.length; index++) {
    const track = list[index];

    if (track?.additive && samplesBeforeDraw(actx, track)) advanceTrack(actx, track, 0);
  }

  for (let index = from; index < list.length; index++) {
    const track = list[index];

    if (track !== undefined && !track.additive && startsUnsampled(track)) {
      advanceTrack(actx, track, 0);
    }
  }

  actx.state.bornFrom = list.length;
}

/**
 * Tells whether a track born since the frame step writes its first sample before the draw: it runs, has a length,
 * no timeline step drives it and its clock has not moved. One in its delay writes nothing in `advanceTrack`.
 *
 * @param track - A track born since the step.
 * @returns True when `sampleBorn` writes it.
 */
function startsUnsampled(track: Track): boolean {
  return (
    !track.ended && !track.driven && !track.begun && track.ms > 0 && (track.clock[0] ?? 0) === 0
  );
}

/**
 * Tells whether a born additive track writes its first sample before the draw: it starts unsampled and no field it
 * adds to waits for a jump of its base.
 *
 * @param actx - Domain context of the anim plugin.
 * @param track - An additive track born since the step.
 * @returns True when `sampleBorn` writes it.
 */
function samplesBeforeDraw(actx: AnimCtx, track: Track): boolean {
  return startsUnsampled(track) && !waitsForBase(actx, track);
}

/**
 * Tells whether an additive track adds to a field whose absolute owner jumps it when the step lands it: one of 0 ms
 * that has not begun, a settle tween in its delay. The base under the offset is not written yet, so the offset is
 * left to the step, which writes the two together; written now, the frame would draw the old base with the new
 * offset. An owner with a length starts from the stored value, so the offset over that value is right now. The whole
 * track waits, every field of it; a settle that waits longer than one step leaves the walk at rest for that frame.
 *
 * @param actx - Domain context of the anim plugin.
 * @param track - An additive track born since the step.
 * @returns True when a field it adds to waits for its base.
 */
function waitsForBase(actx: AnimCtx, track: Track): boolean {
  // per frame: an indexed walk over the slot keys, only for tracks born since the step.
  for (let slot = 0; slot < track.slotKeys.length; slot++) {
    const ownerId = ownerOf(actx, track.slotKeys[slot] ?? "");
    const owner = ownerId === undefined ? undefined : actx.state.tracks.get(ownerId);

    if (owner !== undefined && !owner.begun && owner.ms <= 0) return true;
  }

  return false;
}

/**
 * Tells whether the frame step advances a track: it still runs, no timeline step drives it and it
 * was not born in this step.
 *
 * @param track - A track of the dense list.
 * @param frame - The number of the running frame step.
 * @returns True when the frame step hands it the delta.
 */
function opens(track: Track, frame: number): boolean {
  return !track.ended && !track.driven && track.bornFrame !== frame;
}

/**
 * Tells whether a track is a wave in the middle of a run: it has `every`, it has not ended and it does not rest.
 *
 * @param track - A track of the dense list.
 * @returns True for a running wave.
 */
function isRunningWave(track: Track): boolean {
  return track.every > 0 && !track.ended && !track.resting;
}

/**
 * Finishes every track of the table, in table order. With `keepLoops` a loop is left alone: it
 * has no end to finish on, so it stays in the table and stands where it is; a running wave of
 * `every` lands on the end of its walk and rests until its next grid point. The frame step of a
 * fast world asks for that, because nothing would start the loop again: a fast walk of the flow
 * that commits nothing flushes no view, so no view would owe its loop.
 *
 * @param actx - Domain context of the anim plugin.
 * @param keepLoops - True to leave every track that repeats forever running.
 */
export function finishAllTracks(actx: AnimCtx, keepLoops = false): void {
  const list = actx.state.trackList;
  // A fast world calls this every frame: an indexed walk of the tracks there were, no snapshot.
  const count = list.length;

  for (let index = 0; index < count; index++) {
    const track = list[index];

    if (track === undefined) continue;

    const finishesNow = !keepLoops || track.repeatsLeft !== Number.POSITIVE_INFINITY;

    if (finishesNow) {
      finishTrack(actx, track);

      continue;
    }

    // A running wave lands on the end of its walk and rests: nothing stands mid-wave through a fast walk.
    if (isRunningWave(track)) restWave(actx, track);
  }

  dropEndedTracks(actx, list);
  pruneAbsent(actx);
  actx.state.bornFrom = list.length;
}

/**
 * Ends every track of one entity, absolute and additive, and removes its `Animation`.
 *
 * @param actx - Domain context of the anim plugin.
 * @param entity - The entity whose tracks end.
 */
export function cancelTracksOf(actx: AnimCtx, entity: Entity): void {
  const list = actx.state.trackList;
  // The tracks there were, in start order: one a cancel starts is not cancelled with them.
  const count = list.length;

  for (let index = 0; index < count; index++) {
    const track = list[index];

    if (track !== undefined && !track.ended && track.entity === entity) cancelTrack(actx, track);
  }

  actx.deps.world.ecs.remove(entity, Animation);
}
