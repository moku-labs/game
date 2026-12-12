/**
 * @file ui plugin — a resize in the frames a screen opens lays it out with no throw (F-SOLVE-NO-BOX, A Memory
 * Missing's event screen). The screen was built aside and applied in parts; the page was resized at once, so its 390
 * column slid to the middle, and `ui.solve` threw `Entity N carries no "Box"`: `world:system-failed` then turned the
 * layout off for the session. A small game on the fake page.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  Box,
  createApp,
  defineComponent,
  defineGame,
  defineScene,
  projection,
  screen,
  type
} from "../../../../index";
import type { Manifest } from "../../../assets/types";
import type { CompiledMessages } from "../../../i18n/types";
import { type FakeDom, installFakeDom } from "../../../renderer/__tests__/fake-dom";
import { createFakePixi, FakeTexture } from "../../../renderer/__tests__/fake-pixi";

const { defineNode, defineFlow, defineFeature } = defineGame<{
  player: { visits: number };
  session: { visits: number };
  assets: string;
  strings: { "column.title": Record<string, never> };
}>();

/** The two scene bundles, with no files to fetch. */
const manifest: Manifest = {
  version: 2,
  bundles: {
    ward: { feature: "column", tier: "lazy", mb: 0, files: [] },
    event: { feature: "column", tier: "lazy", mb: 0, files: [] }
  }
};

/** The one compiled locale. */
const english: CompiledMessages = { "column.title": () => [{ kind: "text", text: "column" }] };

/** The rows of the event screen: more elements than a frame applies, so its first application goes in parts. */
const ROWS = Array.from({ length: 80 }, (_, index) => `row${index}`);

/** The event screen: a 390 column in the middle of the frame, its rows each holding a cell. */
const EventScreen = defineComponent("EventScreen", {
  view: () => (
    <stack key="eventRoot" style={{ width: "100%", height: "100%", align: "center" }}>
      <stack key="column" style={{ width: 390, height: "100%", fill: 0x11_11_11 }}>
        {ROWS.map(row => (
          <stack key={row} style={{ width: 390, height: 10, fill: 0x22_44_88 }}>
            <stack key={`${row}.cell`} style={{ width: 6, height: 6, fill: 0x88_44_22 }} />
          </stack>
        ))}
      </stack>
    </stack>
  )
});

/** The ward: a button that opens the event screen. */
const wardRoot = projection({
  name: "column.ward",
  layer: "scene",
  from: () => ({ id: "ward" }),
  view: () => (
    <stack key="wardRoot" style={{ width: "100%", height: "100%" }}>
      <button key="open" intent="open" style={{ width: 100, height: 100 }} />
    </stack>
  )
});

/** The event screen's root. */
const eventRoot = projection({
  name: "column.event",
  layer: "scene",
  from: () => ({ id: "event" }),
  view: () => <EventScreen />
});

const wardScene = defineScene("ward", {
  bundle: "ward",
  layers: { scene: {} },
  projections: [wardRoot]
});
const eventScene = defineScene("event", {
  bundle: "event",
  layers: { scene: {} },
  projections: [eventRoot]
});
const ward = defineNode({ rest: true, scene: "ward", outcomes: { open: type() } });
const event = defineNode({ rest: true, scene: "event", outcomes: { back: type() } });
const main = defineFlow("main", {
  nodes: { ward, event },
  start: "ward",
  outcomes: {},
  edges: { ward: { open: "event" }, event: { back: "ward" } }
});
const feature = defineFeature("column", {
  flows: [main],
  scenes: [wardScene, eventScene],
  projections: [wardRoot, eventRoot],
  ui: [EventScreen],
  strings: { en: english }
});

const running: Array<{ stop(): Promise<void> }> = [];

/**
 * Starts the game on the ward, on a page as narrow as the design's frame.
 *
 * @returns The running app, the frame driver and the resize.
 */
async function startWard() {
  const dom: FakeDom = installFakeDom({ width: 390, height: 844 });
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
   * Steps one frame of 16 ms, the runner given its turn first.
   */
  const frame = async (): Promise<void> => {
    for (let turn = 0; turn < 80; turn += 1) await Promise.resolve();
    app.time.step(16);
  };

  /**
   * Steps frames of 16 ms.
   *
   * @param count - How many.
   */
  const frames = async (count: number): Promise<void> => {
    for (let index = 0; index < count; index += 1) await frame();
  };

  /**
   * Resizes the page, as a phone turned or a split view does, and fires every resize observer.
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

  return { app, frame, frames, resize };
}

/** The running app of a test. */
type App = Awaited<ReturnType<typeof startWard>>["app"];

/**
 * The layout failures the world logged: a system that threw and was turned off.
 *
 * @param app - The running app.
 * @returns Their events.
 */
function failuresOf(app: App): ReturnType<App["log"]["trace"]> {
  return app.log.trace().filter(entry => entry.event === "world:system-failed");
}

/**
 * Tells whether the column and every cell stand in the middle of the frame.
 *
 * @param app - The running app.
 * @returns The frame's width, the column's x and the cells whose x is not the column's.
 */
function placesOf(app: App) {
  const { ecs } = app.world;
  const frame = ecs.get(app.ui.find("eventRoot") ?? 0, Box);
  const column = ecs.get(app.ui.find("column") ?? 0, Box);
  const stray = ROWS.filter(row => ecs.get(app.ui.find(`${row}.cell`) ?? 0, Box)?.x !== column?.x);

  return { width: frame?.w ?? 0, x: column?.x, stray };
}

afterEach(async () => {
  for (const app of running.splice(0)) await app.stop();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("a resize in the frames a screen opens (F-SOLVE-NO-BOX)", () => {
  // Bug (A Memory Missing, event screen on an iPhone SE): the screen's last part landed and the resize solved it in
  // the same frame; `ui.solve` wrote the `Box` of an element whose own was still queued, threw, and was turned off.
  it("lays the column out in the middle when the page is resized in the frame the screen opens", async () => {
    const game = await startWard();
    const { app } = game;

    app.input.tap(app.ui.find("open") ?? 0);
    game.resize(1200, 900);
    await game.frames(40);

    const { width, x, stray } = placesOf(app);

    expect(failuresOf(app)).toEqual([]);
    expect(width).toBeGreaterThan(390);
    expect(x).toBeCloseTo((width - 390) / 2, 0);
    expect(stray).toEqual([]);
  });

  // The control: the same resize once the screen has settled, through the slid path (F244). The column slides to the
  // middle, its cells with it; a slid element that wrote no `Box` would leave the cells on the left.
  it("lays the column out in the middle when the page is resized after the screen settled", async () => {
    const game = await startWard();
    const { app } = game;

    app.input.tap(app.ui.find("open") ?? 0);
    await game.frames(40);
    game.resize(1200, 900);
    await game.frames(40);

    const { width, x, stray } = placesOf(app);

    expect(failuresOf(app)).toEqual([]);
    expect(width).toBeGreaterThan(390);
    expect(x).toBeCloseTo((width - 390) / 2, 0);
    expect(stray).toEqual([]);
  });
});
