import { describe, expect, it, vi } from "vitest";
import { SDF_PAINT, type SdfPaint } from "../../../renderer/host/sdf-batcher";
import type { PixiTexture } from "../../../renderer/types";
import { defineTextStyles, Text } from "../../components";
import { neededRangeOf, outlineLimitOf } from "../../paint";
import type { AdvanceTable, TextStyleInput, TextValue } from "../../types";
import { miniFontXml } from "../fixtures/mini-font";
import { outlineFontR6, outlineFontR20 } from "../fixtures/outline-fonts";
import { createMockText, type FakeObject, type MockText } from "./mock-text";

// ---------------------------------------------------------------------------
// The outline from the distance field (F-TEXT-OUTLINE): a stroked run draws ONE layer under it, its edge pushed out by
// `strokeWidth`, when its font is installed with a field that holds the width at the look's size; otherwise the 8 (12)
// copies of before, and one warning per font that names the range it needs. The renderer draws the layer; here the
// fake Pixi objects carry its paint. The fixture fonts are exported at 48 px with a range of 20 and of 6: at 13 px the
// first holds 0.4 × 20 × 13 / 48 = 2.17, the second 0.65.
// ---------------------------------------------------------------------------

const R20 = "ui.font-r20";
const R6 = "ui.font-r6";
const FLAT = "ui.font-flat";

const page = { label: "page" } as unknown as PixiTexture;

/** What the outline is tinted, and the fill of the glyphs. */
const STROKE = 0x10_20_30;
const FILL = 0xff_e0_82;

/** What a tinted copy or layer is filled with. */
const WHITE = 0xff_ff_ff;

/** A 13 px outlined row of width 2, in a font of the case. */
function outlined(font: string, over: Partial<TextStyleInput> = {}): TextStyleInput {
  return { font, size: 13, fill: FILL, stroke: STROKE, strokeWidth: 2, ...over };
}

/** The `.fnt` of every font of the cases. */
const allFonts: Record<string, string> = {
  [R20]: outlineFontR20,
  [R6]: outlineFontR6,
  [FLAT]: miniFontXml
};

/**
 * A started plugin whose renderer draws.
 *
 * @param map - The styles of its feature.
 * @param fonts - The `.fnt` of each loaded font.
 * @returns The mock plugin.
 */
function drawing(
  map: Record<string, TextStyleInput>,
  fonts: Record<string, string> = allFonts
): MockText {
  const mock = createMockText({
    features: [{ name: "hud", description: { textStyles: defineTextStyles(map) } }]
  });

  mock.renderer.ready = true;
  for (const [key, fnt] of Object.entries(fonts))
    mock.assets.fonts.set(key, { fnt, texture: page });
  mock.start();

  return mock;
}

/** The registered display adapter. */
function adapterOf(mock: MockText): NonNullable<MockText["renderer"]["provided"][0]>["adapter"] {
  const entry = mock.renderer.provided[0];

  if (entry === undefined) throw new Error("no adapter was registered");

  return entry.adapter;
}

/** One `Text` value with the fields a case is about. */
function value(over: Partial<TextValue> = {}): TextValue {
  return { ...Text.defaults, ...over };
}

/** Builds the container of a value through the registered adapter. */
function build(mock: MockText, resolved: string, style: string): FakeObject {
  return adapterOf(mock).create(value({ resolved, style }), 1) as FakeObject;
}

/** The paint the display gave an object, if any. */
function paintOf(object: FakeObject | undefined): SdfPaint | undefined {
  return object === undefined
    ? undefined
    : (Reflect.get(object, SDF_PAINT) as SdfPaint | undefined);
}

/** The fill a BitmapText was built with. */
function fillOf(object: FakeObject | undefined): unknown {
  return (object?.options.style as { fill?: unknown } | undefined)?.fill;
}

/** What the outline warning was written with, in order. */
function warnings(mock: MockText): unknown[] {
  return vi
    .mocked(mock.log.warn)
    .mock.calls.filter(call => call[0] === "text: outline beyond the font")
    .map(call => call[1]);
}

/** An advance table of a font exported at 48 px, with the range of a case. */
function tableOf(range?: number): AdvanceTable {
  const table: AdvanceTable = { size: 48, lineHeight: 59, base: 46, advances: new Map() };

  return range === undefined ? table : { ...table, range };
}

describe("the outline a font's distance field holds", () => {
  // The bug: the share, the range or the two sizes enter the limit the wrong way round.
  it("is 0.4 × range × size / the size of the .fnt, none for a font without a field", () => {
    expect(outlineLimitOf(tableOf(6), 14)).toBeCloseTo(0.7, 12);
    expect(outlineLimitOf(tableOf(20), 13)).toBeCloseTo(13 / 6, 12);
    expect(outlineLimitOf(tableOf(20), 6)).toBe(1);
    expect(outlineLimitOf(tableOf(), 13)).toBeUndefined();
  });

  // The bug: the range named in the warning is rounded down, so a font exported with it still falls back.
  it("needs the smallest whole range that holds the width", () => {
    expect(neededRangeOf(2, 13, tableOf(6))).toBe(19);

    for (const [width, size] of [
      [2, 13],
      [1.5, 14],
      [1, 6],
      [3, 20]
    ] as const) {
      const needed = neededRangeOf(width, size, tableOf(6));

      expect(outlineLimitOf(tableOf(needed), size)).toBeGreaterThanOrEqual(width);
      expect(outlineLimitOf(tableOf(needed - 1), size)).toBeLessThan(width);
    }
  });
});

describe("the outline of a run", () => {
  // The bug: the field outline starts a hair below or above the limit: a width that fits draws copies, or one that
  // does not draws a layer whose edge the field cuts off.
  it("is the field layer up to the limit, and copies beyond it", () => {
    // The range-20 font holds exactly 1 at 6 px.
    const mock = drawing({
      fits: outlined(R20, { size: 6, strokeWidth: 1 }),
      over: outlined(R20, { size: 6, strokeWidth: 1.001 })
    });

    expect(build(mock, "12", "fits").children).toHaveLength(2);
    expect(build(mock, "12", "over").children).toHaveLength(9);
  });

  // The bug: the outline still draws 8 copies, or the layer lacks its width, its tint, its white fill or its spot.
  it("in a font that holds it is one layer under each run, tinted with the stroke, at the run's spot", () => {
    const mock = drawing({ row: outlined(R20) });
    const [layer, glyphs] = build(mock, "12", "row").children;
    const look = mock.state.styles.get("row");

    expect(paintOf(layer)).toEqual({ soft: 0, stops: undefined, outline: 2 });
    expect([layer?.tint, fillOf(layer), layer?.text]).toEqual([STROKE, WHITE, "12"]);
    expect([layer?.x, layer?.y]).toEqual([glyphs?.x, glyphs?.y]);
    expect([paintOf(glyphs), glyphs?.tint, fillOf(glyphs)]).toEqual([undefined, WHITE, FILL]);
    expect(look === undefined ? undefined : mock.state.paints.get(look)).toStrictEqual({
      outline: paintOf(layer)
    });

    // Two runs, two layers, each under its own run; one paint for the look.
    const runs = build(mock, "1<color=#00ff00>0</color>", "row").children;

    expect(runs).toHaveLength(4);
    expect(paintOf(runs[0])).toBe(paintOf(layer));
    expect(paintOf(runs[2])).toBe(paintOf(layer));
    expect([runs[2]?.x, runs[2]?.text]).toEqual([runs[3]?.x, "0"]);
  });

  // The bug: a font whose field cannot hold the width draws a layer cut off at the edge of its quads, or falls back
  // without a word, or warns again for every style.
  it("in a font too narrow is the copies of before, with one warning per font naming the range it needs", () => {
    const mock = drawing({
      row: outlined(R6),
      "row.wide": outlined(R6, { strokeWidth: 3 })
    });
    const children = build(mock, "12", "row").children;

    expect(children).toHaveLength(9);
    expect(children.slice(0, 8).every(copy => paintOf(copy) === undefined)).toBe(true);
    expect(children.slice(0, 8).map(copy => copy.tint)).toEqual(
      Array.from({ length: 8 }, () => STROKE)
    );
    expect(children[0]?.x).toBeCloseTo((children[8]?.x ?? 0) + 2, 12);
    expect(warnings(mock)).toEqual([
      { font: R6, range: 6, needed: 28, style: "row.wide", strokeWidth: 3, size: 13 }
    ]);

    mock.api.replaceStyles(defineTextStyles({ again: outlined(R6, { strokeWidth: 4 }) }));
    expect(warnings(mock)).toHaveLength(1);
  });

  // The bug: the warning names the paragraph's font or size for a bold look, or skips the look.
  it("of a bold look is checked against the bold look's font and size", () => {
    const mock = drawing({
      row: outlined(R20, { boldStyle: { font: R6, size: 14 } })
    });

    expect(warnings(mock)).toEqual([
      { font: R6, range: 6, needed: 18, style: "row", strokeWidth: 2, size: 14 }
    ]);
    // The paragraph draws a layer, its bold run the copies.
    expect(build(mock, "1<b>2</b>", "row").children).toHaveLength(2 + 9);
  });

  // The bug: an outline widened in a running dev build, or a font replaced by a narrower field, falls back unnamed.
  it("is checked again after replaceStyles and after a font is replaced", () => {
    const swapped = drawing({ row: outlined(R20), small: outlined(R6, { strokeWidth: 0.5 }) });

    expect(warnings(swapped)).toEqual([]);
    swapped.api.replaceStyles(defineTextStyles({ small: outlined(R6) }));
    expect(warnings(swapped)).toEqual([
      { font: R6, range: 6, needed: 19, style: "small", strokeWidth: 2, size: 13 }
    ]);

    const replaced = drawing({ row: outlined(R20) });

    replaced.assets.fonts.set(R20, { fnt: outlineFontR6, texture: page });
    replaced.hooks["assets:replaced"]({ bundle: "ui", keys: [R20] });
    expect(warnings(replaced)).toEqual([
      { font: R20, range: 6, needed: 19, style: "row", strokeWidth: 2, size: 13 }
    ]);
  });

  // The bug: a font without a field gets a layer the renderer cannot draw, or a warning no range can answer.
  it("in a font without a distance field is the copies, with no warning", () => {
    const mock = drawing({ row: outlined(FLAT) });

    expect(build(mock, "12", "row").children).toHaveLength(9);
    expect(warnings(mock)).toEqual([]);
  });

  // The bug: the decision made before the font landed is kept, so the label draws copies for good.
  it("is the copies while the font is not loaded, and the layer once it lands", () => {
    const mock = drawing({ row: outlined(R20) }, {});

    mock.world.put(1, Text, value({ content: "12", style: "row" }));
    mock.step();

    const shown = { ...(mock.world.read(1, Text) as TextValue) };
    const object = adapterOf(mock).create(shown, 1) as FakeObject;
    const generation = mock.state.generation;

    expect(object.children).toHaveLength(9);
    expect(warnings(mock)).toEqual([]);

    mock.assets.fonts.set(R20, { fnt: outlineFontR20, texture: page });
    mock.hooks["assets:bundle-loaded"]({ bundle: "ui", tier: "scene", mb: 1, reason: "enter" });
    mock.step();
    adapterOf(mock).update(object, shown, mock.world.read(1, Text) as TextValue);

    expect(mock.state.generation).toBeGreaterThan(generation);
    expect(object.children).toHaveLength(2);
    expect(paintOf(object.children[0])?.outline).toBe(2);
    expect(warnings(mock)).toEqual([]);
  });

  // The bug: the retext walks 8 copies over a label that has one layer, or leaves the layer at the old spot.
  it("of a ticking label keeps its objects and moves the layer with the run", () => {
    const mock = drawing({ row: outlined(R20) });
    const shown = value({ resolved: "12", style: "row" });
    const object = adapterOf(mock).create(shown, 1) as FakeObject;
    const [layer, glyphs] = object.children;
    const before = layer?.x;

    adapterOf(mock).update(object, shown, value({ resolved: "10", style: "row" }));

    expect(object.children).toHaveLength(2);
    expect(object.children[0]).toBe(layer);
    expect(object.children[1]).toBe(glyphs);
    expect([layer?.text, glyphs?.text]).toEqual(["10", "10"]);
    expect(layer?.x).not.toBe(before);
    expect([layer?.x, layer?.y]).toEqual([glyphs?.x, glyphs?.y]);
  });

  // The bug: the outline layer goes above the synthetic bold, or the bold copies go when the outline is a layer.
  it("with a synthetic bold is the layer, the 8 bold copies, then the glyphs, also after a retext", () => {
    const mock = drawing({ row: outlined(R20) });
    const shown = value({ resolved: "<b>12</b>", style: "row" });
    const object = adapterOf(mock).create(shown, 1) as FakeObject;
    const { children } = object;

    expect(children).toHaveLength(10);
    expect(paintOf(children[0])?.outline).toBe(2);
    expect(children[0]?.tint).toBe(STROKE);
    expect(children.slice(1, 9).map(copy => [paintOf(copy), copy.tint])).toEqual(
      Array.from({ length: 8 }, () => [undefined, FILL])
    );
    expect(children[1]?.x).toBeCloseTo((children[9]?.x ?? 0) + 13 / 20, 12);

    adapterOf(mock).update(object, shown, value({ resolved: "<b>10</b>", style: "row" }));

    expect(object.children.map(child => child.text)).toEqual(
      Array.from({ length: 10 }, () => "10")
    );
    expect(object.children[1]?.x).toBeCloseTo((object.children[9]?.x ?? 0) + 13 / 20, 12);
  });

  // The bug: the layer is drawn above the shadow, or the shadow takes the layer's place.
  it("with a shadow is the shadow, the layer, then the glyphs", () => {
    const shadow = { color: 0x0a_04_28, dx: 1, dy: 2, alpha: 0.6 };
    const mock = drawing({ row: outlined(R20, { shadow }) });
    const children = build(mock, "12", "row").children;

    expect(children).toHaveLength(3);
    expect([children[0]?.tint, paintOf(children[0])]).toEqual([shadow.color, undefined]);
    expect([children[1]?.tint, paintOf(children[1])?.outline]).toEqual([STROKE, 2]);
    expect(paintOf(children[2])).toBeUndefined();
  });

  // The bug: the layer takes the stops of the gradient, or the glyphs take the outline width.
  it("with a gradient keeps the outline and the stops in two paints", () => {
    const mock = drawing({
      row: outlined(R20, {
        gradient: [
          [0, 0xff_00_00],
          [1, 0x00_00_ff]
        ]
      })
    });
    const [layer, glyphs] = build(mock, "12", "row").children;

    expect(paintOf(layer)).toEqual({ soft: 0, stops: undefined, outline: 2 });
    expect(paintOf(glyphs)).toEqual({
      soft: 0,
      stops: Float64Array.from([0, 255, 0, 0, 1, 0, 0, 255]),
      outline: 0
    });
  });
});
