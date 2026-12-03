/**
 * @file assets plugin — a `ready` over several `release: "leave"` bundles (F282, A Memory Missing's shop gate: a family's
 * art and its `@large` copy, named by no mounted scene). One was there and the other missing: the answer dropped the hold of the
 * one that was there, the release after the rest took it, the next ask loaded it and dropped the other. The two swapped
 * forever, about every 33 ms, and the shop never opened. `ready-leave.test.ts` covers one bundle.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp, createPlugin, defineGame, ready, type } from "../../../../index";
import { rendererPlugin } from "../../../renderer";
import { installFakeDom } from "../../../renderer/__tests__/fake-dom";
import { createFakePixi, FakeTexture } from "../../../renderer/__tests__/fake-pixi";
import { defineScene } from "../../../scenes/define";
import { worldPlugin } from "../../../world";
import { assetsPlugin } from "../../index";
import type { Events, Manifest, Texture } from "../../types";
import { createFakeIo, type FakeIo } from "../unit/mock-assets";

const { defineNode, defineFlow, defineFeature } = defineGame<{
  player: { visits: number };
  session: { visits: number };
  assets: string;
  strings: Record<string, unknown>;
}>();

/** A family's art and its large copy. */
const BUNDLES = ["family", "family@large"] as const;

/**
 * Builds the manifest: only the shop's scene names the two, and their feature has no node on the stack. Without files their
 * loads end within a few microtasks.
 *
 * @param mb - What each of the two counts against the texture budget.
 * @param failing - Whether the large copy has a file that answers 404.
 * @returns The manifest.
 */
function manifestOf(mb: number, failing: boolean): Manifest {
  const broken = { key: "family@large/main", path: "/broken.png", width: 1, height: 1, mb: 0 };

  return {
    version: 1,
    bundles: {
      ward: { feature: "story", tier: "scene", mb: 0, files: [] },
      family: { feature: "board", tier: "scene", release: "leave", mb, files: [] },
      "family@large": {
        feature: "board",
        tier: "lazy",
        release: "leave",
        mb,
        files: failing ? [broken] : []
      }
    }
  };
}

/** How many unloads mean the loop: the probe throws there, so a regression fails instead of hanging. */
const LOOP = 20;

// The shop's gate: `gate` asks for the art and rests on `wait` until it is there.
const ward = defineNode({ rest: true, scene: "ward", outcomes: { open: type() } });
const gate = defineNode({
  outcomes: { wait: type(), opened: type() },
  run: async ({ fx, out }) => {
    asks += 1;

    return (await fx(ready([...BUNDLES]))) === false ? out.wait() : out.opened();
  }
});
const wait = defineNode({
  rest: true,
  inbox: ["ready"],
  outcomes: { ready: type(), back: type() }
});
const shop = defineNode({ rest: true, scene: "shop", outcomes: { close: type() } });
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
  scenes: [
    defineScene("ward", { bundle: "ward", layers: {}, projections: [] }),
    defineScene("shop", { bundle: "ward", bundles: () => named, layers: {}, projections: [] })
  ]
});

/** Each unload, in order. */
const unloads: string[] = [];

/** What the shop's scene names. */
let named: readonly string[] = BUNDLES;

/** How many times `gate` asked. */
let asks = 0;

const probePlugin = createPlugin("readyLivelockProbe", {
  depends: [assetsPlugin],
  hooks: () => ({
    "assets:bundle-unloaded": ({ bundle, reason }: Events["assets:bundle-unloaded"]) => {
      unloads.push(`${bundle} ${reason}`);
      // A loop that never leaves the microtask queue starves the test's timeout: end it here.
      if (unloads.length === LOOP) throw new Error("the bundles swap in a loop");
    }
  })
});

const running: Array<{ stop(): Promise<void> }> = [];

afterEach(async () => {
  for (const app of running.splice(0)) await app.stop();
  unloads.length = 0;
  asks = 0;
  named = BUNDLES;
  vi.unstubAllGlobals();
});

/**
 * The fake io with textures the fake Pixi can upload: each image gets a source of its own.
 *
 * @returns The io.
 */
function pixiIo(): FakeIo {
  const io = createFakeIo();

  io.status.set("/broken.png", 404);

  io.createTexture = (): Texture =>
    new FakeTexture({ source: { width: 128, height: 128, destroyed: false } }) as never;

  return io;
}

/**
 * Starts the game on the ward, every file served at once.
 *
 * @param options - What differs.
 * @param options.budgetMb - The texture budget.
 * @param options.mb - What each bundle costs against it.
 * @param options.failing - Whether the large copy cannot load.
 * @returns The app and the frame driver.
 */
async function startGame({ budgetMb = 250, mb = 0, failing = false } = {}) {
  installFakeDom({ width: 1080, height: 1920 });

  const pixi = createFakePixi();
  const app = createApp({
    plugins: [worldPlugin, rendererPlugin, assetsPlugin, probePlugin, story],
    pluginConfigs: {
      flow: { mainFlow: main },
      model: { initialPlayer: { visits: 0 }, initialSession: { visits: 0 }, seed: 1 },
      renderer: {
        mount: "#game",
        loadPixi: () => Promise.resolve(pixi.module),
        warm: 0,
        onDemand: true
      },
      assets: {
        manifest: manifestOf(mb, failing),
        io: pixiIo(),
        preloadDepth: 0,
        textureBudgetMb: budgetMb
      }
    }
  });
  await app.start();
  running.push(app);
  app.flow.run().catch(() => undefined);

  /**
   * Gives the runner and the loads their turn, then steps frames of 16 ms.
   *
   * @param count - How many frames.
   */
  const frames = async (count: number): Promise<void> => {
    for (let frame = 0; frame < count; frame += 1) {
      for (let turn = 0; turn < 80; turn += 1) await Promise.resolve();
      app.time.step(16);
    }

    for (let turn = 0; turn < 80; turn += 1) await Promise.resolve();
  };

  await frames(2);

  return { app, frames };
}

describe("assets integration: a ready over several leave bundles (F282)", () => {
  // Bug: the one that was there was let go while the node rested on the list, so the two swapped forever.
  it.each(BUNDLES)("opens with %s there and the other missing, nothing unloaded", async there => {
    const { app, frames } = await startGame();

    await app.assets.warm(there);
    expect(app.flow.gate.answer({ intent: "open" })).toBe(true);
    await frames(30);

    expect(app.flow.state().path).toBe("shop");
    expect(asks).toBe(2);
    expect(unloads).toEqual([]);
  });

  // Bug: a list that held for good: the art of a shop left stays under every screen after.
  it("ends the hold once the answer is true: the release after the next rest takes both", async () => {
    const { app, frames } = await startGame();

    await app.assets.warm("family");
    expect(app.flow.gate.answer({ intent: "open" })).toBe(true);
    await frames(6);
    expect(app.flow.gate.answer({ intent: "close" })).toBe(true);
    await frames(4);

    expect(app.flow.state().path).toBe("ward");
    expect(unloads.toSorted()).toEqual(["family leave", "family@large leave"]);
  });

  // Bug: a wait left by Back holds what was there for ever; or lets it go while the player still waits.
  it("holds through the wait and ends the hold of a wait left by Back at its second rest", async () => {
    const { app, frames } = await startGame();
    const upload = Promise.withResolvers<boolean>();

    await app.assets.warm("family");
    // The other's upload does not end while the player waits.
    vi.spyOn(app.renderer.sync.textures, "upload").mockReturnValue(upload.promise as never);
    expect(app.flow.gate.answer({ intent: "open" })).toBe(true);
    await frames(6);
    expect(app.flow.state().path).toBe("wait");
    expect(unloads).toEqual([]);

    // The ward's rest is the second: the hold ends there, and the bundles go, once.
    expect(app.flow.gate.answer({ intent: "back" })).toBe(true);
    await frames(4);
    expect(app.flow.state().path).toBe("ward");
    expect(unloads.toSorted()).toEqual(["family leave", "family@large leave"]);

    expect(app.flow.gate.answer({ intent: "open" })).toBe(true);
    await frames(4);
    expect(unloads).toHaveLength(2);

    // The ask after it loads them again and the window opens once the upload ended.
    upload.resolve(true);
    await frames(20);
    expect(app.flow.state().path).toBe("shop");
    expect(unloads).toHaveLength(2);
  });

  // Bug: a bundle that cannot load keeps the node resting, or swaps with the one that did.
  it("opens when one of the list fails, nothing unloaded", async () => {
    // A scene that names a broken bundle does not mount: the shop draws without it.
    named = ["family"];

    const { app, frames } = await startGame({ failing: true });

    await app.assets.warm("family");
    expect(app.flow.gate.answer({ intent: "open" })).toBe(true);
    await frames(30);

    expect(app.flow.state().path).toBe("shop");
    expect(asks).toBe(2);
    expect(unloads).toEqual([]);
  });

  // Bug: a set that does not fit the budget is evicted piece by piece under the node, and it asks for ever (F190).
  it("opens over the budget: the held set stays until the answer is true", async () => {
    const { app, frames } = await startGame({ budgetMb: 0.05, mb: 0.1 });

    await app.assets.warm("family");
    expect(app.flow.gate.answer({ intent: "open" })).toBe(true);
    await frames(30);

    expect(app.flow.state().path).toBe("shop");
    expect(asks).toBe(2);
    // The pass of the shop's rest runs after the answer, before the scene names them: it takes both once, and the scene
    // loads them back.
    expect(unloads.toSorted()).toEqual(["family budget", "family@large budget"]);
    expect(BUNDLES.map(name => app.assets.isLoaded(name))).toEqual([true, true]);
  });
});
