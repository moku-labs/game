import { describe, expectTypeOf, it } from "vitest";
import type { storePurchases } from "../../provider";
import type { PurchaseAnswer, PurchasesProvider, PurchasesTable } from "../../types";

// ---------------------------------------------------------------------------
// Type-level: what a game can get wrong against the purchases contract. tsc
// checks these; the runtime bodies are empty on purpose.
// ---------------------------------------------------------------------------

describe("the purchases types", () => {
  it("rejects a kind that is neither consumable nor once, so a typo fails at compile time", () => {
    const table = {
      // @ts-expect-error — "subscription" is no ProductKind
      sub: { store: "pass.vip", kind: "subscription" }
    } satisfies PurchasesTable;

    expectTypeOf(table).toBeObject();
  });

  it("answers buy with exactly the four outcomes, so a fifth cannot slip in unhandled", () => {
    expectTypeOf<ReturnType<PurchasesProvider["buy"]>>().resolves.toEqualTypeOf<PurchaseAnswer>();
    expectTypeOf<PurchaseAnswer>().toEqualTypeOf<"started" | "deferred" | "cancelled" | "failed">();
  });

  it("returns a provider or null from storePurchases, so the `?? unavailableStore` fallback type-checks", () => {
    expectTypeOf<ReturnType<typeof storePurchases>>().toEqualTypeOf<PurchasesProvider | null>();
  });
});
