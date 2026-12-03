/**
 * @file renderer — the fixture of the blank view perf test and bench (spec 26 R1.3a): a `Shape` built while it draws
 * nothing holds one plain container of the wrapper pool, on the real Pixi module. Its own steps, its build next to the
 * build of the same box drawn, a resize while it stays empty, its first fill from the pool, and a window of 480 views
 * with a third of them fill-less. Not a test file.
 */
import { getHeapStatistics } from "node:v8";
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
 * Hangs a node under a parent, nothing else: the stand-in of Pixi's `addChild`.
 *
 * @param node - The node.
 * @param parent - Its parent.
 */
function hang(node: PixiContainer, parent: PixiContainer): void {
  (node as { parent: PixiContainer | null }).parent = parent;
}

/**
 * Takes a node out of its parent, nothing else: the stand-in of Pixi's `removeChild`.
 *
 * @param node - The node.
 */
function unhang(node: PixiContainer): void {
  // eslint-disable-next-line unicorn/no-null -- `null` is how Pixi holds no parent.
  (node as { parent: PixiContainer | null }).parent = null;
}

/**
 * Only what a blank adds to a view's life, as `pooledTrip` of the wrapper pool weighs it: its container taken out of
 * the wrapper pool and set to sort, hung, hidden by `"empty"`, its first child, `ensureWrapper` asked (the reason comes
 * off), the reasons cleared and the container given back. The two tree steps Pixi allocates in (a child hung, a child
 * taken out) are stand-ins that keep nothing: how many bytes Pixi's own weigh depends on what V8 inlined (416 or 528 B
 * a trip), so taking them off measured another number than 0, and hid 48 B of the engine's.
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
  const child = new pixi.Sprite() as unknown as PixiContainer;
  const blank = view.object;
  // Where a container's parent and children are read and written by the engine's own steps, Pixi's verbs left out.
  const layer = {
    removeChild: (node: PixiContainer): void => unhang(node)
  } as unknown as PixiContainer;

  clearHidden(view);
  releaseWrapper(sctx, blank);
  Object.defineProperty(blank, "children", { value: [child], writable: true });
  Object.defineProperty(blank, "removeChild", { value: unhang });

  return () => {
    const container = acquire(state, WRAPPER_POOL);

    if (container === undefined) return;

    container.sortableChildren = true;
    view.object = container;
    hang(container, layer);
    setHidden(sctx, box, view, "empty", true);
    hang(child, container);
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

/** Blank views a fill call walks through: each call fills another entity, so a string built from the entity is new. */
const FILL_VIEWS = 64;

/** Blank views of the retention case: so many that a string kept per fill outweighs what V8 keeps by itself. */
const RETAIN_VIEWS = 4096;

/** A blank view and its entity, as the fill case holds them. */
type BlankView = { entity: Entity; view: View };

/** The stage of the fill case, the blank views it walks through and the shape that fills them. */
type FillBed = {
  stage: BlankStage;
  blanks: BlankView[];
  filled: ShapeValue;
  poolKey: string;
};

/**
 * Starts the stage of the fill case: boxes built blank in one frame, one entity each.
 *
 * @param count - The boxes.
 * @returns The stage, the blank views, the shape that fills them and the pool key a blank has.
 */
async function fillBed(count: number): Promise<FillBed> {
  const stage = await blankStage();
  const entities: Entity[] = [];

  for (let index = 0; index < count; index += 1) {
    entities.push(stage.drawn.spawn(Transform(), Shape(EMPTY_BOX)));
  }

  stage.drawn.frame();

  const blanks: BlankView[] = entities.map(entity => ({ entity, view: viewOf(stage, entity) }));
  const first = blanks[0];

  if (first === undefined) throw new Error("blank fixture: no view to fill");

  return {
    stage,
    blanks,
    filled: { ...storedShape(stage, first.entity), fillAlpha: 1 },
    poolKey: first.view.poolKey
  };
}

/**
 * Puts a filled view back to blank, in place: the drawing object goes back to its pool through `releaseObject`, and
 * the container is the view's object again.
 *
 * @param sctx - The domain context.
 * @param blank - The filled view.
 * @param poolKey - The pool key a blank has.
 * @param label - Whether the container gets the label of the drawing object again (the label the view had).
 */
function unfill(sctx: SyncCtx, blank: BlankView, poolKey: string, label: boolean): void {
  const { entity, view } = blank;
  const container = view.wrapper;
  const object = view.object;
  const state = sctx.ctx.state.sync;

  if (container === undefined) return;

  if (label) container.label = object.label;
  state.entityOf.delete(object);
  state.entityOf.set(container, entity);
  view.object = container;
  view.wrapper = undefined;
  view.blank = true;
  releaseObject(sctx, object, view.poolKey);
  view.poolKey = poolKey;
}

/** The fill of a blank and, on the same stage, what it asks of Pixi and of V8 alone. */
type FillCase = { fill: () => void; steps: () => void };

/**
 * The first fill of a blank from the pool, then the step undone in place, so the next call fills a blank again. Each
 * call fills the next of 64 views, of 64 entities, as a fill runs for any entity. `steps` is what the fill and its
 * undo ask of Pixi and of V8 alone, on the same stage and the same table. The two do not add up as one optimized call
 * does (V8 folds work that `steps` pays for alone), so a few dozen bytes of the fill, a string among them, hide behind
 * the difference: `fillRetained` is the case that sees a string.
 *
 * @returns The fill with its undo, and the steps to take off it.
 */
export async function blankFillCase(): Promise<FillCase> {
  const { stage, blanks, filled, poolKey } = await fillBed(FILL_VIEWS);
  const { sctx } = stage;
  const state = sctx.ctx.state.sync;
  const entityOf = state.entityOf;
  let drawingKey = poolKey;

  // The first fill of each makes its graphics; from the second round on it comes out of the pool.
  for (const blank of blanks) {
    fillBlank(sctx, blank.entity, blank.view, filled);
    drawingKey = blank.view.poolKey;
    unfill(sctx, blank, poolKey, true);
  }

  let next = 0;
  let nextStep = 0;

  return {
    fill: () => {
      const blank = blanks[next];

      next = next + 1 === FILL_VIEWS ? 0 : next + 1;
      if (blank === undefined) return;
      fillBlank(sctx, blank.entity, blank.view, filled);
      unfill(sctx, blank, poolKey, true);
    },
    // A drawing object out of its pool, hung at index 0 of a container, the entity moved from one key of a `Map` to
    // another and back, and the object taken out of the tree, reset and pooled by the pool's own `releaseObject`.
    steps: () => {
      const blank = blanks[nextStep];

      nextStep = nextStep + 1 === FILL_VIEWS ? 0 : nextStep + 1;
      if (blank === undefined) return;

      const container = blank.view.object;
      const object = acquire(state, drawingKey);

      if (object === undefined) return;
      container.addChildAt(object, 0);
      entityOf.delete(container);
      entityOf.set(object, blank.entity);
      entityOf.delete(object);
      entityOf.set(container, blank.entity);
      releaseObject(sctx, object, drawingKey);
    }
  };
}

/**
 * The fill of a blank with its undo, for the bench.
 *
 * @returns One fill and its undo.
 */
export async function blankFill(): Promise<() => void> {
  const { fill } = await blankFillCase();

  return fill;
}

/**
 * How far the strings a fill leaves hanging in its views move the heap: 4096 blanks of 4096 entities are filled in two
 * rounds, a full GC before and after each. The undo of the first writes the container's label back, as the fill left
 * it; the undo of the second does not. A fill that keeps the view's own label gives the two rounds the same heap. A
 * fill that builds a label from its entity (`parent#<entity>`) gives the second round one new string per view, and
 * the views' own labels, referenced by nothing else once it replaced them, go: the heap moves by the
 * difference of the two strings' sizes per view, tens of kilobytes over the views. A window of allocations cannot tell such a string from
 * what Pixi allocates and drops in the same call; what is kept, or let go, can.
 *
 * @returns The bytes the two rounds differ by, never negative.
 * @throws {Error} When the Node has no exposed `gc`.
 */
export async function fillRetained(): Promise<number> {
  const gc = globalThis.gc;

  if (gc === undefined) throw new Error("blank fixture: fillRetained needs Node with --expose-gc");

  const { stage, blanks, filled, poolKey } = await fillBed(RETAIN_VIEWS);
  const { sctx } = stage;

  // The first rounds make the graphics, hang them and pool them again, and let V8 settle its tables and caches.
  for (let round = 0; round < 3; round += 1) {
    for (const blank of blanks) {
      fillBlank(sctx, blank.entity, blank.view, filled);
      unfill(sctx, blank, poolKey, true);
    }
  }

  /**
   * What one more round of fills leaves in the heap, a full GC before and after.
   *
   * @param label - Whether the undo writes the container's label back.
   * @returns The growth of the heap in bytes.
   */
  const round = (label: boolean): number => {
    gc();
    gc();

    const before = getHeapStatistics().used_heap_size;

    for (const blank of blanks) {
      fillBlank(sctx, blank.entity, blank.view, filled);
      unfill(sctx, blank, poolKey, label);
    }

    gc();

    return getHeapStatistics().used_heap_size - before;
  };
  const written = round(true);
  const kept = round(false);

  return Math.abs(kept - written);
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
