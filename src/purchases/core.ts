/**
 * @file What one provider of `storePurchases` holds: the table and its index by store id, the shell,
 * the hold, and the transactions it has seen, delivered and finished. Plain data and the lookups
 * every method of the provider shares.
 */
import { type PurchasesShell, recordsOf, type ShellRecord } from "./shell";
import type { Delivery, ProductId, ProductKind, PurchasesTable } from "./types";

/** One subscription of `onDelivered`: an object of its own, so the same function may subscribe twice. */
export type Subscription = { readonly listener: (delivery: Delivery) => void };

/**
 * The read of `records()` on the first subscription: not asked yet, in flight, failed (asked again
 * on the next subscription and fed by the next `pending()` that succeeds), or done.
 */
export type FirstRead = "waiting" | "reading" | "failed" | "done";

/** The state of one provider. Every method of the provider reads and writes it. */
export type PurchasesCore = {
  /** The products table, valid. */
  readonly table: PurchasesTable;
  /** The game id of each store id of the table. */
  readonly gameIds: ReadonlyMap<string, ProductId>;
  /** The shell, contract v1. */
  readonly shell: PurchasesShell;
  /** How long a journal record of a deferred purchase stays pending. */
  readonly holdMs: number;
  /** The clock of the hold. */
  readonly now: () => number;
  /** The listeners of `onDelivered`, in the order they subscribed. */
  readonly subscriptions: Subscription[];
  /** The deliveries that came while nobody listened, in order. */
  readonly queue: Delivery[];
  /** The transactions delivered by this provider. */
  readonly delivered: Set<string>;
  /** The transactions this provider finished. */
  readonly finished: Set<string>;
  /** The store id of each transaction the provider has seen, from a delivery or from `records()`. */
  readonly storeIds: Map<string, string>;
  /** The finishes in flight, so two finishes of one transaction share one shell call. */
  readonly finishing: Map<string, Promise<void>>;
  /** What `pending()` answered last. */
  pending: readonly ProductId[];
  /** Where the read of `records()` on the first subscription stands. */
  firstRead: FirstRead;
};

/**
 * Creates the state of one provider.
 *
 * @param table - The products table, valid.
 * @param shell - The shell.
 * @param holdMs - The hold of a journal record.
 * @param now - The clock of the hold.
 * @returns The state, with nothing seen yet.
 * @example
 * ```ts
 * const core = createCore({ c100: { store: "crystals.100", kind: "consumable" } }, shell, DEFAULT_HOLD_MS, Date.now);
 * core.gameIds.get("crystals.100"); // "c100"
 * ```
 */
export function createCore(
  table: PurchasesTable,
  shell: PurchasesShell,
  holdMs: number,
  now: () => number
): PurchasesCore {
  return {
    table,
    gameIds: new Map(Object.entries(table).map(([id, row]) => [row.store, id])),
    shell,
    holdMs,
    now,
    subscriptions: [],
    queue: [],
    delivered: new Set(),
    finished: new Set(),
    storeIds: new Map(),
    finishing: new Map(),
    pending: [],
    firstRead: "waiting"
  };
}

/**
 * The row of a game id: only an own key of the table, so `"toString"` is no product.
 *
 * @param core - The state of the provider.
 * @param id - The game id.
 * @returns The row, or `undefined` for an id the table lacks.
 */
export function rowOf(
  core: PurchasesCore,
  id: ProductId
): { store: string; kind: ProductKind } | undefined {
  return Object.hasOwn(core.table, id) ? core.table[id] : undefined;
}

/**
 * The kind of a transaction the provider has seen: the kind of its store id's row.
 *
 * @param core - The state of the provider.
 * @param transactionId - The transaction.
 * @returns The kind, or `undefined` while its store id is unknown.
 */
export function kindOf(core: PurchasesCore, transactionId: string): ProductKind | undefined {
  const store = core.storeIds.get(transactionId);
  const id = store === undefined ? undefined : core.gameIds.get(store);

  return id === undefined ? undefined : rowOf(core, id)?.kind;
}

/**
 * Asks the shell for its records and remembers the store id of every transaction of the table in
 * them, so `finish` knows its kind.
 *
 * @param core - The state of the provider.
 * @returns The records of the right shape; rejects when the shell rejects, throws or answers no
 *   list.
 */
export async function readRecords(core: PurchasesCore): Promise<ShellRecord[]> {
  const records = recordsOf(await core.shell.records());

  for (const { store, transactionId } of records) {
    if (transactionId !== null && core.gameIds.has(store)) core.storeIds.set(transactionId, store);
  }

  return records;
}
