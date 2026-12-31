import { describe, expect, it, vi } from "vitest";
import type { PixiContainer, PixiTexture } from "../../../renderer/types";
import { defineTextStyles, Text } from "../../components";
import { parseAdvances } from "../../measure";
import { dropLayouts } from "../../resolve";
import type { TextStyle, TextStyles, TextValue } from "../../types";
import { miniFontJson, miniFontMsdfXml } from "../fixtures/mini-font";
import { createMockText, type FakeObject, type MockText } from "./mock-text";

// ---------------------------------------------------------------------------
// The display adapter, over a fake Pixi module: one BitmapText per text run,
// one Sprite per icon, and nothing at all while the renderer is inert.
// ---------------------------------------------------------------------------

/** A texture the fake `assets` answers an icon key with. */
const coinTexture = { label: "hud.coin" } as unknown as PixiTexture;

/** The styles a feature brings, so bold and italic have both paths. */
const styles: TextStyles = {
  kind: "textStyles",
  map: {
    "hud.rich": {
      font: "ui.font-body",
      bold: "ui.font-bold",
      italic: "ui.font-italic",
      size: 40,
      fill: 0xff_e0_82,
      stroke: 0x00_00_00,
      strokeWidth: 0,
      letterSpacing: 0,
      align: "left",
      wrap: "none",
      digits: false,
      shadow: undefined,
      lineHeight: undefined
    }
  }
};

/** The top left anchor, so a case reads the raw offsets. */
const zero = { x: 0, y: 0 };

/** A centred style with the defaults of `body`, registered by a case that needs it. */
const centred: TextStyle = {
  font: "ui.font-body",
  bold: undefined,
  italic: undefined,
  size: 32,
  fill: 0xff_ff_ff,
  stroke: 0x00_00_00,
  strokeWidth: 0,
  letterSpacing: 0,
  align: "center",
  wrap: "none",
  digits: false,
  shadow: undefined,
  lineHeight: undefined
};

/** A started plugin whose renderer draws. */
function drawing(): MockText {
  const mock = createMockText({
    features: [{ name: "hud", description: { textStyles: styles } }]
  });

  mock.renderer.ready = true;
  mock.assets.textures.set("hud.coin", coinTexture);
  mock.start();

  return mock;
}

/** One `Text` value with the fields a case is about. */
function value(over: Partial<TextValue> = {}): TextValue {
  return { ...Text.defaults, ...over };
}

/** Builds the display object of a value through the registered adapter. */
function build(mock: MockText, text: TextValue): FakeObject {
  const entry = mock.renderer.provided[0];

  if (entry === undefined) throw new Error("no adapter was registered");

  return entry.adapter.create(text, 1) as FakeObject;
}

/** The text a BitmapText shows. */
function textOf(object: FakeObject | undefined): unknown {
  return object?.text;
}

/** The Pixi style a BitmapText was built with. */
function styleOfObject(object: FakeObject | undefined): Record<string, unknown> {
  return object?.options.style as Record<string, unknown>;
}

/** A point rounded to four decimals, so offsets compare with `toEqual`. */
function rounded(x: number, y: number): { x: number; y: number } {
  // `+ 0` folds -0 into 0, which `toEqual` tells apart.
  return { x: Math.round(x * 10_000) / 10_000 + 0, y: Math.round(y * 10_000) / 10_000 + 0 };
}

/** The offsets of copies from the run they surround. */
function offsetsOf(
  copies: readonly FakeObject[],
  run: FakeObject | undefined
): Array<{ x: number; y: number }> {
  return copies.map(copy => rounded(copy.x - (run?.x ?? 0), copy.y - (run?.y ?? 0)));
}

/** Where `count` copies sit on a circle of `radius`, starting to the right, clockwise on screen. */
function ring(count: number, radius: number): Array<{ x: number; y: number }> {
  return Array.from({ length: count }, (_, index) => {
    const angle = (index / count) * Math.PI * 2;

    return rounded(Math.cos(angle) * radius, Math.sin(angle) * radius);
  });
}

describe("the display adapter", () => {
  it("is registered for the Text component", () => {
    const mock = drawing();

    expect(mock.renderer.provided.map(entry => entry.component)).toEqual(["Text"]);
  });

  it("builds a container with one BitmapText per run", () => {
    const mock = drawing();
    const object = build(mock, value({ resolved: "a<b>b</b>", style: "hud.rich" }));

    expect(object.kind).toBe("Container");
    expect(object.children.map(child => child.kind)).toEqual(["BitmapText", "BitmapText"]);
  });

  it("draws a bold run with the bold font the style names", () => {
    const mock = drawing();
    const object = build(mock, value({ resolved: "<b>b</b>", style: "hud.rich" }));
    const style = object.children[0]?.options.style as Record<string, unknown>;

    expect(style.fontFamily).toBe("ui.font-bold");
    expect(style.stroke).toBeUndefined();
  });

  it("thickens a bold run with copies in the fill colour when the style names no bold font", () => {
    const mock = drawing();
    const object = build(mock, value({ resolved: "<b>b</b>" }));
    const styles = object.children.map(child => styleOfObject(child));

    expect(object.children).toHaveLength(9);
    expect(styles.map(style => style.fontFamily)).toEqual(
      Array.from({ length: 9 }, () => "ui.font-body")
    );
    expect(styles.map(style => style.fill)).toEqual(Array.from({ length: 9 }, () => 0xff_ff_ff));
    expect(styles.map(style => style.stroke)).toEqual(Array.from({ length: 9 }, () => undefined));
    expect(offsetsOf(object.children.slice(0, 8), object.children[8])).toEqual(ring(8, 1.6));
  });

  it("skews an italic run when the style names no italic font", () => {
    const mock = drawing();
    const object = build(mock, value({ resolved: "<i>i</i>" }));

    expect(object.children[0]?.skew.x).toBe(-0.2);
  });

  it("takes the colour of a coloured run over the fill of the style", () => {
    const mock = drawing();
    const object = build(mock, value({ resolved: "<color=#ff0000>x</color>" }));
    const style = object.children[0]?.options.style as Record<string, unknown>;

    expect(style.fill).toBe(0xff_00_00);
  });

  it("draws an icon run as a sprite of the asset, square at the line height", () => {
    const mock = drawing();
    const object = build(mock, value({ resolved: "<icon=hud.coin>" }));
    const sprite = object.children[0];

    expect(sprite?.kind).toBe("Sprite");
    expect(sprite?.texture).toBe(coinTexture);
    expect(sprite?.width).toBeCloseTo(38.4, 5);
    expect(sprite?.height).toBeCloseTo(38.4, 5);
  });

  it("anchors the block by the anchor of the component", () => {
    const mock = drawing();
    const topLeft = build(mock, value({ resolved: "12", anchor: { x: 0, y: 0 } }));
    const centred = build(mock, value({ resolved: "12", anchor: { x: 0.5, y: 0.5 } }));

    expect(topLeft.children[0]?.x).toBe(0);
    expect(centred.children[0]?.x).toBeCloseTo(-19.2, 5);
    expect(centred.children[0]?.y).toBeCloseTo(-19.2, 5);
  });

  it("places the short line of a centred style inside the widest one", () => {
    const mock = drawing();

    mock.state.styles.set("centred", centred);

    const object = build(mock, value({ resolved: "1\n12", style: "centred", anchor: zero }));

    expect(object.children[0]?.x).toBeCloseTo(9.6, 5);
    expect(object.children[1]?.x).toBe(0);
  });

  it("pushes the short line of a right aligned style to the end", () => {
    const mock = drawing();

    mock.state.styles.set("right", { ...centred, align: "right" });

    const object = build(mock, value({ resolved: "1\n12", style: "right", anchor: zero }));

    expect(object.children[0]?.x).toBeCloseTo(19.2, 5);
  });

  it("rebuilds on a changed resolved string whose runs changed", () => {
    const mock = drawing();
    const entry = mock.renderer.provided[0];
    const object = build(mock, value({ resolved: "12" }));
    const before = object.children[0];

    entry?.adapter.update(object, value({ resolved: "12" }), value({ resolved: "1<b>2</b>" }));

    expect(before?.destroyed).toBe(true);
    expect(object.children).toHaveLength(10);
    expect(object.children[0]).not.toBe(before);
  });

  it("rebuilds when a line is added, or the anchor or the style changed", () => {
    const mock = drawing();
    const entry = mock.renderer.provided[0];
    const cases: Array<[TextValue, TextValue]> = [
      [value({ resolved: "12" }), value({ resolved: "1\n2" })],
      [value({ resolved: "12" }), value({ resolved: "13", anchor: zero })],
      [value({ resolved: "12" }), value({ resolved: "13", style: "hud.rich" })],
      [value({ resolved: "<b>1</b>" }), value({ resolved: "2" })],
      [value({ resolved: "<i>1</i>" }), value({ resolved: "2" })],
      [value({ resolved: "<color=#ff0000>1</color>" }), value({ resolved: "2" })],
      [value({ resolved: "<icon=hud.coin>" }), value({ resolved: "<icon=hud.gem>" })],
      [value({ resolved: "<icon=hud.coin>" }), value({ resolved: "2" })]
    ];

    for (const [previous, next] of cases) {
      const object = build(mock, previous);
      const before = object.children[0];

      entry?.adapter.update(object, previous, next);

      expect(before?.destroyed).toBe(true);
    }
  });

  it("keeps the child objects on a counter tick and writes the new text in place", () => {
    const mock = drawing();
    const entry = mock.renderer.provided[0];
    const object = build(mock, value({ resolved: "<icon=hud.coin>12<b>x</b>" }));
    const before = [...object.children];

    entry?.adapter.update(
      object,
      value({ resolved: "<icon=hud.coin>12<b>x</b>" }),
      value({ resolved: "<icon=hud.coin>13<b>y</b>" })
    );

    expect(object.children).toEqual(before);
    expect(object.children.every((child, index) => child === before[index])).toBe(true);
    expect(before.map(child => child.destroyed)).toEqual(before.map(() => false));
    // The icon, the digits, then the bold run: eight copies in the fill and the run.
    expect(object.children).toHaveLength(11);
    expect(object.children.slice(1).map(child => textOf(child))).toEqual([
      "13",
      ...Array.from({ length: 9 }, () => "y")
    ]);
    expect(object.children[0]?.texture).toBe(coinTexture);
  });

  it("moves the runs in place when the lines change width", () => {
    const mock = drawing();
    const entry = mock.renderer.provided[0];

    mock.state.styles.set("centred", centred);

    const previous = value({ resolved: "1\n12", style: "centred", anchor: zero });
    const object = build(mock, previous);
    const [top, bottom] = object.children;

    entry?.adapter.update(
      object,
      previous,
      value({ resolved: "12\n1", style: "centred", anchor: zero })
    );

    expect(object.children).toHaveLength(2);
    expect(object.children[0]).toBe(top);
    expect(object.children[1]).toBe(bottom);
    expect(top?.x).toBe(0);
    expect(bottom?.x).toBeCloseTo(9.6, 5);
    expect(bottom?.y).toBeCloseTo(38.4, 5);
    expect([textOf(top), textOf(bottom)]).toEqual(["12", "1"]);
  });

  it("does nothing when the value that matters did not change", () => {
    const mock = drawing();
    const entry = mock.renderer.provided[0];
    const object = build(mock, value({ resolved: "12" }));
    const before = object.children[0];

    const answer = entry?.adapter.update(
      object,
      value({ resolved: "12" }),
      value({ resolved: "12" })
    );

    expect(object.children[0]).toBe(before);
    // false: nothing drawn changed, so a renderer drawing on demand skips the frame.
    expect(answer).toBe(false);
  });

  // The bug: a label a system writes again in every frame with what it shows (a typed line, a
  // toast) is rebuilt or retexted every frame, and a renderer drawing on demand draws them all.
  it("a label given its own string, style and anchor again writes no text and keeps its runs", () => {
    const mock = drawing();
    const entry = mock.renderer.provided[0];
    const object = build(mock, value({ resolved: "1<b>2</b>", style: "hud.rich", anchor: zero }));
    const before = [...object.children];
    const writes: unknown[] = [];

    for (const child of before) {
      let shown = child.text;

      Object.defineProperty(child, "text", {
        configurable: true,
        get: () => shown,
        set: (next: unknown) => {
          writes.push(next);
          shown = next;
        }
      });
    }

    const answer = entry?.adapter.update(
      object,
      value({ resolved: "1<b>2</b>", style: "hud.rich", anchor: { x: 0, y: 0 } }),
      value({ resolved: "1<b>2</b>", style: "hud.rich", anchor: { x: 0, y: 0 } })
    );

    expect(answer).toBe(false);
    expect(object.children).toHaveLength(2);
    expect(object.children.every((child, index) => child === before[index])).toBe(true);
    expect(writes).toEqual([]);
  });

  it("frees its children and keeps the textures of assets", () => {
    const mock = drawing();
    const entry = mock.renderer.provided[0];
    const object = build(mock, value({ resolved: "12" }));

    entry?.adapter.destroy(object);

    expect(object.destroyed).toBe(true);
    expect(object.destroyOptions).toEqual({ children: true, texture: false });
  });
});

describe("the shadow of a style", () => {
  /** The shadow of `hud.title`; `hud.solid` has the same one with the alpha left out. */
  const shadow = { color: 0x5b_3a_1e, dx: 2, dy: 4, alpha: 0.5 };

  /** A started plugin whose renderer draws, with a shadowed style, its twin, and a solid one. */
  function shadowed(): MockText {
    const mock = createMockText({
      features: [
        {
          name: "popup",
          description: {
            textStyles: defineTextStyles({
              "hud.title": { font: "ui.font-body", size: 32, fill: 0xff_f3_d6, shadow },
              "hud.plain": { font: "ui.font-body", size: 32, fill: 0xff_f3_d6 },
              "hud.solid": {
                font: "ui.font-body",
                size: 32,
                fill: 0xff_f3_d6,
                shadow: { color: 0, dx: 0, dy: 3 }
              }
            })
          }
        }
      ]
    });

    mock.renderer.ready = true;
    mock.assets.textures.set("hud.coin", coinTexture);
    mock.start();

    return mock;
  }

  it("draws two BitmapText objects per run, the shadow first", () => {
    const mock = shadowed();
    const object = build(mock, value({ resolved: "a<i>b</i>", style: "hud.title" }));

    expect(object.children.map(child => child.kind)).toEqual([
      "BitmapText",
      "BitmapText",
      "BitmapText",
      "BitmapText"
    ]);
    expect(object.children.map(child => textOf(child))).toEqual(["a", "a", "b", "b"]);
    expect(object.children.map(child => child.tint)).toEqual([
      0x5b_3a_1e, 0xff_ff_ff, 0x5b_3a_1e, 0xff_ff_ff
    ]);
  });

  it("draws one BitmapText per run for a style with no shadow", () => {
    const mock = shadowed();
    const object = build(mock, value({ resolved: "a<i>b</i>", style: "hud.plain" }));

    expect(object.children.map(child => textOf(child))).toEqual(["a", "b"]);
  });

  it("moves the shadow by dx and dy from the run", () => {
    const mock = shadowed();
    const object = build(mock, value({ resolved: "12", style: "hud.title" }));
    const [under, over] = object.children;

    expect(under?.x).toBeCloseTo((over?.x ?? 0) + 2, 5);
    expect(under?.y).toBeCloseTo((over?.y ?? 0) + 4, 5);
  });

  it("tints a white copy of the run with the shadow colour, at the shadow alpha", () => {
    const mock = shadowed();
    const object = build(mock, value({ resolved: "<color=#ff0000>x</color>", style: "hud.title" }));
    const [under, over] = object.children;

    expect(styleOfObject(under).fill).toBe(0xff_ff_ff);
    expect(under?.tint).toBe(0x5b_3a_1e);
    expect(under?.alpha).toBe(0.5);
    expect(styleOfObject(over).fill).toBe(0xff_00_00);
    expect(over?.alpha).toBe(1);
  });

  it("draws the shadow opaque when the style left the alpha out", () => {
    const mock = shadowed();
    const object = build(mock, value({ resolved: "12", style: "hud.solid" }));

    expect(object.children[0]?.alpha).toBe(1);
    expect(object.children[0]?.tint).toBe(0);
  });

  it("gives the shadow the synthetic bold and italic of its run", () => {
    const mock = shadowed();
    const bold = build(mock, value({ resolved: "<b>b</b>", style: "hud.title" }));
    const italic = build(mock, value({ resolved: "<i>i</i>", style: "hud.title" }));

    expect(bold.children).toHaveLength(10);
    expect(bold.children[0]?.tint).toBe(0x5b_3a_1e);
    expect(styleOfObject(bold.children[0]).stroke).toBeUndefined();
    expect(italic.children[0]?.skew.x).toBe(-0.2);
  });

  it("draws an icon once: a shadow is cast by glyphs only", () => {
    const mock = shadowed();
    const object = build(mock, value({ resolved: "<icon=hud.coin>", style: "hud.title" }));

    expect(object.children.map(child => child.kind)).toEqual(["Sprite"]);
  });

  it("writes the new content into the shadow with the run, in place", () => {
    const mock = shadowed();
    const entry = mock.renderer.provided[0];
    const object = build(mock, value({ resolved: "12", style: "hud.title" }));
    const before = [...object.children];

    entry?.adapter.update(
      object,
      value({ resolved: "12", style: "hud.title" }),
      value({ resolved: "7", style: "hud.title" })
    );

    expect(before.map(child => child.destroyed)).toEqual([false, false]);
    expect(object.children).toEqual(before);
    expect(object.children.map(child => textOf(child))).toEqual(["7", "7"]);
    expect(object.children[0]?.tint).toBe(0x5b_3a_1e);
    expect(object.children[0]?.x).toBeCloseTo((object.children[1]?.x ?? 0) + 2, 5);
    expect(object.children[0]?.y).toBeCloseTo((object.children[1]?.y ?? 0) + 4, 5);
  });

  it("frees the shadow with the run", () => {
    const mock = shadowed();
    const entry = mock.renderer.provided[0];
    const object = build(mock, value({ resolved: "12", style: "hud.title" }));
    const children = [...object.children];

    entry?.adapter.destroy(object);

    expect(children).toHaveLength(2);
    expect(children.map(child => child.destroyed)).toEqual([true, true]);
  });

  it("measures a shadowed style like the same style without one", () => {
    const mock = shadowed();

    expect(mock.api.measure("a\nbc", "hud.title")).toEqual(mock.api.measure("a\nbc", "hud.plain"));
  });
});

describe("the outline of a style", () => {
  /** The shadow of `hud.shadowed`. */
  const shadow = { color: 0x5b_3a_1e, dx: 0, dy: 4, alpha: 0.5 };

  /** A started plugin whose renderer draws, with outlined styles thin and wide, and a plain one. */
  function outlined(): MockText {
    const base = { font: "ui.font-body", size: 32, fill: 0xff_f3_d6, stroke: 0x3b_2a_1e };
    const mock = createMockText({
      features: [
        {
          name: "popup",
          description: {
            textStyles: defineTextStyles({
              "hud.outlined": { ...base, strokeWidth: 4 },
              "hud.wide": { ...base, strokeWidth: 6 },
              "hud.shadowed": { ...base, strokeWidth: 4, shadow },
              "hud.bolded": { ...base, strokeWidth: 4, bold: "ui.font-bold" },
              "hud.plain": { ...base }
            })
          }
        }
      ]
    });

    mock.renderer.ready = true;
    mock.start();

    return mock;
  }

  it("draws 8 white copies around the run, tinted with the stroke, the run last", () => {
    const mock = outlined();
    const object = build(mock, value({ resolved: "12", style: "hud.outlined", anchor: zero }));
    const copies = object.children.slice(0, 8);
    const run = object.children[8];

    expect(object.children).toHaveLength(9);
    expect(copies.map(copy => textOf(copy))).toEqual(Array.from({ length: 8 }, () => "12"));
    expect(copies.map(copy => styleOfObject(copy).fill)).toEqual(
      Array.from({ length: 8 }, () => 0xff_ff_ff)
    );
    expect(copies.map(copy => copy.tint)).toEqual(Array.from({ length: 8 }, () => 0x3b_2a_1e));
    expect(copies.map(copy => copy.alpha)).toEqual(Array.from({ length: 8 }, () => 1));
    expect(offsetsOf(copies, run)).toEqual(ring(8, 4));
    expect(styleOfObject(run).fill).toBe(0xff_f3_d6);
    expect(run?.tint).toBe(0xff_ff_ff);
  });

  it("draws 12 copies when the stroke is 6 wide or more", () => {
    const mock = outlined();
    const object = build(mock, value({ resolved: "12", style: "hud.wide", anchor: zero }));

    expect(object.children).toHaveLength(13);
    expect(offsetsOf(object.children.slice(0, 12), object.children[12])).toEqual(ring(12, 6));
  });

  it("draws no copies when the stroke width is 0", () => {
    const mock = outlined();
    const object = build(mock, value({ resolved: "12", style: "hud.plain" }));

    expect(object.children).toHaveLength(1);
  });

  it("hands no stroke to BitmapText", () => {
    const mock = outlined();
    const object = build(mock, value({ resolved: "a<b>b</b>", style: "hud.shadowed" }));

    expect(object.children.map(child => styleOfObject(child).stroke)).toEqual(
      object.children.map(() => undefined)
    );
  });

  it("puts the shadow under the outline, and the outline under the run", () => {
    const mock = outlined();
    const object = build(mock, value({ resolved: "12", style: "hud.shadowed" }));
    const tints = object.children.map(child => child.tint);

    expect(object.children).toHaveLength(10);
    expect(tints[0]).toBe(0x5b_3a_1e);
    expect(object.children[0]?.alpha).toBe(0.5);
    expect(tints.slice(1, 9)).toEqual(Array.from({ length: 8 }, () => 0x3b_2a_1e));
    expect(tints[9]).toBe(0xff_ff_ff);
  });

  it("draws a synthetic bold run as outline copies, then bold copies in the fill, then the run", () => {
    const mock = outlined();
    const object = build(
      mock,
      value({ resolved: "<b>b</b>", style: "hud.outlined", anchor: zero })
    );
    const run = object.children[16];
    const outline = object.children.slice(0, 8);
    const bold = object.children.slice(8, 16);

    expect(object.children).toHaveLength(17);
    expect(outline.map(copy => copy.tint)).toEqual(Array.from({ length: 8 }, () => 0x3b_2a_1e));
    expect(offsetsOf(outline, run)).toEqual(ring(8, 4));
    expect(bold.map(copy => styleOfObject(copy).fill)).toEqual(
      Array.from({ length: 8 }, () => 0xff_ff_ff)
    );
    expect(bold.map(copy => copy.tint)).toEqual(Array.from({ length: 8 }, () => 0xff_f3_d6));
    expect(offsetsOf(bold, run)).toEqual(ring(8, 1.6));
  });

  it("draws a run of the bold font with the outline only", () => {
    const mock = outlined();
    const object = build(mock, value({ resolved: "<b>b</b>", style: "hud.bolded" }));

    expect(object.children).toHaveLength(9);
    expect(styleOfObject(object.children[8]).fontFamily).toBe("ui.font-bold");
  });

  it("leans the copies of an italic run with it", () => {
    const mock = outlined();
    const object = build(mock, value({ resolved: "<i>i</i>", style: "hud.outlined" }));

    expect(object.children.map(child => child.skew.x)).toEqual(
      Array.from({ length: 9 }, () => -0.2)
    );
  });

  it("keeps the outline and the bold copies of a ticking counter, their ring around the run", () => {
    const mock = outlined();
    const entry = mock.renderer.provided[0];
    const previous = value({ resolved: "<b>12</b>", style: "hud.outlined", anchor: zero });
    const object = build(mock, previous);
    const before = [...object.children];

    entry?.adapter.update(
      object,
      previous,
      value({ resolved: "<b>13</b>", style: "hud.outlined", anchor: zero })
    );

    const run = object.children[16];

    expect(object.children).toHaveLength(17);
    expect(object.children.every((child, index) => child === before[index])).toBe(true);
    expect(object.children.map(child => textOf(child))).toEqual(
      Array.from({ length: 17 }, () => "13")
    );
    expect(offsetsOf(object.children.slice(0, 8), run)).toEqual(ring(8, 4));
    expect(offsetsOf(object.children.slice(8, 16), run)).toEqual(ring(8, 1.6));
    expect(object.children.map(child => child.tint).slice(0, 8)).toEqual(
      Array.from({ length: 8 }, () => 0x3b_2a_1e)
    );
  });

  it("keeps the box: the run sits where it sits without an outline, and measure is the same", () => {
    const mock = outlined();
    const withOutline = build(mock, value({ resolved: "12", style: "hud.outlined" }));
    const without = build(mock, value({ resolved: "12", style: "hud.plain" }));

    expect(withOutline.children[8]?.x).toBe(without.children[0]?.x);
    expect(withOutline.children[8]?.y).toBe(without.children[0]?.y);
    expect(mock.api.measure("a\nbc", "hud.outlined")).toEqual(
      mock.api.measure("a\nbc", "hud.plain")
    );
  });
});

describe("installFonts", () => {
  it("parses the advance table and installs the font once", () => {
    const mock = drawing();

    mock.assets.fonts.set("ui.font-body", { fnt: miniFontJson, texture: coinTexture });
    mock.hooks["assets:bundle-loaded"]({ bundle: "boot", tier: "boot", mb: 1, reason: "boot" });
    mock.hooks["assets:bundle-loaded"]({ bundle: "boot", tier: "boot", mb: 1, reason: "boot" });

    expect(mock.renderer.installed).toEqual(["ui.font-body"]);
    expect(mock.state.tables.get("ui.font-body")?.size).toBe(32);
  });

  it("installs nothing headless, and still measures from the table", () => {
    const mock = createMockText();

    mock.start();
    mock.assets.fonts.set("ui.font-body", { fnt: miniFontJson, texture: coinTexture });
    mock.hooks["assets:bundle-loaded"]({ bundle: "boot", tier: "boot", mb: 1, reason: "boot" });

    expect(mock.renderer.installed).toEqual([]);
    expect(mock.state.tables.has("ui.font-body")).toBe(true);
    expect(mock.api.measure("12", "body")).toEqual({ width: 36, height: 40 });
  });

  it("builds nothing while the renderer is inert", () => {
    const mock = createMockText();

    mock.start();

    expect(mock.renderer.provided).toHaveLength(1);
    expect(mock.renderer.provided[0]?.adapter.create(value({ resolved: "12" }), 1)).toBeUndefined();
  });
});

/** A wrapped style with the defaults of `body`, registered by every case. */
function wrapping(mock: MockText, over: Partial<TextStyle> = {}): void {
  mock.state.styles.set("wrapped", { ...centred, align: "left", wrap: 80, ...over });
}

describe("the display adapter — icons inside wrapped text", () => {
  // No font is loaded here: a glyph is 19.2 px, a line and an icon 38.4 px.

  it("places an icon on the second line at the line height, at the x its line gives", () => {
    const mock = drawing();

    wrapping(mock);

    const object = build(
      mock,
      value({ resolved: "11 <icon=hud.coin>1", style: "wrapped", anchor: zero })
    );
    const [first, sprite, after] = object.children;

    expect(object.children.map(child => child.kind)).toEqual([
      "BitmapText",
      "Sprite",
      "BitmapText"
    ]);
    expect(textOf(first)).toBe("11");
    expect(sprite?.texture).toBe(coinTexture);
    expect(rounded(sprite?.x ?? -1, sprite?.y ?? -1)).toEqual({ x: 0, y: 38.4 });
    expect(sprite?.width).toBeCloseTo(38.4, 5);
    expect(sprite?.height).toBeCloseTo(38.4, 5);
    expect(rounded(after?.x ?? -1, after?.y ?? -1)).toEqual({ x: 38.4, y: 38.4 });
  });

  it("aligns the line that holds the icon inside the widest one", () => {
    const mock = drawing();

    wrapping(mock, { align: "center" });

    const object = build(
      mock,
      value({ resolved: "111 <icon=hud.coin>", style: "wrapped", anchor: zero })
    );
    const sprite = object.children[1];

    expect(sprite?.kind).toBe("Sprite");
    expect(rounded(sprite?.x ?? -1, sprite?.y ?? -1)).toEqual({ x: 9.6, y: 38.4 });
  });

  it("moves the sprite when an update moves the icon to another line", () => {
    const mock = drawing();
    const entry = mock.renderer.provided[0];

    wrapping(mock);

    const previous = value({ resolved: "1 <icon=hud.coin>", style: "wrapped", anchor: zero });
    const next = value({ resolved: "11 <icon=hud.coin>", style: "wrapped", anchor: zero });
    const object = build(mock, previous);
    const before = object.children[1];

    expect(rounded(before?.x ?? -1, before?.y ?? -1)).toEqual({ x: 38.4, y: 0 });

    entry?.adapter.update(object, previous, next);

    const sprites = object.children.filter(child => child.kind === "Sprite");

    expect(sprites).toHaveLength(1);
    expect(rounded(sprites[0]?.x ?? -1, sprites[0]?.y ?? -1)).toEqual({ x: 0, y: 38.4 });
  });

  it("keeps one sprite per icon per line when a tick changes only the text", () => {
    const mock = drawing();
    const entry = mock.renderer.provided[0];

    wrapping(mock);

    const previous = value({ resolved: "11 <icon=hud.coin>1", style: "wrapped", anchor: zero });
    const next = value({ resolved: "12 <icon=hud.coin>2", style: "wrapped", anchor: zero });
    const object = build(mock, previous);
    const before = [...object.children];

    entry?.adapter.update(object, previous, next);

    expect(object.children.every((child, index) => child === before[index])).toBe(true);
    expect(object.children.map(child => textOf(child))).toEqual(["12", undefined, "2"]);
    expect(rounded(before[1]?.x ?? -1, before[1]?.y ?? -1)).toEqual({ x: 0, y: 38.4 });
  });
});

describe("the display adapter — the line of a style", () => {
  // No font is loaded here: the font's line is 38.4 px. A lineHeight of 1.5 makes the line 48, and
  // the glyphs sit (48 - 38.4) / 2 = 4.8 lower inside it, as CSS half-leading does.

  // The bug: the glyphs sit at the top of a taller line, or the icon moves down with them.
  it("puts the glyphs in the middle of the line and the icon on the line", () => {
    const mock = drawing();

    mock.state.styles.set("tall", { ...centred, align: "left", lineHeight: 1.5 });

    const object = build(
      mock,
      value({ resolved: "1\n<icon=hud.coin>1", style: "tall", anchor: zero })
    );
    const [top, sprite, after] = object.children;

    expect(rounded(top?.x ?? -1, top?.y ?? -1)).toEqual({ x: 0, y: 4.8 });
    expect(rounded(sprite?.x ?? -1, sprite?.y ?? -1)).toEqual({ x: 0, y: 48 });
    expect(sprite?.height).toBeCloseTo(48, 5);
    expect(rounded(after?.x ?? -1, after?.y ?? -1)).toEqual({ x: 48, y: 52.8 });
  });

  // The bug: the half-leading is clamped at 0, so a line shorter than the font's leaves the glyphs
  // at its top and they spill below it.
  it("lifts the glyphs in a line shorter than the font's", () => {
    const mock = drawing();

    mock.state.styles.set("short", { ...centred, align: "left", lineHeight: 1 });

    const object = build(mock, value({ resolved: "1\n1", style: "short", anchor: zero }));

    expect(object.children.map(child => rounded(child.x, child.y))).toEqual([
      { x: 0, y: -3.2 },
      { x: 0, y: 28.8 }
    ]);
  });

  // The bug: a ticking counter writes its glyphs back at the top of the line.
  it("keeps the glyphs in the middle of the line when a tick writes them in place", () => {
    const mock = drawing();
    const entry = mock.renderer.provided[0];

    mock.state.styles.set("tall", { ...centred, align: "left", lineHeight: 1.5 });

    const previous = value({ resolved: "1\n1", style: "tall", anchor: zero });
    const object = build(mock, previous);
    const before = [...object.children];

    entry?.adapter.update(
      object,
      previous,
      value({ resolved: "2\n2", style: "tall", anchor: zero })
    );

    expect(object.children.every((child, index) => child === before[index])).toBe(true);
    expect(object.children.map(child => rounded(child.x, child.y))).toEqual([
      { x: 0, y: 4.8 },
      { x: 0, y: 52.8 }
    ]);
  });
});

describe("the alpha of a Text", () => {
  // The renderer's SDF shader applies every alpha once, so the alpha of the `Text` is the alpha of
  // its container and Pixi multiplies it into each run, shadow and icon.

  it("fades the whole block through its container; the runs keep their own alpha", () => {
    const mock = drawing();
    const object = build(mock, value({ resolved: "Your name", alpha: 0.5 }));

    expect(object.alpha).toBe(0.5);
    expect(object.children.map(child => child.alpha)).toEqual([1]);
  });

  it("patches a changed alpha in place without rebuilding the runs", () => {
    const mock = drawing();
    const entry = mock.renderer.provided[0];
    const previous = value({ resolved: "<icon=hud.coin>12", alpha: 1 });
    const object = build(mock, previous);
    const before = [...object.children];

    const answer = entry?.adapter.update(
      object,
      previous,
      value({ resolved: "<icon=hud.coin>12", alpha: 0.25 })
    );

    expect(answer).toBe(true);
    expect(object.alpha).toBe(0.25);
    expect(object.children.map(child => child.alpha)).toEqual([1, 1]);
    expect(object.children.every((child, index) => child === before[index])).toBe(true);
    expect(before.map(child => child.destroyed)).toEqual([false, false]);
  });

  it("writes the alpha with a new text in the same update", () => {
    const mock = drawing();
    const entry = mock.renderer.provided[0];
    const previous = value({ resolved: "12" });
    const object = build(mock, previous);

    const answer = entry?.adapter.update(object, previous, value({ resolved: "13", alpha: 0.5 }));

    expect(answer).toBe(true);
    expect(object.alpha).toBe(0.5);
    expect(textOf(object.children[0])).toBe("13");
  });

  it("keeps a shadow at its own alpha under a faded block", () => {
    const mock = drawing();
    const shadow = { color: 0x3a_22_12, dx: 0, dy: 8, alpha: 0.55 };

    mock.state.styles.set("shadowed", { ...centred, shadow });

    const object = build(mock, value({ resolved: "12", style: "shadowed", alpha: 0.5 }));

    expect(object.alpha).toBe(0.5);
    expect(object.children.map(child => child.alpha)).toEqual([0.55, 1]);
  });
});

/** Lands the MSDF fixture font, as a bundle that just loaded. */
function loadMsdf(mock: MockText): void {
  mock.assets.fonts.set("ui.font-body", { fnt: miniFontMsdfXml, texture: coinTexture });
  mock.hooks["assets:bundle-loaded"]({ bundle: "boot", tier: "boot", mb: 1, reason: "boot" });
}

describe("the alpha of a Text on an MSDF font", () => {
  // A distance-field font gets the same alphas as a plain one: the shader of the renderer, not
  // the text plugin, makes Pixi apply them once.

  /** Ink, the outline and the shadow colour of the fixture. */
  const ink = 0x3a_22_12;

  /** Cream, the fill of the outlined fixture words. */
  const cream = 0xff_f3_d6;

  /** A drawing plugin with the MSDF fixture font loaded and an outlined, shadowed style over it. */
  function msdf(): MockText {
    const mock = drawing();

    mock.state.styles.set("button", {
      ...centred,
      fill: cream,
      stroke: ink,
      strokeWidth: 3,
      shadow: { color: ink, dx: 0, dy: 8, alpha: 0.55 }
    });
    loadMsdf(mock);

    return mock;
  }

  it("writes the alpha of the Text on the container and nothing else", () => {
    const mock = msdf();
    const object = build(mock, value({ resolved: "12", style: "button", alpha: 0.5 }));
    const [shadow, ...rest] = object.children;

    expect(object.alpha).toBe(0.5);
    expect(shadow?.alpha).toBe(0.55);
    expect(rest).toHaveLength(9);
    expect(rest.map(child => child.alpha)).toEqual(Array.from({ length: 9 }, () => 1));
  });

  it("draws the shadow at its own alpha at a Text alpha of 1", () => {
    const mock = msdf();
    const object = build(mock, value({ resolved: "12", style: "button" }));

    expect(object.alpha).toBe(1);
    expect(object.children[0]?.alpha).toBe(0.55);
  });

  it("writes a tween step on the container alone, the runs untouched", () => {
    const mock = msdf();
    const entry = mock.renderer.provided[0];
    const previous = value({ resolved: "12", style: "button" });
    const object = build(mock, previous);
    const before = object.children.map(child => child.alpha);

    entry?.adapter.update(object, previous, value({ resolved: "12", style: "button", alpha: 0.3 }));

    expect(object.alpha).toBe(0.3);
    expect(object.children.map(child => child.alpha)).toEqual(before);
  });
});

/** A style that wraps at its box, with the defaults of `body`, registered by a case that needs it. */
function boxed(mock: MockText): void {
  mock.state.styles.set("boxed", { ...centred, align: "left", wrap: "box" });
}

describe('the display adapter — wrap "box"', () => {
  // No font is loaded here: a glyph is 19.2 px and a line 38.4 px; "11 11 11" is 153.6 px wide.

  it("draws a box label wrapped at its box, a line under the other", () => {
    const mock = drawing();

    boxed(mock);

    const object = build(
      mock,
      value({ resolved: "11 11 11", style: "boxed", anchor: zero, box: 80 })
    );

    expect(object.children.map(child => textOf(child))).toEqual(["11", "11", "11"]);
    expect(object.children.map(child => rounded(child.x, child.y))).toEqual([
      { x: 0, y: 0 },
      { x: 0, y: 38.4 },
      { x: 0, y: 76.8 }
    ]);
  });

  // The bug: ui lays the label out at another width, and it keeps the lines of its old box.
  it("redraws a box label whose box changed", () => {
    const mock = drawing();
    const entry = mock.renderer.provided[0];

    boxed(mock);

    const previous = value({ resolved: "11 11 11", style: "boxed", anchor: zero, box: 80 });
    const object = build(mock, previous);
    const answer = entry?.adapter.update(object, previous, { ...previous, box: 200 });

    expect(answer).toBe(true);
    expect(object.children.map(child => textOf(child))).toEqual(["11 11 11"]);
  });

  // The bug: a resize redraws every label on the screen, whatever its style says.
  it("leaves a label whose style has a width of its own alone when its box changed", () => {
    const mock = drawing();
    const entry = mock.renderer.provided[0];

    wrapping(mock);

    const previous = value({ resolved: "11 11 11", style: "wrapped", anchor: zero, box: 80 });
    const object = build(mock, previous);
    const before = [...object.children];
    const answer = entry?.adapter.update(object, previous, { ...previous, box: 200 });

    expect(answer).toBe(false);
    expect(object.children.every((child, index) => child === before[index])).toBe(true);
  });

  // The bug: a box label outside a ui layout wraps at 0, glyph by glyph, and nobody is told.
  it("draws a box label with no box on one line, and says so once per style", () => {
    const mock = drawing();

    boxed(mock);
    build(mock, value({ resolved: "11 11 11", style: "boxed", anchor: zero }));

    const object = build(mock, value({ resolved: "11 11", style: "boxed", anchor: zero }));
    const calls = vi.mocked(mock.log.warn).mock.calls;

    expect(object.children.map(child => textOf(child))).toEqual(["11 11"]);
    expect(calls.filter(call => call[0] === 'text: wrap "box" outside layout')).toEqual([
      ['text: wrap "box" outside layout', { style: "boxed" }]
    ]);
  });

  // The bug (F65): a box label ui laid out fits its row, gets no box, and warns it is outside a layout.
  it("says nothing for a box label of a style ui laid out at a width, though it fits and has no box", () => {
    const mock = drawing();

    boxed(mock);
    // ui's measure of the laid-out text: the width Yoga offered.
    mock.api.measure("11", "boxed", 200);

    const object = build(mock, value({ resolved: "11", style: "boxed", anchor: zero }));
    const calls = vi.mocked(mock.log.warn).mock.calls;

    expect(object.children.map(child => textOf(child))).toEqual(["11"]);
    expect(calls.filter(call => call[0] === 'text: wrap "box" outside layout')).toEqual([]);
  });

  // The bug: an empty box label inside a layout is laid out 0 wide and warns it is outside one.
  it("says nothing for an empty box label", () => {
    const mock = drawing();

    boxed(mock);
    build(mock, value({ resolved: "", style: "boxed", anchor: zero }));

    const calls = vi.mocked(mock.log.warn).mock.calls;

    expect(calls.filter(call => call[0] === 'text: wrap "box" outside layout')).toEqual([]);
  });
});

describe("the display adapter — breaks inside a word (F138)", () => {
  // No font is loaded here: a glyph is 19.2 px, a line 38.4 px.

  it("draws the lines the measure broke at a soft hyphen, the - on the first and no soft hyphen drawn", () => {
    const mock = drawing();

    wrapping(mock);

    const object = build(mock, value({ resolved: "11­111", style: "wrapped", anchor: zero }));

    expect(object.children.map(child => textOf(child))).toEqual(["11-", "111"]);
    expect(object.children.map(child => rounded(child.x, child.y))).toEqual([
      { x: 0, y: 0 },
      { x: 0, y: 38.4 }
    ]);
  });

  it("draws the lines the measure broke after a hyphen inside a word", () => {
    const mock = drawing();

    wrapping(mock);

    const object = build(mock, value({ resolved: "AA-AAA", style: "wrapped", anchor: zero }));

    expect(object.children.map(child => textOf(child))).toEqual(["AA-", "AAA"]);
  });
});

// ---------------------------------------------------------------------------
// F152: pieces of another look. Two mono fonts whose baselines sit apart, as in
// the measure cases: text-medium is 32 px with a line of 48 and a baseline of
// 24, every glyph 16 wide; alt-bold is 32 px with a line of 36 and a baseline
// of 32, every glyph 20 wide. At 13 px a glyph is 6.5, a line 19.5 and the
// baseline 9.75; at 16 px of alt-bold a glyph is 10, a line 18, the baseline 16.
// ---------------------------------------------------------------------------

/** The font of the game's words. */
const TEXT = "ui.fonts.text-medium";

/** The font of the game's count. */
const BOLD = "ui.fonts.alt-bold";

/**
 * A mono font of the cases, every glyph they draw.
 *
 * @param lineHeight - The line of the font at 32 px.
 * @param base - Its baseline at 32 px.
 * @param advance - The advance of every glyph at 32 px.
 * @returns The `.fnt` in BMFont JSON.
 */
function monoFont(lineHeight: number, base: number, advance: number): string {
  const chars = [..."0123456789★ можнопотратить"].map(char => ({ char, xadvance: advance }));

  return JSON.stringify({ info: { size: 32 }, common: { lineHeight, base }, chars });
}

/** The shadow of the price look. */
const priceShadow = { color: 0x10_20_30, dx: 1, dy: 2, alpha: 0.5 };

/** A started plugin whose renderer draws, with the two fonts loaded and the game's styles. */
function looks(): MockText {
  const mock = createMockText({
    features: [
      {
        name: "album",
        description: {
          textStyles: defineTextStyles({
            "album.row.13": {
              font: TEXT,
              size: 13,
              fill: 0x3b_2a_1a,
              wrap: "box",
              boldStyle: { font: BOLD, size: 16, fill: 0xff_00_00 }
            },
            "album.row.synthetic": {
              font: TEXT,
              size: 13,
              fill: 0x3b_2a_1a,
              boldStyle: { size: 20 }
            },
            "album.row.amount.16": { font: BOLD, size: 16, fill: 0x00_80_80 },
            "price.22": {
              font: BOLD,
              size: 22,
              fill: 0x00_80_80,
              letterSpacing: 0.5,
              stroke: 0x00_00_00,
              strokeWidth: 2,
              shadow: priceShadow
            },
            "card.body": { font: TEXT, size: 13, fill: 0, textIndent: 20 },
            "card.centre": { font: TEXT, size: 13, fill: 0, textIndent: 20, align: "center" },
            "card.right": { font: TEXT, size: 13, fill: 0, textIndent: 20, align: "right" },
            "card.box": { font: TEXT, size: 13, fill: 0, wrap: "box", align: "center" },
            "card.wrap": { font: TEXT, size: 13, fill: 0, wrap: 100, align: "center" }
          })
        }
      }
    ]
  });

  mock.renderer.ready = true;
  mock.assets.textures.set("hud.coin", coinTexture);
  mock.assets.fonts.set(TEXT, { fnt: monoFont(48, 24, 16), texture: coinTexture });
  mock.assets.fonts.set(BOLD, { fnt: monoFont(36, 32, 20), texture: coinTexture });
  mock.start();

  return mock;
}

describe("the display adapter — <b> in the look of boldStyle (F152)", () => {
  // The bug: the bold look is not read, so the count draws in 13 px ink with synthetic copies.
  it("draws a <b> run of a style whose boldStyle names a font in that font, size and fill, with no copies", () => {
    const mock = looks();
    const object = build(
      mock,
      value({ resolved: "<b>140</b>", style: "album.row.13", anchor: zero })
    );

    expect(object.children).toHaveLength(1);
    expect(styleOfObject(object.children[0])).toMatchObject({
      fontFamily: BOLD,
      fontSize: 16,
      fill: 0xff_00_00
    });
  });

  // The bug: the synthetic bold copies are sized from the paragraph, or missing in the look.
  it("thickens a <b> run whose look names no bold font at all, at the look's size / 20", () => {
    const mock = looks();
    const object = build(
      mock,
      value({ resolved: "<b>1</b>", style: "album.row.synthetic", anchor: zero })
    );

    expect(object.children).toHaveLength(9);
    expect(styleOfObject(object.children[8])).toMatchObject({ fontFamily: TEXT, fontSize: 20 });
    expect(offsetsOf(object.children.slice(0, 8), object.children[8])).toEqual(ring(8, 1));
  });

  // Verification: line 0 by the line box, line 1 the paragraph's line, its words from x 0.
  it("draws the game line as one paragraph: line 1 under line 0's box, from x 0", () => {
    const mock = looks();
    const object = build(
      mock,
      value({
        resolved: "<b>140★</b> можно потратить",
        style: "album.row.13",
        anchor: zero,
        box: 100
      })
    );
    const [count, words, next] = object.children;

    expect([textOf(count), textOf(words), textOf(next)]).toEqual(["140★", " можно", "потратить"]);
    // Line 0: the count stands by alt-bold at 16 px, its baseline 16 down; 25.75 high in all.
    expect(rounded(count?.x ?? -1, count?.y ?? -1)).toEqual({ x: 0, y: 0 });
    expect(rounded(words?.x ?? -1, words?.y ?? -1)).toEqual({ x: 40, y: 6.25 });
    expect(rounded(next?.x ?? -1, next?.y ?? -1)).toEqual({ x: 0, y: 25.75 });
  });

  // The bug: the bold run stands by the metrics of the style's regular font while Pixi draws it
  // from its bold font's line top, so the count sits off the words' baseline.
  it("stands a <b> run of boldStyle.font and the words on one baseline, exactly", () => {
    const mock = looks();
    const object = build(
      mock,
      value({ resolved: "<b>140</b> можно", style: "album.row.13", anchor: zero })
    );
    const [count, words] = object.children;

    // Each glyph's baseline is its top plus its font's base at its size: alt-bold 16, text 9.75.
    expect((count?.y ?? 0) + 16).toBe((words?.y ?? 0) + 9.75);
    expect([count?.y, words?.y]).toEqual([0, 6.25]);
  });
});

/**
 * A mono font at an export size of its own.
 *
 * @param size - The export size.
 * @param lineHeight - The line of the font at that size.
 * @param base - Its baseline at that size.
 * @returns The `.fnt` in BMFont JSON.
 */
function shapedFont(size: number, lineHeight: number, base: number): string {
  const chars = [..."0123456789 можно"].map(char => ({ char, xadvance: size / 2 }));

  return JSON.stringify({ info: { size }, common: { lineHeight, base }, chars });
}

describe("the display adapter — existing content draws as before F152", () => {
  /** The regular and the bold font, shaped as the shipped font-body and alt-bold. */
  const REGULAR = "ui.fonts.body-shaped";
  const BOLDER = "ui.fonts.alt-bold-shaped";

  // The bug (existing content moves): a plain <b> in the style's bold font stands by that font's
  // metrics, so a game label of `bold:` + `<b>` draws its words lower and its next line elsewhere.
  it("draws a plain <b> in a bold font of other ratios at the top of the paragraph's line", () => {
    const mock = createMockText({
      features: [
        {
          name: "album",
          description: {
            textStyles: defineTextStyles({
              "album.row.bold": { font: REGULAR, bold: BOLDER, size: 13, fill: 0 }
            })
          }
        }
      ]
    });

    mock.renderer.ready = true;
    mock.assets.fonts.set(REGULAR, { fnt: shapedFont(44, 55, 41), texture: coinTexture });
    mock.assets.fonts.set(BOLDER, { fnt: shapedFont(48, 59, 46), texture: coinTexture });
    mock.start();

    const object = build(
      mock,
      value({ resolved: "<b>140</b> можно\n<b>1</b>", style: "album.row.bold", anchor: zero })
    );

    // Before F152: every run at the top of its line, each line the regular font's 55 × 13 / 44.
    expect(object.children.map(child => child.y)).toEqual([0, 0, 55 * (13 / 44)]);
    expect(mock.api.measure("<b>140</b> можно\n<b>1</b>", "album.row.bold").height).toBe(
      2 * (55 * (13 / 44))
    );
  });

  // The bug: the strut is missing, so a run of a smaller span sits at the top of a short line.
  it("stands a run of a smaller span on the paragraph's baseline", () => {
    const mock = looks();

    mock.state.styles.set("small", { ...(mock.state.styles.get("card.body") ?? centred), size: 8 });

    const object = build(
      mock,
      value({ resolved: "<span style=small>1</span>", style: "album.row.13", anchor: zero })
    );

    // The strut's baseline is 9.75 down; the small run's baseline is 6 below its top.
    expect(object.children[0]?.y).toBe(3.75);
  });
});

describe("the display adapter — <span style=KEY> (F152)", () => {
  // The bug: the glyphs of both looks start at the top of the line, so the words float above
  // the count's baseline; or each run sits on a baseline of its own.
  it("stands the glyphs of two looks on one baseline", () => {
    const mock = looks();
    const object = build(
      mock,
      value({
        resolved: "<span style=album.row.amount.16>140</span> можно",
        style: "album.row.13",
        anchor: zero
      })
    );
    const [count, words] = object.children;

    // The baseline of the line is the count's 16: the count's top at 0, the words' 16 - 9.75 lower.
    expect(count?.y).toBe(0);
    expect(words?.y).toBe(6.25);
    expect((count?.y ?? 0) + 16).toBe((words?.y ?? 0) + 9.75);
    expect(words?.x).toBe(30);
  });

  // The bug: an icon is sized at the paragraph's line in a span, or sits at the top of a line a
  // taller piece made deeper.
  it("sizes an icon at the line of its look and stands it on the baseline", () => {
    const mock = looks();
    const object = build(
      mock,
      value({
        resolved: "<span style=album.row.amount.16>1<icon=hud.coin></span><icon=hud.coin>",
        style: "album.row.13",
        anchor: zero
      })
    );
    const [, inSpan, inParagraph] = object.children;

    expect([inSpan?.kind, inParagraph?.kind]).toEqual(["Sprite", "Sprite"]);
    expect([inSpan?.width, inSpan?.height, inSpan?.x, inSpan?.y]).toEqual([18, 18, 10, 0]);
    // The paragraph's line is 19.5 with its baseline at 9.75: its top 16 - 9.75 below the line's.
    expect([inParagraph?.width, inParagraph?.height, inParagraph?.x, inParagraph?.y]).toEqual([
      19.5, 19.5, 28, 6.25
    ]);
  });

  // The bug: the run is built from the paragraph style: its font, size, fill, spacing, outline
  // or shadow is the paragraph's.
  it("builds every object of a span run in the look of its style", () => {
    const mock = looks();
    const object = build(
      mock,
      value({ resolved: "<span style=price.22>12</span>", style: "album.row.13", anchor: zero })
    );
    const shadow = object.children[0];
    const run = object.children[9];

    expect(object.children).toHaveLength(10);
    expect(shadow?.tint).toBe(priceShadow.color);
    expect(shadow?.alpha).toBe(0.5);
    expect(rounded((shadow?.x ?? 0) - (run?.x ?? 0), (shadow?.y ?? 0) - (run?.y ?? 0))).toEqual({
      x: 1,
      y: 2
    });
    expect(offsetsOf(object.children.slice(1, 9), run)).toEqual(ring(8, 2));
    expect(object.children.slice(1, 9).map(copy => copy.tint)).toEqual(
      Array.from({ length: 8 }, () => 0)
    );
    expect(styleOfObject(run)).toEqual({
      fontFamily: BOLD,
      fontSize: 22,
      fill: 0x00_80_80,
      letterSpacing: 0.5
    });
  });

  // The bug: an unknown key throws or draws nothing; it draws in the paragraph look.
  it("draws a span of an unknown key in the paragraph look and warns once", () => {
    const mock = looks();
    const object = build(
      mock,
      value({ resolved: "<span style=nope>12</span>", style: "album.row.13", anchor: zero })
    );

    build(
      mock,
      value({ resolved: "<span style=nope>12</span>", style: "album.row.13", anchor: zero })
    );

    expect(styleOfObject(object.children[0])).toMatchObject({ fontFamily: TEXT, fontSize: 13 });
    expect(
      vi.mocked(mock.log.warn).mock.calls.filter(call => call[0] === "text: unknown span style")
    ).toHaveLength(1);
  });

  // The bug: a tick writes the new text into the objects of another look, which keep their font.
  it("builds the runs again when the span of a run changed, and retexts them when it stood", () => {
    const mock = looks();
    const entry = mock.renderer.provided[0];
    const previous = value({ resolved: "<span style=price.22>1</span>", style: "album.row.13" });
    const object = build(mock, previous);
    const before = object.children[0];
    const kept = value({ resolved: "<span style=price.22>2</span>", style: "album.row.13" });

    entry?.adapter.update(object, previous, kept);

    expect(object.children[0]).toBe(before);

    entry?.adapter.update(
      object,
      kept,
      value({ resolved: "<span style=album.row.amount.16>2</span>", style: "album.row.13" })
    );

    expect(before?.destroyed).toBe(true);
    expect(styleOfObject(object.children[0])).toMatchObject({ fontSize: 16 });
  });
});

describe("the display adapter — textIndent (F152)", () => {
  // "1\n1111": the first line is 20 + 6.5 wide, the second 26; the block is 26.5 wide.

  // The bug: the first line starts at the edge though it was measured indented, or every line
  // after a line break is indented too.
  it("starts the first line after the indent and the next lines at the edge, left aligned", () => {
    const mock = looks();
    const object = build(mock, value({ resolved: "1\n1111", style: "card.body", anchor: zero }));

    expect(object.children.map(child => child.x)).toEqual([20, 0]);
  });

  // The bug: a centred first line is centred over the indent, not in the room after it.
  it("centres and right-aligns the first line in the room the indent leaves", () => {
    const mock = looks();
    const wide = build(mock, value({ resolved: "1\n111111", style: "card.centre", anchor: zero }));
    const end = build(mock, value({ resolved: "1\n111111", style: "card.right", anchor: zero }));

    // "1\n111111": the block is 39 wide, the room after the indent 19, the first line's glyph 6.5.
    expect(wide.children.map(child => child.x)).toEqual([26.25, 0]);
    expect(end.children.map(child => child.x)).toEqual([32.5, 0]);
  });
});

describe('the display adapter — a "box" text aligns in its box (F153)', () => {
  // The bug: a centred wrapped text centres on its widest line, off the middle of its box.
  it("centres the lines of a box text in its box when the box is wider than the lines", () => {
    const mock = looks();
    // A glyph is 6.5: at its box of 150 the lines are 136.5 and 32.5 wide.
    const object = build(
      mock,
      value({ resolved: "0000000000 0000000000 00000", style: "card.box", anchor: zero, box: 150 })
    );

    expect(object.children.map(child => textOf(child))).toEqual(["0000000000 0000000000", "00000"]);
    expect(object.children.map(child => child.x)).toEqual([6.75, 58.75]);
  });

  // The bug: every style aligns in the box, or a box text with no box moves.
  it("keeps a text with no box, and a style that wraps at a width of its own, on its widest line", () => {
    const mock = looks();
    const one = build(mock, value({ resolved: "00000", style: "card.box", anchor: zero }));
    const own = build(
      mock,
      value({ resolved: "0000000000 0000000000 00000", style: "card.wrap", anchor: zero, box: 300 })
    );

    expect(one.children.map(child => child.x)).toEqual([0]);
    // At its own wrap of 100: 65, 65 and 32.5 wide, centred on the widest.
    expect(own.children.map(child => child.x)).toEqual([0, 0, 16.25]);
  });

  // The bug: the anchor centres the block on its widest line, so a centred box text moves off.
  it("anchors a box text by its box", () => {
    const mock = looks();
    const object = build(
      mock,
      value({ resolved: "00000", style: "card.box", anchor: { x: 0.5, y: 0 }, box: 100 })
    );

    expect(object.children[0]?.x).toBe(-16.25);
  });
});

/**
 * Puts a label on entity 1, runs the text step, so it keeps the label's layout, and builds the
 * container for that entity, as the renderer does.
 *
 * @param mock - A started plugin whose renderer draws.
 * @param over - The fields of the `Text` the case is about.
 * @returns The container and the value it was built from.
 */
function stepped(
  mock: MockText,
  over: Partial<TextValue>
): { object: FakeObject; shown: TextValue } {
  mock.world.put(1, Text, value(over));
  mock.step();

  const shown = mock.world.read(1, Text) as TextValue;

  return { object: build(mock, shown), shown };
}

describe("the display adapter — the layout the text step kept (F152 verify)", () => {
  // No font is loaded at first: a glyph of `body` is 19.2 px. The fixture font makes "1" 16 and
  // "2" 20, so "12" is 36 wide.

  // The bug: a cache drop that keeps the epoch, so the draw takes the layout the step kept under
  // the old tables and places the runs where the old font put them.
  it("draws the new positions after a cache drop and a change of the tables", () => {
    const mock = drawing();
    const entry = mock.renderer.provided[0];
    const { object, shown } = stepped(mock, { content: "12", anchor: zero });

    expect(mock.state.shown.get(1)?.layout.width).toBeCloseTo(38.4, 5);

    mock.state.tables.set("ui.font-body", parseAdvances(miniFontJson, "ui.font-body"));
    dropLayouts(mock.state);
    entry?.adapter.update(object, shown, { ...shown, anchor: { x: 0.5, y: 0 } });

    expect(object.children[0]?.x).toBe(-18);
  });

  // The bug: the draw lays the string out again though the step kept its layout, and builds a
  // cache key and a layout a frame for every changing label.
  it("draws with the kept layout object while string, style, box and epoch stand", () => {
    const mock = drawing();
    const { object } = stepped(mock, { content: "12", anchor: zero });
    const kept = mock.state.shown.get(1)?.layout;

    // The cache alone loses the layout: only the kept record still holds it.
    mock.state.cache.clear();

    const again = build(mock, mock.world.read(1, Text) as TextValue);

    expect(mock.state.drawn.get(object as unknown as PixiContainer)?.layout).toBe(kept);
    expect(mock.state.drawn.get(again as unknown as PixiContainer)?.layout).toBe(kept);
    expect(mock.state.cache.size).toBe(0);
  });

  // The bug: the kept layout is taken at another box, and a box label keeps the lines of the box
  // it was measured at.
  it("lays a box label out again when only its box moved", () => {
    const mock = drawing();
    const entry = mock.renderer.provided[0];

    boxed(mock);

    const { object, shown } = stepped(mock, {
      content: "11 11 11",
      style: "boxed",
      anchor: zero,
      box: 80
    });

    expect(object.children.map(child => textOf(child))).toEqual(["11", "11", "11"]);

    entry?.adapter.update(object, shown, { ...shown, box: 200 });

    expect(object.children.map(child => textOf(child))).toEqual(["11 11 11"]);
    expect(mock.state.drawn.get(object as unknown as PixiContainer)?.layout).not.toBe(
      mock.state.shown.get(1)?.layout
    );
  });
});
