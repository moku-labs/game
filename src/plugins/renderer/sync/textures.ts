/**
 * @file renderer/sync — the texture chain: the providers `assets` registers, the magenta
 * placeholder for a key nobody answers, the crops of `"cover"` sprites, and the calls that make,
 * slice and free a Pixi texture.
 */
import type { Entity } from "../../world/types";
import { destroyWhole } from "../sources";
import type { PixiModule, PixiRectangle, PixiTexture } from "../types";
import { fontCacheKey } from "./fonts";
import { dropImage, holdImage, holdLevels } from "./release";
import type {
  CompressedFile,
  CreateTextureOptions,
  HitBox,
  NineBorders,
  SliceFrame,
  SyncCtx,
  SyncState
} from "./types";

/** How big the placeholder is drawn, in reference units. */
export const PLACEHOLDER_SIZE = 64;

/** The colour a missing texture is drawn in. */
export const PLACEHOLDER_TINT = 0xff_00_ff;

/**
 * Creates an empty set. It lives in its own non-exported function because lint rule L5 refuses a
 * collection built inside an exported declaration.
 *
 * @returns An empty set.
 */
function emptySet<Value>(): Set<Value> {
  return new Set();
}

/**
 * Asks the providers from the newest to the oldest. The first answer wins, so a bundle loaded
 * later shadows an older one.
 *
 * @param sctx - Domain context of the sync module.
 * @param key - The asset key.
 * @returns The texture, or `undefined` when nothing answered.
 */
export function resolveTexture(sctx: SyncCtx, key: string): PixiTexture | undefined {
  const providers = sctx.ctx.state.sync.providers;

  for (let index = providers.length - 1; index >= 0; index -= 1) {
    const texture = providers[index]?.(key);

    if (texture !== undefined) return texture;
  }

  return undefined;
}

/**
 * The 1x1 white texture the placeholder is drawn with.
 *
 * @param sctx - Domain context of the sync module.
 * @returns The texture, or `undefined` while inert.
 */
export function placeholderTexture(sctx: SyncCtx): PixiTexture | undefined {
  return sctx.deps.host.pixi()?.Texture.WHITE;
}

/**
 * Reports a key no provider answers. One key warns once, however many views use it.
 *
 * @param sctx - Domain context of the sync module.
 * @param key - The asset key.
 */
export function warnMissing(sctx: SyncCtx, key: string): void {
  const warned = sctx.ctx.state.sync.warned;

  if (key === "" || warned.has(key)) return;

  warned.add(key);
  sctx.ctx.log.warn("renderer: no texture for asset key", { key });
}

/**
 * Remembers that an entity draws a key, so `invalidate` finds it again.
 *
 * @param state - The sync branch of the plugin state.
 * @param entity - The entity.
 * @param key - The asset key.
 */
export function trackKey(state: SyncState, entity: Entity, key: string): void {
  const users = state.byKey.get(key) ?? emptySet<Entity>();

  users.add(entity);
  state.byKey.set(key, users);
}

/**
 * Forgets that an entity draws a key.
 *
 * @param state - The sync branch of the plugin state.
 * @param entity - The entity.
 * @param key - The asset key.
 */
export function untrackKey(state: SyncState, entity: Entity, key: string): void {
  const users = state.byKey.get(key);

  if (users === undefined) return;

  users.delete(entity);
  if (users.size === 0) state.byKey.delete(key);
}

/**
 * The Pixi module of a renderer that draws. A texture made while it does not would be lost with
 * the device, so the member that asked throws.
 *
 * @param sctx - Domain context of the sync module.
 * @param member - The `textures` member that asked, for the message.
 * @returns The Pixi module.
 * @throws {Error} When the renderer does not draw.
 */
function drawingPixi(sctx: SyncCtx, member: "create" | "createCompressed" | "slice"): PixiModule {
  const pixi = sctx.deps.host.pixi();

  if (pixi === undefined || !sctx.deps.host.ready()) {
    throw new Error(
      `[game] renderer.sync.textures.${member} needs a ready renderer.\n` +
        "  Check app.renderer.host.ready() first."
    );
  }

  return pixi;
}

/**
 * The default borders of a texture, from the four numbers `nine` gives.
 *
 * @param nine - Left, top, right and bottom in pixels.
 * @returns The borders, as Pixi reads them.
 * @example
 * ```ts
 * defaultBordersOf([24, 20, 16, 12]); // { left: 24, top: 20, right: 16, bottom: 12 }
 * ```
 */
function defaultBordersOf(nine: NineBorders): {
  left: number;
  top: number;
  right: number;
  bottom: number;
} {
  return { left: nine[0], top: nine[1], right: nine[2], bottom: nine[3] };
}

/**
 * Notes the units per source pixel a texture may be drawn at, for the dev warning of the drawn size (`drawn.ts`):
 * its `drawn` size over the longer side of the size it answers. A `drawn` that is not a number above 0 notes nothing.
 *
 * @param state - The sync branch of the plugin state.
 * @param texture - The texture, at the size it answers.
 * @param drawn - The largest size it is drawn at, in units of its longer side.
 */
function noteDrawn(state: SyncState, texture: PixiTexture, drawn: number | undefined): void {
  if (drawn === undefined || drawn <= 0 || !Number.isFinite(drawn)) return;

  state.drawnLimits.set(texture, drawn / Math.max(texture.width, texture.height));
}

/**
 * Notes the pair of a small copy (spec 37): the small size and the key of the large copy, for the pick of a `Sprite`
 * view, and the small size as its drawn limit, which the dev check measures the small copy against. A texture made
 * without `pair` notes nothing.
 *
 * @param state - The sync branch of the plugin state.
 * @param texture - The texture of the small copy, at the size it answers.
 * @param options - The options it was made with.
 */
function notePair(
  state: SyncState,
  texture: PixiTexture,
  options: CreateTextureOptions | undefined
): void {
  const pair = options?.pair;

  if (pair === undefined) return;

  state.pairs.set(texture, pair);
  noteDrawn(state, texture, pair.small);
}

/**
 * Tells whether a loose image needs a wrapper that answers another size: the packer wrote it smaller than `size`, so
 * it is no larger than `size` on either axis and smaller on at least one.
 *
 * @param image - The size of the decoded image.
 * @param image.width - Its width in pixels.
 * @param image.height - Its height in pixels.
 * @param size - The size the texture answers, when given.
 * @returns True when the image is smaller on an axis and larger on none.
 * @example
 * ```ts
 * isPackedSmaller({ width: 600, height: 450 }, { width: 1600, height: 1200 }); // true
 * ```
 */
function isPackedSmaller(
  image: { width: number; height: number },
  size: { width: number; height: number } | undefined
): size is { width: number; height: number } {
  return (
    size !== undefined &&
    image.width <= size.width &&
    image.height <= size.height &&
    (image.width < size.width || image.height < size.height)
  );
}

/**
 * Makes a Pixi texture out of a decoded image, on behalf of `assets`, which decides when it leaves the GPU.
 * An ImageBitmap is held until its source is on the GPU, then closed and replaced by a 1x1 stand-in (sync/release.ts).
 * Its source counts as art in `stats().textureMbSplit` (F236). An image the packer wrote smaller than `size` gets a
 * wrapper whose `orig` is `size`, so it answers its source size; the borders of `nine` go on the same wrapper.
 *
 * @param sctx - Domain context of the sync module.
 * @param image - The decoded image.
 * @param options - Nine-slice borders in pixels, whether Pixi generates the mip chain, the size the texture answers,
 *   its drawn size and the pair of a small copy (spec 37).
 * @returns The new texture.
 * @throws {Error} When the renderer does not draw.
 */
export function createTexture(
  sctx: SyncCtx,
  image: ImageBitmap | HTMLImageElement,
  options?: CreateTextureOptions
): PixiTexture {
  const pixi = drawingPixi(sctx, "create");
  const state = sctx.ctx.state.sync;
  const base =
    options?.mips === true
      ? pixi.Texture.from({ resource: image, autoGenerateMipmaps: true })
      : pixi.Texture.from(image);
  const nine = options?.nine;
  const size = options?.size;

  // `ImageSource` writes true after its options, so only this reaches it. Its owner frees it with `destroyTexture`:
  // Pixi's collector would take a warmed picture off the GPU a minute later, with no event, under the budget (F129).
  base.source.autoGarbageCollect = false;
  // F236: `stats().textureMbSplit` counts it as the game's art.
  sctx.deps.host.mark(base.source, "art");

  // F189: the decoded bitmap is freed once the source is on the GPU.
  holdImage(state, base.source);

  const grows = isPackedSmaller(base, size);

  if (nine === undefined && !grows) {
    noteDrawn(state, base, options?.drawn);
    notePair(state, base, options);

    return base;
  }

  const wrapped = new pixi.Texture({
    source: base.source,
    ...(grows ? { orig: new pixi.Rectangle(0, 0, size.width, size.height) } : {}),
    ...(nine === undefined ? {} : { defaultBorders: defaultBordersOf(nine) })
  });

  // Only the source of the wrapper is kept, so the wrapper itself goes; the source stays.
  base.destroy(false);
  noteDrawn(state, wrapped, options?.drawn);
  notePair(state, wrapped, options);

  return wrapped;
}

/**
 * Makes a Pixi texture out of ASTC 4x4 levels, on behalf of `assets`, which decides when it leaves the GPU. Pixi's own
 * `CompressedSource` takes the levels as they are (format `astc-4x4-unorm`, level count from `levels`, premultiplied
 * alpha, the padded size): no uploader is replaced and no Pixi table is written. The texture draws the content frame
 * inside the padded level, answers `size` when the packer wrote the picture smaller (as `createTexture` does), and
 * carries the borders of `nine` on the same texture. Its source counts as art; its level bytes are freed once it is on
 * the GPU (sync/release.ts).
 *
 * @param sctx - Domain context of the sync module.
 * @param file - The padded size, the levels (largest first) and the content frame.
 * @param options - Nine-slice borders in pixels, the size the texture answers, its drawn size and the pair of a small
 *   copy (spec 37).
 * @returns The new texture.
 * @throws {Error} When the renderer does not draw.
 */
export function createCompressed(
  sctx: SyncCtx,
  file: CompressedFile,
  options?: CreateTextureOptions
): PixiTexture {
  const pixi = drawingPixi(sctx, "createCompressed");
  const state = sctx.ctx.state.sync;
  const nine = options?.nine;
  const size = options?.size;
  // The array is the source's own: the release replaces it, never the caller's.
  const source = new pixi.CompressedSource({
    format: "astc-4x4-unorm",
    width: file.width,
    height: file.height,
    resource: [...file.levels],
    alphaMode: "premultiplied-alpha"
  });

  // Pixi's collector would take a warmed picture off the GPU a minute later, with no event, under the budget (F129).
  source.autoGarbageCollect = false;
  sctx.deps.host.mark(source, "art");
  // The bytes are freed once the source is on the GPU.
  holdLevels(state, source);

  const grows = isPackedSmaller({ width: file.frameWidth, height: file.frameHeight }, size);
  const texture = new pixi.Texture({
    source,
    frame: new pixi.Rectangle(0, 0, file.frameWidth, file.frameHeight),
    ...(grows ? { orig: new pixi.Rectangle(0, 0, size.width, size.height) } : {}),
    ...(nine === undefined ? {} : { defaultBorders: defaultBordersOf(nine) })
  });

  noteDrawn(state, texture, options?.drawn);
  notePair(state, texture, options);

  return texture;
}

/** A frame with the four trim fields. */
type TrimmedFrame = SliceFrame & {
  offsetX: number;
  offsetY: number;
  origWidth: number;
  origHeight: number;
};

/**
 * Tells whether a frame carries the four trim fields. An incomplete set counts as none.
 *
 * @param frame - The frame.
 * @returns True when the offset and the original size are all numbers.
 * @example
 * ```ts
 * isTrimmed({ x: 0, y: 0, width: 8, height: 8, offsetX: 0, offsetY: 0, origWidth: 10 }); // false
 * ```
 */
function isTrimmed(frame: SliceFrame): frame is TrimmedFrame {
  return (
    typeof frame.offsetX === "number" &&
    typeof frame.offsetY === "number" &&
    typeof frame.origWidth === "number" &&
    typeof frame.origHeight === "number"
  );
}

/**
 * The source size of what a frame holds: `sourceWidth` and `sourceHeight` when both are numbers (it was packed
 * smaller), else the frame's own size.
 *
 * @param frame - The frame.
 * @returns The width and height in source pixels.
 * @example
 * ```ts
 * sourceSizeOf({ x: 0, y: 0, width: 384, height: 288, sourceWidth: 1024, sourceHeight: 768 }); // { width: 1024, height: 768 }
 * ```
 */
function sourceSizeOf(frame: SliceFrame): { width: number; height: number } {
  if (typeof frame.sourceWidth === "number" && typeof frame.sourceHeight === "number") {
    return { width: frame.sourceWidth, height: frame.sourceHeight };
  }

  return { width: frame.width, height: frame.height };
}

/**
 * Tells whether a frame says it was packed smaller: `sourceWidth` and `sourceHeight` are both numbers.
 *
 * @param frame - The frame.
 * @returns True with both.
 * @example
 * ```ts
 * isShrunk({ x: 0, y: 0, width: 384, height: 288, sourceWidth: 1024 }); // false
 * ```
 */
function isShrunk(frame: SliceFrame): boolean {
  return typeof frame.sourceWidth === "number" && typeof frame.sourceHeight === "number";
}

/**
 * Tells whether a frame lies inside a page of the given size, and a trimmed frame inside its
 * original too. A negative number, or one that is not a number, lies outside.
 *
 * @param frame - The frame in page pixels.
 * @param page - The size of the page.
 * @param page.width - Width of the page in pixels.
 * @param page.height - Height of the page in pixels.
 * @returns True when the whole frame is on the page and, when trimmed, in its original.
 * @example
 * ```ts
 * frameFits({ x: 256, y: 384, width: 256, height: 128 }, { width: 512, height: 512 }); // true
 * ```
 */
function frameFits(frame: SliceFrame, page: { width: number; height: number }): boolean {
  const onPage =
    frame.x >= 0 &&
    frame.y >= 0 &&
    frame.width >= 0 &&
    frame.height >= 0 &&
    frame.x + frame.width <= page.width &&
    frame.y + frame.height <= page.height;

  if (!onPage || !isTrimmed(frame)) return onPage;

  const held = sourceSizeOf(frame);

  return (
    frame.offsetX >= 0 &&
    frame.offsetY >= 0 &&
    frame.offsetX + held.width <= frame.origWidth &&
    frame.offsetY + held.height <= frame.origHeight
  );
}

/**
 * The `orig` and `trim` Pixi gives a slice, in source pixels: a trimmed frame gets the original's size and where its
 * pixels lie in it (their source size when it was packed smaller); an untrimmed frame packed smaller gets its source
 * size as `orig`. Any other frame gets neither.
 *
 * @param pixi - The Pixi module.
 * @param frame - The frame.
 * @returns The rectangles, or nothing for a frame that is its whole image at full size.
 */
function trimOf(
  pixi: PixiModule,
  frame: SliceFrame
): { orig?: PixiRectangle; trim?: PixiRectangle } {
  if (isTrimmed(frame)) {
    const held = sourceSizeOf(frame);

    return {
      orig: new pixi.Rectangle(0, 0, frame.origWidth, frame.origHeight),
      trim: new pixi.Rectangle(frame.offsetX, frame.offsetY, held.width, held.height)
    };
  }

  if (!isShrunk(frame)) return {};

  const source = sourceSizeOf(frame);

  return { orig: new pixi.Rectangle(0, 0, source.width, source.height) };
}

/**
 * Cuts a texture out of an atlas page, on behalf of `assets`. The slice shares the page's source,
 * its frame is offset by the page's own frame, and it is marked as a slice so `destroyTexture`
 * frees only the wrapper. A trimmed frame also gets `orig` and `trim`, so the slice answers the
 * size of its original (F198).
 *
 * @param sctx - Domain context of the sync module.
 * @param page - The page texture.
 * @param frame - The frame in page pixels, with the four trim fields when it was trimmed.
 * @param options - Nine-slice borders, in pixels, its drawn size and the pair of a small copy.
 * @returns The slice.
 * @throws {Error} When the renderer does not draw, and when the frame does not fit in the page or
 *   a trimmed frame not in its original.
 */
export function sliceTexture(
  sctx: SyncCtx,
  page: PixiTexture,
  frame: SliceFrame,
  options?: CreateTextureOptions
): PixiTexture {
  const pixi = drawingPixi(sctx, "slice");

  if (!frameFits(frame, page)) {
    throw new Error(
      `[game] renderer.sync.textures.slice: frame ${frame.x},${frame.y} ` +
        `${frame.width}x${frame.height} is outside page ${page.width}x${page.height}.\n` +
        '  Run "bun run assets:pack".'
    );
  }

  const nine = options?.nine;
  const slice = new pixi.Texture({
    source: page.source,
    frame: new pixi.Rectangle(
      page.frame.x + frame.x,
      page.frame.y + frame.y,
      frame.width,
      frame.height
    ),
    ...trimOf(pixi, frame),
    ...(nine === undefined ? {} : { defaultBorders: defaultBordersOf(nine) })
  });

  sctx.ctx.state.sync.slices.add(slice);
  noteDrawn(sctx.ctx.state.sync, slice, options?.drawn);
  notePair(sctx.ctx.state.sync, slice, options);

  return slice;
}

/**
 * The cache key of one crop: the key of the copy drawn and the box it covers, so the crops of the two copies of a
 * picture with two sizes never share an entry (spec 37).
 *
 * @param key - The asset key of the texture drawn: `<k>`, or `<k>#large` for a large copy.
 * @param width - Width of the box.
 * @param height - Height of the box.
 * @returns The key of the crop.
 * @example
 * ```ts
 * frameKeyOf("board.bg", 1080, 1920); // "board.bg@1080x1920"
 * ```
 */
function frameKeyOf(key: string, width: number, height: number): string {
  return `${key}@${width}x${height}`;
}

/**
 * The crop of an untrimmed base: the part of its frame inside `crop`. The crop is in source pixels; a base packed
 * smaller (its frame smaller than its `orig`) has it scaled to its frame, not rounded, and keeps the crop's size in
 * source pixels as `orig`. An unshrunk base gets the straight cut it always got.
 *
 * @param pixi - The Pixi module.
 * @param base - The untrimmed texture.
 * @param crop - The part of the base to show, in its source pixels.
 * @returns The crop, sharing the base's source.
 */
function plainCrop(pixi: PixiModule, base: PixiTexture, crop: HitBox): PixiTexture {
  // A texture's size is its `orig`'s.
  const scaleX = base.frame.width / base.width;
  const scaleY = base.frame.height / base.height;
  const frame = new pixi.Rectangle(
    base.frame.x + crop.x * scaleX,
    base.frame.y + crop.y * scaleY,
    crop.width * scaleX,
    crop.height * scaleY
  );

  if (scaleX === 1 && scaleY === 1) return new pixi.Texture({ source: base.source, frame });

  return new pixi.Texture({
    source: base.source,
    frame,
    orig: new pixi.Rectangle(0, 0, crop.width, crop.height)
  });
}

/**
 * The crop of a trimmed base (F198). The crop is in original pixels, the base's pixels lie at its
 * trim: the crop draws their common part `I`, not rounded, where it lies in the crop, and keeps the
 * crop's size. A crop that misses the trim draws nothing, over one pixel of the base's own frame,
 * so it never shows a neighbour on the page. A base packed smaller (its frame smaller than its trim) has the part's
 * place and size in its frame scaled, not rounded; `orig` and `trim` stay in source pixels.
 *
 * @param pixi - The Pixi module.
 * @param base - The trimmed texture.
 * @param trim - Where the base's pixels lie in its original.
 * @param crop - The part of the original to show.
 * @returns The crop, sharing the base's source.
 */
function trimmedCrop(pixi: PixiModule, base: PixiTexture, trim: HitBox, crop: HitBox): PixiTexture {
  const left = Math.max(crop.x, trim.x);
  const top = Math.max(crop.y, trim.y);
  const width = Math.min(crop.x + crop.width, trim.x + trim.width) - left;
  const height = Math.min(crop.y + crop.height, trim.y + trim.height) - top;
  const orig = new pixi.Rectangle(0, 0, crop.width, crop.height);
  const scaleX = base.frame.width / trim.width;
  const scaleY = base.frame.height / trim.height;

  if (width <= 0 || height <= 0) {
    return new pixi.Texture({
      source: base.source,
      frame: new pixi.Rectangle(base.frame.x, base.frame.y, 1, 1),
      orig,
      trim: new pixi.Rectangle(0, 0, 0, 0)
    });
  }

  return new pixi.Texture({
    source: base.source,
    frame: new pixi.Rectangle(
      base.frame.x + (left - trim.x) * scaleX,
      base.frame.y + (top - trim.y) * scaleY,
      width * scaleX,
      height * scaleY
    ),
    orig,
    trim: new pixi.Rectangle(left - crop.x, top - crop.y, width, height)
  });
}

/**
 * The texture a `"cover"` sprite draws: the part of `base` inside `crop`, sharing its source. One
 * crop per asset key and box, shared by every entity that shows it; the entity is added to its
 * users. A key that answers a new base has been invalidated, so every view of it resolves again
 * in this pass and joins the new crop; the old crop goes at once.
 *
 * @param sctx - Domain context of the sync module.
 * @param entity - The entity that shows the crop.
 * @param key - The asset key the base was resolved for: the key of the copy drawn.
 * @param base - The texture the key resolves to.
 * @param box - The box the sprite covers, which names the crop.
 * @param box.width - Width of the box.
 * @param box.height - Height of the box.
 * @param crop - The part of the base to show, in texture pixels: those of the original for a
 *   trimmed base, whose `width` and `height` are the original's.
 * @returns The crop and its `frames` key, or the base and `""` while inert.
 */
export function coverTexture(
  sctx: SyncCtx,
  entity: Entity,
  key: string,
  base: PixiTexture,
  box: { width: number; height: number },
  crop: HitBox
): { texture: PixiTexture; frameKey: string } {
  const frames = sctx.ctx.state.sync.frames;
  const frameKey = frameKeyOf(key, box.width, box.height);
  const cached = frames.get(frameKey);

  // Cache hit: the crop for this key and box is built from this base, so share it.
  if (cached?.base === base) {
    cached.users.add(entity);

    return { texture: cached.texture, frameKey };
  }

  const pixi = sctx.deps.host.pixi();

  if (pixi === undefined) return { texture: base, frameKey: "" };

  // The crop shares the base's source: freeing it must never free the image.
  if (cached !== undefined) cached.texture.destroy(false);

  // Build the crop: a trimmed base needs its trim honoured, a plain one is a straight cut.
  const trim: HitBox | undefined = base.trim;
  const texture =
    trim === undefined ? plainCrop(pixi, base, crop) : trimmedCrop(pixi, base, trim, crop);
  const users = emptySet<Entity>();

  // Register the crop so every entity that shows this key and box shares it.
  users.add(entity);
  frames.set(frameKey, { base, texture, users });

  return { texture, frameKey };
}

/**
 * Lets an entity go of the crop it showed. The last user frees the crop, keeping the source it
 * shares with its base.
 *
 * @param state - The sync branch of the plugin state.
 * @param entity - The entity that no longer shows it.
 * @param frameKey - The `frames` key of the crop; `""` for none.
 */
export function releaseCover(state: SyncState, entity: Entity, frameKey: string): void {
  const frame = state.frames.get(frameKey);

  if (frame === undefined) return;

  frame.users.delete(entity);

  if (frame.users.size > 0) return;

  frame.texture.destroy(false);
  state.frames.delete(frameKey);
}

/**
 * Frees the crops cut from one texture, keeping the source they share with it.
 *
 * @param state - The sync branch of the plugin state.
 * @param base - The texture that goes.
 */
function releaseFrames(state: SyncState, base: PixiTexture): void {
  for (const [frameKey, frame] of state.frames) {
    if (frame.base !== base) continue;

    frame.texture.destroy(false);
    state.frames.delete(frameKey);
  }
}

/**
 * Frees every crop. Works on the state alone, because `onStop` has no context.
 *
 * @param state - The sync branch of the plugin state.
 */
export function clearFrames(state: SyncState): void {
  for (const frame of state.frames.values()) frame.texture.destroy(false);

  state.frames.clear();
}

/**
 * Forgets the bitmap font drawn from a page that goes, so a label built after it never takes glyphs of a freed page
 * from Pixi's cache. `text` installs the font again when its bundle is back. The font object itself frees nothing:
 * its glyphs share the source of the page.
 *
 * @param state - The sync branch of the plugin state.
 * @param page - The texture that goes.
 */
function forgetFontOf(state: SyncState, page: PixiTexture): void {
  for (const [key, font] of state.fonts) {
    if (font.pages[0]?.texture !== page) continue;

    state.fontCache?.remove(fontCacheKey(key));
    state.fonts.delete(key);
  }
}

/**
 * Frees a texture, its source and the crops cut from it. A slice keeps the source: it belongs to
 * the page, which frees it. A source that goes lets go of its `change` listeners first, the ones
 * of its style too, so no bind group Pixi still keeps is told. A texture destroyed twice is a
 * no-op. A bitmap not yet uploaded is closed at once, and a freed source leaves the freed list. A font drawn from the
 * texture is forgotten.
 *
 * @param state - The sync branch of the plugin state.
 * @param texture - The texture to free.
 */
function freeTexture(state: SyncState, texture: PixiTexture): void {
  releaseFrames(state, texture);

  if (texture.destroyed) return;

  if (state.slices.has(texture)) {
    texture.destroy(false);

    return;
  }

  forgetFontOf(state, texture);
  // A bitmap not freed yet goes now, not at the next collection.
  dropImage(state, texture.source);
  destroyWhole(texture);
}

/**
 * Destroys a texture its owner is done with (`freeTexture`). Between a sync pass and the end of the frame's render the
 * views still hold it and Pixi is about to draw it, so it waits for the end of that frame (F-UNLOAD-DRAWN); the next
 * sync pass writes the views again before anything draws. At any other moment, a page in the background included, it
 * goes at once.
 *
 * @param state - The sync branch of the plugin state.
 * @param texture - The texture to destroy.
 */
export function destroyTexture(state: SyncState, texture: PixiTexture): void {
  if (state.going.open) state.going.waiting.add(texture);
  else freeTexture(state, texture);
}

/**
 * Frees the textures destroyed since the sync pass of this frame, and lets the next ones go at once until the next
 * pass. Runs at the end of every frame, a frame that was not drawn or that threw too, and when the renderer stops.
 *
 * @param state - The sync branch of the plugin state.
 */
export function freeGoing(state: SyncState): void {
  const { going } = state;

  going.open = false;

  // per frame: nothing waits, nothing is made.
  if (going.waiting.size === 0) return;

  for (const texture of going.waiting) {
    // Out first: a texture that fails to go never holds the next frame's.
    going.waiting.delete(texture);
    freeTexture(state, texture);
  }
}
