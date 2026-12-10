import { afterEach, describe, expect, it, vi } from "vitest";
import { Layer } from "../../../world/ecs/define";
import type { AnyComponentValue, Entity } from "../../../world/types";
import { NineSlice, Parent, Sprite, type SpriteValue, Transform } from "../../components";
import type { PixiTexture } from "../../types";
import type { FakeSprite } from "../fake-pixi";
import { createMockRenderer, type MockRenderer } from "../mock-renderer";

// ---------------------------------------------------------------------------
// Unit test of the pick of two sizes (spec 37, change 2026-11-30-two-sizes R7, R8; tests T13–T16) over the renderer
// on the fake Pixi. `items.bow` is the small copy of a picture drawn 42 units on the board, made with
// `pair: { small: 42, large: "items.bow#large" }`; its large copy answers under `items.bow#large` once a test loads it.
// Both answer 192 x 192, as both copies of a pair answer their source size. Threshold: 42 x 1.1 = 46.2 units.
// ---------------------------------------------------------------------------

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const OWNER = { kind: "plugin", name: "test" } as const;

/** The key of the small copy, and of the large one. */
const BOW = "items.bow";
const BOW_LARGE = "items.bow#large";

/** A started renderer with the bow's small copy loaded, a wide pair, a plain picture, and the large copy ready. */
type Stage = {
  mock: MockRenderer;
  /** What the provider answers, by key: a test adds the large copy, or swaps a texture. */
  loaded: Map<string, PixiTexture>;
  small: PixiTexture;
  large: PixiTexture;
  /** Spawns an entity in layer `items`. */
  spawn(...components: AnyComponentValue[]): Entity;
  /** One sync pass. */
  pass(): void;
  /** The texture the entity's sprite draws. */
  drawn(entity: Entity): unknown;
  /** The key the entity's view wants. */
  wants(entity: Entity): string | undefined;
  /** The entities tracked under a key. */
  users(key: string): Entity[];
};

/**
 * Starts the renderer with the provider and the textures of the stage.
 *
 * @returns The stage.
 */
async function startStage(): Promise<Stage> {
  const mock = createMockRenderer();

  await mock.start();
  mock.world.projection.setLayers([{ name: "items", sort: "none" }]);
  mock.modules.sync.pass();

  const create = mock.api.sync.textures.create;
  const small = create({ width: 192, height: 192 } as never, {
    pair: { small: 42, large: BOW_LARGE }
  });
  const large = create({ width: 192, height: 192 } as never, { drawn: 128 });
  const loaded = new Map<string, PixiTexture>([
    [BOW, small],
    [
      "items.wide",
      create({ width: 200, height: 100 } as never, {
        pair: { small: 42, large: "items.wide#large" }
      })
    ],
    ["items.plain", create({ width: 192, height: 192 } as never)]
  ]);

  mock.api.sync.textures.provide(key => loaded.get(key));

  const state = mock.ctx.state.sync;

  return {
    mock,
    loaded,
    small,
    large,
    spawn: (...components) =>
      mock.world.ecs.spawn(OWNER, [Layer({ name: "items" }), ...components]),
    pass: () => mock.modules.sync.pass(),
    drawn: entity => (state.views.get(entity)?.object as FakeSprite | undefined)?.texture,
    wants: entity => state.views.get(entity)?.wantKey,
    users: key => [...(state.byKey.get(key) ?? [])]
  };
}

/**
 * A sprite of a key drawn at a box, its transform at scale 1.
 *
 * @param texture - The key.
 * @param side - The width and height of its box, in units.
 * @param more - More fields of the sprite.
 * @returns Its components.
 */
function sprite(
  texture: string,
  side: number,
  more: Partial<SpriteValue> = {}
): AnyComponentValue[] {
  return [Transform(), Sprite({ texture, width: side, height: side, ...more })];
}

describe("T13: the pick of a Sprite view", () => {
  // Bug caught: the threshold is `>=` or at another factor than 1.1, so a board item drawn at its small size goes large.
  it("wants the small copy at 46.2 units and the large one at 46.3", async () => {
    const stage = await startStage();
    const at = stage.spawn(...sprite(BOW, 46.2));
    const over = stage.spawn(...sprite(BOW, 46.3));

    stage.pass();

    expect(stage.wants(at)).toBe(BOW);
    expect(stage.wants(over)).toBe(BOW_LARGE);
  });

  // Bug caught: the pick reads the box, not what the fit draws: a cover of a wide picture draws it twice as wide as
  // its box, a contain inside it.
  it("lays the box out by its fit: a 200 x 100 picture in 44 x 44 is 88 units covered or filled, 44 contained", async () => {
    const stage = await startStage();
    const cover = stage.spawn(...sprite("items.wide", 44, { fit: "cover" }));
    const fill = stage.spawn(...sprite("items.wide", 44, { fit: "fill" }));
    const contain = stage.spawn(...sprite("items.wide", 44, { fit: "contain" }));

    stage.pass();

    expect(stage.wants(cover)).toBe("items.wide#large");
    expect(stage.wants(fill)).toBe("items.wide#large");
    expect(stage.wants(contain)).toBe("items.wide");
  });

  // Bug caught: the pick reads the ECS values mid-motion (a window's panel at 0.92 while it opens, an image laid out at
  // 30 units on its way to 56) instead of the rest the view comes to, and the opened window keeps the soft copy.
  it("multiplies the rest scale of the view and its ancestors, and reads the rest box", async () => {
    const stage = await startStage();
    const { ecs, projection } = stage.mock.world;
    const panel = stage.spawn(Transform({ scale: 0.92 }), Sprite({ texture: "items.plain" }));

    projection.setRest(panel, Transform, { ...Transform.defaults, scale: 1 });

    // 48 units: 44.2 at the ECS scale of the panel, 48 at its rest.
    const image = ecs.spawn(OWNER, [...sprite(BOW, 48), Parent({ entity: panel })]);
    // 30 units in the ECS, 56 at rest.
    const growing = ecs.spawn(OWNER, [...sprite(BOW, 30), Parent({ entity: panel })]);

    projection.setRest(growing, Sprite, {
      ...Sprite.defaults,
      texture: BOW,
      width: 56,
      height: 56
    });
    stage.pass();

    expect(stage.wants(image)).toBe(BOW_LARGE);
    expect(stage.wants(growing)).toBe(BOW_LARGE);

    // A parent at half its size: 48 units draw 24.
    const half = stage.spawn(
      Transform({ scale: 0.5, scaleX: 2, scaleY: 1 }),
      Sprite({ texture: "items.plain" })
    );
    const halved = ecs.spawn(OWNER, [...sprite(BOW, 48), Parent({ entity: half })]);

    stage.pass();

    // The larger axis of the half parent is 1 (0.5 x 2): the image stays at 48.
    expect(stage.wants(halved)).toBe(BOW_LARGE);
  });

  // Bug caught (review W2): an axis of the rest box at 0 is laid out at the texture's whole size, so an image whose
  // size a game's own system writes (F111: ui records 0, the sprite carries 42) wants the large copy and holds
  // `<b>@large`.
  it("reads the carried size on an axis the rest leaves at 0", async () => {
    const stage = await startStage();
    const sized = stage.spawn(...sprite(BOW, 42));
    const tall = stage.spawn(Transform(), Sprite({ texture: BOW, width: 42, height: 0 }));

    stage.mock.world.projection.setRest(sized, Sprite, { ...Sprite.defaults, texture: BOW });
    stage.mock.world.projection.setRest(tall, Sprite, { ...Sprite.defaults, texture: BOW });
    stage.pass();

    // 42 x 42 from the sprite; 42 wide and, with no height anywhere, the texture's 192 tall.
    expect(stage.wants(sized)).toBe(BOW);
    expect(stage.wants(tall)).toBe(BOW_LARGE);
  });

  // Bug caught: `detail` is ignored, so a window that asks for the sharp copy gets the small one, or a board that asks
  // for the small one loads the large.
  it("follows detail both ways", async () => {
    const stage = await startStage();
    const forcedSmall = stage.spawn(...sprite(BOW, 128, { detail: "small" }));
    const forcedLarge = stage.spawn(...sprite(BOW, 20, { detail: "large" }));

    stage.pass();

    expect(stage.wants(forcedSmall)).toBe(BOW);
    expect(stage.wants(forcedLarge)).toBe(BOW_LARGE);
  });

  // Bug caught: a picture with one size, or a nine-slice over a key with a pair, is tracked under a large key nobody
  // loads, which then holds its bundle.
  it("leaves a key with no pair and a nine-slice alone", async () => {
    const stage = await startStage();
    const plain = stage.spawn(...sprite("items.plain", 128));
    const panel = stage.spawn(Transform(), NineSlice({ texture: BOW, width: 400, height: 400 }));

    stage.pass();

    expect(stage.wants(plain)).toBe("items.plain");
    expect(stage.wants(panel)).toBe(BOW);
    expect(stage.users(BOW_LARGE)).toEqual([]);
  });
});

describe("T14: the fallback to the small copy", () => {
  // Bug caught: a view that wants a large copy not loaded yet draws the magenta placeholder or warns per key, and
  // after the load keeps the small copy, or moves its box.
  it("draws the small copy with no placeholder and no warning, then the large copy once it loads, box unchanged", async () => {
    const stage = await startStage();
    const view = stage.spawn(...sprite(BOW, 128, { fit: "contain", anchor: { x: 0.5, y: 0.5 } }));

    stage.pass();

    const state = stage.mock.ctx.state.sync;
    const object = state.views.get(view)?.object as unknown as FakeSprite;
    const hitBox = { ...state.views.get(view)?.hitBox };
    const scale = { x: object.scale.x, y: object.scale.y };

    expect(stage.wants(view)).toBe(BOW_LARGE);
    expect(stage.drawn(view)).toBe(stage.small);
    expect(state.views.get(view)?.placeholder).toBe(false);
    expect(
      vi
        .mocked(stage.mock.log.warn)
        .mock.calls.filter(call => call[0] === "renderer: no texture for asset key")
    ).toEqual([]);

    stage.loaded.set(BOW_LARGE, stage.large);
    stage.mock.api.sync.textures.invalidate([BOW_LARGE]);
    stage.pass();

    expect(stage.drawn(view)).toBe(stage.large);
    expect(state.views.get(view)?.hitBox).toEqual(hitBox);
    expect({ x: object.scale.x, y: object.scale.y }).toEqual(scale);
  });
});

/**
 * Records each ask of the providers with whether the renderer marked it quiet; answers nothing itself.
 *
 * @param stage - The stage.
 * @returns The asks, in order.
 */
function recordAsks(stage: Stage): Array<[string, boolean]> {
  const asks: Array<[string, boolean]> = [];
  const state = stage.mock.ctx.state.sync;

  stage.mock.api.sync.textures.provide(key => {
    asks.push([key, state.askQuiet]);

    return undefined;
  });

  return asks;
}

describe("the ask of a copy nobody sees (F-WARM-LARGE)", () => {
  // Bug caught: the shop held built hidden on the ward asked for its large copies aloud, and `assets` warned "name it
  // in the window's bundles" every ward load for a view nobody sees.
  it("asks for a held view's large copy quietly, and a shown view's aloud", async () => {
    vi.stubGlobal("__MOKU_GAME_DEV__", true);

    const stage = await startStage();
    const asks = recordAsks(stage);
    const held = stage.spawn(...sprite(BOW, 128));
    const isBuilding = stage.mock.world.projection.isBuilding;

    vi.spyOn(stage.mock.world.projection, "isBuilding").mockImplementation(
      entity => entity === held || isBuilding(entity)
    );
    stage.pass();
    stage.pass();

    const heldAsks = asks.splice(0).filter(([key]) => key === BOW_LARGE);
    const shown = stage.spawn(...sprite(BOW, 128));

    stage.pass();

    expect(stage.wants(held)).toBe(BOW_LARGE);
    expect(heldAsks.length).toBeGreaterThan(0);
    expect(heldAsks.every(([, quiet]) => quiet)).toBe(true);
    expect(stage.wants(shown)).toBe(BOW_LARGE);
    expect(asks).toContainEqual([BOW_LARGE, false]);
    expect(stage.mock.ctx.state.sync.askQuiet).toBe(false);
  });

  // Bug caught: the dev check of the drawn size walks every tracked key, the large one of a held view too, and its ask
  // made `assets` warn of a large copy nobody wants drawn.
  it("asks quietly in the dev check of the drawn size", async () => {
    vi.stubGlobal("__MOKU_GAME_DEV__", true);

    const stage = await startStage();

    stage.spawn(...sprite(BOW, 128));
    stage.pass();

    const asks = recordAsks(stage);

    stage.mock.modules.sync.checkDrawnSize(1_000_000);
    vi.unstubAllGlobals();

    expect(asks.map(([key]) => key)).toContain(BOW_LARGE);
    expect(asks.every(([, quiet]) => quiet)).toBe(true);
    expect(stage.mock.ctx.state.sync.askQuiet).toBe(false);
  });
});

describe("T14b: a view built before its key loads", () => {
  // Bug caught: the pick runs only at build, when the key answers nothing, and the view never wants its large copy.
  it("picks when the key arrives, through the invalidation", async () => {
    const stage = await startStage();

    stage.loaded.delete(BOW);

    const view = stage.spawn(...sprite(BOW, 128));

    stage.pass();
    expect(stage.wants(view)).toBe(BOW);

    stage.loaded.set(BOW, stage.small);
    stage.loaded.set(BOW_LARGE, stage.large);
    stage.mock.api.sync.textures.invalidate([BOW]);
    stage.pass();

    expect(stage.wants(view)).toBe(BOW_LARGE);
    expect(stage.drawn(view)).toBe(stage.large);
  });
});

describe("T15: tracking per copy", () => {
  // Bug caught: every view of a pair is tracked under the large key for its whole life, and the board's items hold
  // every `@large` bundle.
  it("tracks a small view under its key only and a large view under both", async () => {
    const stage = await startStage();
    const board = stage.spawn(...sprite(BOW, 42));
    const window = stage.spawn(...sprite(BOW, 128));

    stage.pass();

    expect(stage.users(BOW)).toEqual([board, window]);
    expect(stage.users(BOW_LARGE)).toEqual([window]);
    expect(stage.mock.api.sync.textures.used([BOW_LARGE])).toBe(true);
  });

  // Bug caught: the large entry outlives the view, its key or its pick, and holds the bundle after the window closed.
  it("drops the large entry when the view goes, changes key, or picks small again", async () => {
    const stage = await startStage();
    const { ecs } = stage.mock.world;
    const leaving = stage.spawn(...sprite(BOW, 128));
    const rekeyed = stage.spawn(...sprite(BOW, 128));
    const repicked = stage.spawn(...sprite(BOW, 128));

    stage.pass();
    expect(stage.users(BOW_LARGE)).toEqual([leaving, rekeyed, repicked]);

    ecs.despawn(leaving);
    ecs.set(rekeyed, Sprite, { texture: "items.plain" });
    ecs.set(repicked, Sprite, { detail: "small" });
    stage.pass();

    expect(stage.users(BOW_LARGE)).toEqual([]);
    expect(stage.users(BOW)).toEqual([repicked]);
    expect(stage.mock.api.sync.textures.used([BOW_LARGE])).toBe(false);

    // Back to the automatic pick: the whole value without `detail`.
    ecs.add(repicked, Sprite({ texture: BOW, width: 128, height: 128 }));
    stage.pass();

    expect(stage.users(BOW_LARGE)).toEqual([repicked]);
  });

  // Bug caught: a pick with the same result untracks and tracks again, so the walk of the large key's users in the
  // pass of its invalidation meets the entity again and writes it twice.
  it("touches no entry when a pick keeps its result", async () => {
    const stage = await startStage();
    const view = stage.spawn(...sprite(BOW, 128));

    stage.pass();
    stage.loaded.set(BOW_LARGE, stage.large);

    const users = stage.mock.ctx.state.sync.byKey.get(BOW_LARGE);

    if (users === undefined) throw new Error("no users of the large key");

    const added = vi.spyOn(users, "add");
    const deleted = vi.spyOn(users, "delete");

    stage.mock.api.sync.textures.invalidate([BOW, BOW_LARGE]);
    stage.pass();

    expect(added).not.toHaveBeenCalled();
    expect(deleted).not.toHaveBeenCalled();
    expect(stage.drawn(view)).toBe(stage.large);
  });

  // Bug caught: a dev hot swap of the small copy reaches only the views tracked under the key they draw, and a view
  // that wants the large copy (dev serves no large copy) keeps the old picture.
  it("re-resolves a small view and a large-wanting view at a hot swap of the key", async () => {
    const stage = await startStage();
    const board = stage.spawn(...sprite(BOW, 42));
    const window = stage.spawn(...sprite(BOW, 128));

    stage.pass();
    expect(stage.drawn(window)).toBe(stage.small);

    const swapped = stage.mock.api.sync.textures.create({ width: 192, height: 192 } as never, {
      pair: { small: 42, large: BOW_LARGE }
    });

    stage.loaded.set(BOW, swapped);
    stage.mock.api.sync.textures.invalidate([BOW]);
    stage.pass();

    expect(stage.drawn(board)).toBe(swapped);
    expect(stage.drawn(window)).toBe(swapped);
    expect(stage.wants(window)).toBe(BOW_LARGE);
  });

  // Bug caught: a view hung under a smaller parent keeps the copy it picked in its old place.
  it("picks again when the view is hung under a parent at half its size", async () => {
    const stage = await startStage();

    stage.loaded.set(BOW_LARGE, stage.large);

    const parent = stage.spawn(Transform({ scale: 0.5 }), Sprite({ texture: "items.plain" }));
    const view = stage.spawn(...sprite(BOW, 60));

    stage.pass();
    expect(stage.drawn(view)).toBe(stage.large);

    stage.mock.world.ecs.add(view, Parent({ entity: parent }));
    stage.pass();

    expect(stage.wants(view)).toBe(BOW);
    expect(stage.drawn(view)).toBe(stage.small);
    expect(stage.users(BOW_LARGE)).toEqual([]);
  });
});

describe("the pool of a view that drew a large copy (review W1)", () => {
  // Bug caught: the sprite of a window image goes to the pool of `<k>` still holding the large copy; the release of
  // `<b>@large` drops only the pools of `<k>#large`, so the pooled sprite keeps a destroyed texture.
  it("hands its sprite to the pool on the white texture, and a reused sprite draws the small copy", async () => {
    const stage = await startStage();
    const state = stage.mock.ctx.state.sync;

    stage.loaded.set(BOW_LARGE, stage.large);

    const window = stage.spawn(...sprite(BOW, 128));

    stage.pass();

    const object = state.views.get(window)?.object as unknown as FakeSprite;

    expect(object.texture).toBe(stage.large);

    stage.mock.world.ecs.despawn(window);
    stage.pass();

    // `<b>@large` is released: its texture is freed and its key invalidated.
    stage.loaded.delete(BOW_LARGE);
    stage.large.destroy();
    stage.mock.api.sync.textures.invalidate([BOW_LARGE]);
    stage.pass();

    expect(state.pools.get(`Sprite:${BOW}`)).toContain(object);
    expect((object.texture as unknown as PixiTexture).destroyed).toBe(false);

    const board = stage.spawn(...sprite(BOW, 42));

    stage.pass();

    expect(state.views.get(board)?.object).toBe(object);
    expect(stage.drawn(board)).toBe(stage.small);
  });
});

describe("T16: the crops of the two copies", () => {
  // Bug caught: the crop of a cover sprite is cached by `<k>@box` whatever copy it is cut from, so a small view of the
  // same box destroys the large view's crop and the window draws a freed texture.
  it("keeps the large copy's crop when a small view crops the same box", async () => {
    const stage = await startStage();

    stage.loaded.set(BOW_LARGE, stage.large);

    const window = stage.spawn(...sprite(BOW, 100, { fit: "cover", detail: "large" }));
    const board = stage.spawn(...sprite(BOW, 100, { fit: "cover", detail: "small" }));

    stage.pass();

    const frames = stage.mock.ctx.state.sync.frames;
    const crop = stage.drawn(window) as PixiTexture;

    expect([...frames.keys()].toSorted()).toEqual([`${BOW_LARGE}@100x100`, `${BOW}@100x100`]);
    expect(frames.get(`${BOW_LARGE}@100x100`)?.base).toBe(stage.large);
    expect(frames.get(`${BOW}@100x100`)?.base).toBe(stage.small);
    expect(crop.destroyed).toBe(false);
    expect(stage.drawn(board)).not.toBe(crop);
  });
});
