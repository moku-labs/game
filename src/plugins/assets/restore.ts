/**
 * @file assets plugin — the bundles after a lost GPU device (F293). A texture whose decoded image was freed after its
 * upload (F189) cannot go onto a new device: it draws as a transparent picture there. The page reload that F189 asks
 * for does not always happen (an iOS webview keeps the page), and the renderer then restores on its own after
 * `LOSS_RECOVER_MS`. So every loss is noted, and once the renderer draws again every bundle with pictures loaded at
 * that moment is loaded again from its files (a bundle of sounds alone keeps playing): the views take the new textures
 * through `textures.invalidate`. Nothing here is on the frame path but one field read.
 */
import { unloadBundle } from "./budget";
import { loadBundle } from "./tiers";
import type { AssetsCtx, BundleRecord, State } from "./types";

/**
 * Notes a lost device, from the `renderer:device-lost` hook. Headless there is nothing to load again.
 *
 * @param state - The plugin state.
 */
export function noteLoss(state: State): void {
  if (state.io !== undefined) state.reloadAfterLoss = true;
}

/**
 * What a failed reload answers: nothing, the load logged its failure and the next use loads the bundle.
 */
function loggedByTheLoad(): void {
  // The load logged it.
}

/**
 * Tells whether a loaded bundle holds pictures: textures or atlas pages. A bundle of sounds alone has nothing on the
 * GPU and keeps playing.
 *
 * @param record - The record of a bundle.
 * @returns True for a loaded bundle with a texture or a page.
 */
function holdsPictures(record: BundleRecord): boolean {
  if (record.status !== "loaded") return false;

  return record.textures.size > 0 || record.pages.size > 0;
}

/**
 * Loads every loaded bundle with pictures again: unloaded first, all of them, so the budget pass of each load sees the
 * others gone, then loaded with the reason `"request"`. A load that fails is logged by the load itself, and the next
 * use loads it. A shared texture the unloads left (a load in flight at the loss holds it) is forgotten, not destroyed:
 * no reload takes a texture of the lost device, and the in-flight load's later give-back finds another texture (F302).
 *
 * @param ctx - Domain context of the plugin.
 */
function reloadLoaded(ctx: AssetsCtx): void {
  const names: string[] = [];

  // The names first: the unloads change the records.
  for (const [name, record] of ctx.state.records) {
    if (holdsPictures(record)) names.push(name);
  }

  for (const name of names) unloadBundle(ctx, name, "request");

  ctx.state.shared.clear();

  for (const name of names) loadBundle(ctx, name, undefined, "request").catch(loggedByTheLoad);
}

/**
 * One frame of the system `assets.restore` (phase `sync`): after a loss, the first frame whose renderer draws again
 * loads the bundles again. One field read otherwise.
 *
 * @param ctx - Domain context of the plugin.
 */
export function stepRestore(ctx: AssetsCtx): void {
  if (!ctx.state.reloadAfterLoss) return;
  if (!ctx.deps.renderer.host.ready()) return;

  ctx.state.reloadAfterLoss = false;
  reloadLoaded(ctx);
}
