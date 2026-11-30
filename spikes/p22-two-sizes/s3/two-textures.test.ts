/**
 * S3 spike: two packed copies of one picture with today's code and only data.
 * (A) separator: bundle `b` holds `k` (small), bundle `b@large` holds the internal key `k#large`.
 * (N) naive: the same key `k` in both bundles.
 * Real world + renderer (fake Pixi) + assets (fake io whose textures are the renderer's FakeTexture) + flow.
 */
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  assetsPlugin,
  createApp,
  createPlugin,
  defineGame,
  Layer,
  rendererPlugin,
  Sprite,
  Transform,
  type,
  worldPlugin
} from "../../../src/index";
import { createFakeIo } from "../../../src/plugins/assets/__tests__/unit/mock-assets";
import { makeTree, pngBytes, removeTree } from "../../../src/plugins/assets/__tests__/unit/scan-fixtures";
import { indexKeys, keysOfBundles, parseManifest } from "../../../src/plugins/assets/manifest";
import { emitKeys } from "../../../src/plugins/assets/scan/emit";
import { checkPacked } from "../../../src/plugins/assets/scan/pack/pack";
import { scanAssets } from "../../../src/plugins/assets/scan/scan";
import type { Events, Manifest } from "../../../src/plugins/assets/types";
import { installFakeDom } from "../../../src/plugins/renderer/__tests__/fake-dom";
import {
  createFakePixi,
  FakeRectangle,
  FakeTexture
} from "../../../src/plugins/renderer/__tests__/fake-pixi";

const { defineNode, defineFlow, defineFeature } = defineGame<{
  player: { visits: number };
  session: Record<string, never>;
  assets: string;
  strings: Record<string, unknown>;
}>();

const rest = defineNode({ rest: true, outcomes: { again: type() } });
const bump = defineNode({
  outcomes: { done: type() },
  run: ({ player, out }) => {
    player.visits += 1;

    return out.done();
  }
});
const main = defineFlow("main", {
  nodes: { rest, bump },
  start: "rest",
  outcomes: {},
  edges: { rest: { again: "bump" }, bump: { done: "rest" } }
});
const feature = defineFeature("s3", { flows: [main] });

/** A packed bundle with one page and one frame. */
function packed(
  name: string,
  key: string,
  side: number,
  mb: number,
  extra: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    feature: "s3",
    tier: "lazy",
    mb,
    ...extra,
    pages: [{ id: `${name}/main-0`, path: `${name}/main-0-0a.webp`, width: side + 4, height: side + 4, mb }],
    files: [
      {
        key,
        width: 256,
        height: 256,
        mb: 0,
        drawn: side,
        atlas: { page: `${name}/main-0`, x: 2, y: 2, width: side, height: side, sourceWidth: 256, sourceHeight: 256 }
      }
    ]
  };
}

/** The scan's manifest: one loose 256 px file `k` in bundle `b`. */
const scanned: Manifest = {
  version: 1,
  bundles: {
    b: { feature: "s3", tier: "lazy", mb: 0.25, files: [{ key: "k", path: "features/s3/assets/k.png", width: 256, height: 256, mb: 0.25 }] },
    c: { feature: "s3", tier: "lazy", mb: 0.25, files: [{ key: "c.other", path: "features/s3/assets/other.png", width: 256, height: 256, mb: 0.25 }] }
  }
};

function separatorRaw(largeExtra: Record<string, unknown> = {}): unknown {
  return {
    version: 2,
    bundles: {
      b: packed("b", "k", 42, 0.4),
      "b@large": packed("b@large", "k#large", 128, 0.5, largeExtra),
      c: packed("c", "c.other", 64, 0.5)
    }
  };
}

function naiveRaw(): unknown {
  return {
    version: 2,
    bundles: {
      b: packed("b", "k", 42, 0.4),
      "b@large": packed("b@large", "k", 128, 0.5),
      c: packed("c", "c.other", 64, 0.5)
    }
  };
}

const heard: { unloaded: Events["assets:bundle-unloaded"][]; loaded: Events["assets:bundle-loaded"][] } = {
  unloaded: [],
  loaded: []
};
const probe = createPlugin("s3Probe", {
  depends: [assetsPlugin],
  hooks: () => ({
    "assets:bundle-unloaded": (payload: Events["assets:bundle-unloaded"]) => {
      heard.unloaded.push(payload);
    },
    "assets:bundle-loaded": (payload: Events["assets:bundle-loaded"]) => {
      heard.loaded.push(payload);
    }
  })
});

const running: Array<{ stop(): Promise<void> }> = [];

afterEach(async () => {
  for (const app of running.splice(0)) await app.stop();
  heard.unloaded.length = 0;
  heard.loaded.length = 0;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const tick = async (times = 80): Promise<void> => {
  for (let index = 0; index < times; index += 1) await Promise.resolve();
};
const settle = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));

async function startApp(raw: unknown, budget = 1) {
  installFakeDom({ width: 1080, height: 1920 });

  const io = createFakeIo();
  const sizes = new Map<string, { width: number; height: number }>();

  for (const bundle of Object.values((raw as { bundles: Record<string, { pages: Array<{ path: string; width: number; height: number }> }> }).bundles)) {
    for (const page of bundle.pages) sizes.set(`/${page.path}`, { width: page.width, height: page.height });
  }

  // The renderer's FakeTexture, so writeSprite reads a real-looking texture.
  io.createTexture = (image => {
    const url = (image as unknown as { url: string }).url;
    const size = sizes.get(url) ?? { width: 64, height: 64 };

    return new FakeTexture({ source: { width: size.width, height: size.height, destroyed: false } }) as never;
  }) as typeof io.createTexture;
  io.sliceTexture = ((page, frame) =>
    new FakeTexture({
      source: (page as unknown as FakeTexture).source,
      frame: new FakeRectangle(frame.x, frame.y, frame.width, frame.height)
    }) as never) as typeof io.sliceTexture;

  const pixi = createFakePixi();
  const app = createApp({
    plugins: [worldPlugin, rendererPlugin, assetsPlugin, probe, feature],
    pluginConfigs: {
      assets: { manifest: raw as Manifest, io, textureBudgetMb: budget },
      flow: { mainFlow: main },
      model: { initialPlayer: { visits: 0 }, initialSession: {}, seed: 1 },
      renderer: { mount: "#game", loadPixi: () => Promise.resolve(pixi.module), warm: 0 }
    }
  });

  await app.start();
  running.push(app);
  app.flow.run().catch(() => undefined);
  await tick();
  app.world.projection.setLayers([{ name: "items", sort: "none" }]);

  const frames = async (count: number): Promise<void> => {
    for (let index = 0; index < count; index += 1) {
      await tick();
      await settle();
      app.time.step(16);
    }
  };
  const spawn = (key: string): number =>
    app.world.ecs.spawn({ kind: "plugin", name: "s3" }, [
      Layer({ name: "items" }),
      Transform({ x: 10, y: 10 }),
      Sprite({ texture: key, width: 56, height: 56 })
    ]);
  const drawnTexture = (entity: number): unknown =>
    (app.renderer.sync.displayOf(entity) as unknown as { texture?: unknown } | undefined)?.texture;

  await frames(2);

  return { app, io, frames, spawn, drawnTexture };
}

describe("S3 data level", () => {
  it("(A) separator: parse, index, keysOf, checkPacked, emitKeys", () => {
    const manifest = parseManifest(separatorRaw());
    const index = indexKeys(manifest);
    const keys = keysOfBundles(manifest);

    console.log("S3A index", JSON.stringify([...index]));
    console.log("S3A keysOf", JSON.stringify([...keys]));
    console.log("S3A checkPacked(scan, A)", JSON.stringify(checkPacked(scanned, manifest)));
    console.log("S3A emitKeys(A) AssetKey/BundleKey\n" + emitKeys(manifest));
    expect(index.get("k")).toBe("b");
    expect(index.get("k#large")).toBe("b@large");
  });

  it("(N) naive: same key in both bundles", () => {
    const manifest = parseManifest(naiveRaw());

    console.log("S3N index", JSON.stringify([...indexKeys(manifest)]));
    console.log("S3N keysOf", JSON.stringify([...keysOfBundles(manifest)]));
    console.log("S3N checkPacked(scan, N)", JSON.stringify(checkPacked(scanned, manifest)));
  });

  it("scan: a declared bundle name with @", async () => {
    const root = await makeTree({
      "features/board/index.ts": "export {};\n",
      "features/board/assets.ts":
        'export const a = { kind: "bundles", map: { "board@large": { tier: "lazy" }, "board.big@large": { tier: "lazy", files: ["big/**"] } } };\n',
      "features/board/assets/cell.png": pngBytes(256, 256),
      "features/board/assets/big/hero.png": pngBytes(512, 512)
    });

    try {
      const result = await scanAssets({
        root,
        manifest: path.join(root, "out", "manifest.json"),
        keys: path.join(root, "out", "assets.ts"),
        write: false
      });

      console.log("S3 scan ok (both declared)", Object.keys(result.manifest.bundles));
    } catch (error) {
      console.log("S3 scan with both declared:", (error as Error).message);
    }

    const root2 = await makeTree({
      "features/board/index.ts": "export {};\n",
      "features/board/assets.ts":
        'export const a = { kind: "bundles", map: { "board.big@large": { tier: "lazy", files: ["big/**"] } } };\n',
      "features/board/assets/cell.png": pngBytes(256, 256),
      "features/board/assets/big/hero.png": pngBytes(512, 512)
    });

    try {
      const result = await scanAssets({
        root: root2,
        manifest: path.join(root2, "out", "manifest.json"),
        keys: path.join(root2, "out", "assets.ts"),
        write: false
      });

      console.log("S3 scan ok board.big@large", JSON.stringify(Object.entries(result.manifest.bundles).map(([n, b]) => [n, b.files.map(f => f.key)])));
      console.log("S3 scan keys\n" + result.keysSource);
    } catch (error) {
      console.log("S3 scan board.big@large:", String(error));
    } finally {
      await removeTree(root);
      await removeTree(root2);
    }
  });
});

describe("S3 runtime (A) separator", () => {
  it("draws k from b and k#large from b@large; budget evicts b@large only when k#large is not drawn", async () => {
    const { app, frames, spawn, drawnTexture } = await startApp(separatorRaw());

    await app.assets.load("b");
    await app.assets.load("b@large");
    const small = spawn("k");

    await frames(3);
    const tex = drawnTexture(small) as FakeTexture | undefined;

    console.log("S3A k drawn frame", tex?.frame.width, "same as assets.texture(k)", tex === app.assets.texture("k"));
    console.log("S3A used([k])", app.renderer.sync.textures.used(["k"]), "used([k#large])", app.renderer.sync.textures.used(["k#large"]));

    await app.assets.load("c");
    await frames(1);
    console.log("S3A budget, only k drawn: unloaded", JSON.stringify(heard.unloaded.map(e => [e.bundle, e.reason, e.keys])));
    console.log("S3A isLoaded b", app.assets.isLoaded("b"), "b@large", app.assets.isLoaded("b@large"), "c", app.assets.isLoaded("c"));
    expect(app.assets.isLoaded("b@large")).toBe(false);
  });

  it("keeps b@large under budget while k#large is drawn; unload invalidates k#large and the view re-resolves", async () => {
    const { app, frames, spawn, drawnTexture } = await startApp(separatorRaw());
    const warn = vi.spyOn(console, "warn");

    await app.assets.load("b");
    await app.assets.load("b@large");
    spawn("k");
    const large = spawn("k#large");

    await frames(3);
    const before = drawnTexture(large) as FakeTexture | undefined;

    console.log("S3A k#large drawn frame", before?.frame.width, "used([k#large])", app.renderer.sync.textures.used(["k#large"]));
    await app.assets.load("c");
    await frames(1);
    console.log("S3A budget, k#large drawn: unloaded", JSON.stringify(heard.unloaded.map(e => [e.bundle, e.reason])));
    console.log("S3A isLoaded b@large", app.assets.isLoaded("b@large"));
    expect(app.assets.isLoaded("b@large")).toBe(true);

    heard.unloaded.length = 0;
    heard.loaded.length = 0;
    app.assets.unload("b@large");
    await frames(1);
    const between = drawnTexture(large) as FakeTexture | undefined;

    console.log("S3A after unload: event", JSON.stringify(heard.unloaded.map(e => [e.bundle, e.reason, e.keys])));
    console.log("S3A after unload: drawn frame", between?.frame.width, "(placeholder WHITE?)", between === FakeTexture.WHITE);
    await frames(4);
    const after = drawnTexture(large) as FakeTexture | undefined;

    console.log("S3A reload events", JSON.stringify(heard.loaded.map(e => [e.bundle, e.reason])));
    console.log("S3A after reload: drawn frame", after?.frame.width, "same as assets.texture", after === app.assets.texture("k#large"));
    void warn;
  });

  it("release leave: b@large (release leave, feature off the stack) goes at a rest only when k#large is not drawn", async () => {
    for (const drawLarge of [false, true]) {
      const raw = separatorRaw({ release: "leave", feature: "s3large" });
      const { app, frames, spawn } = await startApp(raw, 100);

      await app.assets.load("b");
      await app.assets.load("b@large");
      spawn("k");
      if (drawLarge) spawn("k#large");
      await frames(2);
      heard.unloaded.length = 0;
      expect(app.flow.gate.answer({ intent: "again" })).toBe(true);
      await frames(4);
      console.log(
        `S3A leave, k#large drawn=${drawLarge}: unloaded`,
        JSON.stringify(heard.unloaded.map(e => [e.bundle, e.reason])),
        "isLoaded b@large",
        app.assets.isLoaded("b@large"),
        "path",
        app.flow.state().path
      );
      await app.stop();
      running.splice(0);
    }
  });
});

describe("S3 runtime (N) naive", () => {
  it("same key k in both bundles", async () => {
    const { app, frames, spawn, drawnTexture } = await startApp(naiveRaw());

    await app.assets.load("b");
    await app.assets.load("b@large");
    const view = spawn("k");

    await frames(3);
    const tex = drawnTexture(view) as FakeTexture | undefined;

    console.log("S3N k drawn frame width", tex?.frame.width, "assets.texture(k) frame", (app.assets.texture("k") as unknown as FakeTexture | undefined)?.frame.width);
    await app.assets.load("c");
    await frames(1);
    console.log("S3N budget with k drawn: unloaded", JSON.stringify(heard.unloaded.map(e => [e.bundle, e.reason])));
    console.log("S3N isLoaded b", app.assets.isLoaded("b"), "b@large", app.assets.isLoaded("b@large"));

    heard.unloaded.length = 0;
    heard.loaded.length = 0;
    app.assets.unload("b@large");
    await frames(4);
    const after = drawnTexture(view) as FakeTexture | undefined;

    console.log("S3N after unload b@large: events unload", JSON.stringify(heard.unloaded.map(e => [e.bundle, e.reason, e.keys])), "load", JSON.stringify(heard.loaded.map(e => [e.bundle, e.reason])));
    console.log("S3N after unload: drawn frame width", after?.frame.width, "b@large loaded again", app.assets.isLoaded("b@large"));

    heard.unloaded.length = 0;
    app.assets.unload("b");
    await frames(2);
    console.log("S3N unload b while b@large loaded: events", JSON.stringify(heard.unloaded.map(e => [e.bundle, e.keys])), "drawn frame", (drawnTexture(view) as FakeTexture | undefined)?.frame.width);
  });
});
