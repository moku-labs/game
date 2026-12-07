/**
 * @file assets plugin — texture memory: what is used, who leaves next and the eviction itself,
 * and the release of a `"leave"` bundle whose feature left. The LRU compares the use counter,
 * never a clock.
 */

import type { TexturesApi as SyncTextures } from "../renderer/types";
import { unloadCompanions } from "./companions";
import { LARGE_BUNDLE } from "./manifest";
import { giveBack } from "./shared";
import { isPermanent } from "./tiers";
import type {
  AssetsCtx,
  AssetsIo,
  Events,
  LoadedAssets,
  ManifestBundle,
  SharedTexture,
  State
} from "./types";

/** How many of the heaviest entries the over-budget warning names. */
const HEAVIEST = 5;

/** No feature holds a bundle: the stack as a leaving scene's non-`feature` bundle sees it. */
const NO_FEATURES: ReadonlySet<string> = Object.freeze(new Set<string>());

/** The key list of a bundle the manifest walk did not list: nothing drawn, nothing to invalidate. */
const NO_KEYS: readonly string[] = Object.freeze([]);

/** One row of the over-budget warning: a loose file by its key, or a page as `page "<id>"`. */
type Heavy = { key: string; mb: number };

/** Why a bundle was unloaded: the budget, a caller, or its feature left. */
type UnloadReason = Events["assets:bundle-unloaded"]["reason"];

/**
 * Adds up the texture memory every loaded bundle uploaded: a picture that went up as its KTX2 counts its ASTC size,
 * every other one its RGBA `mb` (F273). A texture loose pictures share (`twin`) counts once, by its entry in
 * `state.shared`, not once per bundle that holds it (F302).
 *
 * @param state - The plugin state.
 * @returns The used megabytes.
 */
export function usedMb(state: State): number {
  let total = 0;

  for (const [name, record] of state.records) {
    // A bundle a dev manifest change dropped costs nothing.
    if (record.status === "loaded" && state.manifest.bundles[name] !== undefined) {
      total += record.mb - record.sharedMb;
    }
  }

  // Read only when something is shared: a game without twins walks nothing more.
  if (state.shared.size > 0) {
    for (const entry of state.shared.values()) total += entry.mb;
  }

  return total;
}

/**
 * Reads the asset keys of a bundle from the list the manifest walk froze; a bundle it did not list
 * has none. Nothing is built per call.
 *
 * @param state - The plugin state.
 * @param bundle - Name of the bundle.
 * @returns Its keys, frozen.
 */
export function bundleKeys(state: State, bundle: string): readonly string[] {
  return state.keysOf.get(bundle) ?? NO_KEYS;
}

/**
 * Tells whether a view draws a bundle: one of its keys, a companion that still draws with it (`holds`, F310), or, for a
 * `<bundle>@large` whose base bundle is not loaded, one of the keys its copies stand in for (F262). Nothing is built
 * per call.
 *
 * @param state - The plugin state.
 * @param textures - `renderer.sync.textures`.
 * @param bundle - Name of the bundle.
 * @returns True when a view draws it.
 */
export function isDrawn(state: State, textures: SyncTextures, bundle: string): boolean {
  const keys = bundleKeys(state, bundle);

  if (textures.used(keys) || isCompanionHeld(state, bundle, keys)) return true;

  const standIns = state.standIns.get(bundle);

  return (
    standIns !== undefined &&
    state.records.get(standIns.base)?.status !== "loaded" &&
    textures.used(standIns.keys)
  );
}

/**
 * Tells whether a companion still draws with a bundle (`holds`): a particle effect that flies on after its view left
 * (F310). An indexed walk: nothing is built per call.
 *
 * @param state - The plugin state.
 * @param bundle - Name of the bundle.
 * @param keys - Its keys, from `bundleKeys`.
 * @returns True when one companion holds it.
 */
function isCompanionHeld(state: State, bundle: string, keys: readonly string[]): boolean {
  const companions = state.companions;

  // eslint-disable-next-line unicorn/no-for-loop -- the indexed walk allocates nothing.
  for (let index = 0; index < companions.length; index += 1) {
    if (companions[index]?.holds?.(bundle, keys) === true) return true;
  }

  return false;
}

/**
 * Tells `renderer` that the keys a `<bundle>@large` stands in for answer another texture now: its load or its unload
 * changes what a key whose base bundle is not loaded resolves to (F262). Any other bundle tells nothing.
 *
 * @param state - The plugin state.
 * @param textures - `renderer.sync.textures`.
 * @param bundle - Name of the bundle that loaded or went.
 */
export function invalidateStandIns(state: State, textures: SyncTextures, bundle: string): void {
  const standIns = state.standIns.get(bundle);

  if (standIns !== undefined) textures.invalidate(standIns.keys);
}

/**
 * Tells whether the budget must leave a loaded bundle alone by the state alone: pinned, permanent, named by the
 * mounted, a leaving or the coming scene, in the preload queue, held after a reload, rested on through `ready`, or the
 * `except` of the pass.
 *
 * @param state - The plugin state.
 * @param name - Name of the bundle.
 * @param entry - Its manifest entry.
 * @param except - The bundle whose load started the pass, if any.
 * @returns True when it may not go.
 */
function keptByState(
  state: State,
  name: string,
  entry: ManifestBundle,
  except: string | undefined
): boolean {
  return (
    name === except ||
    state.pinned.has(name) ||
    isPermanent(entry.tier) ||
    state.reloadHeld.has(name) ||
    state.readyWaiting.has(name) ||
    state.sceneNamed.includes(name) ||
    state.sceneLeaving.includes(name) ||
    state.sceneComing.includes(name) ||
    state.queue?.bundles.includes(name) === true
  );
}

/**
 * Picks the bundle that leaves next: the loaded one with the smallest use counter that is not
 * pinned, not named by the mounted, a leaving or the coming scene, not permanent, not in the preload queue, not held
 * after a reload, not rested on through `ready`, not `except` and drawn by no view (`renderer.sync.textures.used`, asked last: it walks the keys).
 * Its `release` is not read: a `"leave"` bundle is a candidate like any other.
 *
 * @param ctx - Domain context of the plugin.
 * @param except - The bundle that may not go: the one whose load started this pass.
 * @returns The bundle name, or `undefined` when nothing may go.
 */
export function pickVictim(ctx: AssetsCtx, except?: string): string | undefined {
  const state = ctx.state;
  const textures = ctx.deps.renderer.sync.textures;
  let victim: string | undefined;
  let smallest = Number.POSITIVE_INFINITY;

  for (const [name, record] of state.records) {
    const entry = state.manifest.bundles[name];

    if (record.status !== "loaded" || entry === undefined) continue;
    if (keptByState(state, name, entry, except)) continue;
    if (record.lastUsed >= smallest) continue;
    // A drawn bundle never goes: its views would ask again at once and the reload evict the next one (F184).
    if (isDrawn(state, textures, name)) continue;

    smallest = record.lastUsed;
    victim = name;
  }

  return victim;
}

/**
 * Gives every texture, every atlas page and every font page of a bundle back to the GPU. The
 * textures go first, because a slice of a packed file frees only itself and its page frees the
 * source they share; then the pages, then the font pages. A texture held through `state.shared` gives an owner back
 * instead (F302).
 *
 * @param io - The I/O seam.
 * @param shared - `state.shared`.
 * @param assets - The maps of a loaded bundle, or of a load that broke half way.
 */
function destroyGpuAssets(
  io: AssetsIo,
  shared: Map<string, SharedTexture>,
  assets: LoadedAssets
): void {
  for (const [key, texture] of assets.textures) {
    const id = assets.sharedKeys.get(key);

    if (id === undefined) io.destroyTexture(texture);
    else giveBack(io, shared, id, texture);
  }

  for (const page of assets.pages.values()) io.destroyTexture(page);

  for (const font of assets.fonts.values()) {
    for (const page of font.pages) io.destroyTexture(page);
  }
}

/**
 * Frees what a bundle brought and empties its maps: the textures and pages go back to the
 * GPU, a shared texture gives an owner back (F302), the audio bytes go to the garbage collector. Headless there is no
 * io and nothing to destroy, so only the maps are emptied.
 *
 * @param io - The I/O seam, or `undefined` while headless.
 * @param shared - `state.shared`, where a shared texture's owners are counted.
 * @param assets - The maps of a loaded bundle, or of a load that broke half way.
 */
export function releaseAssets(
  io: AssetsIo | undefined,
  shared: Map<string, SharedTexture>,
  assets: LoadedAssets
): void {
  if (io !== undefined) destroyGpuAssets(io, shared, assets);

  assets.textures.clear();
  assets.pages.clear();
  assets.fonts.clear();
  assets.audio.clear();
  assets.sharedKeys.clear();
  assets.twinMb.clear();
}

/**
 * Notes why a bundle went, for the loop guard: a budget unload is remembered until the next rest, so a view that asks
 * again for it right away starts its hold; any other reason ends both the mark and the hold (F184).
 *
 * @param state - The plugin state.
 * @param bundle - Name of the bundle.
 * @param reason - Why it was unloaded.
 */
function noteUnload(state: State, bundle: string, reason: UnloadReason): void {
  if (reason === "budget") {
    state.budgetUnloaded.add(bundle);

    return;
  }

  state.budgetUnloaded.delete(bundle);
  state.reloadHeld.delete(bundle);
}

/**
 * Frees one loaded bundle: the textures are destroyed, its warm is forgotten, every companion drops
 * what travels with it, the loop guard notes the reason, `renderer` is told that its keys are gone and the event goes
 * out. A bundle that is not loaded is left alone.
 *
 * @param ctx - Domain context of the plugin.
 * @param bundle - Name of the bundle.
 * @param reason - Whether the budget, a caller or the release of a left feature asked for it.
 */
export function unloadBundle(ctx: AssetsCtx, bundle: string, reason: UnloadReason): void {
  const state = ctx.state;
  const record = state.records.get(bundle);
  const entry = state.manifest.bundles[bundle];

  if (record === undefined || entry === undefined || record.status !== "loaded") return;

  releaseAssets(state.io, state.shared, record);

  record.status = "idle";
  record.lastUsed = 0;
  record.sharedMb = 0;
  // Its textures are gone from the GPU: a reload warms again (F60).
  state.warmed.delete(bundle);

  unloadCompanions(ctx, state.companions, bundle);
  noteUnload(state, bundle, reason);

  const keys = bundleKeys(state, bundle);

  ctx.deps.renderer.sync.textures.invalidate(keys);
  invalidateStandIns(state, ctx.deps.renderer.sync.textures, bundle);

  // `keys` is what `text` and `audio` release: each of them made something per key.
  ctx.emit("assets:bundle-unloaded", { bundle, tier: entry.tier, mb: entry.mb, reason, keys });

  // Inline and positive, as the load: the performance log of an agent build names the unload.
  if (typeof __MOKU_GAME_AGENT__ !== "undefined" && __MOKU_GAME_AGENT__) {
    ctx.deps.renderer.monitor.event("bundle", {
      bundle,
      action: "unload",
      tier: entry.tier,
      mb: entry.mb,
      reason
    });
  }
}

/**
 * Lists what the loaded bundles cost, entry by entry: every file that is not packed, and every
 * atlas page as `page "<id>"`. A packed file costs nothing of its own: its page carries it.
 *
 * @param state - The plugin state.
 * @returns One row per loose file and per page.
 */
function heavyRows(state: State): Heavy[] {
  const rows: Heavy[] = [];

  for (const [name, record] of state.records) {
    const entry = state.manifest.bundles[name];

    if (record.status !== "loaded" || entry === undefined) continue;

    for (const file of entry.files) {
      if (file.atlas === undefined) rows.push({ key: file.key, mb: file.mb });
    }

    for (const page of entry.pages ?? []) rows.push({ key: `page "${page.id}"`, mb: page.mb });
  }

  return rows;
}

/**
 * Warns once that the loaded art does not fit, and names the five heaviest entries, loose files
 * and atlas pages together: the cure is smaller art or a split bundle, which is a decision for a
 * person.
 *
 * @param ctx - Domain context of the plugin.
 */
function warnOverBudget(ctx: AssetsCtx): void {
  const rows = heavyRows(ctx.state).toSorted(
    (left, right) => right.mb - left.mb || left.key.localeCompare(right.key)
  );

  ctx.log.warn("assets: over the texture budget with nothing to unload", {
    usedMb: Number(usedMb(ctx.state).toFixed(3)),
    budgetMb: ctx.config.textureBudgetMb,
    heaviest: rows.slice(0, HEAVIEST)
  });
}

/**
 * Unloads bundles until the budget holds again. It runs after every load and at every rest node.
 * Headless there is no texture memory, so it does nothing.
 *
 * @param ctx - Domain context of the plugin.
 * @param except - The bundle a load just published: never undone by its own pass. A rest passes none.
 */
export function enforceBudget(ctx: AssetsCtx, except?: string): void {
  const state = ctx.state;

  if (state.io === undefined) return;

  while (usedMb(state) > ctx.config.textureBudgetMb) {
    const victim = pickVictim(ctx, except);

    if (victim === undefined) {
      warnOverBudget(ctx);

      return;
    }

    unloadBundle(ctx, victim, "budget");
  }
}

/**
 * Lists the features with a node on the flow stack: for every frame, the outer frames of a
 * sub-flow included, the owner `flow.describe()` gives the node the frame addresses. A node with
 * no owner adds nothing. Read once per release or preload pass, and in every `sync` while a bundle waits on
 * `restDrawn` (F295), into the one set of the plugin state, filled again
 * only when the stack or the graph is another (F196): the answer holds until the next call.
 *
 * @param ctx - Domain context of the plugin.
 * @returns The feature names.
 */
export function featuresOnStack(ctx: AssetsCtx): ReadonlySet<string> {
  const state = ctx.state;
  const stack = ctx.deps.flow.state().stack;
  const graph = ctx.deps.flow.describe();
  const features = state.stackFeatures;

  // The same stack and graph: the set holds. A `clear` frees the table and the next `add` builds it again.
  if (state.stackFeaturesOf?.stack === stack && state.stackFeaturesOf.graph === graph) {
    return features;
  }

  features.clear();
  state.stackFeaturesOf = { stack, graph };

  for (const frame of stack) {
    const owner = graph.flows[frame.flow]?.nodes[frame.node]?.owner;

    if (owner !== undefined) features.add(owner);
  }

  return features;
}

/**
 * Tells whether a bundle must stay where the game stands now: it is pinned (a bundle of the node
 * entered last), the mounted scene names it (the last list `sceneBundles` received), the scene
 * being built names it (the last list `sceneComing` received), a leaving scene named it and its
 * elements still play their exit, a node rests on it through `ready` (F190), its feature is in
 * `onStack`, or its tier is permanent.
 *
 * @param ctx - Domain context of the plugin.
 * @param name - Name of the bundle.
 * @param entry - Its manifest entry.
 * @param onStack - The features on the stack, from `featuresOnStack`.
 * @returns True when the bundle is held.
 */
export function isHeld(
  ctx: AssetsCtx,
  name: string,
  entry: ManifestBundle,
  onStack: ReadonlySet<string>
): boolean {
  const state = ctx.state;

  return (
    state.pinned.has(name) ||
    state.sceneNamed.includes(name) ||
    state.sceneLeaving.includes(name) ||
    state.sceneComing.includes(name) ||
    state.readyWaiting.has(name) ||
    onStack.has(entry.feature) ||
    isPermanent(entry.tier)
  );
}

/**
 * Unloads every loaded `"leave"` bundle nobody holds any more, with the reason `"leave"`. A
 * leaving scene's bundles stay held: `releaseSceneLeft` lets them go, after the reconcile that
 * starts their exit (F51b). A bundle a view draws stays, with a dev warning, on `restDrawn`: the system `assets.leave`
 * asks again in every `sync` and lets it go once nothing draws it, not at the next rest (F246, F295). A running load
 * is never aborted by it, and a `"budget"` bundle is never touched. Headless it does nothing.
 *
 * @param ctx - Domain context of the plugin.
 */
export function releaseLeftBundles(ctx: AssetsCtx): void {
  const state = ctx.state;

  if (state.io === undefined) return;

  const onStack = featuresOnStack(ctx);

  for (const name of state.records.keys()) {
    const outcome = unloadIfLeft(ctx, name, onStack);
    const isNewlyParked = outcome === "drawn" && !isParked(state, name);

    if (!isNewlyParked) continue;

    // A bundle a view still draws waits on restDrawn and is asked again in every sync.
    state.restDrawn.push(name);
    warnDrawn(ctx, name);
  }
}

/**
 * Tells whether a drawn bundle already waits on one of the two lists `assets.leave` asks again, so it is parked and
 * warned about once.
 *
 * @param state - The plugin state.
 * @param name - Name of the bundle.
 * @returns True when `leftDrawn` or `restDrawn` holds it.
 */
function isParked(state: State, name: string): boolean {
  return state.leftDrawn.includes(name) || state.restDrawn.includes(name);
}

/**
 * Takes the list the mounted scene names now. A bundle the list named before and names no more
 * stays held as a leaving scene's, until nothing carries `Exiting` (F51); a name the list takes
 * again is the mounted scene's once more. The coming list empties: its scene is the mounted one.
 *
 * @param state - The plugin state.
 * @param named - The bundles the mounted scene names now.
 */
export function nameSceneBundles(state: State, named: readonly string[]): void {
  // A name the new list drops stays held as a leaving scene's; one it takes back is not leaving.
  const leaving = state.sceneLeaving.filter(name => !named.includes(name));

  for (const name of state.sceneNamed) {
    if (!named.includes(name) && !leaving.includes(name)) leaving.push(name);
  }

  // The new list is the mounted scene's; the scene that was coming is mounted now.
  state.sceneLeaving = leaving;
  state.sceneNamed = [...named];
  state.sceneComing = [];
}

/**
 * Takes the list the scene being built aside names: each call replaces the one before, and `[]`
 * ends the hold of a discarded build. `nameSceneBundles` empties it at the swap (F61 S2).
 *
 * @param state - The plugin state.
 * @param named - The bundles the coming scene names.
 */
export function nameComingBundles(state: State, named: readonly string[]): void {
  state.sceneComing = [...named];
}

/**
 * Lets the bundles a leaving scene named go once nothing carries `Exiting` any more: each loaded
 * `"leave"` bundle among them that nothing else holds is unloaded with the reason `"leave"`, at
 * once, not at the next rest. Its feature on the stack holds only a `feature`-tier bundle, which
 * lives with its feature's flow: a scene's bundle goes with the scene, also while another scene of
 * its feature shows (the splash's 7.5 MiB under the ward). A bundle of another release stays, as
 * it would have. The system `assets.leave` calls it in every phase `sync`: after the reconcile of
 * `layout`, which tags the leaving elements `Exiting` in the frame after the switch, so the hold
 * never ends before the leave begins (F51b). While a scene is built aside (the coming list is
 * set; a scene names its own bundle, so the list of a build is never empty) the leave has not
 * begun: the world holds the scene on screen as it stood until the swap, and what it draws still
 * needs its bundles. It costs three length reads while no scene leaves, and a count read while one
 * does.
 *
 * @param ctx - Domain context of the plugin.
 */
export function releaseSceneLeft(ctx: AssetsCtx): void {
  const state = ctx.state;

  // A dropped bundle a view still drew: asked again in every sync until nothing draws it (F246, F295).
  if (state.leftDrawn.length > 0 || state.restDrawn.length > 0) retryLeftDrawn(ctx);

  // Nothing left, its elements still play their exit, or the scene that drops it has not begun to leave.
  if (state.sceneLeaving.length === 0 || state.exiting > 0 || state.sceneComing.length > 0) return;

  const names = state.sceneLeaving;

  state.sceneLeaving = [];

  if (state.io === undefined) return;

  // Each dropped bundle goes now, unless something holds it; one a view still draws waits on leftDrawn.
  for (const name of names) {
    const outcome = unloadIfLeft(ctx, name, sceneLeftStack(ctx, name));
    const isNewlyParked = outcome === "drawn" && !isParked(state, name);

    if (!isNewlyParked) continue;

    state.leftDrawn.push(name);
    warnDrawn(ctx, name);
  }
}

/**
 * Picks what holds a bundle a leaving scene dropped: only a `feature`-tier bundle lives with its feature on the
 * stack; a scene's goes with the scene.
 *
 * @param ctx - Domain context of the plugin.
 * @param name - Name of the bundle.
 * @returns The features on the stack for a `feature`-tier bundle, none for any other.
 */
function sceneLeftStack(ctx: AssetsCtx, name: string): ReadonlySet<string> {
  return ctx.state.manifest.bundles[name]?.tier === "feature" ? featuresOnStack(ctx) : NO_FEATURES;
}

/**
 * Asks again for every dropped bundle a view drew at its release: one that went another way or is held again is
 * forgotten, one still drawn stays, and one nothing draws any more is unloaded with the reason `"leave"`. A scene's
 * bundle (`leftDrawn`) is held as at its scene's leave, a rest's (`restDrawn`) as at a rest (F295). While a warm
 * record waits under a motion (`world.projection.waiting()`) nothing on the lists goes: the view it builds next may
 * draw it (F250).
 *
 * @param ctx - Domain context of the plugin.
 */
function retryLeftDrawn(ctx: AssetsCtx): void {
  // The warm view of a window that just closed is built once its close motion ends: no view draws its bundles in
  // between, and a release here would make that view load them back.
  if (ctx.deps.world.projection.waiting()) return;

  const state = ctx.state;

  if (state.leftDrawn.length > 0) retryList(ctx, state.leftDrawn, false);
  if (state.restDrawn.length > 0) retryList(ctx, state.restDrawn, true);
}

/**
 * Asks again for each bundle of one list of `retryLeftDrawn`. A bundle leaves the list by a swap with the last, so
 * nothing is built (F246).
 *
 * @param ctx - Domain context of the plugin.
 * @param list - `leftDrawn` or `restDrawn`.
 * @param atRest - Whether the bundles are held as at a rest: by any feature on the stack, whatever their tier.
 */
function retryList(ctx: AssetsCtx, list: string[], atRest: boolean): void {
  // A rest's bundles share one answer, read once; a scene's depends on each bundle's tier.
  const restStack = atRest ? featuresOnStack(ctx) : undefined;
  let index = 0;

  while (index < list.length) {
    const name = list[index] as string;
    const onStack = restStack ?? sceneLeftStack(ctx, name);

    // Still drawn: kept for the next sync.
    if (unloadIfLeft(ctx, name, onStack) === "drawn") {
      index += 1;
      continue;
    }

    // Gone or held again: dropped by a swap with the last entry, which this index reads next.
    list[index] = list.at(-1) as string;
    list.length -= 1;
  }
}

/**
 * Warns in a dev build that a `"leave"` bundle was about to go under a view that draws it, or while a companion still
 * holds it (a burst of its texture flies on, F310): the release waits for it. For a view the game may name the bundle
 * a little longer instead (F246); a companion's hold ends by itself.
 *
 * @param ctx - Domain context of the plugin.
 * @param bundle - Name of the bundle.
 */
function warnDrawn(ctx: AssetsCtx, bundle: string): void {
  if (typeof __MOKU_GAME_DEV__ !== "undefined" && __MOKU_GAME_DEV__) {
    const viewDraws = ctx.deps.renderer.sync.textures.used(bundleKeys(ctx.state, bundle));

    ctx.log.warn(
      viewDraws
        ? 'assets: a "leave" bundle is drawn when it would be released; it goes once nothing draws it'
        : 'assets: a "leave" bundle is held by a companion (a live effect) when it would be released; it goes once the companion lets it go',
      { bundle }
    );
  }
}

/** What `unloadIfLeft` did: unloaded it, left it alone, or kept it because a view draws it. */
type LeftOutcome = "unloaded" | "kept" | "drawn";

/**
 * Unloads one bundle with the reason `"leave"` when it is a loaded `"leave"` bundle nobody holds and no view draws
 * (`renderer.sync.textures.used`, asked last: it walks the keys). A drawn one would turn into a placeholder (F246).
 * A `<bundle>@large` is judged with no feature on the stack: its feature never holds it.
 *
 * @param ctx - Domain context of the plugin.
 * @param name - Name of the bundle.
 * @param onStack - The features on the stack, from `featuresOnStack`.
 * @returns `"unloaded"` when it went, `"drawn"` when only a view drawing it kept it, `"kept"` when it is not a
 *   release candidate.
 */
function unloadIfLeft(ctx: AssetsCtx, name: string, onStack: ReadonlySet<string>): LeftOutcome {
  const state = ctx.state;
  const entry = state.manifest.bundles[name];

  if (state.records.get(name)?.status !== "loaded" || entry?.release !== "leave") return "kept";

  // A `<bundle>@large` lives while a view wants a large copy or the game names it, never with its feature (two sizes,
  // delta-spec R5).
  const holders = name.endsWith(LARGE_BUNDLE) ? NO_FEATURES : onStack;

  if (isHeld(ctx, name, entry, holders)) return "kept";
  if (isDrawn(state, ctx.deps.renderer.sync.textures, name)) return "drawn";

  unloadBundle(ctx, name, "leave");

  return "unloaded";
}
