import { bench, describe } from "vitest";
import { BENCH_OPTIONS } from "../../../../../tests/perf/alloc";
import { startPlainAgent } from "./fixtures";
import { ART_SOURCE, uploadSystem } from "./upload-record.fixture";

await startPlainAgent("real");

const system = uploadSystem();

describe("one texture upload of an agent build", () => {
  bench(
    "timed and recorded, the passes section on",
    () => {
      system.onSourceUpdate(ART_SOURCE);
    },
    BENCH_OPTIONS
  );
});
