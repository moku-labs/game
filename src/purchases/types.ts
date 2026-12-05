/**
 * @file The public types of the purchases of `@moku-labs/game`: the products table a game writes,
 * and the provider its own `purchases` plugin takes. The provider is the game's type plus the `"deferred"`
 * answer and the optional `restore`.
 */

/**
 * The id a game gives a product: the key of its products table. The store id stays in the table.
 *
 * @example
 * ```ts
 * const id: ProductId = "c100"; // the table maps it to the store id "crystals.100"
 * ```
 */
// eslint-disable-next-line sonarjs/redundant-type-aliases -- the contract names the game's id apart from a store id.
export type ProductId = string;

/**
 * What the store tells about one product, under the game's id. `displayPrice` is the store's own
 * localized text (`"€1.99"`), or `null` when the store gave none.
 *
 * @example
 * ```ts
 * const [product]: readonly StoreProduct[] = await provider.products(["c100"]);
 * shop.price(product?.displayPrice ?? "—"); // "€1.99", in the player's currency
 * ```
 */
export type StoreProduct = { id: ProductId; displayPrice: string | null };

/**
 * A purchase the store says is paid, under the game's id. The game grants it, then calls
 * `finish(transactionId)` once the grant is saved.
 *
 * @example
 * ```ts
 * provider.onDelivered((delivery: Delivery) => grant(delivery.product, delivery.transactionId));
 * ```
 */
export type Delivery = { transactionId: string; product: ProductId };

/**
 * What `buy` answers. `"started"`: paid, a delivery follows. `"deferred"`: waiting for someone
 * else (Ask to Buy, a pending card), a delivery may follow later. `"cancelled"`: the player closed
 * the sheet. `"failed"`: the store or the shell refused.
 *
 * @example
 * ```ts
 * const answer: PurchaseAnswer = await provider.buy("c100", () => shop.waiting("c100"));
 * if (answer === "deferred") shop.say("Waiting for approval"); // not delivered yet
 * ```
 */
export type PurchaseAnswer = "started" | "deferred" | "cancelled" | "failed";

/**
 * How a product is used up. `"consumable"`: bought again and again (crystals). `"once"`: bought
 * once and kept (no ads, a level pack).
 *
 * @example
 * ```ts
 * const kind: ProductKind = "once"; // Android acknowledges it instead of consuming it
 * ```
 */
export type ProductKind = "consumable" | "once";

/**
 * The products table of a game: game id → the store id (the same in both stores), the kind, and
 * the store ids the product had before (`deprecated`). A product whose store id changed keeps the old
 * one in `deprecated` instead of losing it: a purchase made under the old id still reaches the game
 * under its game id and is finished with the row's kind. Checked by `validatePurchasesTable`;
 * `storePurchases` refuses an invalid one.
 *
 * @example
 * ```ts
 * const table = {
 *   c100: { store: "crystals.100", kind: "consumable" },
 *   starter: { store: "offer.starter.v2", kind: "once", deprecated: ["offer.starter"] }
 * } satisfies PurchasesTable;
 * ```
 */
export type PurchasesTable = Readonly<
  Record<ProductId, { store: string; kind: ProductKind; deprecated?: readonly string[] }>
>;

/**
 * The provider the game's `purchases` plugin takes: the store behind the game's ids. Every method
 * answers under game ids; store ids never reach the game.
 *
 * @example
 * ```ts
 * const provider: PurchasesProvider = storePurchases(table) ?? unavailableStore;
 * provider.onDelivered(delivery => grant(delivery));
 * await provider.buy("c100", () => shop.waiting("c100")); // "started"
 * ```
 */
export type PurchasesProvider = {
  /**
   * The store's products for these game ids. Ids the table lacks and products the store does not
   * know are left out; a store that cannot answer gives `[]`.
   *
   * @param ids - Game ids.
   * @returns The products the store knows, under game ids.
   * @example
   * ```ts
   * await provider.products(["c100", "noAds"]); // [{ id: "c100", displayPrice: "€1.99" }, …]
   * ```
   */
  products(ids: readonly ProductId[]): Promise<readonly StoreProduct[]>;
  /**
   * Subscribes to a change of the store's products (prices, availability). Optional: slice 0 sets
   * none.
   *
   * @param listener - Called on every change.
   * @returns The remover of this listener.
   * @example
   * ```ts
   * const stop = provider.onProductsChanged?.(() => void shop.refresh());
   * ```
   */
  onProductsChanged?(listener: () => void): () => void;
  /**
   * Starts a purchase. `confirmed` is called at most once, when the store took the purchase
   * (`"started"` and `"deferred"`), before the answer resolves. There is no timeout: the store
   * sheet waits for the player as long as the player takes, and a timeout would answer `"failed"`
   * for a payment that may still complete.
   *
   * @param id - The game id.
   * @param confirmed - Called once the store took the purchase.
   * @returns The answer; never rejects for a store or shell error.
   * @example
   * ```ts
   * const answer = await provider.buy("noAds", () => shop.waiting("noAds"));
   * if (answer === "failed") shop.say("The store is not available"); // id unknown, or the store refused
   * ```
   */
  buy(id: ProductId, confirmed: () => void): Promise<PurchaseAnswer>;
  /**
   * The game ids with a purchase in flight or paid and not finished: the shop shows them as busy
   * and does not sell them again. Unique, in table order; never rejects.
   *
   * @returns The game ids.
   * @example
   * ```ts
   * const busy = await provider.pending(); // ["noAds"] while Ask to Buy waits for a parent
   * ```
   */
  pending(): Promise<readonly ProductId[]>;
  /**
   * Subscribes to paid purchases. Deliveries that came while nobody listened go to the next
   * listener, in order. Delivery is at least once: a delivery comes again when every listener threw
   * on it (it stays queued for the next listener) and after a relaunch (the delivered set lives in
   * memory only), so the game grants by `transactionId` and keeps the ids it granted in its save. A
   * listener that throws does not stop the others.
   *
   * @param listener - Called once per paid transaction.
   * @returns The remover of this listener.
   * @example
   * ```ts
   * const stop = provider.onDelivered(delivery => {
   *   grant(delivery.product);
   *   void provider.finish(delivery.transactionId);
   * });
   * ```
   */
  onDelivered(listener: (delivery: Delivery) => void): () => void;
  /**
   * Tells the store the game granted a transaction (Android consumes or acknowledges it, iOS
   * finishes it). Rejects when the store refused: the game retries later.
   *
   * @param transactionId - The transaction of a delivery.
   * @returns Resolves once the store took it, or at once for a transaction nobody knows.
   * @example
   * ```ts
   * await provider.finish("GPA.3301-2217-1234-56789"); // no longer in pending()
   * ```
   */
  finish(transactionId: string): Promise<void>;
  /**
   * Asks the store for the purchases of this account again (a new phone). Optional: slice 0 sets
   * none.
   *
   * @returns How many purchases the store restored.
   * @example
   * ```ts
   * const restored = (await provider.restore?.()) ?? 0;
   * ```
   */
  restore?(): Promise<number>;
};

/**
 * Options of `storePurchases`. `holdMs`: how long a journal record of a deferred purchase (iOS Ask
 * to Buy) stays pending, 24 h by default. `now`: the clock of that hold, `Date.now` by default.
 * `warn`: where the provider tells what it skipped (a listener that threw, a store id the table
 * lacks), a no-op by default; every message starts with `purchases: `.
 *
 * @example
 * ```ts
 * const options: StorePurchasesOptions = {
 *   holdMs: 60 * 60 * 1000, // a deferred purchase frees the shop after 1 h
 *   warn: (message, detail) => ctx.log.warn(message, detail) // "purchases: store id not in the table"
 * };
 * ```
 */
export type StorePurchasesOptions = {
  /** How long a journal record of a deferred purchase stays pending, in ms; 24 h by default. */
  holdMs?: number;
  /** The clock of the hold, in ms; `Date.now` by default. */
  now?: () => number;
  /** Where the provider tells what it skipped; a no-op by default. */
  warn?: (message: string, detail?: unknown) => void;
};
