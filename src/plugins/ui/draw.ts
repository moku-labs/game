/**
 * @file ui plugin — the draw number: where a root of the screen, or a view of the world, stands in
 * the order the renderer draws things in. Reads only (`tree()`, `game.locate`), never on a frame.
 */
import { Transform } from "../renderer/components";
import { parentOf } from "../renderer/sync/pose";
import { Layer, Order } from "../world/ecs/define";
import type { Entity, LayerSpec, Api as WorldApi } from "../world/types";
import { Box } from "./components";

/** How deep a parent chain is followed; deeper is treated as a loop. */
const MAX_DEPTH = 32;

/** The label `renderer` gives the container of a layer, before the layer name. */
const LAYER_LABEL = "layer:";

/** What a display object of the renderer shows to the tie-break: its label, its parent, its children. */
type Shown = {
  readonly label: string;
  readonly parent: Shown | null | undefined;
  readonly children: readonly unknown[];
};

/**
 * What the draw number reads: the world, the layers of the scene, the display object of a live
 * view and whether the world builds an entity aside.
 */
export type DrawDeps = {
  readonly ecs: Pick<WorldApi["ecs"], "get" | "query">;
  readonly layers: readonly LayerSpec[];
  readonly displayOf: (entity: Entity) => unknown;
  readonly isBuilding: (entity: Entity) => boolean;
};

/**
 * The roots of the screen in the order they draw: the rank of every top-level ui element (a dense
 * count from 1), and how many of them sort below any other entity.
 */
export type Ranking = {
  readonly ranks: ReadonlyMap<Entity, number>;
  /** How many ranked entities sort below an entity, which is not ranked itself. */
  readonly below: (entity: Entity) => number;
};

/** The key an entity sorts by: its layer, its number inside the layer, its place, its id. */
type Sorting = {
  readonly entity: Entity;
  readonly layer: number;
  readonly key: number;
  readonly place: number | undefined;
};

/**
 * Tells whether a display object is a node of a Pixi tree the tie-break can climb.
 *
 * @param value - What `displayOf` answered.
 * @returns True for an object with a label, a parent and children.
 */
function isShown(value: unknown): value is Shown {
  return (
    typeof value === "object" &&
    value !== null &&
    "label" in value &&
    typeof value.label === "string" &&
    "parent" in value &&
    "children" in value &&
    Array.isArray(value.children)
  );
}

/**
 * The place of a live view in its layer: the index of its top, the child of the layer container,
 * among the container's children. That is the order Pixi's stable sort keeps for equal depths.
 *
 * @param display - The display object of the view, from `renderer.sync.displayOf`.
 * @returns The index, or `undefined` when there is no view or no layer container above it.
 */
function placeOf(display: unknown): number | undefined {
  let child = isShown(display) ? display : undefined;

  for (let depth = 0; child !== undefined && depth < MAX_DEPTH; depth += 1) {
    const parent: unknown = child.parent;

    if (!isShown(parent)) return undefined;
    if (parent.label.startsWith(LAYER_LABEL)) return parent.children.indexOf(child);

    child = parent;
  }

  return undefined;
}

/**
 * The key an entity sorts by under the sort rule of its layer, as `resort` of the renderer writes
 * the depth: a layer the scene does not declare comes after every declared one and sorts by
 * nothing.
 *
 * @param deps - What the draw number reads.
 * @param entity - The entity.
 * @returns Its sorting.
 */
function sortingOf(deps: DrawDeps, entity: Entity): Sorting {
  const name = deps.ecs.get(entity, Layer)?.name ?? "";
  const index = deps.layers.findIndex(spec => spec.name === name);
  const sort = deps.layers[index]?.sort ?? "none";
  let key = 0;

  if (sort === "order") key = deps.ecs.get(entity, Order)?.value ?? 0;
  if (sort === "y") key = deps.ecs.get(entity, Transform)?.y ?? 0;

  return {
    entity,
    layer: index === -1 ? deps.layers.length : index,
    key,
    place: placeOf(deps.displayOf(entity))
  };
}

/**
 * Which of two sortings draws first: the layer, then the number the layer sorts by, then the place
 * of the live view in its layer container; with no view for one of them, the entity id.
 *
 * @param first - The first sorting.
 * @param second - The second sorting.
 * @returns Negative when `first` draws under `second`.
 */
function compare(first: Sorting, second: Sorting): number {
  const placed =
    first.place !== undefined && second.place !== undefined ? first.place - second.place : 0;

  return (
    first.layer - second.layer || first.key - second.key || placed || first.entity - second.entity
  );
}

/**
 * Ranks the top-level ui elements of the world: every entity with a `Box` and a `Layer` and no
 * parent, in the order the renderer draws them, bottom first. The rank is 1 + the count of ranked
 * entities that draw under it. Gaps are not made, but a root that is ranked and not listed (a
 * popup the tree leaves out) still takes its place: only comparisons mean anything. An entity the
 * world builds aside is not ranked. Without a live view the tie-break is the entity id, which is
 * an approximation: ids are reused.
 *
 * @param deps - What the draw number reads.
 * @returns The ranks of the roots, and how many of them draw under any entity.
 */
export function rankRoots(deps: DrawDeps): Ranking {
  const sortings: Sorting[] = [];

  for (const [entity] of deps.ecs.query(Box, Layer)) {
    if (parentOf(deps.ecs, entity) === 0 && !deps.isBuilding(entity)) {
      sortings.push(sortingOf(deps, entity));
    }
  }

  sortings.sort(compare);

  const ranks = new Map<Entity, number>();

  for (const [index, sorting] of sortings.entries()) ranks.set(sorting.entity, index + 1);

  return {
    ranks,
    below: (entity: Entity): number => {
      const own = sortingOf(deps, entity);

      return sortings.filter(sorting => sorting.entity !== entity && compare(sorting, own) < 0)
        .length;
    }
  };
}

/**
 * The top of a parent chain: the entity that has no parent.
 *
 * @param ecs - The world read.
 * @param entity - Where the walk starts.
 * @returns The top, the entity itself when it has no parent.
 */
export function topOf(ecs: Pick<WorldApi["ecs"], "get">, entity: Entity): Entity {
  let top = entity;

  for (let depth = 0; depth < MAX_DEPTH; depth += 1) {
    const above = parentOf(ecs, top);

    if (above === 0) return top;

    top = above;
  }

  return top;
}

/**
 * The draw number of a view of the world: the rank of the ui element that hosts it, or, for a view
 * on a scene layer, the count of roots that draw under it plus a half, so a root draws over the
 * view exactly when its number is the higher.
 *
 * @param ecs - The world read.
 * @param ranking - The ranking of the roots.
 * @param entity - The entity of the view.
 * @returns The number on the scale of the roots' ranks.
 */
export function drawOfView(
  ecs: Pick<WorldApi["ecs"], "get">,
  ranking: Ranking,
  entity: Entity
): number {
  const top = topOf(ecs, entity);

  return ranking.ranks.get(top) ?? ranking.below(top) + 0.5;
}
