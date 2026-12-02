/**
 * @file assets plugin — `ready` and a warm record that waits under an owned motion, on the real app (F268): the real
 * time, flow, world, anim, renderer (on the fake page and fake Pixi) and assets. The shape of the ladder repro: a gated
 * window is committed while the dim's fade-in runs, so its warm record waits for the motion to end and `left()` is
 * infinite meanwhile; a `ready` answered then used to post at once, and the window opened before its view was built.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp, defineGame, ready, Transform, type } from "../../../../index";
import { animPlugin } from "../../../anim";
import { rendererPlugin } from "../../../renderer";
import { installFakeDom } from "../../../renderer/__tests__/fake-dom";
import { createFakePixi } from "../../../renderer/__tests__/fake-pixi";
import { worldPlugin } from "../../../world";
import { component } from "../../../world/ecs/define";
import { projection } from "../../../world/projection/define";
import { assetsPlugin } from "../../index";
import { createFakeIo } from "../unit/mock-assets";

const { defineNode, defineFlow, defineFeature } = defineGame<{
  player: { visits: number };
  session: { visits: number };
  assets: string;
  strings: Record<string, unknown>;
}>();

/** What the window's view is made of: a page, so a test counts the built views. */
const Page = component("Page", { page: "" });

/** The window the dim holds: shown never here, warm on its main page. */
const vitrine = projection({
  name: "vitrine",
  layer: "ui",
  from: (): Array<{ id: string }> => [],
  key: (item: { id: string }) => item.id,
  view: () => [Page({ page: "main" })],
  warm: (): { id: string } => ({ id: "vitrine" })
});

// A transit node asks `ready` for nothing but the warm-up and the warm view; the rest node takes the event.
const home = defineNode({ rest: true, outcomes: { open: type() } });
const resume = defineNode({
  outcomes: { wait: type(), open: type() },
  run: async ({ fx, out }) => {
    if ((await fx(ready([]))) === false) return out.wait();

    return out.open();
  }
});
const wait = defineNode({
  rest: true,
  inbox: ["ready"],
  outcomes: { ready: type(), back: type() }
});
const opened = defineNode({ rest: true, outcomes: { leave: type() } });
const main = defineFlow("main", {
  nodes: { home, resume, wait, opened },
  start: "home",
  edges: {
    home: { open: "resume" },
    resume: { wait: "wait", open: "opened" },
    wait: { ready: "resume", back: "home" },
    opened: { leave: "home" }
  }
});
const game = defineFeature("ladder", { flows: [main], components: [Page], projections: [vitrine] });

const running: Array<{ stop(): Promise<void> }> = [];

afterEach(async () => {
  for (const app of running.splice(0)) await app.stop();
  vi.unstubAllGlobals();
});

/**
 * Starts the game on `home` with the window mounted, a press-like motion owning a field that runs 250 ms, and the
 * frame that finds the window's record waiting behind it.
 *
 * @returns The app and the frame driver.
 */
async function startGame() {
  installFakeDom({ width: 1080, height: 1920 });

  const pixi = createFakePixi();
  const app = createApp({
    plugins: [worldPlugin, rendererPlugin, animPlugin, assetsPlugin, game],
    pluginConfigs: {
      flow: { mainFlow: main },
      model: { initialPlayer: { visits: 0 }, initialSession: { visits: 0 }, seed: 1 },
      renderer: {
        mount: "#game",
        loadPixi: () => Promise.resolve(pixi.module),
        warm: 0,
        onDemand: true
      },
      assets: { manifest: { version: 1, bundles: {} }, io: createFakeIo(), preloadDepth: 0 }
    }
  });

  await app.start();
  running.push(app);
  app.flow.run().catch(() => undefined);

  /**
   * Gives the runner its turn, then steps frames of 16 ms.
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

  app.world.projection.setLayers([{ name: "ui", sort: "order" }]);
  app.world.projection.mount(["vitrine"], { kind: "plugin", name: "test" });

  // The dim's fade-in: a motion that owns its fields, 250 ms long, on an element of another owner.
  const owner = { kind: "plugin", name: "ui" } as const;
  const dim = app.world.ecs.spawn(owner, [Transform()]);

  app.world.projection
    .viewOf(dim, owner)
    ?.tween(Transform, { scale: 0.9 }, { ms: 250, ease: "linear" });

  return { app, frames };
}

describe("assets integration: ready waits for a waiting warm record (F268)", () => {
  // Bug: `ready` answers true while the window's record waits behind the dim's fade-in (`left()` is infinite): the
  // flow moves on and the window opens before its view is built (the ladder's first frame had its timer at alpha 0).
  it("rests on wait while the record waits under the motion, and opens only on a built view", async () => {
    const { app, frames } = await startGame();
    const pages = (): number => [...app.world.ecs.query(Page)].length;

    // The frame that finds the record held behind the motion.
    await frames(1);

    expect(app.world.projection.waiting()).toBe(true);
    expect(app.flow.gate.answer({ intent: "open" })).toBe(true);
    await frames(2);

    expect(app.world.projection.waiting()).toBe(true);
    expect(app.flow.state().path).toBe("wait");
    expect(pages()).toBe(0);

    // The fade-in ends, the record builds, and only then does the node go on.
    for (let frame = 0; frame < 40 && app.flow.state().path === "wait"; frame += 1) {
      await frames(1);
    }

    expect(app.flow.state().path).toBe("opened");
    expect(app.world.projection.waiting()).toBe(false);
    expect(pages()).toBe(1);
  });
});
