import { describe, expect, it } from "vitest";
import { component, system } from "../../ecs/define";
import { DRAWS_SYSTEM, FILTERS_SYSTEM, POSES_SYSTEM, SAMPLES_SYSTEM } from "../../ecs/systems";
import type { Owner, WorldPhase } from "../../ecs/types";
import { createMockWorld } from "./mock-world";

const Marker = component("Marker", { at: 0 });
const test: Owner = { kind: "plugin", name: "test" };

/**
 * Builds a system that records its name in `order` when it runs.
 *
 * @param name - System name.
 * @param phase - Phase it belongs to.
 * @param order - The shared recorder.
 * @returns The system definition.
 */
function recorder(name: string, phase: WorldPhase, order: string[]) {
  return system({
    name,
    phase,
    query: [Marker],
    run: entities => {
      for (const [entity] of entities) if (Number.isSafeInteger(entity)) order.push(name);
    }
  });
}

/**
 * A world whose game system of `sync` adds `Child` once, the tail after it (the sampler and `renderer.sync`, each
 * counting its runs), and `hook` on the add of `Child`, which the flush before the sampler fires.
 *
 * @param hook - What the hook does to the system list.
 * @returns The world and the runs of each tail system.
 */
function tailWorld(hook: (world: ReturnType<typeof createMockWorld>) => void) {
  const world = createMockWorld();
  const Child = component("Child", { of: 0 });
  const runs = { [SAMPLES_SYSTEM]: 0, [DRAWS_SYSTEM]: 0 };
  const host = world.api.ecs.spawn(test, [Marker()]);

  world.api.ecs.onAdded(Child, () => hook(world));
  world.api.ecs.system(
    system({
      name: "game.settle",
      phase: "sync",
      query: [],
      run: () => {
        if (!world.api.ecs.has(host, Child)) world.api.ecs.add(host, Child({ of: 7 }));
      }
    })
  );

  for (const name of [SAMPLES_SYSTEM, DRAWS_SYSTEM] as const) {
    world.api.ecs.system(
      system({
        name,
        phase: "sync",
        query: [],
        run: () => {
          runs[name] += 1;
        }
      })
    );
  }

  return { world, runs };
}

describe("ecs systems", () => {
  it("runs the phases in frame order and each phase in registration order", () => {
    const world = createMockWorld();
    const order: string[] = [];

    world.api.ecs.spawn(test, [Marker()]);
    world.api.ecs.system(recorder("sync-a", "sync", order));
    world.api.ecs.system(recorder("input-b", "input", order));
    world.api.ecs.system(recorder("input-a", "input", order));
    world.api.ecs.system(recorder("animate-a", "animate", order));
    world.api.ecs.system(recorder("layout-a", "layout", order));
    world.start();
    world.frame();

    expect(order).toEqual(["input-b", "input-a", "animate-a", "layout-a", "sync-a"]);
  });

  // Bug (0.15.250, «Behind the Pact» hud-room): a game system of `sync` (the panorama's settle of a paused room) added
  // `Parent` to the point's views. The add was queued and applied after `renderer.sync`, and `signals` cleared the
  // change at once: the renderer never saw it and drew the views in their layer, off screen.
  it("applies what a sync system queued before the tail, so renderer.sync sees it and its change", () => {
    const world = createMockWorld();
    const Child = component("Child", { of: 0 });
    const seen: string[] = [];
    const host = world.api.ecs.spawn(test, [Marker()]);

    world.api.ecs.system(
      system({
        name: "game.settle",
        phase: "sync",
        query: [],
        run: () => {
          if (!world.api.ecs.has(host, Child)) world.api.ecs.add(host, Child({ of: 7 }));
        }
      })
    );
    world.api.ecs.system(
      system({
        name: DRAWS_SYSTEM,
        phase: "sync",
        query: [],
        run: () => {
          for (const entity of world.api.ecs.changed(Child)) {
            seen.push(`${entity === host} ${world.api.ecs.get(entity, Child)?.of}`);
          }
        }
      })
    );
    world.start();
    world.frame();
    world.frame();

    expect(seen).toEqual(["true 7"]);
  });

  // The flush before the tail ran inside the phase: an `onAdded` hook that added and read back its own component got
  // `undefined` there, and the value at the end of the phase.
  it("lets a hook fired by the flush before the tail read back its own write, as at the end of the phase", () => {
    const world = createMockWorld();
    const Child = component("Child", { of: 0 });
    const Echo = component("Echo", { of: 0 });
    const read: Array<number | undefined> = [];
    const host = world.api.ecs.spawn(test, [Marker()]);

    world.api.ecs.onAdded(Child, entity => {
      world.api.ecs.add(entity, Echo({ of: 3 }));
      read.push(world.api.ecs.get(entity, Echo)?.of);
    });
    world.api.ecs.system(
      system({
        name: "game.settle",
        phase: "sync",
        query: [],
        run: () => {
          if (!world.api.ecs.has(host, Child)) world.api.ecs.add(host, Child({ of: 7 }));
        }
      })
    );
    world.api.ecs.system(system({ name: DRAWS_SYSTEM, phase: "sync", query: [], run: () => {} }));
    world.start();
    world.frame();

    expect(read).toEqual([3]);
  });

  // A hook of the flush that registered a system of `sync` put it before the tail: the sampler moved on a slot under
  // the walk and ran twice in that frame.
  it("runs each tail system once when a hook of the flush before the tail registers a sync system", () => {
    const { world, runs } = tailWorld(hooked => {
      hooked.api.ecs.system(system({ name: "late.sync", phase: "sync", query: [], run: () => {} }));
    });

    world.start();
    world.frame();

    expect(runs).toEqual({ [SAMPLES_SYSTEM]: 1, [DRAWS_SYSTEM]: 1 });
  });

  // A hook of the flush that removed a system before the tail moved the tail back a slot under the walk: the system
  // after the sampler, `renderer.sync`, was skipped in that frame.
  it("skips no tail system when a hook of the flush before the tail removes a system before it", () => {
    let offSettle: (() => void) | undefined;
    const { world, runs } = tailWorld(() => offSettle?.());

    offSettle = world.api.ecs.system(
      system({ name: "game.early", phase: "sync", query: [], run: () => {} })
    );
    world.start();
    world.frame();

    expect(runs).toEqual({ [SAMPLES_SYSTEM]: 1, [DRAWS_SYSTEM]: 1 });
  });

  // Bug (F48): a sync system registered after the renderer started ran after `renderer.sync`, so what it wrote (the
  // start pose of a ui enter hook) was drawn a frame late.
  it("keeps renderer.sync the last system of phase sync", () => {
    const world = createMockWorld();
    const order: string[] = [];

    world.api.ecs.spawn(test, [Marker()]);
    world.api.ecs.system(recorder("game.sync", "sync", order));
    world.api.ecs.system(recorder(DRAWS_SYSTEM, "sync", order));
    world.api.ecs.system(recorder("ui.enter", "sync", order));
    world.api.ecs.system(recorder("layout-a", "layout", order));
    world.start();
    world.frame();

    expect(order).toEqual(["layout-a", "game.sync", "ui.enter", DRAWS_SYSTEM]);
  });

  // Bug (F241): the sampler of the tracks born since the step ran before a sync system registered after it (the
  // enter hooks of ui), or after renderer.sync, so a view's enter start was drawn a frame late.
  it("keeps the sampler right before renderer.sync, whatever order they come in", () => {
    const world = createMockWorld();
    const order: string[] = [];

    world.api.ecs.spawn(test, [Marker()]);
    world.api.ecs.system(recorder("game.sync", "sync", order));
    world.api.ecs.system(recorder(SAMPLES_SYSTEM, "sync", order));
    world.api.ecs.system(recorder(DRAWS_SYSTEM, "sync", order));
    world.api.ecs.system(recorder("ui.enter", "sync", order));
    world.start();
    world.frame();

    expect(order).toEqual(["game.sync", "ui.enter", SAMPLES_SYSTEM, DRAWS_SYSTEM]);
  });

  // Bug (F241, 0.15.170): the filters ran before the sampler, so a first sample of an `Alpha` walk reached Pixi a frame
  // late and the window was drawn whole in its first frame.
  it("keeps the filters between the sampler and renderer.sync, whatever order the three come in", () => {
    const world = createMockWorld();
    const order: string[] = [];

    world.api.ecs.spawn(test, [Marker()]);
    world.api.ecs.system(recorder(FILTERS_SYSTEM, "sync", order));
    world.api.ecs.system(recorder(DRAWS_SYSTEM, "sync", order));
    world.api.ecs.system(recorder("ui.enter", "sync", order));
    world.api.ecs.system(recorder(SAMPLES_SYSTEM, "sync", order));
    world.api.ecs.system(recorder("game.sync", "sync", order));
    world.start();
    world.frame();

    expect(order).toEqual(["ui.enter", "game.sync", SAMPLES_SYSTEM, FILTERS_SYSTEM, DRAWS_SYSTEM]);
  });

  // Bug (F241, 0.15.174): the first sample of an enter a `layout` pose started was written only in the tail, so a game
  // system of `sync` registered before anim (A Memory Missing's alpha gate) read the rest pose and switched the
  // window's `Alpha` filter off in its first frame.
  it("runs the pose sampler first in phase sync, before the game's systems registered earlier", () => {
    const world = createMockWorld();
    const order: string[] = [];

    world.api.ecs.spawn(test, [Marker()]);
    world.api.ecs.system(recorder("game.gate", "sync", order));
    world.api.ecs.system(recorder(DRAWS_SYSTEM, "sync", order));
    world.api.ecs.system(recorder(POSES_SYSTEM, "sync", order));
    world.api.ecs.system(recorder(SAMPLES_SYSTEM, "sync", order));
    world.api.ecs.system(recorder("ui.enter", "sync", order));
    world.start();
    world.frame();

    expect(order).toEqual([POSES_SYSTEM, "game.gate", "ui.enter", SAMPLES_SYSTEM, DRAWS_SYSTEM]);
  });

  it("refuses a duplicate system name and returns a remover", () => {
    const world = createMockWorld();
    const order: string[] = [];
    const off = world.api.ecs.system(recorder("only", "input", order));

    expect(() => world.api.ecs.system(recorder("only", "sync", order))).toThrow("[game]");

    world.api.ecs.spawn(test, [Marker()]);
    world.start();
    off();
    off();
    world.frame();

    expect(order).toEqual([]);
  });

  it("runs a system registered during a frame from the next frame on", () => {
    const world = createMockWorld();
    const order: string[] = [];

    world.api.ecs.spawn(test, [Marker()]);
    world.api.ecs.system(
      system({
        name: "registrar",
        phase: "input",
        query: [Marker],
        run: (entities, ctx) => {
          for (const [entity] of entities) {
            if (!Number.isSafeInteger(entity) || order.includes("late")) return;
            ctx.world.system(recorder("late", "sync", order));
            order.push("registrar");
          }
        }
      })
    );
    world.start();
    world.frame();

    expect(order).toEqual(["registrar"]);

    world.frame();

    expect(order).toEqual(["registrar", "late"]);
  });

  it("logs a throwing system with its name and keeps the frame going", () => {
    const world = createMockWorld();
    const order: string[] = [];

    world.api.ecs.spawn(test, [Marker()]);
    world.api.ecs.system(
      system({
        name: "bad",
        phase: "input",
        query: [Marker],
        run: () => {
          throw new Error("boom");
        }
      })
    );
    world.api.ecs.system(recorder("good", "input", order));
    world.start();
    world.frame();

    expect(order).toEqual(["good"]);
    expect(world.log.error).toHaveBeenCalledWith(
      "world:system-failed",
      { system: "bad", phase: "input" },
      expect.any(Error)
    );
  });

  it("skips input, animate and layout in paused and fast, and still runs sync", () => {
    const world = createMockWorld();
    const order: string[] = [];

    world.api.ecs.spawn(test, [Marker()]);
    world.api.ecs.system(recorder("input-a", "input", order));
    world.api.ecs.system(recorder("animate-a", "animate", order));
    world.api.ecs.system(recorder("layout-a", "layout", order));
    world.api.ecs.system(recorder("sync-a", "sync", order));
    world.start();

    world.api.ecs.setMode("paused");
    world.frame();
    expect(order).toEqual(["sync-a"]);

    world.api.ecs.setMode("fast");
    world.frame();
    expect(order).toEqual(["sync-a", "sync-a"]);

    world.api.ecs.setMode("live");
    world.frame();
    expect(order).toEqual(["sync-a", "sync-a", "input-a", "animate-a", "layout-a", "sync-a"]);
  });

  it("reports the flow mode as the effective mode", () => {
    const world = createMockWorld();

    expect(world.api.ecs.mode()).toBe("live");

    world.flow.mode = "fast";
    expect(world.api.ecs.mode()).toBe("fast");

    world.flow.mode = "live";
    world.api.ecs.setMode("paused");
    expect(world.api.ecs.mode()).toBe("paused");
  });

  it("hands a system the world, the resources, the snapshot and the frame time", () => {
    const world = createMockWorld();
    const seen: Array<{ delta: number; coins: unknown }> = [];

    world.model.player = { coins: 4 };
    world.api.ecs.spawn(test, [Marker()]);
    world.api.ecs.system(
      system({
        name: "reader",
        phase: "input",
        query: [Marker],
        run: (entities, ctx) => {
          for (const [entity] of entities) {
            if (!Number.isSafeInteger(entity)) return;
            seen.push({
              delta: ctx.time.delta,
              coins: (ctx.snapshot.player as { coins: number }).coins
            });
          }
        }
      })
    );
    world.start();
    world.frame(20);

    expect(seen).toEqual([{ delta: 20, coins: 4 }]);
  });
});
