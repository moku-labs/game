/**
 * @file assets plugin — loading one bundle and the boot sequence. One running load per bundle,
 * every caller a waiter: the last one to leave aborts the fetches. The companions load next to the
 * files, and the bundle counts as loaded only after them. The loaders of one image, one font and
 * one sound are exported: the dev hot swap of `swap.ts` reads a changed file through them.
 */
import { bundleKeys, enforceBudget, invalidateStandIns, releaseAssets } from "./budget";
import { loadCompanions, unloadCompanions } from "./companions";
import { readKtx2 } from "./ktx2";
import {
  fileUrl,
  indexKeys,
  indexLargeKeys,
  keysOfBundles,
  kindOf,
  parseManifest,
  resolveBaseUrl,
  sliceOptionsOf,
  textureOptionsOf
} from "./manifest";
import {
  clockOf,
  type FileAs,
  type LoadTrace,
  loadTotals,
  manifestDetail,
  noteFile,
  noteReady,
  startTrace
} from "./trace";
import type {
  AssetsCtx,
  AssetsIo,
  AtlasFrame,
  AtlasPage,
  AudioAsset,
  AudioMime,
  BundleCompanion,
  BundleMap,
  BundleRecord,
  CreateTextureOptions,
  Events,
  FetchResponse,
  Inflight,
  LoadedAssets,
  LoadedFont,
  LoadReason,
  Manifest,
  ManifestBundle,
  ManifestFile,
  SharedTexture,
  State,
  Texture,
  Tier
} from "./types";

/** The extension of an AAC sound in an MP4 container; every other sound is an MP3. */
const M4A = /\.m4a$/i;

/** A load failure that knows which file of which bundle broke, for the log entry. */
type BundleFailure = Error & {
  bundle: string;
  file: string;
  status: number;
  contentType: string | undefined;
};

/** How far one running load got: the payload of the next `assets:bundle-progress`. */
type Progress = Events["assets:bundle-progress"];

/**
 * One running load of a bundle, as the file loaders see it: where the files come from, the
 * signal that cancels them and the maps they fill.
 */
export type Loading = {
  io: AssetsIo;
  bundle: string;
  base: string;
  signal: AbortSignal;
  assets: LoadedAssets;
  /** True when the device draws ASTC 4×4 and the io makes compressed textures: a marked file loads its KTX2. */
  astc: boolean;
  /** Tells the developer once per key that a KTX2 did not load and the WebP is used; a no-op in a release build. */
  warnAstc: (key: string, reason: string) => void;
  /** The file lines of an agent build's performance log (F260); `undefined` in every other build. */
  trace: LoadTrace | undefined;
  /** The MB the pictures loaded as KTX2 saved against their RGBA `mb`, summed as they land (F273). */
  astcSavedMb: number;
};

/**
 * A running load once its atlas pages are on the way: the promise of each page by its id, and `state.shared`, where a
 * loose picture with `twin` finds a texture it takes instead of loading its own (F302).
 */
type Running = Loading & {
  pages: ReadonlyMap<string, Promise<Texture>>;
  shared: Map<string, SharedTexture>;
};

/** One load attempt as its rollback sees it: the io, the bundle, its record and its companions. */
type Attempt = {
  io: AssetsIo;
  bundle: string;
  inflight: Inflight;
  companions: readonly BundleCompanion[];
};

/**
 * Tells whether a tier stays for the whole session. A permanent bundle is never evicted and
 * `unload` refuses it.
 *
 * @param tier - Tier of a bundle.
 * @returns True for `boot` and `core`.
 * @example
 * ```ts
 * isPermanent("core"); // true
 * ```
 */
export function isPermanent(tier: Tier): boolean {
  return tier === "boot" || tier === "core";
}

/**
 * Tells whether an error is an abort. An abort is a decision, not a failure: it is never logged.
 *
 * @param error - What a load rejected with.
 * @returns True for an `AbortError`.
 */
export function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

/**
 * Swallows the rejection of a load the caller does not wait for: a `core` bundle started at boot,
 * the background load behind a texture miss, a preloaded bundle. What broke was logged where it
 * broke, so there is nothing left to do here.
 *
 * @example
 * ```ts
 * loadBundle(ctx, "ui", undefined, "boot").catch(ignoreFailure); // the game starts either way
 * ```
 */
export function ignoreFailure(): void {
  // Deliberately empty: `fail` already wrote the log entry.
}

/**
 * Builds the error a cancelled caller rejects with.
 *
 * @returns An error whose `name` is `"AbortError"`.
 */
function abortError(): Error {
  const error = new Error("[game] assets: the load was aborted.");

  error.name = "AbortError";

  return error;
}

/**
 * Builds the error of a bundle the manifest does not carry.
 *
 * @param bundle - The name the caller used.
 * @returns The error, with the command that fixes it.
 * @example
 * ```ts
 * unknownBundle("bord").message;
 * // '[game] assets: no bundle "bord" in the manifest.\n  Run "bun run assets:keys".'
 * ```
 */
export function unknownBundle(bundle: string): Error {
  return new Error(
    `[game] assets: no bundle "${bundle}" in the manifest.\n  Run "bun run assets:keys".`
  );
}

/**
 * Reads the `content-type` header of a response.
 *
 * @param response - The response.
 * @returns The header, or `undefined` when the response has none.
 */
function contentTypeOf(response: FetchResponse): string | undefined {
  return response.headers.get("content-type") ?? undefined;
}

/**
 * Tells whether a response does not carry the file it was asked for. On `tauri://` a missing
 * file comes back `200` with the body of `index.html`, so `text/html` for a path that is not an
 * `.html` file counts as missing too. Nothing else reads the type: decoding goes by extension.
 *
 * @param response - The response.
 * @param path - What was asked for: the path of a file or the URL of the manifest.
 * @returns `true` when the file is missing.
 */
function isMissing(response: FetchResponse, path: string): boolean {
  if (!response.ok) return true;

  const servedHtml = contentTypeOf(response)?.startsWith("text/html") === true;

  return servedHtml && !path.endsWith(".html");
}

/**
 * Names the status and the type of a missing file for an error message.
 *
 * @param status - HTTP status the response carried.
 * @param contentType - Its `content-type`, when it had one.
 * @returns The status alone, or the status and the type.
 * @example
 * ```ts
 * missingLabel(200, "text/html"); // "200, text/html"
 * ```
 */
function missingLabel(status: number, contentType: string | undefined): string {
  return contentType === undefined ? String(status) : `${status}, ${contentType}`;
}

/**
 * Builds the error every waiter of a broken bundle rejects with.
 *
 * @param bundle - Name of the bundle.
 * @param file - Path of the file that broke.
 * @param response - The response that did not carry it.
 * @returns The error, carrying the four fields for the log entry.
 */
function failure(bundle: string, file: string, response: FetchResponse): BundleFailure {
  const contentType = contentTypeOf(response);
  const error = new Error(
    `[game] assets: bundle "${bundle}" failed at "${file}" ` +
      `(${missingLabel(response.status, contentType)}).`
  ) as BundleFailure;

  error.bundle = bundle;
  error.file = file;
  error.status = response.status;
  error.contentType = contentType;

  return error;
}

/**
 * Reads the three fields of a load failure, when the error carries them.
 *
 * @param error - What the load rejected with.
 * @returns The bundle, the file, the status and the type, or `undefined`.
 */
function failureDetail(error: unknown): BundleFailure | undefined {
  if (error instanceof Error && typeof (error as BundleFailure).file === "string") {
    return error as BundleFailure;
  }

  return undefined;
}

/**
 * Reads the record of a bundle, creating an idle one on the first touch.
 *
 * @param state - The plugin state.
 * @param bundle - Name of the bundle.
 * @returns The record.
 */
function recordOf(state: State, bundle: string): BundleRecord {
  const existing = state.records.get(bundle);

  if (existing !== undefined) return existing;

  const created: BundleRecord = {
    status: "idle",
    ...emptyAssets(),
    inflight: undefined,
    unloads: 0,
    lastUsed: 0,
    mb: 0,
    sharedMb: 0
  };

  state.records.set(bundle, created);

  return created;
}

/**
 * Stamps a bundle with the next value of the use counter. That counter, never a clock, is what
 * the LRU compares.
 *
 * @param state - The plugin state.
 * @param record - Record of the bundle that was used.
 */
export function touch(state: State, record: BundleRecord): void {
  state.useCounter += 1;
  record.lastUsed = state.useCounter;
}

/**
 * Creates the empty maps a bundle's assets live in: the home of a running load.
 *
 * @returns Empty maps for textures, fonts, audio, atlas pages and the shared pictures (F302).
 * @example
 * ```ts
 * emptyAssets().textures.size; // 0
 * ```
 */
export function emptyAssets(): LoadedAssets {
  return {
    textures: new Map(),
    fonts: new Map(),
    audio: new Map(),
    pages: new Map(),
    sharedKeys: new Map(),
    twinMb: new Map()
  };
}

/**
 * Fetches one file of a bundle.
 *
 * @param run - The running load.
 * @param path - Path of the file, relative to the folder of the manifest's files.
 * @param byIdentifier - True for a file the reader recognises by its own bytes (a KTX2): only the status counts, not
 * the `content-type`, because a native asset server may serve it as `text/html`.
 * @returns The response.
 * @throws {Error} When the file is missing: not ok, or (unless `byIdentifier`) `text/html` for a file that is not html.
 */
async function fetchFile(run: Loading, path: string, byIdentifier = false): Promise<FetchResponse> {
  const response = await run.io.fetch(fileUrl(run.base, path), { signal: run.signal });
  const missing = byIdentifier ? !response.ok : isMissing(response, path);

  if (missing) throw failure(run.bundle, path, response);

  return response;
}

/**
 * Fetches, decodes and uploads one image: a loose texture, a font page or an atlas page. A traced load writes its file
 * line once the texture is made: the fetch to the body read, the decode to the texture.
 *
 * @param run - The running load.
 * @param path - Path of the image.
 * @param options - The nine-slice borders and the mip chain of a loose texture; none for a page.
 * @param as - The key and kind of its file line: the asset key, the page id of a page; the path as an `image` without.
 * @returns The texture of the image.
 * @throws {Error} When the response is not ok.
 */
export async function loadImage(
  run: Loading,
  path: string,
  options?: CreateTextureOptions,
  as?: FileAs
): Promise<Texture> {
  const startT = clockOf(run.trace);
  const response = await fetchFile(run, path);
  const blob = await response.blob();
  const fetchEnd = clockOf(run.trace);
  const texture = run.io.createTexture(await run.io.decode(blob), options);

  if (run.trace !== undefined) {
    noteFile(
      run.trace,
      {
        key: as?.key ?? path,
        kind: as?.kind ?? "image",
        url: fileUrl(run.base, path),
        startT,
        fetchEnd,
        bytes: blob.size,
        decodeEnd: clockOf(run.trace)
      },
      texture
    );
  }

  return texture;
}

/**
 * The `warnAstc` of a load that never warns: a release build, and the dev hot swap, which reads no KTX2.
 */
export function noAstcWarning(): void {
  // Deliberately empty: nothing to tell.
}

/**
 * Builds the `warnAstc` of one load (L4): in a dev or agent build one `ctx.log.warn` per key, remembered in
 * `state.astcWarned` until the plugin stops; a no-op in a release build.
 *
 * @param ctx - Domain context of the plugin.
 * @returns The warner of the load.
 */
export function astcWarner(ctx: AssetsCtx): (key: string, reason: string) => void {
  // Inline and positive: a production `define` folds the guard, and the closure with its text goes.
  if (
    (typeof __MOKU_GAME_DEV__ !== "undefined" && __MOKU_GAME_DEV__) ||
    (typeof __MOKU_GAME_AGENT__ !== "undefined" && __MOKU_GAME_AGENT__)
  ) {
    return (key: string, reason: string): void => {
      if (ctx.state.astcWarned.has(key)) return;

      ctx.state.astcWarned.add(key);
      ctx.log.warn(`assets: the ASTC file of "${key}" did not load (${reason}); using WebP.`);
    };
  }

  return noAstcWarning;
}

/**
 * Names why a KTX2 did not load, for the dev warning: the status of a missing file, else the message.
 *
 * @param error - What the fetch, the reader or the texture threw.
 * @returns The reason.
 */
function astcReason(error: unknown): string {
  const detail = failureDetail(error);

  if (detail !== undefined) return missingLabel(detail.status, detail.contentType);

  return error instanceof Error ? error.message : String(error);
}

/**
 * Loads a KTX2, of a marked file or an atlas page: fetched, read and made into a compressed texture whose frame is the
 * encoded content size and whose options are the WebP's, so it answers the same size. A KTX2 that is missing, refused by `readKtx2`
 * or by the io falls back: a warning, and `undefined` for the WebP path. An abort is rethrown.
 *
 * @param run - The running load.
 * @param key - The asset key of the file, or the id of the page.
 * @param astc - Its KTX2 entry.
 * @param astc.path - Path of the KTX2.
 * @param astc.width - Width of the encoded content: the frame.
 * @param astc.height - Height of the encoded content: the frame.
 * @param options - What the texture is made with.
 * @returns The texture, or `undefined` when the WebP is to be loaded instead.
 * @throws {Error} The `AbortError` of a cancelled load.
 */
async function loadCompressed(
  run: Loading,
  key: string,
  astc: { path: string; width: number; height: number },
  options?: CreateTextureOptions
): Promise<Texture | undefined> {
  try {
    const startT = clockOf(run.trace);
    // The KTX2 is recognised by its identifier (`readKtx2`), not by its type: a native server may say `text/html`.
    const response = await fetchFile(run, astc.path, true);
    const body = await response.arrayBuffer();
    const fetchEnd = clockOf(run.trace);
    const levels = readKtx2(new Uint8Array(body));
    const texture = run.io.createCompressedTexture?.(
      { ...levels, frameWidth: astc.width, frameHeight: astc.height },
      options
    );

    if (run.trace !== undefined && texture !== undefined) {
      noteFile(
        run.trace,
        {
          key,
          kind: "ktx2",
          url: fileUrl(run.base, astc.path),
          startT,
          fetchEnd,
          bytes: body.byteLength,
          decodeEnd: clockOf(run.trace)
        },
        texture
      );
    }

    return texture;
  } catch (error) {
    if (isAbortError(error)) throw error;

    run.warnAstc(key, astcReason(error));

    return undefined;
  }
}

/**
 * Tells whether the run draws ASTC and the file has a KTX2 to load.
 *
 * @param run - The running load.
 * @param file - The loose texture.
 * @returns True when the file's `astc` entry is there and the run takes it.
 */
function hasKtx2(
  run: Loading,
  file: ManifestFile
): file is ManifestFile & { astc: { path: string; width: number; height: number } } {
  return run.astc && typeof file.astc === "object";
}

/**
 * Loads one loose texture: its KTX2 when the run draws ASTC and the file has one, else, or when the KTX2 did not
 * load, its WebP. A picture with `twin` notes the MB it went up at, for `finish` (F302).
 *
 * @param run - The running load.
 * @param file - The loose texture.
 * @returns The texture.
 * @throws {Error} When the WebP response is not ok, or the load was aborted.
 */
async function loadLoose(run: Loading, file: ManifestFile): Promise<Texture> {
  const compressed = hasKtx2(run, file)
    ? await loadCompressed(run, file.key, file.astc, textureOptionsOf(file))
    : undefined;
  let uploadedMb = file.mb;

  // The GPU holds the KTX2, not the RGBA the manifest's `mb` counts (F273).
  if (compressed !== undefined && typeof file.astc === "object") {
    run.astcSavedMb += file.mb - file.astc.mb;
    uploadedMb = file.astc.mb;
  }

  const texture =
    compressed ??
    (await loadImage(run, pathOf(run.bundle, file), textureOptionsOf(file), {
      key: file.key,
      kind: "image"
    }));

  if (file.twin !== undefined) run.assets.twinMb.set(file.key, uploadedMb);

  return texture;
}

/**
 * Takes the shared texture of a loose picture with `twin` when one is loaded (F302): one more owner, the key answers
 * it, and nothing is fetched, decoded or uploaded. The record counts it at the MB its creator uploaded.
 *
 * @param run - The running load.
 * @param file - The loose texture.
 * @returns True when the picture took a shared texture; false when it loads its own.
 */
function takeShared(run: Running, file: ManifestFile): boolean {
  const id = file.twin;
  const held = id === undefined ? undefined : run.shared.get(id);

  if (id === undefined || held === undefined) return false;

  held.owners += 1;
  run.assets.textures.set(file.key, held.texture);
  run.assets.sharedKeys.set(file.key, id);
  run.assets.twinMb.set(file.key, held.mb);
  // As if it had gone up the way its creator did: a KTX2 counts its ASTC MB here too.
  run.astcSavedMb += file.mb - held.mb;

  return true;
}

/**
 * Re-points, before the publish, every key whose shared texture the entry of its id no longer holds (F302): a device
 * loss forgot the entry while this load ran, so the key holds a texture of the lost device. Its count is undone; it
 * takes the live entry when a reload registered one, else loads its own copy, which `shareOwnCopies` registers.
 *
 * @param run - The running load.
 * @param entry - The manifest entry of the bundle.
 * @returns True when an own copy was loaded, so the load awaited and a stop or an unload may have come meanwhile.
 * @throws {Error} When an own copy fails to load, or the load was aborted.
 */
async function refreshTaken(run: Running, entry: ManifestBundle): Promise<boolean> {
  const { assets } = run;
  const missing: ManifestFile[] = [];

  for (const file of entry.files) {
    const id = assets.sharedKeys.get(file.key);
    const taken = assets.textures.get(file.key);
    const counted = assets.twinMb.get(file.key);

    if (id === undefined || counted === undefined) continue;
    if (run.shared.get(id)?.texture === taken) continue;

    // What it took is of the lost device: its owner, its texture and its count go.
    run.astcSavedMb -= file.mb - counted;
    assets.sharedKeys.delete(file.key);
    assets.twinMb.delete(file.key);
    assets.textures.delete(file.key);

    if (!takeShared(run, file)) missing.push(file);
  }

  if (missing.length === 0) return false;

  await Promise.all(
    missing.map(async file => {
      assets.textures.set(file.key, await loadLoose(run, file));
    })
  );

  return true;
}

/**
 * Shares the own copies a finished load made of its pictures with `twin`, in manifest order, before it is published
 * (F302). An id nobody holds is registered with this copy; an id another load (or an earlier file of this bundle)
 * registered first takes this key as one more owner, and the own copy, never drawn, is destroyed.
 *
 * @param io - The I/O seam.
 * @param shared - `state.shared`.
 * @param entry - The manifest entry of the bundle.
 * @param assets - What the load made.
 * @returns How many MB the record's count changes by: each swapped copy counts the shared texture's MB instead.
 */
function shareOwnCopies(
  io: AssetsIo,
  shared: Map<string, SharedTexture>,
  entry: ManifestBundle,
  assets: LoadedAssets
): number {
  let change = 0;

  for (const file of entry.files) {
    const id = file.twin;
    const texture = assets.textures.get(file.key);
    const uploadedMb = assets.twinMb.get(file.key);

    // Not a picture with `twin` that made its own copy: a took one, an atlas frame, a font or a sound.
    if (id === undefined || texture === undefined || uploadedMb === undefined) continue;
    if (assets.sharedKeys.has(file.key)) continue;

    assets.sharedKeys.set(file.key, id);

    const held = shared.get(id);

    if (held === undefined) {
      shared.set(id, { texture, owners: 1, mb: uploadedMb });
      continue;
    }

    held.owners += 1;
    assets.textures.set(file.key, held.texture);
    assets.twinMb.set(file.key, held.mb);
    io.destroyTexture(texture);
    change += held.mb - uploadedMb;
  }

  return change;
}

/**
 * Adds up the MB of a load's keys held through `state.shared`: the part of the record's `mb` the budget counts by the
 * entries instead (F302).
 *
 * @param assets - What the load made.
 * @returns The MB.
 */
function sharedMbOf(assets: LoadedAssets): number {
  let mb = 0;

  for (const key of assets.sharedKeys.keys()) mb += assets.twinMb.get(key) ?? 0;

  return mb;
}

/**
 * Builds the error of a font the manifest lists without a page.
 *
 * @param bundle - Name of the bundle.
 * @param path - Path of the `.fnt` file.
 * @returns The error, with the command that fixes it.
 */
function pagelessFont(bundle: string, path: string): Error {
  return new Error(
    `[game] assets: font "${path}" of bundle "${bundle}" has no page.\n` +
      '  Run "bun run assets:keys".'
  );
}

/**
 * Reads the path of a file that is fetched: a loose texture, a font or a sound. Only a texture
 * packed in an atlas may lack one.
 *
 * @param bundle - Name of the bundle, for the message.
 * @param file - The file of the manifest.
 * @returns The path.
 * @throws {Error} When the file has no path.
 */
function pathOf(bundle: string, file: ManifestFile): string {
  if (file.path !== undefined) return file.path;

  throw new Error(
    `[game] assets: file "${file.key}" of bundle "${bundle}" has neither a path nor an atlas frame.\n` +
      '  Run "bun run assets:pack".'
  );
}

/**
 * Reads the container type of a sound from the extension of its path. A hashed name of the packer
 * keeps the extension, so a packed sound has the type of its source.
 *
 * @param soundPath - Path of the sound, as the manifest names it.
 * @returns `"audio/mp4"` for an `.m4a`, `"audio/mpeg"` for everything else.
 * @example
 * ```ts
 * mimeOf("ui/ui.theme-9c4e2b7a10.m4a"); // "audio/mp4"
 * ```
 */
function mimeOf(soundPath: string): AudioMime {
  return M4A.test(soundPath) ? "audio/mp4" : "audio/mpeg";
}

/**
 * Loads one font: the `.fnt` file as text and every page it names as a texture. The pages go up
 * in parallel, the first one is what `text` installs. A traced load writes the `.fnt` as a `font` line with no decode
 * (`text` parses and installs it later, at its first use) and each page as an `image` line under the font's key.
 *
 * @param run - The running load.
 * @param file - The font file of the manifest.
 * @returns The font file and its page textures.
 * @throws {Error} When a response is not ok, or the manifest lists no page.
 */
export async function loadFont(run: Loading, file: ManifestFile): Promise<LoadedFont> {
  const path = pathOf(run.bundle, file);
  const entries = file.pages ?? [];

  if (entries.length === 0) throw pagelessFont(run.bundle, path);

  const startT = clockOf(run.trace);
  const response = await fetchFile(run, path);
  const fnt = await response.text();

  if (run.trace !== undefined) {
    noteFile(run.trace, {
      key: file.key,
      kind: "font",
      url: fileUrl(run.base, path),
      startT,
      fetchEnd: clockOf(run.trace),
      bytes: new TextEncoder().encode(fnt).byteLength,
      // eslint-disable-next-line unicorn/no-null -- the log is JSON: the parse is not measured here.
      decodeEnd: null
    });
  }

  const pages = await Promise.all(
    entries.map(page => loadImage(run, page.path, undefined, { key: file.key, kind: "image" }))
  );
  const [first] = pages;

  if (first === undefined) throw pagelessFont(run.bundle, path);

  return { fnt, texture: first, pages };
}

/**
 * Loads one sound: the bytes exactly as they were fetched, never decoded here, and the type of
 * their container. A traced load writes its `audio` line with no decode.
 *
 * @param run - The running load.
 * @param file - The audio file of the manifest.
 * @returns The bytes and their MIME type.
 * @throws {Error} When the response is not ok.
 */
export async function loadSound(run: Loading, file: ManifestFile): Promise<AudioAsset> {
  const soundPath = pathOf(run.bundle, file);
  const startT = clockOf(run.trace);
  const response = await fetchFile(run, soundPath);
  const bytes = await response.arrayBuffer();

  if (run.trace !== undefined) {
    noteFile(run.trace, {
      key: file.key,
      kind: "audio",
      url: fileUrl(run.base, soundPath),
      startT,
      fetchEnd: clockOf(run.trace),
      bytes: bytes.byteLength,
      // eslint-disable-next-line unicorn/no-null -- the log is JSON: a sound is not decoded here.
      decodeEnd: null
    });
  }

  return { bytes, mime: mimeOf(soundPath) };
}

/**
 * Loads one atlas page: its KTX2 when the run draws ASTC and the page has one (F275), else, or when the KTX2 did not
 * load, its WebP.
 *
 * @param run - The running load.
 * @param page - The page.
 * @returns The texture the frames are cut from.
 * @throws {Error} When the WebP response is not ok, or the load was aborted.
 */
async function loadPage(run: Loading, page: AtlasPage): Promise<Texture> {
  const compressed =
    run.astc && page.astc !== undefined ? await loadCompressed(run, page.id, page.astc) : undefined;

  if (compressed !== undefined && page.astc !== undefined) {
    run.astcSavedMb += page.mb - page.astc.mb;

    return compressed;
  }

  return await loadImage(run, page.path, undefined, { key: page.id, kind: "page" });
}

/**
 * Starts the one load of every atlas page of a bundle. A page lands in the `pages` map of the
 * running load, so a failure later frees it with the rest. Nobody may wait for a page, so its
 * failure is marked as handled here; the files on it still reject with it.
 *
 * @param run - The running load, whose `assets.pages` map is filled.
 * @param pages - The pages the bundle lists.
 * @returns Page id to the promise of its texture.
 */
function startPages(run: Loading, pages: readonly AtlasPage[]): Map<string, Promise<Texture>> {
  const started = new Map<string, Promise<Texture>>();

  for (const page of pages) {
    const promise = loadPage(run, page).then(texture => {
      run.assets.pages.set(page.id, texture);

      return texture;
    });

    promise.catch(ignoreFailure);
    started.set(page.id, promise);
  }

  return started;
}

/**
 * Builds the error of a packed file whose page the bundle does not list.
 *
 * @param bundle - Name of the bundle.
 * @param key - Asset key of the file.
 * @param page - The page id its `atlas` frame names.
 * @returns The error, with the command that fixes it.
 * @example
 * ```ts
 * unlistedPage("ui", "ui.icon-coin", "ui/main-9").message;
 * // '[game] assets: file "ui.icon-coin" of bundle "ui" names page "ui/main-9", which the bundle does not list.\n  Run "bun run assets:pack".'
 * ```
 */
function unlistedPage(bundle: string, key: string, page: string): Error {
  return new Error(
    `[game] assets: file "${key}" of bundle "${bundle}" names page "${page}", ` +
      'which the bundle does not list.\n  Run "bun run assets:pack".'
  );
}

/**
 * Cuts one packed file out of its page, once the page landed. Nothing is fetched for the file.
 *
 * @param run - The running load.
 * @param file - The packed file.
 * @param atlas - Its frame on the page.
 * @returns The slice.
 * @throws {Error} When the page is not listed by the bundle, or did not arrive.
 */
async function sliceFile(run: Running, file: ManifestFile, atlas: AtlasFrame): Promise<Texture> {
  const page = run.pages.get(atlas.page);

  if (page === undefined) throw unlistedPage(run.bundle, file.key, atlas.page);

  return run.io.sliceTexture(await page, atlas, sliceOptionsOf(file));
}

/**
 * Loads one file into the maps of the running load, by what the manifest says it is. A texture
 * with an `atlas` frame is cut out of its page; a marked one loads its KTX2 on an ASTC device; any other file is
 * fetched by its path.
 *
 * @param run - The running load.
 * @param file - The file to load.
 * @throws {Error} When a response is not ok, a font lists no page, or a page is missing.
 */
async function loadFile(run: Running, file: ManifestFile): Promise<void> {
  const { assets } = run;
  const kind = kindOf(file);

  if (kind === "font") {
    assets.fonts.set(file.key, await loadFont(run, file));

    return;
  }

  if (kind === "audio") {
    assets.audio.set(file.key, await loadSound(run, file));

    return;
  }

  // A loose picture whose twin is loaded takes that texture (F302).
  if (file.atlas === undefined && takeShared(run, file)) return;

  const texture =
    file.atlas === undefined ? await loadLoose(run, file) : await sliceFile(run, file, file.atlas);

  assets.textures.set(file.key, texture);
}

/**
 * Throws the first failure among settled loads, in the order they were started.
 *
 * @param results - What `Promise.allSettled` gave back.
 * @throws {Error} The reason of the first rejected load.
 */
function throwFirstFailure(results: readonly PromiseSettledResult<unknown>[]): void {
  for (const result of results) {
    if (result.status === "rejected") throw result.reason;
  }
}

/**
 * Counts one settled file of a running load and tells the game how far the bundle got. The files
 * of an aborted load settle only because they were cancelled, so they report nothing.
 *
 * @param ctx - Domain context of the plugin.
 * @param progress - The count of the running load, moved on by one.
 * @param signal - The signal of the running load.
 */
function reportSettled(ctx: AssetsCtx, progress: Progress, signal: AbortSignal): void {
  if (signal.aborted) return;

  progress.loaded += 1;
  ctx.emit("assets:bundle-progress", { ...progress });
}

/**
 * Publishes a loaded bundle: what was loaded moves into the record, a failure `ready` remembered
 * is forgotten, its keys may warn "not loaded yet" again (a warm window asked for them hidden, before
 * the load), `renderer` re-resolves the keys, the event goes out, the frame loop wakes and the
 * budget is enforced.
 *
 * @param ctx - Domain context of the plugin.
 * @param bundle - Name of the bundle.
 * @param entry - Its manifest entry.
 * @param assets - The textures, fonts, sounds and pages the load produced.
 * @param reason - Why the load was started.
 * @param trace - The trace of an agent build's load: its totals join the `load` line.
 * @param mb - What the load uploaded, in MB: the budget counts it (F273).
 */
function finish(
  ctx: AssetsCtx,
  bundle: string,
  entry: ManifestBundle,
  assets: LoadedAssets,
  reason: LoadReason,
  trace: LoadTrace | undefined,
  mb: number
): void {
  const record = recordOf(ctx.state, bundle);

  record.mb = mb;

  record.textures = assets.textures;
  record.fonts = assets.fonts;
  record.audio = assets.audio;
  record.pages = assets.pages;
  record.sharedKeys = assets.sharedKeys;
  record.twinMb = assets.twinMb;
  record.sharedMb = sharedMbOf(assets);
  record.status = "loaded";
  record.inflight = undefined;
  touch(ctx.state, record);
  // A failure `ready` counted as there is over: the next `ready` waits for this bundle's warm (F52).
  ctx.state.readyFailed.delete(bundle);

  const keys = bundleKeys(ctx.state, bundle);

  // A miss before the load latched its key: a later miss, after an unload, is reported again.
  for (const key of keys) ctx.state.warned.delete(key);

  ctx.deps.renderer.sync.textures.invalidate(keys);
  invalidateStandIns(ctx.state, ctx.deps.renderer.sync.textures, bundle);

  ctx.emit("assets:bundle-loaded", { bundle, tier: entry.tier, mb: entry.mb, reason });

  // Inline and positive: the performance log of an agent build names the load; a production
  // `define` folds the guard and the call goes.
  if (typeof __MOKU_GAME_AGENT__ !== "undefined" && __MOKU_GAME_AGENT__) {
    ctx.deps.renderer.monitor.event("bundle", {
      bundle,
      action: "load",
      tier: entry.tier,
      mb: entry.mb,
      reason,
      ...(trace === undefined ? {} : loadTotals(trace))
    });
  }

  // The picture changes now: the sprites that waited for these keys resolve on the next frame.
  ctx.deps.time.wake();
  // The bundle just loaded is never its own pass's victim: a load is not undone by itself (F184).
  enforceBudget(ctx, bundle);
}

/**
 * Tells `renderer` that an aborted load is gone: a sprite that missed while it ran started no load of its own, so it
 * asks again in the next frame, when the bundle is idle (F287). A view that went by then asks for nothing.
 *
 * @param ctx - Domain context of the plugin.
 * @param bundle - Name of the bundle.
 */
function askAgain(ctx: AssetsCtx, bundle: string): void {
  const { textures } = ctx.deps.renderer.sync;

  textures.invalidate(bundleKeys(ctx.state, bundle));
  invalidateStandIns(ctx.state, textures, bundle);
  ctx.deps.time.wake();
}

/**
 * Rolls one failed or aborted load back: what was uploaded is destroyed, every companion of the
 * load drops what it brought, the record goes idle and the error waits on the inflight record for
 * every waiter.
 *
 * @param ctx - Domain context of the plugin.
 * @param load - The running load: its io, bundle, inflight record and companions.
 * @param load.io - The I/O seam.
 * @param load.bundle - Name of the bundle.
 * @param load.inflight - The running load.
 * @param load.companions - The companions the load started.
 * @param assets - What was loaded before the failure.
 * @param error - What broke.
 */
function fail(ctx: AssetsCtx, load: Attempt, assets: LoadedAssets, error: unknown): void {
  const { io, bundle, inflight } = load;

  // Every owner the load took goes back; a texture another bundle holds is never destroyed by a rollback (F302).
  releaseAssets(io, ctx.state.shared, assets);
  inflight.error = error;

  // A stop came first: the records are gone, and every companion's plugin stopped before this one.
  if (ctx.state.io !== io) return;

  const record = recordOf(ctx.state, bundle);

  unloadCompanions(ctx, load.companions, bundle);

  record.status = "idle";
  record.inflight = undefined;

  if (isAbortError(error)) {
    if (inflight.missed) askAgain(ctx, bundle);

    return;
  }

  const detail = failureDetail(error);

  if (detail === undefined) {
    ctx.log.error("assets: bundle failed", { bundle, error: String(error) });

    return;
  }

  ctx.log.error("assets: bundle failed", {
    bundle: detail.bundle,
    file: detail.file,
    status: detail.status,
    contentType: detail.contentType
  });
}

/**
 * Runs one load to its end. It never rejects: the error is stored on the inflight record, so a
 * load nobody waits for any more cannot become an unhandled rejection. Every settled file sends
 * `assets:bundle-progress`; the last one comes before `assets:bundle-loaded`. The companions
 * registered when it starts load next to the files, and the bundle is published only after them.
 *
 * @param ctx - Domain context of the plugin.
 * @param io - The I/O seam.
 * @param bundle - Name of the bundle.
 * @param entry - Its manifest entry.
 * @param inflight - The running load.
 * @param reason - Why the load was started.
 */
async function runLoad(
  ctx: AssetsCtx,
  io: AssetsIo,
  bundle: string,
  entry: ManifestBundle,
  inflight: Inflight,
  reason: LoadReason
): Promise<void> {
  const assets = emptyAssets();
  // A companion added while this load runs waits for the next load of the bundle.
  const companions = [...ctx.state.companions];
  // Inline and positive: the file lines of an agent build's log (F260); a production `define` folds the guard.
  const trace =
    typeof __MOKU_GAME_AGENT__ !== "undefined" && __MOKU_GAME_AGENT__
      ? startTrace(ctx, bundle)
      : undefined;
  const { unloads } = recordOf(ctx.state, bundle);
  // What the pictures loaded as KTX2 saved, read off the run once every file landed (F273).
  let astcSavedMb = 0;

  try {
    // The companions start first: what travels with the bundle comes in parallel with its files.
    const travelling = loadCompanions(companions, bundle);
    // Every page goes up once; the files on a page wait for it and are cut out of it.
    const base = resolveBaseUrl(ctx.config.baseUrl, ctx.config.manifest);
    // The device is asked once per load: a lost and restored device may answer otherwise next time.
    const astc = io.compressed?.() === true && io.createCompressedTexture !== undefined;
    const loading: Loading = {
      io,
      bundle,
      base,
      signal: inflight.controller.signal,
      assets,
      astc,
      warnAstc: astcWarner(ctx),
      trace,
      astcSavedMb: 0
    };
    const run: Running = {
      ...loading,
      pages: startPages(loading, entry.pages ?? []),
      shared: ctx.state.shared
    };
    // Load every file in parallel; each one that settles moves the progress on.
    const progress: Progress = { bundle, loaded: 0, total: entry.files.length };
    const files = await Promise.allSettled(
      entry.files.map(file =>
        loadFile(run, file).finally(() => reportSettled(ctx, progress, run.signal))
      )
    );
    // A page no file waited for still lands before the load is published or rolled back.
    const pages = await Promise.allSettled(run.pages.values());

    noteReady(trace);
    const companionsDone = await travelling;

    // An unload or a stop is the last word, also after the last fetch, and a file that failed because of it is no
    // failure. A load only its last waiter left is done anyway: it stays for the next caller.
    if (ctx.state.io !== io || recordOf(ctx.state, bundle).unloads !== unloads) throw abortError();

    throwFirstFailure(files);
    throwFirstFailure(pages);
    throwFirstFailure(companionsDone);

    // A texture taken before a device loss is of the lost device: take the live one, or load the own copy (F302).
    const awaited = await refreshTaken(run, entry);

    // It fetched: a stop or an unload that came meanwhile is the last word, as above.
    if (awaited && (ctx.state.io !== io || recordOf(ctx.state, bundle).unloads !== unloads)) {
      throw abortError();
    }

    // The pages land on `loading`, the files on its copy `run`.
    astcSavedMb = run.astcSavedMb + loading.astcSavedMb;
  } catch (error) {
    fail(ctx, { io, bundle, inflight, companions }, assets, error);

    return;
  }

  // Before the publish: an own copy of a loaded twin goes, so the bundle is published with the shared texture (F302).
  const sharedChange = shareOwnCopies(io, ctx.state.shared, entry, assets);

  finish(ctx, bundle, entry, assets, reason, trace, entry.mb - astcSavedMb + sharedChange);
}

/**
 * Starts the one load of a bundle and records it.
 *
 * @param ctx - Domain context of the plugin.
 * @param io - The I/O seam.
 * @param bundle - Name of the bundle.
 * @param entry - Its manifest entry.
 * @param reason - Why this caller wants it.
 * @returns The running load.
 */
function begin(
  ctx: AssetsCtx,
  io: AssetsIo,
  bundle: string,
  entry: ManifestBundle,
  reason: LoadReason
): Inflight {
  const record = recordOf(ctx.state, bundle);
  const inflight: Inflight = {
    promise: Promise.resolve(),
    controller: new AbortController(),
    waiters: 0,
    missed: false,
    error: undefined
  };

  record.status = "loading";
  record.inflight = inflight;
  inflight.promise = runLoad(ctx, io, bundle, entry, inflight, reason);

  return inflight;
}

/**
 * Waits for a promise, or for the caller's own signal, whichever comes first.
 *
 * @param promise - The running load, which never rejects.
 * @param signal - The caller's signal, or `undefined` when it cannot be cancelled.
 * @returns A promise that rejects with an `AbortError` when the signal fires.
 */
function race(promise: Promise<void>, signal: AbortSignal | undefined): Promise<void> {
  if (signal === undefined) return promise;
  if (signal.aborted) return Promise.reject(abortError());

  return new Promise<void>((resolve, reject) => {
    const onAbort = (): void => reject(abortError());

    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(resolve).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

/**
 * Joins a running load as one more waiter. When the last waiter leaves while the load still runs,
 * the fetches are aborted and the bundle goes back to idle.
 *
 * @param record - Record of the bundle.
 * @param inflight - The running load.
 * @param signal - The caller's signal.
 * @throws {Error} With the caller's `AbortError`, or with the failure of the load.
 */
async function waitFor(
  record: BundleRecord,
  inflight: Inflight,
  signal: AbortSignal | undefined
): Promise<void> {
  inflight.waiters += 1;

  try {
    await race(inflight.promise, signal);
  } finally {
    inflight.waiters -= 1;

    if (inflight.waiters === 0 && record.status === "loading") inflight.controller.abort();
  }

  if (inflight.error !== undefined) throw inflight.error;
}

/**
 * Loads every file of one bundle. A second caller joins the running load instead of fetching
 * again; the reason of the event stays the reason of the caller that started it. A caller that
 * comes while an aborted load rolls back waits for that and starts the next load, or joins it.
 *
 * @param ctx - Domain context of the plugin.
 * @param bundle - Name of a bundle of the manifest.
 * @param signal - The caller's signal, or `undefined`.
 * @param reason - Why this caller wants the bundle.
 * @returns A promise that resolves when every texture of the bundle exists.
 * @throws {Error} When the manifest has no such bundle, when a file fails and on an abort.
 */
export async function loadBundle(
  ctx: AssetsCtx,
  bundle: string,
  signal: AbortSignal | undefined,
  reason: LoadReason
): Promise<void> {
  const state = ctx.state;
  const io = state.io;

  if (io === undefined) return;

  const entry = state.manifest.bundles[bundle];

  if (entry === undefined) throw unknownBundle(bundle);

  const record = recordOf(state, bundle);

  // An aborted load is nobody's to join. Wait until it is over, then look again (F287): a stop or an unload that came
  // in the meantime is the last word.
  while (record.inflight?.controller.signal.aborted === true) {
    const { unloads } = record;

    await race(record.inflight.promise, signal);

    if (state.io !== io || record.unloads !== unloads) throw abortError();
  }

  if (record.status === "loaded") {
    touch(state, record);

    return;
  }

  await waitFor(record, record.inflight ?? begin(ctx, io, bundle, entry, reason), signal);
}

/**
 * Lists the bundles of one tier, in manifest order.
 *
 * @param manifest - The parsed manifest.
 * @param tier - The tier to collect.
 * @returns The bundle names.
 */
function bundlesOfTier(manifest: Manifest, tier: Tier): string[] {
  return Object.entries(manifest.bundles)
    .filter(([, entry]) => entry.tier === tier)
    .map(([name]) => name);
}

/**
 * Reads the bundle maps a feature description carries under the key `assets`.
 *
 * @param value - What the feature put there.
 * @returns Every bundle map it brought.
 */
function bundleMapsOf(value: unknown): BundleMap[] {
  const entries = Array.isArray(value) ? value : [value];

  return entries.filter(
    (entry): entry is BundleMap =>
      typeof entry === "object" &&
      entry !== null &&
      (entry as { kind?: unknown }).kind === "bundles"
  );
}

/**
 * Warns when one bundle a feature declares disagrees with the manifest: the manifest has no such
 * bundle, carries it under another tier, or with another release (absent means `"budget"`).
 *
 * @param ctx - Domain context of the plugin.
 * @param feature - Name of the feature that declared the bundle.
 * @param name - Name of the bundle.
 * @param spec - What the feature declared for it.
 */
function checkDeclaredBundle(ctx: AssetsCtx, feature: string, name: string, spec: unknown): void {
  const entry = ctx.state.manifest.bundles[name];

  if (entry === undefined) {
    ctx.log.warn("assets: bundle is not in the manifest", {
      feature,
      bundle: name,
      fix: 'Run "bun run assets:keys".'
    });

    return;
  }

  const declared = spec as { tier?: string; release?: string } | undefined;

  if (declared?.tier !== undefined && declared.tier !== entry.tier) {
    ctx.log.warn("assets: bundle tier disagrees with the manifest", {
      feature,
      bundle: name,
      declared: declared.tier,
      manifest: entry.tier
    });
  }

  const release = declared?.release ?? "budget";
  const written = entry.release ?? "budget";

  if (release === written) return;

  ctx.log.warn("assets: bundle release disagrees with the manifest", {
    feature,
    bundle: name,
    declared: release,
    manifest: written
  });
}

/**
 * Warns once per manifest bundle of a sub-feature (a bundle with a `parent`) whose feature the app
 * did not register: its parent's door does not list it, or a raw `createApp` left it out. A
 * bundle without a parent (a flat feature, a layer) is not checked: a layer's name is no feature.
 *
 * @param ctx - Domain context of the plugin.
 */
function checkRegisteredOwners(ctx: AssetsCtx): void {
  const registered = new Set(ctx.deps.flow.features.all().map(feature => feature.name));

  for (const [bundle, entry] of Object.entries(ctx.state.manifest.bundles)) {
    if (entry.parent === undefined || registered.has(entry.feature)) continue;

    ctx.log.warn("assets: the manifest has a bundle of a feature nobody registered", {
      bundle,
      feature: entry.feature,
      parent: entry.parent,
      fix: `List it in features: [...] of "${entry.parent}".`
    });
  }
}

/**
 * Compares what the composed features declare with what the manifest carries. A disagreement is
 * one warning per bundle, never a failure: the game still runs on the manifest. A dev build also
 * names the sub-feature bundles nobody registered.
 *
 * @param ctx - Domain context of the plugin.
 */
function checkDeclaredBundles(ctx: AssetsCtx): void {
  for (const feature of ctx.deps.flow.features.all()) {
    const declared = bundleMapsOf(feature.description.assets).flatMap(bundles =>
      Object.entries(bundles.map)
    );

    for (const [name, spec] of declared) checkDeclaredBundle(ctx, feature.name, name, spec);
  }

  // Inline, not `isDev()`, and a positive branch: Bun folds this guard under a production `define`.
  if (typeof __MOKU_GAME_DEV__ !== "undefined" && __MOKU_GAME_DEV__) checkRegisteredOwners(ctx);
}

/**
 * Fetches the manifest. Headless there is no io, so the global `fetch` is used: a headless test
 * that points at a file still reads it. An agent build writes its file line.
 *
 * @param ctx - Domain context of the plugin.
 * @param url - Where the manifest lives.
 * @returns The parsed JSON.
 * @throws {Error} When the manifest is missing: not ok, or served as `text/html`.
 */
async function fetchManifest(ctx: AssetsCtx, url: string): Promise<unknown> {
  const startT =
    typeof __MOKU_GAME_AGENT__ !== "undefined" && __MOKU_GAME_AGENT__
      ? globalThis.performance.now()
      : 0;
  const controller = new AbortController();
  const io = ctx.state.io;
  const response =
    io === undefined
      ? await fetch(url, { signal: controller.signal })
      : await io.fetch(url, { signal: controller.signal });

  if (isMissing(response, url)) {
    const label = missingLabel(response.status, contentTypeOf(response));

    throw new Error(
      `[game] assets: the manifest at "${url}" could not be read (${label}).\n` +
        '  Run "bun run assets:keys" and publish the file.'
    );
  }

  const parsed: unknown = await response.json();

  // Inline and positive: a production `define` folds the guard and the line goes.
  if (typeof __MOKU_GAME_AGENT__ !== "undefined" && __MOKU_GAME_AGENT__) {
    ctx.deps.renderer.monitor.event("bundle", manifestDetail(url, startT));
  }

  return parsed;
}

/**
 * Reads the manifest into the state and builds the key index and the key list of every bundle, the `<key>#large` of
 * every picture with two drawn sizes included (one index in dev and packed).
 *
 * @param ctx - Domain context of the plugin.
 * @throws {Error} In a browser, when the manifest cannot be read.
 */
async function readManifest(ctx: AssetsCtx): Promise<void> {
  const source = ctx.config.manifest;

  if (source === undefined) return;

  try {
    const raw = typeof source === "string" ? await fetchManifest(ctx, source) : source;

    ctx.state.manifest = parseManifest(raw);
    ctx.state.bundleOfKey = indexKeys(ctx.state.manifest);
    ctx.state.keysOf = keysOfBundles(ctx.state.manifest);
    const large = indexLargeKeys(ctx.state.manifest, ctx.state.bundleOfKey, ctx.state.keysOf);

    ctx.state.largeOf = large.largeOf;
    ctx.state.standIns = large.standIns;
  } catch (error) {
    if (ctx.state.io !== undefined) throw error;

    ctx.log.warn("assets: the manifest could not be read", { error: String(error) });
  }
}

/**
 * The boot sequence of `onStart`: read the manifest, check what the features declared, await the
 * `boot` tier and start the `core` tier without awaiting it, so a loading screen can show real
 * progress by joining the same loads. An agent build marks the page `moku:assets-ready` once the `boot` tier is in:
 * the monitor's `boot:assets-ready` mark reads it.
 *
 * @param ctx - Domain context of the plugin.
 * @returns A promise that resolves once the manifest and the `boot` tier are there.
 * @throws {Error} In a browser, when the manifest or a boot bundle cannot be read.
 */
export async function bootTiers(ctx: AssetsCtx): Promise<void> {
  await readManifest(ctx);
  checkDeclaredBundles(ctx);

  await Promise.all(
    bundlesOfTier(ctx.state.manifest, "boot").map(name => loadBundle(ctx, name, undefined, "boot"))
  );

  // Inline and positive: a production `define` folds the guard (F260).
  if (typeof __MOKU_GAME_AGENT__ !== "undefined" && __MOKU_GAME_AGENT__) {
    globalThis.performance.mark("moku:assets-ready");
  }

  for (const name of bundlesOfTier(ctx.state.manifest, "core")) {
    loadBundle(ctx, name, undefined, "boot").catch(ignoreFailure);
  }
}
