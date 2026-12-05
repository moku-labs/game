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
 * @returns The reason, or `undefined` for a good id.
 * @example
 * ```ts
 * storeIdProblem("pass-vip"); // 'the store id "pass-vip" has a character that is not allowed: "-"'
 * ```
 */
function storeIdProblem(store: string): string | undefined {
  if (STORE_ID_PATTERN.test(store)) return undefined;
  if (store === "") return "the store id is empty";

  const quoted = JSON.stringify(store);

  if (store.length > MAX_STORE_ID) {
    return `the store id ${quoted} is longer than ${MAX_STORE_ID} characters`;
  }
  if (/[A-Z]/.test(store)) {
    return `the store id ${quoted} has an uppercase letter; store ids are lowercase`;
  }
  if (!/^[a-z]/.test(store)) return `the store id ${quoted} does not start with a letter (a-z)`;

  const other = /[^a-z0-9_.]/.exec(store)?.[0] ?? "";

  return `the store id ${quoted} has a character that is not allowed: ${JSON.stringify(other)}`;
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

/**
 * Checks a products table: each store id against `STORE_ID_PATTERN`, each store id used once, each
 * kind `"consumable"` or `"once"`. A store id that is not a string is a problem too: the table may
 * come from JSON. `storePurchases` runs it first and throws on any problem.
 *
 * @param table - The products table.
 * @returns One line per problem, naming the game id; empty for a valid table.
 * @example
 * ```ts
 * validatePurchasesTable({ vip: { store: "passVip", kind: "once" } });
 * // ['vip: the store id "passVip" has an uppercase letter; store ids are lowercase.']
 * validatePurchasesTable({ c100: { store: "crystals.100", kind: "consumable" } }); // []
 * ```
 */
export function validatePurchasesTable(table: PurchasesTable): readonly string[] {
  const problems: string[] = [];
  const owners = new Map<string, string>();

  for (const [id, row] of Object.entries(table)) {
    const store = fieldOf(row, "store");
    const kind = fieldOf(row, "kind");

    if (typeof store === "string") {
      const problem = storeIdProblem(store);
      const owner = owners.get(store);

      if (problem !== undefined) problems.push(`${id}: ${problem}.`);
      if (owner === undefined) {
        owners.set(store, id);
      } else {
        problems.push(
          `${id}: the store id ${JSON.stringify(store)} is used by ${owner} too; each product needs its own.`
        );
      }
    } else {
      problems.push(`${id}: store is not a string (${typeof store}).`);
    }

    if (!isKind(kind)) {
      problems.push(
        `${id}: kind ${JSON.stringify(kind) ?? String(kind)} is not "consumable" or "once".`
      );
    }
  }

  return problems;
}
