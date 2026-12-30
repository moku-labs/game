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

/** No work in a frame. */
function noop(): void {}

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

  /** One frame with work after its sync pass, where `signals` runs, and before it, where a scene that was left goes. */
  const frame = (signals: () => void = noop, before: () => void = noop): void => {
    run.mock.runPhase("input");
    before();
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

/** Puts a destroyed texture under a view behind the engine's back: only Pixi can tell, in its build. */
function breakView(view: pixi.Sprite): void {
  const broken = file();

  view.texture = broken;
  broken.destroy(true);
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

  // Bug: a bundle a scene left goes in phase `sync` before the pass, when the labels are laid out already: one drawn with
  // it threw in the same frame.
  it("frees it at the end of a frame too when it went before the sync pass", async () => {
    const { run, table, unload, frame } = await start();
    const gone = table.get("win.a") as pixi.Texture;
    const label = new pixi.Sprite(gone);

    run.stage.last().stage.addChild(label);

    expect(() =>
      frame(noop, () => {
        unload("win.a");
        expect(gone.destroyed).toBe(false);
      })
    ).not.toThrow();
    expect(gone.destroyed).toBe(true);
    label.destroy();
  });

  it("frees it in a frame that is not drawn too", async () => {
    const { run, table, unload, frame } = await start();
    const gone = table.get("win.a") as pixi.Texture;

    // The sprite is off the screen, so nothing marks the frame.
    frame();
    frame();
    const before = run.stage.renders();

    frame(() => unload("win.a"));

    expect(run.stage.renders()).toBe(before);
    expect(gone.destroyed).toBe(true);
  });

  it("shows the new texture when the bundle is loaded again in the same frame", async () => {
    const { table, unload, frame, textureOf, a } = await start();
    const gone = table.get("win.a") as pixi.Texture;
    const back = file();

    frame(() => {
      unload("win.a");
      table.set("win.a", back);
    });

    expect(gone.destroyed).toBe(true);
    expect(back.destroyed).toBe(false);

    frame();

    expect(textureOf(a)).toBe(back);
  });

  it("takes a texture destroyed twice once, and a slice before its page", async () => {
    const { run, table, frame } = await start();
    const { textures } = run.mock.api.sync;
    const page = file();
    const left = textures.slice(page, { x: 0, y: 0, width: 16, height: 16 });
    const right = textures.slice(page, { x: 16, y: 0, width: 16, height: 16 });

    // Two bundles on one page: "win.a" goes with its slice, "home.c" keeps drawing the page.
    table.set("win.a", left);
    table.set("home.c", right);
    textures.invalidate(["win.a", "home.c"]);
    frame();

    expect(() =>
      frame(() => {
        textures.destroy(left);
        textures.destroy(left);
      })
    ).not.toThrow();

    expect(left.destroyed).toBe(true);
    expect(right.destroyed).toBe(false);
    expect(page.source.destroyed).toBe(false);

    // The page goes with its last slice.
    frame(() => {
      textures.destroy(right);
      textures.destroy(page);
    });

    expect(right.destroyed).toBe(true);
    expect(page.destroyed).toBe(true);
  });

  it("draws the cover crop of a texture destroyed in the frame", async () => {
    const { run, unload, frame, textureOf } = await start();
    const cover = run.spawn(
      Sprite({ texture: "win.a", width: 40, height: 20, fit: "cover" }),
      Transform({ x: 300, y: 300 })
    );

    frame();

    const crop = textureOf(cover);

    run.spawn(Sprite({ texture: "home.c" }), Transform({ x: 350, y: 50 }));
    expect(() => frame(() => unload("win.a"))).not.toThrow();
    expect(crop.destroyed).toBe(true);
    expect(() => frame()).not.toThrow();
  });

  it("goes at once outside a frame, as on a page in the background", async () => {
    const { table, unload, frame } = await start();
    const gone = table.get("win.a") as pixi.Texture;

    unload("win.a");

    expect(gone.destroyed).toBe(true);
    expect(() => frame()).not.toThrow();
  });

  it("goes with a renderer stopped before the end of the frame", async () => {
    const { run, table, unload } = await start();
    const gone = table.get("win.a") as pixi.Texture;

    run.mock.runPhase("input");
    unload("win.a");
    expect(gone.destroyed).toBe(false);

    run.mock.stop();
    drawn = undefined;

    expect(gone.destroyed).toBe(true);
  });
});

describe("a render that threw", () => {
  it("is followed by a frame that draws", async () => {
    const { run, table, frame, a } = await start({ onDemand: false });
    const sprite = run.objectOf(a) as pixi.Sprite;

    breakView(sprite);
    run.spawn(Sprite({ texture: "home.c" }), Transform({ x: 350, y: 50 }));
    expect(() => frame()).toThrow(/alphaMode/);

    sprite.texture = table.get("win.a") as pixi.Texture;

    const before = run.stage.renders();

    expect(() => frame()).not.toThrow();
    expect(run.stage.renders()).toBe(before + 1);
  });

  it("frees the textures destroyed in that frame", async () => {
    const { run, table, unload, frame, b } = await start();
    const gone = table.get("win.a") as pixi.Texture;

    breakView(run.objectOf(b) as pixi.Sprite);
    run.spawn(Sprite({ texture: "home.c" }), Transform({ x: 350, y: 50 }));
    expect(() => frame(() => unload("win.a"))).toThrow(/alphaMode/);

    expect(gone.destroyed).toBe(true);
  });

  it("asks for one whole frame after it on a still screen, and no more while the failure stands", async () => {
    const { run, frame, a } = await start();
    const sprite = run.objectOf(a) as pixi.Sprite;
    let failed = 0;

    breakView(sprite);
    run.spawn(Sprite({ texture: "home.c" }), Transform({ x: 350, y: 50 }));

    for (let index = 0; index < 10; index += 1) {
      try {
        frame();
      } catch {
        failed += 1;
      }
    }

    // The frame that broke and the one it asked for; without the ask the half-drawn screen would stand.
    expect(failed).toBe(2);
  });

  it("asks for a whole frame again when a later frame breaks after a good one", async () => {
    const { run, table, frame, a } = await start();
    const sprite = run.objectOf(a) as pixi.Sprite;

    /** Breaks the scene, runs ten frames and counts those that threw; then mends it and draws. */
    const breakOnce = (x: number): number => {
      let failed = 0;

      breakView(sprite);
      run.spawn(Sprite({ texture: "home.c" }), Transform({ x, y: 50 }));

      for (let index = 0; index < 10; index += 1) {
        try {
          frame();
        } catch {
          failed += 1;
        }
      }

      sprite.texture = table.get("win.a") as pixi.Texture;
      run.spawn(Sprite({ texture: "home.c" }), Transform({ x, y: 80 }));
      frame();

      return failed;
    };

    expect([breakOnce(350), breakOnce(300)]).toEqual([2, 2]);
  });

  // Bug: the render that threw made the group, so there was no place to note before it, and the view was drawn without
  // the place, scale and alpha of what stands above it for good.
  it.each([
    "renderTo",
    "renderProbe"
  ] as const)("%s hangs a group it made itself under the group above, when it throws", async kind => {
    const { run } = await start();
    const { host } = run.mock.modules;
    const { stage } = run.stage.last();
    const between = new pixi.Container();
    const top = new pixi.Container();
    const view = new pixi.Sprite(file());
    const target = pixi.RenderTexture.create({ width: 8, height: 8 });

    stage.addChild(between);
    between.addChild(top);
    top.addChild(view);
    breakView(view);

    expect(top.isRenderGroup).toBe(false);
    expect(() =>
      kind === "renderTo"
        ? host.renderTo(top, target, new pixi.Matrix(), true)
        : host.renderProbe(top, target)
    ).toThrow();

    expect(top.parent).toBe(between);
    expect(top.renderGroup.renderGroupParent).toBe(stage.renderGroup);
  });

  it("puts a container rendered into a texture back where it hung, with its own transform", async () => {
    const { run } = await start();
    const { host } = run.mock.modules;
    const parent = new pixi.Container();
    const top = new pixi.Container();
    const view = new pixi.Sprite(file());
    const target = pixi.RenderTexture.create({ width: 8, height: 8 });

    top.position.set(7.25, 9);
    parent.addChild(top);
    top.addChild(view);
    run.stage.last().stage.addChild(parent);
    breakView(view);

    expect(() => host.renderTo(top, target, new pixi.Matrix(2, 0, 0, 2, 100, 100), true)).toThrow();

    expect(top.parent).toBe(parent);
    expect(top.position.x).toBe(7.25);
    top.updateLocalTransform();
    expect([top.localTransform.a, top.localTransform.tx, top.localTransform.ty]).toEqual([
      1, 7.25, 9
    ]);

    view.texture = file();
    expect(() => host.renderTo(top, target, new pixi.Matrix(), true)).not.toThrow();
  });
});
