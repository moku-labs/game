/**
 * @file The check of a products table. A store id is created once in Play Console and App Store
 * Connect and can never be used again, so a bad one is refused here, on every platform, before it
 * reaches a console.
 */
import type { PurchasesTable } from "./types";

/**
 * The store ids both stores take: a lowercase letter, then lowercase letters, digits, `_` and `.`,
 * 40 characters at most.
 *
 * @example
 * ```ts
 * STORE_ID_PATTERN.test("crystals.100"); // true
 * STORE_ID_PATTERN.test("pass-vip"); // false: Play takes the hyphen, the shared rule does not
 * ```
 */
export const STORE_ID_PATTERN = /^[a-z][a-z0-9_.]{0,39}$/;

/** The longest store id `STORE_ID_PATTERN` takes. */
const MAX_STORE_ID = 40;

/**
 * Whether a row's kind is one of the two kinds.
 *
 * @param kind - The kind, whatever it is at run time.
 * @returns True for `"consumable"` and `"once"`.
 */
function isKind(kind: unknown): boolean {
  return kind === "consumable" || kind === "once";
}

/**
 * Why a store id fails `STORE_ID_PATTERN`: the first reason that applies, in a fixed order.
 *
 * @param store - The store id.
 * @param noun - What the line calls it: `"store id"`, or `"deprecated store id"` for one of `deprecated`.
 * @returns The reason, or `undefined` for a good id.
 * @example
 * ```ts
 * storeIdProblem("pass-vip", "store id"); // 'the store id "pass-vip" has a character that is not allowed: "-"'
 * ```
 */
function storeIdProblem(store: string, noun: string): string | undefined {
  if (STORE_ID_PATTERN.test(store)) return undefined;
  if (store === "") return `the ${noun} is empty`;

  const quoted = JSON.stringify(store);

  if (store.length > MAX_STORE_ID) {
    return `the ${noun} ${quoted} is longer than ${MAX_STORE_ID} characters`;
  }
  if (/[A-Z]/.test(store)) {
    return `the ${noun} ${quoted} has an uppercase letter; store ids are lowercase`;
  }
  if (!/^[a-z]/.test(store)) return `the ${noun} ${quoted} does not start with a letter (a-z)`;

  const other = /[^a-z0-9_.]/.exec(store)?.[0] ?? "";

  return `the ${noun} ${quoted} has a character that is not allowed: ${JSON.stringify(other)}`;
}

/**
 * Reads one field of a row, whatever the row is at run time.
 *
 * @param row - The row of the table.
 * @param key - The field.
 * @returns Its value; `undefined` when the row is no object.
 */
function fieldOf(row: unknown, key: string): unknown {
  return typeof row === "object" && row !== null ? Reflect.get(row, key) : undefined;
}

/** What one check of a table collects: the problems, and the game id that took each store id. */
type Check = { readonly problems: string[]; readonly owners: Map<string, string> };

/**
 * Checks one store id of a row, its own or a deprecated one: the pattern, and that no row, this one
 * included, used it before.
 *
 * @param check - The problems so far and the owner of each store id.
 * @param id - The game id of the row.
 * @param store - The store id.
 * @param noun - What the line calls it: `"store id"` or `"deprecated store id"`.
 */
function checkStoreId(check: Check, id: string, store: string, noun: string): void {
  const problem = storeIdProblem(store, noun);
  const owner = check.owners.get(store);
  const quoted = JSON.stringify(store);

  if (problem !== undefined) check.problems.push(`${id}: ${problem}.`);
  if (owner === undefined) {
    check.owners.set(store, id);
  } else if (owner === id) {
    check.problems.push(`${id}: the store id ${quoted} is listed twice in its row.`);
  } else {
    check.problems.push(
      `${id}: the store id ${quoted} is used by ${owner} too; each product needs its own.`
    );
  }
}

/**
 * Checks the deprecated store ids of a row: a list of store ids, each checked like a store id.
 *
 * @param check - The problems so far and the owner of each store id.
 * @param id - The game id of the row.
 * @param deprecated - The row's `deprecated`, whatever it is at run time.
 */
function checkDeprecated(check: Check, id: string, deprecated: unknown): void {
  if (deprecated === undefined) return;
  if (!Array.isArray(deprecated)) {
    check.problems.push(`${id}: deprecated is not a list of store ids (${typeof deprecated}).`);

    return;
  }

  for (const store of deprecated as unknown[]) {
    if (typeof store === "string") checkStoreId(check, id, store, "deprecated store id");
    else check.problems.push(`${id}: a deprecated store id is not a string (${typeof store}).`);
  }
}

/**
 * Checks a products table: each store id and each deprecated store id against `STORE_ID_PATTERN`, each
 * of them used once across the table, each kind `"consumable"` or `"once"`. A store id that is not a
 * string is a problem too: the table may come from JSON. `storePurchases` runs it first and throws
 * on any problem.
 *
 * @param table - The products table.
 * @returns One line per problem, naming the game id; empty for a valid table.
 * @example
 * ```ts
 * validatePurchasesTable({ vip: { store: "passVip", kind: "once" } });
 * // ['vip: the store id "passVip" has an uppercase letter; store ids are lowercase.']
 * validatePurchasesTable({ c100: { store: "crystals.100", kind: "consumable", deprecated: ["crystals_100"] } }); // []
 * ```
 */
export function validatePurchasesTable(table: PurchasesTable): readonly string[] {
  const check: Check = { problems: [], owners: new Map() };

  for (const [id, row] of Object.entries(table)) {
    const store = fieldOf(row, "store");
    const kind = fieldOf(row, "kind");

    if (typeof store === "string") checkStoreId(check, id, store, "store id");
    else check.problems.push(`${id}: store is not a string (${typeof store}).`);

    checkDeprecated(check, id, fieldOf(row, "deprecated"));

    if (!isKind(kind)) {
      check.problems.push(
        `${id}: kind ${JSON.stringify(kind) ?? String(kind)} is not "consumable" or "once".`
      );
    }
  }

  return check.problems;
}

/**
 * Whether a row equals its twin in the other table: the same store id and kind, and the same
 * deprecated store ids in any order.
 *
 * @param row - The row of one table.
 * @param twin - The row of the same game id in the other table, or `undefined` when it has none.
 * @returns True when the twin exists and equals the row.
 * @example
 * ```ts
 * rowMatches({ store: "no_ads", kind: "once" }, { store: "no_ads", kind: "once" }); // true
 * ```
 */
function rowMatches(
  row: PurchasesTable[string],
  twin: PurchasesTable[string] | undefined
): boolean {
  if (twin === undefined) return false;
  if (twin.store !== row.store || twin.kind !== row.kind) return false;

  const deprecated = row.deprecated ?? [];
  const twinDeprecated = twin.deprecated ?? [];

  return (
    twinDeprecated.length === deprecated.length &&
    deprecated.every(store => twinDeprecated.includes(store))
  );
}

/**
 * Whether two valid tables describe the same products: the same game ids, each with the same store
 * id, kind and deprecated store ids (in any order).
 *
 * @param table - One table.
 * @param other - The other table.
 * @returns True when a provider of one serves the other.
 * @example
 * ```ts
 * sameTable({ c100: { store: "crystals.100", kind: "consumable" } }, { c100: { store: "crystals.100", kind: "consumable" } }); // true
 * sameTable({ c100: { store: "crystals.100", kind: "consumable" } }, { c100: { store: "crystals.100", kind: "once" } }); // false
 * ```
 */
export function sameTable(table: PurchasesTable, other: PurchasesTable): boolean {
  const entries = Object.entries(table);

  if (entries.length !== Object.keys(other).length) return false;

  return entries.every(([id, row]) =>
    rowMatches(row, Object.hasOwn(other, id) ? other[id] : undefined)
  );
}
