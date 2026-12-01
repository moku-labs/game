import { describe, expect, it } from "vitest";
import { Sprite } from "../../../renderer/components";
import { Text } from "../../../text/components";
import type { Element } from "../../jsx/types";
import { restTransform } from "../../layout/motion";
import { fitInto } from "../../layout/solve";
import type { KeptFields } from "../../layout/types";
import {
  fieldsLeftAlone,
  fitScaleOf,
  keptMovedPatch,
  samePose,
  scaleByFits,
  visualOf,
  visualRectOf
} from "../../visual";

/**
 * Builds the smallest element the visual helpers read.
 *
 * @param patch - What to change about it.
 * @returns The element.
 */
function elementOf(patch: Partial<Element> = {}): Element {
  return {
    entity: 1,
    identity: "0|row@0|row",
    type: "row",
    key: "bar",
    parentType: undefined,
    root: 0,
    node: { type: "row", props: {}, children: [] },
    style: {},
    is: {
      pressed: false,
      hover: false,
      focus: false,
      disabled: false,
      active: false,
      selected: false,
      covered: false
    },
    rect: { x: 0, y: 0, w: 200, h: 100 },
    previous: { x: 0, y: 0, w: 0, h: 0 },
    moved: false,
    fit: 1,
    rest: { x: 0, y: 0, rotation: 0, scale: 1, pivot: { x: 0, y: 0 } },
    handles: [],
    loop: undefined,
    motion: undefined,
    parent: undefined,
    children: [],
    instance: undefined,
    live: false,
    entered: false,
    dropKey: undefined,
    extras: new Map(),
    extraHandles: new Map(),
    warnedOwned: new Set(),
    warned: new Set(),
    index: 0,
    cause: "change",
    rebuilds: 0,
    scrolledIn: false,
    ...patch
  };
}

// ─── the visual component of an element ───────────────────────

/**
 * The alpha of the sprite of an image with a style, laid out at a size.
 *
 * @param style - The resolved style.
 * @param w - The laid-out width.
 * @param h - The laid-out height.
 * @returns The alpha written into its `Sprite`.
 */
function imageAlpha(style: Element["style"], w: number, h: number): number | undefined {
  const value = visualOf(
    elementOf({
      type: "image",
      style,
      rect: { x: 0, y: 0, w, h },
      node: { type: "image", props: { texture: "ui.rim" }, children: [] }
    })
  )[0]?.value;

  return typeof value === "object" ? (value as { alpha?: number }).alpha : undefined;
}

describe("visualOf", () => {
  it("draws the nine-slice of the style on any tag, at the rect, with alpha and tint", () => {
    for (const type of ["button", "row", "stack", "panel"]) {
      const [value] = visualOf(
        elementOf({ type, style: { nineSlice: "ui.card", alpha: 0.5, tint: 0x80_80_80 } })
      );

      expect(value?.type.componentName).toBe("NineSlice");
      expect(value?.value).toEqual({
        texture: "ui.card",
        width: 200,
        height: 100,
        alpha: 0.5,
        tint: 0x80_80_80,
        debug: false,
        clip: false
      });
    }
  });

  it("clips a text field drawn with a nine-slice to its slices", () => {
    const [field] = visualOf(elementOf({ type: "input", style: { nineSlice: "ui.field" } }));

    expect(field?.type.componentName).toBe("NineSlice");
    expect(field?.value).toMatchObject({
      texture: "ui.field",
      width: 200,
      height: 100,
      clip: true
    });
  });

  it("passes debug of the style into the nine-slice, so the renderer outlines its slices", () => {
    const [outlined] = visualOf(elementOf({ style: { nineSlice: "ui.card", debug: true } }));
    const [plain] = visualOf(elementOf({ style: { nineSlice: "ui.card" } }));

    expect(outlined?.value).toMatchObject({ texture: "ui.card", debug: true });
    expect(plain?.value).toMatchObject({ debug: false });
  });

  // Bug: `blend` of the style reaches neither the Sprite of an image nor the NineSlice of a panel
  // (or only one of the two), so a glow is drawn as a plain quad that covers what is under it.
  it("writes the blend of the style into the Sprite of an image and the NineSlice of a panel", () => {
    const [glow] = visualOf(
      elementOf({
        type: "image",
        style: { blend: "screen", alpha: 0.8 },
        node: { type: "image", props: { texture: "art.glow" }, children: [] }
      })
    );
    const [halo] = visualOf(
      elementOf({ type: "stack", style: { nineSlice: "glass.frost", blend: "add" } })
    );

    expect(glow?.type.componentName).toBe("Sprite");
    expect(glow?.value).toMatchObject({ texture: "art.glow", alpha: 0.8, blend: "screen" });
    expect(halo?.type.componentName).toBe("NineSlice");
    expect(halo?.value).toMatchObject({ texture: "glass.frost", blend: "add" });
  });

  // Bug: an image hidden by a size of 0 the layout did not give it (its style states none, a
  // game's system sizes its sprite), or shown at its texture's size when its edges squeeze it to 0.
  it("puts an image at alpha 0 only on an axis its style sizes and the layout makes 0", () => {
    const edges = { position: "absolute", left: 20, right: 20, top: 0, bottom: 0 } as const;

    expect(imageAlpha({ position: "absolute", left: 0, top: 0, alpha: 0.5 }, 0, 0)).toBe(0.5);
    expect(imageAlpha(edges, 0, 0)).toBe(0);
    expect(imageAlpha({ ...edges, alpha: 0.5 }, 40, 8)).toBe(0.5);
    expect(imageAlpha({ left: 20, right: 20, height: 8 }, 0, 8)).toBe(1);
    // One axis stated by its edges alone: that axis decides.
    expect(imageAlpha({ position: "absolute", left: 0, top: 0, bottom: 0 }, 40, 0)).toBe(0);
    expect(imageAlpha({ position: "absolute", top: 0, left: 0, right: 0 }, 0, 40)).toBe(0);
    expect(imageAlpha({ position: "absolute", left: 0, top: 0, bottom: 0 }, 0, 40)).toBe(1);
  });

  // Bug F111 (W1): ui wrote the laid-out 0 by 0 over the size a game's system gave a self-sized image whenever it wrote
  // the element again; or it stops writing the size of an image the layout sizes (a flex child, a stated size).
  it("leaves alone only the size of a sprite its style does not state and the layout left at 0", () => {
    const image = (style: Element["style"], w: number, h: number) =>
      elementOf({
        type: "image",
        style,
        rect: { x: 0, y: 0, w, h },
        node: { type: "image", props: { texture: "ui.rim" }, children: [] }
      });

    expect(
      fieldsLeftAlone(image({ position: "absolute", left: 0, top: 0 }, 0, 0), Sprite, [])
    ).toEqual(["width", "height"]);
    expect(fieldsLeftAlone(image({ grow: 1 }, 300, 0), Sprite, [])).toEqual(["height"]);
    expect(fieldsLeftAlone(image({ grow: 1 }, 300, 120), Sprite, [])).toEqual([]);
    expect(fieldsLeftAlone(image({ width: 40, height: 40 }, 0, 0), Sprite, [])).toEqual([]);
    expect(fieldsLeftAlone(image({}, 0, 0), Text, ["resolved"])).toEqual(["resolved"]);
    expect(fieldsLeftAlone(elementOf({ type: "stack" }), Sprite, [])).toEqual([]);
  });

  it("sizes an image to its rect with the fit of its prop, contain by default", () => {
    const contained = visualOf(
      elementOf({
        type: "image",
        node: { type: "image", props: { texture: "ui.coin" }, children: [] }
      })
    )[0];
    const covered = visualOf(
      elementOf({
        type: "icon",
        style: { tint: 0x11_22_33 },
        node: { type: "icon", props: { name: "ui.gear", fit: "cover" }, children: [] }
      })
    )[0];

    expect(contained?.value).toMatchObject({
      texture: "ui.coin",
      width: 200,
      height: 100,
      fit: "contain"
    });
    expect(covered?.value).toMatchObject({ texture: "ui.gear", fit: "cover", tint: 0x11_22_33 });
  });

  it("clips a scroll container and an element with overflow hidden, with no nine-slice", () => {
    const hidden = visualOf(elementOf({ style: { overflow: "hidden", nineSlice: "ui.card" } }))[0];
    const scroll = visualOf(elementOf({ type: "scroll" }))[0];
    const plain = visualOf(elementOf())[0];

    expect(hidden?.type.componentName).toBe("Shape");
    expect(hidden?.value).toMatchObject({ clip: true, w: 200, h: 100 });
    expect(scroll?.value).toMatchObject({ clip: true });
    expect(plain?.value).toMatchObject({ clip: false, fillAlpha: 0, strokeWidth: 0 });
  });

  it("draws nothing for a container without fill or stroke, and keeps its alpha for its children", () => {
    // The alpha of an entity fades its children too, so an alpha of 0 would hide them.
    const plain = visualOf(elementOf({ type: "column" }))[0];
    const faded = visualOf(elementOf({ type: "row", style: { alpha: 0.5 } }))[0];
    // A width with no stroke colour strokes nothing on a container, as before.
    const widthOnly = visualOf(elementOf({ type: "stack", style: { strokeWidth: 4 } }))[0];

    expect(plain?.value).toMatchObject({ alpha: 1, fillAlpha: 0, strokeWidth: 0 });
    expect(faded?.value).toMatchObject({ alpha: 0.5, fillAlpha: 0, strokeWidth: 0 });
    expect(widthOnly?.value).toMatchObject({ alpha: 1, fillAlpha: 0, strokeWidth: 0 });
  });

  it("paints nothing inside a style with no fill: a ring, a frame, a bare button", () => {
    const ring = visualOf(
      elementOf({ type: "button", style: { stroke: 0xff_c2_33, strokeWidth: 6 } })
    )[0];
    const framed = visualOf(elementOf({ style: { stroke: 0xff_c2_33 } }))[0];
    const filled = visualOf(
      elementOf({ type: "button", style: { fill: 0x10_20_30, stroke: 0xff_c2_33 } })
    )[0];
    const plain = visualOf(elementOf({ type: "button" }))[0];

    expect(ring?.value).toMatchObject({
      fillAlpha: 0,
      alpha: 1,
      stroke: 0xff_c2_33,
      strokeWidth: 6
    });
    expect(framed?.value).toMatchObject({ fillAlpha: 0, alpha: 1 });
    expect(filled?.value).toMatchObject({ fillAlpha: 1, fill: 0x10_20_30 });
    // A text link is a button with no fill: its label is all it shows, never a white box.
    expect(plain?.value).toMatchObject({ fillAlpha: 0, alpha: 1 });
  });
});

// ─── the rest transform ───────────────────────────────────────

/**
 * A text element with one content.
 *
 * @param content - What it says.
 * @param patch - What else to change about it.
 * @returns The element.
 */
function textOf(content: string, patch: Partial<Element> = {}): Element {
  return elementOf({
    type: "text",
    node: { type: "text", props: { content }, children: [] },
    ...patch
  });
}

describe("the kept Text of a text no change.Text hook watches", () => {
  // Bug caught: the value written in place differs from what `Text({ ... })` builds, in a field or in its order.
  it("holds the fields and the order Text builds", () => {
    const [value] = visualOf(textOf("Set 1 of 15"));
    const built = Text({
      content: "Set 1 of 15",
      style: "body",
      bind: undefined,
      anchor: { x: 0, y: 0 }
    });

    expect(value?.type).toBe(Text);
    expect(value?.value).toEqual(built.value);
    expect(Object.keys(value?.value ?? {})).toEqual(Object.keys(built.value));
  });

  // Bug caught: a turn of the album builds the title's value again, or the kept one keeps the content before.
  it("hands out the same list with the new content at the next call", () => {
    const element = textOf("Set 1 of 15");
    const first = visualOf(element);

    element.node = { type: "text", props: { content: "Set 2 of 15" }, children: [] };

    const second = visualOf(element);

    expect(second).toBe(first);
    expect(second[0]?.value).toMatchObject({ content: "Set 2 of 15" });
  });

  // Bug caught (F251): the alpha of a text's style left out, so the text drew at full strength.
  it("carries the alpha of the style, and 1 again once the style drops it", () => {
    const element = textOf("Faded", { style: { alpha: 0.4 } });

    expect(visualOf(element)[0]?.value).toMatchObject({ alpha: 0.4 });

    element.style = {};

    expect(visualOf(element)[0]?.value).toMatchObject({ alpha: 1 });
  });

  // Bug caught (F251): a text watched by a `change.Text` hook built its Text with no alpha, so the hook never saw one.
  it("gives the alpha of the style to the Text a change.Text hook reads", () => {
    const element = textOf("Faded", {
      style: { alpha: 0.4 },
      motion: { change: { Text: () => undefined } } as unknown as Element["motion"]
    });

    expect(visualOf(element)[0]?.value).toMatchObject({ alpha: 0.4 });
  });

  // Bug caught: the box of a text that wrapped at its box, or the 0 of one that wrapped once, left out of the kept value.
  it("carries the laid-out width of a text that wraps at its box, and 0 once it fits", () => {
    const element = textOf("A long line", { measuredWidth: 150 });

    expect(visualOf(element)[0]?.value).toMatchObject({ box: 200 });
    expect(element.boxed).toBe(true);

    element.measuredWidth = undefined;

    expect(visualOf(element)[0]?.value).toMatchObject({ box: 0 });
  });
});

describe("restTransform", () => {
  const rect = { x: 40, y: 80, w: 100, h: 60 };
  const parent = { x: 10, y: 20, w: 500, h: 500 };

  it("turns around the centre by default and keeps the unscaled pose", () => {
    expect(restTransform(rect, parent, {}, 1)).toEqual({
      x: 30 + 50,
      y: 60 + 30,
      rotation: 0,
      scale: 1,
      pivot: { x: 50, y: 30 }
    });
  });

  it("keeps the top-left corner as the pivot for origin topLeft, as before delta 4", () => {
    expect(restTransform(rect, undefined, { origin: "topLeft" }, 1)).toEqual({
      x: 40,
      y: 80,
      rotation: 0,
      scale: 1,
      pivot: { x: 0, y: 0 }
    });
  });

  it("takes the top and a point in fractions of the box as the origin", () => {
    expect(restTransform(rect, parent, { origin: "top" }, 1).pivot).toEqual({ x: 50, y: 0 });
    expect(restTransform(rect, parent, { origin: { x: 0.25, y: 1 } }, 1).pivot).toEqual({
      x: 25,
      y: 60
    });
  });

  it("hangs the pivot above the box for a negative origin y and keeps the box on its rect", () => {
    const pose = restTransform(rect, parent, { origin: { x: 0.5, y: -0.5 } }, 1);

    // The rope anchor of a popup: half the height above the top edge, in the middle.
    expect(pose).toEqual({ x: 80, y: 30, rotation: 0, scale: 1, pivot: { x: 50, y: -30 } });
    // The unscaled box still sits on its rect, relative to the parent: (30, 60).
    expect({ x: pose.x - pose.pivot.x, y: pose.y - pose.pivot.y }).toEqual({ x: 30, y: 60 });
  });

  it("adds the offsets and the scale of the style", () => {
    expect(restTransform(rect, parent, { offsetX: 4, offsetY: -8, scale: 1.2 }, 1)).toEqual({
      x: 30 + 50 + 4,
      y: 60 + 30 - 8,
      rotation: 0,
      scale: 1.2,
      pivot: { x: 50, y: 30 }
    });
  });

  it("scales a fitted element about its centre, whatever its origin", () => {
    const pose = restTransform(rect, parent, { origin: "top", offsetY: 10 }, 0.5);

    expect(pose.scale).toBe(0.5);
    expect(pose.pivot).toEqual({ x: 50, y: 0 });
    // The centre of the box lands where it would at fit 1: the local centre (80, 90).
    const centre = {
      x: pose.x + pose.scale * (50 - pose.pivot.x),
      y: pose.y + pose.scale * (30 - pose.pivot.y)
    };

    expect(centre.x).toBe(80);
    // The offset of the style is in the element's own units, so it shrinks with the fit.
    expect(centre.y).toBe(90 + 5);
  });
});

// ─── fit contain ──────────────────────────────────────────────

describe("fitInto", () => {
  it("centres a box in the content box and scales it to fit", () => {
    expect(fitInto({ x: 20, y: 320, w: 1040, h: 776 }, 970, 970)).toEqual({
      rect: { x: 55, y: 320 + (776 - 970) / 2, w: 970, h: 970 },
      fit: 776 / 970
    });
  });

  it("never scales up", () => {
    expect(fitInto({ x: 0, y: 0, w: 2000, h: 2000 }, 970, 970).fit).toBe(1);
  });

  it("answers scale 1 for an empty box and 0 for a content box with no room", () => {
    expect(fitInto({ x: 0, y: 0, w: 100, h: 100 }, 0, 0).fit).toBe(1);
    expect(fitInto({ x: 0, y: 0, w: -10, h: 100 }, 50, 50).fit).toBe(0);
  });
});

describe("fitScaleOf and visualRectOf", () => {
  const slot = elementOf({ entity: 1, rect: { x: 0, y: 300, w: 1080, h: 800 } });
  const board = elementOf({
    entity: 2,
    parent: 1,
    rect: { x: 55, y: 215, w: 970, h: 970 },
    fit: 0.8
  });
  const cell = elementOf({
    entity: 3,
    parent: 2,
    rect: { x: 155, y: 315, w: 140, h: 140 }
  });
  const elements = new Map([
    [1, slot],
    [2, board],
    [3, cell]
  ]);
  const lookup = (entity: number): Element | undefined => elements.get(entity);

  it("multiplies the fit scales of the element and its ancestors", () => {
    expect(fitScaleOf(cell, lookup)).toBe(0.8);
    expect(fitScaleOf(board, lookup)).toBe(0.8);
    expect(fitScaleOf(slot, lookup)).toBe(1);
  });

  it("maps a natural rect to where it is drawn, about the centre of every fitted ancestor", () => {
    const centre = { x: 55 + 485, y: 215 + 485 };

    expect(visualRectOf(cell, lookup)).toEqual({
      x: centre.x + 0.8 * (155 - centre.x),
      y: centre.y + 0.8 * (315 - centre.y),
      w: 140 * 0.8,
      h: 140 * 0.8
    });
    expect(visualRectOf(slot, lookup)).toEqual(slot.rect);
  });
});

describe("scaleByFits", () => {
  it("scales a rect about the centre of every fitted link, nearest first", () => {
    const rect = { x: 0, y: 0, w: 100, h: 100 };
    const chain = [
      { rect, fit: 0.5 },
      { rect: { x: 0, y: 0, w: 200, h: 200 }, fit: 0.5 }
    ];

    expect(scaleByFits(rect, chain)).toEqual({ x: 62.5, y: 62.5, w: 25, h: 25 });
  });

  it("returns a copy of the rect when no link fits", () => {
    const rect = { x: 10, y: 20, w: 30, h: 40 };
    const drawn = scaleByFits(rect, [{ rect, fit: 1 }]);

    expect(drawn).toEqual(rect);
    expect(drawn).not.toBe(rect);
  });
});

describe("samePose", () => {
  it("compares every field of two transforms, the pivot included", () => {
    const pose = { x: 1, y: 2, rotation: 0, scale: 1, pivot: { x: 3, y: 4 } };

    expect(samePose(pose, { ...pose, pivot: { x: 3, y: 4 } })).toBe(true);
    expect(samePose(pose, { ...pose, pivot: { x: 3, y: 5 } })).toBe(false);
    expect(samePose(pose, { ...pose, scale: 2 })).toBe(false);
  });
});

// ─── delta 6: rotation, triangle and dash ─────────────────────

describe("the delta 6 looks", () => {
  it("writes the rotation into the rest pose around the origin of the style", () => {
    expect(
      restTransform({ x: 0, y: 0, w: 200, h: 80 }, undefined, { rotation: -0.026, origin: "top" })
    ).toEqual({ x: 100, y: 0, rotation: -0.026, scale: 1, pivot: { x: 100, y: 0 } });
    // Around the centre by default: the pivot lands where the unturned centre was.
    expect(
      restTransform(
        { x: 40, y: 80, w: 100, h: 60 },
        { x: 10, y: 20, w: 500, h: 500 },
        {
          rotation: 0.5
        }
      )
    ).toEqual({ x: 80, y: 90, rotation: 0.5, scale: 1, pivot: { x: 50, y: 30 } });
  });

  it("passes the shape and the dash of the style to the rectangle", () => {
    const [triangle] = visualOf(
      elementOf({
        type: "button",
        style: { shape: "triangle", fill: 0xff_fb_e8, stroke: 0x3a_22_12, strokeWidth: 4, dash: 10 }
      })
    );

    expect(triangle?.value).toMatchObject({ kind: "triangle", dash: 10, fillAlpha: 1, w: 200 });

    const [plain] = visualOf(elementOf({ type: "button", style: { fill: 1 } }));

    expect(plain?.value).toMatchObject({ kind: "rect", dash: 0 });
  });
});

describe("keptMovedPatch (F249)", () => {
  /** The Sprite of an image a move writes: every field `visualOf` builds. */
  const sprite = { texture: "ui.coin", tint: 0xff_ff_ff, alpha: 0, width: 40, height: 0 };

  it("leaves out a rect field the layout leaves alone", () => {
    // Bug caught (F111 on a move): an image whose style states no height, sized by a game's system,
    // goes back to 0 by 0, drawn at its texture's size, each time a solve moves it.
    const cache = new Map<string, KeptFields>();

    expect(keptMovedPatch(cache, "Sprite", sprite, ["width", "height"], ["height"])).toEqual({
      width: 40
    });
  });

  it("drops the alpha it wrote while the image was sized to nothing", () => {
    // Bug caught: the kept record of a hidden image keeps `alpha`, so every later move writes the
    // style's alpha over the one a motion raised (F249 again, once the print was empty).
    const cache = new Map<string, KeptFields>();

    keptMovedPatch(cache, "Sprite", sprite, ["width", "height", "alpha"], []);

    expect(keptMovedPatch(cache, "Sprite", sprite, ["width", "height"], [])).toEqual({
      width: 40,
      height: 0
    });
  });
});
