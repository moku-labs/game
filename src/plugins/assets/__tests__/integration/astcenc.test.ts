import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createAstcenc, findAstcenc, isExecutableFile, runProcess } from "../../scan/pack/astc";
import { composeCells, layoutCells } from "../../scan/pack/cells";
import { loadEncoder, type Pixels } from "../../scan/pack/encode";

// ---------------------------------------------------------------------------
// T13 of change 2026-11-29-astc-large-art: the real ARM astcenc, found through the real lookup. An 8×8 picture, red
// on top and blue below, is encoded as the pack encodes a level; its first blocks must be the red ones (rows
// top-down, as WebGPU uploads them), and astcenc's own decode of the blocks must give red on top. Skipped with the
// reason "astcenc not found" when it is not on PATH, except under MOKU_ASTCENC_REQUIRED=1 (the CI job `astc`).
// ---------------------------------------------------------------------------

/** The encoder on this machine, or `undefined`. */
const binary = findAstcenc(process.env.PATH, isExecutableFile);

/** Set by the CI job `astc` only: there a missing encoder is a failure, not a skip. */
const required = process.env.MOKU_ASTCENC_REQUIRED === "1";

/** The red and the blue of the picture. */
const RED = [255, 0, 0, 255];
const BLUE = [0, 0, 255, 255];

/**
 * Draws the 8×8 picture: the top four rows red, the bottom four blue.
 *
 * @returns Its pixels.
 */
function redOverBlue(): Pixels {
  const data = new Uint8Array(8 * 8 * 4);

  for (let row = 0; row < 8; row += 1) {
    for (let column = 0; column < 8; column += 1)
      data.set(row < 4 ? RED : BLUE, (row * 8 + column) * 4);
  }

  return { width: 8, height: 8, data };
}

/**
 * Reads the colour of a void-extent block (a block of one colour), as four 16-bit channels.
 *
 * @param blocks - The blocks of the level.
 * @param index - Which block.
 * @returns Red, green, blue and alpha, 0 to 65535.
 */
function solidColour(blocks: Uint8Array, index: number): number[] {
  const view = new DataView(blocks.buffer, blocks.byteOffset + index * 16, 16);

  return [
    view.getUint16(8, true),
    view.getUint16(10, true),
    view.getUint16(12, true),
    view.getUint16(14, true)
  ];
}

describe("T13: the real astcenc", () => {
  // Bug caught: the blocks go to the KTX2 bottom-up (as the ImageIO spike found for ImageIO), so every ASTC picture
  // is drawn upside down on the phone.
  it("encodes an 8×8 red-over-blue picture with red in the first blocks, and decodes it back red on top", async ctx => {
    if (binary === undefined) {
      if (required) throw new Error("MOKU_ASTCENC_REQUIRED=1, but astcenc is not on PATH.");

      ctx.skip("astcenc not found");

      return;
    }

    const sharpEncoder = await loadEncoder();
    const astcenc = await createAstcenc(binary, runProcess, sharpEncoder.png, sharpEncoder.decode);
    const scratch = await mkdtemp(path.join(tmpdir(), "moku-astcenc-t13-"));

    try {
      const blocks = await astcenc.encode(redOverBlue());

      expect(blocks.length).toBe(64);
      expect(astcenc.version).toMatch(/^astcenc v\d+\.\d+/);
      // Blocks 0 and 1 are the top block row: red; 2 and 3 blue. One colour a block: astcenc writes void-extent blocks.
      expect([0, 1, 2, 3].map(index => solidColour(blocks, index))).toEqual([
        [65_535, 0, 0, 65_535],
        [65_535, 0, 0, 65_535],
        [0, 0, 65_535, 65_535],
        [0, 0, 65_535, 65_535]
      ]);

      // astcenc's own decode of the same blocks: red stays on top.
      const header = Uint8Array.of(0x13, 0xab, 0xa1, 0x5c, 4, 4, 1, 8, 0, 0, 8, 0, 0, 1, 0, 0);
      const astc = path.join(scratch, "level.astc");
      const back = path.join(scratch, "back.png");

      await writeFile(astc, new Uint8Array([...header, ...blocks]));

      const decoded = await runProcess(binary, ["-dl", astc, back, "-silent"]);

      expect(decoded.code).toBe(0);

      // F275: the encoder's own decode answers the same pixels, so a page is compared the right way up.
      const own = await astcenc.decode?.(blocks, 8, 8);

      expect(own?.data).toEqual(redOverBlue().data);

      const pixels = await sharpEncoder.decode(new Uint8Array(await readFile(back)));

      expect([...pixels.data.subarray(0, 4)]).toEqual(RED);
      expect([...pixels.data.subarray(7 * 8 * 4, 7 * 8 * 4 + 4)]).toEqual(BLUE);
    } finally {
      await astcenc.dispose();
      await rm(scratch, { recursive: true, force: true });
    }
  });
});

/** A picture of noise and soft alpha, the same for the same seed. */
function picture(seed: number, width: number, height: number): Pixels {
  const data = new Uint8Array(width * height * 4);
  let state = seed;

  for (let at = 0; at < data.length; at += 4) {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;

    const alpha = (state >>> 16) & 0xff;

    data.set(
      [(state >>> 8) & 0xff, (state >>> 20) & 0xff, (at * 7) & 0xff, alpha].map((value, channel) =>
        channel === 3 ? alpha : Math.round((value * alpha) / 255)
      ),
      at
    );
  }

  return { width, height, data };
}

describe("B2 of F275: the blocks of a frame depend on the frame alone", () => {
  // Bug caught: astcenc looks past a block (a filter, a rate control, the page size), and an `except` changes the
  // frames that stay.
  it("encodes the cell of a frame to the same bytes on other pages, places and beside other frames", async ctx => {
    if (binary === undefined) {
      if (required) throw new Error("MOKU_ASTCENC_REQUIRED=1, but astcenc is not on PATH.");

      ctx.skip("astcenc not found");

      return;
    }

    const encoder = await loadEncoder();
    const astcenc = await createAstcenc(binary, runProcess, encoder.png, encoder.decode);

    try {
      const frame = picture(7, 37, 29);
      const blocksOf = async (
        others: ReadonlyArray<readonly [number, number]>
      ): Promise<{ bytes: string; place: string }> => {
        const list = [
          { key: "ui.frame", pixels: frame },
          ...others.map(([width, height], at) => ({
            key: `ui.other-${at}`,
            pixels: picture(100 + at + others.length, width, height)
          }))
        ];
        const [page] = layoutCells(
          list.map(({ key, pixels }) => ({ key, width: pixels.width, height: pixels.height }))
        );
        const at = page?.frames.find(entry => entry.key === "ui.frame");

        if (page === undefined || at === undefined) throw new Error("no page");

        const data = composeCells(
          page.width,
          page.height,
          page.frames.flatMap(entry => {
            const found = list.find(({ key }) => key === entry.key);

            return found === undefined ? [] : [{ pixels: found.pixels, x: entry.x, y: entry.y }];
          })
        );
        const blocks = await astcenc.encode({ width: page.width, height: page.height, data });
        const columns = page.width / 4;
        const own: number[] = [];

        for (let row = 0; row < Math.ceil((frame.height + 2) / 4); row += 1) {
          const from = (((at.y - 1) / 4 + row) * columns + (at.x - 1) / 4) * 16;

          own.push(...blocks.subarray(from, from + Math.ceil((frame.width + 2) / 4) * 16));
        }

        return {
          bytes: Buffer.from(own).toString("base64"),
          place: `${at.x},${at.y} of ${page.width}×${page.height}`
        };
      };
      const pages = [
        await blocksOf([]),
        await blocksOf([
          [300, 200],
          [90, 400]
        ]),
        await blocksOf([
          [61, 33],
          [35, 35],
          [11, 90],
          [200, 12]
        ]),
        await blocksOf(Array.from({ length: 30 }, (_, at) => [20 + at * 3, 70 - at] as const))
      ];

      expect(new Set(pages.map(page => page.place)).size).toBeGreaterThan(2);
      expect(new Set(pages.map(page => page.bytes)).size).toBe(1);
    } finally {
      await astcenc.dispose();
    }
  });
});
