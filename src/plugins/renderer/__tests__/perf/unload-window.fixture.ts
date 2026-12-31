/**
 * @file The frame of the unload-while-drawn tests (F-UNLOAD-DRAWN) with nothing unloaded: what every frame of a game pays
 * for the textures that may wait for its end.
 */
import { createMockRenderer, type MockRenderer } from "../mock-renderer";

/** The frame of the window. */
const TIME = Object.freeze({ delta: 16, elapsed: 16.5, scale: 1, frame: 1, idle: false });

/** A started renderer, and what the window costs a frame. */
export type UnloadWindow = { mock: MockRenderer; step: () => void };

/**
 * Starts the mock renderer and hands over one frame's window: opened at its start, closed at its end.
 *
 * @returns The renderer and the step.
 */
export async function unloadWindow(): Promise<UnloadWindow> {
  const mock = createMockRenderer();

  await mock.start();

  const { sync } = mock.modules;
  const step = (): void => {
    sync.holdGoing();
    sync.freeGoing(TIME);
  };

  return { mock, step };
}
