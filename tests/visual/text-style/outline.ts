/**
 * @file The outline scenes of the text-style browser leg (F-TEXT-OUTLINE): labels of two fixture fonts of the same face
 * (Montserrat ExtraBold, `.fnt` size 48), one exported with a distance range of 20, which holds an outline as one glyph
 * layer whose edge the SDF batcher pushes out, and one with the range of 6 the games ship, whose small labels fall back
 * to the 8 copies. A white fill with a purple outline on a light yellow ground: three colours no two of which are on a
 * line, so every pixel splits into its share of ground, outline and fill. Read in real pixels: the outline is there, its
 * outer edge is anti-aliased and straight, its ring is as wide as `strokeWidth`, the copies of the other font as wide;
 * an outlined page draws as often as a plain one; the range-6 label is drawn in copies and its font warned about once.
 */
import { defineTextStyles, Shape, Transform } from "../../../src/index";
import type { Box, Node, PageReads, Scene, SceneTools } from "./scene";
import { WHITE } from "./scene";

/** The fixture fonts, as the page's manifest names them. */
export const OUTLINE_FONTS = {
  r20: "ui.font-outline-r20",
  r6: "ui.font-outline-r6"
} as const;

/** A fixture font of the scenes. */
type Font = keyof typeof OUTLINE_FONTS;

const FONTS = ["r20", "r6"] as const satisfies readonly Font[];

/** The ground, the outline and the fill of the white labels. */
const GROUND = 0xf0_e0_90;
const STROKE = 0x65_3c_83;
const FILL = WHITE;

/** The fill of the dark labels, outlined in white. */
const DARK = 0x3a_20_10;

/** The sizes and the widths of the small labels. */
const SMALL_SIZES = [12, 13, 14, 15] as const;
const SMALL_WIDTHS = [1.5, 2] as const;

/** The widths of the big labels, and their size: the `.fnt` size, so a font px is a text px. */
const BIG = 48;
const BIG_WIDTHS = [2, 3, 4] as const;

/** Where the small labels stand: the left of each font's column, the first row and the step down. */
const COLUMN = { r20: 12, r6: 248 } as const;
const ROW_TOP = 12;
const ROW_STEP = 30;

/** How far the second label of a row stands from the first. */
const SECOND = 130;

/** The words of the small labels. */
const WORDS = ["201/300", "×12"] as const;

/** How far a ring may be off `strokeWidth × resolution`, device px. */
const RING_SLACK = 1;

/** The fewest distinct levels the outer edge of a «/» takes between 10 % and 90 % of its step. */
const EDGE_LEVELS = 3;

/** How far the outer edge of a row may step back against its rows' direction before it counts, device px. */
const EDGE_WOBBLE = 0.05;

/** The share of outline a pixel needs to count as the outline's colour. */
const STROKE_SHARE = 0.75;

/** The least share of the copies' outline pixels the field outline of the same label must have. */
const FIELD_LEAST = 0.5;

/** The warning of a width the field of a font does not hold. */
const BEYOND = "text: outline beyond the font";

/**
 * The name of an outlined style.
 *
 * @param font - The fixture font.
 * @param size - The size.
 * @param width - The width of the outline; `"plain"` for none.
 * @returns The name.
 */
function styleName(font: Font, size: number, width: number | "plain"): string {
  return `o.${font}.${size}.${width}`;
}

/**
 * The styles of the outline scenes; the plain page leaves them out.
 *
 * @returns The styles.
 */
export function outlineStyles(): ReturnType<typeof defineTextStyles> {
  const entries = FONTS.flatMap(font => [
    ...SMALL_SIZES.flatMap(size => [
      [styleName(font, size, "plain"), { font: OUTLINE_FONTS[font], size, fill: FILL }] as const,
      ...SMALL_WIDTHS.map(
        width =>
          [
            styleName(font, size, width),
            { font: OUTLINE_FONTS[font], size, fill: FILL, stroke: STROKE, strokeWidth: width }
          ] as const
      )
    ]),
    ...BIG_WIDTHS.map(
      width =>
        [
          styleName(font, BIG, width),
          { font: OUTLINE_FONTS[font], size: BIG, fill: FILL, stroke: STROKE, strokeWidth: width }
        ] as const
    ),
    [
      `o.${font}.dark`,
      { font: OUTLINE_FONTS[font], size: 14, fill: DARK, stroke: WHITE, strokeWidth: 2 }
    ] as const
  ]);

  return defineTextStyles(Object.fromEntries(entries));
}

/**
 * The channels of a colour.
 *
 * @param color - The colour.
 * @returns Red, green and blue.
 * @example
 * ```ts
 * rgbOf(0x653c83); // [101, 60, 131]
 * ```
 */
function rgbOf(color: number): [number, number, number] {
  return [(color >> 16) & 255, (color >> 8) & 255, color & 255];
}

/** The three colours of a white label, and what splitting a pixel into them needs. */
const MIX = (() => {
  const ground = rgbOf(GROUND);
  const stroke = rgbOf(STROKE);
  const fill = rgbOf(FILL);
  const u = ground.map((value, at) => value - (fill[at] ?? 0));
  const v = stroke.map((value, at) => value - (fill[at] ?? 0));
  const dot = (one: readonly number[], other: readonly number[]): number =>
    one.reduce((sum, value, at) => sum + value * (other[at] ?? 0), 0);

  return { fill, u, v, uu: dot(u, u), vv: dot(v, v), uv: dot(u, v), dot };
})();

/** A pixel split into the ground, the outline and the fill: shares that add up to 1. */
type Shares = { ground: number; stroke: number; fill: number };

/**
 * Splits a pixel of a white label into its shares of ground, outline and fill, least squares over its channels.
 *
 * @param image - The capture.
 * @param x - Across, device px.
 * @param y - Down, device px.
 * @returns The shares; the outline's clamped to 0 to 1.
 */
function sharesAt(image: ImageData, x: number, y: number): Shares {
  const at = (y * image.width + x) * 4;
  const d = [0, 1, 2].map(channel => (image.data[at + channel] ?? 0) - (MIX.fill[channel] ?? 0));
  const ud = MIX.dot(MIX.u, d);
  const vd = MIX.dot(MIX.v, d);
  const det = MIX.uu * MIX.vv - MIX.uv * MIX.uv;
  const ground = (ud * MIX.vv - MIX.uv * vd) / det;
  const stroke = (MIX.uu * vd - MIX.uv * ud) / det;

  return {
    ground: Math.min(1, Math.max(0, ground)),
    stroke: Math.min(1, Math.max(0, stroke)),
    fill: Math.min(1, Math.max(0, 1 - ground - stroke))
  };
}

/**
 * The device px of a box, rounded in.
 *
 * @param box - The box, CSS px.
 * @param resolution - Device px per CSS px.
 * @returns Its left, top, right and bottom edges, the last two outside it.
 */
function deviceOf(
  box: Box,
  resolution: number
): { left: number; top: number; right: number; bottom: number } {
  return {
    left: Math.ceil(box.x * resolution),
    top: Math.ceil(box.y * resolution),
    right: Math.floor((box.x + box.w) * resolution),
    bottom: Math.floor((box.y + box.h) * resolution)
  };
}

/**
 * Counts the pixels of a box that are the outline's colour.
 *
 * @param image - The capture.
 * @param resolution - Its pixels per CSS px.
 * @param box - The box.
 * @returns How many.
 */
function strokePixels(image: ImageData, resolution: number, box: Box): number {
  const { left, top, right, bottom } = deviceOf(box, resolution);
  let count = 0;

  for (let y = top; y < bottom; y += 1) {
    for (let x = left; x < right; x += 1) {
      if (sharesAt(image, x, y).stroke > STROKE_SHARE) count += 1;
    }
  }

  return count;
}

/** The rows of a box that hold fill: the first and the last, device px; `undefined` for none. */
type FillRows = { first: number; last: number } | undefined;

/**
 * The first and the last row of a box with a pixel of fill.
 *
 * @param image - The capture.
 * @param resolution - Its pixels per CSS px.
 * @param box - The box.
 * @returns The rows.
 */
function fillRowsOf(image: ImageData, resolution: number, box: Box): FillRows {
  const { left, top, right, bottom } = deviceOf(box, resolution);
  let first = -1;
  let last = -1;

  for (let y = top; y < bottom; y += 1) {
    for (let x = left; x < right; x += 1) {
      if (sharesAt(image, x, y).fill > 0.9) {
        if (first === -1) first = y;
        last = y;
        break;
      }
    }
  }

  return first === -1 ? undefined : { first, last };
}

/**
 * The ring of the outline above and below the stem of a «1»: down the column with the most fill, the share of outline
 * of every pixel above the fill and below it, added up.
 *
 * @param image - The capture.
 * @param resolution - Its pixels per CSS px.
 * @param box - The box of the label.
 * @returns The two rings, device px; `NaN` when the box holds no fill.
 */
function ringsOf(
  image: ImageData,
  resolution: number,
  box: Box
): { top: number; bottom: number; column: number } {
  const { left, top, right, bottom } = deviceOf(box, resolution);
  let column = -1;
  let most = 0;

  for (let x = left; x < right; x += 1) {
    let count = 0;

    for (let y = top; y < bottom; y += 1) if (sharesAt(image, x, y).fill > 0.9) count += 1;
    if (count > most) {
      most = count;
      column = x;
    }
  }

  if (column === -1) return { top: Number.NaN, bottom: Number.NaN, column };

  const shares: Shares[] = [];

  for (let y = top; y < bottom; y += 1) shares.push(sharesAt(image, column, y));

  const first = shares.findIndex(share => share.fill > 0.9);
  const last = shares.findLastIndex(share => share.fill > 0.9);
  const sum = (from: number, to: number): number =>
    shares.slice(from, to).reduce((total, share) => total + share.stroke, 0);

  return { top: sum(0, first), bottom: sum(last + 1, shares.length), column };
}

/** What the outer edge of a «/» showed over its middle rows. */
type EdgeReading = {
  rows: number;
  /** Distinct green levels of the edge pixels between 10 % and 90 % of the step from the ground to the outline. */
  levels: number;
  /** The most edge pixels of one row. */
  widest: number;
  /** How often the edge's place turned back against its direction down the rows. */
  turns: number;
  /** How far the edge moved per row, device px, on average. */
  slope: number;
};

/**
 * Reads the left outer edge of a «/» over the middle two fifths of its rows: the pixels of the step from the ground to
 * the outline, and the place the step crosses half, between two pixels.
 *
 * @param image - The capture.
 * @param resolution - Its pixels per CSS px.
 * @param box - The box of the label.
 * @returns The reading; `undefined` when the box holds no fill.
 */
function edgeOf(image: ImageData, resolution: number, box: Box): EdgeReading | undefined {
  const rows = fillRowsOf(image, resolution, box);

  if (rows === undefined) return undefined;

  const { left, right } = deviceOf(box, resolution);
  const span = rows.last - rows.first;
  const levels = new Set<number>();
  const places: number[] = [];
  let widest = 0;

  for (let y = Math.round(rows.first + span * 0.3); y <= rows.first + span * 0.7; y += 1) {
    let before = 0;
    let edge = 0;

    for (let x = left; x < right; x += 1) {
      const covered = 1 - sharesAt(image, x, y).ground;

      if (covered > 0.1 && covered < 0.9) {
        levels.add(image.data[(y * image.width + x) * 4 + 1] ?? 0);
        edge += 1;
      }
      if (covered >= 0.5) {
        places.push(x - 1 + (0.5 - before) / Math.max(1e-6, covered - before));
        break;
      }
      before = covered;
    }

    widest = Math.max(widest, edge);
  }

  const steps = places.slice(1).map((place, at) => place - (places[at] ?? place));
  const direction = Math.sign(steps.reduce((sum, value) => sum + value, 0));
  const turns = steps.filter(value => value * direction < -EDGE_WOBBLE).length;

  return {
    rows: places.length,
    levels: levels.size,
    widest,
    turns,
    slope: steps.length === 0 ? 0 : ((places.at(-1) ?? 0) - (places[0] ?? 0)) / steps.length
  };
}

/** A big label of the measure scene. */
type BigLabel = {
  font: Font;
  text: "1" | "/";
  width: (typeof BIG_WIDTHS)[number];
  x: number;
  y: number;
};

/** The big labels that are read: a «1» for the ring, a «/» for the edge; range 6 holds 2.4 at 48 px. */
const BIG_LABELS: readonly BigLabel[] = [
  { font: "r20", text: "1", width: 2, x: 20, y: 10 },
  { font: "r20", text: "1", width: 4, x: 110, y: 10 },
  { font: "r20", text: "/", width: 2, x: 200, y: 10 },
  { font: "r20", text: "/", width: 4, x: 290, y: 10 },
  { font: "r6", text: "1", width: 2, x: 20, y: 100 },
  { font: "r6", text: "1", width: 3, x: 110, y: 100 },
  { font: "r6", text: "1", width: 4, x: 200, y: 100 },
  { font: "r6", text: "/", width: 4, x: 290, y: 100 },
  { font: "r6", text: "/", width: 2, x: 380, y: 100 }
];

/**
 * Tells whether a big label draws its outline from the field: its width within `0.4 × range` of the font at 48.
 *
 * @param label - The label.
 * @returns True for one layer, false for the copies.
 */
function isField(label: BigLabel): boolean {
  return label.width <= 0.4 * (label.font === "r20" ? 20 : 6);
}

/**
 * The box a big label is read in.
 *
 * @param label - The label.
 * @param label.x - Its left, CSS px.
 * @param label.y - Its top.
 * @returns The box, CSS px.
 */
function bigBox(label: { x: number; y: number }): Box {
  return { x: label.x - 12, y: label.y - 6, w: 88, h: 80 };
}

/**
 * The box a small label is read in.
 *
 * @param x - Its left, CSS px.
 * @param y - Its top.
 * @returns The box, CSS px.
 */
function smallBox(x: number, y: number): Box {
  return { x: x - 4, y: y - 4, w: SECOND - 10, h: ROW_STEP };
}

/**
 * The top of a row of small labels.
 *
 * @param row - The row: a size, then a width.
 * @returns CSS px.
 */
function rowTop(row: number): number {
  return ROW_TOP + row * ROW_STEP;
}

/**
 * Tells whether a ring is more than `RING_SLACK` off the width it should have; `NaN` always is.
 *
 * @param value - The ring, device px.
 * @param wanted - The width.
 * @returns True when it is off.
 * @example
 * ```ts
 * isOff(3.68, 4); // false
 * isOff(Number.NaN, 4); // true
 * ```
 */
function isOff(value: number, wanted: number): boolean {
  return Number.isNaN(value) || Math.abs(value - wanted) > RING_SLACK;
}

/**
 * The name of a big label in the leg's words.
 *
 * @param label - The label.
 * @returns The name.
 */
function bigName(label: BigLabel): string {
  return `${label.font} «${label.text}» w${label.width} (${isField(label) ? "field" : "copies"})`;
}

/**
 * Reads the ring of a big «1» against `strokeWidth × resolution`, at its top and at its bottom.
 *
 * @param image - The capture.
 * @param resolution - Its pixels per CSS px.
 * @param label - The label.
 * @param notes - Where the numbers go.
 * @returns The ring, the mean of the two, and the problems, in words.
 */
function readRing(
  image: ImageData,
  resolution: number,
  label: BigLabel,
  notes: string[]
): { ring: number; problems: string[] } {
  const ring = ringsOf(image, resolution, bigBox(label));
  const wanted = label.width * resolution;
  const name = bigName(label);

  notes.push(
    `${name}: ring top ${ring.top.toFixed(2)}, bottom ${ring.bottom.toFixed(2)} device px, wanted ${wanted}`
  );

  const problems = [
    ["top", ring.top],
    ["bottom", ring.bottom]
  ]
    .filter(([, value]) => isOff(Number(value), wanted))
    .map(
      ([side, value]) =>
        `${name}: a ring of ${Number(value).toFixed(2)} device px at the ${side}, not ${wanted}`
    );

  return { ring: (ring.top + ring.bottom) / 2, problems };
}

/**
 * Reads the outer edge of a big «/»: smooth and straight for the field of range 20; the others are only reported.
 *
 * @param image - The capture.
 * @param resolution - Its pixels per CSS px.
 * @param label - The label.
 * @param notes - Where the numbers go.
 * @returns The problems, in words.
 */
function readEdge(
  image: ImageData,
  resolution: number,
  label: BigLabel,
  notes: string[]
): string[] {
  const edge = edgeOf(image, resolution, bigBox(label));
  const name = bigName(label);

  if (edge === undefined) return [`${name}: no glyph`];

  notes.push(
    `${name}: edge over ${edge.rows} rows, ${edge.levels} levels in 10–90 %, up to ${edge.widest} px a row, ${edge.turns} turns, ${edge.slope.toFixed(3)} px a row`
  );

  const isRough = edge.levels < EDGE_LEVELS || edge.turns > 0 || edge.rows < 4;

  return label.font === "r20" && isRough
    ? [`${name}: an edge of ${edge.levels} levels and ${edge.turns} turns over ${edge.rows} rows`]
    : [];
}

/**
 * Reads the measure scene: the rings of every «1» against `strokeWidth`, the field's against the copies' of the same
 * width, and the outer edge of every «/».
 *
 * @param image - The capture.
 * @param resolution - Its pixels per CSS px.
 * @param notes - Where the numbers go.
 * @returns The problems, in words.
 */
function readBig(image: ImageData, resolution: number, notes: string[]): string[] {
  const problems: string[] = [];
  const rings = new Map<string, number>();

  for (const label of BIG_LABELS) {
    if (label.text === "1") {
      const read = readRing(image, resolution, label, notes);

      rings.set(`${label.font}.${label.width}`, read.ring);
      problems.push(...read.problems);
    } else problems.push(...readEdge(image, resolution, label, notes));
  }

  // The field's ring of width 4 against the copies' of the same width.
  const field = rings.get("r20.4") ?? Number.NaN;
  const copies = rings.get("r6.4") ?? Number.NaN;

  notes.push(`ring of width 4: field ${field.toFixed(2)}, copies ${copies.toFixed(2)} device px`);

  if (isOff(field, copies)) {
    problems.push(
      `a field ring of ${field.toFixed(2)} device px, the copies' ${copies.toFixed(2)}`
    );
  }

  return problems;
}

/**
 * The outline pixels of the two small labels of a font in a row.
 *
 * @param image - The capture.
 * @param resolution - Its pixels per CSS px.
 * @param font - The font.
 * @param y - The top of the row, CSS px.
 * @returns How many.
 */
function rowStrokePixels(image: ImageData, resolution: number, font: Font, y: number): number {
  return (
    strokePixels(image, resolution, smallBox(COLUMN[font], y)) +
    strokePixels(image, resolution, smallBox(COLUMN[font] + SECOND, y))
  );
}

/**
 * Reads the scene of small labels: every label of the range-20 font shows its outline, about as much of it as its twin
 * in copies.
 *
 * @param image - The capture.
 * @param resolution - Its pixels per CSS px.
 * @param notes - Where the numbers go.
 * @returns The problems, in words.
 */
function readSmall(image: ImageData, resolution: number, notes: string[]): string[] {
  const problems: string[] = [];
  const counts: string[] = [];

  for (const [sizeAt, size] of SMALL_SIZES.entries()) {
    for (const [widthAt, width] of SMALL_WIDTHS.entries()) {
      const y = rowTop(sizeAt * SMALL_WIDTHS.length + widthAt);
      const field = rowStrokePixels(image, resolution, "r20", y);
      const copies = rowStrokePixels(image, resolution, "r6", y);

      counts.push(`${size}/${width}: ${field} vs ${copies}`);

      if (field === 0 || field < copies * FIELD_LEAST) {
        problems.push(`size ${size}, width ${width}: ${field} outline px, ${copies} in copies`);
      }
    }
  }

  notes.push(`outline px, field vs copies, size/width: ${counts.join(", ")}`);

  return problems;
}

/**
 * The font a logged line names in its data.
 *
 * @param entry - The line.
 * @param entry.data - Its data.
 * @returns The font, or `undefined`.
 */
function fontOf(entry: { data?: unknown }): unknown {
  return typeof entry.data === "object" && entry.data !== null
    ? Reflect.get(entry.data, "font")
    : undefined;
}

/**
 * The paint a glyph layer was handed, read by the symbol's description: the page does not import the renderer.
 *
 * @param node - The layer.
 * @returns Its paint's outline, or `undefined`.
 */
function outlineOfLayer(node: Node | undefined): number | undefined {
  if (node === undefined) return undefined;

  const symbol = Object.getOwnPropertySymbols(node).find(
    key => key.description === "moku-sdf-paint"
  );
  const paint: unknown = symbol === undefined ? undefined : Reflect.get(node, symbol);

  return typeof paint === "object" && paint !== null ? Reflect.get(paint, "outline") : undefined;
}

/**
 * The scenes of the outline.
 *
 * @param tools - What spawns the labels of the page.
 * @param reads - What reads the stage and the log.
 * @returns The scenes.
 */
export function outlineScenes(tools: SceneTools, reads: PageReads): Scene[] {
  const { label, spawn } = tools;
  const ground = () => spawn(Transform({ x: 0, y: 0 }), Shape({ w: 480, h: 640, fill: GROUND }));
  const smallLabels = (plain: boolean) => {
    const entities = [ground()];

    for (const [sizeAt, size] of SMALL_SIZES.entries()) {
      for (const [widthAt, width] of SMALL_WIDTHS.entries()) {
        const y = rowTop(sizeAt * SMALL_WIDTHS.length + widthAt);

        for (const font of FONTS) {
          const style = styleName(font, size, plain ? "plain" : width);

          entities.push(
            label(WORDS[0], style, COLUMN[font], y),
            label(WORDS[1], style, COLUMN[font] + SECOND, y)
          );
        }
      }
    }

    const dark = rowTop(SMALL_SIZES.length * SMALL_WIDTHS.length);

    for (const font of FONTS) {
      const style = plain ? styleName(font, 14, "plain") : `o.${font}.dark`;

      entities.push(
        label(WORDS[0], style, COLUMN[font], dark),
        label(WORDS[1], style, COLUMN[font] + SECOND, dark)
      );
    }

    return entities;
  };
  // The rows of sizes 13 and 14 of each font's column.
  const cropTop = rowTop(2) - 6;
  const crops = FONTS.map(font => ({
    name: `${font}-13-14`,
    box: { x: COLUMN[font] - 6, y: cropTop, w: 232, h: rowTop(6) - cropTop }
  }));
  const bigNotes: string[] = [];
  const smallNotes: string[] = [];
  const layerNotes: string[] = [];
  const layers = {
    field: [] as number[],
    copies: [] as number[],
    paint: undefined as number | undefined
  };

  return [
    {
      name: "outline fixture labels plain",
      spawn: () => smallLabels(true)
    },
    {
      name: "outline small labels, field and copies",
      cross: true,
      drawsLike: "outline fixture labels plain",
      spawn: () => smallLabels(false),
      crops,
      check: (image, resolution) => {
        smallNotes.length = 0;

        return readSmall(image, resolution, smallNotes);
      },
      notes: () => smallNotes
    },
    {
      name: "outline at 48, measured",
      cross: true,
      spawn: () => [
        ground(),
        ...BIG_LABELS.map(big =>
          label(big.text, styleName(big.font, BIG, big.width), big.x, big.y)
        ),
        label("201/300", styleName("r20", BIG, 2), 20, 200),
        label("201/300", styleName("r6", BIG, 3), 20, 290),
        label("×12", styleName("r20", BIG, 4), 20, 380),
        label("×12", styleName("r6", BIG, 4), 220, 380)
      ],
      check: (image, resolution) => {
        bigNotes.length = 0;

        return readBig(image, resolution, bigNotes);
      },
      notes: () => bigNotes
    },
    {
      name: "outline layers and the warning",
      spawn: () => [
        ground(),
        label(WORDS[0], styleName("r20", 13, 2), 20, 20),
        label(WORDS[1], styleName("r6", 13, 2), 20, 60)
      ],
      prepare: () => {
        const field = reads.labelOf(WORDS[0]);
        const copies = reads.labelOf(WORDS[1]);

        layers.field = [field?.children?.length ?? -1];
        layers.copies = [copies?.children?.length ?? -1];
        layers.paint = outlineOfLayer(field?.children?.[0]);
      },
      check: () => {
        const problems: string[] = [];
        const warned = reads.trace().filter(entry => entry.event === BEYOND);
        const r6 = warned.filter(entry => fontOf(entry) === OUTLINE_FONTS.r6);
        const r20 = warned.filter(entry => fontOf(entry) === OUTLINE_FONTS.r20);

        layerNotes.splice(
          0,
          layerNotes.length,
          `range 20, 13 px, width 2: ${layers.field[0]} children, the first painted with outline ${layers.paint}`,
          `range 6, 13 px, width 2: ${layers.copies[0]} children`,
          `"${BEYOND}": ${r6.length} for range 6 ${JSON.stringify(r6.map(entry => entry.data))}, ${r20.length} for range 20, ${warned.length} in all`
        );

        if (layers.field[0] !== 2 || layers.paint !== 2) {
          problems.push(
            `range 20: ${layers.field[0]} children, outline ${layers.paint}; not 2 and 2`
          );
        }
        if (layers.copies[0] !== 9) problems.push(`range 6: ${layers.copies[0]} children, not 9`);
        if (r6.length !== 1 || r20.length > 0) {
          problems.push(`${r6.length} warnings for range 6, ${r20.length} for range 20`);
        }

        return problems;
      },
      notes: () => layerNotes
    }
  ];
}
