/**
 * @file assets packer, build time — the layout of a compressed atlas page (F275): every frame has a cell of whole ASTC
 * blocks of its own, so the blocks of a frame depend on the frame alone, wherever it lies and whatever lies beside it.
 * Taking a picture off the page changes no other picture. Pure over sizes and pixels.
 */
import { MaxRectsBin, MaxRectsPacker, type Rectangle } from "maxrects-packer";
import type { PagePart } from "./encode";
import { type Boxed, EXTRUDE, framesOf, type LayoutPage, PAGE_SIZE, packingOrder } from "./layout";
import { pad4 } from "./marked";

/** Bytes per pixel. */
const CHANNELS = 4;

/** A cell of the packer, with the member it holds. */
type CellRect = Rectangle & { data: Boxed };

/**
 * The side of a frame's cell: the frame and its ring, rounded up to whole blocks.
 *
 * @param side - A side of the frame.
 * @returns The side of the cell.
 * @example
 * ```ts
 * cellSide(37); // 40: 37 + 2, up to a multiple of 4
 * ```
 */
function cellSide(side: number): number {
  return pad4(side + EXTRUDE * 2);
}

/**
 * Lays the members of a compressed group out in cells, side by side on pages of at most `PAGE_SIZE`; every frame lies
 * one pixel inside its cell. A cell always fits: `LOOSE_SIDE` keeps larger pictures off the pages.
 *
 * @param members - The textures, with the sizes that go on the page.
 * @returns The pages, their sides multiples of 4.
 * @example
 * ```ts
 * layoutCells([{ key: "ui.a", width: 37, height: 29 }]);
 * // [{ width: 40, height: 32, frames: [{ key: "ui.a", x: 1, y: 1, width: 37, height: 29 }] }]
 * ```
 */
export function layoutCells(members: readonly Boxed[]): LayoutPage[] {
  const packer = new MaxRectsPacker<CellRect>(PAGE_SIZE, PAGE_SIZE, 0, {
    smart: true,
    pot: false,
    square: false,
    allowRotation: false,
    border: 0
  });

  for (const member of members.toSorted(packingOrder)) {
    packer.add(cellSide(member.width), cellSide(member.height), member);
  }

  return packer.bins
    .filter(bin => bin instanceof MaxRectsBin && bin.rects.length > 0)
    .map(bin => ({
      width: pad4(bin.width),
      height: pad4(bin.height),
      frames: framesOf(
        bin.rects.map(rect => ({
          x: rect.x + EXTRUDE,
          y: rect.y + EXTRUDE,
          width: rect.data.width,
          height: rect.data.height,
          data: { key: rect.data.key, trim: rect.data.trim, shrunk: rect.data.shrunk }
        }))
      )
    }));
}

/**
 * Composes a compressed page: every texture on its place, and its whole cell filled with its nearest pixel.
 *
 * @param width - Width of the page.
 * @param height - Height of the page.
 * @param parts - The textures and their places.
 * @returns The RGBA pixels of the page.
 * @example
 * ```ts
 * // One red pixel fills its 4×4 cell.
 * composeCells(4, 4, [{ pixels: { width: 1, height: 1, data: Uint8Array.of(255, 0, 0, 255) }, x: 1, y: 1 }])[0]; // 255
 * ```
 */
export function composeCells(
  width: number,
  height: number,
  parts: readonly PagePart[]
): Uint8Array {
  const page = new Uint8Array(width * height * CHANNELS);

  for (const { pixels, x, y } of parts) {
    const left = x - EXTRUDE;
    const top = y - EXTRUDE;

    for (let row = 0; row < cellSide(pixels.height); row += 1) {
      const fromRow = Math.min(Math.max(row - EXTRUDE, 0), pixels.height - 1);

      for (let column = 0; column < cellSide(pixels.width); column += 1) {
        const fromColumn = Math.min(Math.max(column - EXTRUDE, 0), pixels.width - 1);
        const from = (fromRow * pixels.width + fromColumn) * CHANNELS;

        page.set(
          pixels.data.subarray(from, from + CHANNELS),
          ((top + row) * width + left + column) * CHANNELS
        );
      }
    }
  }

  return page;
}
