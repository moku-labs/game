import { bench, describe } from "vitest";
import { BENCH_OPTIONS } from "../../../../../tests/perf/alloc";
import { sdfTextStage } from "../sdf-text-stage";

const stage = sdfTextStage();
let digit = 0;

describe("an SDF text update", () => {
  bench(
    "one layout of a two-digit label",
    () => {
      digit = (digit + 1) % 10;
      stage.update(digit === 0 ? "10" : String(digit));
    },
    BENCH_OPTIONS
  );

  const gold = [
    [0, 0xff_f3_b8],
    [0.5, 0xf7_c6_4a],
    [1, 0xe7_9a_2c]
  ] as const;
  const plain = sdfTextStage("webgpu", 1, { text: "a" });
  const painted = sdfTextStage("webgpu", 1, { text: "a", gradient: gold });
  let glyphs = 0;

  bench(
    "one layout of a two-glyph label of the boxed font",
    () => {
      glyphs = 1 - glyphs;
      plain.update(glyphs === 0 ? "a" : "aa");
    },
    BENCH_OPTIONS
  );

  bench(
    "the same with a gradient that cuts every glyph into four",
    () => {
      glyphs = 1 - glyphs;
      painted.update(glyphs === 0 ? "a" : "aa");
    },
    BENCH_OPTIONS
  );
});
