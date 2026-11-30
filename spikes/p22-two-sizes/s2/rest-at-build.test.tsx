/**
 * S2 spike: at the moment the renderer builds a view (its first texture lookup, inside createView → writeVisual →
 * writeSprite → resolveTexture), what do ECS Transform and restOf(Transform) answer for the view and each ancestor?
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createApp,
  defineComponent,
  defineGame,
  defineScene,
  Parent,
  projection,
  Sprite,
  screen,
  Transform,
  type
} from "../../../src/index";
import type { Manifest } from "../../../src/plugins/assets/types";
import type { CompiledMessages } from "../../../src/plugins/i18n/types";
import { installFakeDom } from "../../../src/plugins/renderer/__tests__/fake-dom";
import { createFakePixi, FakeTexture } from "../../../src/plugins/renderer/__tests__/fake-pixi";
import type { ViewHandle } from "../../../src/plugins/world/projection/types";

const { defineNode, defineFlow, defineFeature } = defineGame<{
  player: { visits: number };
  session: { visits: number };
  assets: string;
  strings: { "s2.title": Record<string, never> };
}>();

const manifest: Manifest = {
  version: 2,
  bundles: { window: { feature: "s2", tier: "lazy", mb: 0, files: [] } }
};
const english: CompiledMessages = { "s2.title": () => [{ kind: "text", text: "s2" }] };

function popIn(view: ViewHandle<unknown>) {
  view.set(Transform, { scale: 0.92 });

  return view.toRest(Transform, { ms: 300, ease: "linear" });
}

const Window = defineComponent("Window", {
  local: { open: false },
  view: (_props: object, local) => (
    <column key="windowRoot" style={{ width: 1080, height: 1920 }}>
      <button key="open" local={{ open: true }} style={{ width: 100, height: 100 }} />
      {local.open ? (
        <stack key="panel" motion={{ enter: popIn }} style={{ width: 600, height: 400, fill: 0x22_22_22 }}>
          <stack key="inner" style={{ width: 200, height: 200 }}>
            <image key="img" texture="ui.img" style={{ width: 56, height: 56 }} />
          </stack>
        </stack>
      ) : undefined}
    </column>
  )
});

const windowRoot = projection({
  name: "s2.window",
  layer: "scene",
  from: () => ({ id: "window" }),
  view: () => <Window />
});

type Item = { id: string };

/** The enter motion of both piece projections: (a) start at 0.3, toRest; (b) view() rests at 0.3, tween to 1. */
function pieceEnter(view: ViewHandle<unknown>, item: unknown) {
  if ((item as Item).id.endsWith("a")) {
    view.set(Transform, { scale: 0.3 });

    return view.toRest(Transform, { ms: 300, ease: "linear" });
  }

  return view.tween(Transform, { scale: 1 }, { ms: 300, ease: "linear" });
}

/** A view of one piece; `b` rests at 0.3 (its end 1 lives only in the tween). */
function pieceView(item: Item) {
  return [
    Transform({ x: 100, y: 100, scale: item.id.endsWith("a") ? 1 : 0.3 }),
    Sprite({ texture: `p.${item.id}`, width: 128, height: 128 })
  ];
}

/** Pieces of the scene: built aside with the scene at the start. */
const pieces = projection({
  name: "s2.pieces",
  layer: "board",
  from: () => [{ id: "a" }, { id: "b" }] as Item[],
  key: (item: Item) => item.id,
  view: pieceView,
  motion: { enter: pieceEnter }
});

/** Pieces that appear at a commit of the live scene (player.visits > 0). */
const late = projection({
  name: "s2.late",
  layer: "board",
  from: (player: { visits: number }) => (player.visits > 0 ? [{ id: "la" }, { id: "lb" }] : []) as Item[],
  key: (item: Item) => item.id,
  view: pieceView,
  motion: { enter: pieceEnter }
});

const windowScene = defineScene("window", {
  bundle: "window",
  layers: { scene: {}, board: {} },
  projections: [windowRoot, pieces, late]
});
const rest = defineNode({ rest: true, scene: "window", outcomes: { again: type() } });
const bump = defineNode({
  scene: "window",
  outcomes: { done: type() },
  run: ({ player, out }) => {
    player.visits += 1;

    return out.done();
  }
});
const main = defineFlow("main", {
  nodes: { rest, bump },
  start: "rest",
  outcomes: {},
  edges: { rest: { again: "bump" }, bump: { done: "rest" } }
});
const feature = defineFeature("s2", {
  flows: [main],
  scenes: [windowScene],
  projections: [windowRoot, pieces, late],
  ui: [Window],
  strings: { en: english }
});

type Link = {
  entity: number;
  ecs: { scale: number; scaleX?: number | undefined; scaleY?: number | undefined } | undefined;
  rest: { scale: number; scaleX?: number | undefined; scaleY?: number | undefined } | undefined;
};
type Record = {
  key: string;
  frame: number;
  chain: Link[];
  sprite: { width: number; height: number } | undefined;
  restSprite: { width: number; height: number } | undefined;
};

const running: Array<{ stop(): Promise<void> }> = [];

afterEach(async () => {
  for (const app of running.splice(0)) await app.stop();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("S2 rest pose at build", () => {
  it("records ECS and rest Transform through the parent chain at the first texture lookup", async () => {
    installFakeDom({ width: 1080, height: 1920 });

    const pixi = createFakePixi();
    const app = createApp({
      plugins: [...screen, feature],
      pluginConfigs: {
        assets: { manifest },
        flow: { mainFlow: main },
        i18n: { locale: "en", fallback: "en" },
        model: { initialPlayer: { visits: 0 }, initialSession: { visits: 0 }, seed: 1 },
        renderer: { mount: "#game", loadPixi: () => Promise.resolve(pixi.module), warm: 0 }
      }
    });

    await app.start();
    running.push(app);

    let frame = 0;
    const samples: string[] = [];
    const records: Record[] = [];
    const seen = new Set<string>();
    const entityFor = (key: string): number | undefined => {
      if (key === "ui.img") return app.ui.find("img");
      // entityOf answers nothing for a view of a scene build aside; entitiesOf answers building views too.
      for (const name of ["s2.pieces", "s2.late"]) {
        for (const entity of app.world.projection.entitiesOf(name)) {
          if (app.world.ecs.get(entity, Sprite)?.texture === key) return entity;
        }
      }

      return undefined;
    };
    const pick = (value: object | undefined) =>
      value === undefined
        ? undefined
        : {
            scale: (value as { scale: number }).scale,
            scaleX: (value as { scaleX?: number }).scaleX,
            scaleY: (value as { scaleY?: number }).scaleY
          };
    const record = (key: string): void => {
      const entity = entityFor(key);

      console.log("S2 first lookup", key, "frame", frame, "entity", entity, "building", entity !== undefined && app.world.projection.isBuilding(entity));
      if (entity === undefined) return;

      const chain: Link[] = [];
      let current: number | undefined = entity;

      for (let depth = 0; depth < 20 && current !== undefined && current !== 0; depth += 1) {
        chain.push({
          entity: current,
          ecs: pick(app.world.ecs.get(current, Transform)),
          rest: pick(app.world.projection.restOf(current, Transform))
        });
        current = app.world.ecs.get(current, Parent)?.entity;
      }

      const sprite = app.world.ecs.get(entity, Sprite);
      const restSprite = app.world.projection.restOf(entity, Sprite);

      records.push({
        key,
        frame,
        chain,
        sprite: sprite && { width: sprite.width, height: sprite.height },
        restSprite: restSprite && { width: restSprite.width, height: restSprite.height }
      });
    };

    app.renderer.sync.textures.provide(key => {
      if (!seen.has(key)) {
        seen.add(key);
        record(key);
      }

      return new FakeTexture({ source: { width: 256, height: 256, destroyed: false } }) as never;
    });
    app.flow.run().catch(() => undefined);

    const frames = async (count: number): Promise<void> => {
      for (let index = 0; index < count; index += 1) {
        for (let turn = 0; turn < 80; turn += 1) await Promise.resolve();
        frame += 1;
        app.time.step(16);
        for (const key of ["p.a", "p.b", "p.la", "p.lb", "ui.img"]) {
          const entity = entityFor(key);
          const parent = entity === undefined ? undefined : app.world.ecs.get(entity, Parent)?.entity;
          const panel = key === "ui.img" ? app.ui.find("panel") : parent;

          if (entity !== undefined && frame <= 40) {
            samples.push(
              `${frame} ${key} ecs=${app.world.ecs.get(entity, Transform)?.scale} rest=${app.world.projection.restOf(entity, Transform)?.scale}` +
                (panel === undefined ? "" : ` panel ecs=${app.world.ecs.get(panel, Transform)?.scale}`)
            );
          }
        }
      }
    };

    await frames(8);
    app.input.tap(app.ui.find("open") ?? 0);
    await frames(4);
    expect(app.flow.gate.answer({ intent: "again" })).toBe(true);
    await frames(4);

    // After the motions end: what the rest and ECS answer then.
    await frames(30);
    const after = ["ui.img", "p.a", "p.b", "p.la", "p.lb"].map(key => {
      const entity = entityFor(key) ?? 0;
      const chain: Link[] = [];
      let current: number | undefined = entity;

      while (current !== undefined && current !== 0) {
        chain.push({
          entity: current,
          ecs: pick(app.world.ecs.get(current, Transform)),
          rest: pick(app.world.projection.restOf(current, Transform))
        });
        current = app.world.ecs.get(current, Parent)?.entity;
      }

      return { key, chain };
    });

    console.log("S2 AT BUILD", JSON.stringify(records, null, 1));
    console.log("S2 SAMPLES\n" + samples.join("\n"));
    console.log("S2 AFTER", JSON.stringify(after, null, 1));
    expect(records.length).toBeGreaterThan(0);
  });
});
