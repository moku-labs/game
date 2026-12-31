/**
 * @file renderer/host — what a render that threw leaves behind (F-UNLOAD-DRAWN). Pixi 8.22 has no clean-up of its own: a
 * throw in the middle of a build leaves the render group's instruction list half made and marked as built, so every
 * later frame reads the holes of its change list and throws at `renderPipeId`, until something else changes the
 * structure. A throw in the middle of the draw leaves filters pushed, masks open and uniforms piled up. `recoverRender`
 * puts the renderer back to where a render begins, through Pixi's public surface alone, so the next render builds
 * everything again. Nothing here runs in a frame that did not throw.
 */
import type { PixiApplication, PixiContainer, PixiModule } from "../types";
import type { RenderSurface, UnwindingFilters } from "./filter-skip";
import type { AbandoningTargets } from "./render-pass";

/** Pixi's renderer, WebGPU or WebGL: the engine never makes a canvas one. */
type Renderer = Extract<PixiApplication["renderer"], { stencil: unknown }>;

/** The render group of a container. */
type Group = NonNullable<PixiContainer["renderGroup"]>;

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
 * A group cached as a texture draws its texture again too: the broken render marked it drawn, and on WebGPU never
 * submitted what it drew.
 *
 * @param group - The render group.
 */
function rebuildGroup(group: Group): void {
  group.structureDidChange = true;
  if (group.isCachedAsTexture) group.textureNeedsUpdate = true;

  for (const child of group.renderGroupChildren) rebuildGroup(child);
}

/**
 * Hangs a rendered container where it hung, and makes Pixi compute its own transform again: a render into a texture
 * lends it another. Its group hangs under the nearest group above it, read from the tree: the render itself may have
 * made the group, so there was none to note before it.
 *
 * @param container - The container that was rendered.
 * @param parent - Its parent before the render.
 */
function putBack(container: PixiContainer, parent: PixiContainer["parent"]): void {
  container.parent = parent;

  let above = parent;

  while (above && !above.renderGroup) above = above.parent;

  if (container.renderGroup) {
    // eslint-disable-next-line unicorn/no-null -- `null` is Pixi's word for no parent, whatever its type says.
    container.renderGroup.renderGroupParent = (above?.renderGroup ?? null) as Group;
  }

  const { x } = container.position;

  // Pixi computes a transform again only when a part of it moved.
  container.position.x = x + 1;
  container.position.x = x;
}

/**
 * Closes the stencil masks of the bound target, of the root one, and of a filter's input: a render that threw left the
 * targets under it with their masks open, and an input goes back to Pixi's pool as it stands.
 *
 * @param renderer - Pixi's renderer.
 * @param pixi - The loaded module.
 * @param surface - The input of the filter popped next, when one is.
 */
function closeMasks(renderer: Renderer, pixi: PixiModule, surface?: RenderSurface): void {
  const targets = renderer.renderTarget;
  const { DISABLED } = pixi.STENCIL_MODES;
  const input = surface && targets.getRenderTarget(surface);

  for (const target of [input, targets.renderTarget, targets.rootRenderTarget]) {
    // Before the first bind Pixi holds none, whatever its types say.
    if (!target) continue;

    const gpuTarget = targets.getGpuRenderTarget(target);

    gpuTarget.maskStackIndex = 0;
    gpuTarget.stencilMode = DISABLED;
    gpuTarget.stencilReference = 0;
  }

  // WebGPU: a canvas nothing was drawn into stays untouched, so the player keeps the picture before the broken frame. The
  // stencil mode would begin its pass.
  (targets as Partial<AbandoningTargets>).abandon?.();

  // The mode the backend holds now, of the bound target; with no pass open its reference has none to go to, and the next
  // pass starts from 0.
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
 * @param parent - Its parent before the render: Pixi takes a container off it for the render.
 */
export function recoverRender(
  renderer: PixiApplication["renderer"],
  pixi: PixiModule,
  container: PixiContainer,
  parent: PixiContainer["parent"]
): void {
  const gpu = renderer as Renderer;
  const masks = (surface?: RenderSurface): void => attempt(() => closeMasks(gpu, pixi, surface));

  attempt(() => putBack(container, parent));

  // The filters first: an input goes back to Pixi's pool, which must have no mask of the broken frame.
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
