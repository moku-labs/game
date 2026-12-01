/**
 * @file flow plugin — shared types of the plugin and its modules.
 */
import type { Log } from "@moku-labs/common/browser";
import type { PluginCtx } from "@moku-labs/core";
import type { Require } from "../../config";
import type { Api as ClockApi } from "../clock/types";
import type { Events as LifecycleEvents } from "../lifecycle/types";
import type { Json, Api as ModelApi, Patch } from "../model/types";
import type { Api as TimeApi } from "../time/types";
import type {
  FeatureDescription,
  FeaturePlugin,
  FeaturesApi,
  FeaturesState
} from "./features/types";
import type { FxApi, FxState } from "./fx/types";
import type { GateApi, GateState } from "./gate/types";
import type { InboxApi, InboxState } from "./inbox/types";
import type { defineFlow } from "./runner/define";
import type { AnyFlow, DefineNode, GameState, RunnerApi, RunnerState } from "./runner/types";

/**
 * flow plugin events.
 *
 * @example
 * ```ts
 * // A plugin that depends on flowPlugin logs every edge the player takes.
 * createPlugin("edgeLog", {
 *   depends: [flowPlugin],
 *   hooks: ctx => ({ "flow:edge": ({ node, outcome }) => ctx.log.info("edge", { node, outcome }) })
 * }); // the play button on "home" logs { node: "home", outcome: "play" }
 * ```
 */
export type Events = {
  /**
   * An edge was taken and its state committed. Also the recovery of the safe node: `node` and
   * `next` are then the safe node and `outcome` is `"recover"`. `now` is the node's moment,
   * `clock.now()` read once after its `onEnter` stages (the moment its scene stands), the same one
   * its body reads as `now`. An edge no node ran (a slot's own edge, a substituted sub-flow, the
   * recovery of the safe node) carries the clock's moment at that edge.
   */
  "flow:edge": {
    flow: string;
    node: string;
    outcome: string;
    payload: Json;
    next: string;
    patches: { doc: Patch[]; session: Patch[] };
    index: number;
    now: number;
  };
  /**
   * The graph reached a rest node, or entered the node of a bookmark. The second also happens
   * for a transit node that waited at the gate: `path` is then no rest node and `checkpoint` is
   * false.
   */
  "flow:rest": { path: string; checkpoint: boolean };
  /**
   * A node failed and the graph rolled back. The engine writes the same failure to the log first,
   * as an error entry `flow:error`, so a game without a hook still sees it.
   */
  "flow:error": { path: string; error: unknown; rolledBackTo: string; retry: boolean };
};

/**
 * flow plugin config.
 *
 * @example
 * ```ts
 * createApp({ pluginConfigs: { flow: { mainFlow, safeNode: "home" } } });
 * ```
 */
export type Config = {
  /** The top-level flow. Required before `run()`. */
  mainFlow: AnyFlow | undefined;
  /** Path of the checkpoint entered after a failed retry. `undefined`: the main flow's `start`. */
  safeNode: string | undefined;
  /** Retries of a failed transition before going to `safeNode`. */
  retries: number;
  /** How long `onStop` waits for the active node to settle after abort, in real milliseconds. */
  settleTimeoutMs: number;
  /** Journal entries kept between checkpoints. */
  journalLimit: number;
  /**
   * How long an answer a closed gate refused is kept for the next gate, in milliseconds of game
   * time (`time.snapshot().elapsed`, which stands still during a pause). `0`: for the frame it was
   * given in, and the first answer wins. Above `0`: the last answer wins, and it is dropped once
   * it is older than `holdMs`. `Infinity`: kept until the next gate opens.
   *
   * @example
   * ```ts
   * // The move animation of a board game closes the gate for about a second. A tap on the next
   * // cell during it is played when the board rests again, not lost.
   * createApp({ pluginConfigs: { flow: { mainFlow, safeNode: "home", holdMs: 1100 } } });
   * app.flow.gate.answer({ intent: "tap", payload: { cell: 4 } }); // false: kept for the next gate
   * ```
   */
  holdMs: number;
};

/**
 * flow plugin state: one branch per module.
 */
export type State = {
  features: FeaturesState;
  fx: FxState;
  gate: GateState;
  inbox: InboxState;
  runner: RunnerState;
};

/**
 * flow plugin API, `app.flow`: the runner on the root, the other modules grouped.
 *
 * @example
 * ```ts
 * // The game starts the graph once. After that only answers and world events move it.
 * app.flow.run().catch(showFatal);
 *
 * app.flow.gate.answer({ intent: "play" }); // the play button: true when "home" rests
 * app.flow.inbox.post({ type: "purchased" }); // the shop SDK: waits for a node that lists it
 * ```
 */
export type Api = RunnerApi & { gate: GateApi; inbox: InboxApi; fx: FxApi; features: FeaturesApi };

/**
 * The APIs flow requires from below (`time`, `model`, `clock`), resolved once in `onInit` and
 * shared by the runner, gate, inbox and fx.
 */
export type Deps = { time: TimeApi; model: ModelApi; clock: ClockApi };

/**
 * What the kernel context offers before the deps are attached. `emit` is the kernel's: `index.ts`
 * writes `events` with an annotated `register` (core spec `14` row 8), so the own events reach a
 * factory passed by direct reference (`api`, `hooks`, `onInit`, `onStart`).
 */
export type KernelSlice = PluginCtx<Config, State, Events> & {
  readonly global: object;
  readonly log: Log.LogApi;
  readonly require: Require;
};

/**
 * Domain context shared by the modules.
 */
export type FlowCtx = KernelSlice & { readonly deps: Deps };

/**
 * Payload of the one event flow listens to.
 */
export type LifecycleChanged = LifecycleEvents["lifecycle:changed"];

/**
 * The bound of the `strings` slot of `GameTypes`: the key-to-parameters table every game's
 * generated `strings.ts` exports, whatever its keys. `i18n` reads the keys and the parameters;
 * `flow` only carries the type.
 *
 * @example
 * ```ts
 * const table: StringTableLike = { "hud.orders": { n: 3 }, "orders.complete": {} };
 * ```
 */
export type StringTableLike = Record<string, unknown>;

/**
 * The types of one game. `player` and `session` type the node context; `assets` and `bundles`
 * are the key unions the asset scanner generates (`string` while a game has none); `strings`
 * is the game's string table, bound by `StringTableLike`. Every plugin binds its own helpers to
 * them through its `…For` binder.
 *
 * @example
 * ```ts
 * type Types = { player: Player; session: Session; assets: AssetKey; bundles: BundleKey; strings: StringTable };
 * ```
 */
export type GameTypes = {
  player: Json;
  session: Json;
  assets: string;
  bundles?: string;
  scenes?: string;
  strings: StringTableLike;
  textStyles?: string;
  /** The names of the game's number formats: what `format` of the `bind` of `defineGame` takes next to the four built-in ones. */
  textFormats?: string;
  emitters?: string;
  /** The keys of the game's HUD parts: what `HudPart({ key })` and the `hud` list of `Overlay` take. */
  hud?: string;
};

/**
 * The HUD part key union of a game, `string` when the game passed none. `defineGame` types `HudPart({ key })` and
 * the `hud` list of `Overlay` with it, so a key the game did not declare does not compile.
 *
 * @example
 * ```ts
 * type Keys = HudKeysOf<{ player: {}; session: {}; assets: string; strings: {}; hud: "energy" | "gems" }>; // "energy" | "gems"
 * ```
 */
export type HudKeysOf<Types extends GameTypes> = Types extends {
  hud: infer Keys extends string;
}
  ? Keys
  : string;

/**
 * The text style key union of a game, `string` when the game passed none.
 *
 * @example
 * ```ts
 * type Keys = TextStylesOf<{ player: {}; session: {}; assets: string; strings: {}; textStyles: "hud.digits" }>; // "hud.digits"
 * ```
 */
export type TextStylesOf<Types extends GameTypes> = Types extends {
  textStyles: infer Keys extends string;
}
  ? Keys
  : string;

/**
 * The number format name union of a game, `never` when the game passed none: then its `bind` takes
 * the four built-in formats only, and a name that was never declared does not compile.
 *
 * @example
 * ```ts
 * type Keys = TextFormatsOf<{ player: {}; session: {}; assets: string; strings: {}; textFormats: "pill.number" }>; // "pill.number"
 * type None = TextFormatsOf<{ player: {}; session: {}; assets: string; strings: {} }>; // never
 * ```
 */
export type TextFormatsOf<Types extends GameTypes> = Types extends {
  textFormats: infer Keys extends string;
}
  ? Keys
  : never;

/**
 * The emitter id union of a game, `string` when the game passed none. `defineGame` types
 * `Emitter({ effect })` with it.
 *
 * @example
 * ```ts
 * type Ids = EmitterIdOf<{ player: {}; session: {}; assets: string; strings: {}; emitters: "coins" }>; // "coins"
 * ```
 */
export type EmitterIdOf<Types extends GameTypes> = Types extends {
  emitters: infer Ids extends string;
}
  ? Ids
  : string;

/**
 * The bundle key union of a game, `string` when the game passed none.
 *
 * @example
 * ```ts
 * type Keys = BundlesOf<{ player: {}; session: {}; assets: string; bundles: "board"; strings: {} }>; // "board"
 * ```
 */
export type BundlesOf<Types extends GameTypes> = Types extends {
  bundles: infer Keys extends string;
}
  ? Keys
  : string;

/**
 * What `flowFor` binds to a game: the node helper with the game's `player` and `session`, and
 * the flow and feature helpers, which take no game types.
 *
 * @example
 * ```ts
 * const { defineNode } = flowFor<{ player: Player; session: Session }>();
 * defineNode({ rest: true, outcomes: { play: type() }, run: ({ player }) => player.coins }); // player: Player
 * ```
 */
export type FlowKit<Game extends GameState> = {
  defineNode: DefineNode<Game>;
  defineFlow: typeof defineFlow;
  defineFeature: (name: string, description: FeatureDescription) => FeaturePlugin;
};

/**
 * Where the graph rests, as the `game.position` source reads it: the path, the flow and node on
 * top of the stack, and the intents the open gate waits for.
 *
 * @example
 * ```ts
 * // The board rests and waits for a tap or for leaving.
 * const position: Position = {
 *   path: "board/awaitIntent", flow: "board", node: "awaitIntent", waiting: ["tap", "leave"]
 * };
 * ```
 */
export type Position = {
  path: string;
  flow: string | undefined;
  node: string | undefined;
  waiting: readonly string[];
};

export type {
  Contribution,
  ContributionSpec,
  FeatureDescription,
  FeatureEmitter,
  FeatureFilter,
  FeaturePlugin,
  FeaturesApi,
  FeatureTextFormats,
  FeatureTree,
  RegisteredFeature
} from "./features/types";
export type {
  Descriptor,
  Effect,
  EffectHandler,
  EffectOptions,
  FxApi,
  FxHandler,
  GuideOptions,
  Hint,
  NodeFx
} from "./fx/types";
export type { Allow, Answer, Answered, GateApi } from "./gate/types";
export type { InboxApi, WorldEvent } from "./inbox/types";
export type {
  AnyFlow,
  AnyNode,
  AnyNodeContext,
  Bookmark,
  CheckedEdges,
  DefineNode,
  Edges,
  EdgeTiming,
  EnterCallback,
  Exit,
  FlowDefinition,
  FlowEntry,
  FlowGraph,
  FlowSpec,
  FlowState,
  GameState,
  GraphError,
  GraphNode,
  JournalEntry,
  Mapped,
  NodeContext,
  NodeDefinition,
  NodeInfo,
  NodeSpec,
  NodeTable,
  OutcomeTags,
  RecoverContext,
  Result,
  RouteStep,
  RunnerApi,
  SceneIdOf,
  SlotNode,
  Stage,
  Target,
  TypeTag
} from "./runner/types";
