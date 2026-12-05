/**
 * @file save plugin — hooks: counts the nodes the loop entered and announced, so `reset` knows
 * whether the loop entered its start.
 */
import type { Events as FlowEvents } from "../flow/types";
import type { State } from "./types";

/**
 * Creates the hooks of the save plugin.
 *
 * @param ctx - Context of the save plugin: its state.
 * @param ctx.state - The plugin state.
 * @returns The `flow:rest` hook.
 */
export function createHandlers(ctx: { readonly state: State }): {
  "flow:rest": (payload: FlowEvents["flow:rest"]) => void;
} {
  return {
    /**
     * Counts an entry: the loop entered a bookmark, or reached a rest node. The loop emits
     * `flow:rest` for a bookmark only after the provider took the restored document, so a provider
     * that throws leaves the count still. No plugin before `save` in the `createCore` list (time,
     * lifecycle, model, clock, debug, flow) hooks `flow:rest`, and core runs the hooks one after
     * the other: this one runs first, synchronously inside the emit, before `flow.restore`
     * resolves.
     */
    "flow:rest": (): void => {
      ctx.state.entries += 1;
    }
  };
}
