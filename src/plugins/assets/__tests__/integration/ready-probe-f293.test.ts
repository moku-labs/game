import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp, defineGame, ready, type } from "../../../../index";
import { rendererPlugin } from "../../../renderer";
import { installFakeDom } from "../../../renderer/__tests__/fake-dom";
import { createFakePixi, FakeTexture } from "../../../renderer/__tests__/fake-pixi";
import { defineScene } from "../../../scenes/define";
import { worldPlugin } from "../../../world";
import { assetsPlugin } from "../../index";
import type { Manifest, Texture } from "../../types";
import { createFakeIo, type FakeIo } from "../unit/mock-assets";

const { defineNode, defineFlow, defineFeature } = defineGame<{
  player: { visits: number };
  session: { visits: number };
  assets: string;
  strings: Record<string, unknown>;
}>();

const file = (key: string) => ({ key, path: `/${key}.png`, width: 64, height: 64, mb: 0 });

const manifest: Manifest = {
  version: 1,
  bundles: {
    ward: { feature: "story", tier: "scene", mb: 0, files: [] },
    pass: {
      feature: "story",
      tier: "lazy",
      mb: 1,
      files: [file("pass/a"), file("pass/b"), file("pass/c")]
    }
  }
};

const ward = defineNode({ rest: true, scene: "ward", outcomes: { open: type() } });
const gate = defineNode({
  outcomes: { wait: type(), opened: type() },
  run: async ({ fx, out }) => ((await fx(ready(["pass"]))) === false ? out.wait() : out.opened())
});
const wait = defineNode({
  rest: true,
  inbox: ["ready"],
  outcomes: { ready: type(), back: type() }
});
const shop = defineNode({ rest: true, scene: "ward", outcomes: { close: type() } });
const main = defineFlow("main", {
  nodes: { ward, gate, wait, shop },
  start: "ward",
  edges: {
    ward: { open: "gate" },
    gate: { wait: "wait", opened: "shop" },
    wait: { ready: "gate", back: "ward" },
    shop: { close: "ward" }
  }
});
const story = defineFeature("story", {
  flows: [main],
  scenes: [defineScene("ward", { bundle: "ward", layers: {}, projections: [] })]
});

const running: Array<{ stop(): Promise<void> }> = [];

afterEach(async () => {
  for (const app of running.splice(0)) await app.stop();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function pixiIo(): FakeIo {
  const io = createFakeIo();

  io.createTexture = (): Texture =>
    new FakeTexture({ source: { width: 64, height: 64, destroyed: false } }) as never;

  return io;
}

async function startGame(warm = 2) {
  installFakeDom({ width: 1080, height: 1920 });

  const pixi = createFakePixi();
  const io = pixiIo();
  const app = createApp({
    plugins: [worldPlugin, rendererPlugin, assetsPlugin, story],
    pluginConfigs: {
      flow: { mainFlow: main },
      model: { initialPlayer: { visits: 0 }, initialSession: { visits: 0 }, seed: 1 },
      renderer: {
        mount: "#game",
        loadPixi: () => Promise.resolve(pixi.module),
        warm,
        onDemand: true,
        uploads: 1
      },
      assets: { manifest, io, preloadDepth: 0 }
    }
  });
  await app.start();
  running.push(app);
  app.flow.run().catch(() => undefined);

  const frames = async (count: number): Promise<void> => {
    for (let frame = 0; frame < count; frame += 1) {
      for (let turn = 0; turn < 80; turn += 1) await Promise.resolve();
      app.time.step(16);
    }
    for (let turn = 0; turn < 80; turn += 1) await Promise.resolve();
  };

  await frames(40);

  return { app, frames, pixi, io };
}

describe("F293 probe", () => {
  it("baseline opens", async () => {
    const { app, frames } = await startGame();
    app.flow.gate.answer({ intent: "open" });
    await frames(60);
    expect(app.flow.state().path).toBe("shop");
  });

  it.each([0, 1, 2, 3, 5, 8])("device lost %i frames after the tap", async at => {
    const { app, frames, pixi } = await startGame();
    app.flow.gate.answer({ intent: "open" });
    await frames(at);
    pixi.last().lose("unknown");
    await frames(120);
    expect(app.flow.state().path).toBe("shop");
  });

  it.each([0, 1, 2, 3, 5])("webgl-ish: device.lost rejects %i frames after the tap", async at => {
    const { app, frames, pixi } = await startGame();
    app.flow.gate.answer({ intent: "open" });
    await frames(at);
    pixi.last().fail(new Error("gone"));
    await frames(120);
    expect(app.flow.state().path).toBe("shop");
  });

  it("device lost twice in a row during the wait", async () => {
    const { app, frames, pixi } = await startGame();
    app.flow.gate.answer({ intent: "open" });
    await frames(1);
    pixi.last().lose("unknown");
    await frames(1);
    pixi.last().lose("unknown");
    await frames(120);
    expect(app.flow.state().path).toBe("shop");
  });

  it("log.warn of a failed upload throws", async () => {
    const { app, frames, pixi } = await startGame();
    const system = pixi.last().renderer.texture as { initSource(source: unknown): unknown };
    vi.spyOn(system, "initSource").mockImplementation(() => {
      throw new Error("fake: out of memory");
    });
    app.flow.gate.answer({ intent: "open" });
    await frames(120);
    expect(app.flow.state().path).toBe("shop");
  });

  it.each([
    true,
    false
  ])("device lost while files are in flight (release after restore: %s)", async after => {
    const { app, frames, pixi, io } = await startGame();
    io.control.gated = true;
    app.flow.gate.answer({ intent: "open" });
    await frames(3);
    if (!after) io.releaseAll();
    pixi.last().lose("unknown");
    await frames(2);
    io.control.gated = false;
    io.releaseAll();
    await frames(120);
    expect(app.flow.state().path).toBe("shop");
  });

  it("devtools pause during the wait, then resume", async () => {
    const { app, frames } = await startGame();
    app.flow.gate.answer({ intent: "open" });
    await frames(1);
    app.lifecycle.push("devtools");
    await frames(30);
    app.lifecycle.pop("devtools");
    await frames(120);
    expect(app.flow.state().path).toBe("shop");
  });

  it("device lost while paused by devtools", async () => {
    const { app, frames, pixi } = await startGame();
    app.flow.gate.answer({ intent: "open" });
    await frames(1);
    app.lifecycle.push("devtools");
    pixi.last().lose("unknown");
    await frames(30);
    app.lifecycle.pop("devtools");
    await frames(120);
    expect(app.flow.state().path).toBe("shop");
  });

  it("second open after a lost device on the first", async () => {
    const { app, frames, pixi } = await startGame();
    app.flow.gate.answer({ intent: "open" });
    await frames(1);
    pixi.last().lose("unknown");
    await frames(120);
    app.flow.gate.answer({ intent: "close" });
    await frames(10);
    await app.assets.unload("pass");
    await frames(5);
    app.flow.gate.answer({ intent: "open" });
    await frames(120);
    expect(app.flow.state().path).toBe("shop");
  });
});
