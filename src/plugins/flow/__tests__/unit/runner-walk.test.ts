import type { Log } from "@moku-labs/common/browser";
import { describe, expect, it, vi } from "vitest";
import type { Require } from "../../../../config";
import type { Json, Snapshot, Transaction } from "../../../model/types";
import { createFeaturesApi } from "../../features/api";
import { createFxApi } from "../../fx/api";
import { createGateApi } from "../../gate/api";
import { createInboxApi } from "../../inbox/api";
import { loopSeam, restorePosition, runLoop, stopRunner } from "../../runner/loop";
import { notifyGateOpen, notifyRest } from "../../runner/seam";
import type {
  AnyFlow,
  AnyNode,
  AnyNodeContext,
  AnyRecoverContext,
  AnyTypeTag,
  Bookmark,
  FlowEntry,
  Modules,
  OutcomeTags,
  Result,
  Target
} from "../../runner/types";
import { reachGateOrRest, walkRoute } from "../../runner/walk";
import { createFlowState } from "../../state";
import type { Config, Deps, FlowCtx } from "../../types";

// ---------------------------------------------------------------------------
// Unit test: walkRoute over the real gate, fx and inbox with a fake model store
// ---------------------------------------------------------------------------

// eslint-disable-next-line unicorn/no-null -- `null` is the JSON value for "no payload".
const noPayload: Json = null;

const unregister = (): void => undefined;

const tag: AnyTypeTag = { kind: "type" };

const tags = (names: readonly string[]): OutcomeTags =>
  Object.fromEntries(names.map(name => [name, tag]));

type NodeOptions = {
  outcomes?: readonly string[];
  rest?: boolean;
  checkpoint?: boolean;
  run?: (context: AnyNodeContext) => Result | Promise<Result>;
  recover?: (context: AnyRecoverContext) => void | Promise<void>;
};

const node = (options: NodeOptions = {}): AnyNode => ({
  kind: "node",
  input: tag,
  outcomes: tags(options.outcomes ?? ["done"]),
  rest: options.rest ?? false,
  over: false,
  checkpoint: options.checkpoint ?? false,
  barrier: false,
  inbox: [],
  ...(options.run ? { run: options.run } : {}),
  ...(options.recover ? { recover: options.recover } : {})
});

const flow = (
  id: string,
  nodes: Record<string, FlowEntry>,
  start: string,
  edges: Record<string, Record<string, Target>>,
  outcomes: readonly string[] = []
): AnyFlow => ({ kind: "flow", id, input: tag, outcomes: tags(outcomes), nodes, start, edges });

/** A rest node that waits for one intent and has no body. */
const waiting = (...intents: readonly string[]): AnyNode => node({ rest: true, outcomes: intents });

const createMockLog = (): Log.LogApi => ({
  addSink: vi.fn(),
  clearSinks: vi.fn(),
  debug: vi.fn(),
  error: vi.fn(),
  expect: vi.fn(),
  info: vi.fn(),
  reset: vi.fn(),
  trace: vi.fn(() => []),
  warn: vi.fn()
});

const createStoreFake = (calls: string[]) => {
  const trees = { player: { coins: 0 }, session: { visits: 0 } };
  const restored: Bookmark[] = [];
  const transaction: Transaction = {
    player: trees.player,
    session: trees.session,
    rng: { stream: vi.fn() },
    commit: () => ({ patches: { doc: [], session: [] }, roots: [] }),
    discard: vi.fn()
  };
  const snapshot: Snapshot = {
    player: trees.player,
    session: trees.session,
    rng: { seed: 1, streams: {} }
  };

  return {
    restored,
    store: {
      load: async (): Promise<void> => {
        calls.push("load");
      },
      snapshot: (): Snapshot => snapshot,
      begin: (): Transaction => transaction,
      markRest: vi.fn(),
      markBarrier: async (): Promise<void> => undefined,
      rollback: vi.fn(),
      restore: (input: { player: Json; session: Json }): void => {
        calls.push("restore");
        restored.push(input as Bookmark);
      },
      fresh: vi.fn(),
      schemaVersion: () => 1,
      flush: async (): Promise<void> => undefined
    }
  };
};

const setup = (main: AnyFlow) => {
  const calls: string[] = [];
  const model = createStoreFake(calls);
  const config: Config = {
    mainFlow: main,
    safeNode: undefined,
    retries: 1,
    settleTimeoutMs: 2000,
    journalLimit: 500,
    holdMs: 0
  };
  const deps: Deps = {
    time: {
      onFrame: () => unregister,
      snapshot: () => ({ delta: 16, elapsed: 0, scale: 1, frame: 1, idle: false }),
      setScale: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
      wake: vi.fn(),
      wakes: () => 0,
      frameListeners: () => 0,
      measure: vi.fn(),
      agentClock: () => undefined,
      chargeAgent: vi.fn(),
      rate: vi.fn(),
      setRate: vi.fn(),
      frameDrawn: vi.fn(),
      frameProbed: vi.fn(),
      allowScale: vi.fn(),
      sceneChanged: vi.fn(),
      isPaused: vi.fn(),
      isRunning: () => false,
      step: vi.fn()
    },
    model: { store: model.store, rng: { peek: vi.fn() } },
    clock: {
      now: () => 1000,
      scheduleAt: vi.fn(),
      onElapsed: () => unregister,
      poke: vi.fn(),
      advance: vi.fn(),
      dueAt: vi.fn(),
      pending: vi.fn(() => 0),
      listeners: vi.fn(() => 0)
    }
  };
  const ctx: FlowCtx = {
    global: {},
    config,
    state: createFlowState({ config }),
    emit: vi.fn(),
    log: createMockLog(),
    require: (plugin => {
      throw new Error(`The test resolves no plugin, but ${plugin.name} was required.`);
    }) as Require,
    deps
  };
  const gate = createGateApi(ctx);
  const modules: Modules = {
    features: createFeaturesApi(ctx),
    fx: createFxApi(ctx, { gate }),
    gate,
    inbox: createInboxApi(ctx)
  };

  return {
    calls,
    ctx,
    model,
    modules,
    start: (): Promise<void> => {
      const running = runLoop(ctx, modules);

      ctx.state.runner.running = running;
      running.catch(() => undefined);

      return running;
    }
  };
};

describe("walkRoute", () => {
  it("rejects before run() was called", async () => {
    const harness = setup(
      flow("main", { home: waiting("play") }, "home", { home: { play: "home" } })
    );

    await expect(walkRoute(harness.ctx, harness.modules, [])).rejects.toThrow(
      "[game] flow.walk() needs a running graph."
    );
  });

  it("answers every step through the gate and resolves with the state", async () => {
    const main = flow("main", { home: waiting("play"), shop: waiting("buy") }, "home", {
      home: { play: "shop" },
      shop: { buy: "home" }
    });
    const harness = setup(main);

    harness.start();

    const state = await walkRoute(harness.ctx, harness.modules, [
      { at: "home", intent: "play" },
      { at: "shop", intent: "buy" }
    ]);

    expect(state.path).toBe("home");
    expect(state.running).toBe(true);
    expect(harness.ctx.state.runner.journal.map(entry => entry.outcome)).toEqual(["play", "buy"]);

    await stopRunner(harness.ctx);
  });

  it("runs the walk in fast mode and restores the previous mode afterwards", async () => {
    const seen: string[] = [];
    const main = flow(
      "main",
      {
        home: waiting("play"),
        work: node({
          outcomes: ["done"],
          run: () => {
            seen.push(harness.ctx.state.fx.mode);
            return { outcome: "done", payload: noPayload };
          }
        }),
        end: waiting("again")
      },
      "home",
      { home: { play: "work" }, work: { done: "end" }, end: { again: "home" } }
    );
    const harness = setup(main);

    harness.start();
    expect(harness.ctx.state.fx.mode).toBe("live");

    await walkRoute(harness.ctx, harness.modules, [{ at: "home", intent: "play" }]);

    expect(seen).toEqual(["fast"]);
    expect(harness.ctx.state.fx.mode).toBe("live");

    await stopRunner(harness.ctx);
  });

  it("substitutes the result of a sub-flow node instead of entering it", async () => {
    const entered: string[] = [];
    const level = flow(
      "level",
      {
        play: node({
          outcomes: ["won"],
          run: () => {
            entered.push("play");
            return { outcome: "won", payload: { stars: 1 } };
          }
        })
      },
      "play",
      { play: { won: { kind: "exit", outcome: "win" } } },
      ["win"]
    );
    const main = flow("main", { home: waiting("play"), level, end: waiting("again") }, "home", {
      home: { play: "level" },
      level: { win: "end" },
      end: { again: "home" }
    });
    const harness = setup(main);

    harness.start();

    const state = await walkRoute(harness.ctx, harness.modules, [
      { at: "home", intent: "play" },
      { at: "level", result: { outcome: "win", payload: { stars: 3 } } },
      { at: "end", intent: "again" }
    ]);

    expect(entered).toEqual([]);
    expect(state.path).toBe("home");
    expect(harness.ctx.state.runner.journal.map(entry => entry.outcome)).toEqual([
      "play",
      "win",
      "again"
    ]);

    await stopRunner(harness.ctx);
  });

  it("walks on when entering a node needs a macrotask", async () => {
    const main = flow("main", { home: waiting("play"), shop: waiting("buy") }, "home", {
      home: { play: "shop" },
      shop: { buy: "home" }
    });
    const harness = setup(main);
    const preloads: Array<() => void> = [];
    const driver = { stop: false };
    const drive = async (): Promise<void> => {
      while (!driver.stop) {
        await new Promise<void>(resolve => {
          setTimeout(resolve, 0);
        });
        preloads.shift()?.();
      }
    };

    harness.ctx.state.runner.enterCallbacks.load.push(
      () =>
        new Promise<void>(resolve => {
          preloads.push(resolve);
        })
    );
    harness.start();

    const driving = drive();
    const walking = walkRoute(harness.ctx, harness.modules, [
      { at: "home", intent: "play" },
      { at: "shop", intent: "buy" }
    ]);
    const reached = await Promise.race([
      walking.then(state => state.path),
      new Promise<string>(resolve => {
        // A hang never ends, so the bound only has to outlast a slow machine: 200 ms ran out under load.
        setTimeout(() => {
          resolve("hung");
        }, 3000);
      })
    ]);

    driver.stop = true;
    await driving;

    expect(reached).toBe("home");

    await stopRunner(harness.ctx);
  });

  it("runs the recover of the safe node in a fast walk and rests there", async () => {
    const recovered: string[] = [];
    const main = flow(
      "main",
      {
        home: node({
          rest: true,
          checkpoint: true,
          outcomes: ["play"],
          recover: () => {
            recovered.push(harness.ctx.state.fx.mode);
          }
        }),
        board: node({
          run: () => {
            throw new Error("the board broke");
          }
        })
      },
      "home",
      { home: { play: "board" }, board: { done: "home" } }
    );
    const harness = setup(main);

    harness.start();

    // Two answers: the first failure is a retry, the second makes the loop give up.
    const state = await walkRoute(harness.ctx, harness.modules, [
      { at: "home", intent: "play" },
      { at: "home", intent: "play" }
    ]);
    // `emit` has one overload per event, and the mock types its calls by the last one only.
    const emitted: readonly (readonly unknown[])[] = vi.mocked(harness.ctx.emit).mock.calls;

    expect(recovered).toEqual(["fast"]);
    expect(state).toMatchObject({ path: "home", pending: { gate: ["play"] }, mode: "live" });
    expect(emitted.filter(call => call[0] === "flow:edge").map(call => call[1])).toEqual([
      expect.objectContaining({ node: "home", outcome: "play" }),
      expect.objectContaining({ node: "home", outcome: "play" }),
      expect.objectContaining({ node: "home", outcome: "recover", next: "home" })
    ]);

    await stopRunner(harness.ctx);
  });

  it("disarms a substitution the route never reached", async () => {
    const main = flow("main", { home: waiting("play"), shop: waiting("buy") }, "home", {
      home: { play: "shop" },
      shop: { buy: "home" }
    });
    const harness = setup(main);

    harness.start();

    await walkRoute(harness.ctx, harness.modules, [
      { at: "level", result: { outcome: "win", payload: noPayload } },
      { at: "home", intent: "play" }
    ]);

    expect(loopSeam(harness.ctx.state.runner).substitutions.size).toBe(0);

    await stopRunner(harness.ctx);
  });

  it("rejects with the resting path when a step is never reached", async () => {
    const main = flow("main", { home: waiting("play"), shop: waiting("buy") }, "home", {
      home: { play: "shop" },
      shop: { buy: "home" }
    });
    const harness = setup(main);

    harness.start();

    await expect(
      walkRoute(harness.ctx, harness.modules, [
        { at: "home", intent: "play" },
        { at: "board/awaitIntent", intent: "merge" }
      ])
    ).rejects.toThrow('[game] flow.walk() never reached "board/awaitIntent".');

    expect(harness.ctx.state.fx.mode).toBe("live");

    await stopRunner(harness.ctx);
  });

  it("rejects when the gate refuses the intent of a step", async () => {
    const main = flow("main", { home: waiting("play") }, "home", { home: { play: "home" } });
    const harness = setup(main);

    harness.start();

    await expect(
      walkRoute(harness.ctx, harness.modules, [{ at: "home", intent: "sell" }])
    ).rejects.toThrow('[game] flow.walk() could not answer "sell" at "home".');

    await stopRunner(harness.ctx);
  });

  it("rejects when the loop ends before the step is reached", async () => {
    const main = flow(
      "main",
      {
        boot: node({ outcomes: ["done"], run: () => new Promise<Result>(() => undefined) }),
        home: waiting("play")
      },
      "boot",
      { boot: { done: "home" }, home: { play: "home" } }
    );
    const harness = setup(main);

    harness.start();

    const walking = walkRoute(harness.ctx, harness.modules, [{ at: "home", intent: "play" }]);
    const stopping = stopRunner(harness.ctx);

    await expect(walking).rejects.toThrow('[game] flow.walk() never reached "home".');
    await stopping;
  });

  it("leaves no gate listener behind when the loop ends before the step is reached", async () => {
    const main = flow(
      "main",
      {
        boot: node({ outcomes: ["done"], run: () => new Promise<Result>(() => undefined) }),
        home: waiting("play")
      },
      "boot",
      { boot: { done: "home" }, home: { play: "home" } }
    );
    const harness = setup(main);

    harness.start();

    const walking = walkRoute(harness.ctx, harness.modules, [{ at: "home", intent: "play" }]);

    // The step listens for the gate of `home` from its first turn on, and `boot` never gets there.
    expect(loopSeam(harness.ctx.state.runner).gateOpen).toHaveLength(1);

    const stopping = stopRunner(harness.ctx);

    await expect(walking).rejects.toThrow('[game] flow.walk() never reached "home".');
    await stopping;

    expect(loopSeam(harness.ctx.state.runner)).toMatchObject({ rest: [], gateOpen: [] });
  });

  it("restores the bookmark of options.from before the first step", async () => {
    const main = flow("main", { home: waiting("play"), shop: waiting("buy") }, "home", {
      home: { play: "shop" },
      shop: { buy: "home" }
    });
    const harness = setup(main);

    harness.start();

    const bookmark: Bookmark = {
      path: "shop",
      input: noPayload,
      player: { coins: 9 },
      session: {},
      rng: { seed: 1, streams: {} },
      graph: "any"
    };
    const state = await walkRoute(harness.ctx, harness.modules, [{ at: "shop", intent: "buy" }], {
      restore: entered => restorePosition(harness.ctx, harness.modules, entered),
      from: bookmark
    });

    expect(harness.calls).toContain("restore");
    expect(harness.model.restored.at(-1)?.player).toEqual({ coins: 9 });
    expect(state.path).toBe("home");

    await stopRunner(harness.ctx);
  });

  it("enters a rest bookmark of options.from before it switches to fast mode", async () => {
    const main = flow("main", { home: waiting("play"), shop: waiting("buy") }, "home", {
      home: { play: "shop" },
      shop: { buy: "home" }
    });
    const harness = setup(main);
    const modes: string[] = [];

    harness.start();

    const bookmark: Bookmark = {
      path: "shop",
      input: noPayload,
      player: {},
      session: {},
      rng: { seed: 1, streams: {} },
      graph: "any"
    };

    await walkRoute(harness.ctx, harness.modules, [], {
      restore: entered => {
        modes.push(harness.ctx.state.fx.mode);

        return restorePosition(harness.ctx, harness.modules, entered);
      },
      from: bookmark
    });

    expect(modes).toEqual(["live"]);
    expect(harness.ctx.state.fx.mode).toBe("live");

    await stopRunner(harness.ctx);
  });

  it("switches to fast mode before it enters a transit bookmark of options.from", async () => {
    const seen: string[] = [];
    const main = flow(
      "main",
      {
        home: waiting("play"),
        work: node({
          outcomes: ["done"],
          run: () => {
            seen.push(harness.ctx.state.fx.mode);
            return { outcome: "done", payload: noPayload };
          }
        }),
        end: waiting("again")
      },
      "home",
      { home: { play: "work" }, work: { done: "end" }, end: { again: "home" } }
    );
    const harness = setup(main);
    const modes: string[] = [];

    harness.start();

    const bookmark: Bookmark = {
      path: "work",
      input: noPayload,
      player: {},
      session: {},
      rng: { seed: 1, streams: {} },
      graph: "any"
    };
    const state = await walkRoute(harness.ctx, harness.modules, [], {
      restore: entered => {
        modes.push(harness.ctx.state.fx.mode);

        return restorePosition(harness.ctx, harness.modules, entered);
      },
      from: bookmark,
      transit: true
    });

    expect(modes).toEqual(["fast"]);
    expect(seen).toEqual(["fast"]);
    expect(state).toMatchObject({ path: "end", mode: "live" });

    await stopRunner(harness.ctx);
  });

  it("puts the mode back when a transit bookmark of options.from is refused", async () => {
    const main = flow("main", { home: waiting("play") }, "home", { home: { play: "home" } });
    const harness = setup(main);

    harness.start();

    const bookmark: Bookmark = {
      path: "home",
      input: noPayload,
      player: {},
      session: {},
      rng: { seed: 1, streams: {} },
      graph: "any"
    };

    await expect(
      walkRoute(harness.ctx, harness.modules, [], {
        restore: () => Promise.reject(new Error("refused")),
        from: bookmark,
        transit: true
      })
    ).rejects.toThrow("refused");
    expect(harness.ctx.state.fx.mode).toBe("live");

    await stopRunner(harness.ctx);
  });

  it("puts the mode back when the bookmark of options.from is refused", async () => {
    const main = flow("main", { home: waiting("play") }, "home", { home: { play: "home" } });
    const harness = setup(main);

    harness.start();

    const bookmark: Bookmark = {
      path: "home",
      input: noPayload,
      player: {},
      session: {},
      rng: { seed: 1, streams: {} },
      graph: "any"
    };

    await expect(
      walkRoute(harness.ctx, harness.modules, [], {
        restore: () => Promise.reject(new Error("refused")),
        from: bookmark
      })
    ).rejects.toThrow("refused");
    expect(harness.ctx.state.fx.mode).toBe("live");

    await stopRunner(harness.ctx);
  });
});

/** A context whose loop is a promise the test settles by hand. */
const withLoop = () => {
  const harness = setup(
    flow("main", { home: waiting("play") }, "home", { home: { play: "home" } })
  );
  const loop = Promise.withResolvers<void>();
  const reached = { value: false };

  loop.promise.catch(() => undefined);
  harness.ctx.state.runner.running = loop.promise;

  return {
    ctx: harness.ctx,
    loop,
    reached,
    seam: loopSeam(harness.ctx.state.runner),

    /**
     * Starts the wait and records when it ends.
     *
     * @returns The promise of the wait.
     */
    wait: (): Promise<void> =>
      reachGateOrRest(harness.ctx).then(() => {
        reached.value = true;
      })
  };
};

const tick = async (): Promise<void> => {
  for (let index = 0; index < 20; index += 1) await Promise.resolve();
};

describe("reachGateOrRest", () => {
  it("returns at once when the loop is not running", async () => {
    const watch = withLoop();

    watch.ctx.state.runner.running = undefined;

    await expect(reachGateOrRest(watch.ctx)).resolves.toBeUndefined();
    expect(watch.seam).toMatchObject({ rest: [], gateOpen: [] });
  });

  it("returns at once while a gate is open", async () => {
    const watch = withLoop();

    watch.ctx.state.gate.open = { allowed: ["play"] };

    await expect(reachGateOrRest(watch.ctx)).resolves.toBeUndefined();
    expect(watch.seam).toMatchObject({ rest: [], gateOpen: [] });
  });

  it("waits for the gate the loop opens", async () => {
    const watch = withLoop();
    const done = watch.wait();

    await tick();

    expect(watch.reached.value).toBe(false);

    notifyGateOpen(watch.ctx.state.runner);
    await done;

    expect(watch.seam).toMatchObject({ rest: [], gateOpen: [] });
  });

  it("ends at the next rest point when no gate opened, and stops listening for one", async () => {
    const watch = withLoop();
    const done = watch.wait();

    await tick();

    expect(watch.reached.value).toBe(false);

    notifyRest(watch.ctx.state.runner, "home");
    await done;

    expect(watch.seam.rest).toEqual([]);
    expect(watch.seam.gateOpen).toEqual([]);
  });

  it.each([
    ["ends", (loop: PromiseWithResolvers<void>) => loop.resolve()],
    ["fails", (loop: PromiseWithResolvers<void>) => loop.reject(new Error("fatal"))]
  ])("ends when the loop %s", async (_name, end) => {
    const watch = withLoop();
    const done = watch.wait();

    await tick();

    expect(watch.reached.value).toBe(false);

    end(watch.loop);

    await expect(done).resolves.toBeUndefined();
    expect(watch.seam.rest).toEqual([]);
    expect(watch.seam.gateOpen).toEqual([]);
  });
});

describe("walkRoute through a slot that declares outcomes", () => {
  // Bug: a walk loses the named exit: the route stalls at the slot, or the next contribution runs.
  it("walks across a named exit of a slot and back into its first contribution", async () => {
    const episode: FlowEntry = {
      kind: "slot",
      name: "episodeStep",
      input: tag,
      outcomes: { done: tag, ...tags(["shop"]) }
    };
    const story = flow(
      "story",
      { show: waiting("next", "shop") },
      "show",
      {
        show: { next: { kind: "exit", outcome: "done" }, shop: { kind: "exit", outcome: "shop" } }
      },
      ["done", "shop"]
    );
    const quest = flow(
      "quest",
      { ask: waiting("ok") },
      "ask",
      { ask: { ok: { kind: "exit", outcome: "done" } } },
      ["done"]
    );
    const main = flow(
      "main",
      { home: waiting("play"), episode, shopSheet: waiting("back") },
      "home",
      {
        home: { play: "episode" },
        episode: { done: "home", shop: "shopSheet" },
        shopSheet: { back: "episode" }
      }
    );
    const harness = setup(main);

    harness.modules.features.register("storyFeature", {
      contribute: { episodeStep: { flow: story, order: 10 } }
    });
    harness.modules.features.register("questFeature", {
      contribute: { episodeStep: { flow: quest, order: 20, when: () => true } }
    });
    harness.start();

    const state = await walkRoute(harness.ctx, harness.modules, [
      { at: "home", intent: "play" },
      { at: "episode/show", intent: "shop", payload: { tab: "gems" } },
      { at: "shopSheet", intent: "back" }
    ]);

    expect(state.path).toBe("episode/show");
    expect(
      harness.ctx.state.runner.journal.map(entry => [entry.path, entry.outcome, entry.payload])
    ).toEqual([
      ["home", "play", noPayload],
      ["episode/show", "shop", { tab: "gems" }],
      ["episode", "shop", { tab: "gems" }],
      ["shopSheet", "back", noPayload]
    ]);
    await stopRunner(harness.ctx);
  });
});
