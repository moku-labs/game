import * as pixi from "pixi.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NineSlice, Sprite, Transform } from "../../components";
import { addDrawer, nameBundles } from "../../sync/asks";
import { type Drawn, startDrawn } from "../demand-harness";

// ---------------------------------------------------------------------------
// F-UNLOAD-DRAWN: a bundle unloaded in the `signals` phase, after the sync
// pass and before the render, over Pixi's own render groups, sprite pipe and
// batcher. The texture went while its sprite was about to be drawn: Pixi threw
// at `alphaMode`, and every frame after it at `renderPipeId`. A picture on the
// screen stays for who draws it, and is freed when the last of them lets go.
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
  const run = await startDrawn({ batches: true, fallback: false, ...options });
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
  // Bug: the frames between the unload and the scene change showed a magenta square in the place of the picture.
  it("draws on with its picture, untinted, and frees it when its last view goes", async () => {
    const { run, table, unload, frame, textureOf, a } = await start();
    const gone = table.get("win.a") as pixi.Texture;
    const source = gone.source;
    const twin = run.spawn(Sprite({ texture: "win.a" }), Transform({ x: 200, y: 200 }));

    frame();
    // A new sprite makes Pixi build its instructions in the frame of the unload, as a scene in motion does.
    run.spawn(Sprite({ texture: "home.c" }), Transform({ x: 350, y: 50 }));
    expect(() => frame(() => unload("win.a", "win.b"))).not.toThrow();

    for (let index = 0; index < 5; index += 1) {
      run.mock.world.ecs.set(a, Transform, { x: 60 + index });
      run.mock.world.ecs.set(a, Sprite, { alpha: 0.9 - index / 10 });
      expect(() => frame()).not.toThrow();
      expect(textureOf(a)).toBe(gone);
      expect((run.objectOf(a) as pixi.Sprite).tint).toBe(0xff_ff_ff);
    }

    run.mock.world.ecs.despawn(a);
    frame();
    expect(gone.destroyed).toBe(false);

    run.mock.world.ecs.despawn(twin);
    frame();
    expect([gone.destroyed, source.destroyed]).toEqual([true, true]);
  });

  it("gives a new view of the key the placeholder, not the picture that goes", async () => {
    const { run, table, unload, frame, textureOf, a } = await start();
    const gone = table.get("win.a") as pixi.Texture;

    frame(() => unload("win.a"));

    const late = run.spawn(Sprite({ texture: "win.a" }), Transform({ x: 200, y: 200 }));

    frame();

    expect(textureOf(a)).toBe(gone);
    expect(textureOf(late)).not.toBe(gone);
    expect((run.objectOf(late) as pixi.Sprite).tint).not.toBe(0xff_ff_ff);
  });

  it("lets the picture go when its view draws another key", async () => {
    const { run, table, unload, frame, textureOf, a } = await start();
    const gone = table.get("win.a") as pixi.Texture;

    frame(() => unload("win.a"));
    run.mock.world.ecs.set(a, Sprite, { texture: "home.c" });
    frame();

    expect(textureOf(a)).toBe(table.get("home.c"));
    expect(gone.destroyed).toBe(true);
  });

  // Bug: a pooled sprite would keep the freed texture, and the next view to take it out would be built with it.
  it("leaves no freed picture on a pooled sprite", async () => {
    const { run, table, unload, frame, a } = await start();
    const gone = table.get("win.a") as pixi.Texture;
    const object = run.objectOf(a) as pixi.Sprite;

    frame(() => unload("win.a"));
    run.mock.world.ecs.despawn(a);
    frame();

    expect(gone.destroyed).toBe(true);
    if (!object.destroyed) expect(object.texture.destroyed).toBe(false);
  });

  it("keeps the picture of a panel too", async () => {
    const { run, table, unload, frame } = await start();
    const gone = table.get("win.a") as pixi.Texture;
    const panel = run.spawn(
      NineSlice({ texture: "win.a", width: 100, height: 60 }),
      Transform({ x: 300, y: 300 })
    );

    frame();
    run.mock.world.ecs.despawn(
      [...run.mock.ctx.state.sync.views.keys()].find(entity => entity !== panel) as number
    );
    frame(() => unload("win.a"));
    frame();

    expect((run.objectOf(panel) as pixi.NineSliceSprite).texture).toBe(gone);
    expect(gone.destroyed).toBe(false);

    run.mock.world.ecs.despawn(panel);
    frame();
    expect(gone.destroyed).toBe(true);
  });

  // Bug: a bundle a scene left goes in phase `sync` before the pass, when the labels are laid out already: one drawn with
  // it threw in the same frame.
  it("frees one no view draws at the end of its frame, not in the middle", async () => {
    const { run, table, frame } = await start();
    const gone = file();
    const label = new pixi.Sprite(gone);

    table.set("free", gone);
    run.stage.last().stage.addChild(label);

    expect(() =>
      frame(noop, () => {
        run.mock.api.sync.textures.destroy(gone);
        expect(gone.destroyed).toBe(false);
      })
    ).not.toThrow();
    expect(gone.destroyed).toBe(true);
    label.destroy();
  });

  it("frees it in a frame that is not drawn too", async () => {
    const { run, table, unload, frame, a } = await start();
    const gone = table.get("win.a") as pixi.Texture;

    run.mock.world.ecs.despawn(a);
    frame();
    frame();
    const before = run.stage.renders();

    frame(() => unload("win.a"));

    expect(run.stage.renders()).toBe(before);
    expect(gone.destroyed).toBe(true);
  });

  it("shows the new texture when the bundle is loaded again, and frees the old one", async () => {
    const { table, unload, frame, textureOf, a } = await start();
    const gone = table.get("win.a") as pixi.Texture;
    const back = file();

    frame(() => {
      unload("win.a");
      table.set("win.a", back);
    });

    expect(textureOf(a)).toBe(gone);
    expect(gone.destroyed).toBe(false);

    frame();

    expect(textureOf(a)).toBe(back);
    expect([gone.destroyed, back.destroyed]).toEqual([true, false]);
  });

  it("frees a slice with its view and the page once, after the last view of any slice", async () => {
    const { run, table, frame, a, c } = await start();
    const { textures } = run.mock.api.sync;
    const page = file();
    const left = textures.slice(page, { x: 0, y: 0, width: 16, height: 16 });
    const right = textures.slice(page, { x: 16, y: 0, width: 16, height: 16 });
    const freed = vi.spyOn(page, "destroy");

    table.set("win.a", left);
    table.set("home.c", right);
    textures.invalidate(["win.a", "home.c"]);
    frame();
    frame(() => {
      table.delete("win.a");
      table.delete("home.c");
      for (const texture of [left, left, right, page]) textures.destroy(texture);
    });
    run.mock.world.ecs.despawn(a);
    frame();

    expect([left.destroyed, right.destroyed, page.destroyed]).toEqual([true, false, false]);

    run.mock.world.ecs.despawn(c);
    frame();

    expect([right.destroyed, page.destroyed, freed.mock.calls.length]).toEqual([true, true, 1]);
  });

  it("draws on with the crop of a cover picture, a resized one too", async () => {
    const { run, table, unload, frame, textureOf, a } = await start();
    const gone = table.get("win.a") as pixi.Texture;
    const cover = run.spawn(
      Sprite({ texture: "win.a", width: 40, height: 20, fit: "cover" }),
      Transform({ x: 300, y: 300 })
    );

    run.mock.world.ecs.despawn(a);
    frame();

    const crop = textureOf(cover);

    run.spawn(Sprite({ texture: "home.c" }), Transform({ x: 350, y: 50 }));
    expect(() => frame(() => unload("win.a"))).not.toThrow();
    expect(() => frame()).not.toThrow();
    expect(textureOf(cover)).toBe(crop);

    run.mock.world.ecs.set(cover, Sprite, { width: 20 });
    expect(() => frame()).not.toThrow();
    expect(textureOf(cover).source).toBe(gone.source);

    run.mock.world.ecs.despawn(cover);
    frame();
    expect(gone.destroyed).toBe(true);
  });

  it("goes at once outside a frame when nothing draws it, and stays when something does", async () => {
    const { run, table, unload, frame, a } = await start();
    const [drawnOne, other] = [table.get("win.a"), table.get("win.b")] as pixi.Texture[];

    run.mock.world.ecs.despawn(
      [...run.mock.ctx.state.sync.views.keys()].find(entity => entity === a + 1) as number
    );
    frame();
    unload("win.a", "win.b");

    expect([drawnOne?.destroyed, other?.destroyed]).toEqual([false, true]);
    expect(() => frame()).not.toThrow();

    run.mock.world.ecs.despawn(a);
    frame();
    expect(drawnOne?.destroyed).toBe(true);
  });

  it("goes with a stopped renderer, drawn or not", async () => {
    const { run, table, unload, frame } = await start();
    const gone = table.get("win.a") as pixi.Texture;

    frame(() => unload("win.a"));
    expect(gone.destroyed).toBe(false);

    run.mock.stop();
    drawn = undefined;

    expect(gone.destroyed).toBe(true);
  });

  it("stays while a plugin with objects of its own draws it", async () => {
    const { run, frame } = await start();
    const { textures } = run.mock.api.sync;
    const icon = file();
    let draws = true;
    const remove = addDrawer(textures, note => {
      if (draws) note(icon, "hud.coin");
    });

    frame(() => textures.destroy(icon));
    frame();
    expect(icon.destroyed).toBe(false);

    draws = false;
    frame();
    expect(icon.destroyed).toBe(true);
    remove();
  });

  it("warns once in a dev build when a view holds it for ten seconds, with the key and the bundle", async () => {
    vi.stubGlobal("__MOKU_GAME_DEV__", true);

    const { run, table, unload, frame } = await start();
    const gone = table.get("win.a") as pixi.Texture;
    const { warn } = run.mock.ctx.log;
    const said = (): unknown[] =>
      vi.mocked(warn).mock.calls.filter(([text]) => String(text).includes("unloaded bundle"));
    const { sync } = run.mock.modules;
    const at = (elapsed: number): void =>
      sync.freeGoing({ delta: 16, elapsed, scale: 1, frame: 1, idle: false });

    nameBundles(run.mock.api.sync.textures, () => "win");
    frame();
    run.mock.runPhase("input");
    unload("win.a", "win.b");
    at(1000);
    at(10_999);
    expect(said()).toHaveLength(0);

    at(11_000);
    at(30_000);
    expect(said()).toEqual([[expect.any(String), { key: "win.a", bundle: "win" }]]);
    expect(gone.destroyed).toBe(false);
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
    const { run, table, unload, frame, a, b } = await start();
    const gone = table.get("win.a") as pixi.Texture;

    run.mock.world.ecs.despawn(a);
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
