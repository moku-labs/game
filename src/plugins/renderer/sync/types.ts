/**
 * @file renderer/sync — type definitions: the one system that owns every display object.
 */

import type { Time } from "../../time/types";
import type {
  ComponentHandle,
  Ease,
  EcsApi,
  Entity,
  LayerSort,
  LayerSpec
} from "../../world/types";
import type { OverlayValue, ShapeValue, SpriteValue, TransformValue } from "../components";
import type { DemandReason, Unseen } from "../demand/types";
import type { HostApi, HostInternal } from "../host/types";
import type { FilterCache, KeptState, RetakeWhy, WhyLive } from "../kept/types";
import type { FilterGlobalsHandle } from "../quad";
import type {
  DemandModule,
  KeptModule,
  OverlayEventDetail,
  PerfEventName,
  PixiBitmapFont,
  PixiBounds,
  PixiContainer,
  PixiFilter,
  PixiFilterManager,
  PixiGpuProgram,
  PixiGraphics,
  PixiMesh,
  PixiMeshGeometry,
  PixiModule,
  PixiRectangle,
  PixiRenderLayer,
  PixiRenderTexture,
  PixiShader,
  PixiSprite,
  PixiTexture,
  PixiTextureSource,
  PixiUniformGroup,
  RendererCtx
} from "../types";
import type { Point, ViewportApi, ViewportInternal } from "../viewport/types";
import type { HiddenCtx, HiddenReason } from "./hidden";
import type { ShapeViewClass } from "./shape-view";
import type { SpriteLayout } from "./sizing";

/**
 * Which component gave an entity its display object. `"adapter"` is a component a plugin above
 * registered with `displays.provide`.
 */
export type ViewKind = "Sprite" | "NineSlice" | "Shape" | "Display" | "adapter";

/**
 * How a component of a plugin above becomes a display object. The renderer parents, orders and
 * frees the object like a sprite; the plugin decides what it is.
 *
 * @example
 * ```ts
 * const adapter: DisplayAdapter<{ resolved: string }> = {
 *   create: value => buildRuns(value.resolved),
 *   // false: the same string, nothing drawn changes, so a renderer drawing on demand skips the frame
 *   update: (object, previous, next) => previous.resolved !== next.resolved && rebuild(object, next.resolved),
 *   destroy: object => (object as Container).destroy({ children: true, texture: false })
 * };
 * ```
 */
export type DisplayAdapter<Value extends object = object> = {
  /**
   * Builds the display object of one entity. Called on the first pass after the component
   * appeared, and never while the renderer is inert.
   *
   * @param value - The component value.
   * @param entity - The entity it sits on.
   * @returns A Pixi container.
   */
  create(value: Readonly<Value>, entity: Entity): unknown;

  /**
   * Writes a changed component value onto the object the adapter built.
   *
   * @param object - What `create` returned.
   * @param previous - The value of the last pass.
   * @param next - The value now.
   * @returns `false` when nothing drawn changed, so a renderer drawing on demand skips the frame; anything else
   *   (`true`, nothing) marks the view.
   */
  // biome-ignore lint/suspicious/noConfusingVoidType: an adapter typed `: void` before keeps compiling; `void` names that honestly
  update(object: unknown, previous: Readonly<Value>, next: Readonly<Value>): boolean | void;

  /**
   * Frees the object. Called when the component or the entity leaves, and when the renderer stops.
   *
   * @param object - What `create` returned.
   */
  destroy(object: unknown): void;
};

/**
 * One registration of `displays.provide`: the component, its adapter and the world hooks that
 * watch the component.
 */
export type DisplayEntry = {
  component: ComponentHandle<object>;
  adapter: DisplayAdapter;
  /** The `onAdded` and `onRemoved` removers of this registration. */
  removers: Array<() => void>;
};

/**
 * A rectangle: the one a hit test checks, in the local space of the view with the anchor already
 * applied, or the bounds of a view in reference units.
 *
 * @example
 * ```ts
 * // A 64 x 64 sprite with the default anchor, in its own units.
 * const box: HitBox = { x: -32, y: -32, width: 64, height: 64 };
 * ```
 */
export type HitBox = { x: number; y: number; width: number; height: number };

/**
 * The fields of a `Shape` last drawn into its `Graphics`: an equal value draws no path again. A fill-only shape is
 * `tinted`: its path is drawn white and its fill is the object's tint, so its `fill` is not compared. Private to `sync`.
 */
export type DrawnShape = {
  /** Drawn white, coloured by the object's tint (no stroke); false for a shape painted in its own colours. */
  tinted: boolean;
  kind: ShapeValue["kind"];
  w: number;
  h: number;
  fill: number;
  fillAlpha: number;
  radius: number;
  stroke: number;
  strokeWidth: number;
  dash: number;
  /** An arc's `sweep` as the value held it, `undefined` when left out. */
  sweep: number | undefined;
  /** An arc's `cap` as the value held it, `undefined` when left out. */
  cap: ShapeValue["cap"];
};

/**
 * The fields of the clip rectangle last drawn into a view's mask: an equal value draws no mask again. Private to
 * `sync`.
 */
export type ClipDrawn = { kind: ShapeValue["kind"]; w: number; h: number; radius: number };

/**
 * What `sync` knows about one drawn entity.
 */
export type View = {
  object: PixiContainer;
  kind: ViewKind;
  /** `kind + ":" + texture key`, the pool this object goes back to. */
  poolKey: string;
  /** Name of the layer container the object hangs in, or `""` while it is parented. */
  layer: string;
  textureKey: string;
  /**
   * The key of the copy the view wants to draw (spec 37): `textureKey`, or for a `Sprite` of a picture with two drawn
   * sizes the key of its large copy (`<k>#large`) when the pick chose it. The view is tracked under `textureKey` always
   * and under this key too while it differs; it draws `textureKey` while this key answers nothing.
   */
  wantKey: string;
  /**
   * What the last pick of a `Sprite` view was for: its `detail`, or `"auto"` without one, so a write that changes it
   * picks again. `""` while a pick is owed: a new view, a key that resolves again. Unread for any other view.
   */
  pickedFor: string;
  /** The container that holds this entity's children, created when it is first named a parent. */
  wrapper: PixiContainer | undefined;
  /** No provider answered: the view draws the 64x64 magenta square until a bundle arrives. */
  placeholder: boolean;
  /**
   * The texture of an asset key a `Sprite` or a `NineSlice` view was last written with, before the crop of a `"cover"`
   * sprite; `undefined` on the placeholder and for any other view. While its owner destroyed it, the view draws on with
   * it and it is not freed (F-UNLOAD-DRAWN).
   */
  base: PixiTexture | undefined;
  /** The key `base` was resolved for: the view's own key, or its large copy's (spec 37). */
  baseKey: string;
  /** The rectangle a `clip: true` shape or nine-slice masks its children with. */
  mask: PixiGraphics | undefined;
  /**
   * The masked container the children hang in while the entity clips, inside its wrapper. The
   * entity's own visual stays outside it, so the mask never cuts its stroke.
   */
  clipped: PixiContainer | undefined;
  /** The registration that built the object, for a component a plugin above draws its own way. */
  display: DisplayEntry | undefined;
  /** A copy of the component value the adapter last saw, so `update` gets an honest `previous`. */
  value: Readonly<object> | undefined;
  /**
   * How much the object is stretched from its texture to the box it draws, per axis: box over
   * texture for a sized sprite, 64 for the 1x1 placeholder, 1 for everything else.
   */
  drawScale: Point;
  /** The crop a `"cover"` sprite shows, as its `frames` key; `""` when it shows none. */
  frameKey: string;
  /** The debug outline of a nine-slice, in its wrapper; `undefined` while debug is off. */
  outline: PixiGraphics | undefined;
  hitBox: HitBox;
  /** What the `Graphics` of a `Shape` was last drawn with; `undefined` before its first draw. */
  drawn: DrawnShape | undefined;
  /** What the mask of a clipping view was last drawn with; `undefined` while it clips nothing. */
  clipDrawn: ClipDrawn | undefined;
  /** The reasons that hide the visual itself (`hidden.ts`). */
  hiddenSelf: number;
  /** The reasons that hide the whole subtree, on the top (`hidden.ts`). */
  hiddenTop: number;
  /** The HUD factor an overlay fades this view with (a `HudPart`), 1 for every other view (spec 22 O7). */
  hud: number;
  /**
   * The pose a HUD return's walk draws this view with (F245), composed onto its top after its `Transform`: offsets in
   * reference units and radians that add (rest 0), factors that multiply (rest 1). Never written into the ECS.
   */
  hudDx: number;
  hudDy: number;
  hudRotation: number;
  hudScale: number;
  hudScaleX: number;
  hudScaleY: number;
  /** A HUD return's walk still moves this view (F245): it takes no tap until the walk ends. */
  hudWalking: boolean;
  /**
   * The walk gave this view a new `hudRotation` (F245) its top has not been turned to yet: the step of the HUD parts
   * turns it without reading the rotation Pixi holds (a read V8 boxes there).
   */
  hudTurned: boolean;
  /**
   * The rotation the step of the HUD parts turns this view's top to (F245), its `Transform`'s plus `hudRotation`: noted
   * by the walk that places the parts while `hudTurned`, written by the walk that turns them.
   */
  hudTurn: number;
  /**
   * A held top of a scene build (spec 31) or of a warm window (spec 33, slice B+D): a view of the next scene, or of a
   * closed window, with no parent or with a live parent, built while the current scene stays drawn. It hangs nowhere
   * in the stage, is listed in `SyncState.heldViews`, and is attached in the pass after the commit or the open.
   */
  held: boolean;
  /**
   * The view of a `Shape` built while its shape draws nothing, and never drawn since (spec 26 R1.3a): `object` is a
   * plain `Container` out of the wrapper pool that carries the pose, the alpha, the filters, the clip and the children,
   * and there is no wrapper and no drawing object. The first write that draws gives it its drawing object (child 0 of
   * that container, which becomes the wrapper) and clears this for good. The container keeps the view's own label and
   * the drawing object gets the same string: a fill builds none, and the wrapper is not labelled `parent#<entity>`.
   * False for every other view.
   */
  blank: boolean;
};

/**
 * The crop of a `"cover"` sprite: a texture that shows the part of `base` covering one box.
 * Cached by texture key and box size, shared by the entities in `users`, and freed when the last
 * of them lets go or when its base is destroyed.
 */
export type CoverFrame = { base: PixiTexture; texture: PixiTexture; users: Set<Entity> };

/**
 * The one world read the pose helpers need, so a caller passes `world.ecs` as it is.
 */
export type PoseReader = Pick<EcsApi, "get">;

/**
 * The scratch pose of a hot loop: a `TransformValue` whose per-axis factors are always there. `rootPoseInto` writes both
 * on every call (1 when the entity has none), so a reused object never carries the factor of the entity before. A pose
 * that may reach the ECS stays a `TransformValue`, which carries a factor only when it is not 1.
 *
 * @example
 * ```ts
 * // A reader that asks every frame keeps one pose and passes it in again.
 * const pose: AxisPose = { x: 0, y: 0, rotation: 0, scale: 1, scaleX: 1, scaleY: 1, pivot: { x: 0, y: 0 } };
 * rootPoseInto(ctx.require(worldPlugin).ecs, host, pose); // pose.scaleX is 1 for a host without the field
 * ```
 */
export type AxisPose = TransformValue & { scaleX: number; scaleY: number };

/**
 * One layer of the scene: its container, the sort rule its children follow, the reasons that hide the container
 * (`hidden.ts`), and whether it is the scene's HUD layer (`above: "overlays"`).
 */
export type LayerEntry = {
  container: PixiContainer | undefined;
  sort: LayerSort;
  hidden: number;
  hud: boolean;
};

/**
 * A texture source `assets` registered.
 *
 * @example
 * ```ts
 * const provider: TextureProvider = key => loaded.get(key);
 * ```
 */
export type TextureProvider = (key: string) => PixiTexture | undefined;

/**
 * Nine-slice borders in pixels: left, top, right, bottom.
 *
 * @example
 * ```ts
 * const borders: NineBorders = [12, 12, 12, 12];
 * ```
 */
export type NineBorders = readonly [number, number, number, number];

/**
 * Options of `textures.create` and `textures.slice`. `nine` gives the default nine-slice borders in pixels; `mips`
 * uploads the texture with its full mip chain, which Pixi builds on the GPU (`slice` ignores it: a slice shares the
 * source of its page). `size` is the size the texture answers when its image was packed smaller (`create` only; a
 * slice takes it from its frame's `sourceWidth` and `sourceHeight`). `drawn` is the largest size the picture is drawn
 * at, in units of its longer side: a dev build warns once when a view draws it larger. `pair` marks the small copy of a
 * picture with two drawn sizes (the assets plugin sets it).
 *
 * @example
 * ```ts
 * const options: CreateTextureOptions = { nine: [12, 12, 12, 12], mips: true };
 * // A 1024 x 768 background packed at 384 x 288 that a game draws 128 units wide at most.
 * const shrunk: CreateTextureOptions = { size: { width: 1024, height: 768 }, drawn: 128 };
 * ```
 */
export type CreateTextureOptions = {
  nine?: NineBorders;
  mips?: true;
  /** The size the texture answers, in source pixels, when the image is smaller (it was packed smaller). */
  size?: { width: number; height: number };
  /** The largest size the picture is drawn at, in units of its longer side (dev builds read it). */
  drawn?: number;
  /**
   * The two sizes of a picture with a small and a large copy, set only by the assets plugin for a manifest file with
   * `drawnLarge`, in dev and release builds: `small` is the drawn size of this (small) copy in units of its longer
   * side, `large` the internal key of the large copy in the bundle `<bundle>@large`. Games never set it.
   *
   * @example
   * ```ts
   * // The assets plugin loads board.items.bow, drawn 42 units on the board and 128 in its window.
   * const texture = ctx.require(rendererPlugin).sync.textures.create(bitmap, {
   *   size: { width: 192, height: 192 },
   *   pair: { small: 42, large: "board.items.bow#large" }
   * });
   * ```
   */
  pair?: Readonly<TexturePair>;
};

/**
 * The pair of a small copy as `sync` keeps it: the small size in units of its longer side and the key of the large
 * copy.
 *
 * @example
 * ```ts
 * const pair: TexturePair = { small: 42, large: "board.items.bow#large" };
 * ```
 */
export type TexturePair = { small: number; large: string };

/**
 * What the pick of two sizes and a sprite write fill in place (spec 37), kept in the sync state so neither makes an
 * object: the layout and the box of a pick, and the texture of the view's own key a write resolved for its pick with
 * the key of the copy it draws.
 *
 * @example
 * ```ts
 * // Made once by the sync state; the pick lays out into `layout` and `box`, the write reads `drawnKey` after it.
 * const scratch: PickScratch = { layout: createSpriteLayout(), box: { ...Sprite.defaults }, own: undefined, drawnKey: "" };
 * ```
 */
export type PickScratch = {
  /** The layout a pick lays the rest box out in. */
  layout: SpriteLayout;
  /** The rest box a pick lays out; its sizes start as fractions, so V8 keeps them as doubles. */
  box: SpriteValue;
  /** The texture of the view's own key, while the write that resolved it for its pick runs. */
  own: PixiTexture | undefined;
  /** The key of the copy the sprite write draws. */
  drawnKey: string;
};

/**
 * ASTC 4×4 levels of one picture, as `textures.createCompressed` takes them: `width` and `height` are the padded
 * level-0 size (a multiple of 4, the size Pixi sizes the GPU texture with), `levels[0]` is the largest, and
 * `frameWidth` and `frameHeight` are the content size the texture draws.
 *
 * @example
 * ```ts
 * const file: CompressedFile = { width: 704, height: 704, levels: [level0, level1], frameWidth: 703, frameHeight: 701 };
 * ```
 */
export type CompressedFile = {
  /** Width of level 0 in pixels, padded to a multiple of 4. */
  width: number;
  /** Height of level 0 in pixels, padded to a multiple of 4. */
  height: number;
  /** The block bytes of each level, level 0 first; each is `ceil(w / 4) × ceil(h / 4) × 16` bytes. */
  levels: readonly Uint8Array[];
  /** Width of the picture inside level 0, in pixels. */
  frameWidth: number;
  /** Height of the picture inside level 0, in pixels. */
  frameHeight: number;
};

/**
 * Where `textures.slice` cuts a texture out of an atlas page, in page pixels. The manifest `atlas`
 * field of `assets` carries it with the page id next to it, and passes as it is.
 *
 * A frame cropped to its visible pixels at pack time also says where the crop lies in the original
 * image: `offsetX` and `offsetY` are the crop's first column and row inside the original,
 * `origWidth` and `origHeight` the original's size. All four together or none; an incomplete set
 * counts as none, and none means the frame is the whole image.
 *
 * A frame packed smaller than its picture also says the size, in source pixels, of what it holds: `sourceWidth` and
 * `sourceHeight`, both or none. The frame's `width` and `height` are then atlas pixels, and the offsets and the
 * original's size stay source pixels, so the slice answers the source size.
 *
 * @example
 * ```ts
 * const frame: SliceFrame = { x: 583, y: 595, width: 256, height: 128 };
 * // A 300 x 200 image packed without its transparent margin: 256 x 128 of it, from column 9 and row 9.
 * const trimmed: SliceFrame = {
 *   x: 583, y: 595, width: 256, height: 128, offsetX: 9, offsetY: 9, origWidth: 300, origHeight: 200
 * };
 * // A 1024 x 768 background packed at 384 x 288: the slice answers 1024 x 768.
 * const shrunk: SliceFrame = { x: 0, y: 0, width: 384, height: 288, sourceWidth: 1024, sourceHeight: 768 };
 * ```
 */
export type SliceFrame = {
  /** Column of the frame's first pixel on the page. */
  x: number;
  /** Row of the frame's first pixel on the page. */
  y: number;
  /** Width of the frame on the page, in pixels. */
  width: number;
  /** Height of the frame on the page, in pixels. */
  height: number;
  /** Column of the frame's first pixel inside the original image, for a trimmed frame. */
  offsetX?: number;
  /** Row of the frame's first pixel inside the original image, for a trimmed frame. */
  offsetY?: number;
  /** Width of the original image, for a trimmed frame. */
  origWidth?: number;
  /** Height of the original image, for a trimmed frame. */
  origHeight?: number;
  /** Width in source pixels of what the frame holds, for a frame packed smaller than its picture. */
  sourceWidth?: number;
  /** Height in source pixels of what the frame holds, for a frame packed smaller than its picture. */
  sourceHeight?: number;
};

/**
 * The texture registry `assets` drives, `app.renderer.sync.textures`. The renderer makes and
 * destroys Pixi textures on request; `assets` owns when that happens.
 *
 * @example
 * ```ts
 * // `assets` decoded a file of a bundle: it uploads it, then the views of the key draw it.
 * const renderer = ctx.require(rendererPlugin);
 * const bitmap = await createImageBitmap(await (await fetch("/assets/board/cell.png")).blob());
 * const texture = renderer.sync.textures.create(bitmap); // the renderer owns the bitmap now: never read it again
 * renderer.sync.textures.invalidate(["board.cell"]); // the next pass resolves "board.cell" again
 * ```
 */
export type TexturesApi = {
  /**
   * Adds a provider to the chain. The newest provider is asked first.
   *
   * @param fn - Answers a texture for an asset key, or `undefined`.
   * @returns The remover; calling it twice is a no-op.
   * @example
   * ```ts
   * // `assets` publishes its loaded bundles in onStart and takes them back in onStop.
   * const renderer = ctx.require(rendererPlugin);
   * const off = renderer.sync.textures.provide(key => ctx.state.loaded.get(key));
   *
   * off(); // `assets` stops
   * ```
   */
  provide(fn: TextureProvider): () => void;

  /**
   * Makes a Pixi texture from a decoded image, so `assets` never imports Pixi. Once uploaded it stays on the GPU until
   * `destroy`: Pixi's collector leaves it alone. The renderer owns an `ImageBitmap` from here on: it closes it once
   * Pixi has the texture on the GPU (F189), so the caller never uses it again; `destroy` closes one not uploaded yet.
   *
   * @param image - The decoded image.
   * @param options - `nine` is left, top, right and bottom in pixels; it becomes the texture's
   *   default nine-slice borders. `mips: true` uploads the full mip chain, generated on the GPU. `size` is the
   *   size the texture answers when the image is smaller: Pixi draws the image over that size. `drawn` is the
   *   largest size it is drawn at, in units of its longer side, for the dev warning. `pair` marks the small copy of a
   *   picture with two drawn sizes; set only by `assets`.
   * @returns The new texture.
   * @throws {Error} When the renderer does not draw.
   * @example
   * ```ts
   * // `assets` uploads one file of a bundle it just decoded.
   * const renderer = ctx.require(rendererPlugin);
   * const response = await fetch("/assets/board/panel.png");
   * const bitmap = await createImageBitmap(await response.blob());
   * const texture = renderer.sync.textures.create(bitmap, { nine: [12, 12, 12, 12] });
   *
   * // A 1600 x 1200 background the packer wrote at 600 x 450: it still answers its source size.
   * const backdrop = renderer.sync.textures.create(smallBitmap, { size: { width: 1600, height: 1200 } });
   * backdrop.width; // 1600
   * ```
   */
  create(image: ImageBitmap | HTMLImageElement, options?: CreateTextureOptions): PixiTexture;

  /**
   * A texture from ASTC 4×4 levels, through Pixi's own `CompressedSource`. The level bytes are dropped after upload.
   *
   * @param file - Padded size, levels (largest first) and the content frame.
   * @param options - `nine`, `size`, `drawn` and `pair` as for `create`; `mips` is ignored, the chain is `file.levels`.
   * @returns The texture; its source is marked as art.
   * @throws {Error} When the renderer does not draw.
   * @example
   * ```ts
   * // the assets plugin, for ep01.memory.hall (2048 × 1024, one level):
   * const texture = ctx.require(rendererPlugin).sync.textures.createCompressed(
   *   { width: 2048, height: 1024, levels: [blocks], frameWidth: 2048, frameHeight: 1024 }
   * );
   * texture.width; // 2048
   * // after its first drawn frame: app.renderer.stats().textureMbSplit.art has grown by 2 (MB), not 8
   * ```
   */
  createCompressed(file: CompressedFile, options?: CreateTextureOptions): PixiTexture;

  /**
   * Cuts a texture out of an atlas page, so `assets` never imports Pixi. The slice shares the
   * page's source: no pixel is copied, and the page keeps the GPU memory. A frame is measured
   * from the page's own frame, so a slice of a slice lands where it should. A trimmed frame (one
   * with `offsetX`, `offsetY`, `origWidth` and `origHeight`) keeps its original size: the slice
   * answers `width` and `height` of the original, and Pixi draws the cropped pixels at the offset,
   * so a sprite keeps its size and place. A frame packed smaller (with `sourceWidth` and `sourceHeight`)
   * answers the source size too: its page pixels are drawn over it.
   *
   * @param page - The page texture `create` made.
   * @param frame - The frame in page pixels; with the four trim fields, also where it lies in its
   *   original image; with `sourceWidth` and `sourceHeight`, the source size of what it holds.
   * @param options - `nine` is left, top, right and bottom in pixels; it becomes the slice's
   *   default nine-slice borders. `drawn` is the largest size it is drawn at, for the dev warning. `pair` marks the
   *   small copy of a picture with two drawn sizes; set only by `assets`.
   * @returns The slice. `destroy` frees only this wrapper, never the page's source.
   * @throws {Error} When the renderer does not draw, and when the frame does not fit in the page
   *   (a manifest packed for other pages) or a trimmed frame does not fit in its original.
   * @example
   * ```ts
   * // `assets`: the page "ui/main-0" landed; the packed button texture is cut out of it with its borders.
   * const renderer = ctx.require(rendererPlugin);
   * const button = renderer.sync.textures.slice(page, { x: 583, y: 595, width: 256, height: 128 }, { nine: [24, 24, 24, 24] });
   * button.width; // 256
   * button.defaultBorders; // { left: 24, top: 24, right: 24, bottom: 24 }
   * renderer.sync.textures.destroy(button); // the wrapper goes, the page's source stays
   *
   * // A 300 x 200 leaf packed without its transparent margin: 256 x 128 of it lie on the page.
   * const leaf = renderer.sync.textures.slice(page, {
   *   x: 0, y: 0, width: 256, height: 128, offsetX: 9, offsetY: 9, origWidth: 300, origHeight: 200
   * });
   * leaf.width; // 300
   * leaf.trim; // Rectangle { x: 9, y: 9, width: 256, height: 128 }
   *
   * // A 1024 x 768 background packed at 384 x 288.
   * const backdrop = renderer.sync.textures.slice(page, {
   *   x: 0, y: 0, width: 384, height: 288, sourceWidth: 1024, sourceHeight: 768
   * });
   * backdrop.width; // 1024
   * backdrop.frame.width; // 384
   * ```
   */
  slice(page: PixiTexture, frame: SliceFrame, options?: CreateTextureOptions): PixiTexture;

  /**
   * Destroys a texture and its source. A slice loses only its wrapper: the source belongs to its
   * page, which frees it. The crops of `"cover"` sprites cut from the texture go with it.
   * Destroying the same texture twice is a no-op. A texture on the screen stays for who draws it now and is freed at
   * the end of the frame in which the last of them let go; inside a frame every texture waits for the frame's end.
   *
   * @param texture - The texture to free.
   * @example
   * ```ts
   * // `assets` unloads a bundle: first the views let go, then the GPU memory is freed.
   * const renderer = ctx.require(rendererPlugin);
   * renderer.sync.textures.invalidate(["board.cell"]);
   * renderer.sync.textures.destroy(texture);
   * ```
   */
  destroy(texture: PixiTexture): void;

  /**
   * Marks asset keys stale. Every view that uses one resolves again in the next pass, and the
   * pooled objects of these keys are destroyed at once.
   *
   * @param keys - The asset keys a bundle brought or took away.
   * @example
   * ```ts
   * // A lazy bundle arrived: the magenta placeholders become the art on the next frame.
   * const renderer = ctx.require(rendererPlugin);
   * renderer.sync.textures.invalidate(["board.chain-1", "board.chain-2"]);
   * ```
   */
  invalidate(keys: readonly string[]): void;

  /**
   * Tells whether a view draws one of these asset keys now: a sprite or nine-slice view, shown or hidden, the magenta
   * placeholder of a key no provider answers included. `assets` asks before it unloads a bundle, so the budget never
   * frees a texture a view still holds. Reads the table of keys the views keep; allocates nothing. Particles, filter
   * inputs, inline images in text and the leave loader take textures without a view of this table: they do not count.
   *
   * @param keys - The asset keys of a bundle.
   * @returns `true` when at least one key has a view; `false` for no keys and while inert (no root, headless).
   * @example
   * ```ts
   * // `assets` before the budget unloads "board": a view still shows its cells.
   * const renderer = ctx.require(rendererPlugin);
   * renderer.sync.textures.used(["board.cell", "board.bg"]); // true: the board still shows its cells
   * renderer.sync.textures.used(["splash.logo"]); // false: no view draws it
   * ```
   */
  used(keys: readonly string[]): boolean;

  /**
   * Puts textures on the GPU before a screen shows them: each texture's source is queued once and uploaded with Pixi's
   * `renderer.texture.initSource` before the stage pass of a drawn frame, `renderer.uploads` a frame (one by default),
   * and the renderer asks for the next frame while sources wait. The slices of one atlas page share its source, so the
   * page is uploaded once. On a Galaxy A26 one upload costs about 9 ms whatever its size: the frame that showed 6 cold
   * textures took 55 ms, 8 ms once they were uploaded before. Answers `true` once every source of this call went
   * through, at once when they all did on this device and none left it since; `false` at once while nothing draws
   * (headless, a lost device)
   * or with `uploads: 0`, and `false` when the renderer stops or the device is lost before the queue reached them. A
   * source whose upload throws is logged (`renderer:upload-failed`) and counted done: its first draw uploads it, as
   * before. A source destroyed while it waits is skipped. The renderer never destroys a texture it was handed.
   *
   * @param textures - The textures; `assets` hands every texture and page of a bundle it loaded.
   * @returns Whether every source is on the GPU.
   * @example
   * ```ts
   * // `assets.warm("ep01.memory")`: the bundle is loaded; its 6 textures go to the GPU while the board still shows.
   * const renderer = ctx.require(rendererPlugin);
   * const textures = [...record.textures.values(), ...record.pages.values()];
   * const uploaded = await renderer.sync.textures.upload(textures); // true 6 drawn frames later (uploads: 1)
   * await renderer.sync.textures.upload(textures); // true at once: they are on this device already
   * ```
   */
  upload(textures: readonly PixiTexture[]): Promise<boolean>;
};

/**
 * The display registry a plugin above extends, `app.renderer.sync.displays`. `Sprite`,
 * `NineSlice` and `Shape` are built in; everything else arrives as an adapter.
 *
 * @example
 * ```ts
 * // `text` teaches the renderer to draw its own component, and takes it back in onStop.
 * const off = ctx.require(rendererPlugin).sync.displays.provide(Text, textAdapter);
 * ```
 */
export type DisplaysApi = {
  /**
   * Registers how a component becomes a display object. The renderer calls `create` on the first
   * pass after the component appeared, `update` on every change, and `destroy` when it leaves.
   *
   * @param component - The component the plugin owns.
   * @param adapter - How that component is built, written and freed.
   * @returns The remover; calling it twice is a no-op. The views built with it stay until their
   *   entities leave or the renderer stops.
   * @example
   * ```ts
   * // `text` draws its labels with BitmapText, and stops drawing them when it stops.
   * const renderer = ctx.require(rendererPlugin);
   * const off = renderer.sync.displays.provide(Text, createTextAdapter(ctx));
   *
   * off(); // `text` stops: the renderer builds no new label
   * ```
   */
  provide<Value extends object>(
    component: ComponentHandle<Value>,
    adapter: DisplayAdapter<Value>
  ): () => void;
};

/**
 * The bitmap fonts of the one Pixi application, `app.renderer.sync.fonts`. `assets` loads the
 * files, `text` hands them over, the renderer owns the installed font.
 *
 * @example
 * ```ts
 * // `text` installs the font of a bundle that just landed, once.
 * const renderer = ctx.require(rendererPlugin);
 * const font = ctx.require(assetsPlugin).font("hud.body");
 *
 * if (font !== undefined && !renderer.sync.fonts.installed("hud.body")) {
 *   renderer.sync.fonts.install("hud.body", font.fnt, font.texture);
 * }
 * ```
 */
export type FontsApi = {
  /**
   * Installs a BMFont file and its page texture under an asset key, so a `BitmapText` with that
   * key as its `fontFamily` draws with it.
   *
   * @param key - The asset key of the font.
   * @param fnt - The `.fnt` file: BMFont text, BMFont XML or BMFont JSON.
   * @param texture - The page texture `assets` uploaded.
   * @throws {Error} When the renderer does not draw, which is every headless run.
   * @example
   * ```ts
   * // `text` installs the boot font after the renderer came up.
   * const renderer = ctx.require(rendererPlugin);
   * const font = ctx.require(assetsPlugin).font("hud.body");
   *
   * if (renderer.host.ready() && font !== undefined) {
   *   renderer.sync.fonts.install("hud.body", font.fnt, font.texture);
   * }
   * ```
   */
  install(key: string, fnt: string, texture: PixiTexture): void;

  /**
   * Tells whether a font key is installed in this application.
   *
   * @param key - The asset key of the font.
   * @returns True when the font is there.
   * @example
   * ```ts
   * // `text` measures with the real advance table only once the font is in the renderer.
   * const renderer = ctx.require(rendererPlugin);
   * renderer.sync.fonts.installed("hud.body"); // false before the boot bundle landed
   * ```
   */
  installed(key: string): boolean;
};

/**
 * One filter on an entity's view: a Pixi filter instance `effects` built, how many render passes
 * one apply of it costs, the filter kind id the performance log names it by, and what the
 * kept-picture cache may do with it.
 *
 * @example
 * ```ts
 * // A full-screen blur of quality 4 applies 8 times.
 * const blurSlot: FilterSlot = { filter: blur, passes: 8, kind: "blur", cache: "local", blurs: true };
 * const slot: FilterSlot = { filter: glow, passes: 1, kind: "effects.glow", cache: "local" };
 * ```
 */
export type FilterSlot = {
  filter: PixiFilter;
  passes: number;
  /** The filter kind id, for the performance log; optional: a slot without it counts as "other". */
  kind?: string;
  /** The stages of a filter's inputs and the seam of the kept-picture cache; filled by effects, left out by a game. */
  inputs?: FilterSlotInputs;
  /**
   * What the kept-picture cache may do with the filter; left out, the view is drawn live. A `"screen"` slot is kept only
   * on its `quad`: without one the view is drawn live too.
   */
  cache?: FilterCache;
  /** The filter's `keptOrigin` uniform, which the renderer sets to the canvas origin of a picture. */
  origin?: Float32Array;
  /**
   * The filter shows a blurred copy of what is under it (the built-in `Blur`, a filter with inputs); an overlay over
   * it holds the loops under it (spec 22).
   */
  blurs?: boolean;
  /** The filter's own body as a program for its quad, for a kept view whose numbers change; filled by effects. */
  quad?: FilterSlotQuad;
};

/**
 * What the kept cache needs to draw a filter's own body on its quad; effects fills it, a game's own slot leaves it out.
 * The renderer holds no WGSL: it gets the built program and binds its own global filter uniforms and texture beside `fu`.
 * The object stands for the instance's life, so a list handed over again does not build a shader again.
 *
 * @example
 * ```ts
 * // `effects` hands a Tint on a kept row: 8 rows of the kind share the program, each binds its own numbers.
 * const quad: FilterSlotQuad = { program: tintProgram, fu: tintOfRow.group };
 * ctx.require(rendererPlugin).sync.filters.set(row, [{ filter: tintOfRow.filter, passes: 1, cache: "local", quad }]);
 * quad.program.vertex?.entryPoint; // "mainVertex"
 * // A Bloom on a tile reads one input, `bright`: the mesh binds its held result under two names.
 * bloomOfTile.quad?.inputNames; // ["brightTexture", "brightSampler"]
 * ```
 */
export type FilterSlotQuad = {
  /** The filter's body behind Pixi's mesh groups; `GpuProgram.from` of the text effects assembles and checks. */
  readonly program: PixiGpuProgram;
  /** The uniform group of the filter's instance; `undefined` for a filter that binds none. */
  readonly fu: PixiUniformGroup | undefined;
  /**
   * The resource names of each input of the filter, its texture then its sampler, in declaration order: the mesh binds
   * the held chain results there. Empty or left out for a filter with no inputs; a game's own slot leaves it out.
   */
  readonly inputNames?: readonly string[];
  /**
   * A backdrop's names (F126 stage 5): where the mesh binds the `Source` the window reads and each result drawn from it,
   * and the uniforms of `fu` the renderer writes the window's place on it into. Set, the slot is drawn on its quad over
   * the nearest `Source` drawn before the window, no canvas copy and no filter pass; with no such `Source` it stays on
   * the backdrop path. `inputNames` is then left out: every input of the filter starts from back.
   *
   * @example
   * ```ts
   * // `effects` hands a Frost's quad over: the renderer binds the ward room's Source and the blur drawn from it.
   * frostOfNote.quad?.back?.texture; // "uBackTexture"
   * frostOfNote.quad?.back?.inputs[0]?.offset; // "blurOffset"
   * ```
   */
  readonly back?: FilterSlotQuadBack;
};

/**
 * The names a backdrop's quad binds and writes (F126 stage 5): a texture and its sampler, and three `fu` uniforms that
 * place the body's uv on it: `scale` (1 / the texture's frame in canvas px), `offset` (the window's picture origin over
 * that frame) and `clamp` (half a texel inside it).
 *
 * @example
 * ```ts
 * const blur: FilterSlotQuadTexture = {
 *   texture: "blurTexture", sampler: "blurSampler", scale: "blurScale", offset: "blurOffset", clamp: "blurClamp"
 * };
 * ```
 */
export type FilterSlotQuadTexture = {
  readonly texture: string;
  readonly sampler: string;
  readonly scale: string;
  readonly offset: string;
  readonly clamp: string;
};

/**
 * What a backdrop's quad names (F126 stage 5): the back texture itself, the Source, and each input from back.
 *
 * @example
 * ```ts
 * frostOfNote.quad?.back?.inputs.map(input => input.texture); // ["blurTexture"]
 * ```
 */
export type FilterSlotQuadBack = FilterSlotQuadTexture & {
  /** Each input of the filter, every one from back, in declaration order. */
  readonly inputs: readonly FilterSlotQuadTexture[];
};

/**
 * The stages of a filter's inputs and the seam of the kept-picture cache, on the filter's slot. `effects` fills it;
 * a game's own slots leave it out.
 *
 * @example
 * ```ts
 * // The kept-picture cache (spec 23) reads the Frost slot it keeps for the ward's root.
 * slot.inputs?.count; // 1
 * ```
 */
export type FilterSlotInputs = {
  /**
   * The Pixi filter of every place of every chain, in draw order; the monitor counts their applies under the slot's kind.
   *
   * @example
   * ```ts
   * slot.inputs?.stages.length; // 4 on the owner's phone: FrostBox4, FrostHalf, FrostGauss, FrostGauss
   * ```
   */
  readonly stages: readonly PixiFilter[];
  /**
   * How many inputs the filter reads.
   *
   * @example
   * ```ts
   * slot.inputs?.count; // 1 for the Frost
   * ```
   */
  readonly count: number;
  /**
   * A number that changes whenever what the stages draw changes: another step list, scale or stage uniform, or another
   * resolution. Read it after `draw`.
   *
   * @returns The version; 1 after the first evaluation.
   * @example
   * ```ts
   * // The Frost's panel rect follows the shop sheet sliding in: the chain returns the same steps every frame.
   * slot.inputs?.version(); // 1, and still 1 at the end of the slide
   * ```
   */
  version(): number;
  /**
   * The share of the picture's resolution the result of one input has.
   *
   * @param index - The input, in declaration order.
   * @returns The scale of its last step; `undefined` for an empty chain, whose result is the view's own input.
   * @example
   * ```ts
   * slot.inputs?.scaleOf(0); // 0.125 on the owner's phone
   * ```
   */
  scaleOf(index: number): number | undefined;
  /**
   * Draws the stages of every input from a picture, the last place of input `index` into `targets[index]`; pooled
   * textures in between go back to Pixi's pool before it returns. Call it only from inside a filter's `apply`.
   *
   * @param manager - Pixi's filter system, as the `apply` received it.
   * @param picture - The kept picture of the view's subtree.
   * @param targets - One engine-owned texture per input, of the picture's frame at `scaleOf(index)` × its resolution;
   *   `undefined` for an input not to draw (its chain is empty).
   * @example
   * ```ts
   * // Spec 23 runs the stages once on the kept picture of the ward, inside a filter pass of its own.
   * keeper.apply = (manager, picture) => slot.inputs?.draw(manager, picture, [blurred]);
   * ```
   */
  draw(
    manager: PixiFilterManager,
    picture: PixiTexture,
    targets: readonly (PixiTexture | undefined)[]
  ): void;
  /**
   * Lends kept results to the filter: while held, its apply binds them and draws its main body only.
   *
   * @param results - One texture per input, or `undefined` to end the loan. A filter with an empty chain is never held.
   * @example
   * ```ts
   * slot.inputs?.hold([blurred]); // the next apply of the Frost draws one pass: its body over the kept blur
   * ```
   */
  hold(results: readonly PixiTexture[] | undefined): void;
  /**
   * The key of what the stages draw from a picture at a resolution, running the chains at it first when they last ran at
   * another (F126 stage 5): two filters with equal keys draw equal results from one picture, so two frosted windows over
   * one `Source` share one blur. A game's own slot leaves it out: its results are never shared.
   *
   * @param resolution - The resolution of the picture.
   * @returns The key; -1 for a filter that draws nothing.
   * @example
   * ```ts
   * // Two notes frosted at `blur: 12` over the ward room's Source at ¼ of 2.625:
   * noteA.inputs?.key?.(0.65625) === noteB.inputs?.key?.(0.65625); // true
   * ```
   */
  key?(resolution: number): number;
};

/**
 * The filters drawn on entities' views, `app.renderer.sync.filters`. `effects` builds, writes and
 * destroys the instances; the renderer only hangs them on the view and counts their passes.
 *
 * @example
 * ```ts
 * // `effects` saw the Glow component appear on a button.
 * ctx.require(rendererPlugin).sync.filters.set(button, [{ filter: glow, passes: 1 }]);
 * ```
 */
export type FiltersApi = {
  /**
   * Sets the filters drawn on an entity's view, in draw order. They cover the entity's whole
   * subtree: a glow on a button glows its label too. The list is kept for the entity, so a call
   * made before the view exists lands when it is built, and a pooled or rebuilt view gets it
   * again. Pixi is written only when the instances differ from what the view holds. Works while
   * inert: stored, nothing applied. The renderer never destroys a filter.
   *
   * @param entity - The entity whose view is filtered.
   * @param slots - The filters in draw order, with their passes; `[]` clears them.
   * @example
   * ```ts
   * // `effects`: Glow appeared on a button; one instance per view and kind, one pass per apply.
   * const renderer = ctx.require(rendererPlugin);
   * renderer.sync.filters.set(button, [{ filter: glow, passes: 1 }]);
   * renderer.sync.renderPasses(); // 3: the frame, the button's content pass, one glow apply
   * renderer.sync.filters.set(button, []); // the Glow component left: back to 1
   * ```
   */
  set(entity: Entity, slots: readonly FilterSlot[]): void;

  /**
   * Sets the rectangle outside of which the view's filters draw nothing, in the entity's own units; `undefined` goes
   * back to the view's bounds. Pixi then sizes the filter's textures and its fill to that rectangle, which moves,
   * scales and turns with the view. Outside it Pixi draws nothing of the view at all, neither the filters nor the
   * view's own content. Kept for the entity like its filters: a view built later, pooled or rebuilt gets it again.
   * Works while inert: stored, nothing applied.
   *
   * @param entity - The entity whose view is filtered.
   * @param area - x, y, width, height in the entity's own units, or `undefined`.
   * @example
   * ```ts
   * // `effects`: the lens on the full-screen cover now draws only around its disc.
   * const renderer = ctx.require(rendererPlugin);
   * renderer.sync.filters.area(cover, [107, 101, 176, 176]);
   * renderer.sync.renderPasses(); // 3 as before; the lens pass now fills 176 × 176 units, not the screen
   * renderer.sync.filters.area(cover, undefined); // the lens went: back to the view's bounds
   * ```
   */
  area(entity: Entity, area: readonly [number, number, number, number] | undefined): void;

  /**
   * Creates the GPU pipelines of a filter before a screen needs them: the renderer draws it, invisibly and before a
   * frame, on the canvas and on a texture, with and without a clip (WebGPU; once on WebGL), `renderer.warm` draws a
   * frame. Answers `true` once every draw was made, `false` at once when there is nothing to warm (no device, a headless
   * app, `warm: 0`), and `false` when the renderer stops first or a probe's render threw, which ends the warm-up of the
   * application (`renderer:warm-failed`). A filter handed over again on the same device answers `true` at once when its
   * draws were made. The renderer never destroys the filter. On WebGPU a `quad` asks for the pipelines of the filter's body
   * on its mesh too, two draws in one frame after the filter, so a kept view that later draws through it compiles
   * nothing in play; each of those draws runs in an error scope, and a program that does not fit logs
   * `renderer:warm-invalid` while the warm-up goes on. WebGL ignores it.
   *
   * @param filter - A filter the caller built and keeps alive while it waits.
   * @param quad - The filter's quad, for a kind whose body can run on one; `effects` leaves it out for a stage or a
   *   fallback, and for a body the mesh cannot carry.
   * @returns Whether the filter's pipelines were created.
   * @example
   * ```ts
   * // `effects`, during the splash: a probe of the Frost's body, before the shop is ever opened.
   * const renderer = ctx.require(rendererPlugin);
   * // Four drawn frames later on WebGPU at `warm: 1` with a cleared canvas:
   * const warmed = await renderer.sync.filters.warm(frostProbe.filter); // true
   *
   * // A Tint's probe, whose body can also run on a kept view's quad: its pipelines are made with the filter's.
   * await renderer.sync.filters.warm(tintProbe.filter, tintProbe.quad); // true, one drawn frame after those four
   * ```
   */
  warm(filter: PixiFilter, quad?: FilterSlotQuad): Promise<boolean>;

  /**
   * Opens a hand-over token: `sync.warming()` stays true while it is open, so `assets`' `ready` waits for filters that
   * are not handed over yet (F258). `effects` takes one before its shader checks and releases it once its filters are
   * handed to `warm`, or on any other way out. The release closes its own token once: a second call does nothing, and
   * so does a release after the renderer stopped. Counts nothing while the renderer cannot warm (`warm: 0`, no device,
   * a probe that threw).
   *
   * @returns The release.
   * @example
   * ```ts
   * // `effects` at start, before the checks of its filter kinds.
   * const renderer = ctx.require(rendererPlugin);
   * const handed = renderer.sync.filters.expect();
   * renderer.sync.warming(); // true: the content probes wait and the filters are not handed over
   * // …the checks settle, the filters are handed to `filters.warm`:
   * handed();
   * renderer.sync.warming(); // false once their probes are drawn
   * ```
   */
  expect(): () => void;

  /**
   * Hears of each window whose slot names a `back` and stays on the backdrop path because no `Source` is drawn before
   * it (F126 stage 5): called once per window, in the flush of a drawn frame, after the frame's structure settled. Dev
   * builds on WebGPU only; never in a production build.
   *
   * @param listener - Called with the window's entity.
   * @returns The remover.
   * @example
   * ```ts
   * // `effects` at start: the note frosted over nothing gets one line in the log.
   * const stop = ctx.require(rendererPlugin).sync.filters.onUnserved(entity => {
   *   ctx.log.warn("effects:frost-no-source", { entity, hint: "put Source() on the view under the glass" });
   * });
   * stop(); // at the effects plugin's stop
   * ```
   */
  onUnserved(listener: (entity: Entity) => void): () => void;
};

/**
 * The debug switches of the renderer: the nine-slice outline, the pixel check of skipped frames, the kept pictures and
 * the overdraw heat map.
 *
 * @example
 * ```ts
 * const switches: DebugSwitches = { nineSlice: true, verifyFrames: false, kept: true, overdraw: false };
 * ```
 */
export type DebugSwitches = {
  nineSlice: boolean;
  verifyFrames: boolean;
  kept: boolean;
  overdraw: boolean;
};

/**
 * One view of `sync.debug.why()`: the label the monitor names its view by; how it is drawn (`"direct"` is a stack of
 * `AlphaFilter`s drawn by its quad, F54); why it is live, `null` when it is not; the still frames left before a take, 0
 * when it waits for none; the last take in the last full second, with the view whose mark caused it; and `quad` on a
 * kept view that runs on its filter's own shader.
 *
 * @example
 * ```ts
 * // A panel whose timer text changes every frame: taken again and again, then left live until it stands still.
 * const entry: WhyEntry = {
 *   view: "Shape#1048590 board:bottom",
 *   mode: "live",
 *   reason: "churn",
 *   calmIn: 6,
 *   retake: { why: "mark", by: "Text#1048612 tags:timer" }
 * };
 * ```
 */
export type WhyEntry = {
  /** The label of the view's display object, as the performance log names it. */
  view: string;
  /** How the view is drawn in this frame. */
  mode: "kept" | "direct" | "live";
  /** Why it is drawn live; `null` when kept or direct. */
  reason: WhyLive | null;
  /** Still frames left before a take; 0 when it waits for none. */
  calmIn: number;
  /** The view's last take, when it fell in the last full second. */
  retake: { why: RetakeWhy; by: string | null } | null;
  /**
   * Present on a kept view drawn through its filter's own shader: its numbers change, and a change costs no pass.
   * The field is absent on every other view, a kept sprite included.
   *
   * @example
   * ```ts
   * // A lens whose angle a tween writes every frame: from its third write on, it runs on the canvas pass.
   * app.renderer.sync.debug.why()[0];
   * // { view: "Shape#1048590 shop:lens", mode: "kept", reason: null, calmIn: 0, retake: { why: "filter", by: null }, quad: true }
   * // A full second on: no take is left in the last one, `retake` is null and `quad` stays true.
   * ```
   */
  quad?: true;
};

/**
 * One return of the HUD parts in progress, as `sync.debug.hudReturns()` reports it: the entity whose leave started it,
 * the label its overlay had, the delay and the fade of the return (the fade is 0 when reduced motion was on at the
 * leave) and the game time counted since the leave started. It stays while the overlay's record is gone, until the run
 * ends.
 *
 * @example
 * ```ts
 * // The splash with `hudReturn: { delayMs: 1100, fadeMs: 700 }`, 1450 ms of game time after its leave started.
 * const report: HudReturnReport = {
 *   owner: 1_048_590, label: "Shape#1048590 splash", delayMs: 1100, fadeMs: 700, elapsed: 1450
 * };
 * ```
 */
export type HudReturnReport = {
  /** The entity whose leave started the run: the `entity` of that overlay's `debug.overlays()` line. */
  owner: Entity;
  /** The label of the overlay's view, as `debug.overlays()` names it. */
  label: string;
  /** Game time after the leave start at which the parts begin to come back, ms. */
  delayMs: number;
  /** The time the parts take to come back, ms; 0 under reduced motion. */
  fadeMs: number;
  /** Game time counted since the leave started, ms. */
  elapsed: number;
};

/**
 * The debug drawing of the renderer, `app.renderer.sync.debug`. The switch outlines every
 * nine-slice at once; a single panel asks for its own outline with `NineSlice.debug` (`ui`:
 * `style.debug`).
 *
 * @example
 * ```ts
 * // Check where every panel of the open popup is cut: cyan lines, red where corners overlap.
 * app.renderer.sync.debug.nineSlice(true);
 * app.renderer.sync.debug.state(); // { nineSlice: true, verifyFrames: false, kept: true, overdraw: false }
 * ```
 */
export type DebugApi = {
  /**
   * Turns the outline of every nine-slice on or off. The outline strokes the bounds of the panel
   * and the four lines Pixi cuts its texture at: cyan, red when the corners overlap or the texture
   * is missing. A nine-slice whose own `debug` is true keeps its outline while the switch is off.
   * The views are drawn again on the next pass.
   *
   * @param on - True to outline every nine-slice.
   * @example
   * ```ts
   * // A dev build binds a key: "d" shows where the settings popup cuts its parchment and tabs.
   * globalThis.addEventListener("keydown", event => {
   *   if (event.key === "d") app.renderer.sync.debug.nineSlice(true);
   * });
   * // After the next frame the parchment 1000x1040 with insets 72/76 shows lines at x 72 and
   * // 928, y 76 and 964.
   * ```
   */
  nineSlice(on: boolean): void;

  /**
   * Checks every frame the renderer does not draw against the same frame drawn live, by pixels, and logs
   * `renderer:missed-frame` with the views marked since the last drawn frame when they differ; the frame is then
   * drawn. Works with `onDemand` off too: the renderer decides as if it were on and compares, drawing every frame.
   * Costs a read-back of the canvas each frame: dev and debug builds only; elsewhere the switch stays off.
   *
   * @param on - True to check.
   * @example
   * ```ts
   * // The visual runner checks every stepped frame of a test in the browser.
   * app.renderer.sync.debug.verifyFrames(true);
   * app.renderer.sync.debug.state(); // { nineSlice: false, verifyFrames: true, kept: true, overdraw: false }
   * ```
   */
  verifyFrames(on: boolean): void;

  /**
   * Draws every kept picture live again (false) or lets the renderer keep them (true): the A/B switch of a measurement.
   * Off takes effect in the next drawn frame, all views at once; on lets each view be taken again by the usual rule.
   * Works in every build; with `keptMb: 0` the pictures stay off. A call without a boolean switches nothing and warns
   * `renderer:debug-kept-needs-boolean`: `state().kept` reads the switch. The other switches are off by default, so a
   * read by mistake there leaves the frame as it was.
   *
   * @param on - False to draw every filtered view live.
   * @example
   * ```ts
   * // The editor's tools page compares the memory screen with and without kept pictures.
   * app.renderer.sync.debug.kept(false);
   * app.renderer.sync.debug.state(); // { nineSlice: false, verifyFrames: false, kept: false, overdraw: false }
   * ```
   */
  kept(on: boolean): void;

  /**
   * Draws every frame as the overdraw heat map (true) or as the game (false): a pixel's brightness counts the layers
   * drawn there, 1/16 white for one, white for sixteen and more. While it is on every frame is drawn (also with
   * `onDemand`), kept pictures are drawn live and filters are off, so the map shows what a frame would draw without
   * them; the frames of the performance log are marked (`debug` event, header `debug.overdraw`), so a recording is not
   * read as real cost. Only the stage pass changes: between frames every view keeps its own alpha, blend mode and
   * filters, and off draws the game again from the next frame. A texel a texture leaves transparent counts nothing.
   * Dev and debug builds only; elsewhere the switch stays off.
   *
   * @param on - True to draw the heat map.
   * @example
   * ```ts
   * // The editor's Mission control shows where the board stacks its layers: three full-screen backdrops show 3/16 white.
   * app.renderer.sync.debug.overdraw(true);
   * app.renderer.sync.debug.state(); // { nineSlice: false, verifyFrames: false, kept: true, overdraw: true }
   * app.renderer.sync.debug.overdraw(false); // the next frame draws the board as before
   * ```
   */
  overdraw(on: boolean): void;

  /**
   * What every overlay does this frame, bottom first: its phase, its mode, its level, how many entries its range has
   * and whether a picture holds them. The level and the landing are the engine's state of the overlay, read here. An
   * overlay leaving whose `hudReturn` runs carries its delay, its fade and the game time counted so far; once its record
   * is gone the run has no line here, and `hudReturns()` reads it. For the editor's tools page and for tests.
   *
   * @returns One report per overlay, a fresh array; `[]` with none, and while inert.
   * @example
   * ```ts
   * // The shop rests over the board.
   * app.renderer.sync.debug.overlays();
   * // [{ entity: 1_048_601, label: "Shape#1048601 shop.dim:shopDimLayer", phase: "shown", mode: "freeze", level: 1, range: 2, kept: true }]
   * // The splash, 480 ms of game time into its leave, with `hudReturn: { delayMs: 1100, fadeMs: 700 }`.
   * app.renderer.sync.debug.overlays()[0]?.hudReturn; // { delayMs: 1100, fadeMs: 700, elapsed: 480 }
   * ```
   */
  overlays(): readonly OverlayReport[];

  /**
   * Every return of the HUD parts in progress, in the order the runs started: its owner, its label, its delay, its fade
   * and the game time counted so far. A run outlives its overlay, so this is the way to read one whose record is gone;
   * `overlays()` has no line for it then. Built when called, never per frame. Dev and agent builds only; every other
   * build answers a frozen `[]`, and an inert renderer an empty array.
   *
   * @returns One report per run, a fresh array; a frozen `[]` in every other build.
   * @example
   * ```ts
   * // The splash left with `hudReturn: { delayMs: 1100, fadeMs: 700 }`; its overlay is gone, 1450 ms of game time on.
   * app.renderer.sync.debug.hudReturns();
   * // [{ owner: 1_048_590, label: "Shape#1048590 splash", delayMs: 1100, fadeMs: 700, elapsed: 1450 }]
   * app.renderer.sync.debug.overlays(); // []
   * ```
   */
  hudReturns(): readonly HudReturnReport[];

  /**
   * Why every view with an enabled filter is drawn as it is, in draw order: from its picture, by its quad, or live and
   * why, how many still frames are left before a take, and what its last take was for. Built when called, never per
   * frame, so a tool may ask at any moment. Agent builds only (dev and `--debug`); every other build answers a frozen
   * `[]`, and an inert renderer an empty array.
   *
   * @returns One entry per view, a fresh array.
   * @example
   * ```ts
   * // The memory screen in a debug build: the board churns, a lamp under a filtered room stays live, a picture stands.
   * app.renderer.sync.debug.why();
   * // [
   * //   { view: "Shape#1048590 board:bottom", mode: "live", reason: "churn", calmIn: 6, retake: { why: "mark", by: "Text#1048612 tags:timer" } },
   * //   { view: "Sprite#1048633 ward:glow3", mode: "live", reason: "placed-under-filter", calmIn: 0, retake: null },
   * //   { view: "Sprite#1048640 board:g1", mode: "kept", reason: null, calmIn: 0, retake: { why: "resolution", by: null } }
   * // ]
   * ```
   */
  why(): readonly WhyEntry[];

  /**
   * What the debug switches are set to, as a fresh object.
   *
   * @returns The switches.
   * @example
   * ```ts
   * // An e2e test makes sure no outline is drawn before it compares a screenshot.
   * app.renderer.sync.debug.state(); // { nineSlice: false, verifyFrames: false, kept: true, overdraw: false }
   * ```
   */
  state(): DebugSwitches;
};

/**
 * The veil of a scene being left, every field resolved: a full-canvas rect in one colour that fades from 0 to `alpha`
 * over `inMs` from the switch start, and back to 0 over `outMs` after the swap.
 *
 * @example
 * ```ts
 * // A game that writes nothing: black at 45 %, 50 ms in, 150 ms out.
 * const cover: LeaveCover = { color: 0x000000, alpha: 0.45, inMs: 50, outMs: 150 };
 * ```
 */
export type LeaveCover = {
  /** The colour of the veil, `0xRRGGBB`. */
  color: number;
  /** The alpha the veil fades in to, 0 to 1. */
  alpha: number;
  /** Clock milliseconds from 0 to `alpha`; 0 shows it at once. */
  inMs: number;
  /** Clock milliseconds from where it stands at the swap back to 0; 0 takes it away at once. */
  outMs: number;
};

/**
 * The loader of a scene being left, drawn above the veil when the switch is not done `afterMs` after its start, until
 * the swap: a game texture turning at the centre (`texture`), a layer of the scene drawn above the veil (`due`, which
 * makes what the loader draws only once it is due and answers its layer: `scenes` mounts a loader projection there),
 * or, with neither, a white ring the engine draws. A layer that shows at the swap fades out with the veil.
 *
 * @example
 * ```ts
 * const ring: LeaveLoader = { afterMs: 400 };
 * const spinner: LeaveLoader = { afterMs: 400, texture: "ui.loader.ring" };
 * // The layer "loading" above the veil, its views made only if the switch takes 250 ms.
 * const screen: LeaveLoader = { afterMs: 250, due: () => "loading" };
 * ```
 */
export type LeaveLoader = {
  /** Clock milliseconds after the switch start the loader waits for. */
  afterMs: number;
  /** An asset key: the texture turns at the centre of the frame. A key no provider answers draws the ring. */
  texture?: string;
  /**
   * Called once, in the first frame the loader is due and before it is drawn, never for a switch done sooner: it
   * makes what the loader draws and answers the layer of the scene that holds it, whose container is drawn above the
   * veil from then on. After the swap it stays there and fades out with the veil, its alpha the veil's level; once the
   * veil is gone it waits there at alpha 0 until no view hangs in it (the switch unmounts the loader), then goes back
   * under the root at alpha 1. A drop puts it back at once. `undefined`, or a throw, draws the ring; a layer the scene
   * does not declare draws nothing.
   *
   * @returns The layer, or `undefined` for the ring.
   */
  due?: () => string | undefined;
};

/** The fields every transition of a scene switch carries, resolved: its length, its curve and its reduced-motion rule. */
type LeaveTransitionCommon = {
  /** Clock milliseconds the picture takes to go, more than 0. */
  ms: number;
  /** The curve of its progress: a name `applyEase` knows, or a function of the time 0..1. */
  ease: Ease;
  /** With reduced motion on: `"cut"` swaps at once with no transition, `"keep"` plays it as written. */
  reduced: "cut" | "keep";
};

/**
 * The transition of a scene switch (spec 36), every field resolved by `scenes`: the picture of the last frame of the
 * scene being left, drawn over the next scene from the swap for `ms`, then gone. `fade` lowers its alpha to 0, `slide`
 * moves it off the canvas towards `to`, `wipe` hides it behind a line at `angle` (radians, edge `soft`), `iris` closes it
 * into the point `x`, `y` (0..1 of the canvas, edge `soft`), `dissolve` eats it away by a noise of `scale` cells with a
 * rim of `edge` in `edgeColor`. `wipe`, `iris` and `dissolve` draw on the bodies of `RevealLine`, `RevealRound` and
 * `Dissolve`, and play as `fade` when that member is listed in no feature's `filters`.
 *
 * @example
 * ```ts
 * // A board left with `leave: { transition: { kind: "wipe", angle: Math.PI } }`: the defaults filled in.
 * const wipe: LeaveTransition = { kind: "wipe", ms: 400, ease: "inOut", reduced: "cut", angle: Math.PI, soft: 0.04 };
 * const fade: LeaveTransition = { kind: "fade", ms: 400, ease: "inOut", reduced: "cut" };
 * ```
 */
export type LeaveTransition = LeaveTransitionCommon &
  (
    | { kind: "fade" }
    | { kind: "slide"; to: "left" | "right" | "up" | "down" }
    | { kind: "wipe"; angle: number; soft: number }
    | { kind: "iris"; x: number; y: number; soft: number }
    | { kind: "dissolve"; scale: number; edge: number; edgeColor: number }
  );

/**
 * The kinds of transition drawn on the body of a set member that `effects` hands over (`sync.leave.body`).
 *
 * @example
 * ```ts
 * const kind: TransitionBodyKind = "iris"; // drawn on the body of `RevealRound`
 * ```
 */
export type TransitionBodyKind = "wipe" | "iris" | "dissolve";

/**
 * What a scene switch shows over the scene being left: the veil, the loader, or both, and the transition from its last
 * frame to the next scene. A part left out is not drawn.
 *
 * @example
 * ```ts
 * // The default of `scenes`: the veil from the start, the engine's ring once the switch took 400 ms.
 * const look: LeaveLook = { cover: { color: 0x000000, alpha: 0.45, inMs: 50, outMs: 150 }, loader: { afterMs: 400 } };
 * // A scene left with a fade and neither veil nor loader: the look is the transition alone.
 * const faded: LeaveLook = { transition: { kind: "fade", ms: 400, ease: "inOut", reduced: "cut" } };
 * ```
 */
export type LeaveLook = {
  /** The veil; absent for none. */
  cover?: LeaveCover;
  /** The loader; absent for none. */
  loader?: LeaveLoader;
  /**
   * The transition, resolved; absent for none. The swap waits for `capture()`, which copies the last drawn frame, veil
   * and loader included, and `play()` draws that picture over the next scene. With reduced motion on, a transition with
   * `reduced: "cut"` is dropped at `show`.
   */
  transition?: LeaveTransition;
};

/**
 * The picture of a scene being left, `app.renderer.sync.leave` (spec 33, slice A2): a veil over the whole canvas and a
 * loader at its centre, drawn in a container of the engine above the root and every layer. `scenes` drives it: it
 * shows it at the start of a live switch, lands it at the swap and drops it on an abort. A look with a transition (spec
 * 36) holds the swap on `capture` until the last frame is copied, and `play` draws that picture over the next scene.
 * It takes no hit: the hit test walks the layers of the scene only.
 *
 * @example
 * ```ts
 * // `scenes`, at the start of a switch from the ward, whose bundles are still loading.
 * const renderer = ctx.require(rendererPlugin);
 * renderer.sync.leave.show({ cover: { color: 0x000000, alpha: 0.45, inMs: 50, outMs: 150 }, loader: { afterMs: 400 } });
 * renderer.sync.leave.land(); // the board stands: the veil fades out over 150 ms, the ring is gone
 * ```
 */
export type LeaveApi = {
  /**
   * Shows a look from now: the veil fades in from where it stands (0, or the level of a veil still fading out after
   * the last swap), the loader waits for its `afterMs`. A look shown while another runs replaces it. Asks for a frame.
   * Inert, nothing is drawn and nothing is kept.
   *
   * @param look - The veil, the loader and the transition, resolved.
   * @example
   * ```ts
   * // `scenes` leaves a scene whose `leave` names a turning texture: the veil from the next frame, the texture at 400 ms.
   * ctx.require(rendererPlugin).sync.leave.show({
   *   cover: { color: 0x0b1020, alpha: 0.6, inMs: 50, outMs: 150 },
   *   loader: { afterMs: 400, texture: "ui.loader.ring" }
   * });
   * ```
   */
  show(look: LeaveLook): void;

  /**
   * The switch swapped the next scene in: the veil fades out over its `outMs` from where it stands and is taken off the
   * stage. A ring or a texture loader goes at once; a layer loader that shows stays above the veil and fades out with
   * it, and its layer goes back under the root once the loader's views left it. Nothing runs: nothing happens.
   *
   * @example
   * ```ts
   * // `scenes`, right after the swap to the board: the board is drawn under the veil, which is gone 150 ms later.
   * ctx.require(rendererPlugin).sync.leave.land();
   * ```
   */
  land(): void;

  /**
   * The switch ended without a swap (an abort, a throw): the veil and the loader go at once, in the next frame.
   * Nothing runs: nothing happens.
   *
   * @example
   * ```ts
   * // `scenes`, when a restore aborts the switch to the board: the ward stands as it was, undimmed.
   * ctx.require(rendererPlugin).sync.leave.drop();
   * ```
   */
  drop(): void;

  /**
   * Asks for the picture of the transition the running look carries: the canvas as the next drawn frame stands, veil and
   * loader included, copied on the GPU with no render pass. `"wait"` until that frame was drawn (the first call asks for
   * it), `"ready"` once the picture holds it, `"none"` when no picture can be taken: no transition, reduced motion cut
   * it, the swap came, WebGL, no device.
   *
   * @returns Whether the swap may commit with the transition now.
   * @example
   * ```ts
   * // `scenes`, the board built and its look carrying a wipe: the swap waits one frame for the picture of the ward.
   * const leave = ctx.require(rendererPlugin).sync.leave;
   * leave.capture(); // "wait": the next drawn frame is copied
   * leave.capture(); // "ready", one frame later; "none" on a WebGL device, and the swap commits as before
   * ```
   */
  capture(): "wait" | "ready" | "none";

  /**
   * Starts the transition whose picture `capture()` answered `"ready"` for: the picture is drawn over the next scene
   * from this frame, and goes over the transition's `ms` on the clock. The veil and a ring or texture loader leave at
   * once (they are in the picture); a layer loader waits unseen for its views to leave. `land()` after it changes
   * nothing of the transition. No picture taken: nothing happens.
   *
   * @example
   * ```ts
   * // `scenes`, in the signals phase the capture answered "ready", right after `swapIn`: the swap frame draws the board
   * // under the picture of the ward, which fades out over 400 ms.
   * ctx.require(rendererPlugin).sync.leave.play();
   * ```
   */
  play(): void;

  /**
   * Hands the renderer the body of a set member to draw a transition of its kind on: `wipe` on `RevealLine`, `iris` on
   * `RevealRound`, `dissolve` on `Dissolve`. A kind with no body plays as `fade`, and a dev or agent build warns once
   * (`renderer:transition-body-missing`). A body handed again for a kind replaces the one before.
   *
   * @param kind - The transition kind the body draws.
   * @param quad - The member's body on its quad, as on its filter slot.
   * @param member - The member's export name, for the logs.
   * @returns What takes the body back; a transition playing on it ends at once, its picture freed and its shader
   * destroyed, and a later transition of the kind plays as `fade`.
   * @example
   * ```ts
   * // `effects` at start, for a `RevealLine` listed in a feature's `filters`, its warm filter's quad in hand.
   * const takeBack = ctx.require(rendererPlugin).sync.leave.body("wipe", revealLineQuad, "RevealLine");
   * takeBack(); // at stop: a wipe after it plays as a fade
   * ```
   */
  body(kind: TransitionBodyKind, quad: FilterSlotQuad, member: string): () => void;

  /**
   * Tells the renderer whether the player asked for reduced motion: a look shown while it is on drops a transition whose
   * `reduced` is `"cut"`, and its `capture()` answers `"none"`. A transition with `reduced: "keep"` plays as written.
   *
   * @param on - True while reduced motion is on.
   * @example
   * ```ts
   * // `anim`, at start and when the player turns reduced motion on in the settings.
   * ctx.require(rendererPlugin).sync.leave.setReducedMotion(true);
   * ```
   */
  setReducedMotion(on: boolean): void;
};

/**
 * The engine's objects of a transition's picture, made at the first transition that needs each and kept for the
 * application's life: the sprite of a `fade` or a `slide`; the mesh on the unit quad, its geometry and its global filter
 * uniforms for the kinds drawn on a set body, with one shader per kind, bound to the picture of each run. Not public.
 */
export type PictureObjects = {
  sprite?: PixiSprite;
  mesh?: PixiMesh;
  geometry?: PixiMeshGeometry;
  globals?: FilterGlobalsHandle;
  /** One shader per body kind, made for the body handed then: a new body builds it again. */
  shaders: Map<TransitionBodyKind, { quad: FilterSlotQuad; shader: PixiShader }>;
};

/**
 * The engine's objects of the picture of a scene being left, made once per application at the first step that needs
 * them and kept: `top` hangs on the stage above the root while a look runs; `veil` (the white texture, tinted) covers
 * the canvas; `frame` carries the root's transform, so `ring`, `spinner` and `held` (where a lifted layer hangs) are in
 * reference units; `picture`, what a transition's picture is drawn with. Not public.
 */
export type LeaveObjects = {
  top: PixiContainer;
  veil: PixiSprite;
  frame: PixiContainer;
  ring: PixiGraphics;
  spinner: PixiSprite;
  held: PixiContainer;
  picture: PictureObjects;
};

/**
 * The transition of a switch (spec 36): asked for by `capture`, its picture taken by the next drawn frame, then playing
 * from `play` at `playStartedAt` on the clock, drawn as `drawn` (the transition's kind, or `"fade"` for a kind with no
 * body) on `quad`, the body held at `play`. Beside the look run, so the take-down of the look never drops it. Not
 * public.
 */
export type TransitionRun = {
  transition: LeaveTransition;
  /** The copy of the canvas; absent until the frame that takes it. */
  picture: PixiRenderTexture | undefined;
  playStartedAt: number;
  capture: "asked" | "taken" | "playing";
  drawn: LeaveTransition["kind"];
  /** The body a `wipe`, an `iris` or a `dissolve` draws on, taken at `play`; absent for a sprite. */
  quad: FilterSlotQuad | undefined;
  /** The `edgeColor` written into a dissolve body's colour uniform in this run; -1 before. */
  edgeColor: number;
  /**
   * The transition's numbers a frame reads, copied at `play` into 64-bit floats of this run's own (`ms`, a wipe's
   * `angle`, an iris's `x`, `y` and the radius that shows the whole canvas, ...). A frame reads these, never the
   * transition object's fields, whose form V8 keeps by the history of their shape. Laid out by `sync/transition.ts`.
   */
  numbers: Float64Array;
};

/** What the loader of a running look draws once it is due. Not public. */
export type LoaderKind = "none" | "ring" | "texture" | "layer";

/**
 * A running look: the moments it started and was last stepped at on the clock, the veil's level (0 to 1, the share of
 * its `alpha`), whether the swap came, what its loader draws and whether it shows, and the layer container it lifted
 * above the veil. Not public.
 */
export type LeaveRun = {
  look: LeaveLook;
  startedAt: number;
  steppedAt: number;
  level: number;
  landed: boolean;
  /** The veil's level at the swap: a layer loader fades from whole to nothing over the rest of it. 1 before the swap. */
  landedLevel: number;
  loader: LoaderKind;
  /** The texture of a `"texture"` loader, resolved at `show`. */
  texture?: PixiTexture;
  /** A `"layer"` loader's `due` was called: once, the first frame it was due. */
  asked: boolean;
  /** The layer a `"layer"` loader's `due` answered; absent before. */
  layer?: string;
  /** The layer container a `"layer"` loader drew above the veil, kept through the fade-out; absent while none is. */
  lifted?: PixiContainer;
  /** The loader is shown: past its `afterMs`, before the swap; after it, a layer loader that showed, while it fades. */
  shown: boolean;
  /**
   * The look's transition while it may still play: absent without one, when reduced motion cut it at `show`, and once
   * no picture could be taken.
   */
  transition: LeaveTransition | undefined;
};

/**
 * A loader layer that faded out with the veil and waits above it, at alpha 0, until the loader's views left it: under
 * the root it would draw them whole. Not public.
 */
export type LeaveParked = {
  container: PixiContainer;
  /** The layer, whose place in the layer list it goes back to. */
  layer: string | undefined;
  /**
   * Game time it still waits, ms, counted on the frames' unscaled time as `scenes` counts the loader's fade (F301b):
   * views another owner draws in the layer (the scene that stands, a loader the game mounted) never leave it, and the
   * layer goes back whole then.
   */
  msLeft: number;
  /** Frames it waits once `msLeft` ran out: the frame `scenes` unmounts the loader in, and the one after. */
  spareFrames: number;
};

/**
 * The picture of a scene being left (spec 33, slice A2): the running look, absent while none runs; the engine's
 * objects, absent until the first look needs them and after the application that held them was lost; and the loader
 * layer that waits for its views to leave, absent while none does. Its transition (spec 36): the one asked for or
 * playing, the set bodies `effects` handed by kind, whether reduced motion is on, and the kinds warned of once for a
 * missing body. Not public.
 */
export type LeaveState = {
  run?: LeaveRun;
  objects?: LeaveObjects;
  parked?: LeaveParked;
  playing?: TransitionRun;
  bodies: Map<TransitionBodyKind, FilterSlotQuad>;
  reduced: boolean;
  warnedKinds: Set<TransitionBodyKind>;
  /**
   * True while a visual test's pixel leg holds the game (the pause reason `visual`, F301b): its clock stands, so a look
   * would stand too; none shows and no transition is captured, as in the headless leg, which draws none.
   */
  held: boolean;
};

/**
 * sync module API, `app.renderer.sync`. The one owner of every display object: it builds them
 * from components, sorts them inside the named layers of the scene and answers hit tests.
 *
 * @example
 * ```ts
 * // `input` turns a pointer position into the entity under the finger.
 * const renderer = ctx.require(rendererPlugin);
 * const world = ctx.require(worldPlugin);
 * renderer.sync.hitTest(540, 300, entity => !world.ecs.has(entity, Exiting)); // 1048576
 * ```
 */
export type SyncApi = {
  /**
   * The topmost entity whose hit box holds the point and which `accept` allows. Pure component
   * math: Pixi world matrices are one frame behind at input time.
   *
   * @param x - Reference x.
   * @param y - Reference y.
   * @param accept - Filter of the caller: the first accepted entity wins.
   * @returns The entity, or `undefined` when nothing was hit. Inert: always `undefined`.
   * @example
   * ```ts
   * // `input` never picks a view that is on its way out.
   * const renderer = ctx.require(rendererPlugin);
   * const world = ctx.require(worldPlugin);
   * renderer.sync.hitTest(540, 300, entity => !world.ecs.has(entity, Exiting)); // 1048576
   * ```
   */
  hitTest(x: number, y: number, accept: (entity: Entity) => boolean): Entity | undefined;

  /**
   * Every entity whose hit box holds the point, topmost first: the walk and the skip rules of
   * `hitTest` (a hidden or fully transparent view, a point outside a clipping ancestor), with no
   * filter, so the caller filters. `hitTest` stays the fast path of a pointer event: it stops at
   * the first accepted hit.
   *
   * @param x - Reference x.
   * @param y - Reference y.
   * @returns The entities, topmost first, as a fresh array. Inert, and where nothing is drawn: `[]`.
   * @example
   * ```ts
   * // The `game.at` door lists what lies under a point: a coin drawn over its board cell.
   * app.renderer.sync.hitAll(540, 300); // [1048581, 1048576]
   * app.renderer.sync.hitAll(20, 20); // []: nothing is drawn there
   * ```
   */
  hitAll(x: number, y: number): readonly Entity[];

  /**
   * Where a view is drawn, in reference units: the axis-aligned bounds of the four corners of its
   * hit box brought through its `Transform` and its `Parent` chain, rotation and scale included.
   * Only a view the player can see has bounds, so a located element is one a click reaches.
   *
   * @param entity - The entity to place.
   * @returns The bounds, a fresh object. `undefined` for an entity without a view, a view that
   *   hangs in no tree, a view hidden or with an effective alpha of 0.01 or less on the way to the
   *   root, and bounds without area. Inert: always `undefined`.
   * @example
   * ```ts
   * // The `game.locate` door finds a 64 x 64 coin drawn at (540, 300) with the default anchor.
   * app.renderer.sync.boundsOf(coin); // { x: 508, y: 268, width: 64, height: 64 }
   * ```
   */
  boundsOf(entity: Entity): HitBox | undefined;

  /**
   * The very box `hitTest` tests for a view, in the entity's own units: the anchor applied, before
   * the `Transform` and the `Parent` chain, so no rotation. `boundsOf` is this box brought to
   * reference units.
   *
   * @param entity - The entity to ask about.
   * @returns The box, a fresh object, or `undefined` for an entity without a view.
   * @example
   * ```ts
   * // `input` fits the hit circle of a trace inside a cell: a 64 x 64 Sprite, default anchor.
   * const renderer = ctx.require(rendererPlugin);
   * renderer.sync.hitBoxOf(cell); // { x: -32, y: -32, width: 64, height: 64 }
   * ```
   */
  hitBoxOf(entity: Entity): HitBox | undefined;

  /**
   * The texture registry `assets` drives.
   *
   * @example
   * ```ts
   * // A lazy bundle arrived: `assets` turns the magenta placeholders into the art.
   * const renderer = ctx.require(rendererPlugin);
   * renderer.sync.textures.invalidate(["board.chain-1", "board.chain-2"]);
   * ```
   */
  textures: TexturesApi;

  /**
   * The display registry a plugin above extends with its own component.
   *
   * @example
   * ```ts
   * // `text` draws its labels with BitmapText, and stops drawing them when it stops.
   * const off = ctx.require(rendererPlugin).sync.displays.provide(Text, createTextAdapter(ctx));
   *
   * off(); // `text` stops: the renderer builds no new label
   * ```
   */
  displays: DisplaysApi;

  /**
   * The bitmap fonts of the one application.
   *
   * @example
   * ```ts
   * // `text` measures with the real advance table only once the font is in the renderer.
   * ctx.require(rendererPlugin).sync.fonts.installed("hud.body"); // false before the boot bundle landed
   * ```
   */
  fonts: FontsApi;

  /**
   * The debug drawing: the nine-slice outline.
   *
   * @example
   * ```ts
   * // Check where every panel of the open popup is cut: cyan lines, red where corners overlap.
   * app.renderer.sync.debug.nineSlice(true);
   * app.renderer.sync.debug.state(); // { nineSlice: true, verifyFrames: false, kept: true, overdraw: false }
   * ```
   */
  debug: DebugApi;

  /**
   * The filters `effects` hangs on entities' views.
   *
   * @example
   * ```ts
   * // `effects`: Glow appeared on a button, then left it.
   * const renderer = ctx.require(rendererPlugin);
   * renderer.sync.filters.set(button, [{ filter: glow, passes: 1 }]);
   * renderer.sync.filters.set(button, []); // the Glow component left: the view draws plain
   * ```
   */
  filters: FiltersApi;

  /**
   * The picture of a scene being left: the veil and the loader `scenes` shows during a live switch, and the transition
   * picture it plays over the next scene.
   *
   * @example
   * ```ts
   * // `scenes`, at the start of a switch from the ward, and at the swap to the board.
   * const renderer = ctx.require(rendererPlugin);
   * renderer.sync.leave.show({ cover: { color: 0x000000, alpha: 0.45, inMs: 50, outMs: 150 }, loader: { afterMs: 400 } });
   * renderer.sync.leave.land(); // the veil fades out over the board in 150 ms
   * ```
   */
  leave: LeaveApi;

  /**
   * The render passes of the frame, the number `stats().renderPasses` reports: 1 for the frame,
   * plus, for every view in the tree with an enabled filter, 1 for its content and the passes of
   * its enabled slots. Read from the slots at call time, with no allocation. Inert: 0.
   *
   * @returns The render passes.
   * @example
   * ```ts
   * // `effects` checks its pass budget once per frame while a view carries a filter.
   * const renderer = ctx.require(rendererPlugin);
   * renderer.sync.filters.set(button, [{ filter: glow, passes: 1 }]);
   * renderer.sync.renderPasses(); // 3: the frame, the button's content pass, one glow apply
   * ```
   */
  renderPasses(): number;

  /**
   * Tells whether the endless cosmetic loops of an entity should write nothing now: its view lies under an opaque
   * overlay that hides it, or in the kept picture of an overlay that blurs what is under it or has `hold: true`, or
   * the player cannot see it at all — it or a view above it is at alpha 0, or it is a leaf wholly off the screen. A
   * loop that writes nothing keeps its phase from time and stands where it would have been when it writes again. The
   * seam of `anim`: finite tracks never ask. Inert, and for an entity without a view: false.
   *
   * @param entity - The entity a loop is about to write.
   * @param reveals - What the loop writes that could show the view again: `"alpha"` (its alpha), `"place"` (where it
   *   is or how large), `"both"`. Such a loop is not held for the view's own alpha 0 (`"alpha"`) or for being off the
   *   screen (`"place"`), since its next write may bring the view back.
   * @returns True when the write would change nothing the player can see.
   * @example
   * ```ts
   * // anim, before a forever blink writes the alpha of a pill's glint sprite that rests at alpha 0:
   * ctx.require(rendererPlugin).sync.loopsHeld(track.entity, "alpha"); // false: the blink's next write may show it
   * // the same sprite's forever tint loop, which reveals nothing:
   * ctx.require(rendererPlugin).sync.loopsHeld(track.entity); // true: nothing of it is drawn, the loop's clock runs on
   * // a forever twinkle of a ward glint under the landed shop, `Overlay({ dim: 0.56, hold: true })`:
   * ctx.require(rendererPlugin).sync.loopsHeld(track.entity); // true: the shop holds the loops under it
   * ```
   */
  loopsHeld(entity: Entity, reveals?: "alpha" | "place" | "both"): boolean;

  /**
   * The Pixi object of an entity, for debugging and for the plugins that draw their own thing: the view's own visual.
   * A `Shape` built while it draws nothing (a `ui` box without a fill) has no visual yet (spec 26 R1.3a): it answers
   * the plain `Container` that is the view's top and hosts its children, and from its first fill on the `Graphics`
   * (or shape view) inside that container. The top of a view is its wrapper when it has one, else the answer itself: the
   * wrapper is the answer's parent, a container labelled `parent#<entity>` for a parent, or a container that carries
   * the view's own label for a blank after its fill and for a view the kept cache wrapped (a fill builds no label).
   *
   * @param entity - The entity to ask about.
   * @returns The display object, or `undefined` when the entity has no view: no visual component, a renderer that is
   *   inert (no Pixi), or a view not built yet or already gone. A blank `Shape` draws nothing and still answers its
   *   container.
   * @example
   * ```ts
   * // An e2e test reads the label the renderer wrote, to find the view in the Pixi tree.
   * const object = app.renderer.sync.displayOf(entity);
   * (object as { label: string }).label; // "Sprite#1048576 board.items:i5"
   * // A layout box a game spawned without a fill, `Shape({ w: 1080, h: 400, fillAlpha: 0 })`, with two rows under it:
   * const box = app.renderer.sync.displayOf(1_048_590) as { label: string; renderable: boolean; children: unknown[] };
   * [box.label, box.renderable, box.children.length]; // ["Shape#1048590", true, 2]: its one container hosts the rows
   * ```
   */
  displayOf(entity: Entity): unknown | undefined;

  /**
   * Tells whether the pipeline warm-up still has work (F258): probes queued and not drawn yet, or a hand-over token of
   * `filters.expect` open, on a renderer that can warm. False with `warm: 0`, on a headless or lost device, and after a
   * probe threw. Two field reads; allocates nothing.
   *
   * @returns True while the warm-up runs.
   * @example
   * ```ts
   * // `assets`, before it posts `ready` on the splash of a first launch.
   * ctx.require(rendererPlugin).sync.warming(); // true: 46 of 158 probes drawn
   * ctx.require(rendererPlugin).sync.warming(); // false: the last probe was drawn, effects handed its filters over
   * ```
   */
  warming(): boolean;
};

/**
 * sync methods driven by the plugin root and by a device restore. Not public.
 */
export type SyncInternal = {
  /**
   * Creates the root container, registers the world hooks and the `renderer.sync` system, and
   * builds the views of the entities that already exist.
   */
  start(): void;

  /** The canvas passes of a frame estimated from the filter slots, read by `stats()` where nothing counts them. */
  canvasPasses(): number;

  /**
   * Drops every view, rebuilds the root, the layers and every view. Used after a restore, where
   * the old application and all its objects are gone.
   */
  rebuildAll(): void;

  /**
   * One pass over the change sets: removed, layers, the held views of a scene build that was committed, added, changed,
   * the views that lost their `Parent`, the orphans whose parent has a view now, the adapters' values, the invalidated
   * keys and the nine-slice switch; then, while a scene is built aside, the views of its aside queue under the build
   * budget (spec 31).
   */
  pass(): void;

  /**
   * Lets go of the whole tree while it is still alive: the objects the game owns are detached,
   * the pooled ones are destroyed. Called just before a lost application is destroyed.
   */
  forget(): void;

  /**
   * The root container, so the plugin root can re-apply the viewport transform after a resize.
   *
   * @returns The root, or `undefined` while inert.
   */
  root(): PixiContainer | undefined;

  /**
   * How many display objects `sync` holds, for the counters of `monitor`.
   *
   * @returns The views of entities and the objects waiting in the pools.
   */
  counts(): SyncCounts;

  /**
   * The container of one layer of the scene, so `monitor` can leave a layer out of a picture.
   *
   * @param name - Layer name.
   * @returns The container, or `undefined` for a name the scene does not declare and while inert.
   */
  layerContainer(name: string): PixiContainer | undefined;

  /**
   * The layer an entity is drawn in: the `Layer` of the root of its `Parent` chain, since a child
   * draws with its parent. An entity without a parent names its own.
   *
   * @param entity - The entity.
   * @returns The layer name, or `undefined` when the root of the chain has no `Layer`.
   */
  layerOf(entity: Entity): string | undefined;

  /** The overlays of this frame: modes, ranges, reasons, dims, HUD parts, and the pictures to take (spec 22). */
  stepOverlays(): void;

  /**
   * The picture of a scene being left, for this frame (spec 33, slice A2): the veil's level from the clock, the loader
   * once due, both placed over the canvas as it stands; a frame is asked for while either moves. Run by the draw
   * callback before the decision. One field read and no allocation while no look runs.
   */
  stepLeave(): void;

  /**
   * The picture of a transition, right after the stage render (spec 36): when one is asked for and the frame was drawn,
   * the canvas texture is copied into it, one copy and one submit, no render pass. One field read while none is asked.
   *
   * @param drawn - Whether Pixi drew the frame (never the heat map).
   */
  leaveAfter(drawn: boolean): void;

  /**
   * Hands Pixi again the filters of every view whose filters were switched on or off since they were written: Pixi
   * holds only the enabled ones (E3). Run by the draw callback before anything reads the tree, so a switch is drawn in
   * the frame it was made. Allocates nothing when no filter was switched.
   */
  stepFilters(): void;

  /**
   * The `Graphics` paths the engine drew since the last call (shapes, clip masks, nine-slice outlines), and zeroes the
   * count: the monitor's `stats().redraws` (spec 26 R2.3).
   *
   * @returns The paths drawn.
   */
  takeRedraws(): number;

  /**
   * Hands the `overlay` event lines the step queued (agent builds only) to the monitor, oldest first, and forgets them.
   *
   * @param monitor - The monitor's event writer.
   */
  drainOverlayEvents(monitor: OverlayEventSink): void;

  /**
   * Draws up to `renderer.warm` probes of the pipeline warm-up (F4), in a drawn frame, before the kept pictures and the
   * stage pass, which clears the canvas. None while world builds a scene or a warm window, nor in the scene's first
   * frame (F258). Asks for the next frame while probes wait, and sends `renderer:warm-progress` when the run's numbers
   * moved. Allocates nothing while the queue is empty or paused and the numbers stand.
   *
   * @returns True when it drew a probe in this frame: the frame is then no sample of the adaptive rate.
   */
  warmStep(): boolean;

  /**
   * The render phase's half of a scene build (spec 31): tells whether the pass made views of the build aside in this
   * frame, and clears the count, so a frame the pass did not run in reads false. A field read and no allocation.
   *
   * @returns True when this frame did building work: such a frame is no sample of the adaptive rate.
   */
  takeBuildWork(): boolean;

  /**
   * Uploads up to `renderer.uploads` queued texture sources (F60), in a drawn frame, right after the warm-up's probes
   * and before the stage pass. Asks for the next frame while sources wait. One compare and no allocation while the
   * queue is empty.
   *
   * @returns True when it uploaded a source in this frame: the frame is then no sample of the adaptive rate.
   */
  uploadStep(): boolean;

  /**
   * Frees the decoded images Pixi has on the GPU now (F189), after the stage pass of a drawn frame: each bitmap is
   * closed and its source gets the 1x1 stand-in. One compare and no allocation while nothing waits.
   */
  releaseStep(): void;

  /**
   * Opens the frame for `freeGoing`: from here a destroyed texture waits for the frame's end. At the start of the frame,
   * not at the sync pass: a bundle a scene left goes in phase `sync` before the pass, when the labels of the frame are
   * laid out already.
   */
  holdGoing(): void;

  /**
   * Frees the textures their owner destroyed and nobody draws any more (F-UNLOAD-DRAWN), at the very end of
   * every frame, drawn or not, also of one that threw. One compare and no allocation while nothing waits.
   *
   * @param time - The frame's `Time`.
   */
  freeGoing(time: Readonly<Time>): void;

  /**
   * The dev check of the drawn size, after the stage pass of a drawn frame: at most once a second, every view on the
   * stage whose texture came with a `drawn` size is compared with it, and a key drawn more than 5 % larger warns once
   * (`drawn.ts`). Called only in a dev build. One compare and no allocation between two walks; a walk allocates
   * nothing while no key warns.
   *
   * @param now - The engine's clock (`clock.now()`), ms.
   */
  checkDrawnSize(now: number): void;

  /**
   * How many textures hold the stand-in instead of their decoded image: after a lost device they can only come back
   * with a page reload (F189).
   *
   * @returns The count of freed textures still alive.
   */
  freedCount(): number;

  /**
   * Subscribes to the end of a warm-up run: the queue became empty (the monitor of an agent build writes the `warm`
   * event line). Emptied by `stopSync`.
   *
   * @param fn - Called with the probe draws made since the queue last started.
   */
  onWarm(fn: WarmListener): void;

  /**
   * Tells whether the renderer can warm now: `warm` above 0, a device that draws, a tree, no probe that threw. Read by
   * the monitor of an agent build for `renderer:late-pipeline`. A few field reads.
   *
   * @returns True when probes may be queued.
   */
  canWarm(): boolean;

  /**
   * Tells whether the warm-up waits for the first screen (F281): only the sprite and the text are warmed until a view, a
   * scene, or 120 frames. Read by `shots`, which compiles after it. False on a renderer that cannot warm, so with
   * `warm: 0`. A few field reads; allocates nothing.
   *
   * @returns True until the first screen stood.
   */
  holding(): boolean;

  /**
   * Ends the wait for the first screen (F281): the graph rests at a node with no scene, so no screen comes by itself and
   * a `ready` may be what it rests on. Nothing once the first screen stood.
   */
  endHold(): void;

  /**
   * Whether the overdraw heat map draws: the frame then asks to be drawn, and the stage pass goes through
   * `drawOverdraw`.
   *
   * @returns True while `debug.overdraw` is on.
   */
  overdrawing(): boolean;

  /**
   * Draws the stage pass as the overdraw heat map and puts every node back after it (`overdraw.ts`).
   *
   * @param render - The stage pass, `host.render`.
   * @returns What `render` answered.
   */
  drawOverdraw(render: () => boolean): boolean;

  /**
   * Subscribes to a move of the overdraw switch (the monitor of an agent build writes the `debug` event line).
   * Emptied by `stopSync`.
   *
   * @param fn - Called with the switch, when it moved.
   */
  onOverdraw(fn: (on: boolean) => void): void;

  /**
   * Gives the view of an entity its wrapper before the kept cache takes its first picture (spec 23 D4), so the
   * picture's root is a plain container; marks nothing, since the wrapper draws the same pixels. The wrapper stays
   * until the view leaves.
   *
   * @param entity - The entity.
   * @returns The wrapper, or `undefined` when the entity has no view or Pixi is not loaded.
   */
  wrapForPicture(entity: Entity): PixiContainer | undefined;
};

/**
 * A listener of the end of a warm-up run: the probe draws made since its queue last started.
 */
export type WarmListener = (draws: number) => void;

/**
 * The rectangle `effects` set for an entity's filters, in the entity's own units, and the one Pixi `Rectangle` it is
 * written into, made at its first write and kept for the entity's life. Not public.
 */
export type AreaEntry = {
  x: number;
  y: number;
  width: number;
  height: number;
  rect: PixiRectangle | undefined;
};

/**
 * What one probe draw of the warm-up draws: a content subject of the renderer (the batch pipeline of sprites, with the
 * normal, the add and the screen blend, the graphics pipe's own, particles with either blend, distance-field text), a
 * filter handed to `filters.warm`, or its body on its quad.
 */
export type WarmSubject =
  | "sprite"
  | "sprite-add"
  | "sprite-screen"
  | "graphics"
  | "particles-normal"
  | "particles-add"
  | "text"
  | PixiFilter
  | WarmQuad;

/**
 * A filter's body on its quad, as a probe of the warm-up draws it: on WebGPU, after the filter, in the first of the
 * device's variants and into a target with no stencil, so a kept view's first frame on its shader compiles nothing: on
 * the canvas, under a filter of an ancestor, or inside an outer picture.
 */
export type WarmQuad = { readonly filter: PixiFilter; readonly quad: FilterSlotQuad };

/**
 * Where a probe draws: straight onto the canvas, or into a texture under a filter of the module's own, each with or
 * without a stencil clip. A WebGPU pipeline is keyed by all four. `"plain"` is a texture no clip ever drew into: the
 * texture of the texture variants keeps the stencil of its first clip, and a quad needs a target without one.
 */
export type WarmVariant = "canvas" | "canvas+clip" | "texture" | "texture+clip" | "plain";

/**
 * One probe draw: one subject in one variant.
 */
export type WarmDraw = { readonly subject: WarmSubject; readonly variant: WarmVariant };

/**
 * The probe tree, made at the first warm frame and destroyed by `stopSync` and a rebuild: the root that is rendered,
 * the clip (a container masked by a 4 × 4 graphics beside it, as `sync` hangs clips), the texture holder (filtered by
 * the module's own alpha filter), the holder a filter subject hangs on, and the content subjects. None of it is ever in
 * the stage.
 */
export type WarmObjects = {
  root: PixiContainer;
  /** Holds `clip` and `mask`. */
  clipFrame: PixiContainer;
  /** Masked by `mask`; the subject hangs in it for a clip variant. */
  clip: PixiContainer;
  mask: PixiGraphics;
  /**
   * The texture a texture variant is rendered into: the module's own, so the subject is drawn into a texture with no
   * filter around it, and a texture variant never touches the canvas.
   */
  target: PixiRenderTexture;
  /** The texture of a `"plain"` draw: no stencil, since no clip ever draws into it. */
  plain: PixiRenderTexture;
  /** A filter subject's container: its `filters` is the draw's filter, during the draw only. */
  holder: PixiContainer;
  /** The one-entry list `holder.filters` is set from. */
  list: PixiFilter[];
  sprite: PixiSprite;
  /** The 4 × 4 white sprite of `sprite`, blending `"add"`: the batch pipeline of an added glow. */
  spriteAdd: PixiSprite;
  /** The 4 × 4 white sprite of `sprite`, blending `"screen"`: the batch pipeline of a screened glow. */
  spriteScreen: PixiSprite;
  graphics: PixiGraphics;
  particlesNormal: PixiContainer;
  particlesAdd: PixiContainer;
  /** A `BitmapText` of "0" in `WarmState.textFont`; made at its first draw. */
  text: PixiContainer | undefined;
  /** The mesh a quad subject draws on; made at its first draw. */
  quad: WarmMesh | undefined;
};

/**
 * What a quad subject draws on. The module's own geometry, with the attributes of `kept`'s: a pipeline is keyed by the
 * layout, so it hits the same pipeline, and a probe over `kept`'s geometry would throw after a lost device.
 */
export type WarmMesh = {
  mesh: PixiMesh;
  geometry: PixiMeshGeometry;
  /** The global filter uniforms of the probes: nothing reads what they draw. */
  gfu: PixiUniformGroup;
  /** The shader of the draw being made; destroyed with its draw. */
  shader: PixiShader | undefined;
};

/**
 * The pipeline warm-up (F4): the queue of probe draws, the filters handed over and the promises waiting on them, the
 * text probe's font, the probe tree, and the listeners of the end of a run. Not public.
 */
export type WarmState = {
  /** The draws not yet drawn, from `head` on; emptied when the head reaches the end. */
  queue: WarmDraw[];
  head: number;
  /** Every filter handed over on any device: queued again after a restore. */
  filters: Set<PixiFilter>;
  /** The quad a filter was handed over with: queued with it, on WebGPU. */
  quads: Map<PixiFilter, FilterSlotQuad>;
  /** The filters whose draws are not all made yet: the draws left, and the promises to answer. */
  waiting: Map<PixiFilter, { left: number; resolve: Array<(warmed: boolean) => void> }>;
  /** The text probe is queued for this device. */
  textQueued: boolean;
  /** The font key of the text probe: the first font installed. */
  textFont: string | undefined;
  objects: WarmObjects | undefined;
  /** The draws made since the queue last started, for the `warm` event line. */
  draws: number;
  /**
   * A probe's render threw on this application: Pixi's filter stack may be unbalanced, so no probe is drawn again until
   * a new application starts the warm-up.
   */
  failed: boolean;
  /** The warnings logged once: `"probes"` (a tree Pixi could not build) and `"canvas-off"`. */
  reported: Set<unknown>;
  listeners: WarmListener[];
  /** Probe draws made in this device run (F258): one per entry taken off the queue; `total` when a run fails. */
  done: number;
  /** Probe draws queued in this device run: it grows with the queue and never shrinks within a run. */
  total: number;
  /** `done` of the last `renderer:warm-progress` sent; -1 before the first. */
  sentDone: number;
  /** `total` of the last `renderer:warm-progress` sent; -1 before the first. */
  sentTotal: number;
  /** Hand-over tokens of `filters.expect` still open: `warming()` stays true while one is. */
  expected: number;
  /** Moves at every stop: a token opened before it releases nothing after it. */
  generation: number;
  /** A scene build ran at the last warm-up step: the first frame after it draws no probe. */
  building: boolean;
  /**
   * The first screen stood (F281): a view, or the end of a scene build, or the cap of the wait. Until then only the
   * sprite and the text are warmed. It never closes within a start: a restore finds it open.
   */
  open: boolean;
  /** The drawn frames the queue waited for the first screen, counted to the cap. */
  heldFrames: number;
  /** The keys `label|filter` warned as `renderer:late-pipeline`, each once. */
  late: Set<string>;
};

/**
 * One call of `textures.upload` that waits: how many of its sources are still queued, and its answer. Not public.
 */
export type UploadWaiter = { left: number; resolve: (ok: boolean) => void };

/**
 * The texture upload queue (F60): the sources not yet uploaded from `head` on, emptied when the head reaches the end
 * (the warm-up's pattern); for each queued source the calls that wait for it; the sources uploaded on this device. A
 * step with an empty queue reads two numbers. Not public.
 */
export type UploadState = {
  /** The sources to upload, from `head` on; each queued once. */
  queue: PixiTextureSource[];
  head: number;
  /**
   * The calls each queued source is waited for by, in call order: a source in it is in the queue, and every call that
   * waits is in it under one of its sources. Answered `false` when the renderer stops or the device is lost.
   */
  waiting: Map<PixiTextureSource, UploadWaiter[]>;
  /**
   * The sources that went through `initSource` on this device, or threw there: a call naming only these answers at
   * once. A source leaves it at its `unload`.
   */
  done: WeakSet<PixiTextureSource>;
  /** The one listener on `unload` of every source in `done`. */
  forget(source: PixiTextureSource): void;
};

/**
 * The decoded images of `textures.create` (F189): a source made from an `ImageBitmap` waits in `pending` until Pixi
 * has it on the GPU of the drawing renderer; then its bitmap is closed and a 1x1 stand-in takes its place, so no
 * upload ever reads a closed bitmap (WebGPU throws on one). A freed source cannot be uploaded again: after a lost
 * device the page reloads. The level bytes of a `textures.createCompressed` source wait in `pending` the same way and
 * are replaced by zero-length arrays after the upload. Not public.
 */
export type ReleaseState = {
  /** The sources whose bitmap or level bytes are still held, in the order they were made. */
  pending: PixiTextureSource[];
  /** The sources that hold the stand-in or empty levels, until they are destroyed. */
  freed: Set<PixiTextureSource>;
  /** The transparent 1x1 image every freed source holds; made at the first release. */
  standIn: OffscreenCanvas | undefined;
};

/**
 * What a nine-slice view's object offers `sync`, whichever class draws it: Pixi's `NineSliceSprite`, or the engine's
 * rim-only mesh of a `hollow` one (`hollow.ts`). The six numbers rebuild the panel when written, the tint and the
 * texture are written as on a sprite. Not public.
 */
export type SliceLike = PixiContainer & {
  leftWidth: number;
  topHeight: number;
  rightWidth: number;
  bottomHeight: number;
  width: number;
  height: number;
  tint: number;
  texture: PixiTexture;
};

/**
 * The engine's rim-only nine-slice (F59): a Pixi `Mesh` of 16 vertices and 48 indices, the eight border cells of the
 * slicing and never the centre, driven through the same numbers as a `NineSliceSprite`. `hollow` tells it apart. Not
 * public.
 */
export type HollowSlice = SliceLike & { readonly hollow: true };

/**
 * The class of the rim-only nine-slice, made once over the Pixi module the renderer loaded (Pixi arrives lazily, so
 * the class cannot be declared at import). Built with the texture it draws first. Not public.
 */
export type HollowClass = new (texture: PixiTexture) => HollowSlice;

/**
 * Where the overlay step's event lines go: the monitor's `event`. Private to the renderer.
 */
export type OverlayEventSink = {
  event(name: PerfEventName, detail: Readonly<OverlayEventDetail>): void;
};

/**
 * Where an overlay is in its life: coming in, landed (its enter motion is over), or leaving.
 *
 * @example
 * ```ts
 * const phase: OverlayPhase = "shown";
 * ```
 */
export type OverlayPhase = "entering" | "shown" | "exiting";

/**
 * What an overlay does to what is drawn before it this frame: `"cover"` draws none of it (an opaque overlay, landed
 * at alpha 1), `"freeze"` draws it as one kept picture, `"live"` draws it as it is (an opaque overlay leaving, an
 * overlay inside another one's picture, a range drawn live).
 *
 * @example
 * ```ts
 * const mode: OverlayMode = "freeze";
 * ```
 */
export type OverlayMode = "cover" | "freeze" | "live";

/**
 * One overlay as `debug.overlays()` reports it: the marked entity and its view's label, its phase, its mode, its level
 * (0 to 1), how many entries the range it owns has (0 for an overlay that owns none), and whether a picture holds them.
 * While the return of the HUD parts it hid runs (`Overlay.hudReturn`, from its first exit frame), `hudReturn` carries
 * its delay, its fade (0 under reduced motion) and the game time counted since the leave started; absent otherwise.
 *
 * @example
 * ```ts
 * const report: OverlayReport = {
 *   entity: 1_048_601, label: "Shape#1048601 shop.dim:shopDimLayer", phase: "shown", mode: "freeze", level: 1, range: 2, kept: true
 * };
 * // The splash leaving, 480 ms of game time after its leave started.
 * const leaving: OverlayReport = {
 *   entity: 1_048_590, label: "Shape#1048590 splash", phase: "exiting", mode: "live", level: 0.5, range: 0, kept: false,
 *   hudReturn: { delayMs: 1100, fadeMs: 700, elapsed: 480 }
 * };
 * ```
 */
export type OverlayReport = {
  entity: Entity;
  label: string;
  phase: OverlayPhase;
  mode: OverlayMode;
  level: number;
  range: number;
  kept: boolean;
  /** The return of the HUD parts this overlay hid, while it runs. */
  hudReturn?: { delayMs: number; fadeMs: number; elapsed: number };
};

/**
 * An overlay's `hudReturn` as the step reads it: the record's own copy, made again only when a write gives the marker a
 * new value, its times 0 or more, each key of `parts` with both times resolved. Private to the renderer.
 */
export type ClampedHudReturn = {
  readonly delayMs: number;
  readonly fadeMs: number;
  /** The curve of the fade and the walk (F245); linear when `undefined`. */
  readonly curve: ClampedCurve;
  /** The walk of the parts (F245); `undefined` without keys or with keys that cannot be read. */
  readonly keys: ClampedKeys | undefined;
  /** The keys with their own times; `undefined` without `parts`. */
  readonly parts: ReadonlyMap<string, ClampedReturnPart> | undefined;
  /** A curve of the value (its own, a part's or a key's) could not be read and is linear. */
  readonly badEase: boolean;
  /** Keys of the value (its own or a part's) could not be read: that walk is left out. */
  readonly badKeys: boolean;
  /** The key of `parts` the first unreadable curve is in; `undefined` for the overlay's own, or with none. */
  readonly badEasePart: string | undefined;
  /** The key of `parts` the first unreadable keys are in; `undefined` for the overlay's own, or with none. */
  readonly badKeysPart: string | undefined;
};

/**
 * The times, the curve and the keys of one key of a clamped `hudReturn`, each filled in from the overlay's when not
 * given.
 */
export type ClampedReturnPart = {
  readonly delayMs: number;
  readonly fadeMs: number;
  readonly curve: ClampedCurve;
  readonly keys: ClampedKeys | undefined;
};

/**
 * A curve of a clamped `hudReturn` (F245): a named curve of `world`, eased in a cell, or a cubic-bezier solved once by
 * `world`'s `cubicBezier` and read into `table` (its progress at even steps of time, a frame reads two cells), its four
 * numbers kept; `undefined` is linear. Private to the renderer.
 */
export type ClampedCurve =
  | { readonly name: Exclude<Ease, (t: number) => number> }
  | {
      readonly table: Float64Array;
      readonly points: readonly [number, number, number, number];
    }
  | undefined;

/**
 * The keys of a return's walk (F245), flattened once when the value changes: `count` keys of `KEY_STRIDE` numbers each
 * in `data` (`at`, `dx`, `dy`, `rotation`, `scale`, `scaleX`, `scaleY`; NaN for a field the key does not name), and the
 * curve of the segment that ends on each key (`undefined`: the return's curve). Read by index, never allocated in a
 * frame. Private to the renderer.
 */
export type ClampedKeys = {
  readonly count: number;
  readonly data: Float64Array;
  readonly curves: readonly ClampedCurve[];
};

/**
 * One return of the HUD parts in progress (F240): whose leave started it, the game time counted since, the clamped
 * value and the `hud` taken at the leave, so it knows which keys it holds after the record is gone, and the game time
 * it ends at. Pooled. Private to the renderer.
 */
export type HudReturnRun = {
  owner: Entity;
  label: string;
  /** Game time since the leave started, ms: the frame deltas the render phase received. */
  elapsed: number;
  value: ClampedHudReturn;
  /** The keys it holds: every key with `"none"`, the keys not listed with a list. */
  hud: "none" | readonly string[];
  /** Reduced motion was on at the leave: every fade is 0. */
  reduced: boolean;
  /** The last delay plus fade over the keys it holds, chosen at the start. */
  endsMs: number;
};

/**
 * The scratch of the walk that chooses a run's end over the keys of `parts`: the run's `hud` and motion, and the latest
 * end found so far. One object for the life of the state, passed to the walk's callback as its `this`. Private to the
 * renderer.
 */
export type EndsWalk = {
  hud: "none" | readonly string[];
  reduced: boolean;
  ends: number;
};

/**
 * One overlay the step knows: the marked element, the root it hangs from and where that root is drawn, the clamped
 * marker, its level, phase and mode, and its dim. Private to the renderer.
 */
export type OverlayRecord = {
  readonly entity: Entity;
  /** The label of the marked view's object, kept for the line of the frame it is gone in. */
  label: string;
  /** The end of its `Parent` chain: the root that hangs in a layer container. */
  top: Entity;
  /** That root's top object (`wrapper ?? object`). */
  object: PixiContainer;
  /** The layer container the root hangs in. */
  container: PixiContainer;
  layer: string;
  /** Index in the scene's layer list. */
  layerIndex: number;
  /** The marker, clamped (O1); the record's own object, written in place. */
  readonly value: OverlayValue;
  /** The engine's level of the overlay, 0 to 1. */
  level: number;
  phase: OverlayPhase;
  /** The phase it turned to this frame: `"shown"` at landing, `"exiting"` at the first exit frame. */
  turned: OverlayPhase | undefined;
  mode: OverlayMode;
  /** The engine's dim, made when `dim` is above 0. */
  dim: PixiSprite | undefined;
  /**
   * The render layer right under the dim that draws the HUD layer there while this overlay holds it: made once, with
   * the dim, for `hud: "under"`, and destroyed with the record, a restore or new layers.
   */
  under: PixiRenderLayer | undefined;
  /** The dim was sized for the canvas at least once. */
  sized: boolean;
  /** Seen by the step this frame; a record not seen is dropped. */
  seen: boolean;
  /** The event to log once the step has decided the modes: `"open"`, `"landed"` or `"leave"`. */
  news: OverlayEventDetail["what"] | undefined;
  /** The `hudReturn` the marker carried when the copy below was made, compared by reference every frame. */
  hudReturnRaw: OverlayValue["hudReturn"];
  /** Its clamped copy; `undefined` without one, or when it was malformed. */
  hudReturn: ClampedHudReturn | undefined;
};

/**
 * The one range an overlay keeps or covers: its owner, the reason written on its entries, the entries and the nodes
 * its picture hides, and the counters of the retake rules. Private to the renderer.
 */
export type ActiveRange = {
  owner: Entity;
  mode: "cover" | "freeze";
  /** The reason on the entries now: `"cover"`, `"freeze"`, or none while the range is drawn live. */
  reason: HiddenReason | undefined;
  /** Bottom first: lower layer containers, then roots and engine objects of the owner's layer. */
  readonly entries: PixiContainer[];
  /** What the range picture hides for its render: layers above, the owner and above. */
  readonly others: PixiContainer[];
  /** The entries, for the membership walk. */
  set: Set<PixiContainer>;
  /** The node the picture stands before: the owner's HUD render layer, its dim, or its root. */
  before: PixiContainer | undefined;
  /** A picture holds the range (freeze only). */
  kept: boolean;
  /** The last take was refused; tried again when the owner or the entries change. */
  refused: boolean;
  /**
   * An entry, or a view inside the range that covers the viewport frame, holds a blurring filter (O9.2): measured at
   * every take and retake, and in every frame the fallback draws the range live.
   */
  blurred: boolean;
  /** A loop write was held back since the last take. */
  touched: boolean;
  /** The held loops write once in the next frame, and the picture is taken again with them (landing, first exit frame). */
  catchUp: boolean;
  /** The others changed since the last hand-over: the next retake hands the lists over again. */
  othersStale: boolean;
  /** Frames in a row retaken for a mark (O8.4). */
  streak: number;
  /** Frames in a row with no mark in the range, while the fallback is live. */
  calm: number;
  /** Drawn live because it changed in every frame. */
  fallback: boolean;
};

/**
 * What changed for the range since the last frame, written in place by the overlay step for the freeze rules: one
 * object for the life of the state, so a frame makes none. Private to the renderer.
 */
export type RangeStep = {
  /** The owner is new, or changed between cover and freeze. */
  fresh: boolean;
  /** The entries differ from the last frame. */
  entriesChanged: boolean;
  /** The others differ from the last frame. */
  othersChanged: boolean;
  /** The whole-frame reasons of this decision. */
  wholes: ReadonlySet<DemandReason>;
};

/**
 * The overlay step's state, `ctx.state.sync.overlay`. Collections and arrays are reused: a frame allocates nothing.
 * Private to the renderer.
 */
export type OverlayState = {
  /** Entities with `Overlay`, from `onAdded` / `onRemoved`. */
  entities: Set<Entity>;
  /** Entities with `HudPart`, from `onAdded` / `onRemoved`. */
  parts: Set<Entity>;
  records: Map<Entity, OverlayRecord>;
  /** The records bottom first, reused. */
  order: OverlayRecord[];
  /** The range of the owner, or `undefined` with none. */
  active: ActiveRange | undefined;
  /** The range object, made once and reused. */
  range: ActiveRange | undefined;
  /** Top objects of the HUD parts that take no tap; a HUD layer held under a veil is skipped by the hit test through `held`. */
  offTops: Set<PixiContainer>;
  /** The HUD layer container attached to `heldBy`; `undefined` while it draws in its own place, above the overlays. */
  held: PixiContainer | undefined;
  /** The render layer of the overlay that holds the HUD under its dim (`hud: "under"`), or none. */
  heldBy: PixiRenderLayer | undefined;
  /** `"<code>:<entity>"` of the warnings logged once. */
  warned: Set<string>;
  /** The `overlay` event lines of an agent build, until the frame hands them to the monitor. */
  events: OverlayEventDetail[];
  /** Scratch: the entries and others wanted this frame, and the set of the entries. */
  wantEntries: PixiContainer[];
  wantOthers: PixiContainer[];
  wantSet: Set<PixiContainer>;
  /** Entities whose reason the step itself flipped this frame: their marks are no change of the range's pixels. */
  flipped: Set<Entity>;
  /** Scratch of the tap set. */
  nextOff: Set<PixiContainer>;
  /** Scratch: the tops of the parts faded this frame, written in place; the tap set is built from it on a change. */
  offList: PixiContainer[];
  /** Scratch of the freeze rules: what changed for the range this frame. */
  step: RangeStep;
  /** A view left its place in the held range since the last step (it moved, or its view went). */
  left: boolean;
  /** Scratch of the cover test of `blurred`: made on first use from the Pixi module the renderer loaded. */
  bounds: PixiBounds | undefined;
  /** The returns of the HUD parts in progress (F240), written in place and cut to their count; they outlive records. */
  returns: HudReturnRun[];
  /** The runs that ended, taken again by the next leave: a frame makes none after the first. */
  returnPool: HudReturnRun[];
  /**
   * The last walk of the poses (F245) ran with no return in progress: every part stands at rest and walks no more, so
   * the next frame with none walks no pose. True at start, false while a run is in progress.
   */
  posesAtRest: boolean;
  /** Scratch of the walk that chooses a run's end when it starts: written in place, cleared at stop. */
  endsWalk: EndsWalk;
};

/**
 * The display objects `sync` holds: views of entities and pooled objects.
 */
export type SyncCounts = { views: number; pooled: number };

/**
 * The building entities whose view waits to be made (spec 31): sorted out of `added` by the pass while a scene is
 * built aside, made in chunks after the live pass under `world.projection.left()`. The queue is dense, from `head` to
 * `count`, in the order the pass sorted them, and emptied when the head reaches the end. Private to `sync`.
 */
export type AsideQueue = {
  entities: Entity[];
  count: number;
  head: number;
  /** The entities of the queue that have no view yet: a parent that waits here is made before its child. */
  waiting: Set<Entity>;
  /** The views the pass made aside in the current frame, read and cleared by the render phase (`takeBuildWork`). */
  made: number;
};

/**
 * The held tops of a scene build and of warm windows, in the order they were made (spec 31, spec 33 slice B+D):
 * dense, from 0 to `count`. A slot whose view went, or that hangs under a building parent by now, is stale and dropped
 * at the next scan. Not `held`, the unseen cache of the loops. Private to `sync`.
 */
export type HeldViews = {
  entities: Entity[];
  count: number;
  /**
   * `world.projection.membershipVersion()` at the last scan of the list, or at the first top of an empty one. Every
   * end of a build moves it: the list is looked at again only after a move.
   */
  version: number;
  /** The dev check named a building view under the stage in this build: named once. */
  reported: boolean;
};

/** The scratch of one hit test (F118), taken from `SyncState.hitWalks` and given back when it ends. */
export type HitWalk = {
  /** Per depth, the child indices of an out-of-order container, sorted by `zIndex`; only ever grown. */
  orders: number[][];
  /**
   * Per depth, the alpha the objects at that depth draw with, their own included. Kept here, not passed: a double
   * handed to a call that is not inlined is boxed, once per view.
   */
  alphas: Float64Array;
  /** The root pose of the entity whose box is tested, written in place. */
  pose: AxisPose;
  /** The reference point brought into an entity's own space, written in place. */
  local: Point;
  /** The reference x. */
  x: number;
  /** The reference y. */
  y: number;
  /** The filter of `hitTest`; `undefined` while `hitAll` collects. */
  accept: ((entity: Entity) => boolean) | undefined;
  /** Where `hitAll` collects; `undefined` while `hitTest` looks for one. */
  out: Entity[] | undefined;
  /** The entity `hitTest` accepted. */
  found: Entity | undefined;
  /**
   * Written by the walk of a container just before it answers: true when it tested the container's own box among its
   * children (a blank host, spec 26 R1.3a), so the caller does not test it a second time.
   */
  ownTested: boolean;
};

/**
 * sync module state.
 */
export type SyncState = {
  /** The shape view class (hot path 5), made for the Pixi module it was first asked for. */
  shapeView: ShapeViewClass | undefined;
  /** The container the viewport transform is written on. Its children are the layers. */
  root: PixiContainer | undefined;
  /** The list last read from `world.projection.layers()`, compared by reference. */
  layerList: ReadonlyArray<LayerSpec> | undefined;
  layers: Map<string, LayerEntry>;
  views: Map<Entity, View>;
  /** The back reference from a display object to its entity. */
  entityOf: Map<object, Entity>;
  pools: Map<string, PixiContainer[]>;
  pooled: number;
  providers: TextureProvider[];
  /** The components a plugin above draws its own way, in registration order. */
  adapters: DisplayEntry[];
  /** The bitmap fonts installed in this application, by asset key. */
  fonts: Map<string, PixiBitmapFont>;
  /** The textures their owner destroyed, until nobody draws them (F-UNLOAD-DRAWN). */
  going: GoingTextures;
  /** The global Pixi cache the fonts were registered in, so `onStop` can take them out again. */
  fontCache: PixiModule["Cache"] | undefined;
  /** Texture key to the entities that use it, for `invalidate`. */
  byKey: Map<string, Set<Entity>>;
  /** The crops of `"cover"` sprites, by `key@widthxheight`. */
  frames: Map<string, CoverFrame>;
  /**
   * The textures `textures.slice` cut, whose source belongs to a page. Kept past `onStop`, so
   * `assets` releasing its slices later still frees only the wrappers.
   */
  slices: WeakSet<PixiTexture>;
  invalidated: Set<string>;
  /** Keys already reported missing, so one key warns once; `assets` latches a key whose bundle loads (`asks.ts`). */
  warned: Set<string>;
  /**
   * True while the renderer asks the providers for a copy nobody sees now: the large copy of a held view, or a key of
   * the dev check of the drawn size. `assets` reads it (`asks.ts`) and warns of no missing large copy then.
   */
  askQuiet: boolean;
  /**
   * The units per source pixel each texture may be drawn at: its `drawn` size over its longer side, from the options
   * of `create` and `slice` (dev builds of `assets` pass it). Weak: a destroyed texture's entry goes with it.
   */
  drawnLimits: WeakMap<PixiTexture, number>;
  /**
   * The small copy of each picture with two drawn sizes (spec 37): its small size in units of its longer side and the
   * key of its large copy, from `CreateTextureOptions.pair`. Weak: a destroyed texture's entry goes with it.
   */
  pairs: WeakMap<PixiTexture, Readonly<TexturePair>>;
  /** What the pick of two sizes and a sprite write fill in place (spec 37). */
  pick: PickScratch;
  /** Keys the dev check of the drawn size already warned of, so one key warns once. */
  drawnWarned: Set<string>;
  /** The engine's clock, ms, from which the next dev check of the drawn size walks: once a second. */
  drawnCheckAt: number;
  /** The `blend` values of a `Sprite` or a `NineSlice` already refused (`renderer:blend-unknown`), so each warns once. */
  blendWarned: Set<string>;
  added: Set<Entity>;
  removed: Set<Entity>;
  /** Entities whose `Parent` was removed: `world` marks no change then, only `onRemoved` fires. */
  reparented: Set<Entity>;
  /**
   * Views whose `Parent` has no view yet: detached, drawn nowhere, attached at the end of the pass that builds the
   * parent's view (spec 16 U2.4).
   */
  orphans: Set<Entity>;
  /** Entities the tree check of a dev or agent build already reported, so each is reported once (spec 16 U2.5). */
  mismatched: Set<Entity>;
  /**
   * The nine-slice and overdraw switches, from `config.debug` and `debug.nineSlice` / `debug.overdraw`; the pixel check
   * lives in `demand`, the kept switch in `kept`.
   */
  debug: { nineSlice: boolean; overdraw: boolean };
  /** The restore table of the overdraw stage pass, its matrix and the listeners of the switch. */
  overdraw: OverdrawState;
  /** The nine-slice switch moved: the next pass writes every nine-slice again. */
  outlinesStale: boolean;
  /** The filters `effects` set per entity, kept while the entity lives, view or not. */
  filters: Map<Entity, readonly FilterSlot[]>;
  /** The filter area `effects` set per entity, kept like its filters (B4). */
  areas: Map<Entity, AreaEntry>;
  /**
   * True while a filter or area entry may belong to an entity without a view: the pass then forgets the entries of the
   * despawned ones, and stays on while a live entity without a view holds one. False when every entry belongs to a
   * view, so a still frame walks no entry.
   */
  viewlessEntries: boolean;
  /** The pipeline warm-up (F4). */
  warm: WarmState;
  /** The texture upload queue (F60). */
  upload: UploadState;
  /** The decoded images waiting to be freed, and the stand-in the freed ones hold (F189). */
  release: ReleaseState;
  /** The class of the rim-only nine-slice (F59), made at the first hollow view over the loaded Pixi module. */
  hollowClass: HollowClass | undefined;
  /**
   * The kind of each Pixi filter a slot named, for the performance log of an agent build; a
   * blur's two passes are filters of their own and are in it too. Empty in a production build.
   */
  filterKinds: WeakMap<object, string>;
  /**
   * The entity each Pixi filter a slot hangs on (its stages and a blur's pass filters too), for the passes of the
   * performance log; the slot set last wins. Empty in a production build.
   */
  filterOwners: WeakMap<object, Entity>;
  /** Hidden masks of engine objects that are no view (an overlay's dim, a kept quad). */
  objectHidden: WeakMap<PixiContainer, number>;
  /** The view whose top (`wrapper ?? object`) a node is, for the hidden masks (O15; skeleton choice, confirmed in LEAD-FIXES-3). */
  viewOfTop: WeakMap<PixiContainer, View>;
  /** The overlays, their ranges, dims and HUD parts (spec 22). */
  overlay: OverlayState;
  /** Hit test walks no call holds now: one, unless an accept function asked again (F118). */
  hitWalks: HitWalk[];
  /** `Graphics` paths drawn since the monitor last took them: shapes, clip masks, outlines (spec 26 R2.3). */
  redraws: number;
  /**
   * Where the walk of `shown` stopped for the entities whose loops asked (spec 26 R1.7.3), at the `passesVersion` it
   * was taken: an answer stands while the version does, so an entity with several endless loops is walked once, and a
   * still board not at all (E4). One record per entity, made at its first ask, dropped with its view.
   */
  held: Map<Entity, HeldUnseen>;
  /**
   * Moves on with every change that may change the render passes of a frame or where a walk of `shown` stops: a filter
   * set, forgotten or switched, a node's `renderable` flipped (every hidden reason, the alpha's too), a view hung,
   * moved, wrapped or dropped (a pass that did work), a kept picture taken or let go, a HUD factor, a new viewport, a
   * write a plugin announced with `invalidate`.
   */
  passesVersion: number;
  /**
   * Moves at every change of where views hang or in which order (F126 stage 5, A4): a view hung, re-hung or gone, a
   * wrapper made, a depth written, a `Source` added or removed. The window of a frosted view finds its `Source` again
   * only when it moved.
   */
  structureVersion: number;
  /** The filtered views' passes of `renderPassesOf`, counted at `passesVersion` `at` under `root`. */
  passes: PassCount;
  /** The name of the scene's HUD layer (`above: "overlays"`), kept with the layers; `undefined` without one. */
  hudLayer: string | undefined;
  /** The building entities waiting for their view (spec 31). */
  aside: AsideQueue;
  /** The held tops of the scene build and of warm windows, attached in the pass after their commit or open (spec 31, 33). */
  heldViews: HeldViews;
  /** The picture of a scene being left: the running look and the engine's objects (spec 33, slice A2). */
  leave: LeaveState;
  /** The game time of this frame, ms: `Time.delta` of the render phase, written before the overlay step (F240). */
  frameDelta: number;
  /**
   * The unscaled game time of this frame, ms: `Time.delta / Time.scale`, one frame of the loop's rate at scale 0. The
   * wait of a loader layer counts it, as `scenes` counts the loader's fade (F301b).
   */
  frameMs: number;
  /** `Time.idle` of this frame: the loop is about to drop to its idle rate unless something wakes it. */
  frameIdle: boolean;
  cleanups: Array<() => void>;
};

/** Notes a texture that is drawn, and the asset key it is drawn under. */
export type DrawnNote = (texture: PixiTexture, key: string) => void;

/** What a plugin that builds its own objects answers: it notes every texture they draw now. */
export type TextureDrawer = (note: DrawnNote) => void;

/**
 * The textures whose owner destroyed them and that may still be drawn (F-UNLOAD-DRAWN): see `going.ts`.
 */
export type GoingTextures = {
  /** True from the start of a frame to the end of its render: a texture destroyed now waits. */
  open: boolean;
  /**
   * The waiting textures, in the order they were destroyed, and the game time their first frame ended at, ms; -1 before
   * it. A texture destroyed twice waits once.
   */
  waiting: Map<PixiTexture, number>;
  /** Who draws beside the views: `text` and `effects`. */
  drawers: Set<TextureDrawer>;
  /** The bundle of an asset key, for the dev warning; `assets` answers. */
  bundleOf: ((key: string) => string | undefined) | undefined;
  /** What is drawn, as the drawers answered last: each texture and each source, with an asset key. */
  drawn: Map<object, string>;
  /** `drawn` stands: nothing was drawn since. */
  asked: boolean;
  /** The bundles (a key without one) the dev warning named. */
  warned: Set<string>;
};

/**
 * The overdraw heat map's state: the restore table of one stage pass (a node, its alpha, its blend mode, its filters
 * or `undefined` for none), the root's own filters, the matrix made once, and who hears a move of the switch.
 */
export type OverdrawState = {
  nodes: PixiContainer[];
  alphas: number[];
  blends: Array<PixiContainer["blendMode"]>;
  filters: Array<readonly PixiFilter[] | undefined>;
  rootFilters: readonly PixiFilter[] | undefined;
  matrix: PixiFilter | undefined;
  listeners: Array<(on: boolean) => void>;
};

/**
 * What `sync` gets injected: the two modules below it, `demand`, which every write site marks before it writes, and
 * `kept`, which says where a view's filters hang and keeps its picture.
 */
export type SyncDeps = {
  host: HostApi & HostInternal;
  viewport: ViewportApi & ViewportInternal;
  demand: DemandModule;
  kept: KeptModule;
};

/** Where the walk of `shown` stopped for one entity, and the `passesVersion` it was taken at. */
export type HeldUnseen = { answer: Unseen; at: number };

/**
 * The filtered views' part of the render passes, counted once and read every frame while nothing it reads changed: the
 * version and the root it was counted at, and every filter of the filter table with its `enabled` then (a plugin may
 * switch a filter by its field alone). Not public.
 */
export type PassCount = {
  at: number;
  root: PixiContainer | undefined;
  filtered: number;
  /** Filters recorded: the first `count` of `filters` and `enabled`. */
  count: number;
  filters: Array<PixiFilter | undefined>;
  enabled: boolean[];
};

/**
 * Domain context of the sync module.
 */
export type SyncCtx = { ctx: RendererCtx; deps: SyncDeps };

export type { HiddenCtx, HiddenReason } from "./hidden";

/**
 * The writers of `sync` the kept cache draws through, injected by `createModules`, since a module never imports
 * another's run-time code: the one owner of `renderable` (`hidden.ts`) and the one writer of a view's filters.
 */
export type SyncWriters = {
  /** Changes one reason of a view and its `renderable` without a mark. */
  readonly swapHidden: (sctx: HiddenCtx, view: View, reason: HiddenReason, hidden: boolean) => void;
  /** Tells whether one reason hides a view. */
  readonly hiddenBy: (view: View, reason: HiddenReason) => boolean;
  /** Tells whether a node is hidden by these reasons alone. */
  readonly hiddenOnlyAmong: (
    sctx: HiddenCtx,
    node: PixiContainer,
    reasons: readonly HiddenReason[]
  ) => boolean;
  /** Draws a picture of nodes hidden only by one reason, every node back from its mask after. */
  readonly liftFor: <Result>(
    sctx: HiddenCtx,
    lift: readonly PixiContainer[],
    hide: readonly PixiContainer[],
    reason: HiddenReason,
    draw: () => Result
  ) => Result;
  /** Hangs the filters on a view's top, or on a target. */
  readonly applyFilters: (
    view: View,
    slots: readonly FilterSlot[],
    before: () => void,
    target?: PixiContainer
  ) => void;
  /** Takes every filter off a display object. */
  readonly clearFilters: (target: PixiContainer) => void;
  /** The render passes of the frame as the tree stands now, read from the filter slots (the estimate). */
  readonly renderPassesOf: (state: SyncState, kept: KeptState) => number;
};
