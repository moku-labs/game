import { describe, expect, it } from "vitest";
import { platformFor } from "../../bind";

/**
 * A reader of the vibration switch.
 *
 * @param player - The game's player.
 * @param player.vibration - Whether ticks are on.
 * @returns The switch.
 */
const read = (player: { vibration: boolean }): boolean => player.vibration;

describe("platformFor", () => {
  // Bug: the kit wraps the reader, so a game's function is no longer the one the plugin calls.
  it("hands the reader back as it is", () => {
    expect(platformFor<{ vibration: boolean }>().haptics(read)).toBe(read);
  });
});
