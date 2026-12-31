/**
 * @file assets plugin — shared types: the manifest contract, the I/O seam, the authoring helpers
 * and the public API. Nothing here imports `pixi.js`: the texture type comes from `renderer`.
 */
import type { Log } from "@moku-labs/common/browser";
import type { PluginCtx } from "@moku-labs/core";
import type { Events as GlobalEvents, Require } from "../../config";
import type { Descriptor, Api as FlowApi, FlowGraph, FlowState, NodeInfo } from "../flow/types";
import type { Api as ModelApi } from "../model/types";
import type {
  CompressedFile,
  PixiTexture,
  Api as RendererApi,
  CreateTextureOptions as RendererCreateTextureOptions,
  NineBorders as RendererNineBorders,
  SliceFrame
} from "../renderer/types";
import type { NamedMemo, SceneDefinition } from "../scenes/types";
import type { Api as TimeApi } from "../time/types";
import type { Api as WorldApi } from "../world/types";

/**
 * When a bundle is loaded. `boot` and `core` stay for the whole session, `scene` and `feature`
 * come and go with the graph, `lazy` is never preloaded.
 *
 * @example
 * ```ts
 * const tier: Tier = "scene";
 * ```
 */
export type Tier = "boot" | "core" | "scene" | "feature" | "lazy";

/**
 * What one file of a bundle is. A `.fnt` with its `.png` pages is one `font`, an `.mp3` or an
 * `.m4a` is `audio`, everything else is a `texture`. A file of an older manifest that names no
 * kind is a texture.
 *
 * @example
 * ```ts
 * const kind: AssetKind = "font";
 * ```
 */
export type AssetKind = "texture" | "font" | "audio";

/**
 * A GPU texture. `assets` owns its lifetime and never imports Pixi: `renderer` makes and destroys
 * it, this plugin only says when.
 */
export type Texture = PixiTexture;

/**
 * A decoded image, ready for the upload. `createImageBitmap` produces the first shape.
 */
export type DecodedImage = ImageBitmap | HTMLImageElement;

/**
 * Nine-slice borders in pixels, in the order left, top, right, bottom.
 *
 * @example
 * ```ts
 * const borders: NineBorders = [48, 48, 48, 48];
 * ```
 */
export type NineBorders = RendererNineBorders;

/**
 * Options of `io.createTexture`. Same shape as `renderer.sync.textures.create`: `nine` gives the
 * default nine-slice borders, `mips` asks for the full mip chain, `size` is the size the texture
 * answers when the packer wrote the image smaller (its source size), `drawn` is the largest
 * size the game draws it at, in units of the longer side, for the dev warning, and `pair` marks the
 * small copy of a picture with two drawn sizes (its small size and the key of its large copy).
 *
 * @example
 * ```ts
 * const options: CreateTextureOptions = { nine: [48, 48, 48, 48], mips: true };
 *
 * // A 1024×768 room the pack wrote at 384×288 (drawn 128 at density 3): it still answers 1024×768.
 * const room: CreateTextureOptions = { size: { width: 1024, height: 768 }, drawn: 128 };
 * ```
 */
export type CreateTextureOptions = RendererCreateTextureOptions;

/**
 * The part of a fetch response the plugin reads: the manifest is `json`, a texture is a `blob`,
 * a font file is `text` and an audio file stays the raw `arrayBuffer`. The global `Response`
 * fits it. `headers` gives the `content-type`: on `tauri://` a missing file comes back `200` with
 * `index.html`, so `text/html` for a path that is not `.html` counts as missing.
 */
export type FetchResponse = {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
  blob(): Promise<Blob>;
  text(): Promise<string>;
  arrayBuffer(): Promise<ArrayBuffer>;
};

/**
 * The I/O seam: everything that leaves the plugin. `undefined` in the config means the browser
 * pair plus `renderer.sync.textures`; a test passes a fake and nothing touches the network or a GPU.
 *
 * @example
 * ```ts
 * // A unit test serves two files from memory and counts the textures it handed out.
 * const io: AssetsIo = {
 *   fetch: async () => ({
 *     ok: true,
 *     status: 200,
 *     headers: { get: () => null },
 *     json: async () => ({}),
 *     blob: async () => blob,
 *     text: async () => 'info face="body"',
 *     arrayBuffer: async () => new ArrayBuffer(8)
 *   }),
 *   decode: async () => bitmap,
 *   createTexture: () => ({ id: "t1" }) as unknown as Texture,
 *   sliceTexture: (page, frame) => ({ id: "s1", page, frame }) as unknown as Texture,
 *   destroyTexture: texture => destroyed.push(texture)
 * };
 *
 * createApp({ plugins: [...screen], pluginConfigs: { assets: { io, manifest } } });
 *
 * // The same io on a device with ASTC: a packed file with `astc` loads its KTX2 through the second member.
 * const astcIo: AssetsIo = {
 *   ...io,
 *   compressed: () => true,
 *   createCompressedTexture: file => ({ id: "c1", width: file.frameWidth }) as unknown as Texture
 * };
 * ```
 */
export type AssetsIo = {
  /**
   * Fetches one URL: the manifest, or a file of a bundle.
   *
   * @param url - Absolute or root-relative URL.
   * @param init - Carries the abort signal of the running load.
   * @param init.signal - Aborts the request when the load is cancelled.
   * @returns The response.
   */
  fetch(url: string, init: { signal: AbortSignal }): Promise<FetchResponse>;

  /**
   * Decodes one image file.
   *
   * @param blob - The bytes of the file.
   * @returns The decoded image.
   */
  decode(blob: Blob): Promise<DecodedImage>;

  /**
   * Uploads one decoded image to the GPU.
   *
   * @param image - The decoded image.
   * @param options - `nine` becomes the default nine-slice borders of the texture; `mips` uploads
   *   it with its full mip chain; `size` is the size, in source px, the texture must answer when the
   *   image is smaller (the packer shrank it); `drawn` is the largest size the game draws it at, read
   *   by dev builds only for the drawn-size warning, and an implementation may ignore it. `pair` marks the small
   *   copy of a picture with two drawn sizes; set only by `assets`.
   * @returns The new texture.
   */
  createTexture(image: DecodedImage, options?: CreateTextureOptions): Texture;

  /**
   * Cuts the texture of one packed file out of its atlas page. The slice shares the page's
   * source: no pixel is copied. Same shape as `renderer.sync.textures.slice`; the manifest's
   * `atlas` frame is passed as it is.
   *
   * @param page - The page texture, made by `createTexture`.
   * @param frame - Where the file lies on the page, in page pixels. A trimmed file's frame also
   *   carries `offsetX`, `offsetY`, `origWidth` and `origHeight`: the slice then answers the size of
   *   the original and draws the cut at its offset.
   * @param options - `nine` becomes the default nine-slice borders of the slice. `drawn` is the
   *   largest size the game draws it at, read by dev builds only, and may be ignored. `size` is
   *   not needed here: a shrunk frame carries it as `sourceWidth` and `sourceHeight`. `pair` marks the small copy of
   *   a picture with two drawn sizes; set only by `assets`.
   * @returns The new texture over the page's source.
   */
  sliceTexture(page: Texture, frame: SliceFrame, options?: CreateTextureOptions): Texture;

  /**
   * Frees one texture. A page frees its source too; a slice frees only itself, so the slices of
   * a bundle go first and its pages after them.
   *
   * @param texture - The texture to free.
   */
  destroyTexture(texture: Texture): void;

  /**
   * Whether the device can draw ASTC 4×4. Absent = false.
   *
   * @returns True when the WebGPU device has `texture-compression-astc`.
   * @example
   * ```ts
   * // the loader asks once per load before it picks the KTX2 or the WebP
   * io.compressed?.(); // true under WebGPU with texture-compression-astc, false under WebGL
   * ```
   */
  compressed?(): boolean;

  /**
   * Creates a texture from ASTC 4×4 levels (largest first). Absent = the WebP is loaded instead.
   *
   * @param file - The padded size, the levels and the content frame.
   * @param options - `nine`, `size` and `drawn` as for `createTexture`; `mips` is ignored, the chain is `file.levels`.
   * @returns The texture, drawing the frame `frameWidth × frameHeight`.
   * @throws {Error} When the renderer is not ready (as `createTexture`).
   * @example
   * ```ts
   * // the loader calls it with a KTX2 it read; `levels` holds the 10 levels of a 704 × 704 picture
   * io.createCompressedTexture?.({ width: 704, height: 704, levels, frameWidth: 703, frameHeight: 701 });
   * // a 703 × 701 texture whose source holds 10 levels
   * ```
   */
  createCompressedTexture?(file: CompressedFile, options?: CreateTextureOptions): Texture;
};

/**
 * Nine-slice metadata of one file, as the scanner writes it. Always four numbers: the tags
 * `{nine=N}`, `{nine=H,V}` and `{nine=L,T,R,B}` all land here.
 *
 * @example
 * ```ts
 * const nine: NineSlice = { left: 48, top: 48, right: 48, bottom: 48 };
 * ```
 */
export type NineSlice = { left: number; top: number; right: number; bottom: number };

/**
 * Where a packed file lies: `page` is the id of a page of the same bundle, never a file name, and
 * the frame is in page pixels. Without the trim fields `width` and `height` equal the file's own,
 * so its `nine` stays valid as it is. With them the file was trimmed to its visible pixels: the
 * frame is the cut, `offsetX` and `offsetY` say where the cut's first column and row lay in the
 * original image, and `origWidth` and `origHeight` are the size of that original (the file's own
 * `width` and `height`). All four are there together or none is; a texture with `nine` is never
 * trimmed. `sourceWidth` and `sourceHeight`, both or none, are written when the packer shrank the
 * picture to the size it is drawn at: the frame (atlas px) is then smaller than what it holds,
 * which is `sourceWidth × sourceHeight` source px (the trimmed cut, or the whole image). Offsets
 * and the original stay in source px. The packer writes it; the loader cuts the file out of the
 * page.
 *
 * @example
 * ```ts
 * const frame: AtlasFrame = { page: "ui/main-0", x: 583, y: 595, width: 256, height: 128 };
 *
 * // A 300×200 icon trimmed to its visible 256×128, which started at (20, 36) of the original.
 * const trimmed: AtlasFrame = {
 *   page: "ui/main-0",
 *   x: 583,
 *   y: 595,
 *   width: 256,
 *   height: 128,
 *   offsetX: 20,
 *   offsetY: 36,
 *   origWidth: 300,
 *   origHeight: 200
 * };
 *
 * // A 1600×1200 background with `drawn: 200` at density 3, shrunk to 600×450 on the page.
 * const shrunk: AtlasFrame = {
 *   page: "ui/main-0",
 *   x: 2,
 *   y: 2,
 *   width: 600,
 *   height: 450,
 *   sourceWidth: 1600,
 *   sourceHeight: 1200
 * };
 * ```
 */
export type AtlasFrame = SliceFrame & {
  /** The id of the page of the same bundle the frame lies on. */
  page: string;
};

/**
 * One atlas page of a packed bundle. `id` is `<bundle>/<group>-<index>`, the name an `atlas`
 * frame uses; `path` is the hashed WebP file, read like the `path` of a file. `mb` is
 * `width × height × 4 / 1 048 576`: the page carries the cost of every file packed on it.
 *
 * @example
 * ```ts
 * const page: AtlasPage = {
 *   id: "ui/main-0",
 *   path: "ui/main-0-3b1d55a0c9.webp",
 *   width: 966,
 *   height: 1365,
 *   mb: 5.03
 * };
 * ```
 */
export type AtlasPage = {
  id: string;
  path: string;
  width: number;
  height: number;
  mb: number;
  /**
   * The KTX2 of the page, beside its WebP (`astcAtlas` of its bundle, or `--astc-try`, F275): a device with ASTC loads it and cuts the
   * frames from it, any other loads `path`. `mb` is its block MB, `width` × `height` the page's own size.
   */
  astc?: { path: string; mb: number; width: number; height: number };
};

/**
 * One page image of a font. A page has no key of its own: it belongs to the `.fnt` file that
 * names it, and is loaded and freed with it.
 *
 * @example
 * ```ts
 * const page: FontPage = {
 *   path: "features/ui/assets/body_0.png",
 *   width: 256,
 *   height: 128,
 *   mb: 0.125
 * };
 * ```
 */
export type FontPage = { path: string; width: number; height: number; mb: number };

/**
 * One file of a bundle. `mb` is what it costs: `width × height × 4` bytes for a texture (every
 * level of the chain for one with `mips`), the sum of the pages for a font, the size of the file
 * for audio, and `0` for a texture packed in an atlas, whose page carries the cost. `kind` is
 * absent for a texture, which is what every manifest written before fonts and audio carries. A
 * loose file has `path`; a packed texture has `atlas` and no `path`.
 *
 * @example
 * ```ts
 * // The dev manifest of the scanner: a loose file.
 * const loose: ManifestFile = {
 *   key: "ui.panel",
 *   path: "features/ui/assets/panel{nine=48}.png",
 *   width: 256,
 *   height: 128,
 *   mb: 0.125,
 *   nine: { left: 48, top: 48, right: 48, bottom: 48 }
 * };
 *
 * // The packed manifest: the same key, cut out of the page "ui/main-0".
 * const packed: ManifestFile = {
 *   key: "ui.panel",
 *   width: 256,
 *   height: 128,
 *   mb: 0,
 *   nine: { left: 48, top: 48, right: 48, bottom: 48 },
 *   atlas: { page: "ui/main-0", x: 583, y: 595, width: 256, height: 128 }
 * };
 *
 * // A texture of features/episodes/ep01 with `mipmaps: ["items/**"]`: 336×288 and its chain.
 * const cup: ManifestFile = {
 *   key: "ep01.items.cup",
 *   path: "features/episodes/ep01/assets/items/cup.png",
 *   width: 336,
 *   height: 288,
 *   mb: 0.492,
 *   mips: true
 * };
 *
 * // features/ui/assets/items/bow{max=56}.png: drawn at most 56 units on its longer side.
 * const bow: ManifestFile = {
 *   key: "ui.items.bow",
 *   path: "features/ui/assets/items/bow{max=56}.png",
 *   width: 256,
 *   height: 256,
 *   mb: 0.25,
 *   drawn: 56
 * };
 * ```
 */
export type ManifestFile = {
  key: string;
  path?: string;
  kind?: AssetKind;
  width: number;
  height: number;
  mb: number;
  /** A texture uploaded with its full mip chain; `mb` counts every level. Never on an atlas page. */
  mips?: true;
  pages?: readonly FontPage[];
  nine?: NineSlice;
  /**
   * The largest size the texture is drawn at, in units of its longer side: from a `drawn` glob of
   * its bundle (`{ perUnit: p }` written as the longer side over `p`) or a `{max=N}` tag of its
   * name. The pack shrinks the texture to it at `assets.density`. For a picture with two sizes it is the small one.
   */
  drawn?: number;
  /**
   * The large size of a picture with two drawn sizes (`drawn: { "items/*.png": [42, 128] }` or `{max=42,128}`), in
   * units of its longer side, above `drawn`: the pack writes a copy at it under the key `<key>#large` into the bundle
   * `<bundle>@large`. A packed entry keeps it only when that copy was written. Example: `drawnLarge: 128`.
   */
  drawnLarge?: number;
  atlas?: AtlasFrame;
  /**
   * `true` in a scanned manifest: the picture is marked for ASTC 4×4 (`BundleSpec.astc`). In a packed one: its KTX2
   * path, the real GPU MB of all its levels (block bytes / 2^20, 3 decimals like every manifest `mb`), and the content
   * size of the encoded pixels (`width × height`, smaller than the file's own when drawn-size shrank it). `mb` of the
   * file stays its RGBA size. Example:
   * `{ path: "album.art.romance-01/album.art.romance-01.card-01-3b1d55a0c9.ktx2", mb: 0.473, width: 704, height: 704 }`.
   */
  astc?: true | { path: string; mb: number; width: number; height: number };
  /**
   * In a packed manifest only (F302): the id of the texture a loose picture shares with at least one other loose picture
   * of the pack, in any bundle, whose written WebP and KTX2 and load options (`width`, `height`, `drawn`, `mips`,
   * `nine`) are the same. 32 lower-case hex chars. While a texture of that id is loaded, the picture takes it and
   * fetches nothing. Never on an atlas frame, a font, a sound, a picture with `drawnLarge` or in a `<bundle>@large`.
   * Example: the ward room of two episodes, `ep01.ward-room` and `ep02.ward-room`, both written with
   * `twin: "4e1c09b7a24e1c09b7a24e1c09b7a24e"`.
   */
  twin?: string;
  /** Set by the scan only: the picture is excepted from its bundle's `astcAtlas`. Never written to a manifest file. */
  astcPlain?: true;
};

/**
 * One bundle of the manifest: which feature owns it, when it loads, when it leaves and what it
 * costs. `pages` is written by the packer only, sorted by id; `mb` is then its pages, its loose
 * textures, its font pages and its audio bytes together. Only the bundle of a sub-feature carries
 * `parent` and `dir`.
 *
 * @example
 * ```ts
 * const bundle: ManifestBundle = { feature: "ui", tier: "core", mb: 0.125, files: [] };
 *
 * // The bundle of the sub-feature features/episodes/ep01: it leaves with the episode.
 * const episode: ManifestBundle = {
 *   feature: "ep01",
 *   parent: "episodes",
 *   dir: "features/episodes/ep01",
 *   tier: "lazy",
 *   release: "leave",
 *   mb: 0.492,
 *   files: []
 * };
 * ```
 */
export type ManifestBundle = {
  feature: string;
  /** The parent feature of a sub-feature's bundle. */
  parent?: string;
  /**
   * The owner folder of a sub-feature's bundle, POSIX, relative to the scan root. Absent for a
   * top-level feature's and a layer's bundle (the hot swap derives their folder) and in an older
   * manifest.
   */
  dir?: string;
  tier: Tier;
  /**
   * `"leave"`: unloaded at the next rest once its feature left, or once the exit of a scene that named it is over.
   * Absent: `"budget"`.
   */
  release?: "leave";
  mb: number;
  /** Set by the scan only: the bundle's main pages are compressed (`astcAtlas`). Never written to a manifest file. */
  astcAtlas?: true;
  pages?: readonly AtlasPage[];
  files: readonly ManifestFile[];
};

/**
 * The manifest: the contract between the scanner, the packer, this plugin and the editor. Version
 * `1` is the dev manifest of `bun run assets:keys`, version `2` the packed one of
 * `bun run assets:pack`; the plugin reads both. Bundles are sorted by name, pages by id and files
 * by key, so two runs on the same tree give the same bytes.
 *
 * @example
 * ```ts
 * // A dev build: loose files, straight from the features.
 * const manifest: Manifest = {
 *   version: 1,
 *   bundles: { ui: { feature: "ui", tier: "core", mb: 0, files: [] } }
 * };
 *
 * createApp({ plugins: [...screen], pluginConfigs: { assets: { manifest } } });
 *
 * // The packed manifest of the same game: the panel is cut out of the page "ui/main-0".
 * const page = { id: "ui/main-0", path: "ui/main-0-3b1d55a0c9.webp", width: 966, height: 1365, mb: 5.03 };
 * const atlas = { page: "ui/main-0", x: 583, y: 595, width: 256, height: 128 };
 * const panel = { key: "ui.panel", width: 256, height: 128, mb: 0, atlas };
 * const packed: Manifest = {
 *   version: 2,
 *   bundles: { ui: { feature: "ui", tier: "core", mb: 5.03, pages: [page], files: [panel] } }
 * };
 * ```
 */
export type Manifest = { version: 1 | 2; bundles: Readonly<Record<string, ManifestBundle>> };

/**
 * What a feature declares about one of its bundles. `files` are globs relative to the feature's
 * `assets/`; a bundle with `files` takes those files out of the feature's default bundle.
 * `mipmaps` is `true` (every texture of the bundle) or globs relative to `assets/`; a mipmapped
 * texture is uploaded with its full mip chain, stays loose in a pack and costs about a third more.
 * `drawn` maps globs relative to `assets/` to the largest size a texture is drawn at: a number of
 * units of its longer side, `{ perUnit: p }` for one drawn at its own size, `p` source px a
 * unit, or a pair `[small, large]` (`0 < small < large`) for a picture drawn small in one place and large in
 * another. The first glob that matches wins, in written order; a `{max=N}` or `{max=N,M}` tag of the file name wins
 * over every glob. A pack with `assets.density` shrinks the texture to that size; a pair packs the small copy where
 * the picture lives and a large copy into the generated bundle `<bundle>@large`, which a window names to sharpen.
 *
 * @example
 * ```ts
 * // features/episodes/ep01/assets.ts: the episode's art leaves with the episode; the items shrink smoothly.
 * const spec: BundleSpec = { tier: "lazy", release: "leave", mipmaps: ["items/**"] };
 *
 * // The dull items are drawn at most 42 units, the other items 128, the frames at their own size.
 * const sized: BundleSpec = {
 *   tier: "lazy",
 *   drawn: { "items/*-dull.png": 42, "items/*.png": 128, "panels/frame.png": { perUnit: 4 } }
 * };
 *
 * // features/board/assets.ts: the items are 42 units on the board and 128 in the item window. At density 3 the pack
 * // writes them at 126 px into "board" and at 384 px (or the source, when smaller) into "board@large".
 * const paired: BundleSpec = { tier: "scene", drawn: { "items/*.png": [42, 128] } };
 * ```
 */
export type BundleSpec = {
  tier: Tier;
  files?: readonly string[];
  release?: BundleRelease;
  mipmaps?: true | readonly string[];
  drawn?: Readonly<Record<string, number | { perUnit: number } | readonly [number, number]>>;
  /**
   * Pictures of this bundle that also ship as ASTC 4×4 (a quarter of the memory on a phone). `true` marks every
   * picture of the bundle, a list marks those matching a glob relative to `assets/`. fx textures stay WebP. A marked
   * picture is packed on its own (never on an atlas page); devices without ASTC load its WebP. Packing needs ARM
   * astcenc (or `--no-astc`).
   *
   * @example
   * ```ts
   * // features/album/assets.ts
   * export const bundles = defineBundles({
   *   "album.art.romance-01": { tier: "scene", release: "leave", files: ["art/romance-01/**"], astc: true }
   * });
   * // `moku-game build` writes dist/assets/album.art.romance-01/album.art.romance-01.card-01-<hash>.webp
   * // and album.art.romance-01.card-01-<hash>.ktx2; an A26 loads the .ktx2.
   * ```
   */
  astc?: true | readonly string[];
  /**
   * Compresses the bundle's main atlas pages: each also ships as ASTC 4×4 (a quarter of the memory on a phone), cut
   * into the same frames; a device without ASTC loads its WebP. `except` lists globs relative to `assets/` whose
   * pictures stay on a plain page. fx pages, fonts and loose pictures are never compressed. The bundle's `@large`
   * follows it. Packing needs ARM astcenc (with `--no-astc` the bundle packs
   * as if the option were absent); `moku-game astc` shows which pages are worth it.
   *
   * @example
   * ```ts
   * // features/visitors/assets.ts and features/album/assets.ts; the stars looked bad on the phone.
   * export const bundles = defineBundles({
   *   visitors: { tier: "lazy", astcAtlas: true },
   *   album: { tier: "scene", astcAtlas: { except: ["kit/star-*.png"] } }
   * });
   * ```
   */
  astcAtlas?: true | { except: readonly string[] };
};

/**
 * What `defineBundles` returns: plain data the scanner and the plugin both read.
 *
 * @example
 * ```ts
 * const bundles: BundleMap = {
 *   kind: "bundles",
 *   map: {
 *     board: { tier: "scene" },
 *     "board.chains": { tier: "lazy", files: ["chains/*.png"], release: "leave" }
 *   }
 * };
 * ```
 */
export type BundleMap<Key extends string = string> = {
  kind: "bundles";
  map: Partial<Record<Key, BundleSpec>>;
};

/**
 * `defineBundles` bound to the bundle keys of one game. `defineGame` returns it, so a key that is
 * not in `BundleKey` does not compile.
 *
 * @example
 * ```ts
 * const defineGameBundles: DefineBundles<"board" | "board.chains"> = defineBundles;
 * ```
 */
export type DefineBundles<Key extends string> = (
  map: Partial<Record<Key, BundleSpec>>
) => BundleMap<Key>;

/**
 * The `load` descriptor helper bound to the bundle keys of one game. The descriptor resolves
 * `LoadResult`, or `undefined` in an app without `assets`.
 *
 * @example
 * ```ts
 * const loadGameBundle: LoadBundles<"board" | "board.chains"> = load;
 * ```
 */
export type LoadBundles<Key extends string> = (
  bundle: Key | readonly Key[]
) => Descriptor<LoadResult | undefined>;

/**
 * The `ready` descriptor helper bound to the bundle keys of one game (F52). The descriptor resolves
 * `true` when every bundle is loaded and on the GPU, `false` while the node should rest until the
 * inbox event `ready`, or `undefined` in an app without `assets`.
 *
 * @example
 * ```ts
 * const readyGameBundle: ReadyBundles<"board" | "board.chains"> = ready;
 * readyGameBundle("board"); // { kind: "ready", payload: { bundles: ["board"] } }
 * ```
 */
export type ReadyBundles<Key extends string> = (
  bundle: Key | readonly Key[]
) => Descriptor<boolean | undefined>;

/**
 * What the `load` effect resolves with, so a loading node can write its own progress. `mb` is the manifest's RGBA size;
 * `usage()` gives what was uploaded.
 *
 * @example
 * ```ts
 * const result: LoadResult = { loaded: ["board.chains"], mb: 1.25 };
 * ```
 */
export type LoadResult = { loaded: string[]; mb: number };

/**
 * Why a bundle was loaded. It is the reason of the caller that started the load; a later waiter
 * changes nothing.
 *
 * @example
 * ```ts
 * const reason: LoadReason = "enter";
 * ```
 */
export type LoadReason = "boot" | "enter" | "request" | "preload";

/**
 * The running load of one bundle. Every caller that joins it is a waiter; the last one to leave aborts it. One that
 * comes after the abort is no waiter: it lets the load roll back and looks again. `missed` is true once a texture of
 * the bundle was asked for while it loads: an aborted load then tells `renderer`, so the sprite asks again. `promise`
 * never rejects: what broke waits in `error`, so a load nobody joined any more cannot become an unhandled rejection.
 */
export type Inflight = {
  promise: Promise<void>;
  controller: AbortController;
  waiters: number;
  missed: boolean;
  error: unknown;
};

/**
 * A loaded font: the `.fnt` file as text and the page textures it names. `text` installs the
 * first page in the renderer; every page is destroyed with the bundle.
 *
 * @example
 * ```ts
 * const font: FontAsset = { fnt: 'info face="body" size=32', texture };
 * ```
 */
export type FontAsset = { fnt: string; texture: Texture };

/**
 * What the plugin keeps for a loaded font: the public pair plus every page, because a font of
 * two pages owns two textures.
 */
export type LoadedFont = FontAsset & { pages: readonly Texture[] };

/**
 * The container type of a sound, read from the extension of its file: `.mp3` is `"audio/mpeg"`,
 * `.m4a` (AAC in an MP4 container) is `"audio/mp4"`. These are the two formats the scanner takes,
 * and the two every browser and WebView decodes.
 *
 * @example
 * ```ts
 * const mime: AudioMime = "audio/mp4"; // the type of theme.m4a
 * ```
 */
export type AudioMime = "audio/mpeg" | "audio/mp4";

/**
 * A loaded sound: the bytes exactly as they were fetched, never decoded here, and the MIME type
 * of their container. A `Blob` of the bytes needs the type: Safari does not sniff a typeless one.
 *
 * @example
 * ```ts
 * const asset: AudioAsset = { bytes: new ArrayBuffer(12_288), mime: "audio/mpeg" }; // click.mp3
 * ```
 */
export type AudioAsset = { bytes: ArrayBuffer; mime: AudioMime };

/**
 * What one bundle brought: textures by asset key (a packed file's is a slice of its page), fonts
 * with their pages, the undecoded sounds with their MIME types, and the atlas pages by page id. A
 * running load fills the same maps before they are published.
 */
export type LoadedAssets = {
  textures: Map<string, Texture>;
  fonts: Map<string, LoadedFont>;
  audio: Map<string, AudioAsset>;
  pages: Map<string, Texture>;
  /**
   * The keys whose texture is held through `State.shared`, to their twin id (F302): a release gives an owner back
   * instead of destroying the texture.
   */
  sharedKeys: Map<string, string>;
  /**
   * Every loose picture with `twin` that has a texture, to the MB counted for it: what its own copy went up at (the
   * KTX2's `astc.mb`, else its `mb`), or the shared texture's `mb` once it holds that (F302).
   */
  twinMb: Map<string, number>;
};

/** One texture several loose pictures with the same `twin` hold (F302): the texture, its holders and its MB. */
export type SharedTexture = {
  texture: Texture;
  /** How many keys, of loaded bundles and of running loads, hold it. At 0 it is destroyed. */
  owners: number;
  /** What it cost when it went up: the KTX2's `astc.mb` when it was loaded as one, else the file's `mb`. */
  mb: number;
};

/**
 * What the plugin knows about one bundle. `lastUsed` is the value of `useCounter` at the last
 * touch: a counter, never a clock.
 */
export type BundleRecord = LoadedAssets & {
  status: "idle" | "loading" | "loaded";
  inflight: Inflight | undefined;
  /** How many times `unload` was called: a load, or a caller that waits for an aborted one, ends when it grew (F287). */
  unloads: number;
  lastUsed: number;
  /**
   * What the last load uploaded, in MB: the manifest's `mb`, less each picture that went up as its KTX2, which counts
   * its `astc.mb` instead (F273), and each shared picture at the MB its texture went up at (F302). `usage()` shows it.
   */
  mb: number;
  /** The part of `mb` held through `State.shared`: the budget counts each shared texture once, by its entry (F302). */
  sharedMb: number;
};

/**
 * The background preload. A new rest node replaces it and aborts the old controller.
 */
export type PreloadQueue = { bundles: string[]; controller: AbortController };

/**
 * One warm of a bundle (F60): the promise every caller of `warm` joins, and `done` once it
 * resolved, so the `ready` effect answers without waiting. Dropped when the bundle unloads, and
 * when the warm fails, so the next call tries again.
 */
export type WarmEntry = { promise: Promise<void>; done: boolean };

/**
 * What the keys watch of `moku-game dev` knows about the asset files of a game: the default export
 * of the generated `.moku/assets-stamp.ts`. The dev hot swap compares it with the map it applied
 * last and replaces the files whose stamp differs.
 *
 * @example
 * ```ts
 * // The stamp after a save of fx-spark.webp: every watched file, and the one that changed.
 * const stamps: AssetStamps = {
 *   files: {
 *     "features/ui/assets/font-body.fnt": "1810:1791536000000",
 *     "features/ui/assets/fx-spark.webp": "2554:1791536552578"
 *   },
 *   changed: ["features/ui/assets/fx-spark.webp"]
 * };
 * ```
 */
export type AssetStamps = {
  /** Every watched asset file, root-relative with `/`, and its `size:mtimeMs`. Sorted by path. */
  files: Readonly<Record<string, string>>;
  /** The files whose stamp differs from the batch before. Empty in the first stamp of a run. */
  changed: readonly string[];
};

/**
 * assets plugin config.
 *
 * @example
 * ```ts
 * createApp({
 *   plugins: [...screen, boardFeature],
 *   pluginConfigs: { assets: { manifest: "/assets/manifest.json", textureBudgetMb: 192 } }
 * });
 * ```
 */
export type Config = {
  /** URL of `manifest.json`, or the parsed manifest itself (tests, headless). `undefined`: an empty manifest. */
  manifest: string | Manifest | undefined;
  /** Texture memory budget in MB. */
  textureBudgetMb: number;
  /** How many edges from a rest node the background preload looks ahead. `0` turns preload off. */
  preloadDepth: number;
  /** Prefix of every file URL. The CDN seam. `undefined`: the folder of the manifest URL, or `"/"`. */
  baseUrl: string | undefined;
  /** I/O seam. `undefined`: the browser pair plus `renderer.sync.textures`, or headless. */
  io: AssetsIo | undefined;
};

/**
 * One walk of the look-ahead, kept with what it read: the place (the node and the frames below it, flattened to
 * flow and node pairs), the committed trees, the graph, the manifest, the scenes and the depth.
 */
export type LookAhead = {
  flow: string;
  node: string;
  frames: string[];
  player: unknown;
  session: unknown;
  graph: unknown;
  manifest: Manifest;
  scenes: Map<string, SceneDefinition>;
  depth: number;
  /** The bundle names the walk reached, by distance and then by name, before the budget filter. */
  ordered: readonly string[];
};

/**
 * assets plugin state.
 */
export type State = {
  /** `undefined` means headless: manifest only, no fetches, no textures. */
  io: AssetsIo | undefined;
  /** Empty until `onStart` read it. */
  manifest: Manifest;
  /** Asset key to the bundle that carries it. */
  bundleOfKey: Map<string, string>;
  /** Bundle name to its asset keys, frozen, built with `bundleOfKey`: the budget and an unload read it, never `files.map`. */
  keysOf: Map<string, readonly string[]>;
  /** Asset key of a picture with two drawn sizes to the key of its large copy, `<key>#large`, built with `bundleOfKey` (F262). */
  largeOf: Map<string, string>;
  /**
   * `<bundle>@large` to its base bundle and the keys its copies stand in for: while the base bundle is not loaded, a view
   * of such a key draws the large copy under its own key (F262), so a load or an unload of the `@large` bundle tells
   * `renderer` about those keys too, and a view of one holds the bundle.
   */
  standIns: Map<string, { base: string; keys: readonly string[] }>;
  /** Bundles the budget unloaded since the last rest: a view that asks again for one of them starts the hold (F184). */
  budgetUnloaded: Set<string>;
  /**
   * Bundles a view asked again for right after the budget unloaded them: never a budget victim again, until they leave
   * another way (`"request"`, `"leave"`), so an untracked consumer costs one evict/reload at most (F184).
   */
  reloadHeld: Set<string>;
  /**
   * Bundles a leaving scene dropped whose release found them drawn by a view (a reward picture still in flight): the
   * system `assets.leave` asks again in every `sync` and lets each go once nothing draws it, or forgets it once
   * something holds it again. Empty, it costs one length read; removed by a swap with the last, nothing is built (F246).
   */
  leftDrawn: string[];
  /**
   * Bundles the release of a rest found drawn by a view (a closed sheet's pictures still playing its close): asked
   * again in every `sync` as `leftDrawn` is, but held as at a rest, by any feature on the stack whatever its tier.
   * Without it the next rest, the player's next tap, was the first to ask again (F295).
   */
  restDrawn: string[];
  /**
   * Bundles a node rests on through the `ready` effect, to the live rests seen since: a `ready` answered `false` for a
   * list that names them (there already or not, F282), and none answered `true` since. Held from the budget and from the `"leave"` release, so the rest the node
   * waits on cannot take them before the node asks again (F190). A bundle no `ready` asked for again by its second
   * rest is let go: the node it was asked for was left another way (Back).
   */
  readyWaiting: Map<string, number>;
  /** How many `ready` asks answered `false` so far: only the latest one posts its inbox event (F204). */
  readyAsk: number;
  /**
   * Where the rest of the latest `false` ask stands: `"before"` it is entered (a transit node asked), `"at"` it (it is
   * the active node and lists `ready`), or `"gone"` (posted, left, or a rest that does not list `ready`) (F204).
   */
  readyPlace: "before" | "at" | "gone";
  /** The bundles of that ask settled before its rest was entered: the rest gets the event on entry (F204). */
  readyHeld: boolean;
  /** Bundles the "asked again" warning named already: one line per bundle per session (F184). */
  thrashWarned: Set<string>;
  /** Scene id to its declaration, read from the `scenes` key of `flow.features`. */
  scenes: Map<string, SceneDefinition>;
  /** Flow id to the feature that owns it, read from the `flows` key of `flow.features`. */
  featureOfFlow: Map<string, string>;
  /**
   * The `feature`-tier bundles of each feature, indexed from the manifest it was built from: built again only when a
   * new manifest replaced it (a dev hot swap). The look-ahead reads it for every node it visits (F194).
   */
  featureIndex:
    | { readonly manifest: Manifest; readonly byFeature: ReadonlyMap<string, readonly string[]> }
    | undefined;
  /** The last answer of each scene to `bundles`, by declaration: the look-ahead asks a scene once per committed state. */
  namedMemo: WeakMap<SceneDefinition, NamedMemo>;
  /**
   * The last walk of the look-ahead and what it was walked for: the next rest at the same place, with the same
   * committed state, graph, manifest, scenes and depth, takes its order and walks nothing (F196).
   */
  lookAhead: LookAhead | undefined;
  /** The list the budget filter of the look-ahead writes into, reused by every rest: a new queue copies it (F196). */
  wantedScratch: string[];
  /** The features on the flow stack, as `featuresOnStack` answers them (F196). */
  stackFeatures: Set<string>;
  /** One cell for the megabytes the budget filter of the look-ahead adds up: a typed cell boxes no number (F196). */
  runningMb: Float64Array;
  /** The flow stack and the graph `stackFeatures` was filled for. */
  stackFeaturesOf: { readonly stack: FlowState["stack"]; readonly graph: FlowGraph } | undefined;
  records: Map<string, BundleRecord>;
  /**
   * One entry per live shared texture, by twin id (F302): the loose pictures with that `twin` take it instead of
   * loading their own. Destroyed when its last owner lets it go, by a stop, never by a device loss, which forgets it.
   */
  shared: Map<string, SharedTexture>;
  /** Bundles of the node entered last. They are never unloaded. */
  pinned: Set<string>;
  /** The scene of the node entered last. A node without `scene` keeps it. */
  sceneId: string | undefined;
  queue: PreloadQueue | undefined;
  current: NodeInfo | undefined;
  useCounter: number;
  /** Keys reported missing since their bundle last loaded, so one key warns once per miss before a load. */
  warned: Set<string>;
  /**
   * `<bundle>@large` bundles a dev build named in the `assets:large-not-loaded` warning: one line per
   * bundle per session, whatever number of `<key>#large` asks miss.
   */
  largeWarned: Set<string>;
  /** Keys whose ASTC file did not load and fell back to the WebP, so a dev build warns once per key. */
  astcWarned: Set<string>;
  /**
   * `onEnter`, the `load` and `ready` handlers, the texture provider, the start and the end of an exit in `world`,
   * and the systems `assets.leave` and `assets.ready` of phase `sync`.
   */
  removers: Array<() => void>;
  /** The `files` map of the stamp the dev hot swap applied last. `undefined` until the first swap. */
  stamps: Readonly<Record<string, string>> | undefined;
  /** The running dev hot swap. The next one waits for it, so two swaps never overlap. */
  swapping: Promise<void> | undefined;
  /** The list the mounted scene names, from the last `sceneBundles` call. */
  sceneNamed: readonly string[];
  /**
   * The bundles a scene named before and the list names no more: held until a phase `sync` finds nothing carrying
   * `Exiting`, so a leaving scene's pictures stay until its elements played their exit (F51, F51b).
   */
  sceneLeaving: string[];
  /**
   * The bundles of the scene being built aside, from the last `sceneComing` call: held like `sceneNamed` from the
   * build start until `sceneBundles` names them at the swap, or until a discarded build empties the list (F61 S2).
   */
  sceneComing: string[];
  /** How many entities carry `Exiting` now, counted from the world's `onAdded` and `onRemoved` of the tag. */
  exiting: number;
  /** Registered companions, in registration order. */
  companions: BundleCompanion[];
  /** A live rest was announced; the arriving node's `load` stage runs the release. */
  restPending: boolean;
  /**
   * A live rest was announced on this page, so the background preload had its chance: until then a node entered live
   * (the first scene of a cold boot or a restore) waits for its bundles without a warning (F117).
   */
  restedLive: boolean;
  /**
   * Bundles whose warm for a `ready` effect failed (not an abort): `ready` counts them as there, so a node never
   * hangs on them, until a later load of the bundle succeeds (F52).
   */
  readyFailed: Set<string>;
  /**
   * A GPU device was lost (F293): once the renderer draws again, every bundle loaded then is loaded again, since its
   * textures may hold freed images the new device cannot take (F189). One field read a frame while false.
   */
  reloadAfterLoss: boolean;
  /** One running or finished warm per bundle, joined by a second `warm`; dropped when the bundle unloads (F60). */
  warmed: Map<string, WarmEntry>;
  /**
   * Where a `ready` stands on a warm view in work (F202, the open view of a gated window built under its dim):
   * `"none"`, `"warm"` while a `ready` answered `false` waits for the build to post, or `"waived"` after the cap
   * posted with the build still in work, so a re-ask goes on, until the build ends. The system `assets.ready` reads it
   * each frame.
   */
  readyWait: "none" | "warm" | "waived";
  /** The game clock (`Time.elapsed`) of the first frame the `"warm"` wait was seen, the start of its cap; -1 before. */
  readySince: number;
  /**
   * The game clock of the first frame a `"warm"` wait saw the view at rest with the renderer's warm-up still running,
   * the start of `READY_WARMING_CAP_MS` (F-READY-CAP); -1 while it does not.
   */
  readyWarmingSince: number;
  /**
   * True once the warm-up cap posted with `renderer.sync.warming()` still true (a hand-over token never closed): a
   * `ready` waits for the warm-up no more until `warming()` answers false again (F-READY-CAP).
   */
  readyWarmingStuck: boolean;
  /** The number of the ask (`readyAsk`) whose post the `"warm"` wait holds; its post goes through `settleAsk` (F204). */
  readyWarmAsk: number;
};

/**
 * What `usage()` reports about one loaded bundle.
 *
 * @example
 * ```ts
 * const entry: BundleUsage = { name: "board", tier: "scene", mb: 3.5, lastUsed: 12 };
 * ```
 */
export type BundleUsage = { name: string; tier: Tier; mb: number; lastUsed: number };

/**
 * What `usage()` reports: the numbers a dev overlay and the tests read. `textureMb` is the cost of the loaded bundles
 * by the manifest (each bundle's `mb`), counted from the load on, drawn or not, with a texture loose pictures of two
 * bundles share (`twin`, F302) counted once; the budget evicts by it. Each row's `mb` still counts that texture for its
 * bundle. It is not GPU memory: `renderer.stats().textureMb` is.
 *
 * @example
 * ```ts
 * const report: Usage = {
 *   textureMb: 3.5,
 *   budgetMb: 192,
 *   bundles: [{ name: "board", tier: "scene", mb: 3.5, lastUsed: 12 }]
 * };
 * ```
 */
export type Usage = {
  /**
   * The manifest megabytes of the loaded bundles, from load on, drawn or not, a shared texture once: what the budget
   * evicts by.
   */
  textureMb: number;
  /** `textureBudgetMb` of the config. */
  budgetMb: number;
  /** One entry per loaded bundle, sorted by name. */
  bundles: readonly BundleUsage[];
};

/**
 * What the warms in flight still wait for, read through the dev source `game.warming` (F248). `loading`: the
 * bundles whose warm still loads (fetch, decode, companions), which takes real time and no frame. `uploading`: the
 * bundles whose warm loaded and waits for its textures to go to the GPU, one `renderer.uploads` batch per drawn frame.
 * `posting`: a `ready` answered `false` and waits for the warm view in work before its post (F202), in later frames.
 * Bundles are sorted by name.
 *
 * @example
 * ```ts
 * // A tap opened the shop window: its bundle is fetched, the board's textures wait for the next drawn frame.
 * const warming: Warming = { loading: ["shop"], uploading: ["board"], posting: false };
 * ```
 */
export type Warming = {
  /** Bundles whose warm still loads: real time, no frame needed. */
  loading: readonly string[];
  /** Bundles whose warm loaded and waits for the upload of drawn frames. */
  uploading: readonly string[];
  /** A `ready` waits for the warm view in work before it posts (F202). */
  posting: boolean;
};

/**
 * assets plugin events.
 *
 * @example
 * ```ts
 * // A game reports every loaded bundle to its analytics.
 * createPlugin("loadReport", {
 *   depends: [assetsPlugin],
 *   hooks: ctx => ({ "assets:bundle-loaded": ({ bundle, mb }) => ctx.log.info("loaded", { bundle, mb }) })
 * }); // the board bundle logs { bundle: "board", mb: 3.5 }
 *
 * // A splash screen fills its loading bar file by file.
 * createPlugin("loadingBar", {
 *   depends: [assetsPlugin],
 *   createState: () => ({ share: 0 }),
 *   hooks: ctx => ({
 *     "assets:bundle-progress": ({ loaded, total }) => {
 *       ctx.state.share = loaded / total;
 *     }
 *   })
 * }); // a board bundle of four files sets share to 0.25, 0.5, 0.75 and 1; bundle-loaded follows
 *
 * // The audio plugin drops the buffer it decoded from a sound a dev save replaced.
 * hooks: ctx => ({
 *   "assets:replaced": ({ keys }) => {
 *     for (const key of keys) ctx.state.decoded.delete(key); // the next play decodes the new bytes
 *   }
 * }); // a save of features/ui/assets/click.mp3 sends { bundle: "ui", keys: ["ui.click"] }
 *
 * // The episode was left: { bundle: "ep01", tier: "lazy", mb: 0.492, reason: "leave", keys: ["ep01.items.cup"] }
 * ```
 */
export type Events = {
  /** Every file of a bundle is a texture now. `mb` is the manifest's RGBA size; `usage()` gives what was uploaded. */
  "assets:bundle-loaded": { bundle: string; tier: Tier; mb: number; reason: LoadReason };
  /**
   * One more file of a running load settled. `loaded` counts the settled files (a font once, with
   * its pages), `total` is the file count of the bundle; the last one of a load has
   * `loaded === total` and comes before `assets:bundle-loaded`. An aborted load sends none.
   * `scenes` listens during a live switch: the share of the switch's bundles loaded is what its
   * leave loader projection reads as `progress`.
   */
  "assets:bundle-progress": { bundle: string; loaded: number; total: number };
  /**
   * The textures of a bundle were destroyed; one on the screen is freed when it leaves the screen.
   * `keys` names every asset that went with it. `reason`
   * "leave": its feature left, or a scene that named it finished its exit (release "leave"). For a `<bundle>@large`,
   * `keys` are the internal `<key>#large` of its large copies; a listener that keeps something per key ignores keys it
   * does not know. `mb` is the manifest's RGBA size; `usage()` gives what was uploaded. After a lost GPU device every
   * loaded bundle with pictures, of any tier, is unloaded with reason "request" and loaded again at once (F293).
   */
  "assets:bundle-unloaded": {
    bundle: string;
    tier: Tier;
    mb: number;
    reason: "budget" | "request" | "leave";
    keys: readonly string[];
  };
  /**
   * Files of a loaded bundle were replaced by a dev hot swap: one event per bundle per swap. `keys`
   * names every asset that has new bytes; each of them answers a new texture, font or sound, and
   * the old textures are destroyed. Dev builds only.
   */
  "assets:replaced": { bundle: string; keys: readonly string[] };
};

/**
 * assets plugin API, `app.assets`. Bundles of textures by key: the graph decides when they arrive,
 * the budget decides when they leave.
 *
 * @example
 * ```ts
 * // A loading node asks for a bundle and a game system asks for one texture of it.
 * await app.assets.load("board");
 * app.assets.texture("board.cell"); // the Pixi texture, once the bundle is there
 * ```
 */
export type Api = {
  /**
   * Loads every file of a bundle and waits for its companions. An already loaded bundle resolves
   * at once, a loading one joins the running load; an aborted load that still rolls back is waited
   * for, then the bundle loads again. Headless it resolves at once and touches nothing.
   *
   * @param bundle - Name of a bundle of the manifest.
   * @returns A promise that resolves when every texture of the bundle exists and every companion
   *   brought what travels with it.
   * @throws {Error} When the manifest has no such bundle, and when a file fails to load.
   * @example
   * ```ts
   * // A game plugin warms the bundle of a timed event before its popup can open.
   * await app.assets.load("event.halloween");
   * app.assets.isLoaded("event.halloween"); // true
   * ```
   */
  load(bundle: string): Promise<void>;

  /**
   * Puts the textures of a bundle on the GPU before a scene shows them (F60): loads the bundle when
   * it is not loaded, then hands every texture and atlas page of it to
   * `renderer.sync.textures.upload`, which uploads `renderer.uploads` of them a drawn frame. A
   * second call joins the running or finished warm of the same bundle; an unload forgets it, so a
   * reload warms again. It resolves also when the renderer could not upload (no device,
   * `uploads: 0`, a stop): the first draw uploads then, as before. Headless it resolves at once,
   * as `load` does. The `ready` effect waits for it.
   *
   * @param bundle - Name of a bundle of the manifest.
   * @returns A promise that resolves once the bundle is loaded and its textures went to the GPU.
   * @throws {Error} When the manifest has no such bundle, and when a file fails to load.
   * @example
   * ```ts
   * // Outside a node: the board's art goes to the GPU while the menu still shows.
   * await app.assets.warm("ep01.board"); // the board's textures are on the GPU, 1 per drawn frame
   * app.assets.isLoaded("ep01.board"); // true
   * await app.assets.warm("ep01.board"); // at once: the same warm, nothing is uploaded twice
   * ```
   */
  warm(bundle: string): Promise<void>;

  /**
   * Destroys the textures of a bundle and tells `renderer` that its keys are gone; every
   * companion's `unload` runs. The memory of a picture on the screen returns when it leaves the screen: what draws it
   * now draws on with it, and anything new asks for the bundle again. A pinned bundle and the tiers `boot` and
   * `core` are refused with a warning. A running load is aborted: its callers reject, one that asks after the unload loads
   * the bundle again.
   *
   * @param bundle - Name of a loaded bundle.
   * @example
   * ```ts
   * // The timed event ended: its textures are freed, one a closing window still shows once the window is gone.
   * app.assets.unload("event.halloween");
   * app.assets.isLoaded("event.halloween"); // false
   * ```
   */
  unload(bundle: string): void;

  /**
   * Tells whether every texture of a bundle exists. Headless every bundle of the manifest counts
   * as loaded, so a headless game never waits for a loading screen.
   *
   * @param bundle - Name of a bundle of the manifest.
   * @returns True when the bundle is loaded.
   * @example
   * ```ts
   * // `scenes` skips its loading path when the bundle of the next scene is already there.
   * if (!app.assets.isLoaded("board")) await app.assets.load("board");
   * ```
   */
  isLoaded(bundle: string): boolean;

  /**
   * The texture of a loaded asset key. It touches the use counter of the bundle, which is what
   * the LRU reads. A key of a bundle that is not loaded warns once, starts a background load and
   * answers `undefined`; the sprites waiting for it are textured when that load lands. A key packed
   * in an atlas answers its slice of the page, so a game never sees the difference.
   *
   * @param key - Asset key, as `generated/assets.ts` types it.
   * @returns The texture, or `undefined` while the bundle is not loaded.
   * @example
   * ```ts
   * // A game system builds one Pixi object by hand instead of using the Sprite component.
   * const texture = app.assets.texture("board.cell"); // undefined until the board bundle lands
   * ```
   */
  texture(key: string): Texture | undefined;

  /**
   * The font of a loaded asset key: the `.fnt` file as text and the texture of its first page.
   * It touches the use counter of the bundle. A font of a bundle that is not loaded, a key of
   * another kind and every headless run answer `undefined`.
   *
   * @param key - Asset key of a `.fnt` file, as `generated/assets.ts` types it in `FontKey`.
   * @returns The font, or `undefined` while its bundle is not loaded.
   * @example
   * ```ts
   * // `text` installs the font in the renderer when the bundle that carries it arrived.
   * const font = app.assets.font("ui.body"); // { fnt: 'info face="body" size=32', texture }
   *
   * if (font !== undefined) app.renderer.sync.fonts.install("ui.body", font.fnt, font.texture);
   * ```
   */
  font(key: string): FontAsset | undefined;

  /**
   * The sound of a loaded audio key: its bytes exactly as they were fetched (this plugin never
   * decodes them) and the MIME type of its container, `"audio/mpeg"` for an `.mp3` and
   * `"audio/mp4"` for an `.m4a`. A packed file keeps its extension, so it keeps its type. It
   * touches the use counter of the bundle. A bundle that is not loaded, a key of another kind and
   * every headless run answer `undefined`.
   *
   * @param key - Asset key of an `.mp3` or `.m4a` file, as `generated/assets.ts` types it in
   *   `AudioKey`.
   * @returns The bytes and their type, or `undefined` while its bundle is not loaded.
   * @example
   * ```ts
   * // The audio plugin decodes a sound, or streams a long track from a blob: URL of its bytes.
   * const asset = ctx.require(assetsPlugin).audio("ui.click");
   * // { bytes: ArrayBuffer(12 288), mime: "audio/mpeg" }
   * if (asset !== undefined) URL.createObjectURL(new Blob([asset.bytes], { type: asset.mime }));
   * ```
   */
  audio(key: string): AudioAsset | undefined;

  /**
   * What the loaded bundles cost, sorted by name. `lastUsed` is the use counter, not a clock. `textureMb` is what
   * the loaded bundles uploaded, counted from the load on, drawn or not: the manifest's RGBA `mb`, a picture loaded as
   * its KTX2 at its `astc.mb` (F273). The budget evicts by it; the measured GPU memory is `renderer.stats().textureMb`.
   *
   * @returns The used and allowed megabytes and one entry per loaded bundle.
   * @example
   * ```ts
   * // A dev overlay draws the memory bar of the game.
   * const { textureMb, budgetMb, bundles } = app.assets.usage();
   * // textureMb: 3.5, budgetMb: 192, bundles: [{ name: "board", tier: "scene", mb: 3.5, lastUsed: 12 }]
   * ```
   */
  usage(): Usage;

  /**
   * Tells assets which bundles the mounted scene names: its `bundle`, then what its `bundles(state)` returned.
   * Each call replaces the list before it. A bundle in the list is never a victim of the budget and is not
   * released by `release: "leave"` while it stays in the list. A bundle the list named before and names no more
   * stays held until a phase `sync` finds nothing carrying `Exiting`, so a leaving scene's pictures stay until its
   * elements played their exit, also when the exit starts only in the frame after the switch; then a `"leave"` one
   * goes (F51, F51b). It empties the list of `sceneComing`: the coming scene is now the mounted one. Called by
   * `scenes`; a game never calls it.
   *
   * @param named - The bundle names of the mounted scene, the scene bundle first.
   * @example
   * ```ts
   * // scenes, right after it mounted the ward for episode 1 (and after a re-read that changed the list).
   * ctx.require(assetsPlugin).sceneBundles(["ui", "ep01"]);
   * // ep01 (release "leave") now stays while the ward shows it, even after the ep01 flow left the stack
   * ctx.require(assetsPlugin).sceneBundles(["board"]);
   * // the board is mounted: ep01 stays until the ward's elements played their exit, then goes
   * ```
   */
  sceneBundles(named: readonly string[]): void;

  /**
   * Tells assets which bundles the scene being built aside names, while the scene before stays mounted (F61 S2).
   * Each call replaces the list. A bundle in it is held as a mounted scene's is: never a victim of the budget, never
   * released by `release: "leave"`. The next `sceneBundles` call empties it, because the coming scene is then the
   * mounted one; a discarded build calls it with `[]`. Called by `scenes`; a game never calls it.
   *
   * @param named - The bundle names of the coming scene, the scene bundle first.
   * @example
   * ```ts
   * // scenes, at the build start of the switch from the ward to the board of episode 1.
   * ctx.require(assetsPlugin).sceneComing(["board", "ep01"]);
   * // a rest or budget pressure during the build leaves board and ep01 loaded
   * ctx.require(assetsPlugin).sceneComing([]);
   * // the build was discarded: board and ep01 are held no more
   * ```
   */
  sceneComing(named: readonly string[]): void;

  /**
   * Tells whether the manifest carries a bundle, loaded or not. It reads the manifest only, so it
   * answers the same live and headless.
   *
   * @param bundle - A bundle name.
   * @returns True when the manifest has that bundle.
   * @example
   * ```ts
   * // i18n ties the lazy strings of the sub-feature ep01 to its bundle only when the bundle exists.
   * const assets = ctx.require(assetsPlugin);
   * assets.has("ep01"); // true: the scanner wrote a bundle for features/episodes/ep01
   * assets.has("ep99"); // false: the manifest lacks it, so its strings load with the locale
   * ```
   */
  has(bundle: string): boolean;

  /**
   * What loads and unloads with every bundle. The lazy strings of a feature use it to arrive and
   * leave with the bundle named like the feature: a node entry, a scene's switch, `load`, a
   * restore and a `safeNode` recovery all wait for them, because they wait for the bundle.
   */
  companions: {
    /**
     * Adds a companion. It is called for every later load and unload of every bundle; bundles
     * loaded before are not replayed, so a plugin adds it in `onInit`.
     *
     * @param companion - The `load` and `unload` pair.
     * @returns A function that removes the companion.
     * @example
     * ```ts
     * // i18n, in its onInit, when assets is composed: the strings of ep01 arrive and leave with the bundle "ep01".
     * if (ctx.has("assets")) {
     *   ctx.require(assetsPlugin).companions.add({
     *     load: bundle => loadBundleStrings(ctx, bundle), // resolves at once for a bundle without strings
     *     unload: bundle => dropBundleStrings(ctx, bundle)
     *   }); // await app.assets.load("ep01") now resolves after the ep01 strings of the locale arrived
     * }
     * ```
     */
    add(companion: BundleCompanion): () => void;
  };
};

/**
 * Resolved dependency APIs.
 */
export type Deps = {
  flow: FlowApi;
  renderer: RendererApi;
  time: TimeApi;
  model: ModelApi;
  world: WorldApi;
};

/**
 * What the kernel context offers before the deps are attached.
 *
 * `index.ts` writes `events` with an annotated `register` (core spec `14-EVENT-REGISTRATION.md`
 * row 8), so the own events reach the context the kernel hands the factories and `emit` is the
 * kernel's own, assets-typed one. No member of the context is cast.
 */
export type KernelSlice = PluginCtx<Config, State, Events> & {
  readonly global: object;
  readonly log: Log.LogApi;
  readonly require: Require;
};

/**
 * Domain context shared by the files of the plugin.
 */
export type AssetsCtx = KernelSlice & { readonly deps: Deps };

/**
 * Payload of the `flow:rest` hook: where the graph rests.
 */
export type FlowRest = { path: string; checkpoint: boolean };

/**
 * Payload of the global `ui:hot-swap` hook: the saved file and its new exports. For the stamp of
 * the keys watch, `module.default` is the `AssetStamps`.
 */
export type HotSwap = GlobalEvents["ui:hot-swap"];

/**
 * When a bundle leaves besides the budget. `"budget"` (default): only the LRU unloads it when memory
 * runs out. `"leave"`: also unloaded once nothing holds it, by one of two paths. A bundle a scene
 * dropped (the mounted scene named it and stops naming it, at a switch or at a re-read) goes at the
 * next phase `sync` after its elements played their exit, also while a node of its feature is on the
 * stack; only a `feature`-tier bundle waits for its feature. A bundle no scene named (warmed ahead,
 * loaded by hand) goes at a rest once no node of its feature is on the stack.
 *
 * @example
 * ```ts
 * const release: BundleRelease = "leave";
 * ```
 */
export type BundleRelease = "budget" | "leave";

/**
 * Something that loads and unloads with every bundle, registered through `assets.companions.add`.
 * `load` is called once per load of a bundle, with its name, in parallel with its files; the bundle
 * counts as loaded (and every waiter resumes) only after it resolved. It is called for every
 * bundle: a companion resolves at once for a bundle it has nothing for. It is never called for a
 * bundle that is already loaded, never while `assets` is headless (no io: no bundle really loads),
 * and never from `assets`' `onStop`. A rejection fails the load of the bundle like a broken file.
 * `unload` is synchronous; it is called once when the bundle's textures are destroyed (budget,
 * request, leave), and also after a load that failed or was aborted, so it must be safe for a
 * bundle the companion holds nothing of. `load` can come from `assets`' own `onStart` (the boot and
 * core tiers), before the companion's plugin ran its `onStart`. The optional `holds` keeps a loaded bundle from the
 * budget and from a `"leave"` release while the companion still draws with it.
 *
 * @example
 * ```ts
 * // i18n's companion: the lazy strings of a feature travel with the bundle named like it.
 * const strings: BundleCompanion = {
 *   load: async bundle => { if (bundle === "ep01") await loadStringsOf("ep01"); },
 *   unload: bundle => { if (bundle === "ep01") dropStringsOf("ep01"); }
 * };
 * ```
 */
export type BundleCompanion = {
  /** Brings what travels with the bundle. */
  load(bundle: string): Promise<void>;
  /** Drops what travels with the bundle. */
  unload(bundle: string): void;
  /**
   * Tells whether something the companion draws still uses a texture of a loaded bundle. While it answers true the
   * budget passes the bundle over and a `"leave"` bundle waits, as for a view that draws it, and is asked again in
   * every `sync` (F310). A request (`assets.unload`) does not ask. Called on every budget pass and release check, so it
   * must be cheap and allocate nothing.
   *
   * @param bundle - Name of the bundle.
   * @param keys - Its asset keys, frozen; the same array on every call.
   * @returns True while the bundle must stay.
   * @example
   * ```ts
   * // `assets` before the budget takes "win": the companion of effects is asked.
   * companion.holds?.("win", ["win.confetti"]); // true while a confetti burst of "win" still flies, false once it landed
   * ```
   */
  holds?(bundle: string, keys: readonly string[]): boolean;
};
