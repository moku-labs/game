/**
 * @file assets plugin — a `release: "leave"` bundle the release of a rest finds drawn goes once nothing draws it, not
 * at the next rest (F295, A Memory Missing's album). The album is a sub-flow of its own feature over the board: its
 * entry loads `album.card` through the `load` effect and rests; the card is drawn by the board scene's root while
 * the session says the album is open, and it fades out for 600 ms when it closes. Closing the album enters the board's
 * rest node, whose load stage runs the release the album's rest marked: the card still plays its fade, so the bundle
 * is drawn and stays. The board then stands still: no tap, no other rest.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createApp,
  createPlugin,
  defineGame,
  defineMotion,
  defineScene,
  exit,
  flattenFeatures,
  projection,
  screen,
  type
} from "../../../../index";
import { installFakeDom } from "../../../renderer/__tests__/fake-dom";
import { createFakePixi, FakeTexture } from "../../../renderer/__tests__/fake-pixi";
import { Exiting } from "../../../world/ecs/define";
import { load } from "../../bundles";
import { assetsPlugin } from "../../index";
import type { Events, Manifest } from "../../types";
import { createFakeIo } from "../unit/mock-assets";

type Session = { album: boolean };

const { defineNode, defineFlow, defineFeature } = defineGame<{
  player: { visits: number };
  session: Session;
  assets: string;
  strings: Record<string, unknown>;
}>();

/** The board's own bundle, and the album's card: lazy, of the feature `album`, released on leave. */
const manifest: Manifest = {
  version: 2,
  bundles: {
    board: { feature: "board", tier: "scene", mb: 0, files: [] },
    "album.card": {
      feature: "album",
      tier: "lazy",
      release: "leave",
      mb: 0.5,
      files: [{ key: "album.card", path: "album/card.webp", width: 64, height: 64, mb: 0.5 }]
    }
  }
};

/** The card fades out for 600 ms when the album closes, as the album sheet does. */
const fadeOut = defineMotion({
  states: { gone: { Transform: { scale: 0.9 } } },
  transition: { ms: 600 },
  on: { exit: "gone" }
});

/** The board's root: the card shows while the album is open. */
const boardRoot = projection({
  name: "board.root",
  layer: "cells",
  from: (_player: unknown, session: { album?: boolean }) => ({
    id: "board",
    album: session.album === true
  }),
  view: (item: { album: boolean }) => (
    <stack key="boardRoot" style={{ width: 1080, height: 1920 }}>
      {item.album ? (
        <image
          key="card"
          texture="album.card"
          motion={fadeOut}
          style={{ width: 400, height: 400 }}
        />
      ) : undefined}
    </stack>
  )
});

const boardScene = defineScene("board", {
  bundle: "board",
  layers: { cells: {} },
  projections: [boardRoot]
});

// The album: its entry loads the card and opens the sheet, the sheet rests, `close` shuts it and leaves the flow.
const enter = defineNode({
  outcomes: { shown: type() },
  run: async ({ fx, session, out }) => {
    await fx(load("album.card"));
    session.album = true;

    return out.shown();
  }
});
const sheet = defineNode({ rest: true, outcomes: { close: type() } });
const shut = defineNode({
  outcomes: { done: type() },
  run: ({ session, out }) => {
    session.album = false;

    return out.done();
  }
});
const albumFlow = defineFlow("album.sheet", {
  nodes: { enter, sheet, shut },
  start: "enter",
  outcomes: { closed: type() },
  edges: { enter: { shown: "sheet" }, sheet: { close: "shut" }, shut: { done: exit("closed") } }
});
const board = defineNode({ rest: true, scene: "board", outcomes: { open: type() } });
const boardFlow = defineFlow("board.main", {
  nodes: { board, album: albumFlow },
  start: "board",
  outcomes: {},
  edges: { board: { open: "album" }, album: { closed: "board" } }
});
const albumFeature = defineFeature("album", { flows: [albumFlow] });
const boardFeature = defineFeature("board", {
  features: [albumFeature],
  flows: [boardFlow],
  scenes: [boardScene],
  projections: [boardRoot],
  strings: { en: {} }
});

/** Every unload of the game's bundles, `name:reason`, in order. */
const unloads: string[] = [];

const probePlugin = createPlugin("leaveRestDrawnProbe", {
  depends: [assetsPlugin],
  hooks: () => ({
    "assets:bundle-unloaded": ({ bundle, reason }: Events["assets:bundle-unloaded"]) => {
      unloads.push(`${bundle}:${reason}`);
    }
  })
});

const running: Array<{ stop(): Promise<void> }> = [];

afterEach(async () => {
  for (const app of running.splice(0)) await app.stop();
  unloads.length = 0;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/**
 * Starts the game on the board, drawing on the fake page, and steps it to the board's rest.
 *
 * @returns The app, the frame driver and whether anything still plays its exit.
 */
async function startBoard() {
  installFakeDom({ width: 1080, height: 1920 });

  const pixi = createFakePixi();
  const app = createApp({
    plugins: [...screen, probePlugin, ...flattenFeatures([boardFeature])],
    pluginConfigs: {
      assets: { manifest, io: createFakeIo() },
      flow: { mainFlow: boardFlow },
      i18n: { locale: "en", fallback: "en" },
      model: { initialPlayer: { visits: 0 }, initialSession: { album: false }, seed: 1 },
      renderer: { mount: "#game", loadPixi: () => Promise.resolve(pixi.module) }
    }
  });

  await app.start();
  running.push(app);
  app.renderer.sync.textures.provide(() => new FakeTexture({}) as never);
  app.flow.run().catch(() => undefined);

  /**
   * Steps frames of 16 ms, the runner given its turn before each.
   *
   * @param count - How many.
   */
  const frames = async (count: number): Promise<void> => {
    for (let frame = 1; frame <= count; frame += 1) {
      for (let turn = 0; turn < 80; turn += 1) await Promise.resolve();
      app.time.step(16);
    }
  };

  await frames(12);
  expect(app.flow.state().path).toBe("board");

  return {
    app,
    frames,
    leaving: (): boolean => [...app.world.ecs.query(Exiting)].length > 0
  };
}

describe("a leave bundle the release of a rest finds drawn (F295)", () => {
  // Bug (A Memory Missing, the album over the board): the card pictures of a closed sheet stayed loaded on the still
  // board until the player's next tap, and the next pack loaded on top of them, near the iPhone's 250 MB.
  it("goes within one frame of the end of the exit, with no other rest", async () => {
    const { app, frames, leaving } = await startBoard();

    expect(app.flow.gate.answer({ intent: "open" })).toBe(true);
    await frames(12);
    expect(app.flow.state().path).toBe("album/sheet");
    expect(app.assets.isLoaded("album.card")).toBe(true);

    // The sheet closes: the board's rest releases while the card still fades out over it, so the card stays.
    expect(app.flow.gate.answer({ intent: "close" })).toBe(true);
    await frames(2);
    expect(app.flow.state().path).toBe("board");
    expect(leaving()).toBe(true);
    expect(app.assets.isLoaded("album.card")).toBe(true);

    // The board stands still: the frame the fade ends, the card's view goes, and the bundle with it a frame later.
    let frame = 0;

    while (leaving() && frame < 120) {
      await frames(1);
      frame += 1;
    }

    expect(leaving()).toBe(false);
    await frames(1);

    expect(app.assets.isLoaded("album.card")).toBe(false);
    expect(unloads).toEqual(["album.card:leave"]);
    expect(app.flow.state().path).toBe("board");
  });
});
