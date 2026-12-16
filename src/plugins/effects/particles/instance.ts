/**
 * @file effects/particles — one running effect: the `ParticleContainer` with its one dynamic set
 * and its bounds area, the `effects`-owned entity whose `Display` it is, and the particle pool.
 * Pixi classes come from the module the renderer loaded, never from an import.
 */
import { Display, Transform, type TransformValue } from "../../renderer/components";
import { parentOf, rootPoseOf } from "../../renderer/sync/pose";
import type { PixiModule } from "../../renderer/types";
import { Layer, Order } from "../../world/ecs/define";
import type { AnyComponentValue, EcsApi, Entity, Owner } from "../../world/types";
import type { EffectsCtx } from "../types";
import { createRng, seedOf } from "./bake";
import { fillInstance } from "./step";
import type { BakedEmitter, BornFields, EmitterInstance } from "./types";

/** The owner of every particle entity. */
const EFFECTS_OWNER: Owner = Object.freeze({ kind: "plugin", name: "effects" });

/** How deep a parent chain is followed, as `rootPoseOf` does; deeper is treated as a loop. */
const MAX_DEPTH = 32;

/**
 * The one dynamic set of an emitter container (P9): positions, frames, rotations and colours
 * upload every frame; `uvs` stays static, because a frame is set at birth and the same `update()`
 * uploads it. Typed as a plain record: Pixi's own type refuses a `ParticleProperties` value under
 * `exactOptionalPropertyTypes`.
 *
 * @returns A fresh set.
 */
function dynamicSet(): Record<string, boolean> {
  return { position: true, vertex: true, rotation: true, color: true, uvs: false };
}

/**
 * Creates the per-particle fields of an instance, one entry per possible particle.
 *
 * @param size - The instance's `maxParticles`.
 * @returns Seven zeroed arrays.
 */
export function bornFields(size: number): BornFields {
  return {
    age: new Float32Array(size),
    life: new Float32Array(size),
    vx: new Float32Array(size),
    vy: new Float32Array(size),
    spin: new Float32Array(size),
    variant: new Float32Array(size),
    size: new Float32Array(size)
  };
}

/**
 * The top of the host's `Parent` chain: the first ancestor without a `Parent`, or the host itself.
 *
 * @param ecs - The world.
 * @param host - The entity whose `Emitter` started the instance.
 * @returns The entity the chain ends at.
 */
function topOf(ecs: EcsApi, host: Entity): Entity {
  let top = host;

  for (let depth = 0; depth < MAX_DEPTH; depth += 1) {
    const parent = parentOf(ecs, top);

    if (parent === 0) break;

    top = parent;
  }

  return top;
}

/**
 * The `Layer` and the `Order` of the top of the host's `Parent` chain, copied: the renderer draws
 * a parented view inside the layer of its top ancestor, so a burst on a slot-hosted view draws
 * above the screen that hosts it, and a layer sorted by `"y"` or `"order"` ties the particles with
 * that ancestor and Pixi's stable sort draws them just above it. The spawn's copy; `placeInstance`
 * keeps it in step every frame after.
 *
 * @param ecs - The world.
 * @param host - The entity whose `Emitter` started the instance.
 * @returns The copies of the components the top of the chain has.
 */
function placementOf(ecs: EcsApi, host: Entity): AnyComponentValue[] {
  const top = topOf(ecs, host);
  const layer = ecs.get(top, Layer);
  const order = ecs.get(top, Order);
  const placement: AnyComponentValue[] = [];

  if (layer !== undefined) placement.push(Layer({ name: layer.name }));
  if (order !== undefined) placement.push(Order({ value: order.value }));

  return placement;
}

/** The `Layer` patch `placeInstance` hands to `ecs.set`, which copies it: one object for the module. */
const LAYER: { name: string } = { name: "" };

/** The `Order` patch `placeInstance` hands to `ecs.set`, which copies it: one object for the module. */
const ORDER: { value: number } = { value: 0 };

/**
 * Gives the particle entity the `Layer` of the top: dropped when the top has none, added when the
 * entity has none, renamed when the names differ, untouched otherwise.
 *
 * @param ecs - The world.
 * @param entity - The particle entity.
 * @param top - The top of the host's chain.
 */
function syncLayer(ecs: EcsApi, entity: Entity, top: Entity): void {
  const layer = ecs.get(top, Layer);
  const own = ecs.get(entity, Layer);

  if (layer === undefined) {
    if (own !== undefined) ecs.remove(entity, Layer);
    return;
  }

  if (own === undefined) {
    ecs.add(entity, Layer({ name: layer.name }));
    return;
  }

  if (own.name === layer.name) return;

  LAYER.name = layer.name;
  ecs.set(entity, Layer, LAYER);
}

/**
 * Gives the particle entity the `Order` of the top, the way `syncLayer` gives the layer.
 *
 * @param ecs - The world.
 * @param entity - The particle entity.
 * @param top - The top of the host's chain.
 */
function syncOrder(ecs: EcsApi, entity: Entity, top: Entity): void {
  const order = ecs.get(top, Order);
  const own = ecs.get(entity, Order);

  if (order === undefined) {
    if (own !== undefined) ecs.remove(entity, Order);
    return;
  }

  if (own === undefined) {
    ecs.add(entity, Order({ value: order.value }));
    return;
  }

  if (own.value === order.value) return;

  ORDER.value = order.value;
  ecs.set(entity, Order, ORDER);
}

/**
 * Keeps a running instance where its host draws: the particle entity takes the `Layer` and the
 * `Order` of the top of the host's `Parent` chain again whenever they differ from what it holds.
 * A host built aside starts before it is hung, and a top may move to another layer or order later
 * (F-EMITTER-PLACE-ONCE). Writes only what differs and allocates nothing while nothing does.
 *
 * @param ecs - The world.
 * @param instance - The running instance.
 */
export function placeInstance(ecs: EcsApi, instance: EmitterInstance): void {
  // Where the host draws now: the top of its chain, whose layer and order the container copies.
  const top = topOf(ecs, instance.host);

  syncLayer(ecs, instance.entity, top);
  syncOrder(ecs, instance.entity, top);
}

/**
 * Starts an instance of a baked effect on a host: the container, the particle entity, the seed,
 * then the prewarm and the burst. World space places the container at the host's root point,
 * turned and scaled by nothing, and leaves it there; local space gives it the host's whole root
 * pose, which the step writes again every frame. Neither uses `Parent`. A host of a scene built
 * aside has its particle entity adopted into that build: held until the commit, gone with a discard.
 *
 * @param ectx - Domain context of the effects plugin.
 * @param pixi - The module the renderer loaded.
 * @param host - The entity whose `Emitter` names the effect.
 * @param baked - The baked effect.
 * @param emitting - Whether a stream emits during its prewarm.
 * @returns The running instance.
 */
export function createInstance(
  ectx: EffectsCtx,
  pixi: PixiModule,
  host: Entity,
  baked: BakedEmitter,
  emitting: boolean
): EmitterInstance {
  const ecs = ectx.deps.world.ecs;
  const { config, reach } = baked;
  const hostPose = rootPoseOf(ecs, host);
  const pose: TransformValue =
    config.space === "local"
      ? hostPose
      : { x: hostPose.x, y: hostPose.y, rotation: 0, scale: 1, pivot: { x: 0, y: 0 } };
  const first = baked.textures[0];
  const container = new pixi.ParticleContainer({
    dynamicProperties: dynamicSet(),
    blendMode: config.blend,
    ...(first === undefined ? {} : { texture: first })
  });

  // The engine never culls; the area keeps a future `cullable` from hiding the container (P9).
  container.boundsArea = new pixi.Rectangle(-reach, -reach, 2 * reach, 2 * reach);

  const entity = ecs.spawn(EFFECTS_OWNER, [
    Display({ object: container }),
    Transform(pose),
    ...placementOf(ecs, host)
  ]);
  const projection = ectx.deps.world.projection;

  // A host of a scene built aside (spec 31): the particles join its build, held until the commit brings the layers, and
  // a discard takes them with it (F117).
  if (projection.isBuilding(host)) projection.adopt(entity);

  const instance: EmitterInstance = {
    id: baked.id,
    baked,
    host,
    entity,
    container,
    pool: [],
    born: bornFields(config.maxParticles),
    carry: 0,
    rng: createRng(seedOf(baked.id, ectx.state.seedCounter)),
    origin: { x: hostPose.x, y: hostPose.y },
    space: config.space,
    particleClass: pixi.Particle
  };

  ectx.state.seedCounter += 1;
  fillInstance(instance, emitting);

  return instance;
}

/**
 * Ends an instance: the particle entity is despawned, so the renderer detaches the container
 * (it never destroys a `Display` object), the container is destroyed with its particles and
 * without the textures, which `assets` owns, and the pool is dropped.
 *
 * @param ecs - The world.
 * @param instance - The instance.
 */
export function destroyInstance(ecs: EcsApi, instance: EmitterInstance): void {
  ecs.despawn(instance.entity);
  instance.container.destroy({ children: true, texture: false });
  instance.pool.length = 0;
}
