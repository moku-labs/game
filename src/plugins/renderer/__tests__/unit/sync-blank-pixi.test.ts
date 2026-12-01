import * as pixi from "pixi.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Order } from "../../../world/ecs/define";
import type { Entity } from "../../../world/types";
import { Parent, Shape, type ShapeValue, Transform } from "../../components";
import type { View } from "../../sync/types";
import { type Drawn, OWNER, startDrawn } from "../demand-harness";

// ---------------------------------------------------------------------------
// Unit test (real Pixi, the tree oracle every frame): spec 26 R1.3a — a blank host is pressed in the order a wrapped
// box is, once; its fill keeps the clip and the presses; and the two holes of the prototype stay closed: a childless
// blank runs no filter pass, holds no loop of its own, and a host whose children left is still shown.
// ---------------------------------------------------------------------------

const running: Drawn[] = [];

afterEach(() => {
  for (const drawn of running.splice(0)) {
    drawn.oracle.expectNoMissedFrame();
    drawn.mock.stop();
  }

  vi.unstubAllGlobals();
});

/**
 * Starts the renderer over real Pixi; the test ends it in `afterEach`.
 *
 * @returns The running renderer.
 */
async function started(): Promise<Drawn> {
  const drawn = await startDrawn();

  running.push(drawn);

  return drawn;
}

/**
 * The view of an entity.
 *
 * @param drawn - The running renderer.
 * @param entity - The entity.
 * @returns The view.
 */
function viewOf(drawn: Drawn, entity: Entity): View {
  const view = drawn.mock.ctx.state.sync.views.get(entity);

  if (view === undefined) throw new Error(`no view for ${entity}`);

  return view;
}

/**
 * The top of an entity's view: its wrapper, or its object without one.
 *
 * @param drawn - The running renderer.
 * @param entity - The entity.
 * @returns The top.
 */
function topOf(drawn: Drawn, entity: Entity): pixi.Container {
  const view = viewOf(drawn, entity);

  return (view.wrapper ?? view.object) as pixi.Container;
}

/**
 * Spawns a drawn box under a parent, 100 x 100 at (10, 10) of it.
 *
 * @param drawn - The running renderer.
 * @param parent - The parent entity.
 * @param order - Its `Order`; none when left out.
 * @param shape - More of its shape.
 * @returns The child.
 */
function childOf(
  drawn: Drawn,
  parent: Entity,
  order?: number,
  shape: Partial<ShapeValue> = {}
): Entity {
  return drawn.mock.world.ecs.spawn(OWNER, [
    Parent({ entity: parent }),
    Transform({ x: 10, y: 10 }),
    Shape({ w: 100, h: 100, fill: 0x33_66_99, ...shape }),
    ...(order === undefined ? [] : [Order({ value: order })])
  ]);
}

/**
 * A pressable box of 200 x 200 at a place, with a child above its own box and one below it.
 *
 * @param drawn - The running renderer.
 * @param x - Its x.
 * @param fillAlpha - Its fill alpha: 0 builds it blank.
 * @returns The box and its two children.
 */
function boxAt(
  drawn: Drawn,
  x: number,
  fillAlpha: number
): { box: Entity; above: Entity; under: Entity } {
  const box = drawn.spawn(Transform({ x, y: 100 }), Shape({ w: 200, h: 200, fillAlpha }));

  return { box, above: childOf(drawn, box), under: childOf(drawn, box, -1) };
}

describe("a blank host in the hit test (spec 26 R1.3a, rule 5)", () => {
  // Bug: a blank's own box is tested after every child, so a press on a child under the box takes the child.
  it("presses the children and the box of a blank in the order of a filled box", async () => {
    const drawn = await started();
    const blank = boxAt(drawn, 100, 0);
    const filled = boxAt(drawn, 600, 0.001);

    drawn.frames(2);

    const sync = drawn.mock.api.sync;

    expect(viewOf(drawn, blank.box).blank).toBe(true);
    expect(sync.hitAll(150, 150)).toEqual([blank.above, blank.box, blank.under]);
    expect(sync.hitAll(650, 150)).toEqual([filled.above, filled.box, filled.under]);
    expect(sync.hitTest(150, 150, entity => entity !== blank.above)).toBe(blank.box);
  });

  // Bug: the host's box is tested where its visual would sit and again by its parent's walk: a hit-all lists it twice;
  // or a nested host's flag leaks to the outer one, which is then never tested.
  it("lists a blank host once, and each of two nested hosts once", async () => {
    const drawn = await started();
    const outer = drawn.spawn(
      Transform({ x: 100, y: 100 }),
      Shape({ w: 400, h: 400, fillAlpha: 0 })
    );
    const inner = childOf(drawn, outer, 0, { w: 300, h: 300, fillAlpha: 0 });
    const top = childOf(drawn, inner);
    const low = childOf(drawn, inner, -1);
    const bottom = childOf(drawn, outer, -1);

    drawn.frames(2);

    expect(drawn.mock.api.sync.hitAll(150, 150)).toEqual([top, inner, low, outer, bottom]);
  });

  // Bug: a hidden child below the box takes the box's own test with it (the box is never found), or the box is tested
  // at that child and again by its parent's walk. The test of the box stands before the hidden skip: the hidden child
  // still places it. (Where it stands, before or after that skip, gives the same order: the hidden child adds no hit.)
  it("presses the box of a blank whose child below it is hidden, as a filled box's", async () => {
    const drawn = await started();
    const trees = [0, 0.001].map((fillAlpha, at) => {
      const box = drawn.spawn(
        Transform({ x: 100 + at * 500, y: 100 }),
        Shape({ w: 200, h: 200, fillAlpha })
      );

      return { box, above: childOf(drawn, box), hidden: childOf(drawn, box, -1, { alpha: 0 }) };
    });

    drawn.frames(2);

    const [blank, filled] = trees;

    if (blank === undefined || filled === undefined) throw new Error("two trees");

    expect(viewOf(drawn, blank.box).blank).toBe(true);
    expect(drawn.mock.api.sync.hitAll(150, 150)).toEqual([blank.above, blank.box]);
    expect(drawn.mock.api.sync.hitAll(650, 150)).toEqual([filled.above, filled.box]);
    expect(drawn.mock.api.sync.hitTest(150, 150, entity => entity !== blank.above)).toBe(blank.box);
  });

  // Bug: a clipping blank is taken for a host, or the host flag a blank under its clip leaves on the walk skips the
  // clipping box's own test: its children hang in `children#N` above where its visual would sit, so its box is tested
  // once and last, as a clipping drawn box's is.
  it("presses the box of a clipping blank once and last, as a clipping filled box's", async () => {
    const drawn = await started();
    const trees = [0, 0.001].map((fillAlpha, at) => {
      const box = drawn.spawn(
        Transform({ x: 100 + at * 500, y: 100 }),
        Shape({ w: 200, h: 200, fillAlpha, clip: true })
      );
      // A blank host under the clip, with a child below its own box: its walk leaves the host flag set.
      const inner = childOf(drawn, box, 0, { fillAlpha: 0 });

      return {
        box,
        inner,
        innerTop: childOf(drawn, inner),
        innerLow: childOf(drawn, inner, -1),
        under: childOf(drawn, box, -1)
      };
    });

    drawn.frames(2);

    const [blank, filled] = trees;

    if (blank === undefined || filled === undefined) throw new Error("two trees");

    const order = (tree: typeof blank): Entity[] => [
      tree.innerTop,
      tree.inner,
      tree.innerLow,
      tree.under,
      tree.box
    ];

    expect(viewOf(drawn, blank.box).blank).toBe(true);
    expect(viewOf(drawn, blank.box).clipped).toBeDefined();
    expect(drawn.mock.api.sync.hitAll(150, 150)).toEqual(order(blank));
    expect(drawn.mock.api.sync.hitAll(650, 150)).toEqual(order(filled));
  });

  // Bug: after the fill the container still names the entity: a hit-all lists the box twice, once for its new visual.
  it("finds a box once after its first fill", async () => {
    const drawn = await started();
    const { box, above, under } = boxAt(drawn, 100, 0);

    drawn.frames(2);
    drawn.mock.world.ecs.set(box, Shape, { fillAlpha: 1 });
    drawn.frames(2);

    expect(viewOf(drawn, box).blank).toBe(false);
    expect(drawn.mock.api.sync.hitAll(150, 150)).toEqual([above, box, under]);
    expect(drawn.mock.api.sync.hitTest(150, 150, entity => entity === box)).toBe(box);
  });
});

describe("the fill of a blank (spec 26 R1.3a)", () => {
  // Bug: the fill hangs the drawing object among the clipped children, so the mask cuts the box's own fill.
  it("hangs the drawing object of a clipping blank beside the mask, outside the clipped children", async () => {
    const drawn = await started();
    const box = drawn.spawn(
      Transform({ x: 100, y: 100 }),
      Shape({ w: 200, h: 200, fillAlpha: 0, clip: true })
    );
    const child = childOf(drawn, box);

    drawn.frames(2);

    const container = topOf(drawn, box);

    drawn.mock.world.ecs.set(box, Shape, { fillAlpha: 1 });
    drawn.frames(2);

    const view = viewOf(drawn, box);

    expect(view.wrapper).toBe(container);
    expect(view.object.parent).toBe(container);
    expect(container.children.indexOf(view.object as pixi.Container)).toBe(0);
    expect(view.mask?.parent).toBe(container);
    expect(view.clipped?.children).not.toContain(view.object);
    expect(topOf(drawn, child).parent).toBe(view.clipped);
    expect(view.clipped?.mask).toBe(view.mask);
  });
});

describe("a clip turned off (dropClipped)", () => {
  // Bug: the children went back to the wrapper with a for…of over the masked container's own list, which each
  // `addChild` shrinks, so every other child stayed in the destroyed container, off the stage.
  it("hangs every child of a clipping box back in its wrapper, in order", async () => {
    const drawn = await started();
    const box = drawn.spawn(
      Transform({ x: 100, y: 100 }),
      Shape({ w: 200, h: 200, fill: 0x22_22_22, clip: true })
    );
    const children = [childOf(drawn, box, 1), childOf(drawn, box, 2), childOf(drawn, box, 3)];

    drawn.frames(2);
    expect(viewOf(drawn, box).clipped).toBeDefined();

    drawn.mock.world.ecs.set(box, Shape, { clip: false });
    drawn.frames(2);

    const wrapper = topOf(drawn, box);
    const tops = children.map(child => topOf(drawn, child));

    expect(viewOf(drawn, box).clipped).toBeUndefined();
    expect(tops.map(top => top.parent === wrapper)).toEqual([true, true, true]);
    expect(tops.map(top => wrapper.children.indexOf(top))).toEqual(
      tops.map(top => wrapper.children.indexOf(top)).toSorted((a, b) => a - b)
    );
  });
});

describe("the holes of the prototype stay closed (spec 26 R1.3a, b)", () => {
  // Bug (hole 1): a childless blank is drawn, so Pixi runs its padded filter over an empty area every frame.
  it("runs no filter pass for a childless blank with a padded filter and a filter area", async () => {
    const drawn = await started();
    const box = drawn.spawn(Transform({ x: 100, y: 100 }), Shape({ w: 400, h: 200, fillAlpha: 0 }));
    const filter = new pixi.AlphaFilter();

    filter.padding = 12;
    drawn.frame();
    drawn.mock.api.sync.filters.set(box, [{ filter, passes: 1 }]);
    drawn.mock.api.sync.filters.area(box, [0, 0, 400, 200]);
    drawn.frames(2);

    const container = topOf(drawn, box);
    const stage = drawn.stage.last().stage;

    stage.enableRenderGroup();
    pixi.updateRenderGroupTransforms(Reflect.get(stage, "renderGroup") as pixi.RenderGroup, true);

    expect(container.filters).toEqual([filter]);
    // Pixi collects no node, and so no filter effect, below this status.
    expect(container.globalDisplayStatus).toBeLessThan(7);
    expect(drawn.mock.api.sync.renderPasses()).toBe(1);
  });

  // Bug (hole 2): a host whose children left answers off-screen (an empty container measures nothing), so its own
  // loops that move or resize it are held.
  it("answers shown for a blank host after its children left", async () => {
    const drawn = await started();
    const box = drawn.spawn(Transform({ x: 100, y: 100 }), Shape({ w: 400, h: 200, fillAlpha: 0 }));
    const child = childOf(drawn, box);

    drawn.frames(2);
    drawn.mock.world.ecs.despawn(child);
    drawn.frames(2);

    expect(topOf(drawn, box).children).toEqual([]);
    expect(drawn.mock.modules.demand.unseenBy(box)).toBe("shown");
    expect(drawn.mock.api.sync.loopsHeld(box, "place")).toBe(false);
  });

  // Bug (hole 2): a childless blank answers off-screen, so the forever loop that would fill it is held and it never
  // fills.
  it("does not hold the fill loop of a childless blank, and fills it in the frame of its write", async () => {
    const drawn = await started();
    const box = drawn.spawn(Transform({ x: 100, y: 100 }), Shape({ w: 400, h: 200, fillAlpha: 0 }));

    drawn.frames(2);

    expect(drawn.mock.modules.demand.unseenBy(box)).toBe("other");
    expect(drawn.mock.api.sync.loopsHeld(box)).toBe(false);

    // The loop's first write, as a forever `fillAlpha` tween makes it.
    drawn.mock.world.ecs.set(box, Shape, { fillAlpha: 0.2 });

    expect(drawn.frame()).toBe(true);

    const view = viewOf(drawn, box);

    expect(view.blank).toBe(false);
    expect(view.object).toBeInstanceOf(pixi.Graphics);
    expect(view.object.renderable).toBe(true);
    expect(view.wrapper?.renderable).toBe(true);
  });
});
