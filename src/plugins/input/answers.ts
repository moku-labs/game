/**
 * @file input plugin — the Answer of a gesture. The four builders are pure, so the finger and
 * `app.input.*` produce the very same answer; `submit` is the one door to `flow.gate`.
 */

import type { Answer } from "../flow/types";
import type { Json } from "../model/types";
import { asError } from "../time/error";
import type { Entity } from "../world/types";
import type { CarryValue, IntentValue, TapValue } from "./components";
import { lostAnswer } from "./lost";
import type { Direction, InputCtx, Point, State, TapListener } from "./types";

/**
 * Reads a component payload as a record. A payload that is not a plain JSON object is dropped:
 * the answer of a gesture is always an object, so a game can merge keys into it.
 *
 * @param payload - What the component carries.
 * @returns The payload as a record, or an empty one.
 * @example
 * ```ts
 * asRecord({ from: "c2" }); // { from: "c2" }
 * asRecord(7); // {}
 * ```
 */
function asRecord(payload: Json): Record<string, Json> {
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) return {};

  return payload;
}

/**
 * Builds the answer of a tap or of a long press: the component's own intent and payload. A
 * `Tappable` with `point: true` given a point adds it to the payload under `point`, which wins a
 * payload key of that name; a payload that is not an object becomes `{}` first. Without the flag
 * or without a point the answer carries the payload as it is: no copy, no `point` key.
 *
 * @param gesture - The `Tappable` or `Pressable` value of the view.
 * @param point - The press point in the view's own units; only a flagged view reads it.
 * @returns The answer to hand to the gate.
 * @example
 * ```ts
 * tapAnswer({ intent: "found", payload: { id: "lamp" } });
 * // { intent: "found", payload: { id: "lamp" } }
 * tapAnswer({ intent: "kitTap", payload: { kit: "k1" }, point: true }, { x: 10, y: 60 });
 * // { intent: "kitTap", payload: { kit: "k1", point: { x: 10, y: 60 } } }
 * ```
 */
export function tapAnswer(gesture: Readonly<TapValue>, point?: Readonly<Point>): Answer {
  if (gesture.point !== true || point === undefined) {
    return { intent: gesture.intent, payload: gesture.payload };
  }

  return {
    intent: gesture.intent,
    payload: { ...asRecord(gesture.payload), point: { x: point.x, y: point.y } }
  };
}

/**
 * Builds the answer of a drop: the drop TARGET names the intent, and its payload wins a key the
 * carried view also brought.
 *
 * @param draggable - The `Draggable` value of the carried view.
 * @param target - The `DropTarget` value of the view under the finger.
 * @returns The answer to hand to the gate.
 * @example
 * ```ts
 * dropAnswer({ payload: { from: "c2" } }, { intent: "merge", payload: { to: "c3" } });
 * // { intent: "merge", payload: { from: "c2", to: "c3" } }
 * ```
 */
export function dropAnswer(draggable: Pick<CarryValue, "payload">, target: IntentValue): Answer {
  return {
    intent: target.intent,
    payload: { ...asRecord(draggable.payload), ...asRecord(target.payload) }
  };
}

/**
 * Builds the answer of a swipe: the component's intent, with the direction added to the payload.
 *
 * @param gesture - The `Swipeable` value of the view.
 * @param direction - The dominant axis of the move.
 * @returns The answer to hand to the gate.
 * @example
 * ```ts
 * swipeAnswer({ intent: "swap", payload: { cell: "c2" } }, "right");
 * // { intent: "swap", payload: { cell: "c2", direction: "right" } }
 * ```
 */
export function swipeAnswer(gesture: IntentValue, direction: Direction): Answer {
  return { intent: gesture.intent, payload: { ...asRecord(gesture.payload), direction } };
}

/**
 * Builds the answer of a trace: the intent of the first cell, and the payloads of every cell in
 * path order under `path`. The finger and `app.input.trace` both build it here.
 *
 * @param cells - The `Traceable` value of every cell of the path, in path order.
 * @returns The answer to hand to the gate.
 * @example
 * ```ts
 * traceAnswer([{ intent: "word", payload: { cell: "b3" } }, { intent: "word", payload: { cell: "c3" } }]);
 * // { intent: "word", payload: { path: [{ cell: "b3" }, { cell: "c3" }] } }
 * ```
 */
export function traceAnswer(cells: readonly IntentValue[]): Answer {
  return { intent: cells[0]?.intent ?? "", payload: { path: cells.map(cell => cell.payload) } };
}

/**
 * Adds one `onTap` listener to the end of the list, so the listeners run in the order they were
 * registered.
 *
 * @param state - State of the input plugin.
 * @param fn - What to run with the tapped entity.
 * @returns The remover; it drops that one listener and leaves the rest.
 */
export function addTapListener(state: State, fn: TapListener): () => void {
  state.tapListeners.push(fn);

  return (): void => {
    const at = state.tapListeners.indexOf(fn);

    if (at !== -1) state.tapListeners.splice(at, 1);
  };
}

/**
 * Runs every `onTap` listener with the tapped view, before any answer. A listener that throws is
 * reported with its entity and the listeners after it still run: one broken button never takes
 * the tap away from the rest of the screen. The list is copied first, so a listener may remove
 * itself while it runs.
 *
 * @param ctx - Domain context of the input plugin.
 * @param entity - The view the finger let go on.
 */
export function notifyTap(ctx: InputCtx, entity: Entity): void {
  const listeners = [...ctx.state.tapListeners];

  for (const listener of listeners) {
    try {
      listener(entity);
    } catch (error) {
      ctx.log.error("input: an onTap listener threw", { entity }, asError(error));
    }
  }
}

/**
 * Hands one answer to `flow.gate`. An empty intent is a dev mistake — the view declared a gesture
 * and forgot to name it — so it is reported with the projection it came from and still offered,
 * which keeps the return value honest.
 *
 * A press the narrow of a guide drops — another intent, or the allowed intent with another
 * payload (a drop on the wrong cell) — answers the guide's `blocked` instead, once, when the gate
 * is open and the guide names one. A closed gate holds the press as it is and converts nothing.
 * The gate's state is read only for a refused answer, never for an accepted one. A dev or agent
 * build logs the refusal with the view and what the gate said (F122).
 *
 * @param ctx - Domain context of the input plugin.
 * @param entity - The view the answer came from, for the warning.
 * @param answer - The answer one of the builders produced.
 * @returns What `flow.gate.answer` returned: for the answer, or for `blocked` in its place.
 */
export function submit(ctx: InputCtx, entity: Entity, answer: Answer): boolean {
  if (answer.intent === "") {
    ctx.log.warn("input: empty intent", { view: ctx.deps.world.projection.keyOf(entity) });
  }

  const gate = ctx.deps.flow.gate;

  if (gate.answer(answer)) return true;

  // The gate keeps `blocked` only while a guide narrows it.
  const read = gate.state();
  // A guide's blocked answer takes the press's place, once, when the gate is open.
  const taken = read.open && read.blocked !== undefined && gate.answer(read.blocked);

  lostAnswer(ctx, entity, answer, read, taken);

  return taken;
}

/**
 * Answers a press the lock of a guide kept from every view: the gate's `blocked`, the answer the
 * running guide names for a press outside its window, with its payload. A guide that names none
 * drops the press: the gate is not called. A press inside the window that the narrow drops answers
 * `blocked` through `submit`.
 *
 * @param ctx - Domain context of the input plugin.
 * @returns What `flow.gate.answer` returned; `false` when the guide names no `blocked`.
 */
export function submitBlocked(ctx: InputCtx): boolean {
  const blocked = ctx.deps.flow.gate.state().blocked;

  if (blocked === undefined) return false;

  return ctx.deps.flow.gate.answer(blocked);
}
