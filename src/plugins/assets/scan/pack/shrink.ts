/**
 * @file assets packer, build time — the size a picture is packed at (R1, R2 of the drawn size).
 * Pure over the scanned entry and the density: `scaleOf` says how much smaller, `targetOf` gives
 * the pixel size. Nothing here reads a pixel.
 */
import type { ManifestFile } from "../../types";
import { groupOf } from "./groups";

/**
 * A picture shrinks only when its scale is at most this. Above it the resample would save under
 * about a tenth of the pixels and cost sharpness for nothing.
 */
export const SHRINK_AT = 0.95;

/**
 * A scale, or the inverse of one, is rounded to this many parts of 1 (6 decimals) wherever it is
 * compared or keyed: the cache key of a member and the margin a cut keeps. It keeps a float such as
 * `1 / 0.3333333` from landing on the wrong side of a whole number.
 */
export const SCALE_PARTS = 1_000_000;

/** What the scale of a texture reads of its scanned entry. */
type Drawable = Pick<ManifestFile, "key" | "width" | "height" | "mips" | "drawn">;

/**
 * Works out how much smaller a texture is packed: `drawn × density / max(width, height)`, when
 * that is at most `SHRINK_AT`; else 1. Never above 1. No density, no `drawn`, an empty image or a
 * texture of the `fx` group (a particle emitter sizes by the texture) keeps 1.
 *
 * @param file - The texture of the scan.
 * @param density - Canvas px a unit the pack is made for, or `undefined`.
 * @returns The scale, 1 for a texture packed at its source size.
 * @example
 * ```ts
 * scaleOf({ key: "ui.room", width: 1024, height: 768, drawn: 128 }, 3); // 0.375
 * ```
 */
export function scaleOf(file: Drawable, density: number | undefined): number {
  const longer = Math.max(file.width, file.height);

  if (density === undefined || file.drawn === undefined || longer <= 0) return 1;
  if (groupOf(file) === "fx") return 1;

  const scale = (file.drawn * density) / longer;

  return scale <= SHRINK_AT ? scale : 1;
}

/**
 * Scales a size: each side rounded, never below 1 px.
 *
 * @param width - Width in source px.
 * @param height - Height in source px.
 * @param scale - The scale of `scaleOf`.
 * @returns The size the picture is packed at.
 * @example
 * ```ts
 * targetOf(1024, 768, 0.375); // { width: 384, height: 288 }
 * ```
 */
export function targetOf(
  width: number,
  height: number,
  scale: number
): { width: number; height: number } {
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale))
  };
}
