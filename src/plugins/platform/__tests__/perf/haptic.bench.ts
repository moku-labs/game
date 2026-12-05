import { bench, describe } from "vitest";
import { BENCH_OPTIONS } from "../../../../../tests/perf/alloc";
import { silencedTick } from "./fixtures";

describe("a haptic tick the player silenced (E18)", () => {
  bench("the switch answers false: no provider call", silencedTick(), BENCH_OPTIONS);
});
