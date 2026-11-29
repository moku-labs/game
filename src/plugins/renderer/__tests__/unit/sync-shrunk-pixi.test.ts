import * as pixi from "pixi.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHollowClass } from "../../sync/hollow";
import { createSyncState } from "../../sync/state";
import { coverTexture, createTexture, sliceTexture } from "../../sync/textures";
import type { HollowSlice, SliceFrame, SyncCtx } from "../../sync/types";
import type { PixiModule, PixiTexture } from "../../types";

// ---------------------------------------------------------------------------
// Unit test against the real pixi.js module, no GPU (change 2026-11-29-pack-drawn-size, spike P21): a picture the
// packer wrote smaller than its source still answers its source size. The frame is in atlas pixels, `orig` and `trim`
// in source pixels; Pixi takes the quad from `orig`/`trim` and the uvs from the frame. The fake texture of the other
// tests has no `orig` or `trim`, so these run on Pixi's own.
// ---------------------------------------------------------------------------

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** A decoded image as Pixi's `ImageSource` recognizes it, without a browser: 336 x 288. */
class StubBitmap {
  public readonly width = 336;
  public readonly height = 288;

  /** Frees nothing: there are no pixels. */
  public close(): void {
    // A stub has no pixels to free.
  }
}

/**
 * The sync context `createTexture` and `sliceTexture` read: a ready host over the real Pixi module.
 *
 * @returns The context.
 */
function readyHost(): SyncCtx {
  return {
    ctx: { state: { sync: createSyncState({ nineSlice: false }) } },
    deps: { host: { pixi: () => pixi, ready: () => true, mark: () => undefined } }
  } as unknown as SyncCtx;
}

/**
 * An atlas page over a source of its own.
 *
 * @param side - Width and height of the page.
 * @returns The page.
 */
function pageOf(side: number): pixi.Texture {
  return new pixi.Texture({ source: new pixi.TextureSource({ width: side, height: side }) });
}

/**
 * A decoded image of 336 x 288.
 *
 * @returns The image, as `createTexture` takes it.
 */
function bitmap(): ImageBitmap {
  vi.stubGlobal("ImageBitmap", StubBitmap);

  return new StubBitmap() as unknown as ImageBitmap;
}

/** A 1024 x 768 background packed at 384 x 288 (R2: drawn 128, density 3). */
const BACKDROP: SliceFrame = {
  x: 100,
  y: 50,
  width: 384,
  height: 288,
  sourceWidth: 1024,
  sourceHeight: 768
};

/** A 300 x 200 leaf whose visible 256 x 128 source px start at 9, 9, packed at half: 128 x 64 atlas px. */
const SHRUNK_LEAF: SliceFrame = {
  x: 0,
  y: 0,
  width: 128,
  height: 64,
  offsetX: 9,
  offsetY: 9,
  origWidth: 300,
  origHeight: 200,
  sourceWidth: 256,
  sourceHeight: 128
};

describe("T13: a slice packed smaller, untrimmed", () => {
  // Bug: the sprite of a shrunk picture is drawn at the packed size, so every screen loses its layout.
  it("gives Pixi the atlas frame and the source size as orig, and answers the source size", () => {
    const slice = sliceTexture(readyHost(), pageOf(1024), BACKDROP);

    expect(slice.frame).toMatchObject({ x: 100, y: 50, width: 384, height: 288 });
    expect(slice.orig).toMatchObject({ x: 0, y: 0, width: 1024, height: 768 });
    expect(slice.trim).toBeUndefined();
    expect(slice.width).toBe(1024);
    expect(slice.height).toBe(768);
    // The CI pin: Pixi sizes a sprite by `orig`.
    expect(new pixi.Sprite(slice).width).toBe(1024);
  });

  // Bug: a manifest with one of the pair (the parser drops it, a hand-written frame may not) shrinks the sprite on one axis.
  it("leaves a frame with only one of the pair at its frame size", () => {
    const slice = sliceTexture(readyHost(), pageOf(1024), {
      x: 0,
      y: 0,
      width: 384,
      height: 288,
      sourceWidth: 1024
    });

    expect(slice.width).toBe(384);
    expect(slice.height).toBe(288);
  });
});

describe("T14: a slice packed smaller, trimmed", () => {
  // Bug: the trim is the atlas frame, so the visible pixels are drawn at half size in the corner of their original.
  it("gives Pixi the trim in source px and the original as orig", () => {
    const slice = sliceTexture(readyHost(), pageOf(1024), { ...SHRUNK_LEAF, x: 400, y: 300 });

    expect(slice.frame).toMatchObject({ x: 400, y: 300, width: 128, height: 64 });
    expect(slice.trim).toMatchObject({ x: 9, y: 9, width: 256, height: 128 });
    expect(slice.orig).toMatchObject({ x: 0, y: 0, width: 300, height: 200 });
    expect(slice.width).toBe(300);

    const sprite = new pixi.Sprite(slice);

    expect(sprite.visualBounds).toMatchObject({ minX: 9, maxX: 265, minY: 9, maxY: 137 });
  });

  // Bug: the fit check reads the atlas width, so a stale trim that leaves its original passes and draws outside its box.
  it("refuses a trim whose source width leaves its original", () => {
    const sctx = readyHost();

    // 45 + 256 > 300, though 45 + 128 (the atlas width) is inside.
    expect(() => sliceTexture(sctx, pageOf(1024), { ...SHRUNK_LEAF, offsetX: 45 })).toThrow(
      "is outside page"
    );
    expect(() => sliceTexture(sctx, pageOf(1024), { ...SHRUNK_LEAF, offsetY: 73 })).toThrow(
      "is outside page"
    );
    expect(() =>
      sliceTexture(sctx, pageOf(1024), { ...SHRUNK_LEAF, offsetX: 44, offsetY: 72 })
    ).not.toThrow();
  });
});

describe("T15: a loose texture packed smaller", () => {
  // Bug: a loose background the packer shrank is drawn at its packed size.
  it("answers `size` when the image is smaller, over the same source", () => {
    const image = bitmap();
    const sctx = readyHost();
    const texture = createTexture(sctx, image, { size: { width: 672, height: 576 }, drawn: 168 });

    // The limit of the dev warning is per source px: 168 units over the 672 the texture answers.
    expect(sctx.ctx.state.sync.drawnLimits.get(texture)).toBe(0.25);
    expect(texture.width).toBe(672);
    expect(texture.height).toBe(576);
    expect(texture.frame).toMatchObject({ x: 0, y: 0, width: 336, height: 288 });
    expect(texture.source.resource).toBe(image);
    expect(texture.source.destroyed).toBe(false);
    // F129 holds through the wrapper: the source stays out of Pixi's collector.
    expect(texture.source.autoGarbageCollect).toBe(false);
  });

  // Bug: the `size` wrapper and the `nine` wrapper replace each other, so a shrunk panel loses its borders or its size.
  it("keeps the borders of `nine` with `size`", () => {
    const texture = createTexture(readyHost(), bitmap(), {
      nine: [24, 20, 16, 12],
      size: { width: 672, height: 576 }
    });

    expect(texture.width).toBe(672);
    expect(texture.defaultBorders).toMatchObject({ left: 24, top: 20, right: 16, bottom: 12 });
  });

  // Bug: every loose texture gets a wrapper, also one the packer did not shrink.
  it("makes no wrapper for an image of the size", () => {
    const texture = createTexture(readyHost(), bitmap(), { size: { width: 336, height: 288 } });

    expect(texture.width).toBe(336);
    // Pixi's own texture: its `orig` is its frame.
    expect(texture.orig).toBe(texture.frame);
  });

  // Bug: a `size` smaller than the image on one axis still wraps, so the picture is drawn at a size that is not its source's.
  it("makes no wrapper for an image larger than `size` on one axis", () => {
    // The image is 336 x 288: smaller than 672 across, larger than 200 down.
    const texture = createTexture(readyHost(), bitmap(), { size: { width: 672, height: 200 } });

    expect(texture.width).toBe(336);
    expect(texture.height).toBe(288);
    expect(texture.orig).toBe(texture.frame);
  });
});

describe("T16: the cover crop of a texture packed smaller", () => {
  // Bug: the crop in source px is added to the atlas frame one for one: a shrunk background shows the wrong part.
  it("halves the crop's frame on a slice at half, and keeps its orig in source px", () => {
    const sctx = readyHost();
    const shrunk = sliceTexture(sctx, pageOf(1024), { ...BACKDROP, width: 512, height: 384 });
    const twin = sliceTexture(sctx, pageOf(2048), {
      x: 100,
      y: 50,
      width: 1024,
      height: 768
    });
    const crop = { x: 201, y: 100, width: 400, height: 300 };
    const box = { width: 400, height: 300 };
    const small = coverTexture(sctx, 1, "board.bg", shrunk, box, crop).texture;
    const full = coverTexture(sctx, 2, "board.twin", twin, box, crop).texture;

    // Not rounded: 201 source px are 100.5 atlas px.
    expect(small.frame).toMatchObject({ x: 200.5, y: 100, width: 200, height: 150 });
    expect(small.orig).toMatchObject({ x: 0, y: 0, width: 400, height: 300 });
    expect(small.width).toBe(full.width);
    expect(small.height).toBe(full.height);
    // The unshrunk twin: today's numbers exactly, its orig its frame.
    expect(full.frame).toMatchObject({ x: 301, y: 150, width: 400, height: 300 });
    expect(full.orig).toBe(full.frame);
  });

  // Bug: a loose texture made with `size` is cropped as if its image were full size.
  it("scales the crop of a loose texture made with `size`", () => {
    const sctx = readyHost();
    const loose = createTexture(sctx, bitmap(), { size: { width: 672, height: 576 } });
    const { texture } = coverTexture(
      sctx,
      1,
      "board.bg",
      loose,
      { width: 300, height: 200 },
      { x: 100, y: 50, width: 300, height: 200 }
    );

    expect(texture.frame).toMatchObject({ x: 50, y: 25, width: 150, height: 100 });
    expect(texture.width).toBe(300);
    expect(texture.height).toBe(200);
  });

  // Bug: the offsets inside the trim are not scaled, so a shrunk trimmed picture's crop slides.
  it("scales the frame of a trimmed crop and keeps its trim and orig in source px", () => {
    const sctx = readyHost();
    const page = pageOf(1024);
    const trimmed = { x: 500, y: 300, offsetX: 10, offsetY: 20, origWidth: 100, origHeight: 100 };
    const shrunk = sliceTexture(sctx, page, {
      ...trimmed,
      width: 40,
      height: 30,
      sourceWidth: 80,
      sourceHeight: 60
    });
    const twin = sliceTexture(sctx, page, { ...trimmed, width: 80, height: 60 });
    const box = { width: 100, height: 40 };
    const crop = { x: 0, y: 30, width: 100, height: 40 };
    const small = coverTexture(sctx, 1, "board.bg", shrunk, box, crop).texture;
    const full = coverTexture(sctx, 2, "board.twin", twin, box, crop).texture;

    expect(small.frame).toMatchObject({ x: 500, y: 305, width: 40, height: 20 });
    expect(small.trim).toMatchObject({ x: 10, y: 0, width: 80, height: 40 });
    expect(small.orig).toMatchObject({ x: 0, y: 0, width: 100, height: 40 });
    // The twin of the worked example (F198), unchanged.
    expect(full.frame).toMatchObject({ x: 500, y: 310, width: 80, height: 40 });
    expect(full.trim).toMatchObject(small.trim ?? {});
    expect(full.orig).toMatchObject(small.orig);

    // A crop that starts inside the trim on both axes: 10 source px in across and down are 5 atlas px.
    const inner = { width: 60, height: 40 };
    const deep = { x: 20, y: 30, width: 60, height: 40 };
    const smallInner = coverTexture(sctx, 3, "board.bg", shrunk, inner, deep).texture;
    const fullInner = coverTexture(sctx, 4, "board.twin", twin, inner, deep).texture;

    expect(smallInner.frame).toMatchObject({ x: 505, y: 305, width: 30, height: 20 });
    expect(fullInner.frame).toMatchObject({ x: 510, y: 310, width: 60, height: 40 });
    expect(smallInner.trim).toMatchObject({ x: 0, y: 0, width: 60, height: 40 });
  });
});

/** The class of the rim-only nine-slice over the real Pixi module. */
const Hollow = createHollowClass(pixi as unknown as PixiModule);

/**
 * A hollow panel of 600 x 320 cut 48, 40, 32, 24, written as `views.ts` writes one.
 *
 * @param texture - The texture.
 * @returns The uvs of its mesh.
 */
function hollowUvs(texture: PixiTexture): number[] {
  const panel: HollowSlice = new Hollow(pixi.Texture.WHITE as unknown as PixiTexture);

  panel.texture = texture;
  panel.leftWidth = 48;
  panel.topHeight = 40;
  panel.rightWidth = 32;
  panel.bottomHeight = 24;
  panel.width = 600;
  panel.height = 320;

  return [...(panel as unknown as pixi.Mesh).geometry.uvs];
}

describe("T17: a hollow nine-slice of a texture packed smaller", () => {
  // Bug: the hollow mesh cuts its rim in atlas px, so a shrunk panel's corners are cut at twice the border.
  it("cuts the same uvs as the same texture unshrunk", () => {
    const sctx = readyHost();
    const shrunk = sliceTexture(sctx, pageOf(1024), {
      x: 0,
      y: 0,
      width: 100,
      height: 50,
      sourceWidth: 200,
      sourceHeight: 100
    });
    const twin = new pixi.Texture({ source: new pixi.TextureSource({ width: 200, height: 100 }) });

    expect(hollowUvs(shrunk as unknown as PixiTexture)).toEqual(
      hollowUvs(twin as unknown as PixiTexture)
    );
  });

  // Bug: the trim of a shrunk frame is in atlas px, so the rim's uvs land inside the visible pixels.
  it("cuts the same uvs for a trimmed frame packed at half", () => {
    const sctx = readyHost();
    const trimmed = { x: 0, y: 0, offsetX: 10, offsetY: 5, origWidth: 200, origHeight: 100 };
    const shrunk = sliceTexture(sctx, pageOf(1024), {
      ...trimmed,
      width: 90,
      height: 45,
      sourceWidth: 180,
      sourceHeight: 90
    });
    const twin = sliceTexture(sctx, pageOf(1024), { ...trimmed, width: 180, height: 90 });

    expect(hollowUvs(shrunk as unknown as PixiTexture)).toEqual(
      hollowUvs(twin as unknown as PixiTexture)
    );
  });
});
