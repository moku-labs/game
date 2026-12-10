/**
 * @file renderer/sync — the dev check of the drawn size (change 2026-11-29-pack-drawn-size, R9): a picture the packer
 * shrank to its `drawn` size is soft when a screen draws it larger. Once a second, after a drawn frame of a dev build,
 * every view on the stage whose texture came with a `drawn` size is measured from Pixi's world transform, fresh after
 * the render, and a key drawn more than 5 % above its limit warns once.
 */
import type { Entity } from "../../world/types";
import { underStage } from "./build";
import { hiddenOnScreen } from "./hidden";
import { resolveTexture } from "./textures";
import type { SyncCtx, View } from "./types";

/** The gap between two walks, ms. */
const DRAWN_EVERY_MS = 1000;

/** How far over its limit a view may draw before it warns: 5 %, the rounding of a layout. */
const DRAWN_SLACK = 1.05;

/**
 * Rounds to one decimal.
 *
 * @param value - The number.
 * @returns It at one decimal.
 * @example
 * ```ts
 * oneDecimal(106.04); // 106
 * ```
 */
function oneDecimal(value: number): number {
  return Math.round(value * 10) / 10;
}

/**
 * Tells whether the walk of a key measures a view: it draws that key's copy (spec 37) and is drawn, neither held nor a
 * placeholder nor hidden.
 *
 * @param view - The view.
 * @param key - The key the walk measures.
 * @returns True when the view is measured under the key.
 */
function isMeasured(view: View, key: string): boolean {
  return view.wantKey === key && !view.held && !view.placeholder && !hiddenOnScreen(view);
}

/**
 * The largest units per source pixel a key's views draw on the stage: each view's world scale over the viewport's CSS
 * px a unit. A view held, built aside, under a detached subtree or hidden is skipped; so is a placeholder, and a view
 * that wants another copy of a picture with two sizes than this key (spec 37): it is measured under the large copy's
 * key, or, while that copy is not loaded and it draws the small one in its place, not at all.
 *
 * @param sctx - Domain context of the sync module.
 * @param key - The key the walk measures.
 * @param entities - The entities tracked under the key.
 * @param pxPerUnit - The viewport's CSS px a unit.
 * @returns The largest, 0 when no view of the key is on the stage.
 */
function largestOnScreen(
  sctx: SyncCtx,
  key: string,
  entities: ReadonlySet<Entity>,
  pxPerUnit: number
): number {
  const state = sctx.ctx.state.sync;
  const stage = sctx.deps.host.stage();
  let largest = 0;

  if (stage === undefined) return 0;

  for (const entity of entities) {
    const view = state.views.get(entity);

    if (view === undefined || !isMeasured(view, key)) continue;
    if (!underStage(view.object, stage)) continue;

    const { a, b, c, d } = view.object.worldTransform;
    const across = Math.hypot(a, b);
    const down = Math.hypot(c, d);
    const units = Math.max(across, down) / pxPerUnit;

    if (units > largest) largest = units;
  }

  return largest;
}

/**
 * The dev check of the drawn size, after the stage pass of a drawn frame: returns at once inside a second of the last
 * walk; else walks every key some view draws, and warns once for a key whose texture has a limit (`drawnLimits`; the
 * small copy of a picture with two sizes has its small size, spec 37) and a view on the stage that draws that texture
 * more than 5 % above it. Allocates nothing while no key warns.
 *
 * @param sctx - Domain context of the sync module.
 * @param now - The engine's clock (`clock.now()`), ms.
 */
export function checkDrawnSize(sctx: SyncCtx, now: number): void {
  const state = sctx.ctx.state.sync;

  if (now < state.drawnCheckAt) return;

  state.drawnCheckAt = now + DRAWN_EVERY_MS;

  const pxPerUnit = sctx.ctx.state.viewport.scale;

  if (pxPerUnit <= 0) return;

  // The keys, then a lookup: a `[key, set]` entry is an array the walk would make per key (measured 64 B a key).
  for (const key of state.byKey.keys()) {
    const entities = state.byKey.get(key);

    if (entities === undefined || state.drawnWarned.has(key)) continue;

    // A check, not a view: a key it asks for is no large copy anybody wants drawn (F-WARM-LARGE).
    state.askQuiet = true;

    const texture = resolveTexture(sctx, key);

    state.askQuiet = false;
    const limit = texture === undefined ? undefined : state.drawnLimits.get(texture);

    if (texture === undefined || limit === undefined) continue;

    const units = largestOnScreen(sctx, key, entities, pxPerUnit);

    if (units <= limit * DRAWN_SLACK) continue;

    const side = Math.max(texture.width, texture.height);

    state.drawnWarned.add(key);
    sctx.ctx.log.warn("renderer: a picture is drawn larger than its drawn size", {
      key,
      drawn: oneDecimal(limit * side),
      onScreen: oneDecimal(units * side)
    });
  }
}
