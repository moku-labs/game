/**
 * @file renderer/sync — state factory.
 */
import { Sprite } from "../components";
import { createOverdrawState } from "./overdraw";
import { createSpriteLayout } from "./sizing";
import type {
  AsideQueue,
  DebugSwitches,
  GoingTextures,
  OverlayState,
  PickScratch,
  ReleaseState,
  SyncState,
  UploadState,
  WarmState
} from "./types";

/**
 * Creates what the pick of two sizes and a sprite write fill in place (spec 37). The box's sizes start as fractions,
 * so V8 keeps them as doubles and a pick writes them without a box.
 *
 * @returns The scratch.
 */
function createPickScratch(): PickScratch {
  return {
    layout: createSpriteLayout(),
    box: { ...Sprite.defaults, width: 0.5, height: 0.5 },
    own: undefined,
    drawnKey: ""
  };
}

/**
 * Creates an empty collection. It lives in its own non-exported function because lint rule L5
 * refuses a collection built inside an exported declaration.
 *
 * @returns An empty map.
 */
function emptyMap<Key, Value>(): Map<Key, Value> {
  return new Map();
}

/**
 * Creates an empty set. Same reason as `emptyMap`.
 *
 * @returns An empty set.
 */
function emptySet<Value>(): Set<Value> {
  return new Set();
}

/**
 * Creates an empty weak set. Same reason as `emptyMap`.
 *
 * @returns An empty weak set.
 */
function emptyWeakSet<Value extends WeakKey>(): WeakSet<Value> {
  return new WeakSet();
}

/**
 * Creates an empty weak map. Same reason as `emptyMap`.
 *
 * @returns An empty weak map.
 */
function emptyWeakMap<Key extends WeakKey, Value>(): WeakMap<Key, Value> {
  return new WeakMap();
}

/**
 * Creates the empty overlay state: no overlay, no HUD part, no range. Its own non-exported function, as `emptyMap`.
 *
 * @returns The overlay branch of the sync state.
 */
function createOverlayState(): OverlayState {
  return {
    entities: emptySet(),
    parts: emptySet(),
    records: emptyMap(),
    order: [],
    active: undefined,
    range: undefined,
    offTops: emptySet(),
    held: undefined,
    heldBy: undefined,
    warned: emptySet(),
    events: [],
    wantEntries: [],
    wantOthers: [],
    wantSet: emptySet(),
    flipped: emptySet(),
    nextOff: emptySet(),
    offList: [],
    step: { fresh: false, entriesChanged: false, othersChanged: false, wholes: emptySet() },
    left: false,
    bounds: undefined,
    returns: [],
    returnPool: [],
    posesAtRest: true,
    endsWalk: { hud: "none", reduced: false, ends: 0 }
  };
}

/**
 * Creates the empty warm-up state: nothing queued, nothing handed over, no probe tree. Its own non-exported function,
 * as `emptyMap`.
 *
 * @returns The warm branch of the sync state.
 */
function createWarmState(): WarmState {
  return {
    queue: [],
    head: 0,
    filters: emptySet(),
    quads: emptyMap(),
    waiting: emptyMap(),
    textQueued: false,
    textFont: undefined,
    objects: undefined,
    draws: 0,
    failed: false,
    reported: emptySet(),
    listeners: [],
    done: 0,
    total: 0,
    sentDone: -1,
    sentTotal: -1,
    expected: 0,
    generation: 0,
    building: false,
    open: false,
    heldFrames: 0,
    late: emptySet()
  };
}

/**
 * Creates the empty upload queue: nothing queued, nobody waiting, nothing uploaded. Its own non-exported function, as
 * `emptyMap`.
 *
 * @returns The upload branch of the sync state.
 */
function createUploadState(): UploadState {
  const upload: UploadState = {
    queue: [],
    head: 0,
    waiting: emptyMap(),
    done: emptyWeakSet(),
    forget: source => {
      upload.done.delete(source);
    }
  };

  return upload;
}

/**
 * Creates the empty release branch: no bitmap waits, none was freed, no stand-in made yet. Its own non-exported
 * function, as `emptyMap`.
 *
 * @returns The release branch of the sync state.
 */
function createReleaseState(): ReleaseState {
  return { pending: [], freed: emptySet(), standIn: undefined };
}

/**
 * Creates the empty aside queue of a scene build: nothing waits for a view. Its own non-exported function, as
 * `emptyMap`.
 *
 * @returns The aside branch of the sync state.
 */
function createAsideQueue(): AsideQueue {
  return { entities: [], count: 0, head: 0, waiting: emptySet(), made: 0 };
}

/**
 * Creates the empty list of the destroyed textures that may still be drawn (F-UNLOAD-DRAWN).
 *
 * @returns The list, with nobody to ask yet.
 */
export function createGoing(): GoingTextures {
  return {
    open: false,
    waiting: emptyMap(),
    drawers: emptySet(),
    bundleOf: undefined,
    drawn: emptyMap(),
    asked: false,
    warned: emptySet()
  };
}

/**
 * Creates the initial sync state: no root, no layers, no view, no orphan, no pool, no provider, no filter, no
 * filter area, no slice, no hidden mask, no overlay, no warm-up, no upload, no redraw counted, no unseen walk kept,
 * no scene build and no picture of a scene being left.
 *
 * @param debug - The debug switches of the config; copied, so the frozen config stays untouched.
 * @returns The sync branch of the plugin state.
 */
export function createSyncState(debug: Readonly<Partial<DebugSwitches>>): SyncState {
  // Inline and positive: the overdraw switch of the config stays off in a production build.
  const overdrawInDebugBuild =
    debug.overdraw === true &&
    ((typeof __MOKU_GAME_DEV__ !== "undefined" && __MOKU_GAME_DEV__) ||
      (typeof __MOKU_GAME_AGENT__ !== "undefined" && __MOKU_GAME_AGENT__));

  return {
    root: undefined,
    layerList: undefined,
    layers: emptyMap(),
    views: emptyMap(),
    entityOf: emptyMap(),
    pools: emptyMap(),
    pooled: 0,
    providers: [],
    adapters: [],
    fonts: emptyMap(),
    going: createGoing(),
    fontCache: undefined,
    byKey: emptyMap(),
    frames: emptyMap(),
    slices: emptyWeakSet(),
    invalidated: emptySet(),
    warned: emptySet(),
    askQuiet: false,
    drawnLimits: emptyWeakMap(),
    pairs: emptyWeakMap(),
    pick: createPickScratch(),
    drawnWarned: emptySet(),
    drawnCheckAt: 0,
    blendWarned: emptySet(),
    added: emptySet(),
    removed: emptySet(),
    reparented: emptySet(),
    orphans: emptySet(),
    mismatched: emptySet(),
    debug: { nineSlice: debug.nineSlice === true, overdraw: overdrawInDebugBuild },
    overdraw: createOverdrawState(),
    outlinesStale: false,
    filters: emptyMap(),
    areas: emptyMap(),
    viewlessEntries: false,
    warm: createWarmState(),
    upload: createUploadState(),
    release: createReleaseState(),
    hollowClass: undefined,
    filterKinds: emptyWeakMap(),
    filterOwners: emptyWeakMap(),
    objectHidden: emptyWeakMap(),
    viewOfTop: emptyWeakMap(),
    overlay: createOverlayState(),
    hitWalks: [],
    redraws: 0,
    held: emptyMap(),
    passesVersion: 0,
    shapeView: undefined,
    structureVersion: 0,
    passes: { at: -1, root: undefined, filtered: 0, count: 0, filters: [], enabled: [] },
    hudLayer: undefined,
    aside: createAsideQueue(),
    heldViews: { entities: [], count: 0, version: 0, reported: false },
    leave: { bodies: emptyMap(), reduced: false, warnedKinds: emptySet(), held: false },
    frameDelta: 0,
    frameMs: 0,
    frameIdle: false,
    cleanups: []
  };
}
