/**
 * @file ui plugin — the perf fixture of the placement check (F-ERROR-CAUSE): a parent with fifty rows placed again, as
 * a reconcile re-places a changed list, through `placeChildren` with its check before each insert, and the control,
 * the same Yoga calls and map writes with no check and no `try`.
 */
import type { Node as YogaNode } from "yoga-layout/load";
import type { Element } from "../../jsx/types";
import { createNode, placeChildren } from "../../layout/nodes";
import { createLayoutState } from "../../layout/state";
import { loadYogaModule } from "../../layout/yoga";

/** The rows the parent holds. */
const ROWS = 50;

/** One re-placement of the list, two ways. */
export type PlaceFixture = {
  /** `placeChildren`: every row taken out and put back, each insert checked first. */
  checked: () => void;
  /** The same removals, inserts and map writes, written out with no check. */
  control: () => void;
};

/**
 * Starts a layout state with Yoga loaded and the parent's rows placed once.
 *
 * @returns The two re-placements.
 */
export async function startPlaceFixture(): Promise<PlaceFixture> {
  const state = createLayoutState();
  const parent = { entity: 1, type: "column" } as Element;
  const rows = Array.from(
    { length: ROWS },
    (_, index) => ({ entity: 2 + index, type: "row" }) as Element
  );

  state.yoga = await loadYogaModule();
  createNode(state, parent);
  for (const row of rows) createNode(state, row);
  placeChildren(state, parent, rows);

  const node = state.byEntity.get(parent.entity) as YogaNode;
  const placed = state.placed.get(node) as YogaNode[];

  return {
    checked: () => placeChildren(state, parent, rows),
    control: () => {
      for (let index = placed.length - 1; index >= 0; index -= 1) {
        const child = placed[index] as YogaNode;

        // eslint-disable-next-line unicorn/prefer-dom-node-remove -- a Yoga node is not a DOM node.
        node.removeChild(child);
        state.parents.delete(child);
      }
      while (placed.length > 0) placed.pop();
      state.placed.set(node, placed);

      let index = 0;

      for (const row of rows) {
        const childNode = state.byEntity.get(row.entity) as YogaNode;

        node.insertChild(childNode, index);
        placed.push(childNode);
        state.parents.set(childNode, node);
        index += 1;
      }
    }
  };
}
