import { describe, expect, it } from "vitest";
import { composeCells, layoutCells } from "../../scan/pack/cells";

// ---------------------------------------------------------------------------
// Change 2026-12-02-f275-astc-atlas, B2: the layout of a compressed page. Every frame has a cell of whole 4×4 blocks
// that holds its 1 px ring; a cell is filled by the nearest pixel of its frame, so no block holds two frames.
// ---------------------------------------------------------------------------

/** Members of the sizes given, keyed a, b, c… */
const members = (...sizes: ReadonlyArray<readonly [number, number]>) =>
  sizes.map(([width, height], index) => ({ key: `ui.m${index}`, width, height }));

/** The blocks a frame's cell covers: `column,row` of each. */
function blocksOf(frame: { x: number; y: number; width: number; height: number }): string[] {
  const blocks: string[] = [];
  const right = frame.x - 1 + Math.ceil((frame.width + 2) / 4) * 4;
  const bottom = frame.y - 1 + Math.ceil((frame.height + 2) / 4) * 4;

  for (let y = frame.y - 1; y < bottom; y += 4) {
    for (let x = frame.x - 1; x < right; x += 4) blocks.push(`${x / 4},${y / 4}`);
  }

  return blocks;
}

describe("layoutCells", () => {
  // Bug caught: two frames share a block, or a frame's ring lies in its neighbour's block.
  it("puts every frame one pixel inside a cell of whole blocks, no block in two cells", () => {
    const sizes = Array.from(
      { length: 60 },
      (_, at) => [7 + ((at * 13) % 90), 5 + ((at * 29) % 70)] as const
    );
    const [page, ...others] = layoutCells(members(...sizes));
    const all = (page?.frames ?? []).flatMap(frame => blocksOf(frame));

    expect(others).toEqual([]);
    expect(page?.frames).toHaveLength(60);
    expect(page?.frames.every(frame => frame.x % 4 === 1 && frame.y % 4 === 1)).toBe(true);
    expect(new Set(all).size).toBe(all.length);
    expect([(page?.width ?? 1) % 4, (page?.height ?? 1) % 4]).toEqual([0, 0]);
    expect(
      page?.frames.every(
        frame =>
          frame.x - 1 + Math.ceil((frame.width + 2) / 4) * 4 <= page.width &&
          frame.y - 1 + Math.ceil((frame.height + 2) / 4) * 4 <= page.height
      )
    ).toBe(true);
  });

  it("never passes 2048, and goes on to a second page", () => {
    const pages = layoutCells(members(...Array.from({ length: 8 }, () => [1018, 1018] as const)));

    expect(pages.map(page => page.frames.length)).toEqual([4, 4]);
    expect(pages.every(page => page.width <= 2048 && page.height <= 2048)).toBe(true);
  });

  it("gives one layout for any order, and keeps the trim and the source size", () => {
    const trim = { offsetX: 1, offsetY: 2, origWidth: 40, origHeight: 50 };
    const list = [
      { key: "ui.b", width: 30, height: 20, trim },
      { key: "ui.a", width: 30, height: 20, shrunk: { sourceWidth: 60, sourceHeight: 40 } }
    ];

    expect(layoutCells(list)).toEqual(layoutCells(list.toReversed()));
    expect(
      layoutCells(list)[0]?.frames.map(frame => [frame.key, frame.origWidth, frame.sourceWidth])
    ).toEqual([
      ["ui.a", undefined, 60],
      ["ui.b", 40, undefined]
    ]);
  });
});

describe("composeCells", () => {
  // Bug caught: the rest of a cell stays clear, so the blocks at a frame's edge mix its colour with nothing.
  it("fills the whole cell with the nearest pixel of its frame", () => {
    const red = [255, 0, 0, 255];
    const blue = [0, 0, 255, 255];
    const data = composeCells(8, 4, [
      { pixels: { width: 2, height: 1, data: Uint8Array.from([...red, ...blue]) }, x: 1, y: 1 }
    ]);
    const at = (x: number, y: number): number[] => [
      ...data.subarray((y * 8 + x) * 4, (y * 8 + x) * 4 + 4)
    ];

    for (let y = 0; y < 4; y += 1) {
      expect([0, 1, 2, 3].map(x => at(x, y))).toEqual([red, red, blue, blue]);
      expect(at(4, y)).toEqual([0, 0, 0, 0]);
    }
  });
});
