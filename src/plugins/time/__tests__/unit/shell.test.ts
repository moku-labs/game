import { afterEach, describe, expect, it, vi } from "vitest";
import { shellOfVersionOne } from "../../shell";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("shellOfVersionOne", () => {
  it("takes the iOS shell, which has no display: a display check here would lose the iPhone's device", () => {
    const ios = { version: 1, platform: "ios", build: {}, device: {}, ready: Promise.resolve() };
    vi.stubGlobal("__MOKU_NATIVE__", ios);

    expect(shellOfVersionOne()).toBe(ios);
  });

  it("refuses a shell of another contract version, whose fields may mean something else", () => {
    vi.stubGlobal("__MOKU_NATIVE__", { version: 2, device: { model: "x" } });

    expect(shellOfVersionOne()).toBeUndefined();
  });

  it("is undefined on a browser page and for a global that is not an object", () => {
    expect(shellOfVersionOne()).toBeUndefined();

    vi.stubGlobal("__MOKU_NATIVE__", 1);
    expect(shellOfVersionOne()).toBeUndefined();
  });

  it("reads the global on every call, so a shell set after the first call is seen", () => {
    expect(shellOfVersionOne()).toBeUndefined();

    const shell = { version: 1 };
    vi.stubGlobal("__MOKU_NATIVE__", shell);

    expect(shellOfVersionOne()).toBe(shell);
  });
});
