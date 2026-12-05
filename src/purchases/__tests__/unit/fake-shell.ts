/* eslint-disable unicorn/no-null -- the shell's records are JSON: a transaction the store has not given yet is `null`. */
/**
 * @file The fake native shell of the purchases tests: `__MOKU_NATIVE__.purchases` of contract v1
 * on `globalThis`, a window that dispatches `moku-native:purchase`, and the table the tests sell.
 * Every stub goes away with `vi.unstubAllGlobals()` in the test's `afterEach`.
 */
import { type Mock, vi } from "vitest";
import type { PurchasesTable } from "../../types";

/** The four members of the fake shell, each a mock the test reads and reprograms. */
export type FakeShell = {
  /** `products(storeIds)`. */
  products: Mock<(storeIds: string[]) => Promise<unknown>>;
  /** `buy(storeId, kind)`. */
  buy: Mock<(storeId: string, kind: string) => Promise<unknown>>;
  /** `records()`. */
  records: Mock<() => Promise<unknown>>;
  /** `finish(transactionId, kind)`. */
  finish: Mock<(transactionId: string, kind: string) => Promise<unknown>>;
};

/** A record of the shell, as `records()` answers it. */
export type FakeRecord = {
  /** The store id. */
  store: string;
  /** In flight or paid. */
  state: "pending" | "purchased";
  /** The transaction, `null` while the store has none. */
  transactionId: string | null;
  /** Ms since epoch. */
  since: number;
  /** Listed by the store or kept by the shell's journal. */
  source: "store" | "journal";
};

/** The table the tests sell: two consumables and one product bought once. */
export const table = {
  c100: { store: "crystals.100", kind: "consumable" },
  c500: { store: "crystals.500", kind: "consumable" },
  noAds: { store: "no_ads", kind: "once" }
} satisfies PurchasesTable;

/**
 * Puts a shell of contract v1 on `globalThis`. Every member answers empty until the test
 * reprograms it.
 *
 * @returns The mocks of the four members.
 */
export function stubShell(): FakeShell {
  const shell: FakeShell = {
    products: vi.fn(async () => []),
    buy: vi.fn(async () => "failed"),
    records: vi.fn(async () => []),
    finish: vi.fn(() => Promise.resolve())
  };

  vi.stubGlobal("__MOKU_NATIVE__", { version: 1, purchases: shell });

  return shell;
}

/** The dispatch of one `moku-native:purchase`, and the listeners the window holds. */
export type Dispatch = ((detail: unknown) => void) & {
  /** Every listener of `moku-native:purchase` attached so far. */
  readonly listeners: readonly ((event: Event) => void)[];
};

/**
 * Puts a window on `globalThis`: `addEventListener` and a dispatch of the shell's purchase event.
 *
 * @returns The dispatch of one `moku-native:purchase` with this detail.
 */
export function stubWindow(): Dispatch {
  const listeners: ((event: Event) => void)[] = [];

  vi.stubGlobal("addEventListener", (type: string, listener: (event: Event) => void) => {
    if (type === "moku-native:purchase") listeners.push(listener);
  });

  const dispatch = (detail: unknown): void => {
    for (const listener of listeners) {
      listener(Object.assign(new Event("moku-native:purchase"), { detail }));
    }
  };

  return Object.assign(dispatch, { listeners });
}

/**
 * A record of the shell, paid and listed by the store unless the fields say otherwise.
 *
 * @param fields - The fields that differ.
 * @returns The record.
 */
export function record(fields: Partial<FakeRecord>): FakeRecord {
  return {
    store: "crystals.100",
    state: "purchased",
    transactionId: null,
    since: 0,
    source: "store",
    ...fields
  };
}

/**
 * Lets every promise the provider started settle.
 *
 * @returns Resolves on the next macrotask.
 */
export function flush(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0));
}
