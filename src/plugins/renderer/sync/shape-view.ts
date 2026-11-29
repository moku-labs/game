/**
 * @file renderer/sync — the view a `Shape` is drawn as when its numbers change often (hot path 5): an arc, or a
 * rounded or stroked rectangle. Its fill and its stroke are two batchable parts of Pixi's default batcher, as a
 * `Graphics`' are, so they batch with sprites; their vertices are Pixi's own (`shape-mesh.ts`) in buffers that keep
 * their size. A changed shape moves vertices and the host's `mokuShape` pipe packs them again in place, where a
 * `Graphics` is triangulated again and the stage's draw list rebuilt. The buffers grow, and the list is built again,
 * only when a shape needs more vertices than they hold; an arc's are sized for its open circle at once, so a timer that
 * fills never grows them. The vertices past a shape's own repeat its last one: triangles of no area.
 */
import type { ShapeValue } from "../components";
import { SHAPE_PARTS, SHAPE_PIPE, type ShapePart, type ShapeParts } from "../shape-parts";
import type { PixiContainer, PixiModule } from "../types";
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
} from "./shape-mesh";

/** Floats of the shared point scratch. */
const POINT_FLOATS = 4096;

/** Floats of the shared vertex scratch. */
const VERTEX_FLOATS = 32_768;

/** Vertices a buffer grows by past what a shape needs. */
const SLACK = 16;

/** The vertices of a rectangle's fill: its four corners, never more. */
const RECT_VERTICES = 4;

/** The sweep an arc's buffer is sized for: the open circle of 48 segments, ends and caps, the most an arc holds. */
const OPEN_CIRCLE = 0.999;

/** The vertices, uvs and indices of a part. */
type PartGeometry = {
  vertices: Float64Array;
  uvs: Float32Array;
  indices: Uint32Array;
  layout: Layout | undefined;
};

/** How a part's vertices make triangles. */
type Layout = "rect" | "fan" | "strip";

/** What a shape view draws from: the fields of a `Shape` its vertices and colours read. */
type ShapeInput = Pick<
  ShapeValue,
  "kind" | "w" | "h" | "radius" | "fillAlpha" | "stroke" | "strokeWidth" | "sweep" | "cap"
>;

/** A view that draws a shape. */
export type ShapeView = PixiContainer & {
  [SHAPE_PARTS]: ShapeParts;
  tint: number;
  readonly bounds: { minX: number; minY: number; maxX: number; maxY: number };
  draw(value: Readonly<ShapeInput>, fillColor: number): void;
  clear(): void;
};

/** The made class, with the module it was made for. */
type Made = { pixi: PixiModule; made: new () => ShapeView };

/**
 * The share of the circle an arc sweeps, clamped to 0..1; a whole ring without one.
 *
 * @param value - The shape.
 * @returns The share.
 */
function sweepOf(value: Readonly<ShapeInput>): number {
  const sweep = value.sweep;

  if (sweep === undefined || Number.isNaN(sweep)) return 1;

  return Math.min(Math.max(sweep, 0), 1);
}

/**
 * The corner radius a rectangle is drawn with, as Pixi clamps it: half the shorter side at most; 0 for an arc.
 *
 * @param value - The shape.
 * @returns The radius.
 */
function radiusOf(value: Readonly<ShapeInput>): number {
  if (value.kind === "arc") return 0;

  return Math.max(0, Math.min(value.radius, value.w / 2, value.h / 2));
}

/**
 * Writes a shape's points from index 2: an arc's, a rectangle's or a rounded rectangle's.
 *
 * @param points - The points.
 * @param value - The shape.
 * @param radius - The clamped corner radius, 0 for an arc or square corners.
 * @param sweep - The arc's share of the circle.
 * @returns The floats written.
 */
function pointsOf(
  points: Float64Array,
  value: Readonly<ShapeInput>,
  radius: number,
  sweep: number
): number {
  if (value.kind === "arc") return arcPoints(points, value.w, value.h, value.strokeWidth, sweep);
  if (radius === 0) return rectPoints(points, value.w, value.h);

  return roundRectPoints(points, value.w, value.h, radius);
}

/**
 * The view class that draws a shape, made once per module.
 *
 * @param state - The sync branch of the state, which keeps the class.
 * @param state.shapeView - The class made so far, with its module.
 * @param pixi - The loaded Pixi module.
 * @returns The class.
 */
export function shapeViewClass(
  state: { shapeView: Made | undefined },
  pixi: PixiModule
): new () => ShapeView {
  if (state.shapeView?.pixi === pixi) return state.shapeView.made;

  const points = new Float64Array(POINT_FLOATS);
  const scratch = new Float64Array(VERTEX_FLOATS);
  // The arc a buffer is sized for is written apart, so the shape's own vertices stay in the scratch.
  const probePoints = new Float64Array(POINT_FLOATS);
  const probe = new Float64Array(VERTEX_FLOATS);

  /**
   * The vertices of an arc's open circle: the most its stroke holds at any sweep.
   *
   * @param arc - The arc.
   * @param cap - Its cap.
   * @returns The vertices.
   */
  const openCircle = (arc: Readonly<ShapeInput>, cap: LineCap): number => {
    const floats = arcPoints(probePoints, arc.w, arc.h, arc.strokeWidth, OPEN_CIRCLE);

    strokeWidthInto(probePoints, arc.strokeWidth);

    return strokeVertices(probePoints, floats, false, cap, probe);
  };

  /**
   * A part with empty buffers: `fillPart` grows them at its first use.
   *
   * @param view - The view it belongs to.
   * @returns The part.
   */
  const newPart = (view: PixiContainer): ShapePart => {
    const part = new pixi.BatchableGraphics();

    part.renderable = view as never;
    part.texture = pixi.Texture.WHITE;
    part.attributeOffset = 0;
    part.indexOffset = 0;
    part.attributeSize = 0;
    part.indexSize = 0;
    part.alpha = 1;
    part.baseColor = 0xff_ff_ff;
    part.geometryData = {
      vertices: new Float64Array(0),
      uvs: new Float32Array(0),
      indices: new Uint32Array(0),
      layout: undefined
    } as never;

    return part;
  };

  /**
   * Makes a part's buffers again, for a shape of more vertices than they hold or of another layout: room for the
   * shape, an arc's open circle at least, and a quarter more plus `SLACK`; a rectangle's fill holds its four corners.
   *
   * @param part - The part.
   * @param used - The vertices the shape needs.
   * @param layout - How they make triangles.
   * @param arc - The arc whose stroke it is, or `undefined`.
   * @param cap - The arc's cap.
   */
  const growPart = (
    part: ShapePart,
    used: number,
    layout: Layout,
    arc: Readonly<ShapeInput> | undefined,
    cap: LineCap
  ): void => {
    const geometry = part.geometryData as unknown as PartGeometry;
    const least = arc === undefined ? used : Math.max(used, openCircle(arc, cap));
    const capacity = layout === "rect" ? RECT_VERTICES : least + SLACK + (used >> 2);

    geometry.vertices = new Float64Array(capacity * 2);
    geometry.uvs = new Float32Array(capacity * 2);
    geometry.indices = new Uint32Array(capacity * 3);
    geometry.layout = layout;
    part.attributeSize = capacity;
    part.indexSize =
      layout === "strip"
        ? strokeIndices(geometry.indices, capacity)
        : fillIndices(geometry.indices, capacity, layout === "rect");
  };

  /**
   * Copies `used` vertices of the scratch into a part, the last one repeated to the end of its buffer, growing the
   * buffer first when the shape needs it.
   *
   * @param part - The part.
   * @param used - The vertices written to the scratch.
   * @param layout - A rectangle's two triangles, a fan, or a stroke's strip.
   * @param arc - The arc whose stroke it is, or `undefined`.
   * @param cap - The arc's cap.
   * @returns True when the buffers grew.
   */
  const fillPart = (
    part: ShapePart,
    used: number,
    layout: Layout,
    arc: Readonly<ShapeInput> | undefined,
    cap: LineCap
  ): boolean => {
    const geometry = part.geometryData as unknown as PartGeometry;
    const needsGrowth = used > part.attributeSize || geometry.layout !== layout;

    if (needsGrowth) growPart(part, used, layout, arc, cap);

    const vertices = geometry.vertices;
    const floats = used * 2;
    const lastX = scratch[floats - 2] as number;
    const lastY = scratch[floats - 1] as number;

    for (let at = 0; at < floats; at++) vertices[at] = scratch[at] as number;
    for (let at = floats; at < vertices.length; at += 2) {
      vertices[at] = lastX;
      vertices[at + 1] = lastY;
    }

    return needsGrowth;
  };

  /** A container of Pixi's view type whose render pipe is the host's shape pipe. */
  class Drawn extends pixi.ViewContainer {
    public override readonly renderPipeId = SHAPE_PIPE;
    public batched = true;
    public [SHAPE_PARTS]: ShapeParts;
    private readonly fillPart: ShapePart;
    private readonly strokePart: ShapePart;
    private minX = 0;
    private minY = 0;
    private maxX = 0;
    private maxY = 0;
    private pad = 0;

    /** An empty view. */
    public constructor() {
      super({});
      this.fillPart = newPart(this);
      this.strokePart = newPart(this);
      this[SHAPE_PARTS] = { list: [this.fillPart, this.strokePart], count: 0, changed: true };
    }

    /**
     * Writes a shape's vertices and colours and asks Pixi to pack them again.
     *
     * @param value - The shape.
     * @param fillColor - White for a tinted shape, its fill otherwise.
     */
    public draw(value: Readonly<ShapeInput>, fillColor: number): void {
      const parts = this[SHAPE_PARTS];
      const arc = value.kind === "arc";
      const radius = radiusOf(value);
      const rect = !arc && radius === 0;
      const sweep = sweepOf(value);
      const floats = pointsOf(points, value, radius, sweep);
      const hasFill = !arc && value.fillAlpha > 0 && floats > 0;
      const hasStroke = value.strokeWidth > 0 && floats > 0;
      const before = parts.count;
      let changed = false;

      // The outline's bounds, half the stroke out (kept in a field: a double handed to a call is boxed).
      parts.count = 0;
      this.pad = hasStroke ? value.strokeWidth / 2 : 0;
      this.boundsOf(floats);

      // The fill first, as Pixi's graphics batches it.
      if (hasFill) {
        const used = fillVertices(points, floats, rect, scratch);
        const layout = rect ? "rect" : "fan";

        changed = this.use(this.fillPart, used, layout, fillColor) || changed;
        this.fillPart.alpha = Math.min(value.fillAlpha, 1);
      }

      // Then the stroke: a whole ring and a rectangle are closed, an arc open with its caps.
      if (hasStroke) {
        const cap: LineCap = value.cap ?? "round";
        const closed = !arc || sweep >= 1;

        strokeWidthInto(points, value.strokeWidth);

        const used = strokeVertices(points, floats, closed, cap, scratch);

        changed =
          this.use(this.strokePart, used, "strip", value.stroke, arc ? value : undefined) ||
          changed;
        this.strokePart.alpha = 1;
      }

      // Pixi builds its list again only when the parts or their buffers changed; otherwise it packs them in place.
      const rebuild = changed || parts.count !== before;

      if (rebuild) parts.changed = true;
      this.onViewUpdate();
    }

    /**
     * Copies the scratch into a part and puts it next in the list.
     *
     * @param part - The part.
     * @param used - The vertices in the scratch.
     * @param layout - How they make triangles.
     * @param color - The part's colour.
     * @param arc - The arc whose stroke it is; none for a fill or a rectangle's stroke.
     * @returns True when the list or the buffers changed.
     */
    private use(
      part: ShapePart,
      used: number,
      layout: Layout,
      color: number,
      arc?: Readonly<ShapeInput>
    ): boolean {
      const parts = this[SHAPE_PARTS];
      const moved = parts.list[parts.count] !== part;

      parts.list[parts.count++] = part;
      part.baseColor = color;

      return fillPart(part, used, layout, arc, arc?.cap ?? "round") || moved;
    }

    /** Draws nothing: no part, empty bounds, as a cleared `Graphics`; the next draw builds the list again. */
    public clear(): void {
      const parts = this[SHAPE_PARTS];

      if (parts.count > 0) parts.changed = true;
      parts.count = 0;
      this.pad = 0;
      this.boundsOf(0);
      this.onViewUpdate();
    }

    /**
     * Keeps the bounds of the points, padded by half the stroke.
     *
     * @param floats - The floats of the points, from index 2.
     */
    private boundsOf(floats: number): void {
      const pad = this.pad;
      let minX = Number.POSITIVE_INFINITY;
      let minY = Number.POSITIVE_INFINITY;
      let maxX = Number.NEGATIVE_INFINITY;
      let maxY = Number.NEGATIVE_INFINITY;

      for (let at = 2; at < floats + 2; at += 2) {
        const x = points[at] as number;
        const y = points[at + 1] as number;

        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }

      if (floats === 0) {
        minX = minY = maxX = maxY = 0;
      }

      this.minX = minX - pad;
      this.minY = minY - pad;
      this.maxX = maxX + pad;
      this.maxY = maxY + pad;
    }

    /** The bounds: the points and half the stroke. */
    public override updateBounds(): void {
      const bounds = this._bounds;

      bounds.minX = this.minX;
      bounds.minY = this.minY;
      bounds.maxX = this.maxX;
      bounds.maxY = this.maxY;
    }
  }

  const made = Drawn as unknown as new () => ShapeView;

  state.shapeView = { pixi, made };

  return made;
}

/**
 * Tells whether an object is a shape view.
 *
 * @param object - A display object.
 * @returns True for a shape view.
 */
export function isShapeView(object: unknown): object is ShapeView {
  return typeof object === "object" && object !== null && SHAPE_PARTS in object;
}
