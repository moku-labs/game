/**
 * @file world/projection — one reconcile: keyed items of the model against the live views, with
 * the cause table, the component diff, the retarget policy and the despawn queue.
 */

import type { Hint } from "../../flow/types";
import type { Snapshot } from "../../model/types";
import { asError } from "../../time/error";
import type { AnyComponentValue, Entity } from "../ecs/types";
import { deepEquals, diffComponents } from "./diff";
import { cancelTracks } from "./driver";
import { routeHint } from "./hints";
import {
  cancelHandles,
  createViewHandle,
  finishHandles,
  looseComponents,
  type Peers,
  playSettle,
  runHook,
  standsOffRest,
  stillMoving,
  writeRestNow,
  writeRestUnderLoops
} from "./motions";
import { birthMask, checkDrift, seedMutes } from "./mutes";
import {
  dequeueRevive,
  despawnView,
  dropIfStill,
  enqueueExit,
  flushMounted,
  forgetDeadElements
} from "./queue";
import type {
  AnyProjectionSpec,
  ChangeHook,
  Counts,
  Mounted,
  ProjectionCtx,
  ReconcileOptions,
  View
} from "./types";
import { collectView, createViewRecord, spawnFlagged, storedValue, writeValue } from "./views";
import { coolShown, type HeldRecord, heldFor, sameItem, showHeld, writeDifference } from "./warm";

/**
 * Creates the empty set of used hints. It lives in its own non-exported function because lint
 * rule L5 refuses a collection built inside an exported declaration.
 *
 * @returns An empty set of hints.
 */
function emptyHintSet(): Set<Hint> {
  return new Set();
}

/**
 * Yields the component values behind a list of names, skipping a name the map does not hold.
 *
 * @param source - The component table to read.
 * @param names - The names the diff produced.
 * @yields {AnyComponentValue} One value per name the table holds.
 */
function* valuesOf(
  source: ReadonlyMap<string, AnyComponentValue>,
  names: readonly string[]
): Generator<AnyComponentValue> {
  for (const name of names) {
    const value = source.get(name);

    if (value !== undefined) yield value;
  }
}

/**
 * Fresh counters of one reconcile.
 *
 * @returns Every count at zero.
 */
function emptyCounts(): Counts {
  return {
    projections: 0,
    entered: 0,
    changed: 0,
    exited: 0,
    revived: 0,
    queued: 0,
    hintsRouted: 0,
    hintsDropped: 0
  };
}

/**
 * The name of the one component the diff compares by identity: the `Tree` of a screen, whose node
 * is a foreign object the world only carries.
 *
 * @param pctx - Domain context of the projection module.
 * @returns The component name.
 */
function treeName(pctx: ProjectionCtx): string {
  return pctx.deps.components.Tree.componentName;
}

/**
 * Finds the hint of one entry and records that it was used.
 *
 * @param pctx - Domain context of the projection module.
 * @param projection - Name of the projection.
 * @param key - The model key.
 * @param used - The hints that reached an entry.
 * @returns The hint, or `undefined`.
 */
function hintFor(
  pctx: ProjectionCtx,
  projection: string,
  key: string,
  used: Set<Hint>
): Hint | undefined {
  const hint = routeHint(pctx.ctx.state.projection.hints, projection, key);

  if (hint !== undefined) used.add(hint);

  return hint;
}

/**
 * Plays how a view comes when the reconcile plays motions: the `enter` hook and the `loop` hook,
 * then the settle of what is loose. The loop is not kept with the view's handles: a change cancels
 * those, and the loop runs until the view dies. A direct reconcile plays neither hook; the view
 * then owes its loop, which the sweep starts.
 *
 * @param pctx - Domain context of the projection module.
 * @param spec - The projection spec.
 * @param view - The view that came: spawned now, or shown from a warm window.
 * @param entry - The key, its item, the peers, the mode and the used hints.
 * @param entry.key - The model key.
 * @param entry.item - The model item.
 * @param entry.peers - The new and the old items.
 * @param entry.direct - Whether the reconcile writes without motions.
 * @param entry.used - The hints that reached an entry.
 */
function playEnter(
  pctx: ProjectionCtx,
  spec: AnyProjectionSpec,
  view: View,
  entry: { key: string; item: unknown; peers: Peers; direct: boolean; used: Set<Hint> }
): void {
  const hook = spec.motion?.enter;
  const loop = spec.motion?.loop;

  if (entry.direct) {
    view.loopOwed = true;
    pctx.ctx.state.projection.owedLoops += 1;

    return;
  }

  if (hook === undefined && loop === undefined) return;

  const handle = createViewHandle(pctx, view, entry.peers);

  if (hook !== undefined) {
    const hint = hintFor(pctx, spec.name, entry.key, entry.used);
    const played = runHook(pctx, view, "enter", () => hook(handle, entry.item, hint, "change"));

    if (played?.motion !== undefined) view.handles.push(played.motion);
  }

  if (loop !== undefined) runHook(pctx, view, "loop", () => loop(handle));

  playSettle(pctx, view, spec, entry.peers, looseComponents(pctx, view));
}

/**
 * A key that is new: spawn the entity with the projection's layer and the view components, then
 * play how it comes (`playEnter`). A view of a projection the running build mounts is spawned bare,
 * flagged building, then given its components in the same order: the `onAdded` hooks of a plugin
 * then tell it apart (F97).
 *
 * @param pctx - Domain context of the projection module.
 * @param spec - The projection spec.
 * @param mounted - The mounted projection.
 * @param entry - The key, its item, the peers, the mode and the used hints.
 * @param entry.key - The model key.
 * @param entry.item - The model item.
 * @param entry.peers - The new and the old items.
 * @param entry.direct - Whether the reconcile writes without motions.
 * @param entry.used - The hints that reached an entry.
 */
function enterEntry(
  pctx: ProjectionCtx,
  spec: AnyProjectionSpec,
  mounted: Mounted,
  entry: { key: string; item: unknown; peers: Peers; direct: boolean; used: Set<Hint> }
): void {
  const values = collectView(pctx, spec, entry.item);
  const state = pctx.ctx.state.projection;
  // Asked before the spawn: a `when` that throws spawns nothing, as a `view` that throws.
  const mask = birthMask(state, spec, entry.item);
  const building = state.building;
  let entity: Entity;

  if (building?.mounted.get(spec.name) === mounted) {
    entity = spawnFlagged(pctx, spec, values, building.entities);
  } else {
    // `Layer` first: the ecs fires `onAdded` in list order, and the `Tree` hook of `ui` reads the
    // layer a JSX root draws in when it fires.
    const layer = pctx.deps.components.Layer({ name: spec.layer });

    entity = pctx.deps.ecs.spawn({ kind: "projection", name: spec.name }, [
      layer,
      ...values.values()
    ]);
  }

  const view = createViewRecord(
    entity,
    spec.name,
    entry.key,
    entry.item,
    values,
    entry.direct ? "mount" : "change"
  );

  view.mask = mask;
  // The spawn wrote the `initialOnly` fields from `view`; from here on they are another writer's.
  seedMutes(state, spec, view);

  mounted.live.set(entry.key, view);
  state.byEntity.set(entity, view);
  state.membershipVersion += 1;

  playEnter(pctx, spec, view, entry);
}

/**
 * A key that is new while a warm window holds its view: the held view is shown instead of a spawn,
 * the same entity, built already. An item with the content of the warm one runs no `view` and
 * writes nothing; another one has the difference written directly, with no `change` hook. Then it
 * comes as a spawned view does (`playEnter`). A `view` that throws leaves the window held, as an
 * enter that throws spawns nothing.
 *
 * @param pctx - Domain context of the projection module.
 * @param spec - The projection spec.
 * @param mounted - The mounted projection.
 * @param record - The warm record that holds the view of the key.
 * @param entry - The key, its item, the peers, the mode and the used hints.
 * @param entry.key - The model key.
 * @param entry.item - The model item.
 * @param entry.peers - The new and the old items.
 * @param entry.direct - Whether the reconcile writes without motions.
 * @param entry.used - The hints that reached an entry.
 */
function adoptEntry(
  pctx: ProjectionCtx,
  spec: AnyProjectionSpec,
  mounted: Mounted,
  record: HeldRecord,
  entry: { key: string; item: unknown; peers: Peers; direct: boolean; used: Set<Hint> }
): void {
  showWithItem(pctx, spec, mounted, record, entry, heldDifference(pctx, spec, record, entry.item));
}

/**
 * The output of `view` a held view needs to show an item: none for an item with the content of the held one, else
 * `view(item)`. A `view` that throws throws here, before anything is shown.
 *
 * @param pctx - Domain context of the projection module.
 * @param spec - The projection spec.
 * @param record - The warm record that holds the view.
 * @param item - The item the view is shown with.
 * @returns The component values, or `undefined` when nothing is to be written.
 */
function heldDifference(
  pctx: ProjectionCtx,
  spec: AnyProjectionSpec,
  record: HeldRecord,
  item: unknown
): Map<string, AnyComponentValue> | undefined {
  return sameItem(record.item, item) ? undefined : collectView(pctx, spec, item);
}

/**
 * Shows the held view of a record with an item: the record is shown, then the item is stored (no `view` ran) or the
 * difference `next` is written directly, with no `change` hook, and the view comes as a spawned view does
 * (`playEnter`).
 *
 * @param pctx - Domain context of the projection module.
 * @param spec - The projection spec.
 * @param mounted - The mounted projection.
 * @param record - The warm record that holds the view.
 * @param entry - The key, its item, the peers, the mode and the used hints.
 * @param entry.key - The model key.
 * @param entry.item - The model item.
 * @param entry.peers - The new and the old items.
 * @param entry.direct - Whether the reconcile writes without motions.
 * @param entry.used - The hints that reached an entry.
 * @param next - The output of `view(item)`, or `undefined` for an item with the held one's content.
 */
function showWithItem(
  pctx: ProjectionCtx,
  spec: AnyProjectionSpec,
  mounted: Mounted,
  record: HeldRecord,
  entry: { key: string; item: unknown; peers: Peers; direct: boolean; used: Set<Hint> },
  next: Map<string, AnyComponentValue> | undefined
): void {
  const view = record.view;

  showHeld(pctx, mounted, record, entry.direct ? "mount" : "change");

  if (next === undefined) {
    view.item = entry.item;
    checkDrift(pctx, spec, view);
  } else {
    writeDifference(pctx, spec, view, next, entry.item);
  }

  playEnter(pctx, spec, view, entry);
}

/**
 * The record whose held view takes the place of a live view: a warm record holds a view of the live key, not shown
 * (the open view of a gated window, built under its dim, F202), and the new item differs in content from the live
 * one. `heldFor` is asked first: with nothing warm it reads one size. The gate's own dim → dim commit (a new object,
 * the same content) swaps nothing.
 *
 * @param pctx - Domain context of the projection module.
 * @param spec - The projection spec.
 * @param live - The live view of the key.
 * @param item - The new item, another object than the live one's.
 * @returns The record, or `undefined` when the live view changes as before.
 */
export function swapFor(
  pctx: ProjectionCtx,
  spec: AnyProjectionSpec,
  live: View,
  item: unknown
): HeldRecord | undefined {
  const held = heldFor(pctx.ctx.state.projection, spec.name, live.key);

  return held === undefined || sameItem(live.item, item) ? undefined : held;
}

/**
 * Swaps the held view of a record in for the live view of its key: the new item's `view` runs first, then the live
 * view leaves at once (out of `live`, the cause `"discard"`, despawned with no exit hook) and the held view is shown
 * with the item (`showWithItem`: the difference written if any, its enter played). A `view` that throws is logged as
 * a projection that failed and changes nothing: the key keeps its live view and the record its held one until the
 * next commit.
 *
 * @param pctx - Domain context of the projection module.
 * @param spec - The projection spec.
 * @param mounted - The mounted projection.
 * @param live - The live view of the key.
 * @param record - The record that holds the next view of the key.
 * @param entry - The key, its item, the peers, the mode and the used hints.
 * @param entry.key - The model key.
 * @param entry.item - The model item.
 * @param entry.peers - The new and the old items.
 * @param entry.direct - Whether the reconcile writes without motions.
 * @param entry.used - The hints that reached an entry.
 * @returns True when the held view was swapped in.
 */
function swapEntry(
  pctx: ProjectionCtx,
  spec: AnyProjectionSpec,
  mounted: Mounted,
  live: View,
  record: HeldRecord,
  entry: { key: string; item: unknown; peers: Peers; direct: boolean; used: Set<Hint> }
): boolean {
  let next: Map<string, AnyComponentValue> | undefined;

  try {
    next = heldDifference(pctx, spec, record, entry.item);
  } catch (error) {
    pctx.ctx.log.error("world:projection-failed", { projection: spec.name }, asError(error));

    return false;
  }

  live.cause = "discard";
  despawnView(pctx, mounted, live);
  showWithItem(pctx, spec, mounted, record, entry, next);

  return true;
}

/**
 * A key whose item is another object than before: structural changes are written, a changed
 * component with a hook is handed to it and one without is written directly, then the retarget
 * settles what is loose. A view no motion moves after that gets its pending `lift(false)`.
 *
 * In play mode an item with the same content is no change: when the component diff is empty the
 * new item is stored and nothing else happens. No motion of the view is cancelled, no hook runs,
 * nothing is written, no loose component is settled and no hint is used. A `from` that builds a
 * new object on every commit so keeps the motions of its views. A direct reconcile, and a forced
 * one, project the item as before.
 *
 * @param pctx - Domain context of the projection module.
 * @param spec - The projection spec.
 * @param view - The live view.
 * @param entry - The item, the peers, the mode, the force flag, the used hints and the list a
 *   direct reconcile fills.
 * @param entry.item - The new model item.
 * @param entry.peers - The new and the old items.
 * @param entry.direct - Whether the reconcile writes without motions.
 * @param entry.force - Whether an unchanged item is projected again.
 * @param entry.used - The hints that reached an entry.
 * @param entry.rewritten - The views a direct reconcile wrote, written again after its flush.
 * @returns False when the item has the same content as before and was only stored.
 */
function changeEntry(
  pctx: ProjectionCtx,
  spec: AnyProjectionSpec,
  view: View,
  entry: {
    item: unknown;
    peers: Peers;
    direct: boolean;
    force: boolean;
    used: Set<Hint>;
    rewritten: View[];
  }
): boolean {
  const next = collectView(pctx, spec, entry.item);
  const { added, changed, removed } = diffComponents(view.rest, next, treeName(pctx));
  const previous = view.item;
  const plays = !entry.direct && !entry.force;

  if (plays && added.length + changed.length + removed.length === 0) {
    view.item = entry.item;
    checkDrift(pctx, spec, view);

    return false;
  }

  for (const value of valuesOf(next, added)) writeValue(pctx, view.entity, value);
  for (const value of valuesOf(view.rest, removed)) pctx.deps.ecs.remove(view.entity, value.type);

  view.rest = next;
  view.item = entry.item;
  checkDrift(pctx, spec, view);

  if (entry.direct) {
    // Every rest key, not only the changed ones: a load during a motion has to converge in this
    // frame, so a component a cancelled motion left off its rest pose is written too.
    finishHandles(view);
    writeRestNow(pctx, view, [...next.keys()]);
    entry.rewritten.push(view);

    return true;
  }

  cancelHandles(view);

  const handle = createViewHandle(pctx, view, entry.peers);
  const hint = hintFor(pctx, spec.name, view.key, entry.used);
  const written: string[] = [];

  for (const name of changed) {
    // The stored table erases the item type; the spec that produced it typed the hook.
    const hook = spec.motion?.change?.[name] as ChangeHook<unknown> | undefined;

    if (hook === undefined) {
      written.push(name);

      continue;
    }

    const played = runHook(pctx, view, `change:${name}`, () =>
      hook(handle, previous, entry.item, hint)
    );

    if (played === undefined) written.push(name);
    else if (played.motion !== undefined) view.handles.push(played.motion);
  }

  // The loop of the view runs on: a value written under it keeps the offset and reaches the driver.
  writeRestUnderLoops(pctx, view, written);
  playSettle(pctx, view, spec, entry.peers, looseComponents(pctx, view));
  // The motions were cancelled: when no new one started, a pending `lift(false)` takes effect.
  dropIfStill(pctx, view);

  return true;
}

/**
 * A key that came back while its exit still played: the SAME view is revived, no `enter` and no
 * `change` hook runs, and one settle over the loose components brings it home. A view no motion
 * moves after that gets its pending `lift(false)`. Its cause is the way it came back.
 *
 * @param pctx - Domain context of the projection module.
 * @param spec - The projection spec.
 * @param mounted - The mounted projection.
 * @param view - The queued view.
 * @param entry - The item, the peers, the mode and the list a direct reconcile fills.
 * @param entry.item - The new model item.
 * @param entry.peers - The new and the old items.
 * @param entry.direct - Whether the reconcile writes without motions.
 * @param entry.rewritten - The views a direct reconcile wrote, written again after its flush.
 */
function reviveEntry(
  pctx: ProjectionCtx,
  spec: AnyProjectionSpec,
  mounted: Mounted,
  view: View,
  entry: { item: unknown; peers: Peers; direct: boolean; rewritten: View[] }
): void {
  cancelHandles(view);
  dequeueRevive(pctx, mounted, view, spec);
  view.cause = entry.direct ? "mount" : "change";

  const next = collectView(pctx, spec, entry.item);
  const { added, removed } = diffComponents(view.rest, next, treeName(pctx));

  for (const value of valuesOf(next, added)) writeValue(pctx, view.entity, value);
  for (const value of valuesOf(view.rest, removed)) pctx.deps.ecs.remove(view.entity, value.type);

  view.rest = next;
  view.item = entry.item;
  checkDrift(pctx, spec, view);

  if (entry.direct) {
    writeRestNow(pctx, view, [...next.keys()]);
    entry.rewritten.push(view);

    return;
  }

  playSettle(pctx, view, spec, entry.peers, looseComponents(pctx, view));
  // The exit motion was cancelled: when no settle started, a pending `lift(false)` takes effect.
  dropIfStill(pctx, view);
}

/**
 * A live key that is gone: despawned at once without an `exit` hook, otherwise moved into the
 * despawn queue where it stays drawn until its motion ends. The view leaves with the cause of the
 * reconcile, so a removal hook can ask how it left.
 *
 * @param pctx - Domain context of the projection module.
 * @param spec - The projection spec.
 * @param mounted - The mounted projection.
 * @param view - The view that left.
 * @param entry - The peers, the mode and the used hints.
 * @param entry.peers - The new and the old items.
 * @param entry.direct - Whether the reconcile writes without motions.
 * @param entry.used - The hints that reached an entry.
 */
function exitEntry(
  pctx: ProjectionCtx,
  spec: AnyProjectionSpec,
  mounted: Mounted,
  view: View,
  entry: { peers: Peers; direct: boolean; used: Set<Hint> }
): void {
  const hook = spec.motion?.exit;
  const state = pctx.ctx.state.projection;

  mounted.live.delete(view.key);
  state.membershipVersion += 1;
  view.cause = entry.direct ? "mount" : "change";
  // A window a warm record showed closes: the record is built again in idle frames.
  coolShown(state, spec.name, view);

  if (entry.direct || hook === undefined) {
    despawnView(pctx, mounted, view);

    return;
  }

  cancelHandles(view);
  enqueueExit(pctx, mounted, view, spec);

  const handle = createViewHandle(pctx, view, entry.peers);
  const hint = hintFor(pctx, spec.name, view.key, entry.used);
  const played = runHook(pctx, view, "exit", () => hook(handle, view.item, hint, "change"));

  if (played?.motion !== undefined) view.handles.push(played.motion);
  if (!stillMoving(view)) despawnView(pctx, mounted, view);
}

/**
 * A live key whose item did not change, on a rollback: the same object, or in play mode a new
 * one with the same content. The failed node committed nothing, so no entry brings back a view
 * it moved with a motion or a timeline. A view that stands off its rest pose is settled as
 * `projection.settle(entity)` does: its motions are cancelled and the settle is played for the
 * loose components. With nothing loose a pending `lift(false)` takes effect. A view that stands
 * on its rest pose is left alone, so its motions run on. That holds for a view that loops too:
 * the value under its loop is what is compared. A direct reconcile only remembers the view: its
 * rest pose is written after the flush, in `writeUnchanged`.
 *
 * @param pctx - Domain context of the projection module.
 * @param spec - The projection spec.
 * @param view - The live view whose item is the same as before.
 * @param entry - The peers, the mode and the list a direct reconcile fills.
 * @param entry.peers - The new and the old items.
 * @param entry.direct - Whether the reconcile writes without motions.
 * @param entry.unchanged - The unchanged views of a direct reconcile, written after its flush.
 */
function settleUnchanged(
  pctx: ProjectionCtx,
  spec: AnyProjectionSpec,
  view: View,
  entry: { peers: Peers; direct: boolean; unchanged: View[] }
): void {
  if (entry.direct) {
    entry.unchanged.push(view);

    return;
  }

  if (!standsOffRest(pctx, view)) return;

  cancelHandles(view);
  playSettle(pctx, view, spec, entry.peers, looseComponents(pctx, view));
  // The motions were cancelled: when no new one started, a pending `lift(false)` takes effect.
  dropIfStill(pctx, view);
}

/**
 * The entry of a key that has a live view. The same object, or in play mode the same content: nothing to project. A
 * restore and a load still write its rest pose, once for every live view, in `convergeMounted`; a rollback settles it
 * when it stands off it. A warm record that holds the next view of the key (a gated window's open view, built under
 * its dim) has it swapped in, or nothing happens when its `view` throws. Otherwise the view changes.
 *
 * @param pctx - Domain context of the projection module.
 * @param spec - The projection spec.
 * @param mounted - The mounted projection.
 * @param live - The live view of the key.
 * @param entry - The key, its item, the peers, the mode, the flags and the used hints.
 * @param entry.key - The model key.
 * @param entry.item - The model item.
 * @param entry.peers - The new and the old items.
 * @param entry.direct - Whether the reconcile writes without motions.
 * @param entry.force - Whether an unchanged item is projected again.
 * @param entry.settle - Whether an unchanged view that stands off its rest pose is settled.
 * @param entry.used - The hints that reached an entry.
 * @param entry.unchanged - The unchanged views of a direct reconcile that settles.
 * @param entry.rewritten - The views a direct reconcile wrote, written again after its flush.
 * @param counts - The counters of this reconcile.
 */
function applyLive(
  pctx: ProjectionCtx,
  spec: AnyProjectionSpec,
  mounted: Mounted,
  live: View,
  entry: {
    key: string;
    item: unknown;
    peers: Peers;
    direct: boolean;
    force: boolean;
    settle: boolean;
    used: Set<Hint>;
    unchanged: View[];
    rewritten: View[];
  },
  counts: Counts
): void {
  // A play reconcile takes a new object with the same content for the same item: `view` is a projection of the
  // item, so it would give the same output (F230: ~70 board items a merge). A direct reconcile writes as before.
  const same =
    !entry.force &&
    (live.item === entry.item || (!entry.direct && deepEquals(live.item, entry.item)));

  if (same) live.item = entry.item;

  const swap = same ? undefined : swapFor(pctx, spec, live, entry.item);

  if (swap !== undefined) {
    if (swapEntry(pctx, spec, mounted, live, swap, entry)) counts.entered += 1;
  } else if (!same && changeEntry(pctx, spec, live, entry)) {
    counts.changed += 1;
  } else if (entry.settle) {
    settleUnchanged(pctx, spec, live, entry);
  }
}

/**
 * Routes one key of the new state to the entry it belongs to: a live view changes, or gives its place to the next
 * view a warm record holds of its key, a queued view revives, a key a warm window holds is shown, an unknown key
 * enters.
 *
 * @param pctx - Domain context of the projection module.
 * @param spec - The projection spec.
 * @param mounted - The mounted projection.
 * @param entry - The key, its item, the peers, the mode, the flags and the used hints.
 * @param entry.key - The model key.
 * @param entry.item - The model item.
 * @param entry.peers - The new and the old items.
 * @param entry.direct - Whether the reconcile writes without motions.
 * @param entry.force - Whether an unchanged item is projected again.
 * @param entry.settle - Whether an unchanged view that stands off its rest pose is settled.
 * @param entry.used - The hints that reached an entry.
 * @param entry.unchanged - The unchanged views of a direct reconcile that settles.
 * @param entry.rewritten - The views a direct reconcile wrote, written again after its flush.
 * @param counts - The counters of this reconcile.
 */
export function applyEntry(
  pctx: ProjectionCtx,
  spec: AnyProjectionSpec,
  mounted: Mounted,
  entry: {
    key: string;
    item: unknown;
    peers: Peers;
    direct: boolean;
    force: boolean;
    settle: boolean;
    used: Set<Hint>;
    unchanged: View[];
    rewritten: View[];
  },
  counts: Counts
): void {
  const live = mounted.live.get(entry.key);

  if (live !== undefined) {
    applyLive(pctx, spec, mounted, live, entry, counts);

    return;
  }

  const queued = mounted.queue.find(view => view.key === entry.key);

  if (queued === undefined) {
    const held = heldFor(pctx.ctx.state.projection, spec.name, entry.key);

    if (held === undefined) enterEntry(pctx, spec, mounted, entry);
    else adoptEntry(pctx, spec, mounted, held, entry);

    counts.entered += 1;

    return;
  }

  reviveEntry(pctx, spec, mounted, queued, entry);
  counts.revived += 1;
}

/**
 * Sends every live key that is gone from the new state through the exit entry.
 *
 * @param pctx - Domain context of the projection module.
 * @param spec - The projection spec.
 * @param mounted - The mounted projection.
 * @param next - The items of the new state, by key.
 * @param entry - The peers, the mode and the used hints.
 * @param entry.peers - The new and the old items.
 * @param entry.direct - Whether the reconcile writes without motions.
 * @param entry.used - The hints that reached an entry.
 * @param counts - The counters of this reconcile.
 */
function exitGone(
  pctx: ProjectionCtx,
  spec: AnyProjectionSpec,
  mounted: Mounted,
  next: ReadonlyMap<string, unknown>,
  entry: { peers: Peers; direct: boolean; used: Set<Hint> },
  counts: Counts
): void {
  // eslint-disable-next-line unicorn/no-useless-spread -- iterated while mutated
  for (const view of [...mounted.live.values()]) {
    if (next.has(view.key)) continue;

    exitEntry(pctx, spec, mounted, view, entry);
    counts.exited += 1;
  }
}

/**
 * Reads the keyed items of one projection, `from` reading the value last fed to it (`undefined`
 * for one never fed). A held projection (`hold`) shows none: `from` is not read, and the warm step
 * keeps its first item built and hidden. A throw from `from` or `key` is reported and the
 * projection is skipped for this reconcile.
 *
 * @param pctx - Domain context of the projection module.
 * @param spec - The projection spec.
 * @param snapshot - The model snapshot of this reconcile.
 * @returns The items by key, or `undefined` when the projection threw.
 */
function keyedItems(
  pctx: ProjectionCtx,
  spec: AnyProjectionSpec,
  snapshot: Snapshot
): Map<string, unknown> | undefined {
  const next = new Map<string, unknown>();
  const state = pctx.ctx.state.projection;

  if (state.held.has(spec.name)) return next;

  try {
    const source = spec.from(snapshot.player, snapshot.session, state.fed.get(spec.name));

    if (!Array.isArray(source)) {
      // A screen: one plain object, drawn under the name of the projection.
      if (source !== undefined && source !== null)
        next.set(spec.key?.(source) ?? spec.name, source);

      return next;
    }

    const key = spec.key;

    if (key === undefined) {
      throw new Error(
        `[game] Projection "${spec.name}" reads a list but declares no key.\n` +
          "  Add key(item), or let from return one object."
      );
    }

    for (const item of source) {
      const name = key(item);

      if (next.has(name)) {
        pctx.ctx.log.warn("world:duplicate-key", { projection: spec.name, key: name });

        continue;
      }

      next.set(name, item);
    }
  } catch (error) {
    pctx.ctx.log.error("world:projection-failed", { projection: spec.name }, asError(error));

    return undefined;
  }

  return next;
}

/**
 * The last step of a reconcile a restore or a load caused: every live view is written to its rest
 * pose, whether its item changed or not. An aborted node finishes its animation, which leaves a
 * view on the end pose, and a view whose item is the same object as before is never touched by
 * the entries. It runs after the flush: every handle is finished and every track of the entity is
 * cancelled by then, also an additive one, which writes its base back when it ends. So nothing
 * writes after it. Muted fields are left out, and `view` does not run again.
 *
 * @param pctx - Domain context of the projection module.
 * @param mounted - The mounted projection, already flushed.
 */
function convergeMounted(pctx: ProjectionCtx, mounted: Mounted): void {
  for (const view of mounted.live.values()) writeRestNow(pctx, view, [...view.rest.keys()]);
}

/**
 * The last step of a direct reconcile that does not converge: every view an entry wrote is
 * written to its rest pose once more. The flush cancels the loop of a view with its other
 * tracks, and the driver writes the base it kept for the fields the loop added to back: the old
 * rest value. So the write of the entry, which came before the flush, would be lost in those
 * fields. Muted fields are left out.
 *
 * @param pctx - Domain context of the projection module.
 * @param rewritten - The live views a changed or revived entry wrote in this reconcile.
 */
function writeAgain(pctx: ProjectionCtx, rewritten: readonly View[]): void {
  for (const view of rewritten) writeRestNow(pctx, view, [...view.rest.keys()]);
}

/**
 * The last step of a direct reconcile a rollback caused: an unchanged view that stands off its
 * rest pose is written to it. It runs after the flush, as `convergeMounted` does and for the same
 * reason: the flush finishes the motions of the view, and a cancelled additive track writes its
 * base back, so the rest write has to come last. Muted fields are left out.
 *
 * @param pctx - Domain context of the projection module.
 * @param unchanged - The live views whose item did not change in this reconcile.
 */
function writeUnchanged(pctx: ProjectionCtx, unchanged: readonly View[]): void {
  for (const view of unchanged) {
    if (standsOffRest(pctx, view)) writeRestNow(pctx, view, [...view.rest.keys()]);
  }
}

/**
 * The same last step for the elements another plugin owns, which no reconcile of a projection
 * meets: each is written to the rest pose its owner recorded with `setRest`. Every track on the
 * entity is ended first, so nothing writes after it. Only a component the entity still carries
 * is written and muted fields are left out. An element that is leaving has its tracks ended and
 * keeps its place. The recorded pose and the registered key of an entity that is gone are
 * dropped before anything is written. A pose recorded for a projection view is skipped: its own
 * rest pose wins, as in `restOf`, and it is already home.
 *
 * @param pctx - Domain context of the projection module.
 */
function convergeElements(pctx: ProjectionCtx): void {
  const { ecs, components } = pctx.deps;
  const state = pctx.ctx.state.projection;

  forgetDeadElements(pctx);

  for (const [entity, rest] of state.rests) {
    if (state.byEntity.has(entity)) continue;

    cancelTracks(pctx, entity);

    if (ecs.has(entity, components.Exiting)) continue;

    const carried: string[] = [];

    for (const [name, value] of rest) {
      if (storedValue(pctx, entity, value.type) !== undefined) carried.push(name);
    }

    writeRestNow(pctx, createViewRecord(entity, "", "", undefined, rest), carried);
  }
}

/**
 * Tells every `onConverged` listener that the picture is home, so an owner puts back what only
 * it knows: `ui` builds its roots again. A listener that throws is logged and the others still
 * run.
 *
 * @param pctx - Domain context of the projection module.
 */
function tellConverged(pctx: ProjectionCtx): void {
  // eslint-disable-next-line unicorn/no-useless-spread -- a listener may remove itself
  for (const listener of [...pctx.ctx.state.projection.converged]) {
    try {
      listener();
    } catch (error) {
      pctx.ctx.log.error("world:converged-listener-failed", {}, asError(error));
    }
  }
}

/**
 * Reconciles one mounted projection against the snapshot.
 *
 * @param pctx - Domain context of the projection module.
 * @param spec - The projection spec.
 * @param mounted - The mounted projection.
 * @param snapshot - The model snapshot of this reconcile.
 * @param options - Mode, force flag, converge flag and settle flag of this reconcile.
 * @param counts - The counters of this reconcile.
 * @param used - The hints that reached an entry.
 */
function reconcileOne(
  pctx: ProjectionCtx,
  spec: AnyProjectionSpec,
  mounted: Mounted,
  snapshot: Snapshot,
  options: ReconcileOptions,
  counts: Counts,
  used: Set<Hint>
): void {
  const next = keyedItems(pctx, spec, snapshot);

  if (next === undefined) return;

  const peers: Peers = { next, previous: mounted.items };
  const unchanged: View[] = [];
  const rewritten: View[] = [];
  const entry = {
    peers,
    direct: options.direct,
    settle: options.settle,
    used,
    unchanged,
    rewritten
  };

  try {
    for (const [key, item] of next) {
      applyEntry(pctx, spec, mounted, { ...entry, key, item, force: options.force }, counts);
    }

    exitGone(pctx, spec, mounted, next, entry, counts);
  } catch (error) {
    if (options.strict === true) throw error;

    pctx.ctx.log.error("world:projection-failed", { projection: spec.name }, asError(error));

    return;
  }

  mounted.items = next;
  mounted.seen = snapshot;

  if (options.direct) flushMounted(pctx, mounted);

  // A converge writes every live view, so it covers what the other two steps would write.
  if (options.converge) {
    convergeMounted(pctx, mounted);
  } else {
    writeAgain(pctx, rewritten);
    writeUnchanged(pctx, unchanged);
  }

  counts.queued += mounted.queue.length;
}

/**
 * Tells whether a play reconcile would change nothing in a projection: its last reconcile read the same `player` and
 * `session` trees, and nothing forces, converges or settles it. A scene mounts its projections direct after the commit
 * of its node; the next frame's reconcile of that commit then skips them (≈2 ms a switch on a Galaxy A26, F61).
 *
 * @param mounted - The mounted projection.
 * @param snapshot - The state of this reconcile.
 * @param options - How this reconcile runs.
 * @returns True when the projection is passed over.
 */
function isCurrent(mounted: Mounted, snapshot: Snapshot, options: ReconcileOptions): boolean {
  const seen = mounted.seen;

  return (
    seen !== undefined &&
    !options.direct &&
    !options.force &&
    !options.converge &&
    !options.settle &&
    seen.player === snapshot.player &&
    seen.session === snapshot.session
  );
}

/**
 * Reconciles the projections of one table against the snapshot: every one, or the named ones only.
 * A projection whose last reconcile read the same trees is passed over as `skipBy` decides; `runWith`
 * is how the others run.
 *
 * @param pctx - Domain context of the projection module.
 * @param table - The mounted projections, or the ones a build mounts aside.
 * @param snapshot - The model snapshot of this reconcile.
 * @param skipBy - The options of the reconcile that was asked for.
 * @param runWith - The options each projection of this table is reconciled with.
 * @param counts - The counters of this reconcile.
 * @param used - The hints that reached an entry.
 */
function reconcileTable(
  pctx: ProjectionCtx,
  table: ReadonlyMap<string, Mounted>,
  snapshot: Snapshot,
  skipBy: ReconcileOptions,
  runWith: ReconcileOptions,
  counts: Counts,
  used: Set<Hint>
): void {
  const specs = pctx.ctx.state.projection.specs;

  for (const [name, mounted] of table) {
    if (skipBy.names !== undefined && !skipBy.names.includes(name)) continue;

    const spec = specs.get(name);

    if (spec === undefined || isCurrent(mounted, snapshot, skipBy)) continue;

    counts.projections += 1;
    reconcileOne(pctx, spec, mounted, snapshot, runWith, counts, used);
  }
}

/**
 * Tells whether a mounted projection is not on a list: one a reconcile limited to the list passes over.
 *
 * @param mounted - The mounted projections.
 * @param names - The list, the coming scene's.
 * @returns True when one is left out.
 */
function passesOver(mounted: ReadonlyMap<string, Mounted>, names: readonly string[]): boolean {
  for (const name of mounted.keys()) {
    if (!names.includes(name)) return true;
  }

  return false;
}

/**
 * Runs one reconcile over every mounted projection, or over the named ones only, or over the table
 * the options name. A reconcile of every mounted projection reaches the projections a running build
 * mounts aside too, direct, so a store change during the build reaches the coming scene and none of
 * its views plays a motion unseen; the mounted projections the coming scene drops are passed over
 * until the build ends. A converging one then brings the elements other plugins own home and tells
 * their owners.
 *
 * @param pctx - Domain context of the projection module.
 * @param options - Which projections, play or direct, whether `view` is forced, whether every
 *   live view and every element is brought to its rest pose at the end, and whether an unchanged
 *   view that stands off its rest pose is settled.
 */
export function reconcile(pctx: ProjectionCtx, options: ReconcileOptions): void {
  const state = pctx.ctx.state.projection;
  const snapshot = pctx.ctx.deps.model.store.snapshot();
  const counts = emptyCounts();
  const used = emptyHintSet();
  const building = state.building;
  const whole = options.table === undefined && options.names === undefined;
  // While a scene is built aside, a mounted projection the coming list drops keeps what it shows: it leaves at the
  // commit as it stood when the switch began, as in a one-block switch, which unmounts it in the block that commits
  // the next node. The projections both lists name follow the store.
  const skipBy = whole && building !== undefined ? { ...options, names: building.names } : options;

  if (whole && building !== undefined && passesOver(state.mounted, building.names)) {
    building.held = options.force || building.held === "rerun" ? "rerun" : "change";
  }

  reconcileTable(pctx, options.table ?? state.mounted, snapshot, skipBy, options, counts, used);

  if (whole && building !== undefined) {
    const aside = { ...options, direct: true };

    reconcileTable(pctx, building.mounted, snapshot, options, aside, counts, used);
  }

  if (options.converge) {
    convergeElements(pctx);
    tellConverged(pctx);
  }

  counts.hintsRouted = used.size;
  counts.hintsDropped = state.hints.length - used.size;

  if (pctx.ctx.config.reconciledEvent) {
    pctx.ctx.emit("world:reconciled", { mode: options.direct ? "direct" : "play", ...counts });
  }
}
