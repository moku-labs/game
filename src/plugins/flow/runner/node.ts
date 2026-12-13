/**
 * @file flow/runner — the node context and running one node.
 */

import type { Json } from "../../model/types";
import { asError } from "../../time/error";
import type { Descriptor, Hint, NodeFx } from "../fx/types";
import type { Allow } from "../gate/types";
import { childOf } from "../signal";
import type { FlowCtx } from "../types";
import { createOut } from "./define";
import type {
  Aborted,
  AbortReason,
  Delivery,
  Location,
  NodeOutcome,
  OpenEffect,
  Step
} from "./loop-types";
import { noop, stages } from "./loop-types";
import { answerResult, eventResult } from "./position";
import { endBody, startBody } from "./timing";
import type {
  AnyNode,
  AnyNodeContext,
  EdgeTimingState,
  Modules,
  NodeInfo,
  RunnerState
} from "./types";

/**
 * Tells whether a JSON value is an object with keys: not `null`, not an array.
 *
 * @param value - Any JSON value.
 * @returns `true` for a plain object.
 * @example
 * ```ts
 * isPlainRecord({ allow: {} }); // true
 * isPlainRecord(["c2"]); // false: an array is not a record
 * ```
 */
function isPlainRecord(value: Json | undefined): value is Record<string, Json> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Reads one answer a `guide` descriptor names: the one it lets through (`allow`), or the one a
 * press outside its window gives (`blocked`).
 *
 * @param payload - Payload of the descriptor, as JSON.
 * @param key - Which answer: `"allow"` or `"blocked"`.
 * @returns The answer, or `undefined` when the payload names none.
 * @example
 * ```ts
 * guideAnswer({ allow: { intent: "merge" } }, "allow"); // { intent: "merge" }
 * guideAnswer({ allow: { intent: "merge" } }, "blocked"); // undefined
 * ```
 */
export function guideAnswer(
  payload: Json | undefined,
  key: "allow" | "blocked"
): Allow | undefined {
  if (!isPlainRecord(payload)) return undefined;

  const answer = payload[key];

  if (!isPlainRecord(answer)) return undefined;

  const intent = answer.intent;

  if (typeof intent !== "string") return undefined;

  return answer.payload === undefined ? { intent } : { intent, payload: answer.payload };
}

/**
 * Refuses an effect a body starts after its node was aborted. The rejection counts as handled
 * from the start: a body that does not await the effect leaves no unhandled rejection behind,
 * and a body that awaits it still gets the reason.
 *
 * @param signal - The aborted signal of the node.
 * @returns A promise rejected with the abort reason.
 * @example
 * ```ts
 * refuseEffect(AbortSignal.abort("restore")); // a promise rejected with "restore"
 * ```
 */
function refuseEffect(signal: AbortSignal): Promise<never> {
  const refused = Promise.reject(abortReason(signal));

  refused.catch(noop);

  return refused;
}

/**
 * Refuses a descriptor that `fx.start` may not start: one with `answers`, and a `guide`. Both end
 * with an answer, and an answer has to be awaited. Every other descriptor passes. The one place
 * this rule and its message are written: the `fx` of a node context calls it, and so does
 * `fakeFx` of the testing entry, so a unit test gets the error the game would get.
 *
 * @param descriptor - The descriptor a body hands to `fx.start`.
 * @param path - Runtime path of the node, named in the message.
 * @throws {Error} When the descriptor has `answers` or is a `guide`.
 * @example
 * ```ts
 * refuseStart({ kind: "sfx" }, "board/place"); // undefined: a sound may be started
 * refuseStart({ kind: "popup", answers: ["ok"] }, "board/place"); // throws '[game] fx.start() got the effect "popup" in the node "board/place", …'
 * ```
 */
export function refuseStart(descriptor: Descriptor, path: string): void {
  if (descriptor.answers === undefined && descriptor.kind !== "guide") return;

  throw new Error(
    `[game] fx.start() got the effect "${descriptor.kind}" in the node "${path}", and its answer has to be awaited.\n  Write await fx(...) for a descriptor with answers and for a guide.`
  );
}

/**
 * Takes one effect off the open list of its run.
 *
 * @param open - The open effects of the run.
 * @param entry - The effect that settled or was closed.
 */
function forget(open: OpenEffect[], entry: OpenEffect): void {
  const index = open.indexOf(entry);

  if (index !== -1) open.splice(index, 1);
}

/**
 * Ends one open effect of a node run and takes it off the list: its handler's signal is aborted (a
 * popup unmounts), the gate closes for a descriptor with `answers`, and the promise the body got
 * resolves `undefined`. Only an effect found on the list is handed here, so nothing is closed twice.
 *
 * @param modules - Injected sibling APIs.
 * @param open - The open effects of the run.
 * @param entry - The effect to end, on the list.
 */
function closeOne(modules: Modules, open: OpenEffect[], entry: OpenEffect): void {
  forget(open, entry);
  entry.controller.abort();
  if (entry.descriptor.answers !== undefined) modules.gate.close();
  entry.end();
}

/**
 * Closes the popups a body or a `recover` left open, in the order they were started, when it
 * settled with a result or a failure. Other awaited effects run on. Nothing is closed after the
 * abort of the node: the abort already reached every effect, the runner shut the gate, and a body
 * that settles late must not close the gate of the node the loop entered after it.
 *
 * @param modules - Injected sibling APIs.
 * @param signal - The abort signal of the run.
 * @param open - The open effects of the run.
 */
export function closePopups(modules: Modules, signal: AbortSignal, open: OpenEffect[]): void {
  if (signal.aborted) return;

  // A copy: `closeOne` takes each popup off the list it walks.
  const popups = open.filter(entry => entry.descriptor.answers !== undefined);

  for (const entry of popups) closeOne(modules, open, entry);
}

/**
 * Runs one awaited effect with a signal of its own, a child of the run's, and keeps it on the open
 * list until it settles, so `fx.cancel` and the body's return can end it early.
 *
 * @param modules - Injected sibling APIs.
 * @param step - The run in progress: its abort signal.
 * @param open - The open effects of the run.
 * @param descriptor - The descriptor the body awaits.
 * @returns The promise the body gets: the effect's value, or `undefined` once it was ended early.
 */
function track(
  modules: Modules,
  step: Pick<Step, "signal">,
  open: OpenEffect[],
  descriptor: Descriptor
): Promise<unknown> {
  const controller = childOf(step.signal);
  const value = modules.fx.run(descriptor, controller.signal);
  const entry: OpenEffect = { effect: value, descriptor, controller, end: noop };

  entry.effect = new Promise<unknown>((resolve, reject) => {
    entry.end = () => {
      // eslint-disable-next-line unicorn/no-useless-undefined -- `Promise<unknown>` wants the value said.
      resolve(undefined);
    };
    value.then(
      result => {
        forget(open, entry);
        resolve(result);
      },
      (error: unknown) => {
        forget(open, entry);
        reject(error);
      }
    );
  });
  open.push(entry);

  return entry.effect;
}

/**
 * Builds the `fx` of a node context: awaited effects by call, effects the body does not wait for
 * by `start`, cosmetic hints by `emit`, an awaited effect ended early by `cancel`. Each awaited
 * effect but a `guide` gets a child of the run's signal and stays on `open` until it settles; the
 * caller closes the popups left there with `closePopups` when the body settles. A `guide` narrows
 * the gate while it runs; the runner lifts the narrow when the node is left. A body that was
 * aborted keeps running, since the loop only stops waiting for it, so its `fx` starts and ends
 * nothing any more: the gate and the narrow belong to the node the loop entered after it. The
 * `recover` of a rest node gets the same `fx`, bound to the signal of its recovery.
 *
 * @param modules - Injected sibling APIs.
 * @param step - The run in progress: its abort signal, how it tells a walk that a gate opened, and
 *   the path and the log a failed `start` is reported with.
 * @param open - The open effects of the run, filled and emptied by this `fx`.
 * @returns The effects gateway of one node run.
 */
export function nodeFx(
  modules: Modules,
  step: Pick<Step, "signal" | "gateOpened" | "path" | "log">,
  open: OpenEffect[] = []
): NodeFx {
  /**
   * Awaits one effect. After the abort of the node it rejects with the abort reason instead.
   *
   * @param descriptor - The descriptor the node awaits.
   * @returns The answer, the handler's value, or `undefined`.
   */
  const run = (descriptor: Descriptor): Promise<unknown> => {
    if (step.signal.aborted) return refuseEffect(step.signal);

    if (descriptor.kind === "guide") {
      const allow = guideAnswer(descriptor.payload, "allow");

      if (allow !== undefined)
        modules.gate.narrow(allow, guideAnswer(descriptor.payload, "blocked"));
    }

    // A guide ends where the runner lifts its narrow, never by `cancel`: it is not tracked.
    const value =
      descriptor.kind === "guide"
        ? modules.fx.run(descriptor, step.signal)
        : track(modules, step, open, descriptor);

    if (descriptor.answers !== undefined) step.gateOpened();

    return value;
  };

  /**
   * Ends one open effect of this run early. After the abort of the node nothing is ended.
   *
   * @param effect - A promise `run` returned.
   * @returns True when the effect was open and is ended now.
   */
  const cancel = (effect: Promise<unknown>): boolean => {
    if (step.signal.aborted) return false;

    const entry = open.find(item => item.effect === effect);

    if (entry === undefined) return false;

    closeOne(modules, open, entry);

    return true;
  };

  /**
   * Starts one effect and does not wait for it. It takes the path of an awaited effect, so the
   * mode and the node's signal apply; only its end is nobody's wait. A failure is the handler's:
   * it goes to the log and never to the node. A `cosmetic` descriptor does not get that far: the
   * gateway swallows its failure and writes the warn entry `flow:fx-cosmetic-failed` itself, so
   * no `flow:fx-start-failed` follows. After the abort of the node nothing is started and nothing
   * is thrown, not even for a descriptor refused otherwise. An effect that ends with a rejection
   * after the abort did not fail: its handler was told to stop, so nothing is logged.
   *
   * @param descriptor - The descriptor the node starts.
   * @throws {Error} When the descriptor has `answers` or is a `guide`.
   */
  const start = (descriptor: Descriptor): void => {
    if (step.signal.aborted) return;

    refuseStart(descriptor, step.path);

    modules.fx.run(descriptor, step.signal).catch((error: unknown) => {
      // The node was aborted while the effect ran: its handler was told to stop, nothing failed.
      if (step.signal.aborted) return;

      step.log.error(
        "flow:fx-start-failed",
        { path: step.path, kind: descriptor.kind },
        asError(error)
      );
    });
  };

  // The gateway is not generic: the result type is the descriptor's promise, kept by
  // `defineEffect` and the built-in helpers.
  return Object.assign(run, {
    /**
     * Buffers one cosmetic hint until the transaction of this node commits.
     *
     * @param item - The hint.
     */
    emit: (item: Hint): void => {
      modules.fx.buffer(item);
    },
    start,
    cancel
  }) as NodeFx;
}

/**
 * Builds the one object a node body receives.
 *
 * @param modules - Injected sibling APIs.
 * @param step - The node run in progress.
 * @param open - The open effects of the run, for its `fx`.
 * @returns The node context.
 */
function nodeContext(modules: Modules, step: Step, open: OpenEffect[]): AnyNodeContext {
  return {
    input: step.input,
    player: step.transaction.player,
    session: step.transaction.session,
    rng: step.transaction.rng,
    fx: nodeFx(modules, step, open),
    out: createOut(step.node.outcomes),
    signal: step.signal,
    now: step.now
  };
}

/**
 * Describes the node being entered for the `onEnter` callbacks.
 *
 * @param path - Runtime path of the node.
 * @param location - Where the node sits in the graph.
 * @param node - The node itself.
 * @returns What an `onEnter` callback learns.
 * @example
 * ```ts
 * nodeInfo("board/merge", { flow: boardFlow, name: "merge", entry: merge }, merge);
 * // { path: "board/merge", flow: "board", node: "merge", rest: false, over: false, … }
 * ```
 */
export function nodeInfo(path: string, location: Location, node: AnyNode): NodeInfo {
  return {
    path,
    flow: location.flow.id,
    node: location.name,
    rest: node.rest,
    over: node.over,
    checkpoint: node.checkpoint,
    barrier: node.barrier,
    // `exactOptionalPropertyTypes`: a node without a scene has no key, not an undefined one.
    ...(node.scene === undefined ? {} : { scene: node.scene })
  };
}

/**
 * Runs the `onEnter` callbacks stage by stage (`begin`, `load`, `scene`), registration order inside
 * a stage, each awaited. A node aborted meanwhile starts no further stage: a restore during
 * `begin` loads nothing for the node it left.
 *
 * @param ctx - Domain context of the flow plugin.
 * @param info - The node being entered.
 * @param signal - The node's abort signal.
 */
export async function runEnterCallbacks(
  ctx: FlowCtx,
  info: NodeInfo,
  signal: AbortSignal
): Promise<void> {
  const mode = ctx.state.fx.mode;

  for (const stage of stages) {
    // The node was left between two stages: the callbacks of the rest would work for nobody.
    if (signal.aborted) return;

    const callbacks = [...ctx.state.runner.enterCallbacks[stage]];

    for (const callback of callbacks) {
      await callback(info, { mode, signal });
    }
  }
}

// ─── running one node ─────────────────────────────────────────

/**
 * Reads the reason the active node was aborted with. Anything unexpected counts as `"stop"`.
 *
 * @param signal - The aborted signal.
 * @returns The reason the runner set.
 * @example
 * ```ts
 * abortReason(AbortSignal.abort("inbox")); // "inbox"
 * abortReason(AbortSignal.abort("failed")); // "failed": a stage of the node threw
 * abortReason(AbortSignal.abort()); // "stop": anything unexpected
 * ```
 */
export function abortReason(signal: AbortSignal): AbortReason {
  const reason: unknown = signal.reason;

  if (reason === "inbox" || reason === "restore" || reason === "failed") return reason;

  return "stop";
}

/**
 * Tells whether a stage rejected because its node was aborted: with an `AbortError` (the wait of a
 * download that a stop or a restore cancelled) or with the signal's own reason. A real error that
 * arrives after the abort is still a failure of the node.
 *
 * @param signal - The node's abort signal.
 * @param error - What the stage rejected with.
 * @returns True when the rejection is the abort itself.
 * @example
 * ```ts
 * const aborted = AbortSignal.abort("restore");
 * const cancelled = Object.assign(new Error("[game] assets: the load was aborted."), { name: "AbortError" });
 * isAbortRejection(aborted, cancelled); // true
 * isAbortRejection(aborted, new Error("offline")); // false: a real failure
 * ```
 */
export function isAbortRejection(signal: AbortSignal, error: unknown): boolean {
  if (!signal.aborted) return false;
  if (error === signal.reason) return true;

  return error instanceof Error && error.name === "AbortError";
}

/**
 * Tells whether the runner was stopped. The abort of `onStop` survives between two nodes, so a
 * loop that is not inside a node ends at the next turn.
 *
 * @param state - Runner state.
 * @returns True once `stopRunner` aborted.
 */
export function stopped(state: RunnerState): boolean {
  const signal = state.abort?.signal;

  if (signal === undefined || !signal.aborted) return false;

  return abortReason(signal) === "stop";
}

/**
 * Resolves as soon as the node is aborted, so a body that ignores its signal never holds the loop.
 * A recovery races its `recover` against the same promise.
 *
 * @param signal - The node's abort signal.
 * @returns The abort outcome.
 * @example
 * ```ts
 * await abortOutcome(AbortSignal.abort("restore")); // { kind: "aborted", reason: "restore" }
 * ```
 */
export function abortOutcome(signal: AbortSignal): Promise<Aborted> {
  if (signal.aborted) return Promise.resolve({ kind: "aborted", reason: abortReason(signal) });

  return new Promise<Aborted>(resolve => {
    signal.addEventListener(
      "abort",
      () => {
        resolve({ kind: "aborted", reason: abortReason(signal) });
      },
      { once: true }
    );
  });
}

/**
 * Calls the body of a node and turns what it does into an outcome. Nothing is thrown out of here.
 * A body that settles closes the popups it left open before the loop moves on. An agent build
 * times the body's first synchronous slice, from the call to its first `await`.
 *
 * @param modules - Injected sibling APIs.
 * @param step - The node run in progress.
 * @param timing - The edge timer, `undefined` without the agent clock.
 * @returns The result, the abort or the failure.
 */
async function callBody(
  modules: Modules,
  step: Step,
  timing: EdgeTimingState | undefined
): Promise<NodeOutcome> {
  const open: OpenEffect[] = [];

  try {
    // Inside the try: a body that throws before its first `await` still fails the node.
    if (typeof __MOKU_GAME_AGENT__ !== "undefined" && __MOKU_GAME_AGENT__) startBody(timing);

    const pending = step.node.run?.(nodeContext(modules, step, open));

    if (typeof __MOKU_GAME_AGENT__ !== "undefined" && __MOKU_GAME_AGENT__) endBody(timing);

    const result = await pending;

    if (step.signal.aborted) return { kind: "aborted", reason: abortReason(step.signal) };

    if (result === undefined) {
      return {
        kind: "failed",
        error: new Error(
          `[game] The node "${step.path}" returned nothing.\n  End the body with out.<outcome>().`
        )
      };
    }

    return { kind: "result", result };
  } catch (error) {
    if (step.signal.aborted) return { kind: "aborted", reason: abortReason(step.signal) };

    return { kind: "failed", error };
  } finally {
    closePopups(modules, step.signal, open);
  }
}

/**
 * Runs a node body against its abort signal.
 *
 * @param modules - Injected sibling APIs.
 * @param step - The node run in progress.
 * @param timing - The edge timer, `undefined` without the agent clock.
 * @returns The outcome of the body or of the abort, whichever comes first.
 */
function runBody(
  modules: Modules,
  step: Step,
  timing: EdgeTimingState | undefined
): Promise<NodeOutcome> {
  return Promise.race([callBody(modules, step, timing), abortOutcome(step.signal)]);
}

/**
 * Runs the body of a rest node while the inbox watches for a deliverable world event. Such an
 * event aborts the node with reason `"inbox"`: not an error and not a retry.
 *
 * @param modules - Injected sibling APIs.
 * @param step - The node run in progress.
 * @param delivered - Holder of the event the inbox delivered.
 * @param timing - The edge timer, `undefined` without the agent clock.
 * @returns The outcome of the body, or the delivered event.
 */
async function runRestBody(
  modules: Modules,
  step: Step,
  delivered: Delivery,
  timing: EdgeTimingState | undefined
): Promise<NodeOutcome> {
  /**
   * Looks for a deliverable event and aborts the node when one is there.
   */
  const check = (): void => {
    if (delivered.event !== undefined) return;

    const event = modules.inbox.take(step.node.inbox);

    if (event === undefined) return;

    delivered.event = event;
    step.abort.abort("inbox");
  };
  const off = modules.inbox.onPost(check);

  check();

  try {
    const outcome = await runBody(modules, step, timing);
    const event = delivered.event;

    if (outcome.kind === "aborted" && outcome.reason === "inbox" && event !== undefined) {
      return { kind: "event", event };
    }

    return outcome;
  } finally {
    off();
  }
}

/**
 * Waits at a rest node without a body: the gate answer whose intent names an outcome wins, and so
 * does a world event the node lists in its `inbox`. A node whose signal is already aborted — a stop
 * or a restore that arrived while the `onEnter` callbacks ran — never opens the gate.
 *
 * @param modules - Injected sibling APIs.
 * @param step - The node run in progress.
 * @returns The outcome the player or the world produced.
 */
function waitForAnswer(modules: Modules, step: Step): Promise<NodeOutcome> {
  if (step.signal.aborted) {
    return Promise.resolve({ kind: "aborted", reason: abortReason(step.signal) });
  }

  const queued = modules.inbox.take(step.node.inbox);

  if (queued !== undefined) return Promise.resolve({ kind: "result", result: eventResult(queued) });

  return new Promise<NodeOutcome>(resolve => {
    const race: { done: boolean; off: () => void } = { done: false, off: noop };
    /**
     * Ends the wait once, whoever answered first.
     *
     * @param outcome - What ended the wait.
     */
    const finish = (outcome: NodeOutcome): void => {
      if (race.done) return;

      race.done = true;
      race.off();
      modules.gate.close();
      resolve(outcome);
    };

    race.off = modules.inbox.onPost(() => {
      const event = modules.inbox.take(step.node.inbox);

      if (event !== undefined) finish({ kind: "result", result: eventResult(event) });
    });

    step.signal.addEventListener(
      "abort",
      () => {
        finish({ kind: "aborted", reason: abortReason(step.signal) });
      },
      { once: true }
    );

    const answered = modules.gate.open({ allowed: Object.keys(step.node.outcomes) });

    step.gateOpened();
    answered.then(
      answer => {
        finish({ kind: "result", result: answerResult(answer) });
      },
      (error: unknown) => {
        finish({ kind: "failed", error });
      }
    );
  });
}

/**
 * Produces the outcome of one node: a pure wait, a rest node with a body, or a transit node.
 *
 * @param modules - Injected sibling APIs.
 * @param step - The node run in progress.
 * @param delivered - Holder of the event the inbox delivered.
 * @param timing - The edge timer of an agent build, `undefined` without the agent clock: a body is timed.
 * @returns The outcome of that node; read it through `failedOrAsIs`.
 */
export function nodeOutcome(
  modules: Modules,
  step: Step,
  delivered: Delivery,
  timing: EdgeTimingState | undefined
): Promise<NodeOutcome> {
  if (step.node.run === undefined) return waitForAnswer(modules, step);
  if (step.node.rest) return runRestBody(modules, step, delivered, timing);

  return runBody(modules, step, timing);
}

/**
 * Reads the outcome of a node that may have been failed from outside its body. `step.fail` (a
 * `guide` that threw after a commit) aborts the node with `"failed"`: its outcome is that failure,
 * not an abort.
 *
 * @param step - The node run, with the failure `fail` recorded.
 * @param outcome - What the wait of the node settled with.
 * @returns The recorded failure for an abort that `fail` caused, the outcome otherwise.
 * @example
 * ```ts
 * failedOrAsIs({ failure: { error: "no step" } }, { kind: "aborted", reason: "failed" });
 * // { kind: "failed", error: "no step" }
 * ```
 */
export function failedOrAsIs(step: Pick<Step, "failure">, outcome: NodeOutcome): NodeOutcome {
  const failure = step.failure;

  if (outcome.kind !== "aborted" || failure === undefined) return outcome;

  return { kind: "failed", error: failure.error };
}

/**
 * Waits while a pointer is down, so an `over` node never appears mid-drag. Without a running frame
 * loop nothing would ever wake the wait, so the node is entered at once. A stop ends the wait as
 * well: the runner must not hold the loop open for a pointer that is never lifted.
 *
 * @param ctx - Domain context of the flow plugin.
 * @returns A promise that resolves when the pointer is up or the runner was stopped.
 */
export function waitForPointer(ctx: FlowCtx): Promise<void> {
  if (!ctx.state.gate.pointerActive) return Promise.resolve();
  if (!ctx.deps.time.isRunning()) return Promise.resolve();

  return new Promise<void>(resolve => {
    const watch: { off: () => void } = { off: noop };
    /**
     * Ends the wait: drops the frame callback and resolves.
     */
    const wake = (): void => {
      watch.off();
      ctx.state.gate.wake = undefined;
      resolve();
    };

    // A stop calls `wake` itself: a paused clock runs no frame that could end the wait.
    ctx.state.gate.wake = wake;
    watch.off = ctx.deps.time.onFrame("signals", () => {
      if (!ctx.state.gate.pointerActive) wake();
    });
  });
}
