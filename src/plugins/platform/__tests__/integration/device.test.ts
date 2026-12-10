/* eslint-disable unicorn/no-null -- the device fields are JSON-shaped: a value no source gave is `null`. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp, screen } from "../../../../index";
import { platformPlugin } from "../../index";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("app.platform.device()", () => {
  // Bug: the method is not on the real app, or reads the shell before the app started (a start that
  // stubbed nothing answers null) instead of the global of the moment.
  it("answers the native shell's model and RAM on a real app, before and after start", async () => {
    vi.stubGlobal("__MOKU_NATIVE__", {
      version: 1,
      platform: "ios",
      build: "debug-1",
      device: { model: "iPhone15,2", manufacturer: "Apple", sdk: 18, ramGb: 6 },
      ready: Promise.resolve()
    });

    const app = createApp({ plugins: [...screen, platformPlugin] });

    expect(app.platform.device()).toEqual({ model: "iPhone15,2", ramGb: 6 });

    await app.start();

    expect(app.platform.device()).toEqual({ model: "iPhone15,2", ramGb: 6 });

    await app.stop();
  });

  it("answers null and null headless, with no shell and no provider", async () => {
    const app = createApp({ plugins: [...screen, platformPlugin] });

    await app.start();

    expect(app.platform.device()).toEqual({ model: null, ramGb: null });

    await app.stop();
  });
});
