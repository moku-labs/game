import { afterEach, describe, expect, it, vi } from "vitest";
import type { PlatformProvider } from "../../types";
import { createFakeProvider } from "../fake-provider";
import { createMockPlatform, type MockPlatform } from "./mock-platform";

/** A player id, the text a Settings screen copies; it must never reach the log. */
const PLAYER_ID = "7f3kQ2xLm9PbR4tVw8Yz1A";

/** A letter whose body carries the player id; the URL must never reach the log. */
const LETTER = `mailto:help@kitto.studio?body=${PLAYER_ID}`;

/** The privacy page of a Settings screen. */
const PRIVACY = "https://kitto.studio/en/privacy/";

/**
 * A provider of a game whose bridge has no `open` and no `copy`, as `fromSystem` builds one for a
 * game that names neither `opener` nor `clipboard`.
 *
 * @returns The provider, six methods.
 */
function bareProvider(): PlatformProvider {
  const { provider } = createFakeProvider();

  return {
    onPause: provider.onPause,
    onResume: provider.onResume,
    onBack: provider.onBack,
    haptic: provider.haptic,
    keepAwake: provider.keepAwake,
    exit: provider.exit
  };
}

/**
 * Plays the page: `window.open` as a spy.
 *
 * @returns The spy.
 */
function stubOpen(): ReturnType<typeof vi.fn> {
  const open = vi.fn();

  vi.stubGlobal("open", open);

  return open;
}

/**
 * Plays the page's clipboard: `navigator.clipboard.writeText` as a spy.
 *
 * @param writeText - What the write does.
 * @returns The spy.
 */
function stubClipboard(writeText: (text: string) => Promise<void>): ReturnType<typeof vi.fn> {
  const write = vi.fn(writeText);

  vi.stubGlobal("navigator", { clipboard: { writeText: write } });

  return write;
}

/**
 * Everything the log was given, as one string, to check that nothing secret reached it.
 *
 * @param mock - The mock plugin.
 * @returns The JSON of every log call.
 */
function logged(mock: MockPlatform): string {
  const calls = [mock.log.debug, mock.log.info, mock.log.warn, mock.log.error].flatMap(
    spy => vi.mocked(spy).mock.calls
  );

  return JSON.stringify(calls, (_key, value: unknown) =>
    value instanceof Error ? `${value.name}: ${value.message}\n${value.stack}` : value
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("open — the scheme guard", () => {
  it.each([
    // eslint-disable-next-line sonarjs/no-clear-text-protocols -- the test proves http is refused.
    ["http://kitto.studio/", "http:"],
    ["tel:+100", "tel:"],
    ["javascript:alert(1)", "javascript:"],
    [" javascript:alert(1)", "javascript:"],
    ["java\nscript:alert(1)", "javascript:"],
    ["file:///etc/passwd", "file:"],
    ["data:text/html,hi", "data:"],
    ["not a url", "unknown"],
    ["", "unknown"]
  ])("opens nothing for %j and warns once with the scheme %s only", (url, scheme) => {
    const mock = createMockPlatform();
    const open = stubOpen();

    mock.api.open(url);

    expect(mock.fake.provider.open).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    expect(mock.log.warn).toHaveBeenCalledExactlyOnceWith("platform: open refuses the url", {
      scheme
    });
  });

  it("never logs a refused URL that carries the player id", () => {
    const mock = createMockPlatform();

    mock.api.open(`http://kitto.studio/?id=${PLAYER_ID}`);

    expect(logged(mock)).not.toContain(PLAYER_ID);
  });
});

describe("open — through the provider", () => {
  it.each([PRIVACY, LETTER])("hands %s to the provider and not to the page", url => {
    const mock = createMockPlatform();
    const open = stubOpen();

    mock.api.open(url);

    expect(mock.fake.provider.open).toHaveBeenCalledExactlyOnceWith(url);
    expect(open).not.toHaveBeenCalled();
    expect(mock.log.warn).not.toHaveBeenCalled();
  });

  it("logs a provider open that throws with the scheme only, and never throws itself", () => {
    const mock = createMockPlatform();

    mock.fake.provider.open.mockImplementation(() => {
      throw new Error(`x ${LETTER}`);
    });

    expect(() => mock.api.open(LETTER)).not.toThrow();
    expect(mock.log.error).toHaveBeenCalledExactlyOnceWith(
      "platform: the provider failed",
      { method: "open", scheme: "mailto:" },
      expect.any(Error)
    );
    expect(logged(mock)).not.toContain(PLAYER_ID);
  });

  it("logs an Error that keeps the name and the frames of the throw and withholds its message", () => {
    const mock = createMockPlatform();

    mock.fake.provider.open.mockImplementation(function throwsAtTheProvider() {
      const thrown = new RangeError(`x ${LETTER}`);

      throw thrown;
    });

    mock.api.open(LETTER);

    const error = vi.mocked(mock.log.error).mock.calls[0]?.[2] as Error;

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("RangeError");
    expect(error.message).toBe("message withheld: it may quote the url or the text");
    expect(error.stack).toContain("RangeError: message withheld");
    expect(error.stack).toContain("throwsAtTheProvider");
    expect(error.stack).not.toContain(PLAYER_ID);
  });

  it("drops a stack header that went stale after the message changed", () => {
    const mock = createMockPlatform();

    mock.fake.provider.open.mockImplementation(() => {
      const thrown = new Error(`x ${LETTER}`);

      expect(thrown.stack).toContain(PLAYER_ID);
      thrown.message = "wrapped";

      throw thrown;
    });

    mock.api.open(LETTER);

    const error = vi.mocked(mock.log.error).mock.calls[0]?.[2] as Error;

    expect(error.stack).not.toContain(PLAYER_ID);
    expect(error.stack?.split("\n")[0]).toBe(
      "Error: message withheld: it may quote the url or the text"
    );
  });

  it("keeps the frames of a JavaScriptCore stack, which has no header", () => {
    const mock = createMockPlatform();

    mock.fake.provider.open.mockImplementation(() => {
      const thrown = new TypeError(`x ${LETTER}`);

      thrown.stack = `openInPage@https://game.test/main.js:1:234\nglobal code@https://game.test/main.js:9:12\n${LETTER}`;

      throw thrown;
    });

    mock.api.open(LETTER);

    const error = vi.mocked(mock.log.error).mock.calls[0]?.[2] as Error;

    expect(error.stack).toBe(
      "TypeError: message withheld: it may quote the url or the text\n" +
        "openInPage@https://game.test/main.js:1:234\n" +
        "global code@https://game.test/main.js:9:12"
    );
  });

  it("withholds the message of a value that is no Error", () => {
    const mock = createMockPlatform();

    mock.fake.provider.open.mockImplementation(() => {
      throw LETTER;
    });

    mock.api.open(LETTER);

    const error = vi.mocked(mock.log.error).mock.calls[0]?.[2] as Error;

    expect(error.message).toBe("message withheld: it may quote the url or the text");
    expect(logged(mock)).not.toContain(PLAYER_ID);
  });
});

describe("open — through the page", () => {
  it("opens https in a new tab with no handle back to the game", () => {
    const mock = createMockPlatform({ provider: false });
    const open = stubOpen();

    mock.api.open(PRIVACY);

    expect(open).toHaveBeenCalledExactlyOnceWith(PRIVACY, "_blank", "noopener,noreferrer");
  });

  it("opens mailto in the same window, which hands the letter to the mail app", () => {
    const mock = createMockPlatform({ provider: false });
    const open = stubOpen();

    mock.api.open(LETTER);

    expect(open).toHaveBeenCalledExactlyOnceWith(LETTER, "_self");
  });

  it("lets an upper-case scheme through and forwards the parsed href", () => {
    const mock = createMockPlatform({ provider: false });
    const open = stubOpen();

    mock.api.open("HTTPS://kitto.studio/");
    mock.api.open("MAILTO:support@kitto.studio");

    expect(open).toHaveBeenNthCalledWith(
      1,
      "https://kitto.studio/",
      "_blank",
      "noopener,noreferrer"
    );
    expect(open).toHaveBeenNthCalledWith(2, "mailto:support@kitto.studio", "_self");
  });

  it("opens through the page when the provider has no open", () => {
    const mock = createMockPlatform({ config: { provider: bareProvider() } });
    const open = stubOpen();

    mock.api.open(PRIVACY);

    expect(open).toHaveBeenCalledOnce();
  });

  it("logs a page open that throws with the scheme only, and never throws", () => {
    const mock = createMockPlatform({ provider: false });

    vi.stubGlobal(
      "open",
      vi.fn(() => {
        throw new Error(`blocked ${LETTER}`);
      })
    );

    expect(() => mock.api.open(LETTER)).not.toThrow();
    expect(mock.log.error).toHaveBeenCalledExactlyOnceWith(
      "platform: open failed",
      { scheme: "mailto:" },
      expect.any(Error)
    );
    expect(logged(mock)).not.toContain(PLAYER_ID);
  });

  it("only logs headless, with no provider and no page", () => {
    const mock = createMockPlatform({ provider: false });

    mock.api.open(PRIVACY);

    expect(mock.log.info).toHaveBeenCalledExactlyOnceWith("platform: nothing opens urls here");
    expect(mock.log.warn).not.toHaveBeenCalled();
  });
});

describe("the native shell without opener or clipboard", () => {
  it("warns once to name opener, and still opens through the page", () => {
    const mock = createMockPlatform({ config: { provider: bareProvider() } });
    const open = stubOpen();

    vi.stubGlobal("__TAURI_INTERNALS__", {});
    mock.api.open(PRIVACY);
    mock.api.open(PRIVACY);

    expect(mock.log.warn).toHaveBeenCalledExactlyOnceWith("platform:native-fallback", {
      plugin: "opener"
    });
    expect(open).toHaveBeenCalledTimes(2);
  });

  it("warns once to name clipboard, and still copies through the page", async () => {
    const mock = createMockPlatform({ config: { provider: bareProvider() } });
    const write = stubClipboard(async () => undefined);

    vi.stubGlobal("__TAURI_INTERNALS__", {});
    await mock.api.copy(PLAYER_ID);
    await mock.api.copy(PLAYER_ID);

    expect(mock.log.warn).toHaveBeenCalledExactlyOnceWith("platform:native-fallback", {
      plugin: "clipboard"
    });
    expect(write).toHaveBeenCalledTimes(2);
    expect(logged(mock)).not.toContain(PLAYER_ID);
  });

  it("does not warn in a web page", async () => {
    const mock = createMockPlatform({ config: { provider: bareProvider() } });

    stubOpen();
    stubClipboard(async () => undefined);
    mock.api.open(PRIVACY);
    await mock.api.copy(PLAYER_ID);

    expect(mock.log.warn).not.toHaveBeenCalled();
  });

  it("does not warn when the provider has open and copy", async () => {
    const mock = createMockPlatform();

    vi.stubGlobal("__TAURI_INTERNALS__", {});
    mock.api.open(PRIVACY);
    await mock.api.copy(PLAYER_ID);

    expect(mock.log.warn).not.toHaveBeenCalled();
  });
});

describe("copy — through the provider", () => {
  it("answers true when the provider put the text on the clipboard", async () => {
    const mock = createMockPlatform();
    const write = stubClipboard(async () => undefined);

    await expect(mock.api.copy(PLAYER_ID)).resolves.toBe(true);
    expect(mock.fake.provider.copy).toHaveBeenCalledExactlyOnceWith(PLAYER_ID);
    expect(write).not.toHaveBeenCalled();
  });

  it("answers false when the provider says no", async () => {
    const mock = createMockPlatform();

    mock.fake.provider.copy.mockResolvedValueOnce(false);

    await expect(mock.api.copy(PLAYER_ID)).resolves.toBe(false);
  });

  it.each([
    [
      "throws",
      (): Promise<boolean> => {
        throw new Error(`no clipboard for ${PLAYER_ID}`);
      }
    ],
    ["rejects", (): Promise<boolean> => Promise.reject(new Error(`denied ${PLAYER_ID}`))]
  ])("answers false, never rejects and logs no text when the provider %s", async (_how, copy) => {
    const mock = createMockPlatform();

    mock.fake.provider.copy.mockImplementationOnce(copy);

    await expect(mock.api.copy(PLAYER_ID)).resolves.toBe(false);
    expect(mock.log.error).toHaveBeenCalledExactlyOnceWith(
      "platform: the provider failed",
      { method: "copy" },
      expect.any(Error)
    );
    expect(logged(mock)).not.toContain(PLAYER_ID);
  });
});

describe("copy — through the page", () => {
  it("answers true once navigator.clipboard took the text", async () => {
    const mock = createMockPlatform({ config: { provider: bareProvider() } });
    const write = stubClipboard(async () => undefined);

    await expect(mock.api.copy(PLAYER_ID)).resolves.toBe(true);
    expect(write).toHaveBeenCalledExactlyOnceWith(PLAYER_ID);
  });

  it("answers false and warns the error name when the browser refuses the copy", async () => {
    const mock = createMockPlatform({ provider: false });

    stubClipboard(() =>
      Promise.reject(new DOMException(`no activation for ${PLAYER_ID}`, "NotAllowedError"))
    );

    await expect(mock.api.copy(PLAYER_ID)).resolves.toBe(false);
    expect(mock.log.warn).toHaveBeenCalledExactlyOnceWith("platform: copy was refused", {
      name: "NotAllowedError"
    });
    expect(logged(mock)).not.toContain(PLAYER_ID);
  });

  it("answers false with no clipboard at all", async () => {
    const mock = createMockPlatform({ provider: false });

    vi.stubGlobal("navigator", {});

    await expect(mock.api.copy(PLAYER_ID)).resolves.toBe(false);

    vi.stubGlobal("navigator", undefined);

    await expect(mock.api.copy(PLAYER_ID)).resolves.toBe(false);
  });
});
