/**
 * @file renderer plugin — the harness of the warm-up tests of F258: the build pause and the progress event. Not a test
 * file. A renderer over the real Pixi of `stagePixi` with the warm-up on, one frame as world and the renderer run it,
 * the probes drawn and the `renderer:warm-progress` payloads emitted, in order.
 */
import type { Config, PixiContainer } from "../types";
import { createMockRenderer, type MockRenderer } from "./mock-renderer";
import { type StagePixi, stagePixi } from "./stage-pixi";

/** One frame's work: the probes it drew, and whether the stage was drawn. */
export type WarmFrame = { drawn: boolean; probes: string[] };

/** A running renderer with the warm-up on. */
export type WarmRun = {
  mock: MockRenderer;
  stage: StagePixi;
  /** The subject of every probe drawn since the start, in order: `"sprite"`, `"filter"`, … */
  probes: string[];
  /** The payloads of `renderer:warm-progress`, in order. */
  progress(): Array<{ done: number; total: number }>;
  /**
   * One frame: world's frame start, the sync pass, the change sets closed, then input and render.
   *
   * @param between - Runs after the pass, before the render phase: a commit, a hand-over.
   */
  frame(between?: () => void): WarmFrame;
  /** Frames in a row; answers how many were drawn. */
  frames(count: number): number;
};

/**
 * The subject of a probe root while it is rendered: the label of its one node, the clip's inner node for a clip.
 *
 * @param root - The probe root.
 * @returns The subject, `"filter"` for the holder of a filter.
 */
function subjectOf(root: PixiContainer): string {
  let node: PixiContainer | undefined = root.children[0];

  if (node?.label === "renderer.warm.clip") node = node.children[0]?.children[0];

  return (node?.label ?? "nothing").replace("renderer.warm.", "");
}

/**
 * Starts the renderer over the real Pixi of `stagePixi`, WebGPU, with `warm: 1` unless the config says otherwise, and
 * watches every probe. No frame runs yet.
 *
 * @param config - Config overrides of the renderer.
 * @param without - A class the module lacks, as a trimmed Pixi does.
 * @param firstScreen - The first screen stood already (F281): nothing is held back for it.
 * @param beforeStart - Runs on the made renderer before its start: the page of a pipeline Worker (F258).
 * @returns The running renderer.
 */
export async function startWarmRun(
  config: Partial<Config> = {},
  without?: string,
  firstScreen = true,
  beforeStart?: (mock: MockRenderer) => void
): Promise<WarmRun> {
  const stage = stagePixi({});
  const module =
    without === undefined
      ? stage.module
      : ({ ...stage.module, [without]: undefined } as unknown as typeof stage.module);
  const mock = createMockRenderer({
    config: { warm: 1, ...config, loadPixi: () => Promise.resolve(module) }
  });
  const probes: string[] = [];

  beforeStart?.(mock);
  await mock.start();
  mock.ctx.state.sync.warm.open = firstScreen;
  mock.world.projection.setLayers([{ name: "items", sort: "order" }]);
  stage.last().renderer.watchers.push(call => {
    if (call.container.label === "renderer.warm") probes.push(subjectOf(call.container));
  });

  const frame = (between?: () => void): WarmFrame => {
    const renders = stage.renders();
    const before = probes.length;

    mock.runPhase("input");
    mock.world.startFrame();
    mock.modules.sync.pass();
    mock.world.clearChanges();
    between?.();
    mock.runPhase("render");

    return { drawn: stage.renders() > renders, probes: probes.slice(before) };
  };

  return {
    mock,
    stage,
    probes,
    progress: () =>
      mock.emitted
        .filter(event => event.name === "renderer:warm-progress")
        .map(event => event.payload as { done: number; total: number }),
    frame,
    frames: count => {
      let drawn = 0;

      for (let index = 0; index < count; index += 1) drawn += frame().drawn ? 1 : 0;

      return drawn;
    }
  };
}
