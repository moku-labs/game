import { bench, describe } from "vitest";
import { BENCH_OPTIONS } from "../../../../../tests/perf/alloc";
import { storedSprite } from "./fixtures";
import { pickBoard, startFallback } from "./pick-fixtures";

const boards = await Promise.all(
  [3, 8, 15].map(async depth => ({ depth, board: await pickBoard(depth) }))
);
const fallback = await startFallback();
const sprite = storedSprite(fallback.mock, fallback.entity);

describe("the pick of two sizes, 200 views", () => {
  for (const { depth, board } of boards) {
    bench(`pick x200, chain of ${depth} links`, board.call, BENCH_OPTIONS);
  }
});

describe("the alpha tween of a sprite drawing the small copy for its large one", () => {
  bench(
    "one frame of the tween, two lookups",
    () => {
      sprite.alpha = sprite.alpha === 0.5 ? 0.6 : 0.5;
      fallback.mock.modules.sync.pass();
    },
    BENCH_OPTIONS
  );
});
