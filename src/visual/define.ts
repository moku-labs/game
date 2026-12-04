/**
 * @file visual — `defineVisualTest`: a name, where the test starts, its steps, whether it runs in
 * the WebGL leg and the errors it may log, checked and frozen. Nothing runs at definition.
 */
import { stepEntry } from "./steps";
import type { AllowedError, VisualStart, VisualStep, VisualTest } from "./types";

/** A file name: lowercase letters and digits, words joined by single dashes. */
const fileName = /^[\da-z]+(?:-[\da-z]+)*$/u;

/** The second line of every file name message. */
const FILE_NAME_RULE = "Use lowercase letters, digits and dashes.";

/**
 * Freezes a value and everything it holds.
 *
 * @param value - A copy nobody else holds.
 * @returns The same value, frozen all the way down.
 * @example
 * ```ts
 * Object.isFrozen(freezeDeep({ steps: [{ checkpoint: "open" }] }).steps[0]); // true
 * ```
 */
function freezeDeep<T>(value: T): T {
  if (typeof value === "object" && value !== null) {
    for (const child of Object.values(value)) freezeDeep(child);

    Object.freeze(value);
  }

  return value;
}

/**
 * Checks the steps: each holds one command or one checkpoint, and every checkpoint name is a
 * file name used once in the test.
 *
 * @param test - The test name.
 * @param steps - The steps.
 * @throws {Error} When a step is not one command, or a checkpoint name is not a file name or
 *   is used twice.
 */
function checkSteps(test: string, steps: readonly VisualStep[]): void {
  const checkpoints: string[] = [];

  for (const [index, step] of steps.entries()) {
    const entry = stepEntry(test, step, index);

    if (entry.kind === "command") continue;

    const at = `[game] Visual test "${test}", step ${index + 1}`;

    if (!fileName.test(entry.name)) {
      throw new Error(
        `${at}: the checkpoint name "${entry.name}" is not a file name.\n  ${FILE_NAME_RULE}`
      );
    }

    if (checkpoints.includes(entry.name)) {
      throw new Error(
        `${at}: the checkpoint "${entry.name}" is already a step.\n  Give every checkpoint of a test its own name.`
      );
    }

    checkpoints.push(entry.name);
  }
}

/**
 * Tells whether a value is missing or an empty text.
 *
 * @param text - What a descriptor holds where a text belongs.
 * @returns True for anything but a text that is not blank.
 * @example
 * ```ts
 * isEmpty("  "); // true
 * ```
 */
function isEmpty(text: unknown): boolean {
  return typeof text !== "string" || text.trim() === "";
}

/**
 * Checks the errors a test may log: each names its event and says why it is allowed.
 *
 * @param test - The test name.
 * @param allowed - The entries of `allowErrors`.
 * @throws {Error} When the `event` or the `why` of an entry is empty.
 */
function checkAllowErrors(test: string, allowed: readonly AllowedError[]): void {
  for (const [index, entry] of allowed.entries()) {
    const at = `[game] Visual test "${test}", allowErrors entry ${index + 1}`;

    if (isEmpty(entry.event)) {
      throw new Error(`${at} has an empty event.\n  Name the event of the log entry.`);
    }

    if (isEmpty(entry.why)) {
      throw new Error(`${at} has an empty why.\n  Say why the test may log this error.`);
    }
  }
}

/**
 * Checks a visual test: its name and its checkpoint names are file names, no checkpoint name is
 * used twice, every step is one step command, and every allowed error has an event and a why.
 * `defineVisualTest` checks at definition, and the runner checks again, so a descriptor written by
 * hand cannot reach outside its folder.
 *
 * @param name - The test name.
 * @param steps - The steps.
 * @param allowErrors - The errors the test may log.
 * @throws {Error} When a name is not a file name, a checkpoint name is used twice, a step is
 *   not one step command, or an allowed error has an empty `event` or `why`.
 */
export function checkVisualTest(
  name: string,
  steps: readonly VisualStep[],
  allowErrors: readonly AllowedError[] = []
): void {
  if (!fileName.test(name)) {
    throw new Error(
      `[game] The visual test name "${name}" is not a file name.\n  ${FILE_NAME_RULE}`
    );
  }

  checkSteps(name, steps);
  checkAllowErrors(name, allowErrors);
}

/**
 * Defines a visual test: where it starts, what `game.restore` loads, and its steps. A step is a
 * `/control` command by its short name with that command's input, or `{ checkpoint: name }`,
 * where the runner lands every motion and saves `state.json` and `describe.json` next to the test;
 * `{ checkpoint: name, finish: false }` keeps the motions running for the snapshot. `walk` runs fast: a
 * popup its last node opens never mounts, so the step before a checkpoint that shows a node's
 * result is `answer` or `tap`. With `webgl: true` the test also runs in the WebGL leg
 * (`--webgl`), whose pictures go to `screen.webgl.webp`: set it on a screen with a custom filter.
 * A test fails on an error-level log entry of the headless leg or of the page of the browser leg;
 * `allowErrors` lists the ones it may log, each with its why, and one neither leg logs fails it too.
 * The answer is a frozen copy; nothing runs here.
 *
 * @param name - The test name, also its folder: lowercase letters, digits and dashes.
 * @param test - Where it starts, its steps, its WebGL leg and the errors it may log.
 * @param test.start - The player, and optionally the session, the rng and the checkpoint.
 * @param test.steps - The commands and the checkpoints, in order.
 * @param test.webgl - True to run the test in the WebGL leg too; false by default.
 * @param test.allowErrors - The errors the test may log; none by default.
 * @returns The test, frozen.
 * @throws {Error} When the name or a checkpoint name is not a file name, a checkpoint name is
 *   used twice, a step is not one step command, or an allowed error has an empty `event` or `why`.
 * @example
 * ```ts
 * // tests/visual/home.visual.ts: Home with the glowing Play plank, in both legs.
 * const home = defineVisualTest("home", { start: atHome, steps: [{ checkpoint: "rest" }], webgl: true });
 * home.webgl; // true
 * ```
 */
export function defineVisualTest(
  name: string,
  test: {
    start: VisualStart;
    steps: readonly VisualStep[];
    webgl?: boolean;
    allowErrors?: readonly AllowedError[];
  }
): VisualTest {
  const { start, steps, webgl = false, allowErrors } = test;

  checkVisualTest(name, steps, allowErrors);

  const described = { name, start, steps, webgl };

  return freezeDeep(
    structuredClone(allowErrors === undefined ? described : { ...described, allowErrors })
  );
}
