import { bench, describe } from "vitest";
import { BENCH_OPTIONS } from "../../../../../tests/perf/alloc";
import { warmStep } from "../../sync/warm";
import { warmStage } from "./warm-step.fixture";

const empty = await warmStage("empty");
const paused = await warmStage("paused");
const ended = await warmStage("ended");

describe("the warm-up step", () => {
  bench(
    "warmStep with no probe queued",
    () => {
      warmStep(empty.sctx);
    },
    BENCH_OPTIONS
  );

  bench(
    "warmStep while a scene build holds the probes back",
    () => {
      warmStep(paused.sctx);
    },
    BENCH_OPTIONS
  );

  bench(
    "warmStep after the run ended",
    () => {
      warmStep(ended.sctx);
    },
    BENCH_OPTIONS
  );

  bench(
    "warming() while probes wait",
    () => {
      paused.mock.api.sync.warming();
    },
    BENCH_OPTIONS
  );
});
