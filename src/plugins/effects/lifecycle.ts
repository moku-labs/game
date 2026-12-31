/**
 * @file effects plugin — lifecycle: the dependency resolution, the start that reads every feature,
 * registers the filter kinds and opens the two systems and the world hooks, and the teardown that
 * frees every container, filter and uniform buffer from state.
 */
import { animPlugin } from "../anim";
import { assetsPlugin } from "../assets";
import type { BundleCompanion } from "../assets/types";
import { flowPlugin } from "../flow";
import { rendererPlugin } from "../renderer";
import { addDrawer } from "../renderer/sync/asks";
import { worldPlugin } from "../world";
import type { ComponentHandle, Entity } from "../world/types";
import { builtInKinds } from "./filters/builtins";
import { dropChecks, gateChecks } from "./filters/check";
import { filtersMade, readsScreen } from "./filters/define";
import {
  createFilterSystem,
  forgetFilter,
  noteFilterMaps,
  retireAllFilters,
  retireDestroyedMaps,
  startFilterWork,
  trackFilter
} from "./filters/system";
import { openTransitionBodies } from "./filters/transition";
import type { FilterDefinition, FilterFields, FilterKind, KindEntry } from "./filters/types";
import { Emitter } from "./particles/component";
import {
  createOrphanSystem,
  createParticleSystem,
  forgetEmitter,
  noteParticleTextures,
  particlesUse,
  retireAllParticles,
  retireDestroyedParticles
} from "./particles/system";
import type { EmitterDefinition } from "./particles/types";
import { createFilterSync, NO_KINDS, resetChecks } from "./state";
import type { EffectsCtx, KernelSlice, State } from "./types";

/** What the companion's `load` answers: effects brings nothing with a bundle. */
const NOTHING_TO_LOAD: Promise<void> = Promise.resolve();

/** The short side, in CSS pixels, at or under which a coarse pointer is a phone. */
const PHONE_SIDE = 820;

/** A feature entry that is a filter component made by `defineFilter`. */
type FilterComponentLike = ComponentHandle<FilterFields> & { readonly filter: FilterDefinition };

/** The valid entry of each feature key `effects` reads. */
type FeatureEntryOf = { emitters: EmitterDefinition; filters: FilterComponentLike };

/**
 * Reads one property of a value a feature brought, whatever its type.
 *
 * @param target - The value.
 * @param name - The property.
 * @returns Its value.
 */
function read(target: object, name: string): unknown {
  return Reflect.get(target, name);
}

/**
 * Tells whether a feature entry is an emitter made by `defineEmitter`.
 *
 * @param entry - What the feature put in its `emitters` list.
 * @returns True when it carries an id and a config with textures.
 */
export function isEmitterDefinition(entry: unknown): entry is EmitterDefinition {
  if (typeof entry !== "object" || entry === null) return false;

  const config = read(entry, "config");

  return (
    typeof read(entry, "id") === "string" &&
    typeof config === "object" &&
    config !== null &&
    Array.isArray(read(config, "textures"))
  );
}

/**
 * Tells whether a feature entry is a filter component made by `defineFilter`.
 *
 * @param entry - What the feature put in its `filters` list.
 * @returns True when it is a component type with an assembled filter.
 */
function isFilterComponent(entry: unknown): entry is FilterComponentLike {
  if (typeof entry !== "function") return false;

  const filter = read(entry, "filter");

  return (
    typeof read(entry, "componentName") === "string" &&
    read(entry, "kind") === "component" &&
    typeof filter === "object" &&
    filter !== null &&
    typeof read(filter, "id") === "string" &&
    typeof read(filter, "source") === "string" &&
    Array.isArray(read(filter, "uniforms"))
  );
}

/** The check of each feature key `effects` reads. */
const entryChecks: {
  readonly [Key in keyof FeatureEntryOf]: (entry: unknown) => entry is FeatureEntryOf[Key];
} = { emitters: isEmitterDefinition, filters: isFilterComponent };

/**
 * Yields the valid entries of one key of every feature, in feature order, and logs
 * `effects:bad-feature-entry` for each entry that fails its check. It yields lazily, so a warning
 * and a throw of the caller come in the order of the entries.
 *
 * @param ectx - Domain context of the effects plugin.
 * @param key - The feature key: `emitters` or `filters`.
 * @yields {FeatureEntryOf[Key]} Each valid entry.
 */
function* featureEntries<Key extends keyof FeatureEntryOf>(
  ectx: EffectsCtx,
  key: Key
): Generator<FeatureEntryOf[Key]> {
  const isEntry = entryChecks[key];

  for (const feature of ectx.deps.flow.features.all()) {
    for (const entry of feature.description[key] ?? []) {
      if (isEntry(entry)) yield entry;
      else ectx.log.warn("effects:bad-feature-entry", { feature: feature.name });
    }
  }
}

/**
 * Resolves the dependency APIs `flow`, `world`, `renderer`, `assets` and `anim` onto the kernel
 * context.
 *
 * @param ctx - Kernel context of the effects plugin.
 * @returns The domain context of the effects plugin.
 */
export function withDeps(ctx: KernelSlice): EffectsCtx {
  return {
    ...ctx,
    deps: {
      flow: ctx.require(flowPlugin),
      world: ctx.require(worldPlugin),
      renderer: ctx.require(rendererPlugin),
      assets: ctx.require(assetsPlugin),
      anim: ctx.require(animPlugin)
    }
  };
}

/**
 * Whether this device is a phone. `"auto"` reads a coarse pointer and a short side of at most
 * 820 CSS px, once; where there is no window it is false.
 *
 * @param setting - `config.phone`.
 * @returns True on a phone.
 * @example
 * ```ts
 * resolvePhone("auto"); // false under plain Bun: there is no window
 * ```
 */
export function resolvePhone(setting: boolean | "auto"): boolean {
  if (typeof setting === "boolean") return setting;

  if (typeof globalThis.window === "undefined" || typeof globalThis.matchMedia !== "function") {
    return false;
  }

  return (
    globalThis.matchMedia("(pointer: coarse)").matches &&
    Math.min(globalThis.innerWidth, globalThis.innerHeight) <= PHONE_SIDE
  );
}

/**
 * Reads the `emitters` of every feature, in feature order.
 *
 * @param ectx - Domain context of the effects plugin.
 * @throws {Error} When two features register the same emitter id.
 */
function registerEmitters(ectx: EffectsCtx): void {
  for (const entry of featureEntries(ectx, "emitters")) {
    // One emitter per id over every feature.
    if (ectx.state.emitters.has(entry.id)) {
      throw new Error(
        `[game] Emitter "${entry.id}" is registered twice.\n  Keep one defineEmitter per id.`
      );
    }

    ectx.state.emitters.set(entry.id, entry);
  }
}

/**
 * Registers the filter kinds: the built-ins first, then the `filters` of every feature in
 * feature order. The order is each kind's `index`, the tie-break of the filters on a view. An entry
 * that is the same component as one already read is skipped, so two features may list one member of
 * the effect set; the first feature's place sets its index.
 *
 * @param ectx - Domain context of the effects plugin.
 * @throws {Error} When two components take one filter id, or one takes the id of a built-in.
 */
function registerKinds(ectx: EffectsCtx): void {
  const builtIns = builtInKinds();
  const entries: KindEntry[] = [...builtIns];

  for (const entry of featureEntries(ectx, "filters")) {
    const id = entry.filter.id;

    // A game's filter takes neither the id of a built-in nor an id another filter took.
    if (builtIns.some(kind => kind.id === id)) {
      throw new Error(`[game] Filter "${id}" is built in.\n  Choose another id.`);
    }

    // The same component listed again, by another feature or the same one: one kind.
    if (entries.some(kind => kind.component === entry)) continue;

    if (entries.some(kind => kind.id === id)) {
      throw new Error(
        `[game] Filter "${id}" is registered twice.\n  Keep one defineFilter per id.`
      );
    }

    entries.push({ id, component: entry, source: "wgsl", definition: entry.filter });
  }

  // The registration order is each kind's index; the filter sync reads them by index from `kindList`.
  for (const [index, entry] of entries.entries()) {
    const kind: FilterKind = { ...entry, index };

    ectx.state.kinds.set(entry.id, kind);
    ectx.state.kindList.push(kind);
  }

  // Inline and positive: a release bundle drops the scan's warning (LEAD-FIXES-4 item 3).
  if (typeof __MOKU_GAME_DEV__ !== "undefined" && __MOKU_GAME_DEV__) warnScreenReads(ectx, entries);
}

/**
 * Warns once per kind whose body reads the screen while it declares no `cache: false`: such a filter is drawn live,
 * never kept, and saying so silences the line. Dev builds only.
 *
 * @param ectx - Domain context of the effects plugin.
 * @param entries - The kinds being registered.
 */
function warnScreenReads(ectx: EffectsCtx, entries: readonly KindEntry[]): void {
  for (const entry of entries) {
    if (entry.source === "wgsl" && readsScreen(entry.definition)) {
      ectx.log.warn("effects:filter-reads-screen", {
        filter: entry.id,
        cache: entry.definition.cache,
        hint: `Filter "${entry.id}" reads the screen; declare cache: false`
      });
    }
  }
}

/**
 * Opens the world side: the three systems, the hook that retires an emitter's instance, and the two
 * hooks per filter kind; then records the filter components that are on entities already.
 *
 * @param ectx - Domain context of the effects plugin.
 * @param kinds - The registered kinds.
 */
function openWorld(ectx: EffectsCtx, kinds: readonly FilterKind[]): void {
  const ecs = ectx.deps.world.ecs;

  ectx.state.removers.push(
    ecs.system(createParticleSystem(ectx)),
    ecs.system(createOrphanSystem(ectx)),
    ecs.system(createFilterSystem(ectx)),
    ecs.onRemoved(Emitter, entity => forgetEmitter(ectx, entity)),
    ...kinds.map(kind => ecs.onRemoved(kind.component, entity => forgetFilter(ectx, kind, entity))),
    ...kinds.map(kind => ecs.onAdded(kind.component, entity => trackFilter(ectx, kind, entity)))
  );

  for (const kind of kinds) {
    for (const [entity] of ecs.query(kind.component)) trackFilter(ectx, kind, entity);
  }

  // Inline and positive: a release bundle drops the check and its warning.
  if (typeof __MOKU_GAME_DEV__ !== "undefined" && __MOKU_GAME_DEV__) watchUnlisted(ectx);
}

/**
 * Watches every filter `defineFilter` made that no kind holds: a view that gets one draws unfiltered, so the first
 * such view of each id warns `effects:filter-unlisted`. An id the world holds under another object is skipped: a
 * second object of a known name would throw "defined twice". Dev builds only.
 *
 * @param ectx - Domain context of the effects plugin.
 */
function watchUnlisted(ectx: EffectsCtx): void {
  const { ecs } = ectx.deps.world;

  for (const [id, component] of filtersMade()) {
    // Compared by identity alone: the world answers its own type, whatever its value.
    const known = ecs.typeOf(id);
    const heldByOther = known !== undefined && !Object.is(known, component);

    if (ectx.state.kinds.has(id) || heldByOther) continue;

    ectx.state.removers.push(ecs.onAdded(component, entity => warnUnlisted(ectx, id, entity)));
  }
}

/**
 * Warns once per id that a view carries a filter no feature lists.
 *
 * @param ectx - Domain context of the effects plugin.
 * @param id - The filter id.
 * @param entity - The view that got it.
 */
function warnUnlisted(ectx: EffectsCtx, id: string, entity: Entity): void {
  const key = `unlisted:${id}`;

  if (ectx.state.warned.has(key)) return;

  ectx.state.warned.add(key);
  ectx.log.warn("effects:filter-unlisted", {
    filter: id,
    entity,
    hint: `Filter "${id}" is on a view but no feature lists it in filters`
  });
}

/**
 * Starts the plugin in `onStart`. The teardown closure goes first into `state.removers`, because
 * a teardown context carries no `ctx`: it captures the world and the renderer here. Then the
 * phone, the kinds, the `load` gate that holds every node entry until the shader checks answered,
 * the emitters, the world side and, for a listed member that is a transition body, the hand-over to the
 * renderer once its checks answered. With a ready host (the renderer starts before `effects`) the shader checks and the
 * warm-up hand-over begin here, inside `app.start` (F258), so `renderer.sync.warming()` is true from the first frame;
 * with none, the filter system begins them at its first run with one.
 *
 * @param ctx - Kernel context of the effects plugin.
 */
export function startEffects(ctx: KernelSlice): void {
  const ectx = withDeps(ctx);
  const { state } = ectx;

  state.removers.push(() => {
    retireAllParticles(ectx);
    retireAllFilters(ectx);
    dropChecks(ectx);
  });
  state.phone = resolvePhone(ctx.config.phone);
  registerKinds(ectx);
  state.diagnostics.kinds = Object.freeze([...state.kinds.keys()]);
  state.removers.push(ectx.deps.flow.onEnter("load", (node, run) => gateChecks(ectx, node, run)));
  registerEmitters(ectx);
  openWorld(ectx, state.kindList);
  openTransitionBodies(ectx);
  state.removers.push(
    warnUnserved(ectx),
    ectx.deps.assets.companions.add(unloadCompanion(ectx)),
    addDrawer(ectx.deps.renderer.sync.textures, note => {
      noteParticleTextures(ectx, note);
      noteFilterMaps(ectx, note);
    })
  );

  // `pixi()` answers `undefined` until the host is ready.
  const pixi = ectx.deps.renderer.host.pixi();

  if (pixi !== undefined) startFilterWork(ectx, pixi);
}

/**
 * The companion effects registers with `assets`: its `unload` runs inside the unload, right after the textures of the
 * bundle were destroyed and before anything can draw, and retires every particle instance and `Displacement` drawn
 * with one that is freed (the renderer frees none they draw with, F-UNLOAD-DRAWN); its `holds` keeps a bundle loaded while a live instance or an orphan draws with one of its keys
 * (F310). The `assets:bundle-unloaded` hook comes too late for that: the event bus awaits each handler in
 * turn, so behind the hooks of `text` and `audio` it runs after the frame that drew the destroyed textures (F309).
 *
 * @param ectx - Domain context of the effects plugin.
 * @returns The companion.
 */
function unloadCompanion(ectx: EffectsCtx): BundleCompanion {
  return {
    load: (): Promise<void> => NOTHING_TO_LOAD,
    unload: (): void => {
      retireDestroyedParticles(ectx);
      retireDestroyedMaps(ectx);
    },
    holds: (_bundle: string, keys: readonly string[]): boolean => particlesUse(ectx, keys)
  };
}

/**
 * Logs, once per window, a frosted view drawn on the backdrop path because no `Source` is drawn before it (F126 stage
 * 5, A8): the renderer tells of it in a dev build on WebGPU only. A log code, not an event.
 *
 * @param ectx - Domain context of the effects plugin.
 * @returns The remover.
 */
function warnUnserved(ectx: EffectsCtx): () => void {
  return ectx.deps.renderer.sync.filters.onUnserved(entity => {
    ectx.log.warn("effects:frost-no-source", {
      entity,
      hint: "put Source() on the view under the glass"
    });
  });
}

/**
 * Frees what `onStart` opened, from state alone: the teardown closure destroys every container,
 * orphan, filter and uniform buffer while `world` and `renderer` still run (they stop after
 * `effects`), then the systems and the hooks are removed and every table is emptied. A hand-over token still open
 * (the checks never settled) is closed, so the renderer's warm-up does not wait for filters that will not come.
 *
 * @param state - The plugin state, all a teardown context carries.
 */
export function stopEffects(state: State): void {
  const release = state.warm.expectRelease;

  state.warm.expectRelease = undefined;
  release?.();

  for (const remove of state.removers.splice(0)) remove();

  state.emitters.clear();
  state.baked.clear();
  state.instances.clear();
  state.orphans.clear();
  state.kinds.clear();
  state.kindList.length = 0;
  // A check still in flight belongs to this run: its answer is ignored.
  resetChecks(state);
  state.views.clear();
  state.viewList.length = 0;
  state.filterSync = createFilterSync();
  state.warned.clear();
  state.particles = 0;
  state.over = { particles: false, passes: 0, fullScreen: false };
  // A switch does not survive a stop: the next start begins with every kind on.
  state.diagnostics.off.clear();
  state.diagnostics.kinds = NO_KINDS;
  state.diagnostics.offList = NO_KINDS;
}
