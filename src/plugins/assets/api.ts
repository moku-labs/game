/**
 * @file assets plugin — API factory. `app.assets`: the members over the state, all of them
 * answering at once while headless.
 */
import { asksQuietly, quietMissing } from "../renderer/sync/asks";
import { bundleKeys, nameComingBundles, nameSceneBundles, unloadBundle, usedMb } from "./budget";
import { addCompanion } from "./companions";
import { withDeps } from "./lifecycle";
import { LARGE_KEY } from "./manifest";
import { warmBundle } from "./ready";
import { ignoreFailure, isPermanent, loadBundle, touch } from "./tiers";
import type {
  Api,
  AssetsCtx,
  AudioAsset,
  BundleCompanion,
  BundleRecord,
  BundleUsage,
  FontAsset,
  KernelSlice,
  Texture,
  Usage
} from "./types";
import { shareWarming, warmingOf } from "./warming";

/** The one message both refusals of `unload` carry. */
const REFUSED = "assets: this bundle cannot be unloaded";

/**
 * Answers the texture of one asset key. This is the function `renderer` gets through
 * `textures.provide`, and the one `app.assets.texture` calls: `onInit` has no access to the
 * plugin's own API, so both sides stand on the state.
 * A miss of a large copy (`<key>#large`) starts no load; only a dev build warns, once per
 * `<bundle>@large` nobody named. A key whose base bundle is not loaded answers its large copy while its
 * `<bundle>@large` holds it, and starts no load while that bundle loads (F262).
 *
 * @param ctx - Domain context of the plugin.
 * @param key - Asset key.
 * @returns The texture, or `undefined` while its bundle is not loaded.
 */
export function lookupTexture(ctx: AssetsCtx, key: string): Texture | undefined {
  const state = ctx.state;

  if (state.io === undefined) return undefined;

  const bundle = state.bundleOfKey.get(key);

  if (bundle === undefined) return undefined;

  const record = state.records.get(bundle);

  if (record?.status === "loaded") {
    touch(state, record);

    return record.textures.get(key);
  }

  // A large copy is drawn only while the game names its `@large` bundle: a miss loads nothing, the view draws the
  // small copy meanwhile (two sizes, delta-spec R5).
  if (key.endsWith(LARGE_KEY)) {
    warnLargeMissing(ctx, bundle, record);

    return undefined;
  }

  // F262: a window that names only `<bundle>@large` draws the large copy; its miss loads no base bundle.
  const large = state.largeOf.get(key);

  if (large !== undefined) {
    const copy = largeCopy(ctx, large);

    if (copy === LARGE_LOADING) quietMissing(ctx.deps.renderer.sync.textures, key);
    if (copy !== NO_COPY) return copy === LARGE_LOADING ? undefined : copy;
  }

  // A running load is left to its callers, and tells the sprite when they cancel it (F287). Somebody named the bundle
  // and the texture comes: no warning here nor in the renderer (F-GATE-MISS).
  if (record?.inflight !== undefined) {
    record.inflight.missed = true;
    quietMissing(ctx.deps.renderer.sync.textures, key);

    return undefined;
  }

  // `warned` latches the log line only: one key says "not loaded yet" once until its bundle loads,
  // however many sprites and frames ask for it.
  if (!state.warned.has(key)) {
    state.warned.add(key);
    ctx.log.warn("assets: texture is not loaded yet", { key, bundle });
  }

  // The request itself is not latched: a load that failed left the record idle, so the next miss asks again.
  holdAskedAgain(ctx, bundle);
  loadBundle(ctx, bundle, undefined, "request").catch(ignoreFailure);

  return undefined;
}

/** What `largeCopy` answers while the `@large` bundle of a key loads. */
const LARGE_LOADING = "loading";

/** What `largeCopy` answers when the `@large` bundle of a key holds no texture of it and is not loading. */
const NO_COPY = "none";

/**
 * The large copy of a key whose base bundle is not loaded (F262): its texture when its `<bundle>@large` is loaded and
 * holds it, `"loading"` while that bundle loads, `"none"` otherwise (a dev `@large` serves no texture). A loaded
 * bundle is touched, as a hit is.
 *
 * @param ctx - Domain context of the plugin.
 * @param large - The key of the large copy, `<key>#large`.
 * @returns The texture, `"loading"` or `"none"`.
 */
function largeCopy(ctx: AssetsCtx, large: string): Texture | typeof LARGE_LOADING | typeof NO_COPY {
  const state = ctx.state;
  const bundle = state.bundleOfKey.get(large);
  const record = bundle === undefined ? undefined : state.records.get(bundle);

  if (record?.inflight !== undefined) {
    record.inflight.missed = true;

    return LARGE_LOADING;
  }

  if (record?.status !== "loaded") return NO_COPY;

  const texture = record.textures.get(large);

  if (texture === undefined) return NO_COPY;

  touch(state, record);

  return texture;
}

/**
 * Warns in a dev build, once per bundle, that a view wants the large copy of a picture while nobody named its
 * `<bundle>@large`. A running load of it is no miss to warn about: something named it. Neither is the ask of a view
 * nobody sees, a held one, nor of the renderer's dev check (F-WARM-LARGE): the window's gate names it before the show.
 *
 * @param ctx - Domain context of the plugin.
 * @param bundle - The `@large` bundle the key lives in.
 * @param record - Its record, if it was ever asked for.
 */
function warnLargeMissing(ctx: AssetsCtx, bundle: string, record: BundleRecord | undefined): void {
  // A positive branch: Bun keeps the code after an early return its define folded, so a release build would ship it.
  if (typeof __MOKU_GAME_DEV__ !== "undefined" && __MOKU_GAME_DEV__) {
    if (record?.status === "loading" || ctx.state.largeWarned.has(bundle)) return;
    if (asksQuietly(ctx.deps.renderer.sync.textures)) return;

    ctx.state.largeWarned.add(bundle);
    ctx.log.warn(
      `assets: a large copy is wanted but ${bundle} is not loaded — name it in the window's bundles`,
      { bundle }
    );
  }
}

/**
 * The loop guard of a texture miss: a bundle the budget unloaded since the last rest that a view asks for again is
 * drawn by something `renderer` does not track, so it is held from now on and never a budget victim again, and the
 * first time per bundle one warning names it (F184).
 *
 * @param ctx - Domain context of the plugin.
 * @param bundle - The bundle whose key missed.
 */
function holdAskedAgain(ctx: AssetsCtx, bundle: string): void {
  const state = ctx.state;

  if (!state.budgetUnloaded.has(bundle) || state.reloadHeld.has(bundle)) return;

  state.reloadHeld.add(bundle);

  if (state.thrashWarned.has(bundle)) return;

  state.thrashWarned.add(bundle);
  ctx.log.warn("assets: a view asked again for a bundle the budget unloaded", {
    bundle,
    budgetMb: ctx.config.textureBudgetMb
  });
}

/**
 * Finds the loaded bundle that carries one asset key and stamps it as used. A font and an audio
 * file are asked for by the plugin that owns them, once per load, so a miss here is silent: no
 * warning and no background load, unlike the texture path the sprites stand on.
 *
 * @param ctx - Domain context of the plugin.
 * @param key - Asset key.
 * @returns The record of its bundle, or `undefined` while the bundle is not loaded.
 */
function loadedRecord(ctx: AssetsCtx, key: string): BundleRecord | undefined {
  const state = ctx.state;

  if (state.io === undefined) return undefined;

  const bundle = state.bundleOfKey.get(key);
  const record = bundle === undefined ? undefined : state.records.get(bundle);

  if (record?.status !== "loaded") return undefined;

  touch(state, record);

  return record;
}

/**
 * Frees a bundle on request. A pinned bundle and a permanent tier are refused with a warning;
 * a running load is aborted first.
 *
 * @param ctx - Domain context of the plugin.
 * @param bundle - Name of the bundle.
 */
function unload(ctx: AssetsCtx, bundle: string): void {
  const state = ctx.state;

  if (state.io === undefined) return;

  const entry = state.manifest.bundles[bundle];

  if (entry === undefined) return;

  if (state.pinned.has(bundle)) {
    ctx.log.warn(REFUSED, { bundle, reason: "pinned" });

    return;
  }

  if (isPermanent(entry.tier)) {
    ctx.log.warn(REFUSED, { bundle, reason: "tier" });

    return;
  }

  const record = state.records.get(bundle);
  const inflight = record?.inflight;

  // Who waits for an aborted load of the bundle gives up, also when its rollback just ended.
  if (record !== undefined) record.unloads += 1;

  // A running load is aborted, and a running warm is forgotten with it.
  if (inflight !== undefined) {
    inflight.controller.abort();
    state.warmed.delete(bundle);
  }

  // A view may draw it: what is loaded, or a load a texture was asked for.
  const wanted = record?.status === "loaded" || inflight?.missed === true;

  unloadBundle(ctx, bundle, "request");

  if (wanted) warnStillDrawn(ctx, bundle);
}

/**
 * Says once that a view still draws a bundle a caller just unloaded, loaded or still loading: those views ask for it in the next frame and it
 * loads again. Its keys are latched as warned, so the asks add no "not loaded yet" line per key (F250).
 *
 * @param ctx - Domain context of the plugin.
 * @param bundle - Name of the unloaded bundle.
 */
function warnStillDrawn(ctx: AssetsCtx, bundle: string): void {
  const state = ctx.state;
  const keys = bundleKeys(state, bundle);

  if (!ctx.deps.renderer.sync.textures.used(keys)) return;

  ctx.log.warn("assets: a view still draws the unloaded bundle; it loads again", { bundle });

  for (const key of keys) state.warned.add(key);
}

/**
 * Tells whether a bundle is there. Headless every bundle of the manifest counts as loaded.
 *
 * @param ctx - Domain context of the plugin.
 * @param bundle - Name of the bundle.
 * @returns True when the bundle is loaded.
 */
function isLoaded(ctx: AssetsCtx, bundle: string): boolean {
  const state = ctx.state;

  if (state.io === undefined) return state.manifest.bundles[bundle] !== undefined;

  return state.records.get(bundle)?.status === "loaded";
}

/**
 * Reports what the loaded bundles cost.
 *
 * @param ctx - Domain context of the plugin.
 * @returns The used and allowed megabytes and one entry per loaded bundle, sorted by name.
 */
function usage(ctx: AssetsCtx): Usage {
  const bundles: BundleUsage[] = [];

  for (const [name, record] of ctx.state.records) {
    const entry = ctx.state.manifest.bundles[name];

    if (record.status !== "loaded" || entry === undefined) continue;

    bundles.push({ name, tier: entry.tier, mb: record.mb, lastUsed: record.lastUsed });
  }

  bundles.sort((left, right) => left.name.localeCompare(right.name));

  return {
    textureMb: usedMb(ctx.state),
    budgetMb: ctx.config.textureBudgetMb,
    bundles
  };
}

/**
 * Creates the assets API: `app.assets`.
 *
 * @param ctx - Kernel context of the assets plugin.
 * @returns The plugin API.
 */
export function createAssetsApi(ctx: KernelSlice): Api {
  const assets = withDeps(ctx);
  const api: Api = {
    load: (bundle: string): Promise<void> => loadBundle(assets, bundle, undefined, "request"),
    warm: (bundle: string): Promise<void> => warmBundle(assets, bundle),
    unload: (bundle: string): void => unload(assets, bundle),
    isLoaded: (bundle: string): boolean => isLoaded(assets, bundle),
    texture: (key: string): Texture | undefined => lookupTexture(assets, key),
    font: (key: string): FontAsset | undefined => loadedRecord(assets, key)?.fonts.get(key),
    audio: (key: string): AudioAsset | undefined => loadedRecord(assets, key)?.audio.get(key),
    usage: (): Usage => usage(assets),
    sceneBundles: (named: readonly string[]): void => nameSceneBundles(ctx.state, named),
    sceneComing: (named: readonly string[]): void => nameComingBundles(ctx.state, named),
    has: (bundle: string): boolean => Object.hasOwn(ctx.state.manifest.bundles, bundle),
    companions: {
      add: (companion: BundleCompanion): (() => void) => addCompanion(ctx.state, companion)
    }
  };

  // The dev source `game.warming` reads the warms of this app (F248). A positive branch: a release build's
  // define folds it, and the reader leaves the bundle.
  if (typeof __MOKU_GAME_DEV__ !== "undefined" && __MOKU_GAME_DEV__) {
    shareWarming(api, () => warmingOf(ctx.state));
  }

  return api;
}
