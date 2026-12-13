/**
 * @file world/ecs — the phases: system registration, the effective mode and one phase run.
 */

import type { Snapshot } from "../../model/types";
import { asError } from "../../time/error";
import type { Time } from "../../time/types";
import type { WorldCtx } from "../types";
import { flushCommands } from "./commands";
import { mayMatch, planOf, SystemWalk, systemRows } from "./query";
import { checkScenes, endLeaving, onScene } from "./scenes";
import { resourceValue } from "./storage";
import type {
  AnySystem,
  ComponentStore,
  EcsApi,
  EcsState,
  PhaseContext,
  ResourceType,
  SceneState,
  SystemContext,
  SystemEntry,
  WorldPhase
} from "./types";

/**
 * Time each world system took in the current frame of an agent build: names by registration index, ms in the same order.
 * `names` is a new array each time a system of a new name registers and the same array otherwise, so a reader that
 * kept it sees growth by identity.
 *
 * @example
 * ```ts
 * const timing: SystemTiming = { clock: () => performance.now(), names: ["ward.pan"], ms: Float64Array.of(0.42) };
 * ```
 */
export type SystemTiming = {
  readonly clock: () => number;
  names: readonly string[];
  ms: Float64Array;
};

/** The one phase that runs in every mode, because `renderer.sync` lives in it. */
const ALWAYS = "sync";

/**
 * The name of the system that hands the world to Pixi: the last of its phase, so a frame draws what every system
 * wrote. The renderer registers its system under this name.
 */
export const DRAWS_SYSTEM = "renderer.sync";

/**
 * The name of the system that writes the first sample of the tracks born since the frame step (F241): before the
 * filters and `renderer.sync`, after every other system of its phase, so a track an enter hook of phase `sync` starts
 * is drawn at its start in that frame. `anim` registers its system under this name.
 */
export const SAMPLES_SYSTEM = "anim.sample";

/**
 * The name of the system that writes the filters of the views into Pixi: after the sampler, so a first sample the
 * sampler writes reaches the view's `Alpha` and its other filters in that frame, not one frame late (F241: a window that
 * comes in with an `Alpha` walk was drawn whole in its first frame). `effects` registers its system under this name.
 */
export const FILTERS_SYSTEM = "effects:filters";

/**
 * The name of the system that writes the first sample of the tracks the enter hooks of phase `layout` started (F241):
 * the first of phase `sync`, before every game system, so a game system that reads an entering element (A Memory
 * Missing's `shared.alphaGate`, which switches an `Alpha` filter by the alpha) reads its start pose, not its rest pose.
 * `anim` registers its system under this name.
 */
export const POSES_SYSTEM = "anim.pose";

/** The tail of phase `sync`, in run order: the systems that read the frame's writes for the draw. */
const TAIL: readonly string[] = [SAMPLES_SYSTEM, FILTERS_SYSTEM, DRAWS_SYSTEM];

/**
 * Where a new system goes in the list of its phase: the pose sampler first; a system of the tail (the sampler, the
 * filters, `renderer.sync`) before the first known one that comes after it in the tail; any other system before the
 * first of the tail, so a system registered after them still runs before the draw.
 *
 * @param list - The systems of the phase, in run order.
 * @param name - The name of the new system.
 * @returns The index to insert it at.
 */
function slotOf(list: readonly SystemEntry[], name: string): number {
  if (name === POSES_SYSTEM) return 0;

  const rank = TAIL.indexOf(name);
  const at = list.findIndex(known => TAIL.indexOf(known.definition.name) > rank);

  return at === -1 ? list.length : at;
}

/** Rows a timing table holds before it first grows. */
const TIMING_ROWS = 16;

/** The four phases, in frame order. */
const WORLD_PHASES: readonly WorldPhase[] = ["input", "animate", "layout", "sync"];

/**
 * Gives a timed system its row: the row of an earlier system of the same name, else the next one.
 * A new row replaces `names` with a new array, so a reader that kept the old one sees the growth
 * by identity, and the old array stays as it was. `ms` grows (a new array, the old values copied)
 * only when the row is past its end. Both happen at registration, never per frame.
 *
 * @param state - The ecs branch of the plugin state.
 * @param timing - The timing table.
 * @param name - The system's name.
 */
function giveRow(state: EcsState, timing: SystemTiming, name: string): void {
  if (state.timingSlots.has(name)) return;

  const row = timing.names.length;

  timing.names = [...timing.names, name];
  state.timingSlots.set(name, row);

  if (row < timing.ms.length) return;

  const grown = new Float64Array(timing.ms.length * 2);

  grown.set(timing.ms);
  timing.ms = grown;
}

/**
 * Starts the timing table of an agent build with the page clock `time` handed out, and gives every
 * system registered so far its row. Called once, at the world's start.
 *
 * @param state - The ecs branch of the plugin state.
 * @param clock - The page clock of `time.agentClock()`.
 */
export function startTiming(state: EcsState, clock: () => number): void {
  const timing: SystemTiming = { clock, names: [], ms: new Float64Array(TIMING_ROWS) };

  state.timing = timing;

  for (const phase of WORLD_PHASES) {
    for (const entry of state.systems[phase]) giveRow(state, timing, entry.definition.name);
  }
}

/**
 * The row of a timed system.
 *
 * @param state - The ecs branch of the plugin state.
 * @param name - The system's name.
 * @returns Its row; 0 for a name the table never saw, which cannot happen for a registered system.
 */
function rowOf(state: EcsState, name: string): number {
  return state.timingSlots.get(name) ?? 0;
}

/**
 * The effective mode: a fast walk of the graph makes the world fast, whatever it stored.
 *
 * @param ctx - Domain context of the world plugin.
 * @returns The mode this frame runs in.
 */
export function effectiveMode(ctx: WorldCtx): "live" | "paused" | "fast" {
  return ctx.deps.flow.state().mode === "fast" ? "fast" : ctx.state.ecs.mode;
}

/**
 * Reads the model snapshot of this frame, once. Four phases of one frame see the same object.
 *
 * @param ctx - Domain context of the world plugin.
 * @param time - The frame's `Time`.
 * @returns The frozen snapshot.
 */
export function frameSnapshot(ctx: WorldCtx, time: Readonly<Time>): Snapshot {
  const cached = ctx.state.ecs.frameSnapshot;

  if (cached !== undefined && cached.frame === time.frame) return cached.snapshot;

  const snapshot = ctx.deps.model.store.snapshot();

  // Per frame: the one cache object is rewritten, no new one.
  if (cached === undefined) ctx.state.ecs.frameSnapshot = { frame: time.frame, snapshot };
  else {
    cached.frame = time.frame;
    cached.snapshot = snapshot;
  }

  return snapshot;
}

/**
 * An empty slot for each term of a plan: the stores its check keeps, filled with `push`, so the
 * list is a packed array of its exact length from the start.
 *
 * @param count - The number of terms.
 * @returns The slots, all `undefined`.
 */
function storeSlots(count: number): Array<ComponentStore | undefined> {
  const slots: Array<ComponentStore | undefined> = [];

  for (let index = 0; index < count; index += 1) slots.push(undefined);

  return slots;
}

/**
 * Tells a system of the tail of phase `sync`: the sampler, the filters or `renderer.sync`.
 *
 * @param definition - The system.
 * @returns True for one of the tail.
 */
function isTail(definition: AnySystem): boolean {
  return definition.phase === "sync" && TAIL.includes(definition.name);
}

/**
 * Registers a system at the end of its phase list and returns the remover. In phase `sync` it goes
 * before the tail (the sampler, the filters, `renderer.sync`), which stays last; `anim.pose` goes first. Its query and its `scenes` are read here, once: a
 * later change to the definition is not seen. A dev build checks the `scenes` against the scenes
 * the features declare, once the world started.
 *
 * The rows of a feature's system (`hidesAside`) pass over the entities of a scene built aside
 * until the commit, so it meets the coming scene whole, in one frame (F155); `world.query()`,
 * `get` and `has` inside its `run` still read them. The engine's own systems lay that scene out
 * and draw it, and see it.
 *
 * @param ctx - Domain context of the world plugin.
 * @param definition - The system.
 * @param hidesAside - True for a system a feature brought.
 * @returns The remover; calling it twice is a no-op.
 * @throws {Error} When a system of that name is already registered, and in a dev build for a
 *   name in `scenes` that no feature declares.
 */
export function registerSystem(
  ctx: WorldCtx,
  definition: AnySystem,
  hidesAside = false
): () => void {
  const state = ctx.state.ecs;
  for (const phase of WORLD_PHASES) {
    if (state.systems[phase].some(entry => entry.definition.name === definition.name)) {
      throw new Error(
        `[game] System "${definition.name}" is registered twice.\n` +
          "  Give the second system another name, or remove the first one."
      );
    }
  }

  // Inline and positive: a production `define` folds the guard and the check goes.
  if (typeof __MOKU_GAME_DEV__ !== "undefined" && __MOKU_GAME_DEV__) {
    checkScenes(state.scene, definition);
  }

  // The query is read once, here: the plan registers every term's type and keeps the names, and
  // the one walk every run of the system resets is made.
  const plan = planOf(ctx, definition.query);
  const entry: SystemEntry = {
    definition,
    frame: ctx.deps.time.snapshot().frame,
    plan,
    stores: storeSlots(plan.names.length),
    scenes: definition.scenes === undefined ? undefined : [...definition.scenes],
    skipped: false,
    entry: -1,
    hidesAside,
    tail: isTail(definition),
    walk: plan.names.length === 0 ? undefined : new SystemWalk(ctx, plan, hidesAside)
  };
  const list = state.systems[definition.phase];
  // A system registered after the renderer started runs before its pass, not a frame late:
  // the ui's enter hooks are one (F48), a feature added later another; the sampler and the filters stay last before it, `anim.pose` first (F241).
  list.splice(slotOf(list, definition.name), 0, entry);

  if (state.timing !== undefined) giveRow(state, state.timing, definition.name);

  return (): void => {
    const at = list.indexOf(entry);

    if (at !== -1) list.splice(at, 1);
  };
}

/**
 * Makes the one context of a world's system runs, with its one resource reader. A function of its
 * own: a closure literal in `phaseContextOf` would make V8 allocate the closure scope on every
 * call, also on the path that only reuses the context (40 B a phase, measured).
 *
 * @param state - The ecs branch of the plugin state.
 * @param world - The ecs API a system's `run` receives.
 * @param snapshot - The frame's model snapshot.
 * @param time - The frame's `Time`.
 * @returns The context, stored in the state.
 */
function createPhaseContext(
  state: EcsState,
  world: EcsApi,
  snapshot: Snapshot,
  time: Readonly<Time>
): PhaseContext {
  const context: PhaseContext = {
    world,
    res: <Value extends object>(resourceType: ResourceType<Value>): Value =>
      resourceValue(state, resourceType),
    snapshot,
    time,
    resumed: false,
    entered: false
  };

  state.phaseContext = context;

  return context;
}

/**
 * The context of every system run of one world: made at the first phase run, then the same object
 * with the phase's `time` and `snapshot` written in. A world whose phases another ecs object runs
 * gets a context of its own.
 *
 * @param ctx - Domain context of the world plugin.
 * @param world - The ecs API a system's `run` receives.
 * @param time - The frame's `Time`.
 * @returns The context, set to this phase.
 */
function phaseContextOf(ctx: WorldCtx, world: EcsApi, time: Readonly<Time>): PhaseContext {
  const state = ctx.state.ecs;
  const snapshot = frameSnapshot(ctx, time);
  const known = state.phaseContext;

  if (known === undefined || known.world !== world) {
    return createPhaseContext(state, world, snapshot, time);
  }

  // Per phase: two fields of the one context are rewritten, no object is made.
  known.time = time;
  known.snapshot = snapshot;

  return known;
}

/**
 * Tells whether the mounted scene is one of a system's scenes: `undefined`, before any switch, is
 * none of them.
 *
 * @param scenes - The system's `scenes`.
 * @param mounted - The mounted scene.
 * @returns True when the system's scenes name it.
 */
function isOneOf(scenes: readonly string[], mounted: string | undefined): boolean {
  return mounted !== undefined && scenes.includes(mounted);
}

/**
 * Tells whether a system that runs now meets an entry of its scene it was not told of: the mounted
 * scene is one of its `scenes` (any scene without them) and changed since its last entry. Marks the
 * entry told. Two reads and a compare: no walk while its scene is mounted and was told.
 *
 * @param scene - The scene state.
 * @param entry - The system, which runs in this phase.
 * @returns True on its first run after the entry.
 */
function entersScene(scene: SceneState, entry: SystemEntry): boolean {
  if (entry.entry === scene.mounts) return false;
  if (entry.scenes !== undefined && !isOneOf(entry.scenes, scene.mounted)) return false;

  entry.entry = scene.mounts;

  return true;
}

/**
 * Tells whether a system runs in this phase: one of its `scenes` is mounted or leaving, and no
 * term of its query has an empty store. A skipped system remembers it; one that runs is told in
 * `resumed` whether its last chance was skipped and in `entered` whether its scene was mounted
 * since. No walk, no mark and no clock read happen for a skipped system: the check comes before
 * all three.
 *
 * @param state - The ecs branch of the plugin state.
 * @param entry - The system.
 * @param context - What its `run` receives; `resumed` and `entered` are written here.
 * @returns True when the system runs.
 */
function wakes(state: EcsState, entry: SystemEntry, context: PhaseContext): boolean {
  const scenes = entry.scenes;

  if ((scenes !== undefined && !onScene(state.scene, scenes)) || !mayMatch(state.stores, entry)) {
    entry.skipped = true;

    return false;
  }

  context.resumed = entry.skipped;
  entry.skipped = false;
  context.entered = entersScene(state.scene, entry);

  return true;
}

/**
 * Runs one system, reporting a throw: the try lives here, so the loop of a phase holds none.
 *
 * @param ctx - Domain context of the world plugin.
 * @param entry - The system.
 * @param context - What its `run` receives.
 * @param phase - The phase, for the report.
 */
function guardedRun(
  ctx: WorldCtx,
  entry: SystemEntry,
  context: SystemContext,
  phase: WorldPhase
): void {
  try {
    entry.definition.run(systemRows(ctx, entry), context);
  } catch (error) {
    ctx.log.error("world:system-failed", { system: entry.definition.name, phase }, asError(error));
  }
}

/**
 * Runs the systems of one phase and flushes the commands they queued. A throwing system is
 * reported and skipped for this frame; the frame goes on. A system whose query has no entity, or
 * none of whose `scenes` is mounted or leaving, is skipped in its slot. While a scene leaves, the
 * phase first ends the leave when nothing carries `Exiting` any more.
 *
 * @param ctx - Domain context of the world plugin.
 * @param world - The ecs API a system's `run` receives.
 * @param phase - The phase to run.
 * @param time - The frame's `Time`.
 */
export function runPhase(
  ctx: WorldCtx,
  world: EcsApi,
  phase: WorldPhase,
  time: Readonly<Time>
): void {
  const state = ctx.state.ecs;

  if (phase !== ALWAYS && effectiveMode(ctx) !== "live") return;
  // Per phase: one length read while no scene leaves.
  if (state.scene.leaving.length > 0) endLeaving(state);

  const context = phaseContextOf(ctx, world, time);
  const entries = state.systems[phase];

  state.running = phase;

  walkPhase(ctx, entries, context, phase, time.frame);

  state.running = undefined;
  flushCommands(ctx);
}

/**
 * Walks the systems of one phase in their slots and runs each one that wakes: timed in an agent build, plain otherwise.
 * A system of the tail first applies what the systems before it queued; a hook of that flush may register or remove a
 * system and move the list under the walk, so the walk goes on from the slot the system stands at now and neither
 * runs it twice nor skips the one after it. An index loop, the length read every turn: no iterator, no closure.
 *
 * @param ctx - Domain context of the world plugin.
 * @param entries - The systems of the phase.
 * @param context - What a system's `run` receives.
 * @param phase - The phase.
 * @param frame - The frame number: a system registered in this frame waits for the next.
 */
function walkPhase(
  ctx: WorldCtx,
  entries: readonly SystemEntry[],
  context: PhaseContext,
  phase: WorldPhase,
  frame: number
): void {
  const state = ctx.state.ecs;
  let index = 0;

  while (index < entries.length) {
    const entry = entries[index];

    if (entry === undefined || entry.frame >= frame) {
      index += 1;
      continue;
    }

    const at = entry.tail === true ? tailSlot(ctx, entries, index, entry) : index;

    // A hook of the flush removed it: the system that took its slot runs next.
    if (at < 0) continue;
    if (wakes(state, entry, context)) runOne(ctx, entry, context, phase);

    index = at + 1;
  }
}

/**
 * Runs one system that woke: in an agent build its time joins its row of the timing table, two clock reads per run;
 * the rows were zeroed at the start of the frame, so after the frame they hold its time, and a skipped system's row
 * stays 0.
 *
 * @param ctx - Domain context of the world plugin.
 * @param entry - The system.
 * @param context - What its `run` receives.
 * @param phase - The phase.
 */
function runOne(ctx: WorldCtx, entry: SystemEntry, context: PhaseContext, phase: WorldPhase): void {
  const state = ctx.state.ecs;
  const timing = state.timing;

  if (timing === undefined) {
    guardedRun(ctx, entry, context, phase);

    return;
  }

  const row = rowOf(state, entry.definition.name);
  const started = timing.clock();

  guardedRun(ctx, entry, context, phase);

  timing.ms[row] = (timing.ms[row] ?? 0) + timing.clock() - started;
}

/**
 * Applies the queue before a system of the tail and tells where the system stands after it: a hook of the flush that
 * registered a system before it moved it on, one that removed a system before it moved it back. An index read when
 * nothing moved; a search of the list only when something did.
 *
 * @param ctx - Domain context of the world plugin.
 * @param entries - The systems of the phase.
 * @param index - The slot it stood at.
 * @param entry - The system of the tail.
 * @returns Its slot now, or -1 when a hook removed it.
 */
function tailSlot(
  ctx: WorldCtx,
  entries: readonly SystemEntry[],
  index: number,
  entry: SystemEntry
): number {
  applyQueued(ctx);

  return entries[index] === entry ? index : entries.indexOf(entry);
}

/**
 * Applies what the systems that ran before a system of the tail of phase `sync` queued: a spawn, an add, a remove of
 * a game system of `sync` (a paused room's `Parent`) is drawn in this frame, and its change reaches `renderer.sync`
 * before `signals` clears it. One length read when nothing waits. The queue is applied as at the end of the phase,
 * outside it: a hook's own write applies at once. A throw is reported and the phase goes on.
 *
 * @param ctx - Domain context of the world plugin.
 */
function applyQueued(ctx: WorldCtx): void {
  const state = ctx.state.ecs;

  if (state.commands.length === 0) return;

  const phase = state.running;

  state.running = undefined;

  try {
    flushCommands(ctx);
  } catch (error) {
    ctx.log.error("world:system-failed", { system: "queued commands", phase }, asError(error));
  } finally {
    state.running = phase;
  }
}
