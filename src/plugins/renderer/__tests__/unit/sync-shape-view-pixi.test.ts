import * as pixi from "pixi.js";
import { describe, expect, it } from "vitest";
import { Shape, type ShapeValue } from "../../components";
import { SHAPE_PARTS } from "../../shape-parts";
import { arcPoints, strokeVertices, strokeWidthInto } from "../../sync/shape-mesh";
import { type ShapeView, shapeViewClass } from "../../sync/shape-view";
import type { PixiModule } from "../../types";

// ---------------------------------------------------------------------------
// Unit test against the real pixi.js module, no GPU (hot path 5): what a shape view's draw asks of the stage. A change
// that fits its buffers moves vertices and asks for no rebuild of the draw list (`changed` stays false, the pipe
// answers Pixi's validate with it); a part that comes or goes, or a buffer that grows, asks for one.
// ---------------------------------------------------------------------------

/** A part as the test reads it. */
type Part = {
  attributeSize: number;
  baseColor: number;
  alpha: number;
  geometryData: { vertices: Float64Array; indices: Uint32Array; layout: string };
};

/** The parts record of a view. */
type Parts = { list: Part[]; count: number; changed: boolean };

/** The pager dot of the album at rest: 8 × 8, a 1 u stroke, round ends. */
const DOT: ShapeValue = {
  ...Shape.defaults,
  w: 8,
  h: 8,
  radius: 4,
  fill: 0xf4_ee_f0,
  stroke: 0xc7_9a_8f,
  strokeWidth: 1
};

/** A slot timer's ring. */
const RING: ShapeValue = {
  ...Shape.defaults,
  kind: "arc",
  w: 56,
  h: 56,
  stroke: 0xff_e0_7a,
  strokeWidth: 3
};

/**
 * A new shape view of the real module.
 *
 * @returns The view.
 */
function newView(): ShapeView {
  return new (shapeViewClass({ shapeView: undefined }, pixi as unknown as PixiModule))();
}

/**
 * The parts record of a view.
 *
 * @param view - The view.
 * @returns Its parts.
 */
function partsOf(view: ShapeView): Parts {
  return (view as unknown as Record<symbol, Parts>)[SHAPE_PARTS] as Parts;
}

/**
 * Draws a value, then marks the parts built, as the pipe does when Pixi adds them to the batch.
 *
 * @param view - The view.
 * @param value - The shape.
 */
function drawBuilt(view: ShapeView, value: ShapeValue): void {
  view.draw(value, value.fill);
  partsOf(view).changed = false;
}

describe("a shape view's draw", () => {
  // Bug: the dot's width tween asks Pixi to build the draw list again every frame, as a `Graphics` did.
  it("moves the vertices of a pager dot through its width tween and asks for no rebuild", () => {
    const view = newView();

    drawBuilt(view, DOT);

    const before = [...(partsOf(view).list[1]?.geometryData.vertices ?? [])];

    for (const w of [9.7, 12.25, 15.5, 18]) {
      view.draw({ ...DOT, w }, DOT.fill);
      expect(partsOf(view).changed).toBe(false);
    }

    expect([...(partsOf(view).list[1]?.geometryData.vertices ?? [])]).not.toEqual(before);
    expect(view.bounds.maxX).toBe(18.5);
  });

  // Bug: a timer's ring is sized for its first sweep, so it grows, and rebuilds the list, as the timer fills.
  it("sizes an arc's buffer for its open circle at once: a timer that fills never grows it", () => {
    const view = newView();

    drawBuilt(view, { ...RING, sweep: 0.02 });

    const capacity = partsOf(view).list[0]?.attributeSize;

    for (let step = 1; step <= 50; step += 1) {
      view.draw({ ...RING, sweep: step / 50 }, RING.fill);
      expect(partsOf(view).changed).toBe(false);
    }

    expect(partsOf(view).list[0]?.attributeSize).toBe(capacity);
  });

  // Bug: a shape that needs more vertices than its buffer writes past it, or keeps the list Pixi built for the old size.
  it("grows a buffer too small for a new shape and asks for a rebuild once", () => {
    const view = newView();

    drawBuilt(view, { ...DOT, w: 4, h: 4, radius: 2 });
    view.draw({ ...DOT, w: 400, h: 200, radius: 90 }, DOT.fill);

    expect(partsOf(view).changed).toBe(true);

    partsOf(view).changed = false;
    view.draw({ ...DOT, w: 410, h: 200, radius: 90 }, DOT.fill);

    expect(partsOf(view).changed).toBe(false);
  });

  // Bug: the padding after a shape's own vertices draws a stray triangle to the buffer's old corner.
  it("repeats the last vertex of a smaller shape to the end of its buffer", () => {
    const view = newView();

    drawBuilt(view, { ...RING, sweep: 0.9 });
    view.draw({ ...RING, sweep: 0.1 }, RING.fill);

    const vertices = partsOf(view).list[0]?.geometryData.vertices ?? new Float64Array(0);
    const lastX = vertices.at(-2);
    const lastY = vertices.at(-1);
    let repeated = 0;

    for (
      let at = vertices.length - 2;
      at >= 0 && vertices[at] === lastX && vertices[at + 1] === lastY;
      at -= 2
    ) {
      repeated += 1;
    }

    expect(repeated).toBeGreaterThan(10);
  });

  // Bug: a fill that comes in or goes out keeps the parts Pixi built, so it never shows, or stays.
  it("asks for a rebuild when a part comes or goes, with the stroke after the fill", () => {
    const view = newView();

    drawBuilt(view, { ...DOT, fillAlpha: 0 });

    expect(partsOf(view).count).toBe(1);
    expect(partsOf(view).list[0]?.baseColor).toBe(DOT.stroke);

    view.draw({ ...DOT, fillAlpha: 0.4 }, DOT.fill);

    const parts = partsOf(view);

    expect(parts.changed).toBe(true);
    expect(parts.count).toBe(2);
    expect(parts.list[0]).toMatchObject({ baseColor: DOT.fill, alpha: 0.4 });
    expect(parts.list[1]).toMatchObject({ baseColor: DOT.stroke, alpha: 1 });
  });

  // Bug: a pooled view brings its old shape into its new parent's bounds, or its parts into the next build.
  it("clears to no part and empty bounds, and asks for a rebuild", () => {
    const view = newView();

    drawBuilt(view, DOT);
    view.clear();

    expect(partsOf(view).count).toBe(0);
    expect(partsOf(view).changed).toBe(true);
    expect([view.bounds.minX, view.bounds.minY, view.bounds.maxX, view.bounds.maxY]).toEqual([
      0, 0, 0, 0
    ]);
  });

  // Bug: a rounded rectangle that loses its radius keeps its fan's indices over a rectangle's four corners.
  it("asks for a rebuild when the fill turns from a fan to a rectangle's two triangles", () => {
    const view = newView();

    drawBuilt(view, DOT);
    view.draw({ ...DOT, radius: 0 }, DOT.fill);

    expect(partsOf(view).changed).toBe(true);
    expect(partsOf(view).list[0]?.geometryData.layout).toBe("rect");
    expect([...(partsOf(view).list[0]?.geometryData.indices.subarray(0, 6) ?? [])]).toEqual([
      0, 1, 2, 1, 3, 2
    ]);
  });

  // Bug: a stroke that goes away stays in the batch, since the fill kept its place.
  it("asks for a rebuild when the stroke goes and the fill stays", () => {
    const view = newView();

    drawBuilt(view, DOT);
    view.draw({ ...DOT, strokeWidth: 0 }, DOT.fill);

    expect(partsOf(view).changed).toBe(true);
    expect(partsOf(view).count).toBe(1);
  });

  // Bug: a stroke-only shape that becomes fill-only keeps the stroke in the batch: one part either way.
  it("asks for a rebuild when the one part drawn is another", () => {
    const view = newView();

    // Both parts have their buffers first, so only the part in the one place changes.
    drawBuilt(view, DOT);
    drawBuilt(view, { ...DOT, fillAlpha: 0 });
    view.draw({ ...DOT, strokeWidth: 0 }, DOT.fill);

    expect(partsOf(view).changed).toBe(true);
    expect(partsOf(view).list[0]?.geometryData.layout).toBe("fan");
  });

  // Bug: a timer that completes its ring is drawn as an open arc with two caps meeting at 12 o'clock, or rebuilds the
  // draw list for it: the closed ring fits the buffer sized for the open circle.
  it("closes a ring that completes, within its buffer", () => {
    const view = newView();
    const points = new Float64Array(4096);
    const expected = new Float64Array(32_768);

    drawBuilt(view, { ...RING, sweep: 0.99 });
    view.draw({ ...RING, sweep: 1 }, RING.fill);

    expect(partsOf(view).changed).toBe(false);
    strokeWidthInto(points, RING.strokeWidth);

    const used = strokeVertices(points, arcPoints(points, 56, 56, 3, 1), true, "round", expected);

    expect([...(partsOf(view).list[0]?.geometryData.vertices.subarray(0, used * 2) ?? [])]).toEqual(
      [...expected.subarray(0, used * 2)]
    );
  });
});
