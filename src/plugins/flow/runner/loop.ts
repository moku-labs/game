/**
 * @file flow/runner — the one loop: one turn, the loop, entering a position from outside.
 */
import type { WorldEvent } from "../inbox/types";
import type { FlowCtx } from "../types";
import { applyResult, arrive, finishNode, handleAbort, handleFailure } from "./edge";
import { checkGraph, collectGraph, requireMainFlow } from "./graph";
import { enterGuide } from "./guide";
import type { Delivery, Location, NodeOutcome, Safe, Step, StepOutcome } from "./loop-types";
import { noPayload } from "./loop-types";
import {
  abortReason,
  failedOrAsIs,
  isAbortRejection,
  nodeInfo,
  nodeOutcome,
  runEnterCallbacks,
  stopped,
  waitForPointer
} from "./node";
import { describePlan, pickContribution } from "./plan";
import { eventResult, framesOf, locateFrames } from "./position";
import { recoverNode, takeRecovery } from "./recover";
import { findNode, framePath, isRestCheckpoint, restlessCapOf } from "./registry";
import { loopSeam, notifyGateOpen, notifyRest, takeSubstitution } from "./seam";
import { clearNode, dropBody, enterNode } from "./timing";
import type { AnyFlow, AnyNode, Bookmark, Modules, SlotNode } from "./types";

/**
 * In an agent build, starts the page-clock time of the node's stay at the node's entry, before its
 * `onEnter` stages. Inline and positive, as world's system timing: Bun folds the guard under a
 * production `define`, so a release bundle drops `timing.ts`. The game-clock moment of the node is
 * read later, after the stages, so it is not read here.
 *
 * @param ctx - Domain context of the flow plugin.
 */
function enterTiming(ctx: FlowCtx): void {
  if (typeof __MOKU_GAME_AGENT__ !== "undefined" && __MOKU_GAME_AGENT__) {
    enterNode(ctx.state.runner.timing);
  }
}

/**
 * Takes the edge of the world event that ended a rest node: the node's transaction is discarded
 * and the event's outcome is committed on an empty one. The event ended the node, not its body, so
 * in an agent build the edge has no body time.
 *
 * @param ctx - Domain context of the flow plugin.
 * @param modules - Injected sibling APIs.
 * @param step - The node run the event aborted.
 * @param event - The event the inbox delivered.
 * @param safe - Whether the loop is already recovering.
 * @returns Always `"continue"`.
 */
function takeEvent(
  ctx: FlowCtx,
  modules: Modules,
  step: Step,
  event: WorldEvent,
  safe: Safe
): Promise<StepOutcome> {
  handleAbort(modules, step.transaction, "inbox");

  if (typeof __MOKU_GAME_AGENT__ !== "undefined" && __MOKU_GAME_AGENT__) {
    dropBody(ctx.state.runner.timing);
  }

  return applyResult(ctx, modules, step.location, eventResult(event), safe, {
    barrier: step.node.barrier,
    now: step.now
  });
}

/**
 * Ends a node whose body did not produce a result: it failed, was aborted or an event ended it.
 *
 * @param ctx - Domain context of the flow plugin.
 * @param modules - Injected sibling APIs.
 * @param step - The node run.
 * @param outcome - The outcome of the node, not a result.
 * @param safe - Whether the loop is already recovering.
 * @returns The outcome that ends this turn.
 */
function endWithoutResult(
  ctx: FlowCtx,
  modules: Modules,
  step: Step,
  outcome: Exclude<NodeOutcome, { kind: "result" }>,
  safe: Safe
): Promise<StepOutcome> | StepOutcome {
  if (outcome.kind === "failed") {
    return handleFailure(ctx, modules, step.transaction, outcome.error, step.path, safe);
  }

  if (outcome.kind === "aborted") return handleAbort(modules, step.transaction, outcome.reason);

  return takeEvent(ctx, modules, step, outcome.event, safe);
}

/**
 * Builds the `fail` a node has on record for `flow.fail` while its `onEnter` stages run: a failure
 * from outside (a ui root of the scene being built threw) is kept and aborts the node with
 * `"failed"`, so the stage in progress ends (`scenes` discards a build aside at the abort).
 *
 * @param abort - The node's abort controller.
 * @returns The holder of the kept failure and the `fail` that fills it.
 */
function keepStageFailure(abort: AbortController): {
  kept: { failure: { error: unknown } | undefined };
  fail: (error: unknown) => boolean;
} {
  const kept: { failure: { error: unknown } | undefined } = { failure: undefined };

  return {
    kept,
    /**
     * Fails the node from outside while its stages run.
     *
     * @param error - What the node fails with.
     * @returns `true` when the node took the failure, `false` when it was already aborted.
     */
    fail: (error: unknown): boolean => {
      if (abort.signal.aborted) return false;

      kept.failure = { error };
      abort.abort("failed");

      return true;
    }
  };
}

/**
 * Decides how a node ends when its `onEnter` stages threw. A kept failure is read before the abort
 * check: the rejection the abort caused is not taken for a stop.
 *
 * @param ctx - Domain context of the flow plugin.
 * @param modules - Injected sibling APIs.
 * @param stage - What the stages threw, the kept failure and the node's abort controller.
 * @param stage.error - What the stages threw.
 * @param stage.failure - The failure from outside kept while the stages ran, if any.
 * @param stage.abort - The node's abort controller.
 * @param path - The node's path.
 * @param safe - Whether the loop is already recovering.
 * @returns The outcome that ends this turn.
 */
function stagesThrew(
  ctx: FlowCtx,
  modules: Modules,
  stage: { error: unknown; failure: { error: unknown } | undefined; abort: AbortController },
  path: string,
  safe: Safe
): Promise<StepOutcome> | StepOutcome {
  if (stage.failure !== undefined) {
    return handleFailure(ctx, modules, undefined, stage.failure.error, path, safe);
  }

  // A stop or a restore landed while a stage awaited: the `AbortError` of the download it
  // cancelled is that abort, not a failure of the node.
  if (isAbortRejection(stage.abort.signal, stage.error)) {
    return handleAbort(modules, undefined, abortReason(stage.abort.signal));
  }

  // The node ends in its stages: what an earlier stage started for it (the veil `scenes` shows
  // at `begin`) hears the abort now, before the rollback, a safe node's `recover` or a fatal end.
  stage.abort.abort("failed");

  return handleFailure(ctx, modules, undefined, stage.error, path, safe);
}

/**
 * Runs one node: wait for the pointer, the recovery the loop owes the safe node, `onEnter` stages,
 * read the node's moment (`clock.now()`, once, after the stages), open the transaction, derive the
 * node's guide, produce the outcome, then commit on the edge or recover. A `guide` that throws on
 * entry fails the node before its gate opens or its body runs: it is aborted with `"failed"`, as for
 * a stage that throws.
 *
 * @param ctx - Domain context of the flow plugin.
 * @param modules - Injected sibling APIs.
 * @param location - Where the node sits in the graph.
 * @param node - The node to run.
 * @param safe - Whether the loop is already recovering.
 * @returns `"stop"` when the runner was stopped, `"continue"` otherwise.
 */
async function runNode(
  ctx: FlowCtx,
  modules: Modules,
  location: Location,
  node: AnyNode,
  safe: Safe
): Promise<StepOutcome> {
  const state = ctx.state.runner;
  const path = framePath(state.stack);

  if (node.over) await waitForPointer(ctx);

  if (stopped(state)) return "stop";
  if (state.seam?.restoring !== undefined) return "continue";

  // The loop gave up and this is the safe node: its `recover` runs before anything of the entry.
  if (takeRecovery(safe, node)) {
    const ended = await recoverNode(ctx, modules, { location, node, path }, safe);

    if (ended !== undefined) return ended;
  }

  const abort = new AbortController();

  state.abort = abort;

  enterTiming(ctx);

  // `flow.fail` has a `fail` on record while the stages run; cleared on every exit.
  const { kept, fail } = keepStageFailure(abort);

  state.failing = fail;

  try {
    await runEnterCallbacks(ctx, nodeInfo(path, location, node), abort.signal);
  } catch (error) {
    return stagesThrew(ctx, modules, { error, failure: kept.failure, abort }, path, safe);
  } finally {
    if (state.failing === fail) state.failing = undefined;
  }

  // The stages returned after a failure from outside: the node fails with it.
  if (kept.failure !== undefined) {
    return handleFailure(ctx, modules, undefined, kept.failure.error, path, safe);
  }

  // The scene stands now: a cold scene's load and build ran in the stages, so the node's moment,
  // its body's `now` and its edge's journal entry are read after them, once.
  const now = ctx.deps.clock.now();
  const step: Step = {
    location,
    node,
    transaction: ctx.deps.model.store.begin(),
    abort,
    signal: abort.signal,
    now,
    path,
    input: state.stack.at(-1)?.input ?? noPayload,
    /**
     * Tells a walk that this node's gate is open.
     */
    gateOpened: (): void => {
      notifyGateOpen(state);
    },
    log: ctx.log,
    /**
     * Fails the node from outside its body: keeps the error and aborts the node with `"failed"`.
     *
     * @param error - What the node fails with.
     * @returns `true` when the node took the failure, `false` when it was already aborted.
     */
    fail: (error: unknown): boolean => {
      if (abort.signal.aborted) return false;

      step.failure = { error };
      abort.abort("failed");

      return true;
    },
    failure: undefined
  };
  const delivered: Delivery = { event: undefined };
  const entered = enterGuide(ctx, modules, step);

  if (entered !== undefined) abort.abort("failed");

  let outcome: NodeOutcome = { kind: "failed", error: entered };

  if (entered === undefined) {
    // `flow.fail` has the node's `fail` on record while its body runs: cleared when it ends.
    state.failing = step.fail;

    try {
      outcome = failedOrAsIs(step, await nodeOutcome(modules, step, delivered, state.timing));
    } finally {
      if (state.failing === step.fail) state.failing = undefined;
    }
  }

  // The guide derived from state goes with the node: a commit after this derives nothing.
  state.guide = undefined;
  // eslint-disable-next-line unicorn/no-useless-undefined -- `undefined` lifts a running guide.
  modules.gate.narrow(undefined);
  // The visual of a guide belongs to the narrow: both end where the node ends.
  modules.fx.endGuides();

  if (outcome.kind !== "result") return endWithoutResult(ctx, modules, step, outcome, safe);

  return finishNode(
    ctx,
    modules,
    {
      location,
      transaction: step.transaction,
      result: outcome.result,
      barrier: node.barrier,
      now,
      path
    },
    safe
  );
}

/**
 * Enters a sub-flow at its start node, unless a walk substituted its result.
 *
 * @param ctx - Domain context of the flow plugin.
 * @param modules - Injected sibling APIs.
 * @param location - Where the sub-flow node sits.
 * @param sub - The sub-flow.
 * @param safe - Whether the loop is already recovering.
 * @returns Always `"continue"`.
 */
function enterSubFlow(
  ctx: FlowCtx,
  modules: Modules,
  location: Location,
  sub: AnyFlow,
  safe: Safe
): Promise<StepOutcome> | StepOutcome {
  const state = ctx.state.runner;
  const substituted = takeSubstitution(state, framePath(state.stack));

  if (substituted !== undefined) {
    // No node entry leads to a substituted edge: neither a body nor a stay.
    if (typeof __MOKU_GAME_AGENT__ !== "undefined" && __MOKU_GAME_AGENT__) clearNode(state.timing);

    return applyResult(ctx, modules, location, substituted, safe, {
      barrier: false,
      now: ctx.deps.clock.now()
    });
  }

  state.stack = [
    ...state.stack,
    { flow: sub.id, node: sub.start, input: state.stack.at(-1)?.input ?? noPayload }
  ];

  return "continue";
}

/**
 * Enters a slot: the first contribution whose `when` passes, or the slot's `done` edge when the
 * slot has no contribution to run. When a contribution just left on an outcome the slot declares,
 * the slot takes its own edge of that outcome instead, with the contribution's payload.
 *
 * @param ctx - Domain context of the flow plugin.
 * @param modules - Injected sibling APIs.
 * @param location - Where the slot sits.
 * @param slot - The slot node.
 * @param safe - Whether the loop is already recovering.
 * @returns Always `"continue"`.
 */
function enterSlot(
  ctx: FlowCtx,
  modules: Modules,
  location: Location,
  slot: SlotNode,
  safe: Safe
): Promise<StepOutcome> | StepOutcome {
  const state = ctx.state.runner;
  const leave = state.slotLeave;

  // A contribution left on a declared outcome: the slot's own edge, journalled like `done`.
  if (leave !== undefined) {
    state.slotLeave = undefined;

    // A slot's edge belongs to no node entry: neither a body nor a stay.
    if (typeof __MOKU_GAME_AGENT__ !== "undefined" && __MOKU_GAME_AGENT__) clearNode(state.timing);

    return applyResult(ctx, modules, location, leave, safe, {
      barrier: false,
      now: ctx.deps.clock.now()
    });
  }

  const finished = state.slotAfter;
  const contributions = modules.features.contributions(slot.name);
  const from =
    finished === undefined ? 0 : contributions.findIndex(item => item.flow.id === finished) + 1;

  // Every contribution is picked here, after the commit of the edge before it, so `when` always
  // reads the committed state: the first one, and the ones after a contribution that ended.
  state.slotAfter = undefined;

  const next = pickContribution(ctx, modules.features, slot.name, from);

  if (next === undefined) {
    if (typeof __MOKU_GAME_AGENT__ !== "undefined" && __MOKU_GAME_AGENT__) clearNode(state.timing);

    return applyResult(ctx, modules, location, { outcome: "done", payload: noPayload }, safe, {
      barrier: false,
      now: ctx.deps.clock.now()
    });
  }

  // The edge that led here is committed, so `when` saw the new state. A contribution that starts
  // at a rest node is a rest point like any other: the save goes out and rollback returns here.
  const plan = describePlan(ctx, [
    ...state.stack,
    { flow: next.flow.id, node: next.flow.start, input: noPayload }
  ]);

  if ("problem" in plan) throw new Error(plan.problem);
  if (plan.rest) ctx.deps.model.store.markRest();

  arrive(ctx, plan);

  return "continue";
}

/**
 * Enters the node of a bookmark, a rest node or a transit node: the state is replaced, the rest
 * point is marked and the position becomes the bookmark's path. The mark is made for a transit
 * node too. A restore leaves the whole document waiting for the provider, and a rollback of the
 * node would drop it unsent; and the frames of the transit node are what a failure of it must
 * retry, since the restored state belongs to them. `flow:rest` and the rest seam fire once for
 * every node entered here; only a rest node is announced as a checkpoint. A restore wins over
 * what belonged to the old position: a recovery the loop still owed the safe node does not run on
 * the restored state, the loop is no longer inside the safe node, so a failure of the restored
 * node is retried and not fatal, and an answer the gate still held is dropped.
 *
 * @param ctx - Domain context of the flow plugin.
 * @param modules - Injected sibling APIs; the features API resolves a path through a slot.
 * @param bookmark - The bookmark to enter.
 * @param safe - How the loop stands after it gave up. Both of its flags are cleared.
 * @throws {Error} When the graph has no node at the bookmark's path.
 */
function enterBookmark(ctx: FlowCtx, modules: Modules, bookmark: Bookmark, safe: Safe): void {
  const state = ctx.state.runner;
  const location = findNode(requireMainFlow(ctx), bookmark.path, modules.features.contributions);

  // Cleared before the guard: this turn takes the bookmark, also one the guard refuses.
  loopSeam(state).restoring = undefined;

  if (location === undefined) {
    throw new Error(
      `[game] The bookmark names no node "${bookmark.path}".\n  Bookmark a node of the running graph.`
    );
  }

  // The old position is left: the safe node, its pending recovery, a press made there and its
  // guide go with it. The node of the bookmark derives its guide again when it is entered.
  safe.inside = false;
  safe.recover = false;
  delete safe.failed;
  modules.gate.dropHeld();
  state.guide = undefined;

  // Replace the state, and mark the rest point: the provider gets the whole restored document.
  // Trees the store cannot read (a newer schema, a missing migration step) refuse the restore
  // that waits instead, and the loop runs the node it stood on again, on the state it had.
  try {
    ctx.deps.model.store.restore({
      player: bookmark.player,
      session: bookmark.session,
      rng: bookmark.rng,
      ...(bookmark.version === undefined ? {} : { version: bookmark.version })
    });
  } catch (error) {
    const refuse = loopSeam(state).refuse;

    if (refuse === undefined) throw error;

    refuse(error);

    return;
  }

  loopSeam(state).refuse = undefined;
  ctx.deps.model.store.markRest();

  // Move the position to the node. Its frames are also what a failure retries from.
  state.stack = framesOf(location.trail, bookmark.input);
  state.slotAfter = undefined;
  state.slotLeave = undefined;
  state.restFrame = [...state.stack];
  state.failures = 0;
  state.restless = 0;

  // Announce the node once. Only a rest node is announced as a checkpoint.
  ctx.emit("flow:rest", {
    path: bookmark.path,
    checkpoint: isRestCheckpoint(location.entry)
  });
  notifyRest(state, bookmark.path);
}

/**
 * Runs one turn: enter a bookmark, descend into a sub-flow, step a slot, or run the node.
 *
 * @param ctx - Domain context of the flow plugin.
 * @param modules - Injected sibling APIs.
 * @param safe - Whether the loop is already recovering.
 * @returns `"stop"` when the runner was stopped, `"continue"` otherwise.
 * @throws {Error} When the position names no node of the graph.
 */
async function advance(ctx: FlowCtx, modules: Modules, safe: Safe): Promise<StepOutcome> {
  const state = ctx.state.runner;

  if (stopped(state)) return "stop";

  const restoring = state.seam?.restoring;

  if (restoring !== undefined) {
    enterBookmark(ctx, modules, restoring, safe);

    return "continue";
  }

  const location = locateFrames(ctx, state.stack);

  if (location === undefined) {
    throw new Error(
      `[game] The graph has no node at "${framePath(state.stack)}".\n  Check the edge targets of the flow or the bookmark that was restored.`
    );
  }

  if (location.entry.kind === "flow") {
    return enterSubFlow(ctx, modules, location, location.entry, safe);
  }

  if (location.entry.kind === "slot") {
    return enterSlot(ctx, modules, location, location.entry, safe);
  }

  return runNode(ctx, modules, location, location.entry, safe);
}

// ─── the loop ─────────────────────────────────────────────────

/**
 * Runs the graph until aborted: enter node, `onEnter` stages, begin a transaction, await the
 * body, commit on the edge, release hints, journal, emit `flow:edge`, follow the edge. An error
 * discards, rolls back, is logged and retries, then enters `safeNode`, whose `recover` runs first
 * as one committed edge; a failure inside `safeNode` rejects. More edges without a rest node than
 * the graph's cap is such an error too.
 * Abort reasons: `"stop"` ends the loop, `"inbox"` turns the event into the outcome, `"restore"`
 * enters the bookmark's frame.
 *
 * @param ctx - Domain context of the flow plugin.
 * @param modules - Injected sibling APIs: features, fx, gate, inbox.
 * @returns A promise that resolves when `onStop` aborted the loop.
 * @throws {Error} On a fatal error: validation, an unreadable save, a failure inside `safeNode`.
 */
export async function runLoop(ctx: FlowCtx, modules: Modules): Promise<void> {
  const main = requireMainFlow(ctx);
  const state = ctx.state.runner;

  state.flows = collectGraph(ctx, modules.features);
  checkGraph(ctx, modules.features);
  state.restlessCap = restlessCapOf(main, modules.features.contributions);
  modules.features.seal();

  await ctx.deps.model.store.load();

  state.stack = [{ flow: main.id, node: main.start, input: noPayload }];
  state.restFrame = [...state.stack];
  state.slotAfter = undefined;
  state.slotLeave = undefined;
  state.failures = 0;
  state.restless = 0;
  state.guide = undefined;

  const safe: Safe = { inside: false, recover: false };
  const loop = { running: true };

  while (loop.running) {
    loop.running = (await advance(ctx, modules, safe)) === "continue";
  }
}

// ─── entering a position from outside the loop ────────────────

/**
 * Restores a bookmark through the running loop: the active node is aborted with reason
 * `"restore"`, its transaction is discarded, the state is replaced and the node is entered. An
 * edge that was already committed still arrives first, and the rest point it reaches is not the
 * bookmark's: the promise waits for the turn in which the loop takes the bookmark. A loop that
 * ends before that turn ends the wait too, after a stop or a fatal error. Nothing is entered
 * then, and the bookmark is dropped: the seam outlives the loop, and the next `run()` would enter
 * a bookmark nobody waits for.
 *
 * @param ctx - Domain context of the flow plugin.
 * @param _modules - Injected sibling APIs.
 * @param bookmark - The bookmark to enter.
 * @returns A promise of `true` once the loop entered the bookmark's node, before that node ran:
 *   the rest seam fired. Of `false` when the loop ended first, with nothing entered.
 * @throws {Error} When the loop is not running.
 */
export function restorePosition(
  ctx: FlowCtx,
  _modules: Modules,
  bookmark: Bookmark
): Promise<boolean> {
  const state = ctx.state.runner;
  const running = state.running;

  if (running === undefined) {
    throw new Error(
      "[game] flow.restore() needs a running graph.\n  Call flow.run() from the createApp onStart callback first."
    );
  }

  const seam = loopSeam(state);
  const entered = new Promise<boolean>((resolve, reject) => {
    /**
     * Takes the listener off the rest seam.
     *
     * @returns True when it was still there, false when it had already left.
     */
    const dropListener = (): boolean => {
      const index = seam.rest.indexOf(listener);

      if (index === -1) return false;

      seam.rest.splice(index, 1);

      return true;
    };
    /**
     * Resolves once, when the loop rests at the restored node.
     */
    const listener = (): void => {
      // A rest point reached before the loop took the bookmark is not the one.
      if (seam.restoring !== undefined) return;

      dropListener();
      resolve(true);
    };
    /**
     * Ends the wait when the loop ended, resolved or rejected, before it took the bookmark.
     */
    const finish = (): void => {
      // The listener left at the rest seam: the bookmark was entered and the wait is over.
      if (!dropListener()) return;

      // Only this bookmark is dropped. A later restore may have put its own in the seam.
      if (seam.restoring === bookmark) {
        seam.restoring = undefined;
        seam.refuse = undefined;
      }

      resolve(false);
    };

    seam.rest.push(listener);
    seam.refuse = (error: unknown): void => {
      dropListener();
      seam.refuse = undefined;
      reject(error);
    };
    running.then(finish, finish);
  });

  seam.restoring = bookmark;
  state.abort?.abort("restore");
  ctx.state.gate.wake?.();

  return entered;
}

export { loopSeam } from "./seam";
export { stopRunner } from "./stop";
