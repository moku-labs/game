/**
 * @file platform plugin — the authoring helper `defineGame` hands a game: `haptics`, bound to the
 * game's player type. Type-only, the same function at run time.
 */
import type { Json } from "../model/types";
import type { Haptics, HapticsFor } from "./types";

/**
 * Typed `Haptics` of one game: the reader itself.
 *
 * @param read - Reads the haptics choice out of the game's player.
 * @returns The same function, typed as the plugin config takes it.
 */
function hapticsOf<Player>(read: (player: Player) => boolean): Haptics {
  // The engine hands the committed player, which the game's types describe.
  return read as Haptics;
}

/**
 * Binds `haptics` to the player of one game. Type-only: the reader is returned as it is.
 *
 * @returns `{ haptics }`: the callback gets the game's player.
 * @example
 * ```ts
 * const { haptics } = platformFor<{ settings: { vibration: boolean } }>();
 * haptics(player => player.settings.vibration)({ settings: { vibration: false } }); // false
 * ```
 */
export function platformFor<Player = Json>(): { haptics: HapticsFor<Player> } {
  return { haptics: hapticsOf };
}
