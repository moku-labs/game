/**
 * @file world/projection — the check of `every` on an endless repeat (F294), shared by the `view.tween` of a hook (so
 * the instant driver of a world without `anim` refuses a wrong one too), the track table of `anim`, which checks it
 * when a track starts, and the `tween` step builder of `anim`, which checks it when the step is built. Pure: it reads
 * plain data and throws in the `[game]` two-line form.
 */

/**
 * Checks the `every` of a tween: a finite number of ms above 0, on a track that repeats forever, no
 * shorter than one run, and a finite `delayMs`, its place on the grid. Every caller throws the same sentences; the
 * step names its component.
 *
 * @param component - Name of the component, or `undefined` for a sentence that names none.
 * @param every - The `every` the author gave.
 * @param repeat - The `repeat` the author gave.
 * @param ms - The length of one run.
 * @param delayMs - The `delayMs` the author gave, or `undefined` when none.
 * @throws {Error} When `every` is not a finite number above 0, the tween does not repeat forever,
 *   one run is longer than `every`, or `delayMs` is not finite.
 * @example
 * ```ts
 * checkEvery("Transform", 3500, "forever", 620, 200); // returns; (…, 500, "forever", 620) throws
 * ```
 */
export function checkEvery(
  component: string | undefined,
  every: number,
  repeat: number | "forever" | undefined,
  ms: number,
  delayMs?: number
): void {
  const tween = component === undefined ? "A tween" : `A tween of ${component}`;

  if (!Number.isFinite(every) || every <= 0) {
    throw new Error(`[game] ${tween} has every ${every}.\n  Give every a number of ms above 0.`);
  }

  if (repeat !== "forever") {
    throw new Error(
      `[game] ${tween} with every ${every} ms repeats forever.\n  Give it repeat: "forever", or drop every.`
    );
  }

  if (every < ms) {
    throw new Error(
      `[game] ${tween} repeats every ${every} ms but one run takes ${ms} ms.\n  Give every at least ms.`
    );
  }

  if (delayMs !== undefined && !Number.isFinite(delayMs)) {
    throw new Error(
      `[game] ${tween} with every ${every} ms has delayMs ${delayMs}.\n  Give delayMs a finite number of ms.`
    );
  }
}
