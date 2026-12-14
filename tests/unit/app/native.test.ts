/**
 * @file `nativeConfigOf`, `storeProblems`, `runNative`, `appleKeyOf` and `uploadArgvOf`: a game's
 * `config.ts` as the config of `@moku-labs/native`, the checks of a store build, the four native
 * verbs over a recording fake of that package, and the App Store Connect key of a build and an upload.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveConfig } from "../../../src/app/config";
import type { NativeConfig, NativeStore, StoreInput } from "../../../src/app/native";
import {
  appleKeyOf,
  nativeConfigOf,
  runNative,
  storeProblems,
  uploadArgvOf
} from "../../../src/app/native";
import type { GameConfig, ResolvedGameConfig } from "../../../src/app/types";

/** The options a fake cli verb was called with. */
type VerbCall = {
  target?: string | undefined;
  simulator?: boolean | undefined;
  debug?: boolean | undefined;
  aab?: boolean | undefined;
  dev?: boolean | undefined;
};

/** The variables of an App Store Connect key in `process.env`, as a verb saw them. */
type KeyEnv = {
  APPLE_API_KEY: string | undefined;
  APPLE_API_ISSUER: string | undefined;
  APPLE_API_KEY_PATH: string | undefined;
};

/** What the fake native app saw: the configs it was made with, and every call in order. */
type Recorder = {
  configs: NativeConfig[];
  calls: (readonly [string] | readonly [string, VerbCall])[];
  /** The key variables of `process.env` at every verb call, when Tauri would spawn. */
  envs: KeyEnv[];
  fail: boolean;
  /** The call of a verb that throws, counted from 1; 0 for none. */
  failAfter: number;
  doctor: boolean;
};

const { recorder, fakeNative } = vi.hoisted(() => {
  const recorder: Recorder = {
    configs: [],
    calls: [],
    envs: [],
    fail: false,
    failAfter: 0,
    doctor: true
  };

  /**
   * Records a verb call and the key variables of the env, then throws when the test asks it to fail.
   *
   * @param name - The verb name.
   * @param options - The options it was called with.
   */
  function verb(name: string, options: VerbCall): void {
    recorder.calls.push([name, options]);
    recorder.envs.push({
      APPLE_API_KEY: process.env.APPLE_API_KEY,
      APPLE_API_ISSUER: process.env.APPLE_API_ISSUER,
      APPLE_API_KEY_PATH: process.env.APPLE_API_KEY_PATH
    });

    const count = recorder.calls.filter(call => call[0] === name).length;

    if (recorder.fail || count === recorder.failAfter) {
      throw new Error("[native] tauri compile failed.");
    }
  }

  /**
   * The fake `@moku-labs/native` module: `TARGETS` and a `createApp` that records.
   *
   * @returns The module the native file imports.
   */
  function fakeNative() {
    return {
      TARGETS: ["macos", "windows", "linux", "ios", "android"],
      createApp: (options: { config: NativeConfig }) => {
        recorder.configs.push(options.config);

        return {
          start: async () => {
            recorder.calls.push(["start"]);
          },
          stop: async () => {
            recorder.calls.push(["stop"]);
          },
          cli: {
            build: async (options: VerbCall) => verb("build", options),
            dev: async (options: VerbCall) => verb("dev", options),
            clean: async (options: VerbCall) => verb("clean", options),
            doctor: async (options: VerbCall) => {
              verb("doctor", options);

              return recorder.doctor;
            }
          }
        };
      }
    };
  }

  return { recorder, fakeNative };
});

vi.mock("@moku-labs/native", () => fakeNative());

const where = {
  cwd: "/g",
  command: '"bun" "/g/bin/moku-game.mjs" "--root" "/g"',
  home: "/home/a"
};

/** The name of the variable with the keystore password. */
const STORE_VARIABLE = "KS_PASS";

/** The name of the variable with the key password. */
const KEY_VARIABLE = "KEY_PASS";

/** The Android signing of a store game: the two password variables by name. */
const android = {
  keystorePath: "keys/k.jks",
  keystorePasswordEnv: STORE_VARIABLE,
  keyPasswordEnv: KEY_VARIABLE,
  keyAlias: "upload"
};

/** A native section that can ship: every signing block and a real identifier. */
const shippable: NonNullable<GameConfig["native"]> = {
  name: "T",
  identifier: "com.acme.t",
  signing: { android, apple: { teamId: "ABCDE12345" } }
};

/** The Apple block of a game that names its App Store Connect key, the `.p8` from the home folder. */
const keyedApple = {
  teamId: "ABCDE12345",
  apiKeyId: "CFG0KEY123",
  apiIssuer: "cfg-issuer-uuid",
  apiKeyPath: "~/keys/AuthKey.p8"
};

/** A shippable native section with the App Store Connect key in `config.ts`. */
const keyed: NonNullable<GameConfig["native"]> = { ...shippable, signing: { apple: keyedApple } };

/** The key variables of `process.env` an iOS build of `keyed` runs with. */
const keyedEnv: KeyEnv = {
  APPLE_API_KEY: "CFG0KEY123",
  APPLE_API_ISSUER: "cfg-issuer-uuid",
  APPLE_API_KEY_PATH: "/home/a/keys/AuthKey.p8"
};

/** The three env vars of a key the person set, the `.p8` at a path of their own. */
const envKey = {
  APPLE_API_KEY: "ENV0KEY123",
  APPLE_API_ISSUER: "env-issuer-uuid",
  APPLE_API_KEY_PATH: "/secret/AuthKey_ENV.p8"
};

/** The line of an `--upload` with no key in `config.ts` and not all three env vars. */
const NO_UPLOAD_KEY =
  "--upload needs an App Store Connect key. Add apiKeyId, apiIssuer and apiKeyPath to native.signing.apple, or set APPLE_API_KEY, APPLE_API_ISSUER and APPLE_API_KEY_PATH.";

/**
 * The key variables of `process.env` now.
 *
 * @returns The three variables, `undefined` for an unset one.
 */
function keyEnvNow(): KeyEnv {
  return {
    APPLE_API_KEY: process.env.APPLE_API_KEY,
    APPLE_API_ISSUER: process.env.APPLE_API_ISSUER,
    APPLE_API_KEY_PATH: process.env.APPLE_API_KEY_PATH
  };
}

/** The line a linked dev iOS build adds to `Info.plist` for the local network prompt. */
const LOCAL_NETWORK = "The debug link to the moku editor on your computer, over the local network.";

/** A shippable native section with the test app, named and drawn by the game. */
const withTestApp: NonNullable<GameConfig["native"]> = {
  ...shippable,
  icon: "assets/icon.png",
  dev: { identifier: "com.acme.t.dev", name: "T Test", icon: "assets/icon-dev.png" }
};

/** A native section that draws each platform's icon, and the test app each one's own. */
const withPlatformIcons: NonNullable<GameConfig["native"]> = {
  ...withTestApp,
  ios: { icon: "assets/icon-ios.png" },
  android: { icon: "assets/icon-android.png" },
  dev: {
    identifier: "com.acme.t.dev",
    icon: "assets/icon-dev.png",
    ios: { icon: "assets/icon-dev-ios.png" },
    android: { icon: "assets/icon-dev-android.png" }
  }
};

/** A native section with the status-bar icon of its reminders, and a test app. */
const notifying: NonNullable<GameConfig["native"]> = {
  name: "T",
  identifier: "com.acme.t",
  android: { notificationIcon: "assets/notify-android.png" },
  dev: { identifier: "com.acme.t.dev" }
};

/**
 * The icon native gets for one run.
 *
 * @param native - The native section of the game.
 * @param target - The target of the run.
 * @param extras - The test app flag or the debug profile of the run.
 * @returns `app.icon` of the native config.
 */
function iconOfRun(
  native: NonNullable<GameConfig["native"]>,
  target: "ios" | "android" | "macos",
  extras: Parameters<typeof nativeConfigOf>[3] = {}
): string | undefined {
  return nativeConfigOf(settingsOf({ native }), where, target, extras).app.icon;
}

/**
 * A resolved config of a game with a native section.
 *
 * @param config - Fields over the timber defaults.
 * @returns The resolved config.
 */
function settingsOf(config: Partial<GameConfig> = {}): ResolvedGameConfig {
  return resolveConfig({
    page: { title: "Лесной городок", background: "#10161d", orientation: "landscape" },
    native: { name: "Лесной городок", identifier: "com.mokulabs.timber", icon: "assets/icon.png" },
    ...config
  });
}

/**
 * The keystore path native gets for a path in `config.ts`.
 *
 * @param keystorePath - The path as the game writes it.
 * @returns The path in the native config.
 */
function keystoreOf(keystorePath: string): string | undefined {
  const settings = settingsOf({
    native: { ...shippable, signing: { android: { ...android, keystorePath } } }
  });

  return nativeConfigOf(settings, where, "android").signing?.android?.keystorePath;
}

/**
 * The Apple block of a native config.
 *
 * @param config - The native config.
 * @returns The block.
 */
function appleOf(config: NativeConfig): NonNullable<NativeConfig["signing"]>["apple"] {
  return config.signing?.apple;
}

/**
 * The seams of a store build that has everything: the passwords set and every file there.
 *
 * @param change - Seams to replace.
 * @returns The seams.
 */
function storeOf(change: Partial<NativeStore> = {}): NativeStore {
  return {
    buildNumber: 12,
    env: { KS_PASS: "ks-secret-value", KEY_PASS: "key-secret-value" },
    exists: () => true,
    ...change
  };
}

/**
 * The input of the store checks for a game that passes every one of them on Android.
 *
 * @param change - Fields to replace.
 * @param native - Fields over the native section.
 * @returns The input.
 */
function storeInput(
  change: Partial<StoreInput> = {},
  native: Partial<NonNullable<GameConfig["native"]>> = {}
): StoreInput {
  return {
    settings: settingsOf({ native: { ...shippable, ...native } }),
    target: "android",
    cwd: "/g",
    home: "/home/a",
    version: "1.2.3",
    store: storeOf(),
    ...change
  };
}

/**
 * The store problems of an iOS build of a game with no key in `config.ts`.
 *
 * @param store - The seams of the build.
 * @returns The lines.
 */
function iosProblems(store: NativeStore): readonly string[] {
  return storeProblems(storeInput({ target: "ios", store }));
}

afterEach(() => {
  vi.unstubAllEnvs();
  recorder.configs.length = 0;
  recorder.calls.length = 0;
  recorder.envs.length = 0;
  recorder.fail = false;
  recorder.failAfter = 0;
  recorder.doctor = true;
});

describe("nativeConfigOf", () => {
  it("the native config takes name, identifier, icon, orientation and background from config.ts", () => {
    expect(nativeConfigOf(settingsOf(), where, "ios").app).toEqual({
      name: "Лесной городок",
      identifier: "com.mokulabs.timber",
      icon: "assets/icon.png",
      orientation: "landscape",
      backgroundColor: "#10161d"
    });
  });

  it("leaves the icon out when config.ts names none, and takes the page defaults", () => {
    const settings = resolveConfig({
      page: { title: "T" },
      native: { name: "T", identifier: "com.acme.t" }
    });

    expect(nativeConfigOf(settings, where, "ios").app).toEqual({
      name: "T",
      identifier: "com.acme.t",
      orientation: "portrait",
      backgroundColor: "#000000"
    });
  });

  it("the web commands run moku-game through the given command", () => {
    expect(nativeConfigOf(settingsOf(), where, "ios").web).toEqual({
      cwd: "/g",
      build: '"bun" "/g/bin/moku-game.mjs" "--root" "/g" build',
      devCommand: '"bun" "/g/bin/moku-game.mjs" "--root" "/g" dev --port 5173',
      devUrl: "http://127.0.0.1:5173",
      dist: "/g/dist/web"
    });
  });

  it("system rows skip lifecycle and keepAwake and add store for save store, after the ios shell", () => {
    const shell = settingsOf({ system: ["lifecycle", "back", "haptics", "keepAwake"] });
    const stored = settingsOf({ system: ["back"], save: "store" });
    const both = settingsOf({ system: ["store"], save: "store" });

    expect(nativeConfigOf(shell, where, "ios").system).toEqual([
      { name: "shell" },
      { name: "back" },
      { name: "haptics" }
    ]);
    expect(nativeConfigOf(stored, where, "ios").system).toEqual([
      { name: "shell" },
      { name: "back" },
      { name: "store" }
    ]);
    expect(nativeConfigOf(both, where, "ios").system).toEqual([
      { name: "shell" },
      { name: "store" }
    ]);
    expect(nativeConfigOf(settingsOf(), where, "ios").system).toEqual([{ name: "shell" }]);
  });

  it("purchases in config.system reaches the system rows of an android build, after the shell (bug: Play Billing never compiled in, the shop dead on the phone)", () => {
    const shop = settingsOf({ system: ["back", "purchases"] });

    expect(nativeConfigOf(shop, where, "android").system).toEqual([
      { name: "shell" },
      { name: "back" },
      { name: "purchases" }
    ]);
    expect(nativeConfigOf(settingsOf({ system: ["purchases"] }), where, "ios").system).toEqual([
      { name: "shell" },
      { name: "purchases" }
    ]);
  });

  it("clipboard reaches native as its clipboard-manager row, opener as opener (bug: native refuses an unknown row, copy dead on the phone)", () => {
    const settings = settingsOf({ system: ["clipboard", "back", "opener"] });

    expect(nativeConfigOf(settings, where, "ios").system).toEqual([
      { name: "shell" },
      { name: "clipboard-manager" },
      { name: "back" },
      { name: "opener" }
    ]);
  });

  it("targets come from config.ts, else the verb's target", () => {
    const named = settingsOf({
      native: { name: "T", identifier: "com.acme.t", targets: ["ios", "macos"] }
    });

    expect(nativeConfigOf(named, where, "android").targets).toEqual(["ios", "macos"]);
    expect(nativeConfigOf(settingsOf(), where, "android").targets).toEqual(["android"]);
    expect(nativeConfigOf(settingsOf(), where, undefined)).not.toHaveProperty("targets");
  });

  it("the project and output folders are .moku/tauri and dist-native under the game", () => {
    const config = nativeConfigOf(settingsOf(), where, "ios");

    expect(config.projectDir).toBe("/g/.moku/tauri");
    expect(config.outDir).toBe("/g/dist-native");
  });

  it("with debug builds the web page with the profile and --editor, and keeps the game's name and identifier", () => {
    const store = nativeConfigOf(settingsOf(), where, "android");
    const full = nativeConfigOf(settingsOf(), where, "android", {
      debug: { level: "full", editor: "192.168.1.20:47600" }
    });
    const read = nativeConfigOf(settingsOf(), where, "android", { debug: { level: "read" } });

    expect(full.web.build).toBe(
      '"bun" "/g/bin/moku-game.mjs" "--root" "/g" build --debug --editor 192.168.1.20:47600'
    );
    expect(read.web.build).toBe('"bun" "/g/bin/moku-game.mjs" "--root" "/g" build --debug=read');
    expect(store.web.build).toBe('"bun" "/g/bin/moku-game.mjs" "--root" "/g" build');
    expect({ ...full, web: store.web }).toEqual(store);
    expect(full.app).toMatchObject({ name: "Лесной городок", identifier: "com.mokulabs.timber" });
  });

  // Bug: the test app overwrites the players' project, ships the players' icon, or goes unsigned.
  it("a dev build is the test app: its id, name and icon, its own folders, the debug page, the same signing", () => {
    const settings = settingsOf({ native: withTestApp });
    const config = nativeConfigOf(settings, where, "android", { dev: true, buildNumber: 13 });

    expect(config.app).toMatchObject({
      identifier: "com.acme.t.dev",
      name: "T Test",
      icon: "assets/icon-dev.png",
      buildNumber: "13"
    });
    expect(config.projectDir).toBe("/g/.moku/tauri-dev");
    expect(config.outDir).toBe("/g/dist-native-dev");
    expect(config.web.build).toBe(
      '"bun" "/g/bin/moku-game.mjs" "--root" "/g" build --debug --build-number 13'
    );
    expect(config.signing?.android?.keystorePath).toBe("/g/keys/k.jks");
  });

  // Bug: native never hands the number to the page build, so the store page reads undefined and
  // analytics send build 0; or a build with no number (a debug app, a plain build) gets the flag anyway.
  it("a store build's web command ends --build-number <n>, the test app's too; with no number there is no flag", () => {
    const settings = settingsOf({ native: withTestApp });
    const store = nativeConfigOf(settings, where, "ios", { buildNumber: 12 });
    const testApp = nativeConfigOf(settings, where, "ios", { dev: true, buildNumber: 12 });
    const debug = nativeConfigOf(settings, where, "ios", { debug: { level: "full" } });
    const plain = nativeConfigOf(settings, where, "ios");

    expect(store.web.build).toBe(
      '"bun" "/g/bin/moku-game.mjs" "--root" "/g" build --build-number 12'
    );
    expect(testApp.web.build).toMatch(/ build --debug --build-number 12$/);
    expect(debug.web.build).not.toContain("--build-number");
    expect(plain.web.build).not.toContain("--build-number");
  });

  it("a dev build on iOS exports for App Store Connect, as a store build does", () => {
    const settings = settingsOf({ native: withTestApp });
    const config = nativeConfigOf(settings, where, "ios", { dev: true, buildNumber: 13 });

    expect(appleOf(config)?.exportMethod).toBe("app-store-connect");
  });

  // Bug: the test app shows up nameless on a phone, or with a placeholder for an icon.
  it("a test app with no name reads <name> DEV, and one with no icon takes the game's", () => {
    const dev = { identifier: "com.acme.t.dev" };
    const settings = settingsOf({ native: { ...withTestApp, dev } });
    const { app } = nativeConfigOf(settings, where, "android", { dev: true, buildNumber: 13 });

    expect(app).toMatchObject({ name: "T DEV", icon: "assets/icon.png" });
  });

  // Bug: a platform's icon goes to the other platform, or the platform icon is ignored.
  it("a run takes the icon of its own platform: android its android file, iOS its iOS file", () => {
    expect(iconOfRun(withPlatformIcons, "android")).toBe("assets/icon-android.png");
    expect(iconOfRun(withPlatformIcons, "ios")).toBe("assets/icon-ios.png");
  });

  // Bug: a platform with no icon of its own ships no icon, or takes the other platform's.
  it("a platform with no icon of its own takes native.icon", () => {
    const native = { ...shippable, icon: "assets/icon.png", ios: { icon: "assets/icon-ios.png" } };

    expect(iconOfRun(native, "android")).toBe("assets/icon.png");
    expect(iconOfRun({ ...shippable, icon: "assets/icon.png" }, "ios")).toBe("assets/icon.png");
  });

  // Bug: the test app's own icon loses to dev.icon, or dev.icon loses to the game's platform icon.
  it("a test app takes dev.<platform>.icon, then dev.icon, then the platform's icon, then native.icon", () => {
    const extras = { dev: true as const, buildNumber: 13 };
    const base = { ...withPlatformIcons, icon: "assets/icon.png" };
    const withDevIcon = {
      ...base,
      dev: { identifier: "com.acme.t.dev", icon: "assets/icon-dev.png" }
    };
    const bare = { identifier: "com.acme.t.dev" };

    expect(iconOfRun(base, "android", extras)).toBe("assets/icon-dev-android.png");
    expect(iconOfRun(base, "ios", extras)).toBe("assets/icon-dev-ios.png");
    expect(iconOfRun(withDevIcon, "android", extras)).toBe("assets/icon-dev.png");
    expect(iconOfRun({ ...base, dev: bare }, "android", extras)).toBe("assets/icon-android.png");
    expect(iconOfRun({ ...shippable, icon: "assets/icon.png", dev: bare }, "android", extras)).toBe(
      "assets/icon.png"
    );
  });

  // Bug: a players' store build, or the iOS debug app, takes the test app's icon.
  it("a store build and an iOS debug app never take a test app icon", () => {
    expect(iconOfRun(withPlatformIcons, "ios", { buildNumber: 12 })).toBe("assets/icon-ios.png");
    expect(iconOfRun(withPlatformIcons, "android", { buildNumber: 12 })).toBe(
      "assets/icon-android.png"
    );
    expect(iconOfRun(withPlatformIcons, "ios", { debug: { level: "full" } })).toBe(
      "assets/icon-ios.png"
    );
  });

  // Bug: a macOS app takes an iOS or Android icon, or a test app on macOS takes a platform's dev icon.
  it("macOS has no platform icon: native.icon, and in a test app dev.icon", () => {
    expect(iconOfRun(withPlatformIcons, "macos")).toBe("assets/icon.png");
    expect(iconOfRun(withPlatformIcons, "macos", { dev: true })).toBe("assets/icon-dev.png");
  });

  // Bug: a players' build goes out under the test id, or into the test folders.
  it("without dev nothing of native.dev reaches the config", () => {
    const players = { ...shippable, icon: "assets/icon.png" };
    const extras = { buildNumber: 13 };

    expect(nativeConfigOf(settingsOf({ native: withTestApp }), where, "android", extras)).toEqual(
      nativeConfigOf(settingsOf({ native: players }), where, "android", extras)
    );
  });

  // Bug: tauri refuses a renamed app in one tree, and gen/apple regenerates on each swap.
  it("an iOS debug app has the .debug id, the (debug) name and a project of its own; its apps stay in dist-native", () => {
    const store = nativeConfigOf(settingsOf(), where, "ios");
    const debug = nativeConfigOf(settingsOf(), where, "ios", { debug: { level: "full" } });

    expect(debug.app).toEqual({
      ...store.app,
      identifier: "com.mokulabs.timber.debug",
      name: "Лесной городок (debug)"
    });
    expect(debug.projectDir).toBe("/g/.moku/tauri-debug");
    expect(debug.outDir).toBe("/g/dist-native");
    expect(debug.web.build).toContain("build --debug");
  });

  // Bug: the native still stands elsewhere than the page's, takes the page orientation "any", or a
  // centred boot asks the shell for a launch still it cannot place.
  it("a placed page.boot gives app.launch the still, the aspect and the orientation, in the store, debug and dev profiles; a centred boot gives none", () => {
    const frame = { width: 1024, height: 1536 };
    const rect = { x: 215, y: 402, width: 600, height: 640 };
    const page = { title: "T", background: "#F4E6CA", orientation: "any" as const };
    const placedPage = {
      ...page,
      boot: { image: "assets/splash/studio.webp", frame, rect, fadeMs: 0 }
    };
    const placed = settingsOf({ page: placedPage });
    const launch = {
      still: { image: "assets/splash/studio.webp", frame, rect },
      aspect: { min: 4 / 3, max: 21 / 9 },
      orientation: "portrait"
    };
    const centred = settingsOf({ page: { ...page, boot: { image: "assets/boot.png" } } });

    expect(nativeConfigOf(placed, where, "ios").app.launch).toEqual(launch);
    expect(
      nativeConfigOf(placed, where, "android", { debug: { level: "full" } }).app.launch
    ).toEqual(launch);

    const testApp = settingsOf({ native: withTestApp, page: placedPage });

    expect(
      nativeConfigOf(testApp, where, "android", { dev: true, buildNumber: 13 }).app.launch
    ).toEqual(launch);
    expect(nativeConfigOf(centred, where, "android").app).not.toHaveProperty("launch");
  });

  // Bug: an iOS build never gets the shell, so `__MOKU_NATIVE__.device` is missing and an iPhone reads no model.
  it("an android or ios config composes the native shell once, first; a desktop config does not", () => {
    const shell = settingsOf({ system: ["back", "haptics"] });
    // `shell` is no SystemName of a game: a hand-built list can still carry it, and it must not double.
    const listed: ResolvedGameConfig = {
      ...shell,
      system: ["shell", "back"] as unknown as ResolvedGameConfig["system"]
    };

    expect(nativeConfigOf(shell, where, "android").system).toEqual([
      { name: "shell" },
      { name: "back" },
      { name: "haptics" }
    ]);
    expect(nativeConfigOf(settingsOf(), where, "android").system).toEqual([{ name: "shell" }]);
    expect(nativeConfigOf(shell, where, "ios").system).toEqual([
      { name: "shell" },
      { name: "back" },
      { name: "haptics" }
    ]);
    expect(nativeConfigOf(listed, where, "ios").system).toEqual([
      { name: "shell" },
      { name: "back" }
    ]);
    expect(nativeConfigOf(shell, where, "macos").system).toEqual([
      { name: "back" },
      { name: "haptics" }
    ]);
    expect(nativeConfigOf(shell, where, undefined).system).toEqual([
      { name: "back" },
      { name: "haptics" }
    ]);
  });

  it("a config without native throws the native-section message", () => {
    expect(() => nativeConfigOf(resolveConfig({ page: { title: "T" } }), where, "ios")).toThrow(
      new Error(
        "[game] config.ts has no native section.\n  Add native: { name, identifier } to config.ts."
      )
    );
  });

  // Bug: Gradle resolves a relative path under gen/android/app and finds no keystore.
  it("a keystore path comes out absolute: ~/ from the home folder, a relative one from the game", () => {
    expect(keystoreOf("~/k.jks")).toBe("/home/a/k.jks");
    expect(keystoreOf("keys/k.jks")).toBe("/g/keys/k.jks");
    expect(keystoreOf("/keys/k.jks")).toBe("/keys/k.jks");
  });

  // Bug: the passwords or the alias never reach native, and Gradle signs with nothing.
  it("the Android signing goes to native whole, the passwords by their variable names", () => {
    const settings = settingsOf({ native: shippable });

    expect(nativeConfigOf(settings, where, "android").signing?.android).toEqual({
      ...android,
      keystorePath: "/g/keys/k.jks"
    });
  });

  // Bug: a debug or plain build carries a store number.
  it("a build number comes only with a store build, as a string", () => {
    const settings = settingsOf({ native: shippable });

    expect(nativeConfigOf(settings, where, "android", { buildNumber: 12 }).app.buildNumber).toBe(
      "12"
    );
    expect(nativeConfigOf(settings, where, "android").app).not.toHaveProperty("buildNumber");
  });

  // Bug: a device build asks for an App Store export and fails without Distribution rights, or an
  // iOS debug app exports nothing a registered iPhone installs by cable.
  it("exportMethod is app-store-connect on an iOS store build, debugging on an iOS debug device build, and none on the simulator, a plain build or android (bug: an IPA that cannot be installed by cable)", () => {
    const settings = settingsOf({ native: shippable });
    const debug = { level: "full" } as const;

    expect(appleOf(nativeConfigOf(settings, where, "ios", { debug }))).toEqual({
      teamId: "ABCDE12345",
      iosMinimumSystemVersion: "26.0",
      exportMethod: "debugging"
    });
    expect(appleOf(nativeConfigOf(settings, where, "ios", { debug, simulator: true }))).toEqual({
      teamId: "ABCDE12345",
      iosMinimumSystemVersion: "26.0"
    });
    expect(appleOf(nativeConfigOf(settings, where, "android", { debug }))).toEqual({
      teamId: "ABCDE12345"
    });

    expect(appleOf(nativeConfigOf(settings, where, "ios", { buildNumber: 12 }))).toEqual({
      teamId: "ABCDE12345",
      iosMinimumSystemVersion: "26.0",
      exportMethod: "app-store-connect"
    });
    expect(appleOf(nativeConfigOf(settings, where, "ios"))).toEqual({
      teamId: "ABCDE12345",
      iosMinimumSystemVersion: "26.0"
    });
    expect(appleOf(nativeConfigOf(settings, where, "android", { buildNumber: 12 }))).toEqual({
      teamId: "ABCDE12345"
    });
  });

  // Bug: iOS stays at native's 15.0, or an Android config grows an Apple block of nothing.
  it("the iOS minimum is 26.0 on an iOS target, a game's own wins, and other targets write none", () => {
    const own = settingsOf({ native: { ...shippable, ios: { minimumVersion: "26.2" } } });

    expect(nativeConfigOf(settingsOf(), where, "ios").signing).toEqual({
      apple: { iosMinimumSystemVersion: "26.0" }
    });
    expect(nativeConfigOf(own, where, "ios").signing?.apple?.iosMinimumSystemVersion).toBe("26.2");
    expect(nativeConfigOf(settingsOf(), where, "android")).not.toHaveProperty("signing");
  });

  // Bug: the screen sleeps through a game that asked to stay awake, or stays on in one that did not.
  it("keepScreenOn follows keepAwake in config.system", () => {
    const awake = settingsOf({ system: ["back", "keepAwake"] });
    const plain = settingsOf({ system: ["back"] });

    expect(nativeConfigOf(awake, where, "ios").app.keepScreenOn).toBe(true);
    expect(nativeConfigOf(plain, where, "ios").app).not.toHaveProperty("keepScreenOn");
  });

  // Bug: the debug app is signed with the upload key, or leaves native's SDK key out.
  it("a debug build keeps no store keystore", () => {
    const settings = settingsOf({ native: { ...shippable, signing: { android } } });
    const debug = nativeConfigOf(settings, where, "android", { debug: { level: "full" } });

    expect(debug).not.toHaveProperty("signing");
  });

  // Bug: Gradle refuses a signing block with no password after a whole compile.
  it("an unsigned build leaves the key out", () => {
    const settings = settingsOf({ native: { ...shippable, signing: { android } } });
    const unsigned = nativeConfigOf(settings, where, "android", { unsigned: true });

    expect(unsigned).not.toHaveProperty("signing");
  });

  // Bug: every build ships as native's fallback version.
  it("the version goes to app.version when given, and stays out when not", () => {
    expect(nativeConfigOf(settingsOf(), where, "ios", { version: "1.2.3" }).app.version).toBe(
      "1.2.3"
    );
    expect(nativeConfigOf(settingsOf(), where, "ios").app).not.toHaveProperty("version");
  });

  // Bug: native's createApp refuses a relative manifest, or the game's plist keys never land.
  it("ios carries infoPlist and the manifest as an absolute path; a game with a minimum only writes none", () => {
    const infoPlist = { ITSAppUsesNonExemptEncryption: false };
    const both = settingsOf({
      native: { ...shippable, ios: { infoPlist, privacyManifest: "ios/PrivacyInfo.xcprivacy" } }
    });
    const plist = settingsOf({ native: { ...shippable, ios: { infoPlist } } });
    const minimum = settingsOf({ native: { ...shippable, ios: { minimumVersion: "26.0" } } });

    expect(nativeConfigOf(both, where, "ios").ios).toEqual({
      infoPlist,
      privacyManifest: "/g/ios/PrivacyInfo.xcprivacy"
    });
    expect(nativeConfigOf(plist, where, "ios").ios).toEqual({ infoPlist });
    expect(nativeConfigOf(minimum, where, "ios")).not.toHaveProperty("ios");
  });

  // Bug: the iPhone cannot reach the Mac, or a tester's build asks for the local network for nothing.
  it("a dev iOS build with an editor link adds the local network line and NSAllowsLocalNetworking; without a link, on android or on a debug build it adds nothing", () => {
    const settings = settingsOf({ native: withTestApp });
    const editor = "192.168.1.20:47600";

    expect(
      nativeConfigOf(settings, where, "ios", { dev: true, buildNumber: 19, editor }).ios
    ).toEqual({
      infoPlist: {
        NSLocalNetworkUsageDescription: LOCAL_NETWORK,
        NSAppTransportSecurity: { NSAllowsLocalNetworking: true }
      }
    });
    expect(
      nativeConfigOf(settings, where, "ios", { dev: true, buildNumber: 19 })
    ).not.toHaveProperty("ios");
    expect(
      nativeConfigOf(settings, where, "android", { dev: true, buildNumber: 19, editor })
    ).not.toHaveProperty("ios");
    // Native adds both keys itself under the debug profile.
    expect(
      nativeConfigOf(settings, where, "ios", { debug: { level: "full", editor } })
    ).not.toHaveProperty("ios");
  });

  // Bug: the game's own usage line or ATS keys are lost, or a plist value that is no dict is rewritten.
  it("on a linked dev iOS build a game's own usage line wins, its ATS dict keeps its keys and gains NSAllowsLocalNetworking, and an ATS value that is no dict stays untouched", () => {
    const linked = { dev: true, buildNumber: 19, editor: "192.168.1.20:47600" } as const;
    const own = settingsOf({
      native: {
        ...withTestApp,
        ios: {
          infoPlist: {
            NSLocalNetworkUsageDescription: "Our own words.",
            NSAppTransportSecurity: { NSAllowsArbitraryLoadsInWebContent: true },
            ITSAppUsesNonExemptEncryption: false
          }
        }
      }
    });
    const odd = settingsOf({
      native: { ...withTestApp, ios: { infoPlist: { NSAppTransportSecurity: ["kept"] } } }
    });

    expect(nativeConfigOf(own, where, "ios", linked).ios?.infoPlist).toEqual({
      NSLocalNetworkUsageDescription: "Our own words.",
      NSAppTransportSecurity: {
        NSAllowsArbitraryLoadsInWebContent: true,
        NSAllowsLocalNetworking: true
      },
      ITSAppUsesNonExemptEncryption: false
    });
    expect(nativeConfigOf(odd, where, "ios", linked).ios?.infoPlist).toEqual({
      NSLocalNetworkUsageDescription: LOCAL_NETWORK,
      NSAppTransportSecurity: ["kept"]
    });
  });

  // Bug: native refuses an unknown "notify" row, or the reminder shows the app icon as a solid shape.
  it("notify reaches native as the notification row, with the Android icon absolute under the game", () => {
    const settings = settingsOf({ system: ["notify"], native: notifying });
    const icon = { notification: { icon: "/g/assets/notify-android.png" } };

    expect(nativeConfigOf(settings, where, "android").system).toEqual([
      { name: "shell" },
      { name: "notification" }
    ]);
    expect(nativeConfigOf(settings, where, "android").capabilities).toEqual(icon);
    expect(
      nativeConfigOf(settings, where, "android", { debug: { level: "full" } }).capabilities
    ).toEqual(icon);
    expect(
      nativeConfigOf(settings, where, "android", { dev: true, buildNumber: 12 }).capabilities
    ).toEqual(icon);
  });

  // Bug: an icon native does not need is handed over, or a key with no icon overrides the default.
  it("hands native no notification icon off Android, without notify, or with no icon set", () => {
    const withoutIcon = settingsOf({
      system: ["notify"],
      native: { name: "T", identifier: "c.t" }
    });

    expect(nativeConfigOf(withoutIcon, where, "android")).not.toHaveProperty("capabilities");
    expect(
      nativeConfigOf(settingsOf({ system: ["notify"], native: notifying }), where, "ios")
    ).not.toHaveProperty("capabilities");
    expect(
      nativeConfigOf(settingsOf({ system: ["back"], native: notifying }), where, "android")
    ).not.toHaveProperty("capabilities");
  });
});

/** The line of an Android store build of a game with reminders and no notification icon. */
const NO_NOTIFICATION_ICON =
  "config.system names notify, but native.android.notificationIcon is not set. Add a white-on-transparent PNG.";

/**
 * The store problems of a game that names notify.
 *
 * @param target - The store's target.
 * @param native - Fields over the shippable native section.
 * @param exists - The file check of the build.
 * @returns The lines.
 */
function notifyProblems(
  target: "ios" | "android",
  native: Partial<NonNullable<GameConfig["native"]>>,
  exists: (file: string) => boolean = () => true
): readonly string[] {
  const settings = settingsOf({ system: ["notify"], native: { ...shippable, ...native } });

  return storeProblems(storeInput({ settings, target, store: storeOf({ exists }) }));
}

describe("storeProblems", () => {
  // Bug: the store build ships reminders that show a solid shape in the Android status bar.
  it("an Android store build with notify refuses a missing or absent notification icon", () => {
    const icon = { android: { notificationIcon: "assets/notify-android.png" } };

    expect(notifyProblems("android", {})).toEqual([NO_NOTIFICATION_ICON]);
    expect(
      notifyProblems("android", icon, file => file !== "/g/assets/notify-android.png")
    ).toEqual(["The notification icon /g/assets/notify-android.png is not a file."]);
    expect(notifyProblems("android", icon)).toEqual([]);
    expect(notifyProblems("ios", {})).toEqual([]);
    expect(storeProblems(storeInput({}, icon))).toEqual([]);
  });

  it("a game with everything has no problem", () => {
    expect(storeProblems(storeInput())).toEqual([]);
    expect(storeProblems(storeInput({ target: "ios" }))).toEqual([]);
  });

  // Bug: a store build starts with no signing and fails long after the compile.
  it("Android without native.signing.android names the field, and only that", () => {
    expect(
      storeProblems(
        storeInput({ store: storeOf({ env: {}, exists: () => false }) }, { signing: {} })
      )
    ).toEqual([
      "No native.signing.android in config.ts. Add keystorePath, keystorePasswordEnv and keyAlias."
    ]);
  });

  // Bug: the check looks at the path as written, and passes for a file Gradle will not find.
  it("a missing keystore names the resolved path", () => {
    const seen: string[] = [];
    const store = storeOf({
      exists: file => {
        seen.push(file);

        return false;
      }
    });

    expect(storeProblems(storeInput({ store }))).toEqual([
      "The keystore /g/keys/k.jks is not a file."
    ]);
    expect(seen).toEqual(["/g/keys/k.jks"]);
  });

  // Bug: a store build with an unset password fails at the signing step.
  it("an unset or empty password variable is named, both of them", () => {
    expect(storeProblems(storeInput({ store: storeOf({ env: {} }) }))).toEqual([
      "The env var KS_PASS is not set. It holds a signing password.",
      "The env var KEY_PASS is not set. It holds a signing password."
    ]);
    expect(
      storeProblems(storeInput({ store: storeOf({ env: { KS_PASS: "", KEY_PASS: "set" } }) }))
    ).toEqual(["The env var KS_PASS is not set. It holds a signing password."]);
  });

  // Bug: one variable named twice prints the same line twice.
  it("a key password left out, or the same variable twice, reads as one variable", () => {
    const oneVariable = {
      keystorePath: "k.jks",
      keystorePasswordEnv: STORE_VARIABLE,
      keyAlias: "a"
    };
    const same = { ...android, keyPasswordEnv: android.keystorePasswordEnv };
    const unset = storeOf({ env: {} });
    const line = ["The env var KS_PASS is not set. It holds a signing password."];

    expect(
      storeProblems(storeInput({ store: unset }, { signing: { android: oneVariable } }))
    ).toEqual(line);
    expect(storeProblems(storeInput({ store: unset }, { signing: { android: same } }))).toEqual(
      line
    );
  });

  // Bug: an iOS store build starts with no team and fails at the export.
  it("iOS without native.signing.apple names the field, and takes no Android row", () => {
    expect(
      storeProblems(
        storeInput(
          { target: "ios", store: storeOf({ env: {}, exists: () => false }) },
          { signing: { android } }
        )
      )
    ).toEqual(["No native.signing.apple in config.ts. Add teamId."]);
  });

  // Bug: a .p8 that is not there fails the signing step after a whole compile.
  it("iOS with the key in config.ts names a .p8 that is not a file, by its resolved path", () => {
    const seen: string[] = [];
    const store = storeOf({
      exists: file => {
        seen.push(file);

        return false;
      }
    });

    expect(storeProblems(storeInput({ target: "ios", store }, keyed))).toEqual([
      "The App Store Connect key /home/a/keys/AuthKey.p8 is not a file. Fix native.signing.apple.apiKeyPath."
    ]);
    expect(seen).toEqual(["/home/a/keys/AuthKey.p8"]);
    expect(
      storeProblems(storeInput({ target: "ios", store: storeOf({ upload: true, env: {} }) }, keyed))
    ).toEqual([]);
  });

  // Bug: an upload fails after a long build for a key that is nowhere, or a line prints the key.
  it("--upload with no key anywhere names both ways; an env key whose file is not there names the variable only", () => {
    const gone = iosProblems(storeOf({ upload: true, env: envKey, exists: () => false }));

    expect(iosProblems(storeOf({ upload: true, env: {} }))).toEqual([NO_UPLOAD_KEY]);
    expect(
      iosProblems(storeOf({ upload: true, env: { ...envKey, APPLE_API_ISSUER: "" } }))
    ).toEqual([NO_UPLOAD_KEY]);
    expect(iosProblems(storeOf({ env: {}, exists: () => false }))).toEqual([]);
    expect(gone).toEqual(["The file of APPLE_API_KEY_PATH is not a file."]);
    expect(iosProblems(storeOf({ upload: true, env: envKey }))).toEqual([]);
  });

  // Bug: a store build ships native's 0.1.0, or a version a store refuses.
  it("package.json with no version, or one that is not x.y.z, is named with its value", () => {
    expect(storeProblems(storeInput({ version: undefined }))).toEqual([
      "package.json has no version. Add one, such as 1.0.0."
    ]);
    expect(storeProblems(storeInput({ version: "1.2" }))).toEqual([
      'package.json has version "1.2". Use x.y.z, such as 1.0.0.'
    ]);
    expect(storeProblems(storeInput({ version: "1.2.3-beta.1" }))).toEqual([
      'package.json has version "1.2.3-beta.1". Use x.y.z, such as 1.0.0.'
    ]);
  });

  // Bug: a test identifier goes to a store, and that app record cannot be renamed.
  it("an identifier that ends in a test word is named; a test word in the middle passes", () => {
    for (const word of ["soak", "debug", "dev", "test", "staging"]) {
      const identifier = `com.acme.t.${word}`;

      expect(storeProblems(storeInput({}, { identifier })), word).toEqual([
        `The identifier ${identifier} ends in .${word}. A store build ships the real identifier.`
      ]);
    }

    expect(storeProblems(storeInput({}, { identifier: "com.test.t" }))).toEqual([]);
    expect(storeProblems(storeInput({}, { identifier: "com.acme.devices" }))).toEqual([]);
  });

  // Bug: a signing problem of the test app shows up only after the compile.
  it("a dev build checks native.dev.identifier in place of the real one, and every other row as before", () => {
    const store = storeOf({ dev: true });
    const dev = { identifier: "com.acme.t.dev" };

    expect(storeProblems(storeInput({ store }, { dev }))).toEqual([]);
    expect(storeProblems(storeInput({ store }, { identifier: "com.acme.t.soak", dev }))).toEqual(
      []
    );
    expect(
      storeProblems(
        storeInput(
          { version: "1.2", store: storeOf({ dev: true, env: {}, exists: () => false }) },
          { dev }
        )
      )
    ).toEqual([
      "The keystore /g/keys/k.jks is not a file.",
      "The env var KS_PASS is not set. It holds a signing password.",
      "The env var KEY_PASS is not set. It holds a signing password.",
      'package.json has version "1.2". Use x.y.z, such as 1.0.0.'
    ]);
  });

  // Bug: runNative is called without the checks of the config, and the test app takes the real id.
  it("a dev build refuses a test identifier that does not end in .dev, or none at all", () => {
    const store = storeOf({ dev: true });
    const settings = settingsOf({ native: shippable });
    const wrong = { ...settings.native, dev: { identifier: "com.acme.t.soak" } };

    expect(
      storeProblems(
        storeInput({ store, settings: { ...settings, native: wrong as typeof shippable } })
      )
    ).toEqual([
      "The test identifier com.acme.t.soak does not end in .dev. Fix native.dev.identifier."
    ]);
    expect(storeProblems(storeInput({ store }))).toEqual([
      "No native.dev in config.ts. Add identifier, ending in .dev."
    ]);
  });

  it("every Android problem at once comes as one line each, so one run shows every fix", () => {
    const input = storeInput(
      { version: "1.2", store: storeOf({ env: {}, exists: () => false }) },
      { identifier: "com.acme.t.soak" }
    );

    expect(storeProblems(input)).toEqual([
      "The keystore /g/keys/k.jks is not a file.",
      "The env var KS_PASS is not set. It holds a signing password.",
      "The env var KEY_PASS is not set. It holds a signing password.",
      'package.json has version "1.2". Use x.y.z, such as 1.0.0.',
      "The identifier com.acme.t.soak ends in .soak. A store build ships the real identifier."
    ]);
  });

  // Bug: a password lands in the log of a CI run.
  it("a message never carries the value of a variable", () => {
    const store = storeOf({ env: { KS_PASS: "ks-secret-value" }, exists: () => false });
    const text = storeProblems(storeInput({ store, version: "1.2" })).join("\n");

    expect(text).toContain("KEY_PASS");
    expect(text).not.toContain("ks-secret-value");
  });
});

describe("runNative", () => {
  it("build passes the simulator flag and answers true", async () => {
    const done = await runNative("build", settingsOf(), where, {
      target: "ios",
      simulator: true
    });

    expect(done).toBe(true);
    expect(recorder.calls).toEqual([
      ["start"],
      ["build", { target: "ios", simulator: true }],
      ["stop"]
    ]);
    expect(recorder.configs).toEqual([nativeConfigOf(settingsOf(), where, "ios")]);
  });

  it("a debug build passes debug: true to native's build, and the web build carries the profile", async () => {
    const done = await runNative("build", settingsOf(), where, {
      target: "android",
      debug: "full",
      editor: "192.168.1.20:47600"
    });

    expect(done).toBe(true);
    expect(recorder.calls).toEqual([
      ["start"],
      ["build", { target: "android", simulator: undefined, debug: true }],
      ["stop"]
    ]);
    expect(recorder.configs[0]?.web.build).toContain("build --debug --editor 192.168.1.20:47600");
  });

  // Bug: the platform icon resolves but the build never hands it to native, which keeps the placeholder.
  it("a build for android hands native the android icon", async () => {
    const native = {
      ...shippable,
      icon: "assets/icon.png",
      android: { icon: "assets/icon-android.png" }
    };

    await runNative("build", settingsOf({ native }), where, { target: "android" });

    expect(recorder.configs[0]?.app.icon).toBe("assets/icon-android.png");
  });

  // Bug caught: the app of the phone trial is built without the pages it is to try (F275).
  it("a debug build hands --astc-try to the web build", async () => {
    await runNative("build", settingsOf(), where, {
      target: "android",
      debug: "full",
      astcTry: { pages: "ui/main-0,ui/main-1", edge: "1.5" }
    });

    expect(recorder.configs[0]?.web.build).toMatch(
      /build --debug --astc-try ui\/main-0,ui\/main-1 --astc-edge 1\.5$/
    );
  });

  // Bug: a store build makes an .apk Play refuses, or an iOS or plain build gets the Android flag.
  it("aab goes to native's build with --store on Android only", async () => {
    const settings = settingsOf({ native: shippable });
    const options = { version: "1.2.3", store: storeOf() };

    expect(await runNative("build", settings, where, { target: "android", ...options })).toBe(true);
    expect(await runNative("build", settings, where, { target: "ios", ...options })).toBe(true);
    expect(await runNative("build", settings, where, { target: "android" })).toBe(true);
    expect(recorder.calls.filter(call => call[0] === "build")).toEqual([
      ["build", { target: "android", simulator: undefined, aab: true }],
      ["build", { target: "ios", simulator: undefined }],
      ["build", { target: "android", simulator: undefined }]
    ]);
  });

  // Bug: native's store profile refuses the agent page, or a test app ships as an .apk.
  it("a dev store build passes dev to native, with aab on Android only, over the test app's config", async () => {
    const settings = settingsOf({ native: withTestApp });
    const options = { version: "1.2.3", store: storeOf({ dev: true }) };

    expect(await runNative("build", settings, where, { target: "android", ...options })).toBe(true);
    expect(await runNative("build", settings, where, { target: "ios", ...options })).toBe(true);
    expect(recorder.calls.filter(call => call[0] === "build")).toEqual([
      ["build", { target: "android", simulator: undefined, aab: true, dev: true }],
      ["build", { target: "ios", simulator: undefined, dev: true }]
    ]);
    expect(recorder.configs.map(config => config.projectDir)).toEqual([
      "/g/.moku/tauri-dev",
      "/g/.moku/tauri-dev"
    ]);
  });

  // Bug: extrasOf drops the editor of a dev build, and the test app's page never dials the Mac.
  it("a dev store build with an editor builds its page with the link and the plist keys, and without one with --debug alone", async () => {
    const settings = settingsOf({ native: withTestApp });
    const options = { target: "ios", version: "1.2.3", store: storeOf({ dev: true }) };

    await runNative("build", settings, where, { ...options, editor: "192.168.1.20:47600" });
    await runNative("build", settings, where, options);

    expect(recorder.configs[0]?.web.build).toContain("build --debug --editor 192.168.1.20:47600");
    expect(recorder.configs[0]?.ios?.infoPlist).toHaveProperty("NSAppTransportSecurity", {
      NSAllowsLocalNetworking: true
    });
    expect(recorder.configs[1]?.web.build).toMatch(/ build --debug --build-number 12$/);
    expect(recorder.configs[1]).not.toHaveProperty("ios");
  });

  // Bug: extrasOf drops the simulator flag, and a simulator build asks for a device export.
  it("an iOS debug build exports for debugging on a device and not on the simulator", async () => {
    await runNative("build", settingsOf(), where, { target: "ios", debug: "full" });
    await runNative("build", settingsOf(), where, {
      target: "ios",
      debug: "full",
      simulator: true
    });

    expect(recorder.configs.map(config => config.signing?.apple?.exportMethod)).toEqual([
      "debugging",
      undefined
    ]);
  });

  // Bug: a store build drops its number or its version on the way to native.
  it("a store build hands native the version and the number", async () => {
    await runNative("build", settingsOf({ native: shippable }), where, {
      target: "android",
      version: "1.2.3",
      store: storeOf({ buildNumber: 40 })
    });

    expect(recorder.configs[0]?.app).toMatchObject({ version: "1.2.3", buildNumber: "40" });
  });

  // Bug: a plain build stops on a package.json version native would refuse, or loses a good one.
  it("a plain build takes a valid version, and leaves another one to native's fallback", async () => {
    await runNative("build", settingsOf(), where, { target: "ios", version: "1.2.3" });
    await runNative("build", settingsOf(), where, { target: "ios", version: "1.2" });

    expect(recorder.configs[0]?.app.version).toBe("1.2.3");
    expect(recorder.configs[1]?.app).not.toHaveProperty("version");
  });

  // Bug: a refused store build compiles first, and fails long after.
  it("a store problem refuses with one error, a line per problem, and starts nothing", async () => {
    const settings = settingsOf({ native: { ...shippable, identifier: "com.acme.t.soak" } });
    const store = storeOf({ env: {} });

    await expect(
      runNative("build", settings, where, { target: "android", version: "1.2.3", store })
    ).rejects.toThrow(
      new Error(
        "[game] native --store: fix these before a store build.\n" +
          "  The env var KS_PASS is not set. It holds a signing password.\n" +
          "  The env var KEY_PASS is not set. It holds a signing password.\n" +
          "  The identifier com.acme.t.soak ends in .soak. A store build ships the real identifier."
      )
    );
    expect(recorder.configs).toEqual([]);
    expect(recorder.calls).toEqual([]);
  });

  // Bug: the iOS checks ask for an Android keystore, or the other way round.
  it("the store checks follow the target of the command", async () => {
    const settings = settingsOf({ native: { name: "T", identifier: "com.acme.t" } });

    await expect(
      runNative("build", settings, where, { target: "ios", version: "1.2.3", store: storeOf() })
    ).rejects.toThrow("No native.signing.apple in config.ts.");
    await expect(
      runNative("build", settings, where, { target: "android", version: "1.2.3", store: storeOf() })
    ).rejects.toThrow("No native.signing.android in config.ts.");
  });

  // Bug: the store checks land on the plain device build, which Р6 keeps free of them.
  it("a plain iOS build with signing and ios set runs no store check", async () => {
    const native = {
      name: "T",
      identifier: "com.acme.t.soak",
      signing: { apple: { teamId: "ABCDE12345" } },
      ios: { privacyManifest: "ios/PrivacyInfo.xcprivacy" }
    };

    expect(await runNative("build", settingsOf({ native }), where, { target: "ios" })).toBe(true);
    expect(recorder.configs[0]?.app).not.toHaveProperty("buildNumber");
    expect(recorder.configs[0]?.signing?.apple).not.toHaveProperty("exportMethod");
    expect(recorder.calls).toContainEqual(["build", { target: "ios", simulator: undefined }]);
  });

  // Bug: tauri signs with no key or the person's, or the config key stays in the env after the run.
  it("an iOS build or dev with the key in config.ts runs with it in process.env, and puts the earlier env back, also when the build throws", async () => {
    const settings = settingsOf({ native: keyed });
    const person = {
      APPLE_API_KEY: "PERSON0KEY",
      APPLE_API_ISSUER: undefined,
      APPLE_API_KEY_PATH: undefined
    };

    vi.stubEnv("APPLE_API_KEY", "PERSON0KEY");
    vi.stubEnv("APPLE_API_ISSUER", undefined);
    vi.stubEnv("APPLE_API_KEY_PATH", undefined);

    expect(await runNative("build", settings, where, { target: "ios" })).toBe(true);
    expect(keyEnvNow()).toEqual(person);

    recorder.fail = true;

    expect(await runNative("build", settings, where, { target: "ios" })).toBe(false);
    expect(await runNative("dev", settings, where, { target: "ios" })).toBe(false);
    expect(recorder.envs).toEqual([keyedEnv, keyedEnv, keyedEnv]);
    expect(keyEnvNow()).toEqual(person);
    expect(Object.hasOwn(process.env, "APPLE_API_ISSUER")).toBe(false);
  });

  // Bug: a build without the key in config.ts drops the three variables the person set for Tauri.
  it("without the key in config.ts, on another target or another verb, the env stays as it is", async () => {
    const person = {
      APPLE_API_KEY: "PERSON0KEY",
      APPLE_API_ISSUER: "person-issuer",
      APPLE_API_KEY_PATH: undefined
    };

    vi.stubEnv("APPLE_API_KEY", "PERSON0KEY");
    vi.stubEnv("APPLE_API_ISSUER", "person-issuer");
    vi.stubEnv("APPLE_API_KEY_PATH", undefined);

    await runNative("build", settingsOf({ native: shippable }), where, { target: "ios" });
    await runNative("build", settingsOf({ native: keyed }), where, { target: "android" });
    await runNative("clean", settingsOf({ native: keyed }), where, { target: "ios" });

    expect(recorder.envs).toEqual([person, person, person]);
    expect(keyEnvNow()).toEqual(person);
  });

  it("dev runs the native shell on the target", async () => {
    expect(await runNative("dev", settingsOf(), where, { target: "macos" })).toBe(true);
    expect(recorder.calls).toEqual([["start"], ["dev", { target: "macos" }], ["stop"]]);
  });

  it("clean answers true, with or without a target", async () => {
    expect(await runNative("clean", settingsOf(), where, {})).toBe(true);
    expect(await runNative("clean", settingsOf(), where, { target: "ios" })).toBe(true);
    expect(recorder.calls).toEqual([
      ["start"],
      ["clean", { target: undefined }],
      ["stop"],
      ["start"],
      ["clean", { target: "ios" }],
      ["stop"]
    ]);
    expect(recorder.configs[0]).not.toHaveProperty("targets");
  });

  // Bug: an 8 GB test project stays behind, since nothing removes it.
  it("clean runs native once per folder, the given test projects after .moku/tauri", async () => {
    const testProjects = ["/g/.moku/tauri-dev", "/g/.moku/tauri-debug"];

    expect(await runNative("clean", settingsOf(), where, { target: "ios", testProjects })).toBe(
      true
    );
    expect(recorder.configs.map(config => config.projectDir)).toEqual([
      "/g/.moku/tauri",
      "/g/.moku/tauri-dev",
      "/g/.moku/tauri-debug"
    ]);
    expect(recorder.calls.filter(call => call[0] === "clean")).toHaveLength(3);
  });

  // Bug: one folder that will not go hides behind the two that did, or stops them.
  it("a clean that fails on one folder still cleans the others, and answers false", async () => {
    const testProjects = ["/g/.moku/tauri-dev", "/g/.moku/tauri-debug"];

    recorder.failAfter = 2;

    expect(await runNative("clean", settingsOf(), where, { testProjects })).toBe(false);
    expect(recorder.configs).toHaveLength(3);
    expect(recorder.calls.filter(call => call[0] === "stop")).toHaveLength(3);
  });

  it("a throwing verb answers false and still stops the app", async () => {
    recorder.fail = true;

    expect(await runNative("build", settingsOf(), where, { target: "ios" })).toBe(false);
    expect(recorder.calls).toEqual([
      ["start"],
      ["build", { target: "ios", simulator: undefined }],
      ["stop"]
    ]);
  });

  it("doctor answers native's boolean", async () => {
    expect(await runNative("doctor", settingsOf(), where, {})).toBe(true);

    recorder.doctor = false;

    expect(await runNative("doctor", settingsOf(), where, { target: "ios" })).toBe(false);
    expect(recorder.calls).toContainEqual(["doctor", { target: "ios" }]);
  });

  it("a config without native throws the native-section message", async () => {
    await expect(
      runNative("build", resolveConfig({ page: { title: "T" } }), where, { target: "ios" })
    ).rejects.toThrow(
      new Error(
        "[game] config.ts has no native section.\n  Add native: { name, identifier } to config.ts."
      )
    );
    expect(recorder.calls).toEqual([]);
  });

  it("an unknown target names the five targets", async () => {
    await expect(runNative("build", settingsOf(), where, { target: "tvos" })).rejects.toThrow(
      new Error(
        '[game] No native target "tvos".\n  Name one of macos, windows, linux, ios, android.'
      )
    );
    await expect(runNative("doctor", settingsOf(), where, { target: "tvos" })).rejects.toThrow(
      'No native target "tvos"'
    );
    expect(recorder.calls).toEqual([]);
  });

  it("build and dev need a target", async () => {
    await expect(runNative("build", settingsOf(), where, {})).rejects.toThrow(
      new Error(
        "[game] moku-game native build needs a target.\n  Run: moku-game native build ios --simulator."
      )
    );
    await expect(runNative("dev", settingsOf(), where, {})).rejects.toThrow(
      new Error("[game] moku-game native dev needs a target.\n  Run: moku-game native dev ios.")
    );
    expect(recorder.calls).toEqual([]);
  });

  it("a missing @moku-labs/native throws the install message", async () => {
    vi.resetModules();
    vi.doMock("@moku-labs/native", () => {
      throw new Error("Cannot find package '@moku-labs/native'");
    });

    try {
      const fresh = await import("../../../src/app/native");

      await expect(
        fresh.runNative("build", settingsOf(), where, { target: "ios" })
      ).rejects.toThrow(
        new Error(
          "[game] moku-game native needs @moku-labs/native.\n  Install it: bun add -d @moku-labs/native@^0.3.31."
        )
      );
    } finally {
      vi.doMock("@moku-labs/native", () => fakeNative());
      vi.resetModules();
    }
  });

  // Bug: a refused store build waits for native to load, or hides its problem behind the install hint.
  it("the store checks run before native is imported", async () => {
    vi.resetModules();
    vi.doMock("@moku-labs/native", () => {
      throw new Error("Cannot find package '@moku-labs/native'");
    });

    try {
      const fresh = await import("../../../src/app/native");

      await expect(
        fresh.runNative("build", settingsOf(), where, {
          target: "android",
          version: "1.2.3",
          store: storeOf()
        })
      ).rejects.toThrow("[game] native --store:");
    } finally {
      vi.doMock("@moku-labs/native", () => fakeNative());
      vi.resetModules();
    }
  });
});

describe("appleKeyOf", () => {
  // Bug: tauri or altool reads a relative .p8 against a folder of its own and finds no key.
  it("makes the .p8 path absolute: ~/ from the home folder, a relative one from the game; none without the fields", () => {
    const keyPathOf = (apiKeyPath: string): string | undefined =>
      appleKeyOf({ ...shippable, signing: { apple: { ...keyedApple, apiKeyPath } } }, where)
        ?.keyPath;

    expect(keyPathOf("~/k.p8")).toBe("/home/a/k.p8");
    expect(keyPathOf("keys/k.p8")).toBe("/g/keys/k.p8");
    expect(keyPathOf("/keys/k.p8")).toBe("/keys/k.p8");
    expect(appleKeyOf(keyed, where)).toEqual({
      keyId: "CFG0KEY123",
      issuer: "cfg-issuer-uuid",
      keyPath: "/home/a/keys/AuthKey.p8"
    });
    expect(appleKeyOf(shippable, where)).toBeUndefined();
  });
});

describe("uploadArgvOf", () => {
  // Bug: altool gets the .ipa split at a space of the app name, or a flag it does not parse.
  it("hands altool the .ipa as one word and the key by its three flags", () => {
    const key = { keyId: "CFG0KEY123", issuer: "cfg-issuer-uuid", keyPath: "/home/a/k.p8" };

    expect(uploadArgvOf("/g/dist-native/ios/A Memory Missing.ipa", key)).toEqual([
      "xcrun",
      "altool",
      "--upload-app",
      "-f",
      "/g/dist-native/ios/A Memory Missing.ipa",
      "-t",
      "ios",
      "--api-key",
      "CFG0KEY123",
      "--api-issuer",
      "cfg-issuer-uuid",
      "--p8-file-path",
      "/home/a/k.p8"
    ]);
  });
});
