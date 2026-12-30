/**
 * @file renderer/host — API factory. The module keeps its data in `ctx.state.host`; nothing
 * above it ever touches Pixi's `Application`.
 */
import type {
  HostModule,
  PixiContainer,
  PixiMatrix,
  PixiModule,
  PixiRenderTexture,
  PixiTextureSource,
  RendererCtx,
  RendererKind
} from "../types";
import { liveDevice, liveGl, watchDevice } from "./device";
import { createApplication, destroyApplication, resolveMount, stopHost } from "./init";
import { afterFrame, sceneChanged, trimPool, windowClosed } from "./pool";
import { extractStage, idleTargetBytes, readPixels, textureUsage } from "./readback";
import { type RenderPlace, recoverRender } from "./recover";
import {
  allowRuleScale,
  askResolution,
  type ResolutionReason,
  refreshResolution,
  resizeAt,
  scaleFloorOf,
  targetResolution,
  watchPixelRatio
} from "./resolution";
import type {
  CanvasPassListener,
  HostDeps,
  LossInfo,
  ResolutionListener,
  SourceKind,
  TextureUsage,
  TrimListener,
  TrimReason
} from "./types";
import { showUnsupported } from "./unsupported";
import { watchVisibility } from "./visibility";

/**
 * Creates the host module: the one Pixi application and everything that can take it away.
 *
 * @param ctx - Domain context of the renderer plugin.
 * @param deps - The counting the plugin root injects in a dev or debug build.
 * @returns The host API and its internal half.
 */
export function createHostApi(ctx: RendererCtx, deps: HostDeps): HostModule {
  const state = ctx.state.host;

  /**
   * Builds a new application over the same mount, after the old device went away.
   *
   * @returns True when the new application is up.
   */
  const restart = async (): Promise<boolean> => {
    const mount = state.mount;

    if (mount === undefined) return false;

    // The tree is still alive here: this is where `sync` saves the objects the game owns.
    for (const fn of state.onLoss) fn();

    destroyApplication(state);

    try {
      await createApplication(ctx, mount, deps);
    } catch (error) {
      showUnsupported(ctx, mount, error);

      return false;
    }

    // The renderer stopped while the new application was built: nothing may keep it alive (F293).
    if (!state.restoring) {
      stopHost(state);

      return false;
    }

    watchDevice(ctx, restart);

    return true;
  };

  /**
   * Cleans up after a render that threw, so the next one draws; the caller throws the error on.
   *
   * @param container - The container whose render threw.
   * @param place - Where it hung before the render.
   */
  const recover = (container: PixiContainer, place: RenderPlace): void => {
    if (state.app === undefined || state.pixi === undefined) return;

    recoverRender(state.app.renderer, state.pixi, container, place);
  };

  return {
    ready: (): boolean => state.ready,
    kind: (): RendererKind => state.kind,
    canvas: (): HTMLCanvasElement | undefined => state.canvas,
    pixi: (): PixiModule | undefined => (state.ready ? state.pixi : undefined),
    device: (): GPUDevice | undefined => liveDevice(state),
    gl: (): WebGL2RenderingContext | undefined => liveGl(state),
    stage: (): PixiContainer | undefined => state.app?.stage,
    mount: (): HTMLElement | undefined => state.mount,

    onReady: (fn: () => void): void => {
      state.onReady.push(fn);
    },

    decideLoss: (fn: (info: LossInfo) => boolean): void => {
      state.lossDeciders.push(fn);
    },

    onGiveUp: (fn: (lossId: string) => void): void => {
      state.onGiveUp.push(fn);
    },

    onRestore: (fn: (rebuilt: boolean) => void): void => {
      state.onRestore.push(fn);
    },

    onLoss: (fn: () => void): void => {
      state.onLoss.push(fn);
    },

    resize: (width: number, height: number): void => resizeAt(state, width, height),

    render: (): boolean => {
      const app = state.app;

      if (!state.ready || app === undefined) return false;

      try {
        app.renderer.render(app.stage);
      } catch (error) {
        // The stage is the root of its tree: it hangs nowhere.
        // eslint-disable-next-line unicorn/no-null -- `null` is Pixi's word for no parent.
        recover(app.stage, { parent: null, groupParent: undefined });

        throw error;
      }

      return true;
    },

    renderTo: (
      container: PixiContainer,
      target: PixiRenderTexture,
      transform: PixiMatrix,
      clear: boolean
    ): boolean => {
      const app = state.app;

      if (!state.ready || app === undefined) return false;

      // Read, not packed: a picture is taken in a frame that must make nothing.
      const parent = container.parent;
      const groupParent = container.renderGroup?.renderGroupParent;

      try {
        // A fresh colour each call: Pixi keeps the options of the render for its runners.
        app.renderer.render({ container, target, transform, clear, clearColor: [0, 0, 0, 0] });
      } catch (error) {
        recover(container, { parent, groupParent });

        throw error;
      }

      return true;
    },

    renderProbe: (container: PixiContainer, target?: PixiRenderTexture): boolean => {
      const app = state.app;

      if (!state.ready || app === undefined) return false;

      // Read, not packed: a picture is taken in a frame that must make nothing.
      const parent = container.parent;
      const groupParent = container.renderGroup?.renderGroupParent;

      try {
        if (target === undefined) app.renderer.render({ container, clear: false });
        else app.renderer.render({ container, target, clear: true });
      } catch (error) {
        recover(container, { parent, groupParent });

        throw error;
      }

      return true;
    },

    onGpu: (source: PixiTextureSource): boolean => {
      const app = state.app;

      if (!state.ready || app === undefined) return false;

      // Pixi files the GPU copy of a source under the uid of the renderer that made it (8.22).
      const slot: unknown = source._gpuData[app.renderer.uid];

      return slot !== undefined && slot !== null;
    },

    initSource: (source: PixiTextureSource): void => {
      const app = state.app;

      if (!state.ready || app === undefined) return;

      app.renderer.texture.initSource(source);
    },

    canvasTexture: (): GPUTexture | undefined =>
      liveDevice(state) === undefined
        ? undefined
        : state.canvas?.getContext("webgpu")?.getCurrentTexture(),

    gpuTexture: (source: PixiTextureSource): GPUTexture | undefined => {
      const textures = state.ready ? state.app?.renderer.texture : undefined;

      return textures !== undefined && "getGpuSource" in textures
        ? textures.getGpuSource(source)
        : undefined;
    },

    clearsCanvas: (): boolean =>
      state.ready && state.app?.renderer.background.clearBeforeRender === true,

    setResolution: (value: number, reason: ResolutionReason): boolean =>
      askResolution(state, value, reason),

    overrideResolution: (value: number | undefined): number => {
      state.resolution.override = value;
      // A player's resolution wins: the adaptive frame rate gets no scale while it holds.
      allowRuleScale(ctx);
      refreshResolution(ctx, "debug");

      return targetResolution(state.resolution);
    },

    resolutionPending: (): boolean => state.resolution.pending !== undefined,

    onResolution: (fn: ResolutionListener): void => {
      state.onResolutionChange.push(fn);
    },

    adapter: (): GPUAdapter | undefined => (state.ready ? state.ownGpu?.adapter : undefined),

    keep: (source: object, on: boolean): void => {
      if (on) state.kept.add(source);
      else state.kept.delete(source);
    },

    mark: (source: object, kind: SourceKind): void => {
      state.marks.set(source, kind);
    },

    idle: (source: object, on: boolean): void => {
      if (on) state.idle.add(source);
      else state.idle.delete(source);
    },

    extract: async (hidden: readonly PixiContainer[]): Promise<string | undefined> => {
      const app = state.app;

      if (!state.ready || app === undefined) return undefined;

      return extractStage(ctx, app, hidden);
    },

    resolution: (): number => {
      const app = state.app;

      // No `?.` and `??`: they merge the number with `undefined`, which boxes a fractional one every frame.
      return app === undefined ? 1 : app.renderer.resolution;
    },

    textures: (): TextureUsage => {
      const app = state.app;

      if (!state.ready || app === undefined) {
        return {
          count: 0,
          bytes: 0,
          art: 0,
          text: 0,
          targets: 0,
          kept: 0,
          other: 0,
          idleTargets: 0,
          idleKept: 0
        };
      }

      const usage = textureUsage(app, state);

      if (state.pixi !== undefined) {
        usage.idleTargets = idleTargetBytes(state.pixi, state.pool.held, state.kept);
      }

      return usage;
    },

    pixels: (resolution?: number): Uint8ClampedArray | undefined => {
      const app = state.app;

      if (!state.ready || app === undefined) return undefined;

      return readPixels(ctx, app, resolution);
    },

    screen: (): { x: number; y: number; width: number; height: number } | undefined => {
      const app = state.app;

      return state.ready && app !== undefined ? app.screen : undefined;
    },

    afterFrame: (drawn: boolean): void => afterFrame(ctx, drawn),

    sceneChanged: (): void => sceneChanged(ctx),

    windowClosed: (): void => windowClosed(ctx),

    trimPool: (reason: TrimReason): number => trimPool(ctx, reason),

    onTrim: (fn: TrimListener): void => {
      state.onTrim.push(fn);
    },

    onCanvasPass: (fn: CanvasPassListener): void => {
      state.onCanvasPass = fn;
    },

    init: async (): Promise<void> => {
      const mount = resolveMount(ctx);

      if (mount === undefined) return;

      state.mount = mount;

      try {
        await createApplication(ctx, mount, deps);
      } catch (error) {
        showUnsupported(ctx, mount, error);

        return;
      }

      watchDevice(ctx, restart);
      watchVisibility(ctx);
      watchPixelRatio(ctx);
      state.resolution.floor = scaleFloorOf(ctx.config);
      allowRuleScale(ctx);
      state.ready = true;

      for (const fn of state.onReady) fn();
    }
  };
}
