import { bench, describe } from "vitest";
import { BENCH_OPTIONS } from "../../../../../tests/perf/alloc";
import {
  blankBuild,
  blankFill,
  blankResize,
  blankSteps,
  blankWindow,
  leafBuild
} from "./blank-view.fixture";
import { blankHostBoard } from "./fixtures";

const steps = await blankSteps();
const blank = await blankBuild();
const leaf = await leafBuild();
const resize = await blankResize();
const fill = await blankFill();
const board = await blankHostBoard();
const blankOpen = await blankWindow("blank");
const hiddenOpen = await blankWindow("hidden");

/** The accept function of a hover over nothing: no view takes it, so the walk visits every view. */
const none = (): boolean => false;

describe("a Shape built empty holds one plain container (spec 26 R1.3a, real Pixi)", () => {
  bench("blank: the steps a blank adds to a view's life", steps, BENCH_OPTIONS);
  bench("blank: a fill-less box built and dropped", blank, BENCH_OPTIONS);
  bench("blank: the same box built filled and dropped (a drawn leaf)", leaf, BENCH_OPTIONS);
  bench("blank: applyShape on a blank whose box changes", resize, BENCH_OPTIONS);
  bench("blank: the first fill of a blank from the pool, and its undo", fill, BENCH_OPTIONS);
  bench(
    "blank: a hover miss over a board of 90 blank hosts (fake Pixi)",
    () => {
      board.mock.api.sync.hitTest(500, 20, none);
    },
    BENCH_OPTIONS
  );
  bench(
    "blank: a window of 481 views, a third fill-less containers, opens and closes",
    blankOpen,
    BENCH_OPTIONS
  );
  bench(
    "blank: the same window, its boxes built filled and written empty before the first frame",
    hiddenOpen,
    BENCH_OPTIONS
  );
});
