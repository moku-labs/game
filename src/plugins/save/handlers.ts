/**
 * @file save plugin — hooks: counts the restores of the store, so `reset` knows whether the loop
 * entered its start.
 */
import type { Events as ModelEvents } from "../model/types";
import type { State } from "./types";

/**
 * Creates the hooks of the save plugin.
 *
 * @param ctx - Context of the save plugin: its state.
 * @param ctx.state - The plugin state.
 * @returns The `model:committed` hook.
 */
export function createHandlers(ctx: { readonly state: State }): {
  "model:committed": (payload: ModelEvents["model:committed"]) => void;
} {
  return {
    /**
     * Counts a commit of restored trees: the loop entered a bookmark.
     *
     * @param payload - The roots and the cause of the commit.
     */
    "model:committed": (payload: ModelEvents["model:committed"]): void => {
      if (payload.cause === "restore") ctx.state.restores += 1;
    }
  };
}
