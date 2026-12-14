import { readFileSync } from "node:fs";
import { describe, expect, expectTypeOf, it, vi } from "vitest";
import type { NotifyApi, PlatformProvider, Reminder, ReminderTap } from "../../types";
import { createFakeProvider } from "../fake-provider";
import { createMockPlatform, type MockPlatform } from "./mock-platform";

/** The reminder a game schedules when the energy will be full. */
const ENERGY: Reminder = {
  id: "energy.full",
  title: "Mira",
  body: "Energy is full again. Shall we go on?",
  at: 1_797_315_600_000,
  data: { kind: "energy" }
};

/** The tap on the energy reminder, as the shell hands it back. */
const TAPPED: ReminderTap = { id: "energy.full", data: { kind: "energy" } };

/** The answer of every call without a notify provider. */
const UNSUPPORTED = { ok: false, reason: "unsupported" };

/**
 * A fake notify of the shell: seven spies that answer what a phone that granted the permission
 * answers.
 *
 * @returns The fake, and the remover its `onTap` hands out.
 */
function fakeNotify(): { notify: NotifyApi; off: () => void } {
  const off = vi.fn();
  const notify: NotifyApi = {
    permission: vi.fn(async () => ({ ok: true, value: "granted" }) as const),
    requestPermission: vi.fn(async () => ({ ok: true, value: true }) as const),
    schedule: vi.fn(async () => ({ ok: true, value: undefined }) as const),
    cancel: vi.fn(async () => ({ ok: true, value: undefined }) as const),
    pending: vi.fn(
      async () => ({ ok: true, value: [{ id: "energy.full", at: ENERGY.at }] }) as const
    ),
    takeTap: vi.fn(async () => TAPPED),
    onTap: vi.fn(() => off)
  };

  return { notify, off };
}

/** A remover of the bridge that fails when called. */
function removerThatThrows(): void {
  throw new Error("listener gone");
}

/**
 * The mock plugin over a provider that has the given notify.
 *
 * @param notify - The notify of the provider.
 * @returns The mock.
 */
function withNotify(notify: NotifyApi): MockPlatform {
  const provider: PlatformProvider = { ...createFakeProvider().provider, notify };

  return createMockPlatform({ config: { provider } });
}

/**
 * Calls the five calls that answer a result, once each.
 *
 * @param api - The notify of `app.platform`.
 * @returns The five answers, in the order permission, requestPermission, schedule, cancel, pending.
 */
function askAll(api: NotifyApi): Promise<unknown[]> {
  return Promise.all([
    api.permission(),
    api.requestPermission(),
    api.schedule(ENERGY),
    api.cancel(["energy.full"]),
    api.pending()
  ]);
}

describe("notify — without a notify provider", () => {
  // Bug: app.platform.notify throws or rejects on the web page, in the editor and headless.
  it.each([
    ["no provider", { provider: false }],
    ["a provider without notify", {}]
  ] as const)("with %s every call answers unsupported, takeTap null, onTap never calls", async (_name, options) => {
    const mock = createMockPlatform(options);
    const tapped = vi.fn();

    await expect(askAll(mock.api.notify)).resolves.toEqual([
      UNSUPPORTED,
      UNSUPPORTED,
      UNSUPPORTED,
      UNSUPPORTED,
      UNSUPPORTED
    ]);
    await expect(mock.api.notify.takeTap()).resolves.toBeNull();

    const off = mock.api.notify.onTap(tapped);

    expect(off()).toBeUndefined();
    expect(tapped).not.toHaveBeenCalled();
    expect(mock.log.error).not.toHaveBeenCalled();
  });

  // Bug: a game that keeps the answer mutates the one every later call answers.
  it("answers a frozen unsupported, the same one every call", async () => {
    const mock = createMockPlatform({ provider: false });
    const first = await mock.api.notify.permission();
    const second = await mock.api.notify.schedule(ENERGY);

    expect(Object.isFrozen(first)).toBe(true);
    expect(second).toBe(first);
  });

  // Bug: the provider is read once at creation, so a provider set later is never asked.
  it("reads the provider at call time", async () => {
    const mock = createMockPlatform({ provider: false });
    const { notify } = fakeNotify();

    (mock.ctx.config as { provider: PlatformProvider | undefined }).provider = {
      ...createFakeProvider().provider,
      notify
    };

    await expect(mock.api.notify.permission()).resolves.toEqual({ ok: true, value: "granted" });
  });
});

describe("notify — through the provider", () => {
  // Bug: app.platform.notify is not wired to the provider, so the phone never shows a reminder.
  it("forwards each call with its arguments and answers what the provider answered", async () => {
    const { notify, off } = fakeNotify();
    const mock = withNotify(notify);
    const tapped = vi.fn();

    await expect(askAll(mock.api.notify)).resolves.toEqual([
      { ok: true, value: "granted" },
      { ok: true, value: true },
      { ok: true, value: undefined },
      { ok: true, value: undefined },
      { ok: true, value: [{ id: "energy.full", at: 1_797_315_600_000 }] }
    ]);
    await expect(mock.api.notify.takeTap()).resolves.toEqual(TAPPED);
    const remove = mock.api.notify.onTap(tapped);

    remove();
    expect(off).toHaveBeenCalledOnce();
    expect(notify.schedule).toHaveBeenCalledExactlyOnceWith(ENERGY);
    expect(notify.cancel).toHaveBeenCalledExactlyOnceWith(["energy.full"]);
    expect(notify.onTap).toHaveBeenCalledExactlyOnceWith(tapped);
    expect(notify.permission).toHaveBeenCalledOnce();
    expect(notify.requestPermission).toHaveBeenCalledOnce();
    expect(notify.pending).toHaveBeenCalledOnce();
  });

  // Bug: cancel() of every reminder reaches the shell as cancel(undefined), a list of no ids.
  it("forwards cancel() with no argument as no argument", async () => {
    const { notify } = fakeNotify();

    await withNotify(notify).api.notify.cancel();

    expect(vi.mocked(notify.cancel).mock.calls).toEqual([[]]);
  });

  // Bug: a refusal of the shell is turned into success, or loses its reason.
  it("passes a refusal of the provider through as it is", async () => {
    const { notify } = fakeNotify();
    const denied = { ok: false, reason: "denied", message: "notifications are off" } as const;

    vi.mocked(notify.schedule).mockResolvedValueOnce(denied);

    await expect(withNotify(notify).api.notify.schedule(ENERGY)).resolves.toEqual(denied);
  });
});

describe("notify — a provider that fails", () => {
  // Bug: a throw or a rejection of the bridge reaches the game and stops its plugin.
  it.each([
    [
      "throws",
      (): Promise<never> => {
        throw new Error("bridge gone");
      }
    ],
    ["rejects", (): Promise<never> => Promise.reject(new Error("bridge gone"))]
  ])("answers an error with the message and logs once when schedule %s", async (_how, schedule) => {
    const { notify } = fakeNotify();
    const mock = withNotify({ ...notify, schedule });

    await expect(mock.api.notify.schedule(ENERGY)).resolves.toEqual({
      ok: false,
      reason: "error",
      message: "bridge gone"
    });
    expect(mock.log.error).toHaveBeenCalledExactlyOnceWith(
      "platform: the provider failed",
      { method: "notify" },
      expect.objectContaining({ message: "bridge gone" })
    );
  });

  // Bug: a rejected takeTap rejects the game's start, where it asks which reminder opened it.
  it("answers takeTap null when the provider rejects, and logs it", async () => {
    const { notify } = fakeNotify();

    vi.mocked(notify.takeTap).mockRejectedValueOnce("no tap store");

    const mock = withNotify(notify);

    await expect(mock.api.notify.takeTap()).resolves.toBeNull();
    expect(mock.log.error).toHaveBeenCalledExactlyOnceWith(
      "platform: the provider failed",
      { method: "notify" },
      expect.objectContaining({ message: "no tap store" })
    );
  });

  // Bug: an onTap of the bridge that throws stops the game's onStart.
  it("returns a remover that does nothing when the provider's onTap throws, and logs it", () => {
    const { notify } = fakeNotify();

    vi.mocked(notify.onTap).mockImplementationOnce(() => {
      throw new Error("no listener");
    });

    const mock = withNotify(notify);
    const off = mock.api.notify.onTap(vi.fn());

    expect(off()).toBeUndefined();
    expect(mock.log.error).toHaveBeenCalledOnce();
  });

  // Bug: a remover of the bridge that throws escapes the game's onStop, which promises no throw.
  it("calls the provider's remover without a throw and logs it once when it throws", () => {
    const { notify } = fakeNotify();

    vi.mocked(notify.onTap).mockImplementationOnce(() => removerThatThrows);

    const mock = withNotify(notify);
    const off = mock.api.notify.onTap(vi.fn());

    expect(() => off()).not.toThrow();
    expect(mock.log.error).toHaveBeenCalledExactlyOnceWith(
      "platform: the provider failed",
      { method: "notify" },
      expect.objectContaining({ message: "listener gone" })
    );
  });
});

describe("notify — the shape a game can get wrong", () => {
  // Bug: `at` turns optional or `takeTap` widens, and a game schedules a reminder with no time or
  // forgets the no-tap case.
  it("refuses a reminder without at, types takeTap as ReminderTap | null, narrows a refusal to a reason", async () => {
    const api = createMockPlatform({ provider: false }).api.notify;

    // @ts-expect-error -- a reminder needs the time to show at.
    const noTime: Reminder = { id: "energy.full", title: "Mira" };

    expect(noTime.id).toBe("energy.full");
    expectTypeOf(api.takeTap).returns.resolves.toEqualTypeOf<ReminderTap | null>();

    const answer = await api.schedule(ENERGY);

    if (!answer.ok)
      expectTypeOf(answer.reason).toEqualTypeOf<
        "unsupported" | "denied" | "unavailable" | "error"
      >();

    // @ts-expect-error -- a successful answer has no reason to read.
    expect(answer.ok ? answer.reason : undefined).toBeUndefined();
  });
});

describe("notify — the engine's own types", () => {
  // Bug: the .d.mts of the root imports @moku-labs/system and a web-only game stops typechecking.
  it.each([
    "../../types.ts",
    "../../notify.ts"
  ])("%s imports nothing of @moku-labs/system", file => {
    const source = readFileSync(new URL(file, import.meta.url), "utf8");

    // A module specifier is a quoted string; the docs name the package in backticks only.
    expect(source).not.toMatch(/["']@moku-labs\/system[/"']/);
  });
});
