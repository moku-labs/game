import { describe, expect, it } from "vitest";
import { createApp, defineGame, exit, Transform, type } from "../../../../index";
import { rendererPlugin } from "../../../renderer";
import { worldPlugin } from "../../../world";
import { component } from "../../../world/ecs/define";
import { projection } from "../../../world/projection/define";
import { animPlugin } from "../../index";
import { defineMotion, printOf } from "../../motion";

// ---------------------------------------------------------------------------
// A `defineMotion` loop with `every` (F294) on a real projection: the real time, lifecycle, model,
// clock, flow, world and anim plugins. The view breathes 1000 ms of every 3500 ms of game time.
// ---------------------------------------------------------------------------

type Item = { id: string };
type Player = { items: Item[] };
type Session = { moves: number };

const { defineNode, defineFlow, defineFeature } = defineGame<{
  player: Player;
  session: Session;
  assets: string;
  strings: Record<string, unknown>;
}>();

const Label = component("Label", { id: "" });

const home = defineNode({ outcomes: { quit: type(), leave: type() }, rest: true });
/** Leaving home adds a second badge to the model: the state a restore of the bookmark of home has to undo. */
const grow = defineNode({
  outcomes: { done: type() },
  run: ({ player, out }) => {
    player.items = [{ id: "a" }, { id: "b" }];

    return out.done();
  }
});
const away = defineNode({ outcomes: { back: type() }, rest: true });

const main = defineFlow("main", {
  nodes: { home, grow, away },
  start: "home",
  outcomes: { over: type() },
  edges: {
    home: { quit: exit("over"), leave: "grow" },
    grow: { done: "away" },
    away: { back: "home" }
  }
});

/** The breath of the badge: 0.1 rad to one side and back, as offsets. */
const KEYS = {
  breathe: [
    { at: 0, Transform: { rotation: 0 } },
    { at: 0.5, ease: "linear", Transform: { rotation: 0.1 } },
    { at: 1, ease: "linear", Transform: { rotation: 0 } }
  ]
} as const;

/** The badge: it breathes 1000 ms of every 3500 ms. */
const badge = defineMotion({
  id: "board.badge",
  keyframes: KEYS,
  loop: { track: "breathe", ms: 1000, every: 3500 },
  on: {}
});

/** Yields the microtask queue to the flow loop, the way a test waits without a timer. */
const tick = async (times = 40): Promise<void> => {
  for (let index = 0; index < times; index += 1) await Promise.resolve();
};

/**
 * Starts an app with one badge projection and mounts it with one badge at game time 16.
 *
 * @returns The started app.
 */
async function startBadge() {
  const badges = projection({
    name: "board.badges",
    layer: "badges",
    from: (player: Player) => player.items,
    key: (item: Item) => item.id,
    view: (item: Item) => [
      Label({ id: item.id }),
      Transform({ x: 0, y: 0, rotation: 0, scale: 1 })
    ],
    motion: badge
  });
  const board = defineFeature("board", { flows: [main], projections: [badges] });
  const app = createApp({
    plugins: [worldPlugin, rendererPlugin, animPlugin, board],
    pluginConfigs: {
      flow: { mainFlow: main },
      model: { initialPlayer: { items: [{ id: "a" }] }, initialSession: { moves: 0 }, seed: 1 }
    }
  });

  await app.start();
  app.flow.run().catch(() => undefined);
  await tick();

  app.world.projection.setLayers([{ name: "badges", sort: "none" }]);
  app.world.projection.mount(["board.badges"], { kind: "plugin", name: "test" });
  app.time.step(16);

  return app;
}

type BadgeApp = Awaited<ReturnType<typeof startBadge>>;

/**
 * The entity of the badge.
 *
 * @param app - The started app.
 * @returns Its entity.
 */
function badgeOf(app: BadgeApp): number {
  return app.world.projection.entityOf("board.badges", "a") ?? 0;
}

/**
 * Reads the rotation of the badge.
 *
 * @param app - The started app.
 * @returns Its rotation.
 */
function rotationOf(app: BadgeApp): number | undefined {
  return app.world.ecs.get(badgeOf(app), Transform)?.rotation;
}

describe("anim — a defineMotion loop with every on a projection", () => {
  // Bug: the projection drops every when it copies the options: the badge breathes back to back.
  it("breathes 1000 ms of every 3500 ms on the shared grid", async () => {
    const app = await startBadge();

    // Mounted at 16: the loop is filed and labelled, and rests until 3500.
    expect(app.world.projection.motionIdsOf(badgeOf(app))).toEqual(["board.badge.loop"]);
    expect(app.anim.active()).toBe(0);

    app.time.step(3484);

    expect(app.anim.active()).toBe(1);

    app.time.step(250);

    expect(rotationOf(app)).toBeCloseTo(0.05, 9);

    app.time.step(750);

    expect(app.anim.active()).toBe(0);
    expect(rotationOf(app)).toBe(0);

    app.time.step(2500);

    expect(app.anim.active()).toBe(1);

    await app.stop();
  });

  // Bug: the grid moves while game time stands: a scaled-out clock still starts runs.
  it("starts no run while game time stands, and one run on its grid point after", async () => {
    const app = await startBadge();

    app.time.setScale(0);
    for (let frame = 0; frame < 313; frame += 1) app.time.step(16);

    expect(app.time.snapshot().elapsed).toBe(16);
    expect(app.anim.active()).toBe(0);

    app.time.setScale(1);
    app.time.step(3000);

    expect(app.anim.active()).toBe(0);

    app.time.step(484);

    expect(app.anim.active()).toBe(1);

    app.time.step(1100);

    // 4600: one run, no catch-up run after the scaled time.
    expect(app.anim.active()).toBe(0);

    await app.stop();
  });

  // Bug: a paused world still runs a wave at a due grid point, or catches the run it missed up when it is live again.
  it("starts no run while the world is paused past a grid point, and no catch-up run after", async () => {
    const app = await startBadge();
    const rotations: Array<number | undefined> = [];

    app.world.ecs.setMode("paused");

    // Frames go on while the world is paused: game time passes 3500 and the whole run of 3500 to 4500.
    for (let frame = 0; frame < 20; frame += 1) {
      app.time.step(250);
      rotations.push(rotationOf(app));
    }

    expect(app.time.snapshot().elapsed).toBe(5016);
    expect(rotations.every(rotation => rotation === 0)).toBe(true);
    expect(app.anim.active()).toBe(0);

    app.world.ecs.setMode("live");

    // From 5032 to 8532 in steps of 500: exactly one run starts, on the grid point 7000 and in its own slot.
    const active: number[] = [];

    app.time.step(16);
    active.push(app.anim.active());

    for (let frame = 0; frame < 7; frame += 1) {
      app.time.step(500);
      active.push(app.anim.active());
    }

    // Elapsed after each frame: 5032 5532 6032 6532 7032 7532 8032 8532.
    expect(active).toEqual([0, 0, 0, 0, 1, 1, 0, 0]);

    await app.stop();
  });

  // Bug: a flushed view never gets its loop back, or gets it off the grid.
  it("gets its loop back on the next live frame after a flush and its first run on the next grid point", async () => {
    const app = await startBadge();

    app.time.step(3584);

    expect(app.anim.active()).toBe(1);

    // Fast mode flushes every projection: the loop dies and the badge stands at rest.
    app.world.ecs.setMode("fast");

    expect(app.world.projection.motionIdsOf(badgeOf(app))).toEqual([]);
    expect(rotationOf(app)).toBe(0);

    app.world.ecs.setMode("live");
    app.time.step(16);

    expect(app.world.projection.motionIdsOf(badgeOf(app))).toEqual(["board.badge.loop"]);
    expect(app.anim.active()).toBe(0);

    app.time.step(3400);

    expect(app.time.snapshot().elapsed).toBe(7016);
    expect(app.anim.active()).toBe(1);

    await app.stop();
  });

  // Bug: a restore ends the loop of the view and nothing starts it again, or it starts off the grid.
  it("gets its loop back on the next live frame after a restore and its first run on the next grid point", async () => {
    const app = await startBadge();
    const bookmark = app.flow.bookmark();

    app.time.step(3568);

    expect(app.time.snapshot().elapsed).toBe(3584);
    expect(app.anim.active()).toBe(1);

    // The player leaves the node and the restore brings it back.
    expect(app.flow.gate.answer({ intent: "leave" })).toBe(true);
    await tick();
    expect(app.flow.state().path).toBe("away");

    await app.flow.restore(bookmark);
    app.time.step(16);

    // The flush of the restore ended the loop and the live frame owes it again: it is born at 3600, between two grid
    // points, and rests, though 3600 stands inside the run of 3500. The old run does not go on.
    expect(
      app.world.projection.motionIdsOf(app.world.projection.entityOf("board.badges", "b") ?? 0)
    ).toEqual([]);
    expect(app.world.projection.motionIdsOf(badgeOf(app))).toEqual(["board.badge.loop"]);
    expect(app.anim.active()).toBe(0);
    expect(rotationOf(app)).toBe(0);

    app.time.step(3400);

    expect(app.time.snapshot().elapsed).toBe(7000);
    expect(app.anim.active()).toBe(1);

    await app.stop();
  });
});

describe("anim — the print of a loop with every", () => {
  // Bug: ui keeps the loop of an element whose every changed, or swaps one whose data is equal.
  it("differs between every 3500 and 4000 and is equal for equal data", () => {
    const at3500 = defineMotion({
      keyframes: KEYS,
      loop: { track: "breathe", ms: 1000, every: 3500 },
      on: {}
    });
    const again = defineMotion({
      keyframes: KEYS,
      loop: { track: "breathe", ms: 1000, every: 3500 },
      on: {}
    });
    const at4000 = defineMotion({
      keyframes: KEYS,
      loop: { track: "breathe", ms: 1000, every: 4000 },
      on: {}
    });

    expect(printOf(at3500.loop)).toBe(printOf(again.loop));
    expect(printOf(at3500.loop)).not.toBe(printOf(at4000.loop));
  });

  // Bug: every lands in the print of a loop without it, so every such element swaps its loop once.
  it("keeps the print of a loop without every", () => {
    const plain = defineMotion({ keyframes: KEYS, loop: { track: "breathe", ms: 1000 }, on: {} });

    expect(printOf(plain.loop)).toBe(
      '{"keys":[{"Transform":{"rotation":0},"at":0},{"Transform":{"rotation":0.1},"at":0.5,"ease":"linear"},{"Transform":{"rotation":0},"at":1,"ease":"linear"}],"ms":1000,"reduced":"cut"}'
    );
  });
});
