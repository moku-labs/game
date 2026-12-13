/**
 * @file scenes plugin — what a live switch shows over the scene being left (spec 33, slices A2 and A3): a veil from the
 * `begin` stage of the node that switches, before the `load` stage downloads its bundles, so a cold first visit reacts in
 * the next frame, and a loader when the switch is not done `afterMs` after its start. The scene being left decides: its
 * `leave` (a value, or a function of the switch asked once per switch and once per hold of its loader) over
 * `config.leave` over the engine's default, field by field; the transition of the look (spec 36) is the scene being
 * entered's `enter.transition` over that, and a transition alone makes a look. The renderer draws both
 * (`renderer.sync.leave`); this file resolves the look, with the veil's colour and alpha of the scene being entered on
 * top (`enter.cover`), hands the renderer the `due` of a loader projection (`loader.ts` shows or mounts it), starts
 * feeding that loader the switch (`progress.ts`), stamps a loader's floor on the swap for `build.ts` to read, and lands
 * the look at the swap or drops it on an abort or a throw. A stage of the node that throws aborts the node (flow), so the
 * abort listener drops the look then too; the next node's `begin` drops one left over all the same.
 */

import type { LeaveLoader, LeaveLook } from "../renderer/types";
import { asError } from "../time/error";
import { checkLeave } from "./leave-check";
import { dropLoader, dueLoader, landLoader } from "./loader";
import { startFeeding } from "./progress";
import { transitionOf } from "./transition";
import type {
  FullCover,
  FullLeave,
  FullLoader,
  LeaveSwitch,
  Leaving,
  RunContext,
  SceneCover,
  SceneDefinition,
  SceneEnter,
  SceneLeave,
  SceneLoader,
  ScenesCtx,
  State
} from "./types";

/**
 * What a game gets when it writes nothing: black at 45 %, 50 ms in and 150 ms out, the engine's ring once the switch took
 * 400 ms. The level under `config.leave`, and where a part written over `false` starts. `index.ts` writes the same
 * value inline as the plugin's default config; a test pins the two equal.
 */
export const FALLBACK_LEAVE: {
  readonly cover: Readonly<FullCover>;
  readonly loader: Readonly<FullLoader>;
} = Object.freeze({
  cover: Object.freeze({ color: 0x00_00_00, alpha: 0.45, inMs: 50, outMs: 150 }),
  loader: Object.freeze({ afterMs: 400 })
});

/**
 * Merges one level's veil over the one below, field by field. `false` turns it off; a veil written over `false`
 * starts from the engine's.
 *
 * @param below - The veil of the levels below, or `false`.
 * @param over - What this level writes: nothing, `false` or fields.
 * @returns The veil, or `false`.
 * @example
 * ```ts
 * coverOver(false, { alpha: 0.6 }); // { color: 0, alpha: 0.6, inMs: 50, outMs: 150 }
 * ```
 */
function coverOver(
  below: Readonly<FullCover> | false,
  over: SceneCover | false | undefined
): Readonly<FullCover> | false {
  if (over === undefined) return below;
  if (over === false) return false;

  const base = below === false ? FALLBACK_LEAVE.cover : below;

  return {
    color: over.color ?? base.color,
    alpha: over.alpha ?? base.alpha,
    inMs: over.inMs ?? base.inMs,
    outMs: over.outMs ?? base.outMs
  };
}

/**
 * The veil of a switch: the one the scene being left resolved, with the `color` and `alpha` of the scene being entered
 * over it, field by field, in a new object (the resolved veil may be the engine's frozen one). A veil turned off stays
 * off: the scene being entered never turns one on, and the times stay the left scene's.
 *
 * @param cover - The veil the scene being left resolved, or `false`.
 * @param enter - The `enter.cover` of the scene being entered.
 * @returns The veil, or `false`.
 * @example
 * ```ts
 * enteredCover(FALLBACK_LEAVE.cover, { color: 0x0b1020 }); // { color: 0x0b1020, alpha: 0.45, inMs: 50, outMs: 150 }
 * ```
 */
function enteredCover(
  cover: Readonly<FullCover> | false,
  enter: SceneEnter["cover"]
): Readonly<FullCover> | false {
  if (cover === false || enter === undefined) return cover;

  return {
    color: enter.color ?? cover.color,
    alpha: enter.alpha ?? cover.alpha,
    inMs: cover.inMs,
    outMs: cover.outMs
  };
}

/**
 * The look of a loader: its projection, else its texture, else nothing (the engine's ring).
 *
 * @param loader - A level that names a look, or the level below.
 * @returns At most one of the two fields.
 * @example
 * ```ts
 * lookOf({ texture: "ui.loader.ring", projection: "loading" }); // { projection: "loading" }
 * ```
 */
function lookOf(loader: Readonly<SceneLoader> | Readonly<FullLoader>): {
  texture?: string;
  projection?: string;
} {
  if (loader.projection !== undefined) return { projection: loader.projection };
  if (loader.texture !== undefined) return { texture: loader.texture };

  return {};
}

/**
 * Merges one level's loader over the one below. `afterMs` and `holdMs` are fields of their own; `texture` and
 * `projection` are one choice: a level that names either replaces both of the level below. A floor is written only when
 * above 0, so `holdMs: 0` lifts the one below. `false` turns it off; a loader written over `false` starts from the
 * engine's.
 *
 * @param below - The loader of the levels below, or `false`.
 * @param over - What this level writes: nothing, `false` or fields.
 * @returns The loader, or `false`.
 * @example
 * ```ts
 * loaderOver({ afterMs: 400, projection: "loading" }, { texture: "ui.loader.ring" }); // { afterMs: 400, texture: "ui.loader.ring" }
 * ```
 */
function loaderOver(
  below: Readonly<FullLoader> | false,
  over: SceneLoader | false | undefined
): Readonly<FullLoader> | false {
  if (over === undefined) return below;
  if (over === false) return false;

  const base = below === false ? FALLBACK_LEAVE.loader : below;
  const named = over.texture !== undefined || over.projection !== undefined;
  const merged: FullLoader = {
    afterMs: over.afterMs ?? base.afterMs,
    ...lookOf(named ? over : base)
  };
  const holdMs = over.holdMs ?? base.holdMs ?? 0;

  if (holdMs > 0) merged.holdMs = holdMs;

  return merged;
}

/**
 * Resolves what a switch shows over the scene being left: the scene's `leave` over the config's over the engine's,
 * field by field. `false` at a level turns both parts off there. The transition (spec 36) is resolved on its own:
 * the scene being entered over the scene being left over the config (`transition.ts`), and it makes a look by itself
 * when the veil and the loader are both off.
 *
 * @param config - `config.leave`.
 * @param scene - The `leave` of the scene being left.
 * @param enter - The `enter` of the scene being entered.
 * @returns Both parts, each resolved or `false`, and the transition when one is resolved; `undefined` when all are off.
 * @example
 * ```ts
 * leaveOf({ loader: false }, { cover: { alpha: 0.6 } }); // { cover: { color: 0, alpha: 0.6, inMs: 50, outMs: 150 }, loader: false }
 * ```
 */
export function leaveOf(
  config: SceneLeave | undefined,
  scene: SceneLeave | undefined,
  enter?: SceneEnter
): FullLeave | undefined {
  let cover: Readonly<FullCover> | false = FALLBACK_LEAVE.cover;
  let loader: Readonly<FullLoader> | false = FALLBACK_LEAVE.loader;

  for (const level of [config, scene]) {
    if (level === false) {
      cover = false;
      loader = false;
    } else if (level !== undefined) {
      cover = coverOver(cover, level.cover);
      loader = loaderOver(loader, level.loader);
    }
  }

  const transition = transitionOf(config, scene, enter);

  if (transition !== undefined) return { cover, loader, transition };
  if (cover === false && loader === false) return undefined;

  return { cover, loader };
}

/**
 * The `leave` of a scene for one switch: a value as it is; a function called with a new frozen `{ from, to }`, its
 * result checked like a value the scene wrote. A function that throws, or a result of the wrong shape, is logged and
 * the scene is read as having written nothing (the config's look shows): a game's function never ends a switch.
 *
 * @param ctx - Domain context of the plugin.
 * @param scene - The scene being left.
 * @param to - The scene being switched to; the scene itself while it stands and holds its loader.
 * @returns What the scene writes for this switch, or `undefined`.
 */
export function sceneLeaveOf(
  ctx: ScenesCtx,
  scene: SceneDefinition,
  to: string
): SceneLeave | undefined {
  const leave = scene.leave;

  if (typeof leave !== "function") return leave;

  try {
    const result = leave(Object.freeze<LeaveSwitch>({ from: scene.id, to }));

    checkLeave(`Scene "${scene.id}": leave`, result);

    return result;
  } catch (error) {
    ctx.log.error("scenes:leave-failed", { scene: scene.id, to }, asError(error));

    return undefined;
  }
}

/**
 * The loader projection a scene leaves with: the one its `leave` over `config.leave` names, when the loader is on.
 *
 * @param config - `config.leave`.
 * @param scene - The `leave` of the scene.
 * @returns The projection's name, or `undefined` for a ring, a texture, a loader turned off or no look at all.
 * @example
 * ```ts
 * loaderProjectionOf({ loader: { projection: "loading" } }, { cover: false }); // "loading"
 * ```
 */
export function loaderProjectionOf(
  config: SceneLeave | undefined,
  scene: SceneLeave | undefined
): string | undefined {
  const leave = leaveOf(config, scene);

  return leave === undefined || leave.loader === false ? undefined : leave.loader.projection;
}

/**
 * The renderer's loader of a resolved one: a texture as it is, nothing for the ring, and for a projection the `due`
 * the renderer calls once the loader is due, which shows it then when the scene being left holds it built (F103), and
 * mounts it then otherwise: a switch done sooner shows nothing of it. Such a projection is fed the switch from now on
 * (F107 part 1). A projection a scene of the switch lists is no loader: warned, the ring.
 *
 * @param ctx - Domain context of the plugin.
 * @param loader - The resolved loader.
 * @param between - The scene being left and the scene being switched to.
 * @param between.from - The scene being left.
 * @param between.to - The scene being switched to.
 * @param leaving - The look of the switch.
 * @returns What the renderer draws.
 */
function loaderLook(
  ctx: ScenesCtx,
  loader: Readonly<FullLoader>,
  between: { from: SceneDefinition; to: SceneDefinition },
  leaving: Leaving
): LeaveLoader {
  const { afterMs, texture, projection } = loader;
  const { from, to } = between;

  if (texture !== undefined) return { afterMs, texture };
  if (projection === undefined) return { afterMs };

  if (from.projections.includes(projection) || to.projections.includes(projection)) {
    ctx.log.warn("scenes:loader-listed", { projection, from: from.id, to: to.id });

    return { afterMs };
  }

  startFeeding(ctx, leaving, projection, between);

  return { afterMs, due: () => dueLoader(ctx, projection, from, leaving) };
}

/**
 * Tells whether a switch shows anything over the scene being left: a real change of scene, a live run that was not
 * aborted, a world that runs live, a drawing renderer. The first scene of a run, a fast walk, a world walking fast or
 * paused and a headless app show nothing.
 *
 * @param ctx - Domain context of the plugin.
 * @param run - The runner's mode and signal.
 * @returns The scene being left, or `undefined` when nothing is shown.
 */
function leftScene(ctx: ScenesCtx, run: RunContext): SceneDefinition | undefined {
  const current = ctx.state.current;

  if (current === undefined || run.mode !== "live" || run.signal.aborted) return undefined;
  // A node entered live while the world walks fast or stands paused (the restore of a repro) switches in one block.
  if (ctx.deps.world.ecs.mode() !== "live" || !ctx.deps.renderer.host.ready()) return undefined;

  return ctx.state.scenes.get(current);
}

/**
 * Stamps the floor of a loader on the look of a switch that starts now: the clock moment and the game time the swap may
 * happen at, and the frame counter, read once here (`snapshot()` copies). A loader without one leaves the look as it is.
 *
 * @param ctx - Domain context of the plugin.
 * @param leaving - The look of the switch.
 * @param loader - The resolved loader.
 */
function stampHold(ctx: ScenesCtx, leaving: Leaving, loader: Readonly<FullLoader>): void {
  if (loader.holdMs === undefined) return;

  const { frame, elapsed } = ctx.deps.time.snapshot();

  leaving.hold = {
    until: ctx.deps.clock.now() + loader.holdMs,
    elapsedUntil: elapsed + loader.holdMs,
    frame
  };
}

/**
 * Shows the veil and the loader of a switch that starts now, before its bundles are awaited: the scene being left
 * decides, and the scene being entered sets the veil's colour and alpha (`enter.cover`). A loader projection is fed
 * the switch from now on, and shown or mounted only once its loader is due. A loader with a floor stamps it here, on the
 * look's clock and frame counter: the swap of `build.ts` waits for it. An abort of the node drops both at once, from its
 * listener. The look keeps the node's signal, so the `scene` stage of the same node takes it over. A switch that shows
 * no look is recorded as declined for that signal and scene (`leaveDeclined`), so the stage after `begin` does not ask
 * the scene's `leave` function again.
 *
 * @param ctx - Domain context of the plugin.
 * @param scene - The scene being switched to.
 * @param run - The runner's mode and signal.
 * @returns The look of the switch, or `undefined` when it shows nothing.
 */
export function startLeave(
  ctx: ScenesCtx,
  scene: SceneDefinition,
  run: RunContext
): Leaving | undefined {
  // Whether this switch shows anything, and what: the scene being left decides.
  const from = leftScene(ctx, run);

  if (from === undefined) return undefined;

  const leave = leaveOf(ctx.config.leave, sceneLeaveOf(ctx, from, scene.id), scene.enter);

  if (leave === undefined) {
    // The `scene` stage of this node must not ask the scene's `leave` function for this switch again.
    ctx.state.declined = { signal: run.signal, to: scene.id };

    return undefined;
  }

  // The scene being entered has the last word on the veil's colour and alpha.
  const cover = enteredCover(leave.cover, scene.enter?.cover);
  // The record of the switch's look; `off`, by aborting `listening`, takes its abort listener away.
  const listening = new AbortController();
  const leaving: Leaving = {
    signal: run.signal,
    to: scene.id,
    done: false,
    outMs: cover === false ? 0 : cover.outMs,
    off: (): void => listening.abort()
  };

  // The look the renderer draws: only the parts that are on.
  const look: LeaveLook = {};

  if (cover !== false) look.cover = cover;
  if (leave.loader !== false) {
    look.loader = loaderLook(ctx, leave.loader, { from, to: scene }, leaving);
    stampHold(ctx, leaving, leave.loader);
  }

  // A transition holds the swap until the renderer holds the picture of the last frame (`build.ts`).
  if (leave.transition !== undefined) {
    look.transition = leave.transition;
    leaving.transition = { captureFrames: 0, ready: false };
  }

  // Shown now, before the bundles are awaited; an abort of the node drops it at once.
  ctx.deps.renderer.sync.leave.show(look);
  run.signal.addEventListener("abort", () => endLeave(ctx, leaving, "drop"), {
    once: true,
    signal: listening.signal
  });
  ctx.state.leaving = leaving;

  return leaving;
}

/**
 * The look the `begin` stage of this node started: its `scene` stage takes it over instead of starting a second one.
 *
 * @param ctx - Domain context of the plugin.
 * @param run - The runner's mode and signal of the node.
 * @returns The running look of this node, or `undefined`.
 */
export function ownLeave(ctx: ScenesCtx, run: RunContext): Leaving | undefined {
  const leaving = ctx.state.leaving;

  return leaving?.signal === run.signal ? leaving : undefined;
}

/**
 * Tells whether the `begin` stage of this node already found that the switch to the target shows no look. A target that
 * changed between the two stages is not declined: its own switch is asked once.
 *
 * @param ctx - Domain context of the plugin.
 * @param run - The runner's mode and signal of the node.
 * @param target - The scene the switch mounts.
 * @returns True when `begin` started no look for this node and this scene.
 */
export function leaveDeclined(ctx: ScenesCtx, run: RunContext, target: string): boolean {
  const declined = ctx.state.declined;

  return declined?.signal === run.signal && declined.to === target;
}

/**
 * The look the `begin` stage of this node started for the scene the `scene` stage switches to. One it started for
 * another scene (the expected scene changed between the two stages) is dropped: its loader was resolved against that
 * scene, so the switch shows its own.
 *
 * @param ctx - Domain context of the plugin.
 * @param run - The runner's mode and signal of the node.
 * @param target - The scene the switch mounts.
 * @returns The look to take over, or `undefined` when the switch shows its own.
 */
export function leaveFor(ctx: ScenesCtx, run: RunContext, target: string): Leaving | undefined {
  const own = ownLeave(ctx, run);

  if (own === undefined || own.to === target) return own;

  endLeave(ctx, own, "drop");

  return undefined;
}

/**
 * Drops a look still running when another node is entered: the node that started it never reached its swap. Flow aborts
 * a node whose stage threw (a download that failed), so the abort listener drops such a look already, before the
 * rollback; this is the backstop for a node that ended without an abort the look heard.
 *
 * @param ctx - Domain context of the plugin.
 * @param run - The runner's mode and signal of the node being entered.
 */
export function dropLeftOver(ctx: ScenesCtx, run: RunContext): void {
  const leaving = ctx.state.leaving;

  // What the node before declined is no answer for this one.
  delete ctx.state.declined;

  if (leaving !== undefined && leaving.signal !== run.signal) endLeave(ctx, leaving, "drop");
}

/**
 * Ends the look of a switch once: `"land"` at the swap (the veil fades out over the next scene, and a loader
 * projection mounted or shown for the wait fades out with it and is unmounted after the veil's `outMs`), `"drop"` on an
 * abort or a throw (both go at once, the loader projection unmounted). Either ends the feeding of its loader: the look
 * leaves the state, where the hooks of `assets` find it, and a fading loader keeps the last value fed. A look ended
 * already, or a switch that showed nothing, is left alone.
 *
 * @param ctx - Domain context of the plugin.
 * @param leaving - The look of the switch.
 * @param how - `"land"` after the swap, `"drop"` without one.
 */
export function endLeave(ctx: ScenesCtx, leaving: Leaving | undefined, how: "land" | "drop"): void {
  if (leaving === undefined || leaving.done) return;

  leaving.done = true;
  leaving.off();
  if (ctx.state.leaving === leaving) delete ctx.state.leaving;

  const leave = ctx.deps.renderer.sync.leave;

  if (how === "land") {
    leave.land();
    landLoader(ctx, leaving);
  } else {
    leave.drop();
    dropLoader(ctx, leaving);
  }
}

/**
 * Forgets the look of a running switch when the plugin stops: its abort listener goes and a later end does nothing.
 * Nothing else is called: a teardown context may not call another plugin; the renderer drops the look at its own stop,
 * and `world.onStop` the loader projection.
 *
 * @param state - The plugin state.
 */
export function forgetLeave(state: State): void {
  delete state.declined;

  const leaving = state.leaving;

  if (leaving === undefined) return;

  leaving.done = true;
  leaving.off();
  delete state.leaving;
}
