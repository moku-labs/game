import * as pixi from "pixi.js";
import { afterAll, bench, describe } from "vitest";
import { BENCH_OPTIONS } from "../../../../../tests/perf/alloc";
import { BOX_FAMILY, paintText, sdfBatchStage } from "../sdf-text-stage";

const stage = sdfBatchStage(2.8);
const labels = Array.from({ length: 10 }, (_, index) => stage.label(String(index * 7)));
const set = stage.build(labels);
const batcher = stage.sdfBatcher(set);
const [glyph] = stage.elements(labels[0] ?? stage.label("0"));
const [batch] = stage.batches(set);

stage.draw(set);

// F286: the same glyph of the boxed font plain, in a gradient that leaves it whole, and cut into four.
const gold = [
  [0, 0xff_f3_b8],
  [0.5, 0xf7_c6_4a],
  [1, 0xe7_9a_2c]
] as const;
const whole = paintText(stage.label("d", { family: BOX_FAMILY }), gold);
const cut = paintText(stage.label("a", { family: BOX_FAMILY }), gold);
const painted = stage.build([whole, cut]);
const paintedBatcher = stage.sdfBatcher(painted);
const [wholeGlyph] = stage.elements(whole);
const pieces = stage.elements(cut);

stage.draw(painted);

// F286: the same glyph soft, as a shadow is, and soft with a gradient.
const soft = paintText(stage.label("d", { family: BOX_FAMILY }), undefined, 1.25);
const softGold = paintText(stage.label("d", { family: BOX_FAMILY }), gold, 1.25);
const softened = stage.build([soft, softGold]);
const softBatcher = stage.sdfBatcher(softened);
const [softGlyph] = stage.elements(soft);
const [softGoldGlyph] = stage.elements(softGold);

stage.draw(softened);

// F-TEXT-OUTLINE: the same glyph as the one layer of an outline.
const outlined = paintText(stage.label("d", { family: BOX_FAMILY }), undefined, 0, 1);
const outlinedSet = stage.build([outlined]);
const outlineBatcher = stage.sdfBatcher(outlinedSet);
const [outlineGlyph] = stage.elements(outlined);

stage.draw(outlinedSet);

afterAll(() => {
  stage.remove();
});

describe("the SDF batch", () => {
  bench(
    "pack of a glyph quad",
    () => {
      if (glyph !== undefined) {
        const { float32View, uint32View } = batcher.attributeBuffer;

        batcher.packAttributes(glyph, float32View, uint32View, glyph._attributeStart, 0);
      }
    },
    BENCH_OPTIONS
  );

  bench(
    "pack of a gradient glyph quad",
    () => {
      if (wholeGlyph !== undefined) {
        const { float32View, uint32View } = paintedBatcher.attributeBuffer;

        paintedBatcher.packAttributes(
          wholeGlyph,
          float32View,
          uint32View,
          wholeGlyph._attributeStart,
          0
        );
      }
    },
    BENCH_OPTIONS
  );

  bench(
    "pack of the four pieces of a cut gradient glyph",
    () => {
      const { float32View, uint32View } = paintedBatcher.attributeBuffer;

      for (const piece of pieces) {
        paintedBatcher.packAttributes(piece, float32View, uint32View, piece._attributeStart, 0);
      }
    },
    BENCH_OPTIONS
  );

  bench(
    "pack of a soft glyph quad",
    () => {
      if (softGlyph !== undefined) {
        const { float32View, uint32View } = softBatcher.attributeBuffer;

        softBatcher.packAttributes(
          softGlyph,
          float32View,
          uint32View,
          softGlyph._attributeStart,
          0
        );
      }
    },
    BENCH_OPTIONS
  );

  bench(
    "pack of a soft glyph quad with a gradient",
    () => {
      if (softGoldGlyph !== undefined) {
        const { float32View, uint32View } = softBatcher.attributeBuffer;

        softBatcher.packAttributes(
          softGoldGlyph,
          float32View,
          uint32View,
          softGoldGlyph._attributeStart,
          0
        );
      }
    },
    BENCH_OPTIONS
  );

  bench(
    "pack of an outline glyph quad",
    () => {
      if (outlineGlyph !== undefined) {
        const { float32View, uint32View } = outlineBatcher.attributeBuffer;

        outlineBatcher.packAttributes(
          outlineGlyph,
          float32View,
          uint32View,
          outlineGlyph._attributeStart,
          0
        );
      }
    },
    BENCH_OPTIONS
  );

  bench(
    "a rebuild of ten consecutive labels",
    () => {
      stage.build(labels, set);
    },
    BENCH_OPTIONS
  );

  bench(
    "the draw of an SDF batch at a still resolution",
    () => {
      if (batch !== undefined) stage.batchPipe.execute(batch);
    },
    BENCH_OPTIONS
  );
});

describe("the first draw of a label (F195)", () => {
  const into = new pixi.InstructionSet();

  bench(
    "a new 12-glyph label, made and built once: one glyph layout",
    () => {
      const text = stage.label("123456789012");

      stage.build([text], into);
      text.destroy();
    },
    BENCH_OPTIONS
  );
});
