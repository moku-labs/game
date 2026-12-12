/**
 * @file ui plugin — the perf fixture of a visual written again (F-STYLE-OVER-MOTION): two panels with no `change` hook
 * restyled in one pass, one resized (its `w` and `h` changed), the other faded by its style (its `alpha`). Each write
 * builds the patch of the fields its render changed against what ui last wrote and brings that record up to date
 * (`keptChangedPatch`), as the reconciler's `writeChanged` does; the record is made once by `keepWritten`, as at mount. Before the patches were kept by component name alone, the two writes
 * built each other's record again at every pass.
 */
import { Shape } from "../../../renderer/components";
import type { Element } from "../../jsx/types";
import type { KeptFields } from "../../layout/types";
import { keepWritten, keptChangedPatch } from "../../visual";

/** The record of what ui last wrote, as the reconciler holds it. */
type Written = Record<string, unknown>;

/** The owned fields of a `Shape`: none. */
const NO_OWNED: readonly string[] = [];

/** Where the writes put what they built, so nothing is dropped as dead code. */
const sink: { patch: object | undefined } = { patch: undefined };

/**
 * A panel's `Shape` at a size and an alpha, as `visualOf` builds it.
 *
 * @param w - Its width.
 * @param alpha - Its alpha.
 * @returns The fields.
 */
function panel(w: number, alpha: number): Record<string, unknown> {
  return { ...Shape({ w, h: w / 2, fill: 0x22_22_22, alpha, radius: 12 }).value };
}

/**
 * Two restyles of one pass, the resized panel's and the faded one's: what the reconciler's `writeChanged` does for
 * each, the kept value of each panel written in place between the passes, as `keptShapeOf` does.
 *
 * @returns The call of one pass.
 */
export function changedPatchCall(): () => void {
  const cache = new Map<string, Map<number, KeptFields>>();
  const resized = { written: undefined } as unknown as Element;
  const faded = { written: undefined } as unknown as Element;
  const resizedValue = panel(400, 1);
  const fadedValue = panel(300, 1);

  keepWritten(resized, resizedValue, NO_OWNED);
  keepWritten(faded, fadedValue, NO_OWNED);

  let turn = 0;

  return () => {
    turn += 1;

    // The resized panel: a new size, the same alpha. Whole numbers, as a laid-out rect gives them.
    resizedValue.w = 400 + (turn & 1) * 100;
    resizedValue.h = 200 + (turn & 1) * 50;
    sink.patch = keptChangedPatch(
      cache,
      "Shape",
      resizedValue,
      resized.written as Written,
      NO_OWNED
    );

    // The faded panel: the same size, its style's alpha one of two.
    fadedValue.alpha = (turn & 1) === 0 ? 1 : 0.5;
    sink.patch = keptChangedPatch(cache, "Shape", fadedValue, faded.written as Written, NO_OWNED);
  };
}
