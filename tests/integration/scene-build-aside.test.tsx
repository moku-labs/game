/**
 * @file Root integration — the next scene built aside (spec 31, F61 S2): flow, scenes, world, ui, renderer, assets
 * and time together. The real screen set on the fake page, over Pixi's own display objects (`drawn-helpers.ts`), on a
 * fake clock, with `scenes.buildMs: 1`; every board sprite's texture costs 1 ms of that clock, so the renderer makes
 * one board view a frame and the switch builds over several frames. The ward stays current, drawn and hit until the
 * commit, the board is hung in one frame, and the screen it ends on is the one a one-block switch ends on. An abort
 * in the middle of the build leaves the world as it stood. On a clock that runs on with every read, a big board panel
 * is made, laid out and applied by `ui` in parts (spec 33, slice A). The tree oracle checks every frame.
 */
import type { Assets, World } from "@moku-labs/game";
import { defineGame, Shape, Sprite, system, Transform, type } from "@moku-labs/game";
import { defineGameApp } from "@moku-labs/game/app";
import { commands, run } from "@moku-labs/game/control";
import { read, sources } from "@moku-labs/game/inspect";
import { fakeClock } from "@moku-labs/game/testing";
import * as pixi from "pixi.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { pagePause, pageStep } from "../../src/visual/page-script";
import { openPage, type Watched, watch } from "./drawn-helpers";

const { defineNode, defineFlow, defineFeature, defineScene, projection } = defineGame<{
  player: { n: number };
  session: Record<string, never>;
  assets: string;
  scenes: "ward" | "board";
  strings: Record<string, never>;
}>();

/** Both scene bundles hold no file. */
const MANIFEST: Assets.Manifest = {
  version: 2,
  bundles: {
    ward: { feature: "aside", tier: "lazy", mb: 0, files: [] },
    board: { feature: "aside", tier: "lazy", mb: 0, files: [] }
  }
};

/** The texture key of the board's cells: the test's provider charges 1 ms of the clock for each. */
const CELL = "board.cell";

/** The board's cells: six sprites, so the board builds over at least six frames. */
const CELLS = ["c1", "c2", "c3", "c4", "c5", "c6"] as const;

/** The ward's room: one rectangle in its own layer. */
const wardRoom = projection({
  name: "aside.wardRoom",
  layer: "room",
  from: () => ({ id: "room" }),
  view: () => [Transform({ x: 0, y: 0 }), Shape({ kind: "rect", w: 390, h: 844, fill: 0x9f_b7_b4 })]
});

/** The ward's HUD: a JSX root with the door to the board. */
const wardHud = projection({
  name: "aside.wardHud",
  layer: "ui",
  from: () => ({ id: "hud" }),
  view: () => (
    <column key="wardHud" style={{ width: 390, height: 844 }}>
      <button key="wardDoor" intent="board" style={{ width: 200, height: 80 }} />
    </column>
  )
});

/** The board's cells, in a layer the ward does not declare. */
const boardCells = projection({
  name: "aside.boardCells",
  layer: "cells",
  from: () => CELLS.map((id, index) => ({ id, x: 20 + index * 60 })),
  key: (cell: { id: string }) => cell.id,
  view: (cell: { id: string; x: number }) => [
    Transform({ x: cell.x, y: 400 }),
    Sprite({ texture: CELL, width: 50, height: 50 })
  ]
});

/** The board's panel as its view gets it: the rows under its button, as many as the player's `n`. */
type Panel = { id: string; rows: number };

/** The board's panel: a JSX root with the button a player taps first, and `n` rows of three elements under it. */
const boardPanel = projection({
  name: "aside.boardPanel",
  layer: "ui",
  from: (player: { n: number }): Panel => ({ id: "panel", rows: player.n }),
  view: (panel: Panel) => (
    <column key="boardPanel" style={{ width: 390, height: 844 }}>
      <button key="boardPlay" intent="back" style={{ width: 200, height: 80 }} />
      {Array.from({ length: panel.rows }, (_unused, index) => (
        <row key={`boardRow${index}`} style={{ width: 390, height: 12, gap: 4 }}>
          <stack key={`boardRow${index}a`} style={{ width: 12, height: 12 }} />
          <stack key={`boardRow${index}b`} style={{ width: 12, height: 12 }} />
        </row>
      ))}
    </column>
  )
});

/** The alpha the board's own system gives its cells: a value the spawn never writes. */
const SHADE = 0.5;

/** A system of the board alone, as a game's timer rings: it writes every cell's look, phase `animate`. */
const boardShade = system({
  name: "aside.boardShade",
  phase: "animate",
  query: [Sprite],
  scenes: ["board"],
  run: (rows, { world }) => {
    for (const [entity, sprite] of rows) {
      if (sprite.alpha !== SHADE) world.set(entity, Sprite, { alpha: SHADE });
    }
  }
});

/** The sprites `boardWatch` saw, one entry a run: what a game's system without `scenes` reads every frame. */
const watched: Array<readonly World.Entity[]> = [];

/** A system of every scene, as the game's orders.stage (F155): it lists the sprites it sees, phase `animate`. */
const boardWatch = system({
  name: "aside.boardWatch",
  phase: "animate",
  query: [Sprite],
  run: rows => {
    const seen: World.Entity[] = [];

    for (const [entity] of rows) seen.push(entity);
    watched.push(seen);
  }
});

const wardScene = defineScene("ward", {
  bundle: "ward",
  layers: { room: {} },
  projections: [wardRoom, wardHud]
});
const boardScene = defineScene("board", {
  bundle: "board",
  layers: { cells: {} },
  projections: [boardCells, boardPanel]
});
const ward = defineNode({
  scene: "ward",
  outcomes: { board: type() },
  rest: true,
  checkpoint: true
});
const board = defineNode({ scene: "board", outcomes: { back: type() }, rest: true });
const mainFlow = defineFlow("main", {
  nodes: { ward, board },
  start: "ward",
  edges: { ward: { board: "board" }, board: { back: "ward" } }
});
const asideFeature = defineFeature("aside", {
  scenes: [wardScene, boardScene],
  projections: [wardRoom, wardHud, boardCells, boardPanel],
  systems: [boardShade, boardWatch]
});

/** The projections of both scenes, by name. */
const NAMES = ["aside.wardRoom", "aside.wardHud", "aside.boardCells", "aside.boardPanel"] as const;

/** A display object as the test reads it. */
type Node = pixi.Container;

/** A running fixture: its app and its frame driver with the oracle. */
type Running = Watched & {
  app: ReturnType<ReturnType<typeof defineGameApp>["screen"]>["app"];
  /** The stage root of the page's Pixi application. */
  stage(): Node;
};

const running: Running[] = [];

afterEach(async () => {
  watched.length = 0;

  for (const fixture of running.splice(0)) {
    fixture.oracle.expectNoMissedFrame();
    await fixture.app.stop();
  }

  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/**
 * Starts the fixture on the ward, on a fake clock, and steps until the ward stands.
 *
 * @param options - How the fixture differs from the plain one.
 * @param options.rows - The rows of the board's panel, the player's `n`: none unless given.
 * @param options.stepMs - Milliseconds every read of the clock moves it on: 0, a clock that stands between frames,
 *   unless given.
 * @param options.leave - True for the engine's default veil over the scene being left; off unless given, so the stage
 *   of the build frames can be compared with the ward's (spec 33 A2).
 * @param options.holdMs - A floor on the swap (`leave.loader.holdMs`), with the default veil: none unless given.
 * @param options.standing - True for a clock the frames do not move, as the fake clock of a visual test's pixel leg
 *   (F86); the frames move it unless given.
 * @returns The running fixture, the ward drawn and its gate open.
 */
async function open(
  options: {
    rows?: number;
    stepMs?: number;
    leave?: boolean;
    holdMs?: number;
    standing?: boolean;
  } = {}
): Promise<Running> {
  const { rows = 0, stepMs = 0, leave = false, holdMs, standing = false } = options;
  const plainLeave = leave ? { buildMs: 1 } : { buildMs: 1, leave: false as const };
  const scenesConfig =
    holdMs === undefined ? plainLeave : { buildMs: 1, leave: { loader: { afterMs: 0, holdMs } } };
  const page = openPage();
  const clock = fakeClock(1000);
  const read = clock.now.bind(clock);

  // A clock that runs on with every read: the building budget of a frame runs out after a known number of reads.
  clock.now = (): number => {
    const moment = read();

    clock.set(moment + stepMs);

    return moment;
  };
  const cell = new pixi.Texture({ source: new pixi.TextureSource({ width: 64, height: 64 }) });
  const { app } = defineGameApp({
    flow: mainFlow,
    safeNode: "ward",
    player: { n: rows },
    session: {},
    // A 390 x 844 page at scale 1: a view's reference size is its size in pixels.
    referenceSide: 390,
    referenceLong: 844,
    features: [asideFeature],
    pluginConfigs: {
      log: { mode: "test" },
      flow: { holdMs: 0 },
      scenes: scenesConfig
    }
  }).screen({ manifest: MANIFEST, renderer: page.renderer, clock });

  await app.start();
  // Each board cell costs 1 ms of the frame: with `buildMs: 1` the renderer makes one of them a frame.
  app.renderer.sync.textures.provide(key => {
    if (key !== CELL) return undefined;

    clock.advance(1);

    return cell as never;
  });
  app.flow.run().catch(() => undefined);

  const fixture: Running = {
    ...watch(app, page, standing ? undefined : clock),
    app,
    stage: () => page.stage.last().stage
  };

  running.push(fixture);
  await arrive(fixture, "ward");
  await fixture.frames(5);

  return fixture;
}

/**
 * Steps frames until the flow rests at a node with its gate open: a live switch opens it after the commit.
 *
 * @param fixture - The running fixture.
 * @param path - The path of the rest node.
 */
async function arrive(fixture: Running, path: string): Promise<void> {
  const { flow } = fixture.app;

  for (let frame = 0; frame < 120; frame += 1) {
    if (flow.state().path === path && flow.gate.state().open) return;
    await fixture.frames(1);
  }

  throw new Error(`The flow did not rest at "${path}".`);
}

/**
 * The Pixi tree under a node, one line per node, the entity numbers of the labels left out: what the player sees and
 * how it is nested.
 *
 * @param node - The node.
 * @param depth - Its depth.
 * @returns The lines.
 */
function describeTree(node: Node, depth = 0): string[] {
  // A label Pixi leaves unset reads `null`.
  const label = String(node.label ?? "").replaceAll(/#\d+/g, "#");
  const line = `${" ".repeat(depth)}${node.constructor.name} ${label} ${node.x},${node.y} z${node.zIndex} a${node.alpha} ${node.visible ? "shown" : "hidden"}`;

  return [line, ...node.children.flatMap(child => describeTree(child, depth + 1))];
}

/**
 * Tells whether an entity's display object hangs in the stage.
 *
 * @param fixture - The running fixture.
 * @param entity - The entity.
 * @returns True when the stage root is one of its ancestors.
 */
function onStage(fixture: Running, entity: World.Entity): boolean {
  const root = fixture.stage();
  let node = fixture.app.renderer.sync.displayOf(entity) as Node | undefined;

  while (node !== undefined && node !== null) {
    if (node === root) return true;
    node = node.parent ?? undefined;
  }

  return false;
}

/**
 * The board's cell entities, building or mounted.
 *
 * @param fixture - The running fixture.
 * @returns The entities, in key order.
 */
function cellsOf(fixture: Running): readonly World.Entity[] {
  return fixture.app.world.projection.entitiesOf("aside.boardCells");
}

/**
 * Switches from the ward to the board and steps until the commit, recording each build frame.
 *
 * @param fixture - The running fixture, at the ward.
 * @param most - The most frames the build may take.
 * @returns What every frame before the commit showed.
 */
async function switchToBoard(fixture: Running, most = 120) {
  const { app } = fixture;
  const frames: Array<{ current: string | undefined; tree: string[]; cellsOnStage: number }> = [];

  expect(app.flow.gate.answer({ intent: "board" })).toBe(true);

  for (let frame = 0; frame < most && app.scenes.current() !== "board"; frame += 1) {
    await fixture.frames(1);

    if (app.scenes.current() === "board") break;

    frames.push({
      current: app.scenes.current(),
      tree: describeTree(fixture.stage()),
      cellsOnStage: cellsOf(fixture).filter(entity => onStage(fixture, entity)).length
    });
  }

  expect(app.scenes.current()).toBe("board");

  return frames;
}

/**
 * Tells whether the picture of a scene being left hangs on the stage now, last, above the root.
 *
 * @param fixture - The running fixture.
 * @returns True while the veil is up.
 */
function veiled(fixture: Running): boolean {
  return fixture.stage().children.at(-1)?.label === "renderer.leave";
}

describe("the next scene built aside, across the engine", () => {
  // Bug: the board is drawn, current or hit before it is whole (the jank and the flash this change exists for), it
  // hangs in pieces over several frames, or a build does not end in the same screen as a one-block switch.
  it("builds over several frames with the ward current and drawn, swaps in one frame, and ends as a one-block switch", async () => {
    vi.stubGlobal("__MOKU_GAME_DEV__", true);

    const aside = await open();
    const wardTree = describeTree(aside.stage());
    const built = await switchToBoard(aside);

    // Several frames, the ward current and drawn as it was, no board view on the stage, no tap on the board.
    expect(built.length).toBeGreaterThanOrEqual(CELLS.length);
    expect(built.every(frame => frame.current === "ward")).toBe(true);
    expect(built.every(frame => frame.cellsOnStage === 0)).toBe(true);
    expect(built.filter(frame => frame.tree.join("\n") !== wardTree.join("\n"))).toEqual([]);

    // The commit frame: the board is current, nothing of it is hung yet; the swap frame hangs all of it at once.
    expect(cellsOf(aside).filter(entity => onStage(aside, entity))).toEqual([]);
    await aside.frames(1);
    expect(cellsOf(aside).filter(entity => onStage(aside, entity))).toHaveLength(CELLS.length);
    expect(onStage(aside, aside.app.ui.find("boardPlay") ?? 0)).toBe(true);

    // The one-block switch of the same game: the world refuses the build, as for a projection on other layer rules.
    const oneBlock = await open();

    vi.spyOn(oneBlock.app.world.projection, "build").mockReturnValue(false);
    oneBlock.app.flow.gate.answer({ intent: "board" });
    await arrive(oneBlock, "board");
    await arrive(aside, "board");
    await aside.frames(30);
    await oneBlock.frames(30);

    expect(aside.app.ui.tree()).toEqual(oneBlock.app.ui.tree());
    expect(describeTree(aside.stage())).toEqual(describeTree(oneBlock.stage()));
    // The dev check of the renderer stayed silent through the build.
    expect(
      aside.app.log.trace().filter(entry => entry.event === "renderer:building-drawn")
    ).toEqual([]);
  });

  // Bug (F155): a game's system without `scenes` sees the board's views arrive over the build frames, before the
  // commit, and marks the board as seen before it is drawn.
  it("hides the board from a feature's system until the commit, then shows it whole in one frame", async () => {
    const aside = await open();

    watched.length = 0;

    const { app } = aside;
    const cellsSeen = (seen: readonly World.Entity[]): number =>
      seen.filter(entity => cellsOf(aside).includes(entity)).length;

    expect(app.flow.gate.answer({ intent: "board" })).toBe(true);

    const before: number[] = [];

    for (let frame = 0; frame < 120 && app.scenes.current() !== "board"; frame += 1) {
      await aside.frames(1);
      if (app.scenes.current() !== "board")
        before.push(...watched.splice(0).map(seen => cellsSeen(seen)));
    }

    // The build spawned its cells in the first frames: the system ran through them and saw none.
    expect(app.world.projection.isBuilding(cellsOf(aside)[0] ?? 0)).toBe(false);
    expect(before.length).toBeGreaterThanOrEqual(CELLS.length);
    expect(before.every(count => count === 0)).toBe(true);

    // From the first run after the commit, every cell at once.
    watched.length = 0;
    await aside.frames(1);
    expect(watched.map(seen => cellsSeen(seen))).toEqual([CELLS.length]);
  });

  // The engine's own systems still lay the build out and draw it: an engine system sees what a feature's does not.
  it("lets an engine system see the board while it is built aside", async () => {
    const aside = await open();
    const engineSeen: number[] = [];
    const off = aside.app.world.ecs.system(
      system({
        name: "test.engineWatch",
        phase: "animate",
        query: [Sprite],
        run: rows => {
          let cells = 0;

          for (const [entity] of rows) {
            if (aside.app.world.projection.isBuilding(entity)) cells += 1;
          }

          engineSeen.push(cells);
        }
      })
    );

    await switchToBoard(aside);
    off();

    expect(Math.max(...engineSeen)).toBeGreaterThan(0);
  });

  // Bug (F156): in the pixel leg of a visual test the page's fake clock stands, so a floor on the swap counted on the
  // clock never passed: an `answer` that switches the scene waited for a commit that never came, and did not settle.
  it("settles the pixel leg's answer step over a floor on a standing clock, after holdMs of stepped frames", async () => {
    vi.stubGlobal("__MOKU_GAME_DEV__", true);

    const holdMs = 260;
    const aside = await open({ holdMs, standing: true });
    const { app } = aside;
    const startedAt = app.time.snapshot().elapsed;
    let committedAt: number | undefined;
    const off = app.time.onFrame("signals", time => {
      if (committedAt === undefined && app.scenes.current() === "board") committedAt = time.elapsed;
    });

    vi.stubGlobal("game", app);
    vi.stubGlobal("doors", { run, commands, read, sources });
    vi.stubGlobal("requestAnimationFrame", (callback: (time: number) => void) => {
      setTimeout(() => callback(0), 0);

      return 0;
    });

    const answered = await pageStep({
      test: "ward-to-board",
      where: "step 1 (answer)",
      name: "answer",
      input: { intent: "board" },
      settleFrames: 120
    });

    off();
    expect(answered).toEqual({ ok: true, value: undefined });
    expect(app.flow.state().path).toBe("board");
    // The floor held the swap for holdMs of game time, not one frame less.
    expect((committedAt ?? 0) - startedAt).toBeGreaterThanOrEqual(holdMs);
  });

  // Bug: the coming scene is drawn before any of its systems ran, so its first frame shows the values its views were
  // spawned with (a game's timer ring whole for one frame, found on the A26 as a reading of the world).
  it("draws the board for the first time after its own systems ran on it", async () => {
    const aside = await open();

    await switchToBoard(aside);

    let first: readonly number[] | undefined;

    for (let frame = 0; frame < 10 && first === undefined; frame += 1) {
      const shown = cellsOf(aside).filter(entity => onStage(aside, entity));

      if (shown.length > 0) {
        first = shown.map(entity => (aside.app.renderer.sync.displayOf(entity) as Node).alpha);
      } else {
        await aside.frames(1);
      }
    }

    expect(first).toEqual(CELLS.map(() => SHADE));
  });

  // Bug: the board's panel is diffed, laid out or applied whole in one frame of the build (the long frame of a
  // switch), or a switch built in parts ends in another screen than a one-block switch.
  it("builds a big panel in parts on a clock that runs with every read, and ends as a one-block switch", async () => {
    const aside = await open({ rows: 40, stepMs: 1 });
    const { app } = aside;
    const madeIn: number[] = [];
    const adopt = app.world.projection.adopt;

    vi.spyOn(app.world.projection, "adopt").mockImplementation(entity => {
      madeIn.push(app.time.snapshot().frame);
      adopt(entity);
    });

    const wardTree = describeTree(aside.stage());
    // The renderer makes one held view a frame on this clock: the board's 128 views take that many frames.
    const built = await switchToBoard(aside, 300);

    // The panel's 122 elements came over several frames, the ward current and drawn as it was all along.
    expect(madeIn).toHaveLength(122);
    expect(new Set(madeIn).size).toBeGreaterThanOrEqual(3);
    expect(built.every(frame => frame.current === "ward")).toBe(true);
    expect(built.every(frame => frame.cellsOnStage === 0)).toBe(true);
    expect(built.filter(frame => frame.tree.join("\n") !== wardTree.join("\n"))).toEqual([]);

    const oneBlock = await open({ rows: 40, stepMs: 1 });

    vi.spyOn(oneBlock.app.world.projection, "build").mockReturnValue(false);
    oneBlock.app.flow.gate.answer({ intent: "board" });
    await arrive(oneBlock, "board");
    await arrive(aside, "board");
    await aside.frames(30);
    await oneBlock.frames(30);

    expect(aside.app.ui.tree()).toEqual(oneBlock.app.ui.tree());
    expect(aside.app.renderer.stats().views).toEqual(oneBlock.app.renderer.stats().views);
  });

  // Bug: a tap during the build lands on a view of the coming scene, which is not drawn.
  it("hits the ward's door under the board's button until the commit, and the button after it", async () => {
    const fixture = await open();
    const { app } = fixture;
    const door = app.ui.find("wardDoor") ?? 0;

    app.flow.gate.answer({ intent: "board" });
    await fixture.frames(2);

    const during = app.renderer.sync.hitAll(100, 40);

    expect(app.scenes.current()).toBe("ward");
    expect(during).toContain(door);
    expect(during.filter(entity => app.world.projection.isBuilding(entity))).toEqual([]);

    await arrive(fixture, "board");
    await fixture.frames(1);

    expect(app.renderer.sync.hitAll(100, 40)).toContain(app.ui.find("boardPlay"));
  });

  // Bug: an abort in the middle of the build (a restore) leaves the board's entities or views behind, keeps its
  // layers, its mounted list or its bundles held, or moves the ward.
  it("an abort in the middle of the build leaves the world as it stood", async () => {
    const fixture = await open();
    const { app } = fixture;
    const coming = vi.spyOn(app.assets, "sceneComing");
    const named = vi.spyOn(app.assets, "sceneBundles");
    const bookmark = app.flow.bookmark();
    const before = {
      entities: app.world.ecs.count(),
      tree: app.ui.tree(),
      views: app.renderer.stats().views,
      layers: app.world.projection.layers(),
      mounted: NAMES.map(name => app.world.projection.entitiesOf(name).length),
      stage: describeTree(fixture.stage())
    };

    app.flow.gate.answer({ intent: "board" });
    await fixture.frames(3);

    const building = cellsOf(fixture);

    expect(app.scenes.current()).toBe("ward");
    expect(building).toHaveLength(CELLS.length);

    await app.flow.restore(bookmark);
    await arrive(fixture, "ward");
    await fixture.frames(5);

    expect({
      entities: app.world.ecs.count(),
      tree: app.ui.tree(),
      views: app.renderer.stats().views,
      layers: app.world.projection.layers(),
      mounted: NAMES.map(name => app.world.projection.entitiesOf(name).length),
      stage: describeTree(fixture.stage())
    }).toEqual(before);
    expect(app.scenes.current()).toBe("ward");
    expect(building.filter(entity => app.world.ecs.ownerOf(entity) !== undefined)).toEqual([]);
    expect(building.filter(entity => app.renderer.sync.displayOf(entity) !== undefined)).toEqual(
      []
    );
    expect(coming.mock.calls).toEqual([[["board"]], [[]]]);
    expect(named).not.toHaveBeenCalled();
  });

  // Bug: the default veil is missing from frames of the build (the player sees no answer while the board is made), or
  // stays over the board after the commit.
  it("keeps the default veil up through every build frame and takes it off after the commit", async () => {
    const fixture = await open({ leave: true });
    const { app } = fixture;
    const during: boolean[] = [];

    app.flow.gate.answer({ intent: "board" });

    for (let frame = 0; frame < 120 && app.scenes.current() !== "board"; frame += 1) {
      await fixture.frames(1);
      if (app.scenes.current() !== "board") during.push(veiled(fixture));
    }

    expect(during.length).toBeGreaterThanOrEqual(CELLS.length);
    expect(during.every(Boolean)).toBe(true);

    await arrive(fixture, "board");
    await fixture.frames(Math.ceil(150 / 16) + 1);

    expect(veiled(fixture)).toBe(false);
  });

  // Bug: an abort in the middle of the build (a restore) leaves the veil over the ward.
  it("takes the default veil off at an abort in the middle of the build", async () => {
    const fixture = await open({ leave: true });
    const { app } = fixture;
    const bookmark = app.flow.bookmark();

    app.flow.gate.answer({ intent: "board" });
    await fixture.frames(3);

    expect([app.scenes.current(), veiled(fixture)]).toEqual(["ward", true]);

    await app.flow.restore(bookmark);
    await arrive(fixture, "ward");
    await fixture.frames(1);

    expect(veiled(fixture)).toBe(false);
  });
});

describe("the hold of a visual test's pixel leg over a veil still fading out (F301)", () => {
  // Bug: the leg holds the game while the veil of the page's last switch still fades out; under the hold the clock
  // stands, the veil steps on the clock, so it stays over every picture of the test, the board drawn darker.
  it("takes the veil off at the hold, and no stepped frame after it brings it back", async () => {
    vi.stubGlobal("__MOKU_GAME_DEV__", true);

    const fixture = await open({ leave: true });
    const { app } = fixture;

    app.flow.gate.answer({ intent: "board" });
    await arrive(fixture, "board");
    await fixture.frames(1);

    // The page rests at the board's gate, the veil a frame into its fade-out of 150 ms.
    expect(veiled(fixture)).toBe(true);

    vi.stubGlobal("game", app);
    vi.stubGlobal("doors", { run, commands, read, sources });
    vi.stubGlobal("requestAnimationFrame", (callback: (time: number) => void) => {
      setTimeout(() => callback(0), 0);

      return 0;
    });

    const held = await pagePause({ test: "board", where: "the start", startMs: 1000 });
    const stepped = await pageStep({
      test: "board",
      where: "step 1 (step)",
      name: "step",
      input: { frames: 30 },
      settleFrames: 120
    });

    expect([held, stepped]).toEqual([
      { ok: true, value: 1000 },
      { ok: true, value: undefined }
    ]);
    expect(veiled(fixture)).toBe(false);
  });
});
