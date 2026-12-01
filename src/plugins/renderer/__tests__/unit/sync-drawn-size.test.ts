import * as pixi from "pixi.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Layer } from "../../../world/ecs/define";
import type { AnyComponentValue, Entity, LayerSpec } from "../../../world/types";
import { Parent, Sprite, Transform } from "../../components";
import type { PixiTexture } from "../../types";
import { type Drawn, startDrawn } from "../demand-harness";

// ---------------------------------------------------------------------------
// Unit test of the dev warning of the drawn size (change 2026-11-29-pack-drawn-size, R9), over the whole renderer on
// the real Pixi of `stagePixi`, its render running Pixi's own render group system, so every view on the stage has a
// fresh world transform after the render. A texture made with `drawn` may be drawn at `drawn / max(width, height)`
// units per source px; a view on the stage drawn more than 5 % above it warns once for its key, at most one walk a
// second, in a dev build only.
// ---------------------------------------------------------------------------

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The warning's message. */
const MESSAGE = "renderer: a picture is drawn larger than its drawn size";

/** The layers of the stage, as `startDrawn` declares them. */
const LAYERS: readonly LayerSpec[] = [{ name: "items", sort: "order" }];

/** CSS px a unit: a phone smaller than the reference, so a stale transform (scale 1) reads twice as large. */
const PX_PER_UNIT = 0.5;

/** The owner of the build's entities. */
const OWNER = { kind: "plugin", name: "test" } as const;

/** A started stage, its page clock and the textures of its keys. */
type Stage = {
  drawn: Drawn;
  clock: { now: number };
  /** One frame at the clock moved on by `ms`. */
  frameAt(ms: number): void;
  /** The warnings of the drawn size so far. */
  warnings(): unknown[][];
};

/**
 * Starts the renderer over real Pixi with the engine's clock in the test's hands, the viewport at 0.5 CSS px a unit,
 * and three keys: `items.bow`, a 100 x 100 slice drawn at 100 units at most (1 unit per source px), `items.nine`, a
 * slice packed at half whose source is 200 x 100 drawn at 100 units (0.5 unit per source px), and `items.plain`, a
 * slice with no `drawn`.
 *
 * @param dev - Stubs `__MOKU_GAME_DEV__` true.
 * @returns The stage.
 */
async function startStage(dev = true): Promise<Stage> {
  const clock = { now: 10_000 };
  const drawn = await startDrawn({ onDemand: false, builds: true, ...(dev ? { dev } : {}) });
  const { mock } = drawn;
  const page = new pixi.Texture({ source: new pixi.TextureSource({ width: 512, height: 512 }) });
  const textures = new Map<string, PixiTexture>([
    [
      "items.bow",
      mock.api.sync.textures.slice(page, { x: 0, y: 0, width: 100, height: 100 }, { drawn: 100 })
    ],
    [
      "items.nine",
      mock.api.sync.textures.slice(
        page,
        { x: 200, y: 0, width: 100, height: 50, sourceWidth: 200, sourceHeight: 100 },
        { drawn: 100 }
      )
    ],
    ["items.plain", mock.api.sync.textures.slice(page, { x: 0, y: 200, width: 100, height: 100 })]
  ]);

  mock.api.sync.textures.provide(key => textures.get(key));

  const root = mock.modules.sync.root();

  if (root === undefined) throw new Error("no root");

  mock.ctx.state.viewport.scale = PX_PER_UNIT;
  mock.modules.viewport.apply(root);

  return {
    drawn,
    clock,
    frameAt: ms => {
      clock.now += ms;
      mock.setNow(clock.now);
      mock.world.startFrame();
      drawn.frame();
    },
    warnings: () => vi.mocked(mock.log.warn).mock.calls.filter(call => call[0] === MESSAGE)
  };
}

/**
 * A sprite of a key at a scale.
 *
 * @param key - The texture key.
 * @param scale - Its `Transform` scale.
 * @param extra - More components.
 * @returns Its components.
 */
function sprite(key: string, scale: number, ...extra: AnyComponentValue[]): AnyComponentValue[] {
  return [Transform({ scale }), Sprite({ texture: key }), ...extra];
}

describe("the dev warning of the drawn size", () => {
  // Bug: a picture shrunk for its drawn size is drawn larger on a screen with no visual test, and nobody sees it soft.
  it("warns once for a view 6 % over its limit, with the key, the drawn size and the size on screen", async () => {
    const stage = await startStage();

    stage.drawn.spawn(...sprite("items.bow", 1.06));
    stage.frameAt(1000);

    expect(stage.warnings()).toEqual([[MESSAGE, { key: "items.bow", drawn: 100, onScreen: 106 }]]);
  });

  // Bug: the 5 % margin is lost, so every rounding of a layout warns.
  it("stays quiet 4 % over its limit, and for a nine-slice packed smaller at its limit", async () => {
    const stage = await startStage();

    stage.drawn.spawn(...sprite("items.bow", 1.04));
    // 0.5 unit per source px allowed: a 200 x 100 source at scale 0.5 is 100 units wide.
    stage.drawn.spawn(...sprite("items.nine", 0.5));
    stage.frameAt(1000);
    stage.frameAt(1000);

    expect(stage.warnings()).toEqual([]);
  });

  // Bug: the limit is read per atlas px, so a shrunk texture warns at its drawn size.
  it("measures a shrunk slice against its source size", async () => {
    const stage = await startStage();

    stage.drawn.spawn(...sprite("items.nine", 0.53));
    stage.frameAt(1000);

    expect(stage.warnings()).toEqual([[MESSAGE, { key: "items.nine", drawn: 100, onScreen: 106 }]]);
  });

  // Bug: the log fills with one line a second per key while the screen stands.
  it("warns once per key, also when the view grows to twice over", async () => {
    const stage = await startStage();
    const bow = stage.drawn.spawn(...sprite("items.bow", 1.5));

    stage.drawn.spawn(...sprite("items.bow", 1.5));
    stage.frameAt(1000);
    stage.drawn.mock.world.ecs.set(bow, Transform, { scale: 2 });
    stage.frameAt(1000);
    stage.frameAt(1000);

    expect(stage.warnings()).toHaveLength(1);
  });

  // Bug: every picture warns, also one the game never gave a drawn size.
  it("never warns for a texture without a limit", async () => {
    const stage = await startStage();

    stage.drawn.spawn(...sprite("items.plain", 3));
    stage.frameAt(1000);
    stage.frameAt(1000);

    expect(stage.warnings()).toEqual([]);
  });

  // Bug: the walk runs every frame, so a dev build of a large board loses frames to it.
  it("walks at most once a second", async () => {
    const stage = await startStage();
    const bow = stage.drawn.spawn(...sprite("items.bow", 1));

    stage.frameAt(1000);
    stage.drawn.mock.world.ecs.set(bow, Transform, { scale: 1.2 });
    stage.frameAt(500);
    stage.frameAt(499);

    expect(stage.warnings()).toEqual([]);

    stage.frameAt(1);

    expect(stage.warnings()).toHaveLength(1);
  });

  // Bug: a view drawn nowhere (the next scene built aside, a window held closed) warns at a size nobody sees.
  it("skips a held view, a view built aside under it and one under a render-group wrapper", async () => {
    const stage = await startStage();
    const { mock } = stage.drawn;

    expect(mock.world.projection.build([], OWNER, LAYERS, 4)).toBe(true);

    const spawn = (components: AnyComponentValue[]): Entity => {
      const entity = mock.world.ecs.spawn(OWNER, [Layer({ name: "items" }), ...components]);

      mock.world.projection.adopt(entity);

      return entity;
    };
    const top = spawn(sprite("items.bow", 2));
    const child = spawn(sprite("items.bow", 1, Parent({ entity: top })));

    stage.frameAt(1000);
    stage.frameAt(1000);

    const views = mock.ctx.state.sync.views;
    const wrapper = views.get(top)?.wrapper;

    expect(views.get(top)?.held).toBe(true);
    expect(views.get(child)?.held).toBe(false);
    if (wrapper === undefined) throw new Error("the top has no wrapper");
    // A detached wrapper can be a render group (a kept picture, a pooled wrapper): its children have a render group.
    wrapper.isRenderGroup = true;
    stage.frameAt(1000);

    expect(stage.warnings()).toEqual([]);

    // The control: the same views on the stage are walked, and the key warns.
    mock.world.projection.setLayers(LAYERS);
    mock.world.projection.commit();
    stage.frameAt(1000);
    stage.frameAt(1000);

    expect(stage.warnings()).toEqual([[MESSAGE, { key: "items.bow", drawn: 100, onScreen: 200 }]]);
    // The views were attached, not dropped for a layer they lack.
    expect(
      vi.mocked(mock.log.warn).mock.calls.some(call => String(call[0]).includes("unknown layer"))
    ).toBe(false);
  });

  // Bug: a view at alpha 0, drawn nowhere, warns.
  it("skips a hidden view", async () => {
    const stage = await startStage();
    const bow = stage.drawn.spawn(
      Transform({ scale: 2 }),
      Sprite({ texture: "items.bow", alpha: 0 })
    );

    stage.frameAt(1000);
    stage.frameAt(1000);

    expect(stage.warnings()).toEqual([]);

    stage.drawn.mock.world.ecs.set(bow, Sprite, { alpha: 1 });
    stage.frameAt(1000);

    expect(stage.warnings()).toHaveLength(1);
  });

  // Bug: the walk reads the transform Pixi had before the render, so a view added this frame reads at scale 1 and warns.
  it("stays quiet for a view added in the frame of the walk at a legal size", async () => {
    const stage = await startStage();

    stage.frameAt(1000);
    stage.drawn.spawn(...sprite("items.bow", 1));
    stage.frameAt(1000);

    expect(stage.warnings()).toEqual([]);
  });

  // Bug: the walk ships in a release build and costs every player a walk a second.
  it("never walks in a release build", async () => {
    const stage = await startStage(false);

    stage.drawn.spawn(...sprite("items.bow", 2));
    stage.frameAt(1000);
    stage.frameAt(1000);

    expect(stage.warnings()).toEqual([]);
    expect(stage.drawn.mock.ctx.state.sync.drawnCheckAt).toBe(0);
  });
});

/**
 * Starts the stage with `items.cup`, the small copy of a picture drawn 42 units on the board (its pair, no `drawn`), and
 * its large copy `items.cup#large`, drawn 128 units at most, both 100 x 100 slices; the large copy loaded or not.
 *
 * @param largeLoaded - The provider answers the large copy.
 * @returns The stage.
 */
async function startPair(largeLoaded: boolean): Promise<Stage> {
  const stage = await startStage();
  const { mock } = stage.drawn;
  const page = new pixi.Texture({ source: new pixi.TextureSource({ width: 512, height: 512 }) });
  const slice = mock.api.sync.textures.slice;
  const cup = new Map<string, PixiTexture>([
    [
      "items.cup",
      // No `drawn`: the small copy's limit comes from its pair (R9).
      slice(
        page,
        { x: 0, y: 300, width: 100, height: 100 },
        { pair: { small: 42, large: "items.cup#large" } }
      )
    ]
  ]);

  if (largeLoaded) {
    cup.set(
      "items.cup#large",
      slice(page, { x: 200, y: 300, width: 100, height: 100 }, { drawn: 128 })
    );
  }

  mock.api.sync.textures.provide(key => cup.get(key));

  return stage;
}

/**
 * A sprite of `items.cup` drawn at a box.
 *
 * @param side - The width and height of its box, in units.
 * @param detail - The copy it asks for, when it asks.
 * @returns Its components.
 */
function cup(side: number, detail?: "small" | "large"): AnyComponentValue[] {
  return [
    Transform(),
    Sprite({
      texture: "items.cup",
      width: side,
      height: side,
      ...(detail === undefined ? {} : { detail })
    })
  ];
}

describe("T17: the dev warning per copy of a picture with two sizes (spec 37, R9)", () => {
  // Bug caught: the large copy's view is measured against the small copy's limit, and every opened window warns.
  it("stays quiet for a large view at 128 units, and warns for the small copy at 60", async () => {
    const stage = await startPair(true);

    stage.drawn.spawn(...cup(128));
    stage.frameAt(1000);
    stage.frameAt(1000);

    expect(stage.warnings()).toEqual([]);

    stage.drawn.spawn(...cup(60, "small"));
    stage.frameAt(1000);

    expect(stage.warnings()).toEqual([[MESSAGE, { key: "items.cup", drawn: 42, onScreen: 60 }]]);
  });

  // Bug caught: a window that draws the small copy while its large copy loads warns about a picture that sharpens a
  // moment later.
  it("stays quiet for a view drawing the small copy in place of a large one not loaded", async () => {
    const stage = await startPair(false);

    stage.drawn.spawn(...cup(128));
    stage.frameAt(1000);
    stage.frameAt(1000);

    expect(stage.warnings()).toEqual([]);
  });
});
