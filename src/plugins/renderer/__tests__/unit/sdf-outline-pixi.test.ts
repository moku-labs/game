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
// Unit test against the real pixi.js module, no GPU: the outline word of distance-field text (F-TEXT-OUTLINE). One
// float of the vertex carries two numbers for an outline glyph: the steps of the share of the field its edge is pushed
// out by, times 1024, above the edge width of a plain glyph of its label. A plain word stays under 1024 and a soft one
// under 0. The boxed font of the stage has a range of 4 at a size of 32, so `perScale` is `size / 8`.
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

/** The word of an outline glyph is the steps times this, plus the distance: the shader's arithmetic. */
const UNIT = 1024;

/** Steps of one unit of the share. */
const STEPS = 512;

/** How close a decoded distance is to the packed one: a float32 of the largest word keeps 1/64 device px. */
const DISTANCE_TOLERANCE = 1 / 64;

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
 * The colours of the four vertices of a text's first glyph, as `[r, g, b]`.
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

    return [word & 255, (word >>> 8) & 255, (word >>> 16) & 255];
  });
}

/**
 * Takes the two numbers of an outline glyph apart, as the vertex shader does: `floor(word / 1024) / 512` and the rest.
 *
 * @param word - The number of a vertex.
 * @returns The share of the field and the edge width.
 */
function decode(word: number): { steps: number; share: number; distance: number } {
  const steps = Math.floor(word / UNIT);

  return { steps, share: steps / STEPS, distance: word - steps * UNIT };
}

/**
 * Builds and draws one label of the boxed font and answers the one number of its first glyph's vertices.
 *
 * @param current - The stage.
 * @param paint - Its outline and its soft edge, px of its own space.
 * @param paint.outline - How far its edge is pushed out; 0 for none.
 * @param paint.soft - How wide its edge is; 0 for a sharp one.
 * @param size - Its font size.
 * @param scale - The scale of its view.
 * @returns The number of its vertices.
 */
function wordOf(
  current: SdfBatchStage,
  paint: { outline: number; soft?: number },
  size = 32,
  scale = 1
): number {
  const text = paintText(
    current.label("d", { family: BOX_FAMILY, size }),
    undefined,
    paint.soft ?? 0,
    paint.outline
  );

  text.groupTransform.set(scale, 0, 0, scale, 0, 0);

  const set = current.build([text]);

  current.draw(set);

  const words = wordsOf(current, set, text);

  expect(new Set(words).size).toBe(1);

  return words[0] ?? Number.NaN;
}

describe("the two numbers of an outline glyph", () => {
  // Bug: the share is not the outline over the font's field, or the distance loses the scale or the resolution, or
  // the two run into each other: the outline draws at the wrong width.
  it("are the share of the field the edge is pushed out by and the edge width of a plain label", () => {
    const current = stageAt(2.8);

    for (const [outline, size, scale] of [
      [1, 32, 1],
      [0.7, 32, 1],
      [2, 48, 0.5],
      [1.5, 64, 3]
    ] as const) {
      const { share, distance } = decode(wordOf(current, { outline }, size, scale));
      const perScale = size / 8;

      expect(Math.abs(share - outline / perScale)).toBeLessThanOrEqual(1 / (2 * STEPS));
      expect(Math.abs(distance - perScale * scale * 2.8)).toBeLessThanOrEqual(DISTANCE_TOLERANCE);
    }
  });

  // Bug: an outline wider than half the field pushes the edge past the field's 0 and the outline is cut off in a box;
  // a distance past 511 runs into the steps; a hairline outline rounds to 0 steps and draws as a plain glyph.
  it("stay apart at both limits: the share at 255/512, the distance at 511, the steps at least 1", () => {
    const widest = decode(wordOf(stageAt(8), { outline: 10_000 }, 1024, 64));

    expect(widest).toEqual({ steps: 255, share: 255 / 512, distance: 511 });

    const hairline = decode(wordOf(stageAt(1), { outline: 0.0001 }));

    expect(hairline.steps).toBe(1);
    expect(Math.abs(hairline.distance - 4)).toBeLessThanOrEqual(DISTANCE_TOLERANCE);
  });

  // Bug: a painted label's colours are skipped once the outline is written: an outline in a gradient draws flat.
  it("leave the gradient of the paint on the vertices", () => {
    const current = stageAt();
    const text = paintText(
      current.label("d", { family: BOX_FAMILY }),
      [
        [0, 0xff_00_00],
        [1, 0x00_00_ff]
      ],
      0,
      1
    );
    const set = current.build([text]);

    current.draw(set);

    expect(decode(wordsOf(current, set, text)[0] ?? 0)).toEqual({
      steps: 128,
      share: 0.25,
      distance: 4
    });
    expect(colorsOf(current, set, text)).toEqual([
      [223, 0, 32],
      [223, 0, 32],
      [128, 0, 128],
      [128, 0, 128]
    ]);
  });
});

describe("the three words of the edge", () => {
  // Bug: a huge plain label packs a distance of 1024 or more and the shader reads it as an outline.
  it("cap a plain distance at 1023, under every outline word", () => {
    expect(wordOf(stageAt(8), { outline: 0 }, 1024, 64)).toBe(1023);
  });

  // Bug: an outline glyph of a label scaled to nothing packs under 1024 and draws as a plain one.
  it("keep an outline word at 1024 or more at any scale", () => {
    expect(wordOf(stageAt(), { outline: 0.0001 }, 32, 0.001)).toBeGreaterThanOrEqual(UNIT);
  });

  // Bug: a paint with both a soft edge and an outline writes the outline over the soft word, from a negative
  // distance: a word that is neither, and the shadow draws at the wrong softness.
  it("leave a soft word as it is when the paint carries an outline too", () => {
    const current = stageAt();
    const soft = wordOf(current, { outline: 0, soft: 2 });

    expect(soft).toBeLessThan(0);
    expect(wordOf(current, { outline: 1, soft: 2 })).toBe(soft);
  });
});

describe("an outline label", () => {
  // Bug: the resolution changes and the outline label keeps the edge of the old one.
  it("is packed again when the resolution changed", () => {
    const current = stageAt(1);
    const text = paintText(current.label("d", { family: BOX_FAMILY }), undefined, 0, 1);
    const set = current.build([text]);

    current.draw(set);
    expect(decode(wordsOf(current, set, text)[0] ?? 0)).toEqual({
      steps: 128,
      share: 0.25,
      distance: 4
    });

    current.renderer.resolution = 2.5;
    current.draw(set);
    expect(decode(wordsOf(current, set, text)[0] ?? 0)).toEqual({
      steps: 128,
      share: 0.25,
      distance: 10
    });
  });

  // Bug: an outline label breaks the batch: a draw more for every outlined label.
  it("shares one draw with plain and soft labels of its page", () => {
    const current = stageAt();
    const set = current.build([
      paintText(current.label("abg", { family: BOX_FAMILY }), undefined, 0, 1),
      current.label("abg", { family: BOX_FAMILY }),
      paintText(current.label("cd", { family: BOX_FAMILY }), undefined, 2),
      paintText(current.label("cd", { family: BOX_FAMILY }), undefined, 0, 0.5)
    ]);

    expect(current.batches(set).map(batch => batch.batcher.name)).toEqual([SDF_BATCHER]);
  });
});

describe("the shader of the outline", () => {
  // Bug: one backend lacks the outline branch or its varying, and outlined labels draw as plain ones there.
  it("decodes the outline word and draws the pushed-out edge on both backends", () => {
    const current = stageAt();
    const { gpuProgram, glProgram } = current.sdfBatcher(
      current.build([current.label("1")])
    ).shader;

    expect(gpuProgram.vertex?.source).toContain("@interpolate(flat) vSdfOutline");
    expect(gpuProgram.fragment?.source).toContain("} else if (vSdfOutline > 0.0) {");
    expect(glProgram.fragment).toContain("} else if (vSdfOutline > 0.0) {");
    expect(gpuProgram.vertex?.source).toContain("if (aSdfDistance >= 1024.0)");
    expect(gpuProgram.vertex?.source).toContain("vSdfOutline = sdfSteps * 0.001953125");
    expect(gpuProgram.fragment?.source).toContain(
      "mokuOutlineAlpha(outColor, vec4<f32>(vColor.rgb / max(vColor.a, 1e-4), 1.0), vSdfDistance, vSdfOutline)"
    );
    expect(gpuProgram.fragment?.source).toContain("distance * (median - 0.5 + share) + 0.5");
    expect(glProgram.vertex).toContain("if (aSdfDistance >= 1024.0)");
    expect(glProgram.vertex).toContain("vSdfOutline = sdfSteps * 0.001953125");
    expect(glProgram.fragment).toContain(
      "mokuOutlineAlpha(outColor, vec4(vColor.rgb / max(vColor.a, 1e-4), 1.0), vSdfDistance, vSdfOutline)"
    );
    expect(glProgram.fragment).toContain("distance * (median - 0.5 + share) + 0.5");
  });
});
