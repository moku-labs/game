import { bench, describe } from "vitest";
import { BENCH_OPTIONS } from "../../../../../tests/perf/alloc";
import { drawnBoard, drawnPairBoard } from "./drawn-fixtures";

const walk = await drawnBoard();
const pairs = await drawnPairBoard();

describe("the dev check of the drawn size", () => {
  bench("one walk over 200 views of 10 keys at a legal size", walk, BENCH_OPTIONS);
  bench("one walk over 200 views of 10 pairs at a legal size", pairs, BENCH_OPTIONS);
});
