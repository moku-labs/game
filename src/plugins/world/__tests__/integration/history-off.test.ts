import { afterEach, describe, expect, it, vi } from "vitest";
import { commands, run } from "../../../../control";
import {
  createApp,
  defineGame,
  defineScene,
  exit,
  projection,
  screen,
  type
} from "../../../../index";

// ---------------------------------------------------------------------------
// Integration: `world.history: false` (F-HIST). A game's tests turn the dev
// flag on for the doors and never read `game.diff`: with history off a dev
// app records no frame, the restore door still works, and `game.diff` names
// the config. The default app records. The real screen plugins, in plain Bun.
// ---------------------------------------------------------------------------

type Button = { id: string };
type Player = { buttons: Button[] };
type Session = { visits: number };

const { defineNode, defineFlow, defineFeature } = defineGame<{
  player: Player;
  session: Session;
  assets: string;
  strings: Record<string, unknown>;
}>();

const menuButtons = projection({
  name: "menu.buttons",
  layer: "ui",
  from: (player: Player) => player.buttons,
  key: (button: Button) => button.id,
  view: () => []
});

const homeScene = defineScene("home", {
  bundle: "home",
  layers: { background: {} },
  projections: [menuButtons]
});

const home = defineNode({
  rest: true,
  checkpoint: true,
  scene: "home",
  outcomes: { open: type() }
});

const open = defineNode({ rest: true, outcomes: { close: type() } });

const settings = defineFlow("settings", {
  nodes: { open },
  start: "open",
  outcomes: { closed: type() },
  edges: { open: { close: exit("closed") } }
});

const main = defineFlow("main", {
  nodes: { home, settings },
  start: "home",
  edges: { home: { open: "settings" }, settings: { closed: "home" } }
});

const homeFeature = defineFeature("home", {
  flows: [main],
  scenes: [homeScene],
  projections: [menuButtons]
});

/**
 * Creates and starts an app of the test with the world's `history` as given.
 *
 * @param history - The world config `history`, left at its default when `undefined`.
 * @returns The started app; its graph runs.
 */
async function startApp(history: boolean | undefined) {
  const app = createApp({
    plugins: [...screen, homeFeature],
    pluginConfigs: {
      flow: { mainFlow: main },
      model: {
        initialPlayer: { buttons: [{ id: "play" }] },
        initialSession: { visits: 0 },
        seed: 1
      },
      ...(history === undefined ? {} : { world: { history } })
    }
  });

  await app.start();
  app.flow.run().catch(() => undefined);
  await app.flow.walk([]);

  return app;
}

/** A started app of the test. */
type App = Awaited<ReturnType<typeof startApp>>;

/**
 * Steps frames and answers the number of the last one.
 *
 * @param app - The app.
 * @param count - How many frames.
 * @returns The frame number the last step ran.
 */
function step(app: App, count: number): number {
  let last = -1;
  const off = app.time.onFrame("sync", frame => {
    last = frame.frame;
  });

  for (let index = 0; index < count; index += 1) app.time.step(16);
  off();

  return last;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("world.history", () => {
  it("records by default in a dev build: game.diff answers", async () => {
    vi.stubGlobal("__MOKU_GAME_DEV__", true);
    const app = await startApp(undefined);
    const last = step(app, 3);

    expect(() => app.world.ecs.diff(last - 1, last)).not.toThrow();

    await app.stop();
  });

  it("false records no frame, keeps the restore door, and game.diff names the config", async () => {
    vi.stubGlobal("__MOKU_GAME_DEV__", true);
    const first = await startApp(false);

    await first.flow.walk([{ at: "home", intent: "open" }]);
    const taken = await run(first, commands.bookmark);
    const bookmark = structuredClone(taken.value);

    await first.stop();

    const app = await startApp(false);

    await run(app, commands.restore, { bookmark });
    const last = step(app, 5);

    const state = await app.flow.walk([]);

    expect(state.path).toBe("settings/open");
    expect(app.world.projection.entityOf("menu.buttons", "play")).toBeDefined();
    expect(() => app.world.ecs.diff(last - 1, last)).toThrow(
      "[game] game.diff needs history.\n  world.history is false in this app: set it to true, or leave it out."
    );

    await app.stop();
  });
});
