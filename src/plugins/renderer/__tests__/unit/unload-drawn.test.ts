import * as pixi from "pixi.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Sprite, Transform } from "../../components";
import { type Drawn, startDrawn } from "../demand-harness";

// ---------------------------------------------------------------------------
// F-UNLOAD-DRAWN: a bundle unloaded in the `signals` phase, after the sync
// pass and before the render, over Pixi's own render groups, sprite pipe and
// batcher. The texture went while its sprite was about to be drawn: Pixi threw
// at `alphaMode`, and every frame after it at `renderPipeId`.
// ---------------------------------------------------------------------------

let drawn: Drawn | undefined;

afterEach(() => {
  drawn?.mock.stop();
  drawn = undefined;
  vi.unstubAllGlobals();
});

/** A texture over a source of its own, as a loaded file is. */
function file(): pixi.Texture {
  return new pixi.Texture({ source: new pixi.TextureSource({ width: 32, height: 32 }) });
}

/** The scene: two sprites of a bundle and one of another, with a texture table a test edits. */
async function start(options: { onDemand?: boolean } = {}) {
  const run = await startDrawn({ batches: true, ...options });
  const table = new Map<string, pixi.Texture>([
    ["win.a", file()],
    ["win.b", file()],
    ["home.c", file()]
  ]);

  drawn = run;
  run.mock.api.sync.textures.provide(key => table.get(key));

  const spawn = (texture: string, x: number) =>
    run.spawn(Sprite({ texture }), Transform({ x, y: 50 }));
  const [a, b, c] = [spawn("win.a", 50), spawn("win.b", 150), spawn("home.c", 250)];

  /** What `assets` does at an unload: the records go, the textures are destroyed, the keys are invalidated. */
  const unload = (...keys: string[]): void => {
    for (const key of keys) {
      const texture = table.get(key);

      table.delete(key);
      if (texture !== undefined) run.mock.api.sync.textures.destroy(texture);
    }

    run.mock.api.sync.textures.invalidate(keys);
  };

  /** One frame with work between its sync pass and its render, where `signals` runs. */
  const frame = (signals: () => void = () => undefined): void => {
    run.mock.modules.sync.pass();
    run.mock.world.clearChanges();
    signals();
    run.mock.runPhase("render");
  };

  const textureOf = (entity: typeof a): pixi.Texture =>
    (run.objectOf(entity) as pixi.Sprite).texture;

  frame();

  return { run, table, unload, frame, textureOf, a, b, c };
}

describe("a bundle unloaded while it is drawn", () => {
  it("draws the frame of the unload without a throw and frees the texture in that frame", async () => {
    const { run, table, unload, frame, textureOf, a } = await start();
    const gone = table.get("win.a") as pixi.Texture;
    const source = gone.source;

    // A new sprite makes Pixi build its instructions in the frame of the unload, as a scene in motion does.
    run.spawn(Sprite({ texture: "home.c" }), Transform({ x: 350, y: 50 }));
    expect(() => frame(() => unload("win.a", "win.b"))).not.toThrow();

    expect(gone.destroyed).toBe(true);
    expect(source.destroyed).toBe(true);

    expect(() => frame()).not.toThrow();
    expect(textureOf(a)).not.toBe(gone);
    expect(textureOf(a).destroyed).toBe(false);
  });
});

describe("a render that threw", () => {
  it("is followed by a frame that draws", async () => {
    const { run, table, frame, a } = await start({ onDemand: false });
    const sprite = run.objectOf(a) as pixi.Sprite;
    const broken = file();

    // A texture the engine does not own goes under the view: only Pixi can tell, in the middle of its build.
    sprite.texture = broken;
    broken.destroy(true);
    run.spawn(Sprite({ texture: "home.c" }), Transform({ x: 350, y: 50 }));
    expect(() => frame()).toThrow(/alphaMode/);

    sprite.texture = table.get("win.a") as pixi.Texture;

    const before = run.stage.renders();

    expect(() => frame()).not.toThrow();
    expect(run.stage.renders()).toBe(before + 1);
  });
});
