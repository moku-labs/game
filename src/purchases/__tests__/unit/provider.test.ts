/* eslint-disable unicorn/no-null -- the shell's answers are JSON: a price or a transaction it lacks is `null`. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_HOLD_MS, storePurchases } from "../../provider";
import type { PurchasesProvider, PurchasesTable, StorePurchasesOptions } from "../../types";
import { type FakeShell, flush, record, stubShell, stubWindow, table } from "./fake-shell";

// ---------------------------------------------------------------------------
// Unit: storePurchases over a fake `__MOKU_NATIVE__.purchases` (Behaviours 2–5,
// 7). The provider answers under game ids and never rejects where the game
// cannot handle it.
// ---------------------------------------------------------------------------

const PAID = "GPA.0001";
const ONCE_NOT_READY =
  'purchases: kind "once" is not ready: an acknowledged purchase comes back after a relaunch and stays in pending()';
const HOUR = 60 * 60 * 1000;

afterEach(() => {
  vi.unstubAllGlobals();
});

/**
 * The provider over the fake shell; the test fails when it is `null`.
 *
 * @param options - The options of `storePurchases`.
 * @param products - The products table, the shared one by default.
 * @returns The provider.
 */
function providerOf(
  options: StorePurchasesOptions = {},
  products: PurchasesTable = table
): PurchasesProvider {
  const provider = storePurchases(products, options);

  if (provider === null) throw new Error("no provider over the fake shell");

  return provider;
}

describe("storePurchases", () => {
  it("throws on an invalid table even without a shell (bug: browser dev never sees it)", () => {
    const bad = {
      vip: { store: "passVip", kind: "once" },
      c1: { store: "1pack", kind: "consumable" }
    } satisfies PurchasesTable;

    expect(() => storePurchases(bad)).toThrow(
      new Error(
        "[game] purchases: the products table is invalid.\n" +
          '  vip: the store id "passVip" has an uppercase letter; store ids are lowercase.\n' +
          '  c1: the store id "1pack" does not start with a letter (a-z).'
      )
    );
  });

  it("throws on a holdMs that is negative, NaN or infinite (bug: a deferred purchase never or always frees the shop)", () => {
    stubShell();

    for (const holdMs of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => storePurchases(table, { holdMs })).toThrow(
        new Error(
          "[game] purchases: holdMs must be a finite number of ms ≥ 0.\n  Leave it out for 24 h."
        )
      );
    }

    expect(storePurchases(table, { holdMs: 0 })).not.toBeNull();
  });

  it("answers null without a global, for version 2 and for a shell missing records (bug: the game calls a half shell)", () => {
    const { products, buy, finish } = stubShell();

    expect(storePurchases(table)).not.toBeNull();

    for (const global of [
      undefined,
      { version: 2, purchases: { products, buy, records: vi.fn(), finish } },
      { version: 1, purchases: { products, buy, finish } },
      { version: 1 }
    ]) {
      vi.stubGlobal("__MOKU_NATIVE__", global);

      expect(storePurchases(table)).toBeNull();
    }
  });
});

describe("products", () => {
  it("asks for the store ids of known game ids and answers under game ids (bug: the shop shows store ids)", async () => {
    const shell = stubShell();

    shell.products.mockResolvedValue([
      { id: "no_ads", displayPrice: "€2.99" },
      { id: "crystals.100", displayPrice: null },
      { id: "crystals.999", displayPrice: "€9.99" },
      { id: 7, displayPrice: "€1" }
    ]);

    await expect(providerOf().products(["noAds", "ghost", "c100"])).resolves.toEqual([
      { id: "noAds", displayPrice: "€2.99" },
      { id: "c100", displayPrice: null }
    ]);
    expect(shell.products).toHaveBeenCalledWith(["no_ads", "crystals.100"]);
  });

  it("answers [] when the shell rejects or throws (bug: a store error crashes the shop)", async () => {
    const shell = stubShell();
    const provider = providerOf();

    shell.products.mockRejectedValueOnce(new Error("billing unavailable"));
    await expect(provider.products(["c100"])).resolves.toEqual([]);

    shell.products.mockImplementationOnce(() => {
      throw new Error("bridge gone");
    });
    await expect(provider.products(["c100"])).resolves.toEqual([]);
  });
});

describe("buy", () => {
  it("maps the four shell answers, a throw and a rejection, and confirms only a taken purchase (bug: deferred reported as started)", async () => {
    const shell = stubShell();
    const provider = providerOf();
    const outcomes: [unknown, string, number][] = [];

    for (const answer of ["purchased", "pending", "cancelled", "failed", "weird"]) {
      const confirmed = vi.fn();

      shell.buy.mockResolvedValueOnce(answer);
      outcomes.push([answer, await provider.buy("noAds", confirmed), confirmed.mock.calls.length]);
    }

    const confirmed = vi.fn();

    shell.buy.mockRejectedValueOnce(new Error("store down"));
    outcomes.push(["rejects", await provider.buy("c100", confirmed), confirmed.mock.calls.length]);
    shell.buy.mockImplementationOnce(() => {
      throw new Error("bridge gone");
    });
    outcomes.push(["throws", await provider.buy("c100", confirmed), confirmed.mock.calls.length]);

    expect(outcomes).toEqual([
      ["purchased", "started", 1],
      ["pending", "deferred", 1],
      ["cancelled", "cancelled", 0],
      ["failed", "failed", 0],
      ["weird", "failed", 0],
      ["rejects", "failed", 0],
      ["throws", "failed", 0]
    ]);
    expect(shell.buy).toHaveBeenNthCalledWith(1, "no_ads", "once");
    expect(shell.buy).toHaveBeenLastCalledWith("crystals.100", "consumable");
  });

  it("answers failed for an id the table lacks, without asking the shell (bug: a typo buys something)", async () => {
    const shell = stubShell();
    const confirmed = vi.fn();

    await expect(providerOf().buy("toString", confirmed)).resolves.toBe("failed");
    expect(shell.buy).not.toHaveBeenCalled();
    expect(confirmed).not.toHaveBeenCalled();
  });
});

describe("pending", () => {
  it("holds a journal record for holdMs and a store record for good (bug: the 24 h hold is off by one)", async () => {
    const shell = stubShell();
    const now = vi.fn(() => DEFAULT_HOLD_MS);
    const provider = providerOf({ now });

    shell.records.mockResolvedValue([
      record({ store: "no_ads", state: "pending", since: 1, source: "journal" }),
      record({ store: "crystals.100", state: "pending", since: 0, source: "journal" }),
      record({ store: "crystals.500", state: "pending", since: DEFAULT_HOLD_MS - 72 * HOUR })
    ]);

    await expect(provider.pending()).resolves.toEqual(["c500", "noAds"]);
  });

  it("frees a journal record dated more than holdMs ahead, keeps one less ahead (bug: a clock set back holds the shop for good)", async () => {
    const shell = stubShell();
    const now = 10 * DEFAULT_HOLD_MS;
    const provider = providerOf({ now: () => now });

    shell.records.mockResolvedValue([
      record({
        store: "no_ads",
        state: "pending",
        since: now + DEFAULT_HOLD_MS + 1,
        source: "journal"
      }),
      record({
        store: "crystals.100",
        state: "pending",
        since: now + DEFAULT_HOLD_MS - 1,
        source: "journal"
      })
    ]);

    await expect(provider.pending()).resolves.toEqual(["c100"]);
  });

  it("frees a journal record once its purchase was delivered, though it is 1 h old (bug: a delivered Ask to Buy blocks the shop for 24 h)", async () => {
    const shell = stubShell();
    const dispatch = stubWindow();
    const now = 10 * DEFAULT_HOLD_MS;
    const provider = providerOf({ now: () => now });
    const journal = [
      record({ store: "no_ads", state: "pending", since: now - HOUR, source: "journal" }),
      record({ store: "crystals.100", state: "pending", since: now - HOUR, source: "journal" })
    ];

    shell.records.mockResolvedValue(journal);
    await expect(provider.pending()).resolves.toEqual(["c100", "noAds"]);

    provider.onDelivered(vi.fn());
    dispatch({ store: "no_ads", transactionId: PAID });
    await provider.finish(PAID);

    await expect(provider.pending()).resolves.toEqual(["c100"]);
  });

  it("frees a journal record when records() lists the same product paid since then, not one paid before (bug: an old purchase frees a new Ask to Buy)", async () => {
    const shell = stubShell();
    const now = 10 * DEFAULT_HOLD_MS;

    shell.records.mockResolvedValue([
      record({ store: "no_ads", state: "pending", since: now - HOUR, source: "journal" }),
      record({ store: "no_ads", transactionId: PAID, since: now - HOUR }),
      record({ store: "crystals.100", state: "pending", since: now - HOUR, source: "journal" }),
      record({ store: "crystals.100", transactionId: "GPA.0002", since: now - 2 * HOUR })
    ]);
    const provider = providerOf({ now: () => now });

    await provider.finish(PAID);
    await provider.finish("GPA.0002");

    await expect(provider.pending()).resolves.toEqual(["c100"]);
  });

  it("lists a paid record until it is finished, unique and in table order (bug: the game sells a paid product twice)", async () => {
    const shell = stubShell();
    const provider = providerOf();

    shell.records.mockResolvedValue([
      record({ store: "no_ads", transactionId: PAID }),
      record({ store: "crystals.100", transactionId: "GPA.0002" }),
      record({ store: "crystals.100", transactionId: "GPA.0003" }),
      record({ store: "crystals.500", transactionId: null }),
      record({ store: "crystals.999", transactionId: "GPA.0004" })
    ]);

    await expect(provider.pending()).resolves.toEqual(["c100", "noAds"]);
    await provider.finish(PAID);
    await expect(provider.pending()).resolves.toEqual(["c100"]);
  });

  it("skips a record of the wrong shape and keeps the rest (bug: one bad record hides every purchase)", async () => {
    const shell = stubShell();

    shell.records.mockResolvedValue([
      { store: "no_ads", state: "purchased", transactionId: PAID, since: "today", source: "store" },
      {
        store: "crystals.500",
        state: "refunded",
        transactionId: "GPA.0002",
        since: 0,
        source: "store"
      },
      "garbage",
      record({ store: "crystals.100", transactionId: "GPA.0003" })
    ]);

    await expect(providerOf().pending()).resolves.toEqual(["c100"]);
  });

  it("answers the last list when the shell rejects, throws or answers no list (bug: pending rejects and the shop sells twice)", async () => {
    const shell = stubShell();
    const provider = providerOf();

    shell.records.mockRejectedValueOnce(new Error("not ready"));
    await expect(provider.pending()).resolves.toEqual([]);

    shell.records.mockResolvedValueOnce([record({ store: "no_ads", transactionId: PAID })]);
    await expect(provider.pending()).resolves.toEqual(["noAds"]);

    shell.records.mockRejectedValueOnce(new Error("not ready"));
    await expect(provider.pending()).resolves.toEqual(["noAds"]);

    shell.records.mockImplementationOnce(() => {
      throw new Error("bridge gone");
    });
    await expect(provider.pending()).resolves.toEqual(["noAds"]);

    shell.records.mockResolvedValueOnce({ records: [] });
    await expect(provider.pending()).resolves.toEqual(["noAds"]);
  });
});

/**
 * A provider that saw one delivery of `noAds` through `records()`.
 *
 * @param shell - The fake shell.
 * @returns The provider.
 */
async function deliveredOnce(shell: FakeShell): Promise<PurchasesProvider> {
  const provider = providerOf();

  shell.records.mockResolvedValue([record({ store: "no_ads", transactionId: PAID })]);
  provider.onDelivered(vi.fn());
  await flush();
  shell.records.mockClear();

  return provider;
}

describe("finish", () => {
  it("passes the table kind of the delivered product, once (bug: a paid Android purchase is never acknowledged)", async () => {
    const shell = stubShell();
    const provider = await deliveredOnce(shell);

    await provider.finish(PAID);
    await provider.finish(PAID);

    expect(shell.finish.mock.calls).toEqual([[PAID, "once"]]);
    expect(shell.records).not.toHaveBeenCalled();
  });

  it("finds the kind through records() after a relaunch, before any delivery (bug: the settle of the last session never finishes)", async () => {
    const shell = stubShell();

    shell.records.mockResolvedValue([
      record({ store: "crystals.500", transactionId: "GPA.0500" }),
      record({ store: "no_ads", transactionId: PAID })
    ]);
    await providerOf().finish(PAID);

    expect(shell.records).toHaveBeenCalledTimes(1);
    expect(shell.finish.mock.calls).toEqual([[PAID, "once"]]);
  });

  it("resolves without the shell for a transaction nobody knows (bug: the shell is asked to finish a guess)", async () => {
    const shell = stubShell();

    shell.records.mockResolvedValue([record({ store: "crystals.999", transactionId: PAID })]);
    await expect(providerOf().finish(PAID)).resolves.toBeUndefined();

    expect(shell.records).toHaveBeenCalledTimes(1);
    expect(shell.finish).not.toHaveBeenCalled();
  });

  it("rejects when the shell rejects, keeps it unfinished, and a retry asks again (bug: a refused finish is never retried)", async () => {
    const shell = stubShell();
    const provider = await deliveredOnce(shell);

    shell.finish.mockRejectedValueOnce(new Error("billing disconnected"));
    await expect(provider.finish(PAID)).rejects.toThrow("billing disconnected");
    shell.records.mockResolvedValue([record({ store: "no_ads", transactionId: PAID })]);
    await expect(provider.pending()).resolves.toEqual(["noAds"]);

    await provider.finish(PAID);

    expect(shell.finish).toHaveBeenCalledTimes(2);
    await expect(provider.pending()).resolves.toEqual([]);
  });

  it("rejects when records() cannot be read to find the kind (bug: a finish that did nothing reports success)", async () => {
    const shell = stubShell();

    shell.records.mockRejectedValueOnce(new Error("not ready"));

    await expect(providerOf().finish(PAID)).rejects.toThrow("not ready");
    expect(shell.finish).not.toHaveBeenCalled();
  });

  it("shares one shell call between two finishes of one id at once (bug: a double consume)", async () => {
    const shell = stubShell();
    const provider = await deliveredOnce(shell);

    await Promise.all([provider.finish(PAID), provider.finish(PAID)]);

    expect(shell.finish).toHaveBeenCalledTimes(1);
  });
});

/** A table whose starter pack was renamed: its old store id stays in `deprecated`. */
const renamed = {
  ...table,
  starter: { store: "offer.starter.v2", kind: "once", deprecated: ["offer.starter"] }
} satisfies PurchasesTable;

describe("store ids not in the table", () => {
  it("maps a record, a delivery and a product under a deprecated id to the game id, and finish uses the row's kind (bug: a purchase under a renamed id is never finished)", async () => {
    const shell = stubShell();
    const dispatch = stubWindow();
    const provider = providerOf({}, renamed);
    const got = vi.fn();

    shell.products.mockResolvedValue([{ id: "offer.starter", displayPrice: "€0.99" }]);
    shell.records.mockResolvedValue([
      record({ store: "offer.starter", transactionId: "GPA.0700" })
    ]);

    await expect(provider.products(["starter"])).resolves.toEqual([
      { id: "starter", displayPrice: "€0.99" }
    ]);
    await expect(provider.pending()).resolves.toEqual(["starter"]);
    provider.onDelivered(got);
    dispatch({ store: "offer.starter", transactionId: "GPA.0701" });
    await flush();
    await provider.finish("GPA.0701");

    expect(got.mock.calls).toEqual([
      [{ transactionId: "GPA.0701", product: "starter" }],
      [{ transactionId: "GPA.0700", product: "starter" }]
    ]);
    expect(shell.finish.mock.calls).toEqual([["GPA.0701", "once"]]);
  });

  it("tells warn once per store id the table lacks and skips its records (bug: an unfinished paid purchase under a removed id vanishes without a word)", async () => {
    const shell = stubShell();
    const warn = vi.fn();
    const provider = providerOf({ warn });

    shell.records.mockResolvedValue([
      record({ store: "crystals.999", transactionId: "GPA.0901" }),
      record({ store: "crystals.999", transactionId: "GPA.0902" }),
      record({ store: "no_ads", transactionId: PAID })
    ]);

    await expect(provider.pending()).resolves.toEqual(["noAds"]);
    await provider.pending();

    expect(warn.mock.calls).toEqual([
      [ONCE_NOT_READY, { ids: ["noAds"] }],
      ["purchases: store id not in the table", { store: "crystals.999", transactionId: "GPA.0901" }]
    ]);
  });

  it("tells warn the once rows, even without a shell (bug: a once product ships and stays pending after a relaunch)", () => {
    const warn = vi.fn();

    expect(storePurchases(table, { warn })).toBeNull();
    expect(warn.mock.calls).toEqual([[ONCE_NOT_READY, { ids: ["noAds"] }]]);
  });

  it("tells warn nothing for a table of consumables only (bug: a false alarm on every launch)", () => {
    const warn = vi.fn();
    const consumables = {
      c100: { store: "crystals.100", kind: "consumable" }
    } satisfies PurchasesTable;

    expect(storePurchases(consumables, { warn })).toBeNull();
    expect(warn).not.toHaveBeenCalled();
  });
});
