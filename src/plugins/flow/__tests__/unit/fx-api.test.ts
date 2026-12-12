import type { Log } from "@moku-labs/common/browser";
import { describe, expect, it, vi } from "vitest";
import type { Require } from "../../../../config";
import { createFxApi } from "../../fx/api";
import { guide, hint, schedule } from "../../fx/descriptors";
import { createFxState } from "../../fx/state";
import type { Descriptor, FxHandler } from "../../fx/types";
import type { Answer, GateInternal, GateSpec } from "../../gate/types";
import type { Config, Deps, FlowCtx, State } from "../../types";

// ---------------------------------------------------------------------------
// Unit test: createFxApi, createFxState, descriptors (mock context, no kernel)
// ---------------------------------------------------------------------------

const tick = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

const signal = (): AbortSignal => new AbortController().signal;

// The module under test resolves no dependency through the kernel; a call is a test bug.
const refuseRequire: Require = plugin => {
  throw new Error(`The test resolves no plugin, but ${plugin.name} was required.`);
};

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

const createMockState = (): State => ({
  features: { byName: new Map(), parentOf: new Map(), sealed: false },
  fx: createFxState(),
  gate: {
    open: undefined,
    resolve: undefined,
    held: undefined,
    aged: -1,
    narrow: undefined,
    pointerActive: false,
    wake: undefined
  },
  inbox: { queue: [], listeners: [] },
  runner: {
    flushing: undefined,
    flows: new Map(),
    enterCallbacks: { begin: [], load: [], scene: [] },
    stack: [],
    restFrame: undefined,
    slotAfter: undefined,
    slotLeave: undefined,
    restless: 0,
    restlessCap: 64,
    journal: [],
    journalIndex: 0,
    running: undefined,
    abort: undefined,
    failures: 0
  }
});

const createMockDeps = (isRunning: () => boolean): Deps => ({
  time: {
    onFrame: vi.fn(),
    snapshot: vi.fn(),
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
    isRunning,
    step: vi.fn()
  },
  model: {
    store: {
      load: vi.fn(),
      snapshot: vi.fn(),
      begin: vi.fn(),
      markRest: vi.fn(),
      markBarrier: vi.fn(),
      rollback: vi.fn(),
      restore: vi.fn(),
      fresh: vi.fn(),
      schemaVersion: () => 1,
      flush: vi.fn()
    },
    rng: { peek: vi.fn() }
  },
  clock: {
    now: vi.fn(),
    scheduleAt: vi.fn(),
    onElapsed: vi.fn(),
    poke: vi.fn(),
    advance: vi.fn(),
    dueAt: vi.fn(),
    pending: vi.fn(() => 0),
    listeners: vi.fn(() => 0)
  }
});

const createGateStub = () => {
  const opened: GateSpec[] = [];
  const waiting: Array<(answer: Answer) => void> = [];
  const gate: GateInternal = {
    open: (spec: GateSpec): Promise<Answer> => {
      opened.push(spec);
      return new Promise<Answer>(resolve => {
        waiting.push(resolve);
      });
    },
    close: vi.fn(),
    narrow: vi.fn(),
    clearHeld: vi.fn(),
    dropHeld: vi.fn()
  };

  return {
    gate,
    opened,
    reply: (answer: Answer): void => {
      const resolve = waiting.shift();

      if (resolve) resolve(answer);
    }
  };
};

const setup = (options: { running?: boolean } = {}) => {
  const config: Config = {
    mainFlow: undefined,
    safeNode: undefined,
    retries: 1,
    settleTimeoutMs: 2000,
    journalLimit: 500,
    holdMs: 0
  };
  const state = createMockState();
  const log = createMockLog();
  const deps = createMockDeps(() => options.running ?? false);
  const gateStub = createGateStub();
  const ctx: FlowCtx = {
    global: {},
    config,
    state,
    emit: vi.fn(),
    log,
    require: refuseRequire,
    deps
  };

  return { api: createFxApi(ctx, { gate: gateStub.gate }), ctx, gateStub, log, state };
};

/** Registers a handler for one kind and collects the signal every call was made with. */
const captureSignals = (api: ReturnType<typeof setup>["api"], kind: string): AbortSignal[] => {
  const seen: AbortSignal[] = [];

  api.handle(kind, (_descriptor, handlerCtx) => {
    seen.push(handlerCtx.signal);
  });

  return seen;
};

// ─── createFxState ────────────────────────────────────────────

describe("createFxState", () => {
  it("starts with no handler, no hint, no completion and live mode", () => {
    const state = createFxState();

    expect(state.handlers.size).toBe(0);
    expect(state.buffered).toEqual([]);
    expect(state.settled).toEqual([]);
    expect(state.mode).toBe("live");
  });

  it("starts with no hint listener", () => {
    expect(createFxState().hintListeners).toEqual([]);
  });

  it("returns a fresh state each call", () => {
    const first = createFxState();
    const second = createFxState();

    first.buffered.push({ kind: "sparkle", hint: true });

    expect(second.buffered).toEqual([]);
  });
});

// ─── handle ───────────────────────────────────────────────────

describe("handle", () => {
  it("registers one handler per kind", () => {
    const { api, state } = setup();

    api.handle("sfx", vi.fn());

    expect(state.fx.handlers.has("sfx")).toBe(true);
  });

  it("defaults runInFast to false", () => {
    const { api, state } = setup();

    api.handle("sfx", vi.fn());

    expect(state.fx.handlers.get("sfx")?.runInFast).toBe(false);
  });

  it("keeps runInFast when it is asked for", () => {
    const { api, state } = setup();

    api.handle("load", vi.fn(), { runInFast: true });

    expect(state.fx.handlers.get("load")?.runInFast).toBe(true);
  });

  it("throws for a second handler of one kind", () => {
    const { api } = setup();

    api.handle("sfx", vi.fn());

    expect(() => api.handle("sfx", vi.fn())).toThrow(/^\[game] /);
  });

  it("names the kind and what to do in the error", () => {
    const { api } = setup();

    api.handle("sfx", vi.fn());

    expect(() => api.handle("sfx", vi.fn())).toThrow(/"sfx"[\S\s]*\n {2}\S.*\.$/);
  });

  it("returns an unregister function that frees the kind", () => {
    const { api, state } = setup();

    const off = api.handle("sfx", vi.fn());
    off();

    expect(state.fx.handlers.has("sfx")).toBe(false);
    expect(() => api.handle("sfx", vi.fn())).not.toThrow();
  });

  it("unregisters only its own handler", () => {
    const { api, state } = setup();
    const second = vi.fn();

    const off = api.handle("sfx", vi.fn());
    off();
    api.handle("sfx", second);
    off();

    expect(state.fx.handlers.get("sfx")?.run).toBe(second);
  });
});

// ─── dispatch ─────────────────────────────────────────────────

describe("dispatch", () => {
  it("delivers the descriptor to the handler of its kind", () => {
    const { api } = setup();
    const play = vi.fn();

    api.handle("sfx", play);
    api.dispatch({ kind: "sfx", payload: { name: "pop" } });

    expect(play).toHaveBeenCalledTimes(1);
    expect(play.mock.calls[0]?.[0]).toEqual({ kind: "sfx", payload: { name: "pop" } });
  });

  it("passes a signal and the current mode to the handler", () => {
    const { api } = setup();
    const play = vi.fn();

    api.handle("sfx", play);
    api.dispatch({ kind: "sfx" });

    const handlerCtx = play.mock.calls[0]?.[1];

    expect(handlerCtx.mode).toBe("live");
    expect(handlerCtx.signal.aborted).toBe(false);
  });

  it("does nothing when no handler is registered", () => {
    const { api } = setup();

    expect(() => api.dispatch({ kind: "sfx" })).not.toThrow();
  });

  it("logs a thrown handler error instead of throwing it", () => {
    const { api, log } = setup();

    api.handle("sfx", () => {
      throw new Error("no audio device");
    });

    expect(() => api.dispatch({ kind: "sfx" })).not.toThrow();
    expect(log.error).toHaveBeenCalledTimes(1);
  });

  it("logs a rejected handler promise", async () => {
    const { api, log } = setup();

    api.handle("sfx", () => Promise.reject(new Error("no audio device")));
    api.dispatch({ kind: "sfx" });
    await tick();

    expect(log.error).toHaveBeenCalledTimes(1);
  });

  it("skips a handler that does not run in fast mode", () => {
    const { api } = setup();
    const play = vi.fn();

    api.handle("sfx", play);
    api.setMode("fast");
    api.dispatch({ kind: "sfx" });

    expect(play).not.toHaveBeenCalled();
  });

  it("delivers to a runInFast handler in fast mode", () => {
    const { api } = setup();
    const preload = vi.fn();

    api.handle("load", preload, { runInFast: true });
    api.setMode("fast");
    api.dispatch({ kind: "load" });

    expect(preload).toHaveBeenCalledTimes(1);
  });

  it("delivers a hint like any other descriptor", () => {
    const { api } = setup();
    const sparkle = vi.fn();

    api.handle("sparkle", sparkle);
    api.dispatch(hint("sparkle", { cell: "c3" }));

    expect(sparkle).toHaveBeenCalledTimes(1);
  });
});

// ─── run: live mode ───────────────────────────────────────────

describe("run in live mode", () => {
  it("resolves with the value of the handler", async () => {
    const { api } = setup();

    api.handle("play", () => "done");

    await expect(api.run({ kind: "play" }, signal())).resolves.toBe("done");
  });

  it("awaits an asynchronous handler", async () => {
    const { api } = setup();

    api.handle("play", async () => {
      await tick();
      return "late";
    });

    await expect(api.run({ kind: "play" }, signal())).resolves.toBe("late");
  });

  it("resolves undefined when no handler is registered", async () => {
    const { api } = setup();

    await expect(api.run({ kind: "music" }, signal())).resolves.toBeUndefined();
  });

  it("passes the node signal and the mode to the handler", async () => {
    const { api } = setup();
    const controller = new AbortController();
    const play: FxHandler = vi.fn();

    api.handle("play", play);
    await api.run({ kind: "play" }, controller.signal);

    expect(play).toHaveBeenCalledWith(
      { kind: "play" },
      {
        signal: controller.signal,
        mode: "live"
      }
    );
  });

  it("rejects with the handler error", async () => {
    const { api } = setup();

    api.handle("play", () => Promise.reject(new Error("broken")));

    await expect(api.run({ kind: "play" }, signal())).rejects.toThrow("broken");
  });

  it("swallows the error of a cosmetic descriptor", async () => {
    const { api } = setup();

    api.handle("shake", () => {
      throw new Error("no screen");
    });

    await expect(api.run({ kind: "shake", cosmetic: true }, signal())).resolves.toBeUndefined();
  });
});

// ─── run: a failed cosmetic effect ────────────────────────────

/** The warn entries of the log, as `[event, data]`. */
const warnEntriesOf = (log: Log.LogApi) => vi.mocked(log.warn).mock.calls;

describe("a failed cosmetic effect", () => {
  it("writes one flow:fx-cosmetic-failed warn for a handler that throws, and resolves undefined", async () => {
    const { api, log } = setup();

    api.handle("shake", () => {
      throw new Error("no screen");
    });

    await expect(api.run({ kind: "shake", cosmetic: true }, signal())).resolves.toBeUndefined();
    expect(warnEntriesOf(log)).toEqual([
      ["flow:fx-cosmetic-failed", { kind: "shake", message: "no screen" }]
    ]);
    // The entry is a warn with the text as data: nothing is written as an error.
    expect(log.error).not.toHaveBeenCalled();
  });

  it("writes the same entry for a handler that rejects", async () => {
    const { api, log } = setup();

    api.handle("sfx", () => Promise.reject(new Error("no audio device")));

    await expect(
      api.run({ kind: "sfx", payload: { key: "ui.tap" }, cosmetic: true }, signal())
    ).resolves.toBeUndefined();
    expect(warnEntriesOf(log)).toEqual([
      ["flow:fx-cosmetic-failed", { kind: "sfx", message: "no audio device" }]
    ]);
  });

  it("writes the text of a thrown value that is no error", async () => {
    const { api, log } = setup();
    const reason: unknown = "no device";

    api.handle("sfx", () => Promise.reject(reason));
    api.handle("play", () => {
      throw 404;
    });
    await api.run({ kind: "sfx", cosmetic: true }, signal());
    await api.run({ kind: "play", cosmetic: true }, signal());

    expect(warnEntriesOf(log)).toEqual([
      ["flow:fx-cosmetic-failed", { kind: "sfx", message: "no device" }],
      ["flow:fx-cosmetic-failed", { kind: "play", message: "404" }]
    ]);
  });

  it("writes one entry per failure: the same kind twice is two entries", async () => {
    const { api, log } = setup();

    api.handle("sfx", () => Promise.reject(new Error("no audio device")));
    await api.run({ kind: "sfx", cosmetic: true }, signal());
    await api.run({ kind: "sfx", cosmetic: true }, signal());

    expect(warnEntriesOf(log)).toHaveLength(2);
  });

  it("writes nothing when the signal is aborted at the moment the failure arrives", async () => {
    const { api, log } = setup();
    const node = new AbortController();

    // A handler that honours the signal: it rejects when the node is aborted.
    api.handle(
      "play",
      (_descriptor, handlerCtx) =>
        new Promise<void>((_resolve, reject) => {
          handlerCtx.signal.addEventListener(
            "abort",
            () => {
              reject(new DOMException("aborted", "AbortError"));
            },
            { once: true }
          );
        })
    );
    const pending = api.run({ kind: "play", cosmetic: true }, node.signal);

    await tick();
    node.abort("stop");

    await expect(pending).resolves.toBeUndefined();
    expect(log.warn).not.toHaveBeenCalled();
    expect(log.error).not.toHaveBeenCalled();
  });

  it("writes nothing for a handler that throws under a signal that is already aborted", async () => {
    const { api, log } = setup();
    const node = new AbortController();

    node.abort("restore");
    api.handle("play", () => {
      throw new Error("no screen");
    });

    await expect(api.run({ kind: "play", cosmetic: true }, node.signal)).resolves.toBeUndefined();
    expect(log.warn).not.toHaveBeenCalled();
  });

  it("still rejects for a descriptor that is not cosmetic, and writes no such entry", async () => {
    const { api, log } = setup();

    api.handle("load", () => Promise.reject(new Error("broken")));

    await expect(api.run({ kind: "load" }, signal())).rejects.toThrow("broken");
    await expect(api.run({ kind: "load", cosmetic: false }, signal())).rejects.toThrow("broken");
    expect(log.warn).not.toHaveBeenCalled();
  });

  it("writes nothing for a cosmetic effect that succeeds or has no handler", async () => {
    const { api, log } = setup();

    api.handle("sfx", () => "played");

    await expect(api.run({ kind: "sfx", cosmetic: true }, signal())).resolves.toBe("played");
    await expect(api.run({ kind: "haptic", cosmetic: true }, signal())).resolves.toBeUndefined();
    expect(log.warn).not.toHaveBeenCalled();
  });

  it("writes the entry when the failure arrives, the completion still waits for the signals phase", async () => {
    const { api, log } = setup({ running: true });
    const done = vi.fn();

    api.handle("sfx", () => Promise.reject(new Error("no audio device")));
    api.run({ kind: "sfx", cosmetic: true }, signal()).then(done);
    await tick();

    expect(warnEntriesOf(log)).toEqual([
      ["flow:fx-cosmetic-failed", { kind: "sfx", message: "no audio device" }]
    ]);
    expect(done).not.toHaveBeenCalled();

    api.flushSettled();
    await tick();

    expect(done).toHaveBeenCalledWith(undefined);
    expect(warnEntriesOf(log)).toHaveLength(1);
  });

  it("keeps flow:fx-handler-failed for a delivered descriptor and a released hint", async () => {
    const { api, log } = setup();

    api.handle("sfx", () => Promise.reject(new Error("no audio device")));
    api.handle("sparkle", () => {
      throw new Error("no screen");
    });
    api.dispatch({ kind: "sfx", cosmetic: true });
    api.buffer(hint("sparkle"));
    api.release();
    await tick();

    expect(vi.mocked(log.error).mock.calls.map(entry => [entry[0], entry[1]])).toEqual([
      ["flow:fx-handler-failed", { kind: "sparkle" }],
      ["flow:fx-handler-failed", { kind: "sfx" }]
    ]);
    expect(log.warn).not.toHaveBeenCalled();
  });
});

// ─── run: fast mode ───────────────────────────────────────────

describe("run in fast mode", () => {
  it("resolves undefined without calling the handler", async () => {
    const { api } = setup();
    const play = vi.fn();

    api.handle("play", play);
    api.setMode("fast");

    await expect(api.run({ kind: "play" }, signal())).resolves.toBeUndefined();
    expect(play).not.toHaveBeenCalled();
  });

  it("calls a handler registered with runInFast and resolves with its value", async () => {
    const { api } = setup();
    const load = vi.fn(() => "loaded");

    api.handle("load", load, { runInFast: true });
    api.setMode("fast");

    await expect(api.run({ kind: "load" }, signal())).resolves.toBe("loaded");
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("reports the fast mode to a runInFast handler", async () => {
    const { api } = setup();
    const load: FxHandler = vi.fn();

    api.handle("load", load, { runInFast: true });
    api.setMode("fast");
    await api.run({ kind: "load" }, signal());

    expect(load).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ mode: "fast" }));
  });

  it("returns to live behaviour after setMode('live')", async () => {
    const { api } = setup();
    const play = vi.fn(() => "played");

    api.handle("play", play);
    api.setMode("fast");
    await api.run({ kind: "play" }, signal());
    api.setMode("live");

    await expect(api.run({ kind: "play" }, signal())).resolves.toBe("played");
  });
});

// ─── run: descriptors with answers ────────────────────────────

describe("run with answers", () => {
  it("opens the gate for the allowed intents and resolves with the answer", async () => {
    const { api, gateStub } = setup();

    const pending = api.run({ kind: "popup", answers: ["again", "home"] }, signal());
    await tick();

    expect(gateStub.opened).toEqual([{ allowed: ["again", "home"] }]);

    gateStub.reply({ intent: "home" });

    await expect(pending).resolves.toEqual({ intent: "home" });
  });

  it("calls the handler in live mode so the UI is shown", async () => {
    const { api, gateStub } = setup();
    const popup = vi.fn();

    api.handle("popup", popup);
    const pending = api.run({ kind: "popup", answers: ["again"] }, signal());
    await tick();
    gateStub.reply({ intent: "again" });
    await pending;

    expect(popup).toHaveBeenCalledTimes(1);
  });

  it("does not call the handler in fast mode but still waits for the answer", async () => {
    const { api, gateStub } = setup();
    const popup = vi.fn();

    api.handle("popup", popup);
    api.setMode("fast");
    const pending = api.run({ kind: "popup", answers: ["again"] }, signal());
    await tick();

    expect(popup).not.toHaveBeenCalled();
    expect(gateStub.opened).toEqual([{ allowed: ["again"] }]);

    gateStub.reply({ intent: "again", payload: { slot: 2 } });

    await expect(pending).resolves.toEqual({ intent: "again", payload: { slot: 2 } });
  });

  // Bug: a cosmetic answered effect whose UI broke fails its node, though cosmetic means it never does.
  it("logs a failing UI handler of a cosmetic effect and still resolves with the answer", async () => {
    const { api, gateStub, log } = setup();

    api.handle("popup", () => {
      throw new Error("no renderer");
    });
    const pending = api.run({ kind: "popup", answers: ["again"], cosmetic: true }, signal());
    await tick();
    gateStub.reply({ intent: "again" });

    await expect(pending).resolves.toEqual({ intent: "again" });
    expect(vi.mocked(log.error).mock.calls.map(entry => [entry[0], entry[1]])).toEqual([
      ["flow:fx-handler-failed", { kind: "popup" }]
    ]);
  });
});

// ─── run: an answered effect whose handler fails (F-ROOT-FAILED) ─

describe("an answered effect whose handler fails", () => {
  // Bug: a popup root that threw rejected its handler, the failure was only logged, and the node waited at the gate
  // with nothing drawn and no answer possible (iPhone, the «tasks done» popup).
  it("rejects the wait with the error of a handler that rejects before the answer, and ends its signal", async () => {
    const { api, log } = setup();
    const seen: AbortSignal[] = [];

    api.handle("popup", (_descriptor, { signal: shown }) => {
      seen.push(shown);

      return Promise.reject(new Error("the view of Pass threw"));
    });
    const pending = api.run({ kind: "popup", answers: ["claim"] }, signal());

    await expect(pending).rejects.toThrow("the view of Pass threw");
    expect(seen[0]?.aborted).toBe(true);
    expect(log.error).not.toHaveBeenCalled();
  });

  // Bug: only a rejection fails the wait; a handler that throws at once (an unregistered popup) still hangs the node.
  it("rejects the wait with the error of a handler that throws synchronously", async () => {
    const { api } = setup();

    api.handle("popup", () => {
      throw new Error('[game] Popup "Pass" is not registered.');
    });

    await expect(api.run({ kind: "popup", answers: ["claim"] }, signal())).rejects.toThrow(
      'Popup "Pass" is not registered'
    );
  });

  // Bug: a popup that leaves after its answer and rejects on the way fails a node that already went on, or leaves a
  // completion queued that holds the next synchronous effect for a frame (F203).
  it("ignores a rejection that arrives after the answer: the wait resolves, nothing is logged or queued", async () => {
    const { api, gateStub, log } = setup({ running: true });
    const shown = Promise.withResolvers<void>();
    const next = vi.fn();

    api.handle("popup", () => shown.promise);
    api.handle("ready", () => "now");
    const pending = api.run({ kind: "popup", answers: ["claim"] }, signal());

    await tick();
    gateStub.reply({ intent: "claim" });
    await tick();
    shown.reject(new Error("torn down late"));
    await tick();
    api.run({ kind: "ready" }, signal()).then(next, next);
    await tick();

    await expect(pending).resolves.toMatchObject({ intent: "claim" });
    expect(next).toHaveBeenCalledWith("now");
    expect(log.error).not.toHaveBeenCalled();
  });

  // Bug: the failure resumes the body outside the signals phase, ahead of an effect started before it.
  it("holds the rejection for the signals phase while the frame loop runs", async () => {
    const { api } = setup({ running: true });
    const failed = vi.fn();

    api.handle("popup", () => Promise.reject(new Error("broken popup")));
    api.run({ kind: "popup", answers: ["claim"] }, signal()).catch(failed);
    // The handler's rejection takes more turns than `tick` gives under Node before it is queued.
    for (let turn = 0; turn < 20; turn += 1) await tick();

    expect(failed).not.toHaveBeenCalled();

    api.flushSettled();
    for (let turn = 0; turn < 20; turn += 1) await tick();

    expect(failed).toHaveBeenCalledWith(new Error("broken popup"));
  });

  // Bug: a popup a fast walk left unshown and showed on live fails without failing its node.
  it("rejects the wait of a popup shown late, when the mode goes back to live", async () => {
    const { api } = setup();

    api.handle("popup", () => Promise.reject(new Error("late view threw")));
    api.setMode("fast");
    const pending = api.run({ kind: "popup", answers: ["claim"] }, signal());

    api.setMode("live");

    await expect(pending).rejects.toThrow("late view threw");
  });
});

// ─── run: the moment of the answer (F137) ─────────────────────

describe("the moment of an awaited answer", () => {
  // Bug: `at` read when the gate opens (or the node's `now`): a node computes `until` from a
  // moment 5 s stale and its closing animation is over before it is shown.
  it("stamps the clock moment the answer arrived, not the moment the gate opened", async () => {
    const { api, ctx, gateStub } = setup();
    const now = vi.mocked(ctx.deps.clock.now);

    now.mockReturnValue(60_000);
    const pending = api.run({ kind: "popup", answers: ["again"] }, signal());
    await tick();
    now.mockReturnValue(65_000);
    gateStub.reply({ intent: "again" });

    await expect(pending).resolves.toEqual({ intent: "again", at: 65_000 });
  });

  // Bug: only the live branch stamps `at`: a replayed route (walk, headless) hands the node an
  // answer without a moment, so the same route computes another `until` in fast mode.
  it("stamps the answer in fast mode too", async () => {
    const { api, ctx, gateStub } = setup();

    vi.mocked(ctx.deps.clock.now).mockReturnValue(4200);
    api.setMode("fast");
    const pending = api.run({ kind: "popup", answers: ["again"] }, signal());
    await tick();
    gateStub.reply({ intent: "again", payload: { slot: 2 } });

    await expect(pending).resolves.toEqual({ intent: "again", payload: { slot: 2 }, at: 4200 });
  });

  // Bug: the answer is rebuilt field by field (`payload: answer.payload`): a payload-less answer
  // gets `payload: undefined`, which is no Json and breaks exact optional reads and the journal.
  it("keeps a payload-less answer without a payload key", async () => {
    const { api, ctx, gateStub } = setup();

    vi.mocked(ctx.deps.clock.now).mockReturnValue(10);
    const pending = api.run({ kind: "popup", answers: ["home"] }, signal());
    await tick();
    gateStub.reply({ intent: "home" });

    // `toStrictEqual` tells `payload: undefined` from an absent key; `toEqual` does not.
    await expect(pending).resolves.toStrictEqual({ intent: "home", at: 10 });
  });
});

// ─── run: the signal of a popup handler ───────────────────────

describe("the signal of a handler with answers", () => {
  it("hands the handler a signal of its own, not the node's", async () => {
    const { api, gateStub } = setup();
    const node = new AbortController();
    const seen = captureSignals(api, "popup");

    const pending = api.run({ kind: "popup", answers: ["claim"] }, node.signal);
    await tick();
    gateStub.reply({ intent: "claim" });
    await pending;

    expect(seen).toHaveLength(1);
    expect(seen[0]).not.toBe(node.signal);
  });

  it("aborts the handler signal when the answer arrives", async () => {
    const { api, gateStub } = setup();
    const seen = captureSignals(api, "popup");

    const pending = api.run({ kind: "popup", answers: ["claim"] }, signal());
    await tick();

    expect(seen[0]?.aborted).toBe(false);

    gateStub.reply({ intent: "claim" });
    await pending;

    expect(seen[0]?.aborted).toBe(true);
  });

  it("leaves the node signal untouched when the answer arrives", async () => {
    const { api, gateStub } = setup();
    const node = new AbortController();

    captureSignals(api, "popup");
    const pending = api.run({ kind: "popup", answers: ["claim"] }, node.signal);
    await tick();
    gateStub.reply({ intent: "claim" });
    await pending;

    expect(node.signal.aborted).toBe(false);
  });

  it("aborts the handler signal when the node is aborted", async () => {
    const { api } = setup();
    const node = new AbortController();
    const seen = captureSignals(api, "popup");

    api.run({ kind: "popup", answers: ["claim"] }, node.signal).catch(() => undefined);
    await tick();
    node.abort("stop");

    expect(seen[0]?.aborted).toBe(true);
    expect(seen[0]?.reason).toBe("stop");
  });

  it("aborts the handler signal at once when the node was already aborted", async () => {
    const { api } = setup();
    const node = new AbortController();
    const seen = captureSignals(api, "popup");

    node.abort("restore");
    api.run({ kind: "popup", answers: ["claim"] }, node.signal).catch(() => undefined);
    await tick();

    expect(seen[0]?.aborted).toBe(true);
    expect(seen[0]?.reason).toBe("restore");
  });

  it("shows a popup opened in fast mode once the mode is live again, and only once", async () => {
    const { api, gateStub } = setup();
    const seen = captureSignals(api, "popup");

    api.setMode("fast");
    const pending = api.run({ kind: "popup", answers: ["claim"] }, new AbortController().signal);
    await tick();

    expect(seen).toHaveLength(0);

    api.setMode("live");
    api.setMode("fast");
    api.setMode("live");

    expect(seen).toHaveLength(1);
    expect(seen[0]?.aborted).toBe(false);

    gateStub.reply({ intent: "claim" });
    await pending;

    expect(seen[0]?.aborted).toBe(true);
  });

  it("shows nothing on live for a fast popup that was answered or whose node ended", async () => {
    const { api, gateStub } = setup();
    const node = new AbortController();
    const seen = captureSignals(api, "popup");

    api.setMode("fast");
    const answered = api.run({ kind: "popup", answers: ["claim"] }, new AbortController().signal);
    await tick();
    gateStub.reply({ intent: "claim" });
    await answered;
    api.run({ kind: "popup", answers: ["claim"] }, node.signal).catch(() => undefined);
    await tick();
    node.abort("restore");
    api.setMode("live");

    expect(seen).toHaveLength(0);
  });

  it("keeps the node signal for a descriptor without answers", async () => {
    const { api } = setup();
    const node = new AbortController();
    const seen = captureSignals(api, "play");

    await api.run({ kind: "play" }, node.signal);

    expect(seen[0]).toBe(node.signal);
  });
});

// ─── run: the signal of a guide handler ───────────────────────

describe("the signal of a guide handler", () => {
  it("hands the guide handler a signal of its own, not the node's", async () => {
    const { api } = setup();
    const node = new AbortController();
    const seen = captureSignals(api, "guide");

    await api.run(guide({ allow: { intent: "merge" } }), node.signal);

    expect(seen).toHaveLength(1);
    expect(seen[0]).not.toBe(node.signal);
    expect(seen[0]?.aborted).toBe(false);
  });

  it("aborts the guide signal when the narrow is lifted", async () => {
    const { api } = setup();
    const seen = captureSignals(api, "guide");

    await api.run(guide({ allow: { intent: "merge" } }), signal());
    api.endGuides();

    expect(seen[0]?.aborted).toBe(true);
  });

  it("aborts the guide signal when the node is aborted", async () => {
    const { api } = setup();
    const node = new AbortController();
    const seen = captureSignals(api, "guide");

    await api.run(guide({ allow: { intent: "merge" } }), node.signal);
    node.abort("stop");

    expect(seen[0]?.aborted).toBe(true);
    expect(seen[0]?.reason).toBe("stop");
  });

  it("ends two running guides with one lift", async () => {
    const { api } = setup();
    const seen = captureSignals(api, "guide");

    await api.run(guide({ allow: { intent: "merge" } }), signal());
    await api.run(guide({ allow: { intent: "sell" } }), signal());
    api.endGuides();

    expect(seen.map(item => item.aborted)).toEqual([true, true]);
  });

  it("leaves a guide that started after the lift running", async () => {
    const { api } = setup();
    const seen = captureSignals(api, "guide");

    await api.run(guide({ allow: { intent: "merge" } }), signal());
    api.endGuides();
    await api.run(guide({ allow: { intent: "sell" } }), signal());

    expect(seen.map(item => item.aborted)).toEqual([true, false]);
  });

  it("does nothing when no guide runs", () => {
    const { api } = setup();

    expect(() => api.endGuides()).not.toThrow();
  });

  it("forgets a guide the node abort ended, so a lift changes nothing", async () => {
    const { api, state } = setup();
    const node = new AbortController();

    captureSignals(api, "guide");
    await api.run(guide({ allow: { intent: "merge" } }), node.signal);
    node.abort("stop");

    expect(state.fx.guides).toEqual([]);

    api.endGuides();

    expect(state.fx.guides).toEqual([]);
  });
});

// ─── completion order ─────────────────────────────────────────

describe("completion order", () => {
  it("resolves immediately when the frame loop is not running", async () => {
    const { api } = setup({ running: false });

    api.handle("play", () => "now");

    await expect(api.run({ kind: "play" }, signal())).resolves.toBe("now");
  });

  it("holds a completion until the signals phase while the frame loop runs", async () => {
    const { api } = setup({ running: true });
    const done = vi.fn();

    api.handle("play", () => Promise.resolve("value"));
    api.run({ kind: "play" }, signal()).then(done);
    await tick();

    expect(done).not.toHaveBeenCalled();

    api.flushSettled();
    await tick();

    expect(done).toHaveBeenCalledWith("value");
  });

  // Bug (F61): a node that arms the clock (`await fx(schedule(...))`) waits for the next `signals` phase although the
  // handler only writes a moment: a transit node on the way to a scene switch costs the player a frame.
  it("resolves a schedule at once while the frame loop runs, with no signals phase", async () => {
    const { api } = setup({ running: true });
    const done = vi.fn();

    api.handle("schedule", () => undefined);
    api.run(schedule(1000), signal()).then(done);
    await tick();

    expect(done).toHaveBeenCalledOnce();
  });

  // Bug (F203): `ready` answered `true` at once, but the node went on in the next `signals` phase: a window that asks
  // before its commit was drawn a frame late.
  it("resolves a synchronous answer at once while the frame loop runs, with no signals phase", async () => {
    const { api } = setup({ running: true });
    const done = vi.fn();

    api.handle("ready", () => true);
    api.run({ kind: "ready" }, signal()).then(done);
    await tick();

    expect(done).toHaveBeenCalledWith(true);
  });

  it("resolves a missing handler at once while the frame loop runs", async () => {
    const { api } = setup({ running: true });
    const done = vi.fn();

    api.run({ kind: "nobody" }, signal()).then(done);
    await tick();

    expect(done).toHaveBeenCalledWith(undefined);
  });

  it("rejects a synchronous throw at once while the frame loop runs", async () => {
    const { api } = setup({ running: true });

    api.handle("ready", () => {
      throw new Error("no manifest");
    });

    await expect(api.run({ kind: "ready" }, signal())).rejects.toThrow("no manifest");
  });

  it("resolves a cosmetic synchronous throw at once with undefined", async () => {
    const { api } = setup({ running: true });

    api.handle("sfx", () => {
      throw new Error("no audio");
    });

    await expect(api.run({ kind: "sfx", cosmetic: true }, signal())).resolves.toBeUndefined();
  });

  // Guard of the start order: a synchronous answer behind a queued effect waits for the same `signals` phase.
  it("queues a synchronous answer behind an effect started earlier", async () => {
    const { api } = setup({ running: true });
    const order: string[] = [];
    const { promise, resolve } = Promise.withResolvers<string>();

    api.handle("slow", () => promise);
    api.handle("quick", () => "quick");

    const first = api.run({ kind: "slow" }, signal()).then(() => order.push("slow"));
    const second = api.run({ kind: "quick" }, signal()).then(() => order.push("quick"));

    await tick();

    expect(order).toEqual([]);

    resolve("slow");
    await tick();
    api.flushSettled();
    await Promise.all([first, second]);

    expect(order).toEqual(["slow", "quick"]);
  });

  it("resolves two completions of one frame in start order", async () => {
    const { api } = setup({ running: true });
    const order: string[] = [];
    const slow = new Promise<string>(resolve => {
      setTimeout(() => resolve("slow"), 0);
    });

    api.handle("slow", () => slow);
    api.handle("quick", () => "quick");

    const first = api.run({ kind: "slow" }, signal()).then(() => order.push("slow"));
    const second = api.run({ kind: "quick" }, signal()).then(() => order.push("quick"));

    await slow;
    await tick();
    api.flushSettled();
    await Promise.all([first, second]);

    expect(order).toEqual(["slow", "quick"]);
  });

  it("keeps an unsettled effect queued across a flush", async () => {
    const { api } = setup({ running: true });
    const { promise, resolve } = Promise.withResolvers<string>();
    const done = vi.fn();

    api.handle("play", () => promise);
    api.run({ kind: "play" }, signal()).then(done);
    api.flushSettled();
    await tick();

    expect(done).not.toHaveBeenCalled();

    resolve("later");
    await tick();
    api.flushSettled();
    await tick();

    expect(done).toHaveBeenCalledWith("later");
  });

  it("rejects a queued failure in the signals phase", async () => {
    const { api } = setup({ running: true });

    api.handle("play", () => Promise.reject(new Error("broken")));
    const pending = api.run({ kind: "play" }, signal());
    await tick();
    api.flushSettled();

    await expect(pending).rejects.toThrow("broken");
  });

  it("does nothing when nothing is queued", () => {
    const { api } = setup({ running: true });

    expect(() => api.flushSettled()).not.toThrow();
  });

  it("does not queue in fast mode", async () => {
    const { api } = setup({ running: true });

    api.handle("load", () => "loaded", { runInFast: true });
    api.setMode("fast");

    await expect(api.run({ kind: "load" }, signal())).resolves.toBe("loaded");
  });
});

// ─── hints ────────────────────────────────────────────────────

describe("hints", () => {
  it("buffers a hint instead of dispatching it", () => {
    const { api, state } = setup();
    const sparkle = vi.fn();

    api.handle("sparkle", sparkle);
    api.buffer(hint("sparkle", { cell: "c3" }));

    expect(sparkle).not.toHaveBeenCalled();
    expect(state.fx.buffered).toEqual([{ kind: "sparkle", payload: { cell: "c3" }, hint: true }]);
  });

  it("dispatches buffered hints in order on release", () => {
    const { api } = setup();
    const seen: string[] = [];

    api.handle("sparkle", descriptor => {
      seen.push(JSON.stringify(descriptor.payload));
    });
    api.buffer(hint("sparkle", { cell: "c1" }));
    api.buffer(hint("sparkle", { cell: "c2" }));
    api.release();

    expect(seen).toEqual(['{"cell":"c1"}', '{"cell":"c2"}']);
  });

  it("empties the buffer on release", () => {
    const { api, state } = setup();

    api.handle("sparkle", vi.fn());
    api.buffer(hint("sparkle"));
    api.release();
    api.release();

    expect(state.fx.buffered).toEqual([]);
  });

  it("drops buffered hints without dispatching them", () => {
    const { api, state } = setup();
    const sparkle = vi.fn();

    api.handle("sparkle", sparkle);
    api.buffer(hint("sparkle"));
    api.drop();
    api.release();

    expect(sparkle).not.toHaveBeenCalled();
    expect(state.fx.buffered).toEqual([]);
  });

  it("drops hints in fast mode", () => {
    const { api, state } = setup();
    const sparkle = vi.fn();

    api.handle("sparkle", sparkle);
    api.setMode("fast");
    api.buffer(hint("sparkle"));
    api.release();

    expect(state.fx.buffered).toEqual([]);
    expect(sparkle).not.toHaveBeenCalled();
  });
});

// ─── onHint ───────────────────────────────────────────────────

describe("onHint", () => {
  it("calls the listener for every released hint, in release order", () => {
    const { api } = setup();
    const seen: string[] = [];

    api.onHint(item => {
      seen.push(item.kind);
    });
    api.buffer(hint("merged", { cell: "c1" }));
    api.buffer(hint("sparkle", { cell: "c2" }));

    expect(seen).toEqual([]);

    api.release();

    expect(seen).toEqual(["merged", "sparkle"]);
  });

  it("hands the whole hint to the listener", () => {
    const { api } = setup();
    const listener = vi.fn();

    api.onHint(listener);
    api.buffer(hint("merged", { from: "c1", to: "c2" }));
    api.release();

    expect(listener).toHaveBeenCalledWith({
      kind: "merged",
      payload: { from: "c1", to: "c2" },
      hint: true
    });
  });

  it("serves the handler of the kind and the listener", () => {
    const { api } = setup();
    const merged = vi.fn();
    const listener = vi.fn();

    api.handle("merged", merged);
    api.onHint(listener);
    api.buffer(hint("merged"));
    api.release();

    expect(merged).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("calls two listeners in registration order", () => {
    const { api } = setup();
    const seen: string[] = [];

    api.onHint(() => {
      seen.push("first");
    });
    api.onHint(() => {
      seen.push("second");
    });
    api.buffer(hint("merged"));
    api.release();

    expect(seen).toEqual(["first", "second"]);
  });

  it("stays silent in fast mode, where hints are dropped", () => {
    const { api } = setup();
    const listener = vi.fn();

    api.onHint(listener);
    api.setMode("fast");
    api.buffer(hint("merged"));
    api.release();

    expect(listener).not.toHaveBeenCalled();
  });

  it("hears nothing of a discarded transaction", () => {
    const { api } = setup();
    const listener = vi.fn();

    api.onHint(listener);
    api.buffer(hint("merged"));
    api.drop();
    api.release();

    expect(listener).not.toHaveBeenCalled();
  });

  it("is not called for a dispatched descriptor", () => {
    const { api } = setup();
    const listener = vi.fn();

    api.onHint(listener);
    api.dispatch(hint("merged"));

    expect(listener).not.toHaveBeenCalled();
  });

  it("returns a remover that stops only its own listener", () => {
    const { api } = setup();
    const first = vi.fn();
    const second = vi.fn();

    const off = api.onHint(first);
    api.onHint(second);
    off();
    api.buffer(hint("merged"));
    api.release();

    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("removes nothing on a second call of the remover", () => {
    const { api } = setup();
    const listener = vi.fn();

    const off = api.onHint(listener);
    off();
    api.onHint(listener);
    off();
    api.buffer(hint("merged"));
    api.release();

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("logs a failing listener and still serves the next one", () => {
    const { api, log } = setup();
    const second = vi.fn();

    api.onHint(() => {
      throw new Error("no projection");
    });
    api.onHint(second);
    api.buffer(hint("merged"));

    expect(() => api.release()).not.toThrow();
    expect(second).toHaveBeenCalledTimes(1);
    expect(log.error).toHaveBeenCalledTimes(1);
  });
});

// ─── descriptors ──────────────────────────────────────────────

describe("hint", () => {
  it("builds plain data flagged as a hint", () => {
    expect(hint("sparkle", { cell: "c3" })).toEqual({
      kind: "sparkle",
      payload: { cell: "c3" },
      hint: true
    });
  });

  it("omits the payload key when there is no payload", () => {
    expect(Object.keys(hint("sparkle"))).toEqual(["kind", "hint"]);
  });
});

describe("schedule", () => {
  it("carries the moment of the next due timer", () => {
    const descriptor: Descriptor = schedule(1_700_000_000_000);

    expect(descriptor.kind).toBe("schedule");
    expect(descriptor.payload).toEqual({ moment: 1_700_000_000_000 });
  });

  it("carries null when nothing is due", () => {
    expect(schedule(undefined).payload).toEqual({});
  });

  // Bug (F263): a cancel had to be written `schedule(undefined)`; with no argument it is the same plain descriptor,
  // with no `moment` key at all.
  it("cancels with no argument and leaves the moment key out", () => {
    const descriptor = schedule();

    expect(descriptor.kind).toBe("schedule");
    expect(descriptor.payload).toEqual({});
    expect(Object.keys(descriptor.payload ?? {})).toEqual([]);
  });

  it("never asks for an answer", () => {
    expect(schedule(1000).answers).toBeUndefined();
  });
});

describe("guide", () => {
  it("carries the allowed answer", () => {
    const descriptor = guide({ allow: { intent: "merge", payload: { from: "c2", to: "c3" } } });

    expect(descriptor.kind).toBe("guide");
    expect(descriptor.payload).toEqual({
      allow: { intent: "merge", payload: { from: "c2", to: "c3" } }
    });
  });

  it("copies the visual part when it is given", () => {
    const descriptor = guide({
      allow: { intent: "merge" },
      highlight: ["c2", "c3"],
      hand: "drag",
      text: "Merge them"
    });

    expect(descriptor.payload).toEqual({
      allow: { intent: "merge" },
      highlight: ["c2", "c3"],
      hand: "drag",
      text: "Merge them"
    });
  });

  it("copies the highlight list so the caller cannot change it later", () => {
    const highlight = ["c2"];
    const descriptor = guide({ allow: { intent: "merge" }, highlight });

    highlight.push("c9");

    expect(descriptor.payload).toEqual({ allow: { intent: "merge" }, highlight: ["c2"] });
  });

  it("carries the target the visual hole is cut over", () => {
    const descriptor = guide({
      allow: { intent: "deliver" },
      target: { projection: "hud", key: "order" }
    });

    expect(descriptor.payload).toEqual({
      allow: { intent: "deliver" },
      target: { projection: "hud", key: "order" }
    });
  });

  it("leaves the target key out when there is none", () => {
    expect(Object.keys(guide({ allow: { intent: "merge" } }).payload ?? {})).toEqual(["allow"]);
  });

  it("copies the target so the caller cannot change it later", () => {
    const target = { projection: "hud", key: "order" };
    const descriptor = guide({ allow: { intent: "deliver" }, target });

    target.key = "coins";

    expect(descriptor.payload).toEqual({
      allow: { intent: "deliver" },
      target: { projection: "hud", key: "order" }
    });
  });

  it("never asks for an answer: the node continues at once", () => {
    expect(guide({ allow: { intent: "merge" } }).answers).toBeUndefined();
  });

  // F98. Bug caught: a list of targets, the padding, the veil or the answer of a blocked press is
  // lost on the way to `ui` and the gate, or the list is the caller's own.
  it("copies a list of targets, the padding, the veil and the blocked answer", () => {
    const target = [
      { projection: "board", key: "c2" },
      { projection: "board", key: "c3" }
    ];
    const veil = { color: 0x0d_2f_33, alpha: 0.6 };
    const descriptor = guide({
      allow: { intent: "merge" },
      target,
      pad: 4,
      veil,
      blocked: { intent: "tutorialBlocked", payload: { step: 2 } }
    });

    target.push({ projection: "board", key: "c9" });
    veil.alpha = 0;

    expect(descriptor.payload).toEqual({
      allow: { intent: "merge" },
      target: [
        { projection: "board", key: "c2" },
        { projection: "board", key: "c3" }
      ],
      pad: 4,
      veil: { color: 0x0d_2f_33, alpha: 0.6 },
      blocked: { intent: "tutorialBlocked", payload: { step: 2 } }
    });
  });

  it("keeps `veil: false` and only the veil keys that were given", () => {
    expect(guide({ allow: { intent: "merge" }, veil: false }).payload).toEqual({
      allow: { intent: "merge" },
      veil: false
    });
    expect(guide({ allow: { intent: "merge" }, veil: { alpha: 0 } }).payload).toEqual({
      allow: { intent: "merge" },
      veil: { alpha: 0 }
    });
    expect(
      Object.keys(guide({ allow: { intent: "merge" }, veil: { alpha: 0 } }).payload ?? {})
    ).toEqual(["allow", "veil"]);
  });
});
