import { describe, expect, it } from "vitest";
import type { PixiModule, PixiTexture } from "../../../renderer/types";
import { bakeEmitter, createRng } from "../../particles/bake";
import { defineEmitter } from "../../particles/define";
import { bornFields } from "../../particles/instance";
import {
  advanceParticles,
  emitParticles,
  fillInstance,
  standsStill,
  stepInstance
} from "../../particles/step";
import type {
  EmitterConfig,
  EmitterInstance,
  PixiParticleContainer,
  Rng
} from "../../particles/types";
import { atlasTexture, FakeFxParticle, FakeFxParticleContainer } from "../fake-effects-pixi";

// ---------------------------------------------------------------------------
// Unit test: the particle step on a fake container — emission with a carry,
// the advance, swap-remove, the packed colour, the ceiling, prewarm
// ---------------------------------------------------------------------------

const page = { width: 256, height: 256, destroyed: false };
const ORIGIN = { x: 0, y: 0 };

/**
 * Builds an instance by hand over a fake container, without a world.
 *
 * @param config - The emitter config of "fx.x".
 * @param space - World or local.
 * @returns The instance and its container.
 */
function instanceOf(
  config: EmitterConfig,
  space: "world" | "local" = "world"
): { instance: EmitterInstance; container: FakeFxParticleContainer } {
  const def = defineEmitter("fx.x", config);
  const texture = atlasTexture(page, 16) as unknown as PixiTexture;
  const baked = bakeEmitter(def, [texture]);
  const container = new FakeFxParticleContainer({});
  const instance: EmitterInstance = {
    id: def.id,
    baked,
    host: 1,
    entity: 2,
    container: container as unknown as PixiParticleContainer,
    pool: [],
    born: bornFields(def.config.maxParticles),
    carry: 0,
    rng: createRng(1),
    origin: { x: 0, y: 0 },
    space,
    particleClass: FakeFxParticle as unknown as PixiModule["Particle"]
  };

  return { instance, container };
}

/**
 * Runs frames of one length.
 *
 * @param instance - The instance.
 * @param count - How many frames.
 * @param deltaMs - Length of one frame.
 * @param emitting - Whether a stream emits.
 */
function run(instance: EmitterInstance, count: number, deltaMs: number, emitting = true): void {
  for (let index = 0; index < count; index += 1) stepInstance(instance, deltaMs, ORIGIN, emitting);
}

describe("emitParticles and fillInstance", () => {
  it("emits a burst of min(burst, maxParticles) and uploads once", () => {
    const { instance, container } = instanceOf({
      textures: ["a"],
      burst: 40,
      maxParticles: 30
    });

    fillInstance(instance, true);

    expect(container.particleChildren).toHaveLength(30);
    expect(container.updates).toBe(1);
  });

  it("makes centred particles from the instance's texture and rng", () => {
    const { instance, container } = instanceOf({ textures: ["a"], burst: 2 });

    expect(emitParticles(instance, 2, { x: 30, y: 40 })).toBe(2);

    const particle = container.particleChildren[0];

    expect(particle).toBeInstanceOf(FakeFxParticle);
    expect(particle?.anchorX).toBe(0.5);
    expect(particle?.anchorY).toBe(0.5);
    expect(particle?.texture).toBe(instance.baked.textures[0]);
    // A point shape: born at the offset, which is the host's root pose minus the origin.
    expect(particle?.x).toBe(30);
    expect(particle?.y).toBe(40);
  });

  it("prewarms a stream in 16 ms slices and uploads once", () => {
    const { instance, container } = instanceOf({
      textures: ["a"],
      rate: 10,
      lifeMs: [5000, 5000],
      prewarmMs: 1000
    });

    fillInstance(instance, true);

    // 62 slices of 16 ms and one of 8 ms: 1000 ms at 10 per second.
    expect(container.particleChildren).toHaveLength(10);
    expect(container.updates).toBe(1);
  });

  it("uploads nothing when the fill made nothing", () => {
    const { instance, container } = instanceOf({ textures: ["a"], rate: 10 });

    fillInstance(instance, true);

    expect(container.particleChildren).toHaveLength(0);
    expect(container.updates).toBe(0);
  });
});

describe("stepInstance", () => {
  it("emits the same count at 60 Hz and at 120 Hz", () => {
    const slow = instanceOf({ textures: ["a"], rate: 12, lifeMs: [5000, 5000] });
    const fast = instanceOf({ textures: ["a"], rate: 12, lifeMs: [5000, 5000] });

    run(slow.instance, 60, 1000 / 60);
    run(fast.instance, 120, 1000 / 120);

    expect(slow.container.particleChildren).toHaveLength(12);
    expect(fast.container.particleChildren).toHaveLength(12);
  });

  it("emits nothing while not emitting", () => {
    const { instance, container } = instanceOf({ textures: ["a"], rate: 100 });

    run(instance, 10, 16, false);

    expect(container.particleChildren).toHaveLength(0);
    expect(container.updates).toBe(0);
  });

  it("holds maxParticles", () => {
    const { instance, container } = instanceOf({
      textures: ["a"],
      rate: 1000,
      lifeMs: [5000, 5000],
      maxParticles: 5
    });

    run(instance, 10, 100);

    expect(container.particleChildren).toHaveLength(5);
  });

  it("retires at life by swap-remove; the born fields follow and the pool grows", () => {
    const { instance, container } = instanceOf({
      textures: ["a"],
      burst: 3,
      lifeMs: [5000, 5000]
    });

    emitParticles(instance, 3, ORIGIN);
    const [first, second, third] = container.particleChildren;

    instance.born.life[0] = 50;
    instance.born.life[1] = 1000;
    instance.born.life[2] = 2000;

    stepInstance(instance, 60, ORIGIN, false);

    expect(container.particleChildren).toEqual([third, second]);
    expect(instance.born.life[0]).toBe(2000);
    expect(instance.born.life[1]).toBe(1000);
    expect(instance.born.age[0]).toBe(60);
    expect(instance.pool).toEqual([first]);
    expect(container.updates).toBe(1);

    // A step where nothing is born and nothing dies uploads nothing.
    stepInstance(instance, 60, ORIGIN, false);
    expect(container.updates).toBe(1);
  });

  it("reuses a pooled particle before making a new one", () => {
    const { instance, container } = instanceOf({
      textures: ["a"],
      burst: 1,
      lifeMs: [10, 10]
    });

    emitParticles(instance, 1, ORIGIN);
    const [first] = container.particleChildren;

    stepInstance(instance, 20, ORIGIN, false);
    expect(container.particleChildren).toHaveLength(0);

    emitParticles(instance, 1, ORIGIN);
    expect(container.particleChildren[0]).toBe(first);
    expect(instance.pool).toHaveLength(0);
  });

  it("moves by gravity, drag and spin", () => {
    const { instance, container } = instanceOf({
      textures: ["a"],
      burst: 1,
      lifeMs: [5000, 5000],
      speed: [100, 100],
      angle: [0, 0],
      gravity: 1000,
      drag: 0.5,
      spin: [2, 2]
    });

    emitParticles(instance, 1, ORIGIN);
    stepInstance(instance, 100, ORIGIN, false);

    const keep = 0.5 ** 0.1;
    const particle = container.particleChildren[0];

    expect(instance.born.vx[0]).toBeCloseTo(100 * keep, 3);
    expect(instance.born.vy[0]).toBeCloseTo(100 * keep, 3);
    expect(particle?.x).toBeCloseTo(10 * keep, 3);
    expect(particle?.y).toBeCloseTo(10 * keep, 3);
    expect(particle?.rotation).toBeCloseTo(0.2, 5);
  });

  it("aims 90 degrees down the screen", () => {
    const { instance } = instanceOf({
      textures: ["a"],
      burst: 1,
      speed: [50, 50],
      angle: [90, 90]
    });

    emitParticles(instance, 1, ORIGIN);

    expect(instance.born.vx[0]).toBeCloseTo(0, 5);
    expect(instance.born.vy[0]).toBeCloseTo(50, 5);
  });

  it("writes the scale and the packed colour of its age", () => {
    const { instance, container } = instanceOf({
      textures: ["a"],
      burst: 1,
      lifeMs: [1000, 1000],
      scale: { from: 1, to: 0 },
      tint: { from: 0x00_ff_00, to: 0x00_ff_00 }
    });

    emitParticles(instance, 1, ORIGIN);
    stepInstance(instance, 500, ORIGIN, false);

    const particle = container.particleChildren[0];

    // t = 0.5 reads entry floor(0.5 × 64) = 32.
    expect(particle?.scaleX).toBeCloseTo(1 - 32 / 63, 5);
    expect(particle?.scaleY).toBe(particle?.scaleX);
    // Green as 0xbbggrr, under an alpha byte of 255.
    expect(particle?.color).toBe(0xff_00_ff_00);
  });

  it("packs a fading alpha into the top byte", () => {
    const { instance, container } = instanceOf({
      textures: ["a"],
      burst: 1,
      lifeMs: [1000, 1000],
      alpha: { from: 0, to: 0 }
    });

    emitParticles(instance, 1, ORIGIN);
    stepInstance(instance, 10, ORIGIN, false);

    expect(container.particleChildren[0]?.color).toBe(0x00_ff_ff_ff);
  });

  it("emits a stream from where the host is now", () => {
    const { instance, container } = instanceOf({
      textures: ["a"],
      rate: 10,
      lifeMs: [5000, 5000]
    });

    stepInstance(instance, 100, { x: 30, y: -40 }, true);

    // Born at the offset, then moved by a speed of 0.
    expect(container.particleChildren[0]?.x).toBe(30);
    expect(container.particleChildren[0]?.y).toBe(-40);
  });

  it("borns inside its shape", () => {
    const circle = instanceOf({
      textures: ["a"],
      burst: 50,
      shape: { kind: "circle", radius: 10 }
    });
    const ring = instanceOf({
      textures: ["a"],
      burst: 50,
      shape: { kind: "ring", radius: 20, width: 4 }
    });
    const box = instanceOf({ textures: ["a"], burst: 50, shape: { kind: "rect", w: 40, h: 10 } });

    emitParticles(circle.instance, 50, ORIGIN);
    emitParticles(ring.instance, 50, ORIGIN);
    emitParticles(box.instance, 50, ORIGIN);

    for (const particle of circle.container.particleChildren) {
      expect(Math.hypot(particle.x, particle.y)).toBeLessThanOrEqual(10);
    }

    for (const particle of ring.container.particleChildren) {
      const distance = Math.hypot(particle.x, particle.y);

      expect(distance).toBeGreaterThanOrEqual(18 - 1e-9);
      expect(distance).toBeLessThanOrEqual(22 + 1e-9);
    }

    for (const particle of box.container.particleChildren) {
      expect(Math.abs(particle.x)).toBeLessThanOrEqual(20);
      expect(Math.abs(particle.y)).toBeLessThanOrEqual(5);
    }
  });

  it("returns whether anything was born or died", () => {
    const { instance } = instanceOf({ textures: ["a"], rate: 1, lifeMs: [5000, 5000] });

    expect(advanceParticles(instance, 100, ORIGIN, true)).toBe(false);
    expect(advanceParticles(instance, 1000, ORIGIN, true)).toBe(true);
  });
});

/**
 * Counts every draw an emitter makes from its rng over `count` births.
 *
 * @param config - The emitter config of "fx.x".
 * @param count - How many particles are born.
 * @returns The draws per particle.
 */
function drawsPerParticle(config: EmitterConfig, count: number): number {
  const { instance } = instanceOf(config);
  const inner = createRng(1);
  let calls = 0;
  const counting: Rng = {
    next: () => {
      calls += 1;
      return inner.next();
    },
    int: max => {
      calls += 1;
      return inner.int(max);
    },
    between: (min, max) => {
      calls += 1;
      return inner.between(min, max);
    }
  };

  emitParticles({ ...instance, rng: counting }, count, ORIGIN);

  return calls / count;
}

describe("size: a multiplier per particle", () => {
  // Bug: `size` is read from the config but never drawn or applied, so every particle keeps the table scale.
  it("gives each particle its own scale inside [min, max] times the table", () => {
    const { instance, container } = instanceOf({
      textures: ["a"],
      burst: 60,
      lifeMs: [1000, 1000],
      scale: { from: 1, to: 0.5 },
      size: [0.5, 2]
    });

    emitParticles(instance, 60, ORIGIN);
    stepInstance(instance, 100, ORIGIN, false);

    // t = 0.1 reads entry floor(0.1 × 64) = 6.
    const table = instance.baked.scaleTable[6] ?? 0;
    const ratios = container.particleChildren.map(particle => particle.scaleX / table);

    expect(
      new Set(container.particleChildren.map(particle => particle.scaleX)).size
    ).toBeGreaterThan(30);

    for (const ratio of ratios) {
      expect(ratio).toBeGreaterThanOrEqual(0.5 - 1e-6);
      expect(ratio).toBeLessThanOrEqual(2 + 1e-6);
    }

    for (const particle of container.particleChildren)
      expect(particle.scaleY).toBe(particle.scaleX);
  });

  // Bug: the rng is drawn for `size` on every birth (or never): an emitter without `size` changes its random sequence
  // and every pixel baseline with it, or `size: [0.5, 2]` is the same for all particles.
  it("draws the rng once more only for a range with min < max, after every older draw", () => {
    // Texture pick, angle, speed, life and spin: five draws on a point shape.
    expect(drawsPerParticle({ textures: ["a"], burst: 4 }, 4)).toBe(5);
    expect(drawsPerParticle({ textures: ["a"], burst: 4, size: [0.7, 0.7] }, 4)).toBe(5);
    expect(drawsPerParticle({ textures: ["a"], burst: 4, size: [0.5, 2] }, 4)).toBe(6);

    // The older draws keep their order: the first particle is the same with and without a size range.
    const plain = instanceOf({ textures: ["a"], burst: 1, speed: [10, 90], spin: [-1, 1] });
    const sized = instanceOf({
      textures: ["a"],
      burst: 1,
      speed: [10, 90],
      spin: [-1, 1],
      size: [0.5, 2]
    });

    emitParticles(plain.instance, 1, ORIGIN);
    emitParticles(sized.instance, 1, ORIGIN);

    expect(sized.instance.born.vx[0]).toBe(plain.instance.born.vx[0]);
    expect(sized.instance.born.vy[0]).toBe(plain.instance.born.vy[0]);
    expect(sized.instance.born.life[0]).toBe(plain.instance.born.life[0]);
    expect(sized.instance.born.spin[0]).toBe(plain.instance.born.spin[0]);
  });

  // Bug: the table scale is written without the size at the advance, or the size is dropped after the first frame.
  it("scales every particle by exactly a fixed size", () => {
    const { instance, container } = instanceOf({
      textures: ["a"],
      burst: 5,
      lifeMs: [1000, 1000],
      scale: { from: 1, to: 0 },
      size: [0.5, 0.5]
    });

    emitParticles(instance, 5, ORIGIN);
    stepInstance(instance, 500, ORIGIN, false);

    // t = 0.5 reads entry 32.
    const table = instance.baked.scaleTable[32] ?? 0;

    for (const particle of container.particleChildren) {
      expect(particle.scaleX).toBeCloseTo(0.5 * table, 6);
      expect(particle.scaleY).toBeCloseTo(0.5 * table, 6);
    }
  });

  // Bug: `moveBorn` forgets `size`: after a swap-remove a particle takes the size of the one that died.
  it("keeps each particle's size with it when a swap-remove moves it", () => {
    const { instance, container } = instanceOf({
      textures: ["a"],
      burst: 3,
      lifeMs: [5000, 5000],
      size: [0.5, 2]
    });

    emitParticles(instance, 3, ORIGIN);

    const [firstSize, secondSize, thirdSize] = instance.born.size;

    expect(new Set([firstSize, secondSize, thirdSize]).size).toBe(3);

    instance.born.life[0] = 50;

    stepInstance(instance, 60, ORIGIN, false);

    // The third particle took index 0, with its own size, born field and drawn scale.
    expect(container.particleChildren).toHaveLength(2);
    expect(instance.born.size[0]).toBe(thirdSize);
    expect(instance.born.size[1]).toBe(secondSize);
    expect(container.particleChildren[0]?.scaleX).toBeCloseTo(
      (instance.baked.scaleTable[0] ?? 0) * (thirdSize ?? 0),
      6
    );
  });

  // Bug: the first look is the plain table entry, so a particle is drawn at the wrong size until its first step; a
  // "flight" particle is drawn upright for a frame.
  it("looks right at birth, before any step", () => {
    const { instance, container } = instanceOf({
      textures: ["a"],
      burst: 20,
      lifeMs: [1000, 1000],
      speed: [100, 300],
      scale: { from: 0.4, to: 0 },
      rotate: "flight",
      size: [0.5, 2]
    });

    fillInstance(instance, true);

    for (const [index, particle] of container.particleChildren.entries()) {
      const vx = instance.born.vx[index] ?? 0;
      const vy = instance.born.vy[index] ?? 0;
      const size = instance.born.size[index] ?? 0;

      expect(particle.scaleX).toBeCloseTo(0.4 * size, 5);
      expect(particle.scaleY).toBeCloseTo(0.4 * size, 5);
      expect(particle.rotation).toBeCloseTo(Math.atan2(vy, vx), 5);
    }
  });
});

describe("rotate: flight", () => {
  // Bug: the rotation stays the spin sum (0), or follows the velocity of the step before, so a particle bent by gravity
  // points where it came from.
  it("turns each particle along its velocity after a step, gravity bending it", () => {
    const { instance, container } = instanceOf({
      textures: ["a"],
      burst: 8,
      lifeMs: [5000, 5000],
      speed: [100, 300],
      gravity: 800,
      drag: 0.2,
      rotate: "flight"
    });

    emitParticles(instance, 8, ORIGIN);
    stepInstance(instance, 100, ORIGIN, false);

    const early = container.particleChildren.map(particle => particle.rotation);

    run(instance, 10, 100, false);

    for (const [index, particle] of container.particleChildren.entries()) {
      const vx = instance.born.vx[index] ?? 0;
      const vy = instance.born.vy[index] ?? 0;

      expect(particle.rotation).toBeCloseTo(Math.atan2(vy, vx), 4);
    }
    // Gravity pulled the flight down the screen: the angles moved on.
    expect(
      container.particleChildren.some(
        (particle, index) => Math.abs(particle.rotation - (early[index] ?? 0)) > 0.1
      )
    ).toBe(true);
  });

  // Bug: a particle with no speed gets atan2(0, -0) = ±π, or NaN, and turns half way round at birth or when it rests.
  it("keeps a particle at rest at 0, never ±π or NaN", () => {
    const { instance, container } = instanceOf({
      textures: ["a"],
      burst: 40,
      lifeMs: [5000, 5000],
      speed: [0, 0],
      rotate: "flight"
    });

    fillInstance(instance, true);

    for (const particle of container.particleChildren) expect(particle.rotation).toBe(0);

    run(instance, 5, 50, false);

    expect(container.particleChildren).toHaveLength(40);

    for (const particle of container.particleChildren) expect(particle.rotation).toBe(0);
  });

  // Bug: the "at rest" test is missing at the advance, so a particle whose drag stopped it turns to atan2(0, 0) = 0 or
  // to ±π instead of keeping its last angle.
  it("keeps its last angle once drag has stopped it", () => {
    const { instance, container } = instanceOf({
      textures: ["a"],
      burst: 1,
      lifeMs: [60_000, 60_000],
      speed: [100, 100],
      angle: [90, 90],
      drag: 1,
      rotate: "flight"
    });

    emitParticles(instance, 1, ORIGIN);
    // drag 1 keeps (1 − 1) ^ s = 0: the velocity is gone after the first step.
    stepInstance(instance, 100, ORIGIN, false);
    stepInstance(instance, 100, ORIGIN, false);

    expect(container.particleChildren[0]?.rotation).toBeCloseTo(Math.PI / 2, 5);
  });

  // Bug: "spin" is the default, and the flight code runs for every emitter, so a spin turns nothing.
  it("leaves rotate: spin to the spin", () => {
    const { instance, container } = instanceOf({
      textures: ["a"],
      burst: 1,
      lifeMs: [5000, 5000],
      speed: [100, 100],
      angle: [90, 90],
      spin: [2, 2]
    });

    emitParticles(instance, 1, ORIGIN);
    stepInstance(instance, 100, ORIGIN, false);

    expect(container.particleChildren[0]?.rotation).toBeCloseTo(0.2, 5);
  });
});

describe("standsStill", () => {
  it("holds a stream under reduced motion and lets it run without", () => {
    const { instance } = instanceOf({ textures: ["a"], rate: 12 });

    expect(standsStill(instance, true)).toBe(true);
    expect(standsStill(instance, false)).toBe(false);
  });

  it("never holds a burst: bursts are skipped where they are played", () => {
    const { instance } = instanceOf({ textures: ["a"], burst: 20 });

    expect(standsStill(instance, true)).toBe(false);
  });
});
