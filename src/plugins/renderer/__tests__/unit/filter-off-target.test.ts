import * as pixi from "pixi.js";
import { describe, expect, it, vi } from "vitest";
import { createOffTargetFilterSystem, installOffTargetFilterSystem } from "../../host/filter-skip";
import type { PixiModule } from "../../types";
import { FakeFilterSystem, fakeExtensions, WEBGL_SYSTEM, WEBGPU_SYSTEM } from "../fake-pixi";
import { OFF, PARTLY, pushOf, stageOf } from "../filter-skip-stage";
import { createMockRenderer, type MockRenderer } from "../mock-renderer";
import { startAgent } from "../perf-harness";

// ---------------------------------------------------------------------------
// Unit test against the real pixi.js module, no GPU (F252). Pixi 8.22's `FilterSystem.push` skips a filter whose
// bounds on the target are empty (its `filterArea` lies wholly off the target) and leaves the target bound: the
// content between push and pop then lands on the canvas unfiltered. A filter with an area on the target draws only
// inside it, so a filter whose area is off the target must draw nothing at all. The renderer's subclass binds a
// scratch target for that content and binds the target before it again at pop.
// ---------------------------------------------------------------------------

/**
 * The registry name of an extension class.
 *
 * @param ref - The class.
 * @returns Its `extension.name`.
 */
function nameOf(ref: unknown): string {
  return (ref as { extension: { name: string } }).extension.name;
}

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

    const scratch = stage.targets.renderSurface;

    stage.filters.push(pushOf(stage, OFF));

    expect(stage.targets.renderSurface).toBe(scratch);

    stage.filters.pop();

    expect(stage.targets.renderSurface).toBe(scratch);
    expect(scratch).not.toBe(stage.canvas);

    stage.filters.pop();

    expect(stage.targets.renderSurface).toBe(stage.canvas);
  });
});

describe("the scratch target", () => {
  // Bug: the 1 × 1 target outlives the application, a texture left on the GPU for every application made on the page.
  it("is made once for every diverted filter and destroyed with the system", () => {
    const stage = stageOf(OffTarget);

    stage.filters.push(pushOf(stage, OFF));

    const scratch = stage.targets.renderSurface as pixi.Texture;

    stage.filters.pop();
    stage.filters.push(pushOf(stage, OFF));

    expect(stage.targets.renderSurface).toBe(scratch);

    stage.filters.pop();
    stage.filters.destroy();

    expect(scratch.destroyed).toBe(true);
  });
});

describe("what stays as Pixi draws it", () => {
  it("binds the filter's input for an area partly on the canvas, as Pixi does", () => {
    const own = stageOf(pixi.FilterSystem);
    const ours = stageOf(OffTarget);

    own.filters.push(pushOf(own, PARTLY));

    const ownInput = own.targets.renderSurface as pixi.Texture;

    ours.filters.push(pushOf(ours, PARTLY));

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

  it("keeps Pixi's fallback for a filter the renderer cannot run: the content drawn as it is", () => {
    const stage = stageOf(OffTarget);

    stage.filters.push(pushOf(stage, OFF, true, { renderers: pixi.RendererType.WEBGL }));

    expect(stage.targets.renderSurface).toBe(stage.canvas);
  });

  it("keeps Pixi's fallback for a blend filter on WebGL without a back buffer", () => {
    const stage = stageOf(OffTarget, pixi.RendererType.WEBGL, false);

    stage.filters.push(pushOf(stage, OFF, true, { blend: true }));

    expect(stage.targets.renderSurface).toBe(stage.canvas);
  });

  it("diverts a blend filter on WebGL with a back buffer like any other", () => {
    const stage = stageOf(OffTarget, pixi.RendererType.WEBGL, true);

    stage.filters.push(pushOf(stage, OFF, true, { blend: true }));

    expect(stage.targets.renderSurface).not.toBe(stage.canvas);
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
    const extensions = {
      remove: (...refs: unknown[]): void => {
        for (const ref of refs) named.delete(nameOf(ref));
      },
      add: (...refs: unknown[]): void => {
        for (const ref of refs) if (!named.has(nameOf(ref))) named.set(nameOf(ref), ref);
      }
    };
    const module = { ...pixi, extensions } as unknown as PixiModule;
    const { system, remove } = installOffTargetFilterSystem(module);
    const installed = named.get("filter");

    expect(installed).toBe(system);

    expect(installed).not.toBe(pixi.FilterSystem);
    expect(Object.getPrototypeOf(installed)).toBe(pixi.FilterSystem);

    remove();

    expect(named.get("filter")).toBe(pixi.FilterSystem);
  });
});

describe("the host and the filter system", () => {
  // Bug: the system is never installed, or Pixi's own is not put back for the next application on the page.
  it("is installed before init in every build and swapped back when the host stops", async () => {
    const mock = createMockRenderer();

    await mock.start();

    const installed = fakeExtensions.named(WEBGPU_SYSTEM, "filter");

    expect(installed).not.toBe(FakeFilterSystem);
    expect(Object.getPrototypeOf(installed)).toBe(FakeFilterSystem);
    expect(fakeExtensions.named(WEBGL_SYSTEM, "filter")).toBe(installed);

    mock.stop();

    expect(fakeExtensions.named(WEBGPU_SYSTEM, "filter")).toBe(FakeFilterSystem);
    expect(mock.ctx.state.host.uninstallFilterSkip).toBeUndefined();
  });

  // Bug: the counting filter system of a dev or agent build takes the name back from the renderer's, so a counted build
  // draws an area off the screen unfiltered again, or the renderer's takes it from the counting one and the monitor
  // counts no filter pass.
  it("is extended by the counting filter system of an agent build: both run", async () => {
    const agent = await startAgent();
    const installed = fakeExtensions.named(WEBGPU_SYSTEM, "filter");
    const base = Object.getPrototypeOf(installed) as { name: string };

    expect(installed).not.toBe(FakeFilterSystem);
    expect(base.name).toBe("OffTargetFilterSystem");
    expect(Object.getPrototypeOf(base)).toBe(FakeFilterSystem);

    agent.mock.stop();

    expect(fakeExtensions.named(WEBGPU_SYSTEM, "filter")).toBe(FakeFilterSystem);
    vi.unstubAllGlobals();
  });

  it("starts on Pixi's own system and warns when the module lacks it", async () => {
    const mock: MockRenderer = createMockRenderer({
      config: {
        loadPixi: () =>
          Promise.resolve({
            ...mock.pixi.module,
            FilterSystem: undefined
          } as unknown as PixiModule)
      }
    });

    await mock.start();

    expect(mock.api.host.ready()).toBe(true);
    expect(mock.ctx.state.host.uninstallFilterSkip).toBeUndefined();
    expect(mock.log.warn).toHaveBeenCalledWith(
      "renderer: a filter whose area is off the screen may draw unfiltered",
      expect.objectContaining({ error: expect.any(TypeError) })
    );
    vi.unstubAllGlobals();
  });
});
