/**
 * @file What the pages' scenes of the text-style browser leg share (F286): the shape of a scene, what spawns its labels,
 * and the font, the colours and the words every set of scenes uses.
 */
import type { World } from "../../../src/index";
import { Text } from "../../../src/index";

/** A stop of a gradient, as a style names it. */
export type Stop = readonly [at: number, color: number];

/** One place of a scene to read: a stem of a letter, and the gradient it must show. */
export type Probe = {
  /** Where to look across, CSS px. */
  x0: number;
  x1: number;
  /** The top of the line, CSS px, and the size of the text as drawn. */
  top: number;
  size: number;
  stops: readonly Stop[];
  /** The share of the em box to read, from and to. */
  from?: number;
  to?: number;
  /** A tint or an alpha on the way, channel by channel. */
  times?: readonly [number, number, number];
};

/** A box of a capture, CSS px. */
export type Box = { x: number; y: number; w: number; h: number };

/** A part of a capture the leg writes beside it, to be shown. */
export type Crop = { name: string; box: Box };

/** One scene: what it spawns, what it is read for. */
export type Scene = {
  name: string;
  spawn(): World.Entity[];
  probes?: readonly Probe[];
  /** Runs once the scene stands, before the capture. */
  prepare?(): void;
  /** Reads its capture; answers what is wrong, in words. */
  check?(image: ImageData, resolution: number): string[];
  /** Its picture must equal its live frame. */
  kept?: boolean;
  /** Its frame must have the draws of the named scene. */
  drawsLike?: string;
  /** Its WebGL capture is held against the WebGPU one. */
  cross?: boolean;
  /** Parts of its capture the leg writes beside it. */
  crops?: readonly Crop[];
  /** What its check measured, in words, for the leg to print; read after `check`. */
  notes?(): string[];
};

/** What spawns the labels of a scene. */
export type SceneTools = {
  /** Spawns an entity on the page's layer. */
  spawn(...components: World.AnyComponentValue[]): World.Entity;
  /** Spawns an entity in another. */
  child(parent: World.Entity, ...components: World.AnyComponentValue[]): World.Entity;
  /** Spawns a label on its top left corner. */
  label(
    content: string,
    style: string,
    x: number,
    y: number,
    ...more: World.AnyComponentValue[]
  ): World.Entity;
};

/** A Pixi container as a scene reads it: its parent, its children, its words, its tint. */
export type Node = {
  parent?: Node | null;
  children?: readonly Node[];
  text?: string;
  tint: number;
};

/** What the page hands a scene that reads the stage and the log, beyond `SceneTools`. */
export type PageReads = {
  /** The container of the label that shows a text. */
  labelOf(text: string): Node | undefined;
  /** The lines the app logged, oldest first. */
  trace(): ReadonlyArray<{ level: string; event: string; data?: unknown }>;
};

/** The shipped MSDF font. */
export const BODY = "ui.font-body";
export const WHITE = 0xff_ff_ff;

/** A gradient of two colours. */
export const dusk: readonly [Stop, Stop] = [
  [0, 0xff_20_20],
  [1, 0x20_40_ff]
];

/**
 * The words of a label that stands on its top left corner.
 *
 * @param content - The words.
 * @param style - Their style.
 * @param over - The alpha of the label, if not 1.
 * @param over.alpha - The alpha.
 * @returns The component.
 */
export function write(content: string, style: string, over: { alpha?: number } = {}) {
  return Text({ content, style, anchor: { x: 0, y: 0 }, ...over });
}
