import { bench, describe } from "vitest";
import { BENCH_OPTIONS } from "../../../../../tests/perf/alloc";
import { startPlaceFixture } from "./place-check.fixture";

const place = await startPlaceFixture();

describe("ui: fifty rows placed again (F-ERROR-CAUSE)", () => {
  bench("placeChildren, each insert checked", place.checked, BENCH_OPTIONS);
  bench("the same Yoga calls and map writes, no check", place.control, BENCH_OPTIONS);
});
