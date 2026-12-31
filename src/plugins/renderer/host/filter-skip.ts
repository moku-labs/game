/**
 * @file renderer/host — the filter system that draws nothing for a filter whose area lies wholly off its target
 * (F252). Pixi 8.22's `FilterSystem.push` measures a filter's bounds on the target and, when they come out empty,
 * skips the filter and leaves the target bound: everything between the push and the pop then draws on the target
 * unfiltered. With a `filterArea` that is wrong: a filter with an area on the target draws only inside it, so one whose
 * area is off the target must draw nothing. A mask-like filter (a lens window that clears all but a disc) showed its
 * whole picture for the frames its area stood off the screen. The renderer's subclass binds a 1 × 1 scratch target for
 * that content and binds the target it found again at the pop. A filter with no area keeps Pixi's way: its bounds are
 * its content's, and empty bounds draw nothing visible. Every filter off, a filter the renderer cannot run, a blend
 * filter without a back buffer: Pixi's own fallback, the content drawn as it is. It is a subclass of Pixi's exported
 * system, put into Pixi's extension registry before `app.init()` under the same name; no Pixi prototype and no Pixi
 * instance is patched.
 */
import type { PixiApplication, PixiModule } from "../types";

/** Pixi's filter system class, the base of the renderer's. */
type FilterSystemClass = PixiModule["FilterSystem"];

/** What the system is built with: Pixi's renderer. */
type SystemRenderer = ConstructorParameters<FilterSystemClass>[0];

/** The push instruction of a filter. */
type FilterInstruction = Parameters<InstanceType<FilterSystemClass>["push"]>[0];

/** The arguments of a filter drawn. */
type ApplyArguments = Parameters<InstanceType<FilterSystemClass>["applyFilter"]>;

/** One filter of an instruction. */
type Filter = FilterInstruction["filterEffect"]["filters"][number];

/** A binding of Pixi's render target system, as `getBindState` captures it and `bind` replays it. */
type BindState = ReturnType<SystemRenderer["renderTarget"]["getBindState"]>;

/** A texture of the loaded module. */
type PixiTexture = InstanceType<PixiModule["Texture"]>;

/**
 * Tells whether Pixi would run the filters of a list: one of them is on, and every one that is on can run on this
 * renderer, a blend filter with a back buffer where the renderer has that switch. Pixi's own test in
 * `_calculateFilterBounds`: a list it would not run it skips for that reason, not for its bounds.
 *
 * @param filters - The filters of the instruction.
 * @param renderer - Pixi's renderer.
 * @returns True when the list would run.
 */
function wouldRun(filters: readonly Filter[], renderer: SystemRenderer): boolean {
  const backBuffer = (renderer as { backBuffer?: { useBackBuffer?: boolean } }).backBuffer;
  let enabled = false;

  for (const filter of filters) {
    if (!filter.enabled) continue;
    // The renderer's type is one bit of the filter's mask (1, 2 or 4): its bit, read without a bitwise operator.
    if (Math.floor(filter.compatibleRenderers / renderer.type) % 2 === 0) return false;
    if (filter.blendRequired && !(backBuffer?.useBackBuffer ?? true)) return false;

    enabled = true;
  }

  return enabled;
}

/** What Pixi binds as a target. */
export type RenderSurface = PixiApplication["renderer"]["renderTarget"]["renderSurface"];

/** A filter system that knows how many filters are pushed, and pops what a render that threw left (`recover.ts`). */
export type UnwindingFilters = { unwind(before: (surface?: RenderSurface) => void): void };

/**
 * Builds the renderer's filter system: Pixi's, which binds a scratch target for the content of a filter whose area
 * lies wholly off its target and binds the target it found again at the pop. It is made at call time, because Pixi's
 * system arrives with the lazily loaded module, and keeps the base's `static extension` object as it is, so the
 * registry files it under the same types and name. Per push it costs one read of the bound target; only a skipped
 * filter with an area goes further. Nothing is allocated past the first such filter at each depth.
 *
 * @param pixi - The loaded Pixi module.
 * @returns The system class.
 */
export function createOffTargetFilterSystem(pixi: PixiModule): FilterSystemClass {
  /** Pixi's filter system, which draws nothing for a filter whose area is off its target. */
  class OffTargetFilterSystem extends pixi.FilterSystem implements UnwindingFilters {
    public static override readonly extension = pixi.FilterSystem.extension;

    /** Per depth of the filter stack: whether its content went to the scratch target. */
    private readonly diverted: boolean[] = [];

    /** Per depth: the binding found at the push, bound again at the pop. */
    private readonly found: Array<BindState | undefined> = [];

    /** Per depth: the target bound after the push, the filter's input when it runs. */
    private readonly surfaces: Array<RenderSurface | undefined> = [];

    /** The depth of the filter stack: pushes not popped yet. */
    private depth = 0;

    /** A render that threw is cleaned up: a pop draws nothing. */
    private unwinding = false;

    /** The bind options of the scratch target, made with it. */
    private scratch: { target: PixiTexture; clear: false } | undefined;

    /**
     * Pushes a filter as Pixi does; one Pixi skipped for its bounds while it has an area sends its content to the
     * scratch target.
     *
     * @param instruction - The push instruction.
     */
    public override push(instruction: FilterInstruction): void {
      const targets = this.renderer.renderTarget;
      const before = targets.renderSurface;
      const depth = this.depth;

      this.depth = depth + 1;
      super.push(instruction);

      // A filter that runs binds its input; one Pixi skipped leaves the target bound.
      const input = targets.renderSurface;
      const skipped = input === before;
      const effect = instruction.filterEffect;
      const divert =
        skipped &&
        effect.filterArea !== undefined &&
        effect.filterArea !== null &&
        wouldRun(effect.filters, this.renderer);

      this.diverted[depth] = divert;
      this.surfaces[depth] = input;

      if (!divert) return;

      this.found[depth] = targets.getBindState(this.found[depth]);
      targets.bind(this.scratchBind());
    }

    /** Pops a filter as Pixi does, and binds the target found at its push again when its content was diverted. */
    public override pop(): void {
      const depth = this.depth - 1;

      this.depth = depth;
      this.surfaces[depth] = undefined;
      super.pop();

      const found = this.found[depth];

      if (this.diverted[depth] !== true || found === undefined) return;

      this.diverted[depth] = false;
      this.renderer.renderTarget.bind(found);
    }

    /**
     * Pops every filter a render that threw left pushed, so the next render starts with none and Pixi's pool gets
     * their textures back. Nothing is drawn: the broken picture is not shown, and a draw would ask the canvas for a
     * texture. A filter that throws again is popped all the same: Pixi takes it off its stack first.
     *
     * @param before - Runs before each pop, with the target the filter's push left bound.
     */
    public unwind(before: (surface?: RenderSurface) => void): void {
      this.unwinding = true;

      while (this.depth > 0) {
        before(this.surfaces[this.depth - 1]);

        try {
          this.pop();
        } catch {
          // The filter of the broken frame: it is off the stack, and its picture is not shown.
        }
      }

      this.unwinding = false;
    }

    /**
     * Draws a filter as Pixi does; nothing while a broken render is unwound.
     *
     * @param filter - The filter.
     * @param input - What it reads.
     * @param output - What it draws into.
     * @param clear - Whether the output is cleared first.
     */
    public override applyFilter(
      filter: ApplyArguments[0],
      input: ApplyArguments[1],
      output: ApplyArguments[2],
      clear: ApplyArguments[3]
    ): void {
      if (!this.unwinding) super.applyFilter(filter, input, output, clear);
    }

    /** Destroys the scratch target with the system. */
    public override destroy(): void {
      this.scratch?.target.destroy(true);
      this.scratch = undefined;
      super.destroy();
    }

    /**
     * The bind options of the 1 × 1 scratch target, made at the first diverted filter.
     *
     * @returns The options, kept: Pixi reads them and holds none of them.
     */
    private scratchBind(): { target: PixiTexture; clear: false } {
      this.scratch ??= {
        target: pixi.RenderTexture.create({ width: 1, height: 1, label: "filter off target" }),
        clear: false
      };

      return this.scratch;
    }
  }

  return OffTargetFilterSystem;
}

/**
 * Swaps Pixi's filter system for the renderer's in the module's extension registry: `remove` frees the name on every
 * backend, `add` puts the subclass in under it. Every application made afterwards runs its filters with it. The
 * registry is global to the module object, so the remover matters: it swaps Pixi's own system back.
 *
 * @param pixi - The loaded Pixi module.
 * @returns The installed class, which the counting system of a dev or agent build extends, and the remover.
 * @throws {TypeError} When the module has no `FilterSystem` to subclass.
 */
export function installOffTargetFilterSystem(pixi: PixiModule): {
  system: FilterSystemClass;
  remove: () => void;
} {
  const system = createOffTargetFilterSystem(pixi);

  pixi.extensions.remove(pixi.FilterSystem);
  pixi.extensions.add(system);

  return {
    system,
    remove: (): void => {
      pixi.extensions.remove(system);
      pixi.extensions.add(pixi.FilterSystem);
    }
  };
}
