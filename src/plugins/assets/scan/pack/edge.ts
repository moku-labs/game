/**
 * @file assets packer, build time — how much worse one copy of an atlas frame is than its source at the soft edge (the
 * metric of F275, the one the 132 pages of a real game were measured by). Pure over premultiplied pixels.
 */
import type { Pixels } from "./encode";
import type { LayoutFrame } from "./layout";

/** The greys a frame is laid over, so an error of alpha shows on at least one. */
const GREYS = [244, 24] as const;

/** A pixel is of the edge while its source alpha is above 0 and below this. */
const OPAQUE_FROM = 247;

/** Bytes per pixel. */
const CHANNELS = 4;

/** The colour channels of a pixel, and where its alpha lies after them. */
const COLOURS = 3;

/** The largest value of one channel. */
const MAX_CHANNEL = 255;

/** A rectangle of a page. */
type Frame = { x: number; y: number; width: number; height: number };

/**
 * The absolute error of one pixel laid over one grey, summed over its three colour channels.
 *
 * @param original - The premultiplied source.
 * @param from - Where the pixel starts in it.
 * @param other - The premultiplied copy.
 * @param at - Where the pixel starts in it.
 * @param grey - The grey below.
 * @returns The sum of the three errors.
 */
function pixelError(
  original: Uint8Array,
  from: number,
  other: Uint8Array,
  at: number,
  grey: number
): number {
  const below =
    (grey * ((original[from + COLOURS] ?? 0) - (other[at + COLOURS] ?? 0))) / MAX_CHANNEL;
  let error = 0;

  for (let channel = 0; channel < COLOURS; channel += 1) {
    error += Math.abs((other[at + channel] ?? 0) - (original[from + channel] ?? 0) + below);
  }

  return error;
}

/**
 * The error of a copy at the soft edge of one frame: over greys 244 and 24, the mean absolute error of the colour
 * channels over the pixels whose source alpha is above 0 and below 247; the worse of the two greys.
 *
 * @param original - The page, premultiplied.
 * @param other - A copy of it, premultiplied; it may be padded to a larger size.
 * @param frame - The frame on both.
 * @returns The error in 0–255, or `undefined` for a frame without such a pixel.
 * @example
 * ```ts
 * const one = { width: 1, height: 1, data: Uint8Array.of(100, 100, 100, 100) };
 * const two = { width: 1, height: 1, data: Uint8Array.of(106, 100, 100, 100) };
 * edgeError(one, two, { x: 0, y: 0, width: 1, height: 1 }); // 2
 * ```
 */
export function edgeError(original: Pixels, other: Pixels, frame: Frame): number | undefined {
  const sums = GREYS.map(() => 0);
  let count = 0;

  for (let y = frame.y; y < frame.y + frame.height; y += 1) {
    for (let x = frame.x; x < frame.x + frame.width; x += 1) {
      const from = (y * original.width + x) * CHANNELS;
      const alpha = original.data[from + COLOURS] ?? 0;

      if (alpha === 0 || alpha >= OPAQUE_FROM) continue;

      const at = (y * other.width + x) * CHANNELS;

      count += 1;

      for (const [index, grey] of GREYS.entries()) {
        sums[index] = (sums[index] ?? 0) + pixelError(original.data, from, other.data, at, grey);
      }
    }
  }

  return count === 0 ? undefined : Math.max(...sums) / (count * COLOURS);
}

/**
 * The edge errors of the frames of a page in one copy of it.
 *
 * @param frames - The frames of the page.
 * @param original - The page, premultiplied.
 * @param copy - The copy, premultiplied.
 * @returns One entry per frame with a soft edge.
 */
export function edgesOf(
  frames: readonly LayoutFrame[],
  original: Pixels,
  copy: Pixels
): Array<{ key: string; edge: number }> {
  return frames.flatMap(frame => {
    const edge = edgeError(original, copy, frame);

    return edge === undefined ? [] : [{ key: frame.key, edge }];
  });
}
