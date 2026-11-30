import * as pixi from "pixi.js";
import { describe, expect, it } from "vitest";
import { sourceBytes, textureUsage } from "../../host/readback";
import type { SourceKinds } from "../../host/types";
import { releaseStep } from "../../sync/release";
import { createSyncState } from "../../sync/state";
import { createCompressed } from "../../sync/textures";
import type { SyncCtx } from "../../sync/types";
import type { PixiApplication } from "../../types";

// ---------------------------------------------------------------------------
// The memory counter at the real size of an ASTC 4x4 source (2026-11-29-astc-large-art, R3): 16 bytes per 4x4 block of
// every level, from the size the source reports, never from its bytes (which leave the heap after the upload).
// ---------------------------------------------------------------------------

/**
 * A real Pixi compressed source of a size and level count; its level bytes are empty, as after the release.
 *
 * @param width - Width of level 0.
 * @param height - Height of level 0.
 * @param levels - How many levels.
 * @returns The source.
 */
function compressed(width: number, height: number, levels: number): pixi.CompressedSource {
  return new pixi.CompressedSource({
    format: "astc-4x4-unorm",
    width,
    height,
    resource: Array.from({ length: levels }, () => new Uint8Array(0))
  });
}

/**
 * An application whose texture system lists the given sources.
 *
 * @param sources - The managed sources.
 * @returns The application.
 */
function appOf(sources: readonly unknown[]): PixiApplication {
  return { renderer: { texture: { managedTextures: sources } } } as unknown as PixiApplication;
}

describe("sourceBytes of a compressed source", () => {
  // Bug: a 2048 x 1024 ASTC picture counts as RGBA, 8 MiB for 2 MiB, so the budget and stats() are four times too high.
  it("counts one 2048 x 1024 level at 16 bytes a 4 x 4 block", () => {
    expect(sourceBytes(compressed(2048, 1024, 1))).toBe(2_097_152);
  });

  // Bug: the block count rounds down, or the chain stops early, or a level below one block counts as nothing: the
  // 704 x 704 chain of 10 levels has levels of 11, 5, 2 and 1 pixels, each at least one block.
  it("sums the block bytes of every level of a 704 x 704 chain of 10 levels", () => {
    // Blocks a side: 176 88 44 22 11 6 3 2 1 1; squared: 30976 7744 1936 484 121 36 9 4 1 1 = 41312 blocks.
    expect(sourceBytes(compressed(704, 704, 10))).toBe(41_312 * 16);
  });

  // Bug: a size that is not a multiple of 4 (a level of 5 x 3) rounds down to a block fewer than the GPU holds.
  it("rounds a level up to whole blocks on each axis", () => {
    // 20 x 12 -> 5 x 3 = 15 blocks; 10 x 6 -> 3 x 2 = 6; 5 x 3 -> 2 x 1 = 2; 2 x 1 -> 1.
    expect(sourceBytes(compressed(20, 12, 4))).toBe((15 + 6 + 2 + 1) * 16);
  });

  // Bug: the count reads the level bytes, which the release replaced by empty arrays: the picture falls to 0 after
  // its first frame.
  it("is the same before and after the level bytes are released", () => {
    const uploaded = new Set<pixi.TextureSource>();
    const sctx = {
      ctx: { state: { sync: createSyncState({ nineSlice: false }) } },
      deps: {
        host: {
          pixi: () => pixi,
          ready: () => true,
          onGpu: (source: pixi.TextureSource) => uploaded.has(source),
          mark: () => undefined
        }
      }
    } as unknown as SyncCtx;
    const texture = createCompressed(sctx, {
      width: 704,
      height: 704,
      levels: Array.from({ length: 10 }, () => new Uint8Array(16)),
      frameWidth: 703,
      frameHeight: 701
    });
    const before = sourceBytes(texture.source);

    uploaded.add(texture.source);
    releaseStep(sctx);

    expect(sctx.ctx.state.sync.release.freed.size).toBe(1);
    expect(sourceBytes(texture.source)).toBe(before);
    expect(before).toBe(41_312 * 16);
  });

  // Bug: the compressed branch catches every source, so an RGBA picture is counted as blocks.
  it("leaves a source that is not compressed at 4 bytes a pixel, whatever its upload method", () => {
    const rgba = { pixelWidth: 4, pixelHeight: 4, mipLevelCount: 3 };

    expect(sourceBytes({ ...rgba, uploadMethodId: "image" })).toBe(84);
    expect(sourceBytes({ ...rgba, uploadMethodId: "unknown" })).toBe(84);
    expect(sourceBytes(rgba)).toBe(84);
  });
});

describe("the memory of stats() with a compressed source", () => {
  // Bug: textureUsage passes no upload method to the byte count, so the art split counts ASTC art as RGBA.
  it("counts a source the game marked art at its block size, beside an RGBA one", () => {
    const art = compressed(2048, 1024, 1);
    const rgba = {
      uploadMethodId: "image",
      resource: {},
      pixelWidth: 256,
      pixelHeight: 128,
      mipLevelCount: 1
    };
    const kinds: SourceKinds = { kept: new WeakSet(), marks: new WeakMap(), idle: new WeakSet() };

    kinds.marks.set(art, "art");
    kinds.marks.set(rgba, "art");

    const usage = textureUsage(appOf([art, rgba]), kinds);

    expect(usage.art).toBe(2_097_152 + 256 * 128 * 4);
    expect(usage.bytes).toBe(usage.art);
  });
});
