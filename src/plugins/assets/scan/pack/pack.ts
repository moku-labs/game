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
import { type CachedImage, cacheKey, readCache, sha256, writeCache } from "./cache";
import { type Copied, copyAudio, copyFont, copyLoose, extensionOf, readSource } from "./copy";
import { type Encoder, loadEncoder, type PagePart, type Pixels } from "./encode";
import { type Group, planGroups } from "./groups";
import { type Boxed, type LayoutFrame, layoutGroup, type SourceSize, type Trim } from "./layout";
import { type AstcRun, bytesToMb, packMarked, roundMb } from "./marked";
import { contentHash, looseName, pageId, pageName } from "./names";
import { recordTwin, type Twins, twinNotes } from "./notes";
import { splitRepeats, withRepeats } from "./repeats";
import { SCALE_PARTS, scaleOf, targetOf } from "./shrink";
import { cropPixels, TRIM_MARGIN, trimBox } from "./trim";

/**
 * What one pack is told: where the sources are, what the scan found and where everything goes.
 */
export type PackOptions = {
  /** Path of the game source root: the `path` of every file of `manifest` is relative to it. */
  root: string;
  /** The manifest the scan produced (version 1, loose files). */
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
  /** The name of a `<bundle>@large` to the large copies its bundle's pictures with two sizes get, in key order. */
  largeCopies: Map<string, Source[]>;
  /** The large copies written so far. */
  large: number;
  /** Their decoded MB, not rounded yet. */
  largeMb: number;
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
 * Lists the keys of two maps once each, for the same reason as `emptyMap`.
 *
 * @param left - One map.
 * @param right - Another map.
 * @returns Every key of either, without repeats.
 */
function keysOfBoth(
  left: ReadonlyMap<string, unknown>,
  right: ReadonlyMap<string, unknown>
): string[] {
  return [...new Set([...left.keys(), ...right.keys()])];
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
 * Copies a scanned entry without its `drawnLarge`: the small copy of a picture that gets no large copy.
 *
 * @param file - The texture of the scan.
 * @returns The entry, the same object when it carries no large size.
 */
function withoutLarge(file: ManifestFile): ManifestFile {
  if (file.drawnLarge === undefined) return file;

  const copy: ManifestFile = { ...file };

  delete copy.drawnLarge;

  return copy;
}

/**
 * Makes the large copy of a picture with two drawn sizes from its small copy: the key `<key>#large`, `drawn` the large
 * size, no `drawnLarge`, the same source bytes and size, at the scale of `scaleOf` for the large size (1, the source,
 * above `SHRINK_AT`). A small copy at scale 1 has none.
 *
 * @param source - The small copy, as `readTextures` read it.
 * @param density - Canvas px a unit of the pack.
 * @returns The large copy, or `undefined` for a picture without one.
 */
function largeCopyOf(source: Source, density: number | undefined): Source | undefined {
  const { drawnLarge } = source.file;

  // `readTextures` took `drawnLarge` off a small copy at scale 1: the picture is no larger than the small size.
  if (drawnLarge === undefined) return undefined;

  const file: ManifestFile = {
    ...withoutLarge(source.file),
    key: `${source.key}${LARGE_KEY}`,
    drawn: drawnLarge
  };
  const scale = scaleOf(file, density);
  const target = targetOf(file.width, file.height, scale);

  return { ...source, key: file.key, width: target.width, height: target.height, file, scale };
}

/**
 * Keeps the large copies of a bundle's pictures with two sizes for its `<bundle>@large`, and counts them with their
 * decoded MB for the summary.
 *
 * @param run - The pack run.
 * @param name - Name of the bundle of the small copies.
 * @param sources - Its small copies.
 */
function keepLargeCopies(run: PackRun, name: string, sources: readonly Source[]): void {
  const copies = sources.flatMap(source => largeCopyOf(source, run.density) ?? []);

  if (copies.length === 0) return;

  run.largeCopies.set(`${name}${LARGE_BUNDLE}`, copies);
  run.large += copies.length;

  for (const copy of copies) run.largeMb += textureMb(copy.width, copy.height, copy.mips === true);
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
        // A small copy at its source size needs no large one (R3): its entry stops announcing it.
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
  const key = cacheKey({
    kind: "atlas",
    sharp: run.encoder.version,
    members: members.map(member => ({
      key: member.key,
      source: member.sha,
      nine: member.file.nine,
      scale: member.scale
    }))
  });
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
    outputs: [...webp.outputs, marked.output]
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
  if (file.astc === undefined) return file;

  const copy: ManifestFile = { ...file };

  delete copy.astc;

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

  const name = looseName(bundle, source.key, contentHash(bytes), "webp");
  const mb = shrunk ? textureMb(source.width, source.height, source.mips === true) : source.file.mb;

  return {
    file: { ...withoutAstc(source.file), path: name, mb },
    outputs: [{ path: name, bytes }]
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
 * Packs the atlas groups of one bundle into pages, and writes the entry of every texture on them.
 *
 * @param run - The pack run, which collects the files to write.
 * @param bundle - Name of the bundle.
 * @param groups - The atlas groups of the bundle with their textures.
 * @returns The pages and the packed textures.
 */
async function packGroups(
  run: PackRun,
  bundle: string,
  groups: ReadonlyMap<Group, readonly Source[]>
): Promise<PackedGroups> {
  const packed: PackedGroups = { pages: [], files: [] };

  for (const [group, members] of groups) {
    const images = await packGroup(run, bundle, group, members);
    const byKey = new Map(members.map(member => [member.key, member.file]));

    // Each page is named by its content; its textures point at its id.
    for (const [index, image] of images.entries()) {
      const name = pageName(bundle, group, index, contentHash(image.bytes));
      const page = writePage(run, pageId(bundle, group, index), name, image);

      packed.pages.push(page);
      packed.files.push(...framedFiles(image, page.id, byKey));
    }
  }

  return packed;
}

/**
 * Writes what stays a file of its own: the loose textures as WebP, the fonts and the sounds as
 * copies.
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
  const sources = await sourcesOf(run, name, bundle);
  const plan = planGroups(sources);

  // The atlas groups first, then what stays a file of its own: what the plan kept out of a group.
  const packed = await packGroups(run, name, plan.groups);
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
 * Checks the original image of a packed texture (F198, R6): its size (`origWidth ?? sourceWidth ??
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
    bundle.files.flatMap(file =>
      typeof file.astc === "object" && !outputs.has(file.astc.path)
        ? [`the KTX2 "${file.astc.path}" of "${file.key}" is not among the files of the pack.`]
        : []
    )
  );
}

/** The scan and the pack indexed for `checkPacked`: every key to its entry and to its bundle, on both sides. */
type PackIndex = {
  scanned: Map<string, ManifestFile>;
  scannedIn: Map<string, string>;
  packedFiles: Map<string, ManifestFile>;
  packedIn: Map<string, string>;
};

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
 * Tells the size a packed texture answers: its original (`origWidth ?? sourceWidth ?? width` of its frame), or the
 * size of a loose entry.
 *
 * @param file - One packed texture.
 * @returns Width and height in source px.
 */
function answeredSize(file: ManifestFile): { width: number; height: number } {
  const atlas = file.atlas;

  if (atlas === undefined) return { width: file.width, height: file.height };

  return {
    width: atlas.origWidth ?? atlas.sourceWidth ?? atlas.width,
    height: atlas.origHeight ?? atlas.sourceHeight ?? atlas.height
  };
}

/**
 * Checks one large copy `<key>#large` (R4): its picture has two sizes in the scan, it lies in `<bundle>@large` of that
 * picture's bundle, the small copy is in that bundle and still announces it, and a loose copy answers the source size
 * (a frame is checked by `checkOriginal`). The landing count is checked by the caller.
 *
 * @param index - The scan and the pack by key.
 * @param name - The packed bundle the copy lies in.
 * @param file - The large copy.
 * @returns The problems, empty when it is right.
 */
function checkLargeCopy(index: PackIndex, name: string, file: ManifestFile): string[] {
  const key = file.key.slice(0, -LARGE_KEY.length);
  const picture = index.scanned.get(key);
  const bundle = index.scannedIn.get(key);

  if (picture?.drawnLarge === undefined || bundle === undefined) {
    return [
      `the large copy "${file.key}" has no picture "${key}" with two drawn sizes in the scan.`
    ];
  }

  const home = `${bundle}${LARGE_BUNDLE}`;

  if (name !== home)
    return [`the large copy "${file.key}" lies in bundle "${name}", not in "${home}".`];

  const small = index.packedFiles.get(key);

  if (small === undefined || index.packedIn.get(key) !== bundle) {
    return [`the large copy "${file.key}" has no "${key}" in bundle "${bundle}".`];
  }

  if (small.drawnLarge === undefined) {
    return [`the large copy "${file.key}" landed, but "${key}" keeps no drawnLarge.`];
  }

  const { width, height } = answeredSize(file);

  if (file.atlas !== undefined || (width === picture.width && height === picture.height)) return [];

  return [
    `the large copy "${file.key}" is ${width}×${height}, its source ${picture.width}×${picture.height}.`
  ];
}

/**
 * Checks what a `<bundle>@large` may hold and be: only large copies, and only when the scan generated it.
 *
 * @param source - The manifest of the scan.
 * @param packed - The packed manifest.
 * @returns The problems, empty when every `@large` bundle is right.
 */
function checkLargeBundles(source: Manifest, packed: Manifest): string[] {
  return Object.entries(packed.bundles).flatMap(([name, bundle]) => {
    if (!name.endsWith(LARGE_BUNDLE)) return [];
    if (source.bundles[name] === undefined) {
      return [`the bundle "${name}" is in the pack but not in the scan.`];
    }

    return bundle.files
      .filter(file => !file.key.endsWith(LARGE_KEY))
      .map(file => `the bundle "${name}" holds "${file.key}", which is not a large copy.`);
  });
}

/**
 * Says how often a key must land: once for a key of the scan; for a large copy, once when its small copy announces it
 * (`drawnLarge` kept) and never otherwise; `undefined` for a key the pack made up.
 *
 * @param index - The scan and the pack by key.
 * @param key - A key of either side.
 * @returns The count, or `undefined`.
 */
function expectedLandings(index: PackIndex, key: string): number | undefined {
  if (index.scanned.has(key)) return 1;
  if (!key.endsWith(LARGE_KEY)) return undefined;

  const small = index.packedFiles.get(key.slice(0, -LARGE_KEY.length));

  return small?.drawnLarge === undefined ? 0 : 1;
}

/**
 * Lists the large copies the small copies of a pack announce (`drawnLarge` kept) that never landed.
 *
 * @param index - The scan and the pack by key.
 * @param landed - Every packed key to how often it landed.
 * @returns The keys `<key>#large` that are missing.
 */
function announcedCopies(index: PackIndex, landed: ReadonlyMap<string, number>): string[] {
  return [...index.packedFiles.values()]
    .filter(file => file.drawnLarge !== undefined && !file.key.endsWith(LARGE_KEY))
    .map(file => `${file.key}${LARGE_KEY}`)
    .filter(key => !landed.has(key));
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

  return [...problems, ...checkLargeBundles(source, packed), ...landingProblems(index, landed)];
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
 * Checks that every key of either side, and every large copy a small copy announces, landed as often as it must.
 *
 * @param index - The scan and the pack by key.
 * @param landed - Every packed key to how often it landed.
 * @returns One sentence per key that is wrong.
 */
function landingProblems(index: PackIndex, landed: ReadonlyMap<string, number>): string[] {
  const problems: string[] = [];

  for (const key of [...keysOfBoth(index.scanned, landed), ...announcedCopies(index, landed)]) {
    const count = landed.get(key) ?? 0;
    const expected = expectedLandings(index, key);

    // A large copy the small one does not announce has its own sentence (`checkLargeCopy`).
    if (expected === undefined) {
      problems.push(`the key "${key}" is in the pack but not in the scan.`);
    } else if (count !== expected && expected !== 0) {
      problems.push(`the key "${key}" landed ${count} times, not once.`);
    }
  }

  return problems;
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
  const binary = needsAstcenc ? lookUpAstcenc(options.manifest) : undefined;
  const encoder = await loadEncoder();
  const owned =
    binary === undefined ? undefined : await createAstcenc(binary, runProcess, encoder.png);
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
      largeCopies: emptyMap(),
      large: 0,
      largeMb: 0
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
 * Looks ARM astcenc up on `PATH` for a pack with a marked picture (P5). A pack that marks nothing never looks.
 *
 * @param manifest - The scanned manifest.
 * @returns The path of astcenc, or `undefined` when nothing is marked.
 * @throws {Error} When a picture is marked and astcenc is not on `PATH`.
 */
function lookUpAstcenc(manifest: Manifest): string | undefined {
  const bundle = markedBundle(manifest);

  if (bundle === undefined) return undefined;

  const binary = findAstcenc(process.env.PATH, isExecutableFile);

  if (binary !== undefined) return binary;

  throw new Error(
    `[game] assets: "astc" in bundle "${bundle}" needs ARM astcenc.\n` +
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
  const bundles: Record<string, ManifestBundle> = {};

  for (const name of names) {
    const bundle = packed.get(name);

    if (bundle !== undefined) bundles[name] = bundle;
  }

  const manifest: Manifest = { version: 2, bundles };

  // A key that fits no page already has its problem; the checks are for the pack that went through.
  if (run.problems.length === 0) {
    run.problems.push(
      ...checkPacked(options.manifest, manifest, astcOn),
      ...checkAstcOutputs(manifest, run.outputs)
    );
  }

  if (run.problems.length > 0) throw collected(run.problems);

  // Write the pack folder, then report what was written.
  const bytes = await writePack(options, run.outputs, emitManifest(manifest));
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
    large: run.large,
    largeMb: roundMb(run.largeMb)
  };
}
