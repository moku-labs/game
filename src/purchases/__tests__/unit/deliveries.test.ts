import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_HOLD_MS, storePurchases } from "../../provider";
import type {
  Delivery,
  PurchasesProvider,
  PurchasesTable,
  StorePurchasesOptions
} from "../../types";
import { flush, record, stubShell, stubWindow, table } from "./fake-shell";

// ---------------------------------------------------------------------------
// Unit: the deliveries of storePurchases (Behaviour 6): the shell's
// `moku-native:purchase` event and one read of records(). A paid transaction
// reaches the game once, whoever told first.
// ---------------------------------------------------------------------------

const PAID = "GPA.0001";
const LATER = "GPA.0002";

afterEach(() => {
  vi.unstubAllGlobals();
});

/**
 * The provider over the fake shell; the test fails when it is `null`.
 *
 * @param options - The options of `storePurchases`.
 * @returns The provider.
 */
function providerOf(options: StorePurchasesOptions = {}): PurchasesProvider {
  const provider = storePurchases(table, options);

  if (provider === null) throw new Error("no provider over the fake shell");

  return provider;
}

/**
 * Subscribes a listener that keeps what it gets.
 *
 * @param provider - The provider.
 * @returns The deliveries so far, and the remover.
 */
function listen(provider: PurchasesProvider): { got: Delivery[]; stop: () => void } {
  const got: Delivery[] = [];

  return { got, stop: provider.onDelivered(delivery => got.push(delivery)) };
}

describe("deliveries", () => {
  it("queues the events before the first subscription and hands them over in order, under game ids (bug: a purchase paid at launch is lost)", () => {
    stubShell();
    const dispatch = stubWindow();
    const provider = providerOf();

    dispatch({ store: "no_ads", transactionId: PAID });
    dispatch({ store: "crystals.999", transactionId: "GPA.0999" });
    dispatch({ store: "crystals.100" });
    dispatch({ store: "crystals.100", transactionId: LATER });

    const { got } = listen(provider);

    expect(got).toEqual([
      { transactionId: PAID, product: "noAds" },
      { transactionId: LATER, product: "c100" }
    ]);
  });

  it("delivers a transaction once when both the event and records() tell it (bug: double grant)", async () => {
    const shell = stubShell();
    const dispatch = stubWindow();
    const provider = providerOf();

    shell.records.mockResolvedValue([
      record({ store: "no_ads", transactionId: PAID }),
      record({ store: "crystals.100", state: "pending", transactionId: LATER, source: "journal" }),
      record({ store: "crystals.100", transactionId: LATER })
    ]);

    const { got } = listen(provider);

    dispatch({ store: "no_ads", transactionId: PAID });
    await flush();
    dispatch({ store: "crystals.100", transactionId: LATER });
    listen(provider);
    await flush();

    expect(got).toEqual([
      { transactionId: PAID, product: "noAds" },
      { transactionId: LATER, product: "c100" }
    ]);
    expect(shell.records).toHaveBeenCalledTimes(1);
  });

  it("reads records() again on the next subscription when the first read failed, and every listener gets it (bug: one failed read loses a paid purchase)", async () => {
    const shell = stubShell();
    const provider = providerOf();

    shell.records.mockRejectedValueOnce(new Error("not ready"));
    const first = listen(provider);

    await flush();
    expect(first.got).toEqual([]);

    shell.records.mockResolvedValue([record({ store: "no_ads", transactionId: PAID })]);
    const second = listen(provider);

    await flush();

    expect(first.got).toEqual([{ transactionId: PAID, product: "noAds" }]);
    expect(second.got).toEqual([{ transactionId: PAID, product: "noAds" }]);
  });

  it("delivers from the next pending() that succeeds when the first read failed (bug: a paid purchase waits for a relaunch)", async () => {
    const shell = stubShell();
    const provider = providerOf();

    shell.records.mockRejectedValueOnce(new Error("not ready"));
    const { got } = listen(provider);

    await flush();
    shell.records.mockRejectedValueOnce(new Error("still not ready"));
    await provider.pending();
    expect(got).toEqual([]);

    shell.records.mockResolvedValue([record({ store: "no_ads", transactionId: PAID })]);
    await provider.pending();

    expect(got).toEqual([{ transactionId: PAID, product: "noAds" }]);
  });

  it("removes only the listener whose remover was called, and queues again when none is left (bug: one screen that closes deafens the others)", () => {
    stubShell();
    const dispatch = stubWindow();
    const provider = providerOf();
    const first = listen(provider);
    const second = listen(provider);

    first.stop();
    dispatch({ store: "no_ads", transactionId: PAID });
    second.stop();
    dispatch({ store: "crystals.100", transactionId: LATER });

    expect(first.got).toEqual([]);
    expect(second.got).toEqual([{ transactionId: PAID, product: "noAds" }]);
    expect(listen(provider).got).toEqual([{ transactionId: LATER, product: "c100" }]);
  });

  it("still delivers through records() without a window to listen on (bug: a worker or a test page throws at start)", async () => {
    const shell = stubShell();

    vi.stubGlobal("addEventListener", "not a function");
    shell.records.mockResolvedValue([record({ store: "no_ads", transactionId: PAID })]);
    const { got } = listen(providerOf());

    await flush();

    expect(got).toEqual([{ transactionId: PAID, product: "noAds" }]);
  });
});

/**
 * A listener that throws on one transaction and keeps the others.
 *
 * @param transactionId - The transaction it throws on.
 * @returns The listener and the deliveries it kept.
 */
function throwsOn(transactionId: string): {
  got: Delivery[];
  listener: (delivery: Delivery) => void;
} {
  const got: Delivery[] = [];

  return {
    got,
    listener: delivery => {
      if (delivery.transactionId === transactionId) throw new Error("save failed");
      got.push(delivery);
    }
  };
}

describe("deliveries: a listener that throws", () => {
  it("still calls the next listener, tells warn, and a warn that throws changes nothing (bug: one throwing listener silences the next)", () => {
    stubShell();
    const dispatch = stubWindow();
    const warn = vi.fn(() => {
      throw new Error("log full");
    });
    const provider = providerOf({ warn });
    const failing = throwsOn(PAID);

    provider.onDelivered(failing.listener);
    const second = listen(provider);

    dispatch({ store: "no_ads", transactionId: PAID });

    expect(second.got).toEqual([{ transactionId: PAID, product: "noAds" }]);
    expect(warn).toHaveBeenCalledWith("purchases: an onDelivered listener threw", {
      delivery: { transactionId: PAID, product: "noAds" },
      error: new Error("save failed")
    });
    expect(listen(provider).got).toEqual([]);
  });

  it("keeps a delivery its only listener threw on, once, for the next subscriber (bug: a throw in the grant loses a paid purchase)", () => {
    stubShell();
    const dispatch = stubWindow();
    const warn = vi.fn();
    const provider = providerOf({ warn });

    provider.onDelivered(throwsOn(PAID).listener);
    dispatch({ store: "no_ads", transactionId: PAID });
    dispatch({ store: "no_ads", transactionId: PAID });

    const threw = warn.mock.calls.filter(
      ([message]) => message === "purchases: an onDelivered listener threw"
    );

    expect(threw).toHaveLength(1);
    expect(listen(provider).got).toEqual([{ transactionId: PAID, product: "noAds" }]);
    expect(listen(provider).got).toEqual([]);
  });

  it("hands the queue one delivery at a time: a throw on the first keeps it and the rest still go (bug: splice(0) emptied the queue before the listener ran)", () => {
    stubShell();
    const dispatch = stubWindow();
    const provider = providerOf();

    dispatch({ store: "no_ads", transactionId: PAID });
    dispatch({ store: "crystals.100", transactionId: LATER });

    const failing = throwsOn(PAID);

    provider.onDelivered(failing.listener);

    expect(failing.got).toEqual([{ transactionId: LATER, product: "c100" }]);
    expect(listen(provider).got).toEqual([{ transactionId: PAID, product: "noAds" }]);
  });

  it("delivers the other records of the first records() read when one throws, and rejects nothing (bug: the throw escaped readFirst's .then(ok, err))", async () => {
    const shell = stubShell();
    const provider = providerOf();
    const failing = throwsOn(PAID);

    shell.records.mockResolvedValue([
      record({ store: "no_ads", transactionId: PAID }),
      record({ store: "crystals.100", transactionId: LATER })
    ]);
    provider.onDelivered(failing.listener);
    await flush();

    expect(failing.got).toEqual([{ transactionId: LATER, product: "c100" }]);
    expect(listen(provider).got).toEqual([{ transactionId: PAID, product: "noAds" }]);
  });
});

describe("deliveries: one provider per shell", () => {
  it("answers the same provider for an equal table, with one window listener and one delivery per event (bug: two providers grant one purchase twice)", () => {
    stubShell();
    const dispatch = stubWindow();
    const provider = providerOf();
    const again = storePurchases(
      { ...table, c100: { ...table.c100 } },
      { holdMs: DEFAULT_HOLD_MS }
    );
    const got: Delivery[] = [];

    expect(again).toBe(provider);
    expect(storePurchases(table, {})).toBe(provider);
    expect(dispatch.listeners).toHaveLength(1);

    provider.onDelivered(delivery => got.push(delivery));
    dispatch({ store: "no_ads", transactionId: PAID });

    expect(got).toEqual([{ transactionId: PAID, product: "noAds" }]);
  });

  it("throws when the same shell is asked again with another table or hold (bug: a second table is silently ignored)", () => {
    stubShell();
    const renamed = {
      ...table,
      noAds: { store: "no_ads", kind: "once", deprecated: ["ads.a", "ads.b"] }
    } satisfies PurchasesTable;
    const provider = storePurchases(renamed);
    const error = new Error(
      "[game] purchases: storePurchases was called again with another table.\n  Make one provider and share it."
    );

    expect(
      storePurchases({ ...renamed, noAds: { ...renamed.noAds, deprecated: ["ads.b", "ads.a"] } })
    ).toBe(provider);
    expect(() =>
      storePurchases({ ...renamed, c100: { store: "crystals.100", kind: "once" } })
    ).toThrow(error);
    expect(() =>
      storePurchases({
        ...renamed,
        noAds: { store: "no_ads", kind: "once", deprecated: ["ads.a", "ads.c"] }
      })
    ).toThrow(error);
    expect(() => storePurchases(table)).toThrow(error);
    expect(() => storePurchases({ c100: table.c100 })).toThrow(error);
    expect(() => storePurchases(renamed, { holdMs: 1 })).toThrow(error);
  });
});
