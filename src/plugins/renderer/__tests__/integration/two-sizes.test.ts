/**
 * @file renderer plugin — two sizes of one picture through the real renderer (spec 37, change 2026-11-30-two-sizes
 * T10 and T11b, the renderer half): flow, scenes, world, assets and the renderer on the fake page and the fake Pixi.
 * The assets plugin makes its textures through `renderer.sync.textures.create`, so the small copy of the bow carries
 * its `pair` and the renderer picks. The board draws two items of the bow at 42 units; an open window draws it at 128.
 * The fetches of the io wait for the test while it gates them.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp, defineGame, projection, screen, type } from "../../../../index";
import { createFakeIo, type FakeIo } from "../../../assets/__tests__/unit/mock-assets";
import type { Manifest, ManifestFile } from "../../../assets/types";
import { defineScene } from "../../../scenes/define";
import type { Entity } from "../../../world/types";
import { Sprite, Transform } from "../../components";
import type { Api as RendererApi } from "../../types";
import { installFakeDom } from "../fake-dom";
import { createFakePixi, type FakeSprite } from "../fake-pixi";

type Session = { open: boolean };

const { defineNode, defineFlow, defineFeature } = defineGame<{
  player: Record<string, never>;
  session: Session;
  assets: string;
  strings: Record<string, unknown>;
}>();

/** The bow's key and the key of its large copy. */
const BOW = "board.items.bow";
const BOW_LARGE = "board.items.bow#large";

/** The bow, drawn 42 units on the board and 128 in its window. */
const BOW_FILE: ManifestFile = {
  key: BOW,
  path: "board/board.items.bow-0a1b2c3d4e.webp",
  width: 128,
  height: 128,
  mb: 0.061,
  drawn: 42,
  drawnLarge: 128
};

/** Its large copy, loose in `board@large`. */
const BOW_LARGE_FILE: ManifestFile = {
  key: BOW_LARGE,
  path: "board@large/board.items.bow~large-5f6e7d8c9b.webp",
  width: 128,
  height: 128,
  mb: 0.141,
  drawn: 128
};

/** The packed manifest: the board, its large copies, and a filler that takes the budget over. */
const MANIFEST: Manifest = {
  version: 2,
  bundles: {
    board: { feature: "board", tier: "scene", mb: 0.061, files: [BOW_FILE] },
    "board@large": {
      feature: "board",
      tier: "lazy",
      release: "leave",
      mb: 0.141,
      files: [BOW_LARGE_FILE]
    },
    filler: { feature: "board", tier: "lazy", mb: 0.5, files: [] }
  }
};

/** The board's items: two bows at 42 units. */
const boardItems = projection({
  name: "board.items",
  layer: "items",
  from: () => [{ id: "a" }, { id: "b" }],
  key: (item: { id: string }) => item.id,
  view: (item: { id: string }) => [
    Transform({ x: item.id === "a" ? 100 : 200, y: 400 }),
    Sprite({ texture: BOW, width: 42, height: 42 })
  ]
});

/** The item window: the bow at 128 units while the window is open. */
const itemWindow = projection({
  name: "board.window",
  layer: "window",
  from: (_player: unknown, session: Session) => (session.open ? [{ id: "bow" }] : []),
  key: (item: { id: string }) => item.id,
  view: () => [Transform({ x: 540, y: 960 }), Sprite({ texture: BOW, width: 128, height: 128 })]
});

/**
 * The board game: the board rests, "open" commits the open window through a transit node and rests at the window,
 * "close" commits the closed one and rests on the board again.
 *
 * @param namesLarge - The board scene names `board@large` while a window is open; else only `app.assets.load` does.
 * @returns The feature and its main flow.
 */
function boardGame(namesLarge: boolean) {
  const board = defineNode({ rest: true, scene: "board", outcomes: { open: type() } });
  const toWindow = defineNode({
    outcomes: { shown: type() },
    run: ({ session, out }) => {
      session.open = true;

      return out.shown();
    }
  });
  const window = defineNode({ rest: true, outcomes: { close: type() } });
  const toBoard = defineNode({
    outcomes: { closed: type() },
    run: ({ session, out }) => {
      session.open = false;

      return out.closed();
    }
  });
  const main = defineFlow("main", {
    nodes: { board, toWindow, window, toBoard },
    start: "board",
    outcomes: {},
    edges: {
      board: { open: "toWindow" },
      toWindow: { shown: "window" },
      window: { close: "toBoard" },
      toBoard: { closed: "board" }
    }
  });
  const feature = defineFeature("board", {
    flows: [main],
    projections: [boardItems, itemWindow],
    scenes: [
      defineScene("board", {
        bundle: "board",
        bundles: ({ session }) => (namesLarge && (session as Session).open ? ["board@large"] : []),
        layers: { items: {}, window: {} },
        projections: [boardItems, itemWindow]
      })
    ]
  });

  return { feature, main };
}

const running: Array<{ stop(): Promise<void> }> = [];

afterEach(async () => {
  for (const app of running.splice(0)) await app.stop();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/**
 * Starts the board game drawn on the fake page, its io making its textures through the renderer.
 *
 * @param namesLarge - The board scene names `board@large` while a window is open.
 * @param budgetMb - The texture budget.
 * @returns The app, its io, a frame driver and readers of what the views draw.
 */
async function startBoard(namesLarge: boolean, budgetMb = 192) {
  installFakeDom({ width: 1080, height: 1920 });

  const pixi = createFakePixi();
  const game = boardGame(namesLarge);
  const fake = createFakeIo();
  const renderer: { api: RendererApi | undefined } = { api: undefined };
  const textures = (): RendererApi["sync"]["textures"] => {
    if (renderer.api === undefined) throw new Error("no renderer yet");

    return renderer.api.sync.textures;
  };
  const io: FakeIo = {
    ...fake,
    createTexture: (image, options) => textures().create(image, options),
    sliceTexture: (page, frame, options) => textures().slice(page, frame, options),
    destroyTexture: texture => textures().destroy(texture)
  };
  const app = createApp({
    plugins: [...screen, game.feature],
    pluginConfigs: {
      flow: { mainFlow: game.main },
      model: { initialPlayer: {}, initialSession: { open: false }, seed: 1 },
      assets: { manifest: MANIFEST, io, textureBudgetMb: budgetMb },
      renderer: { mount: "#game", warm: 0, loadPixi: () => Promise.resolve(pixi.module) }
    }
  });

  renderer.api = app.renderer;
  await app.start();
  running.push(app);
  app.flow.run().catch(() => undefined);

  /**
   * Steps frames of 16 ms, the runner given its turn before each.
   *
   * @param count - How many.
   */
  const frames = async (count: number): Promise<void> => {
    for (let frame = 0; frame < count; frame += 1) {
      for (let turn = 0; turn < 80; turn += 1) await Promise.resolve();
      app.time.step(16);
    }
  };

  await frames(10);

  const views = (name: string): readonly Entity[] => app.world.projection.entitiesOf(name);

  return { app, io: fake, frames, views };
}

/**
 * The texture the sprite of a view draws.
 *
 * @param app - The running app.
 * @param app.renderer - Its renderer.
 * @param entity - The entity of the view.
 * @returns The texture of its sprite, or `undefined` without a view.
 */
function textureOf(app: { renderer: RendererApi }, entity: Entity | undefined): unknown {
  if (entity === undefined) return undefined;

  return (app.renderer.sync.displayOf(entity) as FakeSprite | undefined)?.texture;
}

describe("T10: two sizes through the real renderer (R5, R8)", () => {
  // Bug caught: the board's items want the large copies too and hold `board@large`, the window keeps the small copy
  // once the large one loaded, or the large copy outlives the window because a view stays tracked under its key.
  it("draws the board small and the window large, and lets board@large go at the rest after the close", async () => {
    const { app, frames, views } = await startBoard(true);
    const textures = app.renderer.sync.textures;
    const [itemA, itemB] = views("board.items");
    const small = app.assets.texture(BOW);

    expect(small).toBeDefined();
    expect(textureOf(app, itemA)).toBe(small);
    expect(textureOf(app, itemB)).toBe(small);
    expect(textures.used([BOW_LARGE])).toBe(false);

    expect(app.flow.gate.answer({ intent: "open" })).toBe(true);
    await frames(4);

    const [window] = views("board.window");
    const large = app.assets.texture(BOW_LARGE);

    expect(app.flow.state().path).toBe("window");
    expect(large).toBeDefined();
    expect(textureOf(app, window)).toBe(large);
    expect(textureOf(app, itemA)).toBe(small);
    expect(textures.used([BOW_LARGE])).toBe(true);

    // Close and come to rest: the window's view goes, and with it the last user of the large copy.
    expect(app.flow.gate.answer({ intent: "close" })).toBe(true);
    await frames(40);

    expect(app.flow.state().path).toBe("board");
    expect(textures.used([BOW_LARGE])).toBe(false);
    expect(app.assets.isLoaded("board@large")).toBe(false);
    expect(textureOf(app, itemA)).toBe(small);
    expect(textureOf(app, itemB)).toBe(small);
  });

  // Bug caught: the window's large copy is not tracked, so a budget pass over budget takes `board@large`, which no
  // scene names, from under the open window.
  it("keeps board@large while the window draws its large copy, against a budget pass over budget", async () => {
    const { app, frames, views } = await startBoard(false, 0.3);
    const textures = app.renderer.sync.textures;

    // The window opens drawing the small copy, then the game loads the large copies without a scene naming them.
    expect(app.flow.gate.answer({ intent: "open" })).toBe(true);
    await frames(4);
    expect(textures.used([BOW_LARGE])).toBe(true);
    await app.assets.load("board@large");
    await frames(2);

    const [window] = views("board.window");
    const large = app.assets.texture(BOW_LARGE);

    expect(textureOf(app, window)).toBe(large);

    // Over budget: board@large is named by no scene, only the window's view holds it.
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await app.assets.load("filler");
    await frames(2);

    expect(app.assets.isLoaded("board@large")).toBe(true);
    expect(textureOf(app, window)).toBe(large);
  });
});

describe("T11b, the renderer half: the window draws the small copy until board@large lands", () => {
  // Bug caught: the window's image shows the magenta placeholder, or nothing, in the frame after the commit while its
  // large copy loads, or keeps the small copy after the load.
  it("draws the window's image from the small copy in the frame after the commit, then from the large one", async () => {
    const { app, io, frames, views } = await startBoard(true);
    const small = app.assets.texture(BOW);

    io.control.gated = true;
    expect(app.flow.gate.answer({ intent: "open" })).toBe(true);
    await frames(1);

    const [window] = views("board.window");

    expect(app.model.store.snapshot().session).toEqual({ open: true });
    expect(io.held.map(entry => entry.url)).toEqual([`/${BOW_LARGE_FILE.path}`]);
    expect(textureOf(app, window)).toBe(small);

    io.releaseAll();
    await frames(4);

    expect(app.flow.state().path).toBe("window");
    expect(textureOf(app, window)).toBe(app.assets.texture(BOW_LARGE));
  });
});
