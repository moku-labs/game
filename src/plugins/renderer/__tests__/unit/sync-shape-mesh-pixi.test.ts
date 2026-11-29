import * as pixi from "pixi.js";
import { describe, expect, it } from "vitest";
import {
  arcPoints,
  fillIndices,
  fillVertices,
  type LineCap,
  rectPoints,
  roundRectPoints,
  strokeIndices,
  strokeVertices,
  strokeWidthInto
} from "../../sync/shape-mesh";

// ---------------------------------------------------------------------------
// Unit test against the real pixi.js module, no GPU (hot path 5): the vertices of a shape view are Pixi's own. For each
// shape Pixi's `buildContextBatches` builds the graphics the engine drew before (`shape-path.ts`: `roundRect`, `rect`,
// the arc's polyline), and the shape view's writers must give the same vertices, number for number, and triangles that
// cover what Pixi's cover: Pixi's every one, plus only triangles of no area. A drift here is a changed picture.
// ---------------------------------------------------------------------------

/** One batch of Pixi's build: its vertices and its triangles, both from the batch's own offsets. */
type Built = { vertices: number[]; triangles: string[] };

/** A shape of the table. */
type Case = {
  name: string;
  kind: "round" | "rect" | "arc";
  w: number;
  h: number;
  radius?: number;
  strokeWidth?: number;
  fill?: boolean;
  sweep?: number;
  cap?: LineCap;
};

const TWELVE = -Math.PI / 2;

/**
 * Draws an arc's path and stroke on a context as `shape-path.ts` does.
 *
 * @param context - Pixi's graphics context.
 * @param shape - The arc.
 */
function arcPath(context: pixi.GraphicsContext, shape: Case): void {
  const width = shape.strokeWidth ?? 0;
  const sweep = shape.sweep ?? 1;
  const radius = (Math.min(shape.w, shape.h) - width) / 2;
  const ring = sweep >= 1;
  const segments = Math.max(2, Math.ceil(sweep * 48));
  const step = (sweep * 2 * Math.PI) / segments;

  context.moveTo(shape.w / 2, shape.h / 2 - radius);
  for (let index = 1; index <= (ring ? segments - 1 : segments); index += 1) {
    const angle = TWELVE + index * step;

    context.lineTo(shape.w / 2 + radius * Math.cos(angle), shape.h / 2 + radius * Math.sin(angle));
  }
  if (ring) context.closePath();
  context.stroke(
    ring ? { color: 0xff_00_00, width } : { color: 0xff_00_00, width, cap: shape.cap ?? "round" }
  );
}

/**
 * The shape view's points of a shape, from index 2.
 *
 * @param points - The points.
 * @param shape - The shape.
 * @returns The floats written.
 */
function pointsOfCase(points: Float64Array, shape: Case): number {
  if (shape.kind === "arc")
    return arcPoints(points, shape.w, shape.h, shape.strokeWidth ?? 0, shape.sweep ?? 1);
  if (shape.kind === "rect") return rectPoints(points, shape.w, shape.h);

  return roundRectPoints(points, shape.w, shape.h, shape.radius ?? 0);
}

/**
 * Builds a shape as the engine's `Graphics` did and returns Pixi's batches: the fill first, then the stroke.
 *
 * @param shape - The shape.
 * @returns Pixi's batches.
 */
function pixiBatches(shape: Case): Built[] {
  const context = new pixi.GraphicsContext();
  const width = shape.strokeWidth ?? 0;

  if (shape.kind === "arc") {
    arcPath(context, shape);
  } else {
    if (shape.kind === "round") context.roundRect(0, 0, shape.w, shape.h, shape.radius ?? 0);
    else context.rect(0, 0, shape.w, shape.h);
    if (shape.fill !== false) context.fill({ color: 0xff_ff_ff });
    if (width > 0) context.stroke({ color: 0xff_00_00, width });
  }

  const geometry = { vertices: [] as number[], uvs: [] as number[], indices: [] as number[] };
  const batches: {
    attributeOffset: number;
    attributeSize: number;
    indexOffset: number;
    indexSize: number;
  }[] = [];

  pixi.buildContextBatches(context, { batches, geometryData: geometry } as never);

  return batches.map(batch => {
    const triangles: string[] = [];

    for (let at = batch.indexOffset; at < batch.indexOffset + batch.indexSize; at += 3) {
      const corner = (index: number): number =>
        (geometry.indices[at + index] ?? 0) - batch.attributeOffset;

      triangles.push(`${corner(0)},${corner(1)},${corner(2)}`);
    }

    return {
      vertices: geometry.vertices.slice(
        batch.attributeOffset * 2,
        (batch.attributeOffset + batch.attributeSize) * 2
      ),
      triangles
    };
  });
}

/**
 * Writes a shape with the shape view's writers: the fill first, then the stroke, each with its triangles.
 *
 * @param shape - The shape.
 * @returns The engine's batches.
 */
function engineBatches(shape: Case): Built[] {
  const points = new Float64Array(4096);
  const out = new Float64Array(32_768);
  const indices = new Uint32Array(98_304);
  const width = shape.strokeWidth ?? 0;
  const floats = pointsOfCase(points, shape);
  const built: Built[] = [];
  const triangles = (count: number): string[] => {
    const list: string[] = [];

    for (let at = 0; at < count; at += 3)
      list.push(`${indices[at]},${indices[at + 1]},${indices[at + 2]}`);

    return list;
  };

  if (shape.kind !== "arc" && shape.fill !== false) {
    const used = fillVertices(points, floats, shape.kind === "rect", out);

    built.push({
      vertices: [...out.subarray(0, used * 2)],
      triangles: triangles(fillIndices(indices, used, shape.kind === "rect"))
    });
  }

  if (width > 0) {
    const closed = shape.kind !== "arc" || (shape.sweep ?? 1) >= 1;
    strokeWidthInto(points, width);

    const used = strokeVertices(points, floats, closed, shape.cap ?? "round", out);

    built.push({
      vertices: [...out.subarray(0, used * 2)],
      triangles: triangles(strokeIndices(indices, used))
    });
  }

  return built;
}

/**
 * The doubled area of a triangle of a batch.
 *
 * @param vertices - The batch's vertices.
 * @param triangle - Its three corners, `"a,b,c"`.
 * @returns The area times two, unsigned.
 */
function area(vertices: number[], triangle: string): number {
  const [a = 0, b = 0, c = 0] = triangle.split(",").map(Number);
  const x = (index: number): number => vertices[index * 2] ?? 0;
  const y = (index: number): number => vertices[index * 2 + 1] ?? 0;

  return Math.abs(x(a) * (y(b) - y(c)) + x(b) * (y(c) - y(a)) + x(c) * (y(a) - y(b)));
}

const CASES: Case[] = [
  // The pager dot of the album, at rest and through its width tween: dx 0, then a straight top and bottom.
  ...[8, 9.7, 12.25, 18].map(w => ({
    name: `pager dot ${w}`,
    kind: "round" as const,
    w,
    h: 8,
    radius: 4,
    strokeWidth: 1
  })),
  { name: "a fill-only pill", kind: "round", w: 120, h: 40, radius: 20 },
  {
    name: "a tall card, radius past half its width",
    kind: "round",
    w: 30,
    h: 90,
    radius: 40,
    strokeWidth: 2
  },
  {
    name: "a stroked card, no fill",
    kind: "round",
    w: 70,
    h: 28,
    radius: 8,
    strokeWidth: 3,
    fill: false
  },
  {
    name: "a small radius under a thick stroke",
    kind: "round",
    w: 60,
    h: 40,
    radius: 2,
    strokeWidth: 9
  },
  { name: "a stroked plain rectangle", kind: "rect", w: 64, h: 32, strokeWidth: 4 },
  { name: "a ring", kind: "arc", w: 54.4, h: 54.4, strokeWidth: 2.4, sweep: 1 },
  {
    name: "an almost whole ring, round ends",
    kind: "arc",
    w: 56,
    h: 56,
    strokeWidth: 3,
    sweep: 0.999
  },
  {
    name: "half a ring, flat ends",
    kind: "arc",
    w: 56,
    h: 56,
    strokeWidth: 3,
    sweep: 0.5,
    cap: "butt"
  },
  { name: "a third in a tall box", kind: "arc", w: 28, h: 40, strokeWidth: 2.2, sweep: 0.42 },
  { name: "a sliver", kind: "arc", w: 100, h: 100, strokeWidth: 10, sweep: 0.001 },
  // A turn under 1/1000 of a radian: Pixi's straight joint, two pairs at the same point.
  { name: "a hair of an arc", kind: "arc", w: 100, h: 100, strokeWidth: 10, sweep: 0.0001 },
  { name: "a thick ring on a small circle", kind: "arc", w: 20, h: 20, strokeWidth: 8, sweep: 0.75 }
];

describe("the vertices of a shape view", () => {
  // Bug: a writer drifts from Pixi's builder (a corner sampled otherwise, a join or a cap of other vertices, a midpoint
  // of a closed outline left out): the shape view draws a picture the `Graphics` it replaces did not.
  it.each(
    CASES.map(shape => [shape.name, shape] as const)
  )("are Pixi's own for %s", (_name, shape) => {
    const reference = pixiBatches(shape);
    const engine = engineBatches(shape);

    expect(engine).toHaveLength(reference.length);

    for (const [index, batch] of engine.entries()) {
      const expected = reference[index];

      expect(batch.vertices).toEqual(expected?.vertices);

      const own = new Set(batch.triangles);

      for (const triangle of expected?.triangles ?? []) expect(own.has(triangle)).toBe(true);

      // Every other triangle is one Pixi left out for having no area.
      const theirs = new Set(expected?.triangles);

      for (const triangle of batch.triangles) {
        if (!theirs.has(triangle)) expect(area(batch.vertices, triangle)).toBeLessThan(1e-4);
      }
    }
  });
});
