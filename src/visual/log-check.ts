/**
 * @file visual — the log check of a visual test: collects the error-level entries a test logs, from
 * the fresh app to its stop and in the page of the browser leg, sets aside the ones `allowErrors`
 * lists, joins what the two legs left, and writes it as the messages of the runner.
 */
import type { Log } from "@moku-labs/common/browser";
import { pagePlain } from "./page-script";
import type { AllowedError, LoggedError, VisualTestResult } from "./types";

/** What the log of one test left to report. */
type FoundLog = NonNullable<VisualTestResult["log"]>;

/** The collector of one test's log errors. */
export type LogCheck = {
  /** Takes the errors a log already holds and every later one. */
  watch(log: Log.LogApi): void;
  /** Takes one error: its event and its data. */
  add(event: string, data: unknown): void;
  /** Names the place of the test the next errors belong to. */
  at(where: string): void;
  /** What is left to report; `failed` says the test ended early, so no allowed error counts as unused. */
  found(failed: boolean): FoundLog | undefined;
};

/**
 * Tells whether a value is an object with fields.
 *
 * @param value - Anything.
 * @returns True for an object that is not an array.
 * @example
 * ```ts
 * isRecord({ key: "c300" }); // true
 * ```
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Splits the data of a log entry into what the engine logged and the message of its `Error`, which the log merges into
 * the data under `error`. The copy is made per field, so one field JSON cannot hold keeps the others readable.
 *
 * @param data - The data of the entry.
 * @returns The data as plain JSON, left out when there is none, and the message, left out without an `Error`.
 * @example
 * ```ts
 * partsOf({ system: "comet", error: { message: "boom", stack: "…" } }); // { data: { system: "comet" }, message: "boom" }
 * ```
 */
function partsOf(data: unknown): Pick<LoggedError, "data" | "message"> {
  if (data === undefined) return {};
  if (data instanceof Error) return { message: data.message };
  if (!isRecord(data)) return { data: pagePlain(data) };

  // The log merged the Error of the entry into its data: take its message out.
  const { error, ...fields } = data;
  const merged = isRecord(error) && typeof error.message === "string" && "stack" in error;
  const kept = Object.entries(merged ? fields : data);
  const plain = Object.fromEntries(kept.map(([name, value]) => [name, pagePlain(value)]));

  if (!merged) return { data: plain };

  return kept.length === 0
    ? { message: String(error.message) }
    : { data: plain, message: String(error.message) };
}

/**
 * Tells whether a value holds a part, deep, as `log.expect().toHaveEvent` matches: a record may hold more fields, a
 * list matches item by item.
 *
 * @param value - The data of the entry, or a field of it.
 * @param part - What it has to hold.
 * @returns True when the value holds the part.
 * @example
 * ```ts
 * holds({ projection: "board.items", key: "c300" }, { key: "c300" }); // true
 * holds({ key: "c301" }, { key: "c300" }); // false
 * ```
 */
function holds(value: unknown, part: unknown): boolean {
  if (Array.isArray(part)) {
    return (
      Array.isArray(value) &&
      value.length === part.length &&
      part.every((item, index) => holds(value[index], item))
    );
  }

  if (isRecord(part)) {
    return (
      isRecord(value) && Object.entries(part).every(([name, held]) => holds(value[name], held))
    );
  }

  return Object.is(value, part);
}

/**
 * Writes what makes two logged errors equal: the place, the event, the data and the message.
 *
 * @param logged - The error.
 * @returns The key.
 * @example
 * ```ts
 * keyOf({ where: "the start", event: "game:late", count: 3 }); // '["the start","game:late",null,null]'
 * ```
 */
function keyOf(logged: LoggedError): string {
  return JSON.stringify([logged.where, logged.event, logged.data, logged.message]);
}

/**
 * Creates the collector of one test. Data JSON cannot hold, a cycle or a bigint, is kept as a stand-in.
 *
 * @param allowed - The errors the test may log.
 * @returns The collector, standing at the start of the test.
 * @example
 * ```ts
 * const check = createLogCheck([]);
 * check.watch(app.log); // the app logs error "board:lost" with { key: "c3" }
 * check.found(false); // { errors: [{ where: "the start", event: "board:lost", data: { key: "c3" }, count: 1 }], unused: [] }
 * ```
 */
export function createLogCheck(allowed: readonly AllowedError[]): LogCheck {
  const errors = new Map<string, LoggedError>();
  const used = new Set<AllowedError>();
  let place = "the start";

  const add = (event: string, data: unknown): void => {
    // An allowed error is set aside, and counts as used.
    const matching = allowed.filter(
      allow => allow.event === event && (allow.data === undefined || holds(data, allow.data))
    );

    for (const allow of matching) used.add(allow);
    if (matching.length > 0) return;

    // Equal errors at one place are one line with a count.
    const logged = { where: place, event, ...partsOf(data), count: 1 };
    const key = keyOf(logged);
    const equal = errors.get(key);

    if (equal === undefined) errors.set(key, logged);
    else equal.count += 1;
  };

  const write = (entry: Log.LogEntry): void => {
    if (entry.level === "error") add(entry.event, entry.data);
  };

  return {
    watch: log => {
      for (const entry of log.trace()) write(entry);

      log.addSink({ write });
    },
    add,
    at: where => {
      place = where;
    },
    found: failed => {
      const unused = failed ? [] : allowed.filter(allow => !used.has(allow));

      return errors.size === 0 && unused.length === 0
        ? undefined
        : { errors: [...errors.values()], unused };
    }
  };
}

/**
 * Joins what the page of the browser leg logged to the result of the headless leg. An error both
 * legs logged stays one entry, the headless one; an error of the page only has `the page, ` before
 * its place. An allowed error is unused when neither leg logged it.
 *
 * @param result - The result of the headless leg.
 * @param page - What the page's log left to report; none when the page did not play, and no allowed error is unused then.
 * @returns The result, with one `log` of both legs.
 * @example
 * ```ts
 * const late = { where: "the start", event: "game:late", count: 1 };
 * withPageLog({ name: "x", checkpoints: [] }, { errors: [late], unused: [] }).log?.errors[0]?.where; // "the page, the start"
 * ```
 */
export function withPageLog(result: VisualTestResult, page?: FoundLog): VisualTestResult {
  const { log: headless = { errors: [], unused: [] }, ...played } = result;
  const { errors, unused } = page ?? { errors: [], unused: [] };

  // The errors of the headless leg, then the ones only the page logged.
  const known = new Set(headless.errors.map(logged => keyOf(logged)));
  const added = errors
    .filter(logged => !known.has(keyOf(logged)))
    .map(logged => ({ ...logged, where: `the page, ${logged.where}` }));
  const log = {
    errors: [...headless.errors, ...added],
    unused: headless.unused.filter(allow => unused.includes(allow))
  };

  return log.errors.length === 0 && log.unused.length === 0 ? played : { ...played, log };
}

/**
 * Writes an event and its data.
 *
 * @param event - The event.
 * @param data - Its data, if any.
 * @returns The event, with the data as JSON after it.
 * @example
 * ```ts
 * entryText("anim:target-missing", { key: "c300" }); // 'anim:target-missing {"key":"c300"}'
 * ```
 */
function entryText(event: string, data: unknown): string {
  return data === undefined ? event : `${event} ${JSON.stringify(data)}`;
}

/**
 * Writes the line of one logged error, the message of its `Error` on the same line.
 *
 * @param logged - The error.
 * @returns The line, indented.
 * @example
 * ```ts
 * errorLine({ where: "step 1 (walk)", event: "world:system-failed", message: "boom", count: 600 });
 * // "  step 1 (walk): world:system-failed ×600 — boom"
 * ```
 */
function errorLine(logged: LoggedError): string {
  const { where, event, data, message, count } = logged;
  const times = count === 1 ? "" : ` ×${count}`;
  const reason = message === undefined ? "" : ` — ${message.replaceAll(/\n\s*/gu, " ")}`;

  return `  ${where}: ${entryText(event, data)}${times}${reason}`;
}

/**
 * Writes the messages of a test's log: one for the errors it logged, one per allowed error it never logged.
 *
 * @param test - The test name.
 * @param log - What its log left to report.
 * @returns The messages.
 * @example
 * ```ts
 * logMessages("strip", { errors: [], unused: [{ event: "anim:target-missing", why: "the strip is rebuilt" }] });
 * // ['[game] Visual test "strip" never logged an error it allows.\n  anim:target-missing\n  Remove it from allowErrors.']
 * ```
 */
export function logMessages(test: string, log: FoundLog): string[] {
  const messages = log.unused.map(({ event, data }) =>
    [
      `[game] Visual test "${test}" never logged an error it allows.`,
      `  ${entryText(event, data)}`,
      "  Remove it from allowErrors."
    ].join("\n")
  );

  if (log.errors.length === 0) return messages;

  const total = log.errors.reduce((sum, logged) => sum + logged.count, 0);
  const errors = [
    `[game] Visual test "${test}" logged ${total} ${total === 1 ? "error" : "errors"}.`,
    ...log.errors.map(logged => errorLine(logged)),
    "  Fix the cause, or list the error in allowErrors of the test."
  ];

  return [errors.join("\n"), ...messages];
}
