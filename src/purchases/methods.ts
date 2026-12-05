/**
 * @file The methods of one provider of `storePurchases`, over its state: `products`, `buy`,
 * `pending` and `finish` speak game ids to the game and store ids to the shell. `onDelivered` is in
 * `deliveries.ts`.
 */
import { kindOf, type PurchasesCore, readRecords, rowOf } from "./core";
import { deliverRecords, subscribe } from "./deliveries";
import { productsOf, type ShellRecord } from "./shell";
import type { ProductId, PurchaseAnswer, PurchasesProvider, StoreProduct } from "./types";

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
 * No timeout: the store sheet waits for the player.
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
 * Whether a journal record of a deferred purchase still holds its product. It does for `holdMs`
 * from its `since`, either way: a `since` more than `holdMs` ahead of the clock (a clock set back)
 * expires too. It stops as soon as the provider saw its product paid at or after its `since`: the
 * purchase arrived, whether or not native deleted the journal record.
 *
 * @param core - The state of the provider.
 * @param record - A pending record of the shell's journal.
 * @returns True while the product is held.
 */
function holds(core: PurchasesCore, record: ShellRecord): boolean {
  const age = core.now() - record.since;
  const id = core.gameIds.get(record.store);
  const paidAt = id === undefined ? undefined : core.paidAt.get(id);

  return (
    age < core.holdMs && age >= -core.holdMs && (paidAt === undefined || paidAt < record.since)
  );
}

/**
 * Whether a record keeps its product pending. A pending record does, unless it is a journal record
 * that no longer holds: the store's own pending records never expire. A paid record does until this
 * provider finished it; one without a transaction is malformed.
 *
 * @param core - The state of the provider.
 * @param record - A record of `records()`.
 * @returns True while the product is pending.
 */
function keeps(core: PurchasesCore, record: ShellRecord): boolean {
  if (record.state === "pending") return record.source !== "journal" || holds(core, record);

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

  const kept = new Set(
    records.flatMap(record => (keeps(core, record) ? (core.gameIds.get(record.store) ?? []) : []))
  );

  core.pending = Object.keys(core.table).filter(id => kept.has(id));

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
 * The provider over one state: every method of the contract, bound to it.
 *
 * @param core - The state of the provider.
 * @returns The provider the game's `purchases` plugin takes.
 * @example
 * ```ts
 * const provider = providerOf(createCore(table, shell, settings));
 * await provider.pending(); // the game ids in flight or paid and not finished
 * ```
 */
export function providerOf(core: PurchasesCore): PurchasesProvider {
  return {
    products: ids => products(core, ids),
    buy: (id, confirmed) => buy(core, id, confirmed),
    pending: () => pending(core),
    onDelivered: listener => subscribe(core, listener),
    finish: transactionId => finish(core, transactionId)
  };
}
