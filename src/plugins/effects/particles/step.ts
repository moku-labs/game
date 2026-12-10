/**
 * @file effects/particles — the particle step: emission with a fractional carry, the advance of
 * every live particle, retirement by swap-remove, and one `update()` when anything was born or
 * died. Works on one instance and its container; no ctx, no world.
 *
 * The length of a step travels as an object, a `StepTime` (the frame's `Time`, or a scratch of
 * this module), and is read where it is used: a fractional number handed from call to call is
 * boxed at every call V8 does not inline, a field read is not.
 */
import type { Point } from "../../renderer/types";
import { TABLE_SIZE } from "./bake";
import type { BornFields, EmitterInstance, PixiParticle, Rng, Shape, StepTime } from "./types";

/** The slice a prewarm is simulated in, in milliseconds. */
const SLICE_MS = 16;

/** What a carry may miss a whole particle by and still emit it: float sums of exact frames. */
const EPSILON = 1e-6;

/**
 * What speed, squared, counts as at rest for `rotate: "flight"` (reference units per second, squared): the particle
 * keeps its rotation. Apart from `EPSILON`, which is the carry's.
 */
const AT_REST = 1e-6;

/** Radians per degree. */
const DEGREES = Math.PI / 180;

/** The origin, where a prewarm and a burst are born. */
const ORIGIN: Readonly<Point> = Object.freeze({ x: 0, y: 0 });

/**
 * The birth point every birth writes into and reads at once: one object for the whole module, so
 * a birth makes no new one.
 */
const BIRTH: Point = { x: 0, y: 0 };

/** The step time of a caller that hands a plain number (`stepInstance`, `advanceParticles`), written in place. */
const GIVEN: { delta: number } = { delta: 0.5 };

/** The step time of one prewarm slice, written in place; never the frame's, which a prewarm runs inside of. */
const SLICE: { delta: number } = { delta: 0.5 };

/**
 * Writes where a particle is born inside its shape, around the origin, into `at`.
 *
 * @param shape - The birth shape.
 * @param rng - The instance's random source.
 * @param at - The point to write the offset from the origin into.
 */
function birthPoint(shape: Shape, rng: Rng, at: Point): void {
  if (shape.kind === "point") {
    at.x = 0;
    at.y = 0;
    return;
  }

  if (shape.kind === "rect") {
    at.x = (rng.next() - 0.5) * shape.w;
    at.y = (rng.next() - 0.5) * shape.h;
    return;
  }

  const inner = shape.kind === "ring" ? Math.max(0, shape.radius - shape.width / 2) : 0;
  const outer = shape.kind === "ring" ? shape.radius + shape.width / 2 : shape.radius;
  // Uniform over the area: the square root of a uniform share of the annulus.
  const distance = Math.sqrt(inner * inner + rng.next() * (outer * outer - inner * inner));
  const turn = rng.next() * 2 * Math.PI;

  at.x = Math.cos(turn) * distance;
  at.y = Math.sin(turn) * distance;
}

/**
 * Moves the born fields of one particle to another index, the way the swap-remove moves it.
 *
 * @param born - The born fields.
 * @param from - The index the particle leaves.
 * @param to - The index it takes.
 */
function moveBorn(born: BornFields, from: number, to: number): void {
  born.age[to] = born.age[from] ?? 0;
  born.life[to] = born.life[from] ?? 0;
  born.vx[to] = born.vx[from] ?? 0;
  born.vy[to] = born.vy[from] ?? 0;
  born.spin[to] = born.spin[from] ?? 0;
  born.variant[to] = born.variant[from] ?? 0;
  born.size[to] = born.size[from] ?? 1;
}

/**
 * Takes one particle out: the last particle takes its index, the born fields follow, and the
 * particle goes to the pool. Never `removeParticle`, which is O(n) per particle.
 *
 * @param instance - The instance.
 * @param index - The index of the particle that died.
 */
function swapRemove(instance: EmitterInstance, index: number): void {
  const children = instance.container.particleChildren;
  const dead = children[index];
  const last = children.pop();

  if (last !== undefined && index < children.length) {
    children[index] = last;
    moveBorn(instance.born, children.length, index);
  }

  if (dead !== undefined) instance.pool.push(dead);
}

/**
 * Advances every live particle by the step: age, gravity, drag, position, rotation (its spin, or along its flight),
 * then the scale (the table of its new age times its size) and the packed colour. A particle at its life is
 * swap-removed.
 *
 * @param instance - The instance.
 * @param time - The step: `delta` milliseconds of game time.
 * @returns How many particles died.
 */
function advanceLive(instance: EmitterInstance, time: StepTime): number {
  const { baked, born } = instance;
  const children = instance.container.particleChildren;
  const deltaMs = time.delta;
  const seconds = deltaMs / 1000;
  const keep = (1 - baked.config.drag) ** seconds;
  const fall = baked.config.gravity * seconds;
  const flight = baked.config.rotate === "flight";
  let died = 0;
  let index = 0;

  while (index < children.length) {
    const particle = children[index];
    const age = (born.age[index] ?? 0) + deltaMs;
    const life = born.life[index] ?? 0;

    if (particle === undefined || age >= life) {
      swapRemove(instance, index);
      died += 1;
      continue;
    }

    const vx = (born.vx[index] ?? 0) * keep;
    const vy = ((born.vy[index] ?? 0) + fall) * keep;
    const step = Math.min(TABLE_SIZE - 1, Math.floor((age / life) * TABLE_SIZE));
    const scale = (baked.scaleTable[step] ?? 1) * (born.size[index] ?? 1);

    born.age[index] = age;
    born.vx[index] = vx;
    born.vy[index] = vy;
    particle.x += vx * seconds;
    particle.y += vy * seconds;

    if (!flight) {
      particle.rotation += (born.spin[index] ?? 0) * seconds;
    } else if (vx * vx + vy * vy > AT_REST) {
      // A particle nearly at rest keeps its last angle: atan2 of nothing is ±π or 0 by the sign of a zero.
      particle.rotation = Math.atan2(vy, vx);
    }

    particle.scaleX = scale;
    particle.scaleY = scale;
    // per particle: read from the baked table, no call (a colour with its alpha byte is no small integer).
    particle.color = baked.colorTable[step] ?? 0;
    index += 1;
  }

  return died;
}

/**
 * Gives one particle its birth at the next free index: place, look and born fields, drawn from the
 * instance's own random source in a fixed order.
 *
 * @param instance - The instance.
 * @param particle - The particle, from the pool or new.
 * @param variant - The index of its texture.
 * @param offset - Where the origin of the emission is now, in the container's space.
 */
function birthParticle(
  instance: EmitterInstance,
  particle: PixiParticle,
  variant: number,
  offset: Readonly<Point>
): void {
  const { baked, born, rng } = instance;
  const { config } = baked;
  const index = instance.container.particleChildren.length;

  // Where it starts and where it heads: the birth point, then the direction and the speed.
  birthPoint(config.shape, rng, BIRTH);
  const turn = rng.between(config.angle[0], config.angle[1]) * DEGREES;
  const speed = rng.between(config.speed[0], config.speed[1]);

  // The born fields the advance reads: age, life, velocity, spin, texture and size. Every draw comes before the look,
  // and the size after the spin, so an emitter without a size range keeps its random sequence.
  born.age[index] = 0;
  born.life[index] = rng.between(config.lifeMs[0], config.lifeMs[1]);
  born.vx[index] = Math.cos(turn) * speed;
  born.vy[index] = Math.sin(turn) * speed;
  born.spin[index] = rng.between(config.spin[0], config.spin[1]);
  born.variant[index] = variant;
  born.size[index] = config.size[0];

  // A fixed size draws nothing; a range draws once, after the spin.
  if (config.size[0] !== config.size[1]) {
    born.size[index] = rng.between(config.size[0], config.size[1]);
  }

  // The look of its first step: placed at the birth point, upright or facing its flight, at the first table entry
  // times its size.
  const vx = born.vx[index] ?? 0;
  const vy = born.vy[index] ?? 0;
  const first = (baked.scaleTable[0] ?? 1) * (born.size[index] ?? 1);
  const facesFlight = config.rotate === "flight" && vx * vx + vy * vy > AT_REST;

  particle.x = offset.x + BIRTH.x;
  particle.y = offset.y + BIRTH.y;
  particle.rotation = facesFlight ? Math.atan2(vy, vx) : 0;

  particle.scaleX = first;
  particle.scaleY = first;
  particle.color = baked.colorTable[0] ?? 0;
}

/**
 * Emits up to `count` particles, never past `maxParticles`. A particle comes from the pool before
 * a new one is made; its texture, birth point, velocity, life, spin and size are drawn from the
 * instance's own random source.
 *
 * @param instance - The instance.
 * @param count - How many particles are due.
 * @param offset - Where the origin of the emission is now, in the container's space.
 * @returns How many particles were born.
 */
export function emitParticles(
  instance: EmitterInstance,
  count: number,
  offset: Readonly<Point>
): number {
  const { baked, rng } = instance;
  const children = instance.container.particleChildren;
  const due = Math.max(0, Math.min(count, baked.config.maxParticles - children.length));

  for (let made = 0; made < due; made += 1) {
    // Pick its texture; an effect with none left stops here.
    const variant = rng.int(baked.textures.length);
    const texture = baked.textures[variant];

    if (texture === undefined) return made;

    // Take a particle from the pool before making one, then give it its birth.
    const particle =
      instance.pool.pop() ?? new instance.particleClass({ texture, anchorX: 0.5, anchorY: 0.5 });

    particle.texture = texture;
    birthParticle(instance, particle, variant, offset);
    children.push(particle);
  }

  return due;
}

/**
 * Runs one step without the upload, its length read from `time`: a stream emits what its carry
 * owes, then every live particle advances. A burst emits only when its instance starts.
 *
 * @param instance - The instance.
 * @param time - The step: `delta` milliseconds of game time.
 * @param offset - Where the origin of the emission is now, in the container's space.
 * @param emitting - Whether a stream emits: the `active` flag of its `Emitter`.
 * @returns True when a particle was born or died, which needs one `update()`.
 */
function advanceBy(
  instance: EmitterInstance,
  time: StepTime,
  offset: Readonly<Point>,
  emitting: boolean
): boolean {
  const rate = instance.baked.config.rate;
  let born = 0;

  if (rate !== undefined && emitting) {
    instance.carry += (rate * time.delta) / 1000;

    const due = Math.floor(instance.carry + EPSILON);

    instance.carry = Math.max(0, instance.carry - due);
    born = emitParticles(instance, due, offset);
  }

  return advanceLive(instance, time) > 0 || born > 0;
}

/**
 * Runs one step without the upload: a stream emits what its carry owes, then every live particle
 * advances. A burst emits only when its instance starts.
 *
 * @param instance - The instance.
 * @param deltaMs - Milliseconds of game time.
 * @param offset - Where the origin of the emission is now, in the container's space.
 * @param emitting - Whether a stream emits: the `active` flag of its `Emitter`.
 * @returns True when a particle was born or died, which needs one `update()`.
 */
export function advanceParticles(
  instance: EmitterInstance,
  deltaMs: number,
  offset: Readonly<Point>,
  emitting: boolean
): boolean {
  GIVEN.delta = deltaMs;

  return advanceBy(instance, GIVEN, offset, emitting);
}

/**
 * Tells whether an instance stands still this frame: a stream under reduced motion emits nothing
 * and its particles keep their place and age, like a `Frames` loop (WCAG 2.3.3). A burst is never
 * held; it is skipped where it is played.
 *
 * @param instance - The instance.
 * @param reducedMotion - What `anim.reducedMotion()` answers now.
 * @returns True for a stream under reduced motion.
 */
export function standsStill(instance: EmitterInstance, reducedMotion: boolean): boolean {
  return reducedMotion && instance.baked.config.rate !== undefined;
}

/**
 * Runs one step of an instance, its length read from `time` (the frame's `Time` in the particle
 * system), and uploads once when a particle was born or died. Never `addParticle` or
 * `removeParticle` per particle: `update()` marks every attribute dirty, which the churn needs
 * anyway.
 *
 * @param instance - The instance.
 * @param time - The step: `delta` milliseconds of game time.
 * @param offset - Where the origin of the emission is now, in the container's space.
 * @param emitting - Whether a stream emits.
 */
export function stepBy(
  instance: EmitterInstance,
  time: StepTime,
  offset: Readonly<Point>,
  emitting: boolean
): void {
  if (advanceBy(instance, time, offset, emitting)) instance.container.update();
}

/**
 * Runs one step of an instance and uploads once when a particle was born or died: `stepBy` for a
 * caller that holds the length as a number.
 *
 * @param instance - The instance.
 * @param deltaMs - Milliseconds of game time.
 * @param offset - Where the origin of the emission is now, in the container's space.
 * @param emitting - Whether a stream emits.
 */
export function stepInstance(
  instance: EmitterInstance,
  deltaMs: number,
  offset: Readonly<Point>,
  emitting: boolean
): void {
  GIVEN.delta = deltaMs;
  stepBy(instance, GIVEN, offset, emitting);
}

/**
 * Fills a new instance before its first frame: the prewarm in 16 ms slices, then the burst, then
 * one upload.
 *
 * @param instance - The new instance.
 * @param emitting - Whether a stream emits.
 */
export function fillInstance(instance: EmitterInstance, emitting: boolean): void {
  const { prewarmMs, burst } = instance.baked.config;
  let changed = false;

  for (let spent = 0; spent < prewarmMs; spent += SLICE_MS) {
    SLICE.delta = Math.min(SLICE_MS, prewarmMs - spent);
    changed = advanceBy(instance, SLICE, ORIGIN, emitting) || changed;
  }

  if (burst !== undefined) changed = emitParticles(instance, burst, ORIGIN) > 0 || changed;

  if (changed) instance.container.update();
}
