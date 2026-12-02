import { describe, expect, it, vi } from "vitest";
import { coreConfig, createCore } from "../../../../config";
import { lifecyclePlugin } from "../../../lifecycle";
import { timePlugin } from "../../../time";
import { fakeClock } from "../../fake";
import { clockPlugin } from "../../index";
import type { Elapsed, FakeClock } from "../../types";

// ---------------------------------------------------------------------------
// Integration test: clock on a bare framework (the engine defaults are not built yet), with the
// pause stack it hooks (F169) and the time plugin under it
// ---------------------------------------------------------------------------

const plugins = [timePlugin, lifecyclePlugin, clockPlugin];

const bare = createCore(coreConfig, { plugins: [] });

const createTestApp = (clock: FakeClock = fakeClock(1000)) => {
  const app = bare.createApp({
    plugins,
    pluginConfigs: { clock: { source: clock } }
  });

  return { app, clock };
};

describe("clock plugin integration", () => {
  it("exposes the API on the app", async () => {
    const { app } = createTestApp();
    await app.start();

    expect(app.clock.now()).toBe(1000);
    expect(app.clock.dueAt()).toBeUndefined();

    await app.stop();
  });

  it("schedules a moment and delivers elapsed once when it arrives", async () => {
    const { app, clock } = createTestApp();
    const received: Elapsed[] = [];
    await app.start();

    app.clock.onElapsed(input => received.push(input));
    app.clock.scheduleAt(app.clock.now() + 60_000);
    clock.advance(59_999);
    expect(received).toEqual([]);

    clock.advance(1);
    expect(received).toEqual([{ now: 61_000 }]);
    expect(app.clock.dueAt()).toBeUndefined();

    await app.stop();
  });

  it("delivers elapsed on poke, as a resume from background does", async () => {
    const { app, clock } = createTestApp();
    const received: Elapsed[] = [];
    await app.start();

    app.clock.onElapsed(input => received.push(input));
    clock.advance(30_000);
    app.clock.poke();

    expect(received).toEqual([{ now: 31_000 }]);

    await app.stop();
  });

  it("clears the pending timer on stop", async () => {
    const { app, clock } = createTestApp();
    const clearTimer = vi.spyOn(clock, "clearTimer");
    const listener = vi.fn();
    await app.start();

    app.clock.onElapsed(listener);
    app.clock.scheduleAt(5000);
    await app.stop();
    clock.advance(10_000);

    expect(clearTimer).toHaveBeenCalledTimes(1);
    expect(listener).not.toHaveBeenCalled();
  });

  it("stops cleanly when no timer was ever scheduled", async () => {
    const { app } = createTestApp();
    await app.start();

    await expect(app.stop()).resolves.toBeUndefined();
  });

  it("keeps two apps and their sources apart", async () => {
    const first = createTestApp(fakeClock(1000));
    const second = createTestApp(fakeClock(5000));
    await first.app.start();
    await second.app.start();

    first.clock.advance(1000);

    expect(first.app.clock.now()).toBe(2000);
    expect(second.app.clock.now()).toBe(5000);

    await first.app.stop();
    await second.app.stop();
  });

  it("uses the system source when no source is configured", () => {
    const app = bare.createApp({ plugins });

    expect(Number.isInteger(app.clock.now())).toBe(true);
  });

  describe("types", () => {
    it("rejects a source that is not a ClockSource", () => {
      const app = bare.createApp({
        plugins,
        // @ts-expect-error -- source must implement now/setTimer/clearTimer
        pluginConfigs: { clock: { source: { now: () => 0 } } }
      });

      expect(app.clock.now()).toBe(0);
    });
  });
});
