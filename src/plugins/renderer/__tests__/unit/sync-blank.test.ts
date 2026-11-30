import { afterEach, describe, expect, it, vi } from "vitest";
import { Layer, Order } from "../../../world/ecs/define";
import type { Entity } from "../../../world/types";
import { Parent, Shape, type ShapeValue, Sprite, Transform } from "../../components";
import { hiddenBy } from "../../sync/hidden";
import { isShapeView } from "../../sync/shape-view";
import type { View } from "../../sync/types";
import { VISUAL_DEPTH } from "../../sync/views";
import type { PixiFilter } from "../../types";
import { type FakeContainer, FakeFilter, FakeGraphics, FakeTexture } from "../fake-pixi";
import { createMockRenderer, type MockRenderer } from "../mock-renderer";

// ---------------------------------------------------------------------------
// Unit test (fake Pixi): spec 26 R1.3a — a Shape built while it draws nothing holds one plain container out of the
// wrapper pool, no drawing object and no wrapper. The container is drawn exactly when the old view would have had a
// wrapper; the first write that draws gives it its drawing object, once.
// ---------------------------------------------------------------------------

afterEach(() => {
  vi.unstubAllGlobals();
});

const owner = { kind: "plugin", name: "test" } as const;

/** A layout box that draws nothing: no fill alpha, no stroke. */
const EMPTY_BOX: Partial<ShapeValue> = { w: 400, h: 300, fillAlpha: 0 };

/**
 * Starts a mock renderer with one layer, "items".
 *
 * @returns The started mock.
 */
async function started(): Promise<MockRenderer> {
  const mock = createMockRenderer();

  await mock.start();
  mock.api.sync.textures.provide(() => FakeTexture.WHITE as never);
  mock.world.projection.setLayers([{ name: "items", sort: "none" }]);
  mock.modules.sync.pass();

  return mock;
}

/**
 * Spawns a box in the layer `items`.
 *
 * @param mock - The mock renderer.
 * @param shape - The box's shape; empty when left out.
 * @returns The entity.
 */
function spawnBox(mock: MockRenderer, shape: Partial<ShapeValue> = EMPTY_BOX): Entity {
  return mock.world.ecs.spawn(owner, [
    Layer({ name: "items" }),
    Transform({ x: 30, y: 40 }),
    Shape(shape)
  ]);
}

/**
 * Spawns a sprite under a parent.
 *
 * @param mock - The mock renderer.
 * @param parent - The parent entity.
 * @param order - Its `Order`; none when left out.
 * @returns The child.
 */
function spawnChild(mock: MockRenderer, parent: Entity, order?: number): Entity {
  return mock.world.ecs.spawn(owner, [
    Transform({ x: 10, y: 10 }),
    Sprite({ texture: "board.cell" }),
    Parent({ entity: parent }),
    ...(order === undefined ? [] : [Order({ value: order })])
  ]);
}

/**
 * The view of an entity.
 *
 * @param mock - The mock renderer.
 * @param entity - The entity.
 * @returns The view.
 */
function viewOf(mock: MockRenderer, entity: Entity): View {
  const view = mock.ctx.state.sync.views.get(entity);

  if (view === undefined) throw new Error(`no view for ${entity}`);

  return view;
}

/**
 * The top of an entity's view, as the fake.
 *
 * @param mock - The mock renderer.
 * @param entity - The entity.
 * @returns Its wrapper, or its object without one.
 */
function topOf(mock: MockRenderer, entity: Entity): FakeContainer {
  const view = viewOf(mock, entity);

  return (view.wrapper ?? view.object) as unknown as FakeContainer;
}

/**
 * The drawing objects of a fake tree: every graphics and shape view in it, the root included.
 *
 * @param node - The root of the walk.
 * @returns The drawing objects found.
 */
function drawingObjects(node: FakeContainer): FakeContainer[] {
  const own = node instanceof FakeGraphics || isShapeView(node) ? [node] : [];

  return [...own, ...node.children.flatMap(child => drawingObjects(child))];
}

/**
 * The render passes of a box with one filter, alone and then with its first child.
 *
 * @param fillAlpha - The box's fill alpha: 0 builds it blank, 1 drawn.
 * @returns The passes before the child and after it.
 */
async function passesWithChild(fillAlpha: number): Promise<number[]> {
  const mock = await started();
  const box = spawnBox(mock, { w: 400, h: 300, fillAlpha });

  mock.modules.sync.pass();
  mock.api.sync.filters.set(box, [
    { filter: new FakeFilter() as unknown as PixiFilter, passes: 1 }
  ]);

  const alone = mock.api.sync.renderPasses();

  spawnChild(mock, box);
  mock.modules.sync.pass();

  return [alone, mock.api.sync.renderPasses()];
}

describe("sync: a Shape built empty (spec 26 R1.3a)", () => {
  // Bug: an empty box gets a hidden Graphics and a wrapper, as before R1.3a, or a container made new over a pooled one.
  it("builds an empty Shape as a container out of the wrapper pool, with no Graphics", async () => {
    const mock = await started();
    const parent = spawnBox(mock, { w: 100, h: 100 });

    spawnChild(mock, parent);
    mock.modules.sync.pass();

    const wrapper = viewOf(mock, parent).wrapper;

    mock.world.ecs.despawn(parent);
    mock.modules.sync.pass();

    const box = spawnBox(mock);

    mock.modules.sync.pass();

    const view = viewOf(mock, box);

    expect(view.blank).toBe(true);
    expect(view.object).toBe(wrapper);
    expect(view.wrapper).toBeUndefined();
    expect(view.object.sortableChildren).toBe(true);
    expect(drawingObjects(view.object as unknown as FakeContainer)).toEqual([]);
  });

  // Bug: a childless blank is drawn, so an empty leaf joins Pixi's bounds and runs its filters (R1.5).
  it("does not draw a blank that hosts nothing", async () => {
    const mock = await started();
    const box = spawnBox(mock);

    mock.modules.sync.pass();

    expect(viewOf(mock, box).object.renderable).toBe(false);
  });

  // Bug: a box's first child gets a wrapper made around the blank, or the blank stays hidden and hides the child.
  it("draws a blank from its first child on, with no new container and no new top", async () => {
    const mock = await started();
    const box = spawnBox(mock);

    mock.modules.sync.pass();

    const container = viewOf(mock, box).object;
    const child = spawnChild(mock, box);

    mock.modules.sync.pass();

    const view = viewOf(mock, box);

    expect(view.object).toBe(container);
    expect(view.wrapper).toBeUndefined();
    expect(container.renderable).toBe(true);
    expect(mock.ctx.state.sync.viewOfTop.get(container)).toBe(view);
    expect(topOf(mock, child).parent).toBe(container);
  });

  // Bug: a clip on a childless blank wraps it, or leaves it hidden with its mask.
  it("draws a childless blank that starts to clip, with no new container and no new top", async () => {
    const mock = await started();
    const box = spawnBox(mock);

    mock.modules.sync.pass();

    const container = viewOf(mock, box).object;

    mock.world.ecs.set(box, Shape, { clip: true });
    mock.modules.sync.pass();

    const view = viewOf(mock, box);

    expect(view.object).toBe(container);
    expect(view.wrapper).toBeUndefined();
    expect(view.mask?.parent).toBe(container);
    expect(container.renderable).toBe(true);
    expect(mock.ctx.state.sync.viewOfTop.get(container)).toBe(view);
  });

  // Bug: the fill draws into the container, makes the wrong kind, hangs it above the children, or moves the top's
  // pose, alpha or filters onto the new object.
  it.each([
    { name: "a Graphics for a plain rectangle", shape: { fillAlpha: 1 }, shapeView: false },
    {
      name: "a shape view for a rounded rectangle",
      shape: { fillAlpha: 1, radius: 12 },
      shapeView: true
    },
    {
      name: "a shape view for an arc",
      shape: { kind: "arc", strokeWidth: 6, sweep: 0.5 } as const,
      shapeView: true
    }
  ])("fills a blank with $name, as child 0 under the top it had", async ({ shape, shapeView }) => {
    const mock = await started();
    const box = spawnBox(mock, { w: 400, h: 300, fillAlpha: 0, alpha: 0.5 });
    const filter = new FakeFilter();

    mock.world.ecs.set(box, Transform, { rotation: 0.25 });
    mock.modules.sync.pass();
    mock.api.sync.filters.set(box, [{ filter: filter as unknown as PixiFilter, passes: 1 }]);

    const container = viewOf(mock, box).object as unknown as FakeContainer;
    const child = spawnChild(mock, box);

    // Before the fill the one container carries the view's label and names the entity (rule 1).
    expect(container.label).toMatch(new RegExp(`^Shape#${box}`));
    expect(mock.ctx.state.sync.entityOf.get(viewOf(mock, box).object)).toBe(box);

    mock.modules.sync.pass();
    mock.world.ecs.set(box, Shape, shape);
    mock.modules.sync.pass();

    const view = viewOf(mock, box);
    const object = view.object as unknown as FakeContainer;

    expect(view.blank).toBe(false);
    expect(view.wrapper).toBe(container);
    expect(object).not.toBe(container);
    expect(object instanceof FakeGraphics).toBe(!shapeView);
    expect(isShapeView(object)).toBe(shapeView);
    expect(container.children.indexOf(object)).toBe(0);
    expect(object.zIndex).toBe(VISUAL_DEPTH);
    expect(object.renderable).toBe(true);
    expect(container.renderable).toBe(true);
    expect(mock.ctx.state.sync.entityOf.get(view.object)).toBe(box);
    expect(mock.ctx.state.sync.entityOf.has(view.wrapper ?? view.object)).toBe(false);
    expect(mock.ctx.state.sync.viewOfTop.get(view.wrapper ?? view.object)).toBe(view);
    expect([container.position.x, container.position.y, container.rotation]).toEqual([
      30, 40, 0.25
    ]);
    expect([object.position.x, object.position.y, object.rotation]).toEqual([0, 0, 0]);
    expect([container.alpha, object.alpha]).toEqual([0.5, 1]);
    expect(container.filters).toEqual([filter]);
    expect(object.filters ?? []).toEqual([]);
    // No label is built by the fill: the container keeps the view's own, the drawing object gets the same string.
    expect(container.label).toMatch(new RegExp(`^Shape#${box}`));
    expect(object.label).toBe(container.label);
    expect(topOf(mock, child).parent).toBe(container);
  });

  // Bug (hole 1 of the prototype): a blank host's filters are counted while it hosts nothing, or never once it hosts.
  it("costs the filter passes of a wrapped parent once a blank with a filter gets its first child", async () => {
    const blank = await passesWithChild(0);
    const wrapped = await passesWithChild(1);

    expect(blank).toEqual([1, 3]);
    expect(wrapped[1]).toBe(3);
  });

  // Bug: a blank that leaves goes to a `Shape` pool, where the next drawn shape takes a container that draws nothing.
  it("gives a blank that left back as one wrapper, and nothing to a Shape pool", async () => {
    const mock = await started();
    const box = spawnBox(mock);

    mock.modules.sync.pass();

    const container = viewOf(mock, box).object;

    mock.world.ecs.despawn(box);
    mock.modules.sync.pass();

    const pools = mock.ctx.state.sync.pools;

    expect(pools.get("wrapper")).toEqual([container]);
    expect(pools.get("Shape:") ?? []).toEqual([]);
    expect(pools.get("Shape.hollow:") ?? []).toEqual([]);
    expect(mock.ctx.state.sync.pooled).toBe(1);
    expect(container.renderable).toBe(true);
    expect(container.label).toBe("");
  });

  // Bug: a blank goes back to the wrapper pool before its clip and its filters are stripped (`releaseWrapper` takes
  // them as off already): the next view that takes the container draws a stale filter, or the mask and the masked
  // container of the clip are never freed.
  it("gives a blank with a clip and a blank with a filter back clean to the wrapper pool", async () => {
    const mock = await started();
    const clipping = spawnBox(mock, { w: 400, h: 300, fillAlpha: 0, clip: true });
    const glowing = spawnBox(mock);

    spawnChild(mock, clipping);
    mock.modules.sync.pass();
    mock.api.sync.filters.set(glowing, [
      { filter: new FakeFilter() as unknown as PixiFilter, passes: 1 }
    ]);
    mock.modules.sync.pass();

    const clipView = viewOf(mock, clipping);
    const clipped = clipView.clipped as unknown as FakeContainer;
    const mask = clipView.mask as unknown as FakeContainer;
    const containers = [clipView.object, viewOf(mock, glowing).object].map(
      object => object as unknown as FakeContainer
    );

    // What each carries before it leaves: the clip, and the filter on a childless blank that is not drawn.
    expect([clipped.mask, mask.parent]).toEqual([mask, containers[0]]);
    expect(containers[1]?.filters?.length).toBe(1);
    expect(containers[1]?.renderable).toBe(false);

    mock.world.ecs.despawn(clipping);
    mock.world.ecs.despawn(glowing);
    mock.modules.sync.pass();

    const pool = mock.ctx.state.sync.pools.get("wrapper") ?? [];

    expect([clipped.destroyed, mask.destroyed]).toEqual([true, true]);

    for (const container of containers) {
      expect(pool).toContain(container);
      expect(container.mask).toBeNull();
      expect(container.filters ?? []).toEqual([]);
      expect(container.children).toEqual([]);
      expect(container.renderable).toBe(true);
      expect(container.label).toBe("");
    }
  });

  // Bug (rule 2): a view that was filled and empties again turns blank (its drawing object dropped, a new container
  // made at every toggle of an arc timer or a fill tween), or stays drawn with its old path.
  it("keeps the drawing object of a filled blank that empties again, hidden by empty, and never blank again", async () => {
    const mock = await started();
    const box = spawnBox(mock);
    const child = spawnChild(mock, box);

    mock.modules.sync.pass();
    mock.world.ecs.set(box, Shape, { fillAlpha: 1 });
    mock.modules.sync.pass();

    const filled = viewOf(mock, box);
    const [object, wrapper] = [filled.object, filled.wrapper];

    mock.world.ecs.set(box, Shape, { fillAlpha: 0 });
    mock.modules.sync.pass();

    const view = viewOf(mock, box);

    expect(view.blank).toBe(false);
    expect([view.object, view.wrapper]).toEqual([object, wrapper]);
    expect(object instanceof FakeGraphics).toBe(true);
    expect(hiddenBy(view, "empty")).toBe(true);
    expect([object.renderable, wrapper?.renderable]).toEqual([false, true]);
    expect(topOf(mock, child).renderable).toBe(true);
    expect(mock.ctx.state.sync.pooled).toBe(0);
  });

  // Bug: the children of a blank that left are released with it, or stay hung in its pooled container.
  it("keeps the children of a blank that left as orphans, and names them", async () => {
    const mock = await started();
    const box = spawnBox(mock);
    const child = spawnChild(mock, box);

    mock.modules.sync.pass();
    mock.world.ecs.despawn(box);
    mock.modules.sync.pass();

    expect(mock.ctx.state.sync.orphans.has(child)).toBe(true);
    expect(topOf(mock, child).parent).toBeNull();
    expect(mock.log.warn).toHaveBeenCalledWith("renderer: parent left before its children", {
      parent: box,
      orphans: [child]
    });
  });

  // Bug: a clip turned off drops the children with the masked container: they hang nowhere.
  it("puts the children back into the blank when its clip is turned off", async () => {
    const mock = await started();
    const box = spawnBox(mock, { w: 400, h: 300, fillAlpha: 0, clip: true });
    const child = spawnChild(mock, box);

    mock.modules.sync.pass();

    const container = viewOf(mock, box).object;

    expect(topOf(mock, child).parent).toBe(viewOf(mock, box).clipped);

    mock.world.ecs.set(box, Shape, { clip: false });
    mock.modules.sync.pass();

    expect(viewOf(mock, box).clipped).toBeUndefined();
    expect(topOf(mock, child).parent).toBe(container);
  });

  // Bug: the dev tree check expects a wrapper the blank does not have, and logs every child of a box (seen: sync 3x
  // slower in a dev build).
  it("reports no tree mismatch for the children of a blank", async () => {
    vi.stubGlobal("__MOKU_GAME_DEV__", true);

    const mock = await started();
    const box = spawnBox(mock);

    spawnChild(mock, box);
    spawnChild(mock, box);
    mock.modules.sync.pass();

    expect(mock.log.error).not.toHaveBeenCalledWith("renderer:tree-mismatch", expect.anything());
  });

  // Bug: the "empty" reason is set after the first write, so a box built with a clip and no child stays hidden.
  it("draws a blank built with a clip and no child after its first pass", async () => {
    const mock = await started();
    const box = spawnBox(mock, { w: 400, h: 300, fillAlpha: 0, clip: true });

    mock.modules.sync.pass();

    const view = viewOf(mock, box);

    expect(view.blank).toBe(true);
    expect(view.object.renderable).toBe(true);
    expect(view.mask?.renderable).toBe(true);
  });

  // Bug: a write of a host that stays empty sets "empty" again and hides the host with its children.
  it.each([
    { field: "w", shape: { w: 480 } },
    { field: "h", shape: { h: 120 } },
    { field: "alpha", shape: { alpha: 0.4 } }
  ])("keeps a blank host drawn when its $field is written and it stays empty", async ({
    shape
  }) => {
    const mock = await started();
    const box = spawnBox(mock);
    const child = spawnChild(mock, box);

    mock.modules.sync.pass();
    mock.world.ecs.set(box, Shape, shape);
    mock.modules.sync.pass();

    const view = viewOf(mock, box);

    expect(view.blank).toBe(true);
    expect(view.object.renderable).toBe(true);
    expect(topOf(mock, child).renderable).toBe(true);
    expect([view.hitBox.width, view.hitBox.height]).toEqual([shape.w ?? 400, shape.h ?? 300]);
  });

  // Bug: an empty arc's blank goes through the swap check, which hands the container itself to the pool.
  it("keeps an empty arc blank when its box changes", async () => {
    const mock = await started();
    const ring = spawnBox(mock, { kind: "arc", w: 80, h: 80, strokeWidth: 6, sweep: 0 });

    mock.modules.sync.pass();

    const container = viewOf(mock, ring).object;

    mock.world.ecs.set(ring, Shape, { w: 96, h: 96 });
    mock.modules.sync.pass();

    expect(viewOf(mock, ring).object).toBe(container);
    expect(viewOf(mock, ring).blank).toBe(true);
    expect(mock.ctx.state.sync.pooled).toBe(0);
  });
});
