import { afterEach, describe, expect, it, vi } from "vitest";
import type { CompressedFile, Api as RendererApi, SliceFrame } from "../../../renderer/types";
import { browserDecode, browserFetch, createBrowserIo } from "../../browser";
import type { CreateTextureOptions, DecodedImage, Texture } from "../../types";

/** What the fake renderer recorded. */
type Recorded = {
  created: Array<{ image: DecodedImage; options: CreateTextureOptions | undefined }>;
  sliced: Array<{ page: Texture; frame: SliceFrame; options: CreateTextureOptions | undefined }>;
  destroyed: Texture[];
  api: RendererApi;
};

/**
 * Builds a renderer whose texture registry only records what it was asked for.
 *
 * @returns The recordings and the API.
 */
function createRecordingRenderer(): Recorded {
  const created: Recorded["created"] = [];
  const sliced: Recorded["sliced"] = [];
  const destroyed: Texture[] = [];

  return {
    created,
    sliced,
    destroyed,
    api: {
      sync: {
        textures: {
          create: (image: DecodedImage, options?: CreateTextureOptions): Texture => {
            created.push({ image, options });

            return { id: `t${created.length}` } as unknown as Texture;
          },
          slice: (page: Texture, frame: SliceFrame, options?: CreateTextureOptions): Texture => {
            sliced.push({ page, frame, options });

            return { id: `s${sliced.length}` } as unknown as Texture;
          },
          destroy: (texture: Texture): void => {
            destroyed.push(texture);
          }
        }
      }
    } as unknown as RendererApi
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("browserFetch", () => {
  it("passes the URL and the caller's signal to the global fetch", async () => {
    const calls: Array<{ url: string; signal: AbortSignal }> = [];

    vi.stubGlobal("fetch", async (url: string, init: { signal: AbortSignal }) => {
      calls.push({ url, signal: init.signal });

      // eslint-disable-next-line unicorn/no-null -- a `Response` answers a missing header with null.
      return { ok: true, status: 200, headers: { get: () => null } };
    });

    const controller = new AbortController();
    const response = await browserFetch("/assets/manifest.json", { signal: controller.signal });

    expect(calls).toEqual([{ url: "/assets/manifest.json", signal: controller.signal }]);
    expect(response.status).toBe(200);
  });
});

describe("browserDecode", () => {
  it("hands the blob to createImageBitmap", async () => {
    const blob = new Blob(["png"]);
    const decoded = { width: 128 } as unknown as ImageBitmap;

    vi.stubGlobal("createImageBitmap", async (given: Blob) => {
      expect(given).toBe(blob);

      return decoded;
    });

    await expect(browserDecode(blob)).resolves.toBe(decoded);
  });
});

describe("createBrowserIo", () => {
  it("uses the browser pair for the network and the decode", () => {
    const io = createBrowserIo(createRecordingRenderer().api);

    expect(io.fetch).toBe(browserFetch);
    expect(io.decode).toBe(browserDecode);
  });

  it("makes a texture through the renderer, nine-slice borders and all", () => {
    const renderer = createRecordingRenderer();
    const io = createBrowserIo(renderer.api);
    const image = { width: 256 } as unknown as ImageBitmap;

    const texture = io.createTexture(image, { nine: [48, 48, 48, 48] });

    expect(renderer.created).toEqual([{ image, options: { nine: [48, 48, 48, 48] } }]);
    expect(texture).toEqual({ id: "t1" });
  });

  it("makes a plain texture when the file carries no borders", () => {
    const renderer = createRecordingRenderer();
    const io = createBrowserIo(renderer.api);
    const image = { width: 128 } as unknown as ImageBitmap;

    io.createTexture(image);

    expect(renderer.created).toEqual([{ image, options: undefined }]);
  });

  it("cuts a slice out of a page through the renderer, frame and borders as given", () => {
    const renderer = createRecordingRenderer();
    const io = createBrowserIo(renderer.api);
    const page = io.createTexture({ width: 512 } as unknown as ImageBitmap);
    const frame = { page: "ui/main-0", x: 2, y: 68, width: 256, height: 128 };

    const slice = io.sliceTexture(page, frame, { nine: [48, 48, 48, 48] });

    expect(renderer.sliced).toEqual([{ page, frame, options: { nine: [48, 48, 48, 48] } }]);
    expect(slice).toEqual({ id: "s1" });
  });

  it("frees a texture through the renderer", () => {
    const renderer = createRecordingRenderer();
    const io = createBrowserIo(renderer.api);
    const texture = io.createTexture({ width: 1 } as unknown as ImageBitmap);

    io.destroyTexture(texture);

    expect(renderer.destroyed).toEqual([texture]);
  });
});

describe("createBrowserIo with mipmaps", () => {
  it("hands the mip chain option to the renderer's texture registry", () => {
    const renderer = createRecordingRenderer();
    const image = { width: 336, height: 288 } as unknown as DecodedImage;

    createBrowserIo(renderer.api).createTexture(image, { mips: true });

    expect(renderer.created).toEqual([{ image, options: { mips: true } }]);
  });
});

/**
 * Builds a renderer whose host answers a device with the features given, or none.
 *
 * @param features - The device features, or `undefined` for no device (WebGL, inert, lost).
 * @returns The API and the compressed textures it was asked for.
 */
function withDevice(features: readonly string[] | undefined): {
  api: RendererApi;
  made: Array<{ file: CompressedFile; options: CreateTextureOptions | undefined }>;
} {
  const made: Array<{ file: CompressedFile; options: CreateTextureOptions | undefined }> = [];
  const api = {
    host: {
      device: () => (features === undefined ? undefined : { features: new Set(features) })
    },
    sync: {
      textures: {
        createCompressed: (file: CompressedFile, options?: CreateTextureOptions): Texture => {
          made.push({ file, options });

          return { id: "c1" } as unknown as Texture;
        }
      }
    }
  } as unknown as RendererApi;

  return { api, made };
}

describe("createBrowserIo and ASTC (T12)", () => {
  // Bug caught: ASTC is taken for granted (a desktop without it gets KTX2 files it cannot draw), or never seen on a
  // phone that has it.
  it("answers compressed() from the device's texture-compression-astc feature", () => {
    expect(createBrowserIo(withDevice(["texture-compression-astc"]).api).compressed?.()).toBe(true);
    expect(createBrowserIo(withDevice(["texture-compression-bc"]).api).compressed?.()).toBe(false);
    expect(createBrowserIo(withDevice(undefined).api).compressed?.()).toBe(false);
  });

  // Bug caught: a device that names no features (a host's stand-in) makes the check throw, and every bundle load fails.
  it("answers false, never throws, for a device without a feature set", () => {
    const api = { host: { device: () => ({}) } } as unknown as RendererApi;

    expect(createBrowserIo(api).compressed?.()).toBe(false);
  });

  // Bug caught: the io drops the options, so a mipmapped card uploads one level and a shrunk one answers its packed size.
  it("hands a compressed file and its options to renderer.sync.textures.createCompressed", () => {
    const { api, made } = withDevice(["texture-compression-astc"]);
    const file: CompressedFile = {
      width: 8,
      height: 8,
      levels: [new Uint8Array(64)],
      frameWidth: 7,
      frameHeight: 6
    };

    createBrowserIo(api).createCompressedTexture?.(file, { mips: true });

    expect(made).toEqual([{ file, options: { mips: true } }]);
  });
});
