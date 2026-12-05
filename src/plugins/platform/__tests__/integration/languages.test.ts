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
    const answer = Promise.withResolvers<void>();
    const shell: { version: 1; languages: string[] | null; ready: Promise<void> } = {
      version: 1,
      languages: null,
      ready: answer.promise
    };

    vi.stubGlobal("__MOKU_NATIVE__", shell);

    const app = createApp({ plugins: [...screen, platformPlugin] });
    let started = false;
    const starting = app.start().then(() => {
      started = true;
    });

    // A macrotask passes before the shell answers, as with a native bridge.
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(started).toBe(false);

    shell.languages = ["uk-UA", "en-US"];
    answer.resolve();
    await starting;

    expect(app.platform.languages()).toEqual(["uk-UA", "en-US"]);

    await app.stop();
  });
});
