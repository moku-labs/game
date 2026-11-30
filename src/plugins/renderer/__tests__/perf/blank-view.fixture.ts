/**
 * @file renderer — the fixture of the blank view perf test and bench (spec 26 R1.3a): a `Shape` built while it draws
 * nothing holds one plain container of the wrapper pool, on the real Pixi module. Its own steps, its build next to the
 * build of the same box drawn, a resize while it stays empty, its first fill from the pool, and a window of 480 views
 * with a third of them fill-less. Not a test file.
 */
import * as pixi from "pixi.js";
import type { Entity } from "../../../world/types";
import { Parent, Shape, type ShapeValue, Sprite, Transform } from "../../components";
import { withDeps } from "../../lifecycle";
import { clearHidden, setHidden } from "../../sync/hidden";
import { acquire, releaseObject, releaseWrapper, WRAPPER_POOL } from "../../sync/pools";
import type { SyncCtx, View } from "../../sync/types";
import { applyShape, createView, dropView, ensureWrapper, fillBlank } from "../../sync/views";
import type { PixiContainer } from "../../types";
import { type Drawn, OWNER, startDrawn } from "../demand-harness";

/** The renderer over real Pixi, and the domain context its sync module reads. */
type BlankStage = { drawn: Drawn; sctx: SyncCtx };

/** A layout box that draws nothing: no fill alpha, no stroke. */
const EMPTY_BOX: Partial<ShapeValue> = { w: 400, h: 300, fillAlpha: 0 };

/** The same box filled. */
const FILLED_BOX: Partial<ShapeValue> = { w: 400, h: 300, fill: 0x33_66_99, fillAlpha: 1 };

/**
 * Starts the renderer over real Pixi and makes the domain context of its sync module.
 *
 * @returns The stage.
 */
async function blankStage(): Promise<BlankStage> {
  const drawn = await startDrawn();
  const { host, viewport, demand, kept } = drawn.mock.modules;

  return { drawn, sctx: { ctx: withDeps(drawn.mock.ctx), deps: { host, viewport, demand, kept } } };
}

/**
 * The view of an entity, failing the fixture when it has none.
 *
 * @param stage - The stage.
 * @param entity - The entity.
 * @returns The view.
 */
function viewOf(stage: BlankStage, entity: Entity): View {
  const view = stage.drawn.mock.ctx.state.sync.views.get(entity);

  if (view === undefined) throw new Error(`blank fixture: no view of ${entity}`);

  return view;
}

/**
 * The stored `Shape` of an entity, written in place by a step, as a tween's write lands in the ECS.
 *
 * @param stage - The stage.
 * @param entity - The entity.
 * @returns The stored value.
 */
function storedShape(stage: BlankStage, entity: Entity): ShapeValue {
  const value = stage.drawn.mock.world.ecs.get(entity, Shape);

  if (value === undefined) throw new Error(`blank fixture: no Shape on ${entity}`);

  return value as ShapeValue;
}

/**
 * Only what a blank adds to a view's life, as `pooledTrip` of the wrapper pool weighs it: its container taken out of
 * the wrapper pool and set to sort, hung, hidden by `"empty"`, its first child, `ensureWrapper` asked (the reason comes
 * off), the reasons cleared and the container given back. The tree steps are those of `treeSteps`: two `addChild`, two
 * `removeChild`.
 *
 * @returns One trip.
 */
export async function blankSteps(): Promise<() => void> {
  const stage = await blankStage();
  const { sctx } = stage;
  const state = sctx.ctx.state.sync;
  const box = stage.drawn.spawn(Transform(), Shape(EMPTY_BOX));

  stage.drawn.frame();

  const view = viewOf(stage, box);
  // A plain container for the layer, as `treeSteps` hangs into one: the tree steps weigh the same.
  const layer = new pixi.Container() as unknown as PixiContainer;
  const child = new pixi.Sprite();

  clearHidden(view);
  releaseWrapper(sctx, view.object);

  return () => {
    const container = acquire(state, WRAPPER_POOL);

    if (container === undefined) return;

    container.sortableChildren = true;
    view.object = container;
    layer.addChild(container);
    setHidden(sctx, box, view, "empty", true);
    container.addChild(child as unknown as PixiContainer);
    ensureWrapper(sctx, box);
    clearHidden(view);
    releaseWrapper(sctx, container);
  };
}

/**
 * One build and drop of a box: `createView` from warm pools, then `dropView`, as a window opens and closes.
 *
 * @param shape - The box's shape: empty builds a blank, filled a drawn leaf.
 * @returns One build and drop.
 */
async function buildAndDrop(shape: Partial<ShapeValue>): Promise<() => void> {
  const stage = await blankStage();
  const { sctx } = stage;
  const box = stage.drawn.spawn(Transform({ x: 40, y: 60 }), Shape(shape));

  stage.drawn.frame();
  dropView(sctx, box);

  return () => {
    createView(sctx, box);
    dropView(sctx, box);
  };
}

/**
 * A box that draws nothing, built and dropped: a blank.
 *
 * @returns One build and drop.
 */
export function blankBuild(): Promise<() => void> {
  return buildAndDrop(EMPTY_BOX);
}

/**
 * The same box built filled and dropped: a drawn leaf.
 *
 * @returns One build and drop.
 */
export function leafBuild(): Promise<() => void> {
  return buildAndDrop(FILLED_BOX);
}

/**
 * A write of a blank layout box whose width and height a tween moves while it stays empty: `applyShape` with a new
 * box at each call, in fractions, as a tween writes them.
 *
 * @returns One write.
 */
export async function blankResize(): Promise<() => void> {
  const stage = await blankStage();
  const box = stage.drawn.spawn(Transform(), Shape(EMPTY_BOX));

  stage.drawn.frame();

  const view = viewOf(stage, box);
  const value = storedShape(stage, box);
  let flip = false;

  return () => {
    flip = !flip;
    value.w = flip ? 400.5 : 401.25;
    value.h = flip ? 300.75 : 299.5;
    applyShape(stage.sctx, box, view);
  };
}

/**
 * The first fill of a blank from the pool, then the step undone in place, so the next call fills a blank again: the
 * drawing object goes back to its pool through `releaseObject`, and the container is the view's object again with its
 * own label (a string the view had). What it does in Pixi is `fillSteps`'s.
 *
 * @returns One fill and its undo.
 */
export async function blankFill(): Promise<() => void> {
  const stage = await blankStage();
  const { sctx } = stage;
  const state = sctx.ctx.state.sync;
  const box = stage.drawn.spawn(Transform(), Shape(EMPTY_BOX));

  stage.drawn.frame();

  const view = viewOf(stage, box);
  const filled = { ...storedShape(stage, box), fillAlpha: 1 };
  const poolKey = view.poolKey;
  const undo = (): void => {
    const container = view.wrapper;
    const object = view.object;

    if (container === undefined) return;

    container.label = object.label;
    state.entityOf.delete(object);
    state.entityOf.set(container, box);
    view.object = container;
    view.wrapper = undefined;
    view.blank = true;
    releaseObject(sctx, object, view.poolKey);
    view.poolKey = poolKey;
  };

  // The first fill makes the graphics; from the second on it comes out of the pool.
  fillBlank(sctx, box, view, filled);
  undo();

  return () => {
    fillBlank(sctx, box, view, filled);
    undo();
  };
}

/**
 * What a fill and its undo ask of Pixi and of V8 alone: a graphics hung at index 0 of a container and taken out
 * again, reset as the pool resets it; and the entity moved from one key to another of a `Map` and back, as the fill
 * and its undo move it in `entityOf` (a table of one view, as the fixture's): V8 rebuilds a small table's store after a
 * few deletes, about 150 B a move here. The perf test takes them off the fill.
 *
 * @returns The steps.
 */
export function fillSteps(): () => void {
  const container = new pixi.Container();
  const graphics = new pixi.Graphics();
  const entityOf = new Map<object, Entity>([[container, 1_048_576]]);

  return () => {
    container.addChildAt(graphics, 0);
    entityOf.delete(container);
    entityOf.set(graphics, 1_048_576);
    graphics.removeFromParent();
    graphics.clear();
    // The pool's white, read through the table as the hit test reads it: a lookup, nothing made.
    graphics.tint = entityOf.has(graphics) ? 0xff_ff_ff : 0;
    entityOf.delete(graphics);
    entityOf.set(container, 1_048_576);
  };
}

/**
 * A window of 481 views opens and closes: a root, 40 panels under it and 11 views under each panel. A third of all
 * views are fill-less boxes, some of them panels that host, the others leaves. `"blank"`: they are built empty,
 * blanks. `"hidden"`: they are built filled and written empty before the first frame, so each keeps a hidden drawing
 * object and, as a parent, a wrapper (rule 2: what every such box cost before R1.3a).
 *
 * @param mode - `"blank"` or `"hidden"`.
 * @returns One open and close.
 */
export async function blankWindow(mode: "blank" | "hidden"): Promise<() => void> {
  const stage = await blankStage();
  const { drawn } = stage;
  const ecs = drawn.mock.world.ecs;
  const window: Entity[] = [];
  const empties: Entity[] = [];
  const box = mode === "blank" ? EMPTY_BOX : FILLED_BOX;
  /**
   * Spawns one view of the window: every third a fill-less box, the others sprites.
   *
   * @param index - Its place in the window.
   * @param parent - Its parent, 0 for the root.
   * @returns The entity.
   */
  const spawnView = (index: number, parent: Entity): Entity => {
    const isBox = index % 3 === 0;
    const look = isBox ? Shape(box) : Sprite();
    const entity =
      parent === 0
        ? drawn.spawn(Transform({ x: index }), look)
        : ecs.spawn(OWNER, [Transform({ x: index % 7 }), look, Parent({ entity: parent })]);

    window.push(entity);
    if (isBox) empties.push(entity);

    return entity;
  };

  return () => {
    let index = 0;
    const root = spawnView(index, 0);

    for (let panel = 0; panel < 40; panel += 1) {
      index += 1;
      const host = spawnView(index, root);

      for (let leaf = 0; leaf < 11; leaf += 1) {
        index += 1;
        spawnView(index, host);
      }
    }

    // Built filled, written empty before the first frame: the hidden drawing object of rule 2.
    if (mode === "hidden") {
      drawn.mock.modules.sync.pass();
      for (const entity of empties) ecs.set(entity, Shape, { fillAlpha: 0 });
    }

    drawn.frame();
    while (window.length > 0) {
      const entity = window.pop();

      if (entity !== undefined) ecs.despawn(entity);
    }
    empties.length = 0;
    drawn.frame();
  };
}
