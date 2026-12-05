import { describe, expect, it, vi } from "vitest";
import { infoFeature } from "../../../../../tests/fixtures/mini-game/features/info";
import { mainFlow } from "../../../../../tests/fixtures/mini-game/flows/main";
import { startingPlayer, startingSession } from "../../../../../tests/fixtures/mini-game/state";
import { defineGameApp } from "../../../../app/define";
import type { Model } from "../../../../index";
import {
  createPlugin,
  defineEffect,
  defineGame,
  flowPlugin,
  savePlugin,
  type
} from "../../../../index";
import { createHeadless } from "../../../flow/headless";
import { memory } from "../../../model/store/providers/memory";

// ---------------------------------------------------------------------------
// Integration: save.reset over the real model and flow plugins, headless
// ---------------------------------------------------------------------------

/**
 * Makes a plugin that keeps every `save:replaced` payload.
 *
 * @returns The plugin and what it kept.
 */
function watcher() {
  const replaced: unknown[] = [];
  const plugin = createPlugin("watch", {
    depends: [savePlugin],
    hooks: () => ({
      "save:replaced": (payload: { cause: "reset" }) => {
        replaced.push(payload);
      }
    })
  });

  return { plugin, replaced };
}

/**
 * The mini game with a watcher of `save:replaced` in its headless app.
 *
 * @returns The game and what the watcher kept.
 */
function miniGame() {
  const watch = watcher();
  const game = defineGameApp({
    flow: mainFlow,
    safeNode: "home",
    player: startingPlayer,
    session: startingSession,
    features: [infoFeature],
    headless: { features: [infoFeature], plugins: [watch.plugin] }
  });

  return { game, replaced: watch.replaced };
}

/**
 * A returning player of the mini game: four OKs, and a stream drawn from seed 9.
 *
 * @returns The stored document.
 */
const returning = (): Model.SaveDoc => ({
  player: { count: 4 },
  rng: { seed: 9, streams: { dice: 5 } }
});

describe("save.reset on the mini game", () => {
  it("replaces a played save with a new player at the start, hands it over and announces it once", async () => {
    const { game, replaced } = miniGame();
    const { app, provider } = game.headless({
      provider: memory({ state: returning(), version: 1 })
    });
    const headless = await createHeadless(app);

    await headless.walk([
      { at: "home", intent: "info" },
      { at: "info/show", intent: "ok" }
    ]);
    expect(app.model.store.snapshot().player).toEqual({ count: 5 });
    expect(app.model.store.snapshot().session).toEqual({ opened: 1 });

    const calls = provider.calls.length;

    expect(await app.save.reset()).toBe("handed");

    const newDocument = { player: { count: 0 }, rng: { seed: 42, streams: {} } };

    expect(app.model.store.snapshot()).toEqual({ ...newDocument, session: { opened: 0 } });
    expect(app.flow.state()).toMatchObject({ path: "home", pending: { gate: ["info"] } });
    expect(provider.calls.slice(calls)).toEqual([
      {
        method: "commit",
        patches: [{ op: "replace", path: [], value: newDocument }],
        version: 1
      },
      { method: "flush" }
    ]);
    expect(replaced).toEqual([{ cause: "reset" }]);

    await headless.stop();
  });

  it("builds the player with the argument over the definition's player", async () => {
    const { game } = miniGame();
    const { app } = game.headless();
    const headless = await createHeadless(app);

    await app.save.reset({ player: id => ({ count: 7, id }) });

    // The first launch made the count-0 player: the reset is the second new player of this app.
    expect(app.model.store.snapshot().player).toEqual({
      count: 7,
      id: "00000000-0000-4000-8000-0000002a0001"
    });

    await headless.stop();
  });

  it("rejects when the game stopped before it entered the start, and announces nothing", async () => {
    const { game, replaced } = miniGame();
    const { app } = game.headless();

    await createHeadless(app);

    const resetting = app.save.reset();

    await app.stop();

    await expect(resetting).rejects.toThrow(
      "[game] save.reset() did not finish: the game stopped.\n  The save was not replaced."
    );
    expect(replaced).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// A reset from the effect handler of a transit node that waits
// ---------------------------------------------------------------------------

type Player = { count: number; id: string };
type Session = { wipes: number };

const { defineNode, defineFlow } = defineGame<{
  player: Player;
  session: Session;
  assets: string;
  strings: Record<string, unknown>;
}>();

/** The «Reset progress» popup: its handler starts the game over. Runs in a fast walk too. */
const wipeAsked = defineEffect<void, string>("test.wipe", { fast: "run" });

/** What the transit node `wipe` got to after its effect. */
const reached: string[] = [];

const home = defineNode({
  outcomes: { tap: type(), wipe: type() },
  rest: true,
  checkpoint: true
});

const tapped = defineNode({
  outcomes: { done: type() },
  run: ({ player, out }) => {
    player.count += 1;
    return out.done();
  }
});

/** Writes before the effect, waits for it, and writes after it. */
const wipe = defineNode({
  outcomes: { done: type() },
  run: async ({ player, session, fx, out }) => {
    session.wipes += 1;
    await fx(wipeAsked());
    reached.push("after the effect");
    player.count = 99;
    return out.done();
  }
});

const wipeFlow = defineFlow("main", {
  nodes: { home, tapped, wipe },
  start: "home",
  edges: {
    home: { tap: "tapped", wipe: "wipe" },
    tapped: { done: "home" },
    wipe: { done: "home" }
  }
});

/** The reset the handler started, for the test to await. */
const handler: { reset: Promise<string> | undefined } = { reset: undefined };

/** A game plugin that owns the popup's effect: its handler resets and answers when it is done. */
const wiperPlugin = createPlugin("wiper", {
  depends: [flowPlugin, savePlugin],
  onStart: ctx => {
    wipeAsked.handle(ctx.require(flowPlugin).fx, () => {
      handler.reset = ctx.require(savePlugin).reset();

      return handler.reset;
    });
  }
});

describe("save.reset from an effect handler", () => {
  it("aborts the waiting node: nothing it wrote commits, the game rests at the start on the new player", async () => {
    const game = defineGameApp({
      flow: wipeFlow,
      player: (id: string) => ({ count: 0, id }),
      session: { wipes: 0 },
      headless: { features: [], plugins: [wiperPlugin] }
    });
    const { app, provider } = game.headless();
    const headless = await createHeadless(app);

    await headless.walk([{ at: "home", intent: "tap" }]);
    expect(app.model.store.snapshot().player).toMatchObject({ count: 1 });

    expect(headless.answer({ intent: "wipe" })).toBe(true);
    await vi.waitFor(() => expect(handler.reset).toBeDefined());
    expect(await handler.reset).toBe("handed");
    // Give the aborted body every turn it needs to reach its write after the effect.
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();

    expect(reached).toEqual(["after the effect"]);
    expect(app.model.store.snapshot()).toEqual({
      player: { count: 0, id: "00000000-0000-4000-8000-0000002a0001" },
      session: { wipes: 0 },
      rng: { seed: 42, streams: {} }
    });
    expect(app.flow.state().path).toBe("home");
    expect(JSON.stringify(provider.calls)).not.toContain("99");

    await headless.stop();
  });
});
