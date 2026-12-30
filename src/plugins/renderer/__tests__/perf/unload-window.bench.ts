import { bench, describe } from "vitest";
import { BENCH_OPTIONS } from "../../../../../tests/perf/alloc";
import { unloadWindow } from "./unload-window.fixture";

const { step } = await unloadWindow();

describe("the window of the textures destroyed in a frame", () => {
  bench("one frame that unloads nothing", step, BENCH_OPTIONS);
});
