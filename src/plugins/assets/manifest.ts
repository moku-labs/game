/**
 * @file assets plugin — the manifest: parsing, the key index and the URL of a file. Pure
 * functions over plain JSON, so the scanner, the packer, the plugin and the editor read the same
 * contract. Version 1 (dev, loose files) and version 2 (packed, atlas pages) go through one path.
 */
import type {
  AssetKind,
  AtlasFrame,
  AtlasPage,
  CreateTextureOptions,
  FontPage,
  Manifest,
  ManifestBundle,
  ManifestFile,
  NineSlice,
  Tier
} from "./types";

const TIERS: readonly string[] = ["boot", "core", "scene", "feature", "lazy"];

/** The bytes of one megabyte. */
const BYTES_PER_MB = 1_048_576;

/** The bytes one pixel of one mip level takes in GPU memory: RGBA. */
const BYTES_PER_PIXEL = 4;

/** Megabytes are kept to three decimals: a value is rounded to a whole number of these parts. */
const PARTS_PER_MB = 1000;

/** A twin id of a packed manifest (F302): 32 lower-case hex chars (128 bits). */
const TWIN = /^[\da-f]{32}$/;

/**
 * The suffix of the bundle the scan generates for the large copies of a bundle's pictures with two drawn sizes:
 * `board` gets `board@large`. Its twin is `LARGE_BUNDLE` of `scan/keys.ts`, which the build side reads (the scanner
 * is node-only): a change edits both.
 */
export const LARGE_BUNDLE = "@large";

/**
 * The suffix of the internal key of a large copy: `board.items.bow#large`. Its twin is `LARGE_KEY` of `scan/keys.ts`:
 * a change edits both.
 */
export const LARGE_KEY = "#large";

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
 * Creates the manifest of a game that brought none: version 1, no bundles.
 *
 * @returns An empty manifest.
 * @example
 * ```ts
 * emptyManifest(); // { version: 1, bundles: {} }
 * ```
 */
export function emptyManifest(): Manifest {
  return { version: 1, bundles: {} };
}

/**
 * Tells whether a value is a plain object.
 *
 * @param value - Anything that came out of JSON.
 * @returns True for an object that is not an array.
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Reads one number of a JSON object.
 *
 * @param source - The object to read.
 * @param key - Name of the field.
 * @returns The number, or `0` when the field is missing or not finite.
 * @example
 * ```ts
 * numberAt({ mb: 0.125 }, "mb"); // 0.125
 * ```
 */
function numberAt(source: Record<string, unknown>, key: string): number {
  const value = source[key];

  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/**
 * Reads one string of a JSON object.
 *
 * @param source - The object to read.
 * @param key - Name of the field.
 * @returns The string, or `""` when the field is missing or not a string.
 * @example
 * ```ts
 * stringAt({ key: "ui.panel" }, "key"); // "ui.panel"
 * ```
 */
function stringAt(source: Record<string, unknown>, key: string): string {
  const value = source[key];

  return typeof value === "string" ? value : "";
}

/**
 * Reads the optional nine-slice metadata of a file.
 *
 * @param value - What the `nine` field carried.
 * @returns The four borders, or `undefined`.
 */
function parseNine(value: unknown): NineSlice | undefined {
  if (!isRecord(value)) return undefined;

  return {
    left: numberAt(value, "left"),
    top: numberAt(value, "top"),
    right: numberAt(value, "right"),
    bottom: numberAt(value, "bottom")
  };
}

/**
 * Reads a value that must be a finite number of 0 or more.
 *
 * @param value - Anything that came out of JSON.
 * @returns The number, or `undefined` for anything else, a missing field included.
 * @example
 * ```ts
 * sizeAt(0); // 0
 * ```
 */
function sizeAt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/**
 * Reads the trim fields of an atlas frame (F198): `offsetX`, `offsetY`, `origWidth` and `origHeight`.
 * Each must be a finite number of 0 or more; `numberAt` is not used, because it turns a missing field
 * into 0 and 0 is a legal offset. The four are kept together or not at all: a frame that lost one is
 * the whole image, as every older manifest says.
 *
 * @param value - The `atlas` object.
 * @returns The four fields, or `undefined` when any of them is missing or not such a number.
 */
function parseTrim(
  value: Record<string, unknown>
): Pick<AtlasFrame, "offsetX" | "offsetY" | "origWidth" | "origHeight"> | undefined {
  const offsetX = sizeAt(value.offsetX);
  const offsetY = sizeAt(value.offsetY);
  const origWidth = sizeAt(value.origWidth);
  const origHeight = sizeAt(value.origHeight);

  if (
    offsetX === undefined ||
    offsetY === undefined ||
    origWidth === undefined ||
    origHeight === undefined
  ) {
    return undefined;
  }

  return { offsetX, offsetY, origWidth, origHeight };
}

/**
 * Reads a value that must be a whole number above 0.
 *
 * @param value - Anything that came out of JSON.
 * @returns The number, or `undefined` for anything else, a missing field included.
 * @example
 * ```ts
 * wholeAt(1600); // 1600
 * ```
 */
function wholeAt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;
}

/**
 * Reads the source size of a shrunk frame: `sourceWidth` and `sourceHeight`, what the frame holds
 * in source px. Read as the trim is read, both or neither: a frame that lost one, carries a value
 * that is not a whole number above 0, or holds less than its own size is read as not shrunk.
 *
 * @param value - The `atlas` object.
 * @param width - Width of the frame on the page.
 * @param height - Height of the frame on the page.
 * @returns The two fields, or `undefined`.
 */
function parseSourceSize(
  value: Record<string, unknown>,
  width: number,
  height: number
): Pick<AtlasFrame, "sourceWidth" | "sourceHeight"> | undefined {
  const sourceWidth = wholeAt(value.sourceWidth);
  const sourceHeight = wholeAt(value.sourceHeight);

  if (sourceWidth === undefined || sourceHeight === undefined) return undefined;
  if (sourceWidth < width || sourceHeight < height) return undefined;

  return { sourceWidth, sourceHeight };
}

/**
 * Reads the atlas placement of a packed file.
 *
 * @param value - What the `atlas` field carried.
 * @returns The frame, with its trim fields when it has all four and its source size when it has
 *   both, or `undefined`.
 */
function parseAtlas(value: unknown): AtlasFrame | undefined {
  if (!isRecord(value)) return undefined;

  const width = numberAt(value, "width");
  const height = numberAt(value, "height");

  return {
    page: stringAt(value, "page"),
    x: numberAt(value, "x"),
    y: numberAt(value, "y"),
    width,
    height,
    ...parseTrim(value),
    ...parseSourceSize(value, width, height)
  };
}

/**
 * Reads the kind of a file. Only `font` and `audio` are recorded: a texture is the default and
 * says nothing, which is why a manifest written before fonts and audio still loads.
 *
 * @param value - What the `kind` field carried.
 * @returns The kind, or `undefined` for a texture and for anything unknown.
 */
function parseKind(value: unknown): AssetKind | undefined {
  return value === "font" || value === "audio" ? value : undefined;
}

/**
 * Reads the page images a font file names.
 *
 * @param value - What the `pages` field carried.
 * @returns The pages in the order the font declares them, or `undefined`.
 */
function parseFontPages(value: unknown): readonly FontPage[] | undefined {
  if (!Array.isArray(value)) return undefined;

  return value
    .filter(entry => isRecord(entry))
    .map(entry => ({
      path: stringAt(entry, "path"),
      width: numberAt(entry, "width"),
      height: numberAt(entry, "height"),
      mb: numberAt(entry, "mb")
    }));
}

/**
 * Reads the atlas pages of a packed bundle, sorted by id.
 *
 * @param value - What the `pages` field of the bundle carried.
 * @returns The pages, or `undefined` for a bundle with no `pages` array.
 */
function parseAtlasPages(value: unknown): readonly AtlasPage[] | undefined {
  if (!Array.isArray(value)) return undefined;

  return value
    .filter(entry => isRecord(entry))
    .map(entry => {
      const astc = parseAstc(entry.astc);

      return {
        id: stringAt(entry, "id"),
        path: stringAt(entry, "path"),
        width: numberAt(entry, "width"),
        height: numberAt(entry, "height"),
        mb: numberAt(entry, "mb"),
        ...(typeof astc === "object" ? { astc } : {})
      };
    })
    .toSorted((left, right) => left.id.localeCompare(right.id));
}

/**
 * Reads the drawn size of a texture.
 *
 * @param value - What the `drawn` field carried.
 * @returns The size in units, or `undefined` for anything but a finite number above 0.
 * @example
 * ```ts
 * drawnAt(56); // 56
 * ```
 */
function drawnAt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

/**
 * Reads the large size of a picture with two drawn sizes: a size `drawnAt` takes that is above `drawn`.
 *
 * @param value - What the `drawnLarge` field carried.
 * @param drawn - The small size the entry kept, if any.
 * @returns The large size, or `undefined` without `drawn` and for anything at or under it.
 * @example
 * ```ts
 * drawnLargeAt(128, 42); // 128
 * ```
 */
function drawnLargeAt(value: unknown, drawn: number | undefined): number | undefined {
  const large = drawnAt(value);

  return drawn !== undefined && large !== undefined && large > drawn ? large : undefined;
}

/**
 * Reads the ASTC part of a file: `true` (the scan marked it), or the KTX2 of a pack with a string `path`, a finite
 * `mb` of 0 or more and a whole `width` and `height` above 0. Anything else is dropped, so the file loads its WebP.
 *
 * @param value - What the `astc` field carried.
 * @returns The mark or the object, or `undefined`.
 */
function parseAstc(value: unknown): ManifestFile["astc"] {
  if (value === true) return true;
  if (!isRecord(value) || typeof value.path !== "string") return undefined;

  const mb = sizeAt(value.mb);
  const width = wholeAt(value.width);
  const height = wholeAt(value.height);

  if (mb === undefined || width === undefined || height === undefined) return undefined;

  return { path: value.path, mb, width, height };
}

/**
 * Reads the twin id of a file (F302): kept only in a packed manifest and only as 32 lower-case hex chars, so a
 * malformed id or one in a dev manifest never makes two pictures share a texture.
 *
 * @param value - What the `twin` field carried.
 * @param version - The version of the manifest.
 * @returns The id, or `undefined`.
 * @example
 * ```ts
 * twinAt("4e1c09b7a24e1c09b7a24e1c09b7a24e", 2); // "4e1c09b7a24e1c09b7a24e1c09b7a24e"
 * twinAt("4e1c09b7a2", 2); // undefined
 * ```
 */
function twinAt(value: unknown, version: Manifest["version"]): string | undefined {
  return version === 2 && typeof value === "string" && TWIN.test(value) ? value : undefined;
}

/**
 * Reads one file entry. Unknown fields are dropped. A `path` that is not a string is absent, as on
 * a texture packed in an atlas. `mips` is kept only when it is `true`. `astc` is kept only as
 * `parseAstc` reads it. `drawn` is kept only when it is a number above 0. `drawnLarge` is kept only
 * when it is a number above `drawn`. `twin` is kept only as `twinAt` reads it.
 *
 * @param raw - One element of the `files` array.
 * @param version - The version of the manifest.
 * @returns The file, or `undefined` when the element is not an object.
 */
function parseFile(raw: unknown, version: Manifest["version"]): ManifestFile | undefined {
  if (!isRecord(raw)) return undefined;

  const kind = parseKind(raw.kind);
  const pages = parseFontPages(raw.pages);
  const nine = parseNine(raw.nine);
  const atlas = parseAtlas(raw.atlas);
  const drawn = drawnAt(raw.drawn);
  const drawnLarge = drawnLargeAt(raw.drawnLarge, drawn);
  const astc = parseAstc(raw.astc);
  const twin = twinAt(raw.twin, version);
  const path = typeof raw.path === "string" ? raw.path : undefined;

  return {
    key: stringAt(raw, "key"),
    ...(path === undefined ? {} : { path }),
    width: numberAt(raw, "width"),
    height: numberAt(raw, "height"),
    mb: numberAt(raw, "mb"),
    ...(raw.mips === true ? { mips: true } : {}),
    ...(astc === undefined ? {} : { astc }),
    ...(twin === undefined ? {} : { twin }),
    ...(kind === undefined ? {} : { kind }),
    ...(pages === undefined ? {} : { pages }),
    ...(nine === undefined ? {} : { nine }),
    ...(drawn === undefined ? {} : { drawn }),
    ...(drawnLarge === undefined ? {} : { drawnLarge }),
    ...(atlas === undefined ? {} : { atlas })
  };
}

/**
 * Tells what one file of a bundle is. A file that names no kind is a texture, so a manifest of
 * an older game reads the same way.
 *
 * @param file - One file of a bundle.
 * @returns The kind of the file.
 * @example
 * ```ts
 * kindOf({ key: "ui.panel", path: "p.png", width: 8, height: 8, mb: 0 }); // "texture"
 * ```
 */
export function kindOf(file: ManifestFile): AssetKind {
  return file.kind ?? "texture";
}

/**
 * Reads the tier of a bundle.
 *
 * @param name - Bundle name, for the message.
 * @param value - What the `tier` field carried.
 * @returns The tier.
 * @throws {Error} When the tier is not one of the five.
 */
function parseTier(name: string, value: unknown): Tier {
  if (typeof value === "string" && TIERS.includes(value)) return value as Tier;

  throw new Error(
    `[game] assets: bundle "${name}" has the unknown tier "${String(value)}".\n` +
      `  Use one of ${TIERS.join(", ")}.`
  );
}

/**
 * Reads one optional string field of a JSON object: an empty string counts as absent.
 *
 * @param source - The object to read.
 * @param key - Name of the field.
 * @returns The string, or `undefined`.
 * @example
 * ```ts
 * textAt({ dir: "features/episodes/ep01" }, "dir"); // "features/episodes/ep01"
 * ```
 */
function textAt(source: Record<string, unknown>, key: string): string | undefined {
  const value = source[key];

  return typeof value === "string" && value !== "" ? value : undefined;
}

/**
 * Reads one bundle entry, with its pages sorted by id and its files sorted by key. `parent` and
 * `dir` are kept when they are non-empty strings, `release` only when it is `"leave"`: any other
 * value reads as absent, the default `"budget"`.
 *
 * @param name - Bundle name.
 * @param raw - What the manifest carried under that name.
 * @param version - The version of the manifest.
 * @returns The bundle.
 * @throws {Error} When the entry is not an object or its tier is unknown.
 */
function parseBundle(name: string, raw: unknown, version: Manifest["version"]): ManifestBundle {
  if (!isRecord(raw)) {
    throw new Error(
      `[game] assets: bundle "${name}" of the manifest is not an object.\n` +
        `  Rebuild the manifest with "bun run assets:keys".`
    );
  }

  const files = (Array.isArray(raw.files) ? raw.files : [])
    .map(entry => parseFile(entry, version))
    .filter((file): file is ManifestFile => file !== undefined)
    .toSorted((left, right) => left.key.localeCompare(right.key));

  const pages = parseAtlasPages(raw.pages);
  const parent = textAt(raw, "parent");
  const dir = textAt(raw, "dir");

  return {
    feature: stringAt(raw, "feature"),
    ...(parent === undefined ? {} : { parent }),
    ...(dir === undefined ? {} : { dir }),
    tier: parseTier(name, raw.tier),
    ...(raw.release === "leave" ? { release: "leave" } : {}),
    mb: numberAt(raw, "mb"),
    ...(pages === undefined ? {} : { pages }),
    files
  };
}

/**
 * Reads the version of a manifest: `1` from the scanner, `2` from the packer.
 *
 * @param value - What the `version` field carried.
 * @returns The version.
 * @throws {Error} When it is neither.
 */
function parseVersion(value: unknown): Manifest["version"] {
  if (value === 1 || value === 2) return value;

  throw new Error(
    `[game] assets: manifest version ${String(value)} is not supported (expected 1 or 2).\n` +
      `  Rebuild the manifest with "bun run assets:keys".`
  );
}

/**
 * Reads a manifest as the scanner (version 1) or the packer (version 2) wrote it. Bundles come
 * out sorted by name, pages by id and files by key, unknown fields are ignored and any other
 * version is refused.
 *
 * @param raw - The parsed JSON, or the inline manifest of a test.
 * @returns The manifest.
 * @throws {Error} When the value is not a manifest, its version is not 1 or 2, or a tier is unknown.
 * @example
 * ```ts
 * parseManifest({ version: 2, bundles: {} }); // { version: 2, bundles: {} }
 * ```
 */
export function parseManifest(raw: unknown): Manifest {
  if (!isRecord(raw)) {
    throw new Error(
      "[game] assets: the manifest is not an object.\n" +
        '  Point "manifest" at a manifest.json, or pass the parsed object.'
    );
  }

  const version = parseVersion(raw.version);
  const source = isRecord(raw.bundles) ? raw.bundles : {};
  const bundles: Record<string, ManifestBundle> = {};

  for (const name of Object.keys(source).toSorted((left, right) => left.localeCompare(right))) {
    bundles[name] = parseBundle(name, source[name], version);
  }

  return { version, bundles };
}

/**
 * Builds the asset key index: which bundle carries which key.
 *
 * @param manifest - The parsed manifest.
 * @returns Asset key to bundle name.
 * @example
 * ```ts
 * const index = indexKeys(parseManifest(json));
 * index.get("ui.panel"); // "ui"
 * ```
 */
export function indexKeys(manifest: Manifest): Map<string, string> {
  const index = emptyMap<string, string>();

  for (const [name, bundle] of Object.entries(manifest.bundles)) {
    for (const file of bundle.files) index.set(file.key, name);
  }

  return index;
}

/**
 * Builds the key list of every bundle, each list frozen: what the budget asks `renderer` about and what an unload
 * invalidates, read once here instead of a `files.map` per call.
 *
 * @param manifest - The parsed manifest.
 * @returns Bundle name to its asset keys, in manifest order.
 * @example
 * ```ts
 * keysOfBundles(parseManifest(json)).get("ui"); // ["ui.button.primary", "ui.panel"]
 * ```
 */
export function keysOfBundles(manifest: Manifest): Map<string, readonly string[]> {
  const keys = emptyMap<string, readonly string[]>();

  for (const [name, bundle] of Object.entries(manifest.bundles)) {
    keys.set(name, Object.freeze(bundle.files.map(file => file.key)));
  }

  return keys;
}

/** The base bundle of a `<bundle>@large` and the keys whose large copies it holds (F262). */
export type StandIns = { base: string; keys: readonly string[] };

/**
 * Lists the large copies of one bundle the index does not know yet, and adds each to the index under `home`. Every
 * picture with two sizes goes into `largeOf`, also one whose large copy the manifest lists.
 *
 * @param bundle - One bundle of the manifest.
 * @param index - The key index, written into.
 * @param largeOf - Key to the key of its large copy, written into.
 * @param home - The name of the bundle's `@large` bundle.
 * @returns The keys it added, in manifest order.
 */
function addLargeCopies(
  bundle: ManifestBundle,
  index: Map<string, string>,
  largeOf: Map<string, string>,
  home: string
): string[] {
  const added: string[] = [];

  for (const file of bundle.files) {
    if (file.drawnLarge === undefined) continue;

    const key = `${file.key}${LARGE_KEY}`;

    largeOf.set(file.key, key);
    if (index.has(key)) continue;

    index.set(key, home);
    added.push(key);
  }

  return added;
}

/**
 * Gives the large copy of every picture with two drawn sizes a place in the key index and in the key list of its
 * `<bundle>@large`, also when the manifest lists no `<key>#large` entry (a dev manifest serves the sources, so its
 * `@large` bundles have no files): `used()` and the `"leave"` release then read one index in dev and packed. A copy
 * the manifest lists keeps its entry; a bundle whose `@large` bundle the manifest lacks adds nothing. The keys are
 * built here, once per manifest, and so is the map from each key to its large copy's key, which a miss of a key whose
 * base bundle is not loaded reads (F262).
 *
 * @param manifest - The parsed manifest.
 * @param index - The key index of `indexKeys`, written into.
 * @param keys - The key lists of `keysOfBundles`, written into.
 * @returns `largeOf`, each key of a picture with two sizes to `<key>#large`, and `standIns`, each `<bundle>@large` to
 *   its base bundle and the keys its copies stand in for while that bundle is not loaded.
 */
export function indexLargeKeys(
  manifest: Manifest,
  index: Map<string, string>,
  keys: Map<string, readonly string[]>
): { largeOf: Map<string, string>; standIns: Map<string, StandIns> } {
  const largeOf = emptyMap<string, string>();
  const standIns = emptyMap<string, StandIns>();

  for (const [name, bundle] of Object.entries(manifest.bundles)) {
    const home = `${name}${LARGE_BUNDLE}`;

    if (manifest.bundles[home] === undefined) continue;

    const added = addLargeCopies(bundle, index, largeOf, home);
    const paired = bundle.files.filter(file => file.drawnLarge !== undefined).map(file => file.key);

    if (added.length > 0) keys.set(home, Object.freeze([...(keys.get(home) ?? []), ...added]));
    if (paired.length > 0) standIns.set(home, { base: name, keys: Object.freeze(paired) });
  }

  return { largeOf, standIns };
}

/**
 * Works out the prefix of every file URL: the configured one, the folder of the manifest URL, or
 * the site root for an inline manifest.
 *
 * @param baseUrl - What the config carried.
 * @param source - What the config named as the manifest.
 * @returns The prefix, always ending in a slash.
 * @example
 * ```ts
 * resolveBaseUrl(undefined, "/assets/manifest.json"); // "/assets/"
 * ```
 */
export function resolveBaseUrl(
  baseUrl: string | undefined,
  source: string | Manifest | undefined
): string {
  if (baseUrl !== undefined) return baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;

  if (typeof source === "string") {
    const cut = source.lastIndexOf("/");

    return cut === -1 ? "/" : source.slice(0, cut + 1);
  }

  return "/";
}

/**
 * Joins the prefix and the POSIX path of a file.
 *
 * @param base - The prefix, ending in a slash.
 * @param path - The path of the file: relative to the scan root in a dev manifest, to the pack
 *   folder in a packed one.
 * @returns The URL to fetch.
 * @example
 * ```ts
 * fileUrl("/assets/", "features/ui/assets/panel.png"); // "/assets/features/ui/assets/panel.png"
 * ```
 */
export function fileUrl(base: string, path: string): string {
  return `${base}${path.startsWith("/") ? path.slice(1) : path}`;
}

/**
 * Counts the pixels of an image on the GPU: one level, or with `mips` every level of the full
 * chain Pixi builds once `autoGenerateMipmaps` is set (`floor(log2(max(width, height))) + 1`
 * levels, each side halved and floored, never below 1 px), the sum `renderer/host/readback.ts`
 * counts too.
 *
 * @param width - Width of the image in pixels.
 * @param height - Height of the image in pixels.
 * @param mips - True for the full mip chain.
 * @returns The pixels of every level.
 * @example
 * ```ts
 * chainPixels(4, 4, true); // 21: 16 + 4 + 1
 * ```
 */
function chainPixels(width: number, height: number, mips: boolean): number {
  if (!mips) return width * height;

  const levels = Math.floor(Math.log2(Math.max(width, height))) + 1;
  let pixels = 0;
  let levelWidth = width;
  let levelHeight = height;

  for (let level = 0; level < levels; level += 1) {
    pixels += levelWidth * levelHeight;
    levelWidth = Math.max(1, Math.floor(levelWidth / 2));
    levelHeight = Math.max(1, Math.floor(levelHeight / 2));
  }

  return pixels;
}

/**
 * Works out what an image costs in texture memory: `width × height × 4` bytes as megabytes,
 * every level of its mip chain with `mips`, rounded to 3 decimals. It is the number the scanner
 * writes for a texture and for a font page; the dev hot swap writes it again for a file that came
 * back with another size. Its twin is `textureMb` of `scan/image-size.ts`, which the build side
 * reads: a change edits both.
 *
 * @param width - Width of the image in pixels.
 * @param height - Height of the image in pixels.
 * @param mips - True for a texture uploaded with its full mip chain.
 * @returns The megabytes.
 * @example
 * ```ts
 * textureMb(256, 128); // 0.125
 * textureMb(256, 128, true); // 0.167
 * ```
 */
export function textureMb(width: number, height: number, mips = false): number {
  const bytes = chainPixels(width, height, mips) * BYTES_PER_PIXEL;

  return Math.round((bytes / BYTES_PER_MB) * PARTS_PER_MB) / PARTS_PER_MB;
}

/**
 * Adds up megabytes, rounded to 3 decimals: the pages of a font give the font, the files and the
 * atlas pages of a bundle give the bundle.
 *
 * @param parts - The records to add up.
 * @returns The sum.
 * @example
 * ```ts
 * sumMb([{ mb: 0.125 }, { mb: 0.063 }, { mb: 0.021 }]); // 0.209
 * ```
 */
export function sumMb(parts: readonly { mb: number }[]): number {
  let total = 0;

  for (const part of parts) total += part.mb;

  return Math.round(total * PARTS_PER_MB) / PARTS_PER_MB;
}

/**
 * Tells whether the code runs in a dev build: the dev warning of the drawn size lives only there, so its input is
 * passed only there too. The bundler replaces `__MOKU_GAME_DEV__` with a literal at build time, so in a release
 * bundle the branch on this function is dead code and leaves the bundle.
 *
 * @returns True with `__MOKU_GAME_DEV__`.
 */
function isDevelopmentBuild(): boolean {
  return typeof __MOKU_GAME_DEV__ !== "undefined" && __MOKU_GAME_DEV__;
}

/**
 * Reads the two sizes of a picture with a large copy, as `CreateTextureOptions.pair` takes them: the small size and
 * the key of the large copy, built here, once per load of the file.
 *
 * @param file - One file of a bundle.
 * @returns The pair, or `undefined` for a file without `drawnLarge`.
 * @example
 * ```ts
 * pairOf({ key: "board.items.bow", width: 192, height: 192, mb: 0, drawn: 42, drawnLarge: 128 });
 * // { small: 42, large: "board.items.bow#large" }
 * ```
 */
function pairOf(file: ManifestFile): CreateTextureOptions["pair"] {
  if (file.drawn === undefined || file.drawnLarge === undefined) return undefined;

  return { small: file.drawn, large: `${file.key}${LARGE_KEY}` };
}

/**
 * Turns the metadata of a file packed in an atlas into the options `renderer.sync.textures.slice` takes: its
 * nine-slice borders, in a dev build its drawn size, and in every build the `pair` of a picture with two drawn sizes.
 *
 * @param file - One file of a bundle.
 * @returns The options, or `undefined` for a plain file.
 * @example
 * ```ts
 * sliceOptionsOf({ key: "ui.panel", width: 256, height: 128, mb: 0,
 *   nine: { left: 48, top: 48, right: 48, bottom: 48 } }); // { nine: [48, 48, 48, 48] }
 * ```
 */
export function sliceOptionsOf(file: ManifestFile): CreateTextureOptions | undefined {
  const nine = file.nine;
  const drawn = isDevelopmentBuild() ? file.drawn : undefined;
  const pair = pairOf(file);

  if (nine === undefined && drawn === undefined && pair === undefined) return undefined;

  return {
    ...(nine === undefined
      ? {}
      : { nine: [nine.left, nine.top, nine.right, nine.bottom] as const }),
    ...(drawn === undefined ? {} : { drawn }),
    ...(pair === undefined ? {} : { pair })
  };
}

/**
 * Turns the metadata of a loose texture into the options of a source the dev server serves: its nine-slice borders,
 * whether it carries mipmaps, in a dev build its drawn size, and the `pair` of a picture with two drawn sizes. No
 * `size`: dev serves the sources, never shrunk, and a file the artist saved at another size must answer the new image (the hot swap of `swap.ts` loads through this).
 *
 * @param file - One file of a bundle.
 * @returns The options.
 * @example
 * ```ts
 * sourceOptionsOf({ key: "ep01.items.cup", path: "p.png", width: 336, height: 288, mb: 0.492, mips: true });
 * // { mips: true }
 * ```
 */
export function sourceOptionsOf(file: ManifestFile): CreateTextureOptions {
  return {
    ...sliceOptionsOf(file),
    ...(file.mips === true ? { mips: true as const } : {})
  };
}

/**
 * Turns the metadata of a loose texture into the options `io.createTexture` takes: `sourceOptionsOf` plus the size it
 * answers, which is its source size whatever size the pack wrote the image at.
 *
 * @param file - One file of a bundle.
 * @returns The options.
 * @example
 * ```ts
 * textureOptionsOf({ key: "ep01.items.cup", path: "p.png", width: 336, height: 288, mb: 0.492, mips: true });
 * // { mips: true, size: { width: 336, height: 288 } }
 * ```
 */
export function textureOptionsOf(file: ManifestFile): CreateTextureOptions {
  return { ...sourceOptionsOf(file), size: { width: file.width, height: file.height } };
}
