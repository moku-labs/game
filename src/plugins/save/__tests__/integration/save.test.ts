import { beforeEach, describe, expect, it, vi } from "vitest";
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
  const replaced: { cause: "reset" }[] = [];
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

  it("rejects a second reset while the first runs, without building its player", async () => {
    const { game, replaced } = miniGame();
    const { app } = game.headless();
    const headless = await createHeadless(app);
    const second = vi.fn((id: string) => ({ count: 2, id }));

    const first = app.save.reset({ player: id => ({ count: 1, id }) });

    await expect(app.save.reset({ player: second })).rejects.toThrow(
      "[game] save.reset() is already running.\n  Await the first reset."
    );
    expect(await first).toBe("handed");
    expect(second).not.toHaveBeenCalled();
    expect(app.model.store.snapshot().player).toEqual({
      count: 1,
      id: "00000000-0000-4000-8000-0000002a0001"
    });
    expect(replaced).toEqual([{ cause: "reset" }]);

    // The first reset finished: the next one runs.
    expect(await app.save.reset()).toBe("handed");

    await headless.stop();
  });
});

// ---------------------------------------------------------------------------
// A reset whose new document never reaches the provider
// ---------------------------------------------------------------------------

/**
 * A memory provider that throws on a whole-document commit once armed: the disk is full.
 *
 * @returns The provider and the switch that arms it.
 */
function fullDisk() {
  const provider = memory();
  const disk = { full: false };

  return {
    disk,
    provider: {
      ...provider,
      commit: (patches: Model.Patch[], version: number): void => {
        if (disk.full && patches[0]?.path.length === 0) throw new Error("disk full");

        provider.commit(patches, version);
      }
    }
  };
}

describe("save.reset when the loop never enters the start", () => {
  it("rejects when the provider throws on the new document, and announces nothing", async () => {
    const { game, replaced } = miniGame();
    const { disk, provider } = fullDisk();
    const { app } = game.headless({ provider });
    const headless = await createHeadless(app);

    disk.full = true;

    await expect(app.save.reset()).rejects.toThrow(
      "[game] save.reset() did not finish: the game stopped.\n  The save was not replaced."
    );
    expect(replaced).toEqual([]);
    await expect(headless.stop()).rejects.toThrow("disk full");
  });

  it("rejects after a fatal loop error while the app still runs, and announces nothing", async () => {
    const { game, replaced } = miniGame();
    const { disk, provider } = fullDisk();
    const { app } = game.headless({ provider });
    const headless = await createHeadless(app);

    // The first reset ends the loop with a fatal error; the app is not stopped.
    disk.full = true;
    await expect(app.save.reset()).rejects.toThrow("did not finish");
    disk.full = false;
    expect(app.flow.state().running).toBe(true);

    await expect(app.save.reset()).rejects.toThrow(
      "[game] save.reset() did not finish: the game stopped.\n  The save was not replaced."
    );
    expect(replaced).toEqual([]);
    await expect(headless.stop()).rejects.toThrow("disk full");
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

beforeEach(() => {
  reached.length = 0;
  handler.reset = undefined;
});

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

// ---------------------------------------------------------------------------
// A reset while a purchase waits for the disk: the edge before it still arrives at a rest node
// ---------------------------------------------------------------------------

/** The shop: `buy` is a barrier node, so its edge back to `home` waits for a durable write. */
const shop = defineNode({ outcomes: { buy: type() }, rest: true, checkpoint: true });

const buy = defineNode({
  outcomes: { done: type() },
  barrier: true,
  run: ({ player, out }) => {
    player.count += 1;
    return out.done();
  }
});

const shopFlow = defineFlow("main", {
  nodes: { home: shop, buy },
  start: "home",
  edges: { home: { buy: "buy" }, buy: { done: "home" } }
});

/**
 * A memory provider whose durable write waits for the test, and which throws on a whole-document
 * commit once the disk is full.
 *
 * @returns The provider and its switches.
 */
function slowDisk() {
  const provider = memory();
  const disk: { full: boolean; write: PromiseWithResolvers<void> | undefined } = {
    full: false,
    write: undefined
  };

  return {
    disk,
    provider: {
      ...provider,
      commit: (patches: Model.Patch[], version: number): void => {
        if (disk.full && patches[0]?.path.length === 0) throw new Error("disk full");

        provider.commit(patches, version);
      },
      commitDurable: async (patches: Model.Patch[], txId: string, version: number) => {
        await provider.commitDurable(patches, txId, version);
        await disk.write?.promise;
      }
    }
  };
}

/** The error of a reset whose loop ended before it entered the start. */
const notFinished = new Error(
  "[game] save.reset() did not finish: the game stopped.\n  The save was not replaced."
);

/** The player the purchase saved before the reset: the old save. */
const bought = { count: 1, id: "00000000-0000-4000-8000-0000002a0000" };

/**
 * Starts the shop headless and buys once, leaving the durable write of the purchase held.
 *
 * @returns The app, its headless driver, the provider, its switches and what the watcher kept.
 */
async function buyingShop() {
  const watch = watcher();
  const { disk, provider } = slowDisk();
  const game = defineGameApp({
    flow: shopFlow,
    player: (id: string) => ({ count: 0, id }),
    session: { wipes: 0 },
    headless: { features: [], plugins: [watch.plugin] }
  });
  const { app } = game.headless({ provider });
  const headless = await createHeadless(app);

  disk.write = Promise.withResolvers<void>();
  expect(headless.answer({ intent: "buy" })).toBe(true);
  await vi.waitFor(() => expect(provider.calls.at(-1)?.method).toBe("commitDurable"));

  return { app, headless, provider, disk, replaced: watch.replaced };
}

describe("save.reset while the edge before it waits for a durable write", () => {
  it("rejects when the app stops before the loop entered the start, and keeps the old save", async () => {
    const { app, provider, disk, replaced } = await buyingShop();

    const answer = app.save.reset().catch((error: unknown) => error);
    const stopping = app.stop();

    // Let the stop reach the flow before the purchase's edge arrives at `home`.
    await new Promise(resolve => setTimeout(resolve, 0));
    disk.write?.resolve();
    await stopping;

    expect(await answer).toEqual(notFinished);
    expect(replaced).toEqual([]);
    await expect(provider.load()).resolves.toMatchObject({ state: { player: bought } });
  });

  it("rejects when the provider throws on the new document, and keeps the old save", async () => {
    const { app, headless, provider, disk, replaced } = await buyingShop();

    const answer = app.save.reset().catch((error: unknown) => error);

    disk.full = true;
    disk.write?.resolve();

    expect(await answer).toEqual(notFinished);
    expect(replaced).toEqual([]);
    await expect(provider.load()).resolves.toMatchObject({ state: { player: bought } });
    await expect(headless.stop()).rejects.toThrow("disk full");
  });
});
