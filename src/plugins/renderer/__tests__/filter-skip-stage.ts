/**
 * @file The stage of the filter system tests of F252: Pixi's own filter system, or the renderer's, over Pixi's render
 * target system on a stand-in adaptor (no GPU), the canvas a 100 × 100 render texture, and push instructions of one
 * filter with an area. Shared by the unit, the alloc and the bench files.
 */
import * as pixi from "pixi.js";

/** The canvas of the stage: 100 × 100 at resolution 1. */
export const SIDE = 100;

/** Pixi's render target system over a stand-in adaptor: `bind`, `getBindState`, `renderSurface` are Pixi's own. */
export function realTargets(): pixi.RenderTargetSystem<pixi.GpuRenderTarget> {
  const system = new pixi.RenderTargetSystem<pixi.GpuRenderTarget>({
    gc: { addCollection: (): void => undefined }
  } as unknown as ConstructorParameters<typeof pixi.RenderTargetSystem>[0]);

  Object.assign(system, {
    adaptor: {
      init: (): void => undefined,
      initGpuRenderTarget: () => ({ width: 0, height: 0 }),
      resizeGpuRenderTarget: (): void => undefined,
      startRenderPass: (): void => undefined,
      finishRenderPass: (): void => undefined,
      clear: (): void => undefined,
      destroyGpuRenderTarget: (): void => undefined,
      copyToTexture: (): pixi.Texture => pixi.Texture.EMPTY
    }
  });

  return system;
}

/** A stage: the filter system under test on a renderer of stand-ins, the canvas bound. */
export type Stage = {
  filters: pixi.FilterSystem;
  targets: pixi.RenderTargetSystem<pixi.GpuRenderTarget>;
  canvas: pixi.RenderTexture;
  root: pixi.Container;
};

/**
 * Builds a stage over a filter system class, the canvas bound as the root target, as a render starts.
 *
 * @param System - The filter system class.
 * @param type - `renderer.type`, WebGPU by default.
 * @param useBackBuffer - `renderer.backBuffer.useBackBuffer` (WebGL); no back buffer system when absent.
 * @returns The stage.
 */
export function stageOf(
  System: typeof pixi.FilterSystem,
  type: number = pixi.RendererType.WEBGPU,
  useBackBuffer?: boolean
): Stage {
  const targets = realTargets();
  const canvas = pixi.RenderTexture.create({ width: SIDE, height: SIDE, label: "canvas" });
  const renderer = {
    renderTarget: targets,
    type,
    ...(useBackBuffer === undefined ? {} : { backBuffer: { useBackBuffer } }),
    globalUniforms: { push: (): void => undefined, pop: (): void => undefined }
  };
  const filters = new System(renderer as unknown as ConstructorParameters<typeof System>[0]);

  targets.renderStart({ target: canvas, clear: true });

  return { filters, targets, canvas, root: new pixi.Container({ isRenderGroup: true }) };
}

/**
 * The push instruction of a view with one filter and a filter area, under the stage's root.
 *
 * @param stage - The stage.
 * @param area - The filter area, in the view's units (the view stands at 0, 0).
 * @param enabled - Whether its filter is enabled.
 * @param options - The renderers the filter runs on, and whether it blends with what is under it.
 * @param options.renderers - `compatibleRenderers`, both backends by default.
 * @param options.blend - `blendRequired`, false by default.
 * @returns The instruction.
 */
export function pushOf(
  stage: Stage,
  area: pixi.Rectangle | undefined,
  enabled = true,
  options: { renderers?: number; blend?: boolean } = {}
): pixi.FilterInstruction {
  const view = new pixi.Container();
  // The fields `push` reads of a filter; a real one compiles a GL program, which needs a document.
  const filter = {
    enabled,
    compatibleRenderers: options.renderers ?? pixi.RendererType.WEBGL | pixi.RendererType.WEBGPU,
    padding: 0,
    resolution: 1,
    antialias: "off",
    clipToViewport: true,
    blendRequired: options.blend ?? false
  };
  stage.root.addChild(view);

  return {
    renderPipeId: "filter",
    action: "pushFilter",
    canBundle: false,
    container: view,
    filterEffect: { filters: [filter], filterArea: area } as unknown as pixi.FilterEffect
  } as pixi.FilterInstruction;
}

/** An area wholly off the canvas, left of it and above. */
export const OFF = new pixi.Rectangle(-500, -500, 50, 50);

/** An area partly on the canvas: its corner reaches into it. */
export const PARTLY = new pixi.Rectangle(-20, -20, 50, 50);
