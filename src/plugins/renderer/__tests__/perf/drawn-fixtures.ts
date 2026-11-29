/**
 * @file renderer — the fixture of the drawn-size perf files (change 2026-11-29-pack-drawn-size, R9). Not a test file.
 * Built outside the measured window.
 */
import * as pixi from "pixi.js";
import { Sprite, Transform } from "../../components";
import type { PixiTexture } from "../../types";
import { startDrawn } from "../demand-harness";

/** The views of the board. */
const VIEWS = 200;

/** The keys they draw, each a texture with a limit. */
const KEYS = 10;

/**
 * A board of 200 sprite views over the real Pixi of `stagePixi`, 20 of each of 10 keys whose 100 x 100 textures came
 * with `drawn: 100`, all drawn at their source size (a legal size); the frames that build and draw it have run. Each
 * call walks every view: the clock it is handed moves on by a second at every call.
 *
 * @returns One walk of the dev check of the drawn size.
 */
export async function drawnBoard(): Promise<() => void> {
  const drawn = await startDrawn({ onDemand: false, builds: true, dev: true });
  const { mock } = drawn;
  const page = new pixi.Texture({ source: new pixi.TextureSource({ width: 1024, height: 1024 }) });
  const textures = new Map<string, PixiTexture>();

  for (let index = 0; index < KEYS; index += 1) {
    const frame = { x: index * 100, y: 0, width: 100, height: 100 };

    textures.set(`board.item${index}`, mock.api.sync.textures.slice(page, frame, { drawn: 100 }));
  }

  mock.api.sync.textures.provide(key => textures.get(key));

  for (let index = 0; index < VIEWS; index += 1) {
    drawn.spawn(
      Transform({ x: (index % 20) * 50, y: Math.floor(index / 20) * 50 }),
      Sprite({ texture: `board.item${index % KEYS}` })
    );
  }

  drawn.frames(2);

  const { sync } = mock.modules;
  const state = mock.ctx.state.sync;
  let now = 0;

  sync.checkDrawnSize(now);

  if (
    state.drawnCheckAt === 0 ||
    state.byKey.size !== KEYS ||
    state.views.size < VIEWS ||
    state.drawnWarned.size > 0
  ) {
    throw new Error(
      "perf fixture: the drawn board does not walk 200 views of 10 keys at a legal size"
    );
  }

  return () => {
    now += 1000;
    sync.checkDrawnSize(now);
  };
}
