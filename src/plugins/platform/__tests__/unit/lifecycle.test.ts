/* eslint-disable unicorn/no-null -- the shell's fields are JSON-shaped: a list it has not filled yet is `null`. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMockPlatform } from "./mock-platform";

/** A `ready` of the shell that never answers. */
function silent(): Promise<void> {
  return new Promise<void>(() => undefined);
}

/**
 * Follows a start that has to wait.
 *
 * @param waiting - What `start` returned.
 * @returns Whether it has settled, read at any moment.
 */
function follow(waiting: Promise<void> | undefined): { settled: boolean } {
  if (waiting === undefined) throw new Error("start returned nothing to wait for");

  const seen = { settled: false };

  waiting.then(() => {
    seen.settled = true;
  });

  return seen;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("startPlatform", () => {
  it("is inert without a provider: no subscription, no haptic handler", () => {
    const mock = createMockPlatform({ provider: false, config: { keepAwake: true } });

    mock.start();

    expect(mock.flow.registered).toEqual([]);
    expect(mock.state.offs).toEqual([]);
    expect(mock.state.awake).toBe(false);
    expect(mock.fake.provider.onPause).not.toHaveBeenCalled();
  });

  it("subscribes to the provider and registers the haptic handler, not for fast walks", () => {
    const mock = createMockPlatform();

    mock.start();

    expect(mock.fake.provider.onPause).toHaveBeenCalledTimes(1);
    expect(mock.fake.provider.onResume).toHaveBeenCalledTimes(1);
    expect(mock.fake.provider.onBack).toHaveBeenCalledTimes(1);
    expect(mock.flow.registered.map(entry => [entry.kind, entry.runInFast])).toEqual([
      ["haptic", false]
    ]);
  });

  it("turns a pause into one background push and a resume into its pop", () => {
    const mock = createMockPlatform();

    mock.start();
    mock.fake.pause();

    expect(mock.lifecycle.pushed).toEqual(["background"]);

    mock.fake.resume();

    expect(mock.lifecycle.popped).toEqual(["background"]);
  });

  it("tells the provider the engine took the press for popup, intent and exit", () => {
    const mock = createMockPlatform();

    mock.start();

    mock.input.escape = true;
    expect(mock.fake.press()).toBe(true);

    mock.input.escape = false;
    mock.gate.accepts = true;
    expect(mock.fake.press()).toBe(true);

    mock.gate.accepts = false;
    expect(mock.fake.press()).toBe(true);
    expect(mock.fake.provider.exit).toHaveBeenCalledTimes(1);
  });

  it("keeps the screen on at start when keepAwake is set and the game runs", () => {
    const mock = createMockPlatform({ config: { keepAwake: true } });

    mock.start();

    expect(mock.fake.provider.keepAwake).toHaveBeenCalledWith(true);
    expect(mock.state.awake).toBe(true);
  });

  it("does not keep the screen on at start while the game is paused", () => {
    const mock = createMockPlatform({ config: { keepAwake: true } });

    mock.lifecycle.paused = true;
    mock.start();

    expect(mock.fake.provider.keepAwake).not.toHaveBeenCalled();
    expect(mock.state.awake).toBe(false);
  });

  it("logs a subscription that throws and still makes the others", () => {
    const mock = createMockPlatform();
    const failure = new Error("no lifecycle plugin");

    mock.fake.provider.onPause.mockImplementation(() => {
      throw failure;
    });
    mock.start();

    expect(mock.log.error).toHaveBeenCalledWith(
      "platform: the provider failed",
      { method: "onPause" },
      failure
    );
    expect(mock.fake.provider.onResume).toHaveBeenCalledTimes(1);
    expect(mock.fake.provider.onBack).toHaveBeenCalledTimes(1);
  });
});

describe("startPlatform and the shell's languages", () => {
  it("returns nothing to wait for without a shell", () => {
    expect(createMockPlatform().start()).toBeUndefined();
  });

  it("returns nothing to wait for when the config lists languages", () => {
    vi.stubGlobal("__MOKU_NATIVE__", { version: 1, languages: null, ready: silent() });

    const mock = createMockPlatform({ config: { languages: ["en-US"] } });

    expect(mock.start()).toBeUndefined();
  });

  // Bug: every cold start of a shell that never sends a list waits for its `ready`.
  it("returns nothing to wait for with a shell that has ready and no languages field", () => {
    vi.stubGlobal("__MOKU_NATIVE__", { version: 1, ready: silent() });

    expect(createMockPlatform().start()).toBeUndefined();
  });

  it.each([
    { shell: "that already lists languages", version: 1, languages: ["ru-UA"], ready: silent() },
    { shell: "that filled an empty list", version: 1, languages: [], ready: silent() },
    { shell: "of another version", version: 2, languages: null, ready: silent() },
    { shell: "without a ready promise", version: 1, languages: null, ready: undefined }
  ])("returns nothing to wait for with a shell $shell", ({ version, languages, ready }) => {
    vi.stubGlobal("__MOKU_NATIVE__", { version, languages, ready });

    expect(createMockPlatform().start()).toBeUndefined();
  });

  // Bug: the wait goes through `nativeShell()`, which refuses a shell without `display`, or it sits
  // behind the provider's early return.
  it("waits for the ready of a shell with no display, also without a provider", async () => {
    vi.useFakeTimers();

    const answer = Promise.withResolvers<void>();

    vi.stubGlobal("__MOKU_NATIVE__", { version: 1, languages: null, ready: answer.promise });

    const seen = follow(createMockPlatform({ provider: false }).start());

    await vi.advanceTimersByTimeAsync(0);
    expect(seen.settled).toBe(false);

    answer.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(seen.settled).toBe(true);
  });

  it("gives up on a ready that never answers after 500 ms", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("__MOKU_NATIVE__", { version: 1, languages: null, ready: silent() });

    const seen = follow(createMockPlatform().start());

    await vi.advanceTimersByTimeAsync(499);
    expect(seen.settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(seen.settled).toBe(true);
  });

  // Bug: the config check turns into `config.languages !== undefined`.
  it("waits when the config list is empty", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("__MOKU_NATIVE__", { version: 1, languages: null, ready: silent() });

    const seen = follow(createMockPlatform({ config: { languages: [] } }).start());

    await vi.advanceTimersByTimeAsync(0);
    expect(seen.settled).toBe(false);

    await vi.advanceTimersByTimeAsync(500);
  });

  // Bug: `whenShellReady` drops the rejection handler.
  it("ends the wait at once when ready rejects", async () => {
    vi.useFakeTimers();

    const answer = Promise.withResolvers<void>();

    vi.stubGlobal("__MOKU_NATIVE__", { version: 1, languages: null, ready: answer.promise });

    const seen = follow(createMockPlatform().start());

    answer.reject(new Error("no bridge"));
    await vi.advanceTimersByTimeAsync(0);
    expect(seen.settled).toBe(true);
  });

  it("subscribes to the provider before the wait ends", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("__MOKU_NATIVE__", { version: 1, languages: null, ready: silent() });

    const mock = createMockPlatform({ config: { keepAwake: true } });
    const seen = follow(mock.start());

    expect(seen.settled).toBe(false);
    expect(mock.fake.provider.onPause).toHaveBeenCalledTimes(1);
    expect(mock.fake.provider.onResume).toHaveBeenCalledTimes(1);
    expect(mock.fake.provider.onBack).toHaveBeenCalledTimes(1);
    expect(mock.flow.registered.map(entry => entry.kind)).toEqual(["haptic"]);
    expect(mock.state.awake).toBe(true);

    await vi.advanceTimersByTimeAsync(500);
  });
});

describe("stopPlatform", () => {
  it("removes every subscription and the handler, and lets the screen sleep", () => {
    const mock = createMockPlatform({ config: { keepAwake: true } });

    mock.start();
    mock.stop();

    expect(mock.fake.removers.pause).toHaveBeenCalledTimes(1);
    expect(mock.fake.removers.resume).toHaveBeenCalledTimes(1);
    expect(mock.fake.removers.back).toHaveBeenCalledTimes(1);
    expect(mock.flow.removed).toEqual(["haptic"]);
    expect(mock.fake.provider.keepAwake).toHaveBeenLastCalledWith(false);
    expect(mock.state.awake).toBe(false);
    expect(mock.state.offs).toEqual([]);
  });

  it("does not call keepAwake when the screen was not kept on", () => {
    const mock = createMockPlatform();

    mock.start();
    mock.stop();

    expect(mock.fake.provider.keepAwake).not.toHaveBeenCalled();
  });

  it("logs a remover that throws and still runs the rest", () => {
    const mock = createMockPlatform({ config: { keepAwake: true } });
    const failure = new Error("already gone");

    mock.fake.removers.pause.mockImplementation(() => {
      throw failure;
    });
    mock.start();
    mock.stop();

    expect(mock.log.error).toHaveBeenCalledWith(
      "platform: the provider failed",
      { method: "onPause" },
      failure
    );
    expect(mock.fake.removers.back).toHaveBeenCalledTimes(1);
    expect(mock.fake.provider.keepAwake).toHaveBeenLastCalledWith(false);
  });

  it("is a no-op for a plugin that never started", () => {
    const mock = createMockPlatform();

    expect(() => mock.stop()).not.toThrow();
    expect(mock.fake.removers.pause).not.toHaveBeenCalled();
  });
});
