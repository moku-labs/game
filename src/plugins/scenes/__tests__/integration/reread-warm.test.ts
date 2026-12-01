/**
 * @file scenes plugin — a re-read at a node that keeps the mounted scene puts the textures of a bundle it newly names
 * on the GPU before the node rests (F254): the real screen plugins, the renderer drawing on demand on the fake page and
 * fake Pixi, the files coming from the fake io. A 6 MiB panorama of a memory screen went up inside the frame of the cut
 * that first drew it (A26: 6 long frames), because only a switch warmed; the re-read only loaded.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp, defineGame, screen, type } from "../../../../index";
import { createFakeIo, type FakeIo } from "../../../assets/__tests__/unit/mock-assets";
import type { Manifest, Texture } from "../../../assets/types";
import { installFakeDom } from "../../../renderer/__tests__/fake-dom";
import {
  createFakePixi,
  type FakeGpuTextureSystem,
  FakeTexture
} from "../../../renderer/__tests__/fake-pixi";
import { defineScene } from "../../define";
import type { SceneState } from "../../types";

type Session = { visits: number };

const { defineNode, defineFlow, defineFeature } = defineGame<{
  player: { visits: number };
  session: Session;
  assets: string;
  strings: Record<string, unknown>;
}>();

/**
 * Builds a file of 128×128.
 *
 * @param bundle - The bundle name.
 * @param name - The picture name.
 * @returns The manifest file entry.
 */
function fileOf(bundle: string, name: string) {
  return {
    key: `${bundle}.${name}`,
    path: `features/ep/assets/${bundle}-${name}.png`,
    width: 128,
    height: 128,
    mb: 0.063
  };
}

/** `ep.a` has one picture, always named; `ep.b` has three, named once the session has visits. */
const manifest: Manifest = {
  version: 1,
  bundles: {
    "ep.a": { feature: "ep", tier: "lazy", mb: 0.063, files: [fileOf("a", "bed")] },
    "ep.b": {
      feature: "ep",
      tier: "lazy",
      mb: 0.189,
      files: ["one", "two", "three"].map(name => fileOf("b", name))
    }
  }
};

const roomScene = defineScene("room", {
  bundle: "ep.a",
  bundles: ({ session }: SceneState<{ visits: number }, Session>) =>
    session.visits > 0 ? ["ep.b"] : [],
  layers: {},
  projections: []
});

const start = defineNode({ rest: true, scene: "room", outcomes: { turn: type() } });
const turn = defineNode({
  scene: "room",
  outcomes: { done: type() },
  run: ({ session, out }) => {
    session.visits += 1;

    return out.done();
  }
});
const later = defineNode({ rest: true, scene: "room", outcomes: { again: type() } });
const main = defineFlow("main", {
  nodes: { start, turn, later },
  start: "start",
  edges: { start: { turn: "turn" }, turn: { done: "later" }, later: { again: "later" } }
});
const game = defineFeature("ep", { flows: [main], scenes: [roomScene] });

const running: Array<{ stop(): Promise<void> }> = [];

afterEach(async () => {
  for (const app of running.splice(0)) await app.stop();
  vi.unstubAllGlobals();
});

/**
 * The fake io with textures the fake Pixi can upload: each image gets a source of its own.
 *
 * @returns The io.
 */
function pixiIo(): FakeIo {
  const io = createFakeIo();

  io.createTexture = (): Texture =>
    new FakeTexture({ source: { width: 128, height: 128, destroyed: false } }) as never;

  return io;
}

/**
 * Starts the game on its first node, its renderer drawing on demand on the fake page.
 *
 * @returns The app, the count of GPU textures and a frame driver.
 */
async function startGame() {
  installFakeDom({ width: 1080, height: 1920 });

  const pixi = createFakePixi();
  const app = createApp({
    plugins: [...screen, game],
    pluginConfigs: {
      flow: { mainFlow: main },
      model: { initialPlayer: { visits: 0 }, initialSession: { visits: 0 }, seed: 1 },
      renderer: {
        mount: "#game",
        loadPixi: () => Promise.resolve(pixi.module),
        warm: 0,
        onDemand: true
      },
      assets: { manifest, io: pixiIo(), preloadDepth: 0 }
    }
  });

  await app.start();
  running.push(app);
  app.flow.run().catch(() => undefined);

  const gpu = (): number => (pixi.last().renderer.texture as FakeGpuTextureSystem).made.size;

  /**
   * Gives the runner and the loads their turn, then steps one frame of 16 ms.
   *
   * @returns The GPU textures after the frame.
   */
  const frame = async (): Promise<number> => {
    for (let turn = 0; turn < 80; turn += 1) await Promise.resolve();
    app.time.step(16);

    return gpu();
  };

  for (let index = 0; index < 2; index += 1) await frame();

  return { app, gpu, frame };
}

describe("scenes integration: a re-read uploads the textures of a newly named bundle first (F254)", () => {
  // Bug: the re-read loads "ep.b" and rests, so its three textures upload inside the frame that first draws them.
  it("rests the node only after the frames put the three textures of the new bundle on the GPU", async () => {
    const { app, gpu, frame } = await startGame();
    const first = gpu();

    expect(app.flow.state().path).toBe("start");
    expect(app.flow.gate.answer({ intent: "turn" })).toBe(true);

    let resting = -1;

    for (let index = 0; index < 12 && resting < 0; index += 1) {
      await frame();

      const state = app.flow.state();

      if (state.path === "later" && state.pending.gate !== undefined) resting = gpu();
    }

    // One upload a drawn frame while the old node is on screen: the node rests with all three up.
    expect(resting).toBe(first + 3);

    // No frame after the rest uploads anything.
    await frame();
    await frame();
    expect(gpu()).toBe(first + 3);
  });

  // Bug: a re-read that names nothing new waits for frames at every node.
  it("rests at once at a node whose re-read names nothing new", async () => {
    const { app, gpu, frame } = await startGame();

    app.flow.gate.answer({ intent: "turn" });
    for (let index = 0; index < 8; index += 1) await frame();

    const before = gpu();

    expect(app.flow.gate.answer({ intent: "again" })).toBe(true);
    await frame();

    expect(app.flow.state().path).toBe("later");
    expect(app.flow.state().pending.gate).toBeDefined();
    expect(gpu()).toBe(before);
  });
});
