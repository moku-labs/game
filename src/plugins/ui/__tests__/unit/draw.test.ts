import { describe, expect, it } from "vitest";
import { createApp } from "../../../../index";
import { Parent, Transform } from "../../../renderer/components";
import { worldPlugin } from "../../../world";
import { Layer, Order } from "../../../world/ecs/define";
import type { Entity, LayerSpec } from "../../../world/types";
import { Box } from "../../components";
import { type DrawDeps, drawOfView, rankRoots } from "../../draw";

// ---------------------------------------------------------------------------
// Unit: the draw number of draw.ts over a real world read, no renderer. The layers and
// the display objects are handed in, so each case names exactly what the renderer would say.
// ---------------------------------------------------------------------------

/** The owner every spawned entity names. */
const owner = { kind: "plugin", name: "test" } as const;

/** What a display object of the renderer has, as far as the tie-break reads it. */
type Shown = {
  label: string;
  parent: Shown | undefined;
  children: Shown[];
  parentRenderLayer?: { label: string };
};

/**
 * Starts an empty world and a way to put root elements into it.
 *
 * @param layers - The scene's layers, in draw order.
 * @param displayed - The display object of every entity that has a live view.
 * @returns The deps `draw.ts` reads, and the spawners.
 */
function world(layers: readonly LayerSpec[], displayed = new Map<Entity, Shown>()) {
  const { ecs } = createApp({ plugins: [worldPlugin] }).world;
  const deps: DrawDeps = {
    ecs,
    layers,
    displayOf: entity => displayed.get(entity),
    isBuilding: () => false
  };
  /** Spawns a ui root element: it has a `Box`, a `Layer` and an `Order`. */
  const root = (layer: string, order: number, y = 0): Entity =>
    ecs.spawn(owner, [
      Box({ x: 0, y: 0, w: 10, h: 10 }),
      Layer({ name: layer }),
      Order({ value: order }),
      Transform({ y })
    ]);

  return { ecs, deps, root };
}

const ui: LayerSpec = { name: "ui", sort: "order" };

describe("rankRoots: the sort rule of the layer", () => {
  it("ranks by Order on an order layer and by entity id when the Orders are equal", () => {
    // Bug caught: rank taken from the entity id or the tree order instead of the Order the renderer sorts by.
    const { deps, root } = world([ui]);
    const high = root("ui", 5);
    const low = root("ui", 1);
    const tieFirst = root("ui", 3);
    const tieSecond = root("ui", 3);
    const { ranks } = rankRoots(deps);

    expect(ranks.get(low)).toBe(1);
    expect(ranks.get(tieFirst)).toBe(2);
    expect(ranks.get(tieSecond)).toBe(3);
    expect(ranks.get(high)).toBe(4);
  });

  it("puts a root of a later layer above an earlier layer whatever its Order", () => {
    // Bug caught: Order compared across layers, so a high Order in `world` beat the whole `ui` layer.
    const { deps, root } = world([{ name: "world", sort: "order" }, ui]);
    const worldRoot = root("world", 9);
    const uiRoot = root("ui", 0);
    const { ranks } = rankRoots(deps);

    expect(ranks.get(worldRoot)).toBe(1);
    expect(ranks.get(uiRoot)).toBe(2);
  });

  it("ranks a y layer by Transform.y and a none layer by entity id", () => {
    // Bug caught: the sort rule of the layer ignored, every layer ranked by Order.
    const { deps, root } = world([
      { name: "walk", sort: "y" },
      { name: "flat", sort: "none" }
    ]);
    const farther = root("walk", 0, 300);
    const nearer = root("walk", 9, 100);
    const first = root("flat", 9);
    const second = root("flat", 0);
    const { ranks } = rankRoots(deps);

    expect(ranks.get(nearer)).toBe(1);
    expect(ranks.get(farther)).toBe(2);
    expect(ranks.get(first)).toBe(3);
    expect(ranks.get(second)).toBe(4);
  });

  it("ranks a root on a layer the scene does not declare above every declared layer", () => {
    // Bug caught: an unknown layer index of -1 sorted it under everything.
    const { deps, root } = world([ui]);
    const stray = root("gone", -5);
    const declared = root("ui", 100);
    const { ranks } = rankRoots(deps);

    expect(ranks.get(declared)).toBe(1);
    expect(ranks.get(stray)).toBe(2);
  });

  it("leaves a child out of the set: only an element with no parent is ranked", () => {
    // Bug caught: every nested element ranked, so the numbers were not the numbers of roots.
    const { ecs, deps, root } = world([ui]);
    const top = root("ui", 1);
    const child = root("ui", 2);

    ecs.add(child, Parent({ entity: top }));

    const { ranks } = rankRoots(deps);

    expect([...ranks.keys()]).toEqual([top]);
  });

  it("leaves out an entity the world builds aside", () => {
    // Bug caught: a scene built aside ranked, so a root's number moved before the swap.
    const { deps, root } = world([ui]);
    const aside = root("ui", 1);
    const shown = root("ui", 2);
    const { ranks } = rankRoots({ ...deps, isBuilding: entity => entity === aside });

    expect(ranks.has(aside)).toBe(false);
    expect(ranks.get(shown)).toBe(1);
  });
});

describe("rankRoots: the place of a live view in its layer", () => {
  it("ranks the view later in the layer container higher, whatever the entity ids", () => {
    // Bug caught: ties broken by entity id although the renderer keeps the container's child order.
    const displayed = new Map<Entity, Shown>();
    const { deps, root } = world([ui], displayed);
    const lowerId = root("ui", 0);
    const higherId = root("ui", 0);
    const container: Shown = { label: "layer:ui", parent: undefined, children: [] };
    // The first entity hangs in a wrapper: the climb stops at the child of the layer container.
    const wrapper: Shown = { label: "wrapper", parent: container, children: [] };
    const inner: Shown = { label: "inner", parent: wrapper, children: [] };
    const other: Shown = { label: "other", parent: container, children: [] };

    wrapper.children.push(inner);
    container.children.push(other, wrapper);
    displayed.set(lowerId, inner);
    displayed.set(higherId, other);

    const { ranks } = rankRoots(deps);

    expect(ranks.get(higherId)).toBe(1);
    expect(ranks.get(lowerId)).toBe(2);
  });

  it("ranks a root with no view yet after the live ones, so the order does not loop", () => {
    // Bug caught: a root with no view compared by id against live views compared by place: A < B by
    // place, B < C by id, C < A by id, and the sort swapped the two live roots.
    const displayed = new Map<Entity, Shown>();
    const { deps, root } = world([{ name: "hud", sort: "none" }], displayed);
    const unplaced = root("hud", 0);
    const second = root("hud", 0);
    const first = root("hud", 0);
    const container: Shown = { label: "layer:hud", parent: undefined, children: [] };
    const firstShown: Shown = { label: "a", parent: container, children: [] };
    const secondShown: Shown = { label: "b", parent: container, children: [] };

    container.children.push(firstShown, secondShown);
    displayed.set(first, firstShown);
    displayed.set(second, secondShown);

    const { ranks } = rankRoots(deps);

    expect(ranks.get(first)).toBe(1);
    expect(ranks.get(second)).toBe(2);
    expect(ranks.get(unplaced)).toBe(3);
  });

  it("ranks the HUD just under the overlay that holds it under its dim", () => {
    // Bug caught: the HUD ranked by its layer, above every ui root, while the renderer draws it under
    // a window with `hud: "under"` and the window's dim covers it.
    const displayed = new Map<Entity, Shown>();
    const { deps, root } = world(
      [ui, { name: "hud", sort: "order", above: "overlays" }],
      displayed
    );
    const screen = root("ui", 0);
    const window = root("ui", 1);
    const hudLow = root("hud", 0);
    const hudHigh = root("hud", 1);
    const uiLayer: Shown = { label: "layer:ui", parent: undefined, children: [] };
    const hudLayer: Shown = {
      label: "layer:hud",
      parent: undefined,
      children: [],
      parentRenderLayer: { label: `overlay-hud:${window}` }
    };
    const shown = (label: string, container: Shown): Shown => {
      const object: Shown = { label, parent: container, children: [] };

      container.children.push(object);

      return object;
    };

    displayed.set(screen, shown("screen", uiLayer));
    displayed.set(window, shown("window", uiLayer));
    displayed.set(hudLow, shown("hud-low", hudLayer));
    displayed.set(hudHigh, shown("hud-high", hudLayer));

    const { ranks } = rankRoots(deps);

    expect(ranks.get(screen)).toBe(1);
    expect(ranks.get(hudLow)).toBe(2);
    expect(ranks.get(hudHigh)).toBe(3);
    expect(ranks.get(window)).toBe(4);

    // Let go: the HUD draws in its own place again, above the window.
    delete hudLayer.parentRenderLayer;

    const again = rankRoots(deps).ranks;

    expect(again.get(window)).toBe(2);
    expect(again.get(hudLow)).toBe(3);
  });
});

describe("drawOfView", () => {
  it("puts a view of a scene layer between the roots that sort below and above it", () => {
    // Bug caught: a view given the rank of the root it hangs near, or the scene rank of a hosted view.
    const { ecs, deps, root } = world([{ name: "scene", sort: "order" }, ui]);
    const under = root("scene", -3);
    const over = root("ui", 0);
    // The view is no ui element: it has no Box, so it is not ranked itself.
    const view = ecs.spawn(owner, [Layer({ name: "scene" }), Order({ value: 0 })]);
    const ranking = rankRoots(deps);

    expect(ranking.ranks.get(under)).toBe(1);
    expect(ranking.ranks.get(over)).toBe(2);
    expect(ranking.ranks.has(view)).toBe(false);
    expect(drawOfView(ecs, ranking, view)).toBe(1.5);
  });

  it("gives a view hosted under a ui element the rank of that element's root", () => {
    // Bug caught: a hosted view numbered as a scene view, so a root drawn over its host looked below it.
    const { ecs, deps, root } = world([ui]);
    const host = root("ui", 1);
    const above = root("ui", 2);
    const hostedView = ecs.spawn(owner, [Parent({ entity: host })]);
    const ranking = rankRoots(deps);

    expect(drawOfView(ecs, ranking, hostedView)).toBe(1);
    expect(ranking.ranks.get(above)).toBe(2);
  });
});
