import * as pixi from "pixi.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Entity } from "../../../world/types";
import { Parent, Shape, Transform } from "../../components";
import { KEY } from "../../kept/geometry";
import { CALM_AFTER, QUAD_CALM } from "../../kept/record";
import { renderShade } from "../../kept/shade";
import { stopKept } from "../../kept/state";
import type { KeptCtx, KeptRecord, KeptShade } from "../../kept/types";
import type { FilterSlot, PixiContainer } from "../../types";
import { breakRender, type Drawn, OWNER, startDrawn } from "../demand-harness";
import { chainQuadOfFilter, chainSeam, chainSlot, quadOfFilter, shadedSlot } from "../quad-harness";

// ---------------------------------------------------------------------------
// F126 stage 2: a kept view whose filter numbers change draws through the filter's own body on a mesh, in the canvas
// pass. The whole renderer over the real Pixi of `stagePixi`, every frame drawn: a test counts the renders into the
// textures of a picture, and the stand-in sees every one of them.
// ---------------------------------------------------------------------------

const running: Drawn[] = [];

/**
 * The renderers of a test whose outer picture stands while the mesh inside it goes back to a sprite: other nodes than it
 * drew, the same pixels, which the tree oracle cannot tell.
 */
const swapsAbove = new Set<Drawn>();

afterEach(() => {
  for (const drawn of running.splice(0)) {
    drawn.oracle.expectNoMissedFrame();
    if (!swapsAbove.delete(drawn)) drawn.oracle.expectPicturesCurrent();
    drawn.mock.stop();
  }

  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/**
 * Starts the renderer, every frame drawn, and keeps it for the teardown.
 *
 * @param kind - The backend.
 * @returns The running renderer.
 */
async function open(kind: "webgpu" | "webgl" = "webgpu"): Promise<Drawn> {
  const drawn = await startDrawn({ onDemand: false, kind });

  running.push(drawn);

  return drawn;
}

/**
 * Spawns a 40 x 40 card with these slots and runs the frames of its take.
 *
 * @param drawn - The running renderer.
 * @param slots - Its slots.
 * @param place - Where it stands.
 * @param place.x - Its x.
 * @param place.y - Its y.
 * @returns The card.
 */
function keptCard(
  drawn: Drawn,
  slots: FilterSlot[] = [shadedSlot()],
  place?: { x: number; y: number }
): Entity {
  const card = drawn.spawn(Transform(place ?? { x: 100, y: 100 }), Shape({ w: 40, h: 40 }));

  drawn.frame();
  drawn.mock.api.sync.filters.set(card, slots);
  drawn.frames(4);

  return card;
}

/**
 * The record of an entity.
 *
 * @param drawn - The running renderer.
 * @param entity - The entity.
 * @returns The record.
 */
function recordOf(drawn: Drawn, entity: Entity): KeptRecord {
  const record = drawn.mock.ctx.state.kept.byEntity.get(entity);

  if (record === undefined) throw new Error(`no record for ${entity}`);

  return record;
}

/**
 * The shade of a record that has one.
 *
 * @param record - The record.
 * @returns Its shade.
 */
function shadeOf(record: KeptRecord): KeptShade {
  if (record.shade === undefined) throw new Error("no shade");

  return record.shade;
}

/**
 * One frame in which a filter's numbers are written, as `effects` does: the mark, then the frame.
 *
 * @param drawn - The running renderer.
 * @param entities - The entities it writes.
 */
function write(drawn: Drawn, ...entities: Entity[]): void {
  for (const entity of entities) drawn.mock.api.invalidate(entity);

  drawn.frame();
}

/**
 * Writes an entity's numbers until the record draws through its mesh.
 *
 * @param drawn - The running renderer.
 * @param entity - The entity.
 * @returns The record.
 */
function shaded(drawn: Drawn, entity: Entity): KeptRecord {
  for (let frame = 0; frame < 3; frame += 1) write(drawn, entity);

  const record = recordOf(drawn, entity);

  expect(record.shaded).toBe(true);

  return record;
}

/**
 * How many renders into a texture since a point drew from this container.
 *
 * @param drawn - The running renderer.
 * @param container - The root of the render.
 * @param from - The render count to start from.
 * @returns How many.
 */
function rendersBy(drawn: Drawn, container: PixiContainer | undefined, from = 0): number {
  return drawn.stage
    .targets()
    .slice(from)
    .filter(call => call.container === container).length;
}

/**
 * The stage-1 renders of a record's top since a point.
 *
 * @param drawn - The running renderer.
 * @param record - The record.
 * @param from - The render count to start from.
 * @returns How many.
 */
function takesOf(drawn: Drawn, record: KeptRecord, from = 0): number {
  return rendersBy(drawn, record.top, from);
}

/**
 * The one copy sprite of the run.
 *
 * @param drawn - The running renderer.
 * @returns The sprite.
 */
function copyOf(drawn: Drawn): PixiContainer | undefined {
  return drawn.mock.ctx.state.kept.quadCopy;
}

/**
 * Tells how far a record is from the top's place in its parent: its quad draws right above it.
 *
 * @param record - The record.
 * @returns True when the quad stands right above the top.
 */
function quadBesideTop(record: KeptRecord): boolean {
  const parent = record.top.parent;

  return parent?.children[parent.getChildIndex(record.top) + 1] === record.quad;
}

describe("entering the mode", () => {
  // Bug: the mode costs a pass anyway, or a one-off write pays for a mesh it never needed.
  it("stays on stage 3 for two writes in a row, enters at the third, and renders nothing in the next ten", async () => {
    const drawn = await open();
    const card = keptCard(drawn);
    const record = recordOf(drawn, card);
    const start = drawn.stage.targets().length;

    write(drawn, card);
    write(drawn, card);

    expect(record.shaded).toBe(false);
    expect(rendersBy(drawn, record.standIn, start)).toBe(2);

    write(drawn, card);

    expect(record.shaded).toBe(true);
    expect(rendersBy(drawn, record.standIn, start)).toBe(2);
    expect(rendersBy(drawn, copyOf(drawn), start)).toBe(1);
    expect(record.quad).toBe(shadeOf(record).mesh);
    expect(shadeOf(record).mesh.renderPipeId).toBe("mokuQuad");
    expect(quadBesideTop(record)).toBe(true);

    const entered = drawn.stage.targets().length;

    for (let frame = 0; frame < 10; frame += 1) write(drawn, card);

    expect(drawn.stage.targets().length).toBe(entered);
  });

  // Bug: a tween that writes every second frame pays a stage 3 pass forever.
  it("enters for a tween that writes every second frame", async () => {
    const drawn = await open();
    const card = keptCard(drawn);

    for (let frame = 0; frame < 3; frame += 1) {
      write(drawn, card);
      drawn.frame();
    }

    expect(recordOf(drawn, card).shaded).toBe(true);
  });

  // Bug: writes far apart run a body all the time that a sprite could draw at rest.
  it("does not count writes more than CALM_AFTER frames apart", async () => {
    const drawn = await open();
    const card = keptCard(drawn);

    for (let frame = 0; frame < 6; frame += 1) {
      write(drawn, card);
      drawn.frames(CALM_AFTER);
    }

    expect(recordOf(drawn, card).shaded).toBe(false);
  });

  // Bug: a slow tween pays a stage 3 pass at every write: the gap counts one frame too many.
  it("counts writes CALM_AFTER frames apart", async () => {
    const drawn = await open();
    const card = keptCard(drawn);

    for (let frame = 0; frame < 3; frame += 1) {
      write(drawn, card);
      drawn.frames(CALM_AFTER - 1);
    }

    expect(recordOf(drawn, card).shaded).toBe(true);
  });
});

/**
 * A kept panel with a shaded pill inside, the panel taken again after the pill's writes churned it to live.
 *
 * @param drawn - The running renderer.
 * @returns The panel and the pill.
 */
function panelOverPill(drawn: Drawn): { panel: KeptRecord; pill: Entity } {
  const panelView = drawn.spawn(Transform({ x: 50, y: 50 }), Shape({ w: 200, h: 200 }));
  const pill = drawn.mock.world.ecs.spawn(OWNER, [
    Transform({ x: 20, y: 20 }),
    Shape({ w: 40, h: 40 }),
    Parent({ entity: panelView })
  ]);

  drawn.frame();
  drawn.mock.api.sync.filters.set(pill, [shadedSlot()]);
  drawn.mock.api.sync.filters.set(panelView, [
    { filter: new pixi.ColorMatrixFilter(), passes: 1, cache: "local" }
  ]);
  drawn.frames(6);
  shaded(drawn, pill);
  // The panel churned to live under the writes; it stands still for the eight frames of its calm, and is taken.
  drawn.frames(12);

  const panel = recordOf(drawn, panelView);

  expect(panel.mode).toBe("kept");

  return { panel, pill };
}

describe("a shaded view and what stands above it", () => {
  // Bug: an outer picture shows the old number.
  it("a value write in the mode retakes a kept picture above, with no pass of its own", async () => {
    const drawn = await open();
    const { panel, pill } = panelOverPill(drawn);
    const from = drawn.stage.targets().length;

    write(drawn, pill);

    expect(takesOf(drawn, panel, from)).toBe(1);
    expect(rendersBy(drawn, recordOf(drawn, pill).top, from)).toBe(0);
    expect(rendersBy(drawn, copyOf(drawn), from)).toBe(0);
  });

  // Bug: an overlay's picture of the range shows the old number.
  it("a value write in the mode owes a render of the range that holds the view", async () => {
    const drawn = await open();
    const card = keptCard(drawn);
    const record = shaded(drawn, card);
    const parent = record.top.parent;
    const { kept } = drawn.mock.modules;

    if (parent === null) throw new Error("no parent");

    kept.take({
      id: 9001,
      entries: [record.top],
      others: [],
      slot: { container: parent, before: record.top }
    });
    drawn.frame();

    const range = drawn.mock.ctx.state.kept.ranges.get(9001);
    const from = drawn.stage.targets().length;

    write(drawn, card);

    expect(
      drawn.stage
        .targets()
        .slice(from)
        .some(call => call.target === range?.picture)
    ).toBe(true);
  });
});

describe("leaving at rest", () => {
  // Bug: the body runs for ever on a view at rest.
  it("leaves once after QUAD_CALM frames without a write: one stage 3, the sprite in the mesh's place", async () => {
    const drawn = await open();
    const card = keptCard(drawn);
    const record = shaded(drawn, card);
    const { mesh, sprite } = shadeOf(record);

    drawn.frames(QUAD_CALM - 1);

    expect(record.shaded).toBe(true);

    const from = drawn.stage.targets().length;

    drawn.frame();

    expect(record.shaded).toBe(false);
    expect(rendersBy(drawn, record.standIn, from)).toBe(1);
    expect(record.quad).toBe(sprite);
    expect(quadBesideTop(record)).toBe(true);
    expect(sprite.visible).toBe(true);
    expect(mesh.parent).toBeNull();

    drawn.frames(10);

    expect(rendersBy(drawn, record.standIn, from)).toBe(1);
    expect(record.mode).toBe("kept");
  });

  // Bug: a kept board churns to live for pixels that did not change.
  it("marks nothing above when it leaves: the pixels stand", async () => {
    const drawn = await open();

    swapsAbove.add(drawn);

    const panelView = drawn.spawn(Transform({ x: 50, y: 50 }), Shape({ w: 200, h: 200 }));
    const pill = drawn.mock.world.ecs.spawn(OWNER, [
      Transform({ x: 20, y: 20 }),
      Shape({ w: 40, h: 40 }),
      Parent({ entity: panelView })
    ]);

    drawn.frame();
    drawn.mock.api.sync.filters.set(pill, [shadedSlot()]);
    drawn.mock.api.sync.filters.set(panelView, [
      { filter: new pixi.ColorMatrixFilter(), passes: 1, cache: "local" }
    ]);
    drawn.frames(6);

    const record = shaded(drawn, pill);

    drawn.frames(QUAD_CALM - 1);

    const panel = recordOf(drawn, panelView);
    const from = drawn.stage.targets().length;

    expect(panel.mode).toBe("kept");

    drawn.frame();

    expect(record.shaded).toBe(false);
    expect(takesOf(drawn, panel, from)).toBe(0);
  });

  // Bug: every view of a screen renders in one frame.
  it("forty due leave two a flush", async () => {
    const drawn = await open();
    const cards: Entity[] = [];

    for (let index = 0; index < 40; index += 1) {
      cards.push(
        drawn.spawn(
          Transform({ x: (index % 8) * 60, y: Math.floor(index / 8) * 60 }),
          Shape({ w: 40, h: 40 })
        )
      );
    }

    drawn.frame();

    for (const card of cards) drawn.mock.api.sync.filters.set(card, [shadedSlot()]);

    drawn.frames(12);

    for (let frame = 0; frame < 3; frame += 1) write(drawn, ...cards);

    const records = cards.map(card => recordOf(drawn, card));

    expect(records.every(record => record.shaded)).toBe(true);

    drawn.frames(QUAD_CALM - 1);

    const left: number[] = [];

    for (let frame = 0; frame < 21; frame += 1) {
      const before = records.filter(record => record.shaded).length;

      drawn.frame();
      left.push(before - records.filter(record => record.shaded).length);
    }

    expect(left).toEqual([...Array.from({ length: 20 }, () => 2), 0]);
  });

  // Bug: a shaded view keeps a body at a coarse picture for as long as a low resolution stands.
  it("a due view under a held resolution step is taken whole, never stage 3 at a new resolution over an old picture", async () => {
    const drawn = await open();

    drawn.mock.api.monitor.setResolution(2);
    drawn.frames(2);

    const card = keptCard(drawn);
    const record = shaded(drawn, card);

    drawn.mock.api.monitor.setResolution(1);
    drawn.frames(QUAD_CALM);

    expect(record.shaded).toBe(false);
    expect(record.mode).toBe("kept");
    expect(record.key[KEY.rs]).toBe(1);
    expect(record.key[KEY.r]).toBe(1);
  });
});

describe("every way out leaves the same way", () => {
  // Bug: `F(F(x))` at one pixel's size, or a mesh that outlives its binding.
  it("churn to live and a retake: a sprite draws stage 3 once", async () => {
    const drawn = await open();
    const card = keptCard(drawn);
    const child = drawn.mock.world.ecs.spawn(OWNER, [
      Transform({ x: 4, y: 4 }),
      Shape({ w: 8, h: 8 }),
      Parent({ entity: card })
    ]);

    drawn.frames(6);

    const record = shaded(drawn, card);

    for (let frame = 1; frame <= 3; frame += 1) {
      drawn.mock.world.ecs.set(child, Transform, { x: 4 + frame });
      drawn.frame();
    }

    expect(record.mode).toBe("live");
    expect(record.shaded).toBe(false);
    expect(shadeOf(record).mesh.parent).toBeNull();

    const from = drawn.stage.targets().length;

    drawn.frames(10);

    expect(record.mode).toBe("kept");
    expect(rendersBy(drawn, record.standIn, from)).toBe(1);
    expect(rendersBy(drawn, copyOf(drawn), from)).toBe(0);
    expect(record.quad).toBe(shadeOf(record).sprite);
    expect((record.quad as pixi.Sprite).texture).toBe(record.s3);
  });

  // Bug: a mesh over a destroyed `s3`.
  it("a stack reduced to Alpha draws s1 through a sprite, and Pixi sees no bound source destroyed", async () => {
    const drawn = await open();
    const warn = vi.spyOn(console, "warn");
    const slot = shadedSlot();
    const alpha = new pixi.AlphaFilter({ alpha: 0.5 });

    alpha.resolution = "inherit";
    alpha.enabled = false;

    const card = keptCard(drawn, [slot, { filter: alpha, passes: 1, cache: "local" }]);
    const record = shaded(drawn, card);

    alpha.enabled = true;
    slot.filter.enabled = false;
    write(drawn, card);

    expect(record.mode).toBe("kept");
    expect(record.shaded).toBe(false);
    expect(record.direct).toBe(true);
    expect(record.s3).toBeUndefined();
    expect(record.quad).toBe(shadeOf(record).sprite);
    expect((record.quad as pixi.Sprite).texture).toBe(record.s1);
    expect(warn).not.toHaveBeenCalled();
  });

  // Bug: a stack back from an alpha enters with `direct` still set: the mesh draws `s1`'s size at no padding, at a NaN alpha.
  it("a direct record that enters the mode draws s3 at alpha 1", async () => {
    const drawn = await open();
    const slot = shadedSlot();
    const alpha = new pixi.AlphaFilter({ alpha: 0.5 });

    slot.filter.padding = 8;
    alpha.resolution = "inherit";
    alpha.enabled = false;

    const card = keptCard(drawn, [slot, { filter: alpha, passes: 1, cache: "local" }]);
    const record = recordOf(drawn, card);

    write(drawn, card);
    write(drawn, card);
    slot.filter.enabled = false;
    alpha.enabled = true;
    write(drawn, card);

    expect(record.direct).toBe(true);

    slot.filter.enabled = true;
    alpha.enabled = false;
    write(drawn, card);

    expect(record.shaded).toBe(true);
    expect(record.direct).toBe(false);
    expect(record.quad?.alpha).toBe(1);
    expect(record.quad?.scale.x).toBe(56);
    expect(shadeOf(record).shader.resources.uTexture).toBe(record.s3?.source);
  });

  // Bug: a throw inside the render: the shader still binds a destroyed source.
  it("an evicted shaded view comes back on another texture, bound to it", async () => {
    const drawn = await open();
    const warn = vi.spyOn(console, "warn");
    const card = keptCard(drawn);
    const record = shaded(drawn, card);
    const first = record.s3?.source;
    const { kept } = drawn.mock.ctx.state;
    // A view one level deeper steps first: the card, not drawn yet in this flush, may be evicted for it.
    const holder = drawn.spawn(Transform({ x: 300, y: 300 }), Shape({ w: 8, h: 8 }));
    const deep = drawn.mock.world.ecs.spawn(OWNER, [
      Transform({ x: 0, y: 0 }),
      Shape({ w: 40, h: 40 }),
      Parent({ entity: holder })
    ]);

    drawn.frame();
    drawn.mock.api.sync.filters.set(deep, [
      { filter: new pixi.ColorMatrixFilter(), passes: 1, cache: "local" }
    ]);
    drawn.frame();

    const { budget } = kept;

    kept.budget = kept.bytes + 100;
    drawn.frames(3);

    expect(drawn.mock.api.stats().kept.evicted + kept.frameEvicted).toBe(1);
    expect(record.mode).toBe("live");
    expect(record.shaded).toBe(false);
    expect(warn).not.toHaveBeenCalled();

    kept.budget = budget;
    drawn.frames(4);
    expect(record.mode).toBe("kept");

    shaded(drawn, card);

    expect(record.s3?.source).not.toBe(first);
    expect(shadeOf(record).shader.resources.uTexture).toBe(record.s3?.source);
    expect(shadeOf(record).shader.resources.uSampler).toBe(record.s3?.source.style);
  });

  // Bug: a shaded view keeps binding the numbers of an instance `effects` destroyed.
  it("a new instance in the mode rebinds its own numbers, and the old shader goes", async () => {
    const drawn = await open();
    const card = keptCard(drawn);
    const record = shaded(drawn, card);
    const old = shadeOf(record).shader;
    const destroy = vi.spyOn(old, "destroy");
    const next = shadedSlot();

    drawn.mock.api.sync.filters.set(card, [next]);
    drawn.frame();

    expect(record.shaded).toBe(true);
    expect(destroy).toHaveBeenCalledOnce();
    expect(shadeOf(record).shader).not.toBe(old);
    expect(shadeOf(record).mesh.shader).toBe(shadeOf(record).shader);
    expect(shadeOf(record).shader.resources.fu).toBe(next.quad?.fu);
  });

  // Bug: a mesh destroyed with an old parent stays the record's quad, and the view shows nothing.
  it("a mesh destroyed under the view leaves through the sprite, and the next entry makes another", async () => {
    const drawn = await open();
    const card = keptCard(drawn);
    const record = shaded(drawn, card);
    const old = shadeOf(record).mesh;

    old.destroy();
    write(drawn, card);

    expect(record.shaded).toBe(false);
    expect(record.quad).toBe(shadeOf(record).sprite);
    expect(quadBesideTop(record)).toBe(true);

    write(drawn, card);
    write(drawn, card);

    expect(record.shaded).toBe(true);
    expect(record.quad).not.toBe(old);
    expect(record.quad?.destroyed).toBe(false);
  });
});

describe("the size of the padded picture", () => {
  // Bug (F-UNLOAD-DRAWN): the copy sprite keeps the picture of a render that threw, and draws it stretched later (F288).
  it("lets the picture go when the copy throws", async () => {
    const drawn = await open();
    const card = keptCard(drawn);
    const child = drawn.mock.world.ecs.spawn(OWNER, [
      Transform({ x: 4, y: 4 }),
      Shape({ w: 8, h: 8 }),
      Parent({ entity: card })
    ]);

    drawn.frames(6);
    shaded(drawn, card);
    breakRender(drawn, container => container === copyOf(drawn));
    drawn.mock.world.ecs.set(child, Transform, { x: 6 });

    expect(() => drawn.frame()).toThrow("the render broke");
    expect((copyOf(drawn) as pixi.Sprite).texture).toBe(pixi.Texture.EMPTY);

    drawn.frames(3);
  });

  // Bug: an empty or clipped input.
  it("a retake copies once", async () => {
    const drawn = await open();
    const card = keptCard(drawn);
    const child = drawn.mock.world.ecs.spawn(OWNER, [
      Transform({ x: 4, y: 4 }),
      Shape({ w: 8, h: 8 }),
      Parent({ entity: card })
    ]);

    drawn.frames(6);

    const record = shaded(drawn, card);
    const from = drawn.stage.targets().length;

    drawn.mock.world.ecs.set(child, Transform, { x: 6 });
    drawn.frame();

    expect(record.shaded).toBe(true);
    expect(takesOf(drawn, record, from)).toBe(1);
    expect(rendersBy(drawn, copyOf(drawn), from)).toBe(1);
    expect(rendersBy(drawn, record.standIn, from)).toBe(0);
    expect(shadeOf(record).copied).toBe(record.s1Version);
  });

  // Bug: the padded picture stays at the old size, a body clipped at its old padding.
  it("a padding change recopies at the new size", async () => {
    const drawn = await open();
    const slot = shadedSlot();

    slot.filter.padding = 8;

    const card = keptCard(drawn, [slot]);
    const record = shaded(drawn, card);
    const from = drawn.stage.targets().length;

    slot.filter.padding = 12;
    write(drawn, card);

    expect(record.shaded).toBe(true);
    expect(rendersBy(drawn, copyOf(drawn), from)).toBe(1);
    expect(record.s3?.source.pixelWidth).toBe(64);
    expect(shadeOf(record).copiedWidth).toBe(64);
    expect(drawn.stage.targets().at(-1)?.transform?.tx).toBe(12);
  });

  // Bug: a blank mesh: a resize of `s3` in place blanks it without moving `s1Version`.
  it("a resolution change recopies at the new size", async () => {
    const drawn = await open();
    const card = keptCard(drawn);
    const record = shaded(drawn, card);
    const width = record.s3?.source.pixelWidth ?? 0;

    drawn.mock.api.monitor.setResolution(2);
    drawn.frames(3);

    expect(record.s3?.source.pixelWidth).toBe(width * 2);
    expect(shadeOf(record).copiedWidth).toBe(width * 2);
    expect(shadeOf(record).copied).toBe(record.s1Version);
  });
});

describe("what fits the mode", () => {
  /** Stacks a mesh cannot draw. */
  const REFUSED: ReadonlyArray<[string, () => FilterSlot[]]> = [
    ["two filters", () => [shadedSlot(), shadedSlot()]],
    [
      "an Alpha beside one",
      () => [
        shadedSlot(),
        { filter: new pixi.AlphaFilter({ alpha: 0.5 }), passes: 1, cache: "local" }
      ]
    ],
    // Inputs fit only with a held, placed result of each (F126 stage 4): an empty chain holds none.
    ["inputs with no held result", () => [chainSlot(chainSeam("empty"))]],
    // A quad that does not name the inputs leaves nowhere to bind the held results.
    ["inputs on a quad that names none", () => [shadedSlot({ inputs: chainSeam().inputs })]],
    // A game's own slot has no inputs: names on its quad would bind results nobody drew.
    ["names on a quad of a slot without inputs", () => [shadedSlot({ quad: chainQuadOfFilter() })]],
    ["no quad", () => [{ filter: shadedSlot().filter, passes: 1, cache: "local" }]],
    [
      "a fixed resolution at the canvas's",
      () => {
        const slot = shadedSlot();

        slot.filter.resolution = 1;

        return [slot];
      }
    ],
    [
      "a fixed resolution under the canvas's",
      () => {
        const slot = shadedSlot();

        slot.filter.resolution = 0.5;

        return [slot];
      }
    ]
  ];

  // Bug: a stack drawn `A·F(x)` where stage 3 draws `F(A·x)`, a body that samples an input nobody held, a program bound on
  // the wrong grid.
  it.each(REFUSED)("stays on stage 3 for %s", async (_name, slots) => {
    const drawn = await open();
    const card = keptCard(drawn, slots());
    const record = recordOf(drawn, card);

    for (let frame = 0; frame < 6; frame += 1) write(drawn, card);

    expect(record.mode).toBe("kept");
    expect(record.shaded).toBe(false);
    expect(record.shade).toBeUndefined();
  });

  // Bug: a GPU program on WebGL: a blank view.
  it("stays on stage 3 on WebGL", async () => {
    const drawn = await open("webgl");
    const card = keptCard(drawn);

    for (let frame = 0; frame < 6; frame += 1) write(drawn, card);

    expect(recordOf(drawn, card).shaded).toBe(false);
  });

  // Bug: a shaded body keeps running for a stack that is gone.
  it("a filter switched off in the mode leaves in the same frame", async () => {
    const drawn = await open();
    const slot = shadedSlot();
    const card = keptCard(drawn, [slot]);
    const record = shaded(drawn, card);

    slot.filter.enabled = false;
    write(drawn, card);

    expect(record.shaded).toBe(false);
    expect(record.mode).toBe("live");
    expect(record.quad?.visible).toBe(false);
    expect(shadeOf(record).mesh.parent).toBeNull();
  });

  // Bug: a mesh drawn with one filter where the stack has two.
  it("a second filter switched on in the mode leaves in the same frame, with its stage 3", async () => {
    const drawn = await open();
    const second = shadedSlot();

    second.filter.enabled = false;

    const card = keptCard(drawn, [shadedSlot(), second]);
    const record = shaded(drawn, card);
    const from = drawn.stage.targets().length;

    second.filter.enabled = true;
    write(drawn, card);

    expect(record.shaded).toBe(false);
    expect(rendersBy(drawn, record.standIn, from)).toBe(1);
    expect(record.quad).toBe(shadeOf(record).sprite);
  });

  // Bug: the same in the frame of a retake: stage 1 redone and the mesh kept for one frame.
  it("a stack that stops fitting in the frame of a retake leaves there", async () => {
    const drawn = await open();
    const second = shadedSlot();

    second.filter.enabled = false;

    const card = keptCard(drawn, [shadedSlot(), second]);
    const child = drawn.mock.world.ecs.spawn(OWNER, [
      Transform({ x: 4, y: 4 }),
      Shape({ w: 8, h: 8 }),
      Parent({ entity: card })
    ]);

    drawn.frames(6);

    const record = shaded(drawn, card);
    const from = drawn.stage.targets().length;

    second.filter.enabled = true;
    drawn.mock.world.ecs.set(child, Transform, { x: 6 });
    drawn.frame();

    expect(record.shaded).toBe(false);
    expect(takesOf(drawn, record, from)).toBe(1);
    expect(rendersBy(drawn, record.standIn, from)).toBe(1);
  });
});

describe("the place of a shaded view", () => {
  // Bug: `canvasPixel` counts the place twice.
  it("keptOrigin is 0 in the mode and the picture's origin after leaving", async () => {
    const drawn = await open();
    const origin = new Float32Array(2);
    const card = keptCard(drawn, [shadedSlot({ cache: "placed", origin })]);

    expect([...origin]).toEqual([100, 100]);

    const record = shaded(drawn, card);

    expect([...origin]).toEqual([0, 0]);
    expect(record.mode).toBe("kept");

    drawn.frames(QUAD_CALM);

    expect(record.shaded).toBe(false);
    expect([...origin]).toEqual([100, 100]);
  });

  // Bug: a shader that reads the frame through `uOutputFrame` or a stale copy of the numbers: a body at the wrong place.
  it("writes the numbers of a padded picture at resolution 2.625, as a filter pass would", async () => {
    const drawn = await open();

    drawn.mock.api.monitor.setResolution(2.625);
    drawn.frames(2);

    const slot = shadedSlot();

    slot.filter.padding = 8;

    const card = keptCard(drawn, [slot]);
    const record = shaded(drawn, card);
    const { uniforms } = shadeOf(record).gfu;
    // The picture spans floor(262.5) = 262 to ceil(367.5) = 368 texels, 106 of them, padded by 21 on each side: 148
    // texels from 241, 148 / 2.625 CSS px wide from 241 / 2.625. The canvas is 1080 x 1920 CSS px.
    const place = Math.fround(241 / 2.625);
    const css = Math.fround(148 / 2.625);
    const texel = Math.fround(1 / 148);

    expect([...(uniforms.uInputSize as Float32Array)]).toEqual([
      css,
      css,
      Math.fround(2.625 / 148),
      Math.fround(2.625 / 148)
    ]);
    expect([...(uniforms.uInputPixel as Float32Array)]).toEqual([148, 148, texel, texel]);
    expect([...(uniforms.uInputClamp as Float32Array)]).toEqual([
      Math.fround(0.5 / 148),
      Math.fround(0.5 / 148),
      Math.fround(1 - 0.5 / 148),
      Math.fround(1 - 0.5 / 148)
    ]);
    expect([...(uniforms.uOutputFrame as Float32Array)]).toEqual([place, place, css, css]);
    expect([...(uniforms.uGlobalFrame as Float32Array)]).toEqual([
      0,
      0,
      Math.fround(1080 * 2.625),
      Math.fround(1920 * 2.625)
    ]);
    expect([...(uniforms.uOutputTexture as Float32Array)]).toEqual([1080, 1920, -1, 0]);
  });

  // Bug: the group is uploaded in every frame of every shaded view, or a moved place is never uploaded.
  it("uploads the numbers only in a frame one of them changed", async () => {
    const drawn = await open();
    const card = keptCard(drawn, [shadedSlot({ cache: "placed", origin: new Float32Array(2) })]);
    const record = shaded(drawn, card);
    const update = vi.spyOn(shadeOf(record).gfu, "update");

    expect(shadeOf(record).gfu.isStatic).toBe(true);

    write(drawn, card);

    expect(update).not.toHaveBeenCalled();

    drawn.mock.world.ecs.set(card, Transform, { x: 110 });
    drawn.frame();

    expect(update).toHaveBeenCalledOnce();
    expect((shadeOf(record).gfu.uniforms.uOutputFrame as Float32Array)[0]).toBe(110);
  });

  // Bug: a one-pixel view: the geometry is the unit square.
  it("draws the mesh at the sprite's matrix scaled by the output's CSS size", async () => {
    const drawn = await open();
    const slot = shadedSlot();

    slot.filter.padding = 8;

    const card = keptCard(drawn, [slot]);
    const record = recordOf(drawn, card);
    const sprite = record.quad as pixi.Sprite;
    const place = sprite.getGlobalTransform(new pixi.Matrix(), false);

    shaded(drawn, card);

    const mesh = shadeOf(record).mesh;

    expect(mesh.scale.x).toBeCloseTo(sprite.texture.width, 6);
    expect(mesh.scale.y).toBeCloseTo(sprite.texture.height, 6);
    expect(mesh.x).toBe(place.tx);
    expect(mesh.y).toBe(place.ty);
    expect(mesh.scale.x).toBe(56);
    expect(mesh.getBounds().width).toBe(56);
  });
});

describe("what a shaded view frees", () => {
  // Bug: a GPU leak on every scene.
  it("destroys the shader before s3, frees the buffer once, and the shared geometry once", async () => {
    const drawn = await open();
    const warn = vi.spyOn(console, "warn");
    const card = keptCard(drawn);
    const other = keptCard(drawn, [shadedSlot()], { x: 300, y: 100 });
    const record = shaded(drawn, card);

    shaded(drawn, other);

    const shade = shadeOf(record);
    const buffer = new pixi.Buffer({
      data: new Float32Array(4),
      usage: pixi.BufferUsage.UNIFORM
    });

    shade.gfu.buffer = buffer;

    const shader = vi.spyOn(shade.shader, "destroy");
    const freed = vi.spyOn(buffer, "destroy");
    const source = vi.spyOn(record.s3 as pixi.Texture, "destroy");
    const mesh = vi.spyOn(shade.mesh, "destroy");
    const sprite = vi.spyOn(shade.sprite, "destroy");
    const { kept: state } = drawn.mock.ctx.state;
    const geometry = vi.spyOn(state.quadGeometry as pixi.MeshGeometry, "destroy");
    const copy = vi.spyOn(state.quadCopy as pixi.Sprite, "destroy");

    drawn.mock.modules.kept.reset();

    expect(shader).toHaveBeenCalledOnce();
    expect(freed).toHaveBeenCalledOnce();
    expect(mesh).toHaveBeenCalled();
    expect(sprite).toHaveBeenCalled();
    expect(geometry).toHaveBeenCalledOnce();
    expect(copy).toHaveBeenCalledOnce();
    expect(source.mock.invocationCallOrder[0]).toBeGreaterThan(
      shader.mock.invocationCallOrder[0] ?? 0
    );
    expect(state.quadGeometry).toBeUndefined();
    expect(state.quadCopy).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
  });

  // Bug: the app stops with the one geometry alive: stop runs without `reset`.
  it("a stop frees the shaded records and the shared parts from state alone", async () => {
    const drawn = await open();
    const record = shaded(drawn, keptCard(drawn));
    const { kept: state } = drawn.mock.ctx.state;
    const shader = vi.spyOn(shadeOf(record).shader, "destroy");
    const output = vi.spyOn(record.s3 as pixi.Texture, "destroy");
    const geometry = vi.spyOn(state.quadGeometry as pixi.MeshGeometry, "destroy");

    stopKept(state);

    expect(shader).toHaveBeenCalledOnce();
    expect(output.mock.invocationCallOrder[0]).toBeGreaterThan(
      shader.mock.invocationCallOrder[0] ?? 0
    );
    expect(geometry).toHaveBeenCalledOnce();
    expect(state.quadGeometry).toBeUndefined();
    expect(state.quadCopy).toBeUndefined();
    running.length = 0;
    drawn.mock.stop();
  });

  // Bug: 3 GPU buffers per view.
  it("every mesh of the run draws on one geometry", async () => {
    const drawn = await open();
    const first = shaded(drawn, keptCard(drawn));
    const second = shaded(drawn, keptCard(drawn, [shadedSlot()], { x: 300, y: 100 }));

    expect(shadeOf(first).mesh.geometry).toBe(shadeOf(second).mesh.geometry);
    expect(shadeOf(first).mesh.geometry).toBe(drawn.mock.ctx.state.kept.quadGeometry);
  });

  // Bug: a shader made at every entry.
  it("an entry after the first makes nothing", async () => {
    const drawn = await open();
    const card = keptCard(drawn);
    const record = shaded(drawn, card);
    const { mesh, shader, gfu } = shadeOf(record);

    drawn.frames(QUAD_CALM);

    expect(record.shaded).toBe(false);

    shaded(drawn, card);

    expect(shadeOf(record).mesh).toBe(mesh);
    expect(shadeOf(record).shader).toBe(shader);
    expect(shadeOf(record).gfu).toBe(gfu);
  });

  // Bug: an entry with no sprite to take the place of throws inside the flush.
  it("a record that lost its sprite stays on stage 3 and gets a sprite back", async () => {
    const drawn = await open();
    const card = keptCard(drawn);
    const record = recordOf(drawn, card);

    write(drawn, card);
    write(drawn, card);
    record.quad?.destroy();
    record.quad = undefined;
    // A sprite made again takes its matrix only from a key that differs.
    record.key[KEY.qa] = Number.NaN;
    write(drawn, card);

    expect(record.shaded).toBe(false);
    expect(record.shade).toBeUndefined();
    expect(record.quad).toBeInstanceOf(pixi.Sprite);
  });

  // Bug: a `fu: undefined` key throws in Pixi's shader.
  it("a filter that binds no numbers enters with no fu", async () => {
    const drawn = await open();
    const quad = quadOfFilter();
    const card = keptCard(drawn, [shadedSlot({ quad: { program: quad.program, fu: undefined } })]);
    const record = shaded(drawn, card);

    expect(shadeOf(record).shader.groups[1]).toBeUndefined();
  });
});

describe("the reports", () => {
  // Bug: a game session cannot tell the two apart.
  it("why() says quad: true on a shaded view and nothing on a kept sprite", async () => {
    vi.stubGlobal("__MOKU_GAME_AGENT__", true);

    const drawn = await open();
    const card = keptCard(drawn);

    expect(drawn.mock.api.sync.debug.why()[0]).not.toHaveProperty("quad");

    shaded(drawn, card);

    expect(drawn.mock.api.sync.debug.why()[0]).toMatchObject({ mode: "kept", quad: true });
  });

  // Bug: the docs of `quad` show a report no game session ever reads: the two stage 3 passes before the entry are takes.
  it("why() names the outputs before the entry for the second they fell in, then no take", async () => {
    vi.stubGlobal("__MOKU_GAME_AGENT__", true);

    const drawn = await open();
    const { kept } = drawn.mock.modules;
    const card = keptCard(drawn);

    kept.drainTakes();
    shaded(drawn, card);
    kept.drainTakes();

    expect(drawn.mock.api.sync.debug.why()[0]).toMatchObject({
      // eslint-disable-next-line unicorn/no-null -- the report says `null` for no entity behind a take.
      retake: { why: "filter", by: null },
      quad: true
    });

    write(drawn, card);
    kept.drainTakes();

    // eslint-disable-next-line unicorn/no-null -- the report says `null` for no take.
    expect(drawn.mock.api.sync.debug.why()[0]).toMatchObject({ retake: null, quad: true });
  });

  // Bug: the counter that gates the A26 line reads wrong.
  it("sync.canvasPasses() stays 1 with eight shaded views", async () => {
    const drawn = await open();
    const cards: Entity[] = [];

    for (let index = 0; index < 8; index += 1) {
      cards.push(keptCard(drawn, [shadedSlot()], { x: 100, y: 100 + index * 84 }));
    }

    for (const card of cards) shaded(drawn, card);

    write(drawn, ...cards);

    expect(drawn.mock.modules.sync.canvasPasses()).toBe(1);
  });

  // Bug: a shaded view counted as a take, so the picture's retake rate climbs while nothing is taken.
  it("a shaded change is no take, no refresh and no pass", async () => {
    const drawn = await open();
    const card = keptCard(drawn);

    shaded(drawn, card);

    const { kept } = drawn.mock.modules;

    drawn.frame();
    kept.drainTakes();
    kept.drainRefreshes();

    write(drawn, card);

    expect(kept.drainTakes()).toBe(0);
    expect(kept.drainRefreshes()).toBe(0);
    expect(drawn.mock.ctx.state.kept.flushPasses).toBe(0);
  });
});

/** A filter of no category: a panel that holds it has no record and draws it live in every frame. */
const LIVE_SLOT = (): FilterSlot => ({ filter: new pixi.ColorMatrixFilter(), passes: 1 });

/** A filter a panel may be kept with. */
const KEPT_SLOT = (): FilterSlot => ({
  filter: new pixi.ColorMatrixFilter(),
  passes: 1,
  cache: "local"
});

/**
 * A panel and a lamp inside it with a placed filter on its quad, the panel's filter set first, and the frames of the
 * lamp's take run.
 *
 * @param drawn - The running renderer.
 * @param panelSlot - The panel's filter.
 * @param lampSlot - The lamp's filter.
 * @returns The panel, the lamp and the origin its filter reads.
 */
function lampUnder(
  drawn: Drawn,
  panelSlot: FilterSlot,
  lampSlot: FilterSlot = shadedSlot({ cache: "placed", origin: new Float32Array(2) })
): { panel: Entity; lamp: Entity; slot: FilterSlot } {
  const panel = drawn.spawn(Transform({ x: 50, y: 50 }), Shape({ w: 200, h: 200 }));
  const lamp = drawn.mock.world.ecs.spawn(OWNER, [
    Transform({ x: 20, y: 20 }),
    Shape({ w: 40, h: 40 }),
    Parent({ entity: panel })
  ]);

  drawn.frame();
  drawn.mock.api.sync.filters.set(panel, [panelSlot]);
  drawn.mock.api.sync.filters.set(lamp, [lampSlot]);
  drawn.frames(6);

  return { panel, lamp, slot: lampSlot };
}

describe("a placed view under a filter", () => {
  // Bug: a stage 3 picture of a placed view under a filter, at the wrong place; `canvasPixel` counts the place twice.
  it("is kept on its mesh from its first take: no stage 3, one copy, keptOrigin at 0", async () => {
    const drawn = await open();
    const panel = drawn.spawn(Transform({ x: 50, y: 50 }), Shape({ w: 200, h: 200 }));
    const lamp = drawn.mock.world.ecs.spawn(OWNER, [
      Transform({ x: 20, y: 20 }),
      Shape({ w: 40, h: 40 }),
      Parent({ entity: panel })
    ]);
    const origin = new Float32Array([9, 9]);

    drawn.frame();
    drawn.mock.api.sync.filters.set(panel, [LIVE_SLOT()]);
    drawn.mock.api.sync.filters.set(lamp, [shadedSlot({ cache: "placed", origin })]);

    const from = drawn.stage.targets().length;

    drawn.frames(6);

    const record = recordOf(drawn, lamp);

    expect(record.mode).toBe("kept");
    expect(record.shaded).toBe(true);
    expect(record.quad).toBe(shadeOf(record).mesh);
    expect(quadBesideTop(record)).toBe(true);
    expect(rendersBy(drawn, record.standIn, from)).toBe(0);
    expect(rendersBy(drawn, copyOf(drawn), from)).toBe(1);
    expect([...origin]).toEqual([0, 0]);
    expect((shadeOf(record).gfu.uniforms.uOutputFrame as Float32Array)[0]).toBe(70);
  });

  // Bug: a local view under a filter pays for a mesh it does not need: its body reads no place.
  it("a local view there enters only by its writes, as anywhere", async () => {
    const drawn = await open();
    const { lamp } = lampUnder(drawn, LIVE_SLOT(), shadedSlot());

    expect(recordOf(drawn, lamp).mode).toBe("kept");
    expect(recordOf(drawn, lamp).shaded).toBe(false);
  });

  // Bug: a resting view under a filter goes back to a sprite, whose stage 3 holds the wrong place.
  it("does not leave at rest while the filter stands, and renders nothing", async () => {
    const drawn = await open();
    const { lamp } = lampUnder(drawn, LIVE_SLOT());
    const record = recordOf(drawn, lamp);
    const from = drawn.stage.targets().length;

    drawn.frames(QUAD_CALM * 3);

    expect(record.shaded).toBe(true);
    expect(drawn.stage.targets().length).toBe(from);
  });

  // Bug: a shaded view under a filter that owes nothing is stepped in every calm frame for as long as it stands.
  it("a rest under the filter does not ask for a step in every calm frame", async () => {
    const drawn = await open();
    const { lamp } = lampUnder(drawn, LIVE_SLOT());
    const record = recordOf(drawn, lamp);
    const { kept: state } = drawn.mock.ctx.state;

    drawn.frames(QUAD_CALM);

    expect(state.frame - record.shadedAt).toBeLessThan(QUAD_CALM);
  });

  // Bug: a view whose filter ancestor left stays on a mesh for ever, or leaves with the origin of the mode.
  it("leaves at rest once the filter is gone, its origin the picture's", async () => {
    const drawn = await open();
    const { panel, lamp, slot } = lampUnder(drawn, LIVE_SLOT());
    const record = recordOf(drawn, lamp);

    drawn.mock.api.sync.filters.set(panel, []);
    drawn.frames(QUAD_CALM + 1);

    expect(record.mode).toBe("kept");
    expect(record.shaded).toBe(false);
    expect([...(slot.origin as Float32Array)]).toEqual([70, 70]);
  });

  // Bug: `churn` drops the view to live, and a glow jumps by the origin of the filter's texture.
  it("a change under it in every frame retakes and stays on the mesh", async () => {
    const drawn = await open();
    const { lamp } = lampUnder(drawn, LIVE_SLOT());
    const child = drawn.mock.world.ecs.spawn(OWNER, [
      Transform({ x: 4, y: 4 }),
      Shape({ w: 8, h: 8 }),
      Parent({ entity: lamp })
    ]);

    drawn.frames(3);

    const record = recordOf(drawn, lamp);
    const from = drawn.stage.targets().length;

    for (let frame = 1; frame <= 6; frame += 1) {
      drawn.mock.world.ecs.set(child, Transform, { x: 4 + frame });
      drawn.frame();
    }

    expect(record.mode).toBe("kept");
    expect(record.shaded).toBe(true);
    expect(takesOf(drawn, record, from)).toBe(6);
    expect(rendersBy(drawn, copyOf(drawn), from)).toBe(6);
    expect(rendersBy(drawn, record.standIn, from)).toBe(0);
  });

  // Bug: the same view away from a filter stops churning to live: the rule leaks out of `NOW.under`.
  it("the same view with no filter above churns to live", async () => {
    const drawn = await open();
    const card = keptCard(drawn, [shadedSlot({ cache: "placed", origin: new Float32Array(2) })]);
    const child = drawn.mock.world.ecs.spawn(OWNER, [
      Transform({ x: 4, y: 4 }),
      Shape({ w: 8, h: 8 }),
      Parent({ entity: card })
    ]);

    drawn.frames(6);

    for (let frame = 1; frame <= 3; frame += 1) {
      drawn.mock.world.ecs.set(child, Transform, { x: 4 + frame });
      drawn.frame();
    }

    expect(recordOf(drawn, card).mode).toBe("live");
  });

  // Bug: a take the budget refuses leaves a mesh over a texture nobody counts.
  it("a refused retake goes live, the one way down besides an eviction", async () => {
    const drawn = await open();
    const { lamp } = lampUnder(drawn, LIVE_SLOT());
    const record = recordOf(drawn, lamp);
    const { kept } = drawn.mock.ctx.state;

    drawn.mock.world.ecs.set(lamp, Shape, { w: 400, h: 400 });
    kept.budget = kept.bytes + 100;
    drawn.frame();

    expect(record.mode).toBe("live");
    expect(record.shaded).toBe(false);
    expect(shadeOf(record).mesh.parent).toBeNull();
    expect(drawn.mock.api.stats().kept.refused + kept.frameRefused).toBe(1);
  });

  // Bug: an old place on the mesh: the ancestor moved the view and nothing owed a refresh.
  it("a move of a live ancestor owes a refresh with no pass", async () => {
    const drawn = await open();
    const { panel, lamp } = lampUnder(drawn, LIVE_SLOT());
    const record = recordOf(drawn, lamp);
    const update = vi.spyOn(shadeOf(record).gfu, "update");
    const from = drawn.stage.targets().length;

    drawn.mock.world.ecs.set(panel, Transform, { x: 60 });
    drawn.frame();

    expect(drawn.stage.targets().length).toBe(from);
    expect(update).toHaveBeenCalledOnce();
    expect((shadeOf(record).gfu.uniforms.uOutputFrame as Float32Array)[0]).toBe(80);
    expect(record.shaded).toBe(true);
  });

  // Bug: an old place inside the outer picture.
  it("a move of a kept ancestor takes its picture again, with the place in it", async () => {
    const drawn = await open();
    const { panel, lamp } = lampUnder(drawn, KEPT_SLOT());
    const record = recordOf(drawn, lamp);

    // The panel churned on the lamp's take; it is taken once it stands.
    drawn.frames(12);

    const above = recordOf(drawn, panel);

    expect(above.mode).toBe("kept");
    expect(record.shaded).toBe(true);

    const from = drawn.stage.targets().length;

    drawn.mock.world.ecs.set(panel, Transform, { x: 60 });
    drawn.frame();

    expect(takesOf(drawn, above, from)).toBe(1);
    expect(rendersBy(drawn, copyOf(drawn), from)).toBe(0);
    expect((shadeOf(record).gfu.uniforms.uOutputFrame as Float32Array)[0]).toBe(80);
  });

  // Bug: a kept sprite that comes under a filter keeps a stage 3 of the wrong place.
  it("a kept sprite that comes under a filter goes on its mesh in that frame, never live", async () => {
    const drawn = await open();
    const panel = drawn.spawn(Transform({ x: 50, y: 50 }), Shape({ w: 200, h: 200 }));
    const lamp = drawn.mock.world.ecs.spawn(OWNER, [
      Transform({ x: 20, y: 20 }),
      Shape({ w: 40, h: 40 }),
      Parent({ entity: panel })
    ]);

    drawn.frame();
    drawn.mock.api.sync.filters.set(lamp, [
      shadedSlot({ cache: "placed", origin: new Float32Array(2) })
    ]);
    drawn.frames(6);

    const record = recordOf(drawn, lamp);

    expect(record.shaded).toBe(false);
    expect(record.mode).toBe("kept");

    const from = drawn.stage.targets().length;

    drawn.mock.api.sync.filters.set(panel, [LIVE_SLOT()]);
    drawn.frame();

    expect(record.mode).toBe("kept");
    expect(record.shaded).toBe(true);
    expect(rendersBy(drawn, record.standIn, from)).toBe(0);
    expect(rendersBy(drawn, copyOf(drawn), from)).toBe(1);
  });

  // Bug: a view that went live under a filter never finds its mesh again, or makes a new shader at every return.
  it("comes back on its mesh after the switch was off, its mesh and shader reused", async () => {
    const drawn = await open();
    const { lamp } = lampUnder(drawn, LIVE_SLOT());
    const record = recordOf(drawn, lamp);
    const { mesh, shader } = shadeOf(record);

    drawn.mock.api.sync.debug.kept(false);
    drawn.frames(2);

    expect(record.mode).toBe("live");
    expect(record.shaded).toBe(false);

    drawn.mock.api.sync.debug.kept(true);
    drawn.frames(6);

    expect(record.shaded).toBe(true);
    expect(shadeOf(record).mesh).toBe(mesh);
    expect(shadeOf(record).shader).toBe(shader);
    expect(quadBesideTop(record)).toBe(true);
    expect(mesh.visible).toBe(true);
  });

  /** Stacks that may not run on a mesh under a filter: a stage 3 picture there would hold the wrong place. */
  const LIVE_UNDER: ReadonlyArray<[string, () => FilterSlot[]]> = [
    [
      "no quad",
      () => [
        {
          filter: shadedSlot().filter,
          passes: 1,
          cache: "placed",
          origin: new Float32Array(2)
        }
      ]
    ],
    [
      "two filters",
      () => [
        shadedSlot({ cache: "placed", origin: new Float32Array(2) }),
        shadedSlot({ cache: "placed", origin: new Float32Array(2) })
      ]
    ],
    [
      "a fixed resolution",
      () => {
        const slot = shadedSlot({ cache: "placed", origin: new Float32Array(2) });

        slot.filter.resolution = 1;

        return [slot];
      }
    ],
    // A first take there would go on the mesh before stage 3 ever wrote the input's scale and clamp (F126 stage 4).
    [
      "a filter with inputs it holds no result of",
      () => [chainSlot(chainSeam(), { cache: "placed", origin: new Float32Array(2) })]
    ]
  ];

  // Bug: a slot that has a quad but does not fit is kept on a sprite, its glow at the wrong place.
  it.each(LIVE_UNDER)("stays live for %s, and why() says so", async (_name, slots) => {
    vi.stubGlobal("__MOKU_GAME_AGENT__", true);

    const drawn = await open();
    const panel = drawn.spawn(Transform({ x: 50, y: 50 }), Shape({ w: 200, h: 200 }));
    const lamp = drawn.mock.world.ecs.spawn(OWNER, [
      Transform({ x: 20, y: 20 }),
      Shape({ w: 40, h: 40 }),
      Parent({ entity: panel })
    ]);

    drawn.frame();
    drawn.mock.api.sync.filters.set(panel, [LIVE_SLOT()]);
    drawn.mock.api.sync.filters.set(lamp, slots());
    drawn.frames(6);

    expect(recordOf(drawn, lamp).mode).toBe("live");
    expect(drawn.mock.api.sync.debug.why().at(-1)).toMatchObject({
      mode: "live",
      reason: "placed-under-filter"
    });
  });

  // Bug: a program the backend cannot run reaches a view: a quad on WebGL is a blank view, not a live one.
  it("stays live on WebGL, quad or no quad", async () => {
    const drawn = await open("webgl");
    const { lamp } = lampUnder(drawn, LIVE_SLOT());

    expect(recordOf(drawn, lamp).mode).toBe("live");
  });

  // Bug: a stack that stops fitting keeps a mesh, or falls back on a sprite at the wrong place.
  it("a second filter switched on goes live in that frame", async () => {
    const drawn = await open();
    const second = shadedSlot({ cache: "placed", origin: new Float32Array(2) });

    second.filter.enabled = false;

    const panel = drawn.spawn(Transform({ x: 50, y: 50 }), Shape({ w: 200, h: 200 }));
    const lamp = drawn.mock.world.ecs.spawn(OWNER, [
      Transform({ x: 20, y: 20 }),
      Shape({ w: 40, h: 40 }),
      Parent({ entity: panel })
    ]);

    drawn.frame();
    drawn.mock.api.sync.filters.set(panel, [LIVE_SLOT()]);
    drawn.mock.api.sync.filters.set(lamp, [
      shadedSlot({ cache: "placed", origin: new Float32Array(2) }),
      second
    ]);
    drawn.frames(6);

    const record = recordOf(drawn, lamp);

    expect(record.shaded).toBe(true);

    second.filter.enabled = true;
    write(drawn, lamp);

    expect(record.mode).toBe("live");
    expect(record.shaded).toBe(false);
  });
});

/**
 * A slot of a body that reads the screen (`cache: false`), on its quad as `effects` hands it over.
 *
 * @param fields - Other fields of the slot.
 * @returns The slot.
 */
function screenSlot(fields: Partial<FilterSlot> = {}): FilterSlot {
  return shadedSlot({ cache: "screen", ...fields });
}

describe("a cache: false view on its quad", () => {
  // Bug: a `cache: false` view is drawn live for ever, or a body the mesh cannot run is kept on a sprite of stage 3.
  it("a screen slot with a quad makes a record; without one, or beside a game's own slot, none", async () => {
    const drawn = await open();
    const { byEntity } = drawn.mock.ctx.state.kept;
    const onQuad = keptCard(drawn, [screenSlot()]);
    const bare = keptCard(drawn, [{ filter: shadedSlot().filter, passes: 1, cache: "screen" }], {
      x: 300,
      y: 100
    });
    const mixed = keptCard(drawn, [screenSlot(), { filter: shadedSlot().filter, passes: 1 }], {
      x: 500,
      y: 100
    });

    expect(byEntity.get(onQuad)?.category).toBe("screen");
    expect(byEntity.has(bare)).toBe(false);
    expect(byEntity.has(mixed)).toBe(false);
  });

  // Bug: the first take draws stage 3, whose body reads the picture's target, not the canvas.
  it("its first take goes on the mesh at once: no stage 3, one copy, beside its top", async () => {
    const drawn = await open();
    const card = drawn.spawn(Transform({ x: 100, y: 100 }), Shape({ w: 40, h: 40 }));

    drawn.frame();
    drawn.mock.api.sync.filters.set(card, [screenSlot()]);

    const from = drawn.stage.targets().length;

    drawn.frames(4);

    const record = recordOf(drawn, card);

    expect(record.mode).toBe("kept");
    expect(record.shaded).toBe(true);
    expect(record.quad).toBe(shadeOf(record).mesh);
    expect(quadBesideTop(record)).toBe(true);
    expect(rendersBy(drawn, record.standIn, from)).toBe(0);
    expect(rendersBy(drawn, copyOf(drawn), from)).toBe(1);
  });

  // Bug: a resting `cache: false` view goes back to a sprite of stage 3, or is stepped in every calm frame for it.
  it("never leaves at rest: 200 calm frames, still on its mesh, no render, no step", async () => {
    const drawn = await open();
    const record = recordOf(drawn, keptCard(drawn, [screenSlot()]));
    const from = drawn.stage.targets().length;

    // A step writes the frame's place on the record; a calm frame that leaves the record alone writes nothing.
    record.key[KEY.lastTx] = Number.NaN;
    drawn.frames(200);

    expect(record.shaded).toBe(true);
    expect(drawn.stage.targets().length).toBe(from);
    expect(record.key[KEY.lastTx]).toBeNaN();
  });

  /** What a `cache: false` view may not run on its mesh. */
  const LIVE_SCREEN: ReadonlyArray<[string, () => FilterSlot[], ("webgpu" | "webgl")?]> = [
    ["on WebGL", () => [screenSlot()], "webgl"],
    [
      "an Alpha beside it",
      () => [
        screenSlot(),
        { filter: new pixi.AlphaFilter({ alpha: 0.5 }), passes: 1, cache: "local" }
      ]
    ],
    [
      "a fixed resolution",
      () => {
        const slot = screenSlot();

        slot.filter.resolution = 1;

        return [slot];
      }
    ]
  ];

  // Bug: a body that reads the screen is drawn from a picture of stage 3 where the mesh cannot run it.
  it.each(LIVE_SCREEN)("stays live %s, and why() says cache-false", async (_name, slots, kind) => {
    vi.stubGlobal("__MOKU_GAME_AGENT__", true);

    const drawn = await open(kind);
    const card = keptCard(drawn, slots());

    expect(recordOf(drawn, card).mode).toBe("live");
    expect(drawn.mock.api.sync.debug.why()[0]).toMatchObject({
      mode: "live",
      reason: "cache-false"
    });
  });

  // Bug: a body that reads the screen kept with a chain: its next chain change leaves the mesh for stage 3, which reads the
  // picture's target, not the canvas (F126 stage 4).
  it("with inputs it is drawn live, also once its chain is held and placed", async () => {
    vi.stubGlobal("__MOKU_GAME_AGENT__", true);

    const drawn = await open();
    const slot = chainSlot();
    const card = keptCard(drawn, [slot]);
    const record = recordOf(drawn, card);

    expect(record.heldPlaced).toBe(true);

    drawn.mock.api.sync.filters.set(card, [{ ...slot, cache: "screen" }]);
    drawn.frame();

    expect(record.category).toBe("screen");
    expect(record.mode).toBe("live");
    expect(record.shaded).toBe(false);
    expect(drawn.mock.api.sync.debug.why()[0]).toMatchObject({
      mode: "live",
      reason: "cache-false"
    });
  });

  // Bug: a game session cannot tell a `cache: false` view on its shader from one drawn live.
  it("why() says quad: true when it fits", async () => {
    vi.stubGlobal("__MOKU_GAME_AGENT__", true);

    const drawn = await open();

    keptCard(drawn, [screenSlot()]);

    expect(drawn.mock.api.sync.debug.why()[0]).toMatchObject({
      mode: "kept",
      // eslint-disable-next-line unicorn/no-null -- the report says `null` for no reason.
      reason: null,
      quad: true
    });
  });

  // Bug: the rule of a view under a filter leaks: a `cache: false` view that changes in every frame retakes for ever, or
  // after its churn it comes back on a sprite of stage 3.
  it("churns to live like any record, and a later take goes on the mesh again", async () => {
    const drawn = await open();
    const card = keptCard(drawn, [screenSlot()]);
    const child = drawn.mock.world.ecs.spawn(OWNER, [
      Transform({ x: 4, y: 4 }),
      Shape({ w: 8, h: 8 }),
      Parent({ entity: card })
    ]);

    drawn.frames(6);

    const record = recordOf(drawn, card);

    for (let frame = 1; frame <= 3; frame += 1) {
      drawn.mock.world.ecs.set(child, Transform, { x: 4 + frame });
      drawn.frame();
    }

    expect(record.mode).toBe("live");
    expect(record.shaded).toBe(false);

    const from = drawn.stage.targets().length;

    drawn.frames(12);

    expect(record.mode).toBe("kept");
    expect(record.shaded).toBe(true);
    expect(rendersBy(drawn, record.standIn, from)).toBe(0);
    expect(rendersBy(drawn, copyOf(drawn), from)).toBe(1);
  });

  // Bug: a moved `cache: false` view reads its old place: a body that reads the screen draws what stood there.
  it("a move owes a refresh with no pass, and uOutputFrame.xy follows the canvas place", async () => {
    const drawn = await open();
    const card = keptCard(drawn, [screenSlot()]);
    const record = recordOf(drawn, card);
    const update = vi.spyOn(shadeOf(record).gfu, "update");
    const from = drawn.stage.targets().length;

    drawn.mock.world.ecs.set(card, Transform, { x: 110 });
    drawn.frame();

    expect(drawn.stage.targets().length).toBe(from);
    expect(update).toHaveBeenCalledOnce();
    expect((shadeOf(record).gfu.uniforms.uOutputFrame as Float32Array)[0]).toBe(110);
    expect(record.shaded).toBe(true);
  });

  // Bug: a `cache: false` view drawn scaled: its body reads a frame of another size than the canvas shows.
  it("a scaled view is taken again at its scale, never drawn scaled", async () => {
    const drawn = await open();
    const card = keptCard(drawn, [screenSlot()]);
    const record = recordOf(drawn, card);
    const from = drawn.stage.targets().length;

    drawn.mock.world.ecs.set(card, Transform, { scale: 1.5 });
    drawn.frame();

    expect(takesOf(drawn, record, from)).toBe(1);
    expect(record.key[KEY.a]).toBe(1.5);
    expect(record.shaded).toBe(true);
  });

  // Bug: a `cache: false` view still breaks the canvas pass: the counter that gates the A26 line reads 9.
  it("sync.canvasPasses() stays 1 with eight cache: false views", async () => {
    const drawn = await open();
    const cards: Entity[] = [];

    for (let index = 0; index < 8; index += 1) {
      cards.push(keptCard(drawn, [screenSlot()], { x: 100, y: 100 + index * 84 }));
    }

    write(drawn, ...cards);

    expect(cards.every(card => recordOf(drawn, card).shaded)).toBe(true);
    expect(drawn.mock.modules.sync.canvasPasses()).toBe(1);
  });
});

/**
 * The renders of a record's stage 2 since a point: its keeper's stand-in.
 *
 * @param drawn - The running renderer.
 * @param record - The record.
 * @param from - The render count to start from.
 * @returns How many.
 */
function chainsOf(drawn: Drawn, record: KeptRecord, from: number): number {
  return rendersBy(drawn, record.keeperStandIn, from);
}

describe("a filter with inputs on its mesh (F126 stage 4)", () => {
  // Bug: a mesh over numbers stage 3 never wrote: the flag stays up over new results, or is up before stage 3 drew.
  it("heldPlaced is down while stages 2 and 3 draw, and up once stage 3 drew", async () => {
    const drawn = await open();
    const seam = chainSeam();
    const card = keptCard(drawn, [chainSlot(seam)]);
    const record = recordOf(drawn, card);
    const seen: boolean[] = [];

    expect(record.heldPlaced).toBe(true);

    drawn.stage.last().renderer.watchers.push(call => {
      if (call.container === record.keeperStandIn || call.container === record.standIn) {
        seen.push(record.heldPlaced);
      }
    });
    seam.bump();
    write(drawn, card);

    expect(seen).toEqual([false, false]);
    expect(record.heldPlaced).toBe(true);
  });

  // Bug: a Bloom whose strength moves pays a stage 3 pass in every frame, or its mesh samples the picture where the held
  // light should be.
  it("enters at the third output over its held chain, the mesh binding s2 under the input's names", async () => {
    const drawn = await open();
    const card = keptCard(drawn, [chainSlot()]);
    const record = recordOf(drawn, card);
    const start = drawn.stage.targets().length;

    write(drawn, card);
    write(drawn, card);

    expect(record.shaded).toBe(false);
    expect(rendersBy(drawn, record.standIn, start)).toBe(2);

    write(drawn, card);

    const held = record.s2[0]?.source;
    const { resources } = shadeOf(record).shader;

    expect(record.shaded).toBe(true);
    expect(chainsOf(drawn, record, start)).toBe(0);
    expect(rendersBy(drawn, copyOf(drawn), start)).toBe(1);
    expect(held).toBeDefined();
    expect(resources.brightTexture).toBe(held);
    expect(resources.brightSampler).toBe(held?.style);

    const entered = drawn.stage.targets().length;

    for (let frame = 0; frame < 10; frame += 1) write(drawn, card);

    expect(drawn.stage.targets().length).toBe(entered);
  });

  // Bug: a mesh over a chain that should have drawn again: a new threshold shows only at the next take; or a Bloom whose
  // threshold moved once stays on stage 3 for good.
  it("a new chain version on the mesh leaves it and draws stages 2 and 3 in that frame, and the outputs bring it back", async () => {
    const drawn = await open();
    const seam = chainSeam();
    const card = keptCard(drawn, [chainSlot(seam)]);
    const record = shaded(drawn, card);
    const from = drawn.stage.targets().length;

    seam.bump();
    write(drawn, card);

    expect(record.mode).toBe("kept");
    expect(record.shaded).toBe(false);
    expect(chainsOf(drawn, record, from)).toBe(1);
    expect(rendersBy(drawn, record.standIn, from)).toBe(1);
    expect(record.quad).toBe(shadeOf(record).sprite);
    expect(quadBesideTop(record)).toBe(true);

    shaded(drawn, card);

    expect(shadeOf(record).shader.resources.brightTexture).toBe(record.s2[0]?.source);
  });

  // Bug: a chain view retaken under a filter draws its new results on the mesh with the old scale and clamp.
  it("on its mesh under a filter, a retake draws through stage 3 and the frame after on the mesh", async () => {
    const drawn = await open();
    const panel = drawn.spawn(Transform({ x: 50, y: 50 }), Shape({ w: 200, h: 200 }));
    const lamp = drawn.mock.world.ecs.spawn(OWNER, [
      Transform({ x: 20, y: 20 }),
      Shape({ w: 40, h: 40 }),
      Parent({ entity: panel })
    ]);

    drawn.frame();
    drawn.mock.api.sync.filters.set(lamp, [
      chainSlot(chainSeam(), { cache: "placed", origin: new Float32Array(2) })
    ]);
    drawn.frames(6);

    const record = shaded(drawn, lamp);

    drawn.mock.api.sync.filters.set(panel, [LIVE_SLOT()]);
    drawn.frame();

    expect(record.shaded).toBe(true);

    const from = drawn.stage.targets().length;

    drawn.mock.world.ecs.set(lamp, Shape, { w: 50, h: 50 });
    drawn.frame();

    expect(record.mode).toBe("kept");
    expect(record.shaded).toBe(false);
    expect(takesOf(drawn, record, from)).toBe(1);
    expect(chainsOf(drawn, record, from)).toBe(1);
    expect(rendersBy(drawn, record.standIn, from)).toBe(1);

    const retaken = drawn.stage.targets().length;

    drawn.frame();

    expect(record.shaded).toBe(true);
    expect(rendersBy(drawn, record.standIn, retaken)).toBe(0);
    expect(rendersBy(drawn, copyOf(drawn), retaken)).toBe(1);
  });

  // Bug: a mesh drawn while an input holds no result keeps the released one bound: Pixi binds a destroyed texture.
  it("binds the output's own texture under the names of an input whose result is missing", async () => {
    const drawn = await open();
    const record = shaded(drawn, keptCard(drawn, [chainSlot()]));
    const { key } = record;
    const kctx = {
      host: drawn.mock.modules.host,
      state: drawn.mock.ctx.state.kept
    } as unknown as KeptCtx;
    const matrices = {
      m1: new pixi.Matrix(),
      m3: new pixi.Matrix(),
      parent: new pixi.Matrix(),
      local: new pixi.Matrix()
    };

    // As a release leaves a record: the results out of its list, then destroyed.
    for (const target of record.s2.splice(0)) target.destroy(true);

    // The mesh frame the flush would run, at the keys that stand: no copy, no size of its own.
    renderShade(kctx, pixi, matrices, record, {
      r: key[KEY.r] ?? 1,
      P: key[KEY.P] ?? 0,
      tx: key[KEY.s3Tx] ?? 0,
      ty: key[KEY.s3Ty] ?? 0
    });

    const { resources } = shadeOf(record).shader;

    expect(resources.brightTexture).toBe(record.s3?.source);
    expect(resources.brightSampler).toBe(record.s3?.source.style);
  });
});
