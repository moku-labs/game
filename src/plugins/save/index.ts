/**
 * Standard tier — the save as a whole: `reset` starts the game over on a new player with a fresh
 * seed and a fresh id, on every platform, with no cloud. Emits `save:replaced`; listens to
 * `flow:rest` to know that the loop entered the start.
 *
 * @see README.md
 */
import type { RegisterFunction } from "@moku-labs/core";
import { createPlugin } from "../../config";
import { flowPlugin } from "../flow";
import { modelPlugin } from "../model";
import { createSaveApi } from "./api";
import { createHandlers } from "./handlers";
import type { Events, State } from "./types";

/**
 * Save plugin: `app.save.reset()`.
 *
 * @example
 * ```ts
 * // A game plugin that answers «Reset progress» declares the dependency and asks for the API.
 * const settingsPlugin = createPlugin("settings", {
 *   depends: [savePlugin],
 *   api: ctx => ({ resetProgress: () => ctx.require(savePlugin).reset() })
 * });
 * ```
 */
export const savePlugin = /*#__PURE__*/ createPlugin("save", {
  config: {},
  // modelPlugin and flowPlugin: `reset` builds the trees in the store and enters them through the flow.
  depends: [modelPlugin, flowPlugin],
  events: (register: RegisterFunction) =>
    register.map<Events>({
      "save:replaced": "The save was replaced: the game started over on it"
    }),
  createState: (): State => ({ entries: 0, resetting: false }),
  api: ctx => createSaveApi(ctx),
  hooks: createHandlers
});
