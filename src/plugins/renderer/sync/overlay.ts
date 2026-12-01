/**
 * @file renderer/sync — the overlay step: which views an overlay keeps as one picture or covers, its dim and the HUD
 * parts it fades, all written in one step of the render phase, after every writer of the frame and before the
 * decision (spec 22 O5–O10). A game without an overlay and a HUD part pays one size check.
 */
import type { Entity, LayerSpec } from "../../world/types";
import { HudPart, Overlay, OverlayLevel, type OverlayValue, Transform } from "../components";
import type { OverlayEventDetail, PixiContainer, PixiModule } from "../types";
import { dropUnder, dropUnders, stepDims, stepHold, stepParts } from "./overlay-look";
import { clearRange, rangeHolds, stepRange } from "./overlay-range";
import {
  clampedReturn,
  endReturnOf,
  endReturns,
  HUD_REST,
  runOf,
  sameReturn,
  startReturn,
  stepReturns
} from "./overlay-return";
import { isLeaving, parentOf } from "./pose";
import type {
  ActiveRange,
  OverlayEventSink,
  OverlayMode,
  OverlayPhase,
  OverlayRecord,
  OverlayReport,
  OverlayState,
  SyncCtx,
  SyncState
} from "./types";
import { applyHudPose, writeHudPose } from "./views";

/** How deep a `Parent` chain or a walk up the tree goes. */
const MAX_DEPTH = 32;

/** The owner `ui` gives the entities it spawns: the only overlays honoured (O4.8). */
const UI_OWNER_NAME = "ui";

/**
 * Tells whether this is a dev build, where the warnings of the step are logged.
 *
 * @returns True when `__MOKU_GAME_DEV__` is defined and true.
 */
function isDev(): boolean {
  return typeof __MOKU_GAME_DEV__ !== "undefined" && __MOKU_GAME_DEV__;
}

/**
 * Logs one warning once per code and entity, in dev builds.
 *
 * @param sctx - Domain context of the sync module.
 * @param code - The log event, also the key of the once-rule with the entity.
 * @param entity - The entity it is about.
 * @param data - The fields of the line.
 */
function warnOnce(
  sctx: SyncCtx,
  code: string,
  entity: Entity,
  data: Readonly<Record<string, unknown>>
): void {
  if (!(typeof __MOKU_GAME_DEV__ !== "undefined" && __MOKU_GAME_DEV__)) return;

  const warned = sctx.ctx.state.sync.overlay.warned;
  const key = `${code}:${entity}`;

  if (warned.has(key)) return;

  warned.add(key);
  sctx.ctx.log.warn(code, { entity, ...data });
}

/**
 * Tells whether a value is a list of strings: the shape of a `hud` key list.
 *
 * @param value - The value of `hud`.
 * @returns True for an array of strings.
 * @example
 * ```ts
 * isKeyList(["energy", "gems"]); // true
 * ```
 */
function isKeyList(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every(item => typeof item === "string");
}

/**
 * Copies the marker into the record's own value, clamped (O1): `dim` into [0, 1], `fade` to 0 or more, an unknown
 * `cover` as `"none"`, a `hud` that is not `"all"`, `"none"`, `"under"` or a key list as `"all"`, a `hold` or a
 * `hudInert` that is no boolean as `false` (a `hudInert` a value stored by an older engine lacks is `false` and quiet);
 * one dev warning per field. A `hudInert` of `true` with `hud` `"none"` or `"under"` has no effect and warns once
 * (`renderer:hud-inert-unused`); the value is kept.
 *
 * @param sctx - Domain context of the sync module.
 * @param entity - The marked entity.
 * @param into - The record's value.
 * @param raw - The marker as the entity carries it.
 */
function clampInto(
  sctx: SyncCtx,
  entity: Entity,
  into: OverlayValue,
  raw: Readonly<OverlayValue>
): void {
  const dim = Number.isFinite(raw.dim) ? Math.min(1, Math.max(0, raw.dim)) : 0;
  const fade = Number.isFinite(raw.fade) ? Math.max(0, raw.fade) : 0;
  const cover = raw.cover === "opaque" ? "opaque" : "none";
  const hud =
    raw.hud === "all" || raw.hud === "none" || raw.hud === "under" || isKeyList(raw.hud)
      ? raw.hud
      : "all";
  const hold = raw.hold === true;
  const hudInert = raw.hudInert === true;
  // A value stored by an older engine has no field: `undefined` is quiet.
  const isInertMalformed = hudInert !== raw.hudInert && raw.hudInert !== undefined;
  // Per frame on a shipped value: checked before any warning is built, so a release build makes nothing.
  const isInertUnused = isDev() && hudInert && (hud === "none" || hud === "under");

  if (dim !== raw.dim) warnOnce(sctx, "renderer:overlay-value", entity, { field: "dim" });
  if (fade !== raw.fade) warnOnce(sctx, "renderer:overlay-value", entity, { field: "fade" });
  if (cover !== raw.cover) warnOnce(sctx, "renderer:overlay-value", entity, { field: "cover" });
  if (hud !== raw.hud) warnOnce(sctx, "renderer:overlay-value", entity, { field: "hud" });
  if (hold !== raw.hold) warnOnce(sctx, "renderer:overlay-value", entity, { field: "hold" });
  if (isInertMalformed) warnOnce(sctx, "renderer:overlay-value", entity, { field: "hudInert" });

  into.dim = dim;
  into.dimColor = Number.isFinite(raw.dimColor) ? raw.dimColor : 0;
  into.cover = cover;
  into.hud = hud;
  into.hudInert = hudInert;
  into.fade = fade;
  into.hold = hold;

  if (isInertUnused) warnOnce(sctx, "renderer:hud-inert-unused", entity, { hud });
}

/**
 * Copies an overlay's `hudReturn` again when the marker carries a new value (F240): one reference compared a frame; a
 * new reference with the same times, curves and keys (an inline literal a render writes again) keeps the copy; a
 * malformed one is absent, warned once. A curve or keys the copy could not read (F245) are warned once per overlay
 * each, with the key of `parts` they are in.
 *
 * @param sctx - Domain context of the sync module.
 * @param record - The overlay.
 * @param raw - The marker as the entity carries it.
 */
function copyReturn(sctx: SyncCtx, record: OverlayRecord, raw: Readonly<OverlayValue>): void {
  // per frame: one reference compared; a write of the marker gives a new value, and only then is it read.
  if (raw.hudReturn === record.hudReturnRaw) return;

  // The same value in a new object: compared field by field, nothing made.
  const isSame = sameReturn(raw.hudReturn, record.hudReturnRaw);

  record.hudReturnRaw = raw.hudReturn;

  if (isSame) return;

  const copy = clampedReturn(raw.hudReturn);

  record.hudReturn = copy;

  if (raw.hudReturn !== undefined && copy === undefined) {
    warnOnce(sctx, "renderer:overlay-hud-return-ignored", record.entity, {});
  }

  if (copy?.badEase === true) {
    warnOnce(sctx, "renderer:hud-return-ease", record.entity, {
      label: record.label,
      part: copy.badEasePart
    });
  }

  if (copy?.badKeys === true) {
    warnOnce(sctx, "renderer:hud-return-keys", record.entity, {
      label: record.label,
      part: copy.badKeysPart
    });
  }
}

/**
 * The return of the HUD parts of one overlay (F240): its `hudReturn` copied when it changed, a run started at its first
 * exit frame or when it is first seen leaving, and its run ended when it shows again.
 *
 * @param sctx - Domain context of the sync module.
 * @param record - The overlay, its phase and its value read this frame.
 * @param raw - The marker as the entity carries it.
 * @param isNew - The record was made this frame.
 */
function seeReturn(
  sctx: SyncCtx,
  record: OverlayRecord,
  raw: Readonly<OverlayValue>,
  isNew: boolean
): void {
  const { overlay, leave } = sctx.ctx.state.sync;
  const isExiting = record.phase === "exiting";
  const startsLeaving = isNew || record.turned === "exiting";

  copyReturn(sctx, record, raw);

  // The leave was cancelled: the overlay shows again, and its parts follow its level.
  if (!isExiting && overlay.returns.length > 0) endReturnOf(overlay, record.entity);
  if (isExiting && startsLeaving) startReturn(overlay, record, leave.reduced);
}

/**
 * The root of an entity's `Parent` chain, depth-bounded.
 *
 * @param sctx - Domain context of the sync module.
 * @param entity - The marked entity.
 * @returns The entity with no parent.
 */
function rootOf(sctx: SyncCtx, entity: Entity): Entity {
  const ecs = sctx.ctx.deps.world.ecs;
  let current = entity;

  for (let depth = 0; depth < MAX_DEPTH; depth += 1) {
    const parent = parentOf(ecs, current);

    if (parent === 0) return current;

    current = parent;
  }

  return current;
}

/** The layer list of a scene that declared none: no array made per frame. */
const NO_LAYERS: readonly LayerSpec[] = [];

/**
 * The index in the scene's list of the layer a root's top hangs in.
 *
 * @param state - The sync state.
 * @param list - The scene's layers.
 * @param container - The parent of the root's top.
 * @returns The index, or -1 for an orphan.
 */
function layerIndexOf(
  state: SyncState,
  list: readonly LayerSpec[],
  container: PixiContainer | null
): number {
  if (container === null) return -1;

  // per frame: the list walked by index, the table read by name; `for…of` over the frozen list makes an iterator.
  // eslint-disable-next-line unicorn/no-for-loop -- the indexed walk allocates nothing.
  for (let index = 0; index < list.length; index += 1) {
    const name = list[index]?.name;

    if (name !== undefined && state.layers.get(name)?.container === container) return index;
  }

  return -1;
}

/**
 * The index of the HUD layer in a scene's list. Pure.
 *
 * @param list - The scene's layers.
 * @returns The index of the layer above the overlays, -1 without one.
 * @example
 * ```ts
 * hudIndexOf([{ name: "scene", sort: "none" }, { name: "hud", sort: "none", above: "overlays" }]); // 1
 * ```
 */
function hudIndexOf(list: readonly LayerSpec[]): number {
  // eslint-disable-next-line unicorn/no-for-loop -- the list is frozen: `for…of` over it makes an iterator.
  for (let index = 0; index < list.length; index += 1) {
    if (list[index]?.above === "overlays") return index;
  }

  return -1;
}

/**
 * A new record for an overlay that appeared this frame.
 *
 * @param entity - The marked entity.
 * @param object - Its root's top object.
 * @param container - The layer container the root hangs in.
 * @returns The record, entering, live, with no dim.
 */
function createRecord(
  entity: Entity,
  object: PixiContainer,
  container: PixiContainer
): OverlayRecord {
  return {
    entity,
    label: "",
    top: entity,
    object,
    container,
    layer: "",
    layerIndex: 0,
    value: { ...Overlay.defaults },
    level: 0,
    phase: "entering",
    turned: undefined,
    mode: "live",
    dim: undefined,
    under: undefined,
    sized: false,
    seen: false,
    news: "open",
    hudReturnRaw: undefined,
    hudReturn: undefined
  };
}

/**
 * The phase of an overlay: leaving wins, then landed. Pure.
 *
 * @param leaving - The overlay or an ancestor carries `Exiting`.
 * @param landed - Its enter motion is over.
 * @returns The phase.
 * @example
 * ```ts
 * phaseOf(false, true); // "shown"
 * ```
 */
function phaseOf(leaving: boolean, landed: boolean): OverlayPhase {
  if (leaving) return "exiting";

  return landed ? "shown" : "entering";
}

/**
 * Finds and updates the record of one marked entity (O5.2): a ui element whose root hangs in a layer under the HUD
 * layer; its marker clamped, its level and its phase read. The record waits while the root has no view or hangs in no
 * layer. A new record notes `"open"`, a phase turned `"landed"` or `"leave"`.
 *
 * @param sctx - Domain context of the sync module.
 * @param entity - The marked entity.
 */
function seeOverlay(sctx: SyncCtx, entity: Entity): void {
  const state = sctx.ctx.state.sync;
  const ecs = sctx.ctx.deps.world.ecs;
  const owner = ecs.ownerOf(entity);

  // Only a ui element is an overlay.
  if (owner?.kind !== "plugin" || owner.name !== UI_OWNER_NAME) {
    warnOnce(sctx, "renderer:overlay-ignored", entity, { reason: "not a ui element" });

    return;
  }

  // Its root's view and the layer that view hangs in: the record waits until both are there.
  const top = rootOf(sctx, entity);
  const view = state.views.get(top);
  const raw = ecs.get(entity, Overlay);

  if (view === undefined || raw === undefined) return;

  const object = view.wrapper ?? view.object;
  const list = state.layerList ?? NO_LAYERS;
  const index = layerIndexOf(state, list, object.parent);
  const layer = list[index];

  if (layer === undefined || object.parent === null) return;

  const hud = hudIndexOf(list);

  // An overlay in or above the HUD layer is refused: the HUD stays over every overlay.
  if (hud !== -1 && index >= hud) {
    warnOnce(sctx, "renderer:overlay-above-hud", entity, { layer: layer.name });

    return;
  }

  // The record, found or made: its place, its level and its phase read again, a turn noted.
  const known = state.overlay.records.get(entity);
  const record = known ?? createRecord(entity, object, object.parent);
  const level = ecs.get(entity, OverlayLevel);
  const phase = phaseOf(isLeaving(ecs, entity), level?.landed === true);

  state.overlay.records.set(entity, record);
  record.label = state.views.get(entity)?.object.label ?? record.label;
  record.top = top;
  record.object = object;
  record.container = object.parent;
  record.layer = layer.name;
  record.layerIndex = index;
  record.level = Math.min(1, Math.max(0, level?.level ?? 0));
  // A new record opens in whatever phase it is found in; a known one notes the turn.
  const turned = known === undefined || phase === record.phase ? undefined : phase;

  record.turned = turned;
  if (turned !== undefined) record.news = turned === "exiting" ? "leave" : "landed";
  record.phase = phase;
  record.seen = true;
  clampInto(sctx, entity, record.value, raw);
  seeReturn(sctx, record, raw, known === undefined);
}

/**
 * Queues one `overlay` event line of an agent build.
 *
 * @param sctx - Domain context of the sync module.
 * @param record - The overlay.
 * @param what - What happened.
 * @param mode - Its mode now.
 */
function note(
  sctx: SyncCtx,
  record: OverlayRecord,
  what: OverlayEventDetail["what"],
  mode: OverlayMode
): void {
  if (!(typeof __MOKU_GAME_AGENT__ !== "undefined" && __MOKU_GAME_AGENT__)) return;

  sctx.ctx.state.sync.overlay.events.push({
    entity: record.entity,
    label: record.label,
    what,
    mode
  });
}

/**
 * Drops a record whose entity lost `Overlay` or its view: its dim and its HUD render layer go in this frame, the HUD
 * let go first when it held it, `"gone"` is noted and the pool is told a window closed (F255).
 *
 * @param sctx - Domain context of the sync module.
 * @param record - The overlay that left.
 */
function dropRecord(sctx: SyncCtx, record: OverlayRecord): void {
  dropUnder(sctx, record);

  if (record.dim !== undefined) {
    sctx.deps.demand.whole("overlay");
    if (!record.dim.destroyed) record.dim.destroy();
    record.dim = undefined;
  }

  note(sctx, record, "gone", modeReported(sctx.ctx.state.sync.overlay, record));
  sctx.ctx.state.sync.overlay.records.delete(record.entity);
  // The window is closed: the first rest after it gives its idle render targets back, whatever their size (F255).
  sctx.deps.host.windowClosed();
}

/**
 * The rank of a record: layer, then depth, then insertion in its layer container, the order Pixi draws them in.
 *
 * @param left - One record.
 * @param right - The other.
 * @returns Below 0 when `left` draws first.
 */
function compareRank(left: OverlayRecord, right: OverlayRecord): number {
  if (left.layerIndex !== right.layerIndex) return left.layerIndex - right.layerIndex;
  if (left.object.zIndex !== right.object.zIndex) return left.object.zIndex - right.object.zIndex;

  return left.container.getChildIndex(left.object) - right.container.getChildIndex(right.object);
}

/**
 * Fills `order` with the records bottom first: an insertion sort on the reused array, written in place and cut to the
 * count (V8 gives an array set to length 0 a new backing store at the next write).
 *
 * @param overlay - The overlay state.
 */
function sortOrder(overlay: OverlayState): void {
  const { order } = overlay;
  let count = 0;

  for (const record of overlay.records.values()) {
    let at = count;

    while (at > 0) {
      const before = order[at - 1];

      if (before === undefined || compareRank(before, record) <= 0) break;

      order[at] = before;
      at -= 1;
    }

    order[at] = record;
    count += 1;
  }

  order.length = count;
}

/**
 * The alpha a set of filters multiplies by: every enabled `AlphaFilter` among them.
 *
 * @param filters - The filters of a node, or none.
 * @param alphaFilter - Pixi's `AlphaFilter` class.
 * @returns The product of their alphas, 1 with none.
 */
function alphaOfFilters(
  filters: readonly unknown[] | null | undefined,
  alphaFilter: PixiModule["AlphaFilter"] | undefined
): number {
  if (filters === null || filters === undefined || alphaFilter === undefined) return 1;

  let alpha = 1;

  for (const filter of filters) {
    if (filter instanceof alphaFilter && filter.enabled) alpha *= filter.alpha;
  }

  return alpha;
}

/**
 * The alpha the marked view is drawn with (O5.3): the product of the alphas up to the stage root, times every enabled
 * `AlphaFilter` on the way; the filters of a view's top are read where they hang now (a kept view's stand-in). 0 when
 * a node is not visible.
 *
 * @param sctx - Domain context of the sync module.
 * @param record - The overlay.
 * @returns The drawn alpha.
 */
function drawnAlpha(sctx: SyncCtx, record: OverlayRecord): number {
  const state = sctx.ctx.state.sync;
  const view = state.views.get(record.entity);
  const root = state.root;

  if (view === undefined || root === undefined) return 0;

  const alphaFilter = sctx.deps.host.pixi()?.AlphaFilter;
  let alpha = 1;
  let node: PixiContainer | null = view.wrapper ?? view.object;

  for (let depth = 0; depth < MAX_DEPTH && node !== null; depth += 1) {
    if (node === root) return alpha;
    if (!node.visible) return 0;

    const owner = state.viewOfTop.get(node);
    const filters = owner === undefined ? node.filters : sctx.deps.kept.filterTarget(owner).filters;

    alpha *= node.alpha * alphaOfFilters(filters, alphaFilter);
    node = node.parent;
  }

  return 0;
}

/**
 * The mode of one overlay (O5.3): an opaque one covers once it has landed, is not leaving and is drawn at alpha 1, and
 * is live from its first exit frame; everything else keeps a picture.
 *
 * @param sctx - Domain context of the sync module.
 * @param record - The overlay.
 * @returns Its mode.
 */
function modeOf(sctx: SyncCtx, record: OverlayRecord): OverlayMode {
  if (record.value.cover === "opaque") {
    if (record.phase === "exiting") return "live";
    if (record.phase === "shown" && drawnAlpha(sctx, record) >= 1) return "cover";
  }

  return "freeze";
}

/**
 * The mode `debug.overlays()` and the event lines report: the owner's mode while its range is hidden or kept, `"live"`
 * for every overlay that owns no range and for a range drawn live.
 *
 * @param overlay - The overlay state.
 * @param record - The overlay.
 * @returns The reported mode.
 */
function modeReported(overlay: OverlayState, record: OverlayRecord): OverlayMode {
  return ownedRange(overlay, record)?.mode ?? "live";
}

/**
 * The range an overlay owns and keeps hidden or as a picture now (not drawn live).
 *
 * @param overlay - The overlay state.
 * @param record - The overlay.
 * @returns The range held now when this overlay owns it and its entries carry a reason; `undefined` otherwise.
 */
function ownedRange(overlay: OverlayState, record: OverlayRecord): ActiveRange | undefined {
  const range = overlay.active;

  return range !== undefined && range.owner === record.entity && range.reason !== undefined
    ? range
    : undefined;
}

/** What the walks of the records and the marked entities read, set before them: no closure per frame. */
const seeWalk: { sctx: SyncCtx | undefined } = { sctx: undefined };

/**
 * Marks a record not seen yet in this frame's walk of the marked entities.
 *
 * @param record - The record.
 */
function unsee(record: OverlayRecord): void {
  record.seen = false;
}

/**
 * Sees one entity that carries `Overlay` in the walk of `stepOverlays`.
 *
 * @param entity - The entity.
 */
function see(entity: Entity): void {
  if (seeWalk.sctx !== undefined) seeOverlay(seeWalk.sctx, entity);
}

/**
 * Drops a record whose entity was not seen in this frame's walk: its `Overlay` is gone.
 *
 * @param record - The record.
 */
function dropUnseen(record: OverlayRecord): void {
  if (!record.seen && seeWalk.sctx !== undefined) dropRecord(seeWalk.sctx, record);
}

/**
 * Tells whether the overlay step has nothing to do: no marked entity, no HUD part, no record, no range held and no
 * return of the HUD in progress.
 *
 * @param overlay - The overlay state.
 * @returns True when the step can return at once.
 */
function overlaysIdle(overlay: OverlayState): boolean {
  return (
    overlay.entities.size === 0 &&
    overlay.parts.size === 0 &&
    overlay.records.size === 0 &&
    overlay.active === undefined &&
    overlay.returns.length === 0
  );
}

/**
 * The overlay step of the render phase (the body of `SyncInternal.stepOverlays`): the records, their order and modes,
 * the dims and their HUD render layers, the range with its reasons and its picture, the overlay that holds the HUD
 * under its dim, and the HUD parts, in that order. New layers let the range and the HUD go first; both are built again
 * from the new layers in the same step.
 *
 * @param sctx - Domain context of the sync module.
 */
export function stepOverlays(sctx: SyncCtx): void {
  const state = sctx.ctx.state.sync;
  const overlay = state.overlay;

  if (state.root === undefined || overlaysIdle(overlay)) return;

  const wholes = sctx.deps.demand.wholes();

  // Only when it holds something: V8 gives an empty set a new table at every `clear()`, and the step runs every frame.
  if (overlay.flipped.size > 0) overlay.flipped.clear();

  if (wholes.has("layers")) {
    clearRange(sctx);
    // New layers: the HUD is let go and every render layer made again where the records hang now (U5).
    dropUnders(sctx);
    // The HUD of the new scene waits for no return of the old one (F240).
    endReturns(overlay);
  }

  // Before the overlays are seen: a run a leave starts this frame counts from 0.
  if (overlay.returns.length > 0) stepReturns(sctx);

  // per frame: a Map and a Set walked with `forEach` and callbacks made once, the order by index: a `for…of` V8 does not
  // fold away builds an iterator of 40 B a walk (measured on the still frame of a sheet that holds the HUD).
  seeWalk.sctx = sctx;
  // eslint-disable-next-line unicorn/no-array-for-each, unicorn/no-array-callback-reference -- a Map, no iterator.
  overlay.records.forEach(unsee);
  // eslint-disable-next-line unicorn/no-array-for-each, unicorn/no-array-callback-reference -- a Set, no iterator.
  overlay.entities.forEach(see);
  // eslint-disable-next-line unicorn/no-array-for-each, unicorn/no-array-callback-reference -- a Map, no iterator.
  overlay.records.forEach(dropUnseen);
  seeWalk.sctx = undefined;

  sortOrder(overlay);
  const { order } = overlay;

  // eslint-disable-next-line unicorn/no-for-loop -- the indexed walk allocates nothing.
  for (let index = 0; index < order.length; index += 1) {
    const record = order[index];

    if (record !== undefined) record.mode = modeOf(sctx, record);
  }

  stepDims(sctx, wholes);
  stepRange(sctx, wholes);

  // eslint-disable-next-line unicorn/no-for-loop -- the indexed walk allocates nothing.
  for (let index = 0; index < order.length; index += 1) {
    const record = order[index];

    if (record === undefined) continue;
    if (record.news !== undefined) note(sctx, record, record.news, modeReported(overlay, record));
    record.news = undefined;
  }

  stepHold(sctx);
  stepParts(sctx);
  overlay.left = false;
}

/**
 * Whether the endless cosmetic loops of an entity write nothing now: the overlay cases of `SyncApi.loopsHeld` (spec 26
 * adds the unseen ones). One check while no range is held.
 *
 * @param sctx - Domain context of the sync module.
 * @param entity - The entity a loop is about to write.
 * @returns True when the write would change nothing the player sees.
 */
export function loopsHeld(sctx: SyncCtx, entity: Entity): boolean {
  return rangeHolds(sctx.ctx.state.sync, entity);
}

/**
 * The overlays as `debug.overlays()` reports them, bottom first, as a fresh array.
 *
 * @param sctx - Domain context of the sync module.
 * @returns One report per overlay.
 */
export function overlayReports(sctx: SyncCtx): readonly OverlayReport[] {
  const state = sctx.ctx.state.sync;
  const overlay = state.overlay;

  if (state.root === undefined) return [];

  return overlay.order.map(record => {
    const owned = ownedRange(overlay, record);
    const run = runOf(overlay, record.entity);
    const report: OverlayReport = {
      entity: record.entity,
      label: record.label,
      phase: record.phase,
      mode: owned?.mode ?? "live",
      level: record.level,
      range: owned?.entries.length ?? 0,
      kept: owned !== undefined && sctx.deps.kept.kept(record.entity)
    };

    if (run !== undefined) {
      report.hudReturn = {
        delayMs: run.value.delayMs,
        fadeMs: run.reduced ? 0 : run.value.fadeMs,
        elapsed: run.elapsed
      };
    }

    return report;
  });
}

/**
 * Hands the queued `overlay` lines to the monitor, oldest first, and forgets them.
 *
 * @param sctx - Domain context of the sync module.
 * @param monitor - The monitor's event writer.
 */
export function drainOverlayEvents(sctx: SyncCtx, monitor: OverlayEventSink): void {
  const { events } = sctx.ctx.state.sync.overlay;

  if (events.length === 0) return;

  for (const detail of events) monitor.event("overlay", detail);

  events.length = 0;
}

/**
 * Lets a part go that lost its `HudPart` (F245): a view it still has is put at rest at once, so a walk it was in leaves
 * no pose on it; its alpha keeps what F240 left it. An entity being despawned may have lost its `Transform` first: its
 * view, about to be released, only has its pose numbers put at rest, and nothing is drawn on it.
 *
 * @param sctx - Domain context of the sync module.
 * @param entity - The part that left.
 */
function leavePart(sctx: SyncCtx, entity: Entity): void {
  const state = sctx.ctx.state.sync;
  const view = state.views.get(entity);

  state.overlay.parts.delete(entity);
  if (view === undefined) return;

  view.hudWalking = false;

  if (sctx.ctx.deps.world.ecs.get(entity, Transform) !== undefined) {
    applyHudPose(sctx, entity, view, HUD_REST);

    return;
  }

  writeHudPose(view, HUD_REST);
  view.hudTurned = false;
}

/**
 * Watches the two components of the step: the entities that carry `Overlay` and `HudPart`, the ones there already
 * included.
 *
 * @param sctx - Domain context of the sync module.
 * @returns The removers of the four hooks.
 */
export function watchOverlays(sctx: SyncCtx): Array<() => void> {
  const overlay = sctx.ctx.state.sync.overlay;
  const ecs = sctx.ctx.deps.world.ecs;

  for (const [entity] of ecs.query(Overlay)) overlay.entities.add(entity);
  for (const [entity] of ecs.query(HudPart)) overlay.parts.add(entity);

  return [
    ecs.onAdded(Overlay, entity => overlay.entities.add(entity)),
    ecs.onRemoved(Overlay, entity => overlay.entities.delete(entity)),
    ecs.onAdded(HudPart, entity => overlay.parts.add(entity)),
    ecs.onRemoved(HudPart, entity => leavePart(sctx, entity))
  ];
}
