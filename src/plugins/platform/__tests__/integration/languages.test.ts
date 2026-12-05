/* eslint-disable unicorn/no-null -- the shell's fields are JSON-shaped: a list it has not filled yet is `null`. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp, screen } from "../../../../index";
import { platformPlugin } from "../../index";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("app.platform.languages()", () => {
  it("answers with the list of pluginConfigs.platform.languages", async () => {
    const app = createApp({
      plugins: [...screen, platformPlugin],
      pluginConfigs: { platform: { languages: ["ru-UA", "uk-UA", "en-US"] } }
    });

    await app.start();

    expect(app.platform.languages()).toEqual(["ru-UA", "uk-UA", "en-US"]);

    await app.stop();
  });

  // Bug: `onStart` drops the promise of the wait, so the first node reads an empty list.
  it("has the shell's list on the first read after start", async () => {
    const shell: { version: 1; languages: string[] | null; ready: Promise<void> | undefined } = {
      version: 1,
      languages: null,
      ready: undefined
    };

    // The shell answers a macrotask after the page started, as a native bridge does.
    shell.ready = new Promise(resolve => {
      setTimeout(() => {
        shell.languages = ["uk-UA", "en-US"];
        resolve();
      }, 5);
    });
    vi.stubGlobal("__MOKU_NATIVE__", shell);

    const app = createApp({ plugins: [...screen, platformPlugin] });

    await app.start();

    expect(app.platform.languages()).toEqual(["uk-UA", "en-US"]);

    await app.stop();
  });
});
