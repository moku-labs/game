/**
 * @file assets packer, build time — the KTX2 of a compressed atlas page (`astcAtlas` and `--astc-try`, F275). It is
 * made from the composed pixels of the page, not from its lossy WebP, and every frame is compared with what the WebP
 * of the plain layout shows of it, so a person is told where to look.
 */
import { blockBytes } from "../../ktx2";
import type { AtlasPage } from "../../types";
import { type AstcEntry, astcPageKey, readAstcCache, writeAstcCache } from "./cache";
import { edgeError } from "./edge";
import type { Pixels } from "./encode";
import { writeKtx2 } from "./ktx2";
import type { LayoutFrame } from "./layout";
import { bytesToMb, type MarkedContext, premultiply, roundMb } from "./marked";

/** What `--astc-try` asks of a pack. */
export type AstcTry = {
  /** The ids of the pages, or `"passing"` for every main page with no frame worse than its WebP by more than `edge`. */
  pages: "passing" | readonly string[];
  /** The limit: how much larger the edge error of a frame may be than its WebP's, in 0–255. */
  edge: number;
};

/** How one frame of a compressed page compares: the edge error of the WebP and of the ASTC, in 0–255. */
export type TriedFrame = { key: string; webp: number; astc: number };

/** One page that was looked at: of the plain layout under `--astc-try`, a compressed one under `astcAtlas`. */
export type TriedPage = {
  id: string;
  /** Whether the pack wrote it compressed. */
  taken: boolean;
  /** The MB of the page as RGBA, and the block MB of its frames compressed. */
  rgbaMb: number;
  mb: number;
  /** How many compressed pages its frames take. */
  pages: number;
  /** How many frames lie on it. */
  frames: number;
  /** How much worse than its WebP the worst of them is at the edge, in 0–255; 0 without a frame that has one. */
  excess: number;
  /** How many of them are worse than their WebP by more than the limit. */
  worse: number;
  /** Those frames, the worst first. */
  worst: TriedFrame[];
};

/** One compressed page as the pack laid it out. */
export type PageSource = {
  id: string;
  /** The cache key of its group, which its pixels follow from, and its place in the group. */
  group: string;
  index: number;
  frames: readonly LayoutFrame[];
  width: number;
  height: number;
  /** Composes the straight pixels of the page; asked only when the cache has no KTX2 of it. */
  pixels: () => Promise<Pixels>;
};

/** A compressed page: its KTX2, its manifest object and the edge errors of its frames. */
export type Compressed = {
  bytes: Uint8Array;
  astc: Omit<NonNullable<AtlasPage["astc"]>, "path">;
  frames: ReadonlyArray<{ key: string; edge: number }>;
};

/** The limit of `--astc-edge` when it is not given: what a person saw no difference at. */
export const ASTC_EDGE = 0.97;

/**
 * The edge errors of the frames of a page in one copy of it.
 *
 * @param frames - The frames of the page.
 * @param original - The page, premultiplied.
 * @param copy - The copy, premultiplied.
 * @returns One entry per frame with a soft edge.
 */
export function edgesOf(
  frames: readonly LayoutFrame[],
  original: Pixels,
  copy: Pixels
): Array<{ key: string; edge: number }> {
  return frames.flatMap(frame => {
    const edge = edgeError(original, copy, frame);

    return edge === undefined ? [] : [{ key: frame.key, edge }];
  });
}

/**
 * Encodes one page and measures its frames.
 *
 * @param context - The pack run.
 * @param page - The page; its sides are multiples of 4.
 * @returns The cache entry with the edge errors, and the KTX2.
 * @throws {Error} When the encoder wrote a wrong number of blocks.
 */
async function encodePage(
  context: MarkedContext,
  page: PageSource
): Promise<{ entry: AstcEntry; ktx2: Uint8Array }> {
  const { encoder } = context.astc;
  const original = premultiply(await page.pixels());
  const blocks = await encoder.encode(original);
  const expected = blockBytes(page.width, page.height);

  if (blocks.length !== expected) {
    throw new Error(`${blocks.length} bytes of blocks, not ${expected}`);
  }

  // An encoder of a test or a tool may not decode: its pages are packed without a comparison.
  const copy = await encoder.decode?.(blocks, page.width, page.height);

  return {
    entry: {
      width: page.width,
      height: page.height,
      contentWidth: page.width,
      contentHeight: page.height,
      levels: [blocks.length],
      frames: copy === undefined ? [] : edgesOf(page.frames, original, copy)
    },
    ktx2: writeKtx2({ width: page.width, height: page.height, levels: [blocks] })
  };
}

/**
 * Compresses one page: its KTX2 from the cache or encoded through the pack's one queue. A failing encode is a problem
 * of the pack.
 *
 * @param context - The pack run.
 * @param page - The page.
 * @returns The compressed page, or `undefined` after a problem.
 */
export async function compressPage(
  context: MarkedContext,
  page: PageSource
): Promise<Compressed | undefined> {
  const key = astcPageKey({
    group: page.group,
    index: page.index,
    encoder: context.astc.encoder.version
  });
  let made = await readAstcCache(context.cache, key);

  if (made?.entry.frames === undefined) {
    try {
      made = await context.astc.serial(() => encodePage(context, page));
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);

      context.problems.push(`astcenc failed on the page "${page.id}": ${reason}.`);

      return undefined;
    }

    await writeAstcCache(context.cache, key, made.entry, made.ktx2);
  }

  const { entry, ktx2 } = made;

  return {
    bytes: ktx2,
    astc: {
      mb: bytesToMb(entry.levels.reduce((sum, length) => sum + length, 0)),
      width: page.width,
      height: page.height
    },
    frames: entry.frames ?? []
  };
}

/**
 * Judges compressed pages against the WebP of the plain layout.
 *
 * @param what - The pages as one report.
 * @param what.id - The id of the report.
 * @param what.rgbaMb - Their MB as RGBA.
 * @param what.frames - How many frames they hold.
 * @param pages - The compressed pages.
 * @param webp - Asset key to the edge error of its WebP.
 * @param edge - The limit.
 * @returns The report, taken.
 */
export function judge(
  what: { id: string; rgbaMb: number; frames: number },
  pages: readonly Compressed[],
  webp: ReadonlyMap<string, number>,
  edge: number
): TriedPage {
  const compared = pages.flatMap(page =>
    page.frames.flatMap(frame => {
      const shown = webp.get(frame.key);

      return shown === undefined ? [] : [{ key: frame.key, webp: shown, astc: frame.edge }];
    })
  );
  const worst = compared
    .filter(frame => frame.astc - frame.webp > edge)
    .toSorted((left, right) => right.astc - right.webp - (left.astc - left.webp));

  return {
    ...what,
    taken: true,
    mb: roundMb(pages.reduce((sum, page) => sum + page.astc.mb, 0)),
    pages: pages.length,
    excess: Math.max(0, ...compared.map(frame => frame.astc - frame.webp)),
    worse: worst.length,
    worst
  };
}

/**
 * Tells whether `--astc-try` wants a page of a group looked at: a named main or plain page, or every main one.
 *
 * @param asked - What it asks, or `undefined` without the option.
 * @param group - The group of the page.
 * @param id - The id of the page.
 * @returns True for a page to look at.
 */
export function isAsked(asked: AstcTry | undefined, group: string, id: string): boolean {
  if (asked === undefined || group === "fx") return false;

  return asked.pages === "passing" ? group === "main" : asked.pages.includes(id);
}

/**
 * The problems of the ids `--astc-try` names: a page the plain layout does not have, an fx page.
 *
 * @param asked - What it asks, or `undefined` without the option.
 * @param written - The ids of the pages of the plain layout.
 * @returns One sentence per wrong id.
 * @example
 * ```ts
 * askedProblems({ pages: ["ui/main-9"], edge: 0.97 }, ["ui/main-0"]);
 * // ['"--astc-try" names the page "ui/main-9", which the pack does not write. The pages of "ui": ui/main-0.']
 * ```
 */
export function askedProblems(asked: AstcTry | undefined, written: readonly string[]): string[] {
  if (asked === undefined || asked.pages === "passing") return [];

  return asked.pages.flatMap(id => {
    const bundle = id.slice(0, Math.max(0, id.lastIndexOf("/")));

    if (!written.includes(id)) {
      const near = written.filter(other => other.startsWith(`${bundle}/`)).join(", ");

      return [
        `"--astc-try" names the page "${id}", which the pack does not write. ${
          near === ""
            ? "Look the id up in the packed manifest."
            : `The pages of "${bundle}": ${near}.`
        }`
      ];
    }

    return id.slice(bundle.length + 1).startsWith("fx-")
      ? [`"--astc-try" cannot take "${id}": "${id}" is an fx page: fx textures stay WebP.`]
      : [];
  });
}
