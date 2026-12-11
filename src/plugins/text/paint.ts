/**
 * @file text plugin — the paints of the looks with a gradient, a soft shadow or an outline: which runs the renderer
 * paints instead of filling with one colour, which shadows it softens, which outlines it draws as one layer from the
 * font's distance field, and the one paint object a look's copies share. Also the warnings of a blur and of an outline
 * no font can hold. Pure over the plugin state: no Pixi.
 */
import type { SdfPaint } from "../renderer/host/sdf-batcher";
import { fontOfRun } from "./lines";
import { warnOnce } from "./resolve";
import type { AdvanceTable, LookPaints, TextCtx, TextGradient, TextRun, TextStyle } from "./types";

/**
 * How wide the edge of a soft copy is for a blur of 1. CSS `blur` is twice the deviation of a Gaussian, and the straight
 * ramp with the slope of that Gaussian's edge is `blur × √(2π) / 2` wide: 1.2533.
 */
const RAMP_PER_BLUR = 1.25;

/**
 * The share of a font's whole distance field an outline may take. The field reaches 0 at the edge of a glyph's quad,
 * half the range out; the last tenth holds the anti-aliased half pixel and the clamp of the field.
 */
const OUTLINE_REACH = 0.4;

/** What `warnOutlines` logs for the style that needs the widest field of a font. */
type OutlineNeed = {
  font: string;
  range: number;
  needed: number;
  style: string;
  strokeWidth: number;
  size: number;
};

/**
 * The stops of a gradient as the renderer reads them: the place, then red, green and blue of 0 to 255, a stop after
 * another.
 *
 * @param gradient - The gradient of a look.
 * @returns The stops.
 * @example
 * ```ts
 * stopsOf([[0, 0xff0000], [1, 0x0000ff]]); // Float64Array [0, 255, 0, 0, 1, 0, 0, 255]
 * ```
 */
function stopsOf(gradient: TextGradient): Float64Array {
  return Float64Array.from(
    gradient.flatMap(([at, color]) => [at, (color >> 16) & 0xff, (color >> 8) & 0xff, color & 0xff])
  );
}

/**
 * Tells whether the renderer draws a font from its distance field now: the only glyphs it paints. A font that is not
 * loaded, or has no distance field, draws in the flat `fill`; the label is built again when the font lands (F269).
 *
 * @param ctx - Domain context of the text plugin.
 * @param font - The asset key of the font.
 * @returns True for an installed font with a distance field.
 */
function isPaintable(ctx: TextCtx, font: string): boolean {
  return ctx.state.installed.has(font) && ctx.state.tables.get(font)?.range !== undefined;
}

/**
 * The paint of the glyphs of one run: the gradient of its look, or `undefined` for a run that draws in one colour (no
 * gradient, a `<color>` around it, or a font the renderer cannot paint). Built once per look and shared by its copies.
 *
 * @param ctx - Domain context of the text plugin.
 * @param run - The run to draw.
 * @param look - The look of the run.
 * @returns The paint, or `undefined`.
 */
export function fillPaintOf(ctx: TextCtx, run: TextRun, look: TextStyle): SdfPaint | undefined {
  if (look.gradient === undefined || run.color !== undefined) return undefined;
  if (!isPaintable(ctx, fontOfRun(look, run))) return undefined;

  const paints = paintsOf(ctx, look);

  paints.fill ??= { soft: 0, stops: stopsOf(look.gradient), outline: 0 };

  return paints.fill;
}

/**
 * The paint of the shadow of one run: the soft edge of its look's `shadow.blur`, or `undefined` for a hard shadow, a
 * look without one, or a font the renderer cannot soften. Built once per look and shared by its copies.
 *
 * @param ctx - Domain context of the text plugin.
 * @param run - The run that casts the shadow.
 * @param look - The look of the run.
 * @returns The paint, or `undefined`.
 */
export function shadowPaintOf(ctx: TextCtx, run: TextRun, look: TextStyle): SdfPaint | undefined {
  const blur = look.shadow?.blur;

  if (blur === undefined || !isPaintable(ctx, fontOfRun(look, run))) return undefined;

  const paints = paintsOf(ctx, look);

  paints.shadow ??= { soft: blur * RAMP_PER_BLUR, stops: undefined, outline: 0 };

  return paints.shadow;
}

/**
 * The paint of the outline layer of one run: the edge of its glyphs pushed out by the look's `strokeWidth`, or
 * `undefined` for a look without an outline, a font the renderer cannot draw from its distance field, or a width the
 * field does not hold at the look's size; such a run draws its outline in copies. Built once per look and shared by
 * its runs.
 *
 * @param ctx - Domain context of the text plugin.
 * @param run - The run the outline surrounds.
 * @param look - The look of the run.
 * @returns The paint, or `undefined`.
 */
export function outlinePaintOf(ctx: TextCtx, run: TextRun, look: TextStyle): SdfPaint | undefined {
  if (look.strokeWidth <= 0) return undefined;

  const font = fontOfRun(look, run);
  const table = ctx.state.tables.get(font);

  if (table === undefined || !isPaintable(ctx, font)) return undefined;

  const limit = outlineLimitOf(table, look.size);

  if (limit === undefined || look.strokeWidth > limit) return undefined;

  const paints = paintsOf(ctx, look);

  paints.outline ??= { soft: 0, stops: undefined, outline: look.strokeWidth };

  return paints.outline;
}

/**
 * The paints kept for one look, an empty record the first time.
 *
 * @param ctx - Domain context of the text plugin.
 * @param look - The look.
 * @returns Its paints.
 */
function paintsOf(ctx: TextCtx, look: TextStyle): LookPaints {
  const known = ctx.state.paints.get(look);

  if (known !== undefined) return known;

  const paints: LookPaints = {};

  ctx.state.paints.set(look, paints);

  return paints;
}

/**
 * The widest blur a font can hold at a size: the ramp that spans its whole distance field.
 *
 * @param table - The advance table of the font.
 * @param size - The size of the text.
 * @returns The limit in reference px, or `undefined` for a font without a distance field.
 * @example
 * ```ts
 * blurLimitOf({ size: 48, lineHeight: 60, base: 38, range: 6, advances: new Map() }, 20); // 2
 * blurLimitOf({ size: 48, lineHeight: 60, base: 38, advances: new Map() }, 20); // undefined
 * ```
 */
function blurLimitOf(table: AdvanceTable, size: number): number | undefined {
  return table.range === undefined
    ? undefined
    : (table.range * size) / (table.size * RAMP_PER_BLUR);
}

/**
 * Warns once per style of a shadow blurred wider than the font it is drawn with can hold: the renderer draws the limit.
 * A look whose font is not loaded is left for the moment its table arrives.
 *
 * @param ctx - Domain context of the text plugin.
 * @param name - The style name.
 * @param look - The style, or its bold look.
 * @param font - The asset key of the font the look draws with.
 */
function warnBlur(ctx: TextCtx, name: string, look: TextStyle, font: string): void {
  const blur = look.shadow?.blur;
  const table = ctx.state.tables.get(font);

  if (blur === undefined || table === undefined) return;

  const limit = blurLimitOf(table, look.size);

  if (limit === undefined || blur <= limit) return;

  warnOnce(ctx, `shadow-blur:${name}`, "text: shadow blur beyond the font", {
    style: name,
    blur,
    limit
  });
}

/**
 * Checks the shadow of every registered style, and of its bold look, against the fonts that are loaded. Called where
 * names and tables are in hand: after a font's table arrived and after the styles were replaced, never in a draw.
 *
 * @param ctx - Domain context of the text plugin.
 */
export function warnBlurs(ctx: TextCtx): void {
  for (const [name, style] of ctx.state.styles) {
    const bold = ctx.state.looks.get(style);

    warnBlur(ctx, name, style, style.font);
    if (bold !== undefined) warnBlur(ctx, name, bold, bold.bold ?? bold.font);
  }
}

/**
 * The widest outline a font can draw from its distance field at a size: `OUTLINE_REACH` of the field.
 *
 * @param table - The advance table of the font.
 * @param size - The size of the text.
 * @returns The limit in reference px, or `undefined` for a font without a distance field.
 * @example
 * ```ts
 * outlineLimitOf({ size: 48, lineHeight: 59, base: 46, range: 20, advances: new Map() }, 6); // 1
 * ```
 */
export function outlineLimitOf(table: AdvanceTable, size: number): number | undefined {
  return table.range === undefined ? undefined : (OUTLINE_REACH * table.range * size) / table.size;
}

/**
 * The smallest whole `distanceRange` a font needs at export to hold an outline at a size.
 *
 * @param width - The width of the outline.
 * @param size - The size of the text.
 * @param table - The advance table of the font: the size it was exported at.
 * @returns The range.
 * @example
 * ```ts
 * neededRangeOf(2, 13, { size: 48, lineHeight: 59, base: 46, range: 6, advances: new Map() }); // 19
 * ```
 */
export function neededRangeOf(width: number, size: number, table: AdvanceTable): number {
  return Math.ceil((width * table.size) / (OUTLINE_REACH * size));
}

/**
 * Notes the outline of one look against one font it names, when the font's field cannot hold it: kept when it needs
 * the widest field of that font so far.
 *
 * @param ctx - Domain context of the text plugin.
 * @param worst - The widest need per font so far.
 * @param name - The style name.
 * @param look - The style, or its bold look.
 * @param font - A font the look names, if any.
 */
function noteOutline(
  ctx: TextCtx,
  worst: Map<string, OutlineNeed>,
  name: string,
  look: TextStyle,
  font: string | undefined
): void {
  const table = font === undefined ? undefined : ctx.state.tables.get(font);
  const range = table?.range;

  // No font, no distance field to hold an outline, or no outline: nothing to warn about.
  const holdsNoNeed =
    font === undefined || table === undefined || range === undefined || look.strokeWidth <= 0;

  if (holdsNoNeed) return;

  const limit = outlineLimitOf(table, look.size) ?? 0;

  if (look.strokeWidth <= limit) return;

  const needed = neededRangeOf(look.strokeWidth, look.size, table);

  if ((worst.get(font)?.needed ?? 0) >= needed) return;

  worst.set(font, {
    font,
    range,
    needed,
    style: name,
    strokeWidth: look.strokeWidth,
    size: look.size
  });
}

/**
 * Notes the outline of one look against each font it names: its `font`, `bold` and `italic`. A font named twice adds
 * nothing the second time: the need of one look against one font is the same.
 *
 * @param ctx - Domain context of the text plugin.
 * @param worst - The widest need per font so far.
 * @param name - The style name.
 * @param look - The style, or its bold look.
 */
function noteOutlines(
  ctx: TextCtx,
  worst: Map<string, OutlineNeed>,
  name: string,
  look: TextStyle
): void {
  noteOutline(ctx, worst, name, look, look.font);
  noteOutline(ctx, worst, name, look, look.bold);
  noteOutline(ctx, worst, name, look, look.italic);
}

/**
 * Warns once per font whose distance field cannot hold the outline of a registered style or of its bold look, those
 * runs drawing their outline in copies: names the range the font needs at export, for the style that needs the most.
 * A font without a distance field, or whose table has not arrived, is not named. Called where names and tables are in
 * hand, beside `warnBlurs`, never in a draw.
 *
 * @param ctx - Domain context of the text plugin.
 */
export function warnOutlines(ctx: TextCtx): void {
  const worst = new Map<string, OutlineNeed>();

  for (const [name, style] of ctx.state.styles) {
    const bold = ctx.state.looks.get(style);

    noteOutlines(ctx, worst, name, style);
    if (bold !== undefined) noteOutlines(ctx, worst, name, bold);
  }

  for (const [font, need] of worst) {
    warnOnce(ctx, `outline:${font}`, "text: outline beyond the font", need);
  }
}
