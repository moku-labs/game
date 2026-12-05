/**
 * @file model plugin — shared types of the plugin and its modules.
 */
import type { Log } from "@moku-labs/common/browser";
import type { PluginCtx } from "@moku-labs/core";
import type { RngApi } from "./rng/types";
import type { Migration, PlayerStateProvider, StoreApi, StoreState } from "./store/types";

/**
 * Plain JSON value. Everything in state is JSON.
 *
 * @example
 * ```ts
 * const player: Json = { coins: 10, inventory: ["key"] };
 * ```
 */
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/**
 * State roots reported by `model:committed`.
 *
 * @example
 * ```ts
 * const roots: Root[] = ["player", "rng"];
 * ```
 */
export type Root = "player" | "session" | "rng";

/**
 * model plugin events.
 *
 * @example
 * ```ts
 * // One node run changed the coins and drew from a stream.
 * const payload: Events["model:committed"] = { roots: ["player", "rng"], cause: "edge" };
 * ```
 */
export type Events = {
  /** Committed state changed. Projections reconcile from the snapshot. */
  "model:committed": { roots: readonly Root[]; cause: "edge" | "rollback" | "restore" | "load" };
};

/**
 * model plugin config.
 *
 * @example
 * ```ts
 * createApp({ pluginConfigs: { model: { initialPlayer: { coins: 0 }, seed: 42 } } });
 * ```
 */
export type Config = {
  /** The save seam. `undefined`: an in-memory provider, nothing is persisted. */
  playerProvider: PlayerStateProvider | undefined;
  /**
   * Player state of a new player. An object is deep-cloned. A function is called with the new
   * player's id each time a new player is made (the first launch, `save.reset()`); its result is
   * cloned. A stored save never calls it.
   */
  initialPlayer: Json | ((id: string) => Json);
  /** Session state at every start. Deep-cloned. */
  initialSession: Json;
  /** "from-save": a new player gets a random seed once; a number fixes it (tests). */
  seed: "from-save" | number;
  /**
   * How the id of a new player is made. `"random"`: a UUID v4 from `crypto.getRandomValues`,
   * also under a pinned `seed` (the real page of a game that pins its seed). `"pinned"`: derived
   * from the seed and the count of new players. Left out: by the type of `seed`, a number pins
   * and `"from-save"` draws.
   */
  ids?: "random" | "pinned";
  /** Version of the save schema written by this build. */
  schemaVersion: number;
  /** Ordered chain; `up` of `from: n` produces version `n + 1`. */
  migrations: readonly Migration[];
};

/**
 * model plugin state: one branch per module. `store` holds the save document, the session tree,
 * the open transaction, the provider and the count of new players; `rng` is empty, its streams
 * live in the save document.
 */
export type State = { store: StoreState; rng: Record<string, never> };

/**
 * model plugin API, `app.model`, grouped by module.
 *
 * @example
 * ```ts
 * app.model.store.snapshot().player; // { coins: 4 }
 * app.model.rng.peek("chest:42"); // undefined: this chest was never opened
 * ```
 */
export type Api = { store: StoreApi; rng: RngApi };

/**
 * Domain context shared by the modules. `emit` is the kernel's: `index.ts` writes `events` with
 * an annotated `register` (core spec `14` row 8), so the own event reaches a factory passed by
 * direct reference.
 */
export type ModelCtx = PluginCtx<Config, State, Events> & {
  readonly global: object;
  readonly log: Log.LogApi;
};

export type { RngApi, RngState, RngStream, RngView } from "./rng/types";
export type {
  CommitResult,
  Migration,
  Patch,
  PlayerStateProvider,
  ProviderCall,
  SaveDoc,
  Snapshot,
  SnapshotOf,
  StoreApi,
  Transaction
} from "./store/types";
