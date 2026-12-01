import { bench, describe } from "vitest";
import { BENCH_OPTIONS } from "../../../../../tests/perf/alloc";
import { realHostWithState } from "./pool-close.fixture";

const flagged = realHostWithState();
const plain = realHostWithState();

flagged.host.afterFrame(true);
plain.host.afterFrame(true);

describe("the frame after the pool trim policy learned of a closed window (F255)", () => {
  bench(
    "a drawn frame with the close flag set",
    () => {
      flagged.host.windowClosed();
      flagged.host.afterFrame(true);
    },
    BENCH_OPTIONS
  );

  bench("a drawn frame without it", () => plain.host.afterFrame(true), BENCH_OPTIONS);
});
