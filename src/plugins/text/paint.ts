/**
 * @file text plugin — the paints of the gradient looks: which runs the renderer paints instead of filling with one
 * colour, and the one paint object a look's copies share. Pure over the plugin state: no Pixi.
 */
import type { SdfPaint } from "../renderer/host/sdf-batcher";
import { fontOfRun } from "./lines";
import type { TextCtx, TextGradient, TextRun, TextStyle } from "./types";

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

  const known = ctx.state.paints.get(look)?.fill;

  if (known !== undefined) return known;

  const fill: SdfPaint = { stops: stopsOf(look.gradient) };

  ctx.state.paints.set(look, { fill });

  return fill;
}
