/**
 * @file renderer — the fixtures of the two-sizes perf files (spec 37, change 2026-11-30-two-sizes T18): a board of 200
 * pair views under a `Parent` chain whose pick is measured, and a sprite whose large copy is not loaded, so its alpha
 * tween draws the small copy in its place (two lookups a write). Built outside the measured window. Not a test file.
 */
import { Layer } from "../../../world/ecs/define";
import type { AnyComponentValue, Entity } from "../../../world/types";
import { Parent, Sprite, Transform } from "../../components";
import { withDeps } from "../../lifecycle";
import { pickCopy } from "../../sync/pick";
import type { SyncCtx } from "../../sync/types";
import type { PixiTexture } from "../../types";
import { createMockRenderer, type MockRenderer } from "../mock-renderer";

/** The owner of the fixtures' entities. */
const OWNER = { kind: "plugin", name: "perf" } as const;

/** The key of the small copy, and of the large one. */
const BOW = "board.items.bow";
const BOW_LARGE = "board.items.bow#large";

/** The views of the board. */
const VIEWS = 200;

/** A pick board: one call picks every view again, its result unchanged; `large` counts the views that want large. */
export type PickBoard = { call: () => void; large: () => number };

/**
 * Starts the mock renderer with the bow's small copy (192 x 192, `pair: { small: 42, large: "board.items.bow#large" }`)
 * and a plain picture behind a provider, in layer `items`.
 *
 * @returns The started renderer and the domain context of its sync module.
 */
async function startPair(): Promise<{ mock: MockRenderer; sctx: SyncCtx }> {
  const mock = createMockRenderer();

  await mock.start();
  mock.world.projection.setLayers([{ name: "items", sort: "none" }]);

  const create = mock.api.sync.textures.create;
  const textures = new Map<string, PixiTexture>([
    [BOW, create({ width: 192, height: 192 } as never, { pair: { small: 42, large: BOW_LARGE } })],
    ["items.plain", create({ width: 64, height: 64 } as never)]
  ]);

  mock.api.sync.textures.provide(key => textures.get(key));

  const { host, viewport, demand, kept } = mock.modules;

  return { mock, sctx: { ctx: withDeps(mock.ctx), deps: { host, viewport, demand, kept } } };
}

/**
 * Where a spawned entity hangs: in layer `items` at the top of the chain, else under its parent.
 *
 * @param parent - The parent, or 0 for none.
 * @returns The component that hangs it.
 */
function hungUnder(parent: Entity): AnyComponentValue {
  return parent === 0 ? Layer({ name: "items" }) : Parent({ entity: parent });
}

/**
 * Spawns a chain of ancestors, each with a rest `Transform`: scale 0.9 every third link, per-axis factors every
 * fourth from the second.
 *
 * @param mock - The started renderer.
 * @param links - How many ancestors.
 * @returns The last ancestor, or 0 for none.
 */
function spawnChain(mock: MockRenderer, links: number): Entity {
  const { ecs, projection } = mock.world;
  let parent: Entity = 0;

  for (let link = 0; link < links; link += 1) {
    const factors = link % 4 === 1 ? { scaleX: 1.1, scaleY: 0.95 } : {};
    const pose = {
      ...Transform.defaults,
      x: 10,
      y: 10,
      scale: link % 3 === 0 ? 0.9 : 1,
      ...factors
    };
    const entity = ecs.spawn(OWNER, [
      hungUnder(parent),
      Transform(pose),
      Sprite({ texture: "items.plain" })
    ]);

    projection.setRest(entity, Transform, pose);
    parent = entity;
  }

  return parent;
}

/**
 * A board of 200 views of the bow under one chain of ancestors, each link with a rest `Transform` (scales 0.9, 1 and
 * per-axis factors in turn) and each view with a rest `Transform` and a rest `Sprite` of 42 or 128 units, as ui records
 * them: the pick reads every link's rest, and half the views want the large copy.
 *
 * @param depth - The chain length of a view, the view included (3, 8, 15).
 * @returns One call: the pick of every view, each keeping its result.
 */
export async function pickBoard(depth: number): Promise<PickBoard> {
  const { mock, sctx } = await startPair();
  const { ecs, projection } = mock.world;
  const parent = spawnChain(mock, depth - 1);
  const entities: Entity[] = [];

  for (let index = 0; index < VIEWS; index += 1) {
    const side = index % 2 === 0 ? 42 : 128;
    const sprite = { ...Sprite.defaults, texture: BOW, width: side, height: side };
    const pose = { ...Transform.defaults, x: index * 10 };
    const entity = ecs.spawn(OWNER, [hungUnder(parent), Transform(pose), Sprite(sprite)]);

    projection.setRest(entity, Transform, pose);
    projection.setRest(entity, Sprite, sprite);
    entities.push(entity);
  }

  mock.modules.sync.pass();

  const views = entities.map(entity => {
    const view = mock.ctx.state.sync.views.get(entity);

    if (view === undefined) throw new Error("perf fixture: a view of the pick board was not built");

    return view;
  });
  const large = (): number => views.filter(view => view.wantKey === BOW_LARGE).length;

  if (large() !== VIEWS / 2) {
    throw new Error(`perf fixture: ${large()} of ${VIEWS} views want the large copy, not half`);
  }

  return {
    call: () => {
      // per board: one pick a view, its result unchanged, so no entry of `byKey` is touched.
      // eslint-disable-next-line unicorn/no-for-loop -- the indexed walk allocates nothing, `entries()` would.
      for (let index = 0; index < views.length; index += 1) {
        const view = views[index];
        const entity = entities[index];

        if (view !== undefined && entity !== undefined) pickCopy(sctx, entity, view);
      }
    },
    large
  };
}

/** A started renderer with one sprite that wants its large copy, not loaded, and the stored `Sprite` of it. */
export type FallbackStage = { mock: MockRenderer; entity: Entity };

/**
 * Starts the mock renderer with 20 sprites of the bow at 42 units, one of them at 128 units: it wants the large copy,
 * which no provider answers, so it draws the small one. Its change mark is made once (alpha 0.5), so every pass after
 * it writes that sprite: two lookups, the large key then the small.
 *
 * @returns The stage.
 */
export async function startFallback(): Promise<FallbackStage> {
  const { mock } = await startPair();
  let entity: Entity = 0;

  for (let index = 0; index < 20; index += 1) {
    const side = index === 10 ? 128 : 42;
    const spawned = mock.world.ecs.spawn(OWNER, [
      Layer({ name: "items" }),
      Transform({ x: (index % 20) * 50 }),
      Sprite({ texture: BOW, width: side, height: side })
    ]);

    if (index === 10) entity = spawned;
  }

  mock.modules.sync.pass();
  mock.world.clearChanges();

  const view = mock.ctx.state.sync.views.get(entity);

  if (view?.wantKey !== BOW_LARGE || view.placeholder) {
    throw new Error(
      "perf fixture: the sprite does not want its large copy, or draws the placeholder"
    );
  }

  mock.world.ecs.set(entity, Sprite, { alpha: 0.5 });

  return { mock, entity };
}
