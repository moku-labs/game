import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp, createPlugin, defineGame, exit, type } from "../../../../index";
import { animPlugin } from "../../../anim";
import { assetsPlugin } from "../../../assets";
import type {
  AssetsIo,
  DecodedImage,
  Manifest,
  ManifestFile,
  Texture
} from "../../../assets/types";
import { rendererPlugin } from "../../../renderer";
import { installFakeDom } from "../../../renderer/__tests__/fake-dom";
import { FakeRectangle, FakeTexture } from "../../../renderer/__tests__/fake-pixi";
import { Sprite, Transform } from "../../../renderer/components";
import { worldPlugin } from "../../../world";
import { Layer } from "../../../world/ecs/define";
import { Displacement } from "../../filters/builtins";
import { effectsPlugin } from "../../index";
import { Emitter } from "../../particles/component";
import { defineEmitter } from "../../particles/define";
import { createFakeEffectsPixi, FakeFxParticleContainer } from "../fake-effects-pixi";

// ---------------------------------------------------------------------------
// Integration: a bundle that goes while its particles fly. The real world,
// renderer (fake Pixi, fake DOM), assets (inline manifest, in-memory io that
// really destroys), anim and effects. A probe hook stands before effects on
// `assets:bundle-unloaded`, as `text` and `audio` do in a game: effects' own
// handler then runs a microtask later, after the frame that drew (F309).
// ---------------------------------------------------------------------------

afterEach(() => {
  vi.unstubAllGlobals();
});

const { defineNode, defineFlow, defineFeature } = defineGame<{
  player: Record<string, never>;
  session: Record<string, never>;
  assets: string;
  strings: Record<string, unknown>;
}>();

const confetti = defineEmitter("fx.confetti", {
  textures: ["win.confetti"],
  burst: 20,
  lifeMs: [500, 500],
  speed: [100, 200]
});

const home = defineNode({ outcomes: { quit: type() }, rest: true });
const main = defineFlow("main", {
  nodes: { home },
  start: "home",
  outcomes: { over: type() },
  edges: { home: { quit: exit("over") } }
});

const winFeature = defineFeature("win", { flows: [main], emitters: [confetti] });

/**
 * One texture file.
 *
 * @param key - The asset key.
 * @returns The manifest entry.
 */
function file(key: string): ManifestFile {
  return { key, path: `features/win/assets/${key}.png`, width: 32, height: 32, mb: 0.004 };
}

const manifest: Manifest = {
  version: 1,
  bundles: {
    win: { feature: "win", tier: "scene", mb: 0.004, files: [file("win.confetti")] },
    other: { feature: "win", tier: "scene", mb: 0.004, files: [file("other.leaf")] },
    third: { feature: "win", tier: "scene", mb: 0.004, files: [file("third.leaf")] }
  }
};

/**
 * The in-memory io: each file is a texture over a source of its own, and an unload destroys it as Pixi does.
 *
 * @returns The io.
 */
function createIo(): AssetsIo {
  return {
    fetch: () =>
      Promise.resolve({
        ok: true,
        status: 200,
        // eslint-disable-next-line unicorn/no-null -- a Response answers a missing header with null.
        headers: { get: () => null },
        json: () => Promise.resolve({}),
        blob: () => Promise.resolve(new Blob(["png"])),
        text: () => Promise.resolve(""),
        arrayBuffer: () => Promise.resolve(new ArrayBuffer(8))
      }),
    decode: () => Promise.resolve({ width: 32, height: 32 } as unknown as DecodedImage),
    createTexture: () =>
      new FakeTexture({
        source: { width: 32, height: 32, destroyed: false },
        frame: new FakeRectangle(0, 0, 32, 32)
      }) as unknown as Texture,
    sliceTexture: () => ({ label: "slice" }) as unknown as Texture,
    destroyTexture: texture => {
      (texture as unknown as FakeTexture).destroy(true);
    }
  };
}

/** A hook on the unload that runs before effects' own, as `text` and `audio` do in a game. */
const earlierHook = createPlugin("unloadLiveProbe", {
  depends: [assetsPlugin],
  hooks: () => ({ "assets:bundle-unloaded": (): void => undefined })
});

/** Yields the microtask queue to the flow loop. */
async function tick(times = 60): Promise<void> {
  for (let index = 0; index < times; index += 1) await Promise.resolve();
}

/**
 * Starts the game with bundles loaded and a confetti burst flying in the `fx` layer.
 *
 * @param options - The texture budget, and the bundles loaded before the burst: `win` and `other` by default.
 * @param options.budgetMb - `textureBudgetMb`; the default of `assets` when left out.
 * @param options.loads - The bundles loaded before the burst.
 * @param options.freedByRenderer - True to destroy textures through the renderer, as the io of a game does.
 * @returns The app and the host of the burst.
 */
async function startBurst(
  options: { budgetMb?: number; loads?: readonly string[]; freedByRenderer?: boolean } = {}
) {
  installFakeDom({ width: 1080, height: 1920 });

  const pixi = createFakeEffectsPixi({ kind: "webgpu" });
  const io = createIo();
  const app = createApp({
    plugins: [
      worldPlugin,
      rendererPlugin,
      assetsPlugin,
      animPlugin,
      earlierHook,
      effectsPlugin,
      winFeature
    ],
    pluginConfigs: {
      flow: { mainFlow: main },
      model: { initialPlayer: {}, initialSession: {}, seed: 1 },
      renderer: { mount: "#game", loadPixi: () => Promise.resolve(pixi.module), warm: 0 },
      assets: {
        manifest,
        io,
        ...(options.budgetMb === undefined ? {} : { textureBudgetMb: options.budgetMb })
      }
    }
  });

  await app.start();
  if (options.freedByRenderer === true) {
    io.destroyTexture = texture => app.renderer.sync.textures.destroy(texture);
  }

  app.flow.run().catch(() => undefined);
  await tick();
  for (const bundle of options.loads ?? ["win", "other"]) await app.assets.load(bundle);

  app.world.projection.setLayers([{ name: "fx", sort: "order" }]);

  const host = app.world.ecs.spawn({ kind: "plugin", name: "test" }, [
    Emitter({ effect: "fx.confetti" }),
    Transform({ x: 540, y: 900 }),
    Layer({ name: "fx" })
  ]);

  app.time.step(16);
  app.time.step(16);

  return { app, host };
}

describe("a bundle that goes while its particles fly", () => {
  it("retires the burst before unload returns, so no frame draws its destroyed texture (F309)", async () => {
    const { app } = await startBurst();
    const burst = FakeFxParticleContainer.made.at(-1);

    expect(burst?.particleChildren.length).toBeGreaterThan(0);
    expect(burst?.destroyed).toBe(false);

    app.assets.unload("win");

    // No microtask has run: the hook of effects is still waiting behind the probe's.
    expect(burst?.destroyed).toBe(true);
    expect(app.effects.stats().emitters).toBe(0);

    await app.stop();
  });

  it("takes the orphan of the bundle too, and an unload of another bundle leaves the burst flying", async () => {
    const { app, host } = await startBurst();
    const burst = FakeFxParticleContainer.made.at(-1);

    // The host goes: the burst flies on as an orphan.
    app.world.ecs.despawn(host);
    app.time.step(16);
    app.assets.unload("other");

    expect(burst?.destroyed).toBe(false);
    expect(app.effects.stats().particles).toBeGreaterThan(0);

    app.assets.unload("win");

    expect(burst?.destroyed).toBe(true);

    await app.stop();
  });

  it("retires a Displacement whose map texture went before unload returns", async () => {
    const { app } = await startBurst();

    app.world.ecs.spawn({ kind: "plugin", name: "test" }, [
      Sprite({ texture: "other.leaf" }),
      Transform({ x: 100, y: 100 }),
      Layer({ name: "fx" }),
      Displacement({ map: "win.confetti" })
    ]);
    app.time.step(16);
    app.time.step(16);

    expect(app.effects.stats().filters).toBe(1);

    app.assets.unload("win");

    expect(app.effects.stats().filters).toBe(0);

    await app.stop();
  });
});

describe("a bundle unloaded in the middle of a frame (F-UNLOAD-DRAWN)", () => {
  // Bug: the burst and the wave vanished in the middle of the scene change, and on the way the frame drew a texture that
  // was gone.
  it("lets the burst and the Displacement draw on, and frees the texture after the last of them", async () => {
    const { app, host } = await startBurst({ freedByRenderer: true });
    const burst = FakeFxParticleContainer.made.at(-1);
    const waved = app.world.ecs.spawn({ kind: "plugin", name: "test" }, [
      Sprite({ texture: "other.leaf" }),
      Transform({ x: 100, y: 100 }),
      Layer({ name: "fx" }),
      Displacement({ map: "win.confetti" })
    ]);

    app.time.step(16);
    app.time.step(16);
    expect(app.effects.stats().filters).toBe(1);

    const map = app.assets.texture("win.confetti");
    const off = app.time.onFrame("signals", () => {
      if (app.assets.isLoaded("win")) app.assets.unload("win");
    });

    app.time.step(16);
    off();
    app.time.step(16);

    expect([map?.destroyed, burst?.destroyed, app.effects.stats().filters]).toEqual([
      false,
      false,
      1
    ]);

    app.world.ecs.despawn(host);
    for (let index = 0; index < 40; index += 1) app.time.step(16);

    expect(burst?.destroyed).toBe(true);
    expect(map?.destroyed).toBe(false);

    app.world.ecs.despawn(waved);
    app.time.step(16);
    app.time.step(16);

    expect(map?.destroyed).toBe(true);

    await app.stop();
  });
});

describe("a bundle whose particles still fly is held (F310)", () => {
  it("is passed over by the budget until the last particle landed, orphans included", async () => {
    // Room for one bundle of 0.004 MB: every second load asks the budget to take one.
    const { app, host } = await startBurst({ budgetMb: 0.006, loads: ["win"] });
    const burst = FakeFxParticleContainer.made.at(-1);

    // The host goes: the burst flies on as an orphan and draws "win.confetti" with no view of the key.
    app.world.ecs.despawn(host);
    app.time.step(16);
    await app.assets.load("other");

    expect(app.assets.isLoaded("win")).toBe(true);
    expect(burst?.destroyed).toBe(false);

    for (let index = 0; index < 40; index += 1) app.time.step(16);

    expect(app.effects.stats().particles).toBe(0);

    // Nothing flies any more: the next load takes "win", the least used bundle.
    await app.assets.load("third");

    expect(app.assets.isLoaded("win")).toBe(false);
    expect(app.assets.isLoaded("third")).toBe(true);

    await app.stop();
  });
});

// A `release: "leave"` bundle of a feature that is not on the stack: a burst of its confetti flies on after the rest
// that releases it.
const firstRest = defineNode({ outcomes: { go: type() }, rest: true });
const secondRest = defineNode({ outcomes: { stay: type() }, rest: true });
const walk = defineFlow("walk.main", {
  nodes: { firstRest, secondRest },
  start: "firstRest",
  outcomes: {},
  edges: { firstRest: { go: "secondRest" }, secondRest: { stay: "secondRest" } }
});
const walkFeature = defineFeature("walk", { flows: [walk], emitters: [confetti] });
const leaveManifest: Manifest = {
  version: 1,
  bundles: {
    win: {
      feature: "fx",
      tier: "lazy",
      release: "leave",
      mb: 0.004,
      files: [file("win.confetti")]
    }
  }
};

describe("a released leave bundle whose particles still fly (F310)", () => {
  it("is parked at the release and unloaded once the last particle landed", async () => {
    installFakeDom({ width: 1080, height: 1920 });

    const pixi = createFakeEffectsPixi({ kind: "webgpu" });
    const app = createApp({
      plugins: [worldPlugin, rendererPlugin, assetsPlugin, animPlugin, effectsPlugin, walkFeature],
      pluginConfigs: {
        flow: { mainFlow: walk },
        model: { initialPlayer: {}, initialSession: {}, seed: 1 },
        renderer: { mount: "#game", loadPixi: () => Promise.resolve(pixi.module), warm: 0 },
        assets: { manifest: leaveManifest, io: createIo() }
      }
    });

    await app.start();
    app.flow.run().catch(() => undefined);

    /**
     * Steps frames of 16 ms, the runner given its turn before each.
     *
     * @param count - How many.
     */
    const frames = async (count: number): Promise<void> => {
      for (let frame = 0; frame < count; frame += 1) {
        await tick(80);
        app.time.step(16);
      }
    };

    await frames(12);
    expect(app.flow.state().path).toBe("firstRest");
    await app.assets.load("win");
    app.world.projection.setLayers([{ name: "fx", sort: "order" }]);

    const host = app.world.ecs.spawn({ kind: "plugin", name: "test" }, [
      Emitter({ effect: "fx.confetti" }),
      Transform({ x: 540, y: 900 }),
      Layer({ name: "fx" })
    ]);

    await frames(2);
    app.world.ecs.despawn(host);
    await frames(1);

    // The next node's entry runs the release the rest marked: no view draws "win", but its orphan still flies.
    expect(app.flow.gate.answer({ intent: "go" })).toBe(true);
    await frames(2);

    expect(app.flow.state().path).toBe("secondRest");
    expect(app.effects.stats().particles).toBeGreaterThan(0);
    expect(app.assets.isLoaded("win")).toBe(true);

    // Each sync asks again: the frame after the last particle landed, the bundle goes.
    await frames(40);

    expect(app.effects.stats().particles).toBe(0);
    expect(app.assets.isLoaded("win")).toBe(false);

    await app.stop();
  });
});
