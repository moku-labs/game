/**
 * @file Root integration — picture identity of spec 26 R1.3a: a tree whose boxes are built empty (one plain container
 * each, the blank path) draws what the same tree draws when its boxes are built with a fill and written empty before
 * the first frame (a hidden drawing object in a wrapper, the path rule 2 keeps). No GPU runs in this process, so the
 * picture is what Pixi hands its pipes, read with Pixi's own walk: its transform pass (`updateRenderGroupTransforms`),
 * then `collectRenderables` over recording pipes, in draw order. Every draw is kept with all a GPU reads of it (class,
 * world transform, colour and alpha, blend, geometry or texture frame), every filter with the bounds Pixi gives it,
 * every mask with its path. Two trees whose pictures are equal draw equal pixels; the game's visual suite compares
 * the pixels themselves.
 */
import * as pixi from "pixi.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Drawn, OWNER, startDrawn } from "../../src/plugins/renderer/__tests__/demand-harness";
import {
  Display,
  Parent,
  Shape,
  type ShapeValue,
  Sprite,
  Transform
} from "../../src/plugins/renderer/components";
import type { View } from "../../src/plugins/renderer/sync/types";
import { Order } from "../../src/plugins/world/ecs/define";
import type { Entity } from "../../src/plugins/world/types";

/** The renderers the running test started, stopped by `afterEach`. */
const running: Drawn[] = [];

afterEach(() => {
  for (const drawn of running.splice(0)) {
    drawn.oracle.expectNoMissedFrame();
    drawn.mock.stop();
  }

  vi.unstubAllGlobals();
});

/** How a tree's boxes are built: `"blank"` empty from the start, `"hidden"` filled and written empty before frame 1. */
type Path = "blank" | "hidden";

/** The tree's handles. */
type Tree = { drawn: Drawn; boxes: Entity[]; late: Entity };

/** One entry of a picture: a draw, an effect pushed or popped. */
type Entry = Record<string, unknown>;

/** Rounds a number of a transform or a bound, so a float sum in another order compares equal. */
const round = (value: number): number => Math.round(value * 1e4) / 1e4;

/**
 * The numbers of a matrix, rounded.
 *
 * @param matrix - The matrix.
 * @returns `[a, b, c, d, tx, ty]`.
 */
function numbersOf(matrix: pixi.Matrix): number[] {
  return [matrix.a, matrix.b, matrix.c, matrix.d, matrix.tx, matrix.ty].map(value => round(value));
}

/**
 * The path of a graphics as its context holds it: each instruction's action, its style's colour and alpha, and the
 * shapes of its path.
 *
 * @param graphics - The graphics.
 * @returns The path, as plain data.
 */
function pathOf(graphics: pixi.Graphics): unknown[] {
  return graphics.context.instructions.map(instruction => {
    const data = instruction.data as {
      style?: { color?: number; alpha?: number; width?: number };
      path?: { instructions: Array<{ action: string; data: unknown[] }> };
    };

    return {
      action: instruction.action,
      color: data.style?.color,
      alpha: data.style?.alpha,
      width: data.style?.width,
      path: data.path?.instructions.map(step => [step.action, JSON.stringify(step.data)])
    };
  });
}

/**
 * What a GPU reads of one renderable: its class, its world transform, its colour and alpha, its blend, and its
 * geometry (a graphics' path) or its texture's frame and its anchor (a sprite).
 *
 * @param pipe - The pipe Pixi handed it to.
 * @param renderable - The renderable.
 * @returns The entry.
 */
function drawOf(pipe: string, renderable: pixi.ViewContainer): Entry {
  const entry: Entry = {
    pipe,
    kind: renderable.constructor.name,
    transform: numbersOf(renderable.groupTransform),
    colorAlpha: renderable.groupColorAlpha,
    blend: renderable.groupBlendMode
  };

  if (renderable instanceof pixi.Graphics) entry.path = pathOf(renderable);
  if (renderable instanceof pixi.Sprite) {
    const { frame } = renderable.texture;

    entry.frame = [frame.x, frame.y, frame.width, frame.height];
    entry.anchor = [renderable.anchor.x, renderable.anchor.y];
  }
  return entry;
}

/**
 * What a GPU reads of an effect pushed on a container: a filter's class, its padding and the bounds Pixi measures for
 * it (the box B7 is about), or a mask's path and transform.
 *
 * @param pipe - The pipe of the effect.
 * @param effect - The effect.
 * @param container - The container it is pushed on.
 * @returns The entry.
 */
function pushOf(pipe: string, effect: unknown, container: pixi.Container): Entry {
  const { filters, mask } = effect as { filters?: readonly pixi.Filter[]; mask?: pixi.Container };

  if (filters !== undefined) {
    const bounds = container.getFastGlobalBounds(true);

    return {
      push: pipe,
      filters: filters.map(filter => [filter.constructor.name, filter.padding, filter.enabled]),
      bounds: [bounds.minX, bounds.minY, bounds.maxX, bounds.maxY].map(value => round(value))
    };
  }

  if (mask instanceof pixi.Graphics) {
    return { push: pipe, mask: pathOf(mask), transform: numbersOf(mask.groupTransform) };
  }

  return { push: pipe };
}

/**
 * The picture of a stage: Pixi's transform pass, then Pixi's own collect walk over pipes that record every draw and
 * every effect, in order.
 *
 * @param drawn - The running renderer.
 * @returns The picture.
 */
function pictureOf(drawn: Drawn): Entry[] {
  const stage = drawn.stage.last().stage;
  const entries: Entry[] = [];

  stage.enableRenderGroup();
  pixi.updateRenderGroupTransforms(Reflect.get(stage, "renderGroup") as pixi.RenderGroup, true);

  const pipe = (name: string): Record<string, (...args: unknown[]) => void> => ({
    addRenderable: renderable => {
      entries.push(drawOf(name, renderable as pixi.ViewContainer));
    },
    push: (effect, container) => {
      entries.push(pushOf(name, effect, container as pixi.Container));
    },
    pop: () => {
      entries.push({ pop: name });
    },
    pushBlendMode: () => undefined,
    popBlendMode: () => undefined,
    addRenderGroup: () => {
      entries.push({ group: name });
    }
  });
  const renderer = { renderPipes: new Proxy({}, { get: (_target, name) => pipe(String(name)) }) };

  stage.collectRenderablesWithEffects(
    new pixi.InstructionSet(),
    renderer as never,
    undefined as never
  );

  return entries;
}

/**
 * Spawns a box under a parent (or in the layer, under 0).
 *
 * @param drawn - The running renderer.
 * @param parent - The parent, 0 for none.
 * @param at - Where it stands in its parent.
 * @param at.x - Its x.
 * @param at.y - Its y.
 * @param shape - Its shape; its fill alpha is 0 on the blank path, 1 on the hidden one.
 * @param path - How the tree builds its boxes.
 * @param boxes - Collects the box.
 * @returns The box.
 */
function boxOf(
  drawn: Drawn,
  parent: Entity,
  at: { x: number; y: number },
  shape: Partial<ShapeValue>,
  path: Path,
  boxes: Entity[]
): Entity {
  const look = Shape({ fill: 0x22_88_44, ...shape, fillAlpha: path === "blank" ? 0 : 1 });
  const entity =
    parent === 0
      ? drawn.spawn(Transform(at), look)
      : drawn.mock.world.ecs.spawn(OWNER, [Transform(at), look, Parent({ entity: parent })]);

  boxes.push(entity);

  return entity;
}

/**
 * Spawns a 64 x 64 sprite under a parent.
 *
 * @param drawn - The running renderer.
 * @param parent - The parent.
 * @param at - Where it stands in its parent.
 * @param at.x - Its x.
 * @param at.y - Its y.
 * @param order - Its `Order`; none when left out.
 * @returns The sprite.
 */
function spriteOf(
  drawn: Drawn,
  parent: Entity,
  at: { x: number; y: number },
  order?: number
): Entity {
  return drawn.mock.world.ecs.spawn(OWNER, [
    Transform(at),
    Sprite({ texture: "card", width: 64, height: 64 }),
    Parent({ entity: parent }),
    ...(order === undefined ? [] : [Order({ value: order })])
  ]);
}

/**
 * Builds the tree on one path and draws its first frame: nested boxes, a box at alpha 0.6, a clipping box with a game's
 * own object and a sprite half out of the clip, a box with a padded filter and children above and below its own box, a
 * box with children above and below it that gets a fill in frame 2, and a leaf box that stays empty.
 *
 * @param path - How the boxes are built.
 * @returns The tree.
 */
async function treeOn(path: Path): Promise<Tree> {
  const drawn = await startDrawn();
  const boxes: Entity[] = [];

  running.push(drawn);

  const root = boxOf(drawn, 0, { x: 40, y: 60 }, { w: 1000, h: 1700 }, path, boxes);
  const faded = boxOf(drawn, root, { x: 20, y: 20 }, { w: 800, h: 500, alpha: 0.6 }, path, boxes);
  const inner = boxOf(drawn, faded, { x: 100, y: 100 }, { w: 300, h: 200 }, path, boxes);
  const clip = boxOf(drawn, root, { x: 20, y: 600 }, { w: 600, h: 400, clip: true }, path, boxes);
  const glow = boxOf(drawn, root, { x: 20, y: 1100 }, { w: 500, h: 300 }, path, boxes);
  const late = boxOf(drawn, root, { x: 700, y: 1100 }, { w: 200, h: 100 }, path, boxes);

  boxOf(drawn, root, { x: 700, y: 1300 }, { w: 120, h: 80 }, path, boxes);
  spriteOf(drawn, faded, { x: 10, y: 10 });
  spriteOf(drawn, inner, { x: 5, y: 5 });
  spriteOf(drawn, clip, { x: 570, y: 370 });
  // A game's own Pixi object under the clip; a `Text` would need a canvas to measure, which this process has not.
  drawn.mock.world.ecs.spawn(OWNER, [
    Transform({ x: 10, y: 10 }),
    Display({ object: new pixi.Graphics().rect(0, 0, 90, 30).fill(0xff_ff_ff) }),
    Parent({ entity: clip })
  ]);
  spriteOf(drawn, glow, { x: 30, y: 30 });
  spriteOf(drawn, glow, { x: 60, y: 60 }, -1);
  // The box filled in frame 2 hosts a sprite above its fill and one below it.
  spriteOf(drawn, late, { x: 20, y: 20 });
  spriteOf(drawn, late, { x: 40, y: 10 }, -1);

  const filter = new pixi.AlphaFilter({ alpha: 0.8 });

  filter.padding = 6;
  drawn.mock.api.sync.filters.set(glow, [{ filter, passes: 1 }]);

  // The hidden path: built with a fill, written empty before the first frame is drawn.
  if (path === "hidden") {
    drawn.mock.modules.sync.pass();
    for (const box of boxes) drawn.mock.world.ecs.set(box, Shape, { fillAlpha: 0 });
  }

  drawn.frames(2);

  return { drawn, boxes, late };
}

/**
 * The views of a tree's boxes.
 *
 * @param tree - The tree.
 * @returns Their views, in the order the boxes were spawned.
 */
function viewsOf(tree: Tree): View[] {
  return tree.boxes.map(box => tree.drawn.mock.ctx.state.sync.views.get(box) as View);
}

describe("a tree of boxes built empty draws the picture of the same boxes hidden (spec 26 R1.3a)", () => {
  // Bug: a blank draws something a hidden visual does not (a container left renderable adds its filter's bounds, a
  // fill drawn into the container), or misses something it does (a child left hidden, a mask left out).
  it("draws equal pictures in frame 1 and after a box gets its fill in frame 2", async () => {
    const blank = await treeOn("blank");
    const hidden = await treeOn("hidden");

    // The two paths are what the test compares: blanks on one side, hidden drawing objects in wrappers on the other.
    expect(viewsOf(blank).every(view => view.blank)).toBe(true);
    expect(viewsOf(hidden).some(view => view.blank)).toBe(false);

    const first = pictureOf(blank.drawn);

    expect(first).toEqual(pictureOf(hidden.drawn));
    // Not an empty comparison: seven sprites, the game's own object, a filter and a mask.
    expect(first.filter(entry => entry.kind === "Sprite")).toHaveLength(7);
    expect(first.filter(entry => entry.kind === "Graphics")).toHaveLength(1);
    expect(first.filter(entry => Array.isArray(entry.filters))).toHaveLength(1);
    expect(first.filter(entry => Array.isArray(entry.mask))).toHaveLength(1);

    for (const tree of [blank, hidden]) {
      tree.drawn.mock.world.ecs.set(tree.late, Shape, { fillAlpha: 1, fill: 0xcc_33_22 });
      tree.drawn.frames(2);
    }

    const second = pictureOf(blank.drawn);

    expect(second).toEqual(pictureOf(hidden.drawn));
    expect(second.filter(entry => entry.kind === "Graphics")).toHaveLength(
      first.filter(entry => entry.kind === "Graphics").length + 1
    );
  });
});
