import * as pixi from "pixi.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SDF_BATCHER } from "../../host/sdf-batcher";
import {
  BOX_FAMILY,
  PLAIN_FAMILY,
  paintText,
  type SdfBatchStage,
  type StageText,
  sdfBatchStage
} from "../sdf-text-stage";

// ---------------------------------------------------------------------------
// Unit test against the real pixi.js module, no GPU: the gradient of distance-field text (F286). The boxed font of the
// stage has an em box of 4 to 36 font px, so a stop at 0 is 4 px below the line top, at 0.5 is 20 and at 1 is 36.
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
const GREEN = 0x00_ff_00;

/** One packed vertex: where it is, what it samples, its colour as `[r, g, b, a]`. */
type Vertex = { x: number; y: number; u: number; v: number; color: number[] };

/** One packed quad, in the order Pixi's graphics packs its corners. */
type Quad = { topLeft: Vertex; topRight: Vertex; bottomLeft: Vertex; bottomRight: Vertex };

/**
 * The quads of a text as the SDF batcher packed them, top to bottom.
 *
 * @param current - The stage.
 * @param set - The build.
 * @param text - The text.
 * @returns The quads.
 */
function quadsOf(
  current: SdfBatchStage,
  set: InstanceType<typeof pixi.InstructionSet>,
  text: StageText
): Quad[] {
  const { float32View, uint32View } = current.sdfBatcher(set).attributeBuffer;
  const vertex = (at: number): Vertex => {
    const word = uint32View[at + 4] ?? 0;

    return {
      x: float32View[at] ?? Number.NaN,
      y: float32View[at + 1] ?? Number.NaN,
      u: float32View[at + 2] ?? Number.NaN,
      v: float32View[at + 3] ?? Number.NaN,
      color: [word & 255, (word >>> 8) & 255, (word >>> 16) & 255, word >>> 24]
    };
  };

  return current
    .elements(text)
    .map(({ _attributeStart: at }) => ({
      topLeft: vertex(at),
      topRight: vertex(at + 7),
      bottomLeft: vertex(at + 14),
      bottomRight: vertex(at + 21)
    }))
    .toSorted((one, other) => one.topLeft.y - other.topLeft.y);
}

/**
 * The place of a stop that sits a number of font px below the line top of the boxed font.
 *
 * @param y - Font px below the line top.
 * @returns The place in the em box.
 */
function at(y: number): number {
  return (y - 4) / 32;
}

/**
 * Builds one painted label of the boxed font and answers its quads.
 *
 * @param current - The stage.
 * @param glyphs - Its glyphs.
 * @param stops - Its gradient, `[at, colour]` a stop.
 * @param size - Its font size.
 * @returns Its quads, top to bottom.
 */
function painted(
  current: SdfBatchStage,
  glyphs: string,
  stops: ReadonlyArray<readonly [number, number]>,
  size = 32
): Quad[] {
  const text = paintText(current.label(glyphs, { family: BOX_FAMILY, size }), stops);

  return quadsOf(current, current.build([text]), text);
}

describe("the colours of a gradient", () => {
  // Bug: the colours follow the glyph's own box, or the line, instead of the em box every glyph of the line shares.
  it("colours a glyph by where its corners sit in the em box of the line", () => {
    // The glyph spans 8 to 20 font px: an eighth and a half of the em box.
    const [quad] = painted(stageAt(), "d", [
      [0, RED],
      [1, BLUE]
    ]);

    expect(quad?.topLeft.color).toEqual([223, 0, 32, 255]);
    expect(quad?.topRight.color).toEqual([223, 0, 32, 255]);
    expect(quad?.bottomLeft.color).toEqual([128, 0, 128, 255]);
    expect(quad?.bottomRight.color).toEqual([128, 0, 128, 255]);
  });

  // Bug: the box is measured at the font's size, so a label of another size runs through the gradient at a wrong pace.
  it("scales the em box with the size of the text", () => {
    const [quad] = painted(
      stageAt(),
      "d",
      [
        [0, RED],
        [1, BLUE]
      ],
      64
    );

    expect([quad?.topLeft.y, quad?.bottomLeft.y]).toEqual([16, 40]);
    expect(quad?.topLeft.color).toEqual([223, 0, 32, 255]);
    expect(quad?.bottomLeft.color).toEqual([128, 0, 128, 255]);
  });

  // Bug: a font size that changes under a live label keeps the old box.
  it("measures the box again when the size of a live text changes", () => {
    const current = stageAt();
    const text = paintText(current.label("d", { family: BOX_FAMILY }), [
      [0, RED],
      [1, BLUE]
    ]);

    current.build([text]);
    text.didViewUpdate = false;
    text.style.fontSize = 64;

    const [quad] = quadsOf(current, current.build([text]), text);

    expect(quad?.bottomLeft.y).toBe(40);
    expect(quad?.bottomLeft.color).toEqual([128, 0, 128, 255]);
  });

  // Bug: a colour runs on past its end stop: a descender darker than the last colour, a padding brighter than the first.
  it("holds the first colour above the first stop and the last below the last", () => {
    const quads = painted(stageAt(), "a", [
      [0.25, RED],
      [0.75, BLUE]
    ]);

    expect(quads.map(quad => [quad.topLeft.color, quad.bottomLeft.color])).toEqual([
      [
        [255, 0, 0, 255],
        [255, 0, 0, 255]
      ],
      [
        [255, 0, 0, 255],
        [0, 0, 255, 255]
      ],
      [
        [0, 0, 255, 255],
        [0, 0, 255, 255]
      ]
    ]);
  });

  // Bug: the middle colour is lost, the corners alone carry the ends.
  it("takes the middle colour of three at its stop", () => {
    const quads = painted(stageAt(), "a", [
      [0, RED],
      [0.5, GREEN],
      [1, BLUE]
    ]);

    expect(quads.map(quad => quad.bottomLeft.color.slice(0, 3))).toEqual([
      [255, 0, 0],
      [0, 255, 0],
      [0, 0, 255],
      [0, 0, 255]
    ]);
  });

  // Bug: a tint of a parent, a disabled button or a fade is lost, or the alpha is multiplied into the colour.
  it("multiplies the tint of the group channel by channel and leaves the alpha as it is", () => {
    const current = stageAt();
    const text = paintText(current.label("a", { family: BOX_FAMILY }), [
      [0, 0xff_80_40],
      [1, 0xff_80_40]
    ]);

    // Pixi's group colour is blue, green, red: red 255, green 128, blue 64.
    text.groupColor = 0x40_80_ff;
    text.groupAlpha = 0.5;

    const [quad] = quadsOf(current, current.build([text]), text);

    expect(quad?.topLeft.color).toEqual([255, 64, 16, 127]);
  });

  // Bug: the fill a painted label falls back to tints its gradient, so a gold title turns brown.
  it("leaves the fill of the label out of the gradient", () => {
    const current = stageAt();
    const text = paintText(current.label("a", { family: BOX_FAMILY }), [
      [0, 0xff_80_40],
      [1, 0xff_80_40]
    ]);

    text.style.fill = 0x80_40_20;

    const [quad] = quadsOf(current, current.build([text]), text);

    expect(quad?.topLeft.color).toEqual([255, 128, 64, 255]);
  });

  // Bug: a changed resolution packs the edge again and drops the gradient.
  it("keeps the gradient when the resolution changes", () => {
    const current = stageAt(1);
    const text = paintText(current.label("d", { family: BOX_FAMILY }), [
      [0, RED],
      [1, BLUE]
    ]);
    const set = current.build([text]);

    current.draw(set);
    current.renderer.resolution = 2;
    current.draw(set);

    expect(quadsOf(current, set, text)[0]?.bottomLeft.color).toEqual([128, 0, 128, 255]);
  });

  // Bug: a moved or faded label is packed without its gradient.
  it("keeps the gradient when Pixi updates a live label", () => {
    const current = stageAt();
    const text = paintText(current.label("d", { family: BOX_FAMILY }), [
      [0, RED],
      [1, BLUE]
    ]);
    const set = current.build([text]);

    text.groupTransform.set(1, 0, 0, 1, 0, 100);
    current.textPipe.updateRenderable(text);

    const [quad] = quadsOf(current, set, text);

    expect(quad?.topLeft.y).toBe(108);
    expect(quad?.topLeft.color).toEqual([223, 0, 32, 255]);
  });

  // Bug: Pixi pools its elements; one that drew a gradient comes back for a plain label and paints it.
  it("packs a pooled element given to a plain label in the plain colour", () => {
    const current = stageAt();
    const text = paintText(current.label("d", { family: BOX_FAMILY }), [
      [0, RED],
      [1, BLUE]
    ]);
    const plain = current.label("d", { family: BOX_FAMILY, fill: 0x33_66_99 });

    current.build([text]);

    const pooled = new Set(current.elements(text));

    text.unload();

    const set = current.build([plain]);

    expect(current.elements(plain).some(element => pooled.has(element))).toBe(true);
    expect(quadsOf(current, set, plain)[0]?.topLeft.color).toEqual([0x33, 0x66, 0x99, 255]);
  });
});

describe("the cut of a glyph at the stops", () => {
  // Bug: a glyph across a stop stays one quad, and the middle colour runs through its whole height.
  it("cuts a glyph at every stop that passes through it, the ends of the em box included", () => {
    const quads = painted(stageAt(), "a", [
      [0, RED],
      [0.5, GREEN],
      [1, BLUE]
    ]);

    expect(quads.map(quad => [quad.topLeft.y, quad.bottomLeft.y])).toEqual([
      [0, 4],
      [4, 20],
      [20, 36],
      [36, 40]
    ]);
  });

  // Bug: the pieces overlap, leave a gap, or sample the page a hair apart, so a line shows through the letter.
  it("leaves no seam: two pieces share the corners, the samples and the colour of their edge", () => {
    const quads = painted(stageAt(), "a", [
      [0, RED],
      [0.3, GREEN],
      [1, BLUE]
    ]);

    expect(quads).toHaveLength(4);

    for (let at = 1; at < quads.length; at += 1) {
      expect(quads[at]?.topLeft).toEqual(quads[at - 1]?.bottomLeft);
      expect(quads[at]?.topRight).toEqual(quads[at - 1]?.bottomRight);
    }

    // The outer edges are the glyph's own: the whole of its 16 x 40 px on the 256 px page.
    expect(quads[0]?.topLeft).toMatchObject({ y: 0, u: 0, v: 0 });
    expect(quads[3]?.bottomRight).toMatchObject({ y: 40, u: 16 / 256, v: 40 / 256 });
  });

  // Bug: a glyph the stops pass by is cut too, two quads where one does.
  it("leaves a glyph no stop passes through whole", () => {
    expect(
      painted(stageAt(), "d", [
        [0, RED],
        [1, BLUE]
      ])
    ).toHaveLength(1);
  });

  // Bug: a hairline piece at the edge of a quad: a quad a letter for nothing.
  it("makes no cut nearer than half an atlas px to the edge of the quad", () => {
    const current = stageAt();
    // The glyph spans 20 to 32 font px.
    const pieces = (y: number): number =>
      painted(current, "c", [
        [at(y), RED],
        [1, BLUE]
      ]).length;

    expect([pieces(20), pieces(20.25), pieces(20.5), pieces(31.5), pieces(31.75)]).toEqual([
      1, 1, 2, 2, 1
    ]);
  });

  // Bug: a piece record per label and per size: every title of a screen makes its textures again.
  it("cuts the same glyph at the same place into the same textures, at any size and text", () => {
    const current = stageAt();
    const stops = [
      [0, RED],
      [0.6, GREEN],
      [1, BLUE]
    ] as const;
    const first = paintText(current.label("a", { family: BOX_FAMILY, size: 32 }), stops);
    const second = paintText(current.label("ga", { family: BOX_FAMILY, size: 41.7 }), stops);

    current.build([first, second]);

    const texturesOf = (text: StageText) => new Set(current.elements(text).map(e => e.texture));
    const shared = texturesOf(second);

    expect(texturesOf(first).size).toBe(4);
    expect([...texturesOf(first)].every(texture => shared.has(texture))).toBe(true);
  });

  // Bug: a glyph cut at another place gets the piece of the first gradient, and the letter is stretched.
  it("keeps the pieces of two gradients that cut the same glyph apart", () => {
    const current = stageAt();
    const samples = (stop: number): number[] =>
      painted(current, "a", [
        [stop, RED],
        [1, BLUE]
      ]).map(quad => quad.bottomLeft.v * 256);

    expect(samples(0.5)).toEqual([20, 36, 40]);
    expect(samples(0.25)).toEqual([12, 36, 40]);
  });

  // Bug: a retext lays the glyphs out again and forgets the cut, or cuts what was cut.
  it("cuts the new glyphs of a label whose text changed", () => {
    const current = stageAt();
    const text = paintText(current.label("a", { family: BOX_FAMILY }), [
      [0, RED],
      [0.5, GREEN],
      [1, BLUE]
    ]);

    current.build([text]);
    text.didViewUpdate = false;
    text.text = "ad";

    const quads = quadsOf(current, current.build([text]), text);

    // Four pieces of the tall glyph and the one of the short one, which ends on the middle stop.
    expect(quads).toHaveLength(5);
  });

  // Bug: Pixi's collector frees the label's graphics; the next draw builds it again without its gradient.
  it("paints and cuts a label again after Pixi collected its graphics", () => {
    const current = stageAt();
    const text = paintText(current.label("a", { family: BOX_FAMILY }), [
      [0, RED],
      [1, BLUE]
    ]);

    current.build([text]);
    text.unload();

    const quads = quadsOf(current, current.build([text]), text);

    expect(quads.map(quad => quad.bottomLeft.color.slice(0, 3))).toEqual([
      [255, 0, 0],
      [0, 0, 255],
      [0, 0, 255]
    ]);
  });

  // Bug (F195): the cut lays the label out a second time in its first build.
  it("lays a painted label out once in its first build", () => {
    const current = stageAt();
    const counted = vi.spyOn(
      current.textPipe as unknown as { _updateContext: () => void },
      "_updateContext"
    );

    current.build([
      paintText(current.label("a", { family: BOX_FAMILY }), [
        [0, RED],
        [1, BLUE]
      ])
    ]);

    expect(counted).toHaveBeenCalledTimes(1);
  });

  // Bug: a plain bitmap font has no gradient in its batch; its glyphs are cut for nothing.
  it("leaves the glyphs of a font without a distance field whole", () => {
    const current = stageAt();
    const text = paintText(current.label("12", { family: PLAIN_FAMILY }), [
      [0, RED],
      [0.5, GREEN],
      [1, BLUE]
    ]);

    current.build([text]);

    expect(current.elements(text)).toHaveLength(2);
  });
});

describe("the batch of a gradient", () => {
  // Bug: a painted label breaks the batch: a draw more for every title.
  it("draws plain and painted labels of one page in one draw", () => {
    const current = stageAt();
    const stops = [
      [0, RED],
      [1, BLUE]
    ] as const;
    const set = current.build([
      current.label("abg", { family: BOX_FAMILY }),
      paintText(current.label("abg", { family: BOX_FAMILY }), stops),
      current.label("cd", { family: BOX_FAMILY })
    ]);

    expect(current.batches(set).map(batch => batch.batcher.name)).toEqual([SDF_BATCHER]);
  });

  // Pin: the cut writes Pixi's texture instructions; a Pixi that moves their fields fails here.
  it("relies on the texture instruction Pixi 8.22 lays a glyph out as", () => {
    const context = new pixi.GraphicsContext().texture(pixi.Texture.WHITE, 0xff_ff_ff, 1, 2, 3, 4);
    const [instruction] = context.instructions;

    expect(instruction?.action).toBe("texture");
    expect(instruction?.data).toMatchObject({ dx: 1, dy: 2, dw: 3, dh: 4, alpha: 1 });
    expect(typeof Reflect.get(pixi.BitmapTextPipe.prototype, "_updateContext")).toBe("function");
  });
});
