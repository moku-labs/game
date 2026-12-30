import { bench, describe } from "vitest";
import { BENCH_OPTIONS } from "../../../../../tests/perf/alloc";
import { unloadWindow } from "./unload-window.fixture";

const { mock, step } = await unloadWindow();

describe("the window of the textures destroyed in a frame", () => {
  bench("one still sync phase and the end of its frame", step, BENCH_OPTIONS);

  bench(
    "the end of a frame alone, nothing waiting",
    () => {
      mock.modules.sync.freeGoing();
    },
    BENCH_OPTIONS
  );
});
