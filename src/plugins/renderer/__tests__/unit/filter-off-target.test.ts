import * as pixi from "pixi.js";
import { describe, expect, it } from "vitest";
import { createOffTargetFilterSystem, installOffTargetFilterSystem } from "../../host/filter-skip";
import type { PixiModule } from "../../types";

// ---------------------------------------------------------------------------
// Unit test against the real pixi.js module, no GPU (F252). Pixi 8.22's `FilterSystem.push` skips a filter whose
// bounds on the target are empty (its `filterArea` lies wholly off the target) and leaves the target bound: the
// content between push and pop then lands on the canvas unfiltered. A filter with an area on the target draws only
// inside it, so a filter whose area is off the target must draw nothing at all. The renderer's subclass binds a
// scratch target for that content and binds the target before it again at pop.
// ---------------------------------------------------------------------------

/** The canvas of the stage: 100 × 100 at resolution 1. */
const SIDE = 100;

/** Pixi's render target system over a stand-in adaptor: `bind`, `getBindState`, `renderSurface` are Pixi's own. */
function realTargets(): pixi.RenderTargetSystem<pixi.GpuRenderTarget> {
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
type Stage = {
  filters: pixi.FilterSystem;
  targets: pixi.RenderTargetSystem<pixi.GpuRenderTarget>;
  canvas: pixi.RenderTexture;
  root: pixi.Container;
};

/**
 * Builds a stage over a filter system class, the canvas bound as the root target, as a render starts.
 *
 * @param System - The filter system class.
 * @returns The stage.
 */
function stageOf(System: typeof pixi.FilterSystem): Stage {
  const targets = realTargets();
  const canvas = pixi.RenderTexture.create({ width: SIDE, height: SIDE, label: "canvas" });
  const renderer = {
    renderTarget: targets,
    type: pixi.RendererType.WEBGPU,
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
 * @returns The instruction.
 */
function pushOf(
  stage: Stage,
  area: pixi.Rectangle | undefined,
  enabled = true
): pixi.FilterInstruction {
  const view = new pixi.Container();
  // The fields `push` reads of a filter; a real one compiles a GL program, which needs a document.
  const filter = {
    enabled,
    compatibleRenderers: pixi.RendererType.WEBGL | pixi.RendererType.WEBGPU,
    padding: 0,
    resolution: 1,
    antialias: "off",
    clipToViewport: true,
    blendRequired: false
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
const OFF = new pixi.Rectangle(-500, -500, 50, 50);

/** An area partly on the canvas: its corner reaches into it. */
const PARTLY = new pixi.Rectangle(-20, -20, 50, 50);

const OffTarget = createOffTargetFilterSystem(pixi as unknown as PixiModule);

describe("Pixi's own filter system (pin)", () => {
  // The pin fails the day Pixi draws nothing for an area off the target; the subclass can then go.
  it("leaves the canvas bound for a filter whose area is wholly off it: the content draws unfiltered", () => {
    const stage = stageOf(pixi.FilterSystem);

    stage.filters.push(pushOf(stage, OFF));

    expect(stage.targets.renderSurface).toBe(stage.canvas);
  });
});

describe("a filter whose area is wholly off the target", () => {
  it("draws nothing on the canvas: its content goes to a scratch target until the pop", () => {
    const stage = stageOf(OffTarget);

    stage.filters.push(pushOf(stage, OFF));

    expect(stage.targets.renderSurface).not.toBe(stage.canvas);

    stage.filters.pop();

    expect(stage.targets.renderSurface).toBe(stage.canvas);
  });

  it("draws nothing into an enclosing filter's input, and binds that input back at the pop", () => {
    const stage = stageOf(OffTarget);

    stage.filters.push(pushOf(stage, PARTLY));

    const outer = stage.targets.renderSurface;

    stage.filters.push(pushOf(stage, OFF));

    // Nothing of the inner content lands in the outer filter's input either.
    expect(stage.targets.renderSurface).not.toBe(outer);
    expect(stage.targets.renderSurface).not.toBe(stage.canvas);

    stage.filters.pop();

    expect(outer).not.toBe(stage.canvas);
    expect(stage.targets.renderSurface).toBe(outer);
  });

  it("goes back to the canvas through two nested filters both off it", () => {
    const stage = stageOf(OffTarget);

    stage.filters.push(pushOf(stage, OFF));
    stage.filters.push(pushOf(stage, OFF));
    stage.filters.pop();

    expect(stage.targets.renderSurface).not.toBe(stage.canvas);

    stage.filters.pop();

    expect(stage.targets.renderSurface).toBe(stage.canvas);
  });
});

describe("what stays as Pixi draws it", () => {
  it("binds the filter's input for an area partly on the canvas, as Pixi does", () => {
    const own = stageOf(pixi.FilterSystem);
    const ours = stageOf(OffTarget);

    own.filters.push(pushOf(own, PARTLY));
    ours.filters.push(pushOf(ours, PARTLY));

    const ownInput = own.targets.renderSurface as pixi.Texture;
    const oursInput = ours.targets.renderSurface as pixi.Texture;

    expect(oursInput).not.toBe(ours.canvas);
    expect([oursInput.width, oursInput.height]).toEqual([ownInput.width, ownInput.height]);
  });

  it("draws the content on the canvas when every filter is off, area off it or not", () => {
    const stage = stageOf(OffTarget);

    stage.filters.push(pushOf(stage, OFF, false));

    expect(stage.targets.renderSurface).toBe(stage.canvas);

    stage.filters.pop();

    expect(stage.targets.renderSurface).toBe(stage.canvas);
  });

  it("leaves a filter with no area to Pixi: its bounds are its content's", () => {
    const stage = stageOf(OffTarget);

    stage.filters.push(pushOf(stage, undefined));

    expect(stage.targets.renderSurface).toBe(stage.canvas);
  });
});

describe("the swap in the registry", () => {
  it("puts the subclass under Pixi's name, and Pixi's system back on removal", () => {
    const named = new Map<string, unknown>([["filter", pixi.FilterSystem]]);
    const nameOf = (ref: unknown): string =>
      (ref as { extension: { name: string } }).extension.name;
    const extensions = {
      remove: (...refs: unknown[]): void => {
        for (const ref of refs) named.delete(nameOf(ref));
      },
      add: (...refs: unknown[]): void => {
        for (const ref of refs) if (!named.has(nameOf(ref))) named.set(nameOf(ref), ref);
      }
    };
    const module = { ...pixi, extensions } as unknown as PixiModule;
    const remove = installOffTargetFilterSystem(module);
    const installed = named.get("filter");

    expect(installed).not.toBe(pixi.FilterSystem);
    expect(Object.getPrototypeOf(installed)).toBe(pixi.FilterSystem);

    remove();

    expect(named.get("filter")).toBe(pixi.FilterSystem);
  });
});
