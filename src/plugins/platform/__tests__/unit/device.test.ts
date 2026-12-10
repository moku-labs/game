/* eslint-disable unicorn/no-null -- the device fields are JSON-shaped: a value no source gave is `null`. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMockPlatform } from "./mock-platform";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("device(): what a game gets", () => {
  // Bug: the same mutable object is handed out, or an internal field (`modelFrom`) leaks to a game.
  it("returns a new frozen object with exactly model and ramGb", () => {
    vi.stubGlobal("__MOKU_NATIVE__", { version: 1, device: { model: "SM-A266B", ramGb: 6 } });

    const mock = createMockPlatform();
    const first = mock.api.device();

    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.keys(first)).toEqual(["model", "ramGb"]);
    expect(mock.api.device()).not.toBe(first);
    expect(mock.api.device()).toStrictEqual(first);
  });

  it("answers null and null headless, with no shell", () => {
    expect(createMockPlatform().api.device()).toStrictEqual({ model: null, ramGb: null });
  });
});
