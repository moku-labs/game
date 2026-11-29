import * as pixi from "pixi.js";
import { describe, expect, it } from "vitest";
import { Shape, type ShapeValue } from "../../components";
import { arcPoints, roundRectPoints, strokeVertices, strokeWidthInto } from "../../sync/shape-mesh";
import { shapeViewClass } from "../../sync/shape-view";
import type { PixiModule } from "../../types";
import { BUDGET, NOISE } from "./budgets";
import { bytesPerCall } from "./fixtures";

// ---------------------------------------------------------------------------
// Perf: a shape view of the real Pixi module and its vertex writers (hot path 5). A file of its own: the mock's fake
// classes would feed the same writers other shapes, and V8 would weigh them otherwise.
// ---------------------------------------------------------------------------

/** The pager dot of the album. */
const DOT: ShapeValue = {
  ...Shape.defaults,
  w: 8,
  h: 8,
  radius: 4,
  fill: 0xf4_ee_f0,
  stroke: 0xc7_9a_8f,
  strokeWidth: 1
};

describe("a shape view of the real Pixi module", () => {
  // Bug: a draw of the real module's view allocates in Pixi's view update or in the writers.
  it("allocates nothing a draw of a shape view of the real Pixi module", () => {
    const view = new (shapeViewClass({ shapeView: undefined }, pixi as unknown as PixiModule))();
    const narrow = DOT;
    const wide = { ...DOT, w: 18 };
    let flip = false;

    view.draw(wide, DOT.fill);

    expect(
      bytesPerCall(() => {
        flip = !flip;
        view.draw(flip ? narrow : wide, DOT.fill);
      })
    ).toBeLessThanOrEqual(BUDGET.shapeViewDraw + NOISE);
  });

  // Bug: a writer of the vertices allocates (a copy of the points, an array of a closed outline, a boxed number).
  it("allocates nothing in the writers of a ring's and a dot's vertices", () => {
    const points = new Float64Array(4096);
    const out = new Float64Array(32_768);

    expect(
      bytesPerCall(() => {
        strokeWidthInto(points, 3);
        strokeVertices(points, arcPoints(points, 56, 56, 3, 0.7), false, "round", out);
        strokeWidthInto(points, 1);
        strokeVertices(points, roundRectPoints(points, 12.25, 8, 4), true, "round", out);
      })
    ).toBeLessThanOrEqual(NOISE);
  });
});
