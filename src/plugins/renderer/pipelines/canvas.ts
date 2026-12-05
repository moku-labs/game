/**
 * @file renderer/pipelines — the canvas format of the application, one rule for the host that creates it and the
 * runner that checks a file's stamp against it (F258, R5): every pipeline that draws on the canvas is keyed by it.
 */
import type { RegisteredFeature } from "../../flow/types";

/** The canvas format Pixi uses when it is handed none: a copy of the canvas into a pool texture needs this one. */
export const PIXI_CANVAS_FORMAT: GPUTextureFormat = "bgra8unorm";

/**
 * Tells whether a feature brings a filter that reads what was drawn under its view (`defineFilter({ backdrop: true })`).
 * Pixi's WebGL renderer copies that from its back buffer, and skips such a filter, with a warning, without one; the back
 * buffer costs a full-screen copy per drawn frame, so it is asked for only then. WebGPU copies from the canvas and
 * ignores the option.
 *
 * @param features - Every feature of the game, its sub-features included.
 * @returns True when one of their filters is a backdrop.
 */
export function wantsBackBuffer(features: readonly RegisteredFeature[]): boolean {
  for (const feature of features) {
    for (const entry of feature.description.filters ?? []) {
      if ("backdrop" in entry.filter && entry.filter.backdrop === true) return true;
    }
  }

  return false;
}

/**
 * The canvas format the host hands Pixi: the one the platform composites without a conversion (`rgba8unorm` on
 * Android, `bgra8unorm` on desktop and iOS). A WebGPU canvas in another format makes Chromium hold a converted copy while
 * frames are drawn: on the A26 about 10 MB of GPU memory more for as long as every frame is drawn (F226). A game with a
 * backdrop filter keeps Pixi's `bgra8unorm`: Pixi copies the canvas into a pool texture of that format, and a copy needs
 * both in one format. A partial `navigator.gpu` (an embedder's shim) that lacks the method leaves Pixi's own too.
 *
 * @param backBuffer - The game has a backdrop filter (`wantsBackBuffer`).
 * @returns The preferred format, or `undefined` to leave Pixi's own.
 */
export function pixiCanvasFormat(backBuffer: boolean): GPUTextureFormat | undefined {
  if (backBuffer) return undefined;

  const gpu = typeof globalThis.navigator === "undefined" ? undefined : globalThis.navigator.gpu;

  return typeof gpu?.getPreferredCanvasFormat === "function"
    ? gpu.getPreferredCanvasFormat()
    : undefined;
}

/**
 * The format the canvas of the application has on WebGPU: the one the host hands Pixi, else Pixi's own.
 *
 * @param features - Every feature of the game.
 * @returns The format.
 */
export function canvasFormat(features: readonly RegisteredFeature[]): GPUTextureFormat {
  return pixiCanvasFormat(wantsBackBuffer(features)) ?? PIXI_CANVAS_FORMAT;
}
