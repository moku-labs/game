/**
 * @file Root integration — the pool trim after a window closed (F255), built the way a game closes a window: a warm
 * projection window with an `Overlay` root and a frosted card, opened and closed by a flow node (`session.sheet`), over
 * the real renderer, Pixi's real pool and a stand-in GPU that takes one pooled target for the frosted card each drawn
 * frame it is shown (`pool-trim.test.ts`). The card's target is 1 MiB, far under `aboveMb`: only the close gives it
 * back. The ward draws every frame in one test (a game whose ward animates never rests) and rests in the other.
 */
import type { Assets } from "@moku-labs/game";
import { defineFilter, defineGame, Overlay, Shape, Transform, type } from "@moku-labs/game";
import { defineGameApp } from "@moku-labs/game/app";
import { fakeClock } from "@moku-labs/game/testing";
import * as pixi from "pixi.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type DrawnPage, openPage, type Watched, watch } from "./drawn-helpers";

/** The bundle of the scene holds no file. */
const MANIFEST: Assets.Manifest = {
  version: 2,
  bundles: { poolWindow: { feature: "poolWindow", tier: "core", mb: 0, files: [] } }
};

/** The session: the window open, by name, or `""`. */
type Session = { sheet: string };

const { defineNode, defineFlow, defineFeature, defineScene, projection } = defineGame<{
  player: { n: number };
  session: Session;
  assets: string;
  scenes: "ward";
  strings: Record<string, never>;
}>();

/** A frosted glass: one filter pass, so one pooled target per filtered view and frame. */
const Frost = defineFilter("poolWindow.frost", {
  wgsl: "@fragment fn mainFragment(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> { return textureSample(uTexture, uSampler, uv) * fu.amount; }",
  glsl: "void main() { finalColor = texture(uTexture, vTextureCoord) * amount; }",
  uniforms: { amount: 1 }
});

/** The ward's room: a plain rectangle. */
const wardRoom = projection({
  name: "poolWindow.room",
  layer: "room",
  from: () => ({ id: "room" }),
  view: () => [Transform({ x: 0, y: 0 }), Shape({ kind: "rect", w: 390, h: 844, fill: 0x9f_b7_b4 })]
});

/** A window of the ward: its dim root with an `Overlay`, and a frosted card of 300 x 300 (a 512 x 512 target, 1 MiB). */
type Window = { id: string };

const shopWindow = projection({
  name: "poolWindow.shop",
  layer: "ui",
  from: (_player: { n: number }, session: Session): Window[] =>
    session.sheet === "shop" ? [{ id: "shop" }] : [],
  key: (item: Window) => item.id,
  view: () => (
    <stack
      key="shopRoot"
      style={{ width: 390, height: 844 }}
      components={[Overlay({ dim: 0.4, fade: 0, hold: true })]}
    >
      <stack
        key="shopCard"
        style={{ width: 300, height: 300, fill: 0xf4_ea_d8 }}
        components={[Frost({ amount: 1 })]}
      />
    </stack>
  ),
  warm: (): Window => ({ id: "shop" })
});

/**
 * A node that opens a window, or closes every window for `""`, and goes back to the ward.
 *
 * @param sheet - The window, or `""`.
 * @returns The node.
 */
function opens(sheet: string) {
  return defineNode({
    outcomes: { done: type() },
    run: ({ session, out }) => {
      session.sheet = sheet;

      return out.done();
    }
  });
}

const ward = defineNode({
  scene: "ward",
  outcomes: { shop: type(), close: type() },
  rest: true,
  checkpoint: true
});
const mainFlow = defineFlow("main", {
  nodes: { ward, openShop: opens("shop"), closeShop: opens("") },
  start: "ward",
  edges: {
    ward: { shop: "openShop", close: "closeShop" },
    openShop: { done: "ward" },
    closeShop: { done: "ward" }
  }
});
const wardScene = defineScene("ward", {
  bundle: "poolWindow",
  layers: { room: {}, ui: {} },
  projections: [wardRoom, shopWindow]
});
const poolWindowFeature = defineFeature("poolWindow", {
  scenes: [wardScene],
  projections: [wardRoom, shopWindow],
  filters: [Frost]
});

/** A running fixture: its app, the frame driver with the oracle, and every target the stand-in GPU took. */
type Running = Watched & {
  app: ReturnType<ReturnType<typeof defineGameApp>["screen"]>["app"];
  /** The source of every pooled texture a drawn frame took. */
  taken: pixi.TextureSource[];
};

const running: Running[] = [];

afterEach(async () => {
  for (const fixture of running.splice(0)) {
    fixture.oracle.expectNoMissedFrame();
    await fixture.app.stop();
  }

  vi.unstubAllGlobals();
});

/**
 * Lists a pooled texture's source as a GPU texture until it unloads.
 *
 * @param managed - The stand-in's `renderer.texture.managedTextures`.
 * @param source - The source of a texture the pool handed out.
 */
function listOnGpu(managed: unknown[], source: pixi.TextureSource): void {
  if (managed.includes(source)) return;

  managed.push(source);
  source.once("unload", () => {
    if (managed.includes(source)) managed.splice(managed.indexOf(source), 1);
  });
}

/**
 * Makes the stand-in GPU take a pooled target for every shown filtered container of a drawn frame, as Pixi's filter
 * system does, all held to the end of the frame, then returned.
 *
 * @param page - The page the app draws on.
 * @returns The source of every texture taken.
 */
function filterPasses(page: DrawnPage): pixi.TextureSource[] {
  const app = page.stage.last();
  const managed = app.renderer.texture.managedTextures;
  const taken: pixi.TextureSource[] = [];

  /**
   * Takes a target for every shown filtered container under a node.
   *
   * @param node - The node.
   * @param held - The targets of this frame.
   */
  const visit = (node: pixi.Container, held: pixi.Texture[]): void => {
    if (!node.visible || !node.renderable) return;

    const filters = node.filters as readonly pixi.Filter[] | null | undefined;

    if (filters?.some(filter => filter.enabled) === true) {
      const bounds = node.getBounds();
      const texture = pixi.TexturePool.getOptimalTexture({
        width: Math.max(1, bounds.width),
        height: Math.max(1, bounds.height),
        resolution: app.renderer.resolution
      });

      held.push(texture);
      taken.push(texture.source);
      listOnGpu(managed, texture.source);
    }

    for (const child of node.children) visit(child, held);
  };

  app.renderer.watchers.push(call => {
    if (call.target !== undefined) return;

    const held: pixi.Texture[] = [];

    visit(call.container, held);
    for (const texture of held) pixi.TexturePool.returnTexture(texture);
  });

  return taken;
}

/**
 * Starts the fixture on the ward on a fake clock and draws its first frames.
 *
 * @param onDemand - False: the ward draws every frame, as a game whose ward animates does.
 * @returns The running fixture.
 */
async function open(onDemand: boolean): Promise<Running> {
  const page = openPage();
  const clock = fakeClock(1000);
  const { app } = defineGameApp({
    flow: mainFlow,
    safeNode: "ward",
    player: { n: 0 },
    session: { sheet: "" },
    referenceSide: 390,
    referenceLong: 844,
    features: [poolWindowFeature],
    pluginConfigs: {
      log: { mode: "test" },
      flow: { holdMs: 0 },
      scenes: { leave: false },
      // The default trim: a 1 MiB target is far under `aboveMb`.
      renderer: { ...page.renderer, onDemand, keptMb: 0, poolTrim: { restMs: 1000, aboveMb: 16 } }
    }
  }).screen({ manifest: MANIFEST, clock });

  await app.start();

  const taken = filterPasses(page);

  app.flow.run().catch(() => undefined);

  const fixture: Running = { ...watch(app, page, clock), app, taken };

  running.push(fixture);
  await fixture.frames(12);
  await arrive(fixture);

  return fixture;
}

/**
 * Steps frames until the flow rests at the ward with its gate open.
 *
 * @param fixture - The running fixture.
 */
async function arrive(fixture: Running): Promise<void> {
  const { flow } = fixture.app;

  for (let attempt = 0; attempt < 400; attempt += 1) {
    if (flow.state().path === "ward" && flow.gate.state().open) return;
    await fixture.frames(1);
  }

  throw new Error("The flow did not rest at the ward.");
}

/**
 * Answers an intent of the ward and steps until it rests there again.
 *
 * @param fixture - The running fixture.
 * @param intent - The ward's outcome: `"shop"` opens the window, `"close"` closes it.
 */
async function answer(fixture: Running, intent: "shop" | "close"): Promise<void> {
  fixture.app.flow.gate.answer({ intent });
  await fixture.frames(2);
  await arrive(fixture);
}

/**
 * Tells whether every source of a list was destroyed.
 *
 * @param sources - The sources of pooled textures.
 * @returns True when each is destroyed.
 */
function allDestroyed(sources: readonly pixi.TextureSource[]): boolean {
  return sources.length > 0 && sources.every(source => source.destroyed);
}

describe("the pool trim after a window closed, the way a game closes it (F255)", () => {
  it("a ward that draws every frame gives back the closed window's idle targets a second after the close", async () => {
    const fixture = await open(false);

    await answer(fixture, "shop");
    await fixture.frames(20);

    const shown = [...fixture.taken];

    expect(shown.length).toBeGreaterThan(0);
    // Under aboveMb, and the window is up: the targets stay.
    await fixture.frames(90);
    expect(shown.some(source => source.destroyed)).toBe(false);

    await answer(fixture, "close");
    await fixture.frames(90);

    expect(allDestroyed(shown)).toBe(true);
  });

  it("a ward that rests gives them back at the first rest after the close", async () => {
    const fixture = await open(true);

    await answer(fixture, "shop");
    await fixture.frames(20);

    const shown = [...fixture.taken];

    expect(shown.length).toBeGreaterThan(0);
    await answer(fixture, "close");
    await fixture.frames(90);

    expect(allDestroyed(shown)).toBe(true);
  });
});
