/**
 * @file renderer/sync — the pick of two sizes (spec 37, change 2026-11-30-two-sizes R7): which copy of a picture with a
 * small and a large copy a `Sprite` view draws. `Sprite.detail` decides when set; otherwise the size the view is drawn
 * at rest, in units: the rest box laid out as `layoutSpriteInto` lays it, times the rest scale of the view and of every
 * `Parent` ancestor (the viewport's scale left out). Above 1.1 times the small size the view wants the large copy.
 * The pick runs when a view is built, when its key or its `detail` changes, when its key resolves again and when it is
 * hung under another parent; never per frame. It allocates nothing itself; the first read of a moved rest makes world's
 * snapshot. The texture a sprite write draws, the wanted copy or its own key in its place, is chosen here too.
 */
import type { Entity } from "../../world/types";
import { Sprite, type SpriteValue, Transform, type TransformValue } from "../components";
import type { PixiTexture } from "../types";
import { parentOf } from "./pose";
import { layoutSpriteInto, type Size } from "./sizing";
import { resolveTexture, trackKey, untrackKey } from "./textures";
import type { SyncCtx, SyncState, TexturePair, View } from "./types";

/** How many links of a `Parent` chain the pick multiplies, the view included; deeper is treated as a loop. */
const MAX_LINKS = 60;

/** How far above its small size a view is drawn before it wants the large copy: 10 %. */
const LARGE_ABOVE = 1.1;

/**
 * The scale one link of a chain draws at, the larger of its two axes: `scale` times the per-axis factor.
 *
 * @param pose - The rest pose of the link, or its `Transform`.
 * @returns The larger axis scale, never negative.
 * @example
 * ```ts
 * linkScale({ x: 0, y: 0, rotation: 0, scale: 0.5, scaleX: -3, pivot: { x: 0, y: 0 } }); // 1.5
 * ```
 */
function linkScale(pose: Readonly<TransformValue>): number {
  // A factor missing on a plain pose reads 1 on both branches, so the product is one multiplication (no box).
  const factorX = "scaleX" in pose ? (pose.scaleX ?? 1) : 1;
  const factorY = "scaleY" in pose ? (pose.scaleY ?? 1) : 1;

  return Math.max(Math.abs(pose.scale * factorX), Math.abs(pose.scale * factorY));
}

/**
 * The box a view is drawn in at rest, written into the scratch box of the sync state: per axis the rest `Sprite`'s size when above 0, else the
 * size the `Sprite` carries (a size a game's own system writes, F111, while ui records 0), else 0, which lays the
 * picture out at the texture's size; the rest's `fit` and `anchor`, else the carried ones.
 *
 * @param sctx - Domain context of the sync module.
 * @param entity - The entity of the view.
 * @param value - The `Sprite` it carries.
 * @returns The scratch box.
 */
function restBoxOf(sctx: SyncCtx, entity: Entity, value: Readonly<SpriteValue>): SpriteValue {
  const rest = sctx.ctx.deps.world.projection.restOf(entity, Sprite) ?? value;
  const box = sctx.ctx.state.sync.pick.box;

  box.width = rest.width > 0 ? rest.width : value.width;
  box.height = rest.height > 0 ? rest.height : value.height;
  box.fit = rest.fit;
  box.anchor = rest.anchor;

  return box;
}

/**
 * Tells whether a view draws a picture above 1.1 times its small size at rest: the longer side in units, its rest box
 * (`restBoxOf`) laid out over the texture's size by its `fit`, times the rest scale
 * (`restOf(Transform)`, else its `Transform`) of the view and of each `Parent` ancestor, at most 60 links. It takes the
 * pair and answers a boolean, never the units or the limit: a fraction handed to or back from a call V8 does not inline
 * is boxed (16 B a pick, measured).
 *
 * @param sctx - Domain context of the sync module.
 * @param entity - The entity of the view.
 * @param texture - The size the small copy answers (both copies answer the same).
 * @param value - The `Sprite` the entity carries.
 * @param pair - The pair of the small copy.
 * @returns True when the drawn units of the longer side are above `pair.small × 1.1`.
 */
function drawsAbove(
  sctx: SyncCtx,
  entity: Entity,
  texture: Readonly<Size>,
  value: Readonly<SpriteValue>,
  pair: Readonly<TexturePair>
): boolean {
  const { ecs, projection } = sctx.ctx.deps.world;
  const layout = sctx.ctx.state.sync.pick.layout;
  const stretch = layoutSpriteInto(layout, texture, restBoxOf(sctx, entity, value)).drawScale;
  let units = Math.max(texture.width, texture.height) * Math.max(stretch.x, stretch.y);
  let current = entity;

  // per pick: a walk up the chain, reading each link's rest, nothing made.
  for (let link = 0; link < MAX_LINKS && current !== 0; link += 1) {
    units *= linkScale(
      projection.restOf(current, Transform) ?? ecs.get(current, Transform) ?? Transform.defaults
    );
    current = parentOf(ecs, current);
  }

  return units > pair.small * LARGE_ABOVE;
}

/**
 * What a view picked for, kept in `View.pickedFor`: its `detail`, or `"auto"` without one. A write that finds another
 * picks again; `""` is a pick owed (a new view, a key resolved again).
 *
 * @param value - The `Sprite` of the view.
 * @returns `"small"`, `"large"` or `"auto"`.
 * @example
 * ```ts
 * pickedFor({ ...Sprite.defaults, texture: "board.items.bow" }); // "auto"
 * ```
 */
export function pickedFor(value: Readonly<SpriteValue>): string {
  return value.detail ?? "auto";
}

/**
 * The key of the copy a `Sprite` view wants: the large copy's key (`pair.large`) for `detail: "large"`, or with no
 * `detail` when it is drawn at rest above 1.1 times the small size; its own key otherwise, and always for a key that
 * does not resolve or resolves to a texture with no pair.
 *
 * @param sctx - Domain context of the sync module.
 * @param entity - The entity of the view.
 * @param value - The `Sprite` it carries.
 * @param own - The texture its own key resolves to, or `undefined`.
 * @returns `value.texture`, or the key of its large copy.
 */
function pickKey(
  sctx: SyncCtx,
  entity: Entity,
  value: Readonly<SpriteValue>,
  own: PixiTexture | undefined
): string {
  if (own === undefined) return value.texture;

  const pair = sctx.ctx.state.sync.pairs.get(own);
  const noChoice = pair === undefined || value.detail === "small";

  if (noChoice) return value.texture;
  if (value.detail === "large") return pair.large;

  return drawsAbove(sctx, entity, own, value, pair) ? pair.large : value.texture;
}

/**
 * Makes a view want another copy: the entry of `byKey` under the key it wanted goes, unless that is its own key, and
 * one under the new key comes, unless that is its own key. A view is tracked under its own key always.
 *
 * @param state - The sync branch of the plugin state.
 * @param entity - The entity of the view.
 * @param view - Its view.
 * @param key - The key of the copy it wants now.
 * @returns True when it wants another copy than before; an equal key touches no entry.
 */
function wantCopy(state: SyncState, entity: Entity, view: View, key: string): boolean {
  if (view.wantKey === key) return false;
  if (view.wantKey !== view.textureKey) untrackKey(state, entity, view.wantKey);

  view.wantKey = key;
  if (key !== view.textureKey) trackKey(state, entity, key);

  return true;
}

/**
 * Picks which copy a `Sprite` view wants (spec 37) from the texture its own key resolves to, which the caller resolved
 * once for the pick and the write, and moves its tracking with it.
 *
 * @param sctx - Domain context of the sync module.
 * @param entity - The entity of the view.
 * @param view - Its view, tracked under `value.texture`.
 * @param value - The `Sprite` it carries.
 * @param own - The texture `value.texture` resolves to, or `undefined`.
 * @returns True when the view wants another copy than before.
 */
export function pickWith(
  sctx: SyncCtx,
  entity: Entity,
  view: View,
  value: Readonly<SpriteValue>,
  own: PixiTexture | undefined
): boolean {
  view.pickedFor = pickedFor(value);

  return wantCopy(sctx.ctx.state.sync, entity, view, pickKey(sctx, entity, value, own));
}

/**
 * Picks again which copy a `Sprite` view wants (spec 37), resolving its own key, and moves its tracking with it. Any
 * other view, and a view whose `Sprite` names another key than the one it is tracked under (the write of that change
 * picks), is left alone.
 *
 * @param sctx - Domain context of the sync module.
 * @param entity - The entity of the view.
 * @param view - Its view.
 * @returns True when the view wants another copy than before: its texture is owed a write.
 */
export function pickCopy(sctx: SyncCtx, entity: Entity, view: View): boolean {
  if (view.kind !== "Sprite") return false;

  const value = sctx.ctx.deps.world.ecs.get(entity, Sprite);

  if (value === undefined || value.texture !== view.textureKey) return false;

  return pickWith(sctx, entity, view, value, resolveTexture(sctx, value.texture));
}

/**
 * The texture a sprite view draws: the copy it wants (`wantKey`) when that is not its own key and it answers, else its
 * own key's, which the write may have resolved already for its pick (`pick.own`). The key of the copy drawn goes in
 * `pick.drawnKey`. A view that wants its large copy asks for it first, and for its own key while the large one is not
 * there: no placeholder and no warning for the large key. A held view (a warm window kept built, a scene built aside)
 * asks quietly: nobody sees it, so a large copy nobody named is no defect yet (F-WARM-LARGE).
 *
 * @param sctx - Domain context of the sync module.
 * @param entity - The entity of the view.
 * @param view - The view.
 * @param key - Its own key, the `Sprite`'s `texture`.
 * @param resolved - True when the write resolved the own key into `pick.own`.
 * @returns The texture, or `undefined` when the own key answers nothing.
 */
export function drawnTexture(
  sctx: SyncCtx,
  entity: Entity,
  view: View,
  key: string,
  resolved: boolean
): PixiTexture | undefined {
  const state = sctx.ctx.state.sync;
  const scratch = state.pick;
  let wanted: PixiTexture | undefined;

  if (view.wantKey !== key) {
    // Only the dev warning of `assets` reads the quiet ask. A positive branch: a release build's define folds it.
    if (typeof __MOKU_GAME_DEV__ !== "undefined" && __MOKU_GAME_DEV__) {
      state.askQuiet = sctx.ctx.deps.world.projection.isBuilding(entity);
    }

    wanted = resolveTexture(sctx, view.wantKey);
    state.askQuiet = false;
  }

  if (wanted !== undefined) {
    scratch.drawnKey = view.wantKey;

    return wanted;
  }

  scratch.drawnKey = key;

  return resolved ? scratch.own : resolveTexture(sctx, key);
}
