/* eslint-disable unicorn/no-null -- the device fields are JSON-shaped: a value no source gave is `null`. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { readDevice } from "../../device";

const ANDROID_UA =
  "Mozilla/5.0 (Linux; Android 15; SM-A266B Build/AP3A.240905.015; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.6778.135 Mobile Safari/537.36";

const IPHONE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

/**
 * Plays the native shell on the global.
 *
 * @param shell - What the global holds.
 * @returns The same object, to fill in later as native does.
 */
function stubShell<Shell extends object>(shell: Shell): Shell {
  vi.stubGlobal("__MOKU_NATIVE__", shell);

  return shell;
}

/**
 * Plays a page's `navigator`.
 *
 * @param fields - What the `navigator` holds.
 * @param fields.userAgent - Its user agent.
 * @param fields.deviceMemory - Chrome's coarse RAM.
 */
function stubNavigator(fields: { userAgent?: unknown; deviceMemory?: unknown }): void {
  vi.stubGlobal("navigator", fields);
}

/**
 * Reads the device the way a game's `device()` answers it: the model and the RAM, no sources.
 *
 * @returns The model and the RAM.
 */
function deviceOf(): { model: string | null; ramGb: number | null } {
  const { model, ramGb } = readDevice();

  return { model, ramGb };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("device: the native shell answers first", () => {
  // Bug: the model is upper-cased or dash-joined like the old perf log did, or an iPhone reads null.
  it("takes the shell's model and installed RAM as they are, case kept", () => {
    stubShell({ version: 1, device: { model: "iPhone15,2", ramGb: 6 } });
    stubNavigator({ userAgent: ANDROID_UA, deviceMemory: 4 });

    expect(deviceOf()).toEqual({ model: "iPhone15,2", ramGb: 6 });
  });

  // Bug: the lookup requires `display` like `time` does, so an iPhone's minimal shell reads null.
  it("counts the iOS shell, which has no display, thermal or languages, as a shell", () => {
    stubShell({
      version: 1,
      platform: "ios",
      build: "debug-1",
      device: { model: "arm64", manufacturer: "Apple", sdk: 26, ramGb: 16 },
      ready: Promise.resolve()
    });

    expect(deviceOf()).toEqual({ model: "arm64", ramGb: 16 });
    expect(readDevice()).toMatchObject({ modelFrom: "shell", ramFrom: "shell" });
  });

  it("trims the shell's model", () => {
    stubShell({ version: 1, device: { model: " SM-A266B ", ramGb: 6 } });

    expect(deviceOf().model).toBe("SM-A266B");
  });

  // Bug: a shell of a future contract is read with today's field names.
  it("passes over a shell of another version", () => {
    stubShell({ version: 2, device: { model: "SM-A266B", ramGb: 6 } });

    expect(deviceOf()).toEqual({ model: null, ramGb: null });
  });

  // Bug: a device filled by the shell after the first call (an old shell, after `ready`) is never seen.
  it("sees a device the shell filled after the first call", () => {
    const shell = stubShell<{ version: number; device: unknown }>({ version: 1, device: null });

    expect(deviceOf()).toEqual({ model: null, ramGb: null });

    shell.device = { model: "SM-A266B", ramGb: 6 };

    expect(deviceOf()).toEqual({ model: "SM-A266B", ramGb: 6 });
  });
});

describe("device: each field falls through on its own", () => {
  // Bug: one missing field drops the other source too.
  it("an old shell without a device takes the model from the user agent and the RAM from the browser", () => {
    stubShell({ version: 1, device: null });
    stubNavigator({ userAgent: ANDROID_UA, deviceMemory: 4 });

    expect(deviceOf()).toEqual({ model: "SM-A266B", ramGb: 4 });
    expect(readDevice()).toMatchObject({ modelFrom: "ua", ramFrom: "browser" });
  });

  it("a shell model without ramGb keeps the model and takes the RAM from the browser", () => {
    stubShell({ version: 1, device: { model: "SM-A266B" } });
    stubNavigator({ userAgent: IPHONE_UA, deviceMemory: 4 });

    expect(deviceOf()).toEqual({ model: "SM-A266B", ramGb: 4 });
    expect(readDevice()).toMatchObject({ modelFrom: "shell", ramFrom: "browser" });
  });

  // Bug: an empty or non-string shell model is returned as the model.
  it.each([
    { given: "an empty string", model: "" },
    { given: "spaces only", model: "   " },
    { given: "a number", model: 5 }
  ])("a shell model of $given falls to the user agent", ({ model }) => {
    stubShell({ version: 1, device: { model } });
    stubNavigator({ userAgent: ANDROID_UA });

    expect(readDevice()).toMatchObject({ model: "SM-A266B", modelFrom: "ua" });
  });

  // Bug: a shell's `device` that is no object is read as one.
  it.each([
    { given: "a string", device: "SM-A266B" },
    { given: "an array", device: ["SM-A266B"] }
  ])("a shell device that is $given falls through", ({ device }) => {
    stubShell({ version: 1, device });
    stubNavigator({ userAgent: ANDROID_UA });

    expect(readDevice()).toMatchObject({ model: "SM-A266B", modelFrom: "ua", ramFrom: null });
  });
});

describe("device: the user agent", () => {
  it("reads the token before ` Build/` of an Android user agent", () => {
    stubNavigator({ userAgent: ANDROID_UA });

    expect(deviceOf().model).toBe("SM-A266B");
  });

  // Bug: Chrome's reduced user agent ("Android 10; K") is read as a model "K".
  it("answers null for Android Chrome's reduced user agent, which names no model", () => {
    stubNavigator({
      userAgent:
        "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
      deviceMemory: 4
    });

    expect(deviceOf()).toEqual({ model: null, ramGb: 4 });
  });

  // Bug: Safari's or Node's user agent is taken for a model.
  it("answers null for an iPhone's Safari and for Node's own navigator", () => {
    stubNavigator({ userAgent: IPHONE_UA });

    expect(deviceOf().model).toBeNull();

    vi.unstubAllGlobals();

    expect(deviceOf()).toEqual({ model: null, ramGb: null });
  });

  // Bug: garbage between the last `;` and ` Build/` becomes a model.
  it.each([
    { given: "a `)` in it", agent: "Mozilla/5.0 (Linux; Android 10; K) Build/QP1A" },
    { given: "nothing in it", agent: "Mozilla/5.0 (Linux; Android 15; Build/AP3A)" },
    { given: "no ` Build/`", agent: "Mozilla/5.0 (Linux; Android 15; SM-A266B) Chrome/131" }
  ])("answers null for a user agent with $given", ({ agent }) => {
    stubNavigator({ userAgent: agent });

    expect(deviceOf().model).toBeNull();
  });
});

describe("device: the RAM", () => {
  // Bug: a nonsense shell value is returned instead of falling through.
  it.each([
    { given: "zero", ramGb: 0 },
    { given: "negative", ramGb: -1 },
    { given: "NaN", ramGb: Number.NaN },
    { given: "infinite", ramGb: Number.POSITIVE_INFINITY },
    { given: "a string", ramGb: "6" }
  ])("a shell ramGb that is $given falls to the browser's deviceMemory", ({ ramGb }) => {
    stubShell({ version: 1, device: { model: "SM-A266B", ramGb } });
    stubNavigator({ userAgent: IPHONE_UA, deviceMemory: 4 });

    expect(readDevice()).toMatchObject({ ramGb: 4, ramFrom: "browser" });
  });

  // Bug: a zero or textual deviceMemory is passed on as the RAM.
  it.each([
    { given: "zero", deviceMemory: 0 },
    { given: "a string", deviceMemory: "4" },
    { given: "absent", deviceMemory: undefined }
  ])("a browser deviceMemory that is $given answers null", ({ deviceMemory }) => {
    stubNavigator({ userAgent: IPHONE_UA, deviceMemory });

    expect(readDevice()).toMatchObject({ ramGb: null, ramFrom: null });
  });

  // Bug: a fractional browser value is rounded or dropped.
  it("keeps a fractional deviceMemory as the browser gives it", () => {
    stubNavigator({ userAgent: IPHONE_UA, deviceMemory: 0.5 });

    expect(deviceOf().ramGb).toBe(0.5);
  });
});

describe("device: every call", () => {
  // Bug: the same mutable object is handed out, so one caller's change reaches the next.
  it("returns a new object each call, with the same content", () => {
    stubShell({ version: 1, device: { model: "SM-A266B", ramGb: 6 } });

    const first = readDevice();

    expect(readDevice()).not.toBe(first);
    expect(readDevice()).toStrictEqual(first);
  });

  it("answers null and null headless, with no shell", () => {
    expect(readDevice()).toStrictEqual({
      model: null,
      modelFrom: null,
      ramGb: null,
      ramFrom: null
    });
  });
});
