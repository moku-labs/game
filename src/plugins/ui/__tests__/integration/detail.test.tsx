/**
 * @file ui plugin — the `detail` prop of an image (spec 16 addendum, spec 37, change 2026-11-30-two-sizes T20): which
 * copy of a picture with two drawn sizes the element draws. The real flow, world, ui and the renderer on the fake page
 * and the fake Pixi, whose `items.bow` is the small copy of a pair (`pair: { small: 42, large: "items.bow#large" }`)
 * and whose large copy is loaded. The bow image is laid out at 56 units: the automatic pick wants the large copy.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createApp,
  defineComponent,
  defineGame,
  projection,
  screen,
  type
} from "../../../../index";
import type { CompiledMessages } from "../../../i18n/types";
import { installFakeDom } from "../../../renderer/__tests__/fake-dom";
import { createFakePixi, type FakeSprite } from "../../../renderer/__tests__/fake-pixi";
import { Sprite } from "../../../renderer/components";
import type { PixiTexture } from "../../../renderer/types";
import type { Entity, ViewHandle } from "../../../world/types";
import type { ElementMotion } from "../../jsx/types";

/** What the bow image asks for: a copy, or no prop at all. */
type Asked = "small" | "large" | "none";

const { defineNode, defineFlow, defineFeature } = defineGame<{
  player: Record<string, never>;
  session: Record<string, never>;
  assets: string;
  strings: { "detail.title": Record<string, never> };
}>();

/** The one compiled locale. */
const english: CompiledMessages = { "detail.title": () => [{ kind: "text", text: "detail" }] };

/** The size of every control button. */
const control = { width: 100, height: 60 } as const;

/**
 * The `detail` prop of the bow image: the copy asked for, or no prop.
 *
 * @param asked - What the local state asks for.
 * @returns The prop to spread on the image.
 */
function detailProp(asked: Asked): { detail?: "small" | "large" } {
  return asked === "none" ? {} : { detail: asked };
}

/** The `change.Sprite` hook of the hooked bow: a new look walks home over 100 ms. */
const hooked: ElementMotion = {
  change: { Sprite: (view: ViewHandle<unknown>) => view.toRest(Sprite, { ms: 100 }) }
};

/** The items of the keyed list: the first asks for the small copy, the second asks for nothing. */
const LIST: readonly { id: string; asked: Asked }[] = [
  { id: "first", asked: "small" },
  { id: "second", asked: "none" }
];

/**
 * A screen with the bow image, whose `detail` its local state names, the same bow under a `change.Sprite` hook, a list
 * whose slot element a node without `detail` takes over when the list shifts, a plain image, and the buttons.
 */
const Detailed = defineComponent("Detailed", {
  local: { asked: "large" as Asked, shifted: false },
  view: (_props: object, local) => (
    <column key="detailRoot" style={{ width: 800, height: 800 }}>
      <image
        key="bow"
        texture="items.bow"
        style={{ width: 56, height: 56 }}
        {...detailProp(local.asked)}
      />
      <image
        key="hookedBow"
        texture="items.bow"
        motion={hooked}
        style={{ width: 56, height: 56 }}
        {...detailProp(local.asked)}
      />
      {LIST.slice(local.shifted ? 1 : 0, local.shifted ? 2 : 1).map((item, index) => (
        <image
          key={`slot${index}`}
          texture="items.bow"
          style={{ width: 56, height: 56 }}
          {...detailProp(item.asked)}
        />
      ))}
      <image key="plain" texture="items.plain" style={{ width: 56, height: 56 }} />
      <button key="shift" local={{ shifted: true }} style={control} />
      <button key="askSmall" local={{ asked: "small" }} style={control} />
      <button key="askNone" local={{ asked: "none" }} style={control} />
      <button key="askLarge" local={{ asked: "large" }} style={control} />
    </column>
  )
});

/** The screen's root. */
const detailScreen = projection({
  name: "detailScreen",
  layer: "ui",
  from: () => [{ id: "detailScreen" }],
  key: (item: { id: string }) => item.id,
  view: () => <Detailed key="detailed" />
});

const home = defineNode({ rest: true, outcomes: { done: type() } });
const main = defineFlow("main", {
  nodes: { home },
  start: "home",
  outcomes: {},
  edges: { home: { done: "home" } }
});
const feature = defineFeature("detail", {
  flows: [main],
  projections: [detailScreen],
  ui: [Detailed],
  strings: { en: english }
});

const running: Array<{ stop(): Promise<void> }> = [];

afterEach(async () => {
  for (const app of running.splice(0)) await app.stop();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/**
 * Starts the screen drawn on the fake page, the bow's two copies and the plain picture loaded.
 *
 * @returns The app, its two copies of the bow, and a step of frames.
 */
async function startDetail() {
  installFakeDom({ width: 1080, height: 1920 });

  const pixi = createFakePixi();
  const app = createApp({
    plugins: [...screen, feature],
    pluginConfigs: {
      flow: { mainFlow: main },
      i18n: { locale: "en", fallback: "en" },
      model: { initialPlayer: {}, initialSession: {}, seed: 1 },
      renderer: { mount: "#game", warm: 0, loadPixi: () => Promise.resolve(pixi.module) }
    }
  });

  await app.start();
  running.push(app);

  const create = app.renderer.sync.textures.create;
  const small = create({ width: 192, height: 192 } as never, {
    pair: { small: 42, large: "items.bow#large" }
  });
  const large = create({ width: 192, height: 192 } as never);
  const loaded = new Map<string, PixiTexture>([
    ["items.bow", small],
    ["items.bow#large", large],
    ["items.plain", create({ width: 192, height: 192 } as never)]
  ]);

  app.renderer.sync.textures.provide(key => loaded.get(key));
  app.flow.run().catch(() => undefined);

  /**
   * Steps frames of 16 ms, the runner given its turn before each.
   *
   * @param count - How many.
   */
  const frames = async (count: number): Promise<void> => {
    for (let frame = 0; frame < count; frame += 1) {
      for (let turn = 0; turn < 60; turn += 1) await Promise.resolve();
      app.time.step(16);
    }
  };

  await frames(2);
  app.world.projection.setLayers([{ name: "ui", sort: "order" }]);
  app.world.projection.mount(["detailScreen"], { kind: "plugin", name: "test" });
  await frames(3);

  /**
   * The entity of an element, failing the test when it is not on screen.
   *
   * @param key - The element's key.
   * @returns The entity.
   */
  const find = (key: string): Entity => {
    // eslint-disable-next-line unicorn/no-array-callback-reference -- `ui.find` takes a key, not a callback.
    const entity = app.ui.find(key);

    if (entity === undefined) throw new Error(`no element "${key}"`);

    return entity;
  };

  /**
   * Taps a button and steps the frames of its render.
   *
   * @param key - The button's key.
   */
  const tap = async (key: string): Promise<void> => {
    app.input.tap(find(key));
    await frames(3);
  };

  /**
   * The texture an element's sprite draws.
   *
   * @param key - The element's key.
   * @returns The texture.
   */
  const drawn = (key: string): unknown =>
    (app.renderer.sync.displayOf(find(key)) as FakeSprite | undefined)?.texture;

  return { app, small, large, find, tap, drawn };
}

describe("T20: the detail prop of an image", () => {
  // Bug caught: an image without the prop carries the field, so every game's describe and saved values change.
  it("writes no detail field on an image without the prop", async () => {
    const { app, find } = await startDetail();
    const plain = find("plain");

    expect(app.world.ecs.get(plain, Sprite)).not.toHaveProperty("detail");
    expect(app.world.projection.restOf(plain, Sprite)).not.toHaveProperty("detail");
  });

  // Bug caught: `detail` is not in `WRITTEN`, so a live element keeps the copy it was first drawn with, or the prop
  // is not written into the sprite at all.
  it("switches the copy on a live patch from large to small", async () => {
    const { app, find, tap, drawn, small, large } = await startDetail();

    expect(app.world.ecs.get(find("bow"), Sprite)?.detail).toBe("large");
    expect(drawn("bow")).toBe(large);

    await tap("askSmall");

    expect(app.world.ecs.get(find("bow"), Sprite)?.detail).toBe("small");
    expect(drawn("bow")).toBe(small);
  });

  // Bug caught: a removed prop is patched, a patch keeps the field it leaves out, and the image stays on the copy it
  // was forced to instead of returning to the automatic pick (56 units: the large copy).
  it("returns to the automatic pick when the prop is removed from a live element", async () => {
    const { app, find, tap, drawn, large } = await startDetail();

    await tap("askSmall");
    await tap("askNone");

    const bow = find("bow");

    expect(app.world.ecs.get(bow, Sprite)).not.toHaveProperty("detail");
    expect(app.world.ecs.get(bow, Sprite)).toMatchObject({
      texture: "items.bow",
      width: 56,
      height: 56
    });
    expect(drawn("bow")).toBe(large);

    // Asked again: the prop is written once more.
    await tap("askSmall");

    expect(app.world.ecs.get(bow, Sprite)?.detail).toBe("small");
  });
  // Bug caught: an element reused for a node without the prop keeps the `detail` of the node it showed before, as a
  // patch keeps a field it leaves out, and draws the small copy at 56 units.
  it("returns to the automatic pick when a node without the prop takes over an element that had detail small", async () => {
    const { app, find, tap, drawn, small, large } = await startDetail();
    const slot = find("slot0");

    expect(app.world.ecs.get(slot, Sprite)?.detail).toBe("small");
    expect(drawn("slot0")).toBe(small);

    await tap("shift");

    expect(find("slot0")).toBe(slot);
    expect(app.world.ecs.get(slot, Sprite)).not.toHaveProperty("detail");
    expect(drawn("slot0")).toBe(large);
  });

  // Bug caught: an image with a `change.Sprite` hook writes only the fields that are no number while the hook plays,
  // and a removed `detail` stays.
  it("returns to the automatic pick through a change.Sprite hook too", async () => {
    const { app, find, tap, drawn, small, large } = await startDetail();

    await tap("askSmall");
    expect(app.world.ecs.get(find("hookedBow"), Sprite)?.detail).toBe("small");
    expect(drawn("hookedBow")).toBe(small);

    await tap("askNone");

    expect(app.world.ecs.get(find("hookedBow"), Sprite)).not.toHaveProperty("detail");
    expect(drawn("hookedBow")).toBe(large);
  });
});
