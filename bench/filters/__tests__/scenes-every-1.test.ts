import { afterEach, describe, it } from "vitest";
import { EVERY_SCENE, mountsDrawsAndLoops, partOf, stopRunning } from "./scenes-helpers";

// Part 1 of 3 of every scene of the spec; the parts run in parallel workers. The bug each test catches is on
// `mountsDrawsAndLoops`.

afterEach(stopRunning);

describe("every scene", () => {
  it.each(partOf(EVERY_SCENE, 0, 3))(
    "%s mounts, draws and loops without a complaint",
    mountsDrawsAndLoops
  );
});
