/**
 * @file world/ecs — type definitions: entities, component types, queries, systems and the module API.
 */

import type { Json, Snapshot, SnapshotOf } from "../../model/types";
import type { Time } from "../../time/types";
import type { ProjectionKey } from "../projection/types";
import type { QueryPlan, SystemWalk } from "./query";
import type { SystemTiming } from "./systems";

/**
 * Entity id: `generation * 2 ** 20 + index`, a safe integer. A freed index comes back with a
 * higher generation, so an id is never silently reused.
 *
 * @example
 * ```ts
 * const entity: Entity = 1_048_576; // generation 1, index 0
 * ```
 */
// eslint-disable-next-line sonarjs/redundant-type-aliases -- the spec names Entity: it is the contract every plugin above reads
export type Entity = number;

/**
 * Who owns an entity. Every `spawn` names one, so `despawnOwnedBy` can free exactly one owner's
 * entities and `snapshot()` can say where an entity came from.
 *
 * @example
 * ```ts
 * const owner: Owner = { kind: "projection", name: "board.items" };
 * ```
 */
export type Owner = { kind: "projection" | "node" | "plugin"; name: string };

/**
 * One entity as `snapshot()` reads it: its id and the two halves of the id, its owner, every
 * component value that is plain JSON, and the names of the ones that are not.
 *
 * @example
 * ```ts
 * const entity: EntitySnapshot = {
 *   id: 1_048_576, index: 0, generation: 1, owner: { kind: "projection", name: "board.items" },
 *   components: { Layer: { name: "items" } }, skipped: ["Display"]
 * };
 * ```
 */
export type EntitySnapshot = {
  id: Entity;
  index: number;
  generation: number;
  owner: Owner;
  components: Record<string, Json>;
  skipped: string[];
};

/**
 * The whole world as plain JSON: the effective mode, every entity sorted by index and every
 * resource that is JSON.
 *
 * @example
 * ```ts
 * const empty: WorldSnapshot = { mode: "live", entities: [], resources: {} };
 * ```
 */
export type WorldSnapshot = {
  mode: WorldMode;
  entities: EntitySnapshot[];
  resources: Record<string, Json>;
};

/**
 * The four phases systems run in, in frame order.
 *
 * @example
 * ```ts
 * const phase: WorldPhase = "animate";
 * ```
 */
export type WorldPhase = "input" | "animate" | "layout" | "sync";

/**
 * World mode. `"paused"` and `"fast"` skip the phases `input`, `animate` and `layout`; phase
 * `sync` runs in every mode.
 *
 * @example
 * ```ts
 * const mode: WorldMode = "fast";
 * ```
 */
export type WorldMode = "live" | "paused" | "fast";

/**
 * One component value ready to be written: the storage key and the frozen data.
 *
 * @example
 * ```ts
 * const value: ComponentValue<{ level: number }> = { type: Item, value: { level: 2 } };
 * ```
 */
export type ComponentValue<Value extends object> = {
  readonly type: ComponentType<Value>;
  readonly value: Readonly<Value>;
};

/**
 * A tag value. A tag carries no data and is stored as `true`.
 *
 * @example
 * ```ts
 * const held: TagValue = { type: Held, value: true };
 * ```
 */
export type TagValue = { readonly type: TagType; readonly value: true };

/**
 * Any component or tag value, as `spawn` and `view` return them.
 *
 * @example
 * ```ts
 * const values: AnyComponentValue[] = [Held()];
 * ```
 */
export type AnyComponentValue = { readonly type: AnyComponentType; readonly value: object | true };

/**
 * A component type whose value shape is erased to a plain record: what the projection writes when
 * it only knows the component by name.
 *
 * @example
 * ```ts
 * const erased: AnyComponent = component("Transform", { x: 0, y: 0 }) as AnyComponent;
 * erased.componentName; // "Transform"
 * ```
 */
export type AnyComponent = ComponentType<Record<string, unknown>>;

/**
 * A component type made by `component()`: callable to build a value, and carrying the storage
 * name plus the defaults that give the TypeScript type, the JSON shape and the inspector schema.
 *
 * @example
 * ```ts
 * const Item: ComponentType<{ kind: string; level: number }> = component("Item", {
 *   kind: "",
 *   level: 1
 * });
 * Item({ level: 2 }); // { type: Item, value: { kind: "", level: 2 } }
 * Item.owned; // []: a projection view writes every field
 * ```
 */
export type ComponentType<Value extends object> = {
  (patch?: Partial<Value>): ComponentValue<Value>;
  readonly componentName: string;
  readonly defaults: Readonly<Value>;
  readonly kind: "component";
  /** Fields a plugin writes and a projection view never does, so a view never corrects them. */
  readonly owned: readonly string[];
};

/**
 * A tag type made by `tag()`: a component with no data.
 *
 * @example
 * ```ts
 * const Held: TagType = tag("Held");
 * Held(); // { type: Held, value: true }
 * ```
 */
export type TagType = {
  (): TagValue;
  readonly componentName: string;
  readonly kind: "tag";
};

/**
 * What the world stores about a component or tag type, independent of its data type.
 *
 * @example
 * ```ts
 * const registered: AnyComponentType = { componentName: "Held", kind: "tag" };
 * ```
 */
export type AnyComponentType = {
  readonly componentName: string;
  readonly kind: "component" | "tag";
};

/**
 * What the ECS needs from a component type to read and write its store: the name and the
 * defaults, never the call signature. A component bound to a game's keys by a `…For` binder
 * (`Narrowed`) is the same object with a narrower call, so it passes here unchanged.
 *
 * @example
 * ```ts
 * const ref: ComponentHandle<{ x: number }> = component("Pos", { x: 0 });
 * ref.defaults; // { x: 0 }
 * ```
 */
export type ComponentHandle<Value extends object> = {
  readonly componentName: string;
  readonly defaults: Readonly<Value>;
  readonly kind: "component";
};

/**
 * A component type whose call signature takes a narrower patch: the same object, the same
 * store, the compiler refuses what the game's generated keys do not know.
 *
 * @example
 * ```ts
 * const Sprite: Narrowed<{ texture: string }, { texture?: "board.cell" }> = component("Sprite", { texture: "" });
 * Sprite({ texture: "board.cell" }).value.texture; // "board.cell"
 * ```
 */
export type Narrowed<Value extends object, Patch> = Omit<ComponentType<Value>, never> &
  ((patch?: Patch) => ComponentValue<Value>);

/**
 * A resource type made by `resource()`: one mutable object per world, made on first read from a
 * deep clone of the plain defaults, or by one call of the factory default.
 *
 * @example
 * ```ts
 * const Pointer: ResourceType<{ x: number; y: number }> = resource("Pointer", { x: 0, y: 0 });
 * Pointer.resourceName; // "Pointer"
 * ```
 */
export type ResourceType<Value extends object> = {
  readonly resourceName: string;
  /** The frozen plain defaults, or the factory a world calls once on first read. */
  readonly defaults: Readonly<Value> | (() => Value);
};

/**
 * A query term marked as written by `mut()`. Its only effect is change detection: every row it
 * yields is marked changed, written or not; a system that writes only some rows queries the plain
 * term and calls `set` (README, "Marking what changed").
 *
 * @example
 * ```ts
 * const written: Mut<{ x: number }> = mut(Transform);
 * written.kind; // "mut"
 * ```
 */
export type Mut<Value extends object> = {
  readonly kind: "mut";
  readonly of: ComponentHandle<Value>;
};

/**
 * A `mut()` term with its data type erased, as the world stores it.
 *
 * @example
 * ```ts
 * const term: AnyMut = { kind: "mut", of: { componentName: "Transform", kind: "component" } };
 * ```
 */
export type AnyMut = { readonly kind: "mut"; readonly of: AnyComponentType };

/**
 * One term of a query: a component type, a tag type, or a `mut()` of a component type.
 *
 * @example
 * ```ts
 * const terms: QueryTerm[] = [mut(Transform), Sprite, Held];
 * ```
 */
export type QueryTerm = AnyComponentType | AnyMut;

/**
 * The value a query yields for one term: writable for `mut()`, `true` for a tag, read-only for a
 * plain component.
 *
 * @example
 * ```ts
 * type Written = ValueOf<Mut<{ x: number }>>; // { x: number }
 * ```
 */
export type ValueOf<Term> =
  Term extends Mut<infer Value>
    ? Value
    : Term extends TagType
      ? true
      : Term extends ComponentHandle<infer Value>
        ? Readonly<Value>
        : never;

/**
 * The value part of a query row, one entry per term, in term order.
 *
 * @example
 * ```ts
 * type Values = QueryValues<[TagType]>; // [true]
 * ```
 */
export type QueryValues<Terms extends readonly QueryTerm[]> = {
  -readonly [Index in keyof Terms]: ValueOf<Terms[Index]>;
};

/**
 * One row a query yields: the entity, then one value per term.
 *
 * @example
 * ```ts
 * type Row = QueryTuple<[ComponentType<{ x: number }>]>; // [Entity, Readonly<{ x: number }>]
 * ```
 */
export type QueryTuple<Terms extends readonly QueryTerm[]> = [Entity, ...QueryValues<Terms>];

/**
 * What a system receives next to its entities: the world, the mutable resources, the frozen model
 * snapshot of the frame and the frame's `Time`. A system may read pure game rules; it never
 * writes the model. A system plays animations through `res(AnimPlayer)`, the resource `anim`
 * writes when it starts.
 *
 * @example
 * ```ts
 * const run = (entities: Iterable<[Entity]>, ctx: SystemContext): void => {
 *   ctx.res(Pointer).x = 0;
 *   ctx.time.delta; // 16
 *   ctx.resumed; // false: the system ran in the frame before
 *   ctx.entered; // false: no new mount of its scene since the run before
 * };
 * ```
 */
export type SystemContext = {
  readonly world: EcsApi;
  res<Value extends object>(resource: ResourceType<Value>): Value;
  readonly snapshot: Snapshot;
  readonly time: Readonly<Time>;
  /**
   * True on the first run after one or more of this system's runs were skipped: its query had no entity, or none of
   * its `scenes` was mounted or leaving. Nothing was kept for it while it slept: `world.changed()` holds this frame's
   * changes only, so a system that caches what it drew, or remembers what it saw last, starts over from the
   * components when this is true. False on every other run. Read it during the run.
   */
  readonly resumed: boolean;
  /**
   * True on the first run after the mounted scene became one of this system's `scenes` (any scene for a system
   * without `scenes`), and on its very first run. Every entry counts, also a return while the scene still leaves:
   * its runs then never skipped, so `resumed` stays false. False on every other run, and on the runs while its scene
   * only leaves. A scene's leave ends the named loops asked while it was mounted, so a system that keeps a loop
   * playing asks for it again when this is true. Read it during the run.
   *
   * @example
   * ```ts
   * // The ward leaves into a memory and comes back 300 ms later, before its exit played out:
   * // the leave ended the rain, and the first run after the return asks for it again.
   * const rainStart = defineAnimation("location.rainStart", {
   *   slots: {},
   *   build: () => sfx("ep06.sounds.rain-window", { id: "location.rain", loop: true, fadeMs: 800 })
   * });
   *
   * system({
   *   name: "location.rainBed",
   *   phase: "input",
   *   query: [],
   *   scenes: ["ward"],
   *   run: (_rows, { res, entered }) => {
   *     // true on the first run after each mount of the ward, the quick return too
   *     if (entered) res(AnimPlayer).play(rainStart, {});
   *   }
   * });
   * ```
   */
  readonly entered: boolean;
};

/**
 * A system definition, typed over its query tuple. A system with a query runs only while its query
 * can match: before each run the world looks at the store of every term, and when one of them holds
 * no entity the run is skipped (no walk, no `mut()` mark, no timing). A system without a query
 * always runs. `scenes` limits either kind to some scenes.
 *
 * @example
 * ```ts
 * const bob: SystemDefinition<[ComponentType<{ y: number }>]> = {
 *   name: "bob",
 *   phase: "animate",
 *   query: [Transform],
 *   run: entities => {
 *     for (const [, transform] of entities) transform.y; // read-only
 *   }
 * };
 * ```
 */
export type SystemDefinition<Terms extends readonly QueryTerm[]> = {
  readonly name: string;
  readonly phase: WorldPhase;
  readonly query: Terms;
  /**
   * The scenes the system runs on: it runs only while one of them is mounted or leaving. A scene
   * leaves from the switch that replaces it until nothing carries `Exiting` any more, so the exits
   * of its JSX elements play to the end; any exit counts, also one of the next scene, so a leave may
   * last longer than the scene's own exits. The next scene's entities already stand during a leave:
   * a query that matches them too hands them to the system, so it writes only its own scene's
   * entities. Left out, the system runs on every scene. Read once, when the system registers. A dev
   * build throws at start for a name no feature declares as a scene. For a system without a query,
   * or one whose entities stand on every screen.
   *
   * @example
   * ```ts
   * // features/board/world/systems/idle.ts: no query, so `scenes` alone keeps it to the board.
   * const BoardIdle = resource("BoardIdle", { ms: 0 });
   * export const idle = system({
   *   name: "board.idle",
   *   phase: "animate",
   *   query: [],
   *   scenes: ["board"],
   *   run: (_rows, { res, time }) => {
   *     res(BoardIdle).ms += time.delta;
   *   }
   * });
   * // On the ward it is not run and BoardIdle.ms stands still. On the board it grows by each
   * // frame's delta. After the switch to the ward it runs while the board's elements play their
   * // exit, then not any more.
   * ```
   */
  readonly scenes?: readonly string[];
  /**
   * Runs the system once a frame in its phase, unless it is skipped: a term of its `query` has no
   * entity, or none of its `scenes` is mounted or leaving. `entities` walks the declared `query`
   * once; every row it hands out is the same array, rewritten for the next row, so a row is valid
   * until the next row. A system that keeps a row copies what it keeps:
   * `const [entity, transform] = row`. `ecs.query()` called inside `run` hands out a new array per
   * row. Work that must happen when the query has no entity (end a press, reset a resource) belongs
   * in a system without a query.
   */
  run(entities: Iterable<QueryTuple<Terms>>, ctx: SystemContext): void;
};

/**
 * The `SystemContext` of one game: the same context, with the snapshot typed by the game's player
 * and session.
 *
 * @example
 * ```ts
 * const looks = (rows: Iterable<[Entity]>, ctx: SystemContextOf<{ board: { cells: number[] } }, {}>): number =>
 *   ctx.snapshot.player.board.cells.length; // 64 on the board of 8 by 8
 * ```
 */
export type SystemContextOf<Player, Session> = Omit<SystemContext, "snapshot"> & {
  readonly snapshot: SnapshotOf<Player, Session>;
};

/**
 * A system definition of one game: `run` reads the snapshot typed by its player and session.
 *
 * @example
 * ```ts
 * const looks: GameSystemDefinition<[typeof Transform], { board: { cells: number[] } }, {}> = {
 *   name: "board.looks",
 *   phase: "animate",
 *   query: [Transform],
 *   run: (rows, { snapshot }) => void snapshot.player.board.cells
 * };
 * ```
 */
export type GameSystemDefinition<Terms extends readonly QueryTerm[], Player, Session> = Omit<
  SystemDefinition<Terms>,
  "run"
> & {
  run(entities: Iterable<QueryTuple<Terms>>, ctx: SystemContextOf<Player, Session>): void;
};

/**
 * `system` bound to one game's player and session, as the kit of `defineGame` hands it: the same
 * function, and the result goes where the world takes a system.
 *
 * @example
 * ```ts
 * const { system } = defineGame<{ player: { board: { cells: number[] } }; session: {}; assets: string; strings: {} }>();
 * system({ name: "board.looks", phase: "animate", query: [Transform], run: (rows, { snapshot }) => void snapshot.player.board.cells });
 * ```
 */
export type SystemFor<Player, Session> = <const Terms extends readonly QueryTerm[]>(
  definition: GameSystemDefinition<Terms, Player, Session>
) => SystemDefinition<Terms>;

/**
 * A system with its query tuple erased, as the world stores it.
 *
 * @example
 * ```ts
 * const entry: AnySystem = { name: "bob", phase: "animate", query: [], run: () => {} };
 * ```
 */
export type AnySystem = {
  readonly name: string;
  readonly phase: WorldPhase;
  readonly query: readonly QueryTerm[];
  /** As `SystemDefinition.scenes`: the scenes it runs on, every scene when left out. */
  readonly scenes?: readonly string[];
  /** As `SystemDefinition.run`: one row array per walk, valid until the next row. */
  run(entities: Iterable<readonly unknown[]>, ctx: SystemContext): void;
};

/** One component store, keyed by entity: a component's value, `true` for a tag. */
export type ComponentStore = Map<Entity, object | true>;

/**
 * One registered system, the frame it was registered in, its query resolved once, the walk the
 * runner resets for every run, the stores its check reads and its scenes. A system registered
 * during a frame runs from the next frame on. Module state: no game reads it.
 */
export type SystemEntry = {
  readonly definition: AnySystem;
  readonly frame: number;
  readonly plan: QueryPlan;
  /**
   * The store of each term, in term order, kept once it exists: a store lives as long as the
   * systems of its world, so the check before a run reads sizes and looks nothing up.
   * `undefined` for a term no entity carried yet.
   */
  readonly stores: Array<ComponentStore | undefined>;
  /** The scenes it runs on, read once at registration; `undefined` for every scene. */
  readonly scenes: readonly string[] | undefined;
  /** Its last chance to run was skipped: the next run is told so with `resumed`. */
  skipped: boolean;
  /** The `mounts` of the scene state at the last entry it was told of; -1 before its first run. */
  entry: number;
  /** A feature brought it: its rows pass over the entities of a scene built aside (F155). */
  readonly hidesAside?: boolean;
  /**
   * One of the tail of phase `sync` (the sampler, the filters, `renderer.sync`): the commands the systems before it
   * queued are applied before it runs, so the draw sees them and their changes. Read once, at registration.
   */
  readonly tail?: boolean;
  /**
   * The walk of the declared query, made at registration; `undefined` for an empty query, which
   * the runner never walks. An entry built without one gets it on its first run.
   */
  walk?: SystemWalk | undefined;
};

/**
 * Which scene is mounted and which are still leaving, as `scenes` tells the world with
 * `ecs.setScene`: what a system with `scenes` runs on. Changed at a scene switch only; a phase
 * reads it.
 */
export type SceneState = {
  /** The mounted scene, `undefined` before the first switch. */
  mounted: string | undefined;
  /** How many times the mounted scene changed: an entry of the systems on it is a new value here. */
  mounts: number;
  /** The scenes a switch replaced while something still carries `Exiting`, oldest first; no repeats. */
  leaving: string[];
  /** The scene ids the features declare, read at start for the dev check of `scenes`; `undefined` before. */
  declared: ReadonlySet<string> | undefined;
};

/**
 * A structural change queued while a phase runs. Applied in call order when the phase ends.
 *
 * @example
 * ```ts
 * const command: Command = { kind: "remove", entity: 1_048_576, component: "Held" };
 * ```
 */
export type Command =
  | { kind: "attach"; entity: Entity; components: readonly AnyComponentValue[] }
  | { kind: "despawn"; entity: Entity }
  | { kind: "despawnOwnedBy"; owner: Owner }
  | { kind: "add"; entity: Entity; value: AnyComponentValue }
  | { kind: "remove"; entity: Entity; component: string };

/**
 * A structural listener registered with `onAdded` or `onRemoved`.
 *
 * @example
 * ```ts
 * const hook: StructuralHook = (entity, value) => void entity + String(value);
 * ```
 */
export type StructuralHook = (entity: Entity, value: unknown) => void;

/**
 * The frozen model snapshot of one frame, kept so four phases read it once. One object per world,
 * rewritten when a new frame reads its snapshot.
 */
export type FrameSnapshot = { frame: number; snapshot: Snapshot };

/**
 * The context the runner hands every system of one world: one object, made at the first phase
 * run, whose `time` and `snapshot` are rewritten for every phase.
 */
export type PhaseContext = {
  /** The ecs API the systems of this world receive. */
  readonly world: EcsApi;
  /** The resource reader, one function per world. */
  readonly res: <Value extends object>(resource: ResourceType<Value>) => Value;
  /** The frozen model snapshot of the running frame. */
  snapshot: Snapshot;
  /** The running frame's `Time`. */
  time: Readonly<Time>;
  /** Written before every run: the system's last chance to run before this one was skipped. */
  resumed: boolean;
  /** Written before every run: its scene was mounted since its run before (F243). */
  entered: boolean;
};

/**
 * The JSON kind of one component field, read from its default value: what the editor's component
 * palette shows next to the field name. A nested shape is not described; `defaults` carries it.
 *
 * @example
 * ```ts
 * const kinds: Record<string, FieldKind> = { x: "number", pivot: "object", tags: "array" };
 * ```
 */
export type FieldKind = "number" | "string" | "boolean" | "object" | "array" | "null";

/**
 * One component or tag type the world met, as `ecs.schema()` lists it.
 *
 * @example
 * ```ts
 * const held: ComponentSchema = {
 *   name: "Held", kind: "tag", json: true, fields: {}, defaults: true, owned: []
 * };
 * const display: ComponentSchema = {
 *   name: "Display", kind: "component", json: false, fields: {}, defaults: null, owned: []
 * };
 * ```
 */
export type ComponentSchema = {
  /** The storage name, `componentName`. */
  name: string;
  kind: "component" | "tag";
  /** False when the defaults are not JSON, as `Display`'s: `fields` is then `{}` and `defaults` `null`. */
  json: boolean;
  /** Field name to the JSON kind of its default. */
  fields: Record<string, FieldKind>;
  /** The defaults as JSON; `true` for a tag. */
  defaults: Json;
  /** The fields a plugin writes and a view never does; `[]` for a tag. */
  owned: readonly string[];
};

/**
 * The first and the last value of one component inside a frame window. `null` on a side means
 * the entity did not carry the component there: component values are objects or `true`, never
 * `null`.
 *
 * @example
 * ```ts
 * const levelUp: ComponentChange = { from: { level: 2 }, to: { level: 3 } };
 * const picked: ComponentChange = { from: null, to: true }; // the tag Held was added
 * ```
 */
export type ComponentChange = { from: Json | null; to: Json | null };

/**
 * What happened to one entity between two frames: who owns it, where it lives now, whether it
 * came, went or changed, and every component that really changed.
 *
 * @example
 * ```ts
 * const merged: EntityDiff = {
 *   id: 1_048_577,
 *   owner: { kind: "projection", name: "board.items" },
 *   key: { projection: "board.items", key: "i7" },
 *   change: "changed",
 *   components: { Level: { from: { level: 2 }, to: { level: 3 } } }
 * };
 * ```
 */
export type EntityDiff = {
  id: Entity;
  owner: Owner;
  /** The live address at read time; `undefined` once the entity is gone, or when it has no key. */
  key: ProjectionKey | undefined;
  change: "spawned" | "despawned" | "changed";
  components: Record<string, ComponentChange>;
};

/**
 * What changed between the world at the end of frame `from` and the world at the end of frame
 * `to`, as `ecs.diff` answers it. The entities are sorted by id.
 *
 * @example
 * ```ts
 * const quiet: FrameDiff = { from: 120, to: 180, entities: [] };
 * ```
 */
export type FrameDiff = { from: number; to: number; entities: readonly EntityDiff[] };

/**
 * One record of the frame history: one component of one entity, before and after. `null` means
 * absent, so a spawn records `from: null` and a despawn `to: null`.
 *
 * @example
 * ```ts
 * const levelUp: HistoryChange = {
 *   id: 1_048_577,
 *   owner: { kind: "projection", name: "board.items" },
 *   component: "Level",
 *   from: { level: 2 },
 *   to: { level: 3 }
 * };
 * ```
 */
export type HistoryChange = {
  id: Entity;
  owner: Owner;
  component: string;
  from: Json | null;
  to: Json | null;
};

/**
 * The records of one frame, and the entities that frame spawned and despawned: a record alone
 * cannot tell a spawn from a component added to a live entity.
 *
 * @example
 * ```ts
 * const quiet: HistorySlot = { frame: 96, changes: [], count: 0, spawned: [], despawned: [] };
 * ```
 */
export type HistorySlot = {
  frame: number;
  /** The records of this frame are the first `count`; the ones after them are spares kept for reuse. */
  changes: HistoryChange[];
  /** How many of `changes` belong to this frame. */
  count: number;
  spawned: Entity[];
  despawned: Entity[];
};

/**
 * The last recorded JSON of one live entity: its owner and its components by name.
 */
export type ShadowEntry = { owner: Owner; components: Map<string, Json> };

/**
 * The frame history of a dev build: one shadow copy of the world as JSON and a ring of the
 * records of the last frames, one slot per frame at index `frame % HISTORY_FRAMES`.
 */
export type History = {
  /** The last recorded JSON of every live entity. */
  shadow: Map<Entity, ShadowEntry>;
  /** `HISTORY_FRAMES` long. */
  slots: Array<HistorySlot | undefined>;
  /** The last frame recorded, `undefined` before the first one. */
  newest: number | undefined;
  /** The frame the recording started on: the shadow is the world at its end. */
  started: number | undefined;
  /** Rows marked and rows that changed, per component, over the current window of frames. */
  marks: Map<string, MarkCount>;
  /** The same counts in the order they were made, walked when a window closes: no iterator a frame. */
  markList: MarkCount[];
  /** Recorded frames in the current window; the counts are judged and zeroed at `HISTORY_FRAMES`. */
  markFrames: number;
  /** The components `world:mut-unchanged` already named: each is named once. */
  warned: Set<string>;
};

/**
 * Rows of one component marked changed in a window of frames, and how many of them changed.
 */
export type MarkCount = { component: string; marked: number; changed: number };

/**
 * The entities marked changed for one component in the current frame, each once, in mark order.
 * Both collections are kept from frame to frame, so a frame's marks allocate nothing once they
 * have grown to its size.
 */
export type ChangeList = {
  /** The marked entities of this frame, in mark order: what `changed()` hands out. */
  readonly entities: Entity[];
  /** Entity to the frame stamp of its last mark; a stamp of the current frame is a repeat. */
  readonly frames: Map<Entity, number>;
};

/**
 * A plan `ecs.query()` remembers: the plan, and the type objects and `mut()` places it was made
 * for, compared by identity at every call.
 */
export type KnownPlan = {
  readonly plan: QueryPlan;
  readonly types: readonly AnyComponentType[];
  readonly written: readonly boolean[];
};

/**
 * ecs module state.
 */
export type EcsState = {
  generations: number[];
  free: number[];
  owners: Map<Entity, Owner>;
  /** Key is `"kind:name"` of the owner. */
  byOwner: Map<string, Set<Entity>>;
  types: Map<string, AnyComponentType>;
  stores: Map<string, Map<Entity, object | true>>;
  /** The store of each type object that was read, written or asked through, once it has one. */
  typeStores: Map<AnyComponentType, Map<Entity, object | true>>;
  resources: Map<string, object>;
  /** The value of each resource type object that was read, so a read is one lookup. */
  resourceSlots: Map<ResourceType<object>, object>;
  /**
   * The type object stored under each engine resource name (`"Now"`, `"Pointer"`, …), so a game
   * resource of the same name is refused instead of sharing the engine's value.
   */
  engineResources: Map<string, object>;
  systems: Record<WorldPhase, SystemEntry[]>;
  running: WorldPhase | undefined;
  commands: Command[];
  /** The change list of each component marked since the world began, emptied at every `signals`. */
  changed: Map<string, ChangeList>;
  /** The stamp of the current frame's marks, moved on by every clear of the change lists. */
  changeFrame: number;
  added: Map<string, StructuralHook[]>;
  removed: Map<string, StructuralHook[]>;
  ownerLeft: Array<(owner: Owner) => void>;
  mode: WorldMode;
  offFrame: Array<() => void>;
  frameSnapshot: FrameSnapshot | undefined;
  /** The context of every system run of this world; `undefined` before the first phase ran. */
  phaseContext: PhaseContext | undefined;
  /** The frame history: dev builds only and not with config `history: false`, from the first frame on; `undefined` before it. */
  history: History | undefined;
  /** Time per system of an agent build (H2b); `undefined` without the flag and before start. */
  timing: SystemTiming | undefined;
  /** The row of each timed system in `timing`, by name: a system that comes back keeps its row. */
  timingSlots: Map<string, number>;
  /** A dev build reported a store whose keys changed while a phase walked it: reported once. */
  walkReported: boolean;
  /** The plans of `ecs.query()` by the type of their first term, made once per tuple of types. */
  queryPlans: Map<AnyComponentType, KnownPlan[]>;
  /** The entity lists of ended `ecs.query()` walks, taken by the next walks: no key copy per call. */
  walkLists: Entity[][];
  /** How many entities were despawned since the world began: the sweep looks for dead elements when it moved. */
  despawns: number;
  /** The mounted scene and the leaving ones, for the systems with `scenes`. */
  scene: SceneState;
};

/**
 * ecs module API, `app.world.ecs`: the screen as data. Plain-object components in one store per
 * component type, generational entity ids, a mandatory owner, a command buffer applied between
 * phases, coarse change detection and fixed phases driven by `time`.
 *
 * @example
 * ```ts
 * // A test owns its entities and reads them back.
 * const entity = app.world.ecs.spawn({ kind: "plugin", name: "test" }, [Transform({ x: 10 })]);
 * app.world.ecs.get(entity, Transform); // { x: 10, y: 0, rotation: 0, scale: 1, pivot: { x: 0, y: 0 } }
 * ```
 */
export type EcsApi = {
  /**
   * Registers a system at the end of its phase list. A system registered during a frame runs
   * from the next frame on. In every frame the system is skipped while a term of its query has no
   * entity, or while none of its `scenes` is mounted or leaving.
   *
   * @param definition - The system, built with `system()`.
   * @returns The remover; calling it twice is a no-op.
   * @throws {Error} When a system of that name is already registered, and in a dev build after
   *   start for a name in `scenes` that no feature declares as a scene.
   * @example
   * ```ts
   * // `text` registers its layout system when the plugin starts.
   * const world = ctx.require(worldPlugin);
   * const off = world.ecs.system(measureLabels); // runs from the next frame on which a label exists
   *
   * off(); // the plugin stops
   * ```
   */
  system(definition: AnySystem): () => void;

  /**
   * Creates an entity. The id is reserved and returned at once, also inside a phase, where the
   * components are attached when the phase ends.
   *
   * @param owner - Who owns the entity. Required by the type.
   * @param components - Component and tag values the entity starts with.
   * @returns The new entity id.
   * @example
   * ```ts
   * // `ui` spawns a popup entity it owns, so closing the node frees it in one call.
   * const entity = app.world.ecs.spawn({ kind: "node", name: "reward" }, [
   *   Transform({ x: 540, y: 960 })
   * ]);
   * app.world.ecs.has(entity, Transform); // true
   * ```
   */
  spawn(owner: Owner, components: readonly AnyComponentValue[]): Entity;

  /**
   * Removes every component of an entity, each firing `onRemoved`, frees the index and bumps the
   * generation. A stale id is a no-op.
   *
   * @param entity - The entity to remove.
   * @example
   * ```ts
   * // `ui` closes the popup it spawned. Asking again answers with the empty world.
   * app.world.ecs.despawn(popup);
   * app.world.ecs.has(popup, Transform); // false
   * ```
   */
  despawn(entity: Entity): void;

  /**
   * Despawns exactly the entities of one owner and tells `projection` that the owner left.
   *
   * @param owner - The owner whose entities go.
   * @example
   * ```ts
   * // A test cleans up after itself without touching the projections of the game.
   * app.world.ecs.despawnOwnedBy({ kind: "plugin", name: "test" });
   * app.world.ecs.snapshot(); // { mode: "live", entities: [], resources: {} }
   * ```
   */
  despawnOwnedBy(owner: Owner): void;

  /**
   * Reads a component value. A stale id or a missing component gives `undefined`.
   *
   * @param entity - The entity to read.
   * @param component - The component type.
   * @returns The stored value, read-only, or `undefined`.
   * @example
   * ```ts
   * // `input` asks whether the entity under the finger may be dragged.
   * const world = ctx.require(worldPlugin);
   * world.ecs.get(hit, Draggable); // { payload: { id: "i7" } }
   * world.ecs.get(hit, DropTarget); // undefined: this item takes no drop
   * ```
   */
  get<Value extends object>(
    entity: Entity,
    component: ComponentHandle<Value>
  ): Readonly<Value> | undefined;

  /**
   * Shallow-merges a patch into a stored component and marks the entity changed for it. Never
   * queued: a `set` inside a phase is visible to the next system of that phase.
   *
   * @param entity - The entity to write.
   * @param component - The component type.
   * @param patch - The fields to overwrite.
   * @throws {Error} When the entity is stale or does not carry the component.
   * @example
   * ```ts
   * // `input` moves the held view with the finger.
   * const world = ctx.require(worldPlugin);
   * world.ecs.set(held, Transform, { x: 420, y: 810 });
   * world.ecs.get(held, Transform); // { x: 420, y: 810, rotation: 0, scale: 1, pivot: { x: 0, y: 0 } }
   * ```
   */
  set<Value extends object>(
    entity: Entity,
    component: ComponentHandle<Value>,
    patch: Partial<Value>
  ): void;

  /**
   * Adds a component value. On an entity that already carries it the value is replaced and the
   * entity is marked changed; no `onAdded` fires.
   *
   * @param entity - The entity to write.
   * @param value - The component or tag value, built by calling its type.
   * @example
   * ```ts
   * // `text` gives the label entity its display object once the atlas is there.
   * const world = ctx.require(worldPlugin);
   * world.ecs.add(label, Display({ object: bitmapText }));
   * world.ecs.has(label, Display); // true
   * ```
   */
  add(entity: Entity, value: AnyComponentValue): void;

  /**
   * Removes a component. Fires `onRemoved` when the entity carried it.
   *
   * @param entity - The entity to write.
   * @param component - The component or tag type to drop.
   * @example
   * ```ts
   * // `text` drops the display object when the label leaves the screen.
   * const world = ctx.require(worldPlugin);
   * world.ecs.remove(label, Display);
   * world.ecs.has(label, Display); // false
   * ```
   */
  remove(entity: Entity, component: AnyComponentType): void;

  /**
   * Tells whether an entity carries a component or tag. False for a stale id.
   *
   * @param entity - The entity to read.
   * @param component - The component or tag type.
   * @returns True when the entity carries it.
   * @example
   * ```ts
   * // `input` never hit-tests a view that is on its way out.
   * const world = ctx.require(worldPlugin);
   * world.ecs.has(candidate, Exiting); // true while the merge animation plays
   * ```
   */
  has(entity: Entity, component: AnyComponentType): boolean;

  /**
   * Adds a tag. Structural and idempotent.
   *
   * @param entity - The entity to write.
   * @param tagType - The tag type.
   * @example
   * ```ts
   * // `input` marks the view under the finger while the drag runs.
   * const world = ctx.require(worldPlugin);
   * world.ecs.tag(dragged, Held);
   * world.ecs.has(dragged, Held); // true
   * ```
   */
  tag(entity: Entity, tagType: TagType): void;

  /**
   * Removes a tag. Structural and idempotent.
   *
   * @param entity - The entity to write.
   * @param tagType - The tag type.
   * @example
   * ```ts
   * // `input` releases the view on pointer up.
   * const world = ctx.require(worldPlugin);
   * world.ecs.untag(dragged, Held);
   * world.ecs.has(dragged, Held); // false
   * ```
   */
  untag(entity: Entity, tagType: TagType): void;

  /**
   * Walks the store of the FIRST term in insertion order and keeps the entities that carry every
   * term. Deterministic. A `mut()` term marks every yielded entity changed for that component
   * (README, "Marking what changed"). Inside a system the walk reads the store live (changes are
   * queued until the phase ends); outside one it walks the keys taken at the start. Every row of
   * `ecs.query()` is a new array: keep it if you like. The rows a system's `run` gets for its
   * declared `query` are not: they share one array, valid until the next row. Put the rarest
   * component first: the walk visits its store.
   *
   * @param terms - Component types, tag types and `mut()` terms.
   * @returns The matching rows: the entity and one value per term.
   * @example
   * ```ts
   * // `renderer.sync` walks every sprite that has a place on the screen.
   * for (const [entity, sprite, transform] of app.world.ecs.query(Sprite, Transform)) {
   *   display.get(entity)?.position.set(transform.x, transform.y);
   *   sprite.texture; // "board.item-red-1"
   * }
   * ```
   */
  query<const Terms extends readonly QueryTerm[]>(...terms: Terms): Iterable<QueryTuple<Terms>>;

  /**
   * Returns the one mutable value of a resource, made on first read: a deep clone of its plain
   * defaults, or what its factory default returns, called once per world.
   *
   * @param resourceType - The resource type.
   * @returns The mutable resource value.
   * @example
   * ```ts
   * // `input` writes the pointer once per frame; every game system reads the same object.
   * const world = ctx.require(worldPlugin);
   * const pointer = world.ecs.resource(Pointer);
   * pointer.down = true;
   * ```
   */
  resource<Value extends object>(resourceType: ResourceType<Value>): Value;

  /**
   * Registers a listener for the moment a component is added, called when the structural change
   * is applied. A throwing listener is logged and the others still run.
   *
   * @param component - The component type to watch.
   * @param fn - Called with the entity and the stored value.
   * @returns The remover; calling it twice is a no-op.
   * @example
   * ```ts
   * // `renderer.sync` creates a Pixi object for every new sprite.
   * const world = ctx.require(worldPlugin);
   * const off = world.ecs.onAdded(Sprite, (entity, sprite) => {
   *   objects.set(entity, makeSprite(sprite.texture));
   * });
   *
   * off(); // the renderer stops
   * ```
   */
  onAdded<Value extends object>(
    component: ComponentHandle<Value>,
    fn: (entity: Entity, value: Readonly<Value>) => void
  ): () => void;

  /**
   * Registers a listener for the moment a tag is added: `tag` on an entity without it, or a spawn
   * that carries it. A tag has no value, so the listener gets the entity only.
   *
   * @param tagType - The tag type to watch.
   * @param fn - Called with the entity that got the tag.
   * @returns The remover; calling it twice is a no-op.
   * @example
   * ```ts
   * // `ui` shows the pressed look while `input` holds the `Pressed` tag on a button.
   * const world = ctx.require(worldPlugin);
   * const off = world.ecs.onAdded(Pressed, entity => markPointer(entity, "pressed", true));
   *
   * world.ecs.tag(button, Pressed); // markPointer(button, "pressed", true)
   * off(); // ui stops
   * ```
   */
  onAdded(tagType: TagType, fn: (entity: Entity) => void): () => void;

  /**
   * Registers a listener for the moment a component is removed.
   *
   * @param component - The component type to watch.
   * @param fn - Called with the entity and the value it had.
   * @returns The remover; calling it twice is a no-op.
   * @example
   * ```ts
   * // `renderer.sync` destroys the Pixi object of a sprite that left.
   * const world = ctx.require(worldPlugin);
   * const off = world.ecs.onRemoved(Sprite, entity => {
   *   objects.get(entity)?.destroy();
   *   objects.delete(entity);
   * });
   *
   * off(); // the renderer stops
   * ```
   */
  onRemoved<Value extends object>(
    component: ComponentHandle<Value>,
    fn: (entity: Entity, value: Readonly<Value>) => void
  ): () => void;

  /**
   * Registers a listener for the moment a tag is removed: `untag` on an entity that had it, or a
   * despawn. The listener gets the entity only.
   *
   * @param tagType - The tag type to watch.
   * @param fn - Called with the entity that lost the tag.
   * @returns The remover; calling it twice is a no-op.
   * @example
   * ```ts
   * // `ui` drops the pressed look when `input` releases the button.
   * const world = ctx.require(worldPlugin);
   * const off = world.ecs.onRemoved(Pressed, entity => markPointer(entity, "pressed", false));
   *
   * world.ecs.untag(button, Pressed); // markPointer(button, "pressed", false)
   * off(); // ui stops
   * ```
   */
  onRemoved(tagType: TagType, fn: (entity: Entity) => void): () => void;

  /**
   * The coarse change set of the frame, cleared in `time` phase `signals` after every `sync`
   * system ran. It is the world's own list, in mark order, each entity once: walk it in the frame
   * and copy what you keep, because the clear empties it in place. A component nothing marked
   * answers one shared empty list. Asking allocates nothing. Inside a system nothing leaves the
   * list until the phase ends. Outside a phase a despawn, or a removal of the component, takes the
   * entity out at once and the entities after it move up, so a loop that despawns or removes
   * outside a phase walks a copy: `const copy = [...ecs.changed(C)]`.
   *
   * @param component - The component type to ask about.
   * @returns The entities marked changed for it this frame.
   * @example
   * ```ts
   * // `renderer.sync` moves only what moved.
   * for (const entity of app.world.ecs.changed(Transform)) {
   *   const transform = app.world.ecs.get(entity, Transform);
   *   display.get(entity)?.position.set(transform?.x ?? 0, transform?.y ?? 0);
   * }
   * ```
   */
  changed(component: AnyComponentType): Iterable<Entity>;

  /**
   * The effective mode: `"fast"` while the flow walks fast, otherwise the stored one.
   *
   * @returns The mode the frame runs in.
   * @example
   * ```ts
   * // A test checks that a fast walk froze the tweens.
   * app.flow.setMode("fast");
   * app.world.ecs.mode(); // "fast", even though setMode was never called on the world
   * ```
   */
  mode(): WorldMode;

  /**
   * Stores the world mode. `"fast"` finishes every motion and flushes every despawn queue at once.
   *
   * @param mode - The new stored mode.
   * @example
   * ```ts
   * // A headless test wants the final picture without stepping frames.
   * app.world.ecs.setMode("fast");
   * app.world.ecs.mode(); // "fast"
   * ```
   */
  setMode(mode: WorldMode): void;

  /**
   * Tells the world which scene is mounted now, for the systems that list `scenes`. The scene
   * mounted before it, and any scene still leaving, keep their systems running until nothing
   * carries `Exiting` any more: the elements of their JSX views played their exit (the views themselves
   * go at the switch). Each system reads it
   * before its next run. The same scene again changes nothing. `scenes` calls it in the block that
   * mounts a scene; a game never needs to.
   *
   * @param scene - The id of the scene now mounted.
   * @example
   * ```ts
   * // scenes, in the block that replaces the ward with the board:
   * ctx.require(worldPlugin).ecs.setScene("board");
   * // In the next frame a system with scenes: ["board"] runs. One with scenes: ["ward"] runs
   * // until the ward's elements played their exit, then sleeps.
   * ```
   */
  setScene(scene: string): void;

  /**
   * The component type behind a name. A type registers itself on first use, so a name nobody
   * wrote, read or queried yet is unknown.
   *
   * @param name - The storage name of the component.
   * @returns The type, or `undefined` when the world never met it.
   * @example
   * ```ts
   * // `text` resolves the component a label binds its number to.
   * const world = ctx.require(worldPlugin);
   * const type = world.ecs.typeOf("Coins"); // the Coins component, registered when it was written
   * const pose = type === undefined ? undefined : world.ecs.get(counter, type);
   *
   * pose?.amount; // 120
   * ```
   */
  typeOf(name: string): AnyComponent | undefined;

  /**
   * The owner of an entity, which is also the liveness check: a stale id has none, also after its
   * index came back with a new generation. `projection` asks before it hands out a view handle for
   * an entity another plugin owns; `renderer` asks before it forgets the filters of an entity whose
   * visual left.
   *
   * @param entity - The entity to ask about.
   * @returns The owner, or `undefined` when the id is stale.
   * @example
   * ```ts
   * // renderer forgets the filter slots of an entity only after it despawned
   * const ecs = ctx.require(worldPlugin).ecs;
   * ecs.ownerOf(button); // { kind: "projection", name: "hud" }
   * ecs.despawn(button);
   * ecs.ownerOf(button); // undefined
   * ```
   */
  ownerOf(entity: Entity): Owner | undefined;

  /**
   * How many entities live now: every id `spawn` handed out that no despawn took back, the views
   * of the projections and the layers included. It reads a size the world keeps, so it allocates
   * nothing and a monitor may call it every second. A screen entered and left returns the count to
   * where it was; a count that grows with every visit is a leak.
   *
   * @returns The number of live entities.
   * @example
   * ```ts
   * // A test that spawns an entity sees it counted until the despawn.
   * const before = app.world.ecs.count();
   * const coin = app.world.ecs.spawn({ kind: "plugin", name: "test" }, [Transform({ x: 10 })]);
   * app.world.ecs.count(); // before + 1
   * app.world.ecs.despawn(coin);
   * app.world.ecs.count(); // before
   * ```
   */
  count(): number;

  /**
   * The whole world as plain JSON, sorted by entity index. A component value that is not JSON is
   * left out and its name is listed in `skipped`.
   *
   * @returns The world as JSON: the mode, the entities and the resources.
   * @example
   * ```ts
   * // A test asserts what the board holds after the first reconcile.
   * app.world.ecs.snapshot();
   * // { mode: "live", entities: [{ id: 1048576, index: 0, generation: 1,
   * //   owner: { kind: "projection", name: "board.items" },
   * //   components: { Layer: { name: "items" } }, skipped: [] }], resources: {} }
   * ```
   */
  snapshot(): WorldSnapshot;

  /**
   * What changed between the world at the end of frame `from` and the world at the end of frame
   * `to`: one entry per entity, sorted by id, with the first and the last value of every
   * component that really changed. A value that went and came back inside the window is left
   * out, and so is an entity spawned and despawned inside it. Dev builds only: the world keeps
   * the change records of the last 120 frames, unless the world config `history` is `false`.
   *
   * @param from - The frame the window starts after.
   * @param to - The last frame of the window.
   * @returns The entities that changed, spawned or despawned in the window.
   * @throws {Error} In a production build, with `history: false`, for a frame outside the last 120,
   *   and when `from` is after `to`.
   * @example
   * ```ts
   * // The editor asks what the last second of play changed: item i7 merged up to level 3.
   * app.world.ecs.diff(120, 180);
   * // { from: 120, to: 180, entities: [{ id: 1048577,
   * //   owner: { kind: "projection", name: "board.items" },
   * //   key: { projection: "board.items", key: "i7" }, change: "changed",
   * //   components: { Level: { from: { level: 2 }, to: { level: 3 } } } }] }
   * ```
   */
  diff(from: number, to: number): FrameDiff;

  /**
   * Every component and tag type the world met, sorted by name: its kind, whether its defaults
   * are JSON, the JSON kind of each field, the defaults and the fields a plugin owns. A type
   * registers on first use, so the list is what the world has met so far, not what the game
   * declared. Every call builds a new list.
   *
   * @returns One entry per type.
   * @example
   * ```ts
   * // The editor's component palette shows the fields of Transform.
   * app.world.ecs.schema().find(entry => entry.name === "Transform");
   * // { name: "Transform", kind: "component", json: true,
   * //   fields: { x: "number", y: "number", rotation: "number", scale: "number", pivot: "object" },
   * //   defaults: { x: 0, y: 0, rotation: 0, scale: 1, pivot: { x: 0, y: 0 } }, owned: [] }
   * ```
   */
  schema(): readonly ComponentSchema[];
};

/**
 * ecs methods the plugin root calls: frame phases, the owner listener, the clears. Not public.
 */
export type EcsInternal = {
  /**
   * Registers a system a feature brought: as `system`, and the rows of its declared `query` pass
   * over the entities of a scene built aside until the commit (F155). `world.query()`, `get` and
   * `has` inside its `run` still read them.
   *
   * @param definition - The system.
   * @returns The remover.
   */
  featureSystem(definition: AnySystem): () => void;

  /**
   * Registers a listener for `despawnOwnedBy`, so `projection` can drop the views of an owner
   * that left.
   *
   * @param fn - Called with the owner whose entities were despawned.
   * @returns The remover.
   */
  onOwnerLeft(fn: (owner: Owner) => void): () => void;

  /**
   * Runs the systems of one phase, then flushes the command buffer.
   *
   * @param phase - The phase to run.
   * @param time - The frame's `Time`.
   */
  runPhase(phase: WorldPhase, time: Readonly<Time>): void;

  /**
   * Applies the queued structural commands in call order.
   */
  flush(): void;

  /**
   * Clears every change set. Called in `time` phase `signals`.
   */
  clearChanges(): void;

  /**
   * Drops every entity, component, resource, system and hook.
   */
  clear(): void;
};
