/**
 * @file renderer/sync — the hit test. Pure component math: Pixi updates its world matrices at
 * render time, one frame after the input phase asks. One walk yields every hit, topmost first:
 * `hitTest` stops at the first one the caller accepts, `hitAll` lists them all. It runs on every
 * pointer move (F118), so the walk allocates nothing: no sorted copy of a container's children, no
 * list of the tree, no generator, no pose object. Its scratch is a walk pooled in the sync state, so
 * a caller's accept function that asks again gets a walk of its own.
 */
import type { Entity } from "../../world/types";
import { NineSlice, Shape } from "../components";
import type { PixiContainer, Point } from "../types";
import { parentOf, rootPoseInto } from "./pose";
import type { HitBox, SyncCtx, HitWalk as Walk } from "./types";
import { VISUAL_DEPTH } from "./views";

/** How deep a parent chain or a container tree is followed. */
const MAX_DEPTH = 32;

/** Below this effective alpha a view is treated as not there. */
const MIN_ALPHA = 0.01;

/**
 * Takes a walk from the pool of the sync state, or makes one the first time and whenever every
 * walk is held.
 *
 * @param sctx - Domain context of the sync module.
 * @returns The walk.
 */
function takeWalk(sctx: SyncCtx): Walk {
  return (
    sctx.ctx.state.sync.hitWalks.pop() ?? {
      orders: [],
      alphas: new Float64Array(MAX_DEPTH + 1),
      pose: { x: 0, y: 0, rotation: 0, scale: 1, scaleX: 1, scaleY: 1, pivot: { x: 0, y: 0 } },
      local: { x: 0, y: 0 },
      x: 0,
      y: 0,
      accept: undefined,
      out: undefined,
      found: undefined,
      ownTested: false
    }
  );
}

/**
 * Gives a walk back to the pool, holding nothing of the caller.
 *
 * @param sctx - Domain context of the sync module.
 * @param walk - The walk.
 */
function releaseWalk(sctx: SyncCtx, walk: Walk): void {
  walk.accept = undefined;
  walk.out = undefined;
  walk.found = undefined;
  sctx.ctx.state.sync.hitWalks.push(walk);
}

/**
 * Brings the reference point of a walk into the local space of an entity: its root pose undone,
 * the pivot added back. The numbers of `localPoseOf` with the point posed as a child of the entity,
 * written into the walk's own point.
 *
 * @param sctx - Domain context of the sync module.
 * @param walk - The walk, its point and its scratch.
 * @param entity - The entity whose box is tested.
 * @returns The walk's local point.
 */
function localPoint(sctx: SyncCtx, walk: Walk, entity: Entity): Point {
  const local = walk.local;

  if (entity === 0) {
    local.x = walk.x;
    local.y = walk.y;

    return local;
  }

  // Undo the entity's root pose: translate, unrotate, unscale per axis, then add the pivot back.
  const above = rootPoseInto(sctx.ctx.deps.world.ecs, entity, walk.pose);
  const scale = above.scale === 0 ? 1 : above.scale;
  const scaleX = above.scaleX === 0 ? scale : scale * above.scaleX;
  const scaleY = above.scaleY === 0 ? scale : scale * above.scaleY;
  const cos = Math.cos(-above.rotation);
  const sin = Math.sin(-above.rotation);
  const dx = walk.x - above.x;
  const dy = walk.y - above.y;

  local.x = above.pivot.x + (dx * cos - dy * sin) / scaleX;
  local.y = above.pivot.y + (dx * sin + dy * cos) / scaleY;

  return local;
}

/**
 * Tells whether a local point is inside a rectangle of a given size at the origin. A rectangle
 * without area holds no point.
 *
 * @param width - The width.
 * @param height - The height.
 * @param point - The point, in local units.
 * @returns True when the rectangle holds the point.
 * @example
 * ```ts
 * inSize(100, 100, { x: 100, y: 0 }); // true
 * ```
 */
function inSize(width: number, height: number, point: Point): boolean {
  return (
    width > 0 && height > 0 && point.x >= 0 && point.x <= width && point.y >= 0 && point.y <= height
  );
}

/**
 * Tells whether a local point is inside a hit box. A box without area holds no point: a particle
 * container measures 0 x 0 and is never hit, not even at its origin.
 *
 * @param box - The box, in local units.
 * @param point - The point, in local units.
 * @returns True when the box holds the point.
 * @example
 * ```ts
 * inBox({ x: -32, y: -32, width: 64, height: 64 }, { x: 0, y: 0 }); // true
 * ```
 */
function inBox(box: HitBox, point: Point): boolean {
  return (
    box.width > 0 &&
    box.height > 0 &&
    point.x >= box.x &&
    point.x <= box.x + box.width &&
    point.y >= box.y &&
    point.y <= box.y + box.height
  );
}

/**
 * Tells whether an entity clips its children and the walk's point falls outside the rectangle it
 * shows: the box of a `Shape` or a `NineSlice` with `clip: true`.
 *
 * @param sctx - Domain context of the sync module.
 * @param walk - The walk.
 * @param entity - The entity.
 * @returns True when it clips the point away.
 */
function clipsAway(sctx: SyncCtx, walk: Walk, entity: Entity): boolean {
  const ecs = sctx.ctx.deps.world.ecs;
  const shape = ecs.get(entity, Shape);

  if (shape?.clip === true) return !inSize(shape.w, shape.h, localPoint(sctx, walk, entity));

  const nine = ecs.get(entity, NineSlice);

  if (nine?.clip === true) return !inSize(nine.width, nine.height, localPoint(sctx, walk, entity));

  return false;
}

/**
 * Tells whether a clipping ancestor hides the walk's point: a `Shape` or a `NineSlice` with
 * `clip: true` shows its children only inside its own rectangle, so a point outside it reaches
 * nothing below.
 *
 * @param sctx - Domain context of the sync module.
 * @param walk - The walk.
 * @param entity - The entity being tested.
 * @returns True when the point falls outside a clipping ancestor.
 */
function clippedOut(sctx: SyncCtx, walk: Walk, entity: Entity): boolean {
  const ecs = sctx.ctx.deps.world.ecs;
  let current = parentOf(ecs, entity);

  for (let depth = 0; depth < MAX_DEPTH && current !== 0; depth += 1) {
    if (clipsAway(sctx, walk, current)) return true;

    current = parentOf(ecs, current);
  }

  return false;
}

/**
 * The alpha a display object really draws with, and 0 when anything on its way to the root is
 * hidden, is a HUD part an overlay fades (spec 22 O7.5), or when it hangs in no tree at all.
 *
 * @param object - The display object.
 * @param root - The root container of `sync`.
 * @param off - Top objects that take no tap: HUD parts leaving or not fully back.
 * @returns The effective alpha.
 */
function effectiveAlpha(
  object: PixiContainer,
  root: PixiContainer,
  off: ReadonlySet<PixiContainer> | undefined
): number {
  let alpha = 1;
  let current: PixiContainer | undefined = object;

  for (let depth = 0; depth < MAX_DEPTH && current !== undefined; depth += 1) {
    if (current === root) return alpha;
    if (!current.visible || off?.has(current) === true) return 0;

    alpha *= current.alpha;
    current = current.parent ?? undefined;
  }

  return 0;
}

/**
 * Tells whether the player can see a display object: it hangs under the root of `sync`, nothing
 * on its way there is hidden, and the alpha it draws with is above 0.01.
 *
 * @param object - The display object.
 * @param root - The root container of `sync`.
 * @param off - Top objects that count as not there, for the hit test: the HUD parts an overlay fades.
 * @returns True when the object is drawn.
 */
export function isShown(
  object: PixiContainer,
  root: PixiContainer,
  off?: ReadonlySet<PixiContainer>
): boolean {
  return effectiveAlpha(object, root, off) > MIN_ALPHA;
}

/**
 * How many objects a container is from the root of `sync`, counted as `effectiveAlpha` counts its
 * steps: itself and every ancestor below the root.
 *
 * @param container - The container.
 * @param root - The root container of `sync`.
 * @returns The count, or `MAX_DEPTH` when the root is not reached within it.
 */
function stepsToRoot(container: PixiContainer, root: PixiContainer): number {
  let current: PixiContainer | undefined = container;

  for (let steps = 0; steps < MAX_DEPTH && current !== undefined; steps += 1) {
    if (current === root) return steps;

    current = current.parent ?? undefined;
  }

  return MAX_DEPTH;
}

/**
 * Tells whether children stand in `zIndex` order. A depth is read straight off the child and compared at once: a
 * fractional `zIndex` held in a variable that may also be a fallback number is boxed, once per child.
 *
 * @param children - The children.
 * @returns True when no child has a lower `zIndex` than the one before it.
 */
function inZOrder(children: readonly PixiContainer[]): boolean {
  for (let index = 1; index < children.length; index += 1) {
    const before = children[index - 1];
    const child = children[index];

    if (before !== undefined && child !== undefined && before.zIndex > child.zIndex) return false;
  }

  return true;
}

/**
 * Puts one child index into the sorted head of a list: after the last kept child whose `zIndex` is
 * lower or equal, so equals keep their insertion order.
 *
 * @param order - The list; its first `index` entries are sorted.
 * @param children - The children the indices point into.
 * @param index - The child to place.
 */
function insertInOrder(order: number[], children: readonly PixiContainer[], index: number): void {
  const child = children[index];

  if (child === undefined) return;

  let slot = index;

  for (; slot > 0; slot -= 1) {
    const before = order[slot - 1];
    const other = before === undefined ? undefined : children[before];

    if (before === undefined || other === undefined || other.zIndex <= child.zIndex) break;

    order[slot] = before;
  }

  order[slot] = index;
}

/**
 * The child indices of a container in `zIndex` order, insertion order kept between equals, as a
 * stable sort gives them; `undefined` when the children already stand so, as Pixi leaves a
 * sortable container after each render. Written into the walk's list for that depth.
 *
 * @param walk - The walk.
 * @param children - The children.
 * @param depth - The depth of the walk, which owns one list.
 * @returns The sorted indices, or `undefined` for the children's own order.
 */
function orderOf(
  walk: Walk,
  children: readonly PixiContainer[],
  depth: number
): number[] | undefined {
  if (inZOrder(children)) return undefined;

  let order = walk.orders[depth];

  if (order === undefined) {
    order = [];
    walk.orders[depth] = order;
  }

  // Insertion sort into the kept list: stable, and short work on a list a render left nearly sorted.
  for (let index = 0; index < children.length; index += 1) insertInOrder(order, children, index);

  return order;
}

/**
 * Tests one display object of the walk: its view, whether the player sees it, whether its hit box
 * holds the point, whether a clipping ancestor hides the point. A hit is accepted or collected.
 *
 * @param sctx - Domain context of the sync module.
 * @param walk - The walk.
 * @param object - The display object.
 * @param depth - Its depth in the walk, whose alpha it draws with.
 * @returns True when `hitTest` accepted it and the walk ends.
 */
function testObject(sctx: SyncCtx, walk: Walk, object: PixiContainer, depth: number): boolean {
  if ((walk.alphas[depth] ?? 0) <= MIN_ALPHA) return false;

  const state = sctx.ctx.state.sync;
  const entity = state.entityOf.get(object);
  const view = entity === undefined ? undefined : state.views.get(entity);

  if (entity === undefined || view === undefined) return false;
  if (!inBox(view.hitBox, localPoint(sctx, walk, entity))) return false;
  if (clippedOut(sctx, walk, entity)) return false;

  if (walk.out !== undefined) {
    walk.out.push(entity);

    return false;
  }

  if (walk.accept?.(entity) !== true) return false;

  walk.found = entity;

  return true;
}

/**
 * Tells whether a container is the one node of a blank view that hosts children outside a clip (spec 26 R1.3a): its
 * own box is tested among its children, where its visual would sit.
 *
 * @param sctx - Domain context of the sync module.
 * @param container - A container the walk enters.
 * @returns True for a blank host without a masked container.
 */
function isBlankHost(sctx: SyncCtx, container: PixiContainer): boolean {
  const view = sctx.ctx.state.sync.viewOfTop.get(container);

  return view?.blank === true && view.clipped === undefined;
}

/**
 * Walks the children of a container in draw order from the top: by `zIndex` descending, then by
 * insertion descending. The children of a wrapper come before the wrapper's own visual. A hidden
 * object or a HUD part an overlay fades takes its whole subtree out; the alpha is carried down. A blank host has no
 * visual among its children: its own box is tested just before its first child below the visual's depth, hidden or
 * not, and `walk.ownTested` tells the caller it was, so the caller does not test it again.
 *
 * @param sctx - Domain context of the sync module.
 * @param walk - The walk.
 * @param container - The container to walk.
 * @param depth - How deep the walk already is.
 * @param steps - How many objects the container is from the root.
 * @returns True when `hitTest` accepted a hit and the walk ends. The container's alpha is the walk's at `depth`.
 */
function walkChildren(
  sctx: SyncCtx,
  walk: Walk,
  container: PixiContainer,
  depth: number,
  steps: number
): boolean {
  walk.ownTested = false;
  // An object farther than `MAX_DEPTH` steps from the root never reaches it in `effectiveAlpha`.
  if (depth >= MAX_DEPTH || steps + 1 >= MAX_DEPTH) return false;

  const children = container.children;
  const order = orderOf(walk, children, depth);
  const isHost = isBlankHost(sctx, container);
  let ownPending = isHost;

  for (let index = children.length - 1; index >= 0; index -= 1) {
    const child = children[order === undefined ? index : (order[index] ?? index)];

    if (child === undefined) continue;

    // The host's own box where its visual would sit: under the children at its depth and above, over the ones below.
    if (ownPending && child.zIndex < VISUAL_DEPTH) {
      ownPending = false;
      if (testObject(sctx, walk, container, depth)) return true;
    }

    if (walkChild(sctx, walk, child, depth, steps)) return true;
  }

  // Written last: the walks of the children above overwrote it.
  walk.ownTested = isHost && !ownPending;

  return false;
}

/**
 * Walks one child of a container: its subtree first, then its own box, unless a blank host tested that among its
 * children. A hidden child or a HUD part an overlay fades takes its subtree out; the alpha is carried down in the walk,
 * never handed to a call.
 *
 * @param sctx - Domain context of the sync module.
 * @param walk - The walk.
 * @param child - The child.
 * @param depth - The depth of the container the child hangs in.
 * @param steps - How many objects that container is from the root.
 * @returns True when `hitTest` accepted a hit and the walk ends.
 */
function walkChild(
  sctx: SyncCtx,
  walk: Walk,
  child: PixiContainer,
  depth: number,
  steps: number
): boolean {
  if (!child.visible || sctx.ctx.state.sync.overlay.offTops.has(child)) return false;

  const alphas = walk.alphas;
  const shown = (alphas[depth] ?? 0) * child.alpha;

  if (shown === 0) return false;

  // The subtree's walk writes only the depths below this one.
  alphas[depth + 1] = shown;

  if (child.children.length > 0) {
    if (walkChildren(sctx, walk, child, depth + 1, steps + 1)) return true;
    // A blank host tested its own box among its children already.
    if (walk.ownTested) return false;
  }

  return testObject(sctx, walk, child, depth + 1);
}

/**
 * Walks every view under the walk's point, topmost first: the layers from the last one of the
 * scene's list, inside a layer by draw order from the top. Nothing while inert or before the scene
 * declared its layers. A layer that hangs under no root, or that is hidden, holds no hit, and neither does the HUD
 * layer while an overlay draws it under its dim.
 *
 * @param sctx - Domain context of the sync module.
 * @param walk - The walk.
 * @returns True when `hitTest` accepted a hit.
 */
function walkLayers(sctx: SyncCtx, walk: Walk): boolean {
  const state = sctx.ctx.state.sync;
  const root = state.root;
  const list = state.layerList;

  if (root === undefined || list === undefined) return false;

  for (let index = list.length - 1; index >= 0; index -= 1) {
    const name = list[index]?.name;
    const container = name === undefined ? undefined : state.layers.get(name)?.container;

    // The HUD an overlay holds under its dim takes no tap: it lies under the veil (F147 U4).
    if (container === undefined || container === state.overlay.held) continue;

    const alpha = effectiveAlpha(container, root, state.overlay.offTops);
    const steps = stepsToRoot(container, root);

    if (alpha === 0 || steps >= MAX_DEPTH) continue;

    walk.alphas[0] = alpha;
    if (walkChildren(sctx, walk, container, 0, steps)) return true;
  }

  return false;
}

/**
 * The topmost entity under a reference point that the caller accepts. The walk stops there.
 *
 * @param sctx - Domain context of the sync module.
 * @param x - Reference x.
 * @param y - Reference y.
 * @param accept - The filter of the caller.
 * @returns The entity, or `undefined`.
 */
export function hitTest(
  sctx: SyncCtx,
  x: number,
  y: number,
  accept: (entity: Entity) => boolean
): Entity | undefined {
  const walk = takeWalk(sctx);

  walk.x = x;
  walk.y = y;
  walk.accept = accept;

  try {
    return walkLayers(sctx, walk) ? walk.found : undefined;
  } finally {
    releaseWalk(sctx, walk);
  }
}

/**
 * Every entity under a reference point, topmost first.
 *
 * @param sctx - Domain context of the sync module.
 * @param x - Reference x.
 * @param y - Reference y.
 * @returns The entities, a fresh array; empty when nothing is there.
 */
export function hitAll(sctx: SyncCtx, x: number, y: number): Entity[] {
  const walk = takeWalk(sctx);
  const out: Entity[] = [];

  walk.x = x;
  walk.y = y;
  walk.out = out;

  try {
    walkLayers(sctx, walk);

    return out;
  } finally {
    releaseWalk(sctx, walk);
  }
}
