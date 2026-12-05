/**
 * @file `storePurchases`: the provider of the game's `purchases` plugin over the native shell's
 * store (Google Play on Android, the App Store on iOS). It checks the table on every platform, answers
 * `null` without a shell, and speaks game ids to the game and store ids to the shell.
 */
import { createCore, kindOf, type PurchasesCore, readRecords, rowOf } from "./core";
import { deliverRecords, listenToShell, subscribe } from "./deliveries";
import { productsOf, purchasesShell, type ShellRecord } from "./shell";
import { validatePurchasesTable } from "./table";
import type {
  ProductId,
  PurchaseAnswer,
  PurchasesProvider,
  PurchasesTable,
  StoreProduct,
  StorePurchasesOptions
} from "./types";

/**
 * How long a journal record of a deferred purchase (iOS Ask to Buy) keeps its product pending: 24 h.
 * A parent who answers later still pays; the delivery then comes as any other.
 *
 * @example
 * ```ts
 * storePurchases(table, { holdMs: DEFAULT_HOLD_MS / 2 }); // a deferred purchase frees the shop after 12 h
 * ```
 */
export const DEFAULT_HOLD_MS = 24 * 60 * 60 * 1000;

/**
 * The store's products for the game ids the table has, under game ids.
 *
 * @param core - The state of the provider.
 * @param ids - Game ids.
 * @returns The products the store knows; `[]` when the shell rejects or throws.
 */
async function products(
  core: PurchasesCore,
  ids: readonly ProductId[]
): Promise<readonly StoreProduct[]> {
  const storeIds = ids.flatMap(id => rowOf(core, id)?.store ?? []);

  if (storeIds.length === 0) return [];

  try {
    return productsOf(await core.shell.products(storeIds)).flatMap(({ store, displayPrice }) => {
      const id = core.gameIds.get(store);

      return id === undefined ? [] : [{ id, displayPrice }];
    });
  } catch {
    return [];
  }
}

/**
 * Starts a purchase of a game id. `confirmed` is called once the store took it, before the answer.
 *
 * @param core - The state of the provider.
 * @param id - The game id.
 * @param confirmed - Called once the store took the purchase.
 * @returns The answer; `"failed"` for an id the table lacks and for a shell that rejects or throws.
 */
async function buy(
  core: PurchasesCore,
  id: ProductId,
  confirmed: () => void
): Promise<PurchaseAnswer> {
  const row = rowOf(core, id);

  if (row === undefined) return "failed";

  let answer: unknown;

  try {
    answer = await core.shell.buy(row.store, row.kind);
  } catch {
    return "failed";
  }

  switch (answer) {
    case "purchased": {
      confirmed();

      return "started";
    }
    case "pending": {
      confirmed();

      return "deferred";
    }
    case "cancelled": {
      return "cancelled";
    }
    default: {
      return "failed";
    }
  }
}

/**
 * Whether a record keeps its product pending. A pending record does, unless it is a journal record
 * older than the hold: the store's own pending records never expire. A paid record does until this
 * provider finished it; one without a transaction is malformed.
 *
 * @param core - The state of the provider.
 * @param record - A record of `records()`.
 * @returns True while the product is pending.
 */
function keeps(core: PurchasesCore, record: ShellRecord): boolean {
  if (record.state === "pending") {
    return record.source !== "journal" || core.now() - record.since < core.holdMs;
  }

  return record.transactionId !== null && !core.finished.has(record.transactionId);
}

/**
 * The game ids with a purchase in flight or paid and not finished: unique, in table order. A read
 * that succeeds after the first subscription's read failed feeds the deliveries too.
 *
 * @param core - The state of the provider.
 * @returns The game ids; the last list when the shell rejects, throws or answers no list.
 */
async function pending(core: PurchasesCore): Promise<readonly ProductId[]> {
  let records: ShellRecord[];

  try {
    records = await readRecords(core);
  } catch {
    return core.pending;
  }

  if (core.firstRead === "failed") {
    core.firstRead = "done";
    deliverRecords(core, records);
  }

  const kept = new Set(records.filter(record => keeps(core, record)).map(record => record.store));

  core.pending = Object.entries(core.table).flatMap(([id, row]) => (kept.has(row.store) ? id : []));

  return core.pending;
}

/**
 * Finishes one transaction with the shell, once its kind is known.
 *
 * @param core - The state of the provider.
 * @param transactionId - The transaction.
 * @returns Resolves once the shell took it, or without the shell for a transaction nobody knows.
 */
async function finishOnce(core: PurchasesCore, transactionId: string): Promise<void> {
  let kind = kindOf(core, transactionId);

  if (kind === undefined) {
    await readRecords(core);
    kind = kindOf(core, transactionId);
  }

  if (kind === undefined) return;

  await core.shell.finish(transactionId, kind);
  core.finished.add(transactionId);
}

/**
 * Finishes a transaction: at most one shell call in flight per transaction, none after it succeeded.
 *
 * @param core - The state of the provider.
 * @param transactionId - The transaction.
 * @returns Rejects when the shell refused, so the game retries.
 */
function finish(core: PurchasesCore, transactionId: string): Promise<void> {
  if (core.finished.has(transactionId)) return Promise.resolve();

  const running = core.finishing.get(transactionId);

  if (running !== undefined) return running;

  const finishing = finishOnce(core, transactionId).finally(() => {
    core.finishing.delete(transactionId);
  });

  core.finishing.set(transactionId, finishing);

  return finishing;
}

/**
 * Builds the error of an invalid table: the house format, one indented line per problem.
 *
 * @param problems - The lines of `validatePurchasesTable`.
 * @returns The error.
 * @example
 * ```ts
 * invalidTable(['vip: the store id "passVip" has an uppercase letter; store ids are lowercase.']).message;
 * // '[game] purchases: the products table is invalid.\n  vip: the store id "passVip" has …'
 * ```
 */
function invalidTable(problems: readonly string[]): Error {
  const lines = problems.map(problem => `  ${problem}`).join("\n");

  return new Error(`[game] purchases: the products table is invalid.\n${lines}`);
}

/**
 * The provider of the game's `purchases` plugin over the native shell's store. It checks the table
 * first, on every platform, so a bad store id fails in browser dev too; then answers `null` where
 * there is no shell (a browser page, a shell without purchases), and the game falls back to its own
 * unavailable store. The shell's `moku-native:purchase` is listened to from here on.
 *
 * @param table - The products table: game id → store id and kind.
 * @param options - The hold of a deferred purchase and its clock.
 * @returns The provider, or `null` without a shell.
 * @throws {Error} When the table is invalid, or `holdMs` is no finite number ≥ 0.
 * @example
 * ```ts
 * import { storePurchases, type PurchasesTable } from "@moku-labs/game/purchases";
 *
 * const table = { c100: { store: "crystals.100", kind: "consumable" } } satisfies PurchasesTable;
 * const provider = storePurchases(table) ?? unavailableStore; // null in the browser
 * provider.onDelivered(delivery => grant(delivery.product)); // c100, never crystals.100
 * ```
 */
export function storePurchases(
  table: PurchasesTable,
  options: StorePurchasesOptions = {}
): PurchasesProvider | null {
  const problems = validatePurchasesTable(table);

  if (problems.length > 0) throw invalidTable(problems);

  const holdMs = options.holdMs ?? DEFAULT_HOLD_MS;

  if (!Number.isFinite(holdMs) || holdMs < 0) {
    throw new Error(
      "[game] purchases: holdMs must be a finite number of ms ≥ 0.\n  Leave it out for 24 h."
    );
  }

  const shell = purchasesShell();

  // eslint-disable-next-line unicorn/no-null -- `null` is the contract: the game writes `storePurchases(table) ?? unavailableStore`.
  if (shell === undefined) return null;

  const core = createCore(table, shell, holdMs, options.now ?? Date.now);

  listenToShell(core);

  return {
    products: ids => products(core, ids),
    buy: (id, confirmed) => buy(core, id, confirmed),
    pending: () => pending(core),
    onDelivered: listener => subscribe(core, listener),
    finish: transactionId => finish(core, transactionId)
  };
}
