import { afterEach, describe, expect, it, vi } from "vitest";
import { LOSS_RECOVER_MS } from "../../host/device";
import { createMockRenderer, type MockRenderer } from "../mock-renderer";

// ---------------------------------------------------------------------------
// F293: a lost device always ends in a drawing game. The browser may never send `webglcontextrestored`, and a reload
// the engine asked for (F189) may never happen (the iOS webview kept the page): the game stood paused on its last
// frame, the dim of a window, until a relaunch. `LOSS_RECOVER_MS` after a loss with no restore, the renderer builds a
// new application itself.
// ---------------------------------------------------------------------------

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/**
 * Yields the microtask queue, so a promise chain inside the renderer can finish.
 *
 * @param times - How many microtasks to wait.
 */
async function tick(times = 20): Promise<void> {
  for (let index = 0; index < times; index += 1) await Promise.resolve();
}

/**
 * Starts a renderer of a kind, its page timers faked from then on.
 *
 * @param kind - The backend.
 * @returns The running mock.
 */
async function started(kind: "webgpu" | "webgl"): Promise<MockRenderer> {
  const mock = createMockRenderer({ kind });

  await mock.start();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

  return mock;
}

/**
 * Whether the game is paused for the device now: a push of `device-lost` with no pop after it.
 *
 * @param mock - The mock renderer.
 * @returns True while paused.
 */
function pausedForDevice(mock: MockRenderer): boolean {
  const last = mock.pauses.findLast(entry => entry.reason === "device-lost");

  return last?.action === "push";
}

describe("a loss with no restore (F293)", () => {
  // Bug: the reload of F189 does not happen in the iOS webview, and the game stands paused on its last frame for good.
  it.each([
    "webgpu",
    "webgl"
  ] as const)("builds a new %s application when the page did not leave after the reload", async kind => {
    const reload = vi.fn();

    vi.stubGlobal("location", { reload });

    const mock = await started(kind);

    mock.ctx.state.sync.release.freed.add({} as never);

    if (kind === "webgpu") mock.pixi.last().lose("unknown");
    else mock.pixi.last().canvas.dispatch("webglcontextlost", { preventDefault: () => undefined });

    await tick();

    expect(reload).toHaveBeenCalledTimes(1);
    expect(mock.api.host.ready()).toBe(false);

    vi.advanceTimersByTime(LOSS_RECOVER_MS - 1);
    await tick();
    expect(mock.pixi.applications).toHaveLength(1);

    vi.advanceTimersByTime(1);
    await tick();

    expect(mock.pixi.applications).toHaveLength(2);
    expect(mock.api.host.ready()).toBe(true);
    expect(pausedForDevice(mock)).toBe(false);
  });

  // Bug: the browser never gives the WebGL context back, and the game stays paused for good.
  it("builds a new application when the WebGL context never comes back", async () => {
    const mock = await started("webgl");

    mock.pixi.last().canvas.dispatch("webglcontextlost", { preventDefault: () => undefined });
    await tick();
    expect(pausedForDevice(mock)).toBe(true);

    vi.advanceTimersByTime(LOSS_RECOVER_MS);
    await tick();

    expect(mock.pixi.applications).toHaveLength(2);
    expect(mock.api.host.ready()).toBe(true);
    expect(pausedForDevice(mock)).toBe(false);
  });

  // Bug: the recovery fires after a restore that landed, and replaces a drawing application.
  it.each([
    "webgpu",
    "webgl"
  ] as const)("builds nothing more once a %s restore landed in time", async kind => {
    const mock = await started(kind);

    if (kind === "webgpu") {
      mock.pixi.last().lose("unknown");
    } else {
      mock.pixi.last().canvas.dispatch("webglcontextlost", { preventDefault: () => undefined });
      mock.pixi.last().canvas.dispatch("webglcontextrestored");
    }

    await tick();

    const made = mock.pixi.applications.length;

    expect(mock.api.host.ready()).toBe(true);

    vi.advanceTimersByTime(LOSS_RECOVER_MS * 2);
    await tick();

    expect(mock.pixi.applications).toHaveLength(made);
    expect(mock.api.host.ready()).toBe(true);
  });

  // Bug: a stop during the wait leaves a timer that builds an application for a plugin that is down.
  it("builds nothing after the renderer stopped", async () => {
    const mock = await started("webgl");

    mock.pixi.last().canvas.dispatch("webglcontextlost", { preventDefault: () => undefined });
    await tick();
    await mock.stop();

    vi.advanceTimersByTime(LOSS_RECOVER_MS);
    await tick();

    expect(mock.pixi.applications).toHaveLength(1);
  });
});
