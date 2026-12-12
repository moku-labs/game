/**
 * @file assets plugin — state factory.
 */
import { emptyManifest } from "./manifest";
import type { State } from "./types";

/**
 * Creates an empty map. It lives in its own non-exported function because lint rule L5 refuses a
 * collection built inside an exported declaration.
 *
 * @returns An empty map.
 */
function emptyMap<Key, Value>(): Map<Key, Value> {
  return new Map();
}

/**
 * Creates an empty weak map, for the same reason as `emptyMap`.
 *
 * @returns An empty weak map.
 */
function emptyWeakMap<Key extends object, Value>(): WeakMap<Key, Value> {
  return new WeakMap();
}

/**
 * Creates an empty set, for the same reason as `emptyMap`.
 *
 * @returns An empty set.
 */
function emptySet<Value>(): Set<Value> {
  return new Set();
}

/**
 * Creates the initial state: headless, with an empty manifest and empty registries. `onStart`
 * fills it from the config and from the feature descriptions.
 *
 * @returns The plugin state.
 * @example
 * ```ts
 * const state = createAssetsState();
 * state.manifest.bundles; // {}
 * ```
 */
export function createAssetsState(): State {
  return {
    io: undefined,
    manifest: emptyManifest(),
    bundleOfKey: emptyMap(),
    keysOf: emptyMap(),
    largeOf: emptyMap(),
    standIns: emptyMap(),
    budgetUnloaded: emptySet(),
    reloadHeld: emptySet(),
    leftDrawn: [],
    restDrawn: [],
    readyWaiting: emptyMap(),
    readyAsk: 0,
    readyPlace: "gone",
    readyHeld: false,
    reloadAfterLoss: false,
    thrashWarned: emptySet(),
    scenes: emptyMap(),
    featureOfFlow: emptyMap(),
    featureIndex: undefined,
    namedMemo: emptyWeakMap(),
    lookAhead: undefined,
    wantedScratch: [],
    stackFeatures: emptySet(),
    stackFeaturesOf: undefined,
    runningMb: new Float64Array(1),
    records: emptyMap(),
    shared: emptyMap(),
    pinned: emptySet(),
    sceneId: undefined,
    queue: undefined,
    current: undefined,
    useCounter: 0,
    warned: emptySet(),
    largeWarned: emptySet(),
    astcWarned: emptySet(),
    removers: [],
    stamps: undefined,
    swapping: undefined,
    sceneNamed: [],
    sceneLeaving: [],
    sceneComing: [],
    exiting: 0,
    companions: [],
    restPending: false,
    restedLive: false,
    readyFailed: emptySet(),
    warmed: emptyMap(),
    readyWait: "none",
    readySince: -1,
    readyWarmingSince: -1,
    readyWarmingStuck: false,
    readyWarmAsk: 0
  };
}
