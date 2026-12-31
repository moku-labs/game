/**
 * @file renderer/sync — API factory. One pass owns every display object: nothing else in the
 * engine creates, moves, sorts or destroys a Pixi node.
 */
import { asError } from "../../time/error";
import type { Time } from "../../time/types";
import { Layer, Order } from "../../world/ecs/define";
import type { ComponentHandle, Entity } from "../../world/types";
import { Display, NineSlice, Parent, Shape, Sprite, Transform } from "../components";
import type { Unseen } from "../demand/types";
import type { PixiContainer, PixiFilter, PixiTexture, RendererCtx, SyncModule } from "../types";
import { provideDisplay, updateAdapterView } from "./adapters";
import { shareAsks } from "./asks";
import { boundsOf, hitBoxOf, layerOf } from "./bounds";
import {
  attachHeld,
  buildReady,
  buildRuns,
  dropAside,
  heldWaiting,
  sortAside,
  stepAside,
  takeBuildWork
} from "./build";
import { checkDrawnSize } from "./drawn";
import { eachEntity, isEmptyList } from "./each";
import {
  applySwitched,
  canvasPassesOf,
  forgetLeft,
  renderPassesOf,
  setArea,
  setFilters
} from "./filters";
import { installFont, isFontInstalled } from "./fonts";
import { destroyTexture, freeAllGoing, freeGoing, holdGoing } from "./going";
import { forgetBuild } from "./held";
import { clearHidden } from "./hidden";
import { hitAll, hitTest } from "./hit-test";
import { clearLayers, layerContainer, resort, syncLayers } from "./layers";
import { dropLeave, forgetLeave, landLeave, playLeave, showLeave, stepLeave } from "./leave";
import { drawOverdraw } from "./overdraw";
import {
  drainOverlayEvents,
  loopsHeld,
  overlayReports,
  stepOverlays,
  watchOverlays
} from "./overlay";
import { hudReturnReports } from "./overlay-return";
import { forgetOverlays } from "./overlay-state";
import { pickCopy } from "./pick";
import { destroyPools, detach, dropPooled } from "./pools";
import { parentOf } from "./pose";
import { releaseStep } from "./release";
import { createSyncSystem } from "./system";
import { clearFrames, createCompressed, createTexture, sliceTexture } from "./textures";
import { afterLeave, captureLeave, handBody } from "./transition";
import { checkTree } from "./tree-check";
import type {
  CompressedFile,
  CreateTextureOptions,
  DebugSwitches,
  DisplayAdapter,
  DisplayEntry,
  FilterSlot,
  FilterSlotQuad,
  HitBox,
  HudReturnReport,
  LeaveLook,
  OverlayEventSink,
  OverlayReport,
  SliceFrame,
  SyncCounts,
  SyncCtx,
  SyncDeps,
  TextureProvider,
  TransitionBodyKind,
  View,
  WarmListener,
  WhyEntry
} from "./types";
import { stopUploads, uploadStep, uploadTextures } from "./upload";
import {
  applyNineSlice,
  applyShape,
  applySprite,
  applyTransform,
  attach,
  createView,
  dropView,
  wrapForPicture,
  writeVisual
} from "./views";
import {
  canWarm,
  expectHandOver,
  holdingNow,
  startWarm,
  warmFilter,
  warmingNow,
  warmStep
} from "./warm";

/** Label of the container the viewport transform is written on. */
const ROOT_LABEL = "renderer.root";

/** What `debug.hudReturns()` answers outside a dev or agent build: one frozen list, never written. */
const NO_HUD_RETURNS: readonly HudReturnReport[] = Object.freeze([]);

/** The change steps of a pass that write an entity's view: what `runStep` does for each changed component. */
const STEP = {
  transform: 0,
  sprite: 1,
  nineSlice: 2,
  shape: 3,
  order: 4,
  layer: 5,
  parent: 6,
  adapter: 7
} as const;

/**
 * The mark of the quiet context: a write the kept cache makes for its picture changes no pixel and marks nothing.
 */
function noMark(): void {
  // Nothing to judge: the frame draws the same pixels.
}

/**
 * Copies a change set, so a pass can clear it and still know what it took. It lives in its own
 * non-exported function because lint rule L5 refuses a collection built inside an exported
 * declaration.
 *
 * @param entities - The change set of the frame.
 * @returns A copy of it.
 */
function copyOf(entities: ReadonlySet<Entity>): Set<Entity> {
  return new Set(entities);
}

/**
 * A fresh entity set, made in a function so the module-scope rule sees no collection literal.
 *
 * @returns An empty set.
 */
function emptyEntitySet(): Set<Entity> {
  return new Set();
}

/**
 * The entities a rebuild makes a view for: the ones that name a layer, then the ones that name a parent. A child of a
 * ui tree names no layer (F131).
 *
 * @param ctx - Domain context of the renderer plugin.
 * @returns The entities to build, each once.
 */
function hungEntities(ctx: RendererCtx): Set<Entity> {
  const ecs = ctx.deps.world.ecs;
  const waiting = emptyEntitySet();

  for (const [entity] of ecs.query(Layer)) waiting.add(entity);
  for (const [entity] of ecs.query(Parent)) waiting.add(entity);

  return waiting;
}

/**
 * Where the walk of `shown` stopped for an entity's view, walked again only when `passesVersion` moved since (E4): an
 * entity with several endless loops is walked once, and the loops of a still board are answered from their records
 * (spec 26 R1.7.3). A record is made at an entity's first ask and written in place after.
 *
 * @param sctx - Domain context of the sync module.
 * @param entity - The entity a loop is about to write.
 * @returns Where the walk stopped; `"other"` while inert and for an entity without a view.
 */
function unseenOf(sctx: SyncCtx, entity: Entity): Unseen {
  const state = sctx.ctx.state.sync;

  if (state.root === undefined || !state.views.has(entity)) return "other";

  const known = state.held.get(entity);

  // per loop and frame: the answer stands while nothing that moves the version changed the tree.
  if (known !== undefined && known.at === state.passesVersion) return known.answer;

  const answer = sctx.deps.demand.unseenBy(entity);

  if (known === undefined) state.held.set(entity, { answer, at: state.passesVersion });
  else {
    known.answer = answer;
    known.at = state.passesVersion;
  }

  return answer;
}

/**
 * The unseen cases of `loopsHeld` (spec 26 R1.7.1), asked after the overlay cases answered false: a view under a view
 * at alpha 0 always holds; the view's own alpha 0 holds unless the loop writes its alpha; a leaf off the screen holds
 * unless the loop writes its place. Every other stop holds nothing: an empty shape's own loop may be what fills it,
 * and a kept view is still shown through its quad.
 *
 * @param sctx - Domain context of the sync module.
 * @param entity - The entity a loop is about to write.
 * @param reveals - What the loop writes that could show the view again.
 * @returns True when the write would change nothing the player can see.
 */
function unseenHolds(
  sctx: SyncCtx,
  entity: Entity,
  reveals: "alpha" | "place" | "both" | undefined
): boolean {
  const unseen = unseenOf(sctx, entity);

  if (unseen === "alpha-above") return true;
  if (unseen === "alpha-own") return reveals !== "alpha" && reveals !== "both";
  if (unseen === "off-screen") return reveals !== "place" && reveals !== "both";

  return false;
}

/**
 * Creates the sync module: the world hooks, the one system, the texture registry and the hit
 * test.
 *
 * @param ctx - Domain context of the renderer plugin.
 * @param deps - The injected `host`, `viewport` and `demand` modules.
 * @returns The sync API and its internal half.
 */
export function createSyncApi(ctx: RendererCtx, deps: SyncDeps): SyncModule {
  const sctx: SyncCtx = { ctx, deps };
  // The kept cache's own writes draw the same pixels, so they mark nothing (spec 23 D4, as OQ23-7 for "kept").
  const quiet: SyncCtx = {
    ctx,
    deps: { ...deps, demand: { ...deps.demand, mark: noMark, markMoved: noMark } }
  };
  const state = ctx.state.sync;
  // What a pass with nothing to build hands its change steps: made once, so a still frame builds no set.
  const nothingBuilt: ReadonlySet<Entity> = emptyEntitySet();

  /** The entities the running pass built: its change steps skip them. Set by every pass that does work. */
  let built: ReadonlySet<Entity> = nothingBuilt;
  /** The adapter registration whose component the adapter step walks now. */
  let adapterEntry: DisplayEntry | undefined;

  /**
   * Logs the throw of one entity's work: it costs that entity, never the frame.
   *
   * @param entity - The entity being worked on.
   * @param error - What it threw.
   */
  const report = (entity: Entity, error: unknown): void => {
    ctx.log.error(
      "renderer: sync failed for an entity",
      { entity, label: state.views.get(entity)?.object.label },
      asError(error)
    );
  };

  /**
   * Runs one piece of work for one entity. A throw costs that entity, never the frame.
   *
   * @param entity - The entity being worked on.
   * @param work - What to do.
   */
  const guard = (entity: Entity, work: () => void): void => {
    try {
      work();
    } catch (error) {
      report(entity, error);
    }
  };

  /**
   * Runs work on the view of an entity, when it has one.
   *
   * @param entity - The entity.
   * @param work - What to do with its view.
   */
  const withView = (entity: Entity, work: (view: View) => void): void => {
    const view = state.views.get(entity);

    if (view === undefined) return;

    guard(entity, () => work(view));
  };

  /**
   * Marks an entity whose view has to be built in the next pass. Nothing is collected while the
   * renderer draws nothing, so an inert run keeps its change sets empty.
   *
   * @param entity - The entity a watched component appeared on.
   */
  const markAdded = (entity: Entity): void => {
    if (state.root === undefined) return;

    state.added.add(entity);
  };

  /**
   * Marks an entity whose view has to go in the next pass.
   *
   * @param entity - The entity a watched component left.
   */
  const markRemoved = (entity: Entity): void => {
    if (state.root === undefined) return;

    state.removed.add(entity);
  };

  /**
   * Marks an entity whose `Parent` was removed. `world` records no change for a removed
   * component, so without this the view would stay in the old parent's wrapper.
   *
   * @param entity - The entity that lost its parent.
   */
  const markReparented = (entity: Entity): void => {
    if (state.root === undefined) return;

    state.reparented.add(entity);
  };

  /**
   * Hangs a view again where it belongs now, under its parent or in its layer, at its own pose, sorted by the rule
   * of the place it hangs in. A `Sprite` of a picture with two sizes picks its copy again under its new chain (spec
   * 37), and draws it when it changed.
   *
   * @param entity - The entity.
   * @param view - Its view.
   */
  const rehang = (entity: Entity, view: View): void => {
    attach(sctx, entity, view);
    if (pickCopy(sctx, entity, view)) writeVisual(sctx, entity, view);
    applyTransform(sctx, entity, view);
    resort(sctx, entity, view);
  };

  /**
   * Writes what one changed component asks of an entity's view (step 4).
   *
   * @param step - The change step, a `STEP` value.
   * @param entity - The entity.
   * @param view - Its view.
   */
  const runStep = (step: number, entity: Entity, view: View): void => {
    switch (step) {
      case STEP.transform: {
        // Placement: a moved entity gets a new transform and may sort differently.
        applyTransform(sctx, entity, view);
        resort(sctx, entity, view);
        break;
      }
      case STEP.sprite: {
        // Look: a new size or fit changes the stretch the transform folds into the scale.
        if (applySprite(sctx, entity, view)) applyTransform(sctx, entity, view);
        break;
      }
      case STEP.nineSlice: {
        applyNineSlice(sctx, entity, view);
        break;
      }
      case STEP.shape: {
        applyShape(sctx, entity, view);
        break;
      }
      case STEP.order: {
        // Draw order: only the position among the siblings changed.
        resort(sctx, entity, view);
        break;
      }
      case STEP.layer: {
        // Tree position: the view moves to another layer and is sorted there.
        attach(sctx, entity, view);
        resort(sctx, entity, view);
        break;
      }
      case STEP.parent: {
        rehang(entity, view);
        break;
      }
      default: {
        if (view.display === adapterEntry) updateAdapterView(sctx, entity, view);
      }
    }
  };

  /**
   * Runs one change step on one entity's view, its throw costing that entity only: the try is here, once, not in the
   * walk of the change list.
   *
   * @param step - The change step, a `STEP` value.
   * @param entity - The entity.
   * @param view - Its view.
   */
  const guardedStep = (step: number, entity: Entity, view: View): void => {
    try {
      runStep(step, entity, view);
    } catch (error) {
      report(entity, error);
    }
  };

  /**
   * Runs one change step on an entity's view, unless the entity has none or this pass built it a moment ago.
   *
   * @param step - The change step, a `STEP` value.
   * @param entity - The entity.
   */
  const stepOn = (step: number, entity: Entity): void => {
    if (built.has(entity)) return;

    const view = state.views.get(entity);

    if (view !== undefined) guardedStep(step, entity, view);
  };

  // The visitors of the change lists, made once: a pass walks the lists with them and makes no closure.
  const onTransform = (entity: Entity): void => stepOn(STEP.transform, entity);
  const onSprite = (entity: Entity): void => stepOn(STEP.sprite, entity);
  const onNineSlice = (entity: Entity): void => stepOn(STEP.nineSlice, entity);
  const onShape = (entity: Entity): void => stepOn(STEP.shape, entity);
  const onOrder = (entity: Entity): void => stepOn(STEP.order, entity);
  const onLayer = (entity: Entity): void => stepOn(STEP.layer, entity);
  const onParent = (entity: Entity): void => stepOn(STEP.parent, entity);
  const onAdapter = (entity: Entity): void => stepOn(STEP.adapter, entity);

  /**
   * A new `Display` object of the game replaces the old view outright, unless this pass built it, or it waits aside
   * for its view (spec 31): the chunk that makes it reads the new object.
   *
   * @param entity - The entity.
   */
  const onDisplay = (entity: Entity): void => {
    if (built.has(entity) || state.aside.waiting.has(entity)) return;

    guard(entity, () => {
      dropView(sctx, entity);
      createView(sctx, entity);
    });
  };

  /**
   * Step 4 for the views whose `Parent` was removed: back to the layer the entity names, at its
   * own pose, sorted by that layer's rule. An entity that left has no view and is skipped, and one
   * this pass built hangs in the right place already.
   */
  const applyReparented = (): void => {
    if (state.reparented.size === 0) return;

    const entities = copyOf(state.reparented);

    state.reparented.clear();
    eachEntity(entities, onParent);
  };

  /**
   * Step 4 for the orphans (spec 16 U2.4): every view that waits for its parent's view is hung once the parent has one,
   * placed and sorted there, in the pass that built the parent. A view that lost its `Parent` meanwhile goes to its
   * layer. One whose parent still has no view is left alone: nothing is written, so no frame is asked for.
   *
   * @param touched - The entities the tree check reads, in a dev or agent build: the hung ones join it.
   */
  const attachOrphans = (touched: Set<Entity> | undefined): void => {
    if (state.orphans.size === 0) return;

    const ecs = ctx.deps.world.ecs;

    for (const entity of copyOf(state.orphans)) {
      const parent = parentOf(ecs, entity);

      if (!state.views.has(entity)) state.orphans.delete(entity);
      else if (parent === 0 || state.views.has(parent)) {
        withView(entity, view => rehang(entity, view));
        touched?.add(entity);
      }
    }
  };

  /**
   * The entities the tree check of this pass reads: the ones it built and the ones it hangs again (a new `Parent` or
   * `Layer`, a `Parent` that left, an orphan whose parent came). Read before the change steps clear the set of the views
   * that lost their `Parent`.
   *
   * @returns A new set, which the orphan step adds to; `undefined` when none of them changed, and no set is made.
   */
  const touchedBy = (): Set<Entity> | undefined => {
    const ecs = ctx.deps.world.ecs;
    const parents = ecs.changed(Parent);
    const layers = ecs.changed(Layer);

    if (
      built.size === 0 &&
      state.reparented.size === 0 &&
      state.orphans.size === 0 &&
      isEmptyList(parents) &&
      isEmptyList(layers)
    ) {
      return undefined;
    }

    const touched = copyOf(built);

    for (const entity of parents) touched.add(entity);
    for (const entity of layers) touched.add(entity);
    for (const entity of state.reparented) touched.add(entity);

    return touched;
  };

  /**
   * Step 4 for the components a plugin above draws its own way: one `update` per changed value, an entity this pass
   * built left out (its adapter wrote it already).
   */
  const applyAdapterChanges = (): void => {
    const ecs = ctx.deps.world.ecs;

    for (let index = 0; index < state.adapters.length; index += 1) {
      adapterEntry = state.adapters[index];

      if (adapterEntry !== undefined) eachEntity(ecs.changed(adapterEntry.component), onAdapter);
    }

    adapterEntry = undefined;
  };

  /**
   * Step 4: only the entities the frame really changed, each list walked once with its visitor. An entity this pass
   * built carries every value already and is left out.
   */
  const applyChanges = (): void => {
    const ecs = ctx.deps.world.ecs;

    eachEntity(ecs.changed(Transform), onTransform);
    eachEntity(ecs.changed(Sprite), onSprite);
    eachEntity(ecs.changed(NineSlice), onNineSlice);
    eachEntity(ecs.changed(Shape), onShape);
    eachEntity(ecs.changed(Order), onOrder);
    eachEntity(ecs.changed(Layer), onLayer);
    eachEntity(ecs.changed(Parent), onParent);
    eachEntity(ecs.changed(Display), onDisplay);
  };

  /**
   * Tells whether the pass has nothing to do: nothing waits to be built, dropped, hung or resolved again, the layer list
   * is the one built, no held view waits for its swap, and no watched component of any entity changed. A still frame
   * returns on this, before any work. The aside queue of a scene build is not read: its work is the build step's.
   *
   * @returns True when the pass would change nothing.
   */
  const still = (): boolean => {
    if (
      state.removed.size > 0 ||
      state.added.size > 0 ||
      state.reparented.size > 0 ||
      state.orphans.size > 0 ||
      state.invalidated.size > 0 ||
      state.viewlessEntries ||
      state.outlinesStale ||
      ctx.deps.world.projection.layers() !== state.layerList ||
      heldWaiting(sctx)
    ) {
      return false;
    }

    const ecs = ctx.deps.world.ecs;

    if (
      !isEmptyList(ecs.changed(Transform)) ||
      !isEmptyList(ecs.changed(Sprite)) ||
      !isEmptyList(ecs.changed(NineSlice)) ||
      !isEmptyList(ecs.changed(Shape)) ||
      !isEmptyList(ecs.changed(Order)) ||
      !isEmptyList(ecs.changed(Layer)) ||
      !isEmptyList(ecs.changed(Parent)) ||
      !isEmptyList(ecs.changed(Display))
    ) {
      return false;
    }

    for (let index = 0; index < state.adapters.length; index += 1) {
      const entry = state.adapters[index];

      if (entry !== undefined && !isEmptyList(ecs.changed(entry.component))) return false;
    }

    return true;
  };

  /**
   * Step 5: the keys `textures.invalidate` marked resolve again, once. A `Sprite` view picks its copy first (spec 37):
   * its key may have resolved for the first time, or to a new texture. A pick with the same result touches no entry of
   * `byKey`, so the walk of one key's users never meets an entity twice. A view tracked under `<k>` and `<k>#large`,
   * both invalidated in one pass, is written once per key: a redundant write, harmless.
   */
  const applyInvalidated = (): void => {
    if (state.invalidated.size === 0) return;

    const keys = [...state.invalidated];

    state.invalidated.clear();

    for (const key of keys) {
      state.warned.delete(key);

      for (const entity of state.byKey.get(key) ?? []) {
        withView(entity, view => {
          // Structural: the key resolved again, a bundle came or went, or a hot swap.
          deps.demand.mark(entity);
          // The write picks the copy again with the texture it resolves (spec 37).
          view.pickedFor = "";
          writeVisual(sctx, entity, view);
          applyTransform(sctx, entity, view);
        });
      }
    }
  };

  /**
   * The nine-slice switch moved: every nine-slice is written again, so its outline follows.
   */
  const applyOutlines = (): void => {
    if (!state.outlinesStale) return;

    state.outlinesStale = false;
    deps.demand.whole("debug");

    for (const [entity, view] of state.views) {
      if (view.kind === "NineSlice") guard(entity, () => applyNineSlice(sctx, entity, view));
    }
  };

  /**
   * Takes the entities that are waiting to be built out of the change set. Called only when one waits. While a scene is
   * built aside, its entities go to the aside queue instead (spec 31): world flags a view before the `onAdded` hooks of
   * its components, and the pass sorts them here, once per pass, out of its added set.
   *
   * @returns The entities of this pass, so the change step skips what the build just wrote.
   */
  const takeAdded = (): Set<Entity> => {
    const built = copyOf(state.added);

    state.added.clear();
    if (buildRuns(sctx)) sortAside(sctx, built);

    return built;
  };

  /**
   * Builds the views of a waiting set, each parent before its child when the parent waits in the
   * same set (spec 16 U2.3): a child built first finds no parent view and is detached for good.
   * An entity leaves the set before its parent is built, so a cycle of parents ends.
   *
   * @param waiting - The entities to build; emptied as they are built.
   * @returns The entities a view was built for now.
   */
  const buildParentFirst = (waiting: Set<Entity>): ReadonlySet<Entity> => {
    const built = emptyEntitySet();
    const ecs = ctx.deps.world.ecs;

    /**
     * Builds one waiting entity, its waiting parent first.
     *
     * @param entity - The entity.
     */
    const build = (entity: Entity): void => {
      if (!waiting.delete(entity)) return;

      const parent = parentOf(ecs, entity);

      if (parent !== 0 && waiting.has(parent)) build(parent);

      guard(entity, () => {
        if (createView(sctx, entity)) built.add(entity);
      });
    };

    for (const entity of copyOf(waiting)) build(entity);

    return built;
  };

  /**
   * Forgets the filter and area entries of the entities without a view that despawned: a visual that left in an earlier
   * pass, or entries set before any view. Such an entity has no view to remove any more, so no despawned entity keeps
   * an entry.
   *
   * @returns True while a live entity without a view still holds an entry: the next pass looks again.
   */
  const forgetDespawned = (): boolean => {
    const ecs = ctx.deps.world.ecs;
    let viewless = false;

    for (const entity of state.filters.keys()) {
      if (state.views.has(entity)) continue;

      forgetLeft(state, ecs, entity);
      viewless ||= state.filters.has(entity);
    }

    for (const entity of state.areas.keys()) {
      if (state.views.has(entity)) continue;

      forgetLeft(state, ecs, entity);
      viewless ||= state.areas.has(entity);
    }

    return viewless;
  };

  /**
   * The live half of a pass: removed, layers, the held views of a build that ended and its views still aside, added,
   * changed, orphans, invalidated. A despawned entity takes its filter slots with it, also when its view left in an
   * earlier pass; a live one keeps them for its next view.
   */
  const livePass = (): void => {
    // A pass that works may hang, wrap, move or drop views: the render passes are counted again (Q2), and the walks of
    // `shown` the loops ask for are taken again (E4).
    state.passesVersion += 1;

    if (state.removed.size > 0) {
      for (const entity of state.removed) {
        guard(entity, () => dropView(sctx, entity));
        forgetLeft(state, ctx.deps.world.ecs, entity);
        dropAside(state, entity);
      }

      state.removed.clear();
    }

    if (state.viewlessEntries) state.viewlessEntries = forgetDespawned();

    // A new layer list is the renderer's own signal of a scene switch: the frame is drawn, the pool trimmed later.
    if (syncLayers(sctx)) {
      deps.demand.whole("layers");
      deps.host.sceneChanged();
    }

    // The swap of a scene build (spec 31) or the open of a warm window (spec 33): under the layer list just applied,
    // every held view in one block, and the views of that build still aside join `added`, so they are made below.
    attachHeld(sctx);

    built = state.added.size === 0 ? nothingBuilt : buildParentFirst(takeAdded());
    // The tree check runs in a dev or an agent build only; the guard is inline so a release build drops it (U2.5).
    const touched =
      (typeof __MOKU_GAME_DEV__ !== "undefined" && __MOKU_GAME_DEV__) ||
      (typeof __MOKU_GAME_AGENT__ !== "undefined" && __MOKU_GAME_AGENT__)
        ? touchedBy()
        : undefined;

    applyChanges();
    applyReparented();
    attachOrphans(touched);
    applyAdapterChanges();
    applyInvalidated();
    applyOutlines();
    // The built set goes with the pass.
    built = nothingBuilt;

    if (touched !== undefined) checkTree(sctx, touched);
  };

  /**
   * One pass: the live half unless the frame is still, then the build step of a scene built aside (spec 31). A still
   * frame with no build (nothing changed, nothing waits) does no work and makes nothing.
   */
  const pass = (): void => {
    // per frame: a still frame skips the live half, with no set, no closure and no iterator made.
    if (!still()) livePass();

    stepAside(sctx, report);
  };

  /**
   * Forgets every view, layer and pooled object without touching Pixi. Used before a rebuild,
   * where the old application and everything in it are already gone.
   */
  const forgetTree = (): void => {
    // Every picture goes first: its textures belong to the application that goes (P15).
    deps.kept.reset();
    // So do the textures of unloaded bundles that were drawn on (F-UNLOAD-DRAWN).
    freeAllGoing(state);
    // The dims and the range go with the tree; the overlays are found again in the new one (spec 22 O5.6).
    forgetOverlays(state);
    // The device goes with the tree: its waiting uploads answer false, and a new one holds none of the sources (F60).
    stopUploads(state);
    state.held.clear();

    for (const view of state.views.values()) {
      state.viewOfTop.delete(view.wrapper ?? view.object);
      if (view.kind === "Display") detach(view.object);
      view.wrapper = undefined;
      view.outline = undefined;
      // A game's object outlives the application: it goes back drawn, for the view the rebuild gives it.
      if (view.kind === "Display") clearHidden(view);
    }

    state.views.clear();
    // The entries stay for the views the rebuild gives back; the pass looks for the ones it does not.
    if (state.filters.size > 0 || state.areas.size > 0) state.viewlessEntries = true;
    state.entityOf.clear();
    state.byKey.clear();
    // The rebuild hangs every view again, parent first: nothing waits for a parent of the old tree.
    state.orphans.clear();
    state.mismatched.clear();
    // The views that showed the crops are gone; the rebuild cuts them again for its own views.
    clearFrames(state);
    destroyPools(state);
    clearLayers(state);
    // A rebuild holds every building view again, with the tree it builds.
    forgetBuild(state);
    // The picture of a scene being left goes with the stage; a running look makes its objects again on the new one.
    forgetLeave(state);
    state.root = undefined;
    state.passesVersion += 1;
  };

  /**
   * Builds the root, the layers and a view for every entity hung in a layer or under a parent, then starts the warm-up
   * of the device (F4).
   */
  const rebuildAll = (): void => {
    forgetTree();

    const stage = deps.host.stage();
    const pixi = deps.host.pixi();

    if (stage === undefined || pixi === undefined) return;

    const root = new pixi.Container();

    root.label = ROOT_LABEL;
    stage.addChild(root);
    state.root = root;
    deps.viewport.apply(root);
    syncLayers(sctx);

    buildParentFirst(hungEntities(ctx));

    state.added.clear();
    state.removed.clear();
    state.reparented.clear();
    // Every view was just written with the switch as it is now.
    state.outlinesStale = false;
    startWarm(sctx);
  };

  const sync: SyncModule = {
    hitTest: (x: number, y: number, accept: (entity: Entity) => boolean): Entity | undefined =>
      hitTest(sctx, x, y, accept),

    hitAll: (x: number, y: number): readonly Entity[] => hitAll(sctx, x, y),

    boundsOf: (entity: Entity): HitBox | undefined => boundsOf(sctx, entity),

    hitBoxOf: (entity: Entity): HitBox | undefined => hitBoxOf(state, entity),

    displayOf: (entity: Entity): unknown | undefined => state.views.get(entity)?.object,

    wrapForPicture: (entity: Entity): PixiContainer | undefined => wrapForPicture(quiet, entity),

    textures: {
      provide: (fn: TextureProvider): (() => void) => {
        state.providers.push(fn);

        let removed = false;

        return (): void => {
          if (removed) return;

          removed = true;

          const at = state.providers.indexOf(fn);

          if (at !== -1) state.providers.splice(at, 1);
        };
      },

      create: (
        image: ImageBitmap | HTMLImageElement,
        options?: CreateTextureOptions
      ): PixiTexture => createTexture(sctx, image, options),

      createCompressed: (file: CompressedFile, options?: CreateTextureOptions): PixiTexture =>
        createCompressed(sctx, file, options),

      slice: (page: PixiTexture, frame: SliceFrame, options?: CreateTextureOptions): PixiTexture =>
        sliceTexture(sctx, page, frame, options),

      destroy: (texture: PixiTexture): void => destroyTexture(state, texture),

      invalidate: (keys: readonly string[]): void => {
        if (state.root === undefined) return;

        for (const key of keys) state.invalidated.add(key);
        dropPooled(state, keys);
      },

      used: (keys: readonly string[]): boolean => {
        if (state.root === undefined) return false;

        // eslint-disable-next-line unicorn/no-for-loop -- the indexed walk allocates nothing.
        for (let index = 0; index < keys.length; index += 1) {
          const key = keys[index];

          if (key !== undefined && state.byKey.has(key)) return true;
        }

        return false;
      },

      upload: (textures: readonly PixiTexture[]): Promise<boolean> => uploadTextures(sctx, textures)
    },

    displays: {
      provide: <Value extends object>(
        component: ComponentHandle<Value>,
        adapter: DisplayAdapter<Value>
      ): (() => void) =>
        provideDisplay(sctx, component, adapter, { added: markAdded, removed: markRemoved })
    },

    fonts: {
      install: (key: string, fnt: string, texture: PixiTexture): void =>
        installFont(sctx, key, fnt, texture),

      installed: (key: string): boolean => isFontInstalled(state, key)
    },

    debug: {
      nineSlice: (on: boolean): void => {
        if (state.debug.nineSlice === on) return;

        state.debug.nineSlice = on;
        state.outlinesStale = true;
      },

      verifyFrames: (on: boolean): void => deps.demand.verifyFrames(on),

      kept: (on: boolean): void => {
        // A call from a console without a boolean is a read by mistake: it switched every picture off (F121). Only this
        // switch is on by default, so only here does such a read change what a frame draws.
        if (typeof on !== "boolean") {
          ctx.log.warn("renderer:debug-kept-needs-boolean", { on });

          return;
        }

        deps.kept.enabled(on);
      },

      overdraw: (on: boolean): void => {
        // Inline and positive: a production `define` folds the guard, and the switch stays off.
        const next =
          on &&
          ((typeof __MOKU_GAME_DEV__ !== "undefined" && __MOKU_GAME_DEV__) ||
            (typeof __MOKU_GAME_AGENT__ !== "undefined" && __MOKU_GAME_AGENT__));

        if (state.debug.overdraw === next) return;

        state.debug.overdraw = next;
        // Nothing in the tree changes: a frame is asked for, so the next one draws the map or the game again.
        deps.demand.request();

        if (
          (typeof __MOKU_GAME_DEV__ !== "undefined" && __MOKU_GAME_DEV__) ||
          (typeof __MOKU_GAME_AGENT__ !== "undefined" && __MOKU_GAME_AGENT__)
        ) {
          ctx.log.info("renderer:overdraw", { on: next });

          for (const listener of state.overdraw.listeners) listener(next);
        }
      },

      overlays: (): readonly OverlayReport[] => overlayReports(sctx),

      hudReturns: (): readonly HudReturnReport[] => {
        // Inline and positive: a production `define` folds the guard, and the reader leaves the bundle.
        if (
          (typeof __MOKU_GAME_DEV__ !== "undefined" && __MOKU_GAME_DEV__) ||
          (typeof __MOKU_GAME_AGENT__ !== "undefined" && __MOKU_GAME_AGENT__)
        ) {
          return hudReturnReports(sctx);
        }

        return NO_HUD_RETURNS;
      },

      why: (): readonly WhyEntry[] => deps.kept.why(),

      state: (): DebugSwitches => ({
        ...state.debug,
        verifyFrames: deps.demand.verifying(),
        kept: deps.kept.isOn()
      })
    },

    filters: {
      set: (entity: Entity, slots: readonly FilterSlot[]): void =>
        setFilters(state, entity, slots, deps.demand.mark, deps.kept),

      area: (entity: Entity, area: readonly [number, number, number, number] | undefined): void =>
        setArea(sctx, entity, area),

      warm: (filter: PixiFilter, quad?: FilterSlotQuad): Promise<boolean> =>
        warmFilter(sctx, filter, quad),

      expect: (): (() => void) => expectHandOver(sctx),

      onUnserved: (listener: (entity: Entity) => void): (() => void) =>
        deps.kept.onUnserved(listener)
    },

    leave: {
      show: (look: LeaveLook): void => showLeave(sctx, look),

      land: (): void => landLeave(sctx),

      drop: (): void => dropLeave(sctx),

      capture: (): "wait" | "ready" | "none" => captureLeave(sctx),

      play: (): void => playLeave(sctx),

      body: (kind: TransitionBodyKind, quad: FilterSlotQuad, member: string): (() => void) =>
        handBody(sctx, kind, quad, member),

      setReducedMotion: (on: boolean): void => {
        state.leave.reduced = on;
      }
    },

    renderPasses: (): number => renderPassesOf(state, ctx.state.kept),

    warming: (): boolean => warmingNow(sctx),

    canWarm: (): boolean => canWarm(sctx),

    holding: (): boolean => holdingNow(sctx),

    endHold: (): void => {
      state.warm.open = true;
    },

    canvasPasses: (): number => canvasPassesOf(state),

    root: (): PixiContainer | undefined => state.root,

    layerContainer: (name: string): PixiContainer | undefined => layerContainer(state, name),

    layerOf: (entity: Entity): string | undefined => layerOf(sctx, entity),

    stepOverlays: (): void => stepOverlays(sctx),

    stepLeave: (): void => stepLeave(sctx),

    leaveAfter: (drawn: boolean): void => afterLeave(sctx, drawn),

    stepFilters: (): void => applySwitched(state, deps.kept),

    drainOverlayEvents: (monitor: OverlayEventSink): void => drainOverlayEvents(sctx, monitor),

    warmStep: (): boolean => warmStep(sctx),

    takeBuildWork: (): boolean => takeBuildWork(state.aside),

    uploadStep: (): boolean => uploadStep(sctx),

    releaseStep: (): void => releaseStep(sctx),

    holdGoing: (): void => holdGoing(state.going),

    freeGoing: (time: Readonly<Time>): void => freeGoing(sctx, time),

    checkDrawnSize: (now: number): void => {
      // Inline and positive: a production `define` folds the guard, and `drawn.ts` leaves the bundle.
      if (typeof __MOKU_GAME_DEV__ !== "undefined" && __MOKU_GAME_DEV__) checkDrawnSize(sctx, now);
    },

    freedCount: (): number => state.release.freed.size,

    onWarm: (fn: WarmListener): void => {
      state.warm.listeners.push(fn);
    },

    overdrawing: (): boolean => state.debug.overdraw,

    drawOverdraw: (render: () => boolean): boolean => {
      // Inline and positive: a production `define` folds the guard, and `overdraw.ts` leaves the bundle.
      if (
        (typeof __MOKU_GAME_DEV__ !== "undefined" && __MOKU_GAME_DEV__) ||
        (typeof __MOKU_GAME_AGENT__ !== "undefined" && __MOKU_GAME_AGENT__)
      ) {
        return drawOverdraw(sctx, render);
      }

      return render();
    },

    onOverdraw: (fn: (on: boolean) => void): void => {
      state.overdraw.listeners.push(fn);
    },

    loopsHeld: (entity: Entity, reveals?: "alpha" | "place" | "both"): boolean =>
      loopsHeld(sctx, entity) || unseenHolds(sctx, entity, reveals),

    takeRedraws: (): number => {
      const redraws = state.redraws;

      state.redraws = 0;

      return redraws;
    },

    counts: (): SyncCounts => ({
      views: state.views.size,
      pooled: state.pooled
    }),

    rebuildAll,

    pass,

    forget: forgetTree,

    start: (): void => {
      if (deps.host.stage() === undefined) return;

      const ecs = ctx.deps.world.ecs;

      state.cleanups.push(
        ecs.onAdded(Sprite, markAdded),
        ecs.onAdded(NineSlice, markAdded),
        ecs.onAdded(Shape, markAdded),
        ecs.onAdded(Display, markAdded),
        ecs.onRemoved(Sprite, markRemoved),
        ecs.onRemoved(NineSlice, markRemoved),
        ecs.onRemoved(Shape, markRemoved),
        ecs.onRemoved(Display, markRemoved),
        ecs.onRemoved(Parent, markReparented),
        ...watchOverlays(sctx),
        // F126 stage 5: the views a frosted window reads.
        ...deps.kept.watchSources(),
        ecs.system(createSyncSystem(pass)),
        // The renderer's part of a scene build: every building view made (spec 31).
        ctx.deps.world.projection.onBuild(() => buildReady(sctx))
      );

      rebuildAll();
    }
  };

  // F-GATE-MISS, F-WARM-LARGE: `assets` reaches the missing-key latch and the quiet ask through this object.
  shareAsks(sync.textures, state);

  return sync;
}
