/**
 * @file renderer/host — the render pipe of a shape view (`renderPipeId` `mokuShape`, hot path 5).
 * A shape view carries up to two batchable parts under the registry symbol `moku-shape-parts`, its fill and its
 * stroke, the way Pixi's graphics pipe hands a graphics' batches to the default batcher, so they batch with sprites.
 * Unlike Pixi's graphics pipe it asks for a rebuild of the stage's instructions only when the parts or the size of
 * their buffers changed; a shape that moved its vertices is packed again in place. It is a pipe of Pixi's extension
 * registry, as Pixi's own are; no Pixi class is patched. What it reads of Pixi's internals, pinned by the guard test
 * `host-shape-pipe-pixi.test.ts`: a `BatchableGraphics` element's plain fields, the `_batcher` Pixi's batcher sets on
 * an element it holds, and the `renderPipeId` a view container's collect step looks its pipe up by.
 */
import { SHAPE_PARTS, SHAPE_PIPE, type ShapeParts } from "../shape-parts";
import type { PixiModule } from "../types";

/** A shape view as the pipe reads it. */
type ShapeView = { [SHAPE_PARTS]: ShapeParts; roundPixels: boolean };

/** The renderer, as the pipe reads it. */
type Renderer = {
  roundPixels: boolean;
  renderPipes: {
    batch: { addToBatch(element: ShapeParts["list"][number], instructionSet: unknown): void };
  };
};

/**
 * Builds the shape pipe class for the loaded Pixi module.
 *
 * @param pixi - The loaded Pixi module.
 * @returns The pipe class, with its extension record.
 */
export function createShapePipe(pixi: PixiModule): unknown {
  /** The pipe: adds a shape's parts to the batch, packs them again on a change. */
  class ShapePipe {
    public static readonly extension = {
      type: [pixi.ExtensionType.WebGLPipes, pixi.ExtensionType.WebGPUPipes],
      name: SHAPE_PIPE
    };

    private readonly renderer: Renderer;

    /**
     * A pipe for one renderer.
     *
     * @param renderer - The renderer.
     */
    public constructor(renderer: Renderer) {
      this.renderer = renderer;
    }

    /**
     * Whether the stage's instructions must be built again: the parts or their buffers changed.
     *
     * @param view - The shape view.
     * @returns True when they changed.
     */
    public validateRenderable(view: ShapeView): boolean {
      return view[SHAPE_PARTS].changed;
    }

    /**
     * Adds the parts to the batch.
     *
     * @param view - The shape view.
     * @param instructionSet - The instructions being built.
     */
    public addRenderable(view: ShapeView, instructionSet: unknown): void {
      const parts = view[SHAPE_PARTS];
      const rounded = this.renderer.roundPixels || view.roundPixels;
      const round: 0 | 1 = rounded ? 1 : 0;

      parts.changed = false;

      for (let index = 0; index < parts.count; index++) {
        const part = parts.list[index];

        if (part === undefined) continue;
        part.roundPixels = round;
        this.renderer.renderPipes.batch.addToBatch(part, instructionSet);
      }
    }

    /**
     * Packs the parts again where they are in the batch.
     *
     * @param view - The shape view.
     */
    public updateRenderable(view: ShapeView): void {
      const parts = view[SHAPE_PARTS];

      for (let index = 0; index < parts.count; index++) {
        const part = parts.list[index];

        part?._batcher?.updateElement(part);
      }
    }

    /** Nothing to free: the views own their parts. */
    public destroy(): void {
      // The parts belong to the views.
    }
  }

  return ShapePipe;
}

/**
 * Puts the shape pipe into Pixi's extension registry, before `app.init()` collects the pipes. It stays there: it adds
 * a name and replaces none of Pixi's classes, so another application on this module still finds it after this one
 * stops (as the SDF batcher stays, `sdf-text.ts`); a second call adds nothing, Pixi keeps a name's first class.
 *
 * @param pixi - The loaded Pixi module.
 * @throws {TypeError} When the module has no `ExtensionType` or `extensions` to register with: the host has no
 * fallback, every arc and rounded panel draws through this pipe.
 */
export function installShapePipe(pixi: PixiModule): void {
  pixi.extensions.add(createShapePipe(pixi) as Parameters<PixiModule["extensions"]["add"]>[0]);
}
