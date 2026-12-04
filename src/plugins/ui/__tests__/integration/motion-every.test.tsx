import { describe, expect, it } from "vitest";
import { createApp, defineGame, exit, projection, type } from "../../../../index";
import { animPlugin } from "../../../anim";
import { defineMotion } from "../../../anim/motion";
import { assetsPlugin } from "../../../assets";
import { i18nPlugin } from "../../../i18n";
import type { CompiledMessages } from "../../../i18n/types";
import { inputPlugin } from "../../../input";
import { rendererPlugin } from "../../../renderer";
import { scenesPlugin } from "../../../scenes";
import { textPlugin } from "../../../text";
import { worldPlugin } from "../../../world";
import { uiPlugin } from "../../index";
import { defineComponent } from "../../jsx/component";

// ---------------------------------------------------------------------------
// A ui element whose `motion` loop has `every` (F294): it breathes 200 ms of every 1000 ms on the shared grid of game
// time, and rests between two runs. The real time, lifecycle, model, clock, flow, world, renderer, anim and ui plugins.
// ---------------------------------------------------------------------------

const { defineNode, defineFlow, defineFeature } = defineGame<{
  player: { n: number };
  session: Record<string, never>;
  assets: string;
  strings: { "label.title": Record<string, never> };
}>();

const english: CompiledMessages = {
  "label.title": () => [{ kind: "text", text: "label" }]
};

/** The breath: from rest to 0.2 rad and back. */
const SWAY = [
  { at: 0, Transform: { rotation: 0 } },
  { at: 0.5, ease: "linear" as const, Transform: { rotation: 0.2 } },
  { at: 1, ease: "linear" as const, Transform: { rotation: 0 } }
];

/** A badge that breathes 200 ms of every 1000 ms. */
const Badge = defineComponent("Badge", {
  view: () => (
    <column key="badgeRoot" style={{ width: 1080, height: 1080 }}>
      <row
        key="breathingBadge"
        style={{ width: 200, height: 100 }}
        motion={defineMotion({
          id: "hud.badge",
          keyframes: { sway: SWAY },
          transition: { ms: 200 },
          loop: { track: "sway", ms: 200, every: 1000 },
          on: {}
        })}
      />
    </column>
  )
});

const badgeScreen = projection({
  name: "label.screen",
  layer: "ui",
  from: () => ({ id: "label" }),
  view: () => <Badge key="badge" />
});

const home = defineNode({ rest: true, outcomes: { quit: type() } });
const main = defineFlow("main", {
  nodes: { home },
  start: "home",
  outcomes: { over: type() },
  edges: { home: { quit: exit("over") } }
});
const labelFeature = defineFeature("label", {
  flows: [main],
  projections: [badgeScreen],
  ui: [Badge],
  strings: { en: english }
});

/**
 * Starts the app headless and mounts the badge at game time 192.
 *
 * @returns The started app.
 */
async function startBadge() {
  const app = createApp({
    plugins: [
      worldPlugin,
      rendererPlugin,
      inputPlugin,
      assetsPlugin,
      scenesPlugin,
      animPlugin,
      i18nPlugin,
      textPlugin,
      uiPlugin,
      labelFeature
    ],
    pluginConfigs: {
      flow: { mainFlow: main },
      i18n: { locale: "en", fallback: "en" },
      log: { mode: "test" },
      model: { initialPlayer: { n: 0 }, initialSession: {}, seed: 1 }
    }
  });

  await app.start();
  app.flow.run().catch(() => undefined);

  for (let index = 0; index < 60; index += 1) await Promise.resolve();

  app.world.projection.setLayers([{ name: "ui", sort: "order" }]);
  app.time.step(16);
  app.world.projection.mount(["label.screen"], { kind: "plugin", name: "test" });

  for (let frame = 0; frame < 11; frame += 1) app.time.step(16);

  return app;
}

describe("ui — a motion loop with every on an element", () => {
  // Bug: ui drops every when it starts the loop of an element: the badge breathes back to back, with no rest between.
  it("breathes on the grid: one track during a run, none between, a new run at the next grid point", async () => {
    const app = await startBadge();

    // Mounted at 192: the loop is filed and rests until 1000.
    expect(app.time.snapshot().elapsed).toBe(192);
    expect(app.anim.active()).toBe(0);

    app.time.step(808);

    expect(app.time.snapshot().elapsed).toBe(1000);
    expect(app.anim.active()).toBe(1);

    app.time.step(300);

    expect(app.anim.active()).toBe(0);

    app.time.step(700);

    expect(app.time.snapshot().elapsed).toBe(2000);
    expect(app.anim.active()).toBe(1);

    await app.stop();
  });
});
