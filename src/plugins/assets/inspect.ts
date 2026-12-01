/**
 * @file assets plugin — the assets sources of the `/inspect` door: what the loaded bundles cost, and what the warms in
 * flight wait for. Production-safe: both only read.
 */
import { defineSource } from "../flow/doors/define";
import type { HeadlessApp } from "../flow/headless";
import type { Api, Warming } from "./types";
import { readWarming } from "./warming";

/**
 * The texture memory in use, the budget and one entry per loaded bundle, sorted by name. Read
 * every frame: a bundle loads asynchronously, without a model commit.
 *
 * @example
 * ```ts
 * // The editor's memory bar after the board scene loaded.
 * read(app, sources.assets);
 * // { textureMb: 3.5, budgetMb: 192, bundles: [{ name: "board", tier: "scene", mb: 3.5, lastUsed: 12 }] }
 * ```
 */
export const assetsSource = defineSource({
  id: "game.assets",
  title: "Assets",
  input: {},
  changes: "frame",
  read: (app: HeadlessApp & { readonly assets: Api }) => app.assets.usage()
});

/**
 * What the warms in flight still wait for (F248): the bundles whose warm loads (real time), the bundles whose textures
 * wait for the upload of drawn frames, and whether a `ready` waits for the warm view in work (F202). The pixel leg reads
 * it at a `ready` gate. Dev builds only: a release build answers nothing waits, as a game without assets does.
 *
 * @example
 * ```ts
 * // The pixel leg, right after a tap opened the cold shop window: its bundle is still fetched.
 * read(app, sources.warming); // { loading: ["shop"], uploading: [], posting: false }
 * ```
 */
export const warmingSource = defineSource({
  id: "game.warming",
  title: "Warming",
  input: {},
  changes: "frame",
  read: (app: HeadlessApp & { readonly assets?: Api | undefined }): Warming =>
    readWarming(app.assets)
});
