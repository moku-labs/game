/**
 * @file renderer — the fixture of the upload-record perf files (F260): the counting WebGPU texture system of a started
 * agent build, over a fake base whose upload does nothing, and one labelled art source. Not a test file.
 */
import { FakeGpuTextureSystem, fakeExtensions, WEBGPU_SYSTEM } from "../fake-pixi";

/** An art source as `assets` labels it: 512 × 256, RGBA. */
export const ART_SOURCE = {
  label: "ui.panel",
  uploadMethodId: "image",
  resource: {},
  pixelWidth: 512,
  pixelHeight: 256,
  format: "rgba8unorm"
};

/** The counting texture system, its base's upload a no-op: the fake's list of uploads would grow in a window. */
export type UploadSystem = { onSourceUpdate(source: typeof ART_SOURCE): void };

/**
 * Makes the counting WebGPU texture system the registry of a started agent build holds, over a base that uploads
 * nothing.
 *
 * @returns The system.
 */
export function uploadSystem(): UploadSystem {
  const base = FakeGpuTextureSystem.prototype as unknown as { onSourceUpdate(): void };
  const Counting = fakeExtensions.named(
    WEBGPU_SYSTEM,
    "texture"
  ) as unknown as new () => UploadSystem;

  base.onSourceUpdate = (): void => {
    // Pixi's upload is not the engine's cost.
  };

  return new Counting();
}
