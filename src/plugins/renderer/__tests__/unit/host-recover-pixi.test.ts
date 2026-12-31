import * as pixi from "pixi.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createOffTargetFilterSystem } from "../../host/filter-skip";
import { recoverRender } from "../../host/recover";
import { createLazyCanvasClasses } from "../../host/render-pass";
import { PARTLY, pushOf, stageOf } from "../filter-skip-stage";
import { createPassStage, type PassStage } from "../pass-stage";

// ---------------------------------------------------------------------------
// F-UNLOAD-DRAWN: what a render that threw in the middle of its draw leaves in
// Pixi's own WebGPU systems, on a recording GPU: a mask open, a filter's input
// bound, a pass open, uniforms piled up. The frame after it must be recorded as
// a frame that no failure came before.
// ---------------------------------------------------------------------------

afterEach(() => {
  vi.unstubAllGlobals();
});

type Renderer = Parameters<typeof recoverRender>[0];

/** The renderer's own systems on the recording GPU. */
function stage(): PassStage {
  return createPassStage(createLazyCanvasClasses(pixi));
}

/** Cleans up after a broken frame of a stage, with the runner Pixi's `resetState` emits. */
function recover(broken: PassStage, extra: object = {}): void {
  const { renderer } = broken;
  const container = new pixi.Container({ isRenderGroup: true });

  Object.assign(renderer, {
    resetState: () => renderer.renderTarget.resetState(),
    renderPipes: {},
    ...extra
  });
  recoverRender(renderer as unknown as Renderer, pixi, container, container.parent);
}

/** A frame with a filter, a mask and plain draws, as the passes it began. */
function healthy(on: PassStage): readonly string[] {
  return on.frame(() => {
    on.draw();
    on.withFilter(() => {
      on.pushMask();
      on.draw();
      on.popMask();
    });
    on.pushMask();
    on.draw();
    on.popMask();
  });
}

describe("recoverRender", () => {
  it("leaves nothing of a frame that broke inside a mask inside a filter", () => {
    const expected = stage();
    const broken = stage();

    healthy(expected);
    healthy(broken);

    // The canvas has a mask open, a filter's input is bound with a mask of its own, and the render ends there.
    broken.open();
    broken.pushMask();
    broken.offscreen(() => broken.pushMask());
    broken.renderer.colorMask.setMask(0);
    recover(broken);

    const { renderTarget } = broken.renderer;

    expect(broken.gpu.log.at(-1)).toBe("end");
    expect(healthy(broken)).toEqual(healthy(expected));
    expect(renderTarget.getGpuRenderTarget(broken.canvas).maskStackIndex).toBe(0);
  });

  // Bug: the cleanup set the stencil mode with the canvas pass pending, which began it: its commands are never submitted,
  // so the player saw a black frame in the place of the one before.
  it("takes no texture of the canvas when the render broke before a draw on it", () => {
    for (const work of [
      (): void => undefined,
      (on: PassStage): void => on.offscreen(() => on.draw()),
      (on: PassStage): void => on.offscreen(() => on.pushMask())
    ]) {
      const expected = stage();
      const broken = stage();

      healthy(expected);
      healthy(broken);
      broken.gpu.log.length = 0;
      broken.open();
      work(broken);
      recover(broken);

      expect(broken.gpu.log.filter(line => line.startsWith("begin canvas"))).toEqual([]);
      expect(healthy(broken)).toEqual(healthy(expected));
    }
  });

  it("empties the uniform batch, which only the end of a render empties", () => {
    const broken = stage();
    const renderEnd = vi.fn();

    broken.open();
    recover(broken, { renderPipes: { uniformBatch: { renderEnd } } });

    expect(renderEnd).toHaveBeenCalledTimes(1);
  });

  it("marks every render group under the container for a full build", () => {
    const root = new pixi.Container({ isRenderGroup: true });
    const inner = new pixi.Container({ isRenderGroup: true });

    root.addChild(inner);
    root.renderGroup.structureDidChange = false;
    inner.renderGroup.structureDidChange = false;

    recoverRender({} as Renderer, pixi, root, root.parent);

    expect(root.renderGroup.structureDidChange).toBe(true);
    expect(inner.renderGroup.structureDidChange).toBe(true);
  });

  // Bug: Pixi marks a cached texture drawn before it draws it, and the broken frame's commands are never submitted.
  it("draws a group cached as a texture again", () => {
    const root = new pixi.Container({ isRenderGroup: true });

    root.renderGroup.isCachedAsTexture = true;
    root.renderGroup.textureNeedsUpdate = false;
    recoverRender({} as Renderer, pixi, root, root.parent);

    expect(root.renderGroup.textureNeedsUpdate).toBe(true);
  });

  it("takes the blend modes of a broken build off Pixi's stack, so an advanced one starts again", () => {
    const pushed: string[] = [];
    const renderer = {
      runners: { prerender: { add: (): void => undefined } },
      renderPipes: {} as Record<string, unknown>
    };
    const pipe = new pixi.BlendModePipe(renderer as unknown as pixi.Renderer);
    const root = new pixi.Container({ isRenderGroup: true });
    const set = { add: (): void => undefined } as unknown as pixi.InstructionSet;

    renderer.renderPipes = { blendMode: pipe, batch: { break: (): void => undefined } };
    pipe.setBlendMode = (_renderable, mode): void => {
      pushed.push(mode);
    };

    pipe.prerender();

    // A build that threw twelve views deep under a multiply.
    for (let index = 0; index < 12; index += 1)
      pipe.pushBlendMode(root.renderGroup, "multiply", set);

    recoverRender(renderer as unknown as Renderer, pixi, root, root.parent);
    pushed.length = 0;
    pipe.pushBlendMode(root.renderGroup, "normal", set);
    pipe.popBlendMode(set);

    expect(pushed).toEqual(["normal", "normal"]);
  });
});

describe("the filters a broken render left pushed", () => {
  // Bug: the throw left another target bound, and the input went back to Pixi's pool with a mask open: whatever filter
  // took it next drew nothing.
  it("give their inputs back with no mask open, also when another target is bound", () => {
    const on = stageOf(createOffTargetFilterSystem(pixi));
    const other = pixi.RenderTexture.create({ width: 8, height: 8 });
    const container = new pixi.Container({ isRenderGroup: true });

    on.filters.push(pushOf(on, PARTLY));

    const { renderTarget } = on.targets;
    const input = on.targets.getGpuRenderTarget(renderTarget);

    input.maskStackIndex = 1;
    on.targets.bind({ target: other, clear: false });

    recoverRender(
      {
        renderTarget: on.targets,
        filter: on.filters,
        stencil: { setStencilMode: vi.fn() },
        renderPipes: {}
      } as unknown as Renderer,
      pixi,
      container,
      container.parent
    );

    expect(input.maskStackIndex).toBe(0);
  });

  it("are popped, one that throws too, and the next push starts from the canvas", () => {
    const System = createOffTargetFilterSystem(pixi);
    const on = stageOf(System);
    const filters = on.filters as pixi.FilterSystem & { unwind(before: () => void): void };
    const before = vi.fn();

    // Two filters pushed; the stand-in filter has no `apply`, so each pop throws as a broken one does.
    for (const push of [pushOf(on, PARTLY), pushOf(on, PARTLY)]) filters.push(push);
    filters.unwind(before);

    expect(before).toHaveBeenCalledTimes(2);

    on.targets.renderStart({ target: on.canvas, clear: true });
    filters.unwind(before);

    expect(before).toHaveBeenCalledTimes(2);

    // Pixi's own stack is empty: a push finds the canvas under it, not an input of the broken frame.
    filters.push(pushOf(on, PARTLY));
    expect(on.targets.renderSurface).not.toBe(on.canvas);
  });
});
