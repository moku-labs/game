/**
 * @file The stale check of `moku-game build` (F258, R15): the build ships `generated/pipelines.json` beside the page only
 * when the file belongs to the build. A missing file is not stale: the build goes on without it and records nothing. It is stale when it does not parse (`parsePipelineFile`), or was
 * recorded by another engine (`stamp.engine`) or another Pixi (`stamp.pixi`) than the ones the page bundles. On macOS a
 * stale file is recorded again first by `moku-game pipelines` (`runPipelines`, through the same process seams), and a
 * recording that fails never fails the build: it prints why and builds without the file. Elsewhere the build says the
 * file is stale and builds without it. Node and Bun only: the bin bundles it.
 */
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { parsePipelineFile } from "../plugins/renderer/pipelines/format";
import type { CliDeps, Signal } from "./cli";
import { packageVersionAbove } from "./engine";
import { runPipelines } from "./pipelines";
import { PIPELINES_FILE } from "./serve";

/** What the check needs of a build run: the game and the flags the recording child takes along. */
export type PipelinesBuildRun = {
  /** The game folder. */
  root: string;
  /** The `--serve-plugin` files of the build, absolute. */
  servePlugins: readonly string[];
  /** The `--preload` files of the build, absolute; none when left out. */
  preload?: readonly string[] | undefined;
};

/** The package whose version the stamp of a file holds. */
const PIXI_PACKAGE = "pixi.js";

/** What `staleReason` says of a game that has no file. */
const MISSING = "is missing";

/**
 * The version of the Pixi the game resolves, the one its page bundles.
 *
 * @param root - The game folder.
 * @param resolve - Bun's resolver.
 * @returns The version, or `undefined` when Pixi does not resolve or has no readable version.
 * @example
 * ```ts
 * pixiVersionOf("/g", () => { throw new Error("no pixi"); }); // undefined
 * ```
 */
export function pixiVersionOf(root: string, resolve: CliDeps["resolve"]): string | undefined {
  try {
    return packageVersionAbove(resolve(PIXI_PACKAGE, root), PIXI_PACKAGE);
  } catch {
    return undefined;
  }
}

/**
 * Reads the file of a game and parses it.
 *
 * @param root - The game folder.
 * @returns `"missing"` when there is no file, `"broken"` when it does not parse, else the stamp.
 */
function stampOf(root: string): "missing" | "broken" | { engine: string; pixi: string } {
  const file = path.join(root, PIPELINES_FILE);

  if (statSync(file, { throwIfNoEntry: false })?.isFile() !== true) return "missing";

  try {
    const parsed = parsePipelineFile(JSON.parse(readFileSync(file, "utf8")));

    return parsed === null ? "broken" : parsed.stamp;
  } catch {
    return "broken";
  }
}

/**
 * Says why the pipeline file of a game is not the build's, or that it is.
 *
 * @param root - The game folder.
 * @param engine - The engine id the page is built with.
 * @param pixi - The Pixi version the page bundles; `undefined` when it could not be read, which no stamp equals.
 * @returns What follows `generated/pipelines.json` in the build's line (`is missing`, `does not parse`, `is stale
 *   (engine 0.15.227, building 0.15.231)`); `undefined` for a file that is fresh.
 * @example
 * ```ts
 * staleReason("/game-without-a-file", "0.15.231+9c41e0", "8.22.0"); // "is missing"
 * ```
 */
export function staleReason(
  root: string,
  engine: string,
  pixi: string | undefined
): string | undefined {
  const stamp = stampOf(root);

  if (stamp === "missing") return MISSING;
  if (stamp === "broken") return "does not parse";

  const differences = [
    ...(stamp.engine === engine ? [] : [`engine ${stamp.engine}, building ${engine}`]),
    ...(stamp.pixi === pixi ? [] : [`Pixi ${stamp.pixi}, building ${pixi ?? "unknown"}`])
  ];

  return differences.length === 0 ? undefined : `is stale (${differences.join("; ")})`;
}

/** The exit code of a build stopped by a signal during the recording: 128 + the signal's number. */
const STOP_CODES: Readonly<Record<Signal, number>> = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 };

/** The lowest exit code of a child that a signal ended (128 + its number). */
const SIGNALLED = 129;

/**
 * Runs `moku-game pipelines` for the game, in a child under the bunfig of its recording page, as the command itself
 * does. The mark of a child run is taken off first: a build that is itself a child (`--preload`) still starts the
 * recording in a child of its own. A stop signal while it records (Ctrl+C, SIGTERM, SIGHUP), or a child a signal
 * ended, stops the build: the child is told by the forward of `runChild`, the build answers the stop code.
 *
 * @param run - The game and the flags the child takes along.
 * @param deps - The process seams.
 * @returns `undefined` when the file was written, the exit code of a stopped build, else why it was not written.
 */
async function recordAgain(
  run: PipelinesBuildRun,
  deps: CliDeps
): Promise<string | number | undefined> {
  const preload = run.preload ?? [];
  const argv = [
    "pipelines",
    "--root",
    run.root,
    ...preload.flatMap(file => ["--preload", file]),
    ...run.servePlugins.flatMap(file => ["--serve-plugin", file])
  ];

  let stopped: Signal | undefined;
  const removers = (["SIGINT", "SIGTERM", "SIGHUP"] as const).map(signal =>
    deps.onSignal(signal, () => {
      stopped ??= signal;
    })
  );

  try {
    const code = await runPipelines(
      {
        argv,
        root: run.root,
        out: path.join(run.root, PIPELINES_FILE),
        preload,
        servePlugins: run.servePlugins
      },
      { ...deps, env: { ...deps.env, MOKU_GAME_CHILD: undefined } }
    );

    if (stopped !== undefined) return STOP_CODES[stopped];
    if (code >= SIGNALLED) return code;

    return code === 0 ? undefined : `exit ${code}`;
  } catch (error) {
    return error instanceof Error ? (error.message.split("\n")[0] ?? "") : String(error);
  } finally {
    for (const remove of removers) remove();
  }
}

/**
 * Decides whether the page of a build ships the pipeline file, recording it again first where a Mac can. A file that is
 * fresh is shipped. A game that has no file at all builds as before on every OS and records nothing, since a game that
 * never recorded one does not use the Worker. A stale one is recorded again on macOS
 * (`↻ pipelines: recording again (WebKit)…`) and checked once more; elsewhere a file that is stale or does not parse is
 * named in a warning. A build with no engine id ships nothing: the page never runs the Worker without it. The build
 * never fails here; a stop signal during the recording stops it (130 for Ctrl+C, 143 for SIGTERM, 129 for SIGHUP).
 *
 * @param run - The game and the flags of the build.
 * @param deps - The process seams: the platform, the resolver, the spawn and the console.
 * @param engine - The engine id the page is built with; `undefined` when it could not be fingerprinted.
 * @returns True when `generated/pipelines.json` is fresh and the build copies it; the exit code when a signal stopped
 *   the build during the recording.
 */
export async function settlePipelines(
  run: PipelinesBuildRun,
  deps: CliDeps,
  engine: string | undefined
): Promise<boolean | number> {
  if (engine === undefined) return false;

  const pixi = pixiVersionOf(run.root, deps.resolve);
  let reason = staleReason(run.root, engine, pixi);

  if (reason === undefined) return true;

  // A game with no file never recorded one and does not use the Worker: no recording, nothing to say.
  if (reason === MISSING) return false;

  if (deps.platform === "darwin") {
    deps.ui.info("↻ pipelines: recording again (WebKit)…");

    const failure = await recordAgain(run, deps);

    if (typeof failure === "number") return failure;

    if (failure !== undefined) {
      deps.ui.warn(`pipelines: recording failed (${failure}): building without ${PIPELINES_FILE}`);

      return false;
    }

    reason = staleReason(run.root, engine, pixi);

    if (reason === undefined) return true;
  }

  deps.ui.warn(`${PIPELINES_FILE} ${reason}: building without it`);

  return false;
}
