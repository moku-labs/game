/**
 * @file save plugin — shared types: the event, the input and the answer of `reset`, the public API
 * and the context the API factory reads.
 */
import type { EmitFn } from "@moku-labs/core";
import type { Require } from "../../config";
import type { Json } from "../model/types";

/**
 * save plugin events.
 *
 * @example
 * ```ts
 * // The «Reset progress» button started the game over on a new player.
 * const payload: Events["save:replaced"] = { cause: "reset" };
 * ```
 */
export type Events = {
  /** The save was replaced: the game started over on it. A notification, after the store flushed. */
  "save:replaced": { cause: "reset" };
};

/**
 * What `reset` answers. `"handed"`: the new save is on the device and handed to the provider.
 * `"waiting"` is reserved for a cloud save that waits for the network; this build never answers it.
 *
 * @example
 * ```ts
 * // A game plugin reads what the reset answered.
 * const answer: ResetAnswer = await ctx.require(savePlugin).reset(); // "handed"
 * ```
 */
export type ResetAnswer = "handed" | "waiting";

/**
 * What `reset` takes: how to build the new player from its fresh id. Left out, the game's own
 * `player` of `defineGameApp` (the model's `initialPlayer`) builds it.
 *
 * @example
 * ```ts
 * // Keep the settings of the player who resets; everything else starts over.
 * const input: ResetInput = { player: id => ({ count: 0, settings: { music: false }, analyticsId: id }) };
 * ```
 */
export type ResetInput = { player?: (id: string) => Json };

/**
 * save plugin API, `app.save`.
 *
 * @example
 * ```ts
 * // A game plugin answers the «Reset progress» intent of its settings screen.
 * await ctx.require(savePlugin).reset(); // "handed": the game is back at the start of the main flow
 * ```
 */
export type SaveApi = {
  /**
   * Starts the game over on a new player: a fresh seed, a fresh id, the player of `input.player`
   * or of the game's `player`, the initial session, and the main flow entered again at its start.
   * The running node is aborted and nothing it wrote commits; the whole new document is handed to
   * the provider and flushed, then `save:replaced { cause: "reset" }` is emitted. A transit start
   * plays to its first gate or rest point before the promise resolves. The scene stays mounted:
   * the bundles of the new state are not preloaded first.
   *
   * @param input - How to build the new player. Left out: the game's own `player`.
   * @param input.player - Builds the new player from its id. Its result is cloned.
   * @returns `"handed"` once the new save is handed over and flushed.
   * @throws {Error} Before `flow.run()`, or after `app.stop()` finished: `save.reset() needs a
   *   running game`, and nothing is built. While another reset runs: `save.reset() is already
   *   running`, and nothing is built. When the loop ended before it entered the start, by a stop
   *   or a fatal error during the reset or before it (a provider that threw on the new document
   *   too): `save.reset() did not finish`, and nothing is emitted; the player was built then.
   * @example
   * ```ts
   * // plugins/settings/index.ts of a game, depends: [savePlugin, flowPlugin]. The effect handler
   * // of the «Reset progress» popup keeps the music switch and starts over.
   * const answer = await ctx.require(savePlugin).reset({
   *   player: id => ({ count: 0, music: current.music, analyticsId: id })
   * });
   * answer; // "handed"
   * ctx.require(flowPlugin).state().path; // "home": the start of the main flow
   * ```
   */
  reset(input?: ResetInput): Promise<ResetAnswer>;
};

/**
 * save plugin state. `entries`: how many `flow:rest` the loop announced. `reset` reads it to tell
 * a start that was entered from a loop that ended first; `flow.state().running` cannot tell, it
 * stays true until the stop of the app has finished. `resetting`: a reset runs, so a second one
 * is refused.
 */
export type State = { entries: number; resetting: boolean };

/**
 * Context of the API factory: the plugin's own state, `emit`, and `require` for `model` and `flow`.
 */
export type SaveCtx = {
  readonly state: State;
  readonly emit: EmitFn<Events>;
  readonly require: Require;
};
