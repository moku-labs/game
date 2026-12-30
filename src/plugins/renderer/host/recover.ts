/**
 * @file renderer/host — what a render that threw leaves behind (F-UNLOAD-DRAWN). Pixi 8.22 has no clean-up of its own: a
 * throw in the middle of a build leaves the render group's instruction list half made and marked as built, so every
 * later frame reads the holes of its change list and throws at `renderPipeId`, until something else changes the
 * structure. A throw in the middle of the draw leaves filters pushed, masks open and uniforms piled up. `recoverRender`
 * puts the renderer back to where a render begins, through Pixi's public surface alone, so the next render builds
 * everything again. Nothing here runs in a frame that did not throw.
 */
import type { PixiApplication, PixiContainer, PixiModule } from "../types";

/** Pixi's renderer, WebGPU or WebGL: the engine never makes a canvas one. */
type Renderer = Extract<PixiApplication["renderer"], { stencil: unknown }>;

/** The render group of a container. */
type Group = NonNullable<PixiContainer["renderGroup"]>;

/** Where a container hung before a render: Pixi takes it off its parents for the render and puts it back after. */
export type RenderPlace = {
  parent: PixiContainer["parent"];
  groupParent: Group["renderGroupParent"] | undefined;
};

/** A filter system that knows how many filters are pushed: the renderer's own (`filter-skip.ts`). */
type UnwindingFilters = { unwind(before: () => void): void };

/** How many blend modes are taken off Pixi's stack: more than any tree nests. */
const BLEND_DEPTH = 256;

/** Pixi's colour mask that writes every channel. */
const ALL_CHANNELS = 15;

/**
 * Runs one step of the clean-up; a step that throws never keeps the next ones from running. The throw that matters is
 * the render's own, which `host` throws on: a step fails when the broken render never reached what it cleans.
 *
 * @param step - The step.
 */
function attempt(step: () => void): void {
  try {
    step();
  } catch {
    // Nothing to clean there: see above.
  }
}

/**
 * Marks a render group and every group under it for a full build: Pixi then drops its change list and its instructions.
 *
 * @param group - The render group.
 */
function rebuildGroup(group: Group): void {
  group.structureDidChange = true;

  for (const child of group.renderGroupChildren) rebuildGroup(child);
}

/**
 * Hangs a rendered container where it hung, and makes Pixi compute its own transform again: a render into a texture
 * lends it another.
 *
 * @param container - The container that was rendered.
 * @param place - Where it hung.
 */
function putBack(container: PixiContainer, place: RenderPlace): void {
  container.parent = place.parent;

  if (container.renderGroup && place.groupParent !== undefined) {
    container.renderGroup.renderGroupParent = place.groupParent;
  }

  const { x } = container.position;

  // Pixi computes a transform again only when a part of it moved.
  container.position.x = x + 1;
  container.position.x = x;
}

/**
 * Closes the stencil masks of the bound target and of the root one, so the next render starts without one: a render
 * that threw inside a filter left the canvas under it with its masks open.
 *
 * @param renderer - Pixi's renderer.
 * @param pixi - The loaded module.
 */
function closeMasks(renderer: Renderer, pixi: PixiModule): void {
  const targets = renderer.renderTarget;
  const { DISABLED } = pixi.STENCIL_MODES;

  for (const target of [targets.renderTarget, targets.rootRenderTarget]) {
    // Before the first bind Pixi holds none, whatever its types say.
    if (!target) continue;

    const gpuTarget = targets.getGpuRenderTarget(target);

    gpuTarget.maskStackIndex = 0;
    gpuTarget.stencilMode = DISABLED;
    gpuTarget.stencilReference = 0;
  }

  // The mode the backend holds now, of the bound target.
  renderer.stencil.setStencilMode(DISABLED, 0);
}

/**
 * Takes what a broken build left off Pixi's blend mode stack. `buildStart` first: no advanced blend mode is open then,
 * so a pop adds no instruction.
 *
 * @param renderer - Pixi's renderer.
 * @param group - The rendered container's group; its instructions are built again anyway.
 */
function drainBlendModes(renderer: Renderer, group: Group): void {
  const pipe = renderer.renderPipes.blendMode;

  pipe.buildStart();

  for (let index = 0; index < BLEND_DEPTH; index += 1) pipe.popBlendMode(group.instructionSet);
}

/**
 * Puts Pixi back to where a render begins, after one threw: the container hangs where it hung, every render group under
 * it is built whole again, no filter is pushed, no mask is open, every channel is written, the open pass is ended, the
 * uniforms of the broken frame are dropped and the state Pixi remembers of the GPU is forgotten.
 *
 * @param renderer - Pixi's renderer.
 * @param pixi - The loaded module.
 * @param container - The container whose render threw.
 * @param place - Where it hung before the render.
 */
export function recoverRender(
  renderer: PixiApplication["renderer"],
  pixi: PixiModule,
  container: PixiContainer,
  place: RenderPlace
): void {
  const gpu = renderer as Renderer;
  const masks = (): void => attempt(() => closeMasks(gpu, pixi));

  attempt(() => putBack(container, place));

  // The filters first: a pop draws into the target under it, which must have no mask of the broken frame.
  attempt(() => gpu.colorMask.setMask(ALL_CHANNELS));
  masks();
  attempt(() => (gpu.filter as unknown as UnwindingFilters).unwind(masks));
  masks();

  attempt(() => gpu.renderTarget.finishRenderPass());
  attempt(() => {
    // WebGPU only: the uniforms of a frame share one buffer, emptied at the end of a render that went well.
    if ("uniformBatch" in gpu.renderPipes) gpu.renderPipes.uniformBatch.renderEnd();
  });
  attempt(() => gpu.resetState());

  const group = container.renderGroup;

  if (!group) return;

  attempt(() => drainBlendModes(gpu, group));
  // Last, so nothing above marks a group as built.
  rebuildGroup(group);
}
