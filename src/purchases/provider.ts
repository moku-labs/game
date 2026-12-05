/**
 * @file `storePurchases`: the provider of the game's `purchases` plugin over the native shell's
 * store (Google Play on Android, the App Store on iOS). It checks the table on every platform, answers
 * `null` without a shell, and keeps one provider per shell, so one window listener and one set of
 * delivered transactions exist per page.
 */
import { createCore, safeWarn } from "./core";
import { listenToShell } from "./deliveries";
import { providerOf } from "./methods";
import { purchasesShell } from "./shell";
import { sameTable, validatePurchasesTable } from "./table";
import type { PurchasesProvider, PurchasesTable, StorePurchasesOptions } from "./types";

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

/** The provider made for one shell, with the table and the hold it was made with. */
type Made = {
  readonly provider: PurchasesProvider;
  readonly table: PurchasesTable;
  readonly holdMs: number;
};

/**
 * The key of the page's providers on `globalThis`. The registry lives with the page, not in this
 * module: the engine keeps no module-scope state, and two copies of the engine on one page (a dev
 * bundle next to a hot swap) still share one provider per shell.
 */
const PROVIDERS = Symbol.for("@moku-labs/game:purchases.providers");

/**
 * The providers of this page, keyed by the shell's `purchases` object: a second `storePurchases`
 * over the same shell answers the first provider, so the page has one window listener and one set
 * of delivered transactions.
 *
 * @returns The registry, made on the first call of the page.
 */
function providersOfPage(): WeakMap<object, Made> {
  const found: unknown = Reflect.get(globalThis, PROVIDERS);

  if (found instanceof WeakMap) return found as WeakMap<object, Made>;

  const providers = new WeakMap<object, Made>();

  Reflect.set(globalThis, PROVIDERS, providers);

  return providers;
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

/** The warning of a table with a `once` row; the detail names the game ids. */
const ONCE_NOT_READY =
  'purchases: kind "once" is not ready: an acknowledged purchase comes back after a relaunch and stays in pending()';

/**
 * Tells `warn` the game ids of the table's `once` rows. The shell's `records()` does not say
 * "acknowledged", and Google Play keeps listing an acknowledged purchase, so after a relaunch it is
 * delivered again and stays in `pending()` for good. Fixed before the first `once` product ships.
 *
 * @param table - The products table, already valid.
 * @param warn - The game's `warn`, if any.
 */
function warnOnceRows(table: PurchasesTable, warn: StorePurchasesOptions["warn"]): void {
  const ids = Object.entries(table)
    .filter(([, row]) => row.kind === "once")
    .map(([id]) => id);

  if (ids.length > 0) safeWarn(warn)(ONCE_NOT_READY, { ids });
}

/**
 * The provider of the game's `purchases` plugin over the native shell's store. It checks the table
 * first, on every platform, so a bad store id fails in browser dev too; then answers `null` where
 * there is no shell (a browser page, a shell without purchases), and the game falls back to its own
 * unavailable store. The shell's `moku-native:purchase` is listened to from here on. One provider
 * per shell: a second call with an equal table (and `holdMs` equal or left out) answers the same
 * provider, keeping the `now` and `warn` of the first call; another table throws. A `once` row is
 * told to `warn` on every call: that kind is not ready yet.
 *
 * @param table - The products table: game id → store id, kind and deprecated store ids.
 * @param options - The hold of a deferred purchase, its clock, and the `warn` of what is skipped.
 * @returns The provider, or `null` without a shell.
 * @throws {Error} When the table is invalid, `holdMs` is no finite number ≥ 0, or a provider of
 *   this shell was made with another table or hold.
 * @example
 * ```ts
 * import { storePurchases, type PurchasesTable } from "@moku-labs/game";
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
  // Refuse an invalid table or hold before touching the shell.
  const problems = validatePurchasesTable(table);

  if (problems.length > 0) throw invalidTable(problems);

  warnOnceRows(table, options.warn);

  const holdMs = options.holdMs ?? DEFAULT_HOLD_MS;

  if (!Number.isFinite(holdMs) || holdMs < 0) {
    throw new Error(
      "[game] purchases: holdMs must be a finite number of ms ≥ 0.\n  Leave it out for 24 h."
    );
  }

  // Without a shell there is no provider.
  const shell = purchasesShell();

  // eslint-disable-next-line unicorn/no-null -- `null` is the contract: the game writes `storePurchases(table) ?? unavailableStore`.
  if (shell === undefined) return null;

  // Reuse the page's provider for this shell, or refuse a different request.
  const made = providersOfPage();
  const before = made.get(shell.target);

  if (before !== undefined) {
    const isSameRequest =
      sameTable(before.table, table) && (options.holdMs ?? before.holdMs) === before.holdMs;

    if (isSameRequest) return before.provider;

    throw new Error(
      "[game] purchases: storePurchases was called again with another table.\n  Make one provider and share it."
    );
  }

  // Build the provider and start listening.
  const core = createCore(table, shell, {
    holdMs,
    now: options.now ?? Date.now,
    warn: safeWarn(options.warn)
  });
  const provider = providerOf(core);

  listenToShell(core);
  made.set(shell.target, { provider, table, holdMs });

  return provider;
}
