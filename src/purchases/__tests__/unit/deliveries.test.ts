import { afterEach, describe, expect, it, vi } from "vitest";
import { storePurchases } from "../../provider";
import type { Delivery, PurchasesProvider } from "../../types";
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
 * @returns The provider.
 */
function providerOf(): PurchasesProvider {
  const provider = storePurchases(table);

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
