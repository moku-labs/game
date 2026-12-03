import type * as pixi from "pixi.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SDF_BATCHER } from "../../host/sdf-batcher";
import {
  BOX_FAMILY,
  paintText,
  type SdfBatchStage,
  type StageText,
  sdfBatchStage
} from "../sdf-text-stage";

// ---------------------------------------------------------------------------
// Unit test against the real pixi.js module, no GPU: the soft edge of distance-field text (F286). One float of the
// vertex carries two numbers for a soft glyph: the edge width of its label, as of a plain one, and the slope of the
// ramp that softens it. The boxed font of the stage has a range of 4 at a size of 32.
// ---------------------------------------------------------------------------

/** The stage of the running test, removed from Pixi's registry after it. */
let stage: SdfBatchStage | undefined;

afterEach(() => {
  stage?.remove();
  stage = undefined;
  vi.unstubAllGlobals();
});

/**
 * Builds the batch stage of a test.
 *
 * @param resolution - The renderer's resolution.
 * @returns The stage.
 */
function stageAt(resolution = 1): SdfBatchStage {
  stage = sdfBatchStage(resolution);

  return stage;
}

const RED = 0xff_00_00;
const BLUE = 0x00_00_ff;

/** A font size at which a pixel of the text is a pixel of the range: the edge is 4 px wide. */
const SIZE = 32;

/**
 * The number each vertex of a text's first glyph carries in the place of its distance.
 *
 * @param current - The stage.
 * @param set - The build.
 * @param text - The text.
 * @returns The four numbers.
 */
function wordsOf(
  current: SdfBatchStage,
  set: InstanceType<typeof pixi.InstructionSet>,
  text: StageText
): number[] {
  const { float32View } = current.sdfBatcher(set).attributeBuffer;
  const start = current.elements(text)[0]?._attributeStart ?? Number.NaN;

  return [6, 13, 20, 27].map(at => float32View[start + at] ?? Number.NaN);
}

/**
 * The colours of the four vertices of a text's first glyph, as `[r, g, b, a]`.
 *
 * @param current - The stage.
 * @param set - The build.
 * @param text - The text.
 * @returns The colours.
 */
function colorsOf(
  current: SdfBatchStage,
  set: InstanceType<typeof pixi.InstructionSet>,
  text: StageText
): number[][] {
  const { uint32View } = current.sdfBatcher(set).attributeBuffer;
  const start = current.elements(text)[0]?._attributeStart ?? Number.NaN;

  return [4, 11, 18, 25].map(at => {
    const word = uint32View[start + at] ?? 0;

    return [word & 255, (word >>> 8) & 255, (word >>> 16) & 255, word >>> 24];
  });
}

/**
 * Takes the two numbers of a soft glyph apart, as the vertex shader does.
 *
 * @param word - The number of a vertex.
 * @returns The slope of the ramp and the edge width.
 */
function decode(word: number): { slope: number; distance: number } {
  const slope = Math.floor(-word / 8192);

  return { slope: slope / 32, distance: (-word - slope * 8192) / 16 };
}

/**
 * Builds and draws one soft label of the boxed font and answers its number.
 *
 * @param current - The stage.
 * @param soft - How wide its edge is, px.
 * @param size - Its font size.
 * @param scale - The scale of its view.
 * @returns The number of its vertices.
 */
function softWord(current: SdfBatchStage, soft: number, size = SIZE, scale = 1): number {
  const text = paintText(current.label("d", { family: BOX_FAMILY, size }), undefined, soft);

  text.groupTransform.set(scale, 0, 0, scale, 0, 0);

  const set = current.build([text]);

  current.draw(set);

  const words = wordsOf(current, set, text);

  expect(new Set(words).size).toBe(1);

  return words[0] ?? Number.NaN;
}

describe("the two numbers of a soft glyph", () => {
  // Bug: the softness eats the edge width, or the width loses the scale or the resolution, and a small shadow frays.
  it("are the edge width of a plain label and the slope of the soft ramp", () => {
    const current = stageAt(2.8);

    for (const [soft, size, scale] of [
      [1.25, 32, 1],
      [2.5, 48, 0.5],
      [0.625, 20, 0.1],
      [6.25, 64, 3]
    ] as const) {
      const { slope, distance } = decode(softWord(current, soft, size, scale));
      const perScale = (4 * size) / 32;

      expect(Math.abs(slope - perScale / soft)).toBeLessThanOrEqual(1 / 64);
      expect(Math.abs(distance - perScale * scale * 2.8)).toBeLessThanOrEqual(1 / 32);
    }
  });

  // Bug: the two numbers run into each other: past 24 bits a float32 drops the last ones, and the slope jumps.
  it("stay exact in one float at both limits", () => {
    const word = softWord(stageAt(8), 0.0001, 1024, 64);

    expect(word).toBe(-(63.75 * 32 * 8192 + 511 * 16));
    expect(decode(word)).toEqual({ slope: 63.75, distance: 511 });
  });

  // Bug: a blur wider than the font's field runs the ramp past the field, and the shadow is cut off in a box.
  it("stop at the ramp of the whole field for a blur beyond the font", () => {
    const current = stageAt();

    expect(decode(softWord(current, 4)).slope).toBe(1);
    expect(decode(softWord(current, 8)).slope).toBe(1);
    expect(decode(softWord(current, 2)).slope).toBe(2);
  });

  // Bug: a soft glyph is told from a plain one by the sign, so a faint one that rounds to zero draws as plain.
  it("are told from a plain distance by the sign, at any scale", () => {
    expect(softWord(stageAt(), 4, 32, 0.001)).toBeLessThan(0);
  });
});

describe("a soft label", () => {
  // Bug: the resolution changes and the soft label keeps the edge of the old one.
  it("is packed again when the resolution changed", () => {
    const current = stageAt(1);
    const text = paintText(current.label("d", { family: BOX_FAMILY }), undefined, 2);
    const set = current.build([text]);

    current.draw(set);
    expect(decode(wordsOf(current, set, text)[0] ?? 0)).toEqual({ slope: 2, distance: 4 });

    current.renderer.resolution = 2.5;
    current.draw(set);
    expect(decode(wordsOf(current, set, text)[0] ?? 0)).toEqual({ slope: 2, distance: 10 });
  });

  // Bug: a moved or scaled label is packed as a plain one, or keeps its old edge.
  it("is packed soft, at its new scale, when Pixi updates it", () => {
    const current = stageAt();
    const text = paintText(current.label("d", { family: BOX_FAMILY }), undefined, 2);
    const set = current.build([text]);

    current.draw(set);
    text.groupTransform.set(0.5, 0, 0, 0.5, 0, 0);
    current.textPipe.updateRenderable(text);

    expect(wordsOf(current, set, text).map(word => decode(word))).toEqual(
      Array.from({ length: 4 }, () => ({ slope: 2, distance: 2 }))
    );
  });

  // Bug: a font size that changes under a live label keeps the slope of the old size.
  it("softens by its new size when the size of a live text changes", () => {
    const current = stageAt();
    const text = paintText(current.label("d", { family: BOX_FAMILY }), undefined, 2);

    current.build([text]);
    text.didViewUpdate = false;
    text.style.fontSize = 64;

    const set = current.build([text]);

    current.draw(set);

    expect(decode(wordsOf(current, set, text)[0] ?? 0)).toEqual({ slope: 4, distance: 8 });
  });

  // Bug: a paint without stops is cut like a gradient, or its colours are written over with zeros: a black shadow.
  it("is neither cut nor coloured without stops", () => {
    const current = stageAt();
    const text = paintText(
      current.label("a", { family: BOX_FAMILY, fill: 0x33_66_99 }),
      undefined,
      2
    );
    const set = current.build([text]);

    expect(current.elements(text)).toHaveLength(1);
    expect(colorsOf(current, set, text)).toEqual(
      Array.from({ length: 4 }, () => [0x33, 0x66, 0x99, 255])
    );

    text.didViewUpdate = false;
    text.text = "aa";
    current.build([text]);

    expect(current.elements(text)).toHaveLength(2);
  });

  // Bug: a paint with both draws the gradient sharp or the soft edge in one colour.
  it("is soft and painted with a soft edge and stops", () => {
    const current = stageAt();
    const text = paintText(
      current.label("d", { family: BOX_FAMILY }),
      [
        [0, RED],
        [1, BLUE]
      ],
      2
    );
    const set = current.build([text]);

    current.draw(set);

    expect(decode(wordsOf(current, set, text)[3] ?? 0)).toEqual({ slope: 2, distance: 4 });
    expect(colorsOf(current, set, text)).toEqual([
      [223, 0, 32, 255],
      [223, 0, 32, 255],
      [128, 0, 128, 255],
      [128, 0, 128, 255]
    ]);
  });

  // Bug: a paint without softness, or a plain label that got a pooled element of a soft one, draws a soft edge.
  it("leaves the edge of a gradient label and of a pooled plain one as they were", () => {
    const current = stageAt();
    const soft = paintText(current.label("d", { family: BOX_FAMILY }), undefined, 2);
    const painted = paintText(current.label("d", { family: BOX_FAMILY }), [
      [0, RED],
      [1, BLUE]
    ]);
    const plain = current.label("d", { family: BOX_FAMILY });

    current.build([soft]);

    const pooled = new Set(current.elements(soft));

    soft.unload();

    const set = current.build([plain, painted]);

    current.draw(set);

    expect(current.elements(plain).some(element => pooled.has(element))).toBe(true);
    expect(wordsOf(current, set, plain)).toEqual([4, 4, 4, 4]);
    expect(wordsOf(current, set, painted)).toEqual([4, 4, 4, 4]);
  });

  // Bug: a soft label breaks the batch: a draw more for every shadow.
  it("shares one draw with plain and gradient labels of its page", () => {
    const current = stageAt();
    const set = current.build([
      paintText(current.label("abg", { family: BOX_FAMILY }), undefined, 2),
      current.label("abg", { family: BOX_FAMILY }),
      paintText(current.label("abg", { family: BOX_FAMILY }), [
        [0, RED],
        [1, BLUE]
      ]),
      paintText(current.label("cd", { family: BOX_FAMILY }), undefined, 1)
    ]);

    expect(current.batches(set).map(batch => batch.batcher.name)).toEqual([SDF_BATCHER]);
  });
});
