/**
 * @file text plugin — the paints of the looks with a gradient or a soft shadow: which runs the renderer paints instead
 * of filling with one colour, which shadows it softens, and the one paint object a look's copies share. Also the
 * warning of a blur no font can hold. Pure over the plugin state: no Pixi.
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
