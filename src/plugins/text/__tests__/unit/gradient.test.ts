import { describe, expect, it } from "vitest";
import { SDF_PAINT, type SdfPaint } from "../../../renderer/host/sdf-batcher";
import type { PixiTexture } from "../../../renderer/types";
import { defineTextStyles, readStyle, Text } from "../../components";
import type { TextGradient, TextStyleInput, TextValue } from "../../types";
import { miniFontMsdfXml, miniFontXml } from "../fixtures/mini-font";
import { createMockText, type FakeObject, type MockText } from "./mock-text";

// ---------------------------------------------------------------------------
// The gradient of a text style (F286): what is refused, what is stored, which look it belongs to, and which copies of a
// run the display hands a paint. The renderer draws the paint; here the fake Pixi objects carry it.
// ---------------------------------------------------------------------------

const BODY = "ui.font-body";
const TITLE = "ui.font-title";

/** The gold of a title: three colours, the middle one at 60 %. */
const gold: TextGradient = [
  [0, 0xff_f3_b8],
  [0.6, 0xf7_c6_4a],
  [1, 0xe7_9a_2c]
];

/** The stops a paint of `gold` holds: the place, then red, green and blue of 0 to 255. */
const goldStops = [0, 0xff, 0xf3, 0xb8, 0.6, 0xf7, 0xc6, 0x4a, 1, 0xe7, 0x9a, 0x2c];

/** A gradient of two colours. */
const dusk: TextGradient = [
  [0.25, 0xff_00_00],
  [0.75, 0x00_00_ff]
];

const duskStops = [0.25, 255, 0, 0, 0.75, 0, 0, 255];

const page = { label: "page" } as unknown as PixiTexture;
const nextPage = { label: "page.next" } as unknown as PixiTexture;

/** A style without a gradient, and what a case adds to it. */
const row = { font: BODY, size: 32, fill: 0x3b_2a_1a };

/** The styles of the cases. */
const styles = {
  title: { font: TITLE, size: 48, fill: 0xf7_c6_4a, gradient: gold },
  stroked: {
    font: TITLE,
    size: 48,
    fill: 0xf7_c6_4a,
    gradient: gold,
    stroke: 0x10_20_30,
    strokeWidth: 2,
    shadow: { color: 0x7a_3d_0a, dx: 0, dy: 3 }
  },
  plain: row,
  "bold.own": { ...row, gradient: gold, boldStyle: { font: TITLE, gradient: dusk } },
  "bold.flat": { ...row, gradient: gold, boldStyle: { font: TITLE, fill: 0x00_ff_00 } },
  "bold.kept": { ...row, gradient: gold, boldStyle: { font: TITLE, size: 40 } },
  "bold.only": { ...row, boldStyle: { font: TITLE, gradient: dusk } }
} satisfies Record<string, TextStyleInput>;

/** The `.fnt` of both fonts, each with a distance field. */
const bothFonts: Record<string, string> = { [BODY]: miniFontMsdfXml, [TITLE]: miniFontMsdfXml };

/**
 * A started plugin whose renderer draws, with both fonts loaded unless a case leaves one out.
 *
 * @param fonts - The `.fnt` of each font.
 * @returns The mock plugin.
 */
function drawing(fonts: Record<string, string> = bothFonts): MockText {
  const mock = createMockText({
    features: [{ name: "hud", description: { textStyles: defineTextStyles(styles) } }]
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

/** The stops of the paint of an object, as plain numbers. */
function stopsOf(object: FakeObject | undefined): number[] | undefined {
  const stops = paintOf(object)?.stops;

  return stops === undefined ? undefined : [...stops];
}

/** The colour an object was built with. */
function fillOf(object: FakeObject | undefined): unknown {
  return (object?.options.style as Record<string, unknown> | undefined)?.fill;
}

describe("a gradient of a style", () => {
  // The bug: the fields a feature carries are dropped on the way into the style table, so the title draws flat.
  it("is stored as written, in the style and in its boldStyle, and reads back to an equal literal", () => {
    const stored = defineTextStyles({ "gift.title": styles["bold.own"] }).map["gift.title"];
    const once = readStyle("gift.title", stored ?? {});

    expect(stored?.gradient).toStrictEqual(gold);
    expect(stored?.boldStyle).toStrictEqual({ font: TITLE, gradient: dusk });
    expect(once).toStrictEqual(stored);
  });

  // The bug: every style gains a `gradient: undefined`, so no stored style equals its literal any more.
  it("leaves the field out of a style and a boldStyle that name none", () => {
    const stored = defineTextStyles({ plain: { ...row, boldStyle: { size: 40 } } }).map.plain;

    expect(Object.hasOwn(stored ?? {}, "gradient")).toBe(false);
    expect(stored?.boldStyle).toStrictEqual({ size: 40 });
  });

  // The bug: a gradient no label can be painted with is stored, and the glyphs draw NaN colours.
  it("is refused when it is no two or three stops in ascending order, in a style and in boldStyle", () => {
    const bad: unknown[] = [
      [],
      [[0, 1]],
      [
        [0, 1],
        [0.3, 1],
        [0.6, 1],
        [1, 1]
      ],
      [
        [0, 1],
        [0, 1]
      ],
      [
        [1, 1],
        [0, 1]
      ],
      [
        [-0.1, 1],
        [1, 1]
      ],
      [
        [0, 1],
        [1.1, 1]
      ],
      [
        [Number.NaN, 1],
        [1, 1]
      ],
      [
        [0, Number.NaN],
        [1, 1]
      ],
      [
        [0, "#fff"],
        [1, 1]
      ],
      [[0, 1], [1]],
      [
        [0, 1, 2],
        [1, 1]
      ],
      [0, 1],
      "gold",
      { 0: [0, 1], 1: [1, 1], length: 2 },
      // eslint-disable-next-line unicorn/no-null -- what a feature's JSON may carry.
      null
    ];

    for (const gradient of bad) {
      const style = { ...row, gradient } as unknown as TextStyleInput;
      const bold = { ...row, boldStyle: { gradient } } as unknown as TextStyleInput;

      // A hand-built map of a feature reaches the plugin through readStyle alone.
      expect(() => defineTextStyles({ "gift.title": style })).toThrow(
        '[game] Text style "gift.title" has gradient '
      );
      expect(() => readStyle("gift.title", { ...row, gradient: gradient as object })).toThrow(
        '[game] Text style "gift.title" has gradient '
      );
      expect(() => defineTextStyles({ "gift.title": bold })).toThrow(
        '[game] Text style "gift.title" has boldStyle.gradient '
      );
    }
  });

  it("is refused with the value and the fix", () => {
    const style = { ...row, gradient: [[0, 1]] } as unknown as TextStyleInput;
    const bold = { ...row, boldStyle: { gradient: "gold" } } as unknown as TextStyleInput;
    const fix = "\n  Use two or three [at, color] stops, at from 0 to 1 and ascending.";

    expect(() => defineTextStyles({ "gift.title": style })).toThrow(
      `[game] Text style "gift.title" has gradient [[0,1]].${fix}`
    );
    expect(() => defineTextStyles({ "gift.title": bold })).toThrow(
      `[game] Text style "gift.title" has boldStyle.gradient "gold".${fix}`
    );
  });
});

describe("the gradient of a bold look", () => {
  // The bug: a bold fill is painted over by the gradient of the style, or a bold gradient loses to it.
  it("is boldStyle's own, none under a fill of boldStyle, else the style's", () => {
    const mock = drawing();
    const lookOf = (name: string) => {
      const style = mock.state.styles.get(name);

      return style === undefined ? undefined : mock.state.looks.get(style);
    };

    expect(lookOf("bold.own")?.gradient).toStrictEqual(dusk);
    expect(Object.hasOwn(lookOf("bold.flat") ?? {}, "gradient")).toBe(false);
    expect(lookOf("bold.kept")?.gradient).toStrictEqual(gold);
    expect(lookOf("bold.only")?.gradient).toStrictEqual(dusk);
  });

  it("paints the <b> run with its own stops and the words beside it with the style's", () => {
    const object = build(drawing(), "1<b>2</b>", "bold.own");

    expect(object.children.map(child => stopsOf(child))).toEqual([goldStops, duskStops]);
  });

  it("draws the <b> run flat in the fill of boldStyle", () => {
    const object = build(drawing(), "1<b>2</b>", "bold.flat");

    expect(object.children.map(child => [stopsOf(child), fillOf(child)])).toEqual([
      [goldStops, 0x3b_2a_1a],
      [undefined, 0x00_ff_00]
    ]);
  });
});

describe("the copies of a run in a gradient style", () => {
  // The bug: where nothing paints the glyphs (a Pixi without the SDF pieces) the title draws white.
  it("build the painted glyphs in the fill", () => {
    const [glyphs] = build(drawing(), "12", "title").children;

    expect(stopsOf(glyphs)).toEqual(goldStops);
    expect(fillOf(glyphs)).toBe(0xf7_c6_4a);
  });

  // The bug: the outline or the shadow takes the gradient and loses its colour.
  it("leave the shadow and the outline in their own colours", () => {
    const { children } = build(drawing(), "12", "stroked");

    // The shadow, the outline layer (the range-6 font holds 0.4 × 6 × 48 / 32 = 3.6 at 48 px), the glyphs: only the
    // glyphs carry the stops.
    expect(children.map(child => stopsOf(child))).toEqual([undefined, undefined, goldStops]);
    expect(paintOf(children[1])?.outline).toBe(2);
    expect(children.map(child => child.tint)).toEqual([0x7a_3d_0a, 0x10_20_30, 0xff_ff_ff]);
  });

  // The bug: the copies that thicken a <b> run draw flat around a painted middle.
  it("paint the synthetic bold copies too, untinted", () => {
    const { children } = build(drawing(), "<b>12</b>", "title");

    expect(children).toHaveLength(9);
    expect(children.every(child => paintOf(child) === paintOf(children[8]))).toBe(true);
    expect(stopsOf(children[0])).toEqual(goldStops);
    expect(children.map(child => [child.tint, fillOf(child)])).toEqual(
      Array.from({ length: 9 }, () => [0xff_ff_ff, 0xf7_c6_4a])
    );
  });

  // The bug: a <color> run is multiplied by the gradient, or keeps it.
  it("draw a <color> run flat, its synthetic bold copies included", () => {
    const { children } = build(drawing(), "1<color=#00ff00><b>2</b></color>", "title");

    expect(stopsOf(children[0])).toEqual(goldStops);
    expect(children.slice(1).every(child => paintOf(child) === undefined)).toBe(true);
    expect(children.slice(1, 9).every(child => child.tint === 0x00_ff_00)).toBe(true);
    expect(fillOf(children[9])).toBe(0x00_ff_00);
  });

  // The bug: a span draws in the gradient of the paragraph, or loses its own.
  it("take the gradient of the style a span borrows, and none from one without", () => {
    const mock = drawing();
    const inPlain = build(mock, "1<span style=title>2</span>", "plain");
    const inTitle = build(mock, "1<span style=plain>2</span>", "title");

    expect(inPlain.children.map(child => stopsOf(child))).toEqual([undefined, goldStops]);
    expect(inTitle.children.map(child => [stopsOf(child), fillOf(child)])).toEqual([
      [goldStops, 0xf7_c6_4a],
      [undefined, 0x3b_2a_1a]
    ]);
  });

  it("never paint an icon", () => {
    const { children } = build(drawing(), "<icon=hud.coin>1", "title");

    expect(children.map(child => [child.kind, paintOf(child) !== undefined])).toEqual([
      ["Sprite", false],
      ["BitmapText", true]
    ]);
  });

  // The bug: a paint per run or per retext: garbage for every ticking number of a gradient style.
  it("share one paint per look, whatever is built or written again", () => {
    const mock = drawing();
    const first = build(mock, "1", "title");
    const second = build(mock, "2", "title");
    const paint = paintOf(first.children[0]);

    adapterOf(mock).update(
      first,
      value({ resolved: "1", style: "title" }),
      value({ resolved: "12", style: "title" })
    );

    expect(paint).toBeDefined();
    expect(paintOf(second.children[0])).toBe(paint);
    expect(first.children[0]?.text).toBe("12");
    expect(paintOf(first.children[0])).toBe(paint);
    expect(mock.state.paints.size).toBe(1);
  });
});

describe("the font of a gradient run", () => {
  // The bug: the copy is white for a paint the renderer never draws, so the title is white.
  it("draws flat in the fill while it has no distance field or is not loaded", () => {
    const plain = drawing({ [BODY]: miniFontMsdfXml, [TITLE]: miniFontXml });
    const missing = drawing({ [BODY]: miniFontMsdfXml });

    for (const mock of [plain, missing]) {
      const { children } = build(mock, "<b>12</b>", "title");

      expect(children.every(child => paintOf(child) === undefined)).toBe(true);
      expect(fillOf(children[8])).toBe(0xf7_c6_4a);
      expect(children[0]?.tint).toBe(0xf7_c6_4a);
    }
  });

  // The bug: a label built before its font stays flat for good.
  it("paints the label once it lands", () => {
    const mock = drawing({ [BODY]: miniFontMsdfXml });

    mock.world.put(1, Text, value({ content: "12", style: "title" }));
    mock.step();

    const shown = { ...(mock.world.read(1, Text) as TextValue) };
    const object = adapterOf(mock).create(shown, 1) as FakeObject;

    expect(stopsOf(object.children[0])).toBeUndefined();

    mock.assets.fonts.set(TITLE, { fnt: miniFontMsdfXml, texture: page });
    mock.hooks["assets:bundle-loaded"]({ bundle: "ui", tier: "scene", mb: 1, reason: "enter" });
    mock.step();
    adapterOf(mock).update(object, shown, mock.world.read(1, Text) as TextValue);

    expect(stopsOf(object.children[0])).toEqual(goldStops);
  });

  // The bug: a font swapped for one without a distance field keeps the white copy.
  it("draws flat after a hot swap to a font without a distance field", () => {
    const mock = drawing();

    mock.world.put(1, Text, value({ content: "12", style: "title" }));
    mock.step();

    const shown = { ...(mock.world.read(1, Text) as TextValue) };
    const object = adapterOf(mock).create(shown, 1) as FakeObject;

    mock.assets.fonts.set(TITLE, { fnt: miniFontXml, texture: nextPage });
    mock.hooks["assets:replaced"]({ bundle: "ui", keys: [TITLE] });
    mock.step();
    adapterOf(mock).update(object, shown, mock.world.read(1, Text) as TextValue);

    expect(stopsOf(object.children[0])).toBeUndefined();
    expect(fillOf(object.children[0])).toBe(0xf7_c6_4a);
    expect(mock.state.paints.size).toBe(0);
  });
});

describe("replaceStyles and a gradient", () => {
  // The bug: the swapped style draws in the paint of the old one, or the paints of dead looks pile up.
  it("repaints the label in the new stops and lets the old paint go", () => {
    const mock = drawing();

    mock.world.put(1, Text, value({ content: "12", style: "title" }));
    mock.step();

    const shown = { ...(mock.world.read(1, Text) as TextValue) };
    const object = adapterOf(mock).create(shown, 1) as FakeObject;

    mock.api.replaceStyles(
      defineTextStyles({ title: { font: TITLE, size: 48, fill: 0, gradient: dusk } })
    );

    expect(mock.state.paints.size).toBe(0);

    mock.step();
    adapterOf(mock).update(object, shown, mock.world.read(1, Text) as TextValue);

    expect(stopsOf(object.children[0])).toEqual(duskStops);
    expect(mock.state.paints.size).toBe(1);
  });

  it("leaves no paint after the plugin stopped", () => {
    const mock = drawing();

    build(mock, "12", "title");
    expect(mock.state.paints.size).toBe(1);

    mock.stop();

    expect(mock.state.paints.size).toBe(0);
  });
});
