/**
 * @file assets plugin — what the warms in flight still wait for, for the dev source `game.warming` (F248). The
 * pixel leg reads it at a `ready` gate: it waits in real time while a warm loads and steps frames while its textures go
 * up. A dev build shares the reader of each app's state, keyed by its `app.assets`; a release build shares none, and
 * the source answers nothing there.
 */
import type { State, Warming } from "./types";

/** What the source answers where no reader is shared: nothing waits. */
const NOTHING: Warming = Object.freeze({
  loading: Object.freeze([]),
  uploading: Object.freeze([]),
  posting: false
});

// eslint-disable-next-line no-restricted-syntax -- keyed by the app's assets API: each app has its own entry, which is what L5 protects.
const readers = /*#__PURE__*/ new WeakMap<object, () => Warming>();

/**
 * Reads what the warms in flight of one assets state wait for: a warm not done whose bundle is not loaded yet still
 * loads; one whose bundle is loaded waits for its upload.
 *
 * @param state - The plugin state.
 * @returns The bundles by stage, sorted by name, and whether a `ready` waits for the warm view.
 */
export function warmingOf(state: State): Warming {
  const loading: string[] = [];
  const uploading: string[] = [];

  for (const [name, entry] of state.warmed) {
    if (entry.done) continue;

    if (state.records.get(name)?.status === "loaded") uploading.push(name);
    else loading.push(name);
  }

  loading.sort((left, right) => left.localeCompare(right));
  uploading.sort((left, right) => left.localeCompare(right));

  return { loading, uploading, posting: state.readyWait === "warm" };
}

/**
 * Shares the reader of one app's warms with the source, keyed by its assets API. Called by the API factory in a dev
 * build only.
 *
 * @param api - The assets API, the object `app.assets` holds.
 * @param read - Reads the warms of that app.
 */
export function shareWarming(api: object, read: () => Warming): void {
  readers.set(api, read);
}

/**
 * Reads the warms of the app whose assets API this is, through the reader its dev build shared.
 *
 * @param api - What `app.assets` holds: `undefined` in a game without assets.
 * @returns What the warms wait for; nothing in a game without assets and in a release build.
 */
export function readWarming(api: object | undefined): Warming {
  if (api === undefined) return NOTHING;

  return readers.get(api)?.() ?? NOTHING;
}
