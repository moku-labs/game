import type { AnyPluginInstance } from "@moku-labs/core";
import { describe, expect, it } from "vitest";
import { createApp, createPlugin, defineGame, flowPlugin, type } from "../../../../index";
import { fakeClock } from "../../../clock/fake";
import { memory } from "../../../model/store/providers/memory";

// ---------------------------------------------------------------------------
// Integration (F264): a node's `now` is the moment its `onEnter` stages ended, the moment its scene
// stands, not the moment the loop reached it. A test plugin's `scene` stage takes 1 500 ms of game
// time, as a cold scene's load and build would; the node body and the edge read the same moment.
// ---------------------------------------------------------------------------

/** Yields the microtask queue to the loop, the way a test waits without a timer. */
const tick = async (times = 40): Promise<void> => {
  for (let index = 0; index < times; index += 1) await Promise.resolve();
};

type Edge = { node: string; now: number };

/**
 * A plugin whose `scene` stage moves the clock on by `ms` for the node `path`, as a slow scene does,
 * and that writes down the moment of every edge.
 *
 * @param clock - The fake clock of the app.
 * @param path - The node whose stage is slow.
 * @param ms - The game time the stage takes.
 * @param edges - Where the edges go.
 * @returns The plugin.
 */
function slowStage(
  clock: ReturnType<typeof fakeClock>,
  path: string,
  ms: number,
  edges: Edge[]
): AnyPluginInstance {
  return createPlugin("slowStage", {
    depends: [flowPlugin],
    hooks: () => ({
      "flow:edge": payload => {
        edges.push({ node: payload.node, now: payload.now });
      }
    }),
    onInit: ctx => {
      ctx.require(flowPlugin).onEnter("scene", async node => {
        if (node.path !== path) return;

        await Promise.resolve();
        clock.advance(ms);
      });
    }
  });
}

const game = defineGame<{
  player: { coins: number };
  session: { startedAt: number };
  assets: string;
  strings: Record<string, unknown>;
}>();

const home = game.defineNode({ rest: true, checkpoint: true, outcomes: { play: type() } });

const arm = game.defineNode({
  outcomes: { armed: type() },
  run: ({ session, now, out }) => {
    session.startedAt = now;

    return out.armed();
  }
});

const board = game.defineNode({ rest: true, checkpoint: true, outcomes: { leave: type() } });

const splashFlow = game.defineFlow("splash", {
  nodes: { home, arm, board },
  start: "home",
  edges: { home: { play: "arm" }, arm: { armed: "board" }, board: { leave: "home" } }
});

describe("the moment a node runs at", () => {
  it("is read after the node's stages, and the edge carries the same moment", async () => {
    const clock = fakeClock(10_000);
    const edges: Edge[] = [];
    const app = createApp({
      plugins: [slowStage(clock, "arm", 1500, edges)],
      pluginConfigs: {
        model: {
          playerProvider: memory(),
          seed: 7,
          initialPlayer: { coins: 0 },
          initialSession: { startedAt: 0 }
        },
        clock: { source: clock },
        flow: { mainFlow: splashFlow }
      }
    });

    await app.start();
    app.flow.run().catch(() => undefined);
    await tick();
    app.flow.gate.answer({ intent: "play" });
    await tick();

    expect(app.flow.state().path).toBe("board");
    expect(app.model.store.snapshot().session).toEqual({ startedAt: 11_500 });
    expect(edges.find(edge => edge.node.endsWith("arm"))?.now).toBe(11_500);

    await app.stop();
  });
});
