import { afterEach, describe, expect, it, vi } from "vitest";
import { Layer } from "../../../world/ecs/define";
import type { Entity, LayerSort } from "../../../world/types";
import { Parent, Shape, Sprite, Transform } from "../../components";
import type { FakeContainer, FakeGraphics } from "../fake-pixi";
import { createMockRenderer, type MockRenderer } from "../mock-renderer";
import { shapeViewOf } from "../shape-view-probe";

afterEach(() => {
  vi.unstubAllGlobals();
});

const owner = { kind: "plugin", name: "test" } as const;
const anyEntity = (): boolean => true;

async function started(
  layers: Array<{ name: string; sort: LayerSort }> = [{ name: "items", sort: "none" }]
): Promise<MockRenderer> {
  const mock = createMockRenderer();

  await mock.start();
  mock.world.projection.setLayers(layers);
  mock.modules.sync.pass();

  return mock;
}

function graphicsOf(mock: MockRenderer, entity: Entity): FakeGraphics {
  const object = mock.ctx.state.sync.views.get(entity)?.object;

  if (object === undefined) throw new Error("the view is missing");

  return object as unknown as FakeGraphics;
}

/** True when the object, or anything above it, is masked. */
function masked(object: object | undefined): boolean {
  let current = object as FakeContainer | undefined;

  while (current !== undefined) {
    if (current.mask !== null) return true;
    current = current.parent ?? undefined;
  }

  return false;
}

describe("sync shapes", () => {
  it("draws the rounded rectangle once, and again only when the value changed", async () => {
    const mock = await started();
    const entity = mock.world.ecs.spawn(owner, [
      Layer({ name: "items" }),
      Transform(),
      Shape({ w: 200, h: 100, radius: 12, fill: 0x10_20_30, alpha: 0.5 })
    ]);

    mock.modules.sync.pass();

    const drawn = shapeViewOf(mock, entity);

    expect(mock.ctx.state.sync.views.get(entity)?.kind).toBe("Shape");
    expect(drawn.draws).toBe(1);
    // A fill-only shape is drawn white and coloured by its tint (spec 26 R2.1): one fan, Pixi's fill of a round rect.
    expect(drawn.parts).toEqual([{ color: 0xff_ff_ff, alpha: 1, layout: "fan" }]);
    expect(drawn.bounds).toEqual({ minX: 0, minY: 0, maxX: 200, maxY: 100 });
    expect(drawn.tint).toBe(0x10_20_30);
    expect(drawn.alpha).toBe(0.5);

    mock.world.clearChanges();
    mock.modules.sync.pass();

    expect(shapeViewOf(mock, entity).draws).toBe(1);

    mock.world.ecs.set(entity, Shape, { w: 210 });
    mock.modules.sync.pass();

    expect(shapeViewOf(mock, entity).draws).toBe(2);
    expect(shapeViewOf(mock, entity).bounds.maxX).toBe(210);
  });

  it("draws a plain rectangle without a radius and strokes only when asked", async () => {
    const mock = await started();
    const plain = mock.world.ecs.spawn(owner, [
      Layer({ name: "items" }),
      Transform(),
      Shape({ w: 64, h: 32 })
    ]);
    const outlined = mock.world.ecs.spawn(owner, [
      Layer({ name: "items" }),
      Transform(),
      Shape({ w: 64, h: 32, stroke: 0xff_00_00, strokeWidth: 4 })
    ]);

    mock.modules.sync.pass();

    expect(graphicsOf(mock, plain).ops[0]?.op).toBe("rect");
    expect(graphicsOf(mock, plain).strokes).toEqual([]);
    // The stroked one is a shape view: the rectangle's two triangles, then the stroke's strip, half its width out.
    expect(shapeViewOf(mock, outlined).parts).toEqual([
      { color: 0xff_ff_ff, alpha: 1, layout: "rect" },
      { color: 0xff_00_00, alpha: 1, layout: "strip" }
    ]);
    expect(shapeViewOf(mock, outlined).bounds).toEqual({ minX: -2, minY: -2, maxX: 66, maxY: 34 });
  });

  it("draws only the stroke of a shape whose fill alpha is 0", async () => {
    const mock = await started();
    const ring = mock.world.ecs.spawn(owner, [
      Layer({ name: "items" }),
      Transform(),
      Shape({ w: 140, h: 140, radius: 24, fillAlpha: 0, stroke: 0xff_c2_33, strokeWidth: 6 })
    ]);

    mock.modules.sync.pass();

    const drawn = shapeViewOf(mock, ring);

    expect(drawn.parts).toEqual([{ color: 0xff_c2_33, alpha: 1, layout: "strip" }]);
    expect(drawn.bounds).toEqual({ minX: -3, minY: -3, maxX: 143, maxY: 143 });
    expect(drawn.alpha).toBe(1);
  });

  it("fills with the fill alpha, apart from the alpha of the whole shape", async () => {
    const mock = await started();
    const glass = mock.world.ecs.spawn(owner, [
      Layer({ name: "items" }),
      Transform(),
      Shape({ w: 64, h: 32, fill: 0x10_20_30, fillAlpha: 0.5, alpha: 0.8 })
    ]);

    mock.modules.sync.pass();

    const graphics = graphicsOf(mock, glass);

    expect(graphics.fills).toEqual([{ color: 0xff_ff_ff, alpha: 0.5 }]);
    expect(graphics.tint).toBe(0x10_20_30);
    expect(graphics.alpha).toBe(0.8);

    mock.world.ecs.set(glass, Shape, { fillAlpha: 1 });
    mock.modules.sync.pass();

    expect(graphics.fills).toEqual([{ color: 0xff_ff_ff }]);
  });

  it("draws a triangle pointing right that fills its box, whatever the radius", async () => {
    const mock = await started();
    const glyph = mock.world.ecs.spawn(owner, [
      Layer({ name: "items" }),
      Transform(),
      Shape({ kind: "triangle", w: 60, h: 40, radius: 12, fill: 0xff_ff_ff })
    ]);

    mock.modules.sync.pass();

    const graphics = graphicsOf(mock, glyph);

    expect(graphics.ops.map(({ op, x, y }) => ({ op, x, y }))).toEqual([
      { op: "moveTo", x: 0, y: 0 },
      { op: "lineTo", x: 60, y: 20 },
      { op: "lineTo", x: 0, y: 40 },
      { op: "closePath", x: 0, y: 0 }
    ]);
    expect(graphics.fills).toEqual([{ color: 0xff_ff_ff }]);
    expect(mock.ctx.state.sync.views.get(glyph)?.hitBox).toEqual({
      x: 0,
      y: 0,
      width: 60,
      height: 40
    });
  });

  it("strokes a dashed rectangle as dash segments on a new path after the fill", async () => {
    const mock = await started();
    const box = mock.world.ecs.spawn(owner, [
      Layer({ name: "items" }),
      Transform(),
      Shape({ w: 100, h: 50, fill: 0x10_20_30, stroke: 0x3a_22_12, strokeWidth: 4, dash: 10 })
    ]);

    mock.modules.sync.pass();

    const graphics = graphicsOf(mock, box);
    const starts = graphics.ops.filter(entry => entry.op === "moveTo");

    expect(graphics.ops.slice(0, 2).map(entry => entry.op)).toEqual(["rect", "beginPath"]);
    expect(graphics.fills).toEqual([{ color: 0x10_20_30 }]);
    expect(graphics.strokes).toEqual([{ color: 0x3a_22_12, width: 4 }]);
    expect(starts).toHaveLength(20);
    expect(graphics.ops.slice(2, 4).map(({ op, x, y }) => ({ op, x, y }))).toEqual([
      { op: "moveTo", x: 0, y: 0 },
      { op: "lineTo", x: 10, y: 0 }
    ]);
    expect(starts.at(-1)).toMatchObject({ x: 0, y: 15 });
  });

  it("walks the sampled corners of a dashed rounded rectangle", async () => {
    const mock = await started();
    const ring = mock.world.ecs.spawn(owner, [
      Layer({ name: "items" }),
      Transform(),
      Shape({
        w: 100,
        h: 60,
        radius: 10,
        fillAlpha: 0,
        stroke: 0x3a_22_12,
        strokeWidth: 4,
        dash: 10
      })
    ]);

    mock.modules.sync.pass();

    const graphics = graphicsOf(mock, ring);
    const moves = graphics.ops.flatMap((entry, index) => (entry.op === "moveTo" ? [index] : []));
    const sixth = graphics.ops.slice(moves[5], moves[6]);

    expect(graphics.ops[0]).toEqual({
      op: "roundRect",
      x: 0,
      y: 0,
      width: 100,
      height: 60,
      radius: 10
    });
    expect(graphics.ops[1]?.op).toBe("beginPath");
    expect(graphics.fills).toEqual([]);
    expect(graphics.strokes).toEqual([{ color: 0x3a_22_12, width: 4 }]);
    expect(moves).toHaveLength(21);
    expect(sixth[0]).toMatchObject({ op: "moveTo", x: 85, y: 0 });
    expect(sixth[1]).toMatchObject({ op: "lineTo", x: 90, y: 0 });
    expect(sixth.length).toBeGreaterThan(3);

    for (const point of sixth.slice(2)) {
      expect(Math.hypot(point.x - 90, point.y - 10)).toBeCloseTo(10, 0);
    }
  });

  it("draws no dashes when a dashed shape has no stroke width", async () => {
    const mock = await started();
    const plain = mock.world.ecs.spawn(owner, [
      Layer({ name: "items" }),
      Transform(),
      Shape({ w: 100, h: 50, dash: 10 })
    ]);

    mock.modules.sync.pass();

    expect(graphicsOf(mock, plain).ops.map(entry => entry.op)).toEqual(["rect"]);
    expect(graphicsOf(mock, plain).strokes).toEqual([]);
  });

  it("keeps the clip mask of a dashed shape solid", async () => {
    const mock = await started();
    const panel = mock.world.ecs.spawn(owner, [
      Layer({ name: "items" }),
      Transform(),
      Shape({ w: 100, h: 50, clip: true, stroke: 0x3a_22_12, strokeWidth: 4, dash: 10 })
    ]);

    mock.modules.sync.pass();

    const mask = mock.ctx.state.sync.views.get(panel)?.mask as unknown as FakeGraphics | undefined;

    expect(mask?.ops).toEqual([{ op: "rect", x: 0, y: 0, width: 100, height: 50, radius: 0 }]);
    expect(mask?.fills).toEqual([{ color: 0xff_ff_ff }]);
    expect(mask?.strokes).toEqual([]);
  });

  it("puts the hit box at the transform, anchored top left", async () => {
    const mock = await started();
    const entity = mock.world.ecs.spawn(owner, [
      Layer({ name: "items" }),
      Transform({ x: 100, y: 50 }),
      Shape({ w: 200, h: 100 })
    ]);

    mock.modules.sync.pass();

    expect(mock.ctx.state.sync.views.get(entity)?.hitBox).toEqual({
      x: 0,
      y: 0,
      width: 200,
      height: 100
    });
    expect(mock.api.sync.hitTest(101, 51, anyEntity)).toBe(entity);
    expect(mock.api.sync.hitTest(299, 149, anyEntity)).toBe(entity);
    expect(mock.api.sync.hitTest(99, 51, anyEntity)).toBeUndefined();
    expect(mock.api.sync.hitTest(101, 151, anyEntity)).toBeUndefined();
  });

  it("masks the children of a clipping shape, and the mask follows the transform", async () => {
    const mock = await started();
    const panel = mock.world.ecs.spawn(owner, [
      Layer({ name: "items" }),
      Transform({ x: 10, y: 20 }),
      Shape({ w: 100, h: 100, clip: true })
    ]);

    mock.modules.sync.pass();

    const view = mock.ctx.state.sync.views.get(panel);
    const mask = view?.mask as unknown as FakeGraphics | undefined;

    expect(mask).toBeDefined();
    expect(mask?.ops).toEqual([{ op: "rect", x: 0, y: 0, width: 100, height: 100, radius: 0 }]);
    expect(view?.clipped?.mask).toBe(view?.mask);
    expect(view?.wrapper?.mask).toBeNull();
    expect(mask?.parent).toBe(view?.wrapper);
    expect(view?.wrapper?.position.x).toBe(10);

    mock.world.ecs.set(panel, Transform, { x: 42 });
    mock.modules.sync.pass();

    expect(view?.wrapper?.position.x).toBe(42);
    expect(mask?.parent).toBe(view?.wrapper);
  });

  it("keeps the stroke of a clipping shape outside the mask, and masks its children", async () => {
    const mock = await started();
    const frame = mock.world.ecs.spawn(owner, [
      Layer({ name: "items" }),
      Transform(),
      Shape({ w: 100, h: 100, clip: true, stroke: 0xff_c2_33, strokeWidth: 4 })
    ]);

    mock.modules.sync.pass();

    const child = mock.world.ecs.spawn(owner, [
      Transform({ x: 20, y: 20 }),
      Shape({ w: 40, h: 40 }),
      Parent({ entity: frame })
    ]);

    mock.modules.sync.pass();

    const view = mock.ctx.state.sync.views.get(frame);
    expect(shapeViewOf(mock, frame).parts.at(-1)).toMatchObject({
      color: 0xff_c2_33,
      layout: "strip"
    });
    expect(view?.object.parent).toBe(view?.wrapper);
    expect(masked(view?.object)).toBe(false);
    expect(graphicsOf(mock, child).parent).toBe(view?.clipped);
    expect(masked(graphicsOf(mock, child))).toBe(true);
  });

  it("fills the mask of a clipping shape whole, even when the shape draws only its stroke", async () => {
    const mock = await started();
    const frame = mock.world.ecs.spawn(owner, [
      Layer({ name: "items" }),
      Transform(),
      Shape({ w: 100, h: 100, clip: true, fillAlpha: 0, stroke: 0xff_c2_33, strokeWidth: 4 })
    ]);

    mock.modules.sync.pass();

    const mask = mock.ctx.state.sync.views.get(frame)?.mask as unknown as FakeGraphics | undefined;

    expect(shapeViewOf(mock, frame).parts.map(part => part.layout)).toEqual(["strip"]);
    expect(mask?.fills).toEqual([{ color: 0xff_ff_ff }]);
  });

  it("drops the mask when clip is turned off", async () => {
    const mock = await started();
    const panel = mock.world.ecs.spawn(owner, [
      Layer({ name: "items" }),
      Transform(),
      Shape({ w: 100, h: 100, clip: true })
    ]);

    mock.modules.sync.pass();

    const view = mock.ctx.state.sync.views.get(panel);
    const mask = view?.mask as unknown as FakeGraphics | undefined;

    mock.world.ecs.set(panel, Shape, { clip: false });
    mock.modules.sync.pass();

    expect(view?.mask).toBeUndefined();
    expect(view?.clipped).toBeUndefined();
    expect(view?.wrapper?.mask).toBeNull();
    expect(mask?.destroyed).toBe(true);
  });

  it("hits nothing inside a clipping ancestor when the point is outside its rect", async () => {
    const mock = await started();
    const panel = mock.world.ecs.spawn(owner, [
      Layer({ name: "items" }),
      Transform(),
      Shape({ w: 100, h: 100, clip: true })
    ]);

    mock.modules.sync.pass();

    const inside = mock.world.ecs.spawn(owner, [
      Transform({ x: 20, y: 20 }),
      Shape({ w: 40, h: 40 }),
      Parent({ entity: panel })
    ]);
    const outside = mock.world.ecs.spawn(owner, [
      Transform({ x: 150, y: 20 }),
      Shape({ w: 40, h: 40 }),
      Parent({ entity: panel })
    ]);

    mock.modules.sync.pass();

    expect(mock.api.sync.hitTest(30, 30, anyEntity)).toBe(inside);
    expect(mock.api.sync.hitTest(160, 30, anyEntity)).toBeUndefined();
    expect(mock.ctx.state.sync.views.has(outside)).toBe(true);
  });

  it("keeps the sprite when an entity carries a shape too, and warns once", async () => {
    const mock = await started();
    const entity = mock.world.ecs.spawn(owner, [
      Layer({ name: "items" }),
      Transform(),
      Sprite({ texture: "a" }),
      Shape({ w: 10, h: 10 })
    ]);

    mock.modules.sync.pass();

    const warnings = vi
      .mocked(mock.log.warn)
      .mock.calls.filter(([event]) => event === "renderer: entity has more than one visual");

    expect(mock.ctx.state.sync.views.get(entity)?.kind).toBe("Sprite");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.[1]).toEqual(
      expect.objectContaining({ entity, kinds: ["Sprite", "Shape"] })
    );
  });

  it("gives a shape back to its own pool and draws it again on reuse", async () => {
    const mock = await started();
    const first = mock.world.ecs.spawn(owner, [
      Layer({ name: "items" }),
      Transform(),
      Shape({ w: 10, h: 10 })
    ]);

    mock.modules.sync.pass();

    const graphics = graphicsOf(mock, first);

    mock.world.ecs.despawn(first);
    mock.modules.sync.pass();

    expect(mock.ctx.state.sync.pools.get("Shape:")).toHaveLength(1);

    const second = mock.world.ecs.spawn(owner, [
      Layer({ name: "items" }),
      Transform(),
      Shape({ w: 20, h: 20 })
    ]);

    mock.modules.sync.pass();

    expect(graphicsOf(mock, second)).toBe(graphics);
    expect(graphics.ops).toEqual([{ op: "rect", x: 0, y: 0, width: 20, height: 20, radius: 0 }]);
  });

  it("does not redraw a fill-only shape whose colour changes: its tint changes", async () => {
    const mock = await started();
    const pill = mock.world.ecs.spawn(owner, [
      Layer({ name: "items" }),
      Transform(),
      Shape({ w: 120, h: 40, radius: 20, fill: 0x10_20_30 })
    ]);

    mock.modules.sync.pass();
    mock.world.ecs.set(pill, Shape, { fill: 0x00_ff_00 });
    mock.modules.sync.pass();

    const drawn = shapeViewOf(mock, pill);

    expect(drawn.draws).toBe(1);
    expect(drawn.tint).toBe(0x00_ff_00);
    expect(drawn.parts).toEqual([{ color: 0xff_ff_ff, alpha: 1, layout: "fan" }]);
  });

  it("keeps the fill of a stroked shape in its path, under a white tint", async () => {
    const mock = await started();
    const chip = mock.world.ecs.spawn(owner, [
      Layer({ name: "items" }),
      Transform(),
      Shape({ w: 60, h: 60, fill: 0x10_20_30, stroke: 0xff_00_00, strokeWidth: 2 })
    ]);

    mock.modules.sync.pass();

    expect(shapeViewOf(mock, chip).parts).toEqual([
      { color: 0x10_20_30, alpha: 1, layout: "rect" },
      { color: 0xff_00_00, alpha: 1, layout: "strip" }
    ]);
    expect(shapeViewOf(mock, chip).tint).toBe(0xff_ff_ff);

    mock.world.ecs.set(chip, Shape, { fill: 0x00_ff_00 });
    mock.modules.sync.pass();

    expect(shapeViewOf(mock, chip).draws).toBe(2);
    expect(shapeViewOf(mock, chip).parts[0]?.color).toBe(0x00_ff_00);
    expect(shapeViewOf(mock, chip).tint).toBe(0xff_ff_ff);
  });

  it("moves a plain rectangle to a shape view when it gets a stroke, and back to its Graphics without it", async () => {
    const mock = await started();
    const chip = mock.world.ecs.spawn(owner, [
      Layer({ name: "items" }),
      Transform(),
      Shape({ w: 60, h: 60, fill: 0x10_20_30 })
    ]);

    mock.modules.sync.pass();

    const graphics = graphicsOf(mock, chip);

    mock.world.ecs.set(chip, Shape, { strokeWidth: 3 });
    mock.modules.sync.pass();
    mock.modules.sync.pass();

    const stroked = shapeViewOf(mock, chip);

    expect(stroked.draws).toBe(1);
    expect(stroked.parts[0]).toEqual({ color: 0x10_20_30, alpha: 1, layout: "rect" });
    expect(stroked.tint).toBe(0xff_ff_ff);
    expect(mock.ctx.state.sync.pools.get("Shape:")).toContain(graphics);

    mock.world.ecs.set(chip, Shape, { strokeWidth: 0 });
    mock.modules.sync.pass();

    // The graphics comes back out of its pool, drawn white again and tinted; the view goes to its own pool.
    expect(graphicsOf(mock, chip)).toBe(graphics);
    expect(graphics.clears).toBe(3);
    expect(graphics.fills).toEqual([{ color: 0xff_ff_ff }]);
    expect(graphics.tint).toBe(0x10_20_30);
    expect(mock.ctx.state.sync.pools.get("Shape.hollow:")).toContain(stroked.object);
  });

  it("writes the hit box of a changed shape into the object it had", async () => {
    const mock = await started();
    const pad = mock.world.ecs.spawn(owner, [
      Layer({ name: "items" }),
      Transform(),
      Shape({ w: 60, h: 60 })
    ]);

    mock.modules.sync.pass();

    const box = mock.ctx.state.sync.views.get(pad)?.hitBox;

    mock.world.ecs.set(pad, Shape, { w: 90, h: 30 });
    mock.modules.sync.pass();

    expect(mock.ctx.state.sync.views.get(pad)?.hitBox).toBe(box);
    expect(box).toEqual({ x: 0, y: 0, width: 90, height: 30 });
  });

  it("gives a pooled Graphics back white", async () => {
    const mock = await started();
    const pill = mock.world.ecs.spawn(owner, [
      Layer({ name: "items" }),
      Transform(),
      Shape({ w: 10, h: 10, fill: 0x12_34_56 })
    ]);

    mock.modules.sync.pass();

    const graphics = graphicsOf(mock, pill);

    expect(graphics.tint).toBe(0x12_34_56);

    mock.world.ecs.despawn(pill);
    mock.modules.sync.pass();

    expect(mock.ctx.state.sync.pools.get("Shape:")).toContain(graphics);
    expect(graphics.tint).toBe(0xff_ff_ff);
  });

  // Bug: a pooled shape view keeps its tint, or its parts and bounds, and the next shape drawn on it inherits them.
  it("gives a pooled shape view back white and empty, and draws it again on reuse", async () => {
    const mock = await started();
    const pill = mock.world.ecs.spawn(owner, [
      Layer({ name: "items" }),
      Transform(),
      Shape({ w: 40, h: 20, radius: 10, fill: 0x12_34_56 })
    ]);

    mock.modules.sync.pass();

    const { object } = shapeViewOf(mock, pill);

    mock.world.ecs.despawn(pill);
    mock.modules.sync.pass();

    expect(mock.ctx.state.sync.pools.get("Shape.hollow:")).toContain(object);
    expect(object.tint).toBe(0xff_ff_ff);
    expect(object.bounds.maxX).toBe(0);

    const next = mock.world.ecs.spawn(owner, [
      Layer({ name: "items" }),
      Transform(),
      Shape({ w: 18, h: 8, radius: 4, stroke: 0xc7_9a_8f, strokeWidth: 1 })
    ]);

    mock.modules.sync.pass();

    expect(shapeViewOf(mock, next).object).toBe(object);
    expect(shapeViewOf(mock, next).parts.map(part => part.layout)).toEqual(["fan", "strip"]);
    expect(shapeViewOf(mock, next).bounds.maxX).toBe(18.5);
  });

  // Bug: a rounded fill-only shape that gets a dash stays a shape view, which draws no dash, or moves to a Graphics that
  // is never drawn.
  it("draws the Graphics a rounded shape moves to when it gets a dash", async () => {
    const mock = await started();
    const pill = mock.world.ecs.spawn(owner, [
      Layer({ name: "items" }),
      Transform(),
      Shape({ w: 40, h: 20, radius: 10, fill: 0x12_34_56 })
    ]);

    mock.modules.sync.pass();
    mock.world.ecs.set(pill, Shape, { dash: 6 });
    mock.modules.sync.pass();

    expect(graphicsOf(mock, pill).ops).toEqual([
      { op: "roundRect", x: 0, y: 0, width: 40, height: 20, radius: 10 }
    ]);
    expect(graphicsOf(mock, pill).tint).toBe(0x12_34_56);
  });

  // Bug: a shape that is empty when it moves to the other object keeps the old object's drawn copy, so when it comes
  // back to the same value the cleared object is never drawn again.
  it("draws an outline that left for a Graphics while empty when it comes back", async () => {
    const mock = await started();
    const ring = mock.world.ecs.spawn(owner, [
      Layer({ name: "items" }),
      Transform(),
      Shape({ w: 60, h: 30, fillAlpha: 0, stroke: 0xff_00_00, strokeWidth: 2 })
    ]);

    mock.modules.sync.pass();
    mock.world.ecs.set(ring, Shape, { strokeWidth: 0 });
    mock.modules.sync.pass();
    mock.world.ecs.set(ring, Shape, { strokeWidth: 2 });
    mock.modules.sync.pass();

    expect(shapeViewOf(mock, ring).parts).toEqual([
      { color: 0xff_00_00, alpha: 1, layout: "strip" }
    ]);
    expect(shapeViewOf(mock, ring).object.renderable).toBe(true);
  });
});
