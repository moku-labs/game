/**
 * @file assets packer, build time — `packAssets`: stage the atlas groups of every bundle, pack and
 * encode them, copy the fonts, the sounds and the loose WebP files, check that every key landed,
 * then write the pack folder and prune it. This is the only file that touches the pack folder;
 * nothing is written there while a problem is open.
 */
import type { Dirent } from "node:fs";
import { mkdir, readdir, readFile, rm, rmdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { AtlasFrame, AtlasPage, Manifest, ManifestBundle, ManifestFile } from "../../types";
import { emitManifest } from "../emit";
import { textureMb } from "../image-size";
import { LARGE_BUNDLE, LARGE_KEY } from "../keys";
import {
  type AstcEncoder,
  createAstcenc,
  createSerial,
  findAstcenc,
  isExecutableFile,
  runProcess
} from "./astc";
import {
  type CachedImage,
  cacheKey,
  readCache,
  readEdges,
  sha256,
  writeCache,
  writeEdges
} from "./cache";
import { composeCells, layoutCells } from "./cells";
import {
  ASTC_EDGE,
  type AstcTry,
  askedProblems,
  type Compressed,
  compressPage,
  isAsked,
  judge,
  type TriedPage
} from "./compress";
import {
  type Copied,
  copyAudio,
  copyFont,
  copyLoose,
  extensionOf,
  type LooseHashes,
  readSource
} from "./copy";
import { edgesOf } from "./edge";
import { composePage, type Encoder, loadEncoder, type PagePart, type Pixels } from "./encode";
import { type Group, planGroups } from "./groups";
import {
  checkLargeBundles,
  checkLargeCopy,
  keepLargeCopies,
  landingProblems,
  type PackIndex,
  withoutLarge
} from "./large";
import { type Boxed, type LayoutFrame, layoutGroup, type SourceSize, type Trim } from "./layout";
import { type AstcRun, bytesToMb, packMarked, premultiply, roundMb } from "./marked";
import { contentHash, fullHash, looseName, pageId, pageName } from "./names";
import { recordTwin, type Twins, twinNotes } from "./notes";
import { splitRepeats, withRepeats } from "./repeats";
import { markShared } from "./shared";
import { SCALE_PARTS, scaleOf, targetOf } from "./shrink";
import { cropPixels, TRIM_MARGIN, trimBox } from "./trim";

/**
 * What one pack is told: where the sources are, what the scan found and where everything goes.
 */
export type PackOptions = {
  /** Path of the game source root: the `path` of every file of `manifest` is relative to it. */
  root: string;
  /**
   * The manifest `scanAssets` produced (version 1, loose files), as it is in memory: the marks of `astcAtlas` are not
   * written to a manifest file, so one read back from disk packs its bundles plain.
   */
  manifest: Manifest;
  /** The pack folder. It belongs to the command: created, written and pruned. */
  out: string;
  /** Where the packed manifest (version 2) goes. */
  manifestFile: string;
  /** The cache folder, or `false` for a run that neither reads nor writes the cache. */
  cache: string | false;
  /**
   * Canvas px a unit the pack is made for (`assets.density`). With it, a texture with a `drawn`
   * size is packed at that size; without it nothing shrinks.
   */
  density?: number | undefined;
  /**
   * The ASTC encoder; absent = ARM astcenc from PATH.
   *
   * @example
   * ```ts
   * const fake: AstcEncoder = { version: "fake 1", encode: async level => new Uint8Array(Math.ceil(level.width / 4) * Math.ceil(level.height / 4) * 16) };
   * await packAssets({ root, manifest, out: "dist/assets", manifestFile: "dist/assets/manifest.json", cache: false, astcEncoder: fake });
   * // every marked picture gets a .ktx2 of zero blocks; astcenc is never looked for
   * ```
   */
  astcEncoder?: AstcEncoder | undefined;
  /**
   * false packs marked pictures as WebP only (`--no-astc`); default true.
   *
   * @example
   * ```ts
   * await packAssets({ root, manifest, out, manifestFile, cache: false, astc: false }); // no .ktx2, no astcenc needed
   * ```
   */
  astc?: boolean | undefined;
  /**
   * The atlas pages of a trial build to compress (`--astc-try`, F275), absent for none: their frames are laid out in cells
   * and get a KTX2 beside their WebP.
   *
   * @example
   * ```ts
   * const { astcTry } = await packAssets({ root, manifest, out, manifestFile, cache: false, astcTry: { pages: ["ui/main-0"], edge: 0.97 } });
   * astcTry?.[0]?.taken; // true; its `worst` lists the frames worse than their WebP by more than 0.97
   * ```
   */
  astcTry?: AstcTry | undefined;
  /**
   * True packs without writing: the pack folder and the manifest file stay as they are (`moku-game astc`). The cache is
   * read and written.
   *
   * @example
   * ```ts
   * // How every main page would look as ASTC, for a report.
   * await packAssets({ root, manifest, out, manifestFile, cache, dry: true, astcTry: { pages: "passing", edge: 0.97 } });
   * ```
   */
  dry?: boolean | undefined;
};

/**
 * What a pack wrote.
 */
export type PackResult = {
  /** The packed manifest, version 2, as written. */
  manifest: Manifest;
  /** How many atlas pages the pack folder holds. */
  pages: number;
  /** How many textures stayed files of their own. */
  loose: number;
  /** The bytes of every file the manifest references. */
  bytes: number;
  /** How many of the pages were replayed from the cache. */
  cacheHits: number;
  /** One line per group of texture files with the same bytes under different keys. */
  notes: string[];
  /** How many textures were packed smaller than their source. */
  shrunk: number;
  /**
   * The decoded MB the shrunk textures no longer cost: their source size less their target size,
   * each with its mips, rounded to 3 decimals. Page packing is not in it.
   */
  savedMb: number;
  /**
   * Marked pictures written as KTX2 and their size: `ktx2Mb` is the bytes of those files over 2^20, rounded to 3
   * decimals. Both 0 for a pack that marks nothing or runs with `astc: false`.
   *
   * @example
   * ```ts
   * (await packAssets(options)).astc; // { pictures: 54, ktx2Mb: 41.207 }
   * ```
   */
  astc: { pictures: number; ktx2Mb: number };
  /** The pages `astcTry` looked at, in pack order; `packAssets` always gives it, empty without the option. */
  astcTry?: TriedPage[];
  /** The main pages of the bundles with `astcAtlas`, in pack order; `packAssets` always gives it. */
  astcAtlas?: TriedPage[];
  /**
   * How many large copies of pictures with two drawn sizes the pack wrote into the `<bundle>@large` bundles; 0 for a
   * game without a pair and for a pack without a density.
   *
   * @example
   * ```ts
   * // Two 192-px items with drawn [42, 128], packed at density 3: both get a large copy at their source size.
   * (await packAssets({ ...options, density: 3 })).large; // 2
   * ```
   */
  large: number;
  /**
   * The decoded MB of those large copies at the size they were written, each with its mips, rounded to 3 decimals:
   * what loading every `<bundle>@large` adds. Page packing is not in it.
   *
   * @example
   * ```ts
   * // The same two items: 2 × 192 × 192 px × 4 bytes.
   * (await packAssets({ ...options, density: 3 })).largeMb; // 0.282
   * ```
   */
  largeMb: number;
  /**
   * The loose pictures the pack marked with a `twin` (F302) and the textures they share at runtime; absent in a result
   * built before the field, `packAssets` always gives it.
   *
   * @example
   * ```ts
   * // The ward room, byte for byte the same loose picture in the bundles "ep01" and "ep02".
   * (await packAssets(options)).shared; // { pictures: 2, textures: 1 }
   * ```
   */
  shared?: { pictures: number; textures: number };
};

/**
 * A texture of the scan, with its source bytes and their SHA-256. `width` and `height` are the
 * size it is packed at, which the groups read: the source size, or the target of its `scale`.
 */
type Source = {
  key: string;
  width: number;
  height: number;
  mips?: true;
  /** Marked for ASTC by the scan: the texture stays loose and, with ASTC on, gets a KTX2. */
  astc?: true;
  /** Excepted from its bundle's `astcAtlas`. */
  plain?: true;
  file: ManifestFile;
  bytes: Uint8Array;
  sha: string;
  /** The scale of `scaleOf`: 1 for a texture packed at its source size. */
  scale: number;
};

/** What one pack run collects on its way. */
type PackRun = {
  root: string;
  cache: string | false;
  encoder: Encoder;
  /** POSIX path inside the pack folder to the bytes it gets. */
  outputs: Map<string, Uint8Array>;
  problems: string[];
  cacheHits: number;
  /** SHA-256 of a texture source to every texture read with those bytes, in reading order. */
  twins: Twins;
  /** Canvas px a unit, or `undefined` for a pack that shrinks nothing. */
  density: number | undefined;
  /** The textures packed smaller than their source, so far. */
  shrunk: number;
  /** The decoded MB those textures no longer cost, not rounded yet. */
  savedMb: number;
  /** The ASTC encoder of a pack with ASTC on and a marked picture, else `undefined`. */
  astc: AstcRun | undefined;
  /** What `--astc-try` asks, and the pages it looked at so far. */
  astcTry: AstcTry | undefined;
  tried: TriedPage[];
  /** The compressed main pages of the bundles with `astcAtlas`, so far. */
  atlas: TriedPage[];
  /** The ids of the pages of the plain layout, so far: what `--astc-try` may name. */
  plainIds: string[];
  /** The name of a `<bundle>@large` to the large copies its bundle's pictures with two sizes get, in key order. */
  largeCopies: Map<string, Source[]>;
  /** The large copies written so far. */
  large: number;
  /** Their decoded MB, not rounded yet. */
  largeMb: number;
  /** Every packed loose texture to the content hashes of what it wrote, for `markShared` (F302). */
  looseHashes: Map<ManifestFile, LooseHashes>;
};

/** The pack folder keeps a file of this name even when the manifest goes elsewhere. */
const MANIFEST_NAME = "manifest.json";

/** What the problems of a file call its kind. */
const KIND_WORD = { texture: "texture", font: "font", audio: "sound" } as const;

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
 * Reads the message of anything that was thrown.
 *
 * @param failure - What the `catch` caught.
 * @returns The message.
 */
function messageOf(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure);
}

/**
 * Collects every problem of a pack into one error, so a game fixes its art in one round.
 *
 * @param problems - The problems, in pack order.
 * @returns The error to reject with.
 */
function collected(problems: readonly string[]): Error {
  const count = problems.length;
  const lines = problems.map(text => `  ${text}`).join("\n");

  return new Error(
    `[game] assets: the pack found ${count} problem${count === 1 ? "" : "s"}.\n${lines}\n` +
      '  Fix them and run "bun run assets:pack" again.'
  );
}

/**
 * Adds up what a list of entries costs.
 *
 * @param entries - Pages and files, each with an `mb`.
 * @returns The sum in MB, rounded to three decimals.
 */
function sumMb(entries: readonly { mb: number }[]): number {
  let total = 0;

  for (const entry of entries) total += entry.mb;

  return roundMb(total);
}

/**
 * Reads the path of a file of the scan. A file without one comes from a packed manifest, which
 * the packer cannot read its sources from.
 *
 * @param run - The pack run, which collects the problem.
 * @param file - A file of the scanned manifest.
 * @returns The path, or `undefined` after a problem.
 */
function sourcePathOf(run: PackRun, file: ManifestFile): string | undefined {
  if (file.path !== undefined) return file.path;

  run.problems.push(
    `the ${KIND_WORD[file.kind ?? "texture"]} "${file.key}" has no path: pack the manifest of the scan.`
  );

  return undefined;
}

/**
 * Tells whether a texture is packed smaller than its source.
 *
 * @param source - The texture.
 * @returns True when its packed size is not its source size.
 */
function isShrunk(source: Source): boolean {
  return source.width !== source.file.width || source.height !== source.file.height;
}

/**
 * Reads the source of every texture of a bundle and hashes it, with the scale it is packed at.
 *
 * @param run - The pack run.
 * @param bundle - The bundle of the scan.
 * @returns The textures with their bytes, in manifest order.
 */
async function readTextures(run: PackRun, bundle: ManifestBundle): Promise<Source[]> {
  const sources: Source[] = [];

  for (const file of bundle.files.filter(entry => (entry.kind ?? "texture") === "texture")) {
    const at = sourcePathOf(run, file);

    if (at === undefined) continue;

    try {
      const bytes = await readSource(run.root, at);
      const scale = scaleOf(file, run.density);
      const target = targetOf(file.width, file.height, scale);

      sources.push({
        key: file.key,
        width: target.width,
        height: target.height,
        ...(file.mips === true ? { mips: true } : {}),
        ...(file.astc === true ? { astc: true } : {}),
        ...(file.astcPlain === true ? { plain: true } : {}),
        // A small copy at its source size needs no large one (two sizes, delta-spec R3): its entry stops announcing it.
        file: scale === 1 ? withoutLarge(file) : file,
        bytes,
        sha: sha256(bytes),
        scale
      });
    } catch (error) {
      run.problems.push(`the file "${at}" could not be read: ${messageOf(error)}`);
    }
  }

  return sources;
}

/**
 * A decoded member of a group: the pixels that go on the page (the cut, when its transparent margin
 * was trimmed, resized when it was shrunk), where the cut lay in the original when it was cut, and
 * what it holds in source px when it was shrunk.
 */
type Cut = { source: Source; pixels: Pixels; trim?: Trim; shrunk?: SourceSize };

/**
 * Works out the transparent margin a cut keeps: `ceil(1 / s)` source px, at least `TRIM_MARGIN`,
 * so at least one atlas px of it survives the resize. `1 / s` is rounded to 6 decimals first, so
 * a scale such as 1/3 asks for 3, not 4.
 *
 * @param scale - The scale the texture is packed at.
 * @returns The margin in source px.
 * @example
 * ```ts
 * marginOf(0.375); // 3
 * ```
 */
function marginOf(scale: number): number {
  return Math.max(TRIM_MARGIN, Math.ceil(Math.round(SCALE_PARTS / scale) / SCALE_PARTS));
}

/**
 * Shrinks a cut to the size its texture is packed at: `targetOf` of the cut, resized once. A cut
 * whose target is its own size goes on the page as it is.
 *
 * @param run - The pack run, whose encoder resizes.
 * @param source - The texture.
 * @param pixels - The cut, in source px.
 * @param trim - Where the cut lay in the original, when it was cut.
 * @returns The member as it goes on the page.
 */
async function shrinkCut(run: PackRun, source: Source, pixels: Pixels, trim?: Trim): Promise<Cut> {
  const target = targetOf(pixels.width, pixels.height, source.scale);
  const cut = { source, ...(trim === undefined ? {} : { trim }) };

  if (target.width === pixels.width && target.height === pixels.height) return { ...cut, pixels };

  return {
    ...cut,
    pixels: await run.encoder.resize(pixels, target.width, target.height),
    shrunk: { sourceWidth: pixels.width, sourceHeight: pixels.height }
  };
}

/**
 * Cuts the transparent margin off a decoded texture, except the margin of a nine-slice: a trimmed
 * nine-slice would lose its borders, so it keeps its full image. Then a texture with a scale below
 * 1 is resized: the trim is made at source resolution with a margin of `ceil(1 / s)` px, and the
 * cut, or the whole nine-slice, is resized to its target.
 *
 * @param run - The pack run, whose encoder resizes.
 * @param source - The texture.
 * @param pixels - Its decoded pixels, at the size of its header.
 * @returns What goes on the page, with the trim when the image got smaller.
 */
async function cutOf(run: PackRun, source: Source, pixels: Pixels): Promise<Cut> {
  if (source.file.nine !== undefined) return await shrinkCut(run, source, pixels);

  const box = trimBox(pixels, marginOf(source.scale));

  if (box.width === pixels.width && box.height === pixels.height) {
    return await shrinkCut(run, source, pixels);
  }

  const trim = {
    offsetX: box.x,
    offsetY: box.y,
    origWidth: pixels.width,
    origHeight: pixels.height
  };

  return await shrinkCut(run, source, cropPixels(pixels, box), trim);
}

/**
 * Decodes every member of a group once and cuts its margin. A texture whose pixels disagree with the
 * size of its header is a problem, and is left out.
 *
 * @param run - The pack run, which collects the problems.
 * @param members - The textures of the group.
 * @returns The cuts of the members that decoded to their header size, in member order.
 */
async function decodeGroup(run: PackRun, members: readonly Source[]): Promise<Cut[]> {
  const cuts: Cut[] = [];

  for (const member of members) {
    const pixels = await run.encoder.decode(member.bytes);

    // The layout is made on sizes; the pixels must agree with the header the group was planned by.
    const { width, height } = member.file;

    if (pixels.width !== width || pixels.height !== height) {
      run.problems.push(
        `the texture "${member.key}" decodes to ${pixels.width}×${pixels.height}, ` +
          `not the ${width}×${height} its header says.`
      );
      continue;
    }

    cuts.push(await cutOf(run, member, pixels));
  }

  return cuts;
}

/**
 * Composes one layout page from the cut pixels of its frames and encodes it.
 *
 * @param run - The pack run.
 * @param page - The size and the frames of the page.
 * @param page.width - Width of the page.
 * @param page.height - Height of the page.
 * @param page.frames - Where each texture lies.
 * @param cuts - The cut of every member of the group, by key.
 * @returns The page, encoded.
 */
async function encodePage(
  run: PackRun,
  page: { width: number; height: number; frames: readonly LayoutFrame[] },
  cuts: ReadonlyMap<string, Cut>
): Promise<CachedImage> {
  const parts: PagePart[] = [];

  for (const frame of page.frames) {
    const cut = cuts.get(frame.key);

    if (cut !== undefined) parts.push({ pixels: cut.pixels, x: frame.x, y: frame.y });
  }

  const bytes = await run.encoder.page(page.width, page.height, parts);

  return { width: page.width, height: page.height, frames: page.frames, bytes };
}

/**
 * Lists the members of a group as the layout takes them: the size of the cut, and where it lay.
 *
 * @param cuts - The cuts of the group.
 * @returns One member per cut.
 */
function boxedOf(cuts: readonly Cut[]): Boxed[] {
  return cuts.map(cut => ({
    key: cut.source.key,
    width: cut.pixels.width,
    height: cut.pixels.height,
    ...(cut.trim === undefined ? {} : { trim: cut.trim }),
    ...(cut.shrunk === undefined ? {} : { shrunk: cut.shrunk })
  }));
}

/**
 * The cache key of one atlas group.
 *
 * @param run - The pack run.
 * @param members - Its textures.
 * @param kind - The plain layout, or the compressed one.
 * @returns The key.
 */
function groupKey(
  run: PackRun,
  members: readonly Source[],
  kind: "atlas" | "cells" = "atlas"
): string {
  return cacheKey({
    kind,
    sharp: run.encoder.version,
    members: members.map(member => ({
      key: member.key,
      source: member.sha,
      nine: member.file.nine,
      scale: member.scale
    }))
  });
}

/** Composes the pixels of a page from its parts: `composePage` for a plain page, `composeCells` for a compressed one. */
type Compose = (width: number, height: number, parts: readonly PagePart[]) => Uint8Array;

/**
 * Composes the straight pixels of a packed page again: the page may have come from the cache.
 *
 * @param run - The pack run.
 * @param members - The textures of its group.
 * @param image - The page with its frames.
 * @param compose - How the page is composed.
 * @returns The pixels of the page.
 */
async function composeAgain(
  run: PackRun,
  members: readonly Source[],
  image: CachedImage,
  compose: Compose
): Promise<Pixels> {
  const { first } = splitRepeats(await decodeGroup(run, members));
  const byKey = new Map(first.map(cut => [cut.source.key, cut]));
  const parts = image.frames.flatMap(frame => {
    const cut = byKey.get(frame.key);

    return cut === undefined ? [] : [{ pixels: cut.pixels, x: frame.x, y: frame.y }];
  });
  const { width, height } = image;

  return { width, height, data: compose(width, height, parts) };
}

/**
 * The edge errors of the WebP pages of a group in the plain layout: what a compressed frame is compared with. The
 * plain layout never depends on what is compressed, so neither does the comparison.
 *
 * @param run - The pack run.
 * @param members - The textures of the group.
 * @param images - Its pages.
 * @returns Asset key to the error of its WebP.
 */
async function webpEdges(
  run: PackRun,
  members: readonly Source[],
  images: readonly CachedImage[]
): Promise<ReadonlyMap<string, number>> {
  const key = groupKey(run, members);
  const kept = await readEdges(run.cache, key);

  if (kept !== undefined) return kept;

  const edges = emptyMap<string, number>();

  for (const image of images) {
    const original = premultiply(await composeAgain(run, members, image, composePage));
    const copy = premultiply(await run.encoder.decode(image.bytes));

    for (const frame of edgesOf(image.frames, original, copy)) edges.set(frame.key, frame.edge);
  }

  await writeEdges(run.cache, key, edges);

  return edges;
}

/**
 * Lays textures out in cells (`layoutCells`) and encodes the WebP of each page, from the cache when they are
 * unchanged.
 *
 * @param run - The pack run.
 * @param members - The textures.
 * @returns The pages with their frames.
 */
async function packCells(run: PackRun, members: readonly Source[]): Promise<CachedImage[]> {
  const key = groupKey(run, members, "cells");
  const cached = await readCache(run.cache, key);

  if (cached !== undefined) {
    run.cacheHits += cached.length;

    return cached;
  }

  const open = run.problems.length;
  const { first, repeats } = splitRepeats(await decodeGroup(run, members));
  const byKey = new Map(first.map(cut => [cut.source.key, cut]));
  const images: CachedImage[] = [];

  for (const laid of layoutCells(boxedOf(first))) {
    const parts = laid.frames.flatMap(frame => {
      const cut = byKey.get(frame.key);

      return cut === undefined ? [] : [{ pixels: cut.pixels, x: frame.x, y: frame.y }];
    });
    const { width, height } = laid;
    const data = composeCells(width, height, parts);
    const bytes = await run.encoder.webpOf({ width, height, data });

    images.push({ width, height, frames: withRepeats(laid, repeats).frames, bytes });
  }

  if (run.problems.length === open) await writeCache(run.cache, key, images);

  return images;
}

/** Compressed pages with their KTX2. */
type Cells = { images: readonly CachedImage[]; pages: readonly Compressed[] };

/**
 * Compresses textures: their pages in cells, each with its KTX2.
 *
 * @param run - The pack run.
 * @param astc - Its ASTC part.
 * @param name - The name of the pages, for a problem.
 * @param members - The textures.
 * @returns The pages, or `undefined` after a problem.
 */
async function compressCells(
  run: PackRun,
  astc: AstcRun,
  name: string,
  members: readonly Source[]
): Promise<Cells | undefined> {
  const images = await packCells(run, members);
  const group = groupKey(run, members, "cells");
  const pages: Compressed[] = [];

  for (const [index, image] of images.entries()) {
    const page = await compressPage(
      { ...run, astc },
      {
        id: name,
        group,
        index,
        frames: image.frames,
        width: image.width,
        height: image.height,
        pixels: () => composeAgain(run, members, image, composeCells)
      }
    );

    if (page === undefined) return undefined;

    pages.push(page);
  }

  return { images, pages };
}

/**
 * Hands the WebP and the KTX2 of compressed pages to the pack folder, and writes the entries of what lies on them.
 *
 * @param run - The pack run, which collects the files to write.
 * @param cells - The pages.
 * @param idOf - The id of a page by its place.
 * @param members - The textures on them.
 * @param packed - Where the pages and the entries go.
 */
function writeCells(
  run: PackRun,
  cells: Cells,
  idOf: (index: number) => string,
  members: readonly Source[],
  packed: PackedGroups
): void {
  const byKey = new Map(members.map(member => [member.key, member.file]));

  for (const [index, image] of cells.images.entries()) {
    const compressed = cells.pages[index];

    if (compressed === undefined) continue;

    const id = idOf(index);
    const path = `${id}-${contentHash(compressed.bytes)}.ktx2`;
    const page = writePage(run, id, `${id}-${contentHash(image.bytes)}.webp`, image);

    run.outputs.set(path, compressed.bytes);
    packed.pages.push({ ...page, astc: { path, ...compressed.astc } });
    packed.files.push(...framedFiles(image, id, byKey));
  }
}

/**
 * Packs the main textures of a bundle with `astcAtlas`: compressed pages, and one report per page. What they are
 * compared with is the WebP of the plain layout of the whole bundle, the excepted textures included.
 *
 * @param run - The pack run.
 * @param astc - Its ASTC part.
 * @param bundle - Name of the bundle.
 * @param members - The textures to compress.
 * @param plain - The excepted textures.
 * @param packed - Where the pages and the entries go.
 */
async function packAtlas(
  run: PackRun,
  astc: AstcRun,
  bundle: string,
  members: readonly Source[],
  plain: readonly Source[],
  packed: PackedGroups
): Promise<void> {
  const idOf = (index: number): string => pageId(bundle, "main", index);
  const cells = await compressCells(run, astc, idOf(0), members);

  if (cells === undefined) return;

  const all = [...members, ...plain].toSorted((left, right) => left.key.localeCompare(right.key));
  const hits = run.cacheHits;
  const webp = await webpEdges(run, all, await packGroup(run, bundle, "main", all));

  // The plain pages are made for the comparison alone: they are no pages of this pack.
  run.cacheHits = hits;

  writeCells(run, cells, idOf, members, packed);

  for (const [index, image] of cells.images.entries()) {
    const page = cells.pages[index];

    if (page === undefined) continue;

    const rgbaMb = textureMb(image.width, image.height);
    const what = { id: idOf(index), rgbaMb, frames: image.frames.length };

    run.atlas.push(judge(what, [page], webp, ASTC_EDGE));
  }
}

/**
 * Compresses one page of the plain layout for `--astc-try`: its frames in cells. The first page keeps the id, the next
 * ones are `<id>.1` and so on.
 *
 * @param run - The pack run.
 * @param asked - What `--astc-try` asks.
 * @param id - The id of the page.
 * @param image - The page in the plain layout.
 * @param members - The textures of its group.
 * @param webp - Asset key to the edge error of its WebP.
 * @param packed - Where the pages and the entries go.
 * @returns True when the page was taken, so its plain one is not written.
 */
async function packTried(
  run: PackRun,
  asked: AstcTry,
  id: string,
  image: CachedImage,
  members: readonly Source[],
  webp: ReadonlyMap<string, number>,
  packed: PackedGroups
): Promise<boolean> {
  if (run.astc === undefined) return false;

  if (asked.pages === "passing" && run.astc.encoder.decode === undefined) {
    run.problems.push('"--astc-try passing" needs an ASTC encoder that decodes.');

    return false;
  }

  const keys = new Set(image.frames.map(frame => frame.key));
  const own = members.filter(member => keys.has(member.key));
  const cells = await compressCells(run, run.astc, id, own);

  if (cells === undefined) return false;

  const what = { id, rgbaMb: textureMb(image.width, image.height), frames: image.frames.length };
  const report = judge(what, cells.pages, webp, asked.edge);
  const taken = asked.pages !== "passing" || report.worse === 0;

  run.tried.push({ ...report, taken });

  if (taken) {
    writeCells(run, cells, index => (index === 0 ? id : `${id}.${index}`), own, packed);
  }

  return taken;
}

/**
 * Packs one atlas group into pages: from the cache when every member is unchanged, otherwise every
 * member is decoded once and its transparent margin cut, the layout is chosen on the sizes of the
 * cuts, the pages are composed from them and encoded, and the entry is stored in the cache when
 * nothing went wrong.
 *
 * @param run - The pack run.
 * @param bundle - Name of the bundle.
 * @param group - The atlas group.
 * @param members - Its textures, sorted by key.
 * @returns The encoded pages with their frames.
 */
async function packGroup(
  run: PackRun,
  bundle: string,
  group: Group,
  members: readonly Source[]
): Promise<CachedImage[]> {
  const key = groupKey(run, members);
  const cached = await readCache(run.cache, key);

  if (cached !== undefined) {
    run.cacheHits += cached.length;

    return cached;
  }

  const open = run.problems.length;

  // Decode every member once and cut its margin; identical cuts are laid out once.
  const { first, repeats } = splitRepeats(await decodeGroup(run, members));
  const byKey = new Map(first.map(cut => [cut.source.key, cut]));
  const images: CachedImage[] = [];

  // Lay the cuts out on pages; what the layout refuses is a problem.
  const layout = layoutGroup(bundle, group, boxedOf(first));

  run.problems.push(...layout.problems);

  // Compose and encode each page, and cache the group when nothing went wrong. A repeat has a frame
  // and no cut of its own, so its pixels are drawn once.
  for (const page of layout.pages) {
    images.push(await encodePage(run, withRepeats(page, repeats), byKey));
  }

  if (run.problems.length === open) await writeCache(run.cache, key, images);

  return images;
}

/**
 * Reads the trim of a frame: where its texture lay in the original, when the texture was cut.
 *
 * @param frame - The frame of a page or of the manifest.
 * @returns The four trim fields, or `undefined` for a texture that is the whole image.
 */
function trimOf(frame: Partial<Trim>): Trim | undefined {
  const { offsetX, offsetY, origWidth, origHeight } = frame;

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
 * Reads the source size of a frame: what it holds in source px, when the texture was shrunk.
 *
 * @param frame - The frame of a page or of the manifest.
 * @returns The two fields, or `undefined` for a texture packed at its source size.
 */
function sourceSizeOf(frame: Partial<SourceSize>): SourceSize | undefined {
  const { sourceWidth, sourceHeight } = frame;

  if (sourceWidth === undefined || sourceHeight === undefined) return undefined;

  return { sourceWidth, sourceHeight };
}

/**
 * Writes the entry of a texture cut out of a page: no `path`, no cost of its own, its `drawn`
 * and `drawnLarge` kept, the frame. The frame carries `offsetX`, `offsetY`, `origWidth` and `origHeight` after
 * `height`, only when the texture was trimmed, and `sourceWidth` and `sourceHeight` after them,
 * only when it was shrunk.
 *
 * @param file - The texture of the scan.
 * @param page - The id of its page.
 * @param frame - Where it lies on the page.
 * @returns The packed entry.
 */
function packedFile(file: ManifestFile, page: string, frame: LayoutFrame): ManifestFile {
  return {
    key: file.key,
    width: file.width,
    height: file.height,
    mb: 0,
    ...(file.nine === undefined ? {} : { nine: file.nine }),
    ...(file.drawn === undefined ? {} : { drawn: file.drawn }),
    ...(file.drawnLarge === undefined ? {} : { drawnLarge: file.drawnLarge }),
    atlas: {
      page,
      x: frame.x,
      y: frame.y,
      width: frame.width,
      height: frame.height,
      ...trimOf(frame),
      ...sourceSizeOf(frame)
    }
  };
}

/**
 * Encodes one loose texture to WebP: a shrunk one is decoded and resized whole first (no trim),
 * any other is encoded from its source bytes.
 *
 * @param run - The pack run.
 * @param source - The texture and its bytes.
 * @returns The WebP bytes.
 */
async function encodeLoose(run: PackRun, source: Source): Promise<Uint8Array> {
  if (!isShrunk(source)) return await run.encoder.webp(source.bytes);

  const pixels = await run.encoder.decode(source.bytes);

  return await run.encoder.webpOf(await run.encoder.resize(pixels, source.width, source.height));
}

/**
 * Writes one loose texture: its WebP (`looseWebp`), and for a picture marked for ASTC, with ASTC on, its KTX2 next to
 * it (`packMarked`), named in the entry's `astc`. A marked picture whose encode failed keeps its WebP; the problem
 * fails the pack.
 *
 * @param run - The pack run.
 * @param bundle - Name of the bundle.
 * @param source - The texture and its bytes.
 * @returns The packed entry and the files it writes.
 */
async function looseTexture(run: PackRun, bundle: string, source: Source): Promise<Copied> {
  const webp = await looseWebp(run, bundle, source);

  if (source.astc !== true || run.astc === undefined) return webp;

  const marked = await packMarked({ ...run, astc: run.astc }, bundle, source);

  if (marked === undefined) return webp;

  return {
    file: { ...webp.file, astc: marked.astc },
    outputs: [...webp.outputs, marked.output],
    ...(webp.hashes === undefined ? {} : { hashes: { ...webp.hashes, ktx2: marked.fullHash } })
  };
}

/**
 * Copies a scanned entry without its `astc` mark: a packed entry carries the KTX2 object instead, or nothing with
 * ASTC off.
 *
 * @param file - The texture of the scan.
 * @returns The entry, the same object when it carries no mark.
 */
function withoutAstc(file: ManifestFile): ManifestFile {
  if (file.astc === undefined && file.astcPlain === undefined) return file;

  const copy: ManifestFile = { ...file };

  delete copy.astc;
  delete copy.astcPlain;

  return copy;
}

/**
 * Writes the WebP of one loose texture: a WebP source packed at its source size is copied byte for byte, a
 * PNG source is encoded to WebP and a shrunk one of either is resized and encoded again, through
 * the cache. A shrunk entry keeps its source `width` and `height` and costs its target size.
 *
 * @param run - The pack run.
 * @param bundle - Name of the bundle.
 * @param source - The texture and its bytes.
 * @returns The packed entry, without an `astc` mark, and the file it writes.
 */
async function looseWebp(run: PackRun, bundle: string, source: Source): Promise<Copied> {
  const shrunk = isShrunk(source);

  if (!shrunk && extensionOf(source.file.path ?? "") === "webp") {
    return copyLoose(bundle, withoutAstc(source.file), source.bytes);
  }

  const key = cacheKey({
    kind: "loose",
    sharp: run.encoder.version,
    members: [{ key: source.key, source: source.sha, nine: source.file.nine, scale: source.scale }]
  });
  const cached = await readCache(run.cache, key);
  const bytes = cached?.[0]?.bytes ?? (await encodeLoose(run, source));

  if (cached === undefined) {
    await writeCache(run.cache, key, [
      { width: source.width, height: source.height, frames: [], bytes }
    ]);
  }

  const hash = contentHash(bytes);
  const name = looseName(bundle, source.key, hash, "webp");
  const mb = shrunk ? textureMb(source.width, source.height, source.mips === true) : source.file.mb;

  return {
    file: { ...withoutAstc(source.file), path: name, mb },
    outputs: [{ path: name, bytes }],
    hashes: { webp: fullHash(bytes), ktx2: undefined }
  };
}

/**
 * Copies the fonts and the sounds of a bundle.
 *
 * @param run - The pack run.
 * @param bundle - Name of the bundle.
 * @param files - The files of the bundle.
 * @returns What each copy wrote.
 */
async function copyOthers(
  run: PackRun,
  bundle: string,
  files: readonly ManifestFile[]
): Promise<Copied[]> {
  const copies: Copied[] = [];

  for (const file of files.filter(entry => entry.kind === "font" || entry.kind === "audio")) {
    const at = sourcePathOf(run, file);

    if (at === undefined) continue;

    try {
      copies.push(
        file.kind === "font"
          ? await copyFont(run.root, bundle, file, at)
          : await copyAudio(run.root, bundle, file, at)
      );
    } catch (error) {
      run.problems.push(
        `the ${KIND_WORD[file.kind ?? "texture"]} "${file.key}" could not be copied: ${messageOf(error)}`
      );
    }
  }

  return copies;
}

/** What the atlas groups of one bundle became: the pages and the textures cut out of them. */
type PackedGroups = { pages: AtlasPage[]; files: ManifestFile[] };

/**
 * Hands one encoded page to the pack folder under its hashed name.
 *
 * @param run - The pack run, which collects the files to write.
 * @param id - The id of the page.
 * @param file - Its hashed file name.
 * @param image - The encoded page.
 * @returns The page entry of the manifest.
 */
function writePage(run: PackRun, id: string, file: string, image: CachedImage): AtlasPage {
  run.outputs.set(file, image.bytes);

  return {
    id,
    path: file,
    width: image.width,
    height: image.height,
    mb: textureMb(image.width, image.height)
  };
}

/**
 * Writes the entries of the textures cut out of one page.
 *
 * @param image - The encoded page with its frames.
 * @param page - The id of the page.
 * @param byKey - The textures of the scan in its group, by key.
 * @returns One packed entry per frame of a known texture.
 */
function framedFiles(
  image: CachedImage,
  page: string,
  byKey: ReadonlyMap<string, ManifestFile>
): ManifestFile[] {
  return image.frames.flatMap(frame => {
    const source = byKey.get(frame.key);

    return source === undefined ? [] : [packedFile(source, page, frame)];
  });
}

/**
 * Packs one atlas group of the plain layout: its pages as they are, but for those `--astc-try` takes.
 *
 * @param run - The pack run, which collects the files to write.
 * @param bundle - Name of the bundle.
 * @param group - The atlas group.
 * @param members - Its textures.
 * @param packed - Where the pages and the entries go.
 */
async function packPlain(
  run: PackRun,
  bundle: string,
  group: Group,
  members: readonly Source[],
  packed: PackedGroups
): Promise<void> {
  const images = await packGroup(run, bundle, group, members);
  const ids = images.map((_, index) => pageId(bundle, group, index));
  const byKey = new Map(members.map(member => [member.key, member.file]));
  const asked = run.astcTry;
  const isTried = (id: string): boolean => isAsked(asked, group, id);
  const webp = ids.some(id => isTried(id))
    ? await webpEdges(run, members, images)
    : emptyMap<string, number>();

  run.plainIds.push(...ids);

  // Each page is named by its content; its textures point at its id.
  for (const [index, image] of images.entries()) {
    const id = ids[index] ?? pageId(bundle, group, index);
    const taken =
      asked !== undefined &&
      isTried(id) &&
      (await packTried(run, asked, id, image, members, webp, packed));

    if (taken) continue;

    const name = pageName(bundle, group, index, contentHash(image.bytes));

    packed.pages.push(writePage(run, id, name, image));
    packed.files.push(...framedFiles(image, id, byKey));
  }
}

/**
 * Packs the atlas groups of one bundle into pages, and writes the entry of every texture on them.
 *
 * @param run - The pack run, which collects the files to write.
 * @param bundle - Name of the bundle.
 * @param groups - The atlas groups of the bundle with their textures.
 * @param compressed - Whether its main pages are compressed (`astcAtlas`).
 * @returns The pages and the packed textures.
 */
async function packGroups(
  run: PackRun,
  bundle: string,
  groups: ReadonlyMap<Group, readonly Source[]>,
  compressed: boolean
): Promise<PackedGroups> {
  const packed: PackedGroups = { pages: [], files: [] };

  for (const [group, members] of groups) {
    const astc = compressed && group === "main" ? run.astc : undefined;

    await (astc === undefined
      ? packPlain(run, bundle, group, members, packed)
      : packAtlas(run, astc, bundle, members, groups.get("plain") ?? [], packed));
  }

  return packed;
}

/**
 * Writes what stays a file of its own: the loose textures as WebP, the fonts and the sounds as
 * copies. Each loose texture leaves the hashes of what it wrote in the run, for `markShared` (F302).
 *
 * @param run - The pack run, which collects the files to write.
 * @param bundle - Name of the bundle.
 * @param loose - The textures no atlas group took.
 * @param files - Every file of the bundle in the scan.
 * @returns The entries of the written files.
 */
async function packLoose(
  run: PackRun,
  bundle: string,
  loose: readonly Source[],
  files: readonly ManifestFile[]
): Promise<ManifestFile[]> {
  const copies = [
    ...(await Promise.all(loose.map(source => looseTexture(run, bundle, source)))),
    ...(await copyOthers(run, bundle, files))
  ];

  for (const copy of copies) {
    for (const output of copy.outputs) run.outputs.set(output.path, output.bytes);
    if (copy.hashes !== undefined) run.looseHashes.set(copy.file, copy.hashes);
  }

  return copies.map(copy => copy.file);
}

/**
 * Counts a texture packed smaller than its source into the summary of the run: one more shrunk
 * texture, and the decoded MB its source size costs above its target size.
 *
 * @param run - The pack run.
 * @param source - The texture.
 */
function countShrunk(run: PackRun, source: Source): void {
  if (!isShrunk(source)) return;

  const mips = source.mips === true;

  run.shrunk += 1;
  run.savedMb +=
    textureMb(source.file.width, source.file.height, mips) -
    textureMb(source.width, source.height, mips);
}

/**
 * Reads the textures of one bundle. A `<bundle>@large` takes the large copies its bundle left in the run (none: it
 * stays empty); any other bundle reads its sources, remembers each by its bytes for the notes of the pack, counts a
 * shrunk one for the summary and leaves the large copies of its pictures with two sizes for its `@large`. A large
 * copy is neither a twin (one source under two keys is the point) nor counted as shrunk.
 *
 * @param run - The pack run.
 * @param name - Name of the bundle.
 * @param bundle - The bundle of the scan.
 * @returns The textures to pack, in manifest order.
 */
async function sourcesOf(run: PackRun, name: string, bundle: ManifestBundle): Promise<Source[]> {
  if (name.endsWith(LARGE_BUNDLE)) return run.largeCopies.get(name) ?? [];

  const sources = await readTextures(run, bundle);

  // Remember every texture by the hash of its bytes, for the notes of the same file under two keys.
  for (const source of sources) {
    const { key, sha, file } = source;

    recordTwin(run.twins, name, { key, sha, width: file.width, height: file.height });
    countShrunk(run, source);
  }

  keepLargeCopies(run, name, sources);

  return sources;
}

/**
 * Copies a texture without its exception from `astcAtlas`.
 *
 * @param source - The texture.
 * @returns The texture, the same object when it has none.
 */
function withoutPlain(source: Source): Source {
  if (source.plain === undefined) return source;

  const copy: Source = { ...source };

  delete copy.plain;

  return copy;
}

/**
 * Packs one bundle: its atlas groups become pages, the rest is written loose or copied. A `<bundle>@large` packs the
 * large copies of its bundle the same way, on pages of its own; with none it is written empty.
 *
 * @param run - The pack run, which collects the files to write.
 * @param name - Name of the bundle.
 * @param bundle - The bundle of the scan.
 * @returns The packed bundle.
 */
async function packBundle(
  run: PackRun,
  name: string,
  bundle: ManifestBundle
): Promise<ManifestBundle> {
  const compressed = bundle.astcAtlas === true && run.astc !== undefined;
  const read = await sourcesOf(run, name, bundle);
  // With --no-astc the bundle packs as if it had no `astcAtlas`: nothing is excepted.
  const plan = planGroups(compressed ? read : read.map(source => withoutPlain(source)));

  // The atlas groups first, then what stays a file of its own: what the plan kept out of a group.
  const packed = await packGroups(run, name, plan.groups, compressed);
  const files = [...packed.files, ...(await packLoose(run, name, plan.loose, bundle.files))];

  // A texture on a page costs nothing of its own: the bundle pays for its pages instead.
  const mb = sumMb([...packed.pages, ...files.filter(file => file.atlas === undefined)]);

  return {
    feature: bundle.feature,
    ...(bundle.parent === undefined ? {} : { parent: bundle.parent }),
    ...(bundle.dir === undefined ? {} : { dir: bundle.dir }),
    tier: bundle.tier,
    ...(bundle.release === undefined ? {} : { release: bundle.release }),
    mb,
    ...(packed.pages.length === 0
      ? {}
      : { pages: packed.pages.toSorted((left, right) => left.id.localeCompare(right.id)) }),
    files: files.toSorted((left, right) => left.key.localeCompare(right.key))
  };
}

/**
 * Checks one packed texture against its page and its source.
 *
 * @param bundle - Name of the bundle.
 * @param entry - The packed bundle.
 * @param file - One of its textures.
 * @param source - The same texture in the scan.
 * @returns The problems, empty when the file is right.
 */
function checkTexture(
  bundle: string,
  entry: ManifestBundle,
  file: ManifestFile,
  source: ManifestFile | undefined
): string[] {
  const atlas = file.atlas;

  if ((atlas === undefined) === (file.path === undefined)) {
    return [`the texture "${file.key}" must have either a path or an atlas frame.`];
  }

  if (atlas === undefined) return [];

  if (file.mips === true) {
    return [
      `the texture "${file.key}" has mipmaps, so it must stay loose, but lies on page "${atlas.page}".`
    ];
  }

  const page = entry.pages?.find(candidate => candidate.id === atlas.page);

  if (page === undefined) {
    return [
      `the texture "${file.key}" names page "${atlas.page}", which bundle "${bundle}" does not list.`
    ];
  }

  const problems: string[] = [];
  const inside =
    atlas.x >= 0 &&
    atlas.y >= 0 &&
    atlas.x + atlas.width <= page.width &&
    atlas.y + atlas.height <= page.height;

  if (!inside) {
    problems.push(
      `the frame of "${file.key}" lies outside page "${page.id}" (${page.width}×${page.height}).`
    );
  }

  problems.push(...checkOriginal(file, atlas, source));

  return problems;
}

/**
 * Checks the original image of a packed texture (F198 spec, rule 6): its size (`origWidth ?? sourceWidth ??
 * width`) is the size of its source, a shrunk frame is no larger than what it holds, a trimmed
 * frame's cut (`sourceWidth ?? width` source px) lies inside its original, and a nine-slice is not
 * trimmed.
 *
 * @param file - One packed texture.
 * @param atlas - Its frame.
 * @param source - The same texture in the scan.
 * @returns The problems, empty when the original is right.
 */
function checkOriginal(
  file: ManifestFile,
  atlas: AtlasFrame,
  source: ManifestFile | undefined
): string[] {
  const problems: string[] = [];
  const trim = trimOf(atlas);
  const held = sourceSizeOf(atlas);
  const width = trim?.origWidth ?? held?.sourceWidth ?? atlas.width;
  const height = trim?.origHeight ?? held?.sourceHeight ?? atlas.height;
  const sameSize = width === source?.width && height === source.height;

  // The original has the size of the source, so `nine` stays valid as it is.
  if (!sameSize) {
    problems.push(
      `the frame of "${file.key}" is ${width}×${height}, its source ` +
        `${source?.width ?? 0}×${source?.height ?? 0}.`
    );
  }

  // A shrunk frame holds its source px in fewer atlas px, never in more.
  if (held !== undefined && (atlas.width > held.sourceWidth || atlas.height > held.sourceHeight)) {
    problems.push(
      `the frame of "${file.key}" is ${atlas.width}×${atlas.height}, larger than the ` +
        `${held.sourceWidth}×${held.sourceHeight} it holds.`
    );
  }

  if (trim === undefined) return problems;

  const cutWidth = held?.sourceWidth ?? atlas.width;
  const cutHeight = held?.sourceHeight ?? atlas.height;
  const outsideOriginal =
    trim.offsetX + cutWidth > trim.origWidth || trim.offsetY + cutHeight > trim.origHeight;

  // A trimmed frame lies inside its original.
  if (outsideOriginal) {
    problems.push(
      `the frame of "${file.key}" lies outside its original (${trim.origWidth}×${trim.origHeight}).`
    );
  }

  // A nine-slice keeps its borders, so it is never trimmed.
  if (file.nine !== undefined) {
    problems.push(`the texture "${file.key}" has nine-slice borders, so it must not be trimmed.`);
  }

  return problems;
}

/**
 * Checks the ASTC part of one packed texture against the scan: a marked picture carries an `astc` object when the
 * pack ran with ASTC, and no texture carries `astc` when it ran without.
 *
 * @param file - One packed texture.
 * @param source - The same texture in the scan.
 * @param astc - Whether the pack ran with ASTC on.
 * @returns The problems, empty when the file is right.
 */
function checkAstc(file: ManifestFile, source: ManifestFile | undefined, astc: boolean): string[] {
  if (!astc) {
    return file.astc === undefined
      ? []
      : [`the texture "${file.key}" carries astc, but the pack ran with --no-astc.`];
  }

  if (source?.astc !== true || typeof file.astc === "object") return [];

  return [`the texture "${file.key}" is marked for astc, but the pack has no KTX2 for it.`];
}

/**
 * Checks the compressed pages of a pack: with ASTC on every main page of a bundle with `astcAtlas` has its KTX2, with
 * `--no-astc` no page has one.
 *
 * @param source - The manifest of the scan.
 * @param packed - The packed manifest.
 * @param astc - Whether the pack ran with ASTC on.
 * @returns One sentence per wrong page.
 */
function checkAtlasPages(source: Manifest, packed: Manifest, astc: boolean): string[] {
  return Object.entries(packed.bundles).flatMap(([name, bundle]) =>
    (bundle.pages ?? []).flatMap(page => {
      if (!astc) {
        return page.astc === undefined
          ? []
          : [`the page "${page.id}" carries astc, but the pack runs with --no-astc.`];
      }

      const wanted =
        source.bundles[name]?.astcAtlas === true && page.id.startsWith(`${name}/main-`);

      return wanted && page.astc === undefined
        ? [`the page "${page.id}" is of a bundle with astcAtlas, but the pack has no KTX2 for it.`]
        : [];
    })
  );
}

/**
 * Checks that every KTX2 a packed manifest names is one of the files the pack writes.
 *
 * @param packed - The packed manifest.
 * @param outputs - POSIX path inside the pack folder to the bytes it gets.
 * @returns One sentence per missing file, empty when every one is there.
 * @example
 * ```ts
 * checkAstcOutputs({ version: 2, bundles: {} }, new Map()); // []
 * ```
 */
export function checkAstcOutputs(
  packed: Manifest,
  outputs: ReadonlyMap<string, Uint8Array>
): string[] {
  return Object.values(packed.bundles).flatMap(bundle =>
    [
      ...bundle.files.map(file => ({ name: file.key, astc: file.astc })),
      ...(bundle.pages ?? []).map(page => ({ name: page.id, astc: page.astc }))
    ].flatMap(({ name, astc }) =>
      typeof astc === "object" && !outputs.has(astc.path)
        ? [`the KTX2 "${astc.path}" of "${name}" is not among the files of the pack.`]
        : []
    )
  );
}

/**
 * Indexes the files of a manifest by key: the entry and the name of its bundle. A key that lands twice keeps its
 * first place; the landing count names it anyway.
 *
 * @param manifest - The manifest.
 * @param files - Where each entry goes.
 * @param bundles - Where the bundle of each key goes.
 */
function indexFiles(
  manifest: Manifest,
  files: Map<string, ManifestFile>,
  bundles: Map<string, string>
): void {
  for (const [name, bundle] of Object.entries(manifest.bundles)) {
    for (const file of bundle.files) {
      if (files.has(file.key)) continue;

      files.set(file.key, file);
      bundles.set(file.key, name);
    }
  }
}

/**
 * Checks a packed manifest against the scan it came from: every key landed exactly once, as a
 * page frame or a file; every frame names a page of its own bundle, lies inside it and belongs to an
 * original of the size of its source (`origWidth ?? sourceWidth ?? width`), so `nine` stays valid
 * as it is; a shrunk frame is no larger than what it holds; a trimmed frame lies inside its
 * original, and a texture with `nine` is never trimmed; a mipmapped texture is never a frame. With `astc` true
 * every texture the scan marked carries an `astc` object; with `astc` false no texture carries `astc` at all.
 * A large copy `<key>#large` is checked against the scan entry of `<key>`: it lies in `<bundle>@large` of that
 * picture's bundle, answers the same source size as the small copy, lands once while the small copy keeps
 * `drawnLarge`, and `<key>` is in `<bundle>`; a `<bundle>@large` holds large copies only and comes from the scan.
 *
 * @param source - The manifest of the scan.
 * @param packed - The packed manifest.
 * @param astc - Whether the pack ran with ASTC on; false after `--no-astc`.
 * @returns One sentence per problem, empty when the pack is right.
 * @example
 * ```ts
 * checkPacked(emptyManifest(), { version: 2, bundles: {} }, true); // []
 * ```
 */
export function checkPacked(source: Manifest, packed: Manifest, astc = true): string[] {
  const problems: string[] = [];
  const index: PackIndex = {
    scanned: emptyMap(),
    scannedIn: emptyMap(),
    packedFiles: emptyMap(),
    packedIn: emptyMap()
  };
  const landed = emptyMap<string, number>();

  // Index the scan and the pack by key: the textures are checked against their sources, a large copy against its
  // picture's.
  indexFiles(source, index.scanned, index.scannedIn);
  indexFiles(packed, index.packedFiles, index.packedIn);

  // Count where every key landed and check each packed texture against its page and source.
  for (const [name, entry] of Object.entries(packed.bundles)) {
    for (const file of entry.files) {
      landed.set(file.key, (landed.get(file.key) ?? 0) + 1);

      if ((file.kind ?? "texture") === "texture") {
        problems.push(...checkPackedTexture(index, { name, entry, file }, astc));
      }
    }
  }

  return [
    ...problems,
    ...checkAtlasPages(source, packed, astc),
    ...checkLargeBundles(source, packed),
    ...landingProblems(index, landed)
  ];
}

/**
 * Checks one packed texture against its page and its source; a large copy against the source of its picture, and
 * where it lies.
 *
 * @param index - The scan and the pack by key.
 * @param at - Where the texture lies.
 * @param at.name - Name of the packed bundle.
 * @param at.entry - The packed bundle.
 * @param at.file - The texture.
 * @param astc - Whether the pack ran with ASTC on.
 * @returns The problems, empty when it is right.
 */
function checkPackedTexture(
  index: PackIndex,
  at: { name: string; entry: ManifestBundle; file: ManifestFile },
  astc: boolean
): string[] {
  const { name, entry, file } = at;
  const large = file.key.endsWith(LARGE_KEY);
  const scan = index.scanned.get(large ? file.key.slice(0, -LARGE_KEY.length) : file.key);

  return [
    ...checkTexture(name, entry, file, scan),
    ...checkAstc(file, scan, astc),
    ...(large ? checkLargeCopy(index, name, file) : [])
  ];
}

/**
 * Tells whether a file already holds these bytes, so an unchanged file is not written again.
 *
 * @param file - Path of the file.
 * @param bytes - What it should hold.
 * @returns True when it does.
 */
async function holds(file: string, bytes: Uint8Array): Promise<boolean> {
  try {
    return Buffer.from(await readFile(file)).equals(bytes);
  } catch {
    return false;
  }
}

/**
 * Writes one file when its bytes changed.
 *
 * @param file - Path of the file.
 * @param bytes - What it should hold.
 */
async function writeChanged(file: string, bytes: Uint8Array): Promise<void> {
  if (await holds(file, bytes)) return;

  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, bytes);
}

/**
 * Prunes one entry of a folder: a sub-folder is pruned and removed once empty, a kept file stays,
 * any other file is deleted.
 *
 * @param folder - The folder that holds the entry.
 * @param entry - The entry as `readdir` listed it.
 * @param keep - Absolute paths of the files to keep.
 * @returns True when the entry is gone afterwards.
 */
async function pruneEntry(
  folder: string,
  entry: Dirent,
  keep: ReadonlySet<string>
): Promise<boolean> {
  const target = path.join(folder, entry.name);

  if (entry.isDirectory()) {
    if (!(await prune(target, keep))) return false;

    await rmdir(target);

    return true;
  }

  if (keep.has(target)) return false;

  await rm(target, { force: true });

  return true;
}

/**
 * Deletes every file under a folder that is not kept, and every folder that ends up empty.
 *
 * @param folder - The folder to prune.
 * @param keep - Absolute paths of the files to keep.
 * @returns True when the folder is empty afterwards.
 */
async function prune(folder: string, keep: ReadonlySet<string>): Promise<boolean> {
  let empty = true;

  for (const entry of await readdir(folder, { withFileTypes: true })) {
    if (!(await pruneEntry(folder, entry, keep))) empty = false;
  }

  return empty;
}

/**
 * Writes the pack folder: every output whose bytes changed, then the manifest, then the prune
 * that leaves exactly what the manifest references, plus `manifest.json`.
 *
 * @param options - The pack folder and the manifest file.
 * @param options.out - The pack folder.
 * @param options.manifestFile - Where the packed manifest goes.
 * @param outputs - POSIX path inside the pack folder to the bytes it gets.
 * @param manifestText - The packed manifest as `emitManifest` wrote it.
 * @returns The bytes of every output.
 */
async function writePack(
  options: { out: string; manifestFile: string },
  outputs: ReadonlyMap<string, Uint8Array>,
  manifestText: string
): Promise<number> {
  const out = path.resolve(options.out);
  const manifestFile = path.resolve(options.manifestFile);
  const keep = new Set([manifestFile, path.join(out, MANIFEST_NAME)]);
  let bytes = 0;

  for (const [relative, content] of outputs) {
    const file = path.join(out, ...relative.split("/"));

    keep.add(file);
    bytes += content.byteLength;
    await writeChanged(file, content);
  }

  await writeChanged(manifestFile, new TextEncoder().encode(manifestText));
  await mkdir(out, { recursive: true });
  await prune(out, keep);

  return bytes;
}

/**
 * Tells whether the pack folder holds the game sources: pruning it would delete them.
 *
 * @param out - The pack folder.
 * @param root - The game source root.
 * @returns True when the root is the pack folder or inside it.
 */
function holdsSources(out: string, root: string): boolean {
  const relative = path.relative(path.resolve(out), path.resolve(root));

  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

/**
 * Tells whether a packed file is a texture written as a file of its own, not cut out of a page.
 *
 * @param file - A file of the packed manifest.
 * @returns `true` for a loose texture.
 */
function isLooseFile(file: ManifestFile): boolean {
  return file.kind === undefined && file.path !== undefined;
}

/**
 * Counts the atlas pages of the packed bundles.
 *
 * @param bundles - The packed bundles.
 * @returns How many pages they hold together.
 */
function countPages(bundles: readonly ManifestBundle[]): number {
  return bundles.reduce((count, bundle) => count + (bundle.pages?.length ?? 0), 0);
}

/**
 * Counts the loose textures of the packed bundles.
 *
 * @param bundles - The packed bundles.
 * @returns How many textures stayed files of their own.
 */
function countLoose(bundles: readonly ManifestBundle[]): number {
  return bundles.reduce(
    (count, bundle) => count + bundle.files.filter(file => isLooseFile(file)).length,
    0
  );
}

/**
 * Packs the art of a game for production: per bundle, the textures of the `fx` group and of the
 * `main` group go onto WebP atlas pages (2048 px at most; 2 px padding and border with each frame's edge extruded 1 px
 * into it, never rotated), a texture that is not a nine-slice is cropped to its visible pixels and
 * the manifest keeps where the crop lay in the original (F198). With `density`, a texture with a
 * `drawn` size is packed at that size (`scaleOf`), on its page or in its loose WebP, and its entry
 * keeps answering its source size: the frame says what it holds (`sourceWidth`, `sourceHeight`). A `main` texture above `LOOSE_SIDE`, a
 * mipmapped one and a group of one stay loose files; a texture too large for the page is a
 * problem. Fonts and sounds are copied, every file name carries the hash of its
 * bytes, and the packed manifest (version 2) names it all. Nothing is written while a problem is
 * open; afterwards the pack folder holds exactly what the manifest references, plus
 * `manifest.json`. Two runs on the same tree and the same `sharp` write the same bytes. A picture the scan marked
 * for ASTC is loose and also gets a KTX2 of premultiplied ASTC 4×4 levels, encoded by ARM astcenc from `PATH` (or
 * `astcEncoder`) one encode at a time, named in its entry's `astc`; with `astc: false` it gets its WebP only.
 *
 * @param options - The sources, the scanned manifest, the pack folder, the manifest file, the cache, the density and
 *   the ASTC switch and encoder.
 * @returns The packed manifest and what was written.
 * @throws {Error} One error that lists every problem, when `sharp` is missing, when a picture is marked and
 *   astcenc is not on `PATH`, or when the pack folder holds the sources.
 * @example
 * ```ts
 * // After `scanAssets` read the features of the game. `cache: false` skips the cache.
 * const { manifest, pages, cacheHits, astc } = await packAssets({
 *   root: "src", manifest: scanned, cache: "node_modules/.cache/moku-game-pack",
 *   out: "dist/assets", manifestFile: "dist/assets/manifest.json"
 * });
 * // manifest.version: 2; on a second run with the same art, cacheHits equals pages;
 * // astc.pictures: the marked pictures that got a .ktx2, 0 for a game whose bundles have no "astc"
 * ```
 */
export async function packAssets(options: PackOptions): Promise<PackResult> {
  if (holdsSources(options.out, options.root)) {
    throw new Error(
      `[game] assets: the pack folder "${options.out}" holds the game sources.\n` +
        '  Give the pack a folder of its own, like "dist/assets".'
    );
  }

  const astcOn = options.astc !== false;
  // Found before sharp loads and anything is read: a pack that needs astcenc without it writes nothing.
  const needsAstcenc = astcOn && options.astcEncoder === undefined;
  const binary = needsAstcenc ? lookUpAstcenc(options.manifest, options.astcTry) : undefined;
  const encoder = await loadEncoder();
  const owned =
    binary === undefined
      ? undefined
      : await createAstcenc(binary, runProcess, encoder.png, encoder.decode);
  const astcEncoder = options.astcEncoder ?? owned;
  const hasAstcRun = astcOn && astcEncoder !== undefined;

  try {
    const run: PackRun = {
      root: options.root,
      cache: options.cache,
      encoder,
      outputs: emptyMap(),
      problems: [],
      cacheHits: 0,
      twins: emptyMap(),
      density: options.density,
      shrunk: 0,
      savedMb: 0,
      astc: hasAstcRun
        ? { encoder: astcEncoder, serial: createSerial(), pictures: 0, ktx2Bytes: 0 }
        : undefined,
      astcTry: options.astcTry,
      tried: [],
      atlas: [],
      plainIds: [],
      largeCopies: emptyMap(),
      large: 0,
      largeMb: 0,
      looseHashes: emptyMap()
    };

    return await packRun(run, options, astcOn);
  } finally {
    await owned?.dispose();
  }
}

/**
 * Names the first bundle, in name order, with a texture the scan marked for ASTC.
 *
 * @param manifest - The scanned manifest.
 * @returns The bundle name, or `undefined` when nothing is marked.
 * @example
 * ```ts
 * markedBundle({ version: 1, bundles: {} }); // undefined
 * ```
 */
function markedBundle(manifest: Manifest): string | undefined {
  return Object.keys(manifest.bundles)
    .toSorted((left, right) => left.localeCompare(right))
    .find(name => manifest.bundles[name]?.files.some(file => file.astc === true) === true);
}

/**
 * Names the first bundle, in name order, with `astcAtlas`.
 *
 * @param manifest - The scanned manifest.
 * @returns The bundle name, or `undefined` when there is none.
 * @example
 * ```ts
 * atlasBundle({ version: 1, bundles: {} }); // undefined
 * ```
 */
function atlasBundle(manifest: Manifest): string | undefined {
  return Object.keys(manifest.bundles)
    .toSorted((left, right) => left.localeCompare(right))
    .find(name => manifest.bundles[name]?.astcAtlas === true);
}

/**
 * Looks ARM astcenc up on `PATH` for a pack with a marked picture (P5), `astcAtlas` or `--astc-try`. Any other pack never looks.
 *
 * @param manifest - The scanned manifest.
 * @param asked - What `--astc-try` asks.
 * @returns The path of astcenc, or `undefined` when nothing needs it.
 * @throws {Error} When something needs it and astcenc is not on `PATH`.
 */
function lookUpAstcenc(manifest: Manifest, asked: AstcTry | undefined): string | undefined {
  const marked = markedBundle(manifest);
  const atlas = atlasBundle(manifest);

  if (marked === undefined && atlas === undefined && asked === undefined) return undefined;

  const binary = findAstcenc(process.env.PATH, isExecutableFile);

  if (binary !== undefined) return binary;

  let what = '"--astc-try"';

  if (atlas !== undefined) what = `"astcAtlas" in bundle "${atlas}"`;
  if (marked !== undefined) what = `"astc" in bundle "${marked}"`;

  throw new Error(
    `[game] assets: ${what} needs ARM astcenc.\n` +
      "  Install it from https://github.com/ARM-software/astc-encoder/releases onto PATH, or build with --no-astc."
  );
}

/**
 * Runs one pack once its encoders are there: every bundle in name order, the checks, then the pack folder.
 *
 * @param run - The pack run.
 * @param options - The pack folder and the manifest file, and the scan.
 * @param astcOn - Whether the pack runs with ASTC.
 * @returns What was written.
 * @throws {Error} One error that lists every problem.
 */
async function packRun(run: PackRun, options: PackOptions, astcOn: boolean): Promise<PackResult> {
  const packed = emptyMap<string, ManifestBundle>();
  const names = Object.keys(options.manifest.bundles).toSorted((left, right) =>
    left.localeCompare(right)
  );
  // The `@large` bundles last: each packs what its bundle left in the run.
  const order = [
    ...names.filter(name => !name.endsWith(LARGE_BUNDLE)),
    ...names.filter(name => name.endsWith(LARGE_BUNDLE))
  ];

  // Pack every bundle.
  for (const name of order) {
    const bundle = options.manifest.bundles[name];

    if (bundle !== undefined) packed.set(name, await packBundle(run, name, bundle));
  }

  // The manifest lists them in name order.
  const listed: Record<string, ManifestBundle> = {};

  for (const name of names) {
    const bundle = packed.get(name);

    if (bundle !== undefined) listed[name] = bundle;
  }

  // Once every bundle is packed: the loose pictures that share one texture at runtime get their `twin` (F302).
  const shared = markShared(listed, run.looseHashes);
  const bundles = shared.bundles;
  const manifest: Manifest = { version: 2, bundles };

  run.problems.push(...askedProblems(options.astcTry, run.plainIds));

  // A key that fits no page already has its problem; the checks are for the pack that went through.
  if (run.problems.length === 0) {
    run.problems.push(
      ...checkPacked(options.manifest, manifest, astcOn),
      ...checkAstcOutputs(manifest, run.outputs)
    );
  }

  if (run.problems.length > 0) throw collected(run.problems);

  // Write the pack folder, then report what was written.
  const bytes =
    options.dry === true ? 0 : await writePack(options, run.outputs, emitManifest(manifest));
  const all = Object.values(bundles);

  return {
    manifest,
    pages: countPages(all),
    loose: countLoose(all),
    bytes,
    cacheHits: run.cacheHits,
    notes: twinNotes(run.twins),
    shrunk: run.shrunk,
    savedMb: roundMb(run.savedMb),
    astc: {
      pictures: run.astc?.pictures ?? 0,
      ktx2Mb: bytesToMb(run.astc?.ktx2Bytes ?? 0)
    },
    astcTry: run.tried,
    astcAtlas: run.atlas,
    large: run.large,
    largeMb: roundMb(run.largeMb),
    shared: { pictures: shared.pictures, textures: shared.textures }
  };
}
