/**
 * @file renderer/sync — what a texture provider may know of the renderer's ask (F-GATE-MISS, F-WARM-LARGE). `assets`
 * stands above `renderer`, so the renderer cannot ask it whether a missing key's bundle loads; instead `assets`, which
 * knows, latches the renderer's "no texture for asset key" warning of that key, and reads whether the renderer asks for
 * a copy nobody sees now (a held view's large copy, the dev check of the drawn size). `effects` asks it which textures
 * are gone, one that waits for the end of the frame included (F-UNLOAD-DRAWN). Keyed by the `sync.textures`
 * object each app's renderer hands out, as `assets/warming.ts`; not public.
 */
import type { PixiTexture } from "../types";
import type { SyncState } from "./types";

/** The part of the sync state a provider reaches through the channel. */
export type AskChannel = Pick<SyncState, "warned" | "askQuiet" | "going">;

// eslint-disable-next-line no-restricted-syntax -- keyed by each app's `sync.textures`: every app has its own entry, which is what L5 protects.
const channels = /*#__PURE__*/ new WeakMap<object, AskChannel>();

/**
 * Shares one app's channel, keyed by its `sync.textures` object. Called by the sync API factory.
 *
 * @param textures - The `sync.textures` object of the app.
 * @param channel - The sync state of the app.
 */
export function shareAsks(textures: object, channel: AskChannel): void {
  channels.set(textures, channel);
}

/**
 * Latches the renderer's missing-key warning of one key: its bundle loads, the texture comes, and the next
 * `textures.invalidate` of the key lets a later miss warn again. A `textures` object no renderer shared does nothing.
 *
 * @param textures - What `ctx.deps.renderer.sync.textures` holds.
 * @param key - The asset key whose bundle loads.
 */
export function quietMissing(textures: object, key: string): void {
  channels.get(textures)?.warned.add(key);
}

/**
 * Tells whether the renderer's ask running now is for a copy nobody sees now: a provider warns nothing for it.
 *
 * @param textures - What `ctx.deps.renderer.sync.textures` holds.
 * @returns True inside such an ask; false otherwise and for a `textures` object no renderer shared.
 */
export function asksQuietly(textures: object): boolean {
  return channels.get(textures)?.askQuiet === true;
}

/**
 * Tells whether a texture is gone for whoever draws it: destroyed, or destroyed by its owner in this frame and freed
 * at the frame's end. For an effect that lets go inside the unload (F309).
 *
 * @param textures - What `ctx.deps.renderer.sync.textures` holds.
 * @param texture - The texture an effect draws with.
 * @returns True when the effect must let go of it.
 */
export function isGone(textures: object, texture: PixiTexture): boolean {
  return texture.destroyed || channels.get(textures)?.going.waiting.has(texture) === true;
}
