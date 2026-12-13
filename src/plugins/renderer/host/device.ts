/**
 * @file renderer/host — device loss and restore. WebGPU hands out a `device.lost` promise and
 * needs a new application; WebGL raises two canvas events and Pixi restores itself.
 */
import { asError } from "../../time/error";
import type { RendererCtx } from "../types";
import { textureUsage } from "./readback";
import type { HostState, LossInfo } from "./types";

/**
 * The GPU device of the application that draws now. Only a WebGPU application has one; a lost
 * device, the unsupported screen and an inert plugin have none.
 *
 * @param state - The host branch of the plugin state.
 * @returns The live device, or `undefined`.
 */
export function liveDevice(state: HostState): GPUDevice | undefined {
  const app = state.app;

  if (!state.ready || state.kind !== "webgpu" || app === undefined) return undefined;

  return "gpu" in app.renderer ? app.renderer.gpu.device : undefined;
}

/**
 * The WebGL2 context of the application that draws now. Only a WebGL application has one; a lost
 * context, the unsupported screen and an inert plugin have none.
 *
 * @param state - The host branch of the plugin state.
 * @returns The live context, or `undefined`.
 */
export function liveGl(state: HostState): WebGL2RenderingContext | undefined {
  const app = state.app;

  if (!state.ready || state.kind !== "webgl" || app === undefined) return undefined;

  return "gl" in app.renderer ? app.renderer.gl : undefined;
}

/**
 * Starts a loss: the renderer stops drawing, the game pauses and the event goes out; then the `decideLoss` callbacks
 * hear it, and one that answers true marks the page as leaving (F189). Each loss gets its key, `"<wall ms>-<n>"`, in
 * the event and in what the callbacks hear (F-LOSS-MARK). A loss while the plugin is already down, or while a restore
 * runs, is ignored.
 *
 * @param ctx - Domain context of the renderer plugin.
 * @param kind - Which backend lost its device.
 * @param reason - What the browser said.
 * @returns True when this call really started the loss.
 */
function beginLoss(ctx: RendererCtx, kind: "webgpu" | "webgl", reason: string): boolean {
  const state = ctx.state.host;

  if (!state.ready || state.restoring) return false;

  state.lossSeq += 1;

  // The key analytics matches a reload to its own loss with: unique on the page, and across pages by the wall clock.
  const lossId = `${Math.round(ctx.deps.clock.now())}-${state.lossSeq}`;
  // Measured while the lost application still lists its textures, for the record of the loss (F189).
  const info: LossInfo = {
    kind,
    reason,
    textureBytes: state.app === undefined ? 0 : textureUsage(state.app, state).bytes,
    lossId
  };

  state.lossId = lossId;
  state.ready = false;
  state.restoring = true;
  state.lossRun += 1;
  ctx.deps.lifecycle.push("device-lost");

  ctx.emit("renderer:device-lost", { kind, reason, lossId });

  // A callback that answers true takes the page away (a reload): nothing is restored.
  for (const decide of state.lossDeciders) {
    if (decide(info)) state.leaving = true;
  }

  return true;
}

/**
 * Ends a restore: the renderer draws again and the pause reason goes. The `onRestore` callbacks run first: after a
 * WebGPU restore the whole display tree is new and they rebuild it; after a WebGL restore the tree stands, but the
 * canvas and every render texture came back empty, so they ask for a whole frame and the pictures again. A page that
 * leaves after the loss (F189) restores nothing: the call returns at once and the pause reason stays.
 *
 * @param ctx - Domain context of the renderer plugin.
 * @param rebuild - True when a new application replaced the old one.
 */
export function finishRestore(ctx: RendererCtx, rebuild: boolean): void {
  const state = ctx.state.host;

  if (!state.restoring || state.leaving) return;

  state.ready = true;
  state.restoring = false;

  for (const fn of state.onRestore) fn(rebuild);

  ctx.deps.lifecycle.pop("device-lost");
}

/**
 * How long a loss waits for its own way back before the renderer builds a new application itself (F293), page ms: the
 * browser's `webglcontextrestored`, or the reload of F189. A WebGL context usually comes back within a second and a
 * reload takes the page away sooner; past this, the iOS webview kept the page and the game stood on its last frame.
 */
export const LOSS_RECOVER_MS = 3000;

/** How many more times a rebuild that threw is tried at the deadline before the renderer gives up (F293). */
const LOSS_RETRIES = 2;

/**
 * Gives a loss up: every restore attempt failed and the game stays paused on its last frame. Logged as an error, and
 * the `onGiveUp` callbacks mark the kept record of the loss (F-LOSS-MARK).
 *
 * @param ctx - Domain context of the renderer plugin.
 * @param attempts - How many builds of this loss were tried.
 */
function giveUp(ctx: RendererCtx, attempts: number): void {
  const state = ctx.state.host;

  ctx.log.error("renderer:restore-gave-up", { kind: state.kind, lossId: state.lossId, attempts });

  for (const fn of state.onGiveUp) fn(state.lossId);
}

/**
 * Builds the new application of a loss and ends the restore (F293). A loss of the new device before the restore
 * ended (`lostInRestore`: its `device.lost` came while this loss still ran) ends nothing: it counts as a loss of its
 * own, the game stays paused and the deadline builds again. A later loss, a stop or a failed build end nothing either; a build that threw is tried again at the deadline,
 * `LOSS_RETRIES` times at most. A build that failed after the last try, or that could not make an application at all,
 * gives the loss up (F-LOSS-MARK).
 *
 * @param ctx - Domain context of the renderer plugin.
 * @param restart - Destroys the application and builds a new one; false when that failed.
 * @param attempt - How many builds of this loss threw before this one.
 */
async function rebuildAfterLoss(
  ctx: RendererCtx,
  restart: () => Promise<boolean>,
  attempt = 0
): Promise<void> {
  const state = ctx.state.host;
  const run = state.lossRun;

  state.lostInRestore = false;

  let rebuilt: boolean;

  try {
    rebuilt = await restart();
  } catch (error) {
    ctx.log.error("renderer: restore failed", { attempt }, asError(error));

    // A build that threw leaves the game paused: try again at the deadline, a bounded number of times.
    if (!state.restoring || state.lossRun !== run) return;

    if (attempt >= LOSS_RETRIES) {
      giveUp(ctx, attempt + 1);

      return;
    }

    state.lossRun += 1;
    armRecovery(ctx, restart, attempt + 1);

    return;
  }

  if (state.lossRun !== run || !state.restoring) return;

  // No application could be made (the unsupported screen stands): nothing tries again.
  if (!rebuilt) {
    giveUp(ctx, attempt + 1);

    return;
  }

  // The new device went before the restore ended: try again at the deadline.
  if (state.lostInRestore) {
    state.lostInRestore = false;
    state.lossRun += 1;
    armRecovery(ctx, restart);

    return;
  }

  finishRestore(ctx, true);
}

/**
 * Builds a new application when the loss of this run is still waiting at the deadline (F293): the browser never gave
 * the WebGL context back, or the page the loss reloaded is still here. The page is no longer leaving, so the restore
 * runs, and it counts as a rebuild: `assets` loads its bundles again, since freed images cannot be uploaded (F189). A
 * restore that landed, a later loss and a stop make the timer do nothing.
 *
 * @param ctx - Domain context of the renderer plugin.
 * @param restart - Destroys the application and builds a new one; false when that failed.
 * @param attempt - How many builds of this loss threw before this one.
 */
function armRecovery(ctx: RendererCtx, restart: () => Promise<boolean>, attempt = 0): void {
  const state = ctx.state.host;
  const run = state.lossRun;

  globalThis.setTimeout(() => {
    if (!state.restoring || state.lossRun !== run) return;

    // The deadline passed with no restore: the page did not leave, or the context never came back.
    ctx.log.warn("renderer:loss-recover", { kind: state.kind, reloaded: state.leaving, attempt });
    state.leaving = false;

    void rebuildAfterLoss(ctx, restart, attempt);
  }, LOSS_RECOVER_MS);
}

/**
 * Watches the device of the current application. Called again after every restore, because a
 * new application carries a new device and a new canvas.
 *
 * @param ctx - Domain context of the renderer plugin.
 * @param restart - Destroys the application and builds a new one; false when that failed.
 */
export function watchDevice(ctx: RendererCtx, restart: () => Promise<boolean>): void {
  const state = ctx.state.host;
  const app = state.app;

  if (app === undefined) return;

  if ("gpu" in app.renderer) {
    const onLost = async (info: { reason: string }): Promise<void> => {
      if (ctx.state.host.app !== app) return;

      // The new device of a restore went before the restore ended: the rebuild tries again (F293).
      if (ctx.state.host.restoring) {
        ctx.state.host.lostInRestore = true;

        return;
      }

      if (!beginLoss(ctx, "webgpu", info.reason)) return;

      // The page reloads: no new application is made, unless the page is still here at the deadline.
      if (ctx.state.host.leaving) {
        armRecovery(ctx, restart);

        return;
      }

      await rebuildAfterLoss(ctx, restart);
    };

    app.renderer.gpu.device.lost
      .then(onLost)
      .catch((error: unknown) =>
        ctx.log.error("renderer: restore failed", undefined, asError(error))
      );

    return;
  }

  const canvas = state.canvas;

  if (canvas === undefined) return;

  const onContextLost = (event: Event): void => {
    event.preventDefault();
    // The canvas of an application the deadline replaced (F293) speaks for nothing any more.
    if (ctx.state.host.app !== app) return;

    // The new context of a rebuild went before the restore ended: the rebuild tries again (F293).
    if (ctx.state.host.restoring) {
      ctx.state.host.lostInRestore = true;

      return;
    }

    // The browser may never give the context back: the deadline builds a new application then.
    if (beginLoss(ctx, "webgl", "webglcontextlost")) armRecovery(ctx, restart);
  };
  const onContextRestored = (): void => {
    if (ctx.state.host.app === app) finishRestore(ctx, false);
  };

  canvas.addEventListener("webglcontextlost", onContextLost);
  canvas.addEventListener("webglcontextrestored", onContextRestored);
  state.cleanups.push(() => {
    canvas.removeEventListener("webglcontextlost", onContextLost);
    canvas.removeEventListener("webglcontextrestored", onContextRestored);
  });
}
