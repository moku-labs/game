/**
 * @file world plugin — the fixtures of the perf tests and benches. Not a test file. Each fixture is
 * built here over the mock world of the unit tests, outside any measured window, and hands back
 * one call of the code under measure. The phases and the sweep run on modules whose `model` and
 * `flow` answer with one kept object, so the mock's own fresh snapshot and flow state never land
 * in a window.
 */
import type { Api as FlowApi, Hint } from "../../../flow/types";
import type { Api as ModelApi, Snapshot } from "../../../model/types";
import type { Time } from "../../../time/types";
import { createModules, WORLD_COMPONENTS } from "../../api";
import { clearAllChanges, markChanged } from "../../ecs/changes";
import { component, Exiting, mut, Now, system, Tree } from "../../ecs/define";
import { recordFrame } from "../../ecs/history";
import type { AnySystem, Entity, Owner, WorldPhase } from "../../ecs/types";
import { withDeps } from "../../lifecycle";
import { projection } from "../../projection/define";
import { applyEntry, swapFor } from "../../projection/reconcile";
import type {
  AnyProjectionSpec,
  DescriptionNode,
  MotionHandle,
  ProjectionCtx,
  SceneSwitch,
  Track,
  TweenDriver,
  ViewHandle
} from "../../projection/types";
import type { EcsModule, ProjectionModule } from "../../types";
import { BOARD, type Item, LAYERS, MOUNT_OWNER, mountBoard, settleFrames } from "../unit/board";
import { createMockWorld, type MockWorld } from "../unit/mock-world";

/** The first term of the walk fixture: every entity carries it. */
const Cell = component("Cell", { x: 0 });

/** The second term of the walk fixture: the entities that match carry it too. */
const Lit = component("Lit", { glow: 0 });

/** A component of three numeric fields, written by a tween as a pose. */
const Spot = component("Spot", { x: 0, y: 0, scale: 1 });

/** A component with a field a plugin owns, so its muted fields join the owned ones. */
const Glow = component("Glow", { x: 0, y: 0, shown: 0 }, { owned: ["shown"] });

/** Owner of every entity a fixture spawns. */
const OWNER: Owner = { kind: "plugin", name: "perf" };

/** Entities of the walk fixture, as in the old probe `query-allocation.test.ts`. */
const ENTITIES = 300;

/** Systems of the walk fixture. */
const SYSTEMS = 40;

/** Systems of the walk fixture whose second term is `mut()`. */
const MUT_SYSTEMS = 10;

/** The four world phases, in frame order. */
const PHASES: readonly WorldPhase[] = ["input", "animate", "layout", "sync"];

/** The model snapshot every frame of a fixture reads: one kept object. */
const SNAPSHOT: Snapshot = Object.freeze({
  player: {},
  session: {},
  rng: { seed: 1, streams: {} }
});

/** The flow state every frame of a fixture reads: live, one kept object. */
const LIVE = Object.freeze({ mode: "live" });

/** A track handle that has ended. */
const ENDED: MotionHandle = {
  finish: (): void => {},
  cancel: (): void => {},
  active: (): boolean => false
};

/** A track handle that runs for good. */
const RUNNING: MotionHandle = {
  finish: (): void => {},
  cancel: (): void => {},
  active: (): boolean => true
};

/** Where a fixture puts what it reads, so no read is optimised away. */
const sink: { entity: Entity; value: unknown; flag: boolean; ms: number } = {
  entity: 0,
  value: undefined,
  flag: false,
  ms: 0
};

/**
 * The world modules over the mock world's state, with a `model` and a `flow` that allocate
 * nothing per read.
 *
 * @param world - The mock world.
 * @returns The ecs and projection modules, internal halves included.
 */
function stableModules(world: MockWorld): { ecs: EcsModule; projection: ProjectionModule } {
  const deps = withDeps(world.ctx).deps;
  const model = { store: { snapshot: () => SNAPSHOT } } as unknown as ModelApi;
  const flow = { state: () => LIVE } as unknown as FlowApi;

  return createModules({ ...world.ctx, deps: { ...deps, model, flow } });
}

/**
 * The `Time` of a fixture's frames: a phone's fractional delta, the frame moved by the caller.
 *
 * @returns A mutable frame time past the frame the systems registered in.
 */
function frameTime(): Time {
  return { delta: 16.6, elapsed: 0, scale: 1, frame: 1, idle: false };
}

/**
 * A system of the walk fixture: it reads the entity of every row, as the old probe did.
 *
 * @param index - Its place in the list.
 * @returns The system; the first `MUT_SYSTEMS` mark `Lit`.
 */
function walker(index: number): AnySystem {
  const name = `perf.walk${index}`;

  if (index < MUT_SYSTEMS) {
    return system({
      name,
      phase: "animate",
      query: [Cell, mut(Lit)],
      run: rows => {
        for (const row of rows) sink.entity = row[0];
      }
    });
  }

  return system({
    name,
    phase: "animate",
    query: [Cell, Lit],
    run: rows => {
      for (const row of rows) sink.entity = row[0];
    }
  });
}

/**
 * The twin of the old probe: 300 entities carry `Cell`, `matching` of them `Lit` too, and 40
 * systems of phase `animate` query `[Cell, Lit]`, ten of them with `mut(Lit)`.
 *
 * With `aside`, the systems are a feature's and every other entity belongs to a scene built aside,
 * which their rows pass over (F155).
 *
 * @param matching - How many entities carry both terms.
 * @param aside - True for feature systems during a build aside.
 * @returns One frame: phase `animate`, then the clear of phase `signals`.
 */
export function walkFixture(matching: number, aside = false): () => void {
  const world = createMockWorld();
  const { ecs } = stableModules(world);
  const every = ENTITIES / matching;
  const building = new Set<Entity>();

  for (let index = 0; index < ENTITIES; index += 1) {
    const entity = world.api.ecs.spawn(OWNER, index % every === 0 ? [Cell(), Lit()] : [Cell()]);

    if (index % 2 === 0) building.add(entity);
  }

  for (let index = 0; index < SYSTEMS; index += 1) {
    if (aside) ecs.featureSystem(walker(index));
    else world.api.ecs.system(walker(index));
  }

  // The build table as `projection.build` leaves it: the walk reads only its entity set.
  if (aside) {
    world.ctx.state.projection.building = { entities: building } as unknown as NonNullable<
      typeof world.ctx.state.projection.building
    >;
  }

  const time = frameTime();

  return (): void => {
    time.frame += 1;
    ecs.runPhase("animate", time);
    ecs.clearChanges();
  };
}

/**
 * Forty systems in each of the four phases, each with an empty query, reading `res(Now)` and the
 * frame: what a phase costs besides the walks.
 *
 * @returns One frame: the four phases, then the clear of phase `signals`.
 */
export function phasesFixture(): () => void {
  const world = createMockWorld();
  const { ecs } = stableModules(world);

  for (const phase of PHASES) {
    for (let index = 0; index < SYSTEMS; index += 1) {
      world.api.ecs.system(
        system({
          name: `perf.${phase}${index}`,
          phase,
          query: [],
          run: (_rows, { res, time }) => {
            sink.value = res(Now);
            sink.entity = time.frame;
          }
        })
      );
    }
  }

  const time = frameTime();
  const phases = PHASES.length;

  return (): void => {
    time.frame += 1;

    // An index loop: the measured window holds the engine's work only, no iterator of the fixture.
    for (let at = 0; at < phases; at += 1) ecs.runPhase(PHASES[at] ?? "input", time);

    ecs.clearChanges();
  };
}

/**
 * One hundred entities marked changed for one component, then the clear of phase `signals`.
 *
 * @returns One frame of marks and the clear.
 */
export function marksFixture(): () => void {
  const world = createMockWorld();
  const state = world.ctx.state.ecs;
  const entities: Entity[] = [];

  for (let index = 0; index < 100; index += 1) {
    entities.push(world.api.ecs.spawn(OWNER, [Cell()]));
  }

  const count = entities.length;

  return (): void => {
    for (let index = 0; index < count; index += 1) {
      markChanged(state, "Cell", entities[index] ?? 0);
    }

    clearAllChanges(state);
  };
}

/**
 * Walks an iterable of entities as `renderer.sync` walks `ecs.changed()`.
 *
 * @param entities - The entities.
 */
function drain(entities: Iterable<Entity>): void {
  for (const entity of entities) sink.entity = entity;
}

/**
 * `ecs.changed()` of a component nothing marked this frame, walked as its readers walk it.
 *
 * @returns One read and walk.
 */
export function changedIdleFixture(): () => void {
  const world = createMockWorld();
  const { ecs } = stableModules(world);

  ecs.spawn(OWNER, [Cell(), Lit()]);
  ecs.clearChanges();

  return (): void => {
    drain(ecs.changed(Lit));
  };
}

/**
 * The board fixture's items: one per key, spread over the board.
 *
 * @param count - How many.
 * @returns The items.
 */
function boardItems(count: number): Item[] {
  const items: Item[] = [];

  for (let index = 0; index < count; index += 1) {
    items.push({ id: `i${index}`, level: 1, x: index, y: index });
  }

  return items;
}

/**
 * The sweep of phase `animate` over a mounted projection of 300 resting views. With `ending`,
 * that many tracks whose motion ended join the track table before every sweep, as tracks that
 * just finished do.
 *
 * @param ending - Ended tracks per sweep.
 * @returns One sweep.
 */
export function sweepFixture(ending: number): () => void {
  const world = createMockWorld();

  mountBoard(world, boardItems(ENTITIES));
  world.frame(16);

  const { projection } = stableModules(world);
  const state = world.ctx.state.projection;
  const ended: Track[] = [];

  for (let index = 0; index < ending; index += 1) {
    ended.push({
      entity: index,
      component: "Transform",
      handle: ENDED,
      additive: false,
      forever: false,
      label: undefined
    });
  }

  const count = ended.length;

  return (): void => {
    for (let index = 0; index < count; index += 1) {
      const track = ended[index];

      if (track !== undefined) state.tracks.push(track);
    }

    projection.sweep();
  };
}

/**
 * The sweep of phase `animate` over a mounted projection of 300 resting views while 50 tracks keep
 * running on the track table. With `labelled`, every track carries a label (F192), as a track of
 * a `defineMotion({ id })` motion does: the label is read by `motionIdsOf` only, so the frame
 * must cost what it costs without one.
 *
 * @param labelled - Whether the running tracks carry a label.
 * @returns One sweep.
 */
export function sweepRunningFixture(labelled: boolean): () => void {
  const world = createMockWorld();

  mountBoard(world, boardItems(ENTITIES));
  world.frame(16);

  const { projection } = stableModules(world);

  for (let index = 0; index < 50; index += 1) {
    world.ctx.state.projection.tracks.push({
      entity: index,
      component: "Transform",
      handle: RUNNING,
      additive: false,
      forever: false,
      label: labelled ? "board.item.enter" : undefined
    });
  }

  return (): void => {
    projection.sweep();
  };
}

/**
 * Fifty tracks running on fifty elements, each asking for its muted fields as a driver does on
 * every frame. With `owned`, the component gives a field to a plugin and each element mutes one
 * more field; without, nothing is muted.
 *
 * @param owned - Whether the fields join a mute and an owned field.
 * @returns One frame of the fifty asks.
 */
export function mutedFixture(owned: boolean): () => void {
  const world = createMockWorld();
  const asks: Array<() => ReadonlySet<string>> = [];
  const driver: TweenDriver = {
    track: (_entity, _component, _to, _options, muted) => {
      asks.push(muted);

      return RUNNING;
    },
    cancelAll: (): void => {}
  };

  world.api.projection.setDriver(driver);

  for (let index = 0; index < 50; index += 1) {
    const entity = world.api.ecs.spawn(OWNER, [owned ? Glow() : Cell()]);
    const handle = world.api.projection.viewOf(entity, OWNER);

    if (owned) {
      handle?.tween(Glow, { x: 10 }, { ms: 1000, ease: "linear" });
      world.api.projection.mute(entity, Glow, ["y"]);
    } else {
      handle?.tween(Cell, { x: 10 }, { ms: 1000, ease: "linear" });
    }
  }

  const count = asks.length;

  return (): void => {
    for (let index = 0; index < count; index += 1) {
      sink.flag = asks[index]?.().has("x") === true;
    }
  };
}

/** A timer ring (F91): `sweep` is drawn by a system after the birth, `shown` belongs to a plugin. */
const Dial = component("Dial", { sweep: 1, alpha: 1, shown: 0 }, { owned: ["shown"] });

/** Name of the rings projection. */
const RINGS = "perf.rings";

/** One ring of the rings projection: every second one is a clock's, whose arc a system draws (F159). */
type Ring = { id: string; clock: boolean };

/**
 * The rings projection: every ring fades in when a commit brings it, and its `sweep` is another
 * writer's from the birth on: of every ring, or with `when` (F159) of the clock rings only.
 *
 * @param when - Whether the pair asks `ring.clock` at the birth.
 * @returns The spec.
 */
function ringsSpec(when = false): AnyProjectionSpec {
  const base = {
    name: RINGS,
    layer: "items",
    from: (player: { rings: Ring[] }) => player.rings,
    key: (ring: Ring) => ring.id,
    view: () => [Dial()],
    motion: {
      enter: (view: ViewHandle<Ring>) => view.tween(Dial, { alpha: 1 }, { ms: 200, ease: "linear" })
    }
  };
  const spec = when
    ? projection({ ...base, initialOnly: [[Dial, ["sweep"], (ring: Ring) => ring.clock]] })
    : projection({ ...base, initialOnly: [[Dial, ["sweep"]]] });

  return spec as AnyProjectionSpec;
}

/**
 * Mounts the rings projection empty, then commits `count` rings, so each is born in play mode and
 * starts its fade.
 *
 * @param world - The mock world.
 * @param count - How many rings.
 * @param when - Whether the pair asks a `when`: then every second ring is a clock's.
 */
function mountRings(world: MockWorld, count: number, when = false): void {
  const rings: Ring[] = [];

  for (let index = 0; index < count; index += 1) {
    rings.push({ id: `r${index}`, clock: index % 2 === 0 });
  }

  world.model.player = { rings: [] };
  world.api.projection.setLayers(LAYERS);
  world.api.projection.register(ringsSpec(when));
  world.start();
  world.api.projection.mount([RINGS], MOUNT_OWNER);
  world.model.player = { rings };
  world.commit();
  world.frame(16);
}

/**
 * Fifty rings fading in, each fade asking for the muted fields of its view as a driver does on
 * every frame: the `initialOnly` seed of the projection joined with the field the type owns. With
 * `when` (F159) half the rings answered true at their birth: they share the seed of that answer,
 * the others have none and ask the owned field alone.
 *
 * @param when - Whether the pair asks a `when`.
 * @returns One frame of the fifty asks.
 */
export function initialOnlyAsksFixture(when = false): () => void {
  const world = createMockWorld();
  const asks: Array<() => ReadonlySet<string>> = [];
  const driver: TweenDriver = {
    track: (_entity, _component, _to, _options, muted) => {
      asks.push(muted);

      return RUNNING;
    },
    cancelAll: (): void => {}
  };

  world.api.projection.setDriver(driver);
  mountRings(world, 50, when);

  const count = asks.length;

  return (): void => {
    for (let index = 0; index < count; index += 1) {
      sink.flag = asks[index]?.().has("sweep") === true;
    }
  };
}

/**
 * Fifty rings fading in as `initialOnlyAsksFixture` makes them, each with two mutes of `alpha` nested on it and the
 * inner one released (a system's mute under a drag's): each fade asks for the muted fields as a driver does on every
 * frame, and finds `alpha` still held by the outer mute.
 *
 * @returns One frame of the fifty asks.
 */
export function nestedMutesFixture(): () => void {
  const world = createMockWorld();
  const asks: Array<() => ReadonlySet<string>> = [];
  const driver: TweenDriver = {
    track: (_entity, _component, _to, _options, muted) => {
      asks.push(muted);

      return RUNNING;
    },
    cancelAll: (): void => {}
  };

  world.api.projection.setDriver(driver);
  mountRings(world, 50);

  for (const entity of world.api.projection.entitiesOf(RINGS)) {
    world.api.projection.mute(entity, Dial, ["alpha"]);
    world.api.projection.mute(entity, Dial, ["alpha", "shown"])();
  }

  const count = asks.length;

  return (): void => {
    for (let index = 0; index < count; index += 1) {
      sink.flag = asks[index]?.().has("alpha") === true;
    }
  };
}

/**
 * The sweep of a still frame over 300 rings whose fade ended while a system had drawn their
 * `sweep` off the rest pose: the check at the end of the fade ran and corrected nothing, and now
 * nothing moves. With `when` (F159) half the rings are covered; the end of the fade wrote the
 * others home.
 *
 * @param when - Whether the pair asks a `when`.
 * @returns One sweep.
 */
export function initialOnlyStillFixture(when = false): () => void {
  const world = createMockWorld();

  mountRings(world, ENTITIES, when);

  for (const entity of world.api.projection.entitiesOf(RINGS)) {
    world.api.ecs.set(entity, Dial, { sweep: 0.42 });
  }

  settleFrames(world);

  const { projection: module } = stableModules(world);

  return (): void => {
    module.sweep();
  };
}

/** The calls a game makes every frame, each on one world of one entity. */
export type EcsCalls = {
  get(): void;
  set(): void;
  setThree(): void;
  setInteger(): void;
  has(): void;
  res(): void;
};

/**
 * `ecs.get`, `ecs.set` of one double field, of three double fields and of one integer field,
 * `ecs.has` and `ecs.resource(Now)` on one entity, through the public API. The patches are made
 * once, here: the caller's patch is the caller's.
 *
 * @returns One call of each.
 */
export function ecsCallsFixture(): EcsCalls {
  const world = createMockWorld();
  const ecs = world.api.ecs;
  const entity = ecs.spawn(OWNER, [Cell(), Lit(), Spot()]);
  const patch = { x: 0.5 };
  const pose = { x: 0.5, y: 1.5, scale: 1.25 };
  const whole = { glow: 3 };

  return {
    get: (): void => {
      sink.value = ecs.get(entity, Cell);
    },
    set: (): void => {
      ecs.set(entity, Cell, patch);
    },
    setThree: (): void => {
      ecs.set(entity, Spot, pose);
    },
    setInteger: (): void => {
      ecs.set(entity, Lit, whole);
    },
    has: (): void => {
      sink.flag = ecs.has(entity, Lit);
    },
    res: (): void => {
      sink.value = ecs.resource(Now);
    }
  };
}

/** A tag on the few entities an outer query of the nested case walks. */
const Picked = component("Picked", { at: 0 });

/**
 * Walks every row of an `ecs.query()` as a game does, reading the entity.
 *
 * @param rows - The rows.
 */
function readRows(rows: Iterable<readonly unknown[]>): void {
  for (const row of rows) sink.value = row[0];
}

/**
 * `ecs.query(Cell, Lit)` outside a phase over 300 entities of which 30 carry both, as a game
 * calls it every frame. Rows stay fresh: the measure holds 30 rows and a walk.
 *
 * @returns One query, walked.
 */
export function queryFixture(): () => void {
  const world = createMockWorld();
  const ecs = world.api.ecs;

  for (let index = 0; index < ENTITIES; index += 1) {
    ecs.spawn(OWNER, index % 10 === 0 ? [Cell(), Lit()] : [Cell()]);
  }

  return (): void => {
    readRows(ecs.query(Cell, Lit));
  };
}

/**
 * The rows alone a query fixture yields, made in the same process as the query: the yardstick of
 * its budget. `wide` rows of three entries, as `query(Cell, Lit)` yields, and `narrow` rows of two,
 * as `query(Picked)` yields.
 *
 * @param wide - Rows of the entity and two values.
 * @param narrow - Rows of the entity and one value.
 * @returns One call making those rows.
 */
export function rowsFixture(wide: number, narrow = 0): () => void {
  const cell = Cell().value;
  const lit = Lit().value;

  return (): void => {
    for (let index = 0; index < wide; index += 1) sink.value = [index, cell, lit];
    for (let index = 0; index < narrow; index += 1) sink.value = [index, cell];
  };
}

/**
 * A query nested in another query's loop: five picked entities walked outside a phase, and for
 * each `ecs.query(Cell, Lit)` over the 300 entities, 30 matching.
 *
 * @returns One outer query with its five inner ones, walked.
 */
export function nestedQueryFixture(): () => void {
  const world = createMockWorld();
  const ecs = world.api.ecs;

  for (let index = 0; index < ENTITIES; index += 1) {
    const picked = index % 60 === 0;

    ecs.spawn(OWNER, index % 10 === 0 ? [Cell(), Lit(), ...(picked ? [Picked()] : [])] : [Cell()]);
  }

  return (): void => {
    for (const outer of ecs.query(Picked)) {
      sink.value = outer[0];
      readRows(ecs.query(Cell, Lit));
    }
  };
}

/** A term of the skip fixtures that no entity carries any more: its store is there and empty. */
const Ghost = component("Ghost", { at: 0 });

/** One frame of a skip fixture and how often its systems ran. */
export type SkipFrame = { frame: () => void; runs: () => number };

/**
 * Forty systems of phase `animate` over `[Cell, mut(Ghost)]`: 300 entities carry `Cell`, and the
 * one entity that carried `Ghost` was despawned, so the smallest store among the terms is empty.
 * Before the skip each of them walked the 300 keys of `Cell` and found nothing.
 *
 * @returns One frame of the four phases and the clear, and the count of the runs.
 */
export function emptyQueryFixture(): SkipFrame {
  const world = createMockWorld();
  const { ecs } = stableModules(world);
  const counted = { runs: 0 };

  for (let index = 0; index < ENTITIES; index += 1) ecs.spawn(OWNER, [Cell()]);
  ecs.despawn(ecs.spawn(OWNER, [Ghost()]));

  for (let index = 0; index < SYSTEMS; index += 1) {
    ecs.system(
      system({
        name: `perf.ghost${index}`,
        phase: "animate",
        query: [Cell, mut(Ghost)],
        run: rows => {
          counted.runs += 1;

          for (const row of rows) sink.entity = row[0];
        }
      })
    );
  }

  const time = frameTime();

  return { frame: () => runFrame(ecs, time), runs: (): number => counted.runs };
}

/**
 * Runs the four phases of one frame and the clear of phase `signals`.
 *
 * @param ecs - The ecs module of the fixture.
 * @param time - The fixture's frame time, moved here.
 */
function runFrame(ecs: EcsModule, time: Time): void {
  time.frame += 1;

  // An index loop: the measured window holds the engine's work only, no iterator of the fixture.
  for (let at = 0; at < PHASES.length; at += 1) ecs.runPhase(PHASES[at] ?? "input", time);

  ecs.clearChanges();
}

/**
 * Forty systems of phase `animate` over `[Cell, Lit]`, every store filled, whose `run` reads no
 * row: a frame of them costs the check before each run and the call, nothing else. With
 * `withScenes`, half of them run on the mounted scene `board`, half on the scene `ward`, which
 * leaves while one entity still carries `Exiting`: the check reads the stores of two terms, the
 * mounted scene and the list of the leaving ones.
 *
 * @param withScenes - Whether the systems list `scenes`.
 * @returns One frame of the four phases and the clear, and the count of the runs.
 */
export function skipCheckFixture(withScenes = true): SkipFrame {
  const world = createMockWorld();
  const { ecs } = stableModules(world);
  const counted = { runs: 0 };

  for (let index = 0; index < ENTITIES; index += 1) {
    ecs.spawn(OWNER, index % 10 === 0 ? [Cell(), Lit()] : [Cell()]);
  }

  ecs.spawn(OWNER, [Exiting()]);

  for (let index = 0; index < SYSTEMS; index += 1) {
    ecs.system(
      system({
        name: `perf.check${index}`,
        phase: "animate",
        query: [Cell, Lit],
        ...(withScenes ? { scenes: [index % 2 === 0 ? "board" : "ward"] } : {}),
        run: () => {
          counted.runs += 1;
        }
      })
    );
  }

  ecs.setScene("ward");
  ecs.setScene("board");

  const time = frameTime();

  return { frame: () => runFrame(ecs, time), runs: (): number => counted.runs };
}

/**
 * Forty systems of phase `animate` over `[Cell]`, every store filled, that run on the scene
 * `board` while the ward is mounted and nothing leaves: each is skipped for its scenes.
 *
 * @returns One frame of the four phases and the clear, and the count of the runs.
 */
export function sceneSkipFixture(): SkipFrame {
  const world = createMockWorld();
  const { ecs } = stableModules(world);
  const counted = { runs: 0 };

  for (let index = 0; index < ENTITIES; index += 1) ecs.spawn(OWNER, [Cell()]);

  for (let index = 0; index < SYSTEMS; index += 1) {
    ecs.system(
      system({
        name: `perf.board${index}`,
        phase: "animate",
        query: [Cell],
        scenes: ["board"],
        run: rows => {
          counted.runs += 1;

          for (const row of rows) sink.entity = row[0];
        }
      })
    );
  }

  ecs.setScene("ward");

  const time = frameTime();

  return { frame: () => runFrame(ecs, time), runs: (): number => counted.runs };
}

/**
 * Forty systems of phase `animate` without a query, half on the ward and half on the board, and
 * an entity that carries `Exiting`, so both scenes stay leaving: every frame switches the mounted
 * scene, and each system is told `entered` on every second frame (F243).
 *
 * @returns One frame (the switch, then the four phases and the clear), and how often a system
 *   was told it entered.
 */
export function sceneEntryFixture(): SkipFrame {
  const world = createMockWorld();
  const { ecs } = stableModules(world);
  const counted = { runs: 0 };
  const scenes = ["ward", "board"] as const;
  let turn = 0;

  ecs.spawn(OWNER, [Exiting()]);

  for (let index = 0; index < SYSTEMS; index += 1) {
    ecs.system(
      system({
        name: `perf.entry${index}`,
        phase: "animate",
        query: [],
        scenes: [scenes[index % 2] ?? "ward"],
        run: (_rows, { entered }) => {
          if (entered) counted.runs += 1;
        }
      })
    );
  }

  const time = frameTime();

  return {
    frame: (): void => {
      turn = 1 - turn;
      ecs.setScene(scenes[turn] ?? "ward");
      runFrame(ecs, time);
    },
    runs: (): number => counted.runs
  };
}

/** Calls before a measure, so a tier-up of V8 never falls inside one of `alloc`'s windows. */
const SETTLE = 30_000;

/**
 * Runs a fixture until V8 has settled on its code, then hands it back: `alloc` compares two
 * windows, and a tier-up between them reads as a GC inside the window.
 *
 * @param fn - The fixture call.
 * @returns The same call.
 */
export function settled(fn: () => void): () => void {
  for (let call = 0; call < SETTLE; call += 1) fn();

  return fn;
}

/**
 * One recorded frame of a dev build (F70): 100 entities carry a `Spot`, 20 of them move a little and are marked, as a
 * glide or an idle tween writes them, then the recorder of phase `signals` reads the marks and the change sets are
 * cleared. The recording started before the measure.
 *
 * @param count - The entities with a `Spot`.
 * @param moved - How many of them move, every `count / moved`-th one.
 * @returns One frame of writes, its record and the clear.
 */
export function recordedFrameFixture(count = 100, moved = 20): () => void {
  const world = createMockWorld();
  const state = world.ctx.state.ecs;
  const entities: Entity[] = [];

  const step = Math.floor(count / moved);

  for (let index = 0; index < count; index += 1) {
    entities.push(world.api.ecs.spawn(OWNER, [Spot()]));
  }

  const store = state.stores.get("Spot");
  const ctx = withDeps(world.ctx);
  let frame = 1;

  recordFrame(ctx, frame);
  clearAllChanges(state);

  return (): void => {
    frame += 1;

    for (let index = 0; index < moved; index += 1) {
      const entity = entities[index * step] ?? 0;
      const spot = store?.get(entity) as { x: number } | undefined;

      if (spot !== undefined) spot.x = frame % 1000;
      markChanged(state, "Spot", entity);
    }

    recordFrame(ctx, frame);
    clearAllChanges(state);
  };
}

/** The frame calls of a scene build (F61 S2) that ui, renderer, scenes and world make every frame. */
export type BuildCalls = {
  left(): void;
  isBuilding(): void;
  built(): void;
  building(): void;
  startFrame(): void;
};

/**
 * `projection.left()`, `isBuilding(entity)`, `built()` and the frame start of phase `input`, with or without a
 * running build. The building world holds a build of 300 board items and two `onBuild` checks that answer true, as
 * ui and renderer register them; `isBuilding` asks about one of its views. The idle world built nothing.
 *
 * @param building - Whether a build runs.
 * @returns One call of each.
 */
export function buildCallsFixture(building: boolean): BuildCalls {
  const world = createMockWorld();

  mountBoard(world, []);
  world.api.projection.unmount([BOARD]);
  world.model.player = { items: boardItems(ENTITIES) };
  world.api.projection.onBuild(() => true);
  world.api.projection.onBuild(() => sink.ms < Number.POSITIVE_INFINITY);
  if (building) world.api.projection.build([BOARD], MOUNT_OWNER, LAYERS, 4);

  const { projection } = stableModules(world);
  const entity = projection.entitiesOf(BOARD)[0] ?? 0;
  const now = world.clock.now();

  // The building calls must measure the building path, not the idle one.
  if (projection.isBuilding(entity) !== building || projection.built() !== building) {
    throw new Error("buildCallsFixture: the build did not start as asked");
  }

  return {
    left: (): void => {
      sink.ms = projection.left();
    },
    isBuilding: (): void => {
      sink.flag = projection.isBuilding(entity);
    },
    built: (): void => {
      sink.flag = projection.built();
    },
    building: (): void => {
      sink.flag = projection.building();
    },
    startFrame: (): void => {
      projection.startFrame(now);
    }
  };
}

/** Name of the warm sheet of the warm fixtures. */
const SHEET = "perf.sheet";

/** One item of the warm sheet. */
type Sheet = { id: string; page: string };

/** The session the warm sheet reads: open on a page, or closed. */
type SheetSession = { sheet?: string };

/** The state with the sheet closed: one kept object, as a frame at rest reads it. */
const CLOSED: Snapshot = Object.freeze({
  player: {},
  session: {},
  rng: { seed: 1, streams: {} }
});

/** The state with the sheet open on its main page: one kept object. */
const OPEN: Snapshot = Object.freeze({
  player: {},
  session: { sheet: "main" },
  rng: { seed: 1, streams: {} }
});

/**
 * The warm sheet: shown while `session.sheet` is set, kept warm on its main page. Its view is a screen of 20 rows,
 * as a settings sheet draws.
 *
 * @returns The spec.
 */
function sheetSpec(): AnyProjectionSpec {
  return projection({
    name: SHEET,
    layer: "items",
    from: (_player: unknown, session: SheetSession): Sheet[] =>
      session.sheet === undefined ? [] : [{ id: "sheet", page: session.sheet }],
    key: (sheet: Sheet) => sheet.id,
    view: (sheet: Sheet): DescriptionNode => ({
      type: "sheet",
      props: { page: sheet.page },
      children: Array.from({ length: 20 }, (_, row) => ({
        type: "row",
        props: { row },
        children: []
      }))
    }),
    warm: () => ({ id: "sheet", page: "main" })
  }) as AnyProjectionSpec;
}

/** The calls of a frame with a warm window that world makes, and what ui and the renderer ask. */
export type WarmCalls = {
  step(): void;
  input(): void;
  left(): void;
  isBuilding(): void;
};

/**
 * World's warm calls with the sheet held: at rest (the held view ready and nothing to do) or while it builds (its two
 * `onBuild` checks answer false, so every step polls them). The state and the flow answer one kept object.
 *
 * @param building - Whether the held view is still being built.
 * @returns One call of each.
 */
export function warmCallsFixture(building: boolean): WarmCalls {
  const world = createMockWorld();
  const done = { ui: !building, renderer: !building };

  world.api.projection.setLayers(LAYERS);
  world.api.projection.register(sheetSpec());
  world.start();
  world.api.projection.onBuild(() => done.ui);
  world.api.projection.onBuild(() => done.renderer);
  world.api.projection.mount([SHEET], MOUNT_OWNER);

  const deps = withDeps(world.ctx).deps;
  const model = { store: { snapshot: () => CLOSED } } as unknown as ModelApi;
  const flow = { state: () => LIVE } as unknown as FlowApi;
  const { projection } = createModules({ ...world.ctx, deps: { ...deps, model, flow } });

  // The spawn, the poll, and a walk that finds no more work.
  projection.stepWarm();
  projection.stepWarm();
  projection.stepWarm();

  const state = world.ctx.state.projection;
  const held = state.warm.get(SHEET)?.view?.entity ?? 0;
  const now = world.clock.now();
  const rests = state.warmActive === undefined && !state.warmStale;

  // The calls must measure the path they name: a sheet held, at rest or in work.
  if (!projection.isBuilding(held) || rests === building) {
    throw new Error("warmCallsFixture: the sheet is not held as asked");
  }

  return {
    step: (): void => {
      projection.stepWarm();
    },
    input: (): void => {
      projection.startFrame(now);
      projection.reconcileIfDirty();
      projection.stepWarm();
    },
    left: (): void => {
      sink.ms = projection.left();
    },
    isBuilding: (): void => {
      sink.flag = projection.isBuilding(held);
    }
  };
}

/** The elements `adopt` marks for the held sheet of the prune fixture: a shop's worth. */
const HELD_ELEMENTS = 600;

/**
 * The sweep of a frame that despawned an entity while the warm sheet is held ready with 600 elements `adopt` marked
 * for it: the prune walks every held entity and finds none gone. The state and the flow answer one kept object.
 *
 * @returns One sweep after a despawn.
 */
export function warmPruneFixture(): () => void {
  const world = createMockWorld();
  const done = { parts: false };

  world.api.projection.setLayers(LAYERS);
  world.api.projection.register(sheetSpec());
  world.start();
  world.api.projection.onBuild(() => done.parts);
  world.api.projection.mount([SHEET], MOUNT_OWNER);

  const deps = withDeps(world.ctx).deps;
  const model = { store: { snapshot: () => CLOSED } } as unknown as ModelApi;
  const flow = { state: () => LIVE } as unknown as FlowApi;
  const { projection } = createModules({ ...world.ctx, deps: { ...deps, model, flow } });

  // The spawn, the elements of the held root, then the poll that finds it ready.
  projection.stepWarm();
  for (let index = 0; index < HELD_ELEMENTS; index += 1) {
    projection.adopt(world.api.ecs.spawn({ kind: "plugin", name: "ui" }, []));
  }
  done.parts = true;
  projection.stepWarm();

  const state = world.ctx.state;

  // The call must measure the path it names: a ready sheet that holds its view and every element.
  if (
    state.projection.warmHeld.size !== HELD_ELEMENTS + 1 ||
    state.projection.warmActive !== undefined
  ) {
    throw new Error("warmPruneFixture: the sheet does not hold its elements");
  }

  return (): void => {
    state.ecs.despawns += 1;
    projection.sweep();
  };
}

/**
 * One open and one close of the warm sheet, with its rebuild: the commit that opens it shows the held view, the commit
 * that closes it takes it apart, and the next steps build it again and find it ready. No renderer and no ui: the
 * world's part of a tap on the settings button and of the close.
 *
 * @returns One open, close and rebuild.
 */
export function warmOpenFixture(): () => void {
  const world = createMockWorld();
  const current = { snapshot: CLOSED };

  world.api.projection.setLayers(LAYERS);
  world.api.projection.register(sheetSpec());
  world.start();
  world.api.projection.onBuild(() => true);
  world.api.projection.mount([SHEET], MOUNT_OWNER);

  const deps = withDeps(world.ctx).deps;
  const model = { store: { snapshot: () => current.snapshot } } as unknown as ModelApi;
  const flow = { state: () => LIVE } as unknown as FlowApi;
  const { projection } = createModules({ ...world.ctx, deps: { ...deps, model, flow } });

  projection.stepWarm();
  projection.stepWarm();

  const record = world.ctx.state.projection.warm.get(SHEET);
  const cycle = (): void => {
    current.snapshot = OPEN;
    projection.markDirty(["session"], "edge");
    projection.reconcileIfDirty();
    projection.stepWarm();
    current.snapshot = CLOSED;
    projection.markDirty(["session"], "edge");
    projection.reconcileIfDirty();
    projection.stepWarm();
    projection.stepWarm();
    projection.stepWarm();
    // The sweep of the frame forgets the cause of the view that left.
    projection.sweep();
  };
  const before = record?.view?.entity;

  cycle();

  // The bench must measure an open that shows the held view and a rebuild that holds a new one.
  if (record?.phase !== "ready" || record.view?.entity === before) {
    throw new Error("warmOpenFixture: the sheet was not shown and held again");
  }

  return cycle;
}

/** Name of the gated window of the F202 fixtures. */
const GATE = "perf.vitrine";

/** One item of the gated window: dimmed, then open, under one key. */
type Gate = { key: string; phase: string };

/** The session the gated window reads: dimmed, open, or closed. */
type GateSession = { gate?: string };

/** The state with the gated window dimmed: one kept object. */
const DIM: Snapshot = Object.freeze({
  player: {},
  session: Object.freeze({ gate: "dim" }),
  rng: { seed: 1, streams: {} }
});

/** The state with the gated window open: one kept object. */
const GATE_OPEN: Snapshot = Object.freeze({
  player: {},
  session: Object.freeze({ gate: "open" }),
  rng: { seed: 1, streams: {} }
});

/**
 * The gated window: shown dimmed or open while `session.gate` is set, under one key; its `warm` is the open item
 * while the dim shows. Its view is a screen of 20 rows, as the vitrine of A Memory Missing draws.
 *
 * @returns The spec.
 */
function gateSpec(): AnyProjectionSpec {
  const spec = projection({
    name: GATE,
    layer: "items",
    from: (_player: unknown, session: GateSession): Gate[] =>
      session.gate === undefined ? [] : [{ key: "vitrine", phase: session.gate }],
    key: (gate: Gate) => gate.key,
    view: (gate: Gate): DescriptionNode => ({
      type: "window",
      props: { phase: gate.phase },
      children: Array.from({ length: 20 }, (_, row) => ({
        type: "row",
        props: { row },
        children: []
      }))
    })
  });

  // The stored spec: `ProjectionSpec.warm` is typed to give an item; the world reads `undefined` as nothing held.
  return { ...spec, warm: gateWarm } as AnyProjectionSpec;
}

/**
 * The warm item of the gated window: the open item while the dim shows, else nothing.
 *
 * @param _player - The player root.
 * @param session - The session root.
 * @returns The open item, or `undefined`.
 */
function gateWarm(_player: unknown, session: GateSession): Gate | undefined {
  return session.gate === "dim" ? { key: "vitrine", phase: "open" } : undefined;
}

/** A track of a motion that owns its fields and runs, as the press tween of a tapped button. */
const PRESS: Track = {
  entity: 0,
  component: "Transform",
  handle: RUNNING,
  additive: false,
  forever: false,
  label: undefined
};

/**
 * The projection modules and their context over a mock world, with a `model` that answers `current.snapshot` and a
 * live `flow`, both one kept object.
 *
 * @param world - The mock world.
 * @param current - The state the model answers, moved by the fixture.
 * @param current.snapshot - The state.
 * @returns The projection module and its domain context.
 */
function keptModules(
  world: MockWorld,
  current: { snapshot: Snapshot }
): { projection: ProjectionModule; pctx: ProjectionCtx } {
  const deps = withDeps(world.ctx).deps;
  const model = { store: { snapshot: () => current.snapshot } } as unknown as ModelApi;
  const flow = { state: () => LIVE } as unknown as FlowApi;
  const ctx = { ...world.ctx, deps: { ...deps, model, flow } };
  const { ecs, projection } = createModules(ctx);

  return { projection, pctx: { ctx, deps: { ecs, components: WORLD_COMPONENTS } } };
}

/**
 * The warm step while the gated window builds its open view under the dim (F202), a motion that owns its fields
 * running, as the tapped button's press tween does: every step polls the two `onBuild` checks, which answer false.
 *
 * @returns One warm step.
 */
export function warmNextFixture(): () => void {
  const world = createMockWorld();

  world.model.session = DIM.session;
  world.api.projection.setLayers(LAYERS);
  world.api.projection.register(gateSpec());
  world.start();
  world.api.projection.onBuild(() => sink.ms > Number.POSITIVE_INFINITY);
  world.api.projection.onBuild(() => sink.flag && sink.ms > Number.POSITIVE_INFINITY);
  world.api.projection.mount([GATE], MOUNT_OWNER);

  const { projection } = keptModules(world, { snapshot: DIM });
  const state = world.ctx.state.projection;

  projection.stepWarm();
  state.tracks.push(PRESS);
  projection.stepWarm();

  // The call must measure the path it names: the next view of the dim's key in work, under the motion.
  if (state.warmActive?.next !== true || state.mounted.get(GATE)?.live.size !== 1) {
    throw new Error("warmNextFixture: the open view is not built under the dim");
  }

  return (): void => {
    projection.stepWarm();
  };
}

/**
 * A started world with the closed sheet waiting under a motion that owns its fields: the sheet read, the walk owed.
 *
 * @param name - The fixture's name, for its error.
 * @returns The projection module of the world.
 */
function waitingSheet(name: string): ProjectionModule {
  const world = createMockWorld();

  world.api.projection.setLayers(LAYERS);
  world.api.projection.register(sheetSpec());
  world.start();
  world.api.projection.onBuild(() => true);
  world.api.projection.mount([SHEET], MOUNT_OWNER);

  const { projection } = keptModules(world, { snapshot: CLOSED });
  const state = world.ctx.state.projection;

  state.tracks.push(PRESS);
  projection.stepWarm();

  // The call must measure the path it names: the sheet read and waiting, the walk still owed.
  if (state.warm.get(SHEET)?.waiting !== true || !state.warmStale) {
    throw new Error(`${name}: the sheet does not wait under the motion`);
  }

  return projection;
}

/**
 * The warm step while a motion that owns its fields runs and the closed sheet waits to be built: every step walks the
 * records and passes the waiting one over.
 *
 * @returns One warm step.
 */
export function warmWaitingFixture(): () => void {
  const projection = waitingSheet("warmWaitingFixture");

  return (): void => {
    projection.stepWarm();
  };
}

/**
 * `projection.waiting()` while the closed sheet waits under a motion that owns its fields (F258): the walk that
 * finds the record.
 *
 * @returns One call.
 */
export function warmWaitingFlagFixture(): () => void {
  const projection = waitingSheet("warmWaitingFlagFixture");

  return (): void => {
    sink.flag = projection.waiting();
  };
}

/** The reconcile entry calls of a live key: its fast path and the swap check. */
export type EntryCalls = {
  /** `applyEntry` of a live key whose item is the same object: nothing to project. */
  same(): void;
  /** The swap check of a live key whose item is another object, nothing warm. */
  swapCheck(): void;
  /** `applyEntry` of a live key handed a new object with the same content each call: compared, not projected (F230). */
  equal(): void;
};

/**
 * The reconcile of one live board item with nothing warm: `applyEntry` with the same item, and the swap check
 * (F202) that a new item of a live key asks first.
 *
 * @returns One call of each.
 */
export function entryFixture(): EntryCalls {
  const world = createMockWorld();
  const items = boardItems(1);

  mountBoard(world, items);
  world.frame(16);

  const { pctx } = keptModules(world, { snapshot: SNAPSHOT });
  const state = world.ctx.state.projection;
  const spec = state.specs.get(BOARD);
  const mounted = state.mounted.get(BOARD);
  const live = mounted?.live.get("i0");

  if (spec === undefined || mounted === undefined || live === undefined) {
    throw new Error("entryFixture: the board item is not live");
  }

  const entry = {
    key: "i0",
    item: live.item,
    peers: { next: mounted.items, previous: mounted.items },
    direct: false,
    force: false,
    settle: false,
    used: new Set<Hint>(),
    unchanged: [],
    rewritten: []
  };
  const counts = {
    projections: 0,
    entered: 0,
    changed: 0,
    exited: 0,
    revived: 0,
    queued: 0,
    hintsRouted: 0,
    hintsDropped: 0
  };
  const other = { ...(live.item as Item) };
  const copies = [{ ...(live.item as Item) }, { ...(live.item as Item) }] as const;
  const equalEntry = { ...entry };
  let turn = 0;

  return {
    same: (): void => {
      applyEntry(pctx, spec, mounted, entry, counts);
    },
    swapCheck: (): void => {
      sink.value = swapFor(pctx, spec, live, other);
    },
    equal: (): void => {
      // Two copies in turn: every call meets another object than the live view holds.
      turn ^= 1;
      equalEntry.item = copies[turn];
      applyEntry(pctx, spec, mounted, equalEntry, counts);
    }
  };
}

/**
 * One dim, build aside, swap and close of the gated window (F202): the commit that dims it, the warm steps that build
 * its open view and find it ready, the commit that opens it and swaps the views, the close, and the sweep. No renderer
 * and no ui: the world's part of a tap on a gated window.
 *
 * @returns One cycle.
 */
export function warmSwapFixture(): () => void {
  const world = createMockWorld();
  const current = { snapshot: CLOSED };

  world.api.projection.setLayers(LAYERS);
  world.api.projection.register(gateSpec());
  world.start();
  world.api.projection.onBuild(() => true);
  world.api.projection.mount([GATE], MOUNT_OWNER);

  const { projection } = keptModules(world, current);
  const state = world.ctx.state.projection;
  const commitTo = (snapshot: Snapshot): void => {
    current.snapshot = snapshot;
    projection.markDirty(["session"], "edge");
    projection.reconcileIfDirty();
    projection.stepWarm();
  };
  const cycle = (): void => {
    commitTo(DIM);
    projection.stepWarm();
    commitTo(GATE_OPEN);
    commitTo(CLOSED);
    projection.sweep();
  };

  commitTo(DIM);
  projection.stepWarm();

  const held = state.warm.get(GATE)?.view?.entity;

  commitTo(GATE_OPEN);

  // The bench must measure a swap: the view built under the dim is the one the open shows.
  if (held === undefined || state.mounted.get(GATE)?.live.get("vitrine")?.entity !== held) {
    throw new Error("warmSwapFixture: the gated window did not swap its views");
  }

  commitTo(CLOSED);
  projection.sweep();

  return cycle;
}

/** Name of the held loader of the hold fixture. */
const LOADER = "perf.loading";

/** The one item of the held loader: the scene the switch goes to and its progress. */
type Loading = { label: string; progress: number };

/** What `scenes` feeds the loader while the ward stands. */
const WARD: SceneSwitch = { from: "ward", to: "ward", progress: 0 };

/** Half of the board's bundles loaded, on the ward → board switch. */
const HALF: SceneSwitch = { from: "ward", to: "board", progress: 0.5 };

/** One step more of the same switch. */
const NEXT: SceneSwitch = { from: "ward", to: "board", progress: 0.51 };

/**
 * The leave loader of a scene: a screen of 12 rows that reads the switch it was fed, nothing of the state.
 *
 * @returns The spec.
 */
function loaderSpec(): AnyProjectionSpec {
  return projection({
    name: LOADER,
    layer: "items",
    from: (_player: unknown, _session: unknown, sw: SceneSwitch | undefined): Loading => ({
      label: sw?.to ?? "Loading",
      progress: sw?.progress ?? 0
    }),
    view: (loading: Loading): DescriptionNode => ({
      type: "loader",
      props: { label: loading.label, progress: loading.progress },
      children: Array.from({ length: 12 }, (_, row) => ({
        type: "row",
        props: { row },
        children: []
      }))
    })
  }) as AnyProjectionSpec;
}

/**
 * World's `input` step with a loader held ready (F103): the frame start, the reconcile check with no commit and no
 * owed `show`, and the warm step at rest. The state and the flow answer one kept object. A fed loader (F107) got the
 * switch of the standing scene right after the hold, as `scenes` feeds it, and then a value of a switch, only stored.
 *
 * @param fed - Whether the loader was fed.
 * @returns One `input` step.
 */
export function heldInputFixture(fed = false): () => void {
  const world = createMockWorld();

  world.api.projection.setLayers(LAYERS);
  world.api.projection.register(loaderSpec());
  world.start();
  world.api.projection.onBuild(() => true);
  world.api.projection.hold([LOADER], MOUNT_OWNER);
  if (fed) world.api.projection.feed(LOADER, WARD);

  const { projection } = stableModules(world);

  // The spawn, the poll, and a walk that finds no more work.
  projection.stepWarm();
  projection.stepWarm();
  projection.stepWarm();

  if (fed) projection.feed(LOADER, HALF);

  const state = world.ctx.state.projection;
  const held = state.warm.get(LOADER)?.view?.entity ?? 0;
  const now = world.clock.now();

  // The call must measure the path it names: a loader held ready and hidden, nothing owed, fed when asked.
  if (
    !projection.isBuilding(held) ||
    state.warmActive !== undefined ||
    state.warmStale ||
    state.showing.length > 0 ||
    projection.entitiesOf(LOADER).length > 0 ||
    (fed && (state.fed.get(LOADER) !== HALF || state.heldFed.get(LOADER) !== WARD))
  ) {
    throw new Error("heldInputFixture: the loader is not held ready");
  }

  return (): void => {
    projection.startFrame(now);
    projection.reconcileIfDirty();
    projection.stepWarm();
  };
}

/**
 * A loader shown by `scenes` (F107): held, built, shown and fed the half of a switch, reconciled.
 *
 * @returns The world's projection module over one kept snapshot.
 */
function shownLoader(): ProjectionModule {
  const world = createMockWorld();

  world.api.projection.setLayers(LAYERS);
  world.api.projection.register(loaderSpec());
  world.start();
  world.api.projection.onBuild(() => true);

  const { projection } = stableModules(world);

  projection.hold([LOADER], MOUNT_OWNER);
  projection.feed(LOADER, WARD);
  // The spawn, the poll, and a walk that finds no more work.
  projection.stepWarm();
  projection.stepWarm();
  projection.stepWarm();
  projection.show(LOADER);
  projection.feed(LOADER, HALF);
  projection.reconcileIfDirty();

  const entity = projection.entityOf(LOADER, LOADER) ?? 0;
  const props = world.api.ecs.get(entity, Tree)?.node.props ?? {};

  if (Object.getOwnPropertyDescriptor(props, "label")?.value !== "board") {
    throw new Error("shownLoader: the loader is not shown with the switch");
  }

  return projection;
}

/**
 * A feed of a shown loader with the value it has (F107): another object, equal field by field. It stores nothing and
 * owes no reconcile.
 *
 * @returns One equal feed.
 */
export function feedEqualFixture(): () => void {
  const projection = shownLoader();
  const equal: SceneSwitch = { from: HALF.from, to: HALF.to, progress: HALF.progress };

  return (): void => {
    projection.feed(LOADER, equal);
  };
}

/**
 * One feed of a shown loader that moves its progress (F107), and the reconcile of the next frame's `input` phase that
 * reads it: one reconcile of the loader, by name. The progress goes back and forth between two values.
 *
 * @returns One feed and its reconcile.
 */
export function feedShownFixture(): () => void {
  const projection = shownLoader();
  const values: readonly SceneSwitch[] = [NEXT, HALF];
  let turn = 0;

  return (): void => {
    turn = 1 - turn;
    projection.feed(LOADER, values[turn] ?? HALF);
    projection.reconcileIfDirty();
  };
}

/** The two rest poses `setRestFixture` writes in turn: a page of the album at the place of set 0 and of set 1. */
const REST_POSES = [
  { x: 195.5, y: 422.25, rotation: 0, scale: 1, pivot: { x: 195.5, y: 422.25 } },
  { x: 683.5, y: 422.25, rotation: 0, scale: 1, pivot: { x: 195.5, y: 422.25 } }
] as const;

/** A component of a plain pose: the five fields of the rest a `ui` element records. */
const RestPose = component("RestPose", {
  x: 0,
  y: 0,
  rotation: 0,
  scale: 1,
  pivot: { x: 0, y: 0 }
});

/**
 * One `setRest` of a plain pose that moved, as the repose of a page turn records it (F244 В): the entity's kept rest
 * record is written in place, the two poses in turn.
 *
 * @returns One `setRest`.
 */
export function setRestFixture(): () => void {
  const world = createMockWorld();
  const entity = world.api.ecs.spawn(OWNER, [RestPose()]);
  const setRest = world.api.projection.setRest;
  let turn = 0;

  setRest(entity, RestPose, REST_POSES[0]);

  return (): void => {
    turn = 1 - turn;
    setRest(entity, RestPose, REST_POSES[turn] ?? REST_POSES[0]);
  };
}

/**
 * One `setRest` of a pose equal to the one recorded, then one `restOf`, as ui records the rest of an element at each
 * layout and the renderer's pick of two sizes reads it (spec 37, T21): the frozen copy the first read made is handed
 * out again.
 *
 * @returns One `setRest` and one `restOf`, and a check that the read handed out the first copy.
 */
export function equalRestFixture(): { call: () => void; sameCopy: () => boolean } {
  const world = createMockWorld();
  const entity = world.api.ecs.spawn(OWNER, [RestPose()]);
  const { setRest, restOf } = world.api.projection;
  const pose = REST_POSES[0];

  setRest(entity, RestPose, pose);

  const first = restOf(entity, RestPose);
  let last = first;

  return {
    call: (): void => {
      setRest(entity, RestPose, pose);
      last = restOf(entity, RestPose);
    },
    sameCopy: (): boolean => first !== undefined && last === first
  };
}
