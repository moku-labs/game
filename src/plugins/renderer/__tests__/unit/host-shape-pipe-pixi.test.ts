import * as pixi from "pixi.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Shape, type ShapeValue } from "../../components";
import { createShapePipe, SHAPE_PIPE } from "../../host/shape-pipe";
import { type ShapeView, shapeViewClass } from "../../sync/shape-view";
import type { PixiModule } from "../../types";

// ---------------------------------------------------------------------------
// Guard test against the real pixi.js module, no GPU (hot path 5): the shape pipe is an extension, no patch, but it
// leans on four things of Pixi 8.22 that are not public API. Each test below fails when an upgrade changes one:
// 1. a view container's collect step finds its pipe by `renderPipeId` and calls `addRenderable`;
// 2. `Batcher.add` writes `_batcher` on the element, the field `updateRenderable` packs through;
// 3. the default batcher packs a `BatchableGraphics` from `geometryData.vertices`, `baseColor`, `alpha` and the
//    renderable's group colour and transform;
// 4. a view container's `bounds` come from the subclass's `updateBounds` after a view update.
// ---------------------------------------------------------------------------

afterEach(() => {
  vi.unstubAllGlobals();
});

/** The registry symbol a shape view keeps its parts under. */
const PARTS = Symbol.for("moku-shape-parts");

/** A part as the test reads it. */
type Part = InstanceType<typeof pixi.BatchableGraphics> & {
  geometryData: { vertices: Float64Array };
};

/** The pipe, as the test calls it. */
type Pipe = {
  validateRenderable(view: unknown): boolean;
  addRenderable(view: unknown, set: unknown): void;
  updateRenderable(view: unknown): void;
};

/** The pager dot of the album, a stroke and a fill. */
const DOT: ShapeValue = {
  ...Shape.defaults,
  w: 8,
  h: 8,
  radius: 4,
  fill: 0xf4_ee_f0,
  stroke: 0xc7_9a_8f,
  strokeWidth: 1
};

/**
 * A shape view of the real module, drawn.
 *
 * @param value - The shape.
 * @returns The view and its parts.
 */
function drawn(value: ShapeValue): {
  view: ShapeView;
  parts: { list: Part[]; count: number; changed: boolean };
} {
  const view = new (shapeViewClass({ shapeView: undefined }, pixi as unknown as PixiModule))();

  view.draw(value, value.fill);

  return {
    view,
    parts: (view as unknown as Record<symbol, { list: Part[]; count: number; changed: boolean }>)[
      PARTS
    ] as never
  };
}

/**
 * The pipe over a real default batcher: a renderer whose batch pipe adds an element to that batcher.
 *
 * @param roundPixels - The renderer's switch.
 * @returns The pipe, the batcher and the instruction set.
 */
function pipeOverBatcher(roundPixels = false): {
  pipe: Pipe;
  batcher: pixi.DefaultBatcher;
  set: pixi.InstructionSet;
} {
  // Pixi's GLSL compile of the batcher's shader asks a canvas for the fragment precision.
  vi.stubGlobal("document", { createElement: () => ({ getContext: () => undefined }) });

  const batcher = new pixi.DefaultBatcher({ maxTextures: 16 });
  const set = new pixi.InstructionSet();
  const Made = createShapePipe(pixi as unknown as PixiModule) as new (renderer: unknown) => Pipe;
  const renderer = {
    roundPixels,
    renderPipes: { batch: { addToBatch: (element: never) => batcher.add(element) } }
  };

  batcher.begin();

  return { pipe: new Made(renderer), batcher, set };
}

describe("the shape pipe on Pixi's internals", () => {
  // Bug: Pixi stops looking a view's pipe up by `renderPipeId`, so a shape view is never drawn.
  it("is the pipe a shape view's collect step calls, under the name it registers", () => {
    const { view } = drawn(DOT);
    const added: unknown[] = [];
    const noBlend = { pushBlendMode: () => undefined, popBlendMode: () => undefined };
    const renderer = {
      renderPipes: {
        blendMode: noBlend,
        [SHAPE_PIPE]: { addRenderable: (shape: unknown) => added.push(shape) }
      }
    };

    (
      view as unknown as {
        collectRenderablesSimple(set: unknown, r: unknown, layer: undefined): void;
      }
    ).collectRenderablesSimple(new pixi.InstructionSet(), renderer, undefined);

    expect(added).toEqual([view]);
    expect(
      (
        createShapePipe(pixi as unknown as PixiModule) as {
          extension: { name: string; type: string[] };
        }
      ).extension
    ).toEqual({
      name: SHAPE_PIPE,
      type: [pixi.ExtensionType.WebGLPipes, pixi.ExtensionType.WebGPUPipes]
    });
  });

  // Bug: the batcher no longer writes `_batcher`, or packs other fields: a moved shape is never packed again, or is
  // packed with the wrong vertices or colour.
  it("adds the parts in order and packs a moved shape again in place, Pixi's colour and all", () => {
    const { pipe, batcher, set } = pipeOverBatcher(true);
    const { view, parts } = drawn(DOT);

    expect(pipe.validateRenderable(view)).toBe(true);

    pipe.addRenderable(view, set);
    batcher.break(set);

    expect(parts.changed).toBe(false);
    expect(pipe.validateRenderable(view)).toBe(false);

    const [fill, stroke] = parts.list;

    expect(fill?._batcher).toBe(batcher);
    expect(stroke?._batcher).toBe(batcher);
    expect(stroke?._attributeStart).toBe((fill?.attributeSize ?? 0) * 6);
    expect(stroke?.roundPixels).toBe(1);

    view.draw({ ...DOT, w: 18 }, DOT.fill);
    pipe.updateRenderable(view);

    const floats = batcher.attributeBuffer.float32View;
    const bits = batcher.attributeBuffer.uint32View;
    const at = stroke?._attributeStart ?? 0;
    const vertices = stroke?.geometryData.vertices ?? new Float64Array(0);

    for (let vertex = 0; vertex < (stroke?.attributeSize ?? 0); vertex += 1) {
      expect(floats[at + vertex * 6]).toBe(Math.fround(vertices[vertex * 2] ?? 0));
      expect(floats[at + vertex * 6 + 1]).toBe(Math.fround(vertices[vertex * 2 + 1] ?? 0));
    }

    // Pixi's packing: blue, green, red, then the alpha in the top byte.
    expect(bits[at + 4]).toBe((0xff_00_00_00 | 0x8f_9a_c7) >>> 0);
  });
});
