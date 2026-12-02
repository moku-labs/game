import { describe, expect, it } from "vitest";
import { NineSlice, Sprite, sprite, Transform } from "../../components";

describe("renderer components", () => {
  it("gives Transform the reference-space defaults, turning around its own origin", () => {
    expect(Transform().value).toEqual({
      x: 0,
      y: 0,
      rotation: 0,
      scale: 1,
      pivot: { x: 0, y: 0 }
    });
    expect(Transform.componentName).toBe("Transform");
  });

  // Bug (demos merge-game, ticktoe): a default `hollow: false` showed in every game's describe, so every baseline changed.
  it("gives NineSlice a zero size, full alpha, a white tint, no debug outline, no clip and no hollow field", () => {
    expect(NineSlice().value).toStrictEqual({
      texture: "",
      width: 0,
      height: 0,
      alpha: 1,
      tint: 0xff_ff_ff,
      debug: false,
      clip: false
    });
  });

  it("builds a sprite and a transform from one call", () => {
    const [visual, place] = sprite({ texture: "board.cell", at: { x: 540, y: 300 } });

    expect(visual.type).toBe(Sprite);
    expect(visual.value).toEqual({
      texture: "board.cell",
      tint: 0xff_ff_ff,
      alpha: 1,
      anchor: { x: 0.5, y: 0.5 },
      width: 0,
      height: 0,
      fit: "fill"
    });
    expect(place.type).toBe(Transform);
    expect(place.value).toEqual({ x: 540, y: 300, rotation: 0, scale: 1, pivot: { x: 0, y: 0 } });
  });

  it("takes the four optional values of sprite() over the defaults", () => {
    const [visual, place] = sprite({
      texture: "board.item",
      at: { x: 10, y: 20 },
      tint: 0xff_00_00,
      alpha: 0.5,
      anchor: { x: 0, y: 1 },
      scale: 2
    });

    expect(visual.value.tint).toBe(0xff_00_00);
    expect(visual.value.alpha).toBe(0.5);
    expect(visual.value.anchor).toEqual({ x: 0, y: 1 });
    expect(place.value.scale).toBe(2);
  });
});
