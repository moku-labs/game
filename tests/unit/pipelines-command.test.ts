/* eslint-disable unicorn/no-null -- the door answers JSON: a take without a file answers `null`. */
/**
 * @file `moku-game pipelines` (F258, R13) over stub seams: macOS only, the bin run again under the bunfig of
 * `.moku/pipelines/`, the WebKit host compiled once into the cache of the home folder, the page served on a free port
 * and opened with `?record-pipelines`, the file the host took checked and written with its stamp, and exit 3 when the
 * host gave up.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Captured, CliDeps, SpawnOptions } from "../../src/app/cli";
import { runCommand } from "../../src/app/cli";
import { HOST_LIMIT_S, hostPathOf, PIPELINES_HOST } from "../../src/app/pipelines";
import { captureCommand } from "../../src/cli";
import {
  hashCodes,
  type PipelineFile,
  parsePipelineFile
} from "../../src/plugins/renderer/pipelines/format";

/** One call of the captured spawn. */
type CaptureCall = { command: string[]; body?: string };

/** What the stub seams saw. */
type Seen = {
  info: string[];
  warnings: string[];
  errors: string[];
  spawns: { command: string[]; options: SpawnOptions }[];
  captures: CaptureCall[];
  /** The signal listeners the run holds now. */
  listeners: Map<string, () => void>;
  /** True once a hanging host was killed through the abort signal of the capture. */
  hostKilled: boolean;
};

/**
 * How the stub host answers: what it writes to its out file, and its exit. A hanging host answers only when the abort
 * signal of the capture kills it, with exit 143.
 */
type Host = { write?: unknown; exit: number; stderr?: string; hang?: true };

/** The Bun the stubs run the bin with. */
const BUN = "/bin/bun";

/** The bin the stubs run again. */
const SELF = "/game/node_modules/@moku-labs/game/bin/moku-game.mjs";

/** The environment of the marked child run of the bin. */
const CHILD = { MOKU_GAME_CHILD: "1" } as const;

/** The module codes of the recorded file. */
const CODES = ["vs", "fs"];

/** A complete recording: Pixi's batch first, one pipeline before the first screen of two. */
const RECORDED: PipelineFile = {
  version: 1,
  stamp: {
    engine: "0.15.231+9c41e0",
    pixi: "8.22.0",
    samplers: 22,
    canvas: "bgra8unorm",
    hash: hashCodes(CODES)
  },
  prefix: 1,
  modules: CODES.map(code => ({ code })),
  bindGroupLayouts: [{ entries: [{ binding: 0, visibility: 1, buffer: { type: "uniform" } }] }],
  pipelineLayouts: [{ bindGroupLayouts: [0] }],
  pipelines: [
    {
      kind: "render",
      label: "PIXI Pipeline (batch)",
      layout: 0,
      vertex: { module: 0, entryPoint: "main" },
      fragment: { module: 1, entryPoint: "main", targets: [{ format: "bgra8unorm" }] }
    },
    {
      kind: "render",
      label: "PIXI Pipeline (promo)",
      layout: 0,
      vertex: { module: 0, entryPoint: "main" },
      fragment: { module: 1, entryPoint: "main", targets: [{ format: "bgra8unorm" }] }
    }
  ]
};

/** The temp folders of a test, removed after it. */
const made: string[] = [];

afterEach(() => {
  for (const folder of made.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/**
 * Makes a temp folder.
 *
 * @param name - The prefix of its name.
 * @returns The folder.
 */
function temp(name: string): string {
  const folder = mkdtempSync(path.join(tmpdir(), name));

  made.push(folder);

  return folder;
}

/**
 * Makes a temp game folder: `config.ts`, `index.ts`, `.gitignore`.
 *
 * @returns The game folder.
 */
function makeGame(): string {
  const root = temp("moku-game-pipelines-");

  writeFileSync(path.join(root, "config.ts"), 'export default { page: { title: "t" } };\n');
  writeFileSync(path.join(root, "index.ts"), "export default {};\n");
  writeFileSync(path.join(root, ".gitignore"), ".moku/\n");

  return root;
}

/**
 * A seam the command never calls.
 *
 * @throws {Error} Always.
 */
function unused(): never {
  throw new Error("unused seam");
}

/**
 * Fetches a URL and reads its body, or `"stopped"` when nothing answers.
 *
 * @param url - The URL.
 * @returns The body, or `"stopped"`.
 */
async function bodyAt(url: string): Promise<string> {
  try {
    const response = await fetch(url);

    return await response.text();
  } catch {
    return "stopped";
  }
}

/**
 * Makes the stub seams of `moku-game pipelines`: a captured spawn that compiles the host by writing its binary, and
 * runs the host by fetching the page and writing what `host` says; a spawn whose child exits with 3.
 *
 * @param cwd - The working directory, the game folder.
 * @param options - The platform, the environment, how the host answers and the home folder.
 * @param options.platform - The operating system.
 * @param options.env - The environment the bin started with: `CHILD` for the marked child run.
 * @param options.host - How the host answers.
 * @param options.home - The home folder.
 * @returns The seams and what they saw.
 */
function fakeDeps(
  cwd: string,
  options: {
    platform?: string;
    env?: Readonly<Record<string, string>>;
    host?: Host;
    home?: string;
  } = {}
): { deps: CliDeps; seen: Seen } {
  const seen: Seen = {
    info: [],
    warnings: [],
    errors: [],
    spawns: [],
    captures: [],
    listeners: new Map(),
    hostKilled: false
  };
  const host = options.host ?? { write: { state: "ready", file: RECORDED, tap: false }, exit: 0 };
  const capture = async (
    command: string[],
    captureOptions: { signal?: AbortSignal }
  ): Promise<Captured> => {
    if (command[0] === "xcrun") {
      const out = command[command.indexOf("-o") + 1] ?? "";

      seen.captures.push({ command });
      writeFileSync(out, "#!/bin/sh\n");

      return { exitCode: 0, stdout: "", stderr: "" };
    }

    const [, url = "", out = ""] = command;

    seen.captures.push({ command, body: await bodyAt(url) });
    if (host.write !== undefined) writeFileSync(out, JSON.stringify(host.write));
    if (host.hang === true) {
      await new Promise<void>(resolve => {
        captureOptions.signal?.addEventListener("abort", () => resolve(), { once: true });
      });
      seen.hostKilled = true;

      return { exitCode: 143, stdout: "", stderr: "" };
    }

    return { exitCode: host.exit, stdout: "", stderr: host.stderr ?? "" };
  };
  const deps: CliDeps = {
    ui: {
      info: message => seen.info.push(message),
      line: unused,
      warn: message => seen.warnings.push(message),
      error: message => seen.errors.push(message)
    },
    env: options.env ?? {},
    cwd,
    execPath: BUN,
    self: [SELF],
    spawn: (command, spawnOptions) => {
      seen.spawns.push({ command, options: spawnOptions });

      return { exited: Promise.resolve(3), kill: unused };
    },
    onSignal: (signal, handler) => {
      seen.listeners.set(signal, handler);

      return () => seen.listeners.delete(signal);
    },
    watch: unused,
    watchKeys: unused,
    assets: unused,
    native: unused,
    resolve: () => "/engine/dist/hot.mjs",
    loadPage: async () => ({ default: new Response("<html>the page</html>") }),
    visual: unused,
    now: () => 0,
    home: options.home ?? temp("moku-game-home-"),
    exists: existsSync,
    listFiles: unused,
    interfaces: unused,
    readPackageVersion: unused,
    scanManifest: unused,
    platform: options.platform ?? "darwin",
    capture
  };

  return { deps, seen };
}

/**
 * Runs `moku-game pipelines` in the marked child over stub seams.
 *
 * @param root - The game folder, also the working directory.
 * @param host - How the host answers.
 * @param argv - More arguments after the command word.
 * @returns The exit code and what the seams saw.
 */
async function recordIn(
  root: string,
  host?: Host,
  argv: string[] = []
): Promise<{ code: number; seen: Seen }> {
  const { deps, seen } = fakeDeps(root, { env: CHILD, ...(host === undefined ? {} : { host }) });
  const code = await runCommand(["pipelines", ...argv], deps);

  return { code, seen };
}

describe("moku-game pipelines, where it runs", () => {
  // Bug: the command starts a page and a host that cannot exist off a Mac, and hangs or fails with a Bun error.
  it.each(["linux", "win32"])("refuses %s with exit 1, and starts nothing", async platform => {
    const root = makeGame();
    const { deps, seen } = fakeDeps(root, { platform });
    const code = await runCommand(["pipelines"], deps);

    expect(code).toBe(1);
    expect(seen.errors).toEqual([
      "[game] moku-game pipelines records in WebKit and runs on macOS only"
    ]);
    expect(seen.spawns).toEqual([]);
    expect(seen.captures).toEqual([]);
    expect(existsSync(path.join(root, ".moku"))).toBe(false);
  });

  // Bug: the page is bundled without the hot plugin of its bunfig, or the child reaches the phone of the dev run.
  it("runs the bin again under the bunfig of .moku/pipelines, marked, with no phone", async () => {
    const root = makeGame();
    const { deps, seen } = fakeDeps(root, { env: { ANDROID_SERIAL: "R5CY32V0J9M" } });
    const code = await runCommand(["pipelines", "--root", root], deps);
    const bunfig = path.join(root, ".moku", "pipelines", "bunfig.toml");

    expect(code).toBe(3);
    expect(existsSync(bunfig)).toBe(true);
    expect(existsSync(path.join(root, ".moku", "pipelines", "index.html"))).toBe(true);
    expect(seen.spawns).toHaveLength(1);
    expect(seen.spawns[0]?.command).toEqual([
      BUN,
      `--config=${bunfig}`,
      SELF,
      "pipelines",
      "--root",
      root
    ]);
    expect(seen.spawns[0]?.options.env).toMatchObject({
      MOKU_GAME_CHILD: "1",
      ANDROID_SERIAL: "moku-game-pipelines"
    });
    expect(seen.captures).toEqual([]);
  });
});

describe("moku-game pipelines, the recording child", () => {
  // Bug: the file is written without its stamp, or one the runner refuses; the page is not opened with the flag.
  it("opens the page with ?record-pipelines in the host and writes the file it took, stamped", async () => {
    const root = makeGame();
    const { code, seen } = await recordIn(root);
    const written: unknown = JSON.parse(
      readFileSync(path.join(root, "generated", "pipelines.json"), "utf8")
    );
    const run = seen.captures.at(-1);

    expect(code).toBe(0);
    expect(seen.errors).toEqual([]);
    expect(run?.command[1]).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/\?record-pipelines$/u);
    expect(run?.command[2]).toBe(path.join(root, ".moku", "pipelines", "taken.json"));
    expect(existsSync(path.join(root, ".moku", "pipelines", "taken.json"))).toBe(false);
    expect(run?.command[3]).toBe(String(HOST_LIMIT_S));
    expect(run?.body).toBe("<html>the page</html>");
    expect(written).toEqual(RECORDED);
    expect(parsePipelineFile(written)).toEqual(RECORDED);
    expect(seen.info.at(-1)).toBe(
      `pipelines: 2 programs, 1 before the first screen, 1 KB → ${path.join("generated", "pipelines.json")}`
    );
    expect(seen.warnings).toEqual([]);
    // The page is served for the run only.
    expect(await bodyAt(run?.command[1] ?? "")).toBe("stopped");
  });

  it("writes to --out", async () => {
    const root = makeGame();
    const out = path.join(root, "elsewhere", "programs.json");
    const { code } = await recordIn(root, undefined, ["--out", out]);

    expect(code).toBe(0);
    expect(JSON.parse(readFileSync(out, "utf8"))).toEqual(RECORDED);
    expect(existsSync(path.join(root, "generated", "pipelines.json"))).toBe(false);
  });

  // Bug: the parent forwards SIGTERM (or SIGINT, SIGHUP) to the child only, the child ends without its finally, and
  // the WebKit host runs on for its whole limit.
  it.each([
    "SIGTERM",
    "SIGINT",
    "SIGHUP"
  ])("on %s kills the host, cleans up and ends with exit 1", async signal => {
    const root = makeGame();
    const { deps, seen } = fakeDeps(root, {
      env: CHILD,
      host: { write: { state: "ready", file: RECORDED, tap: false }, exit: 0, hang: true }
    });
    const running = runCommand(["pipelines"], deps);

    await expect.poll(() => seen.captures.length).toBe(2);
    expect(seen.hostKilled).toBe(false);
    seen.listeners.get(signal)?.();

    expect(await running).toBe(1);
    expect(seen.hostKilled).toBe(true);
    expect(seen.errors).toEqual([
      "[game] pipelines: stopped before the host answered; the host was stopped too."
    ]);
    expect(seen.listeners.size).toBe(0);
    expect(existsSync(path.join(root, "generated", "pipelines.json"))).toBe(false);
    expect(existsSync(path.join(root, ".moku", "pipelines", "taken.json"))).toBe(false);
  });

  // Bug: a run that gave up overwrites the game's file, or ends 0 and the build ships a stale file.
  it("ends with exit 3 and keeps the game's file when the host gave up after 240 s", async () => {
    const root = makeGame();
    const file = path.join(root, "generated", "pipelines.json");

    mkdirSync(path.dirname(file));
    writeFileSync(file, "the old file");

    const { code, seen } = await recordIn(root, {
      exit: 3,
      stderr: "no recording in 150 s: the page is recording"
    });

    expect(code).toBe(3);
    expect(seen.errors[0]).toMatch(
      /^\[game\] pipelines: no recording in 150 s: the page is recording\.\n/u
    );
    expect(readFileSync(file, "utf8")).toBe("the old file");
  });

  // Bug: a page without a device writes an empty file the Worker then runs.
  it("says no WebGPU device and writes nothing when the take had no file", async () => {
    const root = makeGame();
    const { code, seen } = await recordIn(root, {
      write: { state: "ready", file: null, tap: false },
      exit: 0
    });

    expect(code).toBe(1);
    expect(seen.errors).toEqual([
      "[game] pipelines: no WebGPU device in WebKit: nothing was recorded."
    ]);
    expect(existsSync(path.join(root, "generated", "pipelines.json"))).toBe(false);
  });

  it("refuses a file that does not parse and writes nothing", async () => {
    const root = makeGame();
    const broken = { ...RECORDED, prefix: 3 };
    const { code, seen } = await recordIn(root, {
      write: { state: "ready", file: broken, tap: false },
      exit: 0
    });

    expect(code).toBe(1);
    expect(seen.errors).toEqual([
      "[game] pipelines: the recorded file does not parse; nothing was written."
    ]);
    expect(existsSync(path.join(root, "generated", "pipelines.json"))).toBe(false);
  });

  // Bug: a game whose start waits for a tap gets a prefix of the splash only, and nobody is told.
  it("writes the file and says the game needs a tap when no scene was built in 120 s", async () => {
    const root = makeGame();
    const { code, seen } = await recordIn(root, {
      write: { state: "ready", file: RECORDED, tap: true },
      exit: 0
    });

    expect(code).toBe(0);
    expect(seen.warnings).toHaveLength(1);
    expect(seen.warnings[0]).toMatch(/needs a tap to pass its start/u);
  });

  it("names the exit of a host that failed", async () => {
    const root = makeGame();
    const { code, seen } = await recordIn(root, { exit: 2, stderr: "usage: pipelines-host" });

    expect(code).toBe(1);
    expect(seen.errors).toEqual([
      "[game] pipelines: the WebKit host failed (exit 2).\n  usage: pipelines-host"
    ]);
  });
});

describe("moku-game pipelines, the WebKit host", () => {
  // Bug: the host shows a window over the person's apps and takes the focus (Anya's Mac, 2026-12-05).
  it("never shows itself: no activation, no key window, a transparent window off every screen", () => {
    expect(PIPELINES_HOST).toContain("app.setActivationPolicy(.prohibited)");
    expect(PIPELINES_HOST).not.toMatch(
      /\.regular|\.accessory|activate\(|makeKeyAndOrderFront|orderFront\(|makeKey\(|makeMain\(/
    );
    expect(PIPELINES_HOST).toContain("window.alphaValue = 0");
    expect(PIPELINES_HOST).toContain("window.ignoresMouseEvents = true");
    expect(PIPELINES_HOST).toMatch(/contentRect: NSRect\(x: -30000, y: -30000/);
  });

  // Bug: a killed recording run (even by SIGKILL, which no handler sees) leaves WebKit running for its whole limit.
  it("leaves within a second of losing its parent", () => {
    expect(PIPELINES_HOST).toContain("let parent = getppid()");
    expect(PIPELINES_HOST).toMatch(
      /if now != parent \|\| now == 1 \{ exit\(0\) \}\n {2}DispatchQueue\.main\.asyncAfter\(deadline: \.now\(\) \+ 1\) \{ watchParent\(\) \}/
    );
  });

  // Bug: a page that never set its doors times out as "the page is recording", which sends the reader the wrong way.
  it("tells a page with no doors from a page still recording", () => {
    expect(PIPELINES_HOST).toContain('return "no-doors";');
    expect(PIPELINES_HOST).toContain(
      'text == "no-doors" {\n        last = "the page set no doors"'
    );
  });

  // Bug: every run compiles the host again (seconds), or a changed source runs the old binary.
  it("compiles the host into the cache of the home folder once, named by its source", async () => {
    const root = makeGame();
    const home = temp("moku-game-home-");
    const host = hostPathOf(home);

    for (let index = 0; index < 2; index += 1) {
      const { deps, seen } = fakeDeps(root, { env: CHILD, home });

      expect(await runCommand(["pipelines"], deps)).toBe(0);
      expect(seen.captures.map(call => call.command[0])).toEqual(
        index === 0 ? ["xcrun", host] : [host]
      );

      if (index === 0) {
        expect(seen.captures[0]?.command).toEqual([
          "xcrun",
          "swiftc",
          "-O",
          "-swift-version",
          "5",
          "-o",
          `${host}.${process.pid}`,
          `${host}.swift`
        ]);
      }
    }

    expect(path.dirname(host)).toBe(path.join(home, "Library", "Caches", "moku-game"));
    expect(path.basename(host)).toMatch(/^pipelines-host-[\da-f]{12}$/u);
    expect(readFileSync(`${host}.swift`, "utf8")).toBe(PIPELINES_HOST);
  });

  it("takes game.pipelinesTake every 250 ms, writes the ready answer, and gives up with exit 3", () => {
    expect(PIPELINES_HOST).toContain("doors.commands.pipelinesTake");
    expect(PIPELINES_HOST).toContain("asyncAfter(deadline: .now() + 0.25)");
    expect(PIPELINES_HOST).toContain('taken.state === "ready" ? JSON.stringify(taken) : ""');
    expect(PIPELINES_HOST).toContain("websiteDataStore = .nonPersistent()");
    expect(PIPELINES_HOST).toContain("mediaTypesRequiringUserActionForPlayback = .all");
    expect(PIPELINES_HOST).toContain("width: 430, height: 932");
    expect(PIPELINES_HOST).toMatch(/fail\("no recording in .*", 3\)/u);
  });
});

describe("the capture seam of the bin", () => {
  // Bug: the abort reaches the run but not the process: the WebKit host lives on after a stopped recording.
  it("kills the command once its signal is aborted, and answers when it exited", async () => {
    const stop = new AbortController();
    const started = Date.now();
    const running = captureCommand(["sleep", "30"], { signal: stop.signal });

    stop.abort();

    const ran = await running;

    expect(ran.exitCode).not.toBe(0);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  // Bug: a signal aborted before the start is missed (no abort event comes again) and the command runs its whole time.
  it("kills a command whose signal was aborted before it started", async () => {
    const stop = new AbortController();

    stop.abort();

    const started = Date.now();
    const ran = await captureCommand(["sleep", "30"], { signal: stop.signal });

    expect(ran.exitCode).not.toBe(0);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  // Bug: the seam loses what the command printed, or its exit code.
  it("answers the exit code and the output of a command that ran to its end", async () => {
    expect(await captureCommand(["sh", "-c", "echo out; echo err >&2; exit 4"], {})).toEqual({
      exitCode: 4,
      stdout: "out\n",
      stderr: "err\n"
    });
  });
});
