import * as pixi from "pixi.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSyncState } from "../../../renderer/sync/state";
import { createTexture, sliceTexture } from "../../../renderer/sync/textures";
import type { SyncCtx } from "../../../renderer/sync/types";
import type { PixiTexture, SliceFrame } from "../../../renderer/types";
import { createHandlers } from "../../handlers";
import type {
  AssetStamps,
  AssetsIo,
  CreateTextureOptions,
  DecodedImage,
  Manifest,
  Texture
} from "../../types";
import { createFakeIo, createMockAssets, type MockAssets } from "./mock-assets";

// ---------------------------------------------------------------------------
// Unit test (change 2026-11-29-pack-drawn-size, T12e): the real assets plugin loads a packed manifest over the real
// `createTexture` / `sliceTexture` of the renderer on real Pixi, no GPU. A picture the pack wrote smaller than its
// source still answers its source size; the dev hot swap, which serves sources, answers the image it got.
// ---------------------------------------------------------------------------

afterEach(() => {
  vi.unstubAllGlobals();
});

/** A decoded image as Pixi's `ImageSource` recognizes it, without a browser. */
class StubBitmap {
  public readonly width: number;
  public readonly height: number;

  /**
   * Makes a bitmap of a size.
   *
   * @param width - Width in pixels.
   * @param height - Height in pixels.
   */
  public constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
  }

  /** Frees nothing: there are no pixels. */
  public close(): void {
    // A stub has no pixels to free.
  }
}

/** The loose files, the page and the plain texture of the manifest below. */
const BACKDROP = "ui/ui.bg-5e0a71bd42.webp";
const PAGE = "ui/main-0-3b1d55a0c9.webp";
const ICON = "features/ui/assets/icon.png";

/** The URL the fake io sees for a manifest path: an inline manifest is served from the site root. */
const url = (path: string): string => `/${path}`;

/**
 * A packed manifest of the bundle `ui`: a loose 1024 x 768 background written at 384 x 288, a 1024 x 768 slice at the
 * same size on the page, a 300 x 200 leaf trimmed to 256 x 128 source px and packed at half, and a loose icon.
 *
 * @returns The manifest.
 */
function shrunkManifest(): Manifest {
  return {
    version: 2,
    bundles: {
      ui: {
        feature: "ui",
        tier: "scene",
        mb: 1,
        pages: [{ id: "ui/main-0", path: PAGE, width: 512, height: 512, mb: 1 }],
        files: [
          { key: "ui.bg", path: BACKDROP, width: 1024, height: 768, mb: 0.4, drawn: 128 },
          {
            key: "ui.room",
            width: 1024,
            height: 768,
            mb: 0,
            drawn: 128,
            nine: { left: 10, top: 10, right: 10, bottom: 10 },
            atlas: {
              page: "ui/main-0",
              x: 2,
              y: 2,
              width: 384,
              height: 288,
              sourceWidth: 1024,
              sourceHeight: 768
            }
          },
          {
            key: "ui.leaf",
            width: 300,
            height: 200,
            mb: 0,
            atlas: {
              page: "ui/main-0",
              x: 2,
              y: 300,
              width: 128,
              height: 64,
              offsetX: 9,
              offsetY: 9,
              origWidth: 300,
              origHeight: 200,
              sourceWidth: 256,
              sourceHeight: 128
            }
          },
          { key: "ui.icon", path: ICON, width: 128, height: 128, mb: 0.063, drawn: 32 }
        ]
      }
    }
  };
}

/** What the harness records of the options the plugin passed. */
type Harness = {
  mock: MockAssets;
  created: Array<CreateTextureOptions | undefined>;
  sliced: Array<CreateTextureOptions | undefined>;
  sctx: SyncCtx;
  /** URL to the size its decoded image has: a test moves one to play a changed source. */
  sizes: Map<string, { width: number; height: number }>;
};

/**
 * Builds the real plugin over an io whose textures are the renderer's own, on real Pixi: the fake io keeps the network
 * and the decode (a bitmap of the size scripted for the URL).
 *
 * @returns The plugin, the options it passed and the sync context the textures live in.
 */
function harness(): Harness {
  const fake = createFakeIo();
  const created: Harness["created"] = [];
  const sliced: Harness["sliced"] = [];
  const sctx = {
    ctx: { state: { sync: createSyncState({ nineSlice: false }) } },
    deps: { host: { pixi: () => pixi, ready: () => true, mark: () => undefined } }
  } as unknown as SyncCtx;

  vi.stubGlobal("ImageBitmap", StubBitmap);
  fake.sizes.set(url(BACKDROP), { width: 384, height: 288 });
  fake.sizes.set(url(PAGE), { width: 512, height: 512 });
  fake.sizes.set(url(ICON), { width: 64, height: 64 });

  const io: AssetsIo = {
    ...fake,
    decode: async blob => {
      const size = fake.sizes.get(await blob.text()) ?? { width: 128, height: 128 };

      return new StubBitmap(size.width, size.height) as unknown as DecodedImage;
    },
    createTexture: (image, options) => {
      created.push(options);

      return createTexture(sctx, image as unknown as ImageBitmap, options) as unknown as Texture;
    },
    sliceTexture: (page, frame, options) => {
      sliced.push(options);

      return sliceTexture(
        sctx,
        page as unknown as PixiTexture,
        frame as SliceFrame,
        options
      ) as unknown as Texture;
    },
    destroyTexture: () => undefined
  };
  const mock = createMockAssets({ manifest: shrunkManifest(), io });

  return { mock, created, sliced, sctx, sizes: fake.sizes };
}

/**
 * Reads the size a texture answers.
 *
 * @param texture - A texture of the plugin.
 * @returns Its width and height.
 */
function answers(texture: Texture): { width: number; height: number } {
  const { width, height } = texture as unknown as PixiTexture;

  return { width, height };
}

describe("T12e: a packed bundle loaded over real Pixi", () => {
  // Bug: a shrunk loose file answers its packed size, so every screen that sizes by the texture loses its layout.
  it("answers the source size of a shrunk loose file", async () => {
    const { mock, created } = harness();

    await mock.start();
    await mock.api.load("ui");

    expect(answers(mock.api.texture("ui.bg") as Texture)).toEqual({ width: 1024, height: 768 });
    // The options the plugin passed: the file's own size, whatever the image decoded to.
    expect(created.map(options => options?.size)).toContainEqual({ width: 1024, height: 768 });
  });

  // Bug: the slice of a shrunk frame answers the atlas size; an untrimmed and a trimmed one are both pinned.
  it("answers the source size of a shrunk atlas frame, untrimmed and trimmed", async () => {
    const { mock } = harness();

    await mock.start();
    await mock.api.load("ui");

    expect(answers(mock.api.texture("ui.room") as Texture)).toEqual({ width: 1024, height: 768 });
    expect(answers(mock.api.texture("ui.leaf") as Texture)).toEqual({ width: 300, height: 200 });

    const leaf = mock.api.texture("ui.leaf") as unknown as PixiTexture;

    expect(leaf.trim).toMatchObject({ x: 9, y: 9, width: 256, height: 128 });
    expect(leaf.frame).toMatchObject({ x: 2, y: 300, width: 128, height: 64 });
  });

  // Bug: the `drawn` limit rides to the renderer in a release build, where the dev warning is gone.
  it("hands `drawn` to the renderer only in a dev build", async () => {
    vi.stubGlobal("__MOKU_GAME_DEV__", false);

    const release = harness();

    await release.mock.start();
    await release.mock.api.load("ui");

    expect(release.created.every(options => options?.drawn === undefined)).toBe(true);
    expect(release.sliced.every(options => options?.drawn === undefined)).toBe(true);
    expect(
      release.sctx.ctx.state.sync.drawnLimits.has(release.mock.api.texture("ui.bg") as never)
    ).toBe(false);

    vi.stubGlobal("__MOKU_GAME_DEV__", true);

    const dev = harness();

    await dev.mock.start();
    await dev.mock.api.load("ui");

    // The page is made with no options; the loose files and the slice carry theirs.
    expect(dev.created.map(options => options?.drawn)).toEqual(
      expect.arrayContaining([undefined, 128, 32])
    );
    expect(dev.sliced.map(options => options?.drawn)).toEqual(
      expect.arrayContaining([undefined, 128])
    );
    // The limit is per source px: 128 units over the 1024 the texture answers.
    expect(dev.sctx.ctx.state.sync.drawnLimits.get(dev.mock.api.texture("ui.bg") as never)).toBe(
      0.125
    );
    expect(dev.sctx.ctx.state.sync.drawnLimits.get(dev.mock.api.texture("ui.room") as never)).toBe(
      0.125
    );
  });

  // Bug: the hot swap passes the old file size, so an artist who saves a smaller picture still sees the old size.
  it("answers the new image size after a dev hot swap to a smaller source", async () => {
    vi.stubGlobal("__MOKU_GAME_DEV__", true);

    const { mock, sizes } = harness();
    const stamp = "/game/.moku/assets-stamp.ts";
    const reload = vi.fn();
    const hook = createHandlers(mock.ctx, reload)["ui:hot-swap"];
    const stamps = (changed: string[]): AssetStamps => ({
      files: Object.fromEntries(
        [BACKDROP, PAGE, ICON].map(path => [path, changed.includes(path) ? "200:2" : "100:1"])
      ),
      changed
    });

    await mock.start();
    await mock.api.load("ui");

    // The pack wrote the 128 x 128 icon at 64 x 64: it answers 128 until the artist saves a source.
    expect(answers(mock.api.texture("ui.icon") as Texture)).toEqual({ width: 128, height: 128 });

    // Dev serves the source: the artist saved the icon at 96 x 96, smaller than the 128 the manifest still says.
    sizes.set(url(ICON), { width: 96, height: 96 });
    hook({ file: stamp, module: { default: stamps([]) } });
    await mock.ctx.state.swapping;
    hook({ file: stamp, module: { default: stamps([ICON]) } });
    await mock.ctx.state.swapping;

    expect(answers(mock.api.texture("ui.icon") as Texture)).toEqual({ width: 96, height: 96 });
    expect(reload).not.toHaveBeenCalled();
  });
});
