/**
 * @file assets plugin — the default I/O seam in a browser: the global `fetch`, `createImageBitmap`
 * and the texture registry of `renderer`, slices of atlas pages included. Nothing here imports
 * Pixi.
 */
import type { CompressedFile, Api as RendererApi, SliceFrame } from "../renderer/types";
import type { AssetsIo, CreateTextureOptions, DecodedImage, FetchResponse, Texture } from "./types";

/**
 * Fetches one URL with the global `fetch`.
 *
 * @param url - The URL of the manifest or of one file.
 * @param init - Carries the abort signal of the running load.
 * @param init.signal - Aborts the request when the load is cancelled.
 * @returns The response.
 * @example
 * ```ts
 * const response = await browserFetch("/assets/manifest.json", { signal });
 * response.status; // 200
 * ```
 */
export function browserFetch(url: string, init: { signal: AbortSignal }): Promise<FetchResponse> {
  return fetch(url, { signal: init.signal });
}

/**
 * Decodes one image file off the main thread.
 *
 * @param blob - The bytes of a PNG or WebP file.
 * @returns The decoded bitmap.
 * @example
 * ```ts
 * const bitmap = await browserDecode(await response.blob());
 * bitmap.width; // 128
 * ```
 */
export function browserDecode(blob: Blob): Promise<DecodedImage> {
  return createImageBitmap(blob);
}

/**
 * Tells whether a WebGPU device draws ASTC 4×4. A device that names no features (a stand-in of a test or a host) is
 * read as one without: the check never throws, so it cannot fail a load.
 *
 * @param device - The device of the live WebGPU application, or `undefined` (WebGL, inert, lost).
 * @returns True when the device has `texture-compression-astc`.
 */
function hasAstc(device: GPUDevice | undefined): boolean {
  const features: GPUSupportedFeatures | undefined = device?.features;

  return features?.has("texture-compression-astc") === true;
}

/**
 * Builds the I/O seam a game gets when it configures none: the browser pair plus the texture
 * registry of `renderer`, which is the only place a Pixi texture is made or freed, ASTC 4×4 ones
 * included when the WebGPU device has `texture-compression-astc`.
 *
 * @param renderer - The resolved renderer API.
 * @returns The default io.
 */
export function createBrowserIo(renderer: RendererApi): AssetsIo {
  return {
    fetch: browserFetch,
    decode: browserDecode,
    createTexture: (image: DecodedImage, options?: CreateTextureOptions): Texture =>
      renderer.sync.textures.create(image, options),
    sliceTexture: (page: Texture, frame: SliceFrame, options?: CreateTextureOptions): Texture =>
      renderer.sync.textures.slice(page, frame, options),
    destroyTexture: (texture: Texture): void => renderer.sync.textures.destroy(texture),
    // Read at each load: a restore after a device loss makes a new device.
    compressed: (): boolean => hasAstc(renderer.host.device()),
    createCompressedTexture: (file: CompressedFile, options?: CreateTextureOptions): Texture =>
      renderer.sync.textures.createCompressed(file, options)
  };
}
