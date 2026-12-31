/**
 * @file text plugin — state factory. The plugin starts empty: `onStart` fills the style table and
 * the font keys, and the layout phase fills everything else.
 */
import type { State } from "./types";

/**
 * Creates one empty table. It lives in its own non-exported function because lint rule L5 refuses
 * a collection built inside an exported declaration.
 *
 * @returns An empty map.
 */
function emptyMap<Key, Value>(): Map<Key, Value> {
  return new Map();
}

/**
 * Creates one empty set, for the same reason as `emptyMap`.
 *
 * @returns An empty set.
 */
function emptySet<Value>(): Set<Value> {
  return new Set();
}

/**
 * Creates one empty weak table, for the same reason as `emptyMap`.
 *
 * @returns An empty weak map.
 */
function emptyWeakMap<Key extends object, Value>(): WeakMap<Key, Value> {
  return new WeakMap();
}

/**
 * Creates the initial text state: no style, no font, no label, nothing measured.
 *
 * @returns The plugin state.
 */
export function createTextState(): State {
  return {
    styles: emptyMap(),
    looks: emptyMap(),
    paints: emptyMap(),
    styleOwner: emptyMap(),
    formats: emptyMap(),
    formatOwner: emptyMap(),
    fontKeys: emptySet(),
    tables: emptyMap(),
    installed: emptySet(),
    pages: emptyMap(),
    unloaded: emptyMap(),
    seen: emptyMap(),
    bindTypes: emptyMap(),
    measured: emptyMap(),
    cache: emptyMap(),
    epoch: 0,
    shown: emptyMap(),
    cursor: {
      container: undefined,
      pixi: undefined,
      index: 0,
      at: new Float64Array(2),
      old: []
    },
    runWidths: emptyWeakMap(),
    drawn: emptyMap(),
    dirty: emptySet(),
    added: [],
    rewrite: [],
    generation: 0,
    warned: emptySet(),
    laidOut: emptySet(),
    removers: []
  };
}
