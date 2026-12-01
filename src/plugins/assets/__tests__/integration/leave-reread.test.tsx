/**
 * @file assets plugin — a `release: "leave"` bundle a scene drops goes with the scene's exit, also with its feature
 * still on the flow stack (F253, A Memory Missing's ep09 memory panoramas). One feature walks two rest nodes of the
 * SAME scene; the scene's `bundles(state)` names `ep.a` in the first node and `ep.b` in the second, both lazy and
 * released on leave. The scene is not switched: the second node re-reads the list, and the bundle it dropped goes
 * without waiting for its feature to leave the stack. A bundle no scene names, warmed ahead, is held by the feature.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp, createPlugin, defineGame, defineScene, screen, type } from "../../../../index";
import { installFakeDom } from "../../../renderer/__tests__/fake-dom";
import { createFakePixi, FakeTexture } from "../../../renderer/__tests__/fake-pixi";
import { assetsPlugin } from "../../index";
import type { Events, Manifest } from "../../types";

const { defineNode, defineFlow, defineFeature } = defineGame<{
  player: { visits: number };
  session: { part: string };
  assets: string;
  strings: Record<string, unknown>;
}>();

/** The episode's bundles: two panoramas and one warmed ahead, all lazy and released on leave, of the feature `ep`. */
const manifest: Manifest = {
  version: 2,
  bundles: {
    "ep.scene": { feature: "ep", tier: "scene", mb: 0, files: [] },
    "ep.a": { feature: "ep", tier: "lazy", release: "leave", mb: 0, files: [] },
    "ep.b": { feature: "ep", tier: "lazy", release: "leave", mb: 0, files: [] },
    "ep.warm": { feature: "ep", tier: "lazy", release: "leave", mb: 0, files: [] }
  }
};

// The panorama of the scene follows the committed session, as the story scene of the game does.
const episodeScene = defineScene("episode", {
  bundle: "ep.scene",
  bundles: ({ session }) => [(session as { part: string }).part === "a" ? "ep.a" : "ep.b"],
  layers: {},
  projections: []
});
const first = defineNode({ rest: true, scene: "episode", outcomes: { next: type() } });
// A node that keeps the scene and moves the session to the second panorama before the rest.
const turn = defineNode({
  scene: "episode",
  outcomes: { done: type() },
  run: ({ session, out }) => {
    session.part = "b";

    return out.done();
  }
});
const second = defineNode({ rest: true, scene: "episode", outcomes: { back: type() } });
const main = defineFlow("main", {
  nodes: { first, turn, second },
  start: "first",
  outcomes: {},
  edges: { first: { next: "turn" }, turn: { done: "second" }, second: { back: "second" } }
});
const episode = defineFeature("ep", {
  flows: [main],
  scenes: [episodeScene],
  projections: [],
  strings: { en: {} }
});

/** Every unload of the bundles of the game, `name:reason`, in order. */
const unloads: string[] = [];

const probePlugin = createPlugin("leaveRereadProbe", {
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
 * Starts the game and steps it to the rest on the first node.
 *
 * @returns The app and the frame driver.
 */
async function startEpisode() {
  installFakeDom({ width: 1080, height: 1920 });

  const pixi = createFakePixi();
  const app = createApp({
    plugins: [...screen, probePlugin, episode],
    pluginConfigs: {
      assets: { manifest },
      flow: { mainFlow: main },
      i18n: { locale: "en", fallback: "en" },
      model: { initialPlayer: { visits: 0 }, initialSession: { part: "a" }, seed: 1 },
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
      for (let turnNo = 0; turnNo < 80; turnNo += 1) await Promise.resolve();
      app.time.step(16);
    }
  };

  await frames(12);
  expect(app.flow.state().path).toBe("first");

  return { app, frames };
}

describe("a leave bundle a re-read drops, with its feature on the stack (F253)", () => {
  // Bug (A Memory Missing, ep09): a panorama the scene stopped naming stayed on the GPU for the whole episode, because
  // every node of the episode is a node of the feature `ep`, which holds a bundle while any of them is on the stack.
  it("unloads the panorama the second node drops once the exit is over, and keeps the one it names", async () => {
    const { app, frames } = await startEpisode();

    expect(app.assets.isLoaded("ep.a")).toBe(true);
    expect(app.assets.isLoaded("ep.b")).toBe(false);

    expect(app.flow.gate.answer({ intent: "next" })).toBe(true);
    await frames(12);

    expect(app.flow.state().path).toBe("second");
    expect(app.flow.state().stack.length).toBeGreaterThan(0);
    expect(app.assets.isLoaded("ep.b")).toBe(true);
    expect(app.assets.isLoaded("ep.a")).toBe(false);
    expect(unloads).toContain("ep.a:leave");
    expect(unloads).not.toContain("ep.b:leave");
  });

  // Bug: a bundle warmed ahead that no scene names is the feature's until the feature leaves the stack; the rest the
  // walk reaches must not take it with the dropped panorama.
  it("keeps a bundle warmed ahead that no scene names, held by its feature, through the next rest", async () => {
    const { app, frames } = await startEpisode();

    await app.assets.warm("ep.warm");
    expect(app.assets.isLoaded("ep.warm")).toBe(true);

    expect(app.flow.gate.answer({ intent: "next" })).toBe(true);
    await frames(12);

    expect(app.flow.state().path).toBe("second");
    expect(app.assets.isLoaded("ep.a")).toBe(false);
    expect(app.assets.isLoaded("ep.warm")).toBe(true);
    expect(unloads).not.toContain("ep.warm:leave");
  });
});
