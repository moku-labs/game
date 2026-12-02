/**
 * @file assets packer, build time — the content-hash cache. One entry per atlas group and per
 * encoded loose texture, keyed by everything that decides its bytes: the format of the entry, the
 * versions of `sharp` and `maxrects-packer`, the packing constants (the page size, the loose
 * side, the trim margin) and the members (key, SHA-256 of the source, nine, the scale it is
 * packed at). A hit replays the frames, with their trim and source size, and the encoded bytes:
 * no decode, no encode. A marked picture's KTX2 has an entry of its own, kind `"astc"`, keyed by the
 * versions of `sharp` and the ASTC encoder, the preset, the block, the chain, the scale and its source.
 * The compressed pages of a group are kept under kind `"cells"`, their KTX2 with the edge errors of their frames under
 * `"astc-cells"`, and the edge errors of a group's WebP in `<group>.edges.json`.
 * Entries are content-addressed, so the cache is never pruned.
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { NineSlice } from "../../types";
import { ASTC_BLOCK, ASTC_PRESET } from "./astc";
import { WEBP_ALPHA_QUALITY, WEBP_QUALITY } from "./encode";
import { LOOSE_SIDE } from "./groups";
import { BORDER, EXTRUDE, type LayoutFrame, PACKER_SIZE, PADDING, PAGE_SIZE } from "./layout";
import { SCALE_PARTS } from "./shrink";
import { TRIM_MARGIN } from "./trim";

/** The cache folder under the working directory. */
export const CACHE_FOLDER = path.join("node_modules", ".cache", "moku-game-pack");

/** Changes when the shape of an entry changes, so an old entry is never read as a new one. */
const FORMAT = "pack-4";

/**
 * The optional fields of a frame: where a trimmed texture lay in its original, and what a shrunk
 * one holds in source px.
 */
const TRIM_FIELDS = [
  "offsetX",
  "offsetY",
  "origWidth",
  "origHeight",
  "sourceWidth",
  "sourceHeight"
] as const;

/**
 * One member of a cache entry: a texture by its key, the hash of its source, its borders and the
 * scale it is packed at (absent: 1). The scale is keyed, not the target size: two scales can give
 * one target and still cut another margin.
 */
export type CacheMember = {
  key: string;
  source: string;
  nine: NineSlice | undefined;
  scale?: number;
};

/** What one cache key is computed from. */
export type CacheKeyInput = {
  /** `atlas` for the pages of a group, `cells` for its compressed pages, `loose` for one encoded loose texture. */
  kind: "atlas" | "cells" | "loose";
  /** The version of `sharp` that encodes. */
  sharp: string;
  /** The members, in any order. */
  members: readonly CacheMember[];
};

/** One encoded image of an entry: a page with its frames, or a loose texture with none. */
export type CachedImage = {
  width: number;
  height: number;
  frames: readonly LayoutFrame[];
  bytes: Uint8Array;
};

/** The JSON file of an entry: every image without its bytes. */
type EntryFile = { images: Array<Omit<CachedImage, "bytes">> };

/**
 * Hashes bytes into the hex SHA-256 the cache keys and members use.
 *
 * @param bytes - Anything.
 * @returns 64 lowercase hex characters.
 * @example
 * ```ts
 * sha256(new TextEncoder().encode("abc")).slice(0, 10); // "ba7816bf8f"
 * ```
 */
export function sha256(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * Reads the version of `maxrects-packer` that is installed: its layout decides the frames, so a
 * new version is a new cache.
 *
 * @returns The version from its `package.json`.
 */
function packerVersion(): string {
  // `getBuiltinModule`, not an import of `node:module`: the bundler moves that import into the
  // runtime chunk every browser chunk shares.
  const { createRequire } = process.getBuiltinModule("node:module");
  const manifest = createRequire(import.meta.url)("maxrects-packer/package.json") as {
    version?: unknown;
  };

  return typeof manifest.version === "string" ? manifest.version : "unknown";
}

/**
 * Computes the cache key of one entry from everything that decides its bytes.
 *
 * @param input - The kind, the encoder version and the members.
 * @returns The key: 64 hex characters, also the file name of the entry.
 * @example
 * ```ts
 * cacheKey({ kind: "loose", sharp: "0.34.5", members: [] }).length; // 64, the same key on every run
 * ```
 */
export function cacheKey(input: CacheKeyInput): string {
  const members = input.members
    .toSorted((left, right) => left.key.localeCompare(right.key))
    .map(member => [
      member.key,
      member.source,
      member.nine === undefined
        ? undefined
        : [member.nine.left, member.nine.top, member.nine.right, member.nine.bottom],
      Math.round((member.scale ?? 1) * SCALE_PARTS) / SCALE_PARTS
    ]);

  return sha256(
    JSON.stringify({
      format: FORMAT,
      kind: input.kind,
      sharp: input.sharp,
      packer: packerVersion(),
      pageSize: PAGE_SIZE,
      packerSize: PACKER_SIZE,
      looseSide: LOOSE_SIDE,
      trimMargin: TRIM_MARGIN,
      border: BORDER,
      padding: PADDING,
      extrude: EXTRUDE,
      quality: WEBP_QUALITY,
      alphaQuality: WEBP_ALPHA_QUALITY,
      members
    })
  );
}

/**
 * Tells whether a value read from an entry file is one frame: a key and four numbers, and the four
 * trim numbers of a trimmed texture and the two source sizes of a shrunk one when they are there.
 *
 * @param value - Anything the JSON carried.
 * @returns True for a frame.
 */
function isFrame(value: unknown): value is LayoutFrame {
  if (typeof value !== "object" || value === null) return false;

  const frame = value as Record<string, unknown>;

  return (
    typeof frame.key === "string" &&
    ["x", "y", "width", "height"].every(field => typeof frame[field] === "number") &&
    TRIM_FIELDS.every(field => frame[field] === undefined || typeof frame[field] === "number")
  );
}

/**
 * Reads the JSON file of an entry. A file that is missing, broken or of another shape is a miss.
 *
 * @param file - Path of the JSON file.
 * @returns The images without their bytes, or `undefined`.
 */
async function readEntryFile(file: string): Promise<EntryFile["images"] | undefined> {
  try {
    const parsed = JSON.parse(await readFile(file, "utf8")) as { images?: unknown };

    if (!Array.isArray(parsed.images)) return undefined;

    const images = parsed.images as Array<Record<string, unknown>>;
    const valid = images.every(
      image =>
        typeof image.width === "number" &&
        typeof image.height === "number" &&
        Array.isArray(image.frames) &&
        image.frames.every(frame => isFrame(frame))
    );

    return valid ? (images as EntryFile["images"]) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Reads one entry of the cache.
 *
 * @param folder - The cache folder, or `false` when the cache is off.
 * @param key - The cache key of the entry.
 * @returns The images with their bytes, or `undefined` on a miss.
 */
export async function readCache(
  folder: string | false,
  key: string
): Promise<CachedImage[] | undefined> {
  if (folder === false) return undefined;

  const images = await readEntryFile(path.join(folder, `${key}.json`));

  if (images === undefined) return undefined;

  try {
    return await Promise.all(
      images.map(async (image, index) => ({
        ...image,
        bytes: new Uint8Array(await readFile(path.join(folder, `${key}-${index}.webp`)))
      }))
    );
  } catch {
    return undefined;
  }
}

/**
 * Writes one entry of the cache: the bytes of every image first, the JSON file last, so a run
 * that stops half way leaves a miss, never a broken hit.
 *
 * @param folder - The cache folder, or `false` when the cache is off.
 * @param key - The cache key of the entry.
 * @param images - The encoded images and their frames.
 */
export async function writeCache(
  folder: string | false,
  key: string,
  images: readonly CachedImage[]
): Promise<void> {
  if (folder === false) return;

  await mkdir(folder, { recursive: true });

  for (const [index, image] of images.entries()) {
    await writeFile(path.join(folder, `${key}-${index}.webp`), image.bytes);
  }

  const entry: EntryFile = {
    images: images.map(({ width, height, frames }) => ({ width, height, frames }))
  };

  await writeFile(path.join(folder, `${key}.json`), JSON.stringify(entry));
}

/** What the cache key of one marked picture's KTX2 is computed from. */
export type AstcKeyInput = {
  /** The version of `sharp` that decodes, resizes and writes the level PNGs. */
  sharp: string;
  /** The version of the ASTC encoder. */
  encoder: string;
  /** Whether the KTX2 holds the full chain. */
  mips: boolean;
  /** The drawn-size scale of the picture, 1 when it is not shrunk. */
  scale: number;
  /** The asset key of the picture. */
  key: string;
  /** SHA-256 of its source bytes. */
  source: string;
};

/** The JSON file of an ASTC entry: the padded size, the content size and the byte length of each level. */
export type AstcEntry = {
  width: number;
  height: number;
  contentWidth: number;
  contentHeight: number;
  levels: number[];
  /** The edge error of the frames of a compressed atlas page; absent for a marked picture. */
  frames?: Array<{ key: string; edge: number }>;
};

/**
 * Computes the cache key of one marked picture's KTX2 (P8). Its own kind, `"astc"`, with the same `FORMAT`: every key
 * of an unmarked picture stays what it was.
 *
 * @param input - The versions, the chain, the scale and the member.
 * @returns The key: 64 hex characters, also the file name of the entry.
 * @example
 * ```ts
 * astcCacheKey({ sharp: "0.34.5", encoder: "fake 1", mips: false, scale: 1, key: "ui.bg", source: "ab" }).length; // 64
 * ```
 */
export function astcCacheKey(input: AstcKeyInput): string {
  return sha256(
    JSON.stringify({
      format: FORMAT,
      kind: "astc",
      sharp: input.sharp,
      astc: { encoder: input.encoder, preset: ASTC_PRESET, block: ASTC_BLOCK },
      mips: input.mips,
      scale: Math.round(input.scale * SCALE_PARTS) / SCALE_PARTS,
      members: [[input.key, input.source]]
    })
  );
}

/** What the cache key of one tried atlas page's KTX2 is computed from. */
export type AstcPageKeyInput = {
  /** The cache key of its group: the members, their sources and the layout follow from it. */
  group: string;
  /** Its place among the pages of the group. */
  index: number;
  /** The version of the ASTC encoder. */
  encoder: string;
};

/**
 * Computes the cache key of one tried atlas page's KTX2 and its comparison.
 *
 * @param input - The group, the place and the encoder.
 * @returns The key.
 */
export function astcPageKey(input: AstcPageKeyInput): string {
  return sha256(
    JSON.stringify({
      format: FORMAT,
      kind: "astc-cells",
      group: input.group,
      index: input.index,
      astc: { encoder: input.encoder, preset: ASTC_PRESET, block: ASTC_BLOCK }
    })
  );
}

/**
 * Tells whether a value read from an ASTC entry file has its shape.
 *
 * @param value - What the JSON carried.
 * @returns True for an entry.
 */
function isAstcEntry(value: unknown): value is AstcEntry {
  if (typeof value !== "object" || value === null) return false;

  const entry = value as Record<string, unknown>;

  return (
    ["width", "height", "contentWidth", "contentHeight"].every(
      field => typeof entry[field] === "number"
    ) &&
    Array.isArray(entry.levels) &&
    entry.levels.every(length => typeof length === "number")
  );
}

/**
 * Reads one ASTC entry of the cache. A missing `.ktx2`, or a JSON file that is missing, does not parse or has another
 * shape, is a miss.
 *
 * @param folder - The cache folder, or `false` when the cache is off.
 * @param key - The key of `astcCacheKey` or `astcPageKey`.
 * @returns The entry and the KTX2 bytes, or `undefined` on a miss.
 */
export async function readAstcCache(
  folder: string | false,
  key: string
): Promise<{ entry: AstcEntry; ktx2: Uint8Array } | undefined> {
  if (folder === false) return undefined;

  try {
    const entry: unknown = JSON.parse(await readFile(path.join(folder, `${key}.json`), "utf8"));

    if (!isAstcEntry(entry)) return undefined;

    return { entry, ktx2: new Uint8Array(await readFile(path.join(folder, `${key}.ktx2`))) };
  } catch {
    return undefined;
  }
}

/**
 * Writes one ASTC entry of the cache: the `.ktx2` first, the JSON file last, as `writeCache` does.
 *
 * @param folder - The cache folder, or `false` when the cache is off.
 * @param key - The key of `astcCacheKey` or `astcPageKey`.
 * @param entry - The sizes and the level lengths.
 * @param ktx2 - The KTX2 bytes.
 */
export async function writeAstcCache(
  folder: string | false,
  key: string,
  entry: AstcEntry,
  ktx2: Uint8Array
): Promise<void> {
  if (folder === false) return;

  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, `${key}.ktx2`), ktx2);
  await writeFile(path.join(folder, `${key}.json`), JSON.stringify(entry));
}

/**
 * Reads the edge errors of the WebP pages of a group.
 *
 * @param folder - The cache folder, or `false` for no cache.
 * @param group - The cache key of the group.
 * @returns Asset key to its error, or `undefined` when nothing is kept.
 */
export async function readEdges(
  folder: string | false,
  group: string
): Promise<Map<string, number> | undefined> {
  if (folder === false) return undefined;

  try {
    const parsed: unknown = JSON.parse(
      await readFile(path.join(folder, `${group}.edges.json`), "utf8")
    );

    if (typeof parsed !== "object" || parsed === null) return undefined;

    const entries = Object.entries(parsed);

    return entries.every(([, edge]) => typeof edge === "number")
      ? new Map(entries as Array<[string, number]>)
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Keeps the edge errors of the WebP pages of a group.
 *
 * @param folder - The cache folder, or `false` for no cache.
 * @param group - The cache key of the group.
 * @param edges - Asset key to its error.
 */
export async function writeEdges(
  folder: string | false,
  group: string,
  edges: ReadonlyMap<string, number>
): Promise<void> {
  if (folder === false) return;

  await mkdir(folder, { recursive: true });
  await writeFile(
    path.join(folder, `${group}.edges.json`),
    JSON.stringify(Object.fromEntries(edges))
  );
}
