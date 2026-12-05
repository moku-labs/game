import { describe, expect, it, vi } from "vitest";
import type { Require } from "../../../../config";
import { flowPlugin } from "../../../flow";
import { modelPlugin } from "../../../model";
import { createSaveApi } from "../../api";

// ---------------------------------------------------------------------------
// save.reset over a fake flow and a fake model
// ---------------------------------------------------------------------------

/**
 * Makes the context of the API over a flow that does not run.
 *
 * @returns The context, the fake store's `fresh` and the emit spy.
 */
function notRunning() {
  const fresh = vi.fn();
  const restore = vi.fn();
  const flow = { state: () => ({ running: false }), restore };
  const model = { store: { fresh } };
  const emit = vi.fn();
  const require = ((plugin: unknown) => {
    if (plugin === flowPlugin) return flow;
    if (plugin === modelPlugin) return model;
    throw new Error("unexpected plugin");
  }) as unknown as Require;

  return { ctx: { state: { entries: 0, resetting: false }, emit, require }, fresh, restore, emit };
}

describe("reset", () => {
  it("rejects before flow.run() and builds no player", async () => {
    const { ctx, fresh, restore, emit } = notRunning();
    const player = vi.fn(() => ({ count: 0 }));

    await expect(createSaveApi(ctx).reset({ player })).rejects.toThrow(
      "[game] save.reset() needs a running game.\n  Call it after flow.run(): from an effect handler or a game plugin."
    );
    expect(player).not.toHaveBeenCalled();
    expect(fresh).not.toHaveBeenCalled();
    expect(restore).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
  });
});
