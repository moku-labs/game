/**
 * @file The deliveries of a provider: a paid transaction reaches the game once, from the shell's
 * `moku-native:purchase` event or from one read of `records()` on the first subscription, whichever
 * tells first. While nobody listens, deliveries wait in a queue for the next listener.
 */
import { type PurchasesCore, readRecords, type Subscription } from "./core";
import { PURCHASE_EVENT, purchaseOf, type ShellRecord } from "./shell";
import type { Delivery } from "./types";

/**
 * Delivers one paid transaction: to every listener, or to the queue while there is none. A store
 * id the table lacks, a transaction already delivered and one already finished are dropped.
 *
 * @param core - The state of the provider.
 * @param store - The store id of the purchase.
 * @param transactionId - The transaction.
 */
export function deliver(core: PurchasesCore, store: string, transactionId: string): void {
  const product = core.gameIds.get(store);

  if (
    product === undefined ||
    core.delivered.has(transactionId) ||
    core.finished.has(transactionId)
  ) {
    return;
  }

  const delivery: Delivery = { transactionId, product };

  core.delivered.add(transactionId);
  core.storeIds.set(transactionId, store);

  if (core.subscriptions.length === 0) {
    core.queue.push(delivery);

    return;
  }

  // A copy: a listener may subscribe or remove itself while it is called.
  for (const listener of core.subscriptions.map(subscription => subscription.listener)) {
    listener(delivery);
  }
}

/**
 * Delivers every paid record that has a transaction.
 *
 * @param core - The state of the provider.
 * @param records - The records of `records()`.
 */
export function deliverRecords(core: PurchasesCore, records: readonly ShellRecord[]): void {
  for (const { store, state, transactionId } of records) {
    if (state === "purchased" && transactionId !== null) deliver(core, store, transactionId);
  }
}

/**
 * Reads `records()` for the deliveries, unless a read is in flight or done. A failed read is asked
 * again by the next subscription.
 *
 * @param core - The state of the provider.
 */
function readFirst(core: PurchasesCore): void {
  if (core.firstRead !== "waiting" && core.firstRead !== "failed") return;

  core.firstRead = "reading";
  readRecords(core).then(
    records => {
      core.firstRead = "done";
      deliverRecords(core, records);
    },
    () => {
      if (core.firstRead === "reading") core.firstRead = "failed";
    }
  );
}

/**
 * Subscribes a listener: it gets the queue at once, in order, then every delivery. The first
 * subscription reads `records()` once.
 *
 * @param core - The state of the provider.
 * @param listener - Called once per paid transaction.
 * @returns The remover of this subscription only.
 */
export function subscribe(core: PurchasesCore, listener: (delivery: Delivery) => void): () => void {
  const subscription: Subscription = { listener };

  core.subscriptions.push(subscription);
  for (const delivery of core.queue.splice(0)) listener(delivery);
  readFirst(core);

  return () => {
    const index = core.subscriptions.indexOf(subscription);

    if (index !== -1) core.subscriptions.splice(index, 1);
  };
}

/**
 * Listens to the shell's `moku-native:purchase` for the life of the provider. Without a window to
 * listen on, events are not heard; `records()` still delivers.
 *
 * @param core - The state of the provider.
 */
export function listenToShell(core: PurchasesCore): void {
  if (typeof globalThis.addEventListener !== "function") return;

  globalThis.addEventListener(PURCHASE_EVENT, event => {
    const purchase = purchaseOf(event);

    if (purchase !== undefined) deliver(core, purchase.store, purchase.transactionId);
  });
}
