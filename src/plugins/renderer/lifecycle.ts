/**
 * @file renderer plugin — lifecycle functions: dependency resolution, the `onStart` sequence
 * host → viewport → sync, and the teardown that undoes exactly what it created.
 */
import { clockPlugin } from "../clock";
import { flowPlugin } from "../flow";
import { lifecyclePlugin } from "../lifecycle";
import { timePlugin } from "../time";
import type { Time } from "../time/types";
import { worldPlugin } from "../world";
import { createModules } from "./api";
import { stopDemand } from "./demand/state";
import { stopHost } from "./host/init";
import { stopKept } from "./kept/state";
import { leaveAfterLoss, markRestoreFailed, reportLosses } from "./loss";
import { stopMonitor } from "./monitor/api";
import { abandonRecording, startRecording, stopRecording } from "./pipelines/recording";
import {
  abandonPipelines,
  checkPipelines,
  type PipelineDeps,
  startPipelines,
  stopPipelines
} from "./pipelines/runner";
import { stopShots } from "./shots/state";
import { stopSync } from "./sync/views";
import { startTrail, stopTrail, trailFrame } from "./trail";
import type { Deps, KernelSlice, Modules, RendererCtx, TeardownScope } from "./types";
import { stopViewport } from "./viewport/resize";

/**
 * Resolves the dependency APIs `time`, `lifecycle`, `world`, `clock` and `flow` with
 * `ctx.require`.
 *
 * @param ctx - Kernel context of the renderer plugin.
 * @returns The five dependency APIs.
 */
export function resolveDeps(ctx: KernelSlice): Deps {
  return {
    time: ctx.require(timePlugin),
    lifecycle: ctx.require(lifecyclePlugin),
    world: ctx.require(worldPlugin),
    clock: ctx.require(clockPlugin),
    flow: ctx.require(flowPlugin)
  };
}

/**
 * Builds the domain context the three modules share.
 *
 * @param ctx - Kernel context of the renderer plugin.
 * @returns The domain context of the renderer plugin.
 */
export function withDeps(ctx: KernelSlice): RendererCtx {
  return { ...ctx, deps: resolveDeps(ctx) };
}

/**
 * The dev check of the drawn sizes (change 2026-11-29-pack-drawn-size, R9), after the render of a drawn frame: every
 * view on the stage has a fresh world transform then. Dev builds only, on the engine's clock; the check itself walks
 * once a second.
 *
 * @param ctx - Domain context of the renderer plugin.
 * @param modules - The modules.
 */
function checkDrawnSizes(ctx: RendererCtx, modules: Modules): void {
  // The guard that drops `drawn.ts` from a release bundle is in the `sync` API's `checkDrawnSize`; this one keeps the
  // clock read and the call out of a release frame.
  if (typeof __MOKU_GAME_DEV__ !== "undefined" && __MOKU_GAME_DEV__) {
    modules.sync.checkDrawnSize(ctx.deps.clock.now());
  }
}

/**
 * The unscaled game time of a frame, as `scenes` counts the fade of a loader (F301b): its delta before the time scale,
 * or one frame of the loop's rate while the scale is 0.
 *
 * @param ctx - Domain context of the renderer plugin.
 * @param time - The frame's `Time`.
 * @returns The milliseconds.
 */
function unscaledMs(ctx: RendererCtx, time: Readonly<Time>): number {
  return time.scale > 0 ? time.delta / time.scale : 1000 / ctx.deps.time.rate().fps;
}

/**
 * The draw callback of the renderer: a pending resize is applied first (a pending resolution
 * takes the same path: the backing store changes, the frame and the scale do not), then the
 * overlay step (spec 22), then `kept` reads the marks before `demand` decides whether the frame is
 * drawn and clears them; a drawn frame draws the probes of the warm-up onto the canvas first (F4: the
 * stage pass clears them, in the same task, so they never show; none while world builds, F258) and tells the monitor
 * whether it drew any, then uploads the queued texture sources (F60), then
 * the kept pictures (`kept.flush`, so the canvas stays one pass, E7), then the stage, then a shot of the frame just drawn
 * while the canvas texture holds it (`shots.after`, never of the heat map), then the copy of a transition's picture
 * (`sync.leaveAfter`, spec 36), then, when Pixi drew it, the decoded images
 * now on the GPU are freed (`sync.releaseStep`, F189) and a dev build checks the drawn sizes once a second
 * (`sync.checkDrawnSize`), then the pixel leg of the kept oracle;
 * `demand` settles the frame (the dev check, the pixel oracle), and `monitor` closes it and hands a drawn one to a
 * waiting capture; last, `host` trims Pixi's texture pool when a rest or a scene change is due. The display objects
 * are written by the `sync` system. While the overdraw heat map of a dev or debug build is on, every frame asks to be
 * drawn and its stage pass is drawn as the map (`sync.drawOverdraw`).
 *
 * With `onDemand`, a frame in which nothing visible changed is not drawn: the canvas keeps the
 * last picture (WebGPU presents a canvas texture only when one is rendered; a WebGL canvas keeps
 * what it composited until the next draw). A drawn frame is reported to `time` for the adaptive
 * frame rate, and only when Pixi drew it: an inert or lost host reports none. A frame that also drew
 * probes, uploaded sources or made views of the next scene aside is reported as probed: it did load work, so it is
 * never a sample of the rate.
 *
 * @param ctx - Domain context of the renderer plugin.
 * @param modules - The seven modules.
 * @param time - The frame's `Time`: its game delta and idle flag go to the overlay step for the HUD returns (F240).
 */
function renderFrame(ctx: RendererCtx, modules: Modules, time: Readonly<Time>): void {
  // F240: read from the frame the phase hands over; `time.snapshot()` would copy it.
  ctx.state.sync.frameDelta = time.delta;
  ctx.state.sync.frameMs = unscaledMs(ctx, time);
  ctx.state.sync.frameIdle = time.idle;

  if (modules.host.resolutionPending()) ctx.state.viewport.resizePending = true;

  if (modules.viewport.applyPending()) {
    const root = modules.sync.root();

    modules.monitor.changed("resize");
    // A new screen and root transform: the walks of `shown` (which leaf is off the screen) are taken again (E4).
    ctx.state.sync.passesVersion += 1;

    if (root !== undefined) modules.viewport.apply(root);
    // The browser emptied the canvas when it took its new size: the frame is drawn.
    modules.demand.whole("resize");
  }

  // A filter switched on or off this frame reaches Pixi before the overlays, the kept cache and the decision read it.
  modules.sync.stepFilters();
  modules.sync.stepOverlays();
  modules.sync.drainOverlayEvents(modules.monitor);
  // The veil and the loader of a scene switch (spec 33, slice A2): above every layer, asking for a frame while they move.
  modules.sync.stepLeave();
  // Before the decision clears the marks: they become the dirty flags of the pictures.
  modules.kept.collect();

  // The heat map shows every frame as drawn: a still screen too.
  const overdraw = modules.sync.overdrawing();

  if (overdraw) modules.demand.request();

  const drawn = modules.demand.decide(modules.monitor.waiting());

  if (drawn) {
    // F4: probes drawn onto the canvas, then wiped by the stage pass below; never a pixel on screen.
    const probed = modules.sync.warmStep();

    // F258: a pipeline made in a frame without probes, once the warm-up is over, is one it missed.
    modules.monitor.probed(probed);

    // F60: the queued texture sources go to the GPU, `renderer.uploads` of them, before the frame that shows them.
    const uploaded = modules.sync.uploadStep();

    // F61: the pass made views of a scene build aside this frame.
    const built = modules.sync.takeBuildWork();

    // The pictures before the stage pass: every render a picture needs is done when the canvas is drawn.
    modules.kept.flush();

    const rendered = overdraw
      ? modules.sync.drawOverdraw(modules.host.render)
      : modules.host.render();

    // In this task: the canvas texture is gone when it ends.
    modules.shots.after(rendered && !overdraw);
    // Spec 36: the picture of a transition, copied from the same canvas texture, no render pass.
    modules.sync.leaveAfter(rendered && !overdraw);

    if (rendered) {
      ctx.deps.time.frameDrawn();
      // F175: two counters of the run's trail, written by its timer.
      trailFrame(ctx.state.trail, uploaded);
      // A frame of probes, uploads or building work is load work, no sample of the adaptive rate.
      if (probed || uploaded || built) ctx.deps.time.frameProbed();
      // F189: Pixi submitted the frame; the decoded images now on the GPU are freed.
      modules.sync.releaseStep();
      checkDrawnSizes(ctx, modules);
    }

    modules.kept.after();
  }

  modules.demand.settle(drawn);

  const settled = modules.demand.frame().drawn;

  modules.monitor.end(settled);
  // Last: Pixi submitted the frame, so the idle render targets of its pool may go (C14).
  modules.host.afterFrame(settled);
}

/**
 * Runs the frame of the `render` phase and closes it, whatever it did. A frame that threw leaves a half-drawn picture
 * and marks already taken, so the first one of a run asks for a whole frame after it; the error goes on to `time`,
 * which logs it. Last of all the textures destroyed in the frame go: nothing draws them any more
 * (F-UNLOAD-DRAWN).
 *
 * @param ctx - Domain context of the renderer plugin.
 * @param modules - The seven modules.
 * @param time - The frame's `Time`.
 */
function runFrame(ctx: RendererCtx, modules: Modules, time: Readonly<Time>): void {
  const { host } = ctx.state;

  try {
    renderFrame(ctx, modules, time);
    // A frame nothing was drawn in proves nothing: only a drawn one ends the run of failures.
    if (modules.demand.frame().drawn) host.frameFailed = false;
  } catch (error) {
    if (!host.frameFailed) {
      host.frameFailed = true;
      modules.demand.whole("restore");
    }

    throw error;
  } finally {
    modules.sync.freeGoing();
  }
}

/**
 * Registers what the start wires: the resolution listener, the frame callbacks, `viewport`, `sync`, `shots` and the
 * monitor in the `onReady` callback (after the check of the pipeline Worker, F258), the loss and the restore.
 *
 * @param rendererCtx - Domain context of the renderer plugin.
 * @param modules - The modules.
 * @param pipelines - What the runner of the pipeline Worker reads: the host and the wake of the probes.
 */
function wireStart(rendererCtx: RendererCtx, modules: Modules, pipelines: PipelineDeps): void {
  // A resolution applied by a frame or a restore empties the canvas: the frame is drawn.
  modules.host.onResolution(() => modules.demand.whole("resize"));

  modules.host.onReady(() => {
    // F258: an application that drew with WebGL or another Pixi cannot use the Worker's programs.
    checkPipelines(rendererCtx, pipelines);
    modules.viewport.start();
    modules.sync.start();
    modules.shots.start();
    rendererCtx.state.host.cleanups.push(
      rendererCtx.deps.time.onFrame("input", () => {
        modules.sync.holdGoing();
        modules.monitor.begin();
      }),
      rendererCtx.deps.time.onFrame("render", time => runFrame(rendererCtx, modules, time)),
      rendererCtx.deps.flow.onEnter("scene", (node, { mode }) => {
        // F281: the graph rests with no scene of its own, so a `ready` it rests on would wait for a screen that waits
        // for it: nothing more is held back.
        if (mode === "live" && node.rest && node.scene === undefined) modules.sync.endHold();
      })
    );
    modules.monitor.attach();
    modules.monitor.attachPasses();
  });

  modules.host.onLoss(() => {
    modules.sync.forget();
    modules.shots.forget();
  });

  // F189: a loss is recorded; with freed textures the page reloads instead of restoring.
  modules.host.decideLoss(info => leaveAfterLoss(rendererCtx, info, modules.sync.freedCount()));
  // F-LOSS-MARK: a loss nothing brought back is marked in its kept record.
  modules.host.onGiveUp(markRestoreFailed);

  modules.host.onRestore(rebuilt => {
    // The canvas and every kept picture came back empty: the next frame is drawn whole and takes them again.
    modules.demand.whole("restore");

    // A WebGL context came back on the same application: its tree, its canvas and its monitor stand.
    if (!rebuilt) return;

    // The new canvas starts at Pixi's own size: measure the mount again before the next frame.
    rendererCtx.state.viewport.resizePending = true;
    modules.sync.rebuildAll();
    modules.shots.start();
    modules.monitor.attach();
    modules.monitor.attachPasses();
  });
}

/**
 * Starts the renderer: first the Worker that compiles the game's GPU programs (F258), before Pixi loads, then host
 * init, then `viewport`, `sync` and the frame callbacks in the `onReady` callback, so nothing is created on a device
 * that cannot draw, and last the monitor of an agent build attaches to the application. A restore rebuilds the tree
 * and attaches the monitor to the new application instead. A host init that throws ends the Worker's run before the
 * throw goes on (no teardown runs after a failed start); a host left inert or unsupported ends it too.
 *
 * Inert without a document or without a mount: nothing is created and nothing is registered.
 *
 * @param ctx - Kernel context of the renderer plugin.
 * @returns Resolves when the application is up, or when the plugin stayed inert.
 */
export async function startRenderer(ctx: KernelSlice): Promise<void> {
  const rendererCtx = withDeps(ctx);
  const modules = createModules(rendererCtx);
  const pipelines: PipelineDeps = { host: modules.host, wake: () => modules.demand.request() };

  // F258: first, so the Worker compiles while Pixi loads.
  startPipelines(rendererCtx, pipelines);

  // F258: a `?record-pipelines` page of an agent build records the programs instead. Folded away in a release build.
  if (typeof __MOKU_GAME_AGENT__ !== "undefined" && __MOKU_GAME_AGENT__) {
    startRecording(rendererCtx);
  }

  let started = false;

  try {
    // F189: the losses a reload took away are logged once, at the next start.
    reportLosses(rendererCtx);
    // F175: the run before is reported when it was cut short; this run keeps its own trail.
    startTrail(rendererCtx);
    wireStart(rendererCtx, modules, pipelines);
    await modules.host.init();
    started = true;
  } finally {
    const up = started && modules.host.ready();

    // A recording whose renderer did not come up records nothing and holds nothing.
    if (typeof __MOKU_GAME_AGENT__ !== "undefined" && __MOKU_GAME_AGENT__ && !up) {
      abandonRecording(rendererCtx.state.pipelines);
    }
    if (!started) abandonPipelines(rendererCtx, pipelines, "start-failed");
    else if (!up) abandonPipelines(rendererCtx, pipelines, "inert");
  }
}

/**
 * Stops the renderer in the reverse order of the start: the Worker of the programs goes (F258), `monitor` answers the waiting captures
 * and stops its performance monitor, `demand` forgets its marks and pictures, `kept` and `shots` destroy their
 * textures, `sync` lets its views go while `world` is still alive, `viewport` drops its observer and its
 * probe, and `host` destroys the application. Textures are left to `assets`; a `Display` object
 * is left to the game.
 *
 * @param scope - What `onStop` receives: the frozen config and the plugin state.
 */
export function stopRenderer(scope: TeardownScope): void {
  // First: the trail is closed from its own state, before any module lets go.
  stopTrail(scope.state.trail);
  // F258: the recorder's wraps, then the Worker of the programs, its timers and a fetch still running.
  if (typeof __MOKU_GAME_AGENT__ !== "undefined" && __MOKU_GAME_AGENT__) {
    stopRecording(scope.state.pipelines);
  }

  stopPipelines(scope.state.pipelines);
  stopMonitor(scope.state.monitor);
  // After the monitor, so a captured or verified frame never outlives the app.
  stopDemand(scope.state.demand);
  // Every kept texture is destroyed while the application exists, before the views let go.
  stopKept(scope.state.kept);
  stopShots(scope.state.shots);
  stopSync(scope.state.sync);
  stopViewport(scope.state.viewport);
  stopHost(scope.state.host);
}
