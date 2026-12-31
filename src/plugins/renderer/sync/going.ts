/**
 * @file renderer/sync — the textures their owner destroyed and the screen may still draw (F-UNLOAD-DRAWN). A picture on
 * the screen stays as it is for who draws it now: its texture is freed when the last of them lets go. Who draws is
 * asked, not counted, so a holder that forgets to tell cannot keep a texture for good: every view names the texture it
 * was last written with (`View.base`), the loader of a scene being left its own, and the plugins above, which build
 * their own objects, answer through `asks.ts`. Nothing here runs while no texture waits but one read a frame.
 */
import type { Time } from "../../time/types";
import type { PixiTexture } from "../types";
import { freeTexture } from "./textures";
import type { GoingTextures, SyncCtx, SyncState } from "./types";

/**
 * How long, in ms of game time, a destroyed texture is drawn on before a dev build says so. A picture of a scene that is
 * left goes with it, and one of a scene that stays is replaced when its bundle is back: both end with a load, also a
 * slow one on a weak phone. One still drawn after ten seconds is on a screen that stays, and nothing brings its bundle.
 */
const HELD_LONG_MS = 10_000;

/** The time of a texture not seen by the end of a frame yet. */
const NOT_SEEN = -1;

/**
 * Asks everyone who draws which textures they draw, and notes each texture and its source with an asset key.
 *
 * @param state - The sync branch of the plugin state.
 */
function askDrawers(state: SyncState): void {
  const { going, leave } = state;
  const { drawn } = going;

  drawn.clear();

  const note = (texture: PixiTexture, key: string): void => {
    drawn.set(texture, key);
    // A page is drawn through the slices cut from it.
    if (texture.source) drawn.set(texture.source, key);
  };

  for (const view of state.views.values()) {
    if (view.base !== undefined) note(view.base, view.baseKey);
  }

  const loader = leave.run?.texture;

  if (loader !== undefined) note(loader, leave.run?.look.loader?.texture ?? "");

  for (const drawer of going.drawers) drawer(note);

  going.asked = true;
}

/**
 * The asset key a texture is drawn under, as `askDrawers` noted it. A slice is drawn only by who draws it; any other
 * texture also by who draws a slice or a crop of its source.
 *
 * @param state - The sync branch of the plugin state.
 * @param texture - The texture.
 * @returns The key, or `undefined` when nobody draws it.
 */
function keyDrawn(state: SyncState, texture: PixiTexture): string | undefined {
  const { drawn } = state.going;
  const own = drawn.get(texture);

  if (own !== undefined || state.slices.has(texture)) return own;

  return texture.source ? drawn.get(texture.source) : undefined;
}

/**
 * Destroys a texture its owner is done with. One that is drawn stays until its last drawer lets go (`freeGoing`); inside
 * a frame it is not known yet who draws, so every texture waits for the frame's end. Any other goes at once, on a page
 * in the background too.
 *
 * @param state - The sync branch of the plugin state.
 * @param texture - The texture to destroy.
 */
export function destroyTexture(state: SyncState, texture: PixiTexture): void {
  const { going } = state;

  if (!texture.destroyed) {
    // Between two frames nothing starts to draw, so one answer serves every texture of an unload.
    if (!going.open && !going.asked) askDrawers(state);

    if (going.open || keyDrawn(state, texture) !== undefined) {
      if (!going.waiting.has(texture)) going.waiting.set(texture, NOT_SEEN);

      return;
    }
  }

  freeTexture(state, texture);
}

/**
 * Opens a frame: from here a destroyed texture waits for its end, and what was drawn is asked again.
 *
 * @param going - The textures that go.
 */
export function holdGoing(going: GoingTextures): void {
  going.open = true;
  forgetAsked(going);
}

/**
 * Forgets who draws what, so the next question is asked again.
 *
 * @param going - The textures that go.
 */
function forgetAsked(going: GoingTextures): void {
  if (!going.asked) return;

  going.asked = false;
  going.drawn.clear();
}

/**
 * Says once per bundle, in a dev build, that a texture is drawn long after it was destroyed: its memory does not come
 * back while it is.
 *
 * @param sctx - Domain context of the sync module.
 * @param texture - The texture, still drawn at the end of this frame.
 * @param key - The asset key it is drawn under.
 * @param elapsed - The game time of the frame, ms.
 */
function warnHeld(sctx: SyncCtx, texture: PixiTexture, key: string, elapsed: number): void {
  const { going } = sctx.ctx.state.sync;
  const since = going.waiting.get(texture) ?? NOT_SEEN;

  if (since === NOT_SEEN) {
    going.waiting.set(texture, elapsed);

    return;
  }

  if (elapsed - since < HELD_LONG_MS) return;

  const bundle = going.bundleOf?.(key);
  const name = bundle ?? key;

  if (going.warned.has(name)) return;

  going.warned.add(name);
  sctx.ctx.log.warn(
    "renderer: a view still draws a texture of an unloaded bundle; its memory is not freed",
    {
      key,
      bundle
    }
  );
}

/**
 * Closes a frame: frees every destroyed texture nobody draws any more. Runs at the end of every frame, a frame that was
 * not drawn or that threw too.
 *
 * @param sctx - Domain context of the sync module.
 * @param time - The frame's `Time`.
 */
export function freeGoing(sctx: SyncCtx, time: Readonly<Time>): void {
  const state = sctx.ctx.state.sync;
  const { going } = state;

  going.open = false;

  // per frame: nothing waits, nothing is asked and nothing is made.
  if (going.waiting.size === 0) return;

  askDrawers(state);

  for (const texture of going.waiting.keys()) {
    const key = keyDrawn(state, texture);

    if (key === undefined) {
      // Out first: a texture that fails to go never holds the next frame's.
      going.waiting.delete(texture);
      freeTexture(state, texture);
    } else if (typeof __MOKU_GAME_DEV__ !== "undefined" && __MOKU_GAME_DEV__) {
      warnHeld(sctx, texture, key, time.elapsed);
    }
  }
}

/**
 * Frees every waiting texture, drawn or not: the renderer stops, or the application that drew them is lost. Works on the
 * state alone, because `onStop` has no context.
 *
 * @param state - The sync branch of the plugin state.
 */
export function freeAllGoing(state: SyncState): void {
  const { going } = state;

  going.open = false;
  forgetAsked(going);

  for (const texture of going.waiting.keys()) {
    going.waiting.delete(texture);
    freeTexture(state, texture);
  }
}
