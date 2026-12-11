/**
 * @file The page of the text-style browser leg (`tests/visual/text-style.visual.ts`, F286). Not a test: the leg bundles
 * it with the flags of a dev page and opens it in Chrome, on WebGPU and on WebGL (`?renderer=webgl`), at the resolution
 * of the page. A small game draws labels of the shipped MSDF font on the real engine, the real Pixi and the real GPU.
 * The plain set holds no field of F286: the leg compares it with the same page bundled from another checkout
 * (`?set=plain`). The gradient set is read pixel by pixel: down a stem of a letter every row must show the colour of
 * the gradient at that height of the em box. The blur set is in `blur.ts`, the outline set in `outline.ts`. It answers
 * in `globalThis.textStyle`.
 */

import { defineGameApp } from "../../../src/app";
import type { Assets, World } from "../../../src/index";
import {
  Display,
  defineGame,
  defineTextStyles,
  Glow,
  Layer,
  Parent,
  Shape,
  Transform,
  type
} from "../../../src/index";
import manifestJson from "../../fixtures/mini-game/generated/manifest.json";
import { blurScenes, blurStyles } from "./blur";
import { OUTLINE_FONTS, outlineScenes, outlineStyles } from "./outline";
import {
  BODY,
  type Box,
  dusk,
  type Node,
  type Probe,
  type Scene,
  type Stop,
  WHITE,
  write
} from "./scene";

/** What one scene answered. */
export type SceneResult = {
  name: string;
  /** The capture, a PNG data URL: the pixels the leg compares between two checkouts. */
  png: string;
  /** Pixels of the capture with any colour: a blank scene proves nothing. */
  lit: number;
  /** Draw calls of the scene's last frame: the renderer's count on WebGPU, the browser's draw calls on WebGL. */
  draws: number;
  /** What the scene shows that it should not, in words. */
  problems: string[];
  /** A scene whose WebGL capture the leg holds against the WebGPU one. */
  cross: boolean;
  /** What its checks measured, in words. */
  notes: string[];
  /** Parts of the capture to show, PNG data URLs of their device pixels and of four times them. */
  crops: Array<{ name: string; png: string; big: string }>;
};

/** What the page answers. */
export type TextStyleResult = {
  backend: string;
  resolution: number;
  scenes: SceneResult[];
  /** Text pipelines (WebGPU) or text programs (WebGL) made until the plain set was drawn, and until the end. */
  textPipelines: { plain: number; all: number };
  /** Errors and frame warnings of the run. */
  warnings: Array<{ event: string; data: unknown }>;
};

const FRAME_MS = 1000 / 60;
const OWNER = { kind: "plugin", name: "visual" } as const;

/** How far a channel of a read pixel may be off the gradient: the rounding of the vertex colour and of the blend. */
const CHANNEL_SLACK = 5;

const gold: readonly [Stop, Stop, Stop] = [
  [0, 0xff_f3_b8],
  [0.6, 0xf7_c6_4a],
  [1, 0xe7_60_2c]
];
const inner: readonly [Stop, Stop, Stop] = [
  [0.25, 0xff_20_20],
  [0.5, 0x20_ff_20],
  [0.75, 0x20_40_ff]
];

const plainStyles = defineTextStyles({
  "p.plain": { font: BODY, size: 40, fill: 0xff_e0_82 },
  "p.bold": { font: BODY, bold: BODY, size: 40, fill: 0xff_e0_82 },
  "p.outline": { font: BODY, size: 40, fill: WHITE, stroke: 0x30_50_c0, strokeWidth: 3 },
  "p.shadow": {
    font: BODY,
    size: 40,
    fill: WHITE,
    shadow: { color: 0xc0_40_20, dx: 2, dy: 4, alpha: 0.6 }
  },
  "p.wrap": { font: BODY, size: 28, fill: 0x82_e0_ff, wrap: 200, align: "center", lineHeight: 1.4 },
  "p.digits": { font: BODY, size: 32, fill: WHITE, digits: true },
  "p.small": { font: BODY, size: 13, fill: 0xe0_ff_e0, letterSpacing: 0.5 }
});

/** The styles with a gradient; the plain page leaves them out, another checkout may not know the field. */
const gradientStyles = () =>
  defineTextStyles({
    "g.gold": { font: BODY, size: 96, fill: 0xf7_c6_4a, gradient: gold },
    "g.dusk": { font: BODY, size: 96, fill: 0xff_00_00, gradient: dusk },
    "g.inner": { font: BODY, size: 96, fill: 0xff_00_00, gradient: inner },
    "g.lines": {
      font: BODY,
      size: 64,
      fill: 0xff_00_00,
      gradient: gold,
      wrap: 120,
      lineHeight: 1.6
    },
    "g.bold": {
      font: BODY,
      size: 64,
      fill: 0xff_00_00,
      gradient: dusk,
      boldStyle: { font: BODY, gradient: gold }
    },
    "g.flatbold": {
      font: BODY,
      size: 64,
      fill: 0xff_00_00,
      gradient: dusk,
      boldStyle: { font: BODY, fill: 0x20_ff_20 }
    },
    "g.framed": {
      font: BODY,
      size: 96,
      fill: 0xf7_c6_4a,
      gradient: gold,
      stroke: 0x40_20_80,
      strokeWidth: 4,
      shadow: { color: 0x20_80_20, dx: 0, dy: 8 }
    },
    "g.small": { font: BODY, size: 24, fill: 0xff_00_00, gradient: dusk }
  });

const params = new URLSearchParams(location.search);
const plainOnly = params.get("set") === "plain";

const kit = defineGame<{
  player: Record<string, never>;
  session: Record<string, never>;
  assets: never;
  scenes: "main";
  strings: Record<string, never>;
  textStyles: never;
  emitters: never;
}>();
const rest = kit.defineNode({
  scene: "main",
  outcomes: { go: type() },
  rest: true,
  checkpoint: true
});
const flow = kit.defineFlow("main", {
  nodes: { rest },
  start: "rest",
  edges: { rest: { go: "rest" } }
});
const main = kit.defineScene("main", {
  bundle: "ui",
  layers: { main: { sort: "order" } },
  projections: []
});
const textStyles: ReturnType<typeof defineTextStyles> = {
  kind: "textStyles",
  map: {
    ...plainStyles.map,
    ...(plainOnly ? {} : { ...gradientStyles().map, ...blurStyles().map, ...outlineStyles().map })
  }
};
const feature = kit.defineFeature("visual", { scenes: [main], textStyles });

/**
 * The file of a fixture font of the outline scenes, which the leg serves under `/outline-fonts/`.
 *
 * @param key - The asset key.
 * @param name - The name of its files.
 * @param page - The size of its page.
 * @param page.width - Its width, px.
 * @param page.height - Its height, px.
 * @returns The file.
 */
function outlineFont(
  key: string,
  name: string,
  page: { width: number; height: number }
): Assets.ManifestFile {
  const mb = (page.width * page.height * 4) / 2 ** 20;

  return {
    key,
    path: `outline-fonts/${name}.fnt`,
    kind: "font",
    width: 0,
    height: 0,
    mb,
    pages: [{ path: `outline-fonts/${name}.png`, ...page, mb }]
  };
}

/** The manifest of the page: the mini game's font and one picture, and the fixture fonts of the outline scenes. */
const mini = manifestJson as unknown as Assets.Manifest;
const manifest: Assets.Manifest = {
  ...mini,
  bundles: {
    ui: {
      feature: "ui",
      tier: "boot",
      mb: 1,
      files: [
        ...(mini.bundles.ui?.files ?? []).filter(file => file.key !== "ui.popup"),
        ...(plainOnly
          ? []
          : [
              outlineFont(OUTLINE_FONTS.r20, "font-outline-r20", { width: 205, height: 226 }),
              outlineFont(OUTLINE_FONTS.r6, "font-outline-r6", { width: 149, height: 170 })
            ])
      ]
    }
  }
};

/**
 * Text pipelines and programs made so far: a shader that reads the distance of the text's vertex is the text's. And
 * the draw calls WebGL was asked for since the count was last set to 0.
 */
const made = { text: 0, draws: 0 };

/**
 * Tells whether a shader is the text program's: its vertex stage reads the distance of the text's vertex.
 *
 * @param code - The source.
 * @returns True for the text program.
 */
function isText(code: string): boolean {
  return code.includes("aSdfDistance");
}

/**
 * Counts the text pipelines the page makes: on WebGPU the render pipelines whose vertex module is the text program's,
 * on WebGL the vertex shaders of the text program. Wraps the browser's own calls, never the engine's.
 */
function countTextPipelines(): void {
  const modules = new WeakSet<object>();

  if ("GPUDevice" in globalThis) {
    const device = GPUDevice.prototype;
    const { createShaderModule, createRenderPipeline, createRenderPipelineAsync } = device;
    const note = (descriptor: GPURenderPipelineDescriptor): void => {
      if (modules.has(descriptor.vertex.module)) made.text += 1;
    };

    device.createShaderModule = function (descriptor) {
      const module = createShaderModule.call(this, descriptor);

      if (isText(descriptor.code)) modules.add(module);

      return module;
    };
    device.createRenderPipeline = function (descriptor) {
      note(descriptor);

      return createRenderPipeline.call(this, descriptor);
    };
    device.createRenderPipelineAsync = function (descriptor) {
      note(descriptor);

      return createRenderPipelineAsync.call(this, descriptor);
    };
  }

  const gl = WebGL2RenderingContext.prototype;
  const { shaderSource } = gl;

  gl.shaderSource = function (shader, source) {
    // The vertex shader alone declares the attribute; the fragment one reads the varying.
    if (isText(source)) made.text += 1;
    shaderSource.call(this, shader, source);
  };

  // WebGL has no count of the renderer's: every draw call it is asked for.
  const { drawElements, drawArrays, drawElementsInstanced, drawArraysInstanced } = gl;

  gl.drawElements = function (...args) {
    made.draws += 1;
    drawElements.apply(this, args);
  };
  gl.drawArrays = function (...args) {
    made.draws += 1;
    drawArrays.apply(this, args);
  };
  gl.drawElementsInstanced = function (...args) {
    made.draws += 1;
    drawElementsInstanced.apply(this, args);
  };
  gl.drawArraysInstanced = function (...args) {
    made.draws += 1;
    drawArraysInstanced.apply(this, args);
  };
}

/** The app of the page. */
type App = ReturnType<ReturnType<typeof defineGameApp>["screen"]>["app"];

/**
 * Waits for frames of the page, while the clock still runs on them.
 *
 * @param count - How many.
 */
async function frames(count: number): Promise<void> {
  for (let frame = 0; frame < count; frame += 1) {
    await new Promise(resolve => requestAnimationFrame(resolve));
  }
}

/**
 * Runs game frames on the paused clock, each followed by a task.
 *
 * @param app - The app.
 * @param count - How many.
 */
async function step(app: App, count: number): Promise<void> {
  for (let frame = 0; frame < count; frame += 1) {
    app.time.step(FRAME_MS);
    await new Promise(resolve => setTimeout(resolve, 0));
  }
}

/**
 * The RGBA pixels of a PNG data URL.
 *
 * @param png - The data URL.
 * @returns The pixels.
 */
async function pixelsOf(png: string): Promise<ImageData> {
  const response = await fetch(png);
  const bitmap = await createImageBitmap(await response.blob());
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const context = canvas.getContext("2d");

  if (context === null) throw new Error("no 2d context");

  context.drawImage(bitmap, 0, 0);

  return context.getImageData(0, 0, bitmap.width, bitmap.height);
}

/**
 * A PNG data URL of a canvas.
 *
 * @param canvas - The canvas.
 * @returns The data URL.
 */
async function pngOf(canvas: OffscreenCanvas): Promise<string> {
  const blob = await canvas.convertToBlob({ type: "image/png" });

  return new Promise((resolve, reject) => {
    const reader = new FileReader();

    reader.addEventListener("load", () => resolve(String(reader.result)));
    reader.addEventListener("error", () =>
      reject(reader.error ?? new Error("the crop did not read"))
    );
    reader.readAsDataURL(blob);
  });
}

/** How many times larger the big copy of a crop is: its pixels as squares. */
const CROP_ZOOM = 4;

/**
 * A part of a capture, as PNGs of its device pixels and of four times them.
 *
 * @param image - The capture.
 * @param resolution - Its pixels per CSS px.
 * @param box - The part, CSS px.
 * @returns The two PNG data URLs.
 */
async function cropOf(
  image: ImageData,
  resolution: number,
  box: Box
): Promise<{ png: string; big: string }> {
  const x = Math.round(box.x * resolution);
  const y = Math.round(box.y * resolution);
  const width = Math.round(box.w * resolution);
  const height = Math.round(box.h * resolution);
  const native = new OffscreenCanvas(width, height);
  const big = new OffscreenCanvas(width * CROP_ZOOM, height * CROP_ZOOM);
  const nativeContext = native.getContext("2d");
  const bigContext = big.getContext("2d");

  if (nativeContext === null || bigContext === null) throw new Error("no 2d context");

  nativeContext.putImageData(image, -x, -y, x, y, width, height);
  bigContext.imageSmoothingEnabled = false;
  bigContext.drawImage(native, 0, 0, width * CROP_ZOOM, height * CROP_ZOOM);

  return { png: await pngOf(native), big: await pngOf(big) };
}

/**
 * The channels of a colour.
 *
 * @param color - The colour.
 * @returns Red, green and blue.
 */
function channels(color: number): [number, number, number] {
  return [(color >> 16) & 255, (color >> 8) & 255, color & 255];
}

/**
 * The colour of a gradient at a place of the em box.
 *
 * @param stops - The stops.
 * @param at - The place, 0 the top of the box and 1 its bottom.
 * @returns Red, green and blue.
 */
function colorAt(stops: readonly Stop[], at: number): [number, number, number] {
  const first = stops[0] ?? [0, 0];
  const last = stops.at(-1) ?? first;

  if (at <= first[0]) return channels(first[1]);
  if (at >= last[0]) return channels(last[1]);

  const right = stops.findIndex(([place]) => place >= at);
  const [fromAt, fromColor] = stops[right - 1] ?? first;
  const [toAt, toColor] = stops[right] ?? last;
  const share = (at - fromAt) / (toAt - fromAt);
  const from = channels(fromColor);
  const to = channels(toColor);

  return [
    from[0] + (to[0] - from[0]) * share,
    from[1] + (to[1] - from[1]) * share,
    from[2] + (to[2] - from[2]) * share
  ];
}

/**
 * Reads a probe: every row of pixels in its part of the em box must hold a pixel of the gradient's colour there.
 *
 * @param image - The capture.
 * @param resolution - Its pixels per CSS px.
 * @param probe - The probe.
 * @returns The rows that do not, in words; empty when all do.
 */
function readProbe(image: ImageData, resolution: number, probe: Probe): string[] {
  // The shipped font: 44 px in a line of 55, so the em box starts an eighth of the size below the line top.
  const boxTop = probe.top + probe.size / 8;
  const times = probe.times ?? [1, 1, 1];
  const start = Math.ceil((boxTop + (probe.from ?? 0.1) * probe.size) * resolution);
  const end = Math.floor((boxTop + (probe.to ?? 0.75) * probe.size) * resolution);
  let off = 0;
  let worst = 0;
  let example = "";

  for (let row = start; row < end; row += 1) {
    const place = ((row + 0.5) / resolution - boxTop) / probe.size;
    const [red, green, blue] = colorAt(probe.stops, place);
    let best = 255;
    let found = "";

    for (let x = Math.floor(probe.x0 * resolution); x < probe.x1 * resolution; x += 1) {
      const at = (row * image.width + x) * 4;
      const pixel = [image.data[at] ?? 0, image.data[at + 1] ?? 0, image.data[at + 2] ?? 0];
      const error = Math.max(
        Math.abs((pixel[0] ?? 0) - red * times[0]),
        Math.abs((pixel[1] ?? 0) - green * times[1]),
        Math.abs((pixel[2] ?? 0) - blue * times[2])
      );

      if (error < best) {
        best = error;
        found = pixel.join(",");
      }
    }

    worst = Math.max(worst, best);

    if (best > CHANNEL_SLACK) {
      off += 1;
      example ||= `row ${row} at ${place.toFixed(3)} has ${found}`;
    }
  }

  return off === 0 && end > start
    ? []
    : [`${off} of ${end - start} rows off the gradient, worst ${worst.toFixed(1)}: ${example}`];
}

/**
 * Counts the pixels that differ by more than 24 in a channel.
 *
 * @param one - One picture.
 * @param other - The other, of the same size.
 * @returns The differing pixels.
 */
function differing(one: ImageData, other: ImageData): number {
  let count = 0;

  for (let at = 0; at < one.data.length; at += 4) {
    const differs = [0, 1, 2, 3].some(
      channel => Math.abs((one.data[at + channel] ?? 0) - (other.data[at + channel] ?? 0)) > 24
    );

    if (differs) count += 1;
  }

  return count;
}

/**
 * Counts the pixels of a capture with any colour.
 *
 * @param image - The capture.
 * @returns The lit pixels.
 */
function litOf(image: ImageData): number {
  let lit = 0;

  for (let at = 0; at < image.data.length; at += 4) {
    const sum = (image.data[at] ?? 0) + (image.data[at + 1] ?? 0) + (image.data[at + 2] ?? 0);

    if (sum > 30) lit += 1;
  }

  return lit;
}

/**
 * Compares a kept picture with the live frame of the same scene.
 *
 * @param app - The app, the scene drawn from its picture.
 * @param image - The capture of the picture.
 * @returns What is wrong, in words.
 */
async function keptProblems(app: App, image: ImageData): Promise<string[]> {
  if (app.renderer.stats().kept.pictures < 1) return ["drawn live, not from a picture"];

  app.renderer.sync.debug.kept(false);
  await step(app, 3);

  const live = await app.renderer.capture();

  app.renderer.sync.debug.kept(true);

  if (live === undefined) return ["no live capture"];

  const off = differing(image, await pixelsOf(live.png));

  return off > (image.data.length / 4) * 0.001 ? [`${off} px off the live frame`] : [];
}

/**
 * Finds the container of the label that shows a text, from any container of the stage up and down again: the engine
 * has no component for a group's tint, a game's popup fade sets it on a `Display` it owns.
 *
 * @param from - A container of the stage.
 * @param text - The text.
 * @returns The container of the label, or `undefined`.
 */
function labelOf(from: Node, text: string): Node | undefined {
  let root = from;

  while (root.parent) root = root.parent;

  const open = [root];

  for (let node = open.pop(); node !== undefined; node = open.pop()) {
    if (node.text === text) return node.parent ?? undefined;

    open.push(...(node.children ?? []));
  }

  return undefined;
}

/**
 * Plays the scenes of the page.
 *
 * @returns The answer.
 */
async function play(): Promise<TextStyleResult> {
  const preference = params.get("renderer") === "webgl" ? "webgl" : "webgpu";
  const resolution = devicePixelRatio;
  const mount = document.createElement("div");

  mount.id = "game";
  mount.style.width = "480px";
  mount.style.height = "640px";
  document.body.append(mount);
  countTextPipelines();

  const { app } = defineGameApp({
    flow,
    safeNode: "rest",
    player: {},
    session: {},
    referenceSide: 480,
    referenceLong: 640,
    features: [feature],
    pluginConfigs: {
      text: { fonts: { body: BODY, digits: BODY } },
      renderer: { preference, maxResolution: resolution, background: 0x00_00_00 }
    }
  }).screen({ manifest, renderer: { mount: "#game" } });

  await app.start();
  app.flow.run().catch(() => undefined);

  for (let frame = 0; frame < 300 && app.flow.state().path !== "rest"; frame += 1) await frames(1);

  await frames(30);
  app.time.pause();

  const ecs = app.world.ecs;
  const spawn = (...components: World.AnyComponentValue[]): World.Entity =>
    ecs.spawn(OWNER, [Layer({ name: "main" }), ...components]);
  const child = (parent: World.Entity, ...components: World.AnyComponentValue[]): World.Entity =>
    ecs.spawn(OWNER, [Parent({ entity: parent }), ...components]);
  const label = (
    content: string,
    style: string,
    x: number,
    y: number,
    ...more: World.AnyComponentValue[]
  ): World.Entity => spawn(Transform({ x, y }), write(content, style), ...more);

  // An opaque ground: a capture is read without its alpha, which WebGL hands back premultiplied.
  spawn(Transform({ x: 0, y: 0 }), Shape({ w: 480, h: 640, fill: 0 }));

  // One container of the page, on the stage: the way to a label's own container, which the tint scene writes.
  const pixi = app.renderer.host.pixi();
  const anchor: Node = new (pixi ?? raise("no pixi")).Container() as unknown as Node;

  spawn(Transform({ x: 0, y: 0 }), Display({ object: anchor }));

  const plain: Scene[] = [
    {
      name: "plain and icon",
      spawn: () => [
        label("Level Up <icon=ui.fx-spark> 12", "p.plain", 20, 20),
        label("gjpqy ÀЙщ ★", "p.plain", 20, 100),
        label("Small words, 13 px", "p.small", 20, 180)
      ]
    },
    {
      name: "bold, synthetic bold, italic",
      spawn: () => [
        label("a <b>bold</b> <i>italic</i>", "p.bold", 20, 20),
        label("a <b>bold</b> <i>italic</i>", "p.plain", 20, 100),
        label("<b><i>both</i></b> <color=#40ff80>green</color>", "p.plain", 20, 180)
      ]
    },
    {
      name: "outline and shadow",
      spawn: () => [label("Outline", "p.outline", 20, 20), label("Shadow", "p.shadow", 20, 100)]
    },
    {
      name: "wrap and digits",
      spawn: () => [
        label("Three words that wrap at two hundred", "p.wrap", 20, 20),
        label("0123456789", "p.digits", 20, 240)
      ]
    },
    {
      name: "plain kept picture",
      kept: true,
      spawn: () => [label("Kept", "p.plain", 60, 60, Glow({ strength: 2, distance: 8 }))]
    },
    {
      name: "plain at 2 and 0.25",
      spawn: () => {
        const far = spawn(Transform({ x: 0, y: 300, scale: 0.25 }), Shape({ w: 4, h: 4, fill: 0 }));
        const near = spawn(Transform({ x: 0, y: 0, scale: 2 }), Shape({ w: 4, h: 4, fill: 0 }));

        return [
          child(far, Transform({ x: 40, y: 40 }), write("Far away", "p.plain")),
          child(near, Transform({ x: 20, y: 20 }), write("Near", "p.plain")),
          far,
          near
        ];
      }
    },
    {
      name: "plain, alpha 0.5",
      spawn: () => [spawn(Transform({ x: 20, y: 20 }), write("Half", "p.plain", { alpha: 0.5 }))]
    },
    {
      name: "three plain labels",
      spawn: () => [
        label("H|H", "p.plain", 20, 20),
        label("one", "p.plain", 20, 150),
        label("two", "p.plain", 20, 250)
      ]
    }
  ];

  const gradient: Scene[] = [
    {
      name: "two stops",
      spawn: () => [label("H|Hg", "g.dusk", 20, 20)],
      probes: [{ x0: 20, x1: 300, top: 20, size: 96, stops: dusk, from: 0.07, to: 0.95 }]
    },
    {
      name: "three stops",
      spawn: () => [label("H|Hg", "g.gold", 20, 20)],
      probes: [{ x0: 20, x1: 300, top: 20, size: 96, stops: gold, from: 0.07, to: 0.95 }]
    },
    {
      name: "stops inside the box",
      spawn: () => [label("H|Hg", "g.inner", 20, 20)],
      probes: [{ x0: 20, x1: 300, top: 20, size: 96, stops: inner, from: 0.07, to: 0.95 }]
    },
    {
      // Each of the two lines shows the whole gradient: 64 px in lines of 102.4, its font line of 80 in the middle.
      name: "two wrapped lines",
      spawn: () => [label("HIH HIH", "g.lines", 20, 20)],
      probes: [
        { x0: 20, x1: 220, top: 20 + 11.2, size: 64, stops: gold, from: 0.15 },
        { x0: 20, x1: 220, top: 20 + 11.2 + 102.4, size: 64, stops: gold, from: 0.15 }
      ]
    },
    {
      name: "boldStyle with its own gradient and with a flat fill",
      spawn: () => [
        label("<b>HIH</b>", "g.bold", 20, 20),
        label("HIH", "g.bold", 250, 20),
        label("<b>HIH</b>", "g.flatbold", 20, 140)
      ],
      probes: [
        { x0: 20, x1: 200, top: 20, size: 64, stops: gold, from: 0.15 },
        { x0: 250, x1: 450, top: 20, size: 64, stops: dusk, from: 0.15 },
        {
          x0: 20,
          x1: 200,
          top: 140,
          size: 64,
          stops: [
            [0, 0x20_ff_20],
            [1, 0x20_ff_20]
          ],
          from: 0.15
        }
      ]
    },
    {
      name: "a color tag, an icon and a synthetic bold",
      spawn: () => [
        label("<color=#20ff20>HIH</color> <icon=ui.fx-spark>", "g.bold", 20, 20),
        label("<b>HIH</b>", "g.dusk", 20, 140),
        label("<i>HIH</i>", "g.dusk", 20, 280)
      ],
      probes: [
        {
          x0: 20,
          x1: 200,
          top: 20,
          size: 64,
          stops: [
            [0, 0x20_ff_20],
            [1, 0x20_ff_20]
          ],
          from: 0.15
        },
        { x0: 20, x1: 300, top: 140, size: 96, stops: dusk, from: 0.15 },
        { x0: 10, x1: 300, top: 280, size: 96, stops: dusk, from: 0.15 }
      ]
    },
    {
      name: "tint of a group",
      spawn: () => [label("H|H", "g.dusk", 20, 20)],
      prepare: () => {
        const found = labelOf(anchor, "H|H");

        if (found === undefined) throw new Error("no label to tint");

        found.tint = 0x80_ff_40;
      },
      probes: [
        {
          x0: 20,
          x1: 300,
          top: 20,
          size: 96,
          stops: dusk,
          times: [128 / 255, 1, 64 / 255]
        }
      ]
    },
    {
      name: "alpha 0.5",
      spawn: () => [spawn(Transform({ x: 20, y: 20 }), write("H|H", "g.dusk", { alpha: 0.5 }))],
      probes: [{ x0: 20, x1: 300, top: 20, size: 96, stops: dusk, times: [0.5, 0.5, 0.5] }]
    },
    {
      name: "outline and shadow keep their colours",
      spawn: () => [label("HIH", "g.framed", 20, 20)],
      probes: [{ x0: 20, x1: 300, top: 20, size: 96, stops: gold, from: 0.15 }]
    },
    {
      name: "gradient kept picture",
      kept: true,
      spawn: () => [label("H|H", "g.gold", 60, 60, Glow({ strength: 2, distance: 8 }))]
    },
    {
      name: "gradient at 2 and 0.25",
      spawn: () => {
        const far = spawn(Transform({ x: 0, y: 300, scale: 0.25 }), Shape({ w: 4, h: 4, fill: 0 }));
        const near = spawn(Transform({ x: 0, y: 0, scale: 2 }), Shape({ w: 4, h: 4, fill: 0 }));

        return [
          child(far, Transform({ x: 40, y: 40 }), write("HIH", "g.dusk")),
          child(near, Transform({ x: 10, y: 10 }), write("HIH", "g.gold")),
          far,
          near
        ];
      },
      probes: [
        { x0: 20, x1: 460, top: 20, size: 192, stops: gold, from: 0.15 },
        { x0: 8, x1: 100, top: 310, size: 24, stops: dusk, from: 0.3, to: 0.7 }
      ]
    },
    {
      name: "gradient and plain labels in one draw",
      drawsLike: "three plain labels",
      spawn: () => [
        label("H|H", "p.plain", 20, 20),
        label("one", "g.small", 20, 150),
        label("two", "p.plain", 20, 250)
      ]
    }
  ];

  const blur = plainOnly ? [] : blurScenes({ spawn, child, label });
  const outline = plainOnly
    ? []
    : outlineScenes(
        { spawn, child, label },
        { labelOf: text => labelOf(anchor, text), trace: () => app.log.trace() }
      );
  const blurred = new Set(blur);
  const results: SceneResult[] = [];

  const measure = async (scene: Scene): Promise<SceneResult> => {
    const entities = scene.spawn();

    await step(app, 4);
    scene.prepare?.();
    await step(app, scene.kept === true ? 40 : 4);
    // WebGL: the draws of one frame more, counted by the browser. WebGPU: the renderer counts the last frame.
    const webgl = app.renderer.host.kind() === "webgl";

    made.draws = 0;
    if (webgl) await step(app, 1);

    const glDraws = made.draws;
    const stats = app.renderer.stats();
    const capture = await app.renderer.capture();

    if (capture === undefined) throw new Error(`no capture of ${scene.name}`);

    const image = await pixelsOf(capture.png);
    const problems = (scene.probes ?? []).flatMap((probe, at) =>
      readProbe(image, resolution, probe).map(problem => `probe ${at}: ${problem}`)
    );

    problems.push(...(scene.check?.(image, resolution) ?? []));

    if (scene.kept === true) problems.push(...(await keptProblems(app, image)));

    const draws = webgl ? glDraws : (stats.drawCalls ?? -1);

    if (scene.drawsLike !== undefined) {
      const like = results.find(result => result.name === scene.drawsLike);

      if (like?.draws !== draws) problems.push(`${draws} draws, ${like?.draws} of plain labels`);
    }

    const lit = litOf(image);

    if (lit === 0) problems.push("a blank capture");

    const notes = scene.notes?.() ?? [];
    const crops = await Promise.all(
      (scene.crops ?? []).map(async crop => ({
        name: crop.name,
        ...(await cropOf(image, resolution, crop.box))
      }))
    );

    for (const entity of entities) ecs.despawn(entity);
    await step(app, 3);

    return {
      name: scene.name,
      png: capture.png,
      lit,
      draws,
      problems,
      cross: blurred.has(scene) || scene.cross === true,
      notes: [...notes],
      crops
    };
  };

  for (const scene of plain) results.push(await measure(scene));

  const plainPipelines = made.text;

  for (const scene of plainOnly ? [] : [...gradient, ...blur, ...outline]) {
    results.push(await measure(scene));
  }

  const warnings = app.log
    .trace()
    .filter(
      entry =>
        entry.level === "error" ||
        ["renderer:stale-picture", "renderer:missed-frame", "renderer:missed-mark"].includes(
          entry.event
        )
    )
    .map(entry => ({ event: entry.event, data: entry.data }));

  return {
    backend: app.renderer.host.kind(),
    resolution,
    scenes: results,
    textPipelines: { plain: plainPipelines, all: made.text },
    warnings
  };
}

/**
 * Throws, as an expression.
 *
 * @param message - What went wrong.
 * @throws {Error} Always.
 */
function raise(message: string): never {
  throw new Error(message);
}

const target = globalThis as unknown as { textStyle?: TextStyleResult | { error: string } };

try {
  target.textStyle = await play();
} catch (error) {
  target.textStyle = {
    error: error instanceof Error ? (error.stack ?? error.message) : String(error)
  };
}
