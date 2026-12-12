import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp, defineGame, defineScene, projection, screen, type } from "../../../../index";
import { animPlugin } from "../../../anim";
import { assetsPlugin } from "../../../assets";
import type { Manifest } from "../../../assets/types";
import { i18nPlugin } from "../../../i18n";
import { inputPlugin } from "../../../input";
import { rendererPlugin } from "../../../renderer";
import { installFakeDom } from "../../../renderer/__tests__/fake-dom";
import { createFakePixi, FakeTexture } from "../../../renderer/__tests__/fake-pixi";
import { scenesPlugin } from "../../../scenes";
import { textPlugin } from "../../../text";
import { worldPlugin } from "../../../world";
import { Tree } from "../../../world/ecs/define";
import { popup } from "../../components";
import { uiPlugin } from "../../index";
import { defineComponent } from "../../jsx/component";
import type { UiNode } from "../../jsx/types";

// ---------------------------------------------------------------------------
// F-ROOT-FAILED: a popup root that throws fails the node that shows it. The root is torn down at once, the wait of
// its gate rejects, and the runner takes its failure path: rollback, a retry at the rest node, then `flow.safeNode`
// with its `recover`. A scene root that throws is torn down too and fails the node that stands through
// `flow.fail`. Two siblings under one key no longer reach Yoga twice. Real flow runner, real Yoga, plain Bun.
// ---------------------------------------------------------------------------

const { defineNode, defineFlow, defineFeature } = defineGame<{
  player: { broken: boolean };
  session: Record<string, never>;
  assets: string;
  strings: Record<string, never>;
}>();

/** How often the safe node's `recover` ran. */
const recovered = { count: 0 };

/** The scene root of the ward: once the player is broken, its view holds an input with no local field. */
const wardScreen = projection({
  name: "ward.screen",
  layer: "ui",
  from: (player: { broken: boolean }) => ({ id: "ward", broken: player.broken }),
  view: (item: { broken: boolean }) => (
    <column key="wardRoot" style={{ width: 1080, height: 1920 }}>
      <text key="wardTitle" style={{ width: 200, height: 40 }} content="ward" />
      {item.broken ? (
        // @ts-expect-error — an input without `local` throws at its enter: the failure under test.
        <input key="wardField" style={{ width: 200, height: 40 }} />
      ) : undefined}
    </column>
  )
});

/** A popup whose view holds an input with no local field: its first build throws half way. */
const BrokenPopup = defineComponent("Broken", {
  outcomes: { close: type() },
  view: () => (
    <panel key="brokenPanel" style={{ width: 400, height: 300 }}>
      <text key="brokenTitle" style={{ width: 200, height: 40 }} content="tasks done" />
      {/* @ts-expect-error — an input without `local` throws at its enter: the failure under test. */}
      <input key="brokenField" style={{ width: 200, height: 40 }} />
    </panel>
  )
});

/** The popup of the iPhone report: two siblings under one key, then the button that answers. */
const DuplicatePopup = defineComponent("Duplicate", {
  outcomes: { claim: type() },
  view: () => (
    <panel key="duplicatePanel" style={{ width: 400, height: 300 }}>
      <text key="line" style={{ width: 100, height: 40 }} content="first" />
      <text key="line" style={{ width: 200, height: 40 }} content="second" />
      <button key="claim" intent="claim" style={{ width: 100, height: 60 }} />
    </panel>
  )
});

/** A popup that breaks on an update: a tap writes its local, and the next render holds an input with no local. */
const FlipPopup = defineComponent("Flip", {
  outcomes: { claim: type() },
  local: { broken: false },
  view: (_props: object, local) => (
    <panel key="flipPanel" style={{ width: 400, height: 300 }}>
      <button key="breakIt" local={{ broken: true }} style={{ width: 100, height: 60 }} />
      <button key="flipClaim" intent="claim" style={{ width: 100, height: 60 }} />
      {local.broken ? (
        // @ts-expect-error — an input without `local` throws at its enter: the failure under test.
        <input key="flipField" style={{ width: 200, height: 40 }} />
      ) : undefined}
    </panel>
  )
});

const home = defineNode({
  rest: true,
  checkpoint: true,
  outcomes: { openBroken: type(), openDuplicate: type(), openFlip: type(), breakWard: type() },
  recover: ({ player }) => {
    recovered.count += 1;
    player.broken = false;
  }
});

/** Writes the state the ward screen cannot draw, and goes on to the ward. */
const breaking = defineNode({
  outcomes: { done: type() },
  run: ({ player, out }) => {
    player.broken = true;

    return out.done();
  }
});

/** The ward rests and waits for a leave nobody gives. */
const ward = defineNode({ rest: true, outcomes: { leave: type() } });

const broken = defineNode({
  rest: true,
  outcomes: { done: type() },
  run: async ({ fx, out }) => {
    await fx(popup(BrokenPopup, {}));

    return out.done();
  }
});

const duplicate = defineNode({
  rest: true,
  outcomes: { claim: type() },
  run: async ({ fx, out }) => {
    await fx(popup(DuplicatePopup, {}));

    return out.claim();
  }
});

const flip = defineNode({
  rest: true,
  outcomes: { claim: type() },
  run: async ({ fx, out }) => {
    await fx(popup(FlipPopup, {}));

    return out.claim();
  }
});

const main = defineFlow("main", {
  nodes: { home, broken, duplicate, flip, breaking, ward },
  start: "home",
  outcomes: {},
  edges: {
    home: {
      openBroken: "broken",
      openDuplicate: "duplicate",
      openFlip: "flip",
      breakWard: "breaking"
    },
    breaking: { done: "ward" },
    ward: { leave: "home" },
    broken: { done: "home" },
    duplicate: { claim: "home" },
    flip: { claim: "home" }
  }
});

const failedFeature = defineFeature("failed", {
  flows: [main],
  ui: [BrokenPopup, DuplicatePopup, FlipPopup],
  projections: [wardScreen]
});

/**
 * Yields the microtask queue to the loop, the way a test waits without a timer.
 *
 * @param times - How many microtasks.
 */
async function tick(times = 60): Promise<void> {
  for (let index = 0; index < times; index += 1) await Promise.resolve();
}

/**
 * Starts the app headless with the flow resting on `home`: two retries, then `home` as the safe node.
 *
 * @returns The started app, one frame in.
 */
async function start() {
  const app = createApp({
    plugins: [
      worldPlugin,
      rendererPlugin,
      inputPlugin,
      assetsPlugin,
      scenesPlugin,
      animPlugin,
      i18nPlugin,
      textPlugin,
      uiPlugin,
      failedFeature
    ],
    pluginConfigs: {
      flow: { mainFlow: main, safeNode: "home", retries: 2 },
      i18n: { locale: "en", fallback: "en" },
      model: { initialPlayer: { broken: false }, initialSession: {}, seed: 1 }
    }
  });

  recovered.count = 0;
  await app.start();
  app.flow.run().catch(() => undefined);
  await tick();
  app.world.projection.setLayers([{ name: "ui", sort: "order" }]);
  app.time.step(16);

  return app;
}

/** The app `start` builds. */
type FailedApp = Awaited<ReturnType<typeof start>>;

const started: FailedApp[] = [];

afterEach(async () => {
  for (const app of started.splice(0)) await app.stop();
});

/**
 * Starts the app and stops it after the test.
 *
 * @returns The started app.
 */
async function startApp(): Promise<FailedApp> {
  const app = await start();

  started.push(app);

  return app;
}

/**
 * The root entities that show one popup component, read from the `Tree` components.
 *
 * @param app - The running app.
 * @param component - The component name.
 * @returns How many there are.
 */
function rootsOf(app: FailedApp, component: string): number {
  let count = 0;

  for (const [, tree] of app.world.ecs.query(Tree)) {
    if (tree.node.type === component) count += 1;
  }

  return count;
}

/**
 * The data of every log entry of one event, in order.
 *
 * @param app - The running app.
 * @param event - The event name.
 * @returns The data of the entries.
 */
function logged<T>(app: Pick<FailedApp, "log">, event: string): T[] {
  return app.log
    .trace()
    .filter(entry => entry.event === event)
    .map(entry => entry.data as T);
}

/** What a `flow:error` entry holds. */
type FlowError = { path: string; retry: boolean; error?: { message?: string } };

/**
 * Runs the loop: microtasks for the runner, then frames, a number of times, and keeps the most roots of a component
 * that stood at once.
 *
 * @param app - The running app.
 * @param component - The popup component to count.
 * @param rounds - How many rounds of microtasks and two frames.
 * @returns The most roots of the component that stood after one frame.
 */
async function run(app: FailedApp, component: string, rounds: number): Promise<number> {
  let most = 0;

  for (let round = 0; round < rounds; round += 1) {
    await tick();

    for (let frame = 0; frame < 2; frame += 1) {
      app.time.step(16);
      most = Math.max(most, rootsOf(app, component));
    }
  }

  return most;
}

describe("a popup root that throws", () => {
  // Bug (F-ROOT-FAILED, iPhone): the popup root that threw stays frozen, the node waits at its gate for good, no draw
  // and no tap; a restart does the same.
  it("fails its node at mount: retried at the rest node, then the safe node with its recover, the root gone each time", async () => {
    const app = await startApp();

    expect(app.flow.gate.answer({ intent: "openBroken" })).toBe(true);

    const most = await run(app, "Broken", 12);
    const errors = logged<FlowError>(app, "flow:error");
    const failures = logged<{ root: string; error?: { message?: string } }>(app, "ui:root-failed");

    expect(errors.map(entry => [entry.path, entry.retry])).toEqual([
      ["broken", true],
      ["broken", true],
      ["broken", false]
    ]);
    expect(errors[0]?.error?.message).toContain('The ui root "Broken" failed at node "broken"');
    expect(failures.map(entry => entry.root)).toEqual(["Broken", "Broken", "Broken"]);
    expect(failures[0]?.error?.message).toContain("An input needs a local field");
    expect(app.flow.state().path).toBe("home");
    expect(recovered.count).toBe(1);
    // Each root is mounted and fails within one frame: none outlives the frame it failed in.
    expect(most).toBe(0);
    expect(rootsOf(app, "Broken")).toBe(0);
    expect(app.ui.find("brokenTitle")).toBeUndefined();
    expect(app.ui.tree().children).toEqual([]);
  });

  // Bug (F-ROOT-FAILED): a popup that throws on an update after its mount is only logged; the node waits.
  it("fails its node on an update: the wait rejects, the node is retried and shows the popup anew", async () => {
    const app = await startApp();

    app.flow.gate.answer({ intent: "openFlip" });
    await run(app, "Flip", 2);

    expect(app.ui.find("flipPanel")).toBeDefined();

    app.input.tap(app.ui.find("breakIt") ?? 0);
    await run(app, "Flip", 4);

    expect(logged<FlowError>(app, "flow:error").map(entry => [entry.path, entry.retry])).toEqual([
      ["flip", true]
    ]);
    expect(app.flow.state().path).toBe("flip");
    expect(rootsOf(app, "Flip")).toBe(1);
    expect(app.ui.find("flipField")).toBeUndefined();
    expect(app.input.tap(app.ui.find("flipClaim") ?? 0)).toBe(true);

    await run(app, "Flip", 2);

    expect(app.flow.state().path).toBe("home");
  });
});

describe("a popup with two siblings under one key", () => {
  // Bug (F-ROOT-FAILED, the iPhone report): the second sibling hands Yoga the node of the first again, Yoga aborts in
  // insertChild, and the popup never answers.
  it("shows the first sibling and answers its gate, with no failure", async () => {
    const app = await startApp();

    app.flow.gate.answer({ intent: "openDuplicate" });
    await run(app, "Duplicate", 2);

    const panel = app.ui.tree() as UiNode;

    expect(logged(app, "ui:root-failed")).toEqual([]);
    expect(logged(app, "flow:error")).toEqual([]);
    expect(logged(app, "ui:duplicate-key")).toEqual([{ key: "line", parent: "duplicatePanel" }]);
    expect(panel.children.map(child => child.key)).toEqual(["line", "claim"]);
    expect(panel.children[0]?.rect.w).toBe(100);
    expect(app.input.tap(app.ui.find("claim") ?? 0)).toBe(true);

    await run(app, "Duplicate", 2);

    expect(app.flow.state().path).toBe("home");
  });
});

describe("a scene root that throws", () => {
  // Bug (F-ROOT-FAILED): a scene root whose view breaks on an update is only logged; it stays half built on screen and
  // the node that stands never hears of it.
  it("fails the node that rests: retried, then the safe node with its recover, the root never left half built", async () => {
    const app = await startApp();
    let halfBuilt = 0;

    app.world.projection.mount(["ward.screen"], { kind: "plugin", name: "test" });
    app.time.step(16);

    expect(app.ui.find("wardTitle")).toBeDefined();
    expect(app.flow.gate.answer({ intent: "breakWard" })).toBe(true);

    // One frame per turn of the runner, as a browser runs its microtasks after each frame.
    for (let round = 0; round < 12; round += 1) {
      await tick();
      app.time.step(16);
      const title = app.ui.find("wardTitle");

      // At the ward the state is broken: a title that stands there is in a root a failure left half built.
      if (title !== undefined && app.flow.state().path === "ward") halfBuilt += 1;
    }

    const errors = logged<FlowError>(app, "flow:error");
    const failures = logged<{ root: string; error?: { message?: string } }>(app, "ui:root-failed");

    expect(errors.map(entry => [entry.path, entry.retry])).toEqual([
      ["ward", true],
      ["ward", true],
      ["ward", false]
    ]);
    expect(errors[0]?.error?.message).toContain('The ui root "ward.screen" failed at node "ward"');
    expect(failures.map(entry => entry.root)).toEqual([
      "ward.screen",
      "ward.screen",
      "ward.screen"
    ]);
    expect(halfBuilt).toBe(0);
    expect(app.flow.state().path).toBe("home");
    expect(recovered.count).toBe(1);
    // The recover wrote a state the screen can draw: the root is built again, whole.
    expect(app.ui.find("wardTitle")).toBeDefined();
    expect(app.ui.find("wardField")).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// A scene root built aside in the node's onEnter scene stage, on the fake page: the build throws on its FIRST build,
// while the node's stages still run, before the node rests.
// ---------------------------------------------------------------------------

/** How often the safe node of the aside game ran its `recover`. */
const asideRecovered = { count: 0 };

/** The one scene bundle, with no files to fetch. */
const asideManifest: Manifest = {
  version: 2,
  bundles: { wardScene: { feature: "aside", tier: "lazy", mb: 0, files: [] } }
};

/** The scene root of the ward: its view always throws at the first build (an input with no local field). */
const asideRoot = projection({
  name: "aside.ward",
  layer: "scene",
  from: () => ({ id: "ward" }),
  view: () => (
    <column key="asideRoot" style={{ width: 1080, height: 1920 }}>
      <text key="asideTitle" style={{ width: 200, height: 40 }} content="ward" />
      {/* @ts-expect-error — an input without `local` throws at its enter: the failure under test. */}
      <input key="asideField" style={{ width: 200, height: 40 }} />
    </column>
  )
});

const asideScene = defineScene("wardScene", {
  bundle: "wardScene",
  layers: { scene: {} },
  projections: [asideRoot]
});
const asideHome = defineNode({
  rest: true,
  checkpoint: true,
  outcomes: { play: type() },
  recover: () => {
    asideRecovered.count += 1;
  }
});
const asideWard = defineNode({ rest: true, scene: "wardScene", outcomes: { leave: type() } });
const asideMain = defineFlow("main", {
  nodes: { home: asideHome, ward: asideWard },
  start: "home",
  outcomes: {},
  edges: { home: { play: "ward" }, ward: { leave: "home" } }
});
const asideFeature = defineFeature("aside", {
  flows: [asideMain],
  scenes: [asideScene],
  projections: [asideRoot]
});

const asideRunning: Array<{ stop(): Promise<void> }> = [];

describe("a scene root built aside that throws on its first build", () => {
  afterEach(async () => {
    for (const app of asideRunning.splice(0)) await app.stop();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  // Bug (F-ROOT-FAILED, the node enters): the failure of a root built in the node's onEnter stages found no node
  // running, was dropped, and the player rested at the node with an open gate over an empty root.
  it("fails the node in its stages: retried, then the safe node with its recover, never resting over an empty root", async () => {
    installFakeDom({ width: 1080, height: 1920 });

    const pixi = createFakePixi();
    const app = createApp({
      plugins: [...screen, asideFeature],
      pluginConfigs: {
        assets: { manifest: asideManifest },
        flow: { mainFlow: asideMain, safeNode: "home", retries: 2 },
        i18n: { locale: "en", fallback: "en" },
        model: { initialPlayer: { broken: false }, initialSession: {}, seed: 1 },
        renderer: { mount: "#game", loadPixi: () => Promise.resolve(pixi.module) }
      }
    });

    asideRecovered.count = 0;
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await app.start();
    asideRunning.push(app);
    app.renderer.sync.textures.provide(() => new FakeTexture({}) as never);
    app.flow.run().catch(() => undefined);

    let resting = 0;

    /**
     * Steps frames of 16 ms, the runner given its turn before each; counts the frames the player rests at the ward
     * with an open gate.
     *
     * @param count - How many.
     */
    const frames = async (count: number): Promise<void> => {
      for (let frame = 0; frame < count; frame += 1) {
        await tick(80);
        app.time.step(16);

        if (app.flow.state().path === "ward" && app.flow.gate.state().open) resting += 1;
      }
    };

    await frames(6);

    expect(app.flow.state().path).toBe("home");
    expect(app.flow.gate.answer({ intent: "play" })).toBe(true);

    await frames(40);

    const errors = logged<FlowError>(app, "flow:error");

    expect(errors.map(entry => [entry.path, entry.retry])).toEqual([
      ["ward", true],
      ["ward", true],
      ["ward", false]
    ]);
    expect(asideRecovered.count).toBe(1);
    expect(app.flow.state().path).toBe("home");
    expect(resting).toBe(0);
    expect(app.ui.find("asideRoot")).toBeUndefined();
    expect(app.ui.find("asideTitle")).toBeUndefined();
  });
});
