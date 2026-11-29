/**
 * @file renderer — what a shape view (sync) and its render pipe (host) agree on (hot path 5): the pipe's name in
 * Pixi's registry, which is the view's `renderPipeId`, the registry symbol the view keeps its parts under, and the
 * shape of that record. A module of the sync never imports the host's code, so both import it from here.
 */
import type { PixiModule } from "./types";

/** The name of the shape pipe in Pixi's registry, the `renderPipeId` of a shape view. */
export const SHAPE_PIPE = "mokuShape";

/** The key of a shape view's parts: a registry symbol, the same in every bundle that holds the engine. */
export const SHAPE_PARTS: unique symbol = Symbol.for("moku-shape-parts") as never;

/** A part of a shape view: a batchable element of Pixi's default batcher. */
export type ShapePart = InstanceType<PixiModule["BatchableGraphics"]>;

/** The parts of a shape view, as the pipe reads them. */
export type ShapeParts = {
  /** The parts drawn, the fill first; the rest of the list is the view's spare part. */
  list: ShapePart[];
  /** How many of `list` are drawn. */
  count: number;
  /** True when the parts or their buffers changed since the pipe last added them: Pixi builds its list again. */
  changed: boolean;
};
