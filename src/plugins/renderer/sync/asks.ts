/**
 * @file renderer/sync — what a texture provider may know of the renderer's ask (F-GATE-MISS, F-WARM-LARGE). `assets`
 * stands above `renderer`, so the renderer cannot ask it whether a missing key's bundle loads; instead `assets`, which
 * knows, latches the renderer's "no texture for asset key" warning of that key, and reads whether the renderer asks for
 * a copy nobody sees now (a held view's large copy, the dev check of the drawn size). `text` and `effects`, which
 * build their own objects, note the textures they draw, so none is freed under them, and ask which are gone; `assets`
 * names the bundle of a key (F-UNLOAD-DRAWN). Keyed by the `sync.textures` object each app's renderer hands out, as
 * `assets/warming.ts`; not public.
 */
import type { PixiTexture } from "../types";
import type { SyncState, TextureDrawer } from "./types";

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
 * Adds a plugin that draws textures in objects of its own: it is asked what it draws when a texture was destroyed.
 *
 * @param textures - What `ctx.deps.renderer.sync.textures` holds.
 * @param drawer - Notes every texture the plugin draws now, with its asset key.
 * @returns The remover.
 */
export function addDrawer(textures: object, drawer: TextureDrawer): () => void {
  const drawers = channels.get(textures)?.going.drawers;

  drawers?.add(drawer);

  return (): void => {
    drawers?.delete(drawer);
  };
}

/**
 * Tells the renderer which bundle holds an asset key, for its dev warning of a texture drawn long after its unload.
 *
 * @param textures - What `ctx.deps.renderer.sync.textures` holds.
 * @param bundleOf - Answers the bundle of a key.
 */
export function nameBundles(textures: object, bundleOf: (key: string) => string | undefined): void {
  const going = channels.get(textures)?.going;

  if (going !== undefined) going.bundleOf = bundleOf;
}

/**
 * Tells whether the owner of a texture destroyed it: it is freed, or waits until nobody draws it. Nothing new may draw
 * with it.
 *
 * @param textures - What `ctx.deps.renderer.sync.textures` holds.
 * @param texture - The texture.
 * @returns True when it is gone for its owner.
 */
export function isGone(textures: object, texture: PixiTexture): boolean {
  return texture.destroyed || channels.get(textures)?.going.waiting.has(texture) === true;
}
