/**
 * @file Spike: a WebGPU uploader for every ASTC block size, through Pixi's public extension point
 * (`ExtensionType.TextureUploaderWebGPU`), no Pixi patch and no write into Pixi's `blockDataMap`.
 *
 * Pixi 8.22 merges `uploadExtensions` after its own uploaders, so an extension named "compressed" takes the place
 * of `gpuUploadCompressedTextureResource` for every `CompressedSource`. It must be registered before the renderer
 * is created. Pixi still sizes the GPU texture with its own table (1x1 for an unknown block), so the texture's
 * pixel size must be a multiple of the block: the packer pads a page to it (6x6: 2046 or 2052, not 2048).
 */
import type { CompressedSource } from "pixi.js";
import { blockDataMap, ExtensionType, extensions } from "pixi.js";

type Block = { blockBytes: number; blockWidth: number; blockHeight: number };

/** Block of a WebGPU format name: "astc-6x6-unorm" -> 6x6, 16 bytes. Others from Pixi's own table. */
function blockOf(format: string): Block {
  const astc = /^astc-(\d+)x(\d+)-unorm/.exec(format);

  if (astc !== null) return { blockBytes: 16, blockWidth: Number(astc[1]), blockHeight: Number(astc[2]) };

  return (blockDataMap as Record<string, Block | undefined>)[format] ?? { blockBytes: 4, blockWidth: 1, blockHeight: 1 };
}

type Gpu = { device: GPUDevice };

export const astcUploader = {
  extension: { type: ExtensionType.TextureUploaderWebGPU, name: "compressed" },
  type: "compressed",
  upload(source: CompressedSource, gpuTexture: GPUTexture, gpu: Gpu, originZOverride = 0): void {
    const block = blockOf(source.format);
    let width = source.pixelWidth;
    let height = source.pixelHeight;

    for (let level = 0; level < source.resource.length; level++) {
      const across = Math.ceil(width / block.blockWidth);
      const down = Math.ceil(height / block.blockHeight);

      gpu.device.queue.writeTexture(
        { texture: gpuTexture, mipLevel: level, origin: { x: 0, y: 0, z: originZOverride } },
        source.resource[level] as Uint8Array<ArrayBuffer>,
        { offset: 0, bytesPerRow: across * block.blockBytes },
        { width: across * block.blockWidth, height: down * block.blockHeight, depthOrArrayLayers: 1 }
      );
      width = Math.max(width >> 1, 1);
      height = Math.max(height >> 1, 1);
    }
  }
};

/** Registers the uploader; call before the renderer is created. */
export function useAstcUploader(): void {
  extensions.add(astcUploader as never);
}
