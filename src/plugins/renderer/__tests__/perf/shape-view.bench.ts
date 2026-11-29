import * as pixi from "pixi.js";
import { bench, describe } from "vitest";
import { BENCH_OPTIONS } from "../../../../../tests/perf/alloc";
import { Shape, type ShapeValue } from "../../components";
import {
  arcPoints,
  fillVertices,
  roundRectPoints,
  strokeVertices,
  strokeWidthInto
} from "../../sync/shape-mesh";
import { shapeViewClass } from "../../sync/shape-view";
import type { PixiModule } from "../../types";
import { startDots } from "./fixtures";

const dots = await startDots();
const { dot } = dots;
const view = new (shapeViewClass({ shapeView: undefined }, pixi as unknown as PixiModule))();
const DOT: ShapeValue = {
  ...Shape.defaults,
  w: 8,
  h: 8,
  radius: 4,
  fill: 0xf4_ee_f0,
  stroke: 0xc7_9a_8f,
  strokeWidth: 1
};
const WIDE = { ...DOT, w: 18 };
const points = new Float64Array(4096);
const out = new Float64Array(32_768);
let flip = false;

describe("a shape whose numbers move (hot path 5)", () => {
  bench(
    "a pass whose pager dot tweens its width, among twelve shape views",
    () => {
      dot.w = dot.w === 12 ? 12.5 : 12;
      dots.mock.modules.sync.pass();
    },
    BENCH_OPTIONS
  );

  bench(
    "one draw of a shape view of the real Pixi module, a dot's width moved",
    () => {
      flip = !flip;
      view.draw(flip ? DOT : WIDE, DOT.fill);
    },
    BENCH_OPTIONS
  );

  bench(
    "the points and the strip of an open arc of 34 segments, round ends",
    () => {
      strokeWidthInto(points, 3);
      strokeVertices(points, arcPoints(points, 56, 56, 3, 0.7), false, "round", out);
    },
    BENCH_OPTIONS
  );

  bench(
    "the points, the fan and the strip of a pager dot",
    () => {
      const floats = roundRectPoints(points, 12.25, 8, 4);

      fillVertices(points, floats, false, out);
      strokeWidthInto(points, 1);
      strokeVertices(points, floats, true, "round", out);
    },
    BENCH_OPTIONS
  );
});
