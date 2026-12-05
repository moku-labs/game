/**
 * @file purchases — the reader of `__MOKU_NATIVE__.purchases`, the shell contract v1 native
 * implements. It is read the way `time/native.ts` reads the shell: through `Reflect.get`, the
 * version first, every member checked; anything missing means no shell. Every answer of the shell is
 * read defensively: a value of the wrong type is skipped, never trusted.
 */
import type { ProductKind } from "./types";

/** The window event the shell sends when a purchase became paid. */
export const PURCHASE_EVENT = "moku-native:purchase";

/**
 * The purchases member of the shell, contract v1. Every call answers a promise, also when the
 * shell throws: the throw becomes the rejection.
 */
export type PurchasesShell = {
  /** The `purchases` object of the shell itself: the key of its one provider. */
  readonly target: object;
  /** The store's products for these store ids. */
  readonly products: (storeIds: string[]) => Promise<unknown>;
  /** Starts a purchase: `"purchased" | "pending" | "cancelled" | "failed"`. */
  readonly buy: (storeId: string, kind: ProductKind) => Promise<unknown>;
  /** The purchases the store or the shell's journal holds. */
  readonly records: () => Promise<unknown>;
  /** Consumes or acknowledges (Android), finishes (iOS) one transaction. */
  readonly finish: (transactionId: string, kind: ProductKind) => Promise<unknown>;
};

/**
 * One purchase the shell holds. `source: "journal"` marks a record the shell keeps itself because
 * the store cannot list it (iOS Ask to Buy); `since` is ms since epoch.
 */
export type ShellRecord = {
  readonly store: string;
  readonly state: "pending" | "purchased";
  readonly transactionId: string | null;
  readonly since: number;
  readonly source: "store" | "journal";
};

/** A product the shell answered: its store id and the store's price text. */
export type ShellProduct = { readonly store: string; readonly displayPrice: string | null };

/** The detail of `moku-native:purchase`: a transaction became paid. */
export type ShellPurchase = { readonly store: string; readonly transactionId: string };

/**
 * Reads one field of an object the shell sent.
 *
 * @param value - The object, or anything else.
 * @param key - The field.
 * @returns The field's value; `undefined` when `value` is no object or lacks it.
 */
function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;
}

/**
 * Wraps one member of the shell's `purchases` object, when it is a function, so that it is called
 * on its object and a throw becomes a rejection.
 *
 * @param target - The `purchases` object of the shell.
 * @param name - The member.
 * @returns The call, always async; `undefined` when the member is no function.
 */
function call(
  target: unknown,
  name: string
): ((...args: unknown[]) => Promise<unknown>) | undefined {
  const member = field(target, name);

  if (typeof member !== "function") return undefined;

  return async (...args) => Reflect.apply(member, target, args);
}

/**
 * Finds the purchases of the native shell: `__MOKU_NATIVE__` of version 1 with a `purchases` object
 * that has the functions `products`, `buy`, `records` and `finish`.
 *
 * @returns The shell, or `undefined` on a browser page, on a shell of another version and on a
 *   shell that lacks a member.
 * @example
 * ```ts
 * const shell = purchasesShell(); // undefined in the browser
 * await shell?.buy("crystals.100", "consumable"); // "purchased" once the player paid
 * ```
 */
export function purchasesShell(): PurchasesShell | undefined {
  const raw: unknown = Reflect.get(globalThis, "__MOKU_NATIVE__");

  if (field(raw, "version") !== 1) return undefined;

  const purchases = field(raw, "purchases");

  if (typeof purchases !== "object" || purchases === null) return undefined;

  // Gather the four members; the shell counts only when it has them all.
  const products = call(purchases, "products");
  const buy = call(purchases, "buy");
  const records = call(purchases, "records");
  const finish = call(purchases, "finish");

  if (products === undefined || buy === undefined) return undefined;
  if (records === undefined || finish === undefined) return undefined;

  return { target: purchases, products, buy, records, finish };
}

/**
 * Reads the answer of `products`: the entries with a string `id`; a price that is no string is
 * `null`.
 *
 * @param answer - What `products` resolved to.
 * @returns The products; empty for an answer that is no list.
 * @example
 * ```ts
 * productsOf([{ id: "no_ads", displayPrice: "€2.99" }, { id: 7 }]); // [{ store: "no_ads", displayPrice: "€2.99" }]
 * ```
 */
export function productsOf(answer: unknown): ShellProduct[] {
  if (!Array.isArray(answer)) return [];

  return answer.flatMap((entry: unknown) => {
    const store = field(entry, "id");
    const displayPrice = field(entry, "displayPrice");

    if (typeof store !== "string") return [];

    // eslint-disable-next-line unicorn/no-null -- a price the store did not give is `null` in the contract.
    return [{ store, displayPrice: typeof displayPrice === "string" ? displayPrice : null }];
  });
}

/**
 * Reads one record of `records`.
 *
 * @param entry - One entry of the answer.
 * @returns The record, or `undefined` when a field has the wrong type.
 * @example
 * ```ts
 * recordOf({ store: "no_ads", state: "purchased", transactionId: "GPA.1", since: 0, source: "store" }); // the record
 * ```
 */
function recordOf(entry: unknown): ShellRecord | undefined {
  const store = field(entry, "store");
  const state = field(entry, "state");
  const transactionId = field(entry, "transactionId");
  const since = field(entry, "since");
  const source = field(entry, "source");

  if (typeof store !== "string") return undefined;
  if (state !== "pending" && state !== "purchased") return undefined;
  if (transactionId !== null && typeof transactionId !== "string") return undefined;
  if (typeof since !== "number" || !Number.isFinite(since)) return undefined;
  if (source !== "store" && source !== "journal") return undefined;

  return { store, state, transactionId, since, source };
}

/**
 * Reads the answer of `records`: the records of the right shape; the others are skipped.
 *
 * @param answer - What `records` resolved to.
 * @returns The records.
 * @throws {TypeError} When the answer is no list: nothing can be read from it.
 */
export function recordsOf(answer: unknown): ShellRecord[] {
  if (!Array.isArray(answer)) {
    throw new TypeError(
      "[game] purchases: records() of the native shell answered no list.\n  Update @moku-labs/native: contract v1 answers an array."
    );
  }

  return answer.flatMap((entry: unknown) => recordOf(entry) ?? []);
}

/**
 * Reads the detail of `moku-native:purchase`.
 *
 * @param event - The window event.
 * @returns The purchase, or `undefined` when a field is missing or of the wrong type.
 * @example
 * ```ts
 * purchaseOf(new CustomEvent("moku-native:purchase", { detail: { store: "no_ads", transactionId: "GPA.1" } }));
 * // { store: "no_ads", transactionId: "GPA.1" }
 * ```
 */
export function purchaseOf(event: Event): ShellPurchase | undefined {
  const detail: unknown = "detail" in event ? event.detail : undefined;
  const store = field(detail, "store");
  const transactionId = field(detail, "transactionId");

  return typeof store === "string" && typeof transactionId === "string"
    ? { store, transactionId }
    : undefined;
}
