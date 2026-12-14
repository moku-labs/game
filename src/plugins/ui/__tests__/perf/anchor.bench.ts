import { bench, describe } from "vitest";
import { BENCH_OPTIONS } from "../../../../../tests/perf/alloc";
import {
  startAnchorPerf,
  startEnteringPerf,
  startLoopPerf,
  startMovedPerf
} from "./anchor.fixture";

const perf = await startAnchorPerf();
const swaying = await startLoopPerf();
const moved = await startMovedPerf();
const hooked = await startMovedPerf("looking", ["lookPiece", "lookHand"]);
const entering = await startEnteringPerf();

describe("ui anchor pass", () => {
  bench("two anchors, targets still", perf.still, BENCH_OPTIONS);
  bench("two anchors, one following a moving view", perf.moving, BENCH_OPTIONS);
  bench("a root anchor under a loop, following a moving view", swaying.moving, BENCH_OPTIONS);
  bench("applyAnchored, three moved children of an anchor", moved.moving, BENCH_OPTIONS);
  bench("applyAnchored, a hooked rectangle and image moved quietly", hooked.moving, BENCH_OPTIONS);
  bench(
    "a frame, the entering window following the piece under its entry",
    entering.moving,
    BENCH_OPTIONS
  );
});
