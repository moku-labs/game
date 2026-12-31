/**
 * @file text plugin — the screen half: the fonts handed to the renderer, and the display adapter
 * that turns one `Text` into one Pixi container of `BitmapText` runs, their shadows and icon
 * sprites. Every run is built in its look and stands on the baseline of its line. A run in a
 * gradient look is built in its fill and handed its paint, which the renderer draws over it, and the shadow of a
 * look with a blur its soft one (F286). The outline of a run whose font's distance field holds it is one layer of
 * the run pushed out by `strokeWidth`; any other outline is a ring of copies (F-TEXT-OUTLINE). Pixi is never imported
 * here: the classes come from the module the renderer loaded.
 */

import { LARGE_KEY } from "../assets/manifest";
import { SDF_PAINT, type SdfPaint } from "../renderer/host/sdf-batcher";
import type { DisplayAdapter, DrawnNote } from "../renderer/sync/types";
import type { PixiContainer, PixiModule, PixiSprite, PixiTexture } from "../renderer/types";
import { asError } from "../time/error";
import type { Entity } from "../world/ecs/types";
import { ascentOf, fontOfRun, leadingOf, lineHeightOf, lookIn, metricsFontOf } from "./lines";
import { measureRun, parseAdvances } from "./measure";
import { fillPaintOf, outlinePaintOf, shadowPaintOf, warnBlurs, warnOutlines } from "./paint";
import { drawsWith, dropLayouts, markDirty, shownLayoutOf, styleOf, warnOnce } from "./resolve";
import type {
  DrawCursor,
  DrawnLabel,
  IconRun,
  Line,
  Point,
  Run,
  TextCtx,
  TextLayout,
  TextRun,
  TextShadow,
  TextStyle,
  TextValue
} from "./types";

/** How much of the size a synthetic bold stroke is. */
const SYNTHETIC_BOLD = 20;

/** How many offset copies of a run draw its synthetic bold, or an outline its font's field cannot hold. */
const OUTLINE_COPIES = 8;

/** How many copies draw an outline at least `WIDE_OUTLINE` wide, so the ring stays closed. */
const WIDE_OUTLINE_COPIES = 12;

/** From this width on an outline takes `WIDE_OUTLINE_COPIES` copies. */
const WIDE_OUTLINE = 6;

/** How far a synthetic italic run leans. */
const SYNTHETIC_ITALIC = -0.2;

/** What a tinted or painted copy is filled with, so its tint or its paint alone gives it its colour. */
const WHITE = 0xff_ff_ff;

/**
 * A ring of copies under a glyph run: its width, the colour each copy is tinted or filled, and the paint of a ring that
 * draws in the gradient of the run.
 */
type Ring = { width: number; color: number; paint: SdfPaint | undefined };

/**
 * What `eachRun` calls per run with its look; where the run starts is in `state.cursor.at`. A module
 * function, never a closure: it reaches the container through `state.cursor`.
 */
type RunVisitor = (ctx: TextCtx, run: Run, look: TextStyle) => void;

/** No object of a label. */
const NO_OBJECTS: readonly PixiContainer[] = Object.freeze([]);

/** A Pixi bitmap text: a glyph run, one copy of its rings or its shadow. */
type PixiBitmapText = InstanceType<PixiModule["BitmapText"]>;

/** A bitmap text the renderer may be handed a paint on, before its first draw. */
type PaintedText = PixiBitmapText & { [SDF_PAINT]?: SdfPaint };

// Twins of Reload and reloadPage live in assets/swap.ts: a change edits both.
/** What a font replace that failed calls: the page reload, or the spy of a test. */
type Reload = () => void;

/**
 * Reads one font when `assets` can answer for it: the advance table first, then the install in the
 * renderer. A font that has both already is left alone.
 *
 * @param ctx - Domain context of the text plugin.
 * @param key - The asset key of the font.
 * @returns True when its advance table arrived, so what was measured without it is stale.
 * @throws {Error} When the `.fnt` is in neither BMFont format.
 */
function installFont(ctx: TextCtx, key: string): boolean {
  const renderer = ctx.deps.renderer;
  const needsTable = !ctx.state.tables.has(key);
  // The plugin's own mark is the gate: `releaseFonts` drops it, so a reloaded bundle installs again.
  const needsInstall = renderer.host.ready() && !ctx.state.installed.has(key);

  if (!needsTable && !needsInstall) return false;

  const font = ctx.deps.assets.font(key);

  if (font === undefined) return false;

  if (needsTable) ctx.state.tables.set(key, parseAdvances(font.fnt, key));

  if (needsInstall) {
    renderer.sync.fonts.install(key, font.fnt, font.texture);
    ctx.state.installed.add(key);
    ctx.state.pages.set(key, font.texture);
    // The labels of the font are built again (F269), with paints of the font that is installed now.
    ctx.state.paints.clear();
  }

  return needsTable;
}

/**
 * Forgets one font: its advance table and the mark that the renderer holds it, so the next
 * `installFont` reads both again.
 *
 * @param ctx - Domain context of the text plugin.
 * @param key - The asset key of the font.
 */
function dropFont(ctx: TextCtx, key: string): void {
  ctx.state.tables.delete(key);
  ctx.state.installed.delete(key);
  ctx.state.pages.delete(key);
}

/**
 * Reads the fonts of `fontKeys` that `assets` can answer for: the advance table first, then the
 * install in the renderer. Runs in `onStart` and on every bundle that lands.
 *
 * @param ctx - Domain context of the text plugin.
 * @throws {Error} When a `.fnt` is in neither BMFont format.
 */
export function installFonts(ctx: TextCtx): void {
  let arrived = false;
  const installed: string[] = [];

  for (const key of ctx.state.fontKeys) {
    const before = ctx.state.installed.has(key);

    if (installFont(ctx, key)) arrived = true;
    if (!before && ctx.state.installed.has(key)) installed.push(key);
  }

  if (installed.length > 0) rebuildLabelsOf(ctx, installed);

  if (arrived) {
    refresh(ctx);
    // The tables say how wide a blur and an outline each font holds.
    warnBlurs(ctx);
    warnOutlines(ctx);
  }
}

/**
 * Builds again the labels drawn with fonts the renderer just got (F269). A label built before its
 * font holds a `BitmapText` Pixi laid out in a fallback face, and writing the same string into it
 * rebuilds no glyph, so its label is marked and the generation moves: the next frame fills its
 * container again in the real font. No label drawn with them moves nothing.
 *
 * @param ctx - Domain context of the text plugin.
 * @param keys - The font keys installed in the renderer just now.
 */
function rebuildLabelsOf(ctx: TextCtx, keys: readonly string[]): void {
  if (markDirty(ctx, text => drawsWith(ctx, text, keys)) === 0) return;

  ctx.state.generation += 1;
}

/**
 * Notes every texture the labels on the screen draw with, for the renderer: the page of each font and the texture of
 * each inline icon. None is freed under a label (F-UNLOAD-DRAWN).
 *
 * @param ctx - Domain context of the text plugin.
 * @param note - Notes one texture with its asset key.
 */
export function noteLabels(ctx: TextCtx, note: DrawnNote): void {
  for (const [container, label] of ctx.state.drawn) {
    // It went with the application of a lost device, without the adapter.
    if (container.destroyed) {
      ctx.state.drawn.delete(container);
      continue;
    }

    for (const child of container.children) {
      // A sprite of a label is an inline icon, labelled with its key.
      if (isIcon(child) && child.texture) note(child.texture, child.label);
    }

    for (const key of fontsOf(ctx, label)) {
      const page = ctx.state.pages.get(key);

      if (page !== undefined) note(page, key);
    }
  }
}

/**
 * Tells whether an object of a label is the sprite of an inline icon.
 *
 * @param object - The object.
 * @returns True for a sprite.
 */
function isIcon(object: PixiContainer): object is PixiSprite {
  return "texture" in object;
}

/**
 * The font keys the glyph runs of a drawn label are drawn in.
 *
 * @param ctx - Domain context of the text plugin.
 * @param label - What the container of the label was filled from.
 * @returns The keys, one per glyph run.
 */
function fontsOf(ctx: TextCtx, label: DrawnLabel): string[] {
  return label.layout.lines.flatMap(line =>
    line.runs.flatMap(run =>
      run.kind === "text" ? [fontOfRun(lookIn(label.style, run, ctx.layoutOptions), run)] : []
    )
  );
}

/**
 * Drops the fonts a bundle took away, so the next load installs them again. A font a label on the screen is drawn in
 * stays, its page is not freed yet: the label also writes new text in it, until the bundle is back.
 *
 * @param ctx - Domain context of the text plugin.
 * @param keys - The asset keys that left with the bundle.
 */
function releaseFonts(ctx: TextCtx, keys: readonly string[]): void {
  const fonts = keys.filter(key => ctx.state.fontKeys.has(key));

  if (fonts.length === 0) return;

  const drawn = new Set([...ctx.state.drawn.values()].flatMap(label => fontsOf(ctx, label)));
  let left = false;

  for (const key of fonts) {
    if (drawn.has(key)) continue;

    dropFont(ctx, key);
    left = true;
  }

  if (left) refresh(ctx);
}

/**
 * Lets go of a bundle that left (F-UNLOAD-DRAWN). A label on the screen stays as it is: its fonts and inline icons are
 * freed when it goes. An icon it draws is asked for again, so its bundle loads; one that answers at once, the picture a
 * large copy stood in for, is drawn from the next frame on. The fonts no label draws in are dropped.
 *
 * @param ctx - Domain context of the text plugin.
 * @param bundle - Name of the bundle.
 * @param keys - The asset keys that left with it.
 */
export function releaseBundle(ctx: TextCtx, bundle: string, keys: readonly string[]): void {
  // A large copy stands in for its picture while that is not loaded (F262): a label names it by the picture's key.
  const drawn = keys.map(key => (key.endsWith(LARGE_KEY) ? key.slice(0, -LARGE_KEY.length) : key));

  ctx.state.unloaded.set(bundle, drawn);
  releaseFonts(ctx, keys);

  const icons = new Set<string>();

  for (const container of ctx.state.drawn.keys()) {
    if (container.destroyed) continue;

    for (const child of container.children) {
      if (isIcon(child) && drawn.includes(child.label)) icons.add(child.label);
    }
  }

  const answered = [...icons].filter(key => ctx.deps.assets.texture(key) !== undefined);

  if (answered.length > 0) rebuildLabelsOf(ctx, answered);
}

/**
 * Takes a bundle that landed: its fonts, and, when it was unloaded before, the labels that draw with its old fonts and
 * inline icons: they are built again from the new ones, and the old textures are freed.
 *
 * @param ctx - Domain context of the text plugin.
 * @param bundle - Name of the bundle.
 * @throws {Error} When a `.fnt` is in neither BMFont format.
 */
export function takeBundle(ctx: TextCtx, bundle: string): void {
  const keys = ctx.state.unloaded.get(bundle);

  ctx.state.unloaded.delete(bundle);

  // A font that stayed for its labels is installed again, from the new file and the new page.
  for (const key of keys ?? []) {
    if (ctx.state.fontKeys.has(key) && ctx.deps.assets.font(key) !== undefined) dropFont(ctx, key);
  }

  installFonts(ctx);

  if (keys !== undefined) rebuildLabelsOf(ctx, keys);
}

/**
 * Throws away what was measured with the old tables and asks for every label again.
 *
 * @param ctx - Domain context of the text plugin.
 */
function refresh(ctx: TextCtx): void {
  dropLayouts(ctx.state);
  markDirty(ctx);
}

/**
 * Reloads the page. This is how a font replace that failed ends, so the game is not left drawing
 * with a font whose table was released. Headless and in a test there is no page, so nothing
 * happens.
 */
function reloadPage(): void {
  globalThis.location?.reload();
}

/**
 * Installs every replaced font again, one by one: its table and its mark go, then the new file
 * and the new page are read. No other font is touched and no label is marked here. The stamp of
 * the keys watch is written after a failed scan too, so a `.fnt` the scanner refused still gets
 * here, and reading it throws after its table was released. That font is logged and the page
 * reloads.
 *
 * @param ctx - Domain context of the text plugin.
 * @param fonts - The font keys among what a dev hot swap replaced.
 * @param reload - What a font that cannot be installed calls.
 * @returns False when a font failed, so the page is on its way out.
 */
function reinstallFonts(ctx: TextCtx, fonts: readonly string[], reload: Reload): boolean {
  for (const key of fonts) {
    try {
      dropFont(ctx, key);
      installFont(ctx, key);
    } catch (error) {
      ctx.log.error("text:font-replace-failed", { key }, asError(error));
      reload();

      return false;
    }
  }

  return true;
}

/**
 * Applies what a dev hot swap replaced. `assets` answers the new font and the new texture of
 * every key already, and the old pages and textures are destroyed. A font among the keys is
 * installed again here, so the font registry of the renderer holds the new page at once. Only
 * the labels drawn with a replaced font or inline icon are marked, and the generation moves: the
 * next frame writes each of them, and the adapter builds it again from the new textures even when
 * its string stands still. A label of another font is not written and keeps its objects.
 *
 * @param ctx - Domain context of the text plugin.
 * @param keys - The asset keys with new bytes.
 * @param reload - What a font that cannot be installed calls. The page reload by default; a test
 *   passes a spy.
 */
export function applyReplaced(
  ctx: TextCtx,
  keys: readonly string[],
  reload: Reload = reloadPage
): void {
  const fonts = keys.filter(key => ctx.state.fontKeys.has(key));

  // A layout is cached by style and string, not by font, so a replaced font drops all of them, once.
  if (fonts.length > 0) dropLayouts(ctx.state);

  if (!reinstallFonts(ctx, fonts, reload)) return;

  // A new field may hold less blur, or a narrower outline, than the old one.
  if (fonts.length > 0) {
    warnBlurs(ctx);
    warnOutlines(ctx);
  }

  if (markDirty(ctx, text => drawsWith(ctx, text, keys)) === 0) return;

  ctx.state.generation += 1;
}

/**
 * The width the lines of a block align in, and its anchor moves by: the widest line, or for a
 * `"box"` style laid out at a box the box when it is wider (F153). `measure` answers the widest
 * line either way.
 *
 * @param style - The style of the label.
 * @param layout - The laid-out block.
 * @param box - The box the label was laid out at; 0 for none.
 * @returns The width in reference pixels.
 * @example
 * ```ts
 * alignWidthOf({ ...bodyStyle, wrap: "box" }, { lines: [], width: 200, height: 0 }, 300); // 300
 * ```
 */
function alignWidthOf(style: TextStyle, layout: TextLayout, box: number): number {
  return style.wrap === "box" && box > 0 ? Math.max(layout.width, box) : layout.width;
}

/**
 * Where a line starts inside the width the block aligns in. The first line of an indented block
 * counts its indent in its width, so it aligns in the room after the indent.
 *
 * @param style - The style of the label.
 * @param width - The width the block aligns in.
 * @param line - The line.
 * @returns The offset in reference pixels.
 * @example
 * ```ts
 * alignOffset({ ...bodyStyle, align: "center" }, 300, { runs: [], width: 200, height: 0, baseline: 0 }); // 50
 * ```
 */
function alignOffset(style: TextStyle, width: number, line: Line): number {
  if (style.align === "left") return 0;

  const slack = width - line.width;

  return style.align === "center" ? slack / 2 : slack;
}

/**
 * The rings of copies one run is drawn over, bottom first: the outline of a stroked look whose
 * font's field does not draw it as a layer, then the synthetic bold in the fill, or the paint, when
 * the look names no bold font.
 *
 * @param style - The look of the run.
 * @param run - The run to draw.
 * @param fill - The colour the run is filled with, under its paint if it has one.
 * @param paint - The paint of the run, if any.
 * @param outline - The paint of the run's outline layer, if its outline is one.
 * @returns The rings, none for a plain run.
 */
function ringsOf(
  style: TextStyle,
  run: TextRun,
  fill: number,
  paint: SdfPaint | undefined,
  outline: SdfPaint | undefined
): Ring[] {
  const rings: Ring[] = [];

  if (style.strokeWidth > 0 && outline === undefined) {
    rings.push({ width: style.strokeWidth, color: style.stroke, paint: undefined });
  }

  if (run.bold && style.bold === undefined) {
    rings.push({ width: style.size / SYNTHETIC_BOLD, color: fill, paint });
  }

  return rings;
}

/**
 * How many copies close a ring of this width.
 *
 * @param width - The radius of the ring.
 * @returns 8, or 12 from a width of 6 on.
 * @example
 * ```ts
 * copiesFor(4); // 8
 * ```
 */
function copiesFor(width: number): number {
  return width >= WIDE_OUTLINE ? WIDE_OUTLINE_COPIES : OUTLINE_COPIES;
}

/**
 * The texture of one inline icon: its asset, or, while the asset is missing, the one the label drew the icon with before
 * (F-UNLOAD-DRAWN), or the empty texture.
 *
 * @param ctx - Domain context of the text plugin.
 * @param pixi - The Pixi module the renderer loaded.
 * @param run - The icon to draw.
 * @returns The texture.
 */
function iconTexture(ctx: TextCtx, pixi: PixiModule, run: IconRun): PixiTexture {
  const texture = ctx.deps.assets.texture(run.key);

  if (texture !== undefined) return texture;

  const before = ctx.state.cursor.old.find(child => isIcon(child) && child.label === run.key);

  return before !== undefined && isIcon(before) && !before.texture.destroyed
    ? before.texture
    : pixi.Texture.EMPTY;
}

/**
 * Sizes the sprite of one inline icon square at the line of its look and puts it where the icon
 * starts.
 *
 * @param ctx - Domain context of the text plugin.
 * @param sprite - The sprite of the icon.
 * @param style - The look of the icon.
 * @param x - Where the icon starts across, in the local space of the block.
 * @param y - Where it starts down.
 */
function placeIcon(ctx: TextCtx, sprite: PixiSprite, style: TextStyle, x: number, y: number): void {
  const side = lineHeightOf(style, ctx.state.tables);

  sprite.width = side;
  sprite.height = side;
  sprite.x = x;
  sprite.y = y;
}

/**
 * Builds the sprite of one inline icon, square at the line of its look.
 *
 * @param ctx - Domain context of the text plugin.
 * @param pixi - The Pixi module the renderer loaded.
 * @param run - The icon to draw.
 * @param style - The look of the icon.
 * @param at - Where the icon starts, in the local space of the block.
 * @returns The sprite.
 */
function buildIcon(
  ctx: TextCtx,
  pixi: PixiModule,
  run: IconRun,
  style: TextStyle,
  at: Point
): PixiContainer {
  const sprite = new pixi.Sprite(iconTexture(ctx, pixi, run));

  sprite.label = run.key;
  placeIcon(ctx, sprite, style, at.x, at.y);

  return sprite;
}

/**
 * Builds the `BitmapText` of one glyph run in one colour and places it. No stroke goes to Pixi: it
 * draws nothing on an MSDF font and only pads the anchor, so an outline is a layer of the run in the
 * outline paint, or a ring of copies. A painted run carries its paint from here, before its first
 * draw.
 *
 * @param pixi - The Pixi module the renderer loaded.
 * @param run - The glyphs to draw.
 * @param style - The look of the run.
 * @param fill - The colour of the glyphs.
 * @param at - Where the run starts, in the local space of the block.
 * @param paint - The paint of the glyphs, if any.
 * @returns The display object.
 */
function buildGlyphs(
  pixi: PixiModule,
  run: TextRun,
  style: TextStyle,
  fill: number,
  at: Point,
  paint?: SdfPaint
): PixiContainer {
  const line: PaintedText = new pixi.BitmapText({
    text: run.text,
    style: {
      fontFamily: fontOfRun(style, run),
      fontSize: style.size,
      fill,
      letterSpacing: style.letterSpacing
    }
  });

  if (paint !== undefined) line[SDF_PAINT] = paint;
  if (run.italic && style.italic === undefined) line.skew.x = SYNTHETIC_ITALIC;

  line.x = at.x;
  line.y = at.y;

  return line;
}

/**
 * Builds the shadow of one glyph run: the same glyphs in white, tinted with the shadow colour, at
 * the shadow alpha, moved by its offset; with a blur, in the soft paint of the look.
 *
 * @param ctx - Domain context of the text plugin.
 * @param pixi - The Pixi module the renderer loaded.
 * @param run - The glyphs that cast the shadow.
 * @param style - The look of the run.
 * @param shadow - The shadow of the look.
 * @param at - Where the run starts, in the local space of the block.
 * @returns The display object, to be drawn under the run.
 */
function buildShadow(
  ctx: TextCtx,
  pixi: PixiModule,
  run: TextRun,
  style: TextStyle,
  shadow: TextShadow,
  at: Point
): PixiContainer {
  const spot = { x: at.x + shadow.dx, y: at.y + shadow.dy };
  const copy = buildGlyphs(pixi, run, style, WHITE, spot, shadowPaintOf(ctx, run, style));

  copy.tint = shadow.color;
  copy.alpha = shadow.alpha;

  return copy;
}

/**
 * Builds the outline layer of one glyph run: the same glyphs in white, tinted with the stroke, at
 * the run's spot, in the outline paint that pushes their edge out by `strokeWidth`.
 *
 * @param pixi - The Pixi module the renderer loaded.
 * @param run - The glyphs the outline surrounds.
 * @param style - The look of the run.
 * @param outline - The outline paint of the look.
 * @param at - Where the run starts, in the local space of the block.
 * @returns The display object, to be drawn under the run.
 */
function buildOutline(
  pixi: PixiModule,
  run: TextRun,
  style: TextStyle,
  outline: SdfPaint,
  at: Point
): PixiContainer {
  const layer = buildGlyphs(pixi, run, style, WHITE, at, outline);

  layer.tint = style.stroke;

  return layer;
}

/**
 * Where the copies of one ring sit: on a circle of the ring width around the run, starting to the
 * right.
 *
 * @param ring - The width and colour of the ring.
 * @param at - Where the run starts, in the local space of the block.
 * @returns One point per copy.
 * @example
 * ```ts
 * ringSpots({ width: 4, color: 0, paint: undefined }, { x: 0, y: 0 })[0]; // { x: 4, y: 0 }
 * ```
 */
function ringSpots(ring: Ring, at: Point): Point[] {
  const count = copiesFor(ring.width);
  const spots: Point[] = [];

  for (let index = 0; index < count; index += 1) {
    const angle = (index / count) * Math.PI * 2;

    spots.push({ x: at.x + Math.cos(angle) * ring.width, y: at.y + Math.sin(angle) * ring.width });
  }

  return spots;
}

/**
 * Builds one ring under a glyph run: white copies of it on a circle of the ring width around the
 * run, tinted with the ring colour or in the paint of the run, opaque like the run.
 *
 * @param pixi - The Pixi module the renderer loaded.
 * @param run - The glyphs the ring surrounds.
 * @param style - The look of the run.
 * @param ring - The width, the colour and the paint of the ring.
 * @param at - Where the run starts, in the local space of the block.
 * @returns The copies, to be drawn under the run.
 */
function buildRing(
  pixi: PixiModule,
  run: TextRun,
  style: TextStyle,
  ring: Ring,
  at: Point
): PixiContainer[] {
  return ringSpots(ring, at).map(spot => {
    if (ring.paint !== undefined) {
      return buildGlyphs(pixi, run, style, ring.color, spot, ring.paint);
    }

    const copy = buildGlyphs(pixi, run, style, WHITE, spot);

    copy.tint = ring.color;

    return copy;
  });
}

/**
 * Builds the Pixi objects of one run, bottom first: an icon is one sprite, and a glyph run is its
 * shadow when its look has one, its outline (one layer, or a ring of copies), its synthetic bold
 * ring, then the glyphs.
 *
 * @param ctx - Domain context of the text plugin.
 * @param pixi - The Pixi module the renderer loaded.
 * @param run - The run to draw.
 * @param style - The look of the run.
 * @param at - Where the run starts, in the local space of the block.
 * @returns The display objects in drawing order.
 */
function buildRun(
  ctx: TextCtx,
  pixi: PixiModule,
  run: Run,
  style: TextStyle,
  at: Point
): PixiContainer[] {
  if (run.kind === "icon") return [buildIcon(ctx, pixi, run, style, at)];

  const paint = fillPaintOf(ctx, run, style);
  const outline = outlinePaintOf(ctx, run, style);
  const fill = run.color ?? style.fill;

  // The shadow goes underneath everything else.
  const objects =
    style.shadow === undefined ? [] : [buildShadow(ctx, pixi, run, style, style.shadow, at)];

  // A field outline is one layer over the shadow.
  if (outline !== undefined) objects.push(buildOutline(pixi, run, style, outline, at));

  // Rings of copies: the outline beyond the font's field, the synthetic bold.
  for (const ring of ringsOf(style, run, fill, paint, outline)) {
    objects.push(...buildRing(pixi, run, style, ring, at));
  }

  // The glyphs are the top of the run.
  objects.push(buildGlyphs(pixi, run, style, fill, at, paint));

  return objects;
}

/**
 * Tells whether a label of a `"box"` style is drawn outside a ui layout: it has no box, it is not
 * empty (ui lays an empty one out 0 wide), and no layout measured its style at a width (a laid-out
 * label that fits its row gets no box, F65).
 *
 * @param ctx - Domain context of the text plugin.
 * @param style - The style of the label.
 * @param value - The component value.
 * @returns True when the label wraps at no box for want of a layout.
 */
function isOutsideLayout(
  ctx: TextCtx,
  style: Readonly<TextStyle>,
  value: Readonly<TextValue>
): boolean {
  if (style.wrap !== "box") return false;

  const hasNoBox = (value.box ?? 0) <= 0;

  return hasNoBox && value.resolved !== "" && !ctx.state.laidOut.has(value.style);
}

/**
 * The style one component value is drawn in. A `"box"` style wraps at the box `ui` wrote; with
 * none it is one line, and a dev warning says so once per style unless a layout measured that
 * style at a width (a label that fits its row).
 *
 * @param ctx - Domain context of the text plugin.
 * @param value - The component value.
 * @returns The style.
 */
function drawnStyleOf(ctx: TextCtx, value: Readonly<TextValue>): TextStyle {
  const style = styleOf(ctx, value.style);

  if (isOutsideLayout(ctx, style, value)) {
    warnOnce(ctx, `wrap-box:${value.style}`, 'text: wrap "box" outside layout', {
      style: value.style
    });
  }

  return style;
}

/**
 * The style and the laid-out block of one component value, under the generation of this moment:
 * what a new container is filled from.
 *
 * @param ctx - Domain context of the text plugin.
 * @param value - The component value.
 * @param entity - The entity the label sits on, when the draw knows it.
 * @returns What the container is filled from.
 */
function labelOf(ctx: TextCtx, value: Readonly<TextValue>, entity: Entity | undefined): DrawnLabel {
  return {
    style: drawnStyleOf(ctx, value),
    layout: shownLayoutOf(ctx, entity, value),
    generation: ctx.state.generation,
    entity
  };
}

/**
 * The width of one run of a laid-out block: measured on its first draw and kept for the run.
 *
 * @param ctx - Domain context of the text plugin.
 * @param run - A run of a cached layout.
 * @param style - The style of the label.
 * @returns The width in reference pixels.
 */
function widthOfRun(ctx: TextCtx, run: Run, style: TextStyle): number {
  const kept = ctx.state.runWidths.get(run);

  if (kept !== undefined) return kept;

  const width = measureRun(run, style, ctx.state.tables, ctx.layoutOptions);

  ctx.state.runWidths.set(run, width);

  return width;
}

/**
 * Calls `visit` with every run of a laid-out block, its look and where it starts, anchored by the
 * component, line after line. The line of a run's look stands so that the run's baseline is the
 * line's: a run of glyphs starts half its leading below the top of that line, so the glyphs sit in
 * the middle of a line taller or shorter than the font's, and an icon starts on the line it fills.
 * A run in a look of its own stands by the font it is drawn with, one in the paragraph's look by
 * the paragraph's font (`metricsFontOf`). In a line no run reaches past the paragraph's line every
 * run of the paragraph's look starts on the top of the line, as before lines had boxes. The first
 * line starts after the indent.
 *
 * @param ctx - Domain context of the text plugin.
 * @param label - The style and the laid-out block.
 * @param value - The component value: its anchor, and the box it was laid out at.
 * @param visit - Called once per run, in reading order: a module function, so no draw builds a
 *   closure; it reaches the container through `state.cursor`.
 */
function eachRun(
  ctx: TextCtx,
  label: DrawnLabel,
  value: Readonly<TextValue>,
  visit: RunVisitor
): void {
  const { style, layout } = label;
  const tables = ctx.state.tables;
  const options = ctx.layoutOptions;
  const at = ctx.state.cursor.at;
  const width = alignWidthOf(style, layout, value.box ?? 0);
  const left = -value.anchor.x * width;
  let top = -value.anchor.y * layout.height;
  let indent = style.textIndent ?? 0;

  // Lines top to bottom, runs left to right; every run stands on the baseline of its line.
  for (const line of layout.lines) {
    let x = left + alignOffset(style, width, line) + indent;

    for (const run of line.runs) {
      const look = lookIn(style, run, options);
      const font = metricsFontOf(style, look, run);
      const leading = leadingOf(look, tables, font);
      // How far the top of the run's own line sits below the top of the line: 0 when all stand alike.
      const lift = line.baseline - (leading + ascentOf(look, tables, font));

      at[0] = x;
      at[1] = run.kind === "text" ? top + lift + leading : top + lift;
      visit(ctx, run, look);
      x += widthOfRun(ctx, run, style);
    }

    top += line.height;
    indent = 0;
  }
}

/**
 * Points the draw cursor at a container before a fill or a retext walks its runs.
 *
 * @param ctx - Domain context of the text plugin.
 * @param pixi - The Pixi module the renderer loaded.
 * @param container - The container of this label.
 * @returns The cursor, at the first child.
 */
function openCursor(ctx: TextCtx, pixi: PixiModule, container: PixiContainer): DrawCursor {
  const cursor = ctx.state.cursor;

  cursor.container = container;
  cursor.pixi = pixi;
  cursor.index = 0;

  return cursor;
}

/**
 * Lets the draw cursor go of its container, so the state holds no Pixi object between draws.
 *
 * @param cursor - The cursor of the plugin.
 */
export function closeCursor(cursor: DrawCursor): void {
  cursor.container = undefined;
  cursor.pixi = undefined;
  cursor.old = NO_OBJECTS;
}

/**
 * Tells whether the draw cursor points at a container, as it does inside a fill or a retext.
 *
 * @param cursor - The cursor of the plugin.
 * @returns True when a container and the Pixi module are set.
 */
function isOpen(
  cursor: DrawCursor
): cursor is DrawCursor & { container: PixiContainer; pixi: PixiModule } {
  return cursor.container !== undefined && cursor.pixi !== undefined;
}

/**
 * Builds the objects of one run into the container of the cursor.
 *
 * @param ctx - Domain context of the text plugin.
 * @param run - The run; where it starts is in `state.cursor.at`.
 * @param look - The look of the run.
 */
function fillRun(ctx: TextCtx, run: Run, look: TextStyle): void {
  const cursor = ctx.state.cursor;

  if (!isOpen(cursor)) return;

  const { container, pixi, at } = cursor;

  const spot = { x: at[0] ?? 0, y: at[1] ?? 0 };

  for (const object of buildRun(ctx, pixi, run, look, spot)) container.addChild(object);
}

/**
 * Fills a container with the objects of every run of the laid-out block, anchored by the
 * component, and remembers what it was filled from. A shadow sits in the same container as its
 * run, so it follows every update, reflow and destroy of it.
 *
 * @param ctx - Domain context of the text plugin.
 * @param pixi - The Pixi module the renderer loaded.
 * @param container - The container of this label.
 * @param value - The component value to draw.
 * @param label - Its style and laid-out block.
 */
function fill(
  ctx: TextCtx,
  pixi: PixiModule,
  container: PixiContainer,
  value: Readonly<TextValue>,
  label: DrawnLabel
): void {
  const cursor = openCursor(ctx, pixi, container);

  eachRun(ctx, label, value, fillRun);
  closeCursor(cursor);
  ctx.state.drawn.set(container, label);
}

/**
 * Tells whether two runs are drawn with the same objects: an icon of the same key, or glyphs with
 * the same bold, italic and colour, both in the same span. Only the text of a glyph run may
 * differ: a run of another span is in another look, with other fonts and copies.
 *
 * @param first - One run.
 * @param second - The other, or nothing.
 * @returns True when the objects of `first` can draw `second`.
 */
function sameObjects(first: Run, second: Run | undefined): boolean {
  if (second === undefined || first.kind !== second.kind || first.span !== second.span) {
    return false;
  }

  if (first.kind === "icon") return second.kind === "icon" && first.key === second.key;

  return (
    second.kind === "text" &&
    first.bold === second.bold &&
    first.italic === second.italic &&
    first.color === second.color
  );
}

/**
 * Tells whether two lines hold the same runs, one by one.
 *
 * @param drawn - A line the container was filled from.
 * @param next - The line at its place now, if any.
 * @returns True when the objects of `drawn` can draw `next`.
 */
function sameLine(drawn: Line, next: Line | undefined): boolean {
  if (next === undefined || drawn.runs.length !== next.runs.length) return false;

  for (let at = 0; at < drawn.runs.length; at += 1) {
    const run = drawn.runs[at];

    if (run === undefined || !sameObjects(run, next.runs[at])) return false;
  }

  return true;
}

/**
 * Tells whether two laid-out blocks have the same lines, each with the same runs. Index loops: an
 * update of a ticking label asks this every time and builds nothing.
 *
 * @param drawn - The block the container was filled from.
 * @param next - The block to draw now.
 * @returns True when the objects of `drawn` can draw `next`.
 */
function sameShape(drawn: TextLayout, next: TextLayout): boolean {
  if (drawn.lines.length !== next.lines.length) return false;

  for (let index = 0; index < drawn.lines.length; index += 1) {
    const line = drawn.lines[index];

    if (line === undefined || !sameLine(line, next.lines[index])) return false;
  }

  return true;
}

/**
 * Writes the text of a glyph run into the next child of the cursor and moves it to a spot.
 *
 * @param cursor - The draw cursor, its container set.
 * @param container - The container of the cursor.
 * @param text - The glyphs of the run.
 * @param x - The spot across.
 * @param y - The spot down.
 */
function moveCopy(
  cursor: DrawCursor,
  container: PixiContainer,
  text: string,
  x: number,
  y: number
): void {
  const glyphs = container.getChildAt<PixiBitmapText>(cursor.index);

  glyphs.text = text;
  glyphs.x = x;
  glyphs.y = y;
  cursor.index += 1;
}

/**
 * Moves the copies of one ring around a run, in the order `ringSpots` placed them.
 *
 * @param cursor - The draw cursor, its container set.
 * @param container - The container of the cursor.
 * @param text - The glyphs of the run.
 * @param width - The radius of the ring.
 * @param x - Where the run starts across.
 * @param y - Where it starts down.
 */
function moveRing(
  cursor: DrawCursor,
  container: PixiContainer,
  text: string,
  width: number,
  x: number,
  y: number
): void {
  const count = copiesFor(width);

  for (let index = 0; index < count; index += 1) {
    const angle = (index / count) * Math.PI * 2;

    moveCopy(cursor, container, text, x + Math.cos(angle) * width, y + Math.sin(angle) * width);
  }
}

/**
 * Tells whether a child of a label is the outline layer of its run: it carries an outline paint.
 * The first copy of an outline ring carries none.
 *
 * @param object - The child at the outline's place.
 * @returns True for the one layer of a field outline.
 */
function isOutlineLayer(object: PaintedText): boolean {
  return (object[SDF_PAINT]?.outline ?? 0) > 0;
}

/**
 * Moves the outline of one run: the one layer when the child at the cursor is the outline layer,
 * else the ring of copies. Which one is read off the child itself, so a font released since the
 * build changes nothing.
 *
 * @param cursor - The draw cursor, its container set.
 * @param container - The container of the cursor.
 * @param text - The glyphs of the run.
 * @param width - The width of the outline.
 * @param x - Where the run starts across.
 * @param y - Where it starts down.
 */
function moveOutline(
  cursor: DrawCursor,
  container: PixiContainer,
  text: string,
  width: number,
  x: number,
  y: number
): void {
  if (isOutlineLayer(container.getChildAt<PaintedText>(cursor.index))) {
    moveCopy(cursor, container, text, x, y);
  } else {
    moveRing(cursor, container, text, width, x, y);
  }
}

/**
 * Writes a new block's run into the objects already in the container, in the order `buildRun`
 * added them: an icon's texture, size and spot; a glyph run's shadow, outline layer or ring,
 * synthetic bold ring and glyphs, each with the new text at its spot. Which outline the run has
 * is read off the child itself, so a font released since the build changes nothing. Walks the
 * spots by index, so it builds nothing.
 *
 * @param ctx - Domain context of the text plugin.
 * @param run - The run; where it starts is in `state.cursor.at`.
 * @param look - The look of the run.
 */
function retextRun(ctx: TextCtx, run: Run, look: TextStyle): void {
  const cursor = ctx.state.cursor;

  if (!isOpen(cursor)) return;

  const { container, pixi } = cursor;
  const x = cursor.at[0] ?? 0;
  const y = cursor.at[1] ?? 0;

  if (run.kind === "icon") {
    const sprite = container.getChildAt<PixiSprite>(cursor.index);

    // The same icon: while its bundle is away it keeps the texture it has.
    const texture = ctx.deps.assets.texture(run.key);

    if (texture !== undefined) sprite.texture = texture;
    else if (sprite.texture.destroyed) sprite.texture = pixi.Texture.EMPTY;

    placeIcon(ctx, sprite, look, x, y);
    cursor.index += 1;

    return;
  }

  // Bottom first, as `buildRun` added them: the shadow, the outline, the synthetic bold, the run.
  const shadow = look.shadow;

  if (shadow !== undefined) moveCopy(cursor, container, run.text, x + shadow.dx, y + shadow.dy);
  if (look.strokeWidth > 0) moveOutline(cursor, container, run.text, look.strokeWidth, x, y);
  if (run.bold && look.bold === undefined) {
    moveRing(cursor, container, run.text, look.size / SYNTHETIC_BOLD, x, y);
  }

  moveCopy(cursor, container, run.text, x, y);
}

/**
 * Writes a new block into the objects already in the container, in the order `fill` added them:
 * the text and the spots of every glyph object, the texture, size and spot of every icon. The
 * label record is the drawn one, its layout already written.
 *
 * @param ctx - Domain context of the text plugin.
 * @param pixi - The Pixi module the renderer loaded.
 * @param container - The container of this label.
 * @param value - The component value to draw.
 * @param label - Its style and laid-out block, of the same shape as the drawn one.
 */
function retext(
  ctx: TextCtx,
  pixi: PixiModule,
  container: PixiContainer,
  value: Readonly<TextValue>,
  label: DrawnLabel
): void {
  const cursor = openCursor(ctx, pixi, container);

  eachRun(ctx, label, value, retextRun);
  closeCursor(cursor);
}

/**
 * Tells whether two anchors are the same point.
 *
 * @param first - One anchor.
 * @param second - The other.
 * @returns True when both coordinates match.
 */
function samePoint(first: Point, second: Point): boolean {
  return first.x === second.x && first.y === second.y;
}

/**
 * Tells whether a container already shows a value: the string, the style name and the anchor it
 * was last updated with, drawn with the style object that is current and under the generation
 * that is current, and for a `"box"` style at the same box. A replaced style is a new object under
 * the same name. A font or an icon a dev hot swap replaced moves the generation, because the
 * objects hold textures that are destroyed, and so does a styles swap, because a span or a bold
 * look of the label may have changed under a style that stood. The box of any other style changes
 * nothing drawn.
 *
 * @param ctx - Domain context of the text plugin.
 * @param container - The container of this label.
 * @param previous - The value the container was drawn from.
 * @param next - The value to draw now.
 * @returns True when nothing has to be drawn.
 */
function isCurrent(
  ctx: TextCtx,
  container: PixiContainer,
  previous: Readonly<TextValue>,
  next: Readonly<TextValue>
): boolean {
  const drawn = ctx.state.drawn.get(container);
  // A box moves only the lines of a `"box"` style.
  const boxStands = previous.box === next.box || drawn?.style.wrap !== "box";

  return (
    previous.resolved === next.resolved &&
    previous.style === next.style &&
    samePoint(previous.anchor, next.anchor) &&
    drawn?.style === styleOf(ctx, next.style) &&
    drawn.generation === ctx.state.generation &&
    boxStands
  );
}

/**
 * Draws a changed value into a container that holds a label already. A ticking counter keeps its
 * objects: with the same style object, the same generation, the same anchor and the same lines
 * and runs, the new text and spots are written into them and the new layout into the drawn
 * record, so the update builds nothing. Anything else frees the children and fills the container
 * again. A label of an older generation is always filled again: writing the string it shows
 * already into a `BitmapText` rebuilds no glyph.
 *
 * @param ctx - Domain context of the text plugin.
 * @param pixi - The Pixi module the renderer loaded.
 * @param container - The container of this label.
 * @param previous - The value the container was drawn from.
 * @param next - The value to draw now.
 */
function redraw(
  ctx: TextCtx,
  pixi: PixiModule,
  container: PixiContainer,
  previous: Readonly<TextValue>,
  next: Readonly<TextValue>
): void {
  const drawn = ctx.state.drawn.get(container);
  const style = drawnStyleOf(ctx, next);
  const layout = shownLayoutOf(ctx, drawn?.entity, next);
  const generation = ctx.state.generation;

  // The objects in the container can take the new block: only the text and the spots differ.
  const canRetext =
    drawn?.style === style &&
    drawn.generation === generation &&
    samePoint(previous.anchor, next.anchor) &&
    sameShape(drawn.layout, layout);

  if (canRetext) {
    drawn.layout = layout;
    retext(ctx, pixi, container, next, drawn);

    return;
  }

  // Anything else: the container is filled again, an icon whose bundle is away from the old one, and the old children go.
  const old = container.removeChildren();

  ctx.state.cursor.old = old;
  fill(ctx, pixi, container, next, { style, layout, generation, entity: drawn?.entity });

  for (const child of old) child.destroy({ children: true, texture: false });
}

/**
 * How a `Text` becomes Pixi objects. The renderer parents, orders and frees the container like a
 * sprite and never calls any of this while it is inert, so a headless run builds nothing. The
 * `alpha` of the value is the alpha of the container, written on create and whenever it differs;
 * the renderer's SDF shader applies it once, so it draws at its value. `update` answers `false`
 * for a label it left as it was, so a renderer drawing on demand skips the frame.
 *
 * @param ctx - Domain context of the text plugin.
 * @returns The adapter `renderer.sync.displays.provide` takes.
 */
export function createTextAdapter(ctx: TextCtx): DisplayAdapter<TextValue> {
  return {
    create: (value, entity): unknown => {
      const pixi = ctx.deps.renderer.host.pixi();

      if (pixi === undefined) return undefined;

      const container = new pixi.Container();

      container.alpha = value.alpha;
      fill(ctx, pixi, container, value, labelOf(ctx, value, entity));

      return container;
    },

    update: (object, previous, next): boolean => {
      const pixi = ctx.deps.renderer.host.pixi();

      // Nothing was drawn: nothing drawn changes.
      if (pixi === undefined || object === undefined) return false;

      const container = asContainer(object);
      // The alpha fades the container, so a tween on it never touches the runs.
      const alphaChanged = container.alpha !== next.alpha;

      if (alphaChanged) container.alpha = next.alpha;

      // The same string, style and anchor: only a new alpha asks for a frame.
      if (isCurrent(ctx, container, previous, next)) return alphaChanged;

      redraw(ctx, pixi, container, previous, next);

      return true;
    },

    destroy: (object): void => {
      if (object === undefined) return;

      const container = asContainer(object);

      ctx.state.drawn.delete(container);
      container.destroy({ children: true, texture: false });
    }
  };
}

/**
 * Names what `create` returned. The renderer hands the adapter its own object back, so this is a
 * naming step, not a check.
 *
 * @param object - What `create` returned.
 * @returns The same object as a container.
 */
function asContainer(object: unknown): PixiContainer {
  return object as PixiContainer;
}
