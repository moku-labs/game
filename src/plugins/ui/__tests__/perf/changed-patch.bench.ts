import { bench, describe } from "vitest";
import { BENCH_OPTIONS } from "../../../../../tests/perf/alloc";
import { changedPatchCall } from "./changed-patch.fixture";

const call = changedPatchCall();

describe("ui visual written again", () => {
  bench("keptChangedPatch, a resize and a fade in one pass", call, BENCH_OPTIONS);
});
