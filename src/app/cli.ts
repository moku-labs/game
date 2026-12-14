/**
 * @file The command line of `moku-game`: the arguments read per command with `node:util`
 * `parseArgs`, then one of `dev`, `build`, `native <verb>`, `keys`, `pack`, `sizes`, `visual`,
 * `pipelines` or `help`. Every seam of the process (the console, the environment, spawning, signals, the watcher,
 * the keys watch, the asset scanner, the in-memory manifest scan, native, Bun's resolver, the visual test runner, the home folder,
 * the file check, the folder listing, the network interfaces, the game's version, the platform, the captured
 * spawn) comes in as
 * `deps`, so a test runs a command with stubs. It returns the exit code and never exits itself. A
 * plain function, on no API.
 */
import path from "node:path";
import { parseArgs } from "node:util";
import type { BrandConsole } from "@moku-labs/common/cli";
import type { ScanOptions } from "../plugins/assets/scan/scan";
import type { Manifest } from "../plugins/assets/types";
import type { parseVisualArgv, runVisualTests } from "../visual";
import { astcTryOf } from "./astc-try";
import { type BuildRun, type DebugLevel, keysArguments, packArguments, runBuild } from "./build";
import type { KeysWatcher } from "./keys";
import { type Interfaces, lanAddressOf } from "./lan";
import {
  debugFolderOf,
  missingPasswords,
  type NativeStore,
  type NativeVerb,
  type NativeVerbOptions,
  type NativeWhere,
  notificationIconOf,
  testProjectsOf,
  uploadArgvOf,
  uploadFolderOf,
  uploadKeyOf
} from "./native";
import { runPipelines } from "./pipelines";
import {
  checkFiles,
  loadSettings,
  PIPELINES_FILE,
  type ServeRun,
  serveChild,
  serveParent
} from "./serve";
import { runSizes } from "./sizes";
import type { ResolvedGameConfig } from "./types";
import { runVisual } from "./visual";

/** The part of the branded console the command line writes through. */
export type CliUi = Pick<BrandConsole, "info" | "warn" | "error" | "line">;

/** A signal the command line listens to or hands on. */
export type Signal = "SIGINT" | "SIGTERM" | "SIGHUP";

/** How a child process is started. `Bun.spawn` takes it. */
export type SpawnOptions = {
  /** The working directory; the parent's when left out. */
  cwd?: string;
  /** The whole environment of the child. */
  env: Readonly<Record<string, string | undefined>>;
  /** The child writes to the parent's terminal. */
  stdio: ["inherit", "inherit", "inherit"];
  /** True to run the child in its own process group, so Ctrl+C reaches the parent only. */
  detached?: boolean;
};

/** A started child process, the part the command line uses. Bun's `Subprocess` fits it. */
export type Child = {
  /** Resolves to the exit code. */
  readonly exited: Promise<number>;
  /**
   * Sends a signal.
   *
   * @param signal - The signal.
   */
  kill(signal?: Signal): void;
};

/** The visual test runner of `@moku-labs/game/visual`, the part `moku-game visual` calls. */
export type VisualRunner = {
  /** Reads the flags of the runner. */
  parseVisualArgv: typeof parseVisualArgv;
  /** Plays the tests and compares every checkpoint with its baselines. */
  runVisualTests: typeof runVisualTests;
};

/** A folder watcher. `fs.watch` gives one. */
export type Watcher = {
  /** Stops watching. */
  close(): void;
};

/** A file of a folder, as `CliDeps.listFiles` lists it. */
export type ListedFile = {
  /** The file name, without the folder. */
  name: string;
  /** When the file was last written, ms since the epoch. */
  mtimeMs: number;
};

/** The process seams of the command line. `src/cli.ts` gives the real ones, a test gives stubs. */
export type CliDeps = {
  /** Where every line goes. */
  ui: CliUi;
  /** The environment the bin started with. `MOKU_GAME_CHILD=1` marks a re-run of the bin. */
  env: Readonly<Record<string, string | undefined>>;
  /** The working directory every relative path resolves against. */
  cwd: string;
  /** The Bun that runs the bin. */
  execPath: string;
  /** The arguments that run the bin again after the Bun: `[Bun.main]`. */
  self: readonly string[];
  /** Starts a child process. */
  spawn: (command: string[], options: SpawnOptions) => Child;
  /** Listens to a signal; the returned function stops listening. */
  onSignal: (signal: Signal, handler: () => void) => () => void;
  /** Watches a folder; the listener gets the event name, `"rename"` for an added or removed file. */
  watch: (folder: string, listener: (event: string) => void) => Watcher;
  /**
   * Starts the keys watch of a checked game for raw `dev`: one scan before it resolves, then one
   * per save of an asset or a strings file. `close()` stops it.
   */
  watchKeys: (root: string, settings: ResolvedGameConfig) => Promise<KeysWatcher>;
  /** Runs the asset scanner's command line with the string tools; answers its exit code. */
  assets: (argv: string[]) => Promise<number>;
  /**
   * Scans the assets of a game and answers its manifest in memory, with nothing written; only
   * `moku-game sizes` reads it. A scan that fails throws.
   */
  scanManifest: (options: ScanOptions) => Promise<Manifest>;
  /** Runs one native verb through `@moku-labs/native`; answers whether it succeeded. */
  native: (
    verb: NativeVerb,
    settings: ResolvedGameConfig,
    where: NativeWhere,
    options: NativeVerbOptions
  ) => Promise<boolean>;
  /** Bun's resolver: the file a specifier gives from a folder. */
  resolve: (specifier: string, from: string) => string;
  /** Imports the written page; its default export is the bundle a Bun server serves. */
  loadPage: (file: string) => Promise<{ default: Response | Bun.HTMLBundle }>;
  /** Loads the visual test runner; only `moku-game visual` needs it. */
  visual: () => Promise<VisualRunner>;
  /** Wall-clock ms; the build id of a debug build. */
  now: () => number;
  /** The home folder: a `~/` of a keystore path starts there, and `.moku/link-keys` is in it. */
  home: string;
  /** Tells whether a file is there; the keystore check of `--store`. */
  exists: (path: string) => boolean;
  /**
   * The files of a folder, none for a missing folder; `--upload` and the install lines of an iOS
   * debug build find the newest `.ipa` with it.
   */
  listFiles: (folder: string) => readonly ListedFile[];
  /** The network interfaces of this computer, `os.networkInterfaces()`; only `--editor lan` reads them. */
  interfaces: () => Interfaces;
  /** The `version` of `<root>/package.json`, `undefined` for a missing file or field. */
  readPackageVersion: (root: string) => string | undefined;
  /** The operating system, `process.platform`: `moku-game pipelines` records in WebKit, on a Mac only. */
  platform: string;
  /**
   * Runs a command to its end and answers its exit code and what it printed; `pipelines` runs swiftc and its host. An
   * aborted `signal` kills the command, and the answer comes once it exited.
   */
  capture: (
    command: string[],
    options: { cwd?: string; signal?: AbortSignal }
  ) => Promise<Captured>;
};

/** What a command run to its end by `CliDeps.capture` gave. */
export type Captured = {
  /** The exit code. */
  exitCode: number;
  /** What it printed on stdout. */
  stdout: string;
  /** What it printed on stderr. */
  stderr: string;
};

/**
 * What `--store`, `--build-number`, `--dev` and `--upload` read to: a store build with its number,
 * the test app with `dev`, the upload after the build with `upload`, or nothing.
 */
type NativeStoreFlags =
  | { store: true; buildNumber: number; dev?: true; upload?: true }
  | { store?: never };

/** The commands of the line that run something; `help` only prints. */
type Command =
  | "dev"
  | "build"
  | "native"
  | "keys"
  | "pack"
  | "astc"
  | "sizes"
  | "visual"
  | "pipelines";

/** The flags every command takes. */
const GLOBAL_OPTIONS = ["root", "preload", "serve-plugin", "help"] as const;

/** Every flag of the line, as `parseArgs` reads it. */
const ALL_OPTIONS = {
  root: { type: "string" },
  preload: { type: "string", multiple: true },
  "serve-plugin": { type: "string", multiple: true },
  help: { type: "boolean", short: "h" },
  port: { type: "string" },
  packed: { type: "boolean" },
  out: { type: "string" },
  simulator: { type: "boolean" },
  check: { type: "boolean" },
  "no-cache": { type: "boolean" },
  "no-astc": { type: "boolean" },
  "astc-try": { type: "string" },
  "astc-edge": { type: "string" },
  tests: { type: "string" },
  url: { type: "string" },
  update: { type: "boolean" },
  only: { type: "string", multiple: true },
  "no-pixels": { type: "boolean" },
  "no-verify-frames": { type: "boolean" },
  "no-log-errors": { type: "boolean" },
  pixels: { type: "boolean" },
  dir: { type: "string" },
  webgl: { type: "boolean" },
  debug: { type: "string" },
  editor: { type: "string" },
  store: { type: "boolean" },
  dev: { type: "boolean" },
  "build-number": { type: "string" },
  upload: { type: "boolean" },
  json: { type: "boolean" }
} as const;

/** The flags of `visual` that `parseVisualArgv` reads, in the runner's words. */
const VISUAL_FLAGS =
  /^(?:update|only|no-pixels|pixels|dir|webgl|packed|no-verify-frames|no-log-errors)$/;

/** The flags of one command besides the global ones. */
const COMMAND_OPTIONS: Readonly<Record<Command, readonly (keyof typeof ALL_OPTIONS)[]>> = {
  dev: ["port", "packed"],
  build: ["out", "debug", "editor", "no-astc", "astc-try", "astc-edge", "build-number"],
  native: [
    "simulator",
    "debug",
    "editor",
    "store",
    "dev",
    "build-number",
    "upload",
    "astc-try",
    "astc-edge"
  ],
  keys: ["check"],
  pack: ["no-cache", "no-astc", "astc-try", "astc-edge"],
  astc: ["astc-edge"],
  sizes: ["json"],
  visual: [
    "tests",
    "url",
    "update",
    "only",
    "no-pixels",
    "pixels",
    "dir",
    "webgl",
    "packed",
    "no-verify-frames",
    "no-log-errors"
  ],
  pipelines: ["out"]
};

/** The native verbs, in the order the messages name them. */
const NATIVE_VERBS: readonly NativeVerb[] = ["build", "dev", "doctor", "clean"];

/** The command words, in the order the messages name them. */
const COMMAND_NAMES = "dev, build, native, keys, pack, astc, sizes, visual, pipelines, help";

/** The tests module of a game, under the game folder. */
const VISUAL_TESTS = path.join("tests", "visual", "index.ts");

/** The port of `moku-game dev` without `--port`. */
const DEFAULT_PORT = "3000";

/** The highest port number. */
const MAX_PORT = 65_535;

/** The highest `--build-number`, the top of an Android `versionCode`. */
const MAX_BUILD_NUMBER = 2_100_000_000;

/** A host of `--editor`: a name or an IPv4 address, or an IPv6 address in brackets. */
const EDITOR_HOST = /^(?:[\w.-]+|\[[\da-f:.]+\])$/i;

/** The host of `--editor` that stands for the LAN address of this computer: `lan` or `lan:<port>`. */
const LAN_HOST = "lan";

/** The port of `--editor lan` without one: the editor's LAN listener. */
const EDITOR_PORT = "47600";

/** The value a bare `--debug` reads as: the full profile, with no alias note. */
const BARE_DEBUG = "";

/** The one line `--debug=full` prints: the alias builds the same page as `--debug`. */
const FULL_ALIAS_NOTE = "--debug already includes control; =full is no longer needed";

/** The text of `moku-game help`. */
const USAGE = [
  "moku-game <command> [options]",
  "",
  "  dev [--port 3000] [--packed]          serve the game with hot reload",
  "  build [--out dist/web] [--no-astc] [--debug [--editor host:port|lan] [--astc-try <page ids>|passing [--astc-edge n]]] [--build-number <n>]  pack the assets and build the page; --debug adds the editor agent and control; --build-number <n> sets MOKU_PUBLIC_BUILD_NUMBER",
  "  native build <target> [--simulator] [--debug [--editor host:port|lan]]  build the native app (ios, macos, android)",
  "  native build <target> --store --build-number <n>  a store build: an .aab on android, an .ipa on ios",
  "  native build <target> --store --dev --build-number <n> [--editor host:port|lan]  a store-signed test app from native.dev",
  "  native build ios --store --build-number <n> --upload  a store build, then the upload to App Store Connect",
  "  native dev <target>                   run the native shell on the dev server",
  "  native doctor | native clean          check or remove the native project",
  "  keys [--check]                        write generated/assets.ts and generated/manifest.json",
  "  pack [--no-cache] [--no-astc] [--astc-try <page ids>|passing [--astc-edge n]]  pack the assets into dist/assets; --no-astc writes WebP only, no astcenc; --astc-try writes atlas pages as ASTC too, for a trial",
  "  astc [--astc-edge n]                  print what every atlas page would cost and look like as ASTC; writes no pack",
  "  sizes [--json]                        print drawn sizes from the visual baselines",
  "  visual [--update] [--only <name>]     run tests/visual/index.ts: headless, pixels on a Mac",
  "    [--no-pixels | --pixels] [--webgl] [--packed] [--no-verify-frames] [--no-log-errors] [--dir tests/visual/baselines]",
  "    [--tests tests/visual/index.ts] [--url <url>]",
  "  pipelines [--out generated/pipelines.json]  record the GPU programs in WebKit (macOS) for the start's Worker",
  "  help                                  print this text",
  "",
  "Every command: --root <dir> (default .), --preload <path>, --serve-plugin <path>."
] as const;

/** The flags of a command, read and resolved. */
type Parsed = {
  /** The command. */
  command: Command;
  /** The arguments after the command word. */
  rest: readonly string[];
  /** The game folder, absolute. */
  root: string;
  /** The `--preload` files, absolute, in order. */
  preload: readonly string[];
  /** The `--serve-plugin` files, absolute, in order. */
  servePlugins: readonly string[];
  /** The values of the command's own flags. */
  values: ReturnType<typeof parseStrict>["values"];
};

/**
 * Tells whether a word is a command of the line that runs something.
 *
 * @param word - The first positional argument.
 * @returns True for `dev`, `build`, `native`, `keys`, `pack`, `astc`, `sizes`, `visual` and `pipelines`.
 */
function isCommand(word: string): word is Command {
  return Object.hasOwn(COMMAND_OPTIONS, word);
}

/**
 * Reads the message of anything that was thrown.
 *
 * @param failure - What the `catch` caught.
 * @returns The message.
 */
function messageOf(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure);
}

/**
 * Reads the arguments without refusing anything, to find the command and the raw flags.
 *
 * @param argv - The arguments after the bin.
 * @returns The positionals, the values and the tokens.
 */
function parseLoose(argv: readonly string[]) {
  return parseArgs({
    args: [...argv],
    options: ALL_OPTIONS,
    strict: false,
    allowPositionals: true,
    tokens: true
  });
}

/**
 * Reads the arguments of a command whose flags were checked.
 *
 * @param argv - The arguments after the bin.
 * @returns The values and the positionals.
 */
function parseStrict(argv: readonly string[]) {
  return parseArgs({ args: [...argv], options: ALL_OPTIONS, strict: true, allowPositionals: true });
}

/**
 * Refuses a flag the command does not take, a flag without its value, and a value given to a
 * switch.
 *
 * @param command - The command.
 * @param tokens - The tokens of the loose read.
 * @throws {Error} Naming the command and the flag.
 */
function checkTokens(command: Command, tokens: ReturnType<typeof parseLoose>["tokens"]): void {
  const names = new Set<string>([...GLOBAL_OPTIONS, ...COMMAND_OPTIONS[command]]);
  const allowed = new Map(
    Object.entries(ALL_OPTIONS)
      .filter(([name]) => names.has(name))
      .map(([name, option]) => [name, option.type])
  );

  for (const token of tokens) {
    if (token.kind !== "option") continue;

    const type = allowed.get(token.name);

    if (type === undefined) {
      throw new Error(`[game] ${command}: unknown option "${token.rawName}".`);
    }

    const missing =
      token.value === undefined || (token.inlineValue !== true && token.value.startsWith("-"));

    if (type === "string" && missing) {
      throw new Error(`[game] ${command}: "${token.rawName}" needs a value.`);
    }

    if (type === "boolean" && token.inlineValue === true) {
      throw new Error(`[game] ${command}: "${token.rawName}" takes no value.`);
    }
  }
}

/**
 * Reads the command line into one command with its flags, the paths resolved against the
 * working directory. A bare `--debug` reads as `--debug=` (the empty value, the full profile): a
 * string flag without its value would take the next word.
 *
 * @param given - The arguments after the bin.
 * @param cwd - The working directory.
 * @returns The command, `"help"`, or `undefined` when no command is named.
 * @throws {Error} When the command is unknown or a flag is refused.
 */
function parseCommand(given: readonly string[], cwd: string): Parsed | "help" | undefined {
  const argv = given.map(word => (word === "--debug" ? `--debug=${BARE_DEBUG}` : word));
  const loose = parseLoose(argv);
  const word = loose.positionals[0];

  if (loose.values.help === true || word === "help") return "help";
  if (word === undefined) return undefined;

  if (!isCommand(word)) {
    throw new Error(`[game] moku-game: no command "${word}". Name one of ${COMMAND_NAMES}.`);
  }

  checkTokens(word, loose.tokens);

  const { values, positionals } = parseStrict(argv);
  const resolveAll = (files: readonly string[] | undefined): string[] =>
    (files ?? []).map(file => path.resolve(cwd, file));

  return {
    command: word,
    rest: positionals.slice(1),
    root: path.resolve(cwd, values.root ?? "."),
    preload: resolveAll(values.preload),
    servePlugins: resolveAll(values["serve-plugin"]),
    values
  };
}

/**
 * Refuses arguments after the command word beyond the ones it takes.
 *
 * @param parsed - The command line.
 * @param count - How many positional arguments the command takes.
 * @throws {Error} Naming the first extra argument.
 */
function refuseExtra(parsed: Parsed, count: number): void {
  const extra = parsed.rest[count];

  if (extra === undefined) return;

  // `--debug full` reads as `--debug` and an argument: say how to write the profile.
  const profile = parsed.values.debug !== undefined && (extra === "full" || extra === "read");
  const spelled = extra === "read" ? "--debug=read" : "--debug";
  const advice = profile ? ` Write ${spelled}.` : "";

  throw new Error(`[game] ${parsed.command}: unexpected argument "${extra}".${advice}`);
}

/**
 * Reads `--debug`: no flag is a release page, a bare flag or its alias `full` every command,
 * `read` the read and cosmetic commands only.
 *
 * @param value - The value of the flag, the empty value for a bare `--debug`.
 * @param command - The command word, for the message.
 * @returns The profile, or `undefined` without the flag.
 * @throws {Error} When the value is another word.
 * @example
 * ```ts
 * debugLevelOf(""); // "full"
 * ```
 */
function debugLevelOf(
  value: string | undefined,
  command: Command = "build"
): DebugLevel | undefined {
  if (value === BARE_DEBUG) return "full";
  if (value === undefined || value === "read" || value === "full") return value;

  throw new Error(`[game] ${command}: --debug takes no value, "read" or "full", got "${value}".`);
}

/**
 * Prints the alias note once when the command line spells the full profile out: `--debug=full`
 * builds the same page as `--debug`.
 *
 * @param parsed - The command line.
 * @param ui - The console.
 */
function noteFullAlias(parsed: Parsed, ui: CliUi): void {
  if (parsed.values.debug === "full") ui.info(FULL_ALIAS_NOTE);
}

/**
 * Reads `--editor`: the `host:port` the page agent of a debug page dials. `lan` stands for the LAN
 * address of this computer at port 47600, `lan:<port>` at that port; only then are the interfaces
 * read.
 *
 * @param value - The value of the flag.
 * @param command - The command word, for the message.
 * @param interfaces - The network interfaces of this computer.
 * @returns The address.
 * @throws {Error} When the value is not a host and a whole port from 1 to 65535, or `lan` finds no
 *   LAN address.
 * @example
 * ```ts
 * editorOf("lan:47601", "build", () => ({ en0: [{ address: "192.168.1.5", family: "IPv4", internal: false }] })); // "192.168.1.5:47601"
 * ```
 */
function editorOf(value: string, command: Command, interfaces: () => Interfaces): string {
  const given = value === LAN_HOST ? `${LAN_HOST}:${EDITOR_PORT}` : value;
  const colon = given.lastIndexOf(":");
  const host = given.slice(0, Math.max(colon, 0));
  const port = given.slice(colon + 1);
  const isAddress =
    colon > 0 &&
    EDITOR_HOST.test(host) &&
    /^\d+$/.test(port) &&
    Number(port) >= 1 &&
    Number(port) <= MAX_PORT;

  if (!isAddress) throw new Error(`[game] ${command}: --editor takes host:port, got "${value}".`);
  if (host !== LAN_HOST) return given;

  const lan = lanAddressOf(interfaces());

  if (lan === undefined) {
    throw new Error(
      `[game] ${command}: --editor lan found no LAN address on this computer.\n  Connect to a Wi-Fi or give --editor host:port.`
    );
  }

  return `${lan}:${port}`;
}

/**
 * Reads `--port`: an integer 0-65535, 3000 when left out.
 *
 * @param given - The value of the flag.
 * @returns The port.
 * @throws {Error} When the value is not a port.
 * @example
 * ```ts
 * portOf(undefined); // 3000
 * ```
 */
function portOf(given: string | undefined): number {
  const text = given ?? DEFAULT_PORT;
  const port = Number(text);
  const isPort = /^\d+$/.test(text) && port <= MAX_PORT;

  if (!isPort) {
    throw new Error(`[game] dev: --port must be an integer 0-65535, got "${text}".`);
  }

  return port;
}

/**
 * Runs `moku-game dev`: the parent, or the server child the parent started.
 *
 * @param parsed - The command line.
 * @param deps - The process seams.
 * @returns The exit code.
 */
function runServe(parsed: Parsed, deps: CliDeps): Promise<number> {
  refuseExtra(parsed, 0);

  const run: ServeRun = {
    root: parsed.root,
    port: portOf(parsed.values.port),
    packed: parsed.values.packed === true,
    preload: parsed.preload,
    servePlugins: parsed.servePlugins
  };

  return deps.env.MOKU_GAME_CHILD === "1" ? serveChild(run, deps) : serveParent(run, deps);
}

/**
 * The command that runs `moku-game` again for native's web build and dev server, with the runner
 * flags, every word quoted.
 *
 * @param parsed - The command line.
 * @param deps - The Bun and the bin.
 * @returns The command text.
 */
function selfCommand(parsed: Parsed, deps: CliDeps): string {
  const runnerFlags = [
    ...parsed.preload.flatMap(file => ["--preload", file]),
    ...parsed.servePlugins.flatMap(file => ["--serve-plugin", file])
  ];

  return [deps.execPath, ...deps.self, "--root", parsed.root, ...runnerFlags]
    .map(word => JSON.stringify(word))
    .join(" ");
}

/**
 * Reads the verb of `moku-game native`.
 *
 * @param word - The first argument after `native`.
 * @returns The verb.
 * @throws {Error} When the verb is missing or unknown.
 */
function nativeVerbOf(word: string | undefined): NativeVerb {
  const verb = NATIVE_VERBS.find(name => name === word);

  if (word === undefined) {
    throw new Error("[game] native: name a verb: build, dev, doctor, clean.");
  }

  if (verb === undefined) {
    throw new Error(`[game] native: no verb "${word}". Name one of build, dev, doctor, clean.`);
  }

  return verb;
}

/**
 * Runs `moku-game native <verb> [<target>]` through native.
 *
 * @param parsed - The command line.
 * @param deps - The process seams.
 * @returns `0` when the verb, and an `--upload` after it, succeeded, `1` when native reported a
 *   failure.
 * @throws {Error} When the verb is missing or unknown, native refuses the config or target, or the
 *   upload fails.
 */
async function runNativeVerb(parsed: Parsed, deps: CliDeps): Promise<number> {
  const [word, target] = parsed.rest;
  const verb = nativeVerbOf(word);

  refuseExtra(parsed, 2);

  const astcTry = nativeAstcTryOf(parsed);

  // `--store` reads first: its refusal of `--debug` names the store on every target.
  const store = nativeStoreOf(parsed, verb, target);
  const debug = nativeDebugOf(parsed, verb, target, deps.interfaces);

  noteFullAlias(parsed, deps.ui);

  const settings = await loadSettings(parsed.root);
  const version = deps.readPackageVersion(parsed.root);
  const where: NativeWhere = {
    cwd: parsed.root,
    command: selfCommand(parsed, deps),
    home: deps.home
  };
  const options: NativeVerbOptions = {
    ...(target === undefined ? {} : { target }),
    ...(verb === "build" && parsed.values.simulator === true ? { simulator: true } : {}),
    ...debug,
    ...(astcTry === undefined ? {} : { astcTry }),
    ...(version === undefined ? {} : { version }),
    ...(verb === "clean" ? testProjectsThere(parsed.root, deps) : {})
  };

  // `nativeDebugOf` lets a named target through on Android and iOS only.
  const isNamedDebugApp = debug.debug !== undefined && target !== undefined;

  if (isNamedDebugApp) {
    deps.ui.warn(
      "native: a DEBUG app with the editor agent, installed beside the store app. Never ship it to a store."
    );
  }

  const isAndroidBuild = verb === "build" && target === "android";

  if (store.store === true) {
    options.store = storeBlockOf(store, settings, deps);
    warnIosStore(settings, target, deps.ui);
  } else if (isAndroidBuild) {
    prepareAndroidBuild(settings, options, parsed.root, deps);
  }

  if (!(await deps.native(verb, settings, where, options))) return 1;

  // A failed build never reaches the install lines or the upload.
  const isIosDebugBuild = verb === "build" && target === "ios" && debug.debug !== undefined;

  if (isIosDebugBuild) {
    printInstallLines(parsed, deps);
  }

  return options.store?.upload === true ? uploadIpa(settings, where, options.store, deps) : 0;
}

/**
 * Prints how the `.ipa` of a green iOS debug device build reaches an iPhone by cable: the two
 * `xcrun devicectl` lines with the newest `.ipa` of the debug folder, or the way through Xcode when
 * the folder has none. A simulator build has no `.ipa`, so it prints nothing.
 *
 * @param parsed - The command line.
 * @param deps - The seams of the process.
 */
function printInstallLines(parsed: Parsed, deps: CliDeps): void {
  if (parsed.values.simulator === true) return;

  const folder = debugFolderOf(parsed.root);
  const ipa = newestIpaOf(folder, deps);

  if (ipa === undefined) {
    deps.ui.info(
      `native: no .ipa in ${folder}; open it in Xcode → Window → Devices and Simulators to install.`
    );

    return;
  }

  deps.ui.info("native: install it on an iPhone by cable:");
  deps.ui.line("  xcrun devicectl list devices");
  deps.ui.line(`  xcrun devicectl device install app --device <name or id> "${ipa}"`);
}

/**
 * Picks the newest `.ipa` of a folder by the time it was written.
 *
 * @param folder - The folder native leaves the `.ipa` in.
 * @param deps - The seams of the process.
 * @returns The file, absolute, or `undefined` when the folder has none.
 */
function newestIpaOf(folder: string, deps: CliDeps): string | undefined {
  let newest: ListedFile | undefined;

  for (const file of deps.listFiles(folder)) {
    const isNewer = newest === undefined || file.mtimeMs > newest.mtimeMs;

    if (file.name.endsWith(".ipa") && isNewer) newest = file;
  }

  return newest === undefined ? undefined : path.join(folder, newest.name);
}

/**
 * Uploads the newest `.ipa` of a green iOS store build to App Store Connect with `xcrun altool`
 * and the team key, the one of `config.ts` or the env's. The lines name the `.ipa`, never an id
 * or the key path.
 *
 * @param settings - The resolved `config.ts` of the game.
 * @param where - The game folder and the home folder.
 * @param store - The store block of the build.
 * @param deps - The seams of the process.
 * @returns `0` once altool uploaded.
 * @throws {Error} When there is no key or no `.ipa`, or altool exits with another code than 0.
 */
async function uploadIpa(
  settings: ResolvedGameConfig,
  where: NativeWhere,
  store: NativeStore,
  deps: CliDeps
): Promise<number> {
  const key = uploadKeyOf(settings.native, where, deps.env);

  // The store checks refuse a build with no key, so only a native that skips them gets here.
  if (key === undefined) throw new Error("[game] native: --upload needs an App Store Connect key.");

  const folder = uploadFolderOf(where.cwd, store);
  const ipa = newestIpaOf(folder, deps);

  if (ipa === undefined) throw new Error(`[game] native: no .ipa in ${folder} to upload.`);

  deps.ui.info(`native: uploading ${ipa} to App Store Connect.`);

  const child = deps.spawn(uploadArgvOf(ipa, key), {
    env: deps.env,
    stdio: ["inherit", "inherit", "inherit"]
  });
  const code = await child.exited;

  if (code !== 0) throw new Error(`[game] native: the upload failed (altool exit ${code}).`);

  deps.ui.info("native: uploaded. TestFlight shows the build after Apple processes it.");

  return 0;
}

/**
 * The store block of a verb: the number, the test app's mark, and the seams of the store checks.
 *
 * @param store - What `--store` read to.
 * @param settings - The resolved `config.ts` of the game.
 * @param deps - The seams of the process.
 * @returns The block.
 * @throws {Error} When `--dev` comes with no `native.dev`.
 */
function storeBlockOf(
  store: Extract<NativeStoreFlags, { store: true }>,
  settings: ResolvedGameConfig,
  deps: CliDeps
): NonNullable<NativeVerbOptions["store"]> {
  if (store.dev === true) refuseNoTestApp(settings);

  return {
    buildNumber: store.buildNumber,
    ...(store.dev === true ? { dev: true } : {}),
    ...(store.upload === true ? { upload: true } : {}),
    env: deps.env,
    exists: deps.exists
  };
}

/**
 * Finds the test projects of a game, for `moku-game native clean`.
 *
 * @param root - The game folder.
 * @param deps - The seams of the process.
 * @returns The projects that exist, none of the key when there is no such folder.
 */
function testProjectsThere(root: string, deps: CliDeps): Pick<NativeVerbOptions, "testProjects"> {
  const testProjects = testProjectsOf(root).filter(folder => deps.exists(folder));

  return testProjects.length === 0 ? {} : { testProjects };
}

/**
 * Refuses `--dev` for a game with no test app, with a line native could not give.
 *
 * @param settings - The resolved `config.ts` of the game.
 * @throws {Error} When `config.ts` has no `native.dev`.
 */
function refuseNoTestApp(settings: ResolvedGameConfig): void {
  if (settings.native?.dev !== undefined) return;

  throw new Error(
    "[game] native --dev: config.ts has no native.dev.\n  Add native.dev: { identifier } with an id ending in .dev."
  );
}

/**
 * Keeps a plain Android build going without its passwords: Gradle would refuse the signing block
 * only after the compile, and a teammate with no key still builds. The result is an unsigned `.apk`.
 *
 * @param settings - The resolved `config.ts` of the game.
 * @param options - The verb options.
 * @param deps - The seams of the process.
 */
function leaveKeyOut(
  settings: ResolvedGameConfig,
  options: NativeVerbOptions,
  deps: CliDeps
): void {
  const missing = missingPasswords(settings.native?.signing?.android, deps.env);

  if (missing.length === 0) return;

  options.unsigned = true;
  deps.ui.warn(`native: ${missing.join(", ")} not set, so this build is an unsigned .apk.`);
}

/**
 * Readies an Android build that is not for the store, plain or debug: it warns about the icon of
 * the reminders, and a plain one leaves the upload key out when its passwords are not set. The
 * store checks refuse what these only warn about.
 *
 * @param settings - The resolved `config.ts` of the game.
 * @param options - The verb options, with the debug level of a debug build.
 * @param root - The game folder.
 * @param deps - The seams of the process.
 */
function prepareAndroidBuild(
  settings: ResolvedGameConfig,
  options: NativeVerbOptions,
  root: string,
  deps: CliDeps
): void {
  warnNotificationIcon(settings, root, deps);

  if (options.debug === undefined) leaveKeyOut(settings, options, deps);
}

/**
 * Warns about the status-bar icon of the reminders on an Android build that is not for the store:
 * a game that names `notify` with no icon, or an icon that is not a file. The build goes on.
 *
 * @param settings - The resolved `config.ts` of the game.
 * @param root - The game folder.
 * @param deps - The seams of the process.
 */
function warnNotificationIcon(settings: ResolvedGameConfig, root: string, deps: CliDeps): void {
  if (!settings.system.includes("notify")) return;

  const icon = notificationIconOf(settings, root);

  if (icon === undefined) {
    deps.ui.warn(
      "native: config.system names notify, but native.android.notificationIcon is not set, so Android draws the app icon as a solid shape in the status bar. A --store build refuses this."
    );

    return;
  }

  if (!deps.exists(icon)) deps.ui.warn(`native: the notification icon ${icon} is not a file.`);
}

/**
 * Warns about what App Store Connect asks for on an iOS store build. Neither stops the build.
 *
 * @param settings - The resolved `config.ts` of the game.
 * @param target - The target the command line names.
 * @param ui - The console.
 */
function warnIosStore(settings: ResolvedGameConfig, target: string | undefined, ui: CliUi): void {
  const native = settings.native;

  if (target !== "ios" || native === undefined) return;

  if (native.ios?.privacyManifest === undefined) {
    ui.warn(
      "native: --store on ios with no native.ios.privacyManifest. App Store Connect asks for one."
    );
  }

  if (native.ios?.infoPlist?.ITSAppUsesNonExemptEncryption === undefined) {
    ui.warn(
      "native: --store on ios with no ITSAppUsesNonExemptEncryption in native.ios.infoPlist. App Store Connect asks on every upload without it."
    );
  }
}

/**
 * Reads `--astc-try` of `moku-game native`: a debug app's only.
 *
 * @param parsed - The command line.
 * @returns The flags, or `undefined` without them.
 * @throws {Error} When a store build or a build without `--debug` has them, or a value is refused.
 */
function nativeAstcTryOf(parsed: Parsed): NativeVerbOptions["astcTry"] {
  const { store, debug } = parsed.values;
  const astcTry = astcTryOf("native", parsed.values["astc-try"], parsed.values["astc-edge"]);

  if (astcTry === undefined) return undefined;
  if (store === true) throw new Error("[game] native: --astc-try never goes into a store build.");
  if (debug === undefined) throw new Error("[game] native: --astc-try goes with --debug.");

  return astcTry;
}

/**
 * Reads `--debug` and `--editor` of `moku-game native`: they go with `native build android` and
 * `native build ios` only for now. A dev store build (`--store --dev`) takes `--editor` alone,
 * which `nativeStoreOf` has let through.
 *
 * @param parsed - The command line.
 * @param verb - The native verb.
 * @param target - The target the command line names, unchecked.
 * @param interfaces - The network interfaces of this computer, for `--editor lan`.
 * @returns The profile and the editor address, `lan` read to the LAN address, each only when given.
 * @throws {Error} When either goes with another verb, `--editor` comes without `--debug` outside a
 *   dev store build, a value is refused, or the target is neither `android` nor `ios`.
 */
function nativeDebugOf(
  parsed: Parsed,
  verb: NativeVerb,
  target: string | undefined,
  interfaces: () => Interfaces
): Pick<NativeVerbOptions, "debug" | "editor"> {
  const debug = debugLevelOf(parsed.values.debug, "native");
  const editor = parsed.values.editor;
  const isTestApp = parsed.values.store === true && parsed.values.dev === true;

  if (debug === undefined && editor === undefined) return {};
  if (verb !== "build") throw new Error("[game] native: --debug goes with native build only.");
  if (isTestApp && editor !== undefined) return { editor: editorOf(editor, "native", interfaces) };
  if (debug === undefined) throw new Error("[game] native: --editor goes with --debug.");

  if (target !== undefined && target !== "android" && target !== "ios") {
    throw new Error(`[game] native: --debug builds Android and iOS only for now (got ${target}).`);
  }

  return editor === undefined
    ? { debug }
    : { debug, editor: editorOf(editor, "native", interfaces) };
}

/**
 * Reads `--build-number`: a whole number from 1 to the top of an Android `versionCode`.
 *
 * @param value - The value of the flag.
 * @param command - The command that reads it, named in the error: `native` or `build`.
 * @returns The number.
 * @throws {Error} When the value is anything else.
 * @example
 * ```ts
 * buildNumberOf("12", "build"); // 12
 * ```
 */
function buildNumberOf(value: string, command: "native" | "build"): number {
  const number = Number(value);
  const isBuildNumber = /^\d+$/.test(value) && number >= 1 && number <= MAX_BUILD_NUMBER;

  if (isBuildNumber) return number;

  throw new Error(
    `[game] ${command}: --build-number takes an integer from 1 to ${MAX_BUILD_NUMBER}, got "${value}".`
  );
}

/**
 * Refuses the flags that go with `--store` on a command line without it.
 *
 * @param parsed - The command line.
 * @throws {Error} When `--dev`, `--upload` or `--build-number` is given, naming the first of them.
 */
function refuseWithoutStore(parsed: Parsed): void {
  const { dev, upload, "build-number": number } = parsed.values;

  if (dev === true) throw new Error("[game] native: --dev goes with --store.");
  if (upload === true) throw new Error("[game] native: --upload goes with --store.");
  if (number !== undefined) throw new Error("[game] native: --build-number goes with --store.");
}

/**
 * Reads `--store`, `--build-number`, `--dev` and `--upload` of `moku-game native`, before any
 * config is read: they go with `native build ios` and `native build android` only, one number for
 * both stores, `--dev` turns the store build into the test app, which may take `--editor`, and
 * `--upload` sends an iOS one to App Store Connect.
 *
 * @param parsed - The command line.
 * @param verb - The native verb.
 * @param target - The target the command line names, unchecked.
 * @returns The store flag, the number, `dev` and `upload`, or nothing without them.
 * @throws {Error} When the first two go without each other or with another verb or target, when
 *   `--dev` or `--upload` goes without `--store`, when `--upload` goes with another target than
 *   ios, when `--debug` or `--simulator` comes along, when `--editor` comes without `--dev`, or when
 *   the number is refused.
 */
function nativeStoreOf(
  parsed: Parsed,
  verb: NativeVerb,
  target: string | undefined
): NativeStoreFlags {
  const { store, dev, upload, "build-number": number } = parsed.values;

  if (store !== true) {
    refuseWithoutStore(parsed);

    return {};
  }

  // A store build goes with `build` only, with no debug flag, on ios or android; only the test
  // app takes an editor link.
  if (verb !== "build") throw new Error("[game] native: --store goes with native build only.");

  const clash = (["debug", "simulator"] as const).find(flag => parsed.values[flag] !== undefined);

  if (clash !== undefined) throw new Error(`[game] native: --store does not go with --${clash}.`);

  if (parsed.values.editor !== undefined && dev !== true) {
    throw new Error("[game] native: --editor goes with --debug or --store --dev.");
  }

  if (target !== "ios" && target !== "android") {
    throw new Error(`[game] native: --store builds ios or android, got ${target ?? "no target"}.`);
  }

  // Native keeps cleartext off outside the debug profile: a release-built Android test app cannot
  // open ws://, so the link would fail silently.
  if (parsed.values.editor !== undefined && target === "android") {
    throw new Error(
      "[game] native: --store --dev --editor builds ios only for now.\n  On Android use native build android --debug --editor host:port|lan."
    );
  }

  // The number, then the upload, which goes to App Store Connect only.
  if (number === undefined) {
    throw new Error("[game] native: --store needs --build-number, the number of this upload.");
  }

  const buildNumber = buildNumberOf(number, "native");

  if (upload === true && target !== "ios") {
    throw new Error("[game] native: --upload goes with ios.");
  }

  return {
    store: true,
    buildNumber,
    ...(dev === true ? { dev: true as const } : {}),
    ...(upload === true ? { upload: true as const } : {})
  };
}

/**
 * Runs `moku-game keys` or `pack` through the asset scanner, with the layers of `config.ts`.
 *
 * @param parsed - The command line.
 * @param deps - The process seams.
 * @returns The scanner's exit code.
 */
async function runScan(parsed: Parsed, deps: CliDeps): Promise<number> {
  refuseExtra(parsed, 0);

  const settings = await loadSettings(parsed.root);
  const argv =
    parsed.command === "keys"
      ? keysArguments(parsed.root, settings, parsed.values.check === true)
      : packArguments(
          parsed.root,
          settings,
          parsed.values["no-cache"] === true,
          parsed.values["no-astc"] === true,
          astcTryOf("pack", parsed.values["astc-try"], parsed.values["astc-edge"])
        );

  return deps.assets(argv);
}

/**
 * Runs `moku-game astc`: the report of every main atlas page as ASTC (F275). It writes no pack.
 *
 * @param parsed - The command line.
 * @param deps - The process seams.
 * @returns The exit code of the report.
 * @throws {Error} When an argument or the config is refused.
 */
async function runAstcCommand(parsed: Parsed, deps: CliDeps): Promise<number> {
  refuseExtra(parsed, 0);

  // The limit is checked as `--astc-try` checks it.
  const flags = astcTryOf("astc", "passing", parsed.values["astc-edge"]);
  const settings = await loadSettings(parsed.root);

  return deps.assets([
    ...packArguments(parsed.root, settings, false),
    "--astc-report",
    ...(flags?.edge === undefined ? [] : ["--astc-edge", flags.edge])
  ]);
}

/**
 * Runs `moku-game sizes`: the drawn sizes of the textures from the visual baselines, printed as
 * the blocks of `defineBundles` or as JSON with `--json`.
 *
 * @param parsed - The command line.
 * @param deps - The process seams.
 * @returns `0` once it printed, `1` when the game has no baseline.
 * @throws {Error} When an argument is refused, the config or the scan fails, or a baseline is not a
 *   describe file.
 */
async function runSizesCommand(parsed: Parsed, deps: CliDeps): Promise<number> {
  refuseExtra(parsed, 0);

  const settings = await loadSettings(parsed.root);

  return runSizes(
    { root: parsed.root, layers: settings.assets.layers, json: parsed.values.json === true },
    deps
  );
}

/**
 * The flags of `visual` that `parseVisualArgv` reads, in the order given, each value after its
 * flag: `--dir=shots` becomes `--dir shots`.
 *
 * @param argv - The arguments after the bin, their flags checked.
 * @returns The flags of the runner.
 */
function visualFlags(argv: readonly string[]): string[] {
  return parseLoose(argv).tokens.flatMap(token => {
    if (token.kind !== "option" || !VISUAL_FLAGS.test(token.name)) return [];

    return token.value === undefined ? [`--${token.name}`] : [`--${token.name}`, token.value];
  });
}

/**
 * Runs `moku-game visual` with the tests module and the baselines of the game.
 *
 * @param argv - The arguments after the bin.
 * @param parsed - The command line.
 * @param deps - The process seams.
 * @returns `0` when every checkpoint passed, else `1`.
 */
function runVisualCommand(argv: readonly string[], parsed: Parsed, deps: CliDeps): Promise<number> {
  refuseExtra(parsed, 0);

  const tests = parsed.values.tests ?? path.join(parsed.root, VISUAL_TESTS);
  const url = parsed.values.url;

  return runVisual(
    {
      argv,
      root: parsed.root,
      tests: path.resolve(deps.cwd, tests),
      ...(url === undefined ? {} : { url }),
      packed: parsed.values.packed === true,
      flags: visualFlags(argv),
      preload: parsed.preload,
      servePlugins: parsed.servePlugins
    },
    deps
  );
}

/**
 * Runs `moku-game pipelines`: the GPU programs of the game, recorded in WebKit, into
 * `generated/pipelines.json` or `--out`.
 *
 * @param argv - The arguments after the bin.
 * @param parsed - The command line.
 * @param deps - The process seams.
 * @returns The exit code of the run.
 */
function runPipelinesCommand(
  argv: readonly string[],
  parsed: Parsed,
  deps: CliDeps
): Promise<number> {
  refuseExtra(parsed, 0);

  const out = parsed.values.out ?? path.join(parsed.root, PIPELINES_FILE);

  return runPipelines(
    {
      argv,
      root: parsed.root,
      out: path.resolve(deps.cwd, out),
      preload: parsed.preload,
      servePlugins: parsed.servePlugins
    },
    deps
  );
}

/**
 * Runs the bin once more with every `--preload` as a Bun preload, so the preload runs before the
 * engine loads. The re-run is marked, so it does not hop again.
 *
 * @param argv - The arguments after the bin.
 * @param parsed - The command line.
 * @param deps - The process seams.
 * @returns The exit code of the re-run.
 */
function hop(argv: readonly string[], parsed: Parsed, deps: CliDeps): Promise<number> {
  const child = deps.spawn(
    [deps.execPath, ...parsed.preload.map(file => `--preload=${file}`), ...deps.self, ...argv],
    { env: { ...deps.env, MOKU_GAME_CHILD: "1" }, stdio: ["inherit", "inherit", "inherit"] }
  );

  return child.exited;
}

/**
 * Runs `moku-game build`: a release page, or with `--debug` a debug page whose agent dials
 * `--editor`, `lan` read to the LAN address (`--debug=read` for the rare read-only page).
 * `--build-number` sets `MOKU_PUBLIC_BUILD_NUMBER` of the page.
 *
 * @param parsed - The command line.
 * @param deps - The process seams.
 * @returns The exit code of the build.
 * @throws {Error} When an argument, `--debug`, `--editor`, `--astc-try` or `--build-number` is
 *   refused, or `--editor` or `--astc-try` comes without `--debug`.
 */
function runBuildCommand(parsed: Parsed, deps: CliDeps): Promise<number> {
  refuseExtra(parsed, 0);

  // The flags that go with `--debug` only.
  const debug = debugLevelOf(parsed.values.debug);
  const editor = parsed.values.editor;

  if (debug === undefined && editor !== undefined) {
    throw new Error("[game] build: --editor goes with --debug.");
  }

  const astcTry = astcTryOf("build", parsed.values["astc-try"], parsed.values["astc-edge"]);

  if (debug === undefined && astcTry !== undefined) {
    throw new Error("[game] build: --astc-try goes with --debug.");
  }

  // The store build number, checked as native checks it.
  const numberText = parsed.values["build-number"];
  const buildNumber = numberText === undefined ? undefined : buildNumberOf(numberText, "build");

  noteFullAlias(parsed, deps.ui);

  // The run, from the flags that were given.
  const out = parsed.values.out ?? path.join(parsed.root, "dist", "web");
  const run: BuildRun = {
    root: parsed.root,
    out: path.resolve(deps.cwd, out),
    servePlugins: parsed.servePlugins,
    ...(parsed.preload.length === 0 ? {} : { preload: parsed.preload }),
    ...(parsed.values["no-astc"] === true ? { noAstc: true as const } : {}),
    ...(astcTry === undefined ? {} : { astcTry }),
    ...(debug === undefined ? {} : { debug }),
    ...(editor === undefined ? {} : { editor: editorOf(editor, "build", deps.interfaces) }),
    ...(buildNumber === undefined ? {} : { buildNumber })
  };

  return runBuild(run, deps);
}

/**
 * Runs one checked command.
 *
 * @param argv - The arguments after the bin.
 * @param parsed - The command line.
 * @param deps - The process seams.
 * @returns The exit code.
 */
async function runParsed(argv: readonly string[], parsed: Parsed, deps: CliDeps): Promise<number> {
  const usesPlugins =
    parsed.command !== "keys" &&
    parsed.command !== "pack" &&
    parsed.command !== "astc" &&
    parsed.command !== "sizes";

  checkFiles("--preload", parsed.preload);
  if (usesPlugins) checkFiles("--serve-plugin", parsed.servePlugins);

  // `dev`, `visual` and `pipelines` run the bin again themselves, under the bunfig of their page.
  const hops =
    parsed.command !== "dev" &&
    parsed.command !== "visual" &&
    parsed.command !== "pipelines" &&
    parsed.preload.length > 0 &&
    deps.env.MOKU_GAME_CHILD !== "1";

  if (hops) return hop(argv, parsed, deps);

  switch (parsed.command) {
    case "dev": {
      return runServe(parsed, deps);
    }
    case "build": {
      return runBuildCommand(parsed, deps);
    }
    case "native": {
      return runNativeVerb(parsed, deps);
    }
    case "keys":
    case "pack": {
      return runScan(parsed, deps);
    }
    case "astc": {
      return runAstcCommand(parsed, deps);
    }
    case "sizes": {
      return runSizesCommand(parsed, deps);
    }
    case "visual": {
      return runVisualCommand(argv, parsed, deps);
    }
    case "pipelines": {
      return runPipelinesCommand(argv, parsed, deps);
    }
  }
}

/**
 * Prints the usage text on stdout.
 *
 * @param ui - The console.
 */
function printUsage(ui: CliUi): void {
  for (const line of USAGE) ui.line(line);
}

/**
 * Runs one `moku-game` command line: reads the command and its flags, then runs `dev`, `build`,
 * `native <verb>`, `keys`, `pack`, `sizes`, `visual` or `help`. Every failure is printed through the
 * console as a `[game] …` message; nothing exits the process.
 *
 * @param argv - The arguments after the bin.
 * @param deps - The process seams.
 * @returns The exit code: `0` on success, the child's code for `dev`, else `1` or the scanner's.
 */
export async function runCommand(argv: readonly string[], deps: CliDeps): Promise<number> {
  try {
    const parsed = parseCommand(argv, deps.cwd);

    if (parsed === "help") {
      printUsage(deps.ui);

      return 0;
    }

    if (parsed === undefined) {
      printUsage(deps.ui);
      deps.ui.error(`[game] moku-game: name a command: ${COMMAND_NAMES}.`);

      return 1;
    }

    return await runParsed(argv, parsed, deps);
  } catch (error) {
    deps.ui.error(messageOf(error));

    return 1;
  }
}
