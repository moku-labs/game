/**
 * @file The frame of the unload-while-drawn tests (F-UNLOAD-DRAWN): the sync phase and the render phase with nothing
 * unloaded, what every frame of a game pays for the textures that may wait for its end.
 */
import type { Time } from "../../../time/types";
import type { EcsApi, EcsInternal } from "../../../world/ecs/types";
import { createMockRenderer, type MockRenderer } from "../mock-renderer";

/** The frame's `Time`: the sync system reads nothing of it. */
const TIME: Readonly<Time> = { delta: 16, elapsed: 16, scale: 1, frame: 1, idle: false };

/** A started renderer, and what the window costs a frame. */
export type UnloadWindow = { mock: MockRenderer; step: () => void };

/**
 * Starts the mock renderer and hands over one frame's window: opened by the sync system, closed at the frame's end.
 *
 * @returns The renderer and the step.
 */
export async function unloadWindow(): Promise<UnloadWindow> {
  const mock = createMockRenderer();

  await mock.start();

  const { sync } = mock.modules;
  const ecs = mock.world.ecs as EcsApi & EcsInternal;
  const step = (): void => {
    ecs.runPhase("sync", TIME);
    sync.freeGoing();
  };

  step();

  return { mock, step };
}
