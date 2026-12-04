import { bench, describe } from "vitest";
import { BENCH_OPTIONS } from "../../../../../tests/perf/alloc";
import { wavesFixture } from "./fixtures";

describe("anim waves (every, F294)", () => {
  bench("frame step, 40 waves resting", wavesFixture("rest", false), BENCH_OPTIONS);
  bench("frame step, 40 waves running", wavesFixture("run", false), BENCH_OPTIONS);
  bench("frame step, 40 waves starting a run", wavesFixture("start", false), BENCH_OPTIONS);
});
