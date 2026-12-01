import * as pixi from "pixi.js";
import { vi } from "vitest";
import { createHostApi } from "../../host/api";
import { createHostState } from "../../host/state";
import type { HostState } from "../../host/types";
import type { HostModule, PixiModule, RendererCtx } from "../../types";

/**
 * Removes nothing: the test host installs no pass counting.
 */
function uninstallNothing(): void {
  // Nothing was installed.
}

/**
 * A ready host over the real Pixi module, its pool trim on, no render target listed.
 *
 * @returns The host module and its state.
 */
export function realHostWithState(): { host: HostModule; state: HostState } {
  const state = createHostState();

  state.pixi = pixi as unknown as PixiModule;
  state.app = { renderer: { texture: { managedTextures: [] } } } as never;
  state.ready = true;

  const ctx = {
    config: { poolTrim: { restMs: 1000, aboveMb: 16 } },
    state: { host: state },
    deps: { clock: { now: () => 0 } },
    log: { debug: vi.fn(), warn: vi.fn(), error: vi.fn() }
  } as unknown as RendererCtx;

  return {
    host: createHostApi(ctx, { installCounting: undefined, installPasses: () => uninstallNothing }),
    state
  };
}
