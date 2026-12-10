/* eslint-disable unicorn/no-null -- the shell's fields are JSON-shaped: a list it has not filled yet is `null`. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { unlistedShell } from "../../languages";
import { createMockPlatform } from "./mock-platform";

/**
 * Plays the native shell on the global.
 *
 * @param languages - What its `languages` field holds.
 * @param version - Its contract version.
 * @returns The shell, to fill in later as native does.
 */
function stubShell(languages: unknown, version = 1): { version: number; languages: unknown } {
  const shell = { version, languages };

  vi.stubGlobal("__MOKU_NATIVE__", shell);

  return shell;
}

/** The language fields of a page's `navigator`. */
type PageLanguages = { languages?: readonly string[]; language?: string };

/**
 * Plays a page: a `document`, and a `navigator` with these language fields.
 *
 * @param fields - The language fields of the page's `navigator`.
 */
function stubPage(fields: PageLanguages): void {
  vi.stubGlobal("document", {});
  vi.stubGlobal("navigator", fields);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("languages: the config list", () => {
  it("comes back cleaned and in order, and beats a shell and a page", () => {
    stubShell(["de-DE"]);
    stubPage({ languages: ["fr-FR"], language: "fr-FR" });

    const mock = createMockPlatform({ config: { languages: ["ru-UA", "", "ru-ua", "en-US"] } });

    expect(mock.api.languages()).toEqual(["ru-UA", "en-US"]);
  });

  // Bug: the length is checked before the cleaning, so a list of nothing hides the shell.
  it.each([
    { listed: "no entry", languages: [] },
    { listed: "only an empty entry", languages: [""] }
  ])("falls through to the next source when it lists $listed", ({ languages }) => {
    stubShell(["de-DE"]);

    const mock = createMockPlatform({ config: { languages } });

    expect(mock.api.languages()).toEqual(["de-DE"]);
  });
});

describe("languages: the shell's list", () => {
  it("beats the page's navigator and keeps only strings, each once whatever its case", () => {
    stubShell(["uk-UA", 7, null, "", "UK-ua", "en"]);
    stubPage({ languages: ["fr-FR"], language: "fr-FR" });

    expect(createMockPlatform().api.languages()).toEqual(["uk-UA", "en"]);
  });

  it.each([
    { shell: "of another version", languages: ["de-DE"], version: 2 },
    { shell: "with a null list", languages: null, version: 1 },
    { shell: "with a list that is no array", languages: "de-DE", version: 1 },
    { shell: "with a list without a string", languages: [7, null], version: 1 }
  ])("is passed over for a shell $shell", ({ languages, version }) => {
    stubShell(languages, version);
    stubPage({ languages: ["fr-FR"], language: "fr-FR" });

    expect(createMockPlatform().api.languages()).toEqual(["fr-FR"]);
  });
});

describe("languages: the iOS shell", () => {
  // Guard (green before the E24 change, written so it stays so): iOS now composes the shell, whose shape has
  // `ready` and no `languages`. A start that waited for it would delay every iPhone launch by 500 ms.
  it("has no list, so languages fall through to the page and a start waits for nothing", () => {
    vi.stubGlobal("__MOKU_NATIVE__", {
      version: 1,
      platform: "ios",
      build: "debug-1",
      device: { model: "iPhone15,2", manufacturer: "Apple", sdk: 18, ramGb: 6 },
      ready: Promise.resolve()
    });
    stubPage({ languages: ["uk-UA", "en-US"], language: "uk-UA" });

    const mock = createMockPlatform();

    expect(mock.api.languages()).toEqual(["uk-UA", "en-US"]);
    expect(unlistedShell(mock.ctx.config)).toBeUndefined();
  });
});

describe("languages: the page", () => {
  it("answers with navigator.languages, in their order", () => {
    stubPage({ languages: ["ru-UA", "uk-UA", "en-US"], language: "ru-UA" });

    expect(createMockPlatform().api.languages()).toEqual(["ru-UA", "uk-UA", "en-US"]);
  });

  it("answers with navigator.language when navigator.languages is empty", () => {
    stubPage({ languages: [], language: "ru-UA" });

    expect(createMockPlatform().api.languages()).toEqual(["ru-UA"]);
  });

  it("answers an empty list when the navigator names no language", () => {
    stubPage({ language: "" });

    expect(createMockPlatform().api.languages()).toEqual([]);
  });

  // Bug: Node reports the host machine's locale on `navigator`, so a headless app depends on it.
  it("does not read navigator without a document", () => {
    const read = vi.fn(() => "ru-RU");

    vi.stubGlobal("document", undefined);
    vi.stubGlobal("navigator", {
      get languages() {
        return [read()];
      },
      get language() {
        return read();
      }
    });

    expect(createMockPlatform().api.languages()).toEqual([]);
    expect(read).not.toHaveBeenCalled();
  });
});

describe("languages: every call", () => {
  it("returns a new array, never the config's own", () => {
    const languages = ["en-US"];
    const mock = createMockPlatform({ config: { languages } });
    const first = mock.api.languages();

    expect(first).not.toBe(languages);
    expect(mock.api.languages()).not.toBe(first);
    expect(mock.api.languages()).toEqual(["en-US"]);
  });

  it("sees a shell list filled after the first call", () => {
    const shell = stubShell(null);
    const mock = createMockPlatform();

    expect(mock.api.languages()).toEqual([]);

    shell.languages = ["ru-UA"];

    expect(mock.api.languages()).toEqual(["ru-UA"]);
  });
});
