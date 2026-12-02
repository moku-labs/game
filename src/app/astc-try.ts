/**
 * @file The `--astc-try` of `moku-game` (F275): which atlas pages of a trial build also ship as ASTC. Read and checked
 * here, handed to the scanner's pack as flags; only a debug page takes it.
 */

/** The two flags as the scanner gets them, checked. */
export type AstcTryFlags = { pages: string; edge?: string };

/** A page id (`ui/main-0`, `board.family.echo@large/main-0`) or `passing`: nothing a shell reads. */
const PAGE = /^[\w.@/-]+$/;

/**
 * Tells whether a text is a limit: a finite number of 0 or more. The scanner's command line checks it again, because
 * other tools run it.
 *
 * @param text - What `--astc-edge` got.
 * @returns True for a limit.
 * @example
 * ```ts
 * isLimit("1.5"); // true
 * ```
 */
function isLimit(text: string): boolean {
  const number = Number(text);

  return text.trim() !== "" && Number.isFinite(number) && number >= 0;
}

/**
 * Reads `--astc-try` and `--astc-edge`.
 *
 * @param command - The command, for the refusals.
 * @param pages - The value of `--astc-try`, if given.
 * @param edge - The value of `--astc-edge`, if given.
 * @returns The flags, or `undefined` when `--astc-try` is not given.
 * @throws {Error} When a value is refused, or `--astc-edge` comes alone.
 * @example
 * ```ts
 * astcTryOf("pack", "ui/main-0, ui/main-1", undefined); // { pages: "ui/main-0,ui/main-1" }
 * ```
 */
export function astcTryOf(
  command: string,
  pages: string | undefined,
  edge: string | undefined
): AstcTryFlags | undefined {
  if (pages === undefined) {
    if (edge !== undefined) throw new Error(`[game] ${command}: --astc-edge goes with --astc-try.`);

    return undefined;
  }

  const ids = pages.split(",").map(id => id.trim());

  if (!ids.every(id => PAGE.test(id))) {
    throw new Error(`[game] ${command}: --astc-try needs page ids or "passing", got "${pages}".`);
  }

  if (edge !== undefined && !isLimit(edge)) {
    throw new Error(`[game] ${command}: --astc-edge needs a number of 0 or more, got "${edge}".`);
  }

  return edge === undefined ? { pages: ids.join(",") } : { pages: ids.join(","), edge };
}

/**
 * Writes the flags for a command line.
 *
 * @param flags - The checked flags, or `undefined`.
 * @returns The arguments, none without `--astc-try`.
 * @example
 * ```ts
 * astcTryArguments({ pages: "ui/main-0", edge: "1.5" }); // ["--astc-try", "ui/main-0", "--astc-edge", "1.5"]
 * ```
 */
export function astcTryArguments(flags: AstcTryFlags | undefined): string[] {
  if (flags === undefined) return [];

  return [
    "--astc-try",
    flags.pages,
    ...(flags.edge === undefined ? [] : ["--astc-edge", flags.edge])
  ];
}
