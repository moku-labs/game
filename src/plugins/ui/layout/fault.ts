/**
 * @file ui/layout — the errors a Yoga call fails with, named for what a reader of the log needs: the call, the
 * element and its parent. A wasm abort (`RuntimeError: Aborted()`) says nothing by itself, and after it calls into
 * the same module can fail with errors of their own ("Out of bounds memory access"), so the first abort is kept and
 * each later error names it. Built only on the failure path: nothing here runs while Yoga answers.
 */
import { asError } from "../../time/error";
import { framesOf } from "../errors";
import type { Element } from "../jsx/types";
import type { LayoutState } from "./types";

/** The Yoga calls the layout wraps. */
export type YogaCall = "insertChild" | "calculateLayout" | "free";

/** What an error reads of an element to name it. */
type Named = Pick<Element, "type" | "key" | "index">;

/**
 * How an element is named in an error: its tag and its key, or its tag and its place among its siblings.
 *
 * @param element - The element.
 * @returns The name.
 * @example
 * ```ts
 * elementName({ type: "box", key: "merges100", index: 3 }); // '<box key="merges100">'
 * elementName({ type: "row", key: undefined, index: 3 }); // "<row> #3"
 * ```
 */
export function elementName(element: Named): string {
  return element.key === undefined
    ? `<${element.type}> #${element.index}`
    : `<${element.type} key="${element.key}">`;
}

/**
 * The error a child placed where its node already sits in a parent is refused with, before Yoga sees it: Yoga's
 * `insertChild` aborts the whole wasm module on it.
 *
 * @param parent - The element whose children are placed.
 * @param child - The child whose node already has a parent.
 * @returns The error.
 * @example
 * ```ts
 * placedTwice({ type: "column", key: "list", index: 0 }, { type: "box", key: "a", index: 2 }).message;
 * // '[game] Yoga insertChild refused <box key="a"> in <column key="list">: its node already sits in a parent.\n  Give each child of one list its own key, and each entity one parent.'
 * ```
 */
export function placedTwice(parent: Named, child: Named): Error {
  return new Error(
    `[game] Yoga insertChild refused ${elementName(child)} in ${elementName(parent)}: its node already sits in a ` +
      "parent.\n  Give each child of one list its own key, and each entity one parent."
  );
}

/**
 * Turns what a Yoga call threw into an error that names the call and the element, the thrown value as its `cause`
 * and its stack frames kept. A wasm `RuntimeError` marks the module aborted, so the errors after it say where the
 * first abort was.
 *
 * @param state - The layout state, whose `aborted` is read and written.
 * @param call - The Yoga call that threw.
 * @param element - The element the call was made for: the child inserted, the root solved, the element freed.
 * @param parent - The parent, for an insert.
 * @param thrown - What the call threw.
 * @returns The error.
 */
export function yogaFailure(
  state: LayoutState,
  call: YogaCall,
  element: Named,
  parent: Named | undefined,
  thrown: unknown
): Error {
  const original = asError(thrown);
  const said = original.message.replace(/\.$/, "");
  const where =
    parent === undefined
      ? elementName(element)
      : `${elementName(element)} in ${elementName(parent)}`;
  const next =
    state.aborted === undefined
      ? "Its cause is what Yoga threw; check the style and the measure of that element."
      : `Yoga aborted before, in ${state.aborted}: the module may be broken after an abort, so fix that one first.`;

  // The first abort is the one to fix; it is kept until Yoga is loaded again.
  if (state.aborted === undefined && isWasmAbort(thrown)) state.aborted = `${call} of ${where}`;

  const error = new Error(`[game] Yoga ${call} failed for ${where}: ${said}.\n  ${next}`, {
    cause: thrown
  });
  const frames = framesOf(original);

  error.stack = frames === "" ? `Error: ${error.message}` : `Error: ${error.message}\n${frames}`;

  return error;
}

/**
 * Tells whether a thrown value is a trap of the wasm module, after which the module cannot be used.
 *
 * @param thrown - What a Yoga call threw.
 * @returns True for a `WebAssembly.RuntimeError`.
 */
function isWasmAbort(thrown: unknown): boolean {
  return typeof WebAssembly !== "undefined" && thrown instanceof WebAssembly.RuntimeError;
}
