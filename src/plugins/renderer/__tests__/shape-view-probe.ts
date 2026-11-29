/**
 * @file renderer tests — reads what a shape view drew (hot path 5): its parts in order, with their colour, alpha,
 * triangle layout and vertex count, how often it was drawn, its tint, alpha and bounds. A view that is not a shape view
 * throws, so a test that expects one fails loudly on a `Graphics`.
 */
import type { Entity } from "../../world/types";
import type { FakeViewContainer } from "./fake-pixi";
import type { MockRenderer } from "./mock-renderer";

/** The registry symbol a shape view keeps its parts under. */
const PARTS = Symbol.for("moku-shape-parts");

/** One drawn part of a shape view. */
export type PartProbe = {
  /** Its colour, `0xRRGGBB`. */
  color: number;
  /** Its own alpha. */
  alpha: number;
  /** How its vertices make triangles: `"rect"`, `"fan"` or `"strip"`. */
  layout: string | undefined;
};

/** One part with its vertices, x and y in turn, the padding after its own included. */
export type PartVertices = PartProbe & { vertices: Float64Array };

/** What a shape view drew. */
export type ShapeViewProbe = {
  /** The view itself. */
  object: FakeViewContainer;
  /** Its parts in draw order: the fill first, then the stroke. */
  parts: PartProbe[];
  /** How often it was drawn (its view updates). */
  draws: number;
  /** Its tint. */
  tint: number;
  /** Its alpha. */
  alpha: number;
  /** Its local bounds. */
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
};

/** A part as the probe reads it. */
type RawPart = {
  baseColor: number;
  alpha: number;
  geometryData: { layout?: string; vertices: Float64Array };
};

/**
 * Reads the shape view of an entity.
 *
 * @param mock - The mock renderer.
 * @param entity - The entity.
 * @returns What its shape view drew.
 * @throws {Error} When the entity has no view, or its object is not a shape view.
 */
export function shapeViewOf(mock: MockRenderer, entity: Entity): ShapeViewProbe {
  const object = mock.ctx.state.sync.views.get(entity)?.object as unknown as
    | (FakeViewContainer & { [PARTS]?: { list: RawPart[]; count: number } })
    | undefined;
  const record = object?.[PARTS];

  if (object === undefined || record === undefined) throw new Error("not a shape view");

  const { minX, minY, maxX, maxY } = object.bounds;

  return {
    object,
    parts: record.list.slice(0, record.count).map(part => ({
      color: part.baseColor,
      alpha: part.alpha,
      layout: part.geometryData.layout
    })),
    draws: object.viewUpdates,
    tint: object.tint,
    alpha: object.alpha,
    bounds: { minX, minY, maxX, maxY }
  };
}

/**
 * The parts of an entity's shape view with their vertices.
 *
 * @param mock - The mock renderer.
 * @param entity - The entity.
 * @returns Its parts, the fill first.
 */
export function partsOf(mock: MockRenderer, entity: Entity): PartVertices[] {
  const object = mock.ctx.state.sync.views.get(entity)?.object as unknown as
    | { [PARTS]?: { list: RawPart[]; count: number } }
    | undefined;
  const record = object?.[PARTS];

  if (record === undefined) throw new Error("not a shape view");

  return record.list.slice(0, record.count).map(part => ({
    color: part.baseColor,
    alpha: part.alpha,
    layout: part.geometryData.layout,
    vertices: part.geometryData.vertices
  }));
}

/**
 * The leftmost x of a part's vertices.
 *
 * @param part - The part.
 * @returns The least x.
 */
export function leftOf(part: PartVertices | undefined): number {
  let least = Number.POSITIVE_INFINITY;

  for (let at = 0; at < (part?.vertices.length ?? 0); at += 2)
    least = Math.min(least, part?.vertices[at] ?? 0);

  return least;
}
