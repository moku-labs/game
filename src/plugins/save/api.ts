/**
 * @file save plugin — API factory: `reset` starts the game over on a new player at the start of
 * the main flow, through `flow.restore`, so the running node is aborted and its writes never commit.
 */
import { flowPlugin } from "../flow";
import { graphHash } from "../flow/runner/registry";
import type { Bookmark } from "../flow/types";
import { modelPlugin } from "../model";
import type { ResetAnswer, ResetInput, SaveApi, SaveCtx } from "./types";

// eslint-disable-next-line unicorn/no-null -- `null` is the JSON input of a node entered with none.
const noInput = null;

/**
 * The error of a reset with no running game: before `flow.run()`, or after `app.stop()` finished.
 *
 * @returns The error.
 * @example
 * ```ts
 * notRunning().message; // "[game] save.reset() needs a running game.\n  Call it after flow.run(): from an effect handler or a game plugin."
 * ```
 */
function notRunning(): Error {
  return new Error(
    "[game] save.reset() needs a running game.\n  Call it after flow.run(): from an effect handler or a game plugin."
  );
}

/**
 * The error of a reset called while another one runs.
 *
 * @returns The error.
 * @example
 * ```ts
 * alreadyRunning().message; // "[game] save.reset() is already running.\n  Await the first reset."
 * ```
 */
function alreadyRunning(): Error {
  return new Error("[game] save.reset() is already running.\n  Await the first reset.");
}

/**
 * The error of a reset whose loop ended before it entered the start: the app stopped, or the loop
 * failed fatally, during the reset or before it (also a provider that threw on the new document).
 *
 * @returns The error.
 * @example
 * ```ts
 * notFinished().message; // "[game] save.reset() did not finish: the game stopped.\n  The save was not replaced."
 * ```
 */
function notFinished(): Error {
  return new Error(
    "[game] save.reset() did not finish: the game stopped.\n  The save was not replaced."
  );
}

/**
 * Starts the game over on a new player: builds its trees, enters the start of the main flow with
 * them through `flow.restore`, flushes the store and announces it. Whether the loop entered the
 * start is read from the `flow:rest` entries the hook counted.
 *
 * @param ctx - Context of the save plugin.
 * @param input - How to build the new player.
 * @returns `"handed"` once the new save is handed over and flushed.
 * @throws {Error} When the loop ended before it entered the start.
 */
async function replace(ctx: SaveCtx, input: ResetInput | undefined): Promise<ResetAnswer> {
  const flow = ctx.require(flowPlugin);
  const { store } = ctx.require(modelPlugin);
  const trees = store.fresh(input);
  const graph = flow.describe();
  // The start of the main flow, as `startBookmark` of the dev doors builds it for a save import.
  const bookmark: Bookmark = {
    path: graph.flows[graph.main]?.start ?? "",
    input: noInput,
    player: trees.player,
    session: trees.session,
    rng: trees.rng,
    graph: graphHash(graph),
    version: store.schemaVersion()
  };

  const entries = ctx.state.entries;

  await flow.restore(bookmark);

  // The loop ended instead of entering the start, a stop or a fatal error (a provider that threw
  // on the new document too): it announced no `flow:rest`. `running` cannot tell, it stays true
  // until the stop has finished.
  if (ctx.state.entries === entries) throw notFinished();

  await store.flush();
  ctx.emit("save:replaced", { cause: "reset" });

  return "handed";
}

/**
 * Refuses a reset with no running game or with another reset running, and runs it otherwise.
 *
 * @param ctx - Context of the save plugin.
 * @param input - How to build the new player.
 * @returns `"handed"` once the new save is handed over and flushed.
 * @throws {Error} When no game runs, when a reset already runs, or when the loop ended before it
 *   entered the start.
 */
async function reset(ctx: SaveCtx, input: ResetInput | undefined): Promise<ResetAnswer> {
  if (ctx.state.resetting) throw alreadyRunning();
  if (!ctx.require(flowPlugin).state().running) throw notRunning();

  ctx.state.resetting = true;

  try {
    return await replace(ctx, input);
  } finally {
    ctx.state.resetting = false;
  }
}

/**
 * Creates the save API.
 *
 * @param ctx - Context of the save plugin.
 * @returns The plugin API.
 */
export function createSaveApi(ctx: SaveCtx): SaveApi {
  return {
    reset: (input?: ResetInput): Promise<ResetAnswer> => reset(ctx, input)
  };
}
