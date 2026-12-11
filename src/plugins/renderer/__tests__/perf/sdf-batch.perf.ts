import * as pixi from "pixi.js";
import { afterAll, describe, expect, it } from "vitest";
import { alloc } from "../../../../../tests/perf/alloc";
import { SDF_BATCHER } from "../../host/sdf-batcher";
import { BOX_FAMILY, paintText, type StageElement, sdfBatchStage } from "../sdf-text-stage";
import { BUDGET, NOISE } from "./budgets";
import { bytesPerCall } from "./fixtures";

// ---------------------------------------------------------------------------
// Perf: the batch of distance-field text over the real pixi.js (change 2026-10-18-sdf-batch-scopes): the pack of a
// label's glyph quad, the routing of an element to its batcher, and the draw of an SDF batch at a still resolution.
// A build of ten labels is made once, outside every window, at a phone's resolution.
// ---------------------------------------------------------------------------

const stage = sdfBatchStage(2.8);
const labels = Array.from({ length: 10 }, (_, index) => stage.label(String(index * 7)));
const set = stage.build(labels);
const batcher = stage.sdfBatcher(set);
const [glyph] = stage.elements(labels[0] ?? stage.label("0"));
const [batch] = stage.batches(set);

stage.draw(set);

// F286: a gradient label whose glyph no stop passes through, and one whose glyph is cut into four.
const gold = [
  [0, 0xff_f3_b8],
  [0.5, 0xf7_c6_4a],
  [1, 0xe7_9a_2c]
] as const;
const whole = paintText(stage.label("d", { family: BOX_FAMILY }), gold);
const cut = paintText(stage.label("a", { family: BOX_FAMILY }), gold);
const painted = stage.build([whole, cut]);
const paintedBatcher = stage.sdfBatcher(painted);

stage.draw(painted);

// F286: a soft label, as a shadow is, and a soft one with a gradient.
const soft = paintText(stage.label("d", { family: BOX_FAMILY }), undefined, 1.25);
const softGold = paintText(stage.label("d", { family: BOX_FAMILY }), gold, 1.25);
const softened = stage.build([soft, softGold]);
const softBatcher = stage.sdfBatcher(softened);

stage.draw(softened);

// F-TEXT-OUTLINE: an outline label, as the one layer of a text's outline is, and one with a gradient.
const outlined = paintText(stage.label("d", { family: BOX_FAMILY }), undefined, 0, 1);
const outlinedGold = paintText(stage.label("d", { family: BOX_FAMILY }), gold, 0, 1);
const outlinedSet = stage.build([outlined, outlinedGold]);
const outlineBatcher = stage.sdfBatcher(outlinedSet);

stage.draw(outlinedSet);

afterAll(() => {
  stage.remove();
});

if (glyph === undefined || batch === undefined)
  throw new Error("sdf batch perf: the build drew nothing");

/**
 * Adds an element to a batch of its own build again and again, the batch emptied every 64 adds, as one rebuild adds
 * a run of labels.
 *
 * @param element - The element.
 * @returns One add.
 */
function addsOf(element: StageElement): () => void {
  const own = new pixi.InstructionSet();
  let added = 0;

  stage.batchPipe.buildStart(own);
  stage.batchPipe.addToBatch(element, own);

  return () => {
    stage.batchPipe.addToBatch(element, own);
    added += 1;

    if (added === 64) {
      added = 0;
      element._batcher.begin();
    }
  };
}

describe("the SDF batch", () => {
  it("packs a glyph quad with its distance and allocates nothing", () => {
    const { float32View, uint32View } = batcher.attributeBuffer;

    expect(
      bytesPerCall(() =>
        batcher.packAttributes(glyph, float32View, uint32View, glyph._attributeStart, 0)
      )
    ).toBeLessThanOrEqual(BUDGET.sdfPack + NOISE);
  });

  it("packs a gradient glyph quad, whole or cut, and allocates nothing", () => {
    const { float32View, uint32View } = paintedBatcher.attributeBuffer;
    const [wholeGlyph] = stage.elements(whole);
    const pieces = stage.elements(cut);

    expect(pieces).toHaveLength(4);

    if (wholeGlyph === undefined) throw new Error("sdf batch perf: no glyph");

    expect(
      bytesPerCall(() =>
        paintedBatcher.packAttributes(
          wholeGlyph,
          float32View,
          uint32View,
          wholeGlyph._attributeStart,
          0
        )
      )
    ).toBeLessThanOrEqual(BUDGET.sdfPackGradient + NOISE);
    expect(
      bytesPerCall(() => {
        // eslint-disable-next-line unicorn/no-for-loop -- the indexed walk allocates nothing.
        for (let at = 0; at < pieces.length; at += 1) {
          const piece = pieces[at];

          if (piece !== undefined) {
            paintedBatcher.packAttributes(piece, float32View, uint32View, piece._attributeStart, 0);
          }
        }
      })
    ).toBeLessThanOrEqual(BUDGET.sdfPackGradient + NOISE);
  });

  it("updates a moving gradient label, allocating nothing", () => {
    let x = 0;

    expect(
      bytesPerCall(() => {
        x = (x + 1) % 100;
        cut.groupTransform.tx = x;
        stage.textPipe.updateRenderable(cut);
      })
    ).toBeLessThanOrEqual(BUDGET.sdfPackGradient + NOISE);
  });

  it("draws a batch with gradient labels at a still resolution, allocating nothing", () => {
    const [still] = stage.batches(painted);

    if (still === undefined) throw new Error("sdf batch perf: no batch");

    expect(bytesPerCall(() => stage.batchPipe.execute(still))).toBeLessThanOrEqual(
      BUDGET.sdfDrawStill + NOISE
    );
  });

  it("packs a soft glyph quad, with and without a gradient, and allocates nothing", () => {
    const { float32View, uint32View } = softBatcher.attributeBuffer;

    for (const text of [soft, softGold]) {
      const [softGlyph] = stage.elements(text);

      if (softGlyph === undefined) throw new Error("sdf batch perf: no glyph");

      expect(float32View[softGlyph._attributeStart + 6]).toBeLessThan(0);
      expect(
        bytesPerCall(() =>
          softBatcher.packAttributes(
            softGlyph,
            float32View,
            uint32View,
            softGlyph._attributeStart,
            0
          )
        )
      ).toBeLessThanOrEqual(BUDGET.sdfPackSoft + NOISE);
    }
  });

  it("packs an outline glyph quad, with and without a gradient, and allocates nothing", () => {
    const { float32View, uint32View } = outlineBatcher.attributeBuffer;

    for (const text of [outlined, outlinedGold]) {
      const [outlineGlyph] = stage.elements(text);

      if (outlineGlyph === undefined) throw new Error("sdf batch perf: no glyph");

      expect(float32View[outlineGlyph._attributeStart + 6]).toBeGreaterThanOrEqual(1024);
      expect(
        bytesPerCall(() =>
          outlineBatcher.packAttributes(
            outlineGlyph,
            float32View,
            uint32View,
            outlineGlyph._attributeStart,
            0
          )
        )
      ).toBeLessThanOrEqual(BUDGET.sdfPackOutline + NOISE);
    }
  });

  it("updates a moving soft label, allocating nothing", () => {
    let x = 0;

    expect(
      bytesPerCall(() => {
        x = (x + 1) % 100;
        soft.groupTransform.tx = x;
        stage.textPipe.updateRenderable(soft);
      })
    ).toBeLessThanOrEqual(BUDGET.sdfPackSoft + NOISE);
  });

  it("draws a batch with soft labels at a still resolution, allocating nothing", () => {
    const [still] = stage.batches(softened);

    if (still === undefined) throw new Error("sdf batch perf: no batch");

    expect(bytesPerCall(() => stage.batchPipe.execute(still))).toBeLessThanOrEqual(
      BUDGET.sdfDrawStill + NOISE
    );
  });

  it("routes a label's glyph to the SDF batcher and adds it, allocating nothing", () => {
    const element = stage.elements(labels[1] ?? stage.label("1"))[0];

    if (element === undefined) throw new Error("sdf batch perf: no glyph");

    expect(bytesPerCall(addsOf(element))).toBeLessThanOrEqual(BUDGET.sdfAddToBatch + NOISE);
    expect(element.batcherName).toBe(SDF_BATCHER);
  });

  it("routes a pooled element back to Pixi's default batcher, allocating nothing", () => {
    const element = new pixi.BatchableGraphics();

    Object.assign(element, {
      renderable: new pixi.Graphics(),
      geometryData: { vertices: [0, 0, 1, 0, 1, 1], uvs: [0, 0, 1, 0, 1, 1], indices: [0, 1, 2] },
      attributeOffset: 0,
      attributeSize: 3,
      indexOffset: 0,
      indexSize: 3,
      baseColor: 0xff_ff_ff,
      alpha: 1,
      texture: pixi.Texture.WHITE
    });

    const add = addsOf(element);

    expect(
      bytesPerCall(() => {
        element.batcherName = SDF_BATCHER;
        add();
      })
    ).toBeLessThanOrEqual(BUDGET.sdfAddToBatchPooled + NOISE);
    expect(element.batcherName).toBe("default");
  });

  it("draws an SDF batch at a still resolution, allocating nothing", () => {
    expect(bytesPerCall(() => stage.batchPipe.execute(batch))).toBeLessThanOrEqual(
      BUDGET.sdfDrawStill + NOISE
    );
  });
});

describe("the first draw of a label (F195)", () => {
  // Bug: Pixi laid a new label out twice in its first build (`initGpuText`, then `addRenderable` with the flag of its
  // construction still set): twice the glyph instructions and contexts of every window's first draw.
  it("makes and builds a new 12-glyph label with one glyph layout's garbage", () => {
    const into = new pixi.InstructionSet();

    // A window of 2000: each call makes a label, so a window of 100 000 would collect inside it.
    const bytes = alloc(() => {
      const text = stage.label("123456789012");

      stage.build([text], into);
      text.destroy();
    }, 2000);

    expect(bytes).toBeLessThanOrEqual(BUDGET.sdfFirstBuild + NOISE);
  });
});
