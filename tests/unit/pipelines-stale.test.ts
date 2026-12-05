/**
 * @file The stale check of `moku-game build` (F258, R15) over stub seams: a pipeline file is shipped only when it parses
 * and was recorded by the engine and the Pixi the page bundles; on macOS a stale one is recorded again through the
 * spawn seam (`moku-game pipelines` in a child), elsewhere it is named in a warning and left out. The spawn is a stub
 * and `capture` throws: no Swift host, no WebKit and no window can start from here.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { CliDeps, Signal, SpawnOptions } from "../../src/app/cli";
import { pixiVersionOf, settlePipelines, staleReason } from "../../src/app/pipelines-stale";
import { hashCodes } from "../../src/plugins/renderer/pipelines/format";

/** The engine id the build runs with, and the Pixi it bundles. */
const ENGINE = "0.15.231+9c41e0";
const PIXI = "8.22.0";

/** The Bun and the bin the stubs run again. */
const BUN = "/bin/bun";
const SELF = "/game/node_modules/@moku-labs/game/bin/moku-game.mjs";

/** What the stub seams saw. */
type Seen = {
  info: string[];
  warnings: string[];
  errors: string[];
  spawns: { command: string[]; options: SpawnOptions }[];
};

/** The temp folders of a test, removed after it. */
const made: string[] = [];

afterEach(() => {
  for (const folder of made.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/**
 * Writes a file, making its folder first.
 *
 * @param file - The absolute path.
 * @param text - The text.
 */
function put(file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

/**
 * Makes a temp game: a config, an entry, and a Pixi of the given version in `node_modules`.
 *
 * @param pixi - The version of the game's Pixi.
 * @returns The game folder.
 */
function makeGame(pixi = PIXI): string {
  const root = mkdtempSync(path.join(tmpdir(), "moku-game-stale-"));

  made.push(root);
  put(path.join(root, "config.ts"), 'export default { page: { title: "t" } };\n');
  put(path.join(root, "index.ts"), "export default {};\n");
  put(path.join(root, ".gitignore"), ".moku/\n");
  put(
    path.join(root, "node_modules", "pixi.js", "package.json"),
    JSON.stringify({ name: "pixi.js", version: pixi })
  );
  put(path.join(root, "node_modules", "pixi.js", "index.js"), "");

  return root;
}

/**
 * Writes the pipeline file of a game: valid, empty, stamped with the given engine and Pixi.
 *
 * @param root - The game folder.
 * @param stamp - The stamp fields to override.
 * @param stamp.engine - The engine id of the recording build.
 * @param stamp.pixi - The Pixi version of the recording build.
 */
function writeFile(root: string, stamp: { engine?: string; pixi?: string } = {}): void {
  put(
    path.join(root, "generated", "pipelines.json"),
    `${JSON.stringify({
      version: 1,
      stamp: {
        engine: stamp.engine ?? ENGINE,
        pixi: stamp.pixi ?? PIXI,
        samplers: 22,
        canvas: "bgra8unorm",
        hash: hashCodes([])
      },
      prefix: 0,
      modules: [],
      bindGroupLayouts: [],
      pipelineLayouts: [],
      pipelines: []
    })}\n`
  );
}

/**
 * A seam the check must not use.
 *
 * @throws {Error} Always.
 */
function unused(): never {
  throw new Error("unused seam");
}

/** How the stub child of the recording ends. */
type Child = {
  /** What the stub child exits with. */
  exit?: number;
  /** Writes what the recording leaves in the game. */
  writes?: (root: string) => void;
  /** Throws instead of starting. */
  throws?: string;
  /** A stop signal that arrives while the child records, before it exits. */
  signal?: Signal;
};

/**
 * Makes the stub seams of a build: the platform, a Pixi that resolves, a spawn that is the recording child.
 *
 * @param root - The game folder, also the working directory.
 * @param options - The platform, the environment and how the stub child ends.
 * @param options.platform - The operating system.
 * @param options.env - The environment the bin started with.
 * @param options.child - How the stub child of the recording ends.
 * @returns The seams and what they saw.
 */
function fakeDeps(
  root: string,
  options: { platform?: string; env?: Readonly<Record<string, string>>; child?: Child } = {}
): { deps: CliDeps; seen: Seen } {
  const seen: Seen = { info: [], warnings: [], errors: [], spawns: [] };
  const child = options.child ?? {};
  const listeners = new Map<Signal, Set<() => void>>();
  const deps: CliDeps = {
    ui: {
      info: message => seen.info.push(message),
      line: unused,
      warn: message => seen.warnings.push(message),
      error: message => seen.errors.push(message)
    },
    env: options.env ?? {},
    cwd: root,
    execPath: BUN,
    self: [SELF],
    spawn: (command, spawnOptions) => {
      if (child.throws !== undefined) throw new Error(child.throws);

      seen.spawns.push({ command, options: spawnOptions });
      child.writes?.(root);
      if (child.signal !== undefined)
        for (const listener of listeners.get(child.signal) ?? []) listener();

      return { exited: Promise.resolve(child.exit ?? 0), kill: unused };
    },
    onSignal: (signal, listener) => {
      const held = listeners.get(signal) ?? new Set();

      held.add(listener);
      listeners.set(signal, held);

      return () => held.delete(listener);
    },
    watch: unused,
    watchKeys: unused,
    assets: unused,
    native: unused,
    resolve: specifier =>
      specifier === "pixi.js"
        ? path.join(root, "node_modules", "pixi.js", "index.js")
        : "/engine/dist/hot.mjs",
    loadPage: unused,
    visual: unused,
    now: () => 0,
    home: path.join(root, "home"),
    exists: existsSync,
    listFiles: unused,
    interfaces: unused,
    readPackageVersion: unused,
    scanManifest: unused,
    platform: options.platform ?? "linux",
    // The WebKit host runs through `capture`: it is never reached from a build's stub child.
    capture: unused
  };

  return { deps, seen };
}

/** One way a file is not the build's, with the writer of that state and the line a build prints off a Mac. */
const STALE_CASES: readonly {
  name: string;
  setUp: (root: string) => void;
  reason: string;
  warning: string;
}[] = [
  {
    name: "unparsable",
    setUp: root => put(path.join(root, "generated", "pipelines.json"), "{ not json"),
    reason: "does not parse",
    warning: "generated/pipelines.json does not parse: building without it"
  },
  {
    name: "truncated (a hash that is not the modules')",
    setUp: root => {
      writeFile(root);
      put(
        path.join(root, "generated", "pipelines.json"),
        `${JSON.stringify({
          version: 1,
          stamp: {
            engine: ENGINE,
            pixi: PIXI,
            samplers: 22,
            canvas: "bgra8unorm",
            hash: "00000000"
          },
          prefix: 0,
          modules: [{ code: "vs" }],
          bindGroupLayouts: [],
          pipelineLayouts: [],
          pipelines: []
        })}\n`
      );
    },
    reason: "does not parse",
    warning: "generated/pipelines.json does not parse: building without it"
  },
  {
    name: "engine",
    setUp: root => writeFile(root, { engine: "0.15.227+aaaaaa" }),
    reason: `is stale (engine 0.15.227+aaaaaa, building ${ENGINE})`,
    warning: `generated/pipelines.json is stale (engine 0.15.227+aaaaaa, building ${ENGINE}): building without it`
  },
  {
    name: "pixi",
    setUp: root => writeFile(root, { pixi: "8.21.0" }),
    reason: `is stale (Pixi 8.21.0, building ${PIXI})`,
    warning: `generated/pipelines.json is stale (Pixi 8.21.0, building ${PIXI}): building without it`
  }
];

describe("staleReason: when the file is not the build's", () => {
  // Bug: a missing file is read as fresh, or throws on the first build of a game.
  it("names a game with no file as missing", () => {
    expect(staleReason(makeGame(), ENGINE, PIXI)).toBe("is missing");
  });

  // Bug: a file the runner would refuse (hand-edited, truncated, another version) is shipped as it is.
  it.each(STALE_CASES)("names a file stale for $name: $reason", ({ setUp, reason }) => {
    const root = makeGame();

    setUp(root);

    expect(staleReason(root, ENGINE, PIXI)).toBe(reason);
  });

  // Bug: only the first changed field is shown, and the fix for the other is a second failed build.
  it("names both fields when the engine and Pixi both changed", () => {
    const root = makeGame();

    writeFile(root, { engine: "0.15.227+aaaaaa", pixi: "8.21.0" });

    expect(staleReason(root, ENGINE, PIXI)).toBe(
      `is stale (engine 0.15.227+aaaaaa, building ${ENGINE}; Pixi 8.21.0, building ${PIXI})`
    );
  });

  // Bug: a Pixi that cannot be read passes as equal to any stamp.
  it("counts a Pixi that cannot be read as another Pixi", () => {
    const root = makeGame();

    writeFile(root);

    expect(staleReason(root, ENGINE, undefined)).toBe(`is stale (Pixi ${PIXI}, building unknown)`);
  });

  // Bug: a fresh file is called stale, and every build records it again.
  it("answers nothing for a file of this engine and this Pixi", () => {
    const root = makeGame();

    writeFile(root);

    expect(staleReason(root, ENGINE, PIXI)).toBeUndefined();
  });
});

describe("pixiVersionOf", () => {
  // Bug: the Pixi compared is the engine's own or a guess, not the one the game's page bundles.
  it("reads the version of the Pixi the resolver gives for the game", () => {
    const root = makeGame("8.30.1");

    expect(pixiVersionOf(root, () => path.join(root, "node_modules", "pixi.js", "index.js"))).toBe(
      "8.30.1"
    );
  });

  it("answers undefined when Pixi does not resolve", () => {
    expect(
      pixiVersionOf("/g", () => {
        throw new Error("no pixi");
      })
    ).toBeUndefined();
  });
});

describe("settlePipelines off a Mac", () => {
  // Bug: a stale file ships (the Worker fetches it, fails the stamp, a held warm-up) or the build says nothing.
  it.each(STALE_CASES)("a $name file is not copied: one warning, nothing recorded", async ({
    setUp,
    warning
  }) => {
    const root = makeGame();
    const { deps, seen } = fakeDeps(root, { platform: "linux" });

    setUp(root);

    expect(await settlePipelines({ root, servePlugins: [] }, deps, ENGINE)).toBe(false);
    expect(seen.warnings).toEqual([warning]);
    expect(seen.info).toEqual([]);
    expect(seen.spawns).toEqual([]);
  });
});

describe("settlePipelines for a game with no file", () => {
  // Bug: every build of a game that never used the Worker warns, or on a Mac starts the WebKit host unasked.
  it.each([
    "linux",
    "win32",
    "darwin"
  ])("builds as before on %s: nothing said, nothing recorded", async platform => {
    const root = makeGame();
    const { deps, seen } = fakeDeps(root, {
      platform,
      child: { writes: freshRoot => writeFile(freshRoot) }
    });

    expect(await settlePipelines({ root, servePlugins: [] }, deps, ENGINE)).toBe(false);
    expect(seen).toEqual({ info: [], warnings: [], errors: [], spawns: [] });
  });
});

describe("settlePipelines on a Mac", () => {
  // Bug: a Mac build ships a stale file, or skips the recording it promised.
  it.each(
    STALE_CASES
  )("a $name file is recorded again first, and shipped when the recording wrote a fresh one", async ({
    setUp
  }) => {
    const root = makeGame();
    const { deps, seen } = fakeDeps(root, {
      platform: "darwin",
      child: { writes: freshRoot => writeFile(freshRoot) }
    });

    setUp(root);

    expect(await settlePipelines({ root, servePlugins: [] }, deps, ENGINE)).toBe(true);
    expect(seen.info).toEqual(["↻ pipelines: recording again (WebKit)…"]);
    expect(seen.warnings).toEqual([]);
    expect(seen.spawns).toHaveLength(1);
    expect(seen.spawns[0]?.command).toEqual([
      BUN,
      `--config=${path.join(root, ".moku", "pipelines", "bunfig.toml")}`,
      SELF,
      "pipelines",
      "--root",
      root
    ]);
  });

  // Bug: the recording starts as the build's own child (a --preload re-run) and serves no page, or loses the flags.
  it("starts the recording in a child of its own with the preloads and serve plugins of the build", async () => {
    const root = makeGame();
    const { deps, seen } = fakeDeps(root, {
      platform: "darwin",
      env: { MOKU_GAME_CHILD: "1", ANDROID_SERIAL: "R5CY32V0J9M" },
      child: { writes: freshRoot => writeFile(freshRoot) }
    });
    const preload = path.join(root, "pre.ts");
    const plugin = path.join(root, "plugin.ts");

    put(preload, "");
    put(plugin, "");
    writeFile(root, { engine: "0.15.227+aaaaaa" });

    expect(
      await settlePipelines({ root, preload: [preload], servePlugins: [plugin] }, deps, ENGINE)
    ).toBe(true);
    expect(seen.spawns).toHaveLength(1);
    expect(seen.spawns[0]?.command.slice(-7)).toEqual([
      "pipelines",
      "--root",
      root,
      "--preload",
      preload,
      "--serve-plugin",
      plugin
    ]);
    expect(seen.spawns[0]?.options.env).toMatchObject({
      MOKU_GAME_CHILD: "1",
      ANDROID_SERIAL: "moku-game-pipelines"
    });
  });

  // Bug: Ctrl+C or SIGTERM during the recording ends the child with exit 1, the build reads it as a failed recording
  // and goes on building for minutes.
  it.each([
    ["SIGINT", 130],
    ["SIGTERM", 143],
    ["SIGHUP", 129]
  ] as const)("a %s during the recording stops the build with %i", async (signal, code) => {
    const root = makeGame();
    const { deps, seen } = fakeDeps(root, { platform: "darwin", child: { exit: 1, signal } });

    writeFile(root, { engine: "0.15.227+aaaaaa" });

    expect(await settlePipelines({ root, servePlugins: [] }, deps, ENGINE)).toBe(code);
    expect(seen.warnings).toEqual([]);
  });

  // Bug: a recording child that a signal ended (the terminal's Ctrl+C reached it alone) is read as a failure.
  it("a recording child that a signal ended stops the build with its code", async () => {
    const root = makeGame();
    const { deps, seen } = fakeDeps(root, { platform: "darwin", child: { exit: 143 } });

    writeFile(root, { engine: "0.15.227+aaaaaa" });

    expect(await settlePipelines({ root, servePlugins: [] }, deps, ENGINE)).toBe(143);
    expect(seen.warnings).toEqual([]);
  });

  // Bug: a Mac without WebGPU, a host that timed out or a broken game fails the whole build.
  it.each([
    ["exits 3 (the host gave up)", { exit: 3 }, "exit 3"],
    ["exits 1 (no WebGPU device)", { exit: 1 }, "exit 1"],
    ["does not start", { throws: "spawn failed\nmore" }, "spawn failed"]
  ] as const)("a recording that %s prints why and builds without the file", async (_name, child, reason) => {
    const root = makeGame();
    const { deps, seen } = fakeDeps(root, { platform: "darwin", child });

    writeFile(root, { engine: "0.15.227+aaaaaa" });

    expect(await settlePipelines({ root, servePlugins: [] }, deps, ENGINE)).toBe(false);
    expect(seen.warnings).toEqual([
      `pipelines: recording failed (${reason}): building without generated/pipelines.json`
    ]);
    expect(seen.errors).toEqual([]);
  });

  // Bug: a recording that exits 0 without writing a file of this build ships the file it replaced.
  it("a recording that left the file stale is named stale and the file is not shipped", async () => {
    const root = makeGame();
    const { deps, seen } = fakeDeps(root, { platform: "darwin" });

    writeFile(root, { pixi: "8.21.0" });

    expect(await settlePipelines({ root, servePlugins: [] }, deps, ENGINE)).toBe(false);
    expect(seen.info).toEqual(["↻ pipelines: recording again (WebKit)…"]);
    expect(seen.warnings).toEqual([
      `generated/pipelines.json is stale (Pixi 8.21.0, building ${PIXI}): building without it`
    ]);
  });
});

describe("settlePipelines, a file that is fresh", () => {
  // Bug: a fresh file starts a recording (up to 240 s, a WebKit host) on every Mac build, or is called stale on Linux.
  it.each(["darwin", "linux"])("is shipped on %s with no recording and no word", async platform => {
    const root = makeGame();
    const { deps, seen } = fakeDeps(root, { platform });

    writeFile(root);

    expect(await settlePipelines({ root, servePlugins: [] }, deps, ENGINE)).toBe(true);
    expect(seen).toEqual({ info: [], warnings: [], errors: [], spawns: [] });
  });

  // Bug: a page with no engine id would ship a file whose stamp it can never match, and record for it on a Mac.
  it("is not shipped, and nothing is recorded, when the build has no engine id", async () => {
    const root = makeGame();
    const { deps, seen } = fakeDeps(root, { platform: "darwin" });

    writeFile(root);

    expect(await settlePipelines({ root, servePlugins: [] }, deps, undefined)).toBe(false);
    expect(seen).toEqual({ info: [], warnings: [], errors: [], spawns: [] });
  });
});
