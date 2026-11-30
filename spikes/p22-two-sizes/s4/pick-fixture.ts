/**
 * S4 spike: a candidate "two sizes" pick and its board. Not engine code.
 * pick: walk the Parent chain reading restOf(Transform) (ECS Transform when there is no rest), multiply
 * scale×scaleX / scale×scaleY, take the view's box (rest Sprite, else ECS Sprite; texture size when the box is 0),
 * compare the longer side with small × 1.1.
 */
import { Parent, Sprite, Transform } from "../../../src/plugins/renderer/components";
import { createMockRenderer } from "../../../src/plugins/renderer/__tests__/mock-renderer";
import type { Entity } from "../../../src/plugins/world/types";

const OWNER = { kind: "plugin", name: "s4" } as const;

/** The small copy's size, units; the pick goes large above small × 1.1. */
const SMALL = 42;
const LIMIT = SMALL * 1.1;
const MAX_DEPTH = 32;

type World = ReturnType<typeof createMockRenderer>["world"];

/** The texture size the pick falls back to when the box is 0 (the copy's orig, source px). */
const TEXTURE = { width: 256, height: 256 };

/**
 * The candidate pick.
 *
 * @returns 0 small, 1 large.
 */
export function pick(world: World, entity: Entity): number {
  const ecs = world.ecs;
  const projection = world.projection;
  let sx = 1;
  let sy = 1;
  let current = entity;

  for (let depth = 0; depth < MAX_DEPTH; depth += 1) {
    const pose = projection.restOf(current, Transform) ?? ecs.get(current, Transform) ?? Transform.defaults;
    const fx = "scaleX" in pose ? (pose.scaleX ?? 1) : 1;
    const fy = "scaleY" in pose ? (pose.scaleY ?? 1) : 1;

    sx *= pose.scale * fx;
    sy *= pose.scale * fy;

    const parent = ecs.get(current, Parent)?.entity ?? 0;

    if (parent === 0 || parent === current) break;
    current = parent;
  }

  const sprite = projection.restOf(entity, Sprite) ?? ecs.get(entity, Sprite);
  const width = sprite === undefined || sprite.width === 0 ? TEXTURE.width : sprite.width;
  const height = sprite === undefined || sprite.height === 0 ? TEXTURE.height : sprite.height;
  const longer = Math.max(Math.abs(width * sx), Math.abs(height * sy));

  return longer <= LIMIT ? 0 : 1;
}

/** A board of views under one chain of ancestors: `depth` is the leaf's chain length, the leaf included. */
export type Board = { world: World; views: Entity[]; sink: { large: number } };

/**
 * Builds the board.
 *
 * @param depth - The chain length (3, 8, 15).
 * @param count - How many views (200).
 * @param rests - True: every link has a rest Transform and the views a rest Sprite (ui/projection). False: none
 *   (plain entities), the pick falls back to ECS on every link.
 */
export function board(depth: number, count: number, rests: boolean): Board {
  const mock = createMockRenderer({ dom: false });
  const world = mock.world;
  const ecs = world.ecs;
  let parent: Entity = 0;

  for (let link = 0; link < depth - 1; link += 1) {
    const value = { x: 10, y: 10, scale: link % 3 === 0 ? 0.9 : 1, ...(link % 4 === 1 ? { scaleX: 1.1, scaleY: 0.95 } : {}) };
    const entity = ecs.spawn(OWNER, parent === 0 ? [Transform(value)] : [Transform(value), Parent({ entity: parent })]);

    if (rests) world.projection.setRest(entity, Transform, { ...Transform.defaults, ...value });
    parent = entity;
  }

  const views: Entity[] = [];

  for (let index = 0; index < count; index += 1) {
    const value = { x: index * 10, y: 0, scale: 1 };
    const side = index % 2 === 0 ? 42 : 128;
    const entity = ecs.spawn(OWNER, [
      Transform(value),
      Sprite({ texture: "board.cell", width: side, height: side }),
      ...(parent === 0 ? [] : [Parent({ entity: parent })])
    ]);

    if (rests) {
      world.projection.setRest(entity, Transform, { ...Transform.defaults, ...value });
      world.projection.setRest(entity, Sprite, { ...Sprite.defaults, texture: "board.cell", width: side, height: side });
    }

    views.push(entity);
  }

  return { world, views, sink: { large: 0 } };
}

/**
 * One board pass: the pick of every view.
 *
 * @param stage - The board.
 */
export function pickBoard(stage: Board): void {
  const views = stage.views;
  let large = 0;

  // eslint-disable-next-line unicorn/no-for-loop -- indexed walk, no iterator.
  for (let index = 0; index < views.length; index += 1) large += pick(stage.world, views[index] ?? 0);

  stage.sink.large = large;
}
