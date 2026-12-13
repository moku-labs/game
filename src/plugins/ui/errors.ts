/**
 * @file ui plugin — the conversions every module needs before it reaches the log or the ECS, and
 * the error a failed root is logged with. Pure: no ctx, no state.
 */
import type { AnyComponentType, ComponentHandle } from "../world/types";

/**
 * Turns whatever was thrown into the `Error` the log takes as its third argument.
 *
 * @param thrown - What a hook, a view or a reconcile threw.
 * @returns An error carrying the same message.
 * @example
 * ```ts
 * asError("boom").message; // "boom"
 * ```
 */
export function asError(thrown: unknown): Error {
  return thrown instanceof Error ? thrown : new Error(String(thrown));
}

/**
 * The stack frames of an error without the header V8 writes before them (`Error: <message>`); a
 * stack with no such header (JavaScriptCore writes frames only) is kept whole.
 *
 * @param error - The error.
 * @returns Its frames, one per line, or an empty string when it has no stack.
 * @example
 * ```ts
 * framesOf(Object.assign(new Error("boom"), { stack: "Error: boom\n    at view (a.ts:1:1)" })); // "    at view (a.ts:1:1)"
 * ```
 */
export function framesOf(error: Error): string {
  const stack = error.stack ?? "";
  const head = error.message === "" ? error.name : `${error.name}: ${error.message}`;

  if (!stack.startsWith(head)) return stack;

  return stack.slice(head.length).replace(/^\n/, "");
}

/**
 * The error a failed ui root is logged with: what failed, where the flow stood, the message of
 * what was thrown, and what to do, in the house format; its stack carries the frames of what was
 * thrown, and its `cause` is that value. A failed root, popup or scene, fails the node it belongs
 * to, so the flow retries it.
 *
 * @param root - The name of the root: the component of a popup, the projection of a scene root.
 * @param path - The path of the flow node, as `flow.state().path` reads it: empty while the flow stands on none.
 * @param thrown - What the view or the reconcile threw.
 * @returns The error.
 * @example
 * ```ts
 * rootFailure("Pass", "pass/done", new Error("bad key")).message;
 * // '[game] The ui root "Pass" failed at node "pass/done": bad key.\n  Fix the view of "Pass"; the flow retries the node, then goes to flow.safeNode.'
 * ```
 */
export function rootFailure(root: string, path: string, thrown: unknown): Error {
  const original = asError(thrown);
  const said = original.message.replace(/\.$/, "");
  const next = `Fix the view of "${root}"; the flow retries the node, then goes to flow.safeNode.`;
  const where = path === "" ? "outside any flow node" : `at node "${path}"`;
  const error = new Error(`[game] The ui root "${root}" failed ${where}: ${said}.\n  ${next}`, {
    cause: thrown
  });
  const frames = framesOf(original);

  error.stack = frames === "" ? `Error: ${error.message}` : `Error: ${error.message}\n${frames}`;

  return error;
}

/**
 * Reads a component value's type as the handle `ecs.set` takes. A component value always carries
 * a component type, never a tag: a tag's value is `true` and is never written with `set`.
 *
 * @param componentType - The type of a component value.
 * @returns The same object, typed as a handle.
 * @example
 * ```ts
 * asHandle(Box({ x: 0, y: 0, w: 8, h: 8 }).type).componentName; // "Box"
 * ```
 */
export function asHandle(componentType: AnyComponentType): ComponentHandle<object> {
  return componentType as ComponentHandle<object>;
}
