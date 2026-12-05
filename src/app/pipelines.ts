/**
 * @file `moku-game pipelines` (F258, R13): records the GPU programs of a game in WebKit on a Mac and writes them to
 * `generated/pipelines.json`, the file the page's pipeline Worker compiles on the next start. The command writes its
 * own dev page into `.moku/pipelines/`, runs the bin again under that page's bunfig as `visual` does, and the child
 * serves the page on a free port and opens it with `?record-pipelines` in a small WebKit host: Swift source kept here,
 * compiled with `xcrun swiftc` into `~/Library/Caches/moku-game/` on first use. The host polls the door command
 * `game.pipelinesTake` every 250 ms and writes its answer once the run is complete; after 240 s it gives up with
 * exit 3. The child checks the file with `parsePipelineFile` and writes it. Node and Bun only: the bin bundles it.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type PipelineFile, parsePipelineFile } from "../plugins/renderer/pipelines/format";
import type { CliDeps } from "./cli";
import { loadGame, type PageFiles, runChild, serveOn, watchParent, writePage } from "./serve";

/** One `moku-game pipelines` run, its flags read and its paths absolute. */
export type PipelinesCommand = {
  /** The arguments after the bin, for the run of the bin again. */
  argv: readonly string[];
  /** The game folder. */
  root: string;
  /** Where the file goes: `<game>/generated/pipelines.json` without `--out`. */
  out: string;
  /** Files Bun preloads, written into the page's bunfig. */
  preload: readonly string[];
  /** Extra Bun plugins of the page, written into its bunfig. */
  servePlugins: readonly string[];
};

/** What the host wrote: the answer of `game.pipelinesTake` once it was ready. */
type Taken = { file: unknown; tap: boolean };

/** The folder of the recording page under the game: its own, beside the page of `dev`. */
const PIPELINES_PAGE = ".moku/pipelines";

/** The longest the host waits for a complete recording, s. */
export const HOST_LIMIT_S = 240;

/** How much longer than the host the child waits before it stops the host itself, s. */
const CHILD_MARGIN_S = 10;

/** The exit code of the host, and of the command, when no complete recording came in time. */
export const HOST_TIMEOUT = 3;

/** The value of `ANDROID_SERIAL` in the child: no phone is reached from a recording run. */
const NO_PHONE = "moku-game-pipelines";

/**
 * The WebKit host: a borderless 430×932 window with a WKWebView on a non-persistent store, media muted until a gesture
 * that never comes. It loads the URL, takes `game.pipelinesTake` through the page's doors every 250 ms, writes the
 * answer to the out file on `"ready"` and exits 0; exit 3 after the given seconds, exit 2 for a bad call. It exits 0
 * within a second of losing its parent, so a killed run leaves no WebKit behind.
 */
export const PIPELINES_HOST = `// The WebKit host of \`moku-game pipelines\` (F258): loads the recording page in a WKWebView and takes
// the GPU programs it recorded. Arguments: <url> <out file> <seconds>.
import AppKit
import WebKit

func fail(_ message: String, _ code: Int32) -> Never {
  FileHandle.standardError.write(Data((message + "\\n").utf8))
  exit(code)
}

let arguments = CommandLine.arguments

guard arguments.count == 4, let url = URL(string: arguments[1]), let seconds = Double(arguments[3]) else {
  fail("usage: pipelines-host <url> <out file> <seconds>", 2)
}

let out = URL(fileURLWithPath: arguments[2])
let app = NSApplication.shared
// Never on screen, never in front: no Dock icon, no menu, no activation (Anya's Mac, 2026-12-05).
app.setActivationPolicy(.prohibited)

// A fresh store every run, and no sound: media waits for a gesture that never comes.
let config = WKWebViewConfiguration()
config.websiteDataStore = .nonPersistent()
config.mediaTypesRequiringUserActionForPlayback = .all

// A transparent borderless window far off every screen, that takes no clicks and is never key or main. It is ordered
// in (not activated) only so WebKit draws frames for the page.
let window = NSWindow(
  contentRect: NSRect(x: -30000, y: -30000, width: 430, height: 932),
  styleMask: [.borderless],
  backing: .buffered,
  defer: false
)
window.alphaValue = 0
window.ignoresMouseEvents = true
window.isExcludedFromWindowsMenu = true
window.collectionBehavior = [.transient, .ignoresCycle, .stationary]
window.setFrameOrigin(NSPoint(x: -30000, y: -30000))
let view = WKWebView(frame: NSRect(x: 0, y: 0, width: 430, height: 932), configuration: config)
// An off-screen window counts as occluded, and WebKit stops the frames of an occluded page: turn that detection off
// where WebKit has the switch (a nil argument is NO).
let occlusion = NSSelectorFromString("_setWindowOcclusionDetectionEnabled:")
if view.responds(to: occlusion) { _ = view.perform(occlusion, with: nil) }
window.contentView!.addSubview(view)
window.orderBack(nil)
view.load(URLRequest(url: url))

// The take through the doors of the page: the JSON of the answer once it is ready, "no-doors" before the page set its
// doors, else "".
let take = """
  const doors = globalThis.doors;
  if (doors === undefined || doors.run === undefined || globalThis.game === undefined) return "no-doors";
  const taken = (await doors.run(globalThis.game, doors.commands.pipelinesTake)).value;
  return taken.state === "ready" ? JSON.stringify(taken) : "";
  """
var last = "the page set no doors"

func poll() {
  view.callAsyncJavaScript(take, arguments: [:], in: nil, in: .page) { result in
    switch result {
    case .success(let value):
      if let text = value as? String, text == "no-doors" {
        last = "the page set no doors"
      } else if let text = value as? String, !text.isEmpty {
        do {
          try text.write(to: out, atomically: true, encoding: .utf8)
          exit(0)
        } catch {
          fail("cannot write \\(out.path): \\(error.localizedDescription)", 2)
        }
      } else {
        last = "the page is recording"
      }
    case .failure(let error):
      last = error.localizedDescription
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { poll() }
  }
}

// A host whose parent is gone (killed, even by SIGKILL) has no one to read the file: it leaves within a second.
let parent = getppid()
func watchParent() {
  let now = getppid()
  if now != parent || now == 1 { exit(0) }
  DispatchQueue.main.asyncAfter(deadline: .now() + 1) { watchParent() }
}

DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { poll() }
DispatchQueue.main.asyncAfter(deadline: .now() + 1) { watchParent() }
DispatchQueue.main.asyncAfter(deadline: .now() + seconds) { fail("no recording in \\(Int(seconds)) s: \\(last)", 3) }
app.run()
`;

/**
 * The compiled host of this engine's source, in the cache of the home folder: a new source gets a new file.
 *
 * @param home - The home folder.
 * @returns The path of the binary.
 */
export function hostPathOf(home: string): string {
  const hash = createHash("sha256").update(PIPELINES_HOST).digest("hex").slice(0, 12);

  return path.join(home, "Library", "Caches", "moku-game", `pipelines-host-${hash}`);
}

/**
 * The compiled host, compiled first when the cache has none: the source is written beside it and compiled to a temp
 * name, then moved in place, so a run that stops halfway leaves no broken binary.
 *
 * @param deps - The home folder, the file check and the captured spawn.
 * @returns The path of the binary.
 * @throws {Error} When `xcrun swiftc` fails.
 */
async function hostBinary(deps: CliDeps): Promise<string> {
  const host = hostPathOf(deps.home);

  if (deps.exists(host)) return host;

  const source = `${host}.swift`;
  const partial = `${host}.${process.pid}`;

  mkdirSync(path.dirname(host), { recursive: true });
  writeFileSync(source, PIPELINES_HOST);
  deps.ui.info("pipelines: compiling the WebKit host (once)…");

  const compiled = await deps.capture(
    ["xcrun", "swiftc", "-O", "-swift-version", "5", "-o", partial, source],
    {}
  );

  if (compiled.exitCode !== 0) {
    rmSync(partial, { force: true });
    throw new Error(
      `[game] pipelines: the WebKit host did not compile.\n  ${compiled.stderr.trim()}`
    );
  }

  renameSync(partial, host);

  return host;
}

/**
 * Writes the recording page of the game into `.moku/pipelines/`, as `dev` writes its page.
 *
 * @param command - The run.
 * @param resolve - Bun's resolver, to find the hot plugin.
 * @returns The paths of the HTML and the bunfig.
 * @throws {Error} The errors of `moku-game dev` before its server starts.
 */
async function writePipelinesPage(
  command: PipelinesCommand,
  resolve: CliDeps["resolve"]
): Promise<PageFiles> {
  const settings = await loadGame(command.root);

  return writePage(
    command.root,
    settings,
    { preload: command.preload, servePlugins: command.servePlugins },
    resolve,
    PIPELINES_PAGE
  );
}

/**
 * Reads what the host wrote.
 *
 * @param file - The out file of the host.
 * @returns The file and the tap, or `undefined` for another shape.
 */
function takenAt(file: string): Taken | undefined {
  const found = statSync(file, { throwIfNoEntry: false });
  const value: unknown =
    found?.isFile() === true ? JSON.parse(readFileSync(file, "utf8")) : undefined;

  if (typeof value !== "object" || value === null || !("file" in value) || !("tap" in value))
    return undefined;

  return { file: value.file, tap: value.tap === true };
}

/**
 * Checks what the host took and writes the file.
 *
 * @param command - The run.
 * @param taken - What the host wrote.
 * @param deps - The console and the working directory.
 * @returns `0` with the file written, `1` without a device or for a file that does not parse.
 */
function writeTaken(command: PipelinesCommand, taken: Taken, deps: CliDeps): number {
  // The door answers JSON: no file is `null`.
  if (taken.file === null) {
    deps.ui.error("[game] pipelines: no WebGPU device in WebKit: nothing was recorded.");

    return 1;
  }

  const file: PipelineFile | null = parsePipelineFile(taken.file);

  // `parsePipelineFile` answers `null` for a refused file.
  if (file === null) {
    deps.ui.error("[game] pipelines: the recorded file does not parse; nothing was written.");

    return 1;
  }

  const text = `${JSON.stringify(file)}\n`;

  mkdirSync(path.dirname(command.out), { recursive: true });
  writeFileSync(command.out, text);

  const kb = Math.round(Buffer.byteLength(text) / 1024);
  const shown = path.relative(deps.cwd, command.out);

  deps.ui.info(
    `pipelines: ${file.pipelines.length} programs, ${file.prefix} before the first screen, ${kb} KB → ${shown}`
  );

  if (taken.tap) {
    deps.ui.warn(
      "pipelines: no scene was built after the start in 120 s: the game needs a tap to pass its start, so the part before the first screen is what was recorded by then."
    );
  }

  return 0;
}

/**
 * The child of the run, under the page's bunfig: serves the page on a free port, runs the host on it and writes the
 * file. The server and the host stop when the run ends, on SIGINT, SIGTERM or SIGHUP, when the parent of the run is
 * gone, or 10 s after the host's own limit; `taken.json` is removed at the end.
 *
 * @param command - The run.
 * @param deps - The process seams.
 * @returns `0` with the file written, `3` when the host gave up, `1` otherwise.
 * @throws {Error} When the page cannot be served or the host does not compile.
 */
async function record(command: PipelinesCommand, deps: CliDeps): Promise<number> {
  const host = await hostBinary(deps);
  const page = await writePipelinesPage(command, deps.resolve);
  const loaded = await deps.loadPage(page.html);
  const server = serveOn(
    {
      root: command.root,
      port: 0,
      packed: false,
      preload: command.preload,
      servePlugins: command.servePlugins
    },
    loaded.default
  );
  // The host goes when this run goes: a stop signal, a parent that died, or a host past its own limit.
  const stop = new AbortController();
  const end = (): void => stop.abort();
  const removers = (["SIGINT", "SIGTERM", "SIGHUP"] as const).map(signal =>
    deps.onSignal(signal, end)
  );
  const unwatch = watchParent(() => {
    end();
    server.stop(true).catch(() => {
      // A server that cannot stop dies with this run.
    });
  });
  let overdue = false;
  const late = setTimeout(
    () => {
      overdue = true;
      end();
    },
    (HOST_LIMIT_S + CHILD_MARGIN_S) * 1000
  );
  const out = path.join(path.dirname(page.html), "taken.json");

  try {
    rmSync(out, { force: true });
    deps.ui.info(`${path.basename(command.root)}: recording the GPU programs in WebKit…`);

    const url = new URL("/?record-pipelines", server.url).href;
    const ran = await deps.capture([host, url, out, String(HOST_LIMIT_S)], { signal: stop.signal });

    if (stop.signal.aborted) {
      deps.ui.error(
        overdue
          ? `[game] pipelines: the WebKit host ran past ${HOST_LIMIT_S + CHILD_MARGIN_S} s and was stopped.`
          : "[game] pipelines: stopped before the host answered; the host was stopped too."
      );

      return overdue ? HOST_TIMEOUT : 1;
    }

    const taken = ran.exitCode === 0 ? takenAt(out) : undefined;

    if (ran.exitCode === HOST_TIMEOUT) {
      deps.ui.error(
        `[game] pipelines: ${ran.stderr.trim()}.\n  Open the page with ?record-pipelines in a browser: it never reached its first screen, or its warm-up never ended.`
      );

      return HOST_TIMEOUT;
    }

    if (taken === undefined) {
      deps.ui.error(
        `[game] pipelines: the WebKit host failed (exit ${ran.exitCode}).\n  ${ran.stderr.trim()}`
      );

      return 1;
    }

    return writeTaken(command, taken, deps);
  } finally {
    end();
    clearTimeout(late);
    for (const remove of removers) remove();
    unwatch();
    rmSync(out, { force: true });
    await server.stop(true);
  }
}

/**
 * Runs `moku-game pipelines`: on a Mac, the bin runs again under `.moku/pipelines/bunfig.toml`, as `visual` does, and
 * the marked child records the programs of the game in WebKit and writes `generated/pipelines.json` (or `--out`).
 *
 * @param command - The run.
 * @param deps - The process seams.
 * @returns `0` with the file written, `3` when no complete recording came in 240 s, `1` on another OS, without a
 *   WebGPU device or for a failed host; the exit code of the child in the parent.
 * @throws {Error} The errors of `moku-game dev` before its server starts, and a host that does not compile.
 */
export async function runPipelines(command: PipelinesCommand, deps: CliDeps): Promise<number> {
  if (deps.platform !== "darwin") {
    deps.ui.error("[game] moku-game pipelines records in WebKit and runs on macOS only");

    return 1;
  }

  if (deps.env.MOKU_GAME_CHILD === "1") return record(command, deps);

  const page = await writePipelinesPage(command, deps.resolve);

  return runChild(
    [deps.execPath, `--config=${page.bunfig}`, ...deps.self, ...command.argv],
    { ...deps, env: { ...deps.env, ANDROID_SERIAL: NO_PHONE } },
    { cwd: deps.cwd }
  );
}
