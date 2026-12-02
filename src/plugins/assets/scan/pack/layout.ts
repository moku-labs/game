/**
 * @file assets packer, build time — where each texture of an atlas group lies on its pages. Pure
 * over sizes: `maxrects-packer` places rectangles, nothing here reads a pixel. This is the one
 * file that imports `maxrects-packer` (lint rule L11); its version decides the layout, so the
 * package is pinned and the cache key carries it.
 */
import { MaxRectsBin, MaxRectsPacker, type Rectangle } from "maxrects-packer";
import type { Group, Sized } from "./groups";

/** The largest page, in pixels per side. A page is only as large as its content. */
export const PAGE_SIZE = 2048;

/** Transparent pixels between two frames. */
export const PADDING = 2;

/** Transparent pixels between a frame and the edge of its page. */
export const BORDER = 2;

/**
 * Pixels each frame's edge is copied out into its padding (F105): bilinear sampling at a fractional place reads half a
 * texel past the frame, which must be the frame's own edge, never the page's clear padding. One pixel each side keeps
 * two neighbours `PADDING` apart from writing over each other.
 */
export const EXTRUDE = 1;

/**
 * Where a frame lies inside its original image, when the original was trimmed (F198). All four
 * fields go together; a frame without them is the whole image.
 */
export type Trim = { offsetX: number; offsetY: number; origWidth: number; origHeight: number };

/**
 * What a shrunk frame holds, in source px: the trimmed cut, or the whole image of an untrimmed
 * member. A frame that was not shrunk has none.
 */
export type SourceSize = { sourceWidth: number; sourceHeight: number };

/**
 * Where one texture lies on its page, in page pixels, where it lay in its original if trimmed, and
 * what it holds in source px if shrunk.
 */
export type LayoutFrame = {
  key: string;
  x: number;
  y: number;
  width: number;
  height: number;
  offsetX?: number;
  offsetY?: number;
  origWidth?: number;
  origHeight?: number;
  sourceWidth?: number;
  sourceHeight?: number;
};

/** One page of an atlas group: its size and its frames, sorted by key. */
export type LayoutPage = { width: number; height: number; frames: readonly LayoutFrame[] };

/**
 * A member of a layout: its key and the size of what goes on the page (the cut, when it was
 * trimmed, resized when it was shrunk). `trim` says where the cut lay in its original, `shrunk`
 * what the frame holds in source px.
 */
export type Boxed = Sized & { trim?: Trim; shrunk?: SourceSize };

/** The pages of one group and one sentence per texture or rule the packing broke. */
export type Layout = { pages: readonly LayoutPage[]; problems: readonly string[] };

/** A frame the packer placed: where it lies, and the key of its texture, its trim and its source size. */
export type Placed = {
  x: number;
  y: number;
  width: number;
  height: number;
  data: { key: string; trim: Trim | undefined; shrunk: SourceSize | undefined };
};

/** A rectangle of the packer that carries them. */
type KeyedRect = Rectangle & Placed;

/**
 * The size `maxrects-packer` is given (F188). It lets a bin grow to its size plus the padding, so a
 * packer of `PAGE_SIZE` wrote 2050 px pages; one of `PAGE_SIZE - PADDING` never passes `PAGE_SIZE`.
 */
export const PACKER_SIZE = PAGE_SIZE - PADDING;

/** The largest side of a frame a page holds, inside its border: 2042 px. */
const ROOM = PACKER_SIZE - BORDER * 2;

/**
 * Tells whether a member fits a page: both sides at most `ROOM`.
 *
 * @param member - The member.
 * @returns True when a page holds it with its border.
 * @example
 * ```ts
 * fitsPage({ key: "ui.dot", width: 8, height: 8 }); // true
 * fitsPage({ key: "ui.sky", width: 4096, height: 64 }); // false
 * ```
 */
function fitsPage(member: Sized): boolean {
  return member.width <= ROOM && member.height <= ROOM;
}

/**
 * Compares two members the way the packer likes them: the longest side first, a larger area
 * next, the key last, so the same members give the same layout in any input order.
 *
 * @param left - One member.
 * @param right - Another member.
 * @returns The sort order.
 */
export function packingOrder(left: Sized, right: Sized): number {
  return (
    Math.max(right.width, right.height) - Math.max(left.width, left.height) ||
    right.width * right.height - left.width * left.height ||
    left.key.localeCompare(right.key)
  );
}

/**
 * Compares two members by key.
 *
 * @param left - One member.
 * @param right - Another member.
 * @returns The sort order.
 */
function byKey(left: Sized, right: Sized): number {
  return left.key.localeCompare(right.key);
}

/**
 * Reads the frames of one bin of the packer, sorted by key.
 *
 * @param rects - The rectangles the packer placed on the bin.
 * @returns The frames.
 */
export function framesOf(rects: readonly Placed[]): LayoutFrame[] {
  return rects
    .map(rect => ({
      key: rect.data.key,
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
      ...rect.data.trim,
      ...rect.data.shrunk
    }))
    .toSorted((left, right) => left.key.localeCompare(right.key));
}

/**
 * Names every texture that fits no page, one sentence each, sorted by key.
 *
 * @param members - The textures that do not fit.
 * @returns One problem per texture that is too large.
 * @example
 * ```ts
 * unfitProblems([{ key: "ui.sky", width: 4096, height: 64 }]); // ['the texture "ui.sky" (4096×64) fits no 2048×2048 page with its 2 px border and 2 px padding.']
 * ```
 */
function unfitProblems(members: readonly Sized[]): string[] {
  return members
    .toSorted(byKey)
    .map(
      member =>
        `the texture "${member.key}" (${member.width}×${member.height}) fits no ` +
        `${PAGE_SIZE}×${PAGE_SIZE} page with its ${BORDER} px border and ${PADDING} px padding.`
    );
}

/**
 * Lays the members of one atlas group out on pages of at most `PAGE_SIZE` pixels per side:
 * `PADDING` pixels between frames and a `BORDER` at the page edge, never rotated, so every frame
 * keeps the size of its cut and a nine-slice (never trimmed) keeps its borders. A member that fits
 * no page is a problem naming its key, in any group, never a silent drop: the groups keep a
 * texture that large out of a `main` group (`LOOSE_SIDE`), and an `fx` texture loose would sample
 * the wrong page in silence. An `fx` group that needs more than one page is a problem naming the
 * bundle and the count, because a particle emitter binds one page.
 *
 * @param bundle - Name of the bundle, for the messages.
 * @param group - The atlas group.
 * @param members - Its textures, with the sizes that go on the page.
 * @returns The pages and the problems.
 * @example
 * ```ts
 * layoutGroup("ui", "fx", [{ key: "ui.fx-a", width: 32, height: 32 }, { key: "ui.fx-sky", width: 4096, height: 64 }]).problems; // ['the texture "ui.fx-sky" (4096×64) fits no 2048×2048 page with its 2 px border and 2 px padding.']
 * ```
 */
export function layoutGroup(bundle: string, group: Group, members: readonly Boxed[]): Layout {
  const problems = unfitProblems(members.filter(entry => !fitsPage(entry)));

  // The rest goes to the packer in a fixed order, so the same members give the same layout.
  const packer = new MaxRectsPacker<KeyedRect>(PACKER_SIZE, PACKER_SIZE, PADDING, {
    smart: true,
    pot: false,
    square: false,
    allowRotation: false,
    border: BORDER
  });

  for (const member of members.filter(entry => fitsPage(entry)).toSorted(packingOrder)) {
    packer.add(member.width, member.height, {
      key: member.key,
      trim: member.trim,
      shrunk: member.shrunk
    });
  }

  // Every bin that holds a frame becomes a page.
  const pages = packer.bins
    .filter(bin => bin instanceof MaxRectsBin && bin.rects.length > 0)
    .map(bin => ({ width: bin.width, height: bin.height, frames: framesOf(bin.rects) }));

  // A particle emitter binds one page, so an fx group must fit on one.
  if (group === "fx" && pages.length > 1) {
    problems.push(
      `the fx textures of bundle "${bundle}" need ${pages.length} pages; a particle emitter ` +
        "binds one. Make them smaller, or move some to another bundle."
    );
  }

  return { pages, problems };
}
