/**
 * @file renderer/host — state factory.
 */
import type { HostState, PoolState, SourceKind } from "./types";

/**
 * Creates an empty weak set. It lives in its own non-exported function because lint rule L5
 * refuses a collection built inside an exported declaration.
 *
 * @returns An empty weak set.
 */
function emptyWeakSet(): WeakSet<object> {
  return new WeakSet();
}

/**
 * Creates an empty weak map, out of the exported declaration for lint rule L5 as `emptyWeakSet` is.
 *
 * @returns An empty weak map.
 */
function emptyWeakMap<Value>(): WeakMap<object, Value> {
  return new WeakMap();
}

/**
 * Creates the state of the pool trim: no frame drawn, no scene change waiting, no rest judged, nothing trimmed.
 *
 * @returns The pool branch of the host state.
 */
export function createPoolState(): PoolState {
  return {
    lastDrawnAt: undefined,
    sceneAt: undefined,
    restDone: false,
    closedAt: undefined,
    baseline: 0,
    held: []
  };
}

/**
 * Creates the initial host state: no Pixi, no application, nothing drawn, nothing listening, no
 * counting, no bitmap text pipe and no render-group pipe installed, the resolution of a page without a window (device
 * pixels 1, cap 2, no override, nothing pending, the whole scale, no scale allowed yet), no own GPU, no kept picture,
 * no marked or idle source and no pool trim yet.
 *
 * @returns The host branch of the plugin state.
 */
export function createHostState(): HostState {
  return {
    pixi: undefined,
    app: undefined,
    canvas: undefined,
    mount: undefined,
    kind: "none",
    ready: false,
    frameFailed: false,
    restoring: false,
    onReady: [],
    onRestore: [],
    lossDeciders: [],
    leaving: false,
    lossRun: 0,
    lossSeq: 0,
    lossId: "",
    onGiveUp: [],
    lostInRestore: false,
    onLoss: [],
    cleanups: [],
    unsupported: undefined,
    uninstallCounting: undefined,
    uninstallPasses: undefined,
    uninstallSdfText: undefined,
    uninstallRenderGroup: undefined,
    uninstallFilterSkip: undefined,
    uninstallRenderPass: undefined,
    resolution: { dpr: 1, cap: 2, override: undefined, pending: undefined, scale: 1, floor: 1 },
    onResolutionChange: [],
    ownGpu: undefined,
    kept: emptyWeakSet(),
    marks: emptyWeakMap<SourceKind>(),
    idle: emptyWeakSet(),
    pixelsFailed: false,
    pool: createPoolState(),
    onTrim: [],
    onCanvasPass: undefined
  };
}
