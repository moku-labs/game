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
  it("builds nothing more once a WebGL context came back in time", async () => {
    const mock = await started("webgl");

    mock.pixi.last().canvas.dispatch("webglcontextlost", { preventDefault: () => undefined });
    mock.pixi.last().canvas.dispatch("webglcontextrestored");
    await tick();

    expect(mock.api.host.ready()).toBe(true);

    vi.advanceTimersByTime(LOSS_RECOVER_MS * 2);
    await tick();

    expect(mock.pixi.applications).toHaveLength(1);
    expect(mock.api.host.ready()).toBe(true);
  });

  // Bug: the timer of an earlier loss rebuilds in the middle of a later one, before that one had its own wait.
  it("keeps the deadline of the later loss when an earlier timer is still pending", async () => {
    const mock = await started("webgl");
    const canvas = mock.pixi.last().canvas;

    canvas.dispatch("webglcontextlost", { preventDefault: () => undefined });
    canvas.dispatch("webglcontextrestored");
    await tick();
    vi.advanceTimersByTime(LOSS_RECOVER_MS / 2);
    canvas.dispatch("webglcontextlost", { preventDefault: () => undefined });
    await tick();

    // The first loss's timer fires here: the second loss waits on.
    vi.advanceTimersByTime(LOSS_RECOVER_MS / 2);
    await tick();
    expect(mock.pixi.applications).toHaveLength(1);
    expect(pausedForDevice(mock)).toBe(true);

    vi.advanceTimersByTime(LOSS_RECOVER_MS / 2);
    await tick();
    expect(mock.pixi.applications).toHaveLength(2);
    expect(pausedForDevice(mock)).toBe(false);
  });

  // Bug: the old canvas gives its context back while the deadline builds the new application: the game drew with no
  // tree on it (the rebuild of the new application never ran).
  it("ignores a context restored on the old canvas while the deadline rebuilds", async () => {
    const mock = await started("webgl");
    const old = mock.pixi.last();

    old.canvas.dispatch("webglcontextlost", { preventDefault: () => undefined });
    await tick();
    vi.advanceTimersByTime(LOSS_RECOVER_MS);

    for (let turn = 0; turn < 50 && mock.pixi.applications.length < 2; turn += 1) {
      await Promise.resolve();
    }

    old.canvas.dispatch("webglcontextrestored");
    await tick();

    expect(mock.api.host.ready()).toBe(true);
    expect(mock.modules.sync.root()).toBeDefined();
    expect(mock.pauses.filter(entry => entry.action === "pop")).toHaveLength(1);
  });

  // Bug: the new device of a restore was lost before the restore ended: the loss was ignored and the game drew on a
  // dead device for good.
  it("builds again when the new WebGPU device is lost before its restore ended", async () => {
    const mock = await started("webgpu");

    mock.pixi.last().lose("unknown");

    // The new application's device exists once its `init` ran; it is lost before the restore ends.
    const initialised = (): boolean =>
      mock.pixi.applications.length === 2 && mock.pixi.last().renderer !== undefined;

    for (let turn = 0; turn < 50 && !initialised(); turn += 1) await Promise.resolve();

    mock.pixi.last().lose("unknown");
    await tick();

    expect(mock.api.host.ready()).toBe(false);
    expect(pausedForDevice(mock)).toBe(true);

    vi.advanceTimersByTime(LOSS_RECOVER_MS);
    await tick();

    expect(mock.pixi.applications).toHaveLength(3);
    expect(mock.api.host.ready()).toBe(true);
    expect(pausedForDevice(mock)).toBe(false);
  });

  // Bug: the game was torn down while the deadline built the new application: it stayed alive, with its canvas and
  // device, for a plugin that is down.
  it("destroys the application the deadline built when the renderer stopped meanwhile", async () => {
    const mock = await started("webgl");

    mock.pixi.last().canvas.dispatch("webglcontextlost", { preventDefault: () => undefined });
    await tick();
    vi.advanceTimersByTime(LOSS_RECOVER_MS);
    await mock.stop();
    await tick();

    expect(mock.pixi.applications).toHaveLength(2);
    expect(mock.pixi.last().destroyed).toBe(true);
    expect(mock.api.host.ready()).toBe(false);
  });

  // Bug: the build at the deadline threw (the browser refused the device while its GPU process recovered): the error
  // was logged and the game stayed paused for good.
  it("tries the build again at the next deadline when it threw", async () => {
    const mock = await started("webgl");
    let throws = 1;

    mock.ctx.state.host.onLoss.push(() => {
      if (throws > 0) {
        throws -= 1;
        throw new Error("fake: no device yet");
      }
    });
    mock.pixi.last().canvas.dispatch("webglcontextlost", { preventDefault: () => undefined });
    await tick();

    vi.advanceTimersByTime(LOSS_RECOVER_MS);
    await tick();
    expect(mock.pixi.applications).toHaveLength(1);
    expect(pausedForDevice(mock)).toBe(true);

    vi.advanceTimersByTime(LOSS_RECOVER_MS);
    await tick();
    expect(mock.pixi.applications).toHaveLength(2);
    expect(mock.api.host.ready()).toBe(true);
    expect(pausedForDevice(mock)).toBe(false);
  });

  // Bug: a build that always throws is tried at every deadline for as long as the page lives.
  it("gives up after a bounded number of builds that threw", async () => {
    const mock = await started("webgl");
    const onLoss = vi.fn(() => {
      throw new Error("fake: no device");
    });

    mock.ctx.state.host.onLoss.push(onLoss);
    mock.pixi.last().canvas.dispatch("webglcontextlost", { preventDefault: () => undefined });
    await tick();

    for (let turn = 0; turn < 6; turn += 1) {
      vi.advanceTimersByTime(LOSS_RECOVER_MS);
      await tick();
    }

    expect(onLoss).toHaveBeenCalledTimes(3);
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
