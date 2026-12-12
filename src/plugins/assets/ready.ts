/**
 * @file assets plugin — a bundle ready to show. `warm` loads a bundle and puts its textures on the
 * GPU before a scene shows them (F60): on a Galaxy A26 the frame that showed 6 cold textures took
 * 55 ms, 8 ms once they were uploaded before. The `ready` effect lets a node rest on that work and
 * stay answerable (F52). A `ready` also waits for the warm view the world builds aside (F202) and for
 * the renderer's pipeline warm-up (F258), not for a warm record that waits under an owned motion (F272): the
 * system `assets.ready` posts it once those ended, reading one field a frame at rest. Otherwise
 * nothing here is on the frame path: one promise per bundle, and the inbox event is posted from a
 * promise.
 */

import type { NodeInfo } from "../flow/types";
import { PREFIX_CAP_MS } from "../renderer/pipelines/runner";
import { emptyAssets, isAbortError, loadBundle, unknownBundle } from "./tiers";
import type { AssetsCtx, State, WarmEntry } from "./types";

/**
 * Runs one warm: loads the bundle when it is not loaded, then hands every texture and atlas page
 * of it to the renderer's upload queue. The answer of the upload is not read: when the renderer
 * could not upload, the first draw does. A failure drops the entry, so the next `warm` tries again.
 *
 * @param ctx - Domain context of the plugin.
 * @param bundle - Name of a bundle of the manifest.
 * @param entry - The entry of this warm in `state.warmed`.
 * @returns A promise that resolves once the upload answered.
 * @throws {Error} When the load fails or is aborted.
 */
async function runWarm(ctx: AssetsCtx, bundle: string, entry: WarmEntry): Promise<void> {
  try {
    await loadBundle(ctx, bundle, undefined, "request");

    // A slice shares its page's source: the renderer queues that source once.
    const { textures, pages } = ctx.state.records.get(bundle) ?? emptyAssets();

    await ctx.deps.renderer.sync.textures.upload([...textures.values(), ...pages.values()]);
    entry.done = true;
  } catch (error) {
    // An unload during the warm may have dropped it already, and a new warm may stand there.
    if (ctx.state.warmed.get(bundle) === entry) ctx.state.warmed.delete(bundle);

    throw error;
  }
}

/**
 * Starts the one warm of a bundle and records it.
 *
 * @param ctx - Domain context of the plugin.
 * @param bundle - Name of a bundle of the manifest.
 * @returns The entry every later caller joins.
 */
function startWarm(ctx: AssetsCtx, bundle: string): WarmEntry {
  const entry: WarmEntry = { promise: Promise.resolve(), done: false };

  ctx.state.warmed.set(bundle, entry);
  entry.promise = runWarm(ctx, bundle, entry);

  return entry;
}

/**
 * Warms one bundle, or joins its running or finished warm. Headless it resolves at once, whatever
 * the name, as `load` does.
 *
 * @param ctx - Domain context of the plugin.
 * @param bundle - Name of a bundle of the manifest.
 * @returns A promise that resolves once the bundle is loaded and its textures went to the GPU.
 * @throws {Error} When the manifest has no such bundle, and when the load fails or is aborted.
 */
export async function warmBundle(ctx: AssetsCtx, bundle: string): Promise<void> {
  const state = ctx.state;

  if (state.io === undefined) return;
  if (state.manifest.bundles[bundle] === undefined) throw unknownBundle(bundle);

  await (state.warmed.get(bundle) ?? startWarm(ctx, bundle)).promise;
}

/**
 * Tells whether the `ready` effect counts a bundle as there: loaded and warmed, or its last warm
 * for `ready` failed.
 *
 * @param state - The plugin state.
 * @param bundle - Name of a bundle of the manifest.
 * @returns True when a node need not rest on it.
 */
function isThere(state: State, bundle: string): boolean {
  if (state.readyFailed.has(bundle)) return true;

  return isWarm(state, bundle);
}

/**
 * Tells whether a bundle is loaded and its textures went to the GPU: the `ready` answer `true` without a failed load.
 * The `load` effect answers at once for such bundles (F203).
 *
 * @param state - State of the assets plugin.
 * @param bundle - Name of a bundle of the manifest.
 * @returns True when the bundle is loaded and warmed.
 */
export function isWarm(state: State, bundle: string): boolean {
  return state.records.get(bundle)?.status === "loaded" && state.warmed.get(bundle)?.done === true;
}

/**
 * Warms one bundle for the `ready` effect. It never rejects: a failure that is not an abort marks
 * the bundle failed and is logged, so the node resting on it moves on; an abort (an unload, a stop)
 * marks nothing, and the next `ready` starts the bundle again.
 *
 * @param ctx - Domain context of the plugin.
 * @param bundle - Name of a bundle of the manifest.
 * @returns A promise that resolves once the warm settled.
 */
async function warmForReady(ctx: AssetsCtx, bundle: string): Promise<void> {
  try {
    await warmBundle(ctx, bundle);
  } catch (error) {
    if (isAbortError(error)) return;

    ctx.state.readyFailed.add(bundle);
    ctx.log.warn("assets:ready-failed", { bundle, error: String(error) });
  }
}

/**
 * Ages the bundles nodes rest on through `ready` by one live rest (F190). The rest a node waits on
 * is the first: the bundle stays held through it, so the node that asks again finds it. A bundle
 * no `ready` asked for again by its second rest is let go, because the node it was asked for was
 * left another way (Back): from then on the budget and the `"leave"` release may take it again.
 * Called by the `flow:rest` hook of a live rest, before its budget pass.
 *
 * @param state - The plugin state.
 */
export function ageReadyWaiting(state: State): void {
  for (const [name, rests] of state.readyWaiting) {
    if (rests >= 1) state.readyWaiting.delete(name);
    else state.readyWaiting.set(name, rests + 1);
  }
}

/**
 * The longest a `ready` waits for a build in work (F202) once its bundles settled, in
 * game-clock ms: then it posts anyway, so a build that never ends never holds a window. The cap applies only while the
 * view does not rest, whatever `renderer.sync.warming()` says (the probes are paused during a build, so the warm-up
 * cannot end then). Once the view rests, the wait for the warm-up has its own cap, `READY_WARMING_CAP_MS`.
 */
export const READY_WARM_CAP_MS = 400;

/**
 * The longest a `ready` waits for the renderer's warm-up once the view rests, in game-clock ms (F-READY-CAP): the
 * renderer's own cap on compiling the prefix, so a real cold-open warm-up is never cut (F258). A safety net, not a
 * timeout: a hand-over token of `filters.expect` that never closes keeps `warming()` true for ever, and without it a
 * node resting on `ready` waited for ever.
 */
export const READY_WARMING_CAP_MS = PREFIX_CAP_MS;

/**
 * Tells whether the warm view is at rest: no build in work (`world.projection.left()` is infinite). A warm record
 * waiting under an owned motion (`world.projection.waiting()`) is not waited for (F272): it can be any window's, held
 * behind any motion (a sheet's behind a ring's pulse), and nothing tells the one the next step shows from the others.
 *
 * @param ctx - Domain context of the plugin.
 * @returns True when nothing is built.
 */
function viewRests(ctx: AssetsCtx): boolean {
  return ctx.deps.world.projection.left() === Number.POSITIVE_INFINITY;
}

/**
 * Tells whether a warm view is in work for a `ready` to wait on: a warm record builds, a scene build runs, or a record
 * waits (the view does not rest), and no capped post waived the wait.
 *
 * @param ctx - Domain context of the plugin.
 * @returns True while the `ready` waits for the build too.
 */
function warmInWork(ctx: AssetsCtx): boolean {
  return ctx.state.readyWait !== "waived" && !viewRests(ctx);
}

/**
 * Tells whether a live `ready` waits for something beyond its bundles: the warm view in work, or, once the view rests,
 * the renderer's pipeline warm-up (F258). A waived build (the cap posted) is not waited for again, but the warm-up
 * still is once the view rests.
 *
 * @param ctx - Domain context of the plugin.
 * @returns True when the post of the `ready` is left to the system `assets.ready`.
 */
function warmPending(ctx: AssetsCtx): boolean {
  if (warmInWork(ctx)) return true;

  return viewRests(ctx) && warmingStillWaited(ctx);
}

/**
 * Tells whether a `ready` still waits for the renderer's warm-up (F258): `warming()` is true and its cap has not
 * posted on this run of it (F-READY-CAP). It also ends a stuck run when `warming()` answers false: it clears the stuck
 * mark, so the next warm-up is waited for.
 *
 * @param ctx - Domain context of the plugin.
 * @returns True while a `ready` waits for the warm-up.
 */
function warmingStillWaited(ctx: AssetsCtx): boolean {
  const warming = ctx.deps.renderer.sync.warming();

  if (!warming) ctx.state.readyWarmingStuck = false;

  return warming && !ctx.state.readyWarmingStuck;
}

/**
 * Lets the post of `ready` wait for the warm view in work: the system `assets.ready` posts it once `left()` turns
 * infinite, or at the cap. A wait already running keeps its start.
 *
 * @param state - The plugin state.
 * @param ask - The number `beginAsk` gave the ask whose post waits.
 */
function waitForWarm(state: State, ask: number): void {
  state.readyWarmAsk = ask;
  if (state.readyWait === "warm") return;

  state.readyWait = "warm";
  state.readySince = -1;
}

/**
 * Posts the `ready` of the latest waiting ask, through `settleAsk` (F204): only to the rest that ask leads to.
 *
 * @param ctx - Domain context of the plugin.
 */
function postReady(ctx: AssetsCtx): void {
  settleAsk(ctx, ctx.state.readyWarmAsk);
}

/**
 * The bundles a `ready` answered `false` for settled: it posts at once, or, in a live game with a warm view in work or
 * a warm-up running, leaves the post to the system `assets.ready`.
 *
 * @param ctx - Domain context of the plugin.
 * @param live - Whether the effect ran in live mode.
 * @param ask - The number `beginAsk` gave the ask.
 */
function bundlesSettled(ctx: AssetsCtx, live: boolean, ask: number): void {
  if (live && warmPending(ctx)) waitForWarm(ctx.state, ask);
  else settleAsk(ctx, ask);
}

/**
 * Counts the wait for the renderer's warm-up at rest against `READY_WARMING_CAP_MS` (F-READY-CAP): the first frame
 * starts it, a later one checks it. When it passes, the run is marked stuck, so no `ready` waits on it again until
 * `warming()` answers false, and one warn `assets:ready-warming-capped` says why the post waited.
 *
 * @param ctx - Domain context of the plugin.
 * @param now - The game clock of this frame.
 * @returns True when the cap passed and the `ready` posts.
 */
function warmingCapped(ctx: AssetsCtx, now: number): boolean {
  const state = ctx.state;

  if (state.readyWarmingSince < 0) {
    state.readyWarmingSince = now;

    return false;
  }

  if (now - state.readyWarmingSince < READY_WARMING_CAP_MS) return false;

  state.readyWarmingStuck = true;
  ctx.log.warn("assets:ready-warming-capped", {
    waitedMs: now - state.readyWarmingSince,
    reason:
      "renderer.sync.warming() stayed true: a filters.expect() hand-over token was never closed, or a probe was never drawn"
  });

  return true;
}

/**
 * One frame of the system `assets.ready` (phase `sync`): with no wait it reads one field. A `ready` waiting for the
 * warm view in work posts once the view rests (`left()` turns infinite and no record waits: the record became ready, or
 * was discarded, paused or dropped by a scene build or a restore: every end of it counts) and the renderer's warm-up
 * ended. Before the view rests the cap decides: `READY_WARM_CAP_MS` after its first frame it posts, whatever
 * `warming()` says, and waives the wait until the view rests, so the re-ask goes on and nothing posts again. At rest
 * with `warming()` true it keeps waiting, at most `READY_WARMING_CAP_MS` of rest (F-READY-CAP: then it warns and
 * posts), and starts the build's cap again for a later build. A waived wait ends when the view rests.
 *
 * @param ctx - Domain context of the plugin.
 * @param frame - What the system run gets: the frame's `Time`.
 * @param frame.time - The frame's `Time`, its game clock read only while a wait runs.
 * @param frame.time.elapsed - The game clock, in scaled ms.
 */
export function stepReady(
  ctx: AssetsCtx,
  frame: { readonly time: { readonly elapsed: number } }
): void {
  const state = ctx.state;
  const wait = state.readyWait;

  // No wait: one field read.
  if (wait === "none") return;

  const rests = viewRests(ctx);

  // Waived: the post is done, the wait ends once the view rests.
  if (wait === "waived") {
    if (rests) state.readyWait = "none";

    return;
  }

  const now = frame.time.elapsed;

  // View at rest, the warm-up still runs: keep waiting until its cap, the build's cap starts again for a later build.
  if (rests && warmingStillWaited(ctx)) {
    state.readySince = -1;
    if (!warmingCapped(ctx, now)) return;
  }

  // View at rest, the warm-up ended or its cap passed: post.
  if (rests) {
    state.readyWait = "none";
    state.readyWarmingSince = -1;
    postReady(ctx);

    return;
  }

  // View in work: the warm-up waits for the build, so its cap starts again once the view rests. The first frame starts
  // the build's cap, a later one checks it.
  state.readyWarmingSince = -1;

  if (state.readySince < 0) {
    state.readySince = now;
  } else if (now - state.readySince >= READY_WARM_CAP_MS) {
    state.readyWait = "waived";
    postReady(ctx);
  }
}

/**
 * The handler of the `ready` effect (F52). Headless it answers `true` before any name check, as the
 * `load` effect does. Every bundle there, no warm view in work and no pipeline warm-up running: `true`, and
 * nothing is posted. Otherwise it starts the warm of each bundle that is not there, answers `false`, and posts
 * `{ type: "ready" }` into `flow.inbox` once all of them settled and, in live mode, the warm view in
 * work is built (F202: the open view of a gated window, built under its dim;
 * at most `READY_WARM_CAP_MS` later, see `stepReady`) and the renderer's pipeline warm-up ended (F258,
 * at most `READY_WARMING_CAP_MS` once the view rests; `ready([])` waits for these alone), for the rest this ask leads to only (F204,
 * `settleAsk`): a `ready` nobody rests on would end the next wait at once. The posting does not
 * wait on the node's signal: the warm is shared work. Every bundle of a list it answers `false` for
 * is rested on (`readyWaiting`), also one that is there (F282), until a `ready` that names it answers `true`: neither the budget nor the `"leave"`
 * release of the rest in between takes it, else the node that asks again finds it gone and the two
 * nodes cycle forever (F190). `ageReadyWaiting` ends the hold of one nobody asks for again.
 *
 * @param ctx - Domain context of the plugin.
 * @param bundles - The bundle names of the descriptor.
 * @param live - Whether the effect runs in live mode: a fast walk builds no warm view, runs no warm-up and waits for none.
 * @returns True when the node may go on, false when it should rest until the inbox event `ready`.
 * @throws {Error} When the manifest has no such bundle.
 */
export function answerReady(ctx: AssetsCtx, bundles: readonly string[], live = true): boolean {
  const state = ctx.state;

  if (state.io === undefined) return true;

  for (const name of bundles) {
    if (state.manifest.bundles[name] === undefined) throw unknownBundle(name);
  }

  const missing = bundles.filter(name => !isThere(state, name));

  // Nothing missing and no warm to wait for: the node goes on, what it named is no longer rested on.
  if (missing.length === 0 && (!live || !warmPending(ctx))) {
    for (const name of bundles) state.readyWaiting.delete(name);

    return true;
  }

  // The node rests on this ask: the whole list stays held through that rest, also what is there already. Let go, the
  // release of the rest takes it, the next ask loads it back and lets another one go, forever (F250, F282).
  for (const name of bundles) state.readyWaiting.set(name, 0);

  const ask = beginAsk(ctx);

  // Nothing missing, the warm still runs: rest until it ends.
  if (missing.length === 0) {
    waitForWarm(state, ask);

    return false;
  }

  // Warm each missing bundle; once all settled, post or wait for the warm view.
  Promise.all(missing.map(name => warmForReady(ctx, name))).then(() =>
    bundlesSettled(ctx, live, ask)
  );

  return false;
}

/**
 * Tells whether a rest node takes the inbox event `ready`. The graph's validation makes every `inbox` type an
 * outcome, so a rest without the outcome `ready` never takes it.
 *
 * @param ctx - Domain context of the plugin.
 * @param node - The node entered.
 * @returns True when the node is a rest with the outcome `ready`.
 */
function takesReady(ctx: AssetsCtx, node: NodeInfo): boolean {
  if (!node.rest) return false;

  return (
    ctx.deps.flow.describe().flows[node.flow]?.nodes[node.node]?.outcomes.includes("ready") === true
  );
}

/**
 * Records a `ready` ask answered `false` as the latest one (F204). Its event belongs to one rest: the rest whose body
 * asked, or else the first rest entered after the ask.
 *
 * @param ctx - Domain context of the plugin.
 * @returns The number of this ask.
 */
function beginAsk(ctx: AssetsCtx): number {
  const state = ctx.state;
  const current = state.current;

  state.readyAsk += 1;
  state.readyHeld = false;
  if (current?.rest === true) state.readyPlace = takesReady(ctx, current) ? "at" : "gone";
  else state.readyPlace = "before";

  return state.readyAsk;
}

/**
 * Posts `{ type: "ready" }` for an ask whose bundles settled, when its rest takes it now (F204). A newer ask owns the
 * event; an ask whose rest is not entered yet holds it for that rest; an ask whose rest was left, or does not list
 * `ready`, posts nothing, so no later rest ends at once on it.
 *
 * @param ctx - Domain context of the plugin.
 * @param ask - The number `beginAsk` gave the ask.
 */
function settleAsk(ctx: AssetsCtx, ask: number): void {
  const state = ctx.state;

  if (ask !== state.readyAsk) return;

  if (state.readyPlace === "before") {
    state.readyHeld = true;
    return;
  }

  if (state.readyPlace !== "at") return;

  state.readyPlace = "gone";
  ctx.deps.flow.inbox.post({ type: "ready" });
}

/**
 * Moves the latest `false` ask past one entered node (F204), from the `load` stage of every node. The first rest
 * entered after a transit node's ask is its rest: one that lists `ready` gets the held event now and waits for it
 * otherwise; one that does not ends the ask. Any node entered after that rest ends it too. Allocates nothing: it runs
 * on every node the graph enters.
 *
 * @param ctx - Domain context of the plugin.
 * @param node - The node entered.
 */
export function passReadyNode(ctx: AssetsCtx, node: NodeInfo): void {
  const state = ctx.state;

  if (state.readyPlace === "gone") return;

  // The ask's rest was left.
  if (state.readyPlace === "at") {
    state.readyPlace = "gone";
    return;
  }

  if (!node.rest) return;

  if (!takesReady(ctx, node)) {
    state.readyPlace = "gone";
    return;
  }

  state.readyPlace = "at";
  if (!state.readyHeld) return;

  state.readyHeld = false;
  state.readyPlace = "gone";
  ctx.deps.flow.inbox.post({ type: "ready" });
}
