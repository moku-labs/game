import * as pixi from "pixi.js";
import { bench, describe } from "vitest";
import { BENCH_OPTIONS } from "../../../../../tests/perf/alloc";
import { createOffTargetFilterSystem } from "../../host/filter-skip";
import type { PixiModule } from "../../types";
import { OFF, pushOf, stageOf } from "../filter-skip-stage";

// The filter system of F252 against Pixi's own, no GPU: the push and pop of a filter Pixi skips (every filter off), the
// common path with the check of every push, and the diverted push and pop of a filter whose area is off the target.
// Reported only.

const OffTarget = createOffTargetFilterSystem(pixi as unknown as PixiModule);
const ours = stageOf(OffTarget);
const own = stageOf(pixi.FilterSystem);
const oursOff = pushOf(ours, OFF, false);
const ownOff = pushOf(own, OFF, false);
const diverted = pushOf(ours, OFF);

describe("the push and pop of a filter Pixi skips", () => {
  bench(
    "F252 filter system",
    () => {
      ours.filters.push(oursOff);
      ours.filters.pop();
    },
    BENCH_OPTIONS
  );
  bench(
    "Pixi's own",
    () => {
      own.filters.push(ownOff);
      own.filters.pop();
    },
    BENCH_OPTIONS
  );
});

describe("the push and pop of a filter whose area is off the target", () => {
  bench(
    "F252 filter system, diverted",
    () => {
      ours.filters.push(diverted);
      ours.filters.pop();
    },
    BENCH_OPTIONS
  );
});
