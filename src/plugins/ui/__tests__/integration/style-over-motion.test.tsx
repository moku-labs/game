/**
 * @file ui plugin — a style written again keeps what a motion left (F-STYLE-OVER-MOTION, A Memory Missing's album
 * reveal). A full-screen touchable hold panel of style alpha 0.02 was faded to 0 by a tween; a viewport resize wrote
 * its style `Shape` whole again, the panel came back at 0.02 and took every tap. A `view.set` of the visual in a
 * motion's `enter` was also written over by the style's first write. A small game on the fake page.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createApp,
  defineComponent,
  defineGame,
  defineScene,
  projection,
  Shape,
  screen,
  type
} from "../../../../index";
import type { Manifest } from "../../../assets/types";
import type { CompiledMessages } from "../../../i18n/types";
import { type FakeDom, installFakeDom } from "../../../renderer/__tests__/fake-dom";
import { createFakePixi, FakeTexture } from "../../../renderer/__tests__/fake-pixi";
import type { ViewHandle } from "../../../world/projection/types";

const { defineNode, defineFlow, defineFeature } = defineGame<{
  player: { visits: number };
  session: { visits: number };
  assets: string;
  strings: { "hold.title": Record<string, never> };
}>();

/** The one scene bundle, with no files to fetch. */
const manifest: Manifest = {
  version: 2,
  bundles: { window: { feature: "hold", tier: "lazy", mb: 0, files: [] } }
};

/** The one compiled locale. */
const english: CompiledMessages = { "hold.title": () => [{ kind: "text", text: "hold" }] };

/**
 * The hold panel's enter: it fades the panel out, as the game's tween at the end of its intro did.
 *
 * @param view - The panel.
 * @returns The fade.
 */
function fadeOut(view: ViewHandle<unknown>) {
  return view.tween(Shape, { alpha: 0 }, { ms: 64 });
}

/**
 * The marked panel's enter: it sets the alpha at once and plays nothing.
 *
 * @param view - The panel.
 */
function setAtEnter(view: ViewHandle<unknown>): undefined {
  view.set(Shape, { alpha: 0.5 });
}

/** The window: a button that opens a full-screen hold panel that fades out, and a panel set at its enter. */
const Window = defineComponent("Window", {
  local: { open: false, wide: false },
  view: (_props: object, local) => (
    <stack key="windowRoot" style={{ width: "100%", height: "100%" }}>
      <button key="open" local={{ open: true }} style={{ width: 100, height: 100 }} />
      <button key="grow" local={{ wide: true }} style={{ width: 100, height: 100 }} />
      {local.open ? (
        <stack
          key="hold"
          motion={{ enter: fadeOut }}
          style={{ position: "absolute", width: "100%", height: "100%", fill: 0, alpha: 0.02 }}
        />
      ) : undefined}
      {local.open ? (
        <stack
          key="marked"
          motion={{ enter: setAtEnter }}
          style={{ width: local.wide ? 300 : 200, height: 200, fill: 0x88_44_22, alpha: 1 }}
        />
      ) : undefined}
    </stack>
  )
});

/** The window's root, a JSX root in layer `scene`. */
const windowRoot = projection({
  name: "hold.window",
  layer: "scene",
  from: () => ({ id: "window" }),
  view: () => <Window />
});

const windowScene = defineScene("window", {
  bundle: "window",
  layers: { scene: {} },
  projections: [windowRoot]
});
const rest = defineNode({ rest: true, scene: "window", outcomes: { again: type() } });
const main = defineFlow("main", {
  nodes: { rest },
  start: "rest",
  outcomes: {},
  edges: { rest: { again: "rest" } }
});
const feature = defineFeature("hold", {
  flows: [main],
  scenes: [windowScene],
  projections: [windowRoot],
  ui: [Window],
  strings: { en: english }
});

const running: Array<{ stop(): Promise<void> }> = [];

/**
 * Starts the game on the window.
 *
 * @returns The running app, the fake page and the frame driver.
 */
async function startWindow() {
  const dom: FakeDom = installFakeDom({ width: 1080, height: 1920 });
  const pixi = createFakePixi();
  const app = createApp({
    plugins: [...screen, feature],
    pluginConfigs: {
      assets: { manifest },
      flow: { mainFlow: main },
      i18n: { locale: "en", fallback: "en" },
      model: { initialPlayer: { visits: 0 }, initialSession: { visits: 0 }, seed: 1 },
      renderer: { mount: "#game", loadPixi: () => Promise.resolve(pixi.module), warm: 0 }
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

  /**
   * Resizes the page, as a device frame change does, and fires every resize observer.
   *
   * @param width - The new CSS width.
   * @param height - The new CSS height.
   */
  const resize = (width: number, height: number): void => {
    dom.mount.clientWidth = width;
    dom.mount.clientHeight = height;
    dom.mount.rect = { left: 0, top: 0, width, height };
    vi.stubGlobal("innerWidth", width);
    vi.stubGlobal("innerHeight", height);
    for (const observer of dom.observers) observer.fire();
  };

  await frames(8);
  app.input.tap(app.ui.find("open") ?? 0);

  return { app, frames, resize };
}

afterEach(async () => {
  for (const app of running.splice(0)) await app.stop();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("a style written again keeps what a motion left (F-STYLE-OVER-MOTION)", () => {
  // Bug (A Memory Missing, album reveal): after a resize the faded hold panel was back at its style alpha 0.02.
  it("keeps the alpha 0 a fade left through a viewport resize, and writes the new size", async () => {
    const game = await startWindow();
    const { app } = game;

    await game.frames(10);

    const hold = app.ui.find("hold") ?? 0;
    const before = app.world.ecs.get(hold, Shape);
    const width = before?.w;

    expect(before?.alpha).toBe(0);

    game.resize(1200, 1600);
    await game.frames(4);

    const after = app.world.ecs.get(hold, Shape);

    expect(after?.alpha).toBe(0);
    expect(after?.w).not.toBe(width);
  });

  // Bug: the style written again after the enter (here: a render that widens it) put the alpha back to the style 1.
  it("keeps a `view.set` of the visual made in the enter", async () => {
    const game = await startWindow();
    const { app } = game;

    await game.frames(4);

    const marked = app.ui.find("marked") ?? 0;

    expect(app.world.ecs.get(marked, Shape)?.alpha).toBe(0.5);

    app.input.tap(app.ui.find("grow") ?? 0);
    await game.frames(4);

    expect(app.world.ecs.get(marked, Shape)).toMatchObject({ w: 300, alpha: 0.5 });
  });
});
