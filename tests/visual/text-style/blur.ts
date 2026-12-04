/**
 * @file The blur scenes of the text-style browser leg (F286): soft shadows of the shipped MSDF font, read in real
 * pixels. Most labels draw their shadow alone: the glyphs are the colour of the ground and the shadow falls beside them.
 * The font has a range of 6 at a size of 44, so a label of size 96 holds an edge 13.1 px wide, a blur of 10.5.
 */
import type { World } from "../../../src/index";
import { defineTextStyles, Glow, Shape, Transform } from "../../../src/index";
import { BODY, dusk, type Scene, type SceneTools, WHITE, write } from "./scene";

/** The size of a scene's big labels, and how wide their whole distance field is. */
const BIG = 96;
const FIELD = (6 * BIG) / 44;

/** How far beside its glyphs a lone shadow falls. */
const ASIDE = 220;

/** The edge of a shadow per px of blur: the ramp with the slope of CSS's Gaussian. */
const RAMP = 1.25;

/** The ground of the halo scene, and its glyphs. */
const NIGHT = 0x18_10_40;
const INK = 0x20_40_a0;

/** The sizes of the minified labels, and how far they are scaled down. */
const SMALL = [12, 16, 20] as const;
const FAR = [0.1, 0.25] as const;

/** A shadow that falls beside the glyphs, which are the colour of the ground. */
const lone = (size: number, blur: number, color = WHITE, ground = 0) => ({
  font: BODY,
  size,
  fill: ground,
  shadow: { color, dx: ASIDE, dy: 0, blur }
});

/**
 * The styles with a blur, and their hard twins; the plain page leaves them out.
 *
 * @returns The styles.
 */
export function blurStyles(): ReturnType<typeof defineTextStyles> {
  const small = SMALL.flatMap(size => [
    [`b.small.black.${size}`, lone(size, BLURS[0], 0, WHITE)] as const,
    [`b.wide.black.${size}`, lone(size, BLURS[1], 0, WHITE)] as const,
    [`b.hard.black.${size}`, lone(size, 0, 0, WHITE)] as const,
    [`b.small.white.${size}`, lone(size, BLURS[0])] as const,
    [`b.wide.white.${size}`, lone(size, BLURS[1])] as const,
    [`b.hard.white.${size}`, lone(size, 0)] as const
  ]);

  return defineTextStyles({
    "b.0": lone(BIG, 0),
    "b.3": lone(BIG, 3),
    "b.8": lone(BIG, 8),
    "b.20": lone(BIG, 20),
    "b.40": lone(BIG, 40),
    "b.48": lone(48, 4),
    "b.halo": {
      font: BODY,
      size: BIG,
      fill: INK,
      shadow: { color: WHITE, dx: 0, dy: 0, blur: 8 }
    },
    "b.halo.hard": { font: BODY, size: BIG, fill: INK, shadow: { color: WHITE, dx: 0, dy: 0 } },
    "b.moved": {
      font: BODY,
      size: BIG,
      fill: 0,
      shadow: { color: 0xff_80_00, dx: ASIDE, dy: 12, alpha: 0.5, blur: 4 }
    },
    "b.moved.hard": {
      font: BODY,
      size: BIG,
      fill: 0,
      shadow: { color: 0xff_80_00, dx: ASIDE, dy: 12, alpha: 0.5 }
    },
    "b.outline": {
      font: BODY,
      size: BIG,
      fill: WHITE,
      stroke: 0x30_50_c0,
      strokeWidth: 4,
      shadow: { color: 0xff_80_20, dx: 0, dy: 8, blur: 8 }
    },
    "b.outline.hard": {
      font: BODY,
      size: BIG,
      fill: WHITE,
      stroke: 0x30_50_c0,
      strokeWidth: 4,
      shadow: { color: 0xff_80_20, dx: 0, dy: 8 }
    },
    "b.gradient": {
      font: BODY,
      size: BIG,
      fill: 0xff_00_00,
      gradient: dusk,
      shadow: { color: 0x20_ff_20, dx: 0, dy: 0, blur: 8 }
    },
    "b.kept": {
      font: BODY,
      size: 48,
      fill: WHITE,
      shadow: { color: 0xff_80_20, dx: 3, dy: 4, alpha: 0.8, blur: 4 }
    },
    "b.draw": {
      font: BODY,
      size: 40,
      fill: WHITE,
      shadow: { color: 0xff_80_20, dx: 1, dy: 2, blur: 3 }
    },
    ...Object.fromEntries(small)
  });
}

/**
 * One channel of a pixel.
 *
 * @param image - The capture.
 * @param x - Across, device px.
 * @param y - Down, device px.
 * @param channel - 0 red, 1 green, 2 blue.
 * @returns 0 to 255; 0 outside the capture.
 */
function pixel(image: ImageData, x: number, y: number, channel = 0): number {
  return image.data[(Math.round(y) * image.width + Math.round(x)) * 4 + channel] ?? 0;
}

/**
 * The red of a row between two pixels.
 *
 * @param image - The capture.
 * @param x - Across, device px.
 * @param y - Down, device px.
 * @returns 0 to 255.
 */
function between(image: ImageData, x: number, y: number): number {
  const left = Math.floor(x);

  return pixel(image, left, y) + (pixel(image, left + 1, y) - pixel(image, left, y)) * (x - left);
}

/**
 * Tells whether a number is near another; `NaN` is near none.
 *
 * @param value - The number.
 * @param wanted - The other.
 * @param slack - How far it may be off.
 * @returns True when it is.
 */
function isNear(value: number, wanted: number, slack: number): boolean {
  return Math.abs(value - wanted) <= slack;
}

/**
 * Where a channel of a row first reaches a level from the left, between two pixels.
 *
 * @param image - The capture.
 * @param y - The row, device px.
 * @param from - Where the row starts, device px.
 * @param level - The level, 0 to 255.
 * @param channel - The channel.
 * @returns The place, device px; `NaN` when the row never reaches it.
 */
function crossing(image: ImageData, y: number, from: number, level: number, channel = 0): number {
  for (let x = Math.round(from) + 1; x < image.width; x += 1) {
    const before = pixel(image, x - 1, y, channel);
    const value = pixel(image, x, y, channel);

    if (value >= level) return x - 1 + (level - before) / Math.max(1, value - before);
  }

  return Number.NaN;
}

/**
 * How wide the edge of a white stem on black is, from its outer half: what a straight ramp with the slope between a
 * tenth and four tenths of white is wide. The stems of the font are thinner than a wide blur, so the inner half never
 * reaches white. Averaged down the stem, whose sides are wavy.
 *
 * @param image - The capture.
 * @param resolution - Its pixels per CSS px.
 * @param from - The first row and the last, CSS px.
 * @param to - The last row.
 * @param x - Where the rows start, CSS px.
 * @returns The width, CSS px.
 */
function edgeWidth(
  image: ImageData,
  resolution: number,
  from: number,
  to: number,
  x: number
): number {
  const widths: number[] = [];

  for (let row = from * resolution; row < to * resolution; row += 1) {
    const low = crossing(image, row, x * resolution, 255 * 0.1);
    const middle = crossing(image, row, x * resolution, 255 * 0.4);

    widths.push((middle - low) / 0.3 / resolution);
  }

  return widths.reduce((sum, width) => sum + width, 0) / widths.length;
}

/**
 * Holds an edge against the width it should have.
 *
 * @param name - The label.
 * @param width - How wide it is, CSS px.
 * @param wanted - How wide it should be.
 * @param slack - How far it may be off.
 * @returns The problem in words, or none.
 */
function widthProblem(name: string, width: number, wanted: number, slack: number): string[] {
  return isNear(width, wanted, slack)
    ? []
    : [`${name}: an edge of ${width.toFixed(2)} px, not ${wanted.toFixed(2)}`];
}

/** A box of a capture, CSS px. */
type Box = { x: number; y: number; w: number; h: number };

/**
 * Calls back with every pixel of a box.
 *
 * @param resolution - Pixels per CSS px.
 * @param box - The box.
 * @param visit - Called with the place of each pixel, device px.
 */
function eachPixel(resolution: number, box: Box, visit: (x: number, y: number) => void): void {
  for (let y = box.y * resolution; y < (box.y + box.h) * resolution; y += 1) {
    for (let x = box.x * resolution; x < (box.x + box.w) * resolution; x += 1) visit(x, y);
  }
}

/**
 * The pixels of a box that answer true.
 *
 * @param image - The capture.
 * @param resolution - Its pixels per CSS px.
 * @param box - The box.
 * @param test - Asked with red, green and blue.
 * @returns How many.
 */
function countOf(
  image: ImageData,
  resolution: number,
  box: Box,
  test: (red: number, green: number, blue: number) => boolean
): number {
  let count = 0;

  eachPixel(resolution, box, (x, y) => {
    if (test(pixel(image, x, y, 0), pixel(image, x, y, 1), pixel(image, x, y, 2))) count += 1;
  });

  return count;
}

/**
 * The brightest red of a box and the middle of its light, CSS px from its corner.
 *
 * @param image - The capture.
 * @param resolution - Its pixels per CSS px.
 * @param box - The box.
 * @returns The brightest red, green and blue, and the middle.
 */
function lightOf(
  image: ImageData,
  resolution: number,
  box: Box
): { red: number; green: number; blue: number; x: number; y: number } {
  const light = { red: 0, green: 0, blue: 0, x: 0, y: 0 };
  let sum = 0;

  eachPixel(resolution, box, (x, y) => {
    const red = pixel(image, x, y, 0);

    light.red = Math.max(light.red, red);
    light.green = Math.max(light.green, pixel(image, x, y, 1));
    light.blue = Math.max(light.blue, pixel(image, x, y, 2));
    light.x += red * x;
    light.y += red * y;
    sum += red;
  });

  light.x = light.x / Math.max(1, sum) / resolution - box.x;
  light.y = light.y / Math.max(1, sum) / resolution - box.y;

  return light;
}

/**
 * Compares two boxes of a capture pixel by pixel.
 *
 * @param image - The capture.
 * @param resolution - Its pixels per CSS px.
 * @param one - A box.
 * @param other - The corner of the other, of the same size.
 * @param other.x - Its left edge.
 * @param other.y - Its top edge.
 * @returns How far the first is at most brighter than the second, and darker, in the red channel.
 */
function against(
  image: ImageData,
  resolution: number,
  one: Box,
  other: { x: number; y: number }
): { brighter: number; darker: number } {
  let brighter = 0;
  let darker = 0;

  eachPixel(resolution, one, (x, y) => {
    const off =
      pixel(image, x, y) -
      pixel(image, x + (other.x - one.x) * resolution, y + (other.y - one.y) * resolution);

    brighter = Math.max(brighter, off);
    darker = Math.max(darker, -off);
  });

  return { brighter, darker };
}

/** The labels of the blur scene: the style, its blur, the edge it should have. */
const STEPS = [
  { style: "b.0", edge: undefined },
  { style: "b.3", edge: 3 * RAMP },
  { style: "b.8", edge: 8 * RAMP },
  { style: "b.20", edge: FIELD },
  { style: "b.40", edge: FIELD }
] as const;

/**
 * Reads the blur scene: the edge of every step, and the two beyond the limit equal.
 *
 * @param image - The capture.
 * @param resolution - Its pixels per CSS px.
 * @returns The problems, in words.
 */
function readSteps(image: ImageData, resolution: number): string[] {
  const problems: string[] = [];

  for (const [at, { style, edge }] of STEPS.entries()) {
    const width = edgeWidth(image, resolution, at * 120 + 30, at * 120 + 45, 20 + ASIDE - 16);

    // A hard edge is one device px; its gamma and the sampling widen it.
    if (edge === undefined) {
      if (Number.isNaN(width) || width > 2.2 / resolution)
        problems.push(`${style}: a hard edge of ${width.toFixed(2)} px`);
    } else problems.push(...widthProblem(style, width, edge, edge * 0.15));
  }

  const beyond = against(image, resolution, { x: 220, y: 360, w: 240, h: 118 }, { x: 220, y: 480 });

  if (beyond.brighter > 2 || beyond.darker > 2) {
    problems.push(`two blurs beyond the limit differ by ${beyond.brighter} and ${beyond.darker}`);
  }

  return problems;
}

/**
 * Reads the halo scene: white light outside the glyph, in the straight ramp, and none past it; no light around the hard
 * twin.
 *
 * @param image - The capture.
 * @param resolution - Its pixels per CSS px.
 * @returns The problems, in words.
 */
function readHalo(image: ImageData, resolution: number): string[] {
  const problems: string[] = [];
  const ground = NIGHT >> 16;

  for (const [distance, share] of [
    [1, 0.4],
    [2, 0.3],
    [3.5, 0.15],
    [9, 0]
  ] as const) {
    const softs: number[] = [];
    const hards: number[] = [];

    for (let row = 30 * resolution; row < 45 * resolution; row += 1) {
      const twin = row + 160 * resolution;
      // The left edge of the stem: half way from the ground to the ink of the hard twin's blue.
      const at = crossing(image, twin, 20 * resolution, 0x70, 2) - distance * resolution;

      softs.push(between(image, at, row));
      hards.push(between(image, at, twin));
    }

    const soft = softs.reduce((sum, value) => sum + value, 0) / softs.length;
    const hard = hards.reduce((sum, value) => sum + value, 0) / hards.length;
    const wanted = ground + (255 - ground) * share;

    if (!isNear(soft, wanted, 14)) {
      problems.push(`${distance} px outside: ${soft.toFixed(0)}, not ${wanted.toFixed(0)}`);
    }
    if (distance > 1 && !isNear(hard, ground, 2)) {
      problems.push(`${distance} px outside the hard twin: ${hard.toFixed(0)}`);
    }
  }

  return problems;
}

/**
 * Reads the offset scene: the colour of the shadow at its alpha, and the middle of its light where the hard twin's is.
 *
 * @param image - The capture.
 * @param resolution - Its pixels per CSS px.
 * @returns The problems, in words.
 */
function readMoved(image: ImageData, resolution: number): string[] {
  const soft = lightOf(image, resolution, { x: 220, y: 20, w: 240, h: 150 });
  const hard = lightOf(image, resolution, { x: 220, y: 180, w: 240, h: 150 });
  const problems: string[] = [];

  // Half of 0xff8000.
  if (Math.abs(soft.red - 128) > 4 || Math.abs(soft.green - 64) > 4 || soft.blue > 2) {
    problems.push(`the shadow is ${soft.red}, ${soft.green}, ${soft.blue} at its brightest`);
  }
  if (Math.abs(soft.x - hard.x) > 0.6 || Math.abs(soft.y - hard.y) > 0.6) {
    problems.push(
      `its middle is off by ${(soft.x - hard.x).toFixed(2)}, ${(soft.y - hard.y).toFixed(2)}`
    );
  }

  return problems;
}

/**
 * Tells whether a pixel of the outline scene is the faint edge of its shadow.
 *
 * @param red - Its red.
 * @param _green - Its green.
 * @param blue - Its blue.
 * @returns True for a dim orange.
 */
function faint(red: number, _green: number, blue: number): boolean {
  return red > 20 && red < 200 && blue < 60;
}

/**
 * Reads the outline scene: the outline and the glyphs stand as on the hard twin, the shadow is softer around them.
 *
 * @param image - The capture.
 * @param resolution - Its pixels per CSS px.
 * @returns The problems, in words.
 */
function readOutline(image: ImageData, resolution: number): string[] {
  const one = { x: 10, y: 20, w: 460, h: 150 };
  const twin = { ...one, y: 190 };
  const problems: string[] = [];

  for (const [name, test] of [
    ["outline", (red: number, _green: number, blue: number) => red < 64 && blue > 176],
    ["glyph", (red: number, green: number, blue: number) => red > 248 && green > 248 && blue > 248]
  ] as const) {
    const soft = countOf(image, resolution, one, test);
    const hard = countOf(image, resolution, twin, test);

    if (hard === 0 || Math.abs(soft - hard) > hard * 0.02) {
      problems.push(`${soft} px of the ${name}, ${hard} on the hard twin`);
    }
  }

  const soft = countOf(image, resolution, one, faint);
  const hard = countOf(image, resolution, twin, faint);

  if (soft < hard * 2) problems.push(`${soft} px of faint shadow, ${hard} on the hard twin`);

  return problems;
}

/** The kinds of a minified label: a blur in the limit, one beyond it, the hard twin. */
const KINDS = ["small", "wide", "hard"] as const;

/** The blur of each kind. */
const BLURS = [1, 4, 0] as const;

/** Where a minified label stands: a column a scale, a row a size and a kind. */
const farBox = (scale: number, size: number, kind: number): Box => ({
  x: 20 + FAR.indexOf(scale as 0.1) * 160,
  y: 20 + SMALL.indexOf(size as 12) * 150 + kind * 40,
  w: 150,
  h: 30
});

/**
 * Reads a scene of minified labels: no pixel of a soft shadow may have more shadow than the one of its hard twin, but for
 * the softness its edge should have.
 *
 * @param image - The capture.
 * @param resolution - Its pixels per CSS px.
 * @param white - A white shadow on black, not a black one on white.
 * @returns The problems, in words.
 */
function readFar(image: ImageData, resolution: number, white: boolean): string[] {
  const problems: string[] = [];

  for (const scale of FAR) {
    for (const size of SMALL) {
      const hard = farBox(scale, size, 2);

      for (const kind of [0, 1]) {
        const off = against(image, resolution, farBox(scale, size, kind), hard);
        // More shadow than the hard twin draws is a fringe or a box around the glyphs; a white one is dimmer, because
        // the hard one is raised by Pixi's gamma, and a black one may be lighter by the softness of its edge.
        const more = white ? off.brighter : off.darker;

        // The softness of the edge where it is still wider than a device px.
        const field = ((6 * size) / 44) * scale * resolution;
        const slope = Math.max(1, (6 * size) / 44 / ((BLURS[kind] ?? 0) * RAMP));
        const softness = 127.5 * Math.max(0, field - slope);

        if (more > softness + FAR_SLACK) {
          problems.push(
            `${size} px at ${scale}, ${KINDS[kind]}: ${more} more than its hard twin, not ${softness.toFixed(0)}`
          );
        }
      }
    }
  }

  return problems;
}

/** How much more shadow a pixel of a minified soft label may have than its hard twin's. */
const FAR_SLACK = 8;

/**
 * The scenes of the blur.
 *
 * @param tools - What spawns the labels of the page.
 * @returns The scenes.
 */
export function blurScenes(tools: SceneTools): Scene[] {
  const { label, spawn, child } = tools;
  /** A label scaled down, its shadow where `farBox` says: the shadow falls `ASIDE` beside its glyphs. */
  const farLabel = (
    color: "black" | "white",
    scale: number,
    size: number,
    kind: number
  ): World.Entity[] => {
    const { x, y } = farBox(scale, size, kind);
    const parent = spawn(
      Transform({ x: x - ASIDE * scale, y, scale }),
      Shape({ w: 1, h: 1, fill: color === "black" ? WHITE : 0 })
    );
    const style = `b.${KINDS[kind]}.${color}.${size}`;

    return [child(parent, Transform({ x: 0, y: 0 }), write("Shadow Wg 0123", style)), parent];
  };
  const far = (color: "black" | "white"): World.Entity[] => {
    const entities =
      color === "black"
        ? [spawn(Transform({ x: 0, y: 0 }), Shape({ w: 480, h: 640, fill: WHITE }))]
        : [];

    for (const scale of FAR) {
      for (const size of SMALL) {
        for (const kind of KINDS.keys()) entities.push(...farLabel(color, scale, size, kind));
      }
    }

    return entities;
  };

  return [
    {
      name: "blur 0, in the limit and beyond",
      spawn: () => STEPS.map(({ style }, at) => label("H", style, 20, at * 120)),
      check: readSteps
    },
    {
      name: "a white halo on a dark ground",
      spawn: () => [
        spawn(Transform({ x: 0, y: 0 }), Shape({ w: 480, h: 640, fill: NIGHT })),
        label("Halo", "b.halo", 40, 0),
        label("Halo", "b.halo.hard", 40, 160)
      ],
      check: readHalo
    },
    {
      name: "blur, offset and alpha in a colour",
      spawn: () => [label("HIH", "b.moved", 20, 20), label("HIH", "b.moved.hard", 20, 180)],
      check: readMoved
    },
    {
      name: "blur with an outline",
      spawn: () => [
        label("Outline", "b.outline", 30, 20),
        label("Outline", "b.outline.hard", 30, 190)
      ],
      check: readOutline
    },
    {
      name: "small black shadows minified",
      spawn: () => far("black"),
      check: (image, resolution) => readFar(image, resolution, false)
    },
    {
      name: "small white shadows minified",
      spawn: () => far("white"),
      check: (image, resolution) => readFar(image, resolution, true)
    },
    {
      name: "blur kept picture",
      kept: true,
      spawn: () => [label("Kept", "b.kept", 60, 60, Glow({ strength: 2, distance: 8 }))]
    },
    {
      name: "blur at 2 and 0.25",
      spawn: () => {
        const near = spawn(Transform({ x: 0, y: 0, scale: 2 }), Shape({ w: 1, h: 1, fill: 0 }));
        const faraway = spawn(
          Transform({ x: 0, y: 300, scale: 0.25 }),
          Shape({ w: 1, h: 1, fill: 0 })
        );

        return [
          child(near, Transform({ x: -100, y: 10 }), write("H", "b.48")),
          child(faraway, Transform({ x: 0, y: 0 }), write("HIH", "b.8")),
          near,
          faraway
        ];
      },
      check: (image, resolution) => [
        // 48 px drawn at 96: a blur of 4 is 8 on the screen. 96 px drawn at 24: a blur of 8 is 2.
        ...widthProblem("at 2", edgeWidth(image, resolution, 50, 65, 210), 8 * RAMP, 1.5),
        ...widthProblem("at 0.25", edgeWidth(image, resolution, 307, 311, 45), 2 * RAMP, 0.9)
      ]
    },
    {
      name: "a gradient fill over a blurred shadow",
      spawn: () => [label("H|H", "b.gradient", 20, 20)],
      probes: [{ x0: 20, x1: 300, top: 20, size: 96, stops: dusk, from: 0.2, to: 0.7 }],
      check: (image, resolution) => {
        const green = countOf(
          image,
          resolution,
          { x: 0, y: 20, w: 300, h: 120 },
          (red, level, blue) => red < 40 && blue < 40 && level > 40 && level < 200
        );

        return green > 500 * resolution ? [] : [`${green} px of a green halo`];
      }
    },
    {
      name: "blur and plain labels in one draw",
      drawsLike: "three plain labels",
      spawn: () => [
        label("H|H", "p.plain", 20, 20),
        label("one", "b.draw", 20, 150),
        label("two", "p.plain", 20, 250)
      ]
    }
  ];
}
