/**
 * @file visual — the log check of a visual test: collects the error-level entries a test logs, from
 * the fresh app to its stop, sets aside the ones `allowErrors` lists, and writes what is left as the
 * messages of the runner.
 */
import type { Log } from "@moku-labs/common/browser";
import type { AllowedError, LoggedError, VisualTestResult } from "./types";

/** What the log of one test left to report. */
type FoundLog = NonNullable<VisualTestResult["log"]>;

/** The collector of one test's log errors. */
export type LogCheck = {
  /** Takes the errors a log already holds and every later one. */
  watch(log: Log.LogApi): void;
  /** Names the place of the test the next errors belong to. */
  at(where: string): void;
  /** What is left to report; `failed` says the test ended early, so no allowed error counts as unused. */
  found(failed: boolean): FoundLog | undefined;
};

/** Stands in the data of a kept entry for a field JSON cannot hold, such as a cycle or a function. */
const NOT_PLAIN = "[not plain data]";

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
 * Copies a value into plain JSON, a bigint as its digits and an `n`.
 *
 * @param value - Anything.
 * @returns The copy, or the stand-in for a value JSON cannot hold.
 * @example
 * ```ts
 * plainOf({ id: 3n }); // { id: "3n" }
 * ```
 */
function plainOf(value: unknown): unknown {
  if (value === undefined) return undefined;

  try {
    return JSON.parse(
      JSON.stringify(value, (_key, held: unknown) => (typeof held === "bigint" ? `${held}n` : held))
    );
  } catch {
    return NOT_PLAIN;
  }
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
  if (!isRecord(data)) return { data: plainOf(data) };

  // The log merged the Error of the entry into its data: take its message out.
  const { error, ...fields } = data;
  const merged = isRecord(error) && typeof error.message === "string" && "stack" in error;
  const kept = Object.entries(merged ? fields : data);
  const plain = Object.fromEntries(kept.map(([name, value]) => [name, plainOf(value)]));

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

  const write = (entry: Log.LogEntry): void => {
    if (entry.level !== "error") return;

    // An allowed error is set aside, and counts as used.
    const matching = allowed.filter(
      allow =>
        allow.event === entry.event && (allow.data === undefined || holds(entry.data, allow.data))
    );

    for (const allow of matching) used.add(allow);
    if (matching.length > 0) return;

    // Equal errors at one place are one line with a count.
    const logged = { where: place, event: entry.event, ...partsOf(entry.data), count: 1 };
    const key = JSON.stringify(logged);
    const equal = errors.get(key);

    if (equal === undefined) errors.set(key, logged);
    else equal.count += 1;
  };

  return {
    watch: log => {
      for (const entry of log.trace()) write(entry);

      log.addSink({ write });
    },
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
