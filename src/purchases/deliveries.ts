/**
 * @file The deliveries of a provider: a paid transaction reaches the game once, from the shell's
 * `moku-native:purchase` event or from one read of `records()` on the first subscription, whichever
 * tells first. A delivery waits in a queue until a listener took it: while nobody listens, or when
 * every listener threw on it. A listener that throws never silences the others.
 */
import { gameIdOf, notePaid, type PurchasesCore, readRecords, type Subscription } from "./core";
import { PURCHASE_EVENT, purchaseOf, type ShellRecord } from "./shell";
import type { Delivery } from "./types";

/**
 * Hands one queued delivery to listeners, each call caught: a throw goes to `warn` and the next
 * listener is still called. When at least one listener returned, the delivery leaves the queue and
 * counts as delivered; when every listener threw, it stays where it is for the next subscriber.
 *
 * @param core - The state of the provider.
 * @param subscriptions - The listeners, a copy: a listener may subscribe or remove itself.
 * @param delivery - The delivery, in the queue.
 * @returns True when a listener took it.
 */
function hand(
  core: PurchasesCore,
  subscriptions: readonly Subscription[],
  delivery: Delivery
): boolean {
  let taken = false;

  for (const { listener } of subscriptions) {
    try {
      listener(delivery);
      taken = true;
    } catch (error) {
      core.warn("purchases: an onDelivered listener threw", { delivery, error });
    }
  }

  if (!taken) return false;

  const index = core.queue.indexOf(delivery);

  // A listener that subscribed another while it was called may have handed it over already.
  if (index !== -1) core.queue.splice(index, 1);
  core.delivered.add(delivery.transactionId);

  return true;
}

/**
 * Delivers one paid transaction: queued, then handed to every listener. A store id the table lacks
 * (told to `warn`), a transaction already delivered, finished or waiting in the queue is dropped.
 *
 * @param core - The state of the provider.
 * @param store - The store id of the purchase, or a former one of its row.
 * @param transactionId - The transaction.
 * @param at - When it was seen paid: the arrival of the event, the `since` of a record.
 * @example
 * ```ts
 * deliver(core, "no_ads", "GPA.0001", core.now()); // every listener gets { transactionId: "GPA.0001", product: "noAds" }
 * ```
 */
export function deliver(
  core: PurchasesCore,
  store: string,
  transactionId: string,
  at: number
): void {
  const product = gameIdOf(core, store, transactionId);

  if (product === undefined) return;

  notePaid(core, product, at);

  if (
    core.delivered.has(transactionId) ||
    core.finished.has(transactionId) ||
    core.queue.some(queued => queued.transactionId === transactionId)
  ) {
    return;
  }

  const delivery: Delivery = { transactionId, product };

  core.storeIds.set(transactionId, store);
  core.queue.push(delivery);
  if (core.subscriptions.length > 0) hand(core, [...core.subscriptions], delivery);
}

/**
 * Delivers every paid record that has a transaction.
 *
 * @param core - The state of the provider.
 * @param records - The records of `records()`.
 * @example
 * ```ts
 * deliverRecords(core, await readRecords(core)); // each paid transaction once
 * ```
 */
export function deliverRecords(core: PurchasesCore, records: readonly ShellRecord[]): void {
  for (const { store, state, transactionId, since } of records) {
    if (state === "purchased" && transactionId !== null) deliver(core, store, transactionId, since);
  }
}

/**
 * Reads `records()` for the deliveries, unless a read is in flight or done. A failed read is asked
 * again by the next subscription. The catch is around the read and the deliveries both: nothing of
 * it rejects unhandled.
 *
 * @param core - The state of the provider.
 * @returns Resolves once the read and its deliveries are over; never rejects.
 */
async function readFirst(core: PurchasesCore): Promise<void> {
  if (core.firstRead !== "waiting" && core.firstRead !== "failed") return;

  core.firstRead = "reading";

  try {
    const records = await readRecords(core);

    core.firstRead = "done";
    deliverRecords(core, records);
  } catch (error) {
    if (core.firstRead === "reading") core.firstRead = "failed";
    core.warn("purchases: the first records() read failed", { error });
  }
}

/**
 * Subscribes a listener: it gets the queue at once, one delivery at a time and in order, then every
 * delivery. The first subscription reads `records()` once.
 *
 * @param core - The state of the provider.
 * @param listener - Called once per paid transaction.
 * @returns The remover of this subscription only.
 * @example
 * ```ts
 * const stop = subscribe(core, delivery => grant(delivery.product));
 * stop(); // the other listeners still get every delivery
 * ```
 */
export function subscribe(core: PurchasesCore, listener: (delivery: Delivery) => void): () => void {
  const subscription: Subscription = { listener };

  core.subscriptions.push(subscription);

  // One delivery at a time, in order: one this listener threw on stays where it is.
  let next = 0;

  for (let delivery = core.queue[next]; delivery !== undefined; delivery = core.queue[next]) {
    if (!hand(core, [subscription], delivery)) next += 1;
  }
  void readFirst(core);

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
 * @example
 * ```ts
 * listenToShell(core); // once per shell: storePurchases keeps one provider per shell
 * ```
 */
export function listenToShell(core: PurchasesCore): void {
  if (typeof globalThis.addEventListener !== "function") return;

  globalThis.addEventListener(PURCHASE_EVENT, event => {
    const purchase = purchaseOf(event);

    if (purchase !== undefined) deliver(core, purchase.store, purchase.transactionId, core.now());
  });
}
