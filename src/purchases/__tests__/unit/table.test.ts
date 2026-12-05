import { describe, expect, it } from "vitest";
import { validatePurchasesTable } from "../../table";
import type { PurchasesTable } from "../../types";

// ---------------------------------------------------------------------------
// Unit: the check of a products table (Behaviour 1). A store id that reaches a
// console is burned for good, so every bad one is refused before it ships.
// ---------------------------------------------------------------------------

describe("validatePurchasesTable", () => {
  it("names the game id and the first reason that applies for each bad row (bug: a bad id reaches a console)", () => {
    const table = {
      vip: { store: "passVip", kind: "once" },
      hyphen: { store: "pass-vip", kind: "once" },
      space: { store: "pass vip", kind: "once" },
      long: { store: "a".repeat(41), kind: "consumable" },
      longUpper: { store: "A".repeat(41), kind: "consumable" },
      upper40: { store: `p${"A".repeat(39)}`, kind: "consumable" },
      digit: { store: "1pack", kind: "consumable" },
      upperFirst: { store: "1Pack", kind: "consumable" },
      under: { store: "_pack", kind: "consumable" },
      empty: { store: "", kind: "consumable" },
      number: { store: 100, kind: "consumable" },
      c100: { store: "crystals.100", kind: "consumable" },
      c100copy: { store: "crystals.100", kind: "consumable" },
      forever: { store: "forever", kind: "forever" }
    } as unknown as PurchasesTable;

    expect(validatePurchasesTable(table)).toEqual([
      'vip: the store id "passVip" has an uppercase letter; store ids are lowercase.',
      'hyphen: the store id "pass-vip" has a character that is not allowed: "-".',
      'space: the store id "pass vip" has a character that is not allowed: " ".',
      `long: the store id "${"a".repeat(41)}" is longer than 40 characters.`,
      `longUpper: the store id "${"A".repeat(41)}" is longer than 40 characters.`,
      `upper40: the store id "p${"A".repeat(39)}" has an uppercase letter; store ids are lowercase.`,
      'digit: the store id "1pack" does not start with a letter (a-z).',
      'upperFirst: the store id "1Pack" has an uppercase letter; store ids are lowercase.',
      'under: the store id "_pack" does not start with a letter (a-z).',
      "empty: the store id is empty.",
      "number: store is not a string (number).",
      'c100copy: the store id "crystals.100" is used by c100 too; each product needs its own.',
      'forever: kind "forever" is not "consumable" or "once".'
    ]);
  });

  it("accepts a 40-character id and answers [] for a valid table of 17 rows (bug: a good table is refused)", () => {
    const table: Record<string, { store: string; kind: "consumable" | "once" }> = {
      longest: { store: `z${"9".repeat(39)}`, kind: "once" }
    };

    for (let index = 1; index <= 16; index += 1) {
      table[`row${index}`] = {
        store: `pack_${index}.gems`,
        kind: index % 2 === 0 ? "once" : "consumable"
      };
    }

    expect(Object.keys(table)).toHaveLength(17);
    expect(validatePurchasesTable(table)).toEqual([]);
  });

  it("checks every deprecated store id like a store id and counts it in the uniqueness check (bug: a renamed id collides with a live product)", () => {
    const table = {
      c100: { store: "crystals.100", kind: "consumable", deprecated: ["crystals_100", "Gems100"] },
      c500: { store: "crystals.500", kind: "consumable", deprecated: ["crystals_100"] },
      noAds: { store: "no_ads", kind: "once", deprecated: ["crystals.500", "no_ads"] },
      pack: { store: "pack", kind: "once", deprecated: [7] },
      vip: { store: "vip", kind: "once", deprecated: "vip.old" }
    } as unknown as PurchasesTable;

    expect(validatePurchasesTable(table)).toEqual([
      'c100: the deprecated store id "Gems100" has an uppercase letter; store ids are lowercase.',
      'c500: the store id "crystals_100" is used by c100 too; each product needs its own.',
      'noAds: the store id "crystals.500" is used by c500 too; each product needs its own.',
      'noAds: the store id "no_ads" is listed twice in its row.',
      "pack: a deprecated store id is not a string (number).",
      "vip: deprecated is not a list of store ids (string)."
    ]);
    expect(
      validatePurchasesTable({
        starter: { store: "offer.starter.v2", kind: "once", deprecated: ["offer.starter"] }
      })
    ).toEqual([]);
  });
});
