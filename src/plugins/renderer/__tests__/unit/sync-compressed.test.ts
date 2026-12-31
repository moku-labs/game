import * as pixi from "pixi.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { destroyTexture } from "../../sync/going";
import { releaseStep } from "../../sync/release";
import { createSyncState } from "../../sync/state";
import { createCompressed } from "../../sync/textures";
import type { CompressedFile, SyncCtx } from "../../sync/types";

// ---------------------------------------------------------------------------
// A large picture as ASTC 4x4 blocks (2026-11-29-astc-large-art, R1 and R2): the texture is Pixi's own
// `CompressedSource`, which Pixi 8.22 uploads as it is, and its level bytes leave the heap after the upload. Real
// pixi.js module, no GPU: the host says which sources Pixi has on the GPU.
// ---------------------------------------------------------------------------

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/**
 * A sync context over the real Pixi module, on a device that draws; `uploaded` holds what Pixi has on the GPU and
 * `marked` what `sync` marked, by kind.
 *
 * @param ready - Whether the device draws.
 * @returns The context, the set of uploaded sources and the marks.
 */
function drawing(ready = true): {
  sctx: SyncCtx;
  uploaded: Set<pixi.TextureSource>;
  marked: Map<pixi.TextureSource, string>;
} {
  const uploaded = new Set<pixi.TextureSource>();
  const marked = new Map<pixi.TextureSource, string>();
  const sctx = {
    ctx: { state: { sync: createSyncState({ nineSlice: false }) } },
    deps: {
      host: {
        pixi: () => pixi,
        ready: () => ready,
        onGpu: (source: pixi.TextureSource) => uploaded.has(source),
        mark: (source: pixi.TextureSource, kind: string) => marked.set(source, kind)
      }
    }
  } as unknown as SyncCtx;

  return { sctx, uploaded, marked };
}

/**
 * The file of the spec's worked example: 703 x 701 pixels padded to 704 x 704, with the first two levels.
 *
 * @returns The file, each level filled with its own byte.
 */
function paddedFile(): CompressedFile {
  return {
    width: 704,
    height: 704,
    levels: [new Uint8Array(8).fill(1), new Uint8Array(4).fill(2)],
    frameWidth: 703,
    frameHeight: 701
  };
}

describe("createCompressed", () => {
  // Bug: the format, the premultiplied alpha or the padded size is wrong, so Pixi uploads the blocks as another
  // format (garbage colours), blends the edges twice, or sizes the GPU texture to the content (WebGPU refuses it).
  it("makes a Pixi CompressedSource of astc-4x4-unorm at the padded size, premultiplied, one mip level a level", () => {
    const { sctx } = drawing();
    const file = paddedFile();
    const texture = createCompressed(sctx, file);
    const source = texture.source;

    expect(source).toBeInstanceOf(pixi.CompressedSource);
    expect(source.uploadMethodId).toBe("compressed");
    expect(source.format).toBe("astc-4x4-unorm");
    expect(source.pixelWidth).toBe(704);
    expect(source.pixelHeight).toBe(704);
    expect(source.alphaMode).toBe("premultiplied-alpha");
    expect(source.mipLevelCount).toBe(2);
    expect(source.resource).toEqual(file.levels);
  });

  // Bug: the texture draws the padded 704 x 704, so the repeated edge column and row show beside the picture.
  it("draws the content frame, not the padded level", () => {
    const { sctx } = drawing();
    const texture = createCompressed(sctx, paddedFile());

    expect(texture.frame).toMatchObject({ x: 0, y: 0, width: 703, height: 701 });
    expect(texture.width).toBe(703);
    expect(texture.height).toBe(701);
  });

  // Bug: the art lands in `other` of stats().textureMbSplit, and the collector takes it off the GPU a minute later.
  it("marks the source as art and keeps Pixi's collector off it", () => {
    const { sctx, marked } = drawing();
    const texture = createCompressed(sctx, paddedFile());

    expect(marked.get(texture.source)).toBe("art");
    expect(texture.source.autoGarbageCollect).toBe(false);
  });

  // Bug: `nine` on a compressed texture drops the frame (a wrapper made over the source alone shows the padded level).
  it("keeps the content frame under the nine-slice borders", () => {
    const { sctx } = drawing();
    const texture = createCompressed(sctx, paddedFile(), { nine: [12, 10, 8, 6] });

    expect(texture.defaultBorders).toEqual({ left: 12, top: 10, right: 8, bottom: 6 });
    expect(texture.frame).toMatchObject({ x: 0, y: 0, width: 703, height: 701 });
    expect(texture.source).toBeInstanceOf(pixi.CompressedSource);
  });

  // Bug: a picture drawn-size shrank answers the encoded size, so every sprite of it is drawn 2.7 times too small.
  it.each([
    ["plain", undefined],
    ["with nine", [1, 2, 3, 4] as const]
  ])("answers the source size of a shrunk picture, over its small frame (%s)", (_name, nine) => {
    const { sctx } = drawing();
    const texture = createCompressed(
      sctx,
      { width: 600, height: 452, levels: [new Uint8Array(4)], frameWidth: 600, frameHeight: 450 },
      { size: { width: 1600, height: 1200 }, ...(nine === undefined ? {} : { nine }) }
    );

    expect(texture.width).toBe(1600);
    expect(texture.height).toBe(1200);
    expect(texture.frame).toMatchObject({ x: 0, y: 0, width: 600, height: 450 });
  });

  // Bug: a size smaller than the content (a stale manifest) shrinks the texture away from its frame.
  it("ignores a size that is not larger than the content", () => {
    const { sctx } = drawing();
    const texture = createCompressed(
      sctx,
      { width: 8, height: 8, levels: [new Uint8Array(4)], frameWidth: 8, frameHeight: 8 },
      { size: { width: 4, height: 4 } }
    );

    expect(texture.width).toBe(8);
    expect(texture.height).toBe(8);
  });

  // Bug: a compressed picture escapes the dev warning of the drawn size (it notes nothing for its texture).
  it("notes the units per source pixel for the drawn-size warning, from the size it answers", () => {
    const { sctx } = drawing();
    const texture = createCompressed(
      sctx,
      { width: 600, height: 452, levels: [new Uint8Array(4)], frameWidth: 600, frameHeight: 450 },
      { size: { width: 1600, height: 1200 }, drawn: 800 }
    );

    expect(sctx.ctx.state.sync.drawnLimits.get(texture)).toBe(800 / 1600);
  });

  // Bug: a texture made while the device is lost is lost with it, and nobody is told.
  it("refuses to make a texture while the renderer does not draw", () => {
    const { sctx } = drawing(false);

    expect(() => createCompressed(sctx, paddedFile())).toThrow(
      "[game] renderer.sync.textures.createCompressed needs a ready renderer."
    );
  });
});

describe("freeing the level bytes after the upload (R2)", () => {
  // Bug: the blocks of a 2048 x 1024 picture (2 MB) stay on the heap next to the GPU copy for the life of the texture.
  it("replaces the levels by zero-length arrays of the same count once Pixi has the source on the GPU", () => {
    const { sctx, uploaded } = drawing();
    const file = paddedFile();
    const texture = createCompressed(sctx, file);
    const release = sctx.ctx.state.sync.release;

    // Before: the bytes, and nothing counted as freed.
    expect(texture.source.resource).toEqual(file.levels);
    expect(release.freed.size).toBe(0);

    uploaded.add(texture.source);
    releaseStep(sctx);

    const after = texture.source.resource as Uint8Array[];

    expect(after).toHaveLength(2);
    expect(after.map(level => level.length)).toEqual([0, 0]);
    // The texture keeps its size and its level count: only what a later upload reads changed.
    expect(texture.source.pixelWidth).toBe(704);
    expect(texture.source.mipLevelCount).toBe(2);
    // The caller's own array is not written into.
    expect(file.levels.map(level => level.length)).toEqual([8, 4]);
    // A freed source counts like a closed bitmap: `freedCount()` reads this set.
    expect(release.freed.size).toBe(1);
    expect(release.freed.has(texture.source)).toBe(true);
  });

  // Bug: freeing before the upload: Pixi uploads empty levels and the picture is blank (or WebGPU throws).
  it("keeps the bytes of a source Pixi has not uploaded yet, and frees them once after a later upload", () => {
    const { sctx, uploaded } = drawing();
    const texture = createCompressed(sctx, paddedFile());

    releaseStep(sctx);

    expect((texture.source.resource as Uint8Array[])[0]?.length).toBe(8);
    expect(sctx.ctx.state.sync.release.freed.size).toBe(0);

    uploaded.add(texture.source);
    releaseStep(sctx);
    releaseStep(sctx);

    expect((texture.source.resource as Uint8Array[])[0]?.length).toBe(0);
    expect(sctx.ctx.state.sync.release.freed.size).toBe(1);
    expect(sctx.ctx.state.sync.release.pending).toEqual([]);
  });

  // Bug: a runtime without OffscreenCanvas (no stand-in for a bitmap) wrongly keeps the levels of a compressed source.
  it("frees the levels where no OffscreenCanvas exists: they need no stand-in", () => {
    vi.stubGlobal("OffscreenCanvas", undefined);

    const { sctx, uploaded } = drawing();
    const texture = createCompressed(sctx, paddedFile());

    uploaded.add(texture.source);
    releaseStep(sctx);

    expect((texture.source.resource as Uint8Array[])[1]?.length).toBe(0);
  });

  // Bug: the destroy of a freed compressed texture throws (it reads the emptied levels), or leaves it counted freed, so
  // a later device loss reloads the page for nothing.
  it("destroys a freed compressed texture without error and forgets it", () => {
    const { sctx, uploaded } = drawing();
    const state = sctx.ctx.state.sync;
    const texture = createCompressed(sctx, paddedFile());
    const source = texture.source;

    uploaded.add(source);
    releaseStep(sctx);

    expect(() => destroyTexture(state, texture)).not.toThrow();
    expect(texture.destroyed).toBe(true);
    expect(source.destroyed).toBe(true);
    expect(state.release.freed.size).toBe(0);
  });

  // Bug: a bundle unloaded before its first draw leaves its source waiting, and the next step writes into a destroyed one.
  it("lets a compressed texture destroyed before its upload leave the waiting list", () => {
    const { sctx } = drawing();
    const state = sctx.ctx.state.sync;
    const texture = createCompressed(sctx, paddedFile());

    destroyTexture(state, texture);
    releaseStep(sctx);

    expect(state.release.pending).toEqual([]);
    expect(state.release.freed.size).toBe(0);
  });
});
