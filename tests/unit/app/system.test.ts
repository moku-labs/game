/**
 * @file The system shell over fakes of `@moku-labs/system`. `fromSystem` maps the engine's
 * platform provider onto the four capabilities, today's bridge of merge-game ported as is, and is
 * inert where the slice has no capability. `createSystemApp` calls the loader of each named plugin
 * the page hands it, and only those, and composes the plugins in a fixed order. `systemShellOf`
 * adds the store for a store save. A named plugin without its loader, and a loader that rejects,
 * throw the two `[game]` messages.
 */
import { readFileSync } from "node:fs";
import type { Notify, SystemResult } from "@moku-labs/system";
import { describe, expect, expectTypeOf, it, vi } from "vitest";
import { resolveConfig } from "../../../src/app/config";
import type { SystemSlice } from "../../../src/app/system";
import { createSystemApp, fromSystem, systemShellOf } from "../../../src/app/system";
import type { SystemModules, SystemShellFactory } from "../../../src/app/types";
import type { HapticKind } from "../../../src/index";
import { HAPTIC_KINDS } from "../../../src/index";

/**
 * The fake `@moku-labs/system`: a `createApp` that records its options and gives an app whose
 * capabilities are spies, one set per plugin it was handed.
 */
const systemModule = (() => {
  const done = { ok: true, value: undefined, provider: "web" } as const;
  const absent = { ok: true, value: undefined, provider: "web" } as const;
  const capabilities = {
    lifecycle: () => ({ onPause: vi.fn(() => vi.fn()), onResume: vi.fn(() => vi.fn()) }),
    back: () => ({ onPress: vi.fn(() => vi.fn()), exit: vi.fn(async () => done) }),
    haptics: () => ({
      impact: vi.fn(async () => done),
      notify: vi.fn(async () => done),
      selection: vi.fn(async () => done)
    }),
    keepAwake: () => ({ set: vi.fn(async () => done) }),
    clipboard: () => ({ writeText: vi.fn(async () => done) }),
    opener: () => ({ open: vi.fn(async () => done) }),
    notify: () => ({ permission: vi.fn(async () => done) }),
    store: () => ({ get: vi.fn(async () => absent), set: vi.fn(async () => done) })
  };
  const createApp = vi.fn(
    (options: {
      plugins: readonly { name: keyof typeof capabilities }[];
      pluginConfigs?: object;
    }) => ({
      ...Object.fromEntries(
        options.plugins.map(plugin => [plugin.name, capabilities[plugin.name]()])
      ),
      start: vi.fn(async () => undefined),
      stop: vi.fn(async () => undefined)
    })
  );

  return { createApp };
})();

/** The loaders of a page that names every system plugin, each a spy over a fake module. */
type FakeModules = { [Name in keyof SystemModules]-?: NonNullable<SystemModules[Name]> };

/**
 * Creates the loaders of every system plugin, as the generated `main.ts` of a game that names them
 * all writes them, over the fake system.
 *
 * @returns The loaders, each a spy.
 */
function fakeModules(): FakeModules {
  return {
    system: vi.fn(async () => ({ createApp: systemModule.createApp })),
    lifecycle: vi.fn(async () => ({ lifecyclePlugin: { name: "lifecycle" } })),
    back: vi.fn(async () => ({ backPlugin: { name: "back" } })),
    haptics: vi.fn(async () => ({ hapticsPlugin: { name: "haptics" } })),
    keepAwake: vi.fn(async () => ({ keepAwakePlugin: { name: "keepAwake" } })),
    clipboard: vi.fn(async () => ({ clipboardPlugin: { name: "clipboard" } })),
    opener: vi.fn(async () => ({ openerPlugin: { name: "opener" } })),
    notify: vi.fn(async () => ({ notifyPlugin: { name: "notify" } })),
    store: vi.fn(async () => ({ storePlugin: { name: "store" } }))
  };
}

/** The install message of a loader that rejects. */
const INSTALL =
  "[game] config.system needs @moku-labs/system.\n  Install it: bun add @moku-labs/system@^0.3.11.";

/** What the last `createApp` call of the fake system was given. */
type SystemOptions = { plugins: readonly { name: string }[]; pluginConfigs?: object };

/**
 * Reads the options of the last `createApp` call of the fake system.
 *
 * @returns The options.
 */
function lastOptions(): SystemOptions {
  const call = systemModule.createApp.mock.lastCall;

  if (call === undefined) throw new Error("createApp of the system was not called");

  return call[0];
}

/**
 * Names the plugins of the last system app, in order.
 *
 * @returns The plugin names.
 */
function composed(): string[] {
  return lastOptions().plugins.map(plugin => plugin.name);
}

/** What every fake capability answers: done, by the web provider. */
const done: SystemResult<void> = { ok: true, value: undefined, provider: "web" };

/** The fake system of the bridge and the handlers the game handed it. */
type FakeSystem = {
  system: Required<SystemSlice>;
  /** The removers the fake handed out, by capability. */
  removers: { pause: () => void; resume: () => void; back: () => void };
  /** Plays the shell going to the background. */
  pause: () => void;
  /** Plays the shell coming back. */
  resume: () => void;
  /** Plays one press of the system Back button; what the handler answered. */
  press: () => boolean | undefined;
};

/** The remover the fake notify's `onTap` hands out. */
const offTap = vi.fn();

/**
 * Creates the fake notify of the system on a phone that granted the permission: every answer
 * carries the `provider` field the engine drops.
 *
 * @returns The notify capability, each member a spy.
 */
function fakeNotify(): Notify.NotifyApi {
  return {
    isPermissionGranted: vi.fn(async () => ({ ok: true, value: true, provider: "tauri" }) as const),
    requestPermission: vi.fn(async () => ({ ok: true, value: true, provider: "tauri" }) as const),
    show: vi.fn(async () => ({ ok: true, value: undefined, provider: "tauri" }) as const),
    permission: vi.fn(async () => ({ ok: true, value: "granted", provider: "tauri" }) as const),
    schedule: vi.fn(async () => ({ ok: true, value: undefined, provider: "tauri" }) as const),
    cancel: vi.fn(async () => ({ ok: true, value: undefined, provider: "tauri" }) as const),
    pending: vi.fn(
      async () =>
        ({
          ok: true,
          value: [{ id: "energy.full", at: 1_797_315_600_000 }],
          provider: "tauri"
        }) as const
    ),
    takeTap: vi.fn(
      async () =>
        ({
          ok: true,
          value: { id: "energy.full", data: { kind: "energy" } },
          provider: "tauri"
        }) as const
    ),
    onTap: vi.fn(() => offTap)
  };
}

/**
 * Creates the fake system: the four capabilities the bridge reads, each a spy that answers
 * `done`, and the handlers it was handed, so a test plays the shell.
 *
 * @returns The fake and the controls of the shell.
 */
function fakeSystem(): FakeSystem {
  const handlers: { pause?: () => void; resume?: () => void; back?: () => boolean } = {};
  const removers = { pause: vi.fn(), resume: vi.fn(), back: vi.fn() };
  const system: Required<SystemSlice> = {
    lifecycle: {
      onPause: vi.fn((fn: () => void) => {
        handlers.pause = fn;

        return removers.pause;
      }),
      onResume: vi.fn((fn: () => void) => {
        handlers.resume = fn;

        return removers.resume;
      })
    },
    back: {
      onPress: vi.fn((fn: () => boolean) => {
        handlers.back = fn;

        return removers.back;
      }),
      exit: vi.fn(async () => done)
    },
    haptics: {
      impact: vi.fn(async () => done),
      notify: vi.fn(async () => done),
      selection: vi.fn(async () => done)
    },
    keepAwake: { set: vi.fn(async () => done) },
    clipboard: {
      readText: vi.fn(async () => ({ ok: true, value: "", provider: "web" }) as const),
      writeText: vi.fn(async () => done)
    },
    opener: { open: vi.fn(async () => done) },
    notify: fakeNotify()
  };

  return {
    system,
    removers,
    pause: () => handlers.pause?.(),
    resume: () => handlers.resume?.(),
    press: () => handlers.back?.()
  };
}

describe("fromSystem — the provider over the four capabilities", () => {
  it("fromSystem subscribes pause, resume and back and returns their removers", () => {
    const fake = fakeSystem();
    const provider = fromSystem(fake.system);
    const paused = vi.fn();
    const resumed = vi.fn();

    expect(provider.onPause(paused)).toBe(fake.removers.pause);
    expect(provider.onResume(resumed)).toBe(fake.removers.resume);
    expect(provider.onBack(() => true)).toBe(fake.removers.back);

    fake.pause();
    fake.resume();

    expect(paused).toHaveBeenCalledTimes(1);
    expect(resumed).toHaveBeenCalledTimes(1);
  });

  it("hands the Back press to back.onPress and passes the answer through", () => {
    const fake = fakeSystem();
    const provider = fromSystem(fake.system);

    provider.onBack(() => true);

    expect(fake.press()).toBe(true);

    provider.onBack(() => false);

    expect(fake.press()).toBe(false);
  });

  it.each([
    ["light", "impact"],
    ["medium", "impact"],
    ["heavy", "impact"],
    ["success", "notify"],
    ["warning", "notify"],
    ["error", "notify"]
  ] as const)("plays %s with haptics.%s of the same kind", (kind, method) => {
    const fake = fakeSystem();

    fromSystem(fake.system).haptic(kind);

    expect(fake.system.haptics[method]).toHaveBeenCalledExactlyOnceWith(kind);
  });

  it("plays selection with haptics.selection", () => {
    const fake = fakeSystem();

    fromSystem(fake.system).haptic("selection");

    expect(fake.system.haptics.selection).toHaveBeenCalledOnce();
    expect(fake.system.haptics.impact).not.toHaveBeenCalled();
    expect(fake.system.haptics.notify).not.toHaveBeenCalled();
  });

  it("fromSystem maps the seven haptic kinds to impact, notify and selection", () => {
    const fake = fakeSystem();
    const provider = fromSystem(fake.system);

    for (const kind of HAPTIC_KINDS) provider.haptic(kind);

    const { impact, notify, selection } = fake.system.haptics;
    const calls = [impact, notify, selection].map(spy => vi.mocked(spy).mock.calls.length);

    expect(calls).toEqual([3, 3, 1]);
  });

  it("keeps the screen on and lets it sleep through keepAwake.set", () => {
    const fake = fakeSystem();
    const provider = fromSystem(fake.system);

    provider.keepAwake(true);
    provider.keepAwake(false);

    expect(vi.mocked(fake.system.keepAwake.set).mock.calls).toEqual([[true], [false]]);
  });

  it("fromSystem exit asks back.exit and never waits", () => {
    const fake = fakeSystem();
    const never = new Promise<SystemResult<void>>(() => undefined);

    vi.mocked(fake.system.back.exit).mockReturnValue(never);

    expect(fromSystem(fake.system).exit()).toBeUndefined();
    expect(fake.system.back.exit).toHaveBeenCalledOnce();
  });

  it("returns at once while a capability is still answering", () => {
    const fake = fakeSystem();
    const never = new Promise<SystemResult<void>>(() => undefined);

    vi.mocked(fake.system.haptics.notify).mockReturnValue(never);
    vi.mocked(fake.system.keepAwake.set).mockReturnValue(never);

    const provider = fromSystem(fake.system);
    const kind: HapticKind = "success";

    expect(provider.haptic(kind)).toBeUndefined();
    expect(provider.keepAwake(true)).toBeUndefined();
  });
});

describe("fromSystem — open and copy", () => {
  it("copy answers the ok of clipboard.writeText (bug: a refused write reported as copied)", async () => {
    const fake = fakeSystem();
    const provider = fromSystem({ clipboard: fake.system.clipboard });

    await expect(provider.copy?.("7f3kQ2")).resolves.toBe(true);
    expect(fake.system.clipboard.writeText).toHaveBeenCalledExactlyOnceWith("7f3kQ2");

    vi.mocked(fake.system.clipboard.writeText).mockResolvedValueOnce({
      ok: false,
      provider: "web",
      reason: "denied"
    });

    await expect(provider.copy?.("7f3kQ2")).resolves.toBe(false);
  });

  it("open hands the url to opener.open and never waits (bug: open lost in the shell)", () => {
    const fake = fakeSystem();
    const never = new Promise<SystemResult<void>>(() => undefined);

    vi.mocked(fake.system.opener.open).mockReturnValue(never);

    expect(
      fromSystem({ opener: fake.system.opener }).open?.("https://kitto.studio/")
    ).toBeUndefined();
    expect(fake.system.opener.open).toHaveBeenCalledExactlyOnceWith("https://kitto.studio/");
  });

  it("leaves out open and copy when the game names neither, so the plugin's web path runs (bug: a dead copy in the shell)", () => {
    const fake = fakeSystem();
    const provider = fromSystem({ haptics: fake.system.haptics });

    expect("open" in provider).toBe(false);
    expect("copy" in provider).toBe(false);
    expect(Object.keys(fromSystem({ opener: fake.system.opener }))).not.toContain("copy");
    expect(Object.keys(fromSystem({ clipboard: fake.system.clipboard }))).not.toContain("open");
  });
});

describe("fromSystem — notify", () => {
  // Bug: the system's `provider` field leaks into the engine's answers, which the game's types lack.
  it("forwards the five result calls and drops the provider field of every answer", async () => {
    const system = fakeNotify();
    const notify = fromSystem({ notify: system }).notify;
    const reminder = { id: "energy.full", title: "Mira", at: 1_797_315_600_000 };

    expect(notify).toBeDefined();
    await expect(notify?.permission()).resolves.toStrictEqual({ ok: true, value: "granted" });
    await expect(notify?.requestPermission()).resolves.toStrictEqual({ ok: true, value: true });
    await expect(notify?.schedule(reminder)).resolves.toStrictEqual({ ok: true, value: undefined });
    await expect(notify?.cancel(["energy.full"])).resolves.toStrictEqual({
      ok: true,
      value: undefined
    });
    await expect(notify?.pending()).resolves.toStrictEqual({
      ok: true,
      value: [{ id: "energy.full", at: 1_797_315_600_000 }]
    });
    expect(system.schedule).toHaveBeenCalledExactlyOnceWith(reminder);
    expect(system.cancel).toHaveBeenCalledExactlyOnceWith(["energy.full"]);
  });

  // Bug: a refusal loses its reason or its message, or carries `message: undefined` it never had.
  it("keeps the reason and the message of a refusal, and adds no message it lacks", async () => {
    const system = fakeNotify();
    const notify = fromSystem({ notify: system }).notify;

    vi.mocked(system.schedule).mockResolvedValueOnce({
      ok: false,
      provider: "tauri",
      reason: "denied",
      message: "notifications are off"
    });
    vi.mocked(system.permission).mockResolvedValueOnce({
      ok: false,
      provider: "web",
      reason: "unsupported"
    });

    await expect(
      notify?.schedule({ id: "energy.full", title: "Mira", at: 1_797_315_600_000 })
    ).resolves.toStrictEqual({ ok: false, reason: "denied", message: "notifications are off" });
    await expect(notify?.permission()).resolves.toStrictEqual({
      ok: false,
      reason: "unsupported"
    });
  });

  // Bug: cancel() of every reminder reaches the system as cancel(undefined).
  it("forwards cancel() with no argument as no argument", async () => {
    const system = fakeNotify();

    await fromSystem({ notify: system }).notify?.cancel();

    expect(vi.mocked(system.cancel).mock.calls).toEqual([[]]);
  });

  // Bug: takeTap answers the result object, or rejects on the web, instead of the tap or null.
  it("answers takeTap with the tap, null for no tap, and null for any refusal", async () => {
    const system = fakeNotify();
    const notify = fromSystem({ notify: system }).notify;

    await expect(notify?.takeTap()).resolves.toStrictEqual({
      id: "energy.full",
      data: { kind: "energy" }
    });

    // eslint-disable-next-line unicorn/no-null -- the system answers ok(null) when nothing was tapped.
    vi.mocked(system.takeTap).mockResolvedValueOnce({ ok: true, value: null, provider: "tauri" });

    await expect(notify?.takeTap()).resolves.toBeNull();

    vi.mocked(system.takeTap).mockResolvedValueOnce({
      ok: false,
      provider: "web",
      reason: "unsupported"
    });

    await expect(notify?.takeTap()).resolves.toBeNull();
  });

  // Bug: onTap subscribes nothing in the shell, so the tap that opened the game is never recorded.
  it("hands onTap to the system and returns its remover", () => {
    const system = fakeNotify();
    const tapped = vi.fn();

    expect(fromSystem({ notify: system }).notify?.onTap(tapped)).toBe(offTap);
    expect(system.onTap).toHaveBeenCalledExactlyOnceWith(tapped);
  });

  // Bug: a provider notify without the system plugin answers a dead "ok" instead of unsupported.
  it("leaves out notify when the game does not name it", () => {
    const fake = fakeSystem();

    expect("notify" in fromSystem({ haptics: fake.system.haptics })).toBe(false);
    expect(fromSystem({}).notify).toBeUndefined();
  });
});

describe("fromSystem — a capability the game did not list", () => {
  it("fromSystem is inert for a capability the slice lacks", () => {
    const provider = fromSystem({});
    const offPause = provider.onPause(vi.fn());
    const offResume = provider.onResume(vi.fn());
    const offBack = provider.onBack(() => true);

    expect([offPause(), offResume(), offBack()]).toEqual([undefined, undefined, undefined]);
    expect(provider.haptic("success")).toBeUndefined();
    expect(provider.keepAwake(true)).toBeUndefined();
    expect(provider.exit()).toBeUndefined();
  });

  it("plays the capabilities the slice has and skips the others", () => {
    const fake = fakeSystem();
    const provider = fromSystem({ haptics: fake.system.haptics });

    provider.haptic("heavy");
    provider.keepAwake(true);
    provider.exit();

    expect(fake.system.haptics.impact).toHaveBeenCalledExactlyOnceWith("heavy");
    expect(fake.system.keepAwake.set).not.toHaveBeenCalled();
    expect(fake.system.back.exit).not.toHaveBeenCalled();
    expect(provider.onBack(() => true)()).toBeUndefined();
  });
});

describe("createSystemApp — the system app of the named plugins", () => {
  it("createSystemApp composes the named plugins in the fixed order", async () => {
    await createSystemApp(
      ["store", "opener", "haptics", "lifecycle", "clipboard", "keepAwake", "back", "haptics"],
      "g",
      fakeModules()
    );

    expect(composed()).toEqual([
      "lifecycle",
      "back",
      "haptics",
      "keepAwake",
      "clipboard",
      "opener",
      "store"
    ]);
  });

  // Bug: notify is composed after the store, or loaded from another module than its notifyPlugin.
  it("composes notify from its loader after opener and before the store", async () => {
    const modules = fakeModules();

    await createSystemApp(["store", "notify", "lifecycle"], "g", modules);

    expect(composed()).toEqual(["lifecycle", "notify", "store"]);
    expect(modules.notify).toHaveBeenCalledOnce();

    await createSystemApp(["notify", "opener", "store"], "g", modules);

    expect(composed()).toEqual(["opener", "notify", "store"]);
  });

  // Bug: a page of its own that names notify and has no loader fails later with a dead import.
  it("refuses notify without its loader", async () => {
    const { system } = fakeModules();

    await expect(createSystemApp(["notify"], "g", { system })).rejects.toThrow(
      new Error(
        '[game] config.system names "notify", but main.ts has no loader for it.\n  Add it to the system modules of startPage, or let moku-game build write main.ts.'
      )
    );
  });

  it("createSystemApp calls the loaders of the named plugins and no other", async () => {
    const modules = fakeModules();

    await createSystemApp(["haptics"], "moku-game", modules);

    expect(modules.system).toHaveBeenCalledOnce();
    expect(modules.haptics).toHaveBeenCalledOnce();
    expect(modules.lifecycle).not.toHaveBeenCalled();
    expect(modules.back).not.toHaveBeenCalled();
    expect(modules.keepAwake).not.toHaveBeenCalled();
    expect(modules.store).not.toHaveBeenCalled();
  });

  it("naming purchases loads no module and composes no plugin for it (bug: an import of a @moku-labs/system module that does not exist)", async () => {
    const modules = fakeModules();

    await createSystemApp(["purchases", "haptics"], "moku-game", modules);

    expect(composed()).toEqual(["haptics"]);
    expect(modules.haptics).toHaveBeenCalledOnce();
    expect(modules.lifecycle).not.toHaveBeenCalled();
    expect(modules.store).not.toHaveBeenCalled();
    expect(Object.keys(modules)).not.toContain("purchases");

    await createSystemApp(["purchases"], "moku-game", { system: modules.system });

    expect(composed()).toEqual([]);
  });

  it("createSystemApp names the store after the identifier", async () => {
    await createSystemApp(["store"], "com.mokulabs.timber", fakeModules());

    expect(lastOptions().pluginConfigs).toEqual({ store: { name: "com.mokulabs.timber" } });
  });

  it("gives no plugin config to a system app without the store", async () => {
    await createSystemApp(["lifecycle", "back"], "com.mokulabs.timber", fakeModules());

    expect(composed()).toEqual(["lifecycle", "back"]);
    expect(lastOptions().pluginConfigs).toBeUndefined();
  });

  it("returns the app with a capability per named plugin", async () => {
    const { system, haptics } = fakeModules();
    const app = await createSystemApp(["haptics"], "moku-game", { system, haptics });

    expect(composed()).toEqual(["haptics"]);
    expect(app.haptics).toBeDefined();
    expect(app.lifecycle).toBeUndefined();
    expect(app.store).toBeUndefined();
  });
});

describe("createSystemApp — the two errors", () => {
  it("a named plugin without its loader throws and loads nothing", async () => {
    const { system, lifecycle } = fakeModules();

    await expect(
      createSystemApp(["lifecycle", "haptics"], "moku-game", { system, lifecycle })
    ).rejects.toThrow('[game] config.system names "haptics", but main.ts has no loader for it.');
    expect(system).not.toHaveBeenCalled();
    expect(lifecycle).not.toHaveBeenCalled();
  });

  it("a loader of @moku-labs/system that rejects throws the install message", async () => {
    const missing = new Error("Cannot find package '@moku-labs/system'");
    const modules = { ...fakeModules(), system: vi.fn(() => Promise.reject(missing)) };

    await expect(createSystemApp(["haptics"], "moku-game", modules)).rejects.toMatchObject({
      message: INSTALL,
      cause: missing
    });
  });

  it("a loader of a named plugin that rejects throws the install message", async () => {
    const missing = new Error("Cannot find module '@moku-labs/system/haptics'");
    const modules = { ...fakeModules(), haptics: vi.fn(() => Promise.reject(missing)) };

    await expect(createSystemApp(["haptics"], "moku-game", modules)).rejects.toMatchObject({
      message: INSTALL,
      cause: missing
    });
  });
});

describe("systemShellOf — the shell the page starts", () => {
  it("is the SystemShellFactory the page takes in its options", () => {
    expectTypeOf(systemShellOf(fakeModules())).toEqualTypeOf<SystemShellFactory>();
    expectTypeOf(systemShellOf).parameter(0).toEqualTypeOf<SystemModules>();
  });

  it("loads nothing until the page builds the shell", () => {
    const modules = fakeModules();

    systemShellOf(modules);

    expect(modules.system).not.toHaveBeenCalled();
  });

  it('systemShellOf adds store when save is "store"', async () => {
    const config = resolveConfig({ page: { title: "T" }, system: ["haptics"], save: "store" });
    const shell = await systemShellOf(fakeModules())(config, vi.fn());

    expect(composed()).toEqual(["haptics", "store"]);
    expect(lastOptions().pluginConfigs).toEqual({ store: { name: "moku-game" } });
    expect(shell.save).toBeDefined();
  });

  it('a store save without the store loader throws the loader message for "store"', async () => {
    const { system, haptics } = fakeModules();
    const config = resolveConfig({ page: { title: "T" }, system: ["haptics"], save: "store" });

    await expect(systemShellOf({ system, haptics })(config, vi.fn())).rejects.toThrow(
      '[game] config.system names "store", but main.ts has no loader for it.'
    );
  });

  it("names the store after the native identifier", async () => {
    const config = resolveConfig({
      page: { title: "T" },
      native: { name: "Timber", identifier: "com.mokulabs.timber" },
      save: "store"
    });

    await systemShellOf(fakeModules())(config, vi.fn());

    expect(composed()).toEqual(["store"]);
    expect(lastOptions().pluginConfigs).toEqual({ store: { name: "com.mokulabs.timber" } });
  });

  it("composes config.system in the fixed order and has no save without the store", async () => {
    const config = resolveConfig({
      page: { title: "T" },
      system: ["keepAwake", "back", "lifecycle"],
      save: "local"
    });
    const shell = await systemShellOf(fakeModules())(config, vi.fn());

    expect(composed()).toEqual(["lifecycle", "back", "keepAwake"]);
    expect(shell.save).toBeUndefined();
  });

  it("composes the store once when config.system names it and save is store", async () => {
    const config = resolveConfig({ page: { title: "T" }, system: ["store"], save: "store" });

    await systemShellOf(fakeModules())(config, vi.fn());

    expect(composed()).toEqual(["store"]);
  });

  it("hands the platform over the system app and starts and stops it", async () => {
    const config = resolveConfig({ page: { title: "T" }, system: ["haptics", "keepAwake"] });
    const shell = await systemShellOf(fakeModules())(config, vi.fn());
    const app = vi.mocked(systemModule.createApp).mock.results.at(-1)?.value as {
      haptics: { notify: () => Promise<SystemResult<void>> };
      start: () => Promise<void>;
      stop: () => Promise<void>;
    };

    expect(shell.handle).toBe(app);

    shell.platform.haptic("success");

    expect(app.haptics.notify).toHaveBeenCalledExactlyOnceWith("success");
    expect(app.start).not.toHaveBeenCalled();

    await shell.start();
    await shell.stop();

    expect(app.start).toHaveBeenCalledOnce();
    expect(app.stop).toHaveBeenCalledOnce();
  });

  it("config.system clipboard and opener load their plugins and fill copy and open (bug: the shell copies nothing)", async () => {
    const config = resolveConfig({ page: { title: "T" }, system: ["opener", "clipboard"] });
    const modules = fakeModules();
    const shell = await systemShellOf(modules)(config, vi.fn());
    const app = vi.mocked(systemModule.createApp).mock.results.at(-1)?.value as {
      clipboard: { writeText: (text: string) => Promise<SystemResult<void>> };
      opener: { open: (url: string) => Promise<SystemResult<void>> };
    };

    expect(composed()).toEqual(["clipboard", "opener"]);
    expect(modules.haptics).not.toHaveBeenCalled();
    await expect(shell.platform.copy?.("id")).resolves.toBe(true);
    shell.platform.open?.("mailto:help@kitto.studio");
    expect(app.clipboard.writeText).toHaveBeenCalledExactlyOnceWith("id");
    expect(app.opener.open).toHaveBeenCalledExactlyOnceWith("mailto:help@kitto.studio");
  });

  it("reads the save of a store save from the store under the key save", async () => {
    const config = resolveConfig({ page: { title: "T" }, save: "store" });
    const shell = await systemShellOf(fakeModules())(config, vi.fn());
    const app = vi.mocked(systemModule.createApp).mock.results.at(-1)?.value as {
      store: { get: (key: string) => Promise<SystemResult<unknown>> };
    };

    await expect(shell.save?.load()).resolves.toBeNull();
    expect(app.store.get).toHaveBeenCalledExactlyOnceWith("save");
  });
});

describe("app/system — the engine file", () => {
  it.skipIf(typeof Bun === "undefined")(
    "system.ts loads no module of @moku-labs/system: the page hands it the loaders",
    () => {
      const source = readFileSync(new URL("../../../src/app/system.ts", import.meta.url), "utf8");
      const loaded = new Bun.Transpiler({ loader: "ts" }).scanImports(source);

      expect(loaded.filter(found => found.path.startsWith("@moku-labs/system"))).toEqual([]);
      expect(loaded.filter(found => found.kind === "dynamic-import")).toEqual([]);
    }
  );
});
