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

/** The settings of one provider, resolved from the options of `storePurchases`. */
export type CoreSettings = {
  /** How long a journal record of a deferred purchase stays pending. */
  readonly holdMs: number;
  /** The clock of the hold. */
  readonly now: () => number;
  /** Where the provider tells what it skipped; never throws. */
  readonly warn: (message: string, detail?: unknown) => void;
};

/** The state of one provider. Every method of the provider reads and writes it. */
export type PurchasesCore = CoreSettings & {
  /** The products table, valid. */
  readonly table: PurchasesTable;
  /** The game id of each store id of the table, its former store ids included. */
  readonly gameIds: ReadonlyMap<string, ProductId>;
  /** The shell, contract v1. */
  readonly shell: PurchasesShell;
  /** The listeners of `onDelivered`, in the order they subscribed. */
  readonly subscriptions: Subscription[];
  /** The deliveries no listener took yet, in order: nobody listened, or every listener threw. */
  readonly queue: Delivery[];
  /** The transactions a listener took. */
  readonly delivered: Set<string>;
  /** The transactions this provider finished. */
  readonly finished: Set<string>;
  /** The store id of each transaction the provider has seen, from a delivery or from `records()`. */
  readonly storeIds: Map<string, string>;
  /** The finishes in flight, so two finishes of one transaction share one shell call. */
  readonly finishing: Map<string, Promise<void>>;
  /** The latest time each game id was seen paid: the arrival of a delivery or the `since` of a paid record. */
  readonly paidAt: Map<ProductId, number>;
  /** The store ids the table lacks that were told to `warn` already. */
  readonly unknown: Set<string>;
  /** What `pending()` answered last. */
  pending: readonly ProductId[];
  /** Where the read of `records()` on the first subscription stands. */
  firstRead: FirstRead;
};

/**
 * Wraps the game's `warn` so that a logger that throws never stops a purchase.
 *
 * @param warn - The `warn` of the options, if any.
 * @returns A `warn` that never throws.
 * @example
 * ```ts
 * safeWarn(() => { throw new Error("log full"); })("purchases: store id not in the table"); // nothing thrown
 * ```
 */
export function safeWarn(
  warn: ((message: string, detail?: unknown) => void) | undefined
): (message: string, detail?: unknown) => void {
  return (message, detail) => {
    try {
      warn?.(message, detail);
    } catch {
      // A logger that throws is the game's bug; the purchase goes on.
    }
  };
}

/**
 * Creates the state of one provider.
 *
 * @param table - The products table, valid.
 * @param shell - The shell.
 * @param settings - The hold, its clock and the `warn` that never throws.
 * @returns The state, with nothing seen yet.
 * @example
 * ```ts
 * const table = { starter: { store: "offer.starter.v2", kind: "once", formerly: ["offer.starter"] } } as const;
 * const core = createCore(table, shell, { holdMs: DEFAULT_HOLD_MS, now: Date.now, warn: safeWarn(undefined) });
 * core.gameIds.get("offer.starter"); // "starter"
 * ```
 */
export function createCore(
  table: PurchasesTable,
  shell: PurchasesShell,
  settings: CoreSettings
): PurchasesCore {
  const gameIds = new Map(
    Object.entries(table).flatMap(([id, row]) =>
      [row.store, ...(row.formerly ?? [])].map(store => [store, id] as const)
    )
  );

  return {
    ...settings,
    table,
    gameIds,
    shell,
    subscriptions: [],
    queue: [],
    delivered: new Set(),
    finished: new Set(),
    storeIds: new Map(),
    finishing: new Map(),
    paidAt: new Map(),
    unknown: new Set(),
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
 * @example
 * ```ts
 * rowOf(core, "c100"); // { store: "crystals.100", kind: "consumable" }
 * rowOf(core, "toString"); // undefined
 * ```
 */
export function rowOf(
  core: PurchasesCore,
  id: ProductId
): { store: string; kind: ProductKind } | undefined {
  return Object.hasOwn(core.table, id) ? core.table[id] : undefined;
}

/**
 * The game id of a store id the shell told about: its row's store id or a former one. A store id
 * the table lacks is told to `warn` once per provider: an unfinished paid purchase under it is
 * refunded by Google Play after 3 days and kept forever by the App Store.
 *
 * @param core - The state of the provider.
 * @param store - The store id.
 * @param transactionId - The transaction it came with, for the warning.
 * @returns The game id, or `undefined` for a store id the table lacks.
 * @example
 * ```ts
 * gameIdOf(core, "offer.starter", "GPA.1"); // "starter", through its row's `formerly`
 * gameIdOf(core, "crystals.999", "GPA.2"); // undefined, and warns "purchases: store id not in the table" once
 * ```
 */
export function gameIdOf(
  core: PurchasesCore,
  store: string,
  transactionId: string | null
): ProductId | undefined {
  const id = core.gameIds.get(store);

  if (id === undefined && !core.unknown.has(store)) {
    core.unknown.add(store);
    core.warn("purchases: store id not in the table", { store, transactionId });
  }

  return id;
}

/**
 * Remembers that a game id was seen paid at a time, keeping the latest.
 *
 * @param core - The state of the provider.
 * @param id - The game id.
 * @param at - The arrival of a delivery, or the `since` of a paid record.
 * @example
 * ```ts
 * notePaid(core, "noAds", core.now()); // a journal record of noAds from before now leaves pending()
 * ```
 */
export function notePaid(core: PurchasesCore, id: ProductId, at: number): void {
  const seen = core.paidAt.get(id);

  if (seen === undefined || at > seen) core.paidAt.set(id, at);
}

/**
 * The kind of a transaction the provider has seen: the kind of its store id's row.
 *
 * @param core - The state of the provider.
 * @param transactionId - The transaction.
 * @returns The kind, or `undefined` while its store id is unknown.
 * @example
 * ```ts
 * kindOf(core, "GPA.0001"); // "once" once a delivery or a record of no_ads named it
 * ```
 */
export function kindOf(core: PurchasesCore, transactionId: string): ProductKind | undefined {
  const store = core.storeIds.get(transactionId);
  const id = store === undefined ? undefined : core.gameIds.get(store);

  return id === undefined ? undefined : rowOf(core, id)?.kind;
}

/**
 * Asks the shell for its records and remembers, for every record of the table, the store id of its
 * transaction (so `finish` knows its kind) and when its product was seen paid. A store id the table
 * lacks is told to `warn`.
 *
 * @param core - The state of the provider.
 * @returns The records of the right shape; rejects when the shell rejects, throws or answers no
 *   list.
 * @example
 * ```ts
 * const records = await readRecords(core); // and kindOf(core, transactionId) knows each of them now
 * ```
 */
export async function readRecords(core: PurchasesCore): Promise<ShellRecord[]> {
  const records = recordsOf(await core.shell.records());

  for (const { store, state, transactionId, since } of records) {
    const id = gameIdOf(core, store, transactionId);

    if (id !== undefined) {
      if (transactionId !== null) core.storeIds.set(transactionId, store);
      if (state === "purchased") notePaid(core, id, since);
    }
  }

  return records;
}
