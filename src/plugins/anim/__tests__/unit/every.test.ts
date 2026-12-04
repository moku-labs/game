import { describe, expect, it, vi } from "vitest";
import { type } from "../../../flow/runner/define";
import { Transform } from "../../../renderer/components";
import type { Entity, TrackOptions, TweenDriver } from "../../../world/types";
import { defineMotion } from "../../motion";
import { defineAnimation, tween } from "../../timeline/steps";
import { createDriver } from "../../tween/driver";
import type { Target } from "../../types";
import type { MockAnim } from "./mock-anim";
import { createMockAnim, spawnTestEntity } from "./mock-anim";

// ---------------------------------------------------------------------------
// Unit test: `every` on an endless repeat (F294). A track runs `ms` of every `every` ms of game
// time, on one grid shared by every track, and rests between its runs: it writes nothing and
// `active()` does not count it. Over the real track table, the real cursor and the frame step the
// mock world runs (`stepAnim` reads the frame's `Time`).
// ---------------------------------------------------------------------------

/** A breath of x: up to 10 in the first half, back to 0 in the second, as offsets. */
const BREATHE = [
  { at: 0.5, ease: "linear", to: { x: 10 } },
  { at: 1, ease: "linear", to: { x: 0 } }
] as const;

/** A walk whose first key is an offset of 5: what reduced motion stands on. */
const FROM_FIVE = [
  { at: 0, to: { x: 5 } },
  { at: 0.5, ease: "linear", to: { x: 10 } },
  { at: 1, ease: "linear", to: { x: 5 } }
] as const;

const slots = { it: type<Target>() };

/**
 * Nothing is muted.
 *
 * @returns An empty field set.
 */
function open(): ReadonlySet<string> {
  return new Set();
}

/**
 * A started mock world with one entity at x 0, and the real driver over it.
 *
 * @param options - Config overrides of the anim plugin.
 * @param options.reducedMotion - Start value of reduced motion.
 * @returns The mock, the driver and the entity.
 */
function setup(options: { reducedMotion?: boolean } = {}): {
  mock: MockAnim;
  driver: TweenDriver;
  entity: Entity;
} {
  const mock = createMockAnim(options);

  mock.start();

  return {
    mock,
    driver: createDriver(mock.actx),
    entity: spawnTestEntity(mock, [Transform({ x: 0 })])
  };
}

/**
 * Starts the breath of one entity: 1000 ms of every 3500, unless the options say otherwise.
 *
 * @param driver - The real driver.
 * @param entity - The entity that breathes.
 * @param options - Options over the default breath.
 * @returns The handle.
 */
function breathe(driver: TweenDriver, entity: Entity, options: Partial<TrackOptions> = {}) {
  return driver.track(
    entity,
    Transform,
    { x: 0 },
    {
      ms: 1000,
      ease: "linear",
      additive: true,
      repeat: "forever",
      every: 3500,
      segments: BREATHE,
      ...options
    },
    open
  );
}

/**
 * Reads x of an entity.
 *
 * @param mock - The mock anim world.
 * @param entity - The entity.
 * @returns Its x.
 */
function xOf(mock: MockAnim, entity: Entity): number | undefined {
  return mock.world.ecs.get(entity, Transform)?.x;
}

/** What `writesOf` reads of a spy: the arguments of its calls. */
type SetSpy = { mock: { calls: unknown[][] } };

/**
 * Counts the writes of `ecs.set` on one entity since the spy started.
 *
 * @param set - The spy on `world.ecs.set`.
 * @param entity - The entity.
 * @returns How many calls wrote it.
 */
function writesOf(set: SetSpy, entity: Entity): number {
  return set.mock.calls.filter(call => call[0] === entity).length;
}

describe("anim/tween every — runs and rests", () => {
  // Bug: a resting track still counted, or one that never rests.
  it("runs 1000 ms of every 3500 and is not counted while it rests", () => {
    const { mock, driver, entity } = setup();

    breathe(driver, entity);
    mock.frame(500);

    expect(mock.api.active()).toBe(1);
    expect(xOf(mock, entity)).toBe(10);

    mock.frame(1000);

    // The run ended: the walk's end is written once, then the track rests.
    expect(mock.api.active()).toBe(0);
    expect(xOf(mock, entity)).toBe(0);

    mock.frame(2100);

    expect(mock.api.active()).toBe(1);
    expect(xOf(mock, entity)).toBeCloseTo(2, 9);
  });

  // Bug: a resting track writes its pose every frame (a change mark, a drawn frame).
  it("writes nothing while it rests and writes while it runs", () => {
    const { mock, driver, entity } = setup();

    breathe(driver, entity);
    mock.frame(1500);

    const set = vi.spyOn(mock.world.ecs, "set");

    for (let frame = 0; frame < 120; frame += 1) mock.frame(16);

    expect(mock.time.elapsed).toBe(3420);
    expect(writesOf(set, entity)).toBe(0);

    for (let frame = 0; frame < 10; frame += 1) mock.frame(16);

    expect(writesOf(set, entity)).toBeGreaterThan(0);
  });

  // Bug: drift that accumulates from the delta: the second run comes a frame late.
  it("starts the second run on the 210th frame of 1000/60 ms", () => {
    const { mock, driver, entity } = setup();

    breathe(driver, entity);

    for (let frame = 0; frame < 209; frame += 1) mock.frame(1000 / 60);

    expect(mock.api.active()).toBe(0);

    mock.frame(1000 / 60);

    expect(mock.api.active()).toBe(1);
  });

  // Bug: a run timed from the frame it starts in instead of its grid point: the error grows run by run.
  it("times every run from its grid point, not from the frame it starts in", () => {
    const { mock, driver, entity } = setup();

    breathe(driver, entity);

    // Frames of 17 ms: the first frame past 3500 is 3502, the first past 7000 is 7004.
    for (let frame = 0; frame < 206; frame += 1) mock.frame(17);

    expect(xOf(mock, entity)).toBeCloseTo(0.04, 9);

    for (let frame = 206; frame < 411; frame += 1) mock.frame(17);

    expect(mock.api.active()).toBe(0);

    mock.frame(17);

    expect(mock.time.elapsed).toBe(7004);
    expect(xOf(mock, entity)).toBeCloseTo(0.08, 9);
  });

  // Bug: a stale grid clock: a track started after the step reads the elapsed time of an older frame.
  it("reads the elapsed time of the running frame for a track started in phase layout", () => {
    const { mock, driver, entity } = setup();

    mock.actx.deps.time.onFrame("layout", time => {
      if (time.elapsed === 1000) breathe(driver, entity, { ms: 500, every: 1000 });
    });
    mock.frame(500);
    mock.frame(500);

    // Born exactly on the grid point 1000: it runs at once.
    expect(mock.api.active()).toBe(1);
  });
});

describe("anim/tween every — the shared grid", () => {
  // Bug: a per-track phase: a track born between grid points runs at once.
  it("starts the runs of tracks born at 0 and at 1700 together at 3500", () => {
    const { mock, driver, entity } = setup();
    const other = spawnTestEntity(mock, [Transform({ x: 0 })]);

    breathe(driver, entity);
    mock.frame(1700);
    breathe(driver, other);

    expect(mock.api.active()).toBe(0);

    mock.frame(1700);

    expect(mock.api.active()).toBe(0);

    mock.frame(200);

    expect(mock.api.active()).toBe(2);
    expect(xOf(mock, entity)).toBeCloseTo(2, 9);
    expect(xOf(mock, other)).toBeCloseTo(2, 9);
  });

  // Bug: delayMs taken as a plain delay of the first run only, or ignored.
  it("shifts the grid by delayMs: runs at 200 and at 3700", () => {
    const { mock, driver, entity } = setup();

    breathe(driver, entity, { delayMs: 200 });
    mock.frame(100);

    expect(mock.api.active()).toBe(0);

    mock.frame(100);

    expect(mock.api.active()).toBe(1);

    mock.frame(500);

    expect(xOf(mock, entity)).toBe(10);

    mock.frame(500);
    mock.frame(2400);

    expect(mock.api.active()).toBe(0);

    mock.frame(100);

    expect(mock.api.active()).toBe(1);
  });

  // Bug: a negative delayMs taken as a plain number: the first run comes at -200 or never, not at 3300.
  it("takes a negative delayMs modulo every: runs at 3300 and at 6800", () => {
    const { mock, driver, entity } = setup();

    breathe(driver, entity, { delayMs: -200 });
    mock.frame(3200);

    expect(mock.api.active()).toBe(0);

    mock.frame(100);

    expect(mock.api.active()).toBe(1);

    mock.frame(500);

    expect(xOf(mock, entity)).toBe(10);

    mock.frame(500);
    mock.frame(2400);

    expect(mock.time.elapsed).toBe(6700);
    expect(mock.api.active()).toBe(0);

    mock.frame(100);

    expect(mock.api.active()).toBe(1);
  });

  // Bug: a delayMs above every taken as a wait: the first run comes at 3700, not at 200.
  it("takes a delayMs above every modulo every: 3700 of every 3500 runs at 200", () => {
    const { mock, driver, entity } = setup();

    breathe(driver, entity, { delayMs: 3700 });
    mock.frame(100);

    expect(mock.api.active()).toBe(0);

    mock.frame(100);

    expect(mock.api.active()).toBe(1);

    mock.frame(500);

    expect(xOf(mock, entity)).toBe(10);

    mock.frame(2900);

    // 3600: the first run ended at 1200 and the second starts at 3700.
    expect(mock.time.elapsed).toBe(3600);
    expect(mock.api.active()).toBe(0);

    mock.frame(100);

    expect(mock.api.active()).toBe(1);
  });
});

describe("anim/tween every — every equal to ms", () => {
  // Bug: a rest of one frame between back-to-back runs: the track drops out of active() or writes a gap.
  it("runs back to back: it never rests, and each run starts on its grid point", () => {
    const { mock, driver, entity } = setup();

    breathe(driver, entity, { every: 1000 });
    mock.frame(500);

    expect(xOf(mock, entity)).toBe(10);

    for (let frame = 0; frame < 6; frame += 1) {
      mock.frame(500);

      expect(mock.api.active()).toBe(1);
    }

    // 3500: the run of 3000 is 500 ms in.
    expect(mock.time.elapsed).toBe(3500);
    expect(xOf(mock, entity)).toBe(10);

    mock.frame(500);

    // 4000: a new run starts on its grid point, at 0.
    expect(xOf(mock, entity)).toBe(0);
    expect(mock.api.active()).toBe(1);
  });
});

describe("anim/tween every — long frames", () => {
  // Bug: a burst of runs: a long frame plays every run it jumped over.
  it("plays only the run a long frame lands in", () => {
    const { mock, driver, entity } = setup();

    breathe(driver, entity);
    mock.frame(1500);

    const set = vi.spyOn(mock.world.ecs, "set");

    mock.frame(5700);

    // 7200: 200 ms into the run of 7000, one write.
    expect(mock.api.active()).toBe(1);
    expect(xOf(mock, entity)).toBeCloseTo(4, 9);
    expect(writesOf(set, entity)).toBe(1);

    mock.frame(4000);

    // 11200: the run of 7000 ended and the one of 10500 runs, 700 ms in.
    expect(xOf(mock, entity)).toBeCloseTo(6, 9);
  });
});

describe("anim/tween every — hidden views", () => {
  // Bug: a held wave writes, or a held wave never rests and stays counted.
  it("writes nothing through a wave of a view nobody sees and still rests after ms", () => {
    const { mock, driver, entity } = setup();

    breathe(driver, entity);
    mock.frame(1500);
    mock.held.add(entity);

    const set = vi.spyOn(mock.world.ecs, "set");

    mock.frame(2000);
    mock.frame(500);

    expect(mock.api.active()).toBe(1);

    mock.frame(600);

    expect(mock.api.active()).toBe(0);
    expect(writesOf(set, entity)).toBe(0);
  });

  // Bug: a view hidden mid-wave rests on its mid-walk pose until the next wave.
  it("leaves the end of the walk when a run of a hidden view ends", () => {
    const { mock, driver, entity } = setup();

    breathe(driver, entity);
    mock.frame(250);

    expect(xOf(mock, entity)).toBe(5);

    mock.held.add(entity);
    mock.frame(1000);

    expect(mock.api.active()).toBe(0);
    expect(xOf(mock, entity)).toBe(0);
  });
});

describe("anim/tween every — fast world", () => {
  // Bug: a fast world leaves a wave standing mid-walk, ends it, or runs it off the grid when live again.
  it("lands a running wave on its start pose and rests; back live it runs at the next grid point", () => {
    const { mock, driver, entity } = setup();
    const handle = breathe(driver, entity);

    mock.frame(250);
    mock.world.ecs.setMode("fast");
    mock.frame(16);

    expect(xOf(mock, entity)).toBe(0);
    expect(mock.api.active()).toBe(0);
    expect(handle.active()).toBe(true);

    mock.world.ecs.setMode("live");
    mock.frame(16);

    expect(mock.api.active()).toBe(0);

    mock.frame(3218);

    expect(mock.time.elapsed).toBe(3500);
    expect(mock.api.active()).toBe(1);
  });
});

describe("anim/tween every — reduced motion", () => {
  // Bug: a cut wave walks, writes every frame, or counts as running.
  it("stands a cut view track on its first key, writes it once and counts it as resting", () => {
    const { mock, driver, entity } = setup({ reducedMotion: true });
    const set = vi.spyOn(mock.world.ecs, "set");

    breathe(driver, entity, { segments: FROM_FIVE });

    for (let frame = 0; frame < 20; frame += 1) mock.frame(400);

    expect(xOf(mock, entity)).toBe(5);
    expect(mock.api.active()).toBe(0);
    expect(writesOf(set, entity)).toBe(1);
  });

  // Bug: double count: a track already resting is counted again when reduced motion holds it.
  it("counts a resting track once when reduced motion comes on", () => {
    const { mock, driver, entity } = setup();
    const other = spawnTestEntity(mock, [Transform({ x: 0 })]);

    breathe(driver, entity);
    mock.frame(500);
    breathe(driver, other);
    mock.api.setReducedMotion(true);
    mock.frame(16);

    expect(mock.state.resting).toBe(2);
    expect(mock.api.active()).toBe(0);
  });

  // Bug: "keep" cut like the rest.
  it("plays a kept wave as written", () => {
    const { mock, driver, entity } = setup({ reducedMotion: true });

    breathe(driver, entity, { reduced: "keep" });
    mock.frame(500);

    expect(mock.api.active()).toBe(1);
    expect(xOf(mock, entity)).toBe(10);
  });

  // Bug: a wave switched back on starts in the middle of a run that began while it stood.
  it("waits for the next grid point when reduced motion goes off", () => {
    const { mock, driver, entity } = setup({ reducedMotion: true });

    breathe(driver, entity);
    mock.frame(3600);
    mock.api.setReducedMotion(false);
    mock.frame(100);

    expect(mock.api.active()).toBe(0);

    mock.frame(3300);

    expect(mock.api.active()).toBe(1);
  });

  // Bug: a standing wave never checks that its component left: it stays filed, counted and in the maxTracks warning.
  it("ends a standing wave whose component left", () => {
    const { mock, driver, entity } = setup({ reducedMotion: true });
    const handle = breathe(driver, entity, { segments: FROM_FIVE });

    mock.frame(400);
    mock.frame(400);

    expect(handle.active()).toBe(true);
    expect(mock.state.tracks.size).toBe(1);

    mock.world.ecs.remove(entity, Transform);
    mock.frame(400);

    expect(handle.active()).toBe(false);
    expect(mock.state.tracks.size).toBe(0);
    expect(mock.state.resting).toBe(0);
  });

  // Bug: a cut timeline wave writes its first key or holds a track open.
  it("starts no track for a cut timeline step with every", () => {
    const { mock, entity } = setup({ reducedMotion: true });
    const set = vi.spyOn(mock.world.ecs, "set");
    const breath = defineAnimation("test.breath.cut", {
      slots,
      build: ({ it }) =>
        tween(
          it,
          Transform,
          { x: 0 },
          {
            ms: 1000,
            ease: "linear",
            additive: true,
            repeat: "forever",
            every: 3500,
            segments: BREATHE
          }
        )
    });

    mock.api.play(breath, { it: entity });

    for (let frame = 0; frame < 10; frame += 1) mock.frame(500);

    expect(writesOf(set, entity)).toBe(0);
    expect(mock.api.active()).toBe(0);
  });
});

describe("anim/tween every — ends", () => {
  // Bug: a leaked count: active() negative or stuck after a resting track is cancelled.
  it("takes a cancelled resting track out of the count", () => {
    const { mock, driver, entity } = setup();
    const handle = breathe(driver, entity);

    mock.frame(1500);
    handle.cancel();

    expect(mock.state.resting).toBe(0);
    expect(mock.api.active()).toBe(0);

    driver.track(entity, Transform, { x: 50 }, { ms: 100 }, open);

    expect(mock.api.active()).toBe(1);
  });

  // Bug: finish() of a resting track leaves it counted as resting.
  it("finishes a resting track on the end of its walk and out of the count", () => {
    const { mock, driver, entity } = setup();
    const handle = breathe(driver, entity);

    mock.frame(1500);
    handle.finish();

    expect(handle.active()).toBe(false);
    expect(xOf(mock, entity)).toBe(0);
    expect(mock.state.resting).toBe(0);
    expect(mock.api.active()).toBe(0);
  });

  // Bug: a track whose component left while it rested stays filed for ever.
  it("ends a resting track whose component left by its next run", () => {
    const { mock, driver, entity } = setup();
    const handle = breathe(driver, entity);

    mock.frame(1500);
    mock.world.ecs.remove(entity, Transform);
    mock.frame(2000);

    expect(handle.active()).toBe(false);
    expect(mock.state.tracks.size).toBe(0);
    expect(mock.state.resting).toBe(0);
  });
});

describe("anim/tween every — checks", () => {
  // Bug: a bad every starts a track that never rests, or one that overlaps itself.
  it("throws the three start sentences and files nothing", () => {
    const { mock, driver, entity } = setup();

    expect(() => breathe(driver, entity, { repeat: 2 })).toThrow(
      '[game] A tween with every 3500 ms repeats forever.\n  Give it repeat: "forever", or drop every.'
    );
    expect(() => breathe(driver, entity, { every: 0 })).toThrow(
      "[game] A tween has every 0.\n  Give every a number of ms above 0."
    );
    expect(() => breathe(driver, entity, { ms: 620, every: 500 })).toThrow(
      "[game] A tween repeats every 500 ms but one run takes 620 ms.\n  Give every at least ms."
    );
    expect(mock.state.tracks.size).toBe(0);
  });

  // Bug: a non-finite delayMs makes the grid offset NaN and NaN is written to the view every frame.
  it("throws for a delayMs that is not finite and files nothing", () => {
    const { mock, driver, entity } = setup();

    expect(() => breathe(driver, entity, { delayMs: Number.POSITIVE_INFINITY })).toThrow(
      "[game] A tween with every 3500 ms has delayMs Infinity.\n  Give delayMs a finite number of ms."
    );
    expect(() => breathe(driver, entity, { delayMs: Number.NaN })).toThrow(
      "[game] A tween with every 3500 ms has delayMs NaN.\n  Give delayMs a finite number of ms."
    );
    expect(mock.state.tracks.size).toBe(0);
  });

  // Bug: a timeline step with a bad every fails only when it plays.
  it("throws when a tween step is built with a bad every", () => {
    const options = { ms: 620, repeat: "forever", every: 500 } as const;

    expect(() => tween(1, Transform, { x: 0 }, options)).toThrow(
      "[game] A tween of Transform repeats every 500 ms but one run takes 620 ms.\n  Give every at least ms."
    );
    expect(() => tween(1, Transform, { x: 0 }, { ms: 620, every: 3500 })).toThrow(
      '[game] A tween of Transform with every 3500 ms repeats forever.\n  Give it repeat: "forever", or drop every.'
    );
    expect(() =>
      tween(1, Transform, { x: 0 }, { ms: 620, repeat: "forever", every: Number.NaN })
    ).toThrow("[game] A tween of Transform has every NaN.\n  Give every a number of ms above 0.");
    expect(() =>
      tween(
        1,
        Transform,
        { x: 0 },
        { ms: 620, repeat: "forever", every: 3500, delayMs: Number.POSITIVE_INFINITY }
      )
    ).toThrow(
      "[game] A tween of Transform with every 3500 ms has delayMs Infinity.\n  Give delayMs a finite number of ms."
    );
  });

  // Bug: a motion with a bad every fails only on a device, when the view enters.
  it("throws when defineMotion is given a bad loop every", () => {
    const keyframes = {
      breathe: [
        { at: 0, Transform: { scale: 0 } },
        { at: 0.4, Transform: { scale: 0.08 } },
        { at: 1, Transform: { scale: 0 } }
      ]
    };

    expect(() =>
      defineMotion({ keyframes, loop: { track: "breathe", ms: 1000, every: 500 }, on: {} })
    ).toThrow(
      '[game] Motion loop "breathe" repeats every 500 ms but one cycle takes 1000 ms.\n  Give every at least the length of one cycle.'
    );
    expect(() =>
      defineMotion({ keyframes, loop: { track: "breathe", ms: 1000, every: -1 }, on: {} })
    ).toThrow('[game] Motion loop "breathe" has every -1.\n  Give every a number of ms above 0.');
  });
});

describe("anim/tween every — timeline step", () => {
  // Bug: the cursor drops every: the step loops back to back; or finish() leaves it mid-walk.
  it("rests and runs on the grid in a played animation, and finish() lands on the start pose", () => {
    const { mock, entity } = setup();
    const breath = defineAnimation("test.breath", {
      slots,
      build: ({ it }) =>
        tween(
          it,
          Transform,
          { x: 0 },
          {
            ms: 1000,
            ease: "linear",
            additive: true,
            repeat: "forever",
            every: 3500,
            segments: BREATHE
          }
        )
    });
    const handle = mock.api.play(breath, { it: entity });

    mock.frame(500);

    expect(mock.api.active()).toBe(0);

    mock.frame(3000);

    expect(mock.api.active()).toBe(1);

    mock.frame(250);

    expect(xOf(mock, entity)).toBe(5);

    handle.finish();

    expect(xOf(mock, entity)).toBe(0);
    expect(mock.api.active()).toBe(0);
  });
});

describe("anim/tween every — no wake", () => {
  // Bug: a wave wakes the clock: the screen runs at the full rate for every wave.
  it("leaves the wakes unchanged for a resting and a starting wave; a plain track still wakes", () => {
    const { mock, driver, entity } = setup();
    const other = spawnTestEntity(mock, [Transform({ x: 0 })]);
    const before = mock.wakes.count;

    breathe(driver, entity);
    mock.frame(1700);
    breathe(driver, other);
    mock.frame(1800);

    expect(mock.api.active()).toBe(2);
    expect(mock.wakes.count).toBe(before);

    driver.track(entity, Transform, { x: 50 }, { ms: 100 }, open);

    expect(mock.wakes.count).toBe(before + 1);
  });
});
