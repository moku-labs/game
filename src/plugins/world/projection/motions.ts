/**
 * @file world/projection — the motion side: the `ViewHandle` a hook is given, the retarget policy
 * of spike P5, the settle of the loose components and the convergence check.
 */
import { asError } from "../../time/error";
import type { AnyComponentValue, ComponentType, Entity } from "../ecs/types";
import { neutralOf } from "../neutral";
import { deepEquals } from "./diff";
import {
  drivenComponents,
  inertHandle,
  loopOffsets,
  mutedFields,
  type RestTiming,
  startRestTrack,
  startTrack
} from "./driver";
import { checkEvery } from "./every";
import { restValue } from "./rests";
import type {
  AnyProjectionSpec,
  Motion,
  MotionHandle,
  Mounted,
  NumericFields,
  ProjectionCtx,
  ProjectionState,
  RestOptions,
  TweenOptions,
  View,
  ViewHandle
} from "./types";
import { asComponent, storedValue } from "./views";

/** What `view.peer(key)` reads: the new items of the projection, then the old ones. */
export type Peers = { next: ReadonlyMap<string, unknown>; previous: ReadonlyMap<string, unknown> };

/**
 * How far a numeric field may sit from its rest value and still count as at rest, in reference
 * units. A root-space tween that ends through a `localPoseOf` round trip lands about 1e-13 off.
 */
const REST_TOLERANCE = 1e-6;

/**
 * Splits a component value into the numeric fields a tween can drive and the rest.
 *
 * @param value - The stored rest value.
 * @returns The numeric fields and the other fields.
 * @example
 * ```ts
 * splitFields({ x: 10, texture: "a" }); // { numeric: { x: 10 }, other: { texture: "a" } }
 * ```
 */
export function splitFields(value: Readonly<Record<string, unknown>>): {
  numeric: Record<string, number>;
  other: Record<string, unknown>;
} {
  const numeric: Record<string, number> = {};
  const other: Record<string, unknown> = {};

  for (const [field, entry] of Object.entries(value)) {
    if (typeof entry === "number") numeric[field] = entry;
    else other[field] = entry;
  }

  return { numeric, other };
}

/**
 * The rest value of a component with the neutral value of every optional field the stored value carries and the rest
 * leaves out (`Transform`'s `scaleX`: a stored `0` is brought home to 1). The rest itself comes back when there is
 * nothing to add, so a view that never set such a field copies nothing (the walk over the stored keys is its only cost).
 *
 * @param type - The component type, which may declare neutral values.
 * @param rest - The rest value.
 * @param stored - The value the entity carries now.
 * @returns The rest value, completed with neutrals where the stored value has a field the rest lacks.
 * @example
 * ```ts
 * restWithNeutrals(Transform, { x: 0 }, { x: 0, scaleX: 0 }); // { x: 0, scaleX: 1 }
 * restWithNeutrals(Transform, { x: 0 }, { x: 5 }); // the same object as the rest
 * ```
 */
function restWithNeutrals(
  type: object,
  rest: Readonly<Record<string, unknown>>,
  stored: Readonly<Record<string, unknown>> | undefined
): Readonly<Record<string, unknown>> {
  if (stored === undefined) return rest;

  let completed: Record<string, unknown> | undefined;

  // Per rest move: `for…in` over the stored value's own fields, no key array.
  for (const field in stored) {
    if (field in rest) continue;

    const neutral = neutralOf(type, field);

    if (neutral === undefined) continue;

    completed ??= { ...rest };
    completed[field] = neutral;
  }

  return completed ?? rest;
}

/**
 * The values that bring a rest component home: its rest value, with the neutral of an optional field the entity carries.
 *
 * @param pctx - Domain context of the projection module.
 * @param view - The view to bring home.
 * @param value - The rest value of the component, which names its type.
 * @returns The fields to write.
 */
function restHome(
  pctx: ProjectionCtx,
  view: View,
  value: AnyComponentValue
): Readonly<Record<string, unknown>> {
  return restWithNeutrals(
    value.type,
    value.value as Record<string, unknown>,
    storedValue(pctx, view.entity, value.type)
  );
}

/**
 * Writes a patch, leaving out every field another writer owns.
 *
 * @param pctx - Domain context of the projection module.
 * @param entity - The entity to write.
 * @param value - The component value that carries the type and the data.
 * @param patch - The fields to write.
 */
function writeUnmuted(
  pctx: ProjectionCtx,
  entity: Entity,
  value: AnyComponentValue,
  patch: Record<string, unknown>
): void {
  const muted = mutedFields(pctx, entity, value.type.componentName);
  const allowed: Record<string, unknown> = {};

  for (const [field, entry] of Object.entries(patch)) {
    if (!muted.has(field)) allowed[field] = entry;
  }

  if (Object.keys(allowed).length === 0) return;
  if (storedValue(pctx, entity, value.type) === undefined) pctx.deps.ecs.add(entity, value);
  else pctx.deps.ecs.set(entity, asComponent(value.type), allowed);
}

/** The handle `viewOf` keeps for one element, with the view record it plays on. */
export type KeptHandle = { view: View; handle: ViewHandle<unknown> };

/**
 * The handle `viewOf` kept for an element, if any.
 *
 * @param state - The projection branch of the plugin state.
 * @param entity - The element's entity.
 * @returns The kept handle and its view record, or `undefined`.
 */
export function keptHandleOf(state: ProjectionState, entity: Entity): KeptHandle | undefined {
  return state.elementHandles.get(entity);
}

/**
 * Keeps the handle `viewOf` made for an element, for its next calls.
 *
 * @param state - The projection branch of the plugin state.
 * @param entity - The element's entity.
 * @param kept - The handle and its view record.
 */
export function keepHandle(state: ProjectionState, entity: Entity, kept: KeptHandle): void {
  state.elementHandles.set(entity, kept);
}

/**
 * Forgets the kept handle of an element, with its rest pose: its key was removed or its entity is gone.
 *
 * @param state - The projection branch of the plugin state.
 * @param entity - The element's entity; every element's when left out.
 */
export function forgetHandle(state: ProjectionState, entity?: Entity): void {
  if (entity === undefined) state.elementHandles.clear();
  else state.elementHandles.delete(entity);
}

/** The timing of the rest track a `toRest` starts, written in place per call and read at once. */
const REST_TIMING: RestTiming = { ms: 0, ease: "out", delayMs: 0 };

/** The patch of the fields that are no number of one component, kept per component name with its fields in order. */
type OthersPatch = { names: string[]; patch: Record<string, unknown> };

/**
 * The patch of the fields of a rest value that are no number and nobody mutes: the kept one of its component, its
 * values written in place while it names the same fields; a new one kept when they changed.
 *
 * @param othersPatches - The kept patches, per component name (`state.othersPatches`).
 * @param name - Component name.
 * @param rest - The rest value.
 * @param muted - The fields another writer owns.
 * @returns The patch, or `undefined` when no such field is left.
 */
function othersOf(
  othersPatches: Map<string, OthersPatch>,
  name: string,
  rest: Readonly<Record<string, unknown>>,
  muted: ReadonlySet<string>
): Record<string, unknown> | undefined {
  let kept = othersPatches.get(name);
  let slot = 0;
  let same = kept !== undefined;

  // Per rest move: `for…in` over the rest value, no entries and no key array.
  for (const field in rest) {
    const value = rest[field];

    if (typeof value === "number" || muted.has(field)) continue;

    if (kept !== undefined && kept.names[slot] === field) kept.patch[field] = value;
    else same = false;

    slot++;
  }

  if (slot === 0) return undefined;
  if (same && kept !== undefined && slot === kept.names.length) return kept.patch;

  kept = { names: [], patch: {} };

  for (const field in rest) {
    const value = rest[field];

    if (typeof value === "number" || muted.has(field)) continue;

    kept.names.push(field);
    kept.patch[field] = value;
  }

  othersPatches.set(name, kept);

  return kept.patch;
}

/**
 * Writes the fields of a rest value that are no number at once, leaving out every field another writer owns: what a
 * `toRest` writes before its track brings the numbers home. The entity is given the whole value when it lacks the
 * component. The patch is kept per component and copied by `ecs.set`, so a rest move builds none.
 *
 * @param pctx - Domain context of the projection module.
 * @param entity - The entity to write.
 * @param value - The rest component value, which names the type.
 * @param rest - The rest value with its neutrals.
 */
function writeOthers(
  pctx: ProjectionCtx,
  entity: Entity,
  value: AnyComponentValue,
  rest: Readonly<Record<string, unknown>>
): void {
  const name = value.type.componentName;
  const patch = othersOf(
    pctx.ctx.state.projection.othersPatches,
    name,
    rest,
    mutedFields(pctx, entity, name)
  );

  if (patch === undefined) return;
  if (storedValue(pctx, entity, value.type) === undefined) pctx.deps.ecs.add(entity, value);
  else pctx.deps.ecs.set(entity, asComponent(value.type), patch);
}

/**
 * Builds the handle one motion hook is given. Nothing on it reaches another view: `peer` answers
 * with an item, never with an entity.
 *
 * @param pctx - Domain context of the projection module.
 * @param view - The view being animated.
 * @param peers - The new and the old items of the projection.
 * @returns The handle.
 */
export function createViewHandle(
  pctx: ProjectionCtx,
  view: View,
  peers: Peers
): ViewHandle<unknown> {
  // A handle may start a motion the view keeps: the next sweep walks the live views.
  pctx.ctx.state.projection.moving = true;

  const handle: ViewHandle<unknown> = {
    entity: view.entity,
    key: view.key,

    get: <Value extends object>(component: ComponentType<Value>) =>
      pctx.deps.ecs.get(view.entity, component),

    rest: <Value extends object>(component: ComponentType<Value>) => {
      const entry = view.rest.get(component.componentName);
      const stored = entry === undefined ? undefined : restValue(entry);

      return stored === undefined || stored === true ? undefined : (stored as Readonly<Value>);
    },

    set: <Value extends object>(component: ComponentType<Value>, patch: Partial<Value>): void => {
      const muted = mutedFields(pctx, view.entity, component.componentName);
      const allowed: Record<string, unknown> = {};

      for (const [field, entry] of Object.entries(patch)) {
        if (!muted.has(field)) allowed[field] = entry;
      }

      if (Object.keys(allowed).length > 0) {
        pctx.deps.ecs.set(view.entity, asComponent(component), allowed);
      }
    },

    tween: <Value extends object>(
      component: ComponentType<Value>,
      to: Partial<NumericFields<Value>>,
      options: TweenOptions
    ): MotionHandle => {
      // A plain track (a length, an ease, a delay) runs on a kept record like a rest move: once warm it builds nothing,
      // so `ui` may land a quiet follow's fields under a running track every frame (F-FOLLOW-QUIET-ENTER).
      if (isPlainTween(options)) {
        const timing = REST_TIMING;

        timing.ms = options.ms;
        timing.ease = options.ease ?? "out";
        timing.delayMs = options.delayMs ?? 0;

        return startRestTrack(
          pctx,
          view.entity,
          asComponent(component),
          to as Readonly<Record<string, unknown>>,
          timing
        );
      }

      // Checked here too: the instant driver of a world without `anim` would take a wrong `every` in silence.
      if (options.every !== undefined) {
        checkEvery(undefined, options.every, options.repeat, options.ms, options.delayMs);
      }

      return startTrack(pctx, view.entity, asComponent(component), numbersOf(to), {
        ms: options.ms,
        ease: options.ease ?? "out",
        delayMs: options.delayMs ?? 0,
        additive: options.additive ?? false,
        ...(options.segments === undefined ? {} : { segments: options.segments }),
        ...(options.repeat === undefined ? {} : { repeat: options.repeat }),
        ...(options.every === undefined ? {} : { every: options.every }),
        ...(options.reduced === undefined ? {} : { reduced: options.reduced }),
        ...(options.label === undefined ? {} : { label: options.label })
      });
    },

    toRest: <Value extends object>(
      component: ComponentType<Value>,
      options?: RestOptions
    ): MotionHandle => {
      const target = view.rest.get(component.componentName);

      if (target === undefined || target.value === true) return inertHandle();

      const rest = restWithNeutrals(
        target.type,
        target.value as Record<string, unknown>,
        storedValue(pctx, view.entity, target.type)
      );

      writeOthers(pctx, view.entity, target, rest);

      const timing = REST_TIMING;

      timing.ms = options?.ms ?? pctx.ctx.config.settleMs;
      timing.ease = options?.ease ?? "out";
      timing.delayMs = options?.delayMs ?? 0;

      // Without a reduced rule or a label (a rest move of `ui`), the track record keeps the target and the options.
      if (options?.reduced === undefined && options?.label === undefined) {
        return startRestTrack(pctx, view.entity, asComponent(component), rest, timing);
      }

      return startTrack(pctx, view.entity, asComponent(component), splitFields(rest).numeric, {
        ms: timing.ms,
        ease: timing.ease,
        delayMs: timing.delayMs,
        additive: false,
        ...(options.reduced === undefined ? {} : { reduced: options.reduced }),
        ...(options.label === undefined ? {} : { label: options.label })
      });
    },

    all: (handles: readonly Motion[]): MotionHandle => {
      const real = handles.filter((entry): entry is MotionHandle => entry !== undefined);

      return {
        finish: (): void => {
          for (const entry of real) entry.finish();
        },
        cancel: (): void => {
          for (const entry of real) entry.cancel();
        },
        active: (): boolean => real.some(entry => entry.active())
      };
    },

    peer: (key: string): unknown => peers.next.get(key) ?? peers.previous.get(key)
  };

  return handle;
}

/**
 * Tells whether a tween asks for nothing a rest move lacks: no additive flag, keys, repeat, wave, reduced rule or
 * label. Such a track starts on a kept record (`startRestTrack`). Pure.
 *
 * @param options - The options of the tween.
 * @returns True for a length with an ease and a delay at most.
 * @example
 * ```ts
 * isPlainTween({ ms: 0 }); // true
 * isPlainTween({ ms: 300, repeat: "forever" }); // false
 * ```
 */
function isPlainTween(options: TweenOptions): boolean {
  return (
    options.additive !== true &&
    options.segments === undefined &&
    options.repeat === undefined &&
    options.every === undefined &&
    options.reduced === undefined &&
    options.label === undefined
  );
}

/**
 * Keeps only the numeric fields of a tween target.
 *
 * @param to - The target fields a hook asked for.
 * @returns The numeric ones.
 */
function numbersOf(to: object): Record<string, number> {
  const numeric: Record<string, number> = {};

  for (const [field, entry] of Object.entries(to)) {
    if (typeof entry === "number") numeric[field] = entry;
  }

  return numeric;
}

/**
 * Runs one motion hook. A throwing hook is reported with the projection, the key and the hook
 * name, and the caller writes the diff directly instead.
 *
 * @param pctx - Domain context of the projection module.
 * @param view - The view being animated.
 * @param hook - Name of the hook, for the log entry.
 * @param run - The hook call.
 * @returns The motion, or `undefined` when the hook threw.
 */
export function runHook(
  pctx: ProjectionCtx,
  view: View,
  hook: string,
  run: () => Motion
): { motion: Motion } | undefined {
  try {
    return { motion: run() };
  } catch (error) {
    pctx.ctx.log.error(
      "world:motion-hook-failed",
      { projection: view.projection, key: view.key, hook },
      asError(error)
    );

    return undefined;
  }
}

/**
 * The peers of a call outside a reconcile, as `settle` and the loop the sweep starts make it:
 * both sides are the items of the last reconcile.
 *
 * @param mounted - The mounted projection.
 * @returns The peers, the same item table as new and as old.
 */
export function restingPeers(mounted: Mounted): Peers {
  return { next: mounted.items, previous: mounted.items };
}

/**
 * Plays the `loop` hook of a view, when its projection has one. The motion is not kept with the
 * view's handles: a change cancels those, and the loop runs until the view dies or a flush ends
 * its tracks.
 *
 * @param pctx - Domain context of the projection module.
 * @param view - The view that loops.
 * @param spec - The projection spec.
 * @param peers - The new and the old items of the projection.
 */
export function startLoop(
  pctx: ProjectionCtx,
  view: View,
  spec: AnyProjectionSpec,
  peers: Peers
): void {
  const loop = spec.motion?.loop;

  if (loop === undefined) return;

  runHook(pctx, view, "loop", () => loop(createViewHandle(pctx, view, peers)));
}

/**
 * The stored value of one rest component as it stands under the loop of the view: what the
 * additive tracks of the driver add right now is taken off each numeric field. Where the result
 * is at rest within `REST_TOLERANCE`, the exact rest value stands in, so the float noise of the
 * subtraction is no difference. Without a loop on the component, and with a driver that reports
 * no offsets, it is the stored value itself.
 *
 * It is what every comparison with the rest pose reads: the loose components of a settle, the
 * question of a rollback and the convergence check. So a view that only sways or bobs is home,
 * and a view something moved is not, in whatever field.
 *
 * @param pctx - Domain context of the projection module.
 * @param view - The view to read.
 * @param value - The rest value of the component, which names its type.
 * @returns The value under the loop, or `undefined` for a tag and for a missing component.
 */
export function valueUnderLoop(
  pctx: ProjectionCtx,
  view: View,
  value: AnyComponentValue
): Readonly<Record<string, unknown>> | undefined {
  const stored = storedValue(pctx, view.entity, value.type);

  if (stored === undefined || value.value === true) return stored;

  const rest = value.value as Record<string, unknown>;
  const offsets = loopOffsets(pctx, view.entity, asComponent(value.type));
  let under: Record<string, unknown> | undefined;

  for (const [field, offset] of Object.entries(offsets)) {
    const current = stored[field];

    if (typeof current !== "number") continue;

    const below = current - offset;

    under ??= { ...stored };
    under[field] = atRest(below, rest[field]) ? rest[field] : below;
  }

  return under ?? stored;
}

/**
 * The rest components that are off their rest value and that no running track drives. The loop
 * of a view counts for neither. It drives no component: it adds an offset to the rest pose and
 * owns nothing. And its offset is no distance from the rest pose: the value under the loop is
 * what is compared. So a looping view is loose exactly when a view without a loop would be.
 *
 * @param pctx - Domain context of the projection module.
 * @param view - The view to check.
 * @returns The names of the loose components.
 */
export function looseComponents(pctx: ProjectionCtx, view: View): string[] {
  const driven = drivenComponents(pctx, view.entity);
  const loose: string[] = [];

  for (const [name, value] of view.rest) {
    if (driven.has(name) || value.value === true) continue;

    const under = valueUnderLoop(pctx, view, value);

    if (
      under !== undefined &&
      !deepEquals(
        under,
        restWithNeutrals(value.type, value.value as Record<string, unknown>, under)
      )
    ) {
      loose.push(name);
    }
  }

  return loose;
}

/**
 * Plays the settle of a view: the projection's own hook, or the built-in `toRest` for every loose
 * component over `settleMs`.
 *
 * @param pctx - Domain context of the projection module.
 * @param view - The view to bring home.
 * @param spec - The projection spec.
 * @param peers - The new and the old items of the projection.
 * @param components - The loose component names.
 */
export function playSettle(
  pctx: ProjectionCtx,
  view: View,
  spec: AnyProjectionSpec,
  peers: Peers,
  components: readonly string[]
): void {
  if (components.length === 0) return;

  const handle = createViewHandle(pctx, view, peers);
  const custom = spec.motion?.settle;

  if (custom === undefined) {
    for (const name of components) {
      const value = view.rest.get(name);

      if (value !== undefined) view.handles.push(handle.toRest(asComponent(value.type)));
    }

    return;
  }

  const played = runHook(pctx, view, "settle", () => custom(handle, components));

  if (played === undefined) {
    writeRestUnderLoops(pctx, view, components);

    return;
  }

  if (played.motion !== undefined) view.handles.push(played.motion);
}

/**
 * Writes fields of one rest component at once while a loop of the view may run. A field a loop
 * adds to is written with the offset on top, so the picture does not lose the offset for a
 * frame. Its new value is first handed to the driver: the driver keeps its own base for such a
 * field and would write the old one back with its next frame. A track of 0 ms to the rest value
 * does that, and it is finished at once. So the base is moved before this call returns, whatever
 * cancels the motions of the view next and also in a world that is not live, and no handle is
 * left with the view. The shown value is written last: a driver that adds no offset on `finish`
 * must not have the last word. A field no loop adds to is written as it is, and muted fields are
 * left out.
 *
 * @param pctx - Domain context of the projection module.
 * @param view - The view to write.
 * @param value - The rest value of the component, which names its type.
 * @param patch - The fields to write, with their rest values.
 */
function writeUnderLoop(
  pctx: ProjectionCtx,
  view: View,
  value: AnyComponentValue,
  patch: Readonly<Record<string, unknown>>
): void {
  const offsets = loopOffsets(pctx, view.entity, asComponent(value.type));
  const shown: Record<string, unknown> = {};
  const based: Record<string, number> = {};

  for (const [field, entry] of Object.entries(patch)) {
    const offset = offsets[field];

    if (offset === undefined || typeof entry !== "number") {
      shown[field] = entry;

      continue;
    }

    shown[field] = entry + offset;
    based[field] = entry;
  }

  if (Object.keys(based).length > 0) {
    startTrack(pctx, view.entity, asComponent(value.type), based, {
      ms: 0,
      ease: "linear",
      delayMs: 0,
      additive: false
    }).finish();
  }

  writeUnmuted(pctx, view.entity, value, shown);
}

/**
 * Writes the rest values of the named components at once where a loop of the view may still
 * run: in play mode, and when `settle(entity)` writes in a world that is not live. A value under
 * a loop keeps the offset on top and reaches the driver too, as `writeUnderLoop` says. A direct
 * reconcile needs none of this and uses `writeRestNow`: its flush ends every loop.
 *
 * @param pctx - Domain context of the projection module.
 * @param view - The view to correct.
 * @param components - The component names to write.
 */
export function writeRestUnderLoops(
  pctx: ProjectionCtx,
  view: View,
  components: readonly string[]
): void {
  for (const name of components) {
    const value = view.rest.get(name);

    if (value === undefined || value.value === true) continue;

    writeUnderLoop(pctx, view, value, restHome(pctx, view, value));
  }
}

/**
 * Writes the rest values of the named components at once, leaving out muted fields. It is the
 * write of a direct reconcile, whose flush ends every loop of the view: a value written under a
 * loop that runs on goes through `writeRestUnderLoops`.
 *
 * @param pctx - Domain context of the projection module.
 * @param view - The view to correct.
 * @param components - The component names to write.
 */
export function writeRestNow(pctx: ProjectionCtx, view: View, components: readonly string[]): void {
  for (const name of components) {
    const value = view.rest.get(name);

    if (value === undefined || value.value === true) continue;

    writeUnmuted(pctx, view.entity, value, restHome(pctx, view, value));
  }
}

/**
 * Cancels every running motion of a view. Values stay where they are, which is what makes the
 * next motion start from the current picture.
 *
 * @param view - The view.
 */
export function cancelHandles(view: View): void {
  for (const handle of view.handles) handle.cancel();
  view.handles = [];
}

/**
 * Finishes every running motion of a view: the load, restore, unmount and fast-mode path.
 *
 * @param view - The view.
 */
export function finishHandles(view: View): void {
  for (const handle of view.handles) handle.finish();
  view.handles = [];
}

/**
 * Tells whether any motion of a view still runs.
 *
 * @param view - The view.
 * @returns True while one handle is active.
 */
export function stillMoving(view: View): boolean {
  const handles = view.handles;
  const count = handles.length;

  // Per moving view per frame: an index loop, no callback.
  for (let index = 0; index < count; index += 1) {
    if (handles[index]?.active() === true) return true;
  }

  return false;
}

/**
 * Tells whether a stored field is at its rest value. Two numbers match within `REST_TOLERANCE`,
 * anything else must be deeply equal.
 *
 * @param stored - The field as the entity carries it.
 * @param rest - The field of the rest pose.
 * @returns True when the field needs no correction.
 * @example
 * ```ts
 * atRest(195.000_000_000_000_06, 195); // true
 * atRest(195.01, 195); // false
 * ```
 */
function atRest(stored: unknown, rest: unknown): boolean {
  if (typeof stored === "number" && typeof rest === "number") {
    return Math.abs(stored - rest) <= REST_TOLERANCE;
  }

  return deepEquals(stored, rest);
}

/**
 * The fields of one rest component that are off their rest value: muted fields left out, numbers
 * within `REST_TOLERANCE`. The value under the loop of the view is what is compared, so the
 * offset of a loop is no miss, and a miss in a field a loop adds to is one. A tag and a component
 * the entity does not carry answer nothing.
 *
 * @param pctx - Domain context of the projection module.
 * @param view - The view to check.
 * @param name - Name of the rest component.
 * @param value - The rest value of that component.
 * @returns The fields to write to bring the component home, by field name, with their rest
 *   values.
 */
function offRestFields(
  pctx: ProjectionCtx,
  view: View,
  name: string,
  value: AnyComponentValue
): Record<string, unknown> {
  const patch: Record<string, unknown> = {};

  if (value.value === true) return patch;

  const under = valueUnderLoop(pctx, view, value);

  if (under === undefined) return patch;

  const muted = mutedFields(pctx, view.entity, name);

  const rest = restWithNeutrals(value.type, value.value as Record<string, unknown>, under);

  for (const [field, entry] of Object.entries(rest)) {
    if (!muted.has(field) && !atRest(under[field], entry)) patch[field] = entry;
  }

  return patch;
}

/**
 * Tells whether a view carries a component off its rest value: a field another writer owns does
 * not count, a number counts as at rest within `REST_TOLERANCE`, and what a loop adds does not
 * count. A rollback asks it before it settles a view whose item did not change.
 *
 * @param pctx - Domain context of the projection module.
 * @param view - The view to check.
 * @returns True when at least one field of one rest component is off its rest value.
 */
export function standsOffRest(pctx: ProjectionCtx, view: View): boolean {
  for (const [name, value] of view.rest) {
    if (Object.keys(offRestFields(pctx, view, name, value)).length > 0) return true;
  }

  return false;
}

/**
 * The convergence check of the last motion: every rest component is compared with the value
 * under the loop of the view, muted fields excluded, numbers within `REST_TOLERANCE`. A
 * difference is written and reported. A field a loop adds to is handed to the driver and written
 * with the offset on top, so the correction does not jump and is not undone by the loop.
 *
 * @param pctx - Domain context of the projection module.
 * @param view - The view that came to rest.
 */
export function checkConvergence(pctx: ProjectionCtx, view: View): void {
  for (const [name, value] of view.rest) {
    const patch = offRestFields(pctx, view, name, value);

    if (Object.keys(patch).length === 0) continue;

    writeUnderLoop(pctx, view, value, patch);
    pctx.ctx.log.warn("world:view-corrected", {
      projection: view.projection,
      key: view.key,
      component: name
    });
  }
}
