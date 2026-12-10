import { afterEach, describe, expect, it, vi } from "vitest";
import { read } from "../../../flow/doors/read";
import { Layer, Order, Tree } from "../../../world/ecs/define";
import type { DescriptionNode } from "../../../world/projection/types";
import { locateSource } from "../../inspect";
import type { UiNode } from "../../jsx/types";
import { mountScreens, startSlotApp } from "../slot-app";
import { type StackApp, settle, startStackApp } from "../stack-app";

// ---------------------------------------------------------------------------
// E22: every root node of `tree()` carries `draw`, the place the renderer draws it in; a
// `game.locate` target carries one on the same scale. Real apps, real flow, real layers.
// ---------------------------------------------------------------------------

afterEach(() => {
  vi.unstubAllGlobals();
});

/** The owner of what a test spawns or mounts by hand. */
const owner = { kind: "plugin", name: "test" } as const;

/**
 * The root nodes of the snapshot: the one node when one root is mounted, else the children of the
 * `screen` wrapper.
 *
 * @param app - The running app.
 * @returns The root nodes, in the order `tree()` lists them.
 */
function rootsOf(app: StackApp): UiNode[] {
  const tree = app.ui.tree();

  return tree.type === "screen" && tree.key === undefined ? tree.children : [tree];
}

/**
 * Finds the root node of one key.
 *
 * @param app - The running app.
 * @param key - The key of the root element.
 * @returns Its draw number, failing the test when it is not a root or carries none.
 */
function drawOf(app: StackApp, key: string): number {
  const draw = rootsOf(app).find(node => node.key === key)?.draw;

  expect(draw).toBeDefined();

  return draw ?? Number.NaN;
}

/**
 * Spawns a root by hand at an order; a `Tree` written by hand draws in `ui`.
 *
 * @param app - The running app.
 * @param key - The key of its element.
 * @param order - Its `Order`.
 */
function spawnRoot(app: StackApp, key: string, order: number): void {
  const node = (<column key={key} style={{ width: 100, height: 100 }} />) as DescriptionNode;

  app.world.ecs.spawn(owner, [Tree({ node }), Order({ value: order })]);
}

/**
 * Opens the settings popup from `home`.
 *
 * @param app - The running app.
 */
async function openSettings(app: StackApp): Promise<void> {
  expect(app.flow.gate.answer({ intent: "openSettings" })).toBe(true);
  await settle(app);
}

/**
 * Every node of a subtree, the top included.
 *
 * @param node - The top of the subtree.
 * @returns The nodes, depth first.
 */
function flat(node: UiNode): UiNode[] {
  return [node, ...node.children.flatMap(child => flat(child))];
}

describe("UiNode.draw on tree()", () => {
  it("numbers a popup above the screen under it and leaves the screen's number where it was", async () => {
    // Bug caught: the field missing, the sign reversed, or a popup shifting the number of the screen below it.
    const app = await startStackApp();

    mountScreens(app, ["slotScreen"]);

    const alone = drawOf(app, "slotRoot");

    await openSettings(app);

    expect(drawOf(app, "settingsPanel")).toBeGreaterThan(drawOf(app, "slotRoot"));
    expect(drawOf(app, "slotRoot")).toBe(alone);
    expect(drawOf(app, "slotRoot")).toBe(drawOf(app, "slotRoot"));

    await app.stop();
  });

  it("puts draw on a root node alone: no node below a root has one", async () => {
    // Bug caught: the field copied onto every node of the subtree.
    const app = await startStackApp();

    mountScreens(app, ["slotScreen"]);
    await openSettings(app);

    const below = rootsOf(app).flatMap(root => root.children.flatMap(child => flat(child)));

    expect(below.length).toBeGreaterThan(1);
    expect(below.filter(node => node.draw !== undefined)).toEqual([]);

    await app.stop();
  });

  it("reports a popup below a screen whose Order is higher, whatever the order of the list", async () => {
    // Bug caught: the number copied from the position in the list, where popups always come first.
    const app = await startStackApp();

    await openSettings(app);
    spawnRoot(app, "overRoot", 50);
    app.time.step(16);

    expect(rootsOf(app).map(node => node.key)).toEqual(["settingsPanel", "overRoot"]);
    expect(drawOf(app, "settingsPanel")).toBeLessThan(drawOf(app, "overRoot"));

    await app.stop();
  });

  it("gives the lone root a draw and the empty screen none", async () => {
    // Bug caught: the single-root answer built without the field, or the empty wrapper given one.
    const app = await startStackApp();

    expect(app.ui.tree()).toMatchObject({ type: "screen", children: [] });
    expect(app.ui.tree().draw).toBeUndefined();

    mountScreens(app, ["slotScreen"]);

    expect(app.ui.tree().key).toBe("slotRoot");
    expect(app.ui.tree().draw).toBeTypeOf("number");

    await app.stop();
  });
});

describe("draw of a root laid out in a slot", () => {
  it("is the number of the root that holds its slot", async () => {
    // Bug caught: a slotted root ranked on its own, as if it drew over or under its host.
    const { app } = await startSlotApp();

    mountScreens(app, ["slot.host", "slot.row"]);

    const roots = app.ui.tree().children;
    const host = roots.find(node => node.key !== "slotRowRoot");
    const row = roots.find(node => node.key === "slotRowRoot");

    expect(row?.draw).toBeDefined();
    expect(row?.draw).toBe(host?.draw);

    await app.stop();
  });
});

/**
 * The stack app with a screen, a token view the game put on the `ui` layer at `Order` 0 (the
 * screen draws at -1, the popup at 1), and the settings popup open; the renderer is inert, so a
 * spy answers the box of the token.
 *
 * @returns The running app.
 */
async function viewUnderAPopup(): Promise<StackApp> {
  const app = await startStackApp();

  // `toggleScreen` hosts nothing: the token is no child of it.
  mountScreens(app, ["toggleScreen"]);
  app.world.projection.mount(["tokens"], owner);
  await openSettings(app);

  const token = app.world.projection.entityOf("tokens", "t1") ?? 0;

  app.world.ecs.set(token, Layer, { name: "ui" });
  vi.spyOn(app.renderer.sync, "boundsOf").mockImplementation(entity =>
    entity === token ? { x: 0, y: 0, width: 10, height: 10 } : undefined
  );

  return app;
}

describe("draw of game.locate", () => {
  it("places a view of the ui layer under the popup and over the screen drawn under it", async () => {
    // Bug caught: the view given no draw, or the rank of a root, so a root over it and a root under it compared alike.
    const app = await viewUnderAPopup();
    const view = read(app, locateSource, { target: { projection: "tokens", key: "t1" } });

    const screen = rootsOf(app).find(node => node.key !== "settingsPanel");

    expect(screen?.draw).toBeDefined();
    expect(view?.draw).toBe((screen?.draw ?? Number.NaN) + 0.5);
    expect(view?.draw).toBeLessThan(drawOf(app, "settingsPanel"));

    await app.stop();
  });

  it("answers a key without a draw", async () => {
    // Bug caught: the key form changed shape too, although an element belongs to a root of the tree.
    const app = await viewUnderAPopup();
    const rect = read(app, locateSource, { key: "settingsPanel" });

    expect(rect).toBeDefined();
    expect(rect).not.toHaveProperty("draw");

    await app.stop();
  });
});
