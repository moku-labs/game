/**
 * @file Purchases entry (subpath `./purchases`) — re-exports only: the in-app purchase provider over
 * the native shell (`__MOKU_NATIVE__.purchases`, contract v1), the products table and its check,
 * and the types of the contract. Not a plugin: the game keeps its own `purchases` plugin and takes
 * the provider from here, `storePurchases(table) ?? unavailableStore`. Runs anywhere: in the browser
 * `storePurchases` checks the table and answers `null`.
 */
export { DEFAULT_HOLD_MS, storePurchases } from "./purchases/provider";
export { STORE_ID_PATTERN, validatePurchasesTable } from "./purchases/table";
export type {
  Delivery,
  ProductId,
  ProductKind,
  PurchaseAnswer,
  PurchasesProvider,
  PurchasesTable,
  StoreProduct,
  StorePurchasesOptions
} from "./purchases/types";
