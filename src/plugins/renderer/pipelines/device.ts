/**
 * @file renderer/pipelines — the device Pixi asks for, shared by the engine's own device of an agent build
 * (`host/gpu.ts`) and the Worker of the runner (F258, R4): the Worker compiles on a device like Pixi's release device
 * (`GpuDeviceSystem.mjs:62-77`), so the programs it caches are the ones the page asks for.
 */

/**
 * Pixi's own feature request, which a device must keep so no texture format is lost; a test compares it with the
 * installed Pixi.
 */
export const PIXI_GPU_FEATURES = [
  "texture-compression-bc",
  "texture-compression-astc",
  "texture-compression-etc2",
  "indirect-first-instance",
  "bgra8unorm-storage",
  "texture-formats-tier1"
] as const;

/** The two limits Pixi raises to the adapter's values: they decide how many textures its batch shader samples. */
export type SamplerLimits = Pick<
  GPUSupportedLimits,
  "maxSampledTexturesPerShaderStage" | "maxSamplersPerShaderStage"
>;

/**
 * The sampler limit of an adapter as Pixi's batch reads it: the lower of its two limits. It is the one number of a
 * device that changes Pixi's WGSL (`GpuLimitsSystem.mjs:12-16`), so a file recorded under another one holds programs
 * the page never asks for.
 *
 * @param limits - The adapter's limits.
 * @returns `min(maxSampledTexturesPerShaderStage, maxSamplersPerShaderStage)`.
 * @example
 * ```ts
 * samplerLimit({ maxSampledTexturesPerShaderStage: 44, maxSamplersPerShaderStage: 22 }); // 22
 * ```
 */
export function samplerLimit(limits: Readonly<SamplerLimits>): number {
  return Math.min(limits.maxSampledTexturesPerShaderStage, limits.maxSamplersPerShaderStage);
}

/**
 * The device request Pixi makes on an adapter: its features the adapter has, and the two sampler limits at the
 * adapter's values.
 *
 * @param adapter - The adapter.
 * @param extra - A feature to add when the adapter has it (`timestamp-query` in an agent build).
 * @returns The descriptor.
 */
export function pixiDeviceRequest(
  adapter: Pick<GPUAdapter, "features" | "limits">,
  extra?: GPUFeatureName
): GPUDeviceDescriptor {
  const requiredFeatures: GPUFeatureName[] = PIXI_GPU_FEATURES.filter(feature =>
    adapter.features.has(feature)
  );

  if (extra !== undefined && adapter.features.has(extra)) requiredFeatures.push(extra);

  return {
    requiredFeatures,
    requiredLimits: {
      maxSampledTexturesPerShaderStage: adapter.limits.maxSampledTexturesPerShaderStage,
      maxSamplersPerShaderStage: adapter.limits.maxSamplersPerShaderStage
    }
  };
}
