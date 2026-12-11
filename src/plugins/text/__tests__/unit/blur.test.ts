import { describe, expect, it, vi } from "vitest";
import { SDF_PAINT, type SdfPaint } from "../../../renderer/host/sdf-batcher";
import type { PixiTexture } from "../../../renderer/types";
import { defineTextStyles, readStyle, Text } from "../../components";
import type { TextStyleInput, TextValue } from "../../types";
import { miniFontMsdfXml, miniFontXml } from "../fixtures/mini-font";
import { createMockText, type FakeObject, type MockText } from "./mock-text";

// ---------------------------------------------------------------------------
// The blur of a text shadow (F286): what is refused, what is stored, which copies of a run the display hands a soft
// paint, and the warning of a blur the font cannot hold. The renderer draws the paint; here the fake Pixi objects carry
// it. The fixture font has a range of 6 at a size of 32: a style of size 32 holds a blur of 6 × 32 / (32 × 1.25) = 4.8.
// ---------------------------------------------------------------------------

const BODY = "ui.font-body";
const TITLE = "ui.font-title";

const page = { label: "page" } as unknown as PixiTexture;
const nextPage = { label: "page.next" } as unknown as PixiTexture;

/** A hard shadow, and the style every case builds on. */
const hard = { color: 0x0a_04_28, dx: 1, dy: 2, alpha: 0.6 };
const row = { font: BODY, size: 32, fill: 0x3b_2a_1a };

/** The styles of the cases. */
const styles = {
  soft: { ...row, shadow: { ...hard, blur: 2 } },
  hard: { ...row, shadow: hard },
  framed: {
    ...row,
    gradient: [
      [0, 0xff_00_00],
      [1, 0x00_00_ff]
    ],
    stroke: 0x10_20_30,
    strokeWidth: 2,
    shadow: { ...hard, blur: 2 }
  },
  bold: { ...row, boldStyle: { font: TITLE, shadow: { ...hard, blur: 4 } } },
  "bold.kept": { ...row, shadow: { ...hard, blur: 2 }, boldStyle: { font: TITLE } },
  "bold.hard": { ...row, shadow: { ...hard, blur: 2 }, boldStyle: { font: TITLE, shadow: hard } }
} satisfies Record<string, TextStyleInput>;

/** The `.fnt` of both fonts, each with a distance field. */
const bothFonts: Record<string, string> = { [BODY]: miniFontMsdfXml, [TITLE]: miniFontMsdfXml };

/**
 * A started plugin whose renderer draws.
 *
 * @param map - The styles of its feature.
 * @param fonts - The `.fnt` of each loaded font.
 * @returns The mock plugin.
 */
function drawing(
  map: Record<string, TextStyleInput> = styles,
  fonts: Record<string, string> = bothFonts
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

/** A style of size 32 in the body font, whose limit is a blur of 4.8. */
function beyond(blur: number): TextStyleInput {
  return { ...row, shadow: { ...hard, blur } };
}

/** What the blur warning was written with, in order. */
function warnings(mock: MockText): unknown[] {
  return vi
    .mocked(mock.log.warn)
    .mock.calls.filter(call => call[0] === "text: shadow blur beyond the font")
    .map(call => call[1]);
}

describe("the blur of a shadow", () => {
  // The bug: the field is dropped on the way into the style table, so the shadow stays hard.
  it("is stored as written, in the style and in its boldStyle, and reads back to an equal literal", () => {
    const stored = defineTextStyles({
      title: { ...styles.soft, boldStyle: styles.bold.boldStyle }
    }).map.title;

    expect(stored?.shadow).toStrictEqual({ ...hard, blur: 2 });
    expect(stored?.boldStyle?.shadow).toStrictEqual({ ...hard, blur: 4 });
    expect(readStyle("title", stored ?? {})).toStrictEqual(stored);
  });

  // The bug: every shadow gains a `blur`, so no stored style equals its old literal.
  it("is not stored at 0 or left out", () => {
    const none = defineTextStyles({
      title: {
        ...row,
        shadow: { ...hard, blur: 0 },
        boldStyle: { shadow: { ...hard, blur: 0 } }
      }
    }).map.title;
    const left = defineTextStyles({ title: { ...row, shadow: hard } }).map.title;

    expect(none?.shadow).toStrictEqual(hard);
    expect(none?.boldStyle?.shadow).toStrictEqual(hard);
    expect(left?.shadow).toStrictEqual(hard);
  });

  // The bug: a blur no edge can be drawn with is stored, or dropped without a word; a NaN reaches the vertices.
  it("is refused below 0, not finite or no number, with and without a read-back", () => {
    for (const blur of [
      -1,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      "2px",
      true,
      // eslint-disable-next-line unicorn/no-null -- what a feature's JSON may carry.
      null
    ]) {
      const style = { ...row, shadow: { ...hard, blur } } as unknown as TextStyleInput;
      const bold = {
        ...row,
        boldStyle: { shadow: { ...hard, blur } }
      } as unknown as TextStyleInput;

      for (const refuse of [
        () => defineTextStyles({ title: style }),
        () => readStyle("title", style)
      ]) {
        expect(refuse).toThrow(
          `[game] Text style "title" has shadow.blur ${String(blur)}.\n  Use reference px of 0 or more, such as 2.`
        );
      }

      for (const refuse of [
        () => defineTextStyles({ title: bold }),
        () => readStyle("title", bold)
      ]) {
        expect(refuse).toThrow(
          `[game] Text style "title" has boldStyle.shadow.blur ${String(blur)}.\n  Use reference px of 0 or more, such as 2.`
        );
      }
    }
  });

  // The bug: the check of the blur refuses a style whose shadow was dropped before.
  it("leaves a style-level shadow that is no shadow dropped, as before", () => {
    expect(readStyle("title", { ...row, shadow: { dx: 1, blur: -1 } })?.shadow).toBeUndefined();
  });
});

describe("the copies of a run with a soft shadow", () => {
  // The bug: the glyphs blur with their shadow, or the softness is the Gaussian's radius and the edge too hard.
  it("soften the shadow alone, by the width of the ramp with the Gaussian's slope", () => {
    const [shadow, glyphs] = build(drawing(), "12", "soft").children;

    expect(paintOf(shadow)).toEqual({ soft: 2.5, stops: undefined, outline: 0 });
    expect([shadow?.tint, shadow?.alpha]).toEqual([0x0a_04_28, 0.6]);
    expect((shadow?.x ?? 0) - (glyphs?.x ?? 0)).toBe(1);
    expect(paintOf(glyphs)).toBeUndefined();
  });

  it("leave a hard shadow without a paint", () => {
    expect(build(drawing(), "12", "hard").children.map(child => paintOf(child))).toEqual([
      undefined,
      undefined
    ]);
  });

  // The bug: the shadow takes the stops of the gradient, or the fill takes the softness of the shadow.
  it("keep the gradient of the fill and the softness of the shadow apart, the outline sharp", () => {
    const mock = drawing();
    const { children } = build(mock, "12", "framed");
    const look = mock.state.styles.get("framed");

    // The shadow, the outline layer (the range-6 font holds 0.4 × 6 × 32 / 32 = 2.4 at 32 px), the glyphs.
    expect(children).toHaveLength(3);
    expect(paintOf(children[0])).toEqual({ soft: 2.5, stops: undefined, outline: 0 });
    expect(paintOf(children[1])).toEqual({ soft: 0, stops: undefined, outline: 2 });
    expect(paintOf(children[2])).toEqual({
      soft: 0,
      stops: Float64Array.from([0, 255, 0, 0, 1, 0, 0, 255]),
      outline: 0
    });
    expect(look === undefined ? undefined : mock.state.paints.get(look)).toStrictEqual({
      fill: paintOf(children[2]),
      shadow: paintOf(children[0]),
      outline: paintOf(children[1])
    });
  });

  // The bug: a <b> run draws with the softness of the paragraph, or its own hard shadow blurs.
  it("take the blur of the bold look: boldStyle's shadow, else the style's", () => {
    const mock = drawing();
    const softOf = (style: string): unknown =>
      paintOf(build(mock, "<b>2</b>", style).children[0])?.soft;

    expect([softOf("bold"), softOf("bold.kept"), softOf("bold.hard")]).toEqual([5, 2.5, undefined]);
  });

  // The bug: a paint per run or per retext: garbage for every ticking number with a soft shadow.
  it("share one paint per look, whatever is built or written again", () => {
    const mock = drawing();
    const first = build(mock, "1", "soft");
    const second = build(mock, "<color=#00ff00>2</color>", "soft");
    const paint = paintOf(first.children[0]);

    adapterOf(mock).update(
      first,
      value({ resolved: "1", style: "soft" }),
      value({ resolved: "12", style: "soft" })
    );

    expect(paint).toBeDefined();
    expect(first.children[0]?.text).toBe("12");
    expect(paintOf(first.children[0])).toBe(paint);
    expect(paintOf(second.children[0])).toBe(paint);
  });

  // The bug: a font the renderer draws without a distance field gets a paint it cannot read; the label never softens.
  it("draw hard while the font has no distance field or is not loaded, and soften once it lands", () => {
    const plain = drawing(styles, { [BODY]: miniFontXml });
    const missing = drawing(styles, {});

    expect(paintOf(build(plain, "12", "soft").children[0])).toBeUndefined();

    missing.world.put(1, Text, value({ content: "12", style: "soft" }));
    missing.step();

    const shown = { ...(missing.world.read(1, Text) as TextValue) };
    const object = adapterOf(missing).create(shown, 1) as FakeObject;

    expect(paintOf(object.children[0])).toBeUndefined();

    missing.assets.fonts.set(BODY, { fnt: miniFontMsdfXml, texture: nextPage });
    missing.hooks["assets:bundle-loaded"]({ bundle: "ui", tier: "scene", mb: 1, reason: "enter" });
    missing.step();
    adapterOf(missing).update(object, shown, missing.world.read(1, Text) as TextValue);

    expect(paintOf(object.children[0])?.soft).toBe(2.5);
  });

  // The bug: the swapped style keeps the softness of the old one.
  it("take the blur of a swapped style", () => {
    const mock = drawing();

    mock.world.put(1, Text, value({ content: "12", style: "soft" }));
    mock.step();

    const shown = { ...(mock.world.read(1, Text) as TextValue) };
    const object = adapterOf(mock).create(shown, 1) as FakeObject;

    mock.api.replaceStyles(defineTextStyles({ soft: { ...row, shadow: { ...hard, blur: 4 } } }));
    mock.step();
    adapterOf(mock).update(object, shown, mock.world.read(1, Text) as TextValue);

    expect(paintOf(object.children[0])?.soft).toBe(5);
  });
});

describe("the warning of a blur beyond the font", () => {
  // The bug: a blur drawn narrower than written without a word, or a warning every frame or every bundle.
  it("is written once per style when the font's table arrives, with the blur and the limit", () => {
    const mock = drawing({ title: beyond(5) }, {});

    expect(warnings(mock)).toEqual([]);

    mock.assets.fonts.set(BODY, { fnt: miniFontMsdfXml, texture: page });
    mock.hooks["assets:bundle-loaded"]({ bundle: "ui", tier: "scene", mb: 1, reason: "enter" });
    expect(warnings(mock)).toEqual([{ style: "title", blur: 5, limit: 4.8 }]);

    mock.assets.fonts.set(TITLE, { fnt: miniFontMsdfXml, texture: page });
    mock.hooks["assets:bundle-loaded"]({ bundle: "ep1", tier: "scene", mb: 1, reason: "enter" });
    build(mock, "12", "title");
    expect(warnings(mock)).toHaveLength(1);
  });

  // The bug: the limit itself, or a blur that fits, is reported.
  it("is not written up to the limit, nor for a font without a distance field", () => {
    expect(warnings(drawing({ title: beyond(4.8) }))).toEqual([]);
    expect(warnings(drawing({ title: beyond(50) }, { [BODY]: miniFontXml }))).toEqual([]);
  });

  // The bug: the bold look is checked against the paragraph's font or size, or not at all.
  it("takes the size and the font of the bold look", () => {
    const small: TextStyleInput = {
      ...row,
      size: 64,
      shadow: { ...hard, blur: 5 },
      boldStyle: { font: TITLE, size: 16 }
    };

    // The style holds 9.6, its bold look 2.4.
    expect(warnings(drawing({ small }))).toEqual([{ style: "small", blur: 5, limit: 2.4 }]);
    expect(warnings(drawing({ small }, { [BODY]: miniFontMsdfXml }))).toEqual([]);
    expect(
      warnings(drawing({ small: { ...small, bold: TITLE, boldStyle: { size: 16 } } }))
    ).toEqual([{ style: "small", blur: 5, limit: 2.4 }]);
  });

  it("is written once for a style whose shadow and bold shadow are both beyond", () => {
    const both: TextStyleInput = {
      ...beyond(5),
      boldStyle: { font: TITLE, shadow: { ...hard, blur: 6 } }
    };

    expect(warnings(drawing({ both }))).toEqual([{ style: "both", blur: 5, limit: 4.8 }]);
  });

  // The bug: a blur turned up in a running dev build draws the limit without a word.
  it("is written after replaceStyles", () => {
    const mock = drawing({ title: beyond(2) });

    mock.api.replaceStyles(defineTextStyles({ title: beyond(6) }));

    expect(warnings(mock)).toEqual([{ style: "title", blur: 6, limit: 4.8 }]);
  });
});
