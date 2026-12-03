/**
 * @file Root integration — the wait of the warm-up for the first screen (F281) against a `ready` (F258). A game that
 * rests on `ready` before any scene must not wait for a screen that waits for it; one that only asks on the way to its
 * splash keeps the wait. Cross-plugin: flow (the nodes), assets (`ready`), scenes (the splash), renderer (the probes).
 */
import type { Assets } from "@moku-labs/game";
import { defineGame, exit, ready, Shape, Transform, type } from "@moku-labs/game";
import { defineGameApp } from "@moku-labs/game/app";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openPage, watch } from "./drawn-helpers";

/** The bundle of the splash holds no file. */
const MANIFEST: Assets.Manifest = {
  version: 2,
  bundles: { splash: { feature: "splash", tier: "core", mb: 0, files: [] } }
};

/** The warm-up of this game is one draw a frame; the cap of the wait alone is 120 frames. */
const NO_CAP = 110;

const { defineNode, defineFlow, defineFeature, defineScene, projection } = defineGame<{
  player: { n: number };
  session: { n: number };
  assets: string;
  scenes: "splash";
  strings: Record<string, never>;
}>();

const bar = projection({
  name: "splash.bar",
  layer: "main",
  from: () => ({}),
  view: () => [Transform({ x: 40, y: 400 }), Shape({ kind: "rect", w: 300, h: 12, fill: 0xff })]
});

const feature = defineFeature("splash", {
  scenes: [
    defineScene("splash", {
      bundle: "splash",
      layers: { main: { sort: "order" } },
      projections: [bar]
    })
  ],
  projections: [bar]
});

const splash = defineNode({
  scene: "splash",
  outcomes: { done: type() },
  rest: true,
  checkpoint: true
});

/** Asks, and goes on only when everything is warm. */
const ask = defineNode({
  outcomes: { wait: type(), done: type() },
  run: async ({ fx, out }) => ((await fx(ready([]))) === true ? out.done() : out.wait())
});

/** The rest of `ask`: no scene. */
const gate = defineNode({ outcomes: { ready: type() }, rest: true, inbox: ["ready"] });

/** What `askOnly` waits for: the page read, a slow download. */
const slow = { done: Promise.resolve() };

/** Asks and does not wait for it, as A Memory Missing does on the way to its splash. */
const askOnly = defineNode({
  outcomes: { done: type() },
  run: async ({ fx, out }) => {
    fx.start(ready([]));
    await slow.done;

    return out.done();
  }
});

const restsFirst = defineFlow("main", {
  nodes: { ask, gate, splash },
  start: "ask",
  outcomes: { over: type() },
  edges: {
    ask: { wait: "gate", done: "splash" },
    gate: { ready: "ask" },
    splash: { done: exit("over") }
  }
});

const asksOnly = defineFlow("main", {
  nodes: { askOnly, splash },
  start: "askOnly",
  outcomes: { over: type() },
  edges: { askOnly: { done: "splash" }, splash: { done: exit("over") } }
});

const apps: Array<{ stop(): Promise<void> }> = [];

afterEach(async () => {
  for (const app of apps.splice(0)) await app.stop();

  vi.unstubAllGlobals();
});

/**
 * Starts a game and runs it until it rests on the splash.
 *
 * @param flow - Its root flow.
 * @param at - The frame `then` runs after.
 * @param then - What happens there.
 * @returns The frames it took (-1 when it never came) and the subjects of the probes drawn until then.
 */
async function toSplash(
  flow: unknown,
  at = 0,
  then?: () => void
): Promise<{ frames: number; before: string[] }> {
  const page = openPage(390, 844);
  const { app } = defineGameApp({
    flow: flow as typeof restsFirst,
    safeNode: "splash",
    player: { n: 0 },
    session: { n: 0 },
    referenceSide: 390,
    features: [feature],
    pluginConfigs: {
      log: { mode: "test" },
      flow: { holdMs: 0 },
      renderer: { ...page.renderer, onDemand: true, warm: 1 }
    }
  }).screen({ manifest: MANIFEST });
  const before: string[] = [];

  apps.push(app);
  await app.start();
  app.flow.run().catch(() => undefined);
  page.stage.last().renderer.watchers.push(call => {
    if (call.container.label !== "renderer.warm") return;

    const node = call.container.children[0];
    const inner = node?.label === "renderer.warm.clip" ? node.children[0]?.children[0] : node;

    before.push((inner?.label ?? "").replace("renderer.warm.", ""));
  });

  const game = watch(app, page);

  for (let frames = 1; frames <= 300; frames += 1) {
    await game.each(1);

    if (frames === at) then?.();

    if (app.flow.state().path === "splash") return { frames, before };
  }

  return { frames: -1, before };
}

describe("the wait for the first screen and `ready`", () => {
  // Bug: the rest waits for the warm-up, the warm-up waits for a screen: 120 frames of nothing before the splash.
  it("ends at once when the game rests on `ready` before any scene", async () => {
    const { frames, before } = await toSplash(restsFirst);

    expect(frames).toBeGreaterThan(0);
    expect(frames).toBeLessThan(NO_CAP);
    expect(before).toContain("graphics");
  });

  // Bug: a `ready` nobody rests on yet ends the wait, and the splash of A Memory Missing stands behind graphics again.
  it("stays when the game only asks on the way to its splash", async () => {
    const way = Promise.withResolvers<void>();

    slow.done = way.promise;

    const { frames, before } = await toSplash(asksOnly, 40, () => way.resolve());

    expect(frames).toBeGreaterThan(40);
    expect(before).not.toContain("graphics");
  });
});
