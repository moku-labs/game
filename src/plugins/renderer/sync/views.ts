/**
 * @file renderer/sync — one view per entity: build it from the components, write every value,
 * hang it in its layer or under its parent, and give it back to the pool when it leaves.
 */
import { Layer } from "../../world/ecs/define";
import type { Entity } from "../../world/types";
import {
  Display,
  NineSlice,
  Shape,
  type ShapeValue,
  Sprite,
  type SpriteValue,
  Transform
} from "../components";
import type {
  PixiContainer,
  PixiGraphics,
  PixiModule,
  PixiSprite,
  PixiTexture,
  Point
} from "../types";
import { adaptersOn, clearAdapters, createAdapterObject, writeAdapterAlpha } from "./adapters";
import {
  applyArea,
  applyFilters,
  clearArea,
  clearFilters,
  filtersOf,
  moveArea,
  moveFilters
} from "./filters";
import { clearFonts } from "./fonts";
import { freeAllGoing } from "./going";
import { forgetBuild, holds, holdView, leaveHeld } from "./held";
import { clearHidden, setHidden, writeRenderable } from "./hidden";
import { makeHollow } from "./hollow";
import { labelOf } from "./labels";
import { clearLayers, layerContainer, resort } from "./layers";
import { stopLeave } from "./leave";
import { bordersInto, drawOutline, type OutlineShape, type SliceBorders } from "./outline";
import { noteLeaving } from "./overlay-range";
import { stopOverlays } from "./overlay-state";
import { drawnTexture, pickedFor, pickWith } from "./pick";
import {
  acquire,
  destroyPools,
  detach,
  dropMask,
  dropOutline,
  isGraphics,
  isHollow,
  isNineSlice,
  isSprite,
  poolKeyOf,
  release,
  releaseObject,
  WRAPPER_POOL,
  wrapperOf
} from "./pools";
import { isLeaving, parentOf } from "./pose";
import { drawShapePath, isEmptyArc, paintShape } from "./shape-path";
import { isShapeView, type ShapeView, shapeViewClass } from "./shape-view";
import { anchoredBoxInto, boxInto, createSpriteLayout, layoutSpriteInto } from "./sizing";
import {
  clearFrames,
  coverTexture,
  PLACEHOLDER_SIZE,
  PLACEHOLDER_TINT,
  placeholderTexture,
  releaseCover,
  resolveTexture,
  trackKey,
  untrackKey,
  warnMissing
} from "./textures";
import type {
  ClipDrawn,
  DisplayEntry,
  DrawnShape,
  HitBox,
  SliceLike,
  SyncCtx,
  SyncState,
  View,
  ViewKind
} from "./types";
import { stopUploads } from "./upload";
import { stopWarm } from "./warm";

/**
 * Which component gives an entity its display object, and what it draws.
 */
type Visual = {
  kind: ViewKind;
  textureKey: string;
  /** A `NineSlice` with `hollow: true`: the engine's rim-only object draws it (F59). */
  hollow: boolean;
  /** The registration behind an adapter view; `undefined` for a built-in one. */
  display: DisplayEntry | undefined;
};

/**
 * A display object and, for an adapter view, the component value it was built from; `blank` for the plain container
 * of a `Shape` built while it draws nothing (spec 26 R1.3a).
 */
type BuiltObject = { object: PixiContainer; value: Readonly<object> | undefined; blank: boolean };

/** A point of Pixi that `sync` writes: a position, a scale, a pivot, an anchor. */
type WritablePoint = { x: number; y: number; set(x: number, y?: number): void };

/** The tint that leaves a colour as it is: a painted shape's, and the white a tinted shape's path is drawn in. */
const WHITE = 0xff_ff_ff;

/** What `applyAlpha` reads of a visual's component: its alpha. */
type Faded = { alpha: number };

/** The alpha of a visual whose component is gone: drawn whole. */
const OPAQUE: Readonly<Faded> = Object.freeze({ alpha: 1 });

/** The box of the placeholder square on an axis without a size. */
const PLACEHOLDER_BOX = Object.freeze({ width: PLACEHOLDER_SIZE, height: PLACEHOLDER_SIZE });

/**
 * The layout every sprite write fills and reads at once: per frame, reused, no allocation (one write at a time, in the
 * sync pass).
 */
const LAYOUT = createSpriteLayout();

/** The slice widths of the nine-slice being written: per write, reused, as `LAYOUT`. */
const BORDERS: SliceBorders = { left: 0, top: 0, right: 0, bottom: 0 };

/** What the outline of the nine-slice being written is drawn from, written in place, as `LAYOUT`. */
const OUTLINE: OutlineShape = { entity: 0, width: 0, height: 0, borders: BORDERS, missing: false };

/** The box a clipping nine-slice masks its children with, as the shape value `applyClip` reads, written in place. */
const NINE_CLIP: ShapeValue = { ...Shape.defaults };

/**
 * The depth of a wrapper's own visual among the wrapper's children: a child at `Order` 0 or more draws above it, one
 * at −1 or less below it, and a ui child at `zIndex` 0 (an `Order` between −0.5 and 0) above it too (spec 16 U1.8).
 * The hit test reads it too: a blank host's own box is tested where its visual would sit (spec 26 R1.3a).
 */
export const VISUAL_DEPTH = -0.5;

/** The pool of a `Shape`'s `Graphics`: its key made once, so a fill builds no string. */
const SHAPE_GRAPHICS_POOL = poolKeyOf("Shape", "", false);

/** The pool of a `Shape`'s shape view: its key made once, so a fill builds no string. */
const SHAPE_VIEW_POOL = poolKeyOf("Shape", "", true);

/**
 * Marks an entity before a write that changes what Pixi holds for its view: the demand module judges the view as it
 * was drawn. A second mark of the frame costs a lookup.
 *
 * @param sctx - Domain context of the sync module.
 * @param entity - The entity whose view is about to change.
 */
function markView(sctx: SyncCtx, entity: Entity): void {
  sctx.deps.demand.mark(entity);
}

/**
 * Marks an entity before a write of its own top's transform: the frame is decided as for any mark, and a kept picture
 * of the view only moves (spec 23 P9.4).
 *
 * @param sctx - Domain context of the sync module.
 * @param entity - The entity whose top is about to move.
 */
function markMoved(sctx: SyncCtx, entity: Entity): void {
  sctx.deps.demand.markMoved(entity);
}

/**
 * Writes a point only when it differs from what Pixi holds, and marks the entity before: a move of the view's own top,
 * or a change of what it draws for a node inside it.
 *
 * @param sctx - Domain context of the sync module.
 * @param entity - The entity of the view.
 * @param point - The point of the display object.
 * @param x - The new x.
 * @param y - The new y.
 * @param mark - The mark to make: `markMoved` for the top, `markView` inside it.
 */
function writePoint(
  sctx: SyncCtx,
  entity: Entity,
  point: WritablePoint,
  x: number,
  y: number,
  mark: (sctx: SyncCtx, entity: Entity) => void = markView
): void {
  if (point.x === x && point.y === y) return;

  mark(sctx, entity);
  point.set(x, y);
}

/**
 * Tells whether a value is a Pixi display object, so a `Display` component can be trusted.
 *
 * @param value - What the game put in the component.
 * @returns True when it can be added to a container.
 */
function isDisplayObject(value: unknown): value is PixiContainer {
  return (
    typeof value === "object" && value !== null && "addChild" in value && "getLocalBounds" in value
  );
}

/**
 * What a visual is called in a message and in a label: the component name.
 *
 * @param visual - The visual of an entity.
 * @returns `"Sprite"`, `"Shape"`, or the name of the component an adapter draws.
 */
function nameOf(visual: Visual): string {
  return visual.display?.component.componentName ?? visual.kind;
}

/**
 * The layer an entity names.
 *
 * @param sctx - Domain context of the sync module.
 * @param entity - The entity.
 * @returns The layer name, or `""` when the entity names none.
 */
function layerNameOf(sctx: SyncCtx, entity: Entity): string {
  return sctx.ctx.deps.world.ecs.get(entity, Layer)?.name ?? "";
}

/**
 * Reports an entity that wants a layer the scene does not declare, naming the projected item it
 * came from so the message points at the game code.
 *
 * @param sctx - Domain context of the sync module.
 * @param entity - The entity.
 * @param name - The layer it asked for.
 */
function warnUnknownLayer(sctx: SyncCtx, entity: Entity, name: string): void {
  sctx.ctx.log.warn("renderer: entity is not drawn, unknown layer", {
    entity,
    layer: name,
    from: sctx.ctx.deps.world.projection.keyOf(entity)
  });
}

/**
 * Decides which component gives an entity its display object. An entity has one visual: the
 * order `Sprite`, `NineSlice`, `Display` decides, and the others are reported.
 *
 * @param sctx - Domain context of the sync module.
 * @param entity - The entity.
 * @returns The kind and its texture key, or `undefined` when the entity draws nothing.
 */
export function visualOf(sctx: SyncCtx, entity: Entity): Visual | undefined {
  const ecs = sctx.ctx.deps.world.ecs;
  const found: Visual[] = [];
  const sprite = ecs.get(entity, Sprite);
  const nine = ecs.get(entity, NineSlice);

  if (sprite !== undefined) {
    found.push({ kind: "Sprite", textureKey: sprite.texture, hollow: false, display: undefined });
  }

  if (nine !== undefined) {
    found.push({
      kind: "NineSlice",
      textureKey: nine.texture,
      hollow: nine.hollow === true,
      display: undefined
    });
  }

  if (ecs.has(entity, Shape)) {
    // `hollow` marks a shape the shape view draws (hot path 5).
    found.push({
      kind: "Shape",
      textureKey: "",
      hollow: drawnByShapeView(ecs.get(entity, Shape)),
      display: undefined
    });
  }

  if (ecs.has(entity, Display)) {
    found.push({ kind: "Display", textureKey: "", hollow: false, display: undefined });
  }

  for (const entry of adaptersOn(sctx, entity)) {
    found.push({ kind: "adapter", textureKey: "", hollow: false, display: entry });
  }

  if (found.length > 1) {
    sctx.ctx.log.warn("renderer: entity has more than one visual", {
      entity,
      kinds: found.map(visual => nameOf(visual))
    });
  }

  return found[0];
}

/**
 * Moves a view to another texture key: the pool it goes back to and the invalidate table follow. The copy it wanted
 * goes with the old key (spec 37): it wants the new key until it is picked again.
 *
 * @param state - The sync branch of the plugin state.
 * @param entity - The entity.
 * @param view - Its view.
 * @param key - The new asset key.
 */
function retargetKey(state: SyncState, entity: Entity, view: View, key: string): void {
  if (view.textureKey === key) return;

  untrackKey(state, entity, view.textureKey);
  if (view.wantKey !== view.textureKey) untrackKey(state, entity, view.wantKey);
  view.textureKey = key;
  view.wantKey = key;
  // Another key: the picture of the old one is let go (F-UNLOAD-DRAWN).
  view.base = undefined;
  view.poolKey = poolKeyOf(view.kind, key, isHollow(view.object));
  if (key !== "") trackKey(state, entity, key);
}

/**
 * The Pixi blend mode a `blend` of a `Sprite` or a `NineSlice` draws with: `"add"` and `"screen"` as they are, Pixi's
 * own blends of the sprite batch; `"inherit"`, what a fresh object holds, for `"normal"` and a value without the field.
 * Any other string (Pixi's advanced modes, `"multiply"`, a typo) is never handed to Pixi, which would draw an advanced
 * mode through a filter pass of its own: it draws normally, and each such value is warned once per run.
 *
 * @param sctx - Domain context of the sync module.
 * @param blend - The component's `blend`, as a game wrote it.
 * @returns The Pixi blend mode.
 */
function blendModeOf(sctx: SyncCtx, blend: string | undefined): "inherit" | "add" | "screen" {
  if (blend === undefined || blend === "normal") return "inherit";
  if (blend === "add" || blend === "screen") return blend;

  const warned = sctx.ctx.state.sync.blendWarned;

  // per sync of a refused value: a set lookup, no detail object after the first.
  if (!warned.has(blend)) {
    warned.add(blend);
    sctx.ctx.log.warn("renderer:blend-unknown", { blend });
  }

  return "inherit";
}

/**
 * Writes the blend of a sprite or a nine-slice on its own object, never on the wrapper: a glow blends its own pixels,
 * not its children's. Only a mode that differs from what Pixi holds is written, the entity marked before: Pixi rebuilds
 * the instructions of the render group on a new mode.
 *
 * @param sctx - Domain context of the sync module.
 * @param entity - The entity.
 * @param object - The view's own object: the sprite, or the nine-slice, filled or hollow.
 * @param blend - The component's `blend`.
 */
function writeBlend(
  sctx: SyncCtx,
  entity: Entity,
  object: PixiContainer,
  blend: string | undefined
): void {
  const mode = blendModeOf(sctx, blend);

  if (object.blendMode === mode) return;

  markView(sctx, entity);
  object.blendMode = mode;
}

/**
 * Notes the texture a view is written with, and the key it was resolved for. A key that answers nothing keeps the one
 * the view draws while that waits to be freed: its bundle was unloaded under the view, which draws on with it until the
 * bundle is back or the view goes (F-UNLOAD-DRAWN). A view that never drew it has none, and gets the placeholder.
 *
 * @param state - The sync branch of the plugin state.
 * @param view - The view.
 * @param found - The texture its key answers now, or `undefined`.
 * @param key - The key it was resolved for.
 */
function noteBase(state: SyncState, view: View, found: PixiTexture | undefined, key: string): void {
  if (found === undefined && view.base !== undefined && state.going.waiting.has(view.base)) return;

  view.base = found;
  view.baseKey = key;
}

/**
 * Takes a destroyed texture off an object that goes to its pool: the texture is freed when nobody draws it, and the pool
 * would keep it (F-UNLOAD-DRAWN).
 *
 * @param sctx - Domain context of the sync module.
 * @param view - The view that drew the object.
 * @param object - The object.
 */
function dropGoing(sctx: SyncCtx, view: View, object: PixiContainer): void {
  if (view.base === undefined || !sctx.ctx.state.sync.going.waiting.has(view.base)) return;

  const white = placeholderTexture(sctx);

  if (white !== undefined && (isSprite(object) || isNineSlice(object))) object.texture = white;
}

/**
 * Writes the texture and the tint of a sprite, each only when it differs from what Pixi holds.
 *
 * @param sctx - Domain context of the sync module.
 * @param entity - The entity.
 * @param object - The sprite object.
 * @param texture - The texture to draw, or `undefined` to keep the one it has.
 * @param tint - The tint.
 */
function writeLook(
  sctx: SyncCtx,
  entity: Entity,
  object: PixiSprite,
  texture: PixiTexture | undefined,
  tint: number
): void {
  if (texture !== undefined && object.texture !== texture) {
    markView(sctx, entity);
    object.texture = texture;
  }

  if (object.tint !== tint) {
    markView(sctx, entity);
    object.tint = tint;
  }
}

/**
 * Draws the magenta square of a sprite whose key nothing answers: the 1x1 white texture
 * stretched to the box, 64 x 64 on an axis without a size.
 *
 * @param sctx - Domain context of the sync module.
 * @param entity - The entity.
 * @param object - The sprite object.
 * @param view - Its view.
 * @param value - The sprite component.
 * @param texture - The placeholder texture, or `undefined` while inert.
 */
function drawPlaceholder(
  sctx: SyncCtx,
  entity: Entity,
  object: PixiSprite,
  view: View,
  value: Readonly<SpriteValue>,
  texture: PixiTexture | undefined
): void {
  const box = boxInto(LAYOUT.box, PLACEHOLDER_BOX, value);

  writeLook(sctx, entity, object, texture, PLACEHOLDER_TINT);
  writePoint(sctx, entity, object.anchor, value.anchor.x, value.anchor.y);
  view.drawScale.x = box.width;
  view.drawScale.y = box.height;
  anchoredBoxInto(view.hitBox, value.anchor, box);
}

/**
 * Records the crop a view shows now, and lets go of the one it showed before, so a resized or
 * re-keyed cover sprite never leaves a crop behind.
 *
 * @param sctx - Domain context of the sync module.
 * @param entity - The entity.
 * @param view - Its view.
 * @param frameKey - The `frames` key of the crop it shows now; `""` for none.
 */
function showCover(sctx: SyncCtx, entity: Entity, view: View, frameKey: string): void {
  if (view.frameKey === frameKey) return;

  releaseCover(sctx.ctx.state.sync, entity, view.frameKey);
  view.frameKey = frameKey;
}

/**
 * Tells whether the renderer writes the alpha of a view: the three built-in visuals. A `Display`
 * object belongs to the game and an adapter object to the plugin that draws it; their alpha is
 * theirs.
 *
 * @param view - The view.
 * @returns True for a `Sprite`, a `NineSlice` and a `Shape`.
 */
function ownsAlpha(view: View): boolean {
  return view.kind === "Sprite" || view.kind === "NineSlice" || view.kind === "Shape";
}

/**
 * Writes the alpha of a built-in visual. It fades the entity's whole subtree: on a view with a
 * wrapper it goes on the wrapper, over the visual and the children, and the visual inside stays
 * at 1, so the alpha is applied once. A view without a wrapper keeps it on its object. Only a
 * value that differs from what Pixi holds is written, and the entity is marked before, as a move
 * of its top (F120): a kept picture of the view is taken without its top's alpha, and its quad
 * draws it at that alpha, as a move draws it at another place. A view
 * drawn at alpha 0, its HUD factor counted, is not drawn at all (spec 26 B9): it leaves Pixi's
 * build, its bounds and the passes of its filters, with its subtree.
 *
 * @param sctx - Domain context of the sync module.
 * @param entity - The entity.
 * @param view - The view of a `Sprite`, a `NineSlice` or a `Shape`.
 * @param look - The component whose `alpha` it draws; the view's HUD factor multiplies it. The component, not the
 *   number: a double handed to a call is boxed, and an alpha tween writes every frame.
 */
function applyAlpha(sctx: SyncCtx, entity: Entity, view: View, look: Readonly<Faded>): void {
  const target = view.wrapper ?? view.object;
  // A HUD part an overlay fades draws its own alpha times the factor (spec 22 O7.4); every other view at 1.
  const drawn = look.alpha * view.hud;

  if (target.alpha !== drawn) {
    markMoved(sctx, entity);
    target.alpha = drawn;
  }

  if (view.wrapper !== undefined && view.object.alpha !== 1) {
    markView(sctx, entity);
    view.object.alpha = 1;
  }

  setHidden(sctx, entity, view, "alpha", drawn <= 0);
}

/**
 * The component of a built-in visual whose alpha it draws, before the HUD factor.
 *
 * @param sctx - Domain context of the sync module.
 * @param entity - The entity.
 * @param view - The view of a `Sprite`, a `NineSlice` or a `Shape`.
 * @returns The component, or an alpha of 1 when it has none.
 */
function componentAlpha(sctx: SyncCtx, entity: Entity, view: View): Readonly<Faded> {
  const ecs = sctx.ctx.deps.world.ecs;

  if (view.kind === "Sprite") return ecs.get(entity, Sprite) ?? OPAQUE;
  if (view.kind === "NineSlice") return ecs.get(entity, NineSlice) ?? OPAQUE;

  return ecs.get(entity, Shape) ?? OPAQUE;
}

/**
 * Fades a HUD part by the factor the overlays give it (spec 22 O7.4), marked before. A built-in visual multiplies its
 * own alpha by it, on its top; any other view (a text, a game's object) gets a wrapper whose alpha is the factor, so
 * its adapter keeps writing its own object's alpha. An equal factor writes nothing.
 *
 * @param sctx - Domain context of the sync module.
 * @param entity - The entity of the part.
 * @param view - Its view.
 * @param factor - The factor, 0 to 1.
 */
export function applyHud(sctx: SyncCtx, entity: Entity, view: View, factor: number): void {
  if (view.hud === factor) return;

  markView(sctx, entity);
  view.hud = factor;
  // A new alpha on the chain of the part's subtree: the walks of `shown` are taken again (E4).
  sctx.ctx.state.sync.passesVersion += 1;

  if (ownsAlpha(view)) {
    applyAlpha(sctx, entity, view, componentAlpha(sctx, entity, view));

    return;
  }

  const wrapper = ensureWrapper(sctx, entity);

  if (wrapper !== undefined && wrapper.alpha !== factor) wrapper.alpha = factor;
  if (view.kind === "adapter") writeAdapterAlpha(sctx, entity, view);
}

/**
 * Draws a HUD part at the pose of a HUD return's walk (F245): the six numbers of `pose` (`dx`, `dy`, `rotation`, `scale`,
 * `scaleX`, `scaleY`) compared with the view's, and only when one differs written there and composed onto the part's
 * top by `applyTransform`, which marks the move. The ECS `Transform` is never written: layout, hit boxes of the game
 * and snapshots never see the pose. A pose equal to the view's writes nothing.
 *
 * @param sctx - Domain context of the sync module.
 * @param entity - The entity of the part.
 * @param view - Its view.
 * @param pose - The six numbers, rest `0, 0, 0, 1, 1, 1`.
 */
export function applyHudPose(
  sctx: SyncCtx,
  entity: Entity,
  view: View,
  pose: Readonly<Float64Array>
): void {
  if (!writeHudPose(view, pose)) return;

  // The whole transform is written, its rotation too.
  view.hudTurned = false;
  applyTransform(sctx, entity, view);
}

/**
 * Writes the pose of a HUD return's walk (F245) into a view's six `hud*` numbers when one differs, and nothing else; a
 * new rotation is noted in `hudTurned`. The caller composes the pose onto the part's top: `applyTransform`, or in the
 * step of the HUD parts `applyHudTop` and `applyHudTurn`, each in a walk of its own after the walk that samples the
 * poses, so the numbers Pixi takes are not handed across a call V8 does not inline.
 *
 * @param view - The view of the part.
 * @param pose - The six numbers, rest `0, 0, 0, 1, 1, 1`.
 * @returns True when the view's pose changed: its top owes a transform write.
 */
export function writeHudPose(view: View, pose: Readonly<Float64Array>): boolean {
  // per frame and part: six numbers read by index and compared, nothing written at rest.
  const dx = pose[0] ?? 0;
  const dy = pose[1] ?? 0;
  const rotation = pose[2] ?? 0;
  const scale = pose[3] ?? 1;
  const scaleX = pose[4] ?? 1;
  const scaleY = pose[5] ?? 1;

  if (
    view.hudDx === dx &&
    view.hudDy === dy &&
    view.hudRotation === rotation &&
    view.hudScale === scale &&
    view.hudScaleX === scaleX &&
    view.hudScaleY === scaleY
  ) {
    return false;
  }

  if (view.hudRotation !== rotation) view.hudTurned = true;

  view.hudDx = dx;
  view.hudDy = dy;
  view.hudRotation = rotation;
  view.hudScale = scale;
  view.hudScaleX = scaleX;
  view.hudScaleY = scaleY;

  return true;
}

/**
 * Writes the `Sprite` component onto its display object: the texture, or its crop for a `"cover"`
 * sprite, the blend, the stretch into the box, and the box as the hit box, the anchor applied. The stretch and
 * the hit box are written into the view's own objects. A new stretch of a view without a wrapper
 * changes the object's own units, so its filter area is written again (B4); a write that keeps it (an
 * alpha tween, a tint) writes no area.
 *
 * @param sctx - Domain context of the sync module.
 * @param entity - The entity.
 * @param view - Its view.
 * @returns True when the stretch changed: the transform, which folds it into the scale, is owed a write.
 */
export function applySprite(sctx: SyncCtx, entity: Entity, view: View): boolean {
  const stretch = view.drawScale;
  // Compared by its numbers: the view keeps one stretch object, written in place.
  const x = stretch.x;
  const y = stretch.y;

  writeSprite(sctx, entity, view);

  const stretched = stretch.x !== x || stretch.y !== y;

  if (stretched && view.wrapper === undefined && sctx.ctx.state.sync.areas.has(entity)) {
    applyArea(sctx, entity, view);
  }

  return stretched;
}

/**
 * The body of `applySprite`: the texture or its crop, the blend, the stretch, the anchor and the hit box. A new key or
 * a new `detail` picks the copy again (spec 37). The view draws the copy it wants (`wantKey`); while the large copy
 * answers nothing it draws its own key, with no placeholder and no warning for the large one.
 *
 * @param sctx - Domain context of the sync module.
 * @param entity - The entity.
 * @param view - Its view.
 */
function writeSprite(sctx: SyncCtx, entity: Entity, view: View): void {
  const value = sctx.ctx.deps.world.ecs.get(entity, Sprite);
  const object = view.object;

  if (value === undefined || !isSprite(object)) return;

  const scratch = sctx.ctx.state.sync.pick;
  // Pick the copy again when it is owed (a build, a key resolved again) or the key or the `detail` changed: per frame
  // two compares; the own key is resolved once for the pick and the write.
  const owed = value.texture !== view.textureKey || pickedFor(value) !== view.pickedFor;

  if (owed) {
    retargetKey(sctx.ctx.state.sync, entity, view, value.texture);
    scratch.own = resolveTexture(sctx, value.texture);
    pickWith(sctx, entity, view, value, scratch.own);
  }

  // Resolve what to draw, without a result object (an alpha tween writes this every frame); none is the placeholder.
  const found = drawnTexture(sctx, entity, view, value.texture, owed);

  noteBase(sctx.ctx.state.sync, view, found, scratch.drawnKey);
  scratch.own = undefined;

  const texture = view.base;

  if (texture === undefined) warnMissing(sctx, value.texture);

  view.placeholder = texture === undefined;
  applyAlpha(sctx, entity, view, value);
  // On the placeholder too: a glow turned off while its new key is missing draws normally.
  writeBlend(sctx, entity, object, value.blend);

  if (texture === undefined) {
    showCover(sctx, entity, view, "");
    drawPlaceholder(sctx, entity, object, view, value, placeholderTexture(sctx));

    return;
  }

  // Lay the drawn copy out in the box, a cover sprite through its crop, and record the stretch and the hit box.
  const layout = layoutSpriteInto(LAYOUT, texture, value);

  if (layout.cover) {
    const cover = coverTexture(sctx, entity, view.baseKey, texture, layout.box, layout.crop);

    writeLook(sctx, entity, object, cover.texture, value.tint);
    showCover(sctx, entity, view, cover.frameKey);
  } else {
    writeLook(sctx, entity, object, texture, value.tint);
    showCover(sctx, entity, view, "");
  }

  writePoint(sctx, entity, object.anchor, layout.anchor.x, layout.anchor.y);
  view.drawScale.x = layout.drawScale.x;
  view.drawScale.y = layout.drawScale.y;
  anchoredBoxInto(view.hitBox, value.anchor, layout.box);
}

/**
 * Keeps the debug outline of a nine-slice in step: drawn into its wrapper while the component or
 * the global switch asks for it, gone otherwise. An outline that stands is drawn again only when
 * the panel changed.
 *
 * @param sctx - Domain context of the sync module.
 * @param view - The view of the nine-slice.
 * @param shape - What the outline is drawn from.
 * @param debug - The component's own `debug`.
 * @param changed - True when a field of the panel differed in this write.
 */
function applyOutline(
  sctx: SyncCtx,
  view: View,
  shape: OutlineShape,
  debug: boolean,
  changed: boolean
): void {
  const pixi = sctx.deps.host.pixi();

  if (!(debug || sctx.ctx.state.sync.debug.nineSlice) || pixi === undefined) {
    if (view.outline !== undefined) markView(sctx, shape.entity);
    dropOutline(view);

    return;
  }

  if (view.outline !== undefined && !changed) return;

  const wrapper = ensureWrapper(sctx, shape.entity);

  if (wrapper === undefined) return;

  markView(sctx, shape.entity);
  drawOutline(pixi, wrapper, view, shape);
  sctx.ctx.state.sync.redraws += 1;
}

/**
 * Writes one number of a nine-slice only when it differs from what the object holds: Pixi rebuilds the
 * panel on every write of a width, even an equal one, and the rim-only object rewrites its vertices.
 *
 * @param sctx - Domain context of the sync module.
 * @param entity - The entity.
 * @param object - Pixi's nine-slice sprite, or the engine's rim-only one.
 * @param field - Which number.
 * @param value - The new number.
 * @returns True when it was written.
 */
function writeSlice(
  sctx: SyncCtx,
  entity: Entity,
  object: SliceLike,
  field: "leftWidth" | "topHeight" | "rightWidth" | "bottomHeight" | "width" | "height" | "tint",
  value: number
): boolean {
  if (object[field] === value) return false;

  markView(sctx, entity);
  object[field] = value;

  return true;
}

/**
 * Writes the `NineSlice` component onto its display object and recomputes the hit box. Pixi reads
 * a texture's borders only in the constructor, so they are copied here on every write: a pooled
 * object, a new key and a reloaded bundle all get the insets of the texture they draw now. A `hollow` that flipped
 * swaps the view's object first (F59), and the blend is written on the object drawn now. The hit box is the whole
 * panel, hollow or not. A write that changes nothing, or only the size, allocates nothing: the borders, the outline's
 * shape and the clip's box are written in place.
 *
 * @param sctx - Domain context of the sync module.
 * @param entity - The entity.
 * @param view - Its view.
 */
export function applyNineSlice(sctx: SyncCtx, entity: Entity, view: View): void {
  const value = sctx.ctx.deps.world.ecs.get(entity, NineSlice);

  if (value === undefined || !isNineSlice(view.object)) return;
  // F59: the other object draws the panel from this write on.
  if (isHollow(view.object) !== (value.hollow === true)) swapSlice(sctx, entity, view);

  const object = view.object;

  if (!isNineSlice(object)) return;

  retargetKey(sctx.ctx.state.sync, entity, view, value.texture);

  // Resolve the texture and its borders; per write: no result object.
  noteBase(sctx.ctx.state.sync, view, resolveTexture(sctx, value.texture), value.texture);

  const resolved = view.base;
  const missing = resolved === undefined;

  if (missing) warnMissing(sctx, value.texture);

  const texture = resolved ?? placeholderTexture(sctx);
  const borders = bordersInto(texture, BORDERS);

  // Write the texture, the insets, the tint, the alpha and the size: each only when it differs.
  view.placeholder = missing;

  let changed = false;

  if (texture !== undefined && object.texture !== texture) {
    markView(sctx, entity);
    object.texture = texture;
    changed = true;
  }

  changed = writeSlice(sctx, entity, object, "leftWidth", borders.left) || changed;
  changed = writeSlice(sctx, entity, object, "topHeight", borders.top) || changed;
  changed = writeSlice(sctx, entity, object, "rightWidth", borders.right) || changed;
  changed = writeSlice(sctx, entity, object, "bottomHeight", borders.bottom) || changed;
  changed =
    writeSlice(sctx, entity, object, "tint", missing ? PLACEHOLDER_TINT : value.tint) || changed;
  applyAlpha(sctx, entity, view, value);
  // On the object drawn now: after a `hollow` flip, the one `swapSlice` hung.
  writeBlend(sctx, entity, object, value.blend);
  changed = writeSlice(sctx, entity, object, "width", value.width) || changed;
  changed = writeSlice(sctx, entity, object, "height", value.height) || changed;

  // Record the hit box, then keep the outline and the clip in step.
  writeHitBox(view.hitBox, value.width, value.height);
  OUTLINE.entity = entity;
  OUTLINE.width = value.width;
  OUTLINE.height = value.height;
  OUTLINE.missing = missing;
  applyOutline(sctx, view, OUTLINE, value.debug, changed);
  NINE_CLIP.w = value.width;
  NINE_CLIP.h = value.height;
  NINE_CLIP.clip = value.clip;
  applyClip(sctx, entity, view, NINE_CLIP);
}

/**
 * A new nine-slice object of one kind: the engine's rim-only mesh, or Pixi's `NineSliceSprite`; both of the white
 * texture until the first write.
 *
 * @param sctx - Domain context of the sync module.
 * @param pixi - The Pixi module.
 * @param hollow - True for the rim-only object.
 * @returns The object.
 */
function newSlice(sctx: SyncCtx, pixi: PixiModule, hollow: boolean): PixiContainer {
  return hollow
    ? makeHollow(sctx.ctx.state.sync, pixi)
    : new pixi.NineSliceSprite({ texture: pixi.Texture.WHITE });
}

/**
 * Gives a nine-slice view whose `hollow` flipped the other object (F59), on the write that flipped it: the view gets
 * its wrapper first (it keeps the pose, the alpha, the filters, the clip and the outline), then the other kind takes
 * the old object's place in it, out of its pool or new, and the old object goes back to its own pool. The entity, its
 * children and its hit box stay as they were; the caller writes the new object in full.
 *
 * @param sctx - Domain context of the sync module.
 * @param entity - The entity.
 * @param view - Its view, drawn by a nine-slice object.
 */
function swapSlice(sctx: SyncCtx, entity: Entity, view: View): void {
  const pixi = sctx.deps.host.pixi();
  const wrapper = ensureWrapper(sctx, entity);

  if (pixi === undefined || wrapper === undefined) return;

  const state = sctx.ctx.state.sync;
  const old = view.object;
  const hollow = !isHollow(old);
  const poolKey = poolKeyOf("NineSlice", view.textureKey, hollow);
  const next = acquire(state, poolKey) ?? newSlice(sctx, pixi, hollow);

  // Structural: another object draws the panel.
  markView(sctx, entity);
  next.label = old.label;
  next.zIndex = old.zIndex;
  wrapper.addChildAt(next, Math.max(0, wrapper.children.indexOf(old)));
  state.entityOf.delete(old);
  state.entityOf.set(next, entity);
  view.object = next;
  dropGoing(sctx, view, old);
  releaseObject(sctx, old, view.poolKey);
  view.poolKey = poolKey;
  writeRenderable(view);
  applyTransform(sctx, entity, view);
}

/**
 * Gives a clipping view the masked container its children hang in, next to its own visual in the
 * wrapper. The children already in the wrapper move into it with their depth; the visual and the
 * debug outline stay outside, so the mask never cuts them.
 *
 * @param pixi - The Pixi module.
 * @param entity - The entity.
 * @param view - Its view.
 * @param wrapper - Its wrapper.
 * @returns The masked container.
 */
function ensureClipped(
  pixi: PixiModule,
  entity: Entity,
  view: View,
  wrapper: PixiContainer
): PixiContainer {
  if (view.clipped !== undefined) return view.clipped;

  const clipped = new pixi.Container();

  clipped.label = `children#${entity}`;
  clipped.sortableChildren = true;

  // Each move takes the child out of the list walked: the index moves on only past a node that stays, or a walk
  // that always moved on would skip every other child (F57).
  let index = 0;

  for (let child = wrapper.children[0]; child !== undefined; child = wrapper.children[index]) {
    if (child === view.object || child === view.outline) index += 1;
    else clipped.addChild(child);
  }

  wrapper.addChild(clipped);
  view.clipped = clipped;

  return clipped;
}

/**
 * Keeps the clip rectangle of a view in step with its value: a clipping view masks the container
 * its children hang in, never its own visual, and a view that stopped clipping loses both mask
 * and container. A nine-slice clips through the plain rectangle of its box, handed in as a shape
 * value.
 *
 * @param sctx - Domain context of the sync module.
 * @param entity - The entity.
 * @param view - Its view.
 * @param value - The shape the mask is drawn from, and whether it clips.
 */
function applyClip(sctx: SyncCtx, entity: Entity, view: View, value: Readonly<ShapeValue>): void {
  const pixi = sctx.deps.host.pixi();

  if (!value.clip || pixi === undefined) {
    if (view.mask !== undefined || view.clipped !== undefined) markView(sctx, entity);
    dropMask(view);
    view.clipDrawn = undefined;

    return;
  }

  const wrapper = ensureWrapper(sctx, entity);

  if (wrapper === undefined) return;

  // Creating the masked container and the mask is structural.
  if (view.clipped === undefined || view.mask === undefined) markView(sctx, entity);

  const clipped = ensureClipped(pixi, entity, view, wrapper);
  const mask = view.mask ?? new pixi.Graphics();

  if (view.mask === undefined) mask.label = `clip#${entity}`;

  // The path of the mask is drawn again only when its rectangle changed.
  if (view.mask === undefined || !sameClip(view.clipDrawn, value)) {
    markView(sctx, entity);
    drawShapePath(mask, value, 1);
    sctx.ctx.state.sync.redraws += 1;
    view.clipDrawn = copyClip(view.clipDrawn, value);
  }

  // The mask sits beside the masked container, in the same local space of the wrapper.
  if (mask.parent !== wrapper) {
    markView(sctx, entity);
    wrapper.addChild(mask);
  }

  if (clipped.mask !== mask) {
    markView(sctx, entity);
    clipped.mask = mask;
  }

  view.mask = mask;
}

/**
 * Tells whether the mask of a view was drawn with this rectangle already.
 *
 * @param drawn - What the mask was last drawn with.
 * @param value - The shape the mask is drawn from now.
 * @returns True when nothing has to be drawn.
 */
function sameClip(drawn: ClipDrawn | undefined, value: Readonly<ShapeValue>): boolean {
  return (
    drawn !== undefined &&
    drawn.kind === value.kind &&
    drawn.w === value.w &&
    drawn.h === value.h &&
    drawn.radius === value.radius
  );
}

/**
 * Keeps what a mask was drawn with, in the object it had, or in a new one the first time.
 *
 * @param drawn - The copy so far.
 * @param value - The shape the mask was drawn from.
 * @returns The copy.
 */
function copyClip(drawn: ClipDrawn | undefined, value: Readonly<ShapeValue>): ClipDrawn {
  if (drawn === undefined)
    return { kind: value.kind, w: value.w, h: value.h, radius: value.radius };

  drawn.kind = value.kind;
  drawn.w = value.w;
  drawn.h = value.h;
  drawn.radius = value.radius;

  return drawn;
}

/**
 * Tells whether an arc was drawn with this value already: only what its stroke is built from, its
 * box, its stroke, its share and its ends. A new fill, fill alpha, radius or dash builds nothing.
 *
 * @param drawn - What the graphics was last drawn with, an arc too.
 * @param value - The arc now.
 * @returns True when nothing has to be drawn.
 */
function sameArc(drawn: DrawnShape, value: Readonly<ShapeValue>): boolean {
  return (
    drawn.w === value.w &&
    drawn.h === value.h &&
    drawn.stroke === value.stroke &&
    drawn.strokeWidth === value.strokeWidth &&
    drawn.sweep === value.sweep &&
    drawn.cap === value.cap
  );
}

/**
 * Tells whether a shape's graphics was drawn with this value already: the path, the fill and the
 * stroke; for an arc only its stroke. Its alpha, its clip and the fill of a tinted shape (its tint)
 * are written apart.
 *
 * @param drawn - What the graphics was last drawn with.
 * @param value - The shape value now.
 * @param tinted - True when the shape is drawn white and coloured by its tint.
 * @returns True when nothing has to be drawn.
 */
function sameShape(
  drawn: DrawnShape | undefined,
  value: Readonly<ShapeValue>,
  tinted: boolean
): boolean {
  if (drawn === undefined || drawn.tinted !== tinted || drawn.kind !== value.kind) return false;
  if (value.kind === "arc") return sameArc(drawn, value);

  return (
    (tinted || drawn.fill === value.fill) &&
    drawn.w === value.w &&
    drawn.h === value.h &&
    drawn.fillAlpha === value.fillAlpha &&
    drawn.radius === value.radius &&
    drawn.stroke === value.stroke &&
    drawn.strokeWidth === value.strokeWidth &&
    drawn.dash === value.dash &&
    drawn.sweep === value.sweep &&
    drawn.cap === value.cap
  );
}

/**
 * Keeps what a shape's graphics was drawn with, in the object it had, or in a new one the first
 * time.
 *
 * @param drawn - The copy so far.
 * @param value - The shape value it was drawn from.
 * @param tinted - True when it was drawn white, coloured by its tint.
 * @returns The copy.
 */
function copyShape(
  drawn: DrawnShape | undefined,
  value: Readonly<ShapeValue>,
  tinted: boolean
): DrawnShape {
  if (drawn === undefined) {
    const { kind, w, h, fill, fillAlpha, radius, stroke, strokeWidth, dash, sweep, cap } = value;

    return { tinted, kind, w, h, fill, fillAlpha, radius, stroke, strokeWidth, dash, sweep, cap };
  }

  const copy = drawn;

  copy.tinted = tinted;
  copy.kind = value.kind;
  copy.w = value.w;
  copy.h = value.h;
  copy.fill = value.fill;
  copy.fillAlpha = value.fillAlpha;
  copy.radius = value.radius;
  copy.stroke = value.stroke;
  copy.strokeWidth = value.strokeWidth;
  copy.dash = value.dash;
  copy.sweep = value.sweep;
  copy.cap = value.cap;

  return copy;
}

/**
 * Tells whether a shape draws nothing: no stroke, and no fill alpha or no area; an arc with no stroke, no sweep or no
 * circle inside its stroke. Pure.
 *
 * @param value - The shape value.
 * @returns True for a shape whose `Graphics` would hold no instruction.
 * @example
 * ```ts
 * isEmptyShape({ ...Shape.defaults, w: 1080, h: 200, fillAlpha: 0 }); // true
 * ```
 */
function isEmptyShape(value: Readonly<ShapeValue>): boolean {
  if (value.kind === "arc") return isEmptyArc(value);

  return value.strokeWidth <= 0 && (value.fillAlpha <= 0 || value.w <= 0 || value.h <= 0);
}

/**
 * Draws the path of a shape that is not empty, only when it differs from the one drawn last, and writes its tint. A
 * fill-only shape is drawn white and coloured by its tint (spec 26 R2.1): a colour change rewrites the tint, never the
 * path, so Pixi rebuilds no instruction list. A shape with a stroke is painted in its own colours under a white tint.
 *
 * @param sctx - Domain context of the sync module.
 * @param entity - The entity.
 * @param view - Its view.
 * @param object - Its graphics.
 * @param value - The shape value.
 */
function drawShape(
  sctx: SyncCtx,
  entity: Entity,
  view: View,
  object: PixiGraphics,
  value: Readonly<ShapeValue>
): void {
  const tinted = value.strokeWidth <= 0;

  if (!sameShape(view.drawn, value, tinted)) {
    markView(sctx, entity);
    paintShape(object, value, tinted ? WHITE : value.fill);
    sctx.ctx.state.sync.redraws += 1;
    view.drawn = copyShape(view.drawn, value, tinted);
  }

  const tint = tinted ? value.fill : WHITE;

  if (object.tint !== tint) {
    markView(sctx, entity);
    object.tint = tint;
  }
}

/**
 * Whether the shape view draws a shape (hot path 5): an arc, which has no dash to draw, or a rounded or stroked
 * rectangle without a dash. Their width, height and sweep move often (a pager dot's tween, a timer's ring), and the
 * view moves its vertices where a `Graphics` would be built again with the stage's draw list. A triangle, a dashed
 * shape and a plain filled rectangle stay a `Graphics`.
 *
 * @param value - The shape value.
 * @returns True for a shape the shape view draws.
 * @example
 * ```ts
 * drawnByShapeView({ ...Shape.defaults, kind: "rect", w: 18, h: 8, radius: 4 }); // true
 * ```
 */
export function drawnByShapeView(value: Readonly<ShapeValue> | undefined): boolean {
  if (value === undefined) return false;
  if (value.kind === "arc") return true;

  return value.kind === "rect" && value.dash <= 0 && (value.radius > 0 || value.strokeWidth > 0);
}

/**
 * Writes a shape onto its shape view when it differs from the one drawn last, and its tint.
 *
 * @param sctx - Domain context of the sync module.
 * @param entity - The entity.
 * @param view - Its view.
 * @param object - Its shape view.
 * @param value - The shape value.
 */
function drawShapeView(
  sctx: SyncCtx,
  entity: Entity,
  view: View,
  object: ShapeView,
  value: Readonly<ShapeValue>
): void {
  const tinted = value.strokeWidth <= 0;

  if (!sameShape(view.drawn, value, tinted)) {
    markView(sctx, entity);
    object.draw(value, tinted ? WHITE : value.fill);
    sctx.ctx.state.sync.redraws += 1;
    view.drawn = copyShape(view.drawn, value, tinted);
  }

  const tint = tinted ? value.fill : WHITE;

  if (object.tint !== tint) {
    markView(sctx, entity);
    object.tint = tint;
  }
}

/**
 * Gives a shape view the other object when a write moved its shape across `drawnByShapeView` (a dash, a triangle, a
 * plain rectangle one way; an arc, a radius or a stroke the other): the view gets its wrapper first, then the other
 * kind takes the old object's place in it, out of its pool or new, and the old one goes back to its own pool, as
 * `swapSlice` does for a nine-slice. The drawn copy goes with the old object, so the caller draws the new one in full.
 *
 * @param sctx - Domain context of the sync module.
 * @param entity - The entity.
 * @param view - Its view, drawn by a shape object.
 * @param toView - True for the shape view, false for a `Graphics`.
 */
function swapShape(sctx: SyncCtx, entity: Entity, view: View, toView: boolean): void {
  const pixi = sctx.deps.host.pixi();
  const wrapper = ensureWrapper(sctx, entity);

  if (pixi === undefined || wrapper === undefined) return;

  const state = sctx.ctx.state.sync;
  const old = view.object;
  const poolKey = poolKeyOf("Shape", "", toView);
  const next =
    acquire(state, poolKey) ?? (toView ? new (shapeViewClass(state, pixi))() : new pixi.Graphics());

  // Structural: another object draws the shape.
  markView(sctx, entity);
  next.label = old.label;
  next.zIndex = old.zIndex;
  wrapper.addChildAt(next, Math.max(0, wrapper.children.indexOf(old)));
  state.entityOf.delete(old);
  state.entityOf.set(next, entity);
  view.object = next;
  // The copy described the old object; an empty shape is not drawn at the swap, so it would outlive it.
  view.drawn = undefined;
  releaseObject(sctx, old, view.poolKey);
  view.poolKey = poolKey;
  writeRenderable(view);
  applyTransform(sctx, entity, view);
}

/**
 * Writes a shape's box into the hit box its view owns, from the value itself: a width or a height handed to a call
 * that is not inlined is boxed when it is a fraction, as a pager dot's tween is (hot path 5).
 *
 * @param box - The hit box of the view.
 * @param value - The shape value.
 */
function writeShapeBox(box: HitBox, value: Readonly<ShapeValue>): void {
  box.x = 0;
  box.y = 0;
  box.width = value.w;
  box.height = value.h;
}

/**
 * Writes the box of a shape into the hit box its view owns: a changed shape allocates nothing.
 *
 * @param box - The hit box of the view.
 * @param width - The shape's width.
 * @param height - The shape's height.
 */
function writeHitBox(box: HitBox, width: number, height: number): void {
  box.x = 0;
  box.y = 0;
  box.width = width;
  box.height = height;
}

/**
 * Gives a blank view its drawing object, the first time its shape draws something (spec 26 R1.3a): a `Graphics` or a
 * shape view, out of its pool or new, hangs in the blank's container as child 0 at the visual's depth, and the
 * container becomes the view's wrapper. The top does not change: the pose, the alpha, the filters, the filter area, the
 * clip and the children stay where they hang. The container keeps the label of the view and the drawing object gets
 * the same string, so a fill builds no string (a wrapper of the kept cache is labelled the same way, not
 * `parent#<entity>`). The step is one way; the caller draws the new object in full. Exported
 * for its perf fixture only; `applyShape` is its one caller.
 *
 * @param sctx - Domain context of the sync module.
 * @param entity - The entity.
 * @param view - Its blank view.
 * @param value - The shape value, not empty.
 * @returns True when the view has its drawing object; false while inert.
 */
export function fillBlank(
  sctx: SyncCtx,
  entity: Entity,
  view: View,
  value: Readonly<ShapeValue>
): boolean {
  const pixi = sctx.deps.host.pixi();

  if (pixi === undefined) return false;

  const state = sctx.ctx.state.sync;
  const container = view.object;
  const toView = drawnByShapeView(value);
  const poolKey = toView ? SHAPE_VIEW_POOL : SHAPE_GRAPHICS_POOL;
  const next =
    acquire(state, poolKey) ?? (toView ? new (shapeViewClass(state, pixi))() : new pixi.Graphics());

  // Structural: a new node draws the shape.
  markView(sctx, entity);
  // No label is built here (hot path: no string per fill): the container keeps the view's own label and the drawing
  // object takes the same one, as a wrapper of `wrapForPicture` does.
  next.label = container.label;
  next.zIndex = VISUAL_DEPTH;
  container.addChildAt(next, 0);

  // The entity moves to the drawing object; the container stays the view's top.
  state.entityOf.delete(container);
  state.entityOf.set(next, entity);
  view.object = next;
  view.wrapper = container;
  view.blank = false;
  view.poolKey = poolKey;
  view.drawn = undefined;
  setHidden(sctx, entity, view, "empty", false);

  // A new visual under the top: the answers kept per entity are taken again.
  state.passesVersion += 1;
  state.structureVersion += 1;
  writeRenderable(view);
  applyTransform(sctx, entity, view);

  return true;
}

/**
 * Writes the `Shape` component onto its graphics object and recomputes the hit box. The path is
 * drawn here and nowhere else, and only when it differs from the one drawn last, so a still shape
 * costs nothing per frame and an alpha-only change draws no path. A shape that draws nothing is not
 * drawn at all (spec 26 B7): its visual leaves Pixi's build and its bounds, while its children, its
 * clip mask and its hit box stay. A view built empty has no drawing object at all (spec 26 R1.3a): while the shape
 * stays empty only its alpha, its hit box and its clip are written, and the first write that draws gives it its
 * drawing object (`fillBlank`), drawn from then on like every wrapped view. A view that was drawn keeps its object
 * when its shape empties again, hidden by `"empty"`.
 *
 * @param sctx - Domain context of the sync module.
 * @param entity - The entity.
 * @param view - Its view.
 */
export function applyShape(sctx: SyncCtx, entity: Entity, view: View): void {
  const value = sctx.ctx.deps.world.ecs.get(entity, Shape);

  if (value === undefined) return;

  // Read once: `value` is the component as stored, and neither `fillBlank` nor `swapShape` writes it.
  const empty = isEmptyShape(value);
  // A blank before the swap check: its container is no shape view, and an empty arc would hand it to `swapShape`. A
  // blank whose shape draws now gets its drawing object here; it stays blank while empty, or while the renderer is inert.
  const stillBlank = view.blank && (empty || !fillBlank(sctx, entity, view, value));

  if (stillBlank) {
    // per write of a box that stays empty (a layout box's tween): no "empty" write, nothing made.
    applyAlpha(sctx, entity, view, value);
    writeShapeBox(view.hitBox, value);
    applyClip(sctx, entity, view, value);

    return;
  }

  const toView = drawnByShapeView(value);

  if (isShapeView(view.object) !== toView) swapShape(sctx, entity, view, toView);

  const object = view.object;

  setHidden(sctx, entity, view, "empty", empty);

  if (!empty && isShapeView(object)) drawShapeView(sctx, entity, view, object, value);
  else if (!empty && isGraphics(object)) drawShape(sctx, entity, view, object, value);

  applyAlpha(sctx, entity, view, value);
  writeShapeBox(view.hitBox, value);
  applyClip(sctx, entity, view, value);
}

/**
 * Reads the hit box of a `Display` object once, at attach time.
 *
 * @param view - The view.
 */
export function measureDisplay(view: View): void {
  const bounds = view.object.getLocalBounds();

  view.hitBox = { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
}

/**
 * Writes whichever visual component the view was built from.
 *
 * @param sctx - Domain context of the sync module.
 * @param entity - The entity.
 * @param view - Its view.
 */
export function writeVisual(sctx: SyncCtx, entity: Entity, view: View): void {
  if (view.kind === "Sprite") {
    applySprite(sctx, entity, view);

    return;
  }

  if (view.kind === "NineSlice") {
    applyNineSlice(sctx, entity, view);

    return;
  }

  if (view.kind === "Shape") {
    applyShape(sctx, entity, view);

    return;
  }

  measureDisplay(view);
}

/**
 * Writes the `Transform` component: `position` is where the `pivot` lands, and the drawn scale is `scale` times the
 * per-axis factor (`scaleX`, `scaleY`, 1 when absent) on each axis. The stretch of the
 * visual (a sized sprite, the 64 x 64 placeholder) is folded into the object's scale, so the
 * pivot is written in the object's own units. A wrapper carries the pose instead, and the visual
 * inside it keeps only its stretch. The pose of a HUD return's walk (F245, the view's `hud*` numbers) is composed on
 * top: its offsets add to the position and the rotation, its factors multiply the scale; at rest they change nothing.
 * `applyHudTop` writes the same top pose by the same sums for the step of the HUD parts.
 *
 * @param sctx - Domain context of the sync module.
 * @param entity - The entity.
 * @param view - Its view.
 */
export function applyTransform(sctx: SyncCtx, entity: Entity, view: View): void {
  const value = sctx.ctx.deps.world.ecs.get(entity, Transform) ?? Transform.defaults;
  const target = view.wrapper ?? view.object;
  const stretch: Point = view.drawScale;
  // The factor is a number on both branches, so `value.scale * factor` is one multiplication whatever the shape: a
  // factor missing on a plain Transform is `undefined` from a load of that shape, and a `?? 1` on it, or a branch that
  // leaves the multiplication out, boxes a fractional product (one allocation per view per pass).
  const factorX = "scaleX" in value ? (value.scaleX ?? 1) : 1;
  const factorY = "scaleY" in value ? (value.scaleY ?? 1) : 1;
  const scaleX = value.scale * factorX * view.hudScale * view.hudScaleX;
  const scaleY = value.scale * factorY * view.hudScale * view.hudScaleY;

  // The top's own pose moves the view: a kept picture follows it (P9.4). Writes inside a wrapper change the picture.
  writePoint(sctx, entity, target.position, value.x + view.hudDx, value.y + view.hudDy, markMoved);
  writeRotation(sctx, entity, target, value.rotation + view.hudRotation, markMoved);

  if (view.wrapper === undefined) {
    writePoint(sctx, entity, target.scale, scaleX * stretch.x, scaleY * stretch.y, markMoved);
    writePoint(
      sctx,
      entity,
      target.pivot,
      value.pivot.x / stretch.x,
      value.pivot.y / stretch.y,
      markMoved
    );

    return;
  }

  writePoint(sctx, entity, target.scale, scaleX, scaleY, markMoved);
  writePoint(sctx, entity, target.pivot, value.pivot.x, value.pivot.y, markMoved);
  writePoint(sctx, entity, view.object.position, 0, 0);
  writeRotation(sctx, entity, view.object, 0);
  writePoint(sctx, entity, view.object.pivot, 0, 0);
  writePoint(sctx, entity, view.object.scale, stretch.x, stretch.y);
}

/**
 * The position and the scale `applyHudTop` writes onto a part's top, through Pixi's `copyFrom`: a place with a walk's
 * offset added is a fraction, and a fraction handed to a call V8 does not inline is boxed (16 B a number;
 * `point.set(x, y)` takes two). Written in place.
 */
const PLACE = { x: 0, y: 0 };
const SIZE = { x: 0, y: 0 };

/**
 * Draws the place and the size of a HUD return's walk (F245) the view's `hud*` numbers hold onto the part's top: the
 * position and the scale, by the sums `applyTransform` writes there (the pivot and a wrapper's visual are not the
 * walk's), compared with what Pixi holds, marked as a move when one differs or the walk turned the part, and copied
 * from `PLACE` and `SIZE`. For a turned part it notes the rotation `applyHudTurn` writes, in `hudTurn`.
 *
 * @param sctx - Domain context of the sync module.
 * @param entity - The entity of the part.
 * @param view - Its view.
 */
export function applyHudTop(sctx: SyncCtx, entity: Entity, view: View): void {
  const value = sctx.ctx.deps.world.ecs.get(entity, Transform) ?? Transform.defaults;
  const target = view.wrapper ?? view.object;
  const stretch: Point = view.drawScale;
  const factorX = "scaleX" in value ? (value.scaleX ?? 1) : 1;
  const factorY = "scaleY" in value ? (value.scaleY ?? 1) : 1;
  const scaleX = value.scale * factorX * view.hudScale * view.hudScaleX;
  const scaleY = value.scale * factorY * view.hudScale * view.hudScaleY;
  const isWrapped = view.wrapper !== undefined;
  const { position, scale } = target;

  PLACE.x = value.x + view.hudDx;
  PLACE.y = value.y + view.hudDy;
  SIZE.x = isWrapped ? scaleX : scaleX * stretch.x;
  SIZE.y = isWrapped ? scaleY : scaleY * stretch.y;

  const isSame =
    position.x === PLACE.x && position.y === PLACE.y && scale.x === SIZE.x && scale.y === SIZE.y;
  const isTurned = view.hudTurned;

  if (isSame && !isTurned) return;

  // A turn is marked and summed here: inlined into `turnPart`, this read and mark spent V8's inlining budget, and
  // Pixi's rotation setter was called with its fraction boxed (measured, 48 B a frame of three parts in some runs).
  markMoved(sctx, entity);
  if (isTurned) view.hudTurn = value.rotation + view.hudRotation;
  if (isSame) return;

  position.copyFrom(PLACE);
  scale.copyFrom(SIZE);
}

/**
 * Turns a HUD part's top to the rotation `applyHudTop` noted in `hudTurn` (its `Transform`'s plus its walk's, F245),
 * when the walk turned it (`hudTurned`); `applyHudTop` marked the move. Pixi's rotation is not read: V8 inlines neither
 * its getter nor its setter into a larger function here and boxes the fraction each takes or gives (measured, 16 B
 * each a part and frame of a turning walk); the step of the HUD parts calls this one in a walk of its own, after the
 * walk of `applyHudTop`, and it reads no component and marks nothing, so the setter is all V8 has to inline.
 *
 * @param view - The view of the part.
 */
export function applyHudTurn(view: View): void {
  if (!view.hudTurned) return;

  view.hudTurned = false;
  (view.wrapper ?? view.object).rotation = view.hudTurn;
}

/**
 * Writes a rotation only when it differs from what Pixi holds, and marks the entity before.
 *
 * @param sctx - Domain context of the sync module.
 * @param entity - The entity.
 * @param target - The display object.
 * @param rotation - The new rotation, in radians.
 * @param mark - The mark to make: `markMoved` for the top, `markView` inside it.
 */
function writeRotation(
  sctx: SyncCtx,
  entity: Entity,
  target: PixiContainer,
  rotation: number,
  mark: (sctx: SyncCtx, entity: Entity) => void = markView
): void {
  if (target.rotation === rotation) return;

  mark(sctx, entity);
  target.rotation = rotation;
}

/**
 * Gives a parent entity the container its children hang in. A v8 sprite takes no children, so
 * the parent's own visual moves into the wrapper as child 0 and the transform moves with it. The
 * wrapper sorts its children by their `Order`; the visual is child 0 at depth −0.5, so a child at
 * `Order` 0, and a ui child at `zIndex` 0, draws above it. A clipping parent hangs its children one level down, in the
 * masked container `applyClip` adds. The filters and the alpha of a built-in visual move up to
 * the wrapper, so they cover the children too. A blank view (spec 26 R1.3a) needs no wrapper: its own container
 * hosts, and from that moment it is drawn as a wrapper is (its `"empty"` reason comes off).
 *
 * @param sctx - Domain context of the sync module.
 * @param parentEntity - The entity named as a parent.
 * @returns The wrapper, or `undefined` when the parent draws nothing.
 */
export function ensureWrapper(sctx: SyncCtx, parentEntity: Entity): PixiContainer | undefined {
  const view = sctx.ctx.state.sync.views.get(parentEntity);
  const pixi = sctx.deps.host.pixi();

  if (view === undefined || pixi === undefined) return undefined;
  if (view.wrapper !== undefined) return view.wrapper;

  // A blank hosts in its own container: no new node, no new top, nothing moves.
  if (view.blank) {
    setHidden(sctx, parentEntity, view, "empty", false);

    return view.object;
  }

  return wrapView(sctx, parentEntity, view, pixi);
}

/**
 * Builds the wrapper of a parent view and moves the view into it. Its own function: the closure below makes V8 keep a
 * context of 48 B at every entry, which `ensureWrapper` must not pay where the wrapper stands.
 *
 * @param sctx - Domain context of the sync module.
 * @param parentEntity - The entity named as a parent.
 * @param view - Its view, without a wrapper.
 * @param pixi - The Pixi module.
 * @returns The wrapper.
 */
function wrapView(
  sctx: SyncCtx,
  parentEntity: Entity,
  view: View,
  pixi: PixiModule
): PixiContainer {
  // A new level in the tree: structural, marked before it is built.
  markView(sctx, parentEntity);

  // A wrapper of a parent that left is taken before a new one is made (hot path 2в).
  const wrapper = acquire(sctx.ctx.state.sync, WRAPPER_POOL) ?? new pixi.Container();
  const container = view.object.parent;

  wrapper.label = `parent#${parentEntity}`;
  wrapper.sortableChildren = true;
  wrapper.zIndex = view.object.zIndex;

  if (container !== null) {
    container.addChildAt(wrapper, Math.max(0, container.children.indexOf(view.object)));
  }

  view.object.zIndex = VISUAL_DEPTH;
  wrapper.addChild(view.object);
  view.wrapper = wrapper;
  // The subtree reasons move from the visual up to the wrapper; the visual keeps only its own.
  sctx.ctx.state.sync.viewOfTop.delete(view.object);
  sctx.ctx.state.sync.viewOfTop.set(wrapper, view);
  // A new top for the view: the render passes walk a new chain (Q2), a window finds its Source again (A4).
  sctx.ctx.state.sync.passesVersion += 1;
  sctx.ctx.state.sync.structureVersion += 1;
  writeRenderable(view);
  applyTransform(sctx, parentEntity, view);
  // The filters and the alpha cover the subtree: they move from the visual up to the wrapper.
  moveFilters(
    sctx.ctx.state.sync,
    parentEntity,
    view,
    () => markView(sctx, parentEntity),
    sctx.ctx.state.kept
  );
  // The filter area hangs where the filters do (B4).
  if (sctx.ctx.state.sync.areas.has(parentEntity)) moveArea(sctx, parentEntity, view);
  if (ownsAlpha(view))
    applyAlpha(sctx, parentEntity, view, componentAlpha(sctx, parentEntity, view));

  return wrapper;
}

/**
 * Gives a view whose picture the kept cache is about to take its wrapper, so the picture's first render has a plain
 * `Container` for its root (spec 23 D4): a sprite, a nine-slice or a shape made the root of a render group draws other
 * pixels than it does live. Pixi's sprite pipe keeps the group transform it cached before, so the sprite lands outside
 * its picture, and the root's own tint and alpha are applied twice. Inside the wrapper the visual keeps its stretch and
 * its tint; the pose, the filters, the filter area and a built-in visual's alpha move up, as for a parent. The wrapper
 * carries the view's label, so the pictures and their passes still name the view, and it stays with the view until
 * the view leaves. Called with the quiet context of the cache: the wrapper draws the same pixels, so it marks nothing.
 *
 * @param sctx - Domain context of the sync module.
 * @param entity - The entity of the view.
 * @returns The wrapper, or `undefined` when the entity has no view or Pixi is not loaded.
 */
export function wrapForPicture(sctx: SyncCtx, entity: Entity): PixiContainer | undefined {
  const view = sctx.ctx.state.sync.views.get(entity);

  if (view === undefined) return undefined;
  if (view.wrapper !== undefined) return view.wrapper;

  const label = view.object.label;
  const wrapper = ensureWrapper(sctx, entity);

  if (wrapper !== undefined) wrapper.label = label;

  return wrapper;
}

/**
 * The container the children of a parent hang in: the masked one while the parent clips, its
 * wrapper otherwise.
 *
 * @param sctx - Domain context of the sync module.
 * @param parentEntity - The entity named as a parent.
 * @returns The container, or `undefined` when the parent draws nothing.
 */
function childHostOf(sctx: SyncCtx, parentEntity: Entity): PixiContainer | undefined {
  const wrapper = ensureWrapper(sctx, parentEntity);

  return sctx.ctx.state.sync.views.get(parentEntity)?.clipped ?? wrapper;
}

/**
 * Detaches a view whose parent has no view yet and keeps it as an orphan, drawn nowhere until the pass that builds
 * the parent's view hangs it (spec 16 U2.4). A parent that carries no visual at all is reported, once per orphan.
 *
 * @param sctx - Domain context of the sync module.
 * @param entity - The entity.
 * @param view - Its view.
 * @param parentEntity - The entity its `Parent` names.
 */
function keepOrphan(sctx: SyncCtx, entity: Entity, view: View, parentEntity: Entity): void {
  const orphans = sctx.ctx.state.sync.orphans;
  const known = orphans.has(entity);

  orphans.add(entity);
  detach(view.wrapper ?? view.object);

  if (!known && visualOf(sctx, parentEntity) === undefined) {
    sctx.ctx.log.warn("renderer: parent draws nothing", { entity, parent: parentEntity });
  }
}

/**
 * Hangs a view where it belongs: under its parent, or in the container of the layer it names.
 * An entity with no layer and no parent is not drawn. A view on a layer the scene does not declare
 * is taken out whole, with its wrapper and its children. A view whose parent has no view yet waits
 * as an orphan, detached, so it is never drawn in a layer while its parent waits. A view of a scene
 * build with no parent, or with a live parent, is held: it hangs nowhere until the commit (spec 31),
 * and no wrapper is made on the live parent before it.
 *
 * @param sctx - Domain context of the sync module.
 * @param entity - The entity.
 * @param view - Its view.
 */
export function attach(sctx: SyncCtx, entity: Entity, view: View): void {
  const state = sctx.ctx.state.sync;
  const parentEntity = parentOf(sctx.ctx.deps.world.ecs, entity);

  // Structural: `addChild` re-adds the view and moves it among equal depths, so it always marks.
  markView(sctx, entity);
  // Where it hangs may change what a frosted window reads (A4).
  state.structureVersion += 1;
  // A view that leaves an overlay's range changes its picture: judged where it was.
  noteLeaving(state, view);

  if (holds(sctx, entity, parentEntity)) {
    holdView(sctx, entity, view, parentEntity === 0 ? layerNameOf(sctx, entity) : "");

    return;
  }

  // Hung in the stage or under a building parent now: its slot in the held list goes stale.
  if (view.held) view.held = false;

  if (parentEntity !== 0) {
    const host = childHostOf(sctx, parentEntity);

    view.layer = "";

    if (host === undefined) {
      keepOrphan(sctx, entity, view, parentEntity);

      return;
    }

    state.orphans.delete(entity);
    host.addChild(view.wrapper ?? view.object);

    return;
  }

  state.orphans.delete(entity);

  const name = layerNameOf(sctx, entity);
  const container = layerContainer(state, name);

  view.layer = name;

  if (container === undefined) {
    warnUnknownLayer(sctx, entity, name);
    detach(view.wrapper ?? view.object);

    return;
  }

  container.addChild(view.wrapper ?? view.object);
}

/**
 * Builds the display object of a view: the game's own object for a `Display`, otherwise one out
 * of the pool or a fresh one. A `Shape` that draws nothing gets no drawing object (spec 26 R1.3a): a plain container
 * out of the wrapper pool, sorting its children as a wrapper does, which hosts them and carries the view's pose.
 *
 * @param sctx - Domain context of the sync module.
 * @param entity - The entity.
 * @param visual - Which component gives the entity its object, and its texture key.
 * @param visual.kind - Which component gives the entity its object.
 * @param visual.textureKey - The asset key the object draws.
 * @param visual.hollow - True for the rim-only object of a hollow `NineSlice`.
 * @param visual.display - The registration behind an adapter view; `undefined` for a built-in one.
 * @returns The object, or `undefined` while inert.
 */
function makeObject(sctx: SyncCtx, entity: Entity, visual: Visual): BuiltObject | undefined {
  if (visual.kind === "Display") {
    const object = displayObjectOf(sctx, entity);

    return object === undefined ? undefined : { object, value: undefined, blank: false };
  }

  const pixi = sctx.deps.host.pixi();

  if (pixi === undefined) return undefined;
  if (visual.display !== undefined) return adapterObject(sctx, entity, visual.display);

  const state = sctx.ctx.state.sync;

  if (visual.kind === "Shape" && drawsNothing(sctx, entity)) {
    const container = acquire(state, WRAPPER_POOL) ?? new pixi.Container();

    container.sortableChildren = true;

    return { object: container, value: undefined, blank: true };
  }

  const pooled = acquire(state, poolKeyOf(visual.kind, visual.textureKey, visual.hollow));

  if (pooled !== undefined) return { object: pooled, value: undefined, blank: false };
  if (visual.kind === "Sprite")
    return { object: new pixi.Sprite(pixi.Texture.WHITE), value: undefined, blank: false };
  if (visual.kind === "Shape")
    return {
      object: visual.hollow ? new (shapeViewClass(state, pixi))() : new pixi.Graphics(),
      value: undefined,
      blank: false
    };

  return { object: newSlice(sctx, pixi, visual.hollow), value: undefined, blank: false };
}

/**
 * Tells whether an entity's `Shape` draws nothing now, so its view is built blank.
 *
 * @param sctx - Domain context of the sync module.
 * @param entity - The entity.
 * @returns True for a shape `isEmptyShape` calls empty.
 */
function drawsNothing(sctx: SyncCtx, entity: Entity): boolean {
  const value = sctx.ctx.deps.world.ecs.get(entity, Shape);

  return value !== undefined && isEmptyShape(value);
}

/**
 * Asks an adapter for the display object of an entity, and checks what came back: a plugin above
 * must hand over something the renderer can hang in the tree.
 *
 * @param sctx - Domain context of the sync module.
 * @param entity - The entity.
 * @param entry - The registration that draws its component.
 * @returns The object with the value it was built from, or `undefined` when it cannot be drawn.
 */
function adapterObject(
  sctx: SyncCtx,
  entity: Entity,
  entry: DisplayEntry
): BuiltObject | undefined {
  const built = createAdapterObject(sctx, entity, entry);

  if (built !== undefined && isDisplayObject(built.object)) {
    return { object: built.object, value: built.value, blank: false };
  }

  sctx.ctx.log.warn("renderer: adapter built no display object", {
    entity,
    component: entry.component.componentName
  });

  return undefined;
}

/**
 * Builds the view of one entity and hangs it in the tree, with the filters kept for it.
 *
 * @param sctx - Domain context of the sync module.
 * @param entity - The entity.
 * @returns True when a view was built now; false when one exists or nothing is drawable.
 */
export function createView(sctx: SyncCtx, entity: Entity): boolean {
  const state = sctx.ctx.state.sync;

  if (state.views.has(entity)) return false;

  // Structural, before anything is built: with no view yet the mark waits for the decision.
  markView(sctx, entity);

  const visual = visualOf(sctx, entity);

  if (visual === undefined) return false;

  const built = makeObject(sctx, entity, visual);

  if (built === undefined) return false;

  const object = built.object;
  const view: View = {
    object,
    kind: visual.kind,
    poolKey: poolKeyOf(visual.kind, visual.textureKey, visual.hollow),
    layer: "",
    textureKey: visual.textureKey,
    wantKey: visual.textureKey,
    pickedFor: "",
    wrapper: undefined,
    placeholder: false,
    base: undefined,
    baseKey: "",
    mask: undefined,
    clipped: undefined,
    display: visual.display,
    value: built.value,
    drawScale: { x: 1, y: 1 },
    frameKey: "",
    outline: undefined,
    hitBox: { x: 0, y: 0, width: 0, height: 0 },
    drawn: undefined,
    clipDrawn: undefined,
    hiddenSelf: 0,
    hiddenTop: 0,
    hud: 1,
    hudDx: 0,
    hudDy: 0,
    hudRotation: 0,
    hudScale: 1,
    hudScaleX: 1,
    hudScaleY: 1,
    hudWalking: false,
    hudTurned: false,
    hudTurn: 0,
    held: false,
    blank: built.blank
  };

  object.label = labelOf(sctx, nameOf(visual), entity);
  state.views.set(entity, view);
  state.entityOf.set(object, entity);
  state.viewOfTop.set(object, view);
  if (visual.textureKey !== "") trackKey(state, entity, visual.textureKey);
  // A childless blank is drawn as a hidden leaf is (R1.3a): before the first write, whose clip may take it off again.
  if (view.blank) setHidden(sctx, entity, view, "empty", true);

  writeVisual(sctx, entity, view);
  // An adapter's object built at alpha 0 is not drawn (B9); the built-in visuals do it in `applyAlpha`.
  if (view.kind === "adapter") writeAdapterAlpha(sctx, entity, view);
  applyTransform(sctx, entity, view);
  attach(sctx, entity, view);
  const slots = filtersOf(state, entity);

  applyFilters(view, slots, () => markView(sctx, entity));
  // The filter area kept for it lands with the filters (B4).
  if (state.areas.has(entity)) applyArea(sctx, entity, view);
  // A view built with filters kept for it gets its record of the kept cache (spec 23 P9.1).
  if (slots.length > 0) sctx.deps.kept.slots(entity, slots);
  resort(sctx, entity, view);

  return true;
}

/**
 * The Pixi object a `Display` component carries.
 *
 * @param sctx - Domain context of the sync module.
 * @param entity - The entity.
 * @returns The object, or `undefined` when the component holds something else.
 */
function displayObjectOf(sctx: SyncCtx, entity: Entity): PixiContainer | undefined {
  const value = sctx.ctx.deps.world.ecs.get(entity, Display)?.object;

  if (isDisplayObject(value)) return value;

  sctx.ctx.log.warn("renderer: Display holds no display object", { entity });

  return undefined;
}

/**
 * Detaches the children of a parent that left, and names the ones that stay. A child that leaves in the same teardown
 * is no orphan: its view goes in this very pass (it waits in `removed`), or it plays its exit (`Exiting`). Nor is a
 * child whose `Parent` names another entity, or none, by now: it moved in the same frame (a hosted view a restore
 * hung under the rebuilt host, F44), and the later steps of this pass hang it where it belongs.
 *
 * The children are read from the host itself, front first: a detach takes the child at the read position out, so the
 * next one moves into it, and Pixi's `removeChild` finds it near the front. A scan of every view per parent that left
 * made the close of a window quadratic in its views (F195: 12–15 ms of the album's close frame on the A26). An object
 * of the host that tops no view (a dim, a mask, a picture's quad) is not a child, and is passed over.
 *
 * @param sctx - Domain context of the sync module.
 * @param entity - The parent entity.
 * @param host - The container its children hang in.
 */
function detachChildren(sctx: SyncCtx, entity: Entity, host: PixiContainer): void {
  const state = sctx.ctx.state.sync;
  const children = host.children;
  let orphans: Entity[] | undefined;
  let at = 0;

  while (at < children.length) {
    const child = childOf(state, children[at]);

    // Not a child: an object that tops no view, or the parent's own visual. It stays where it hangs.
    if (child === undefined || child === entity) {
      at += 1;
      continue;
    }

    const object = children[at];

    if (object === undefined) break;

    markView(sctx, child);
    detach(object);
    // A child that stays waits for the parent's next view (a new `Display`, a visual that comes back).
    state.orphans.add(child);

    // Named only when it neither leaves nor moved to another parent in the same frame (F44).
    if (isLostOrphan(sctx, child, entity)) {
      orphans ??= [];
      orphans.push(child);
    }
  }

  if (orphans !== undefined) {
    sctx.ctx.log.warn("renderer: parent left before its children", { parent: entity, orphans });
  }
}

/**
 * The entity whose view an object of a host tops, through the top-to-view and the object-to-entity tables.
 *
 * @param state - The sync branch of the plugin state.
 * @param object - An object hanging in a host.
 * @returns The entity, or `undefined` for an object that tops no view.
 */
function childOf(state: SyncState, object: PixiContainer | undefined): Entity | undefined {
  const view = object === undefined ? undefined : state.viewOfTop.get(object);

  return view === undefined ? undefined : state.entityOf.get(view.object);
}

/**
 * Tells whether a child of a parent that left is an orphan worth a warning: it does not go in this pass, it plays no
 * exit, and its `Parent` still names the parent that left.
 *
 * @param sctx - Domain context of the sync module.
 * @param child - The child entity.
 * @param parent - The parent that left.
 * @returns True when the child stays behind with no parent.
 */
function isLostOrphan(sctx: SyncCtx, child: Entity, parent: Entity): boolean {
  const ecs = sctx.ctx.deps.world.ecs;

  return (
    !sctx.ctx.state.sync.removed.has(child) &&
    !isLeaving(ecs, child) &&
    parentOf(ecs, child) === parent
  );
}

/**
 * Takes a view out of the tree and gives its object back to the pool.
 *
 * @param sctx - Domain context of the sync module.
 * @param entity - The entity that left.
 */
export function dropView(sctx: SyncCtx, entity: Entity): void {
  const state = sctx.ctx.state.sync;
  const view = state.views.get(entity);

  if (view === undefined) return;

  // Structural: the view leaves the tree, judged where it was drawn.
  markView(sctx, entity);
  noteLeaving(state, view);
  // A held top leaves its slot to the next scan of the held list.
  leaveHeld(state, view);
  // Its picture goes before the object returns to the pool (P9.3): no quad, no reason, no render group left.
  sctx.deps.kept.forget(entity);

  const host = view.clipped ?? wrapperOf(view);

  if (host !== undefined) detachChildren(sctx, entity, host);

  state.views.delete(entity);
  state.structureVersion += 1;
  // Its filters and area stay while the entity lives: the pass looks for its despawn.
  if (state.filters.has(entity) || state.areas.has(entity)) state.viewlessEntries = true;
  state.orphans.delete(entity);
  // The answer of its loops' walk goes with the view: a new view is walked again.
  state.held.delete(entity);
  state.entityOf.delete(view.object);
  state.viewOfTop.delete(view.wrapper ?? view.object);
  untrackKey(state, entity, view.textureKey);

  // A view that wanted the large copy of its key may hold it; its pool is the small copy's (spec 37).
  const wantedLarge = view.wantKey !== view.textureKey;

  if (wantedLarge) untrackKey(state, entity, view.wantKey);

  if (view.frameKey !== "" || wantedLarge) {
    const white = placeholderTexture(sctx);

    // The pooled sprite must not keep a crop that the last user may be about to free, nor a large copy: the release
    // of `<b>@large` drops the pools of `<k>#large`, never the `<k>` pool the sprite waits in.
    if (white !== undefined && isSprite(view.object)) view.object.texture = white;
    showCover(sctx, entity, view, "");
  }

  dropGoing(sctx, view, view.object);
  release(sctx, view);
}

/**
 * Drops every view, every layer, every pool, every filter slot and filter area, the warm-up (its waiting promises
 * answer false, its probe tree is destroyed), the upload queue (its waiting calls answer false) and the queues of a
 * scene build. Works on the state alone, because `onStop` has no context. A `Display` object belongs to the game: it
 * is detached, never destroyed, and leaves without the filters, the filter area and the hidden reasons the renderer
 * gave it.
 *
 * @param state - The sync branch of the plugin state.
 */
export function stopSync(state: SyncState): void {
  // The world hooks and the system go first: nothing collects into the sets below any more.
  for (const off of state.cleanups) off();
  state.cleanups.length = 0;

  // Every view: the game's objects and the adapters' leave the tree; the engine's own go with the root below.
  for (const view of state.views.values()) {
    clearHidden(view);
    state.viewOfTop.delete(view.wrapper ?? view.object);

    if (view.kind === "Display") {
      detach(view.object);
      clearFilters(view.object);
      clearArea(view.object);
    }

    if (view.kind === "adapter") {
      detach(view.object);
      view.display?.adapter.destroy(view.object);
    }

    view.mask = undefined;
    view.clipped = undefined;
    // A live view is left detached with its layer, so its outline is freed here.
    dropOutline(view);
    view.wrapper = undefined;
  }

  // The modules of sync that hold their own: overlays, adapters, fonts, crops.
  stopOverlays(state);
  clearAdapters(state);
  // The textures of unloaded bundles still drawn go while the application exists.
  freeAllGoing(state);
  clearFonts(state);
  clearFrames(state);

  // The maps and the change sets, empty for the next start.
  state.views.clear();
  state.entityOf.clear();
  state.byKey.clear();
  state.invalidated.clear();
  state.warned.clear();
  state.blendWarned.clear();
  state.added.clear();
  state.removed.clear();
  state.reparented.clear();
  state.orphans.clear();
  state.mismatched.clear();
  state.providers.length = 0;
  state.filters.clear();
  state.areas.clear();
  state.viewlessEntries = false;
  stopWarm(state);
  stopUploads(state);
  state.held.clear();
  // The scene build's queues: the views they named are gone with the maps above.
  forgetBuild(state);
  state.redraws = 0;
  state.overdraw.listeners.length = 0;

  // The tree last: the layers, the picture of a scene being left, the pooled objects and the root with what still hangs
  // in it.
  clearLayers(state);
  stopLeave(state);
  destroyPools(state);
  state.root?.destroy({ children: true });
  state.root = undefined;
}
