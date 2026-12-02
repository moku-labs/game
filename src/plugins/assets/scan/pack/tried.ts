/**
 * @file assets packer, build time — `--astc-try` (F275): the KTX2 of an atlas page, for a trial build. It is made from
 * the composed pixels of the page, not from its lossy WebP, with the layout of the page untouched, and every frame is
 * compared with what the WebP of the page shows, so a person is told where to look.
 */
import { blockBytes } from "../../ktx2";
import type { AtlasPage } from "../../types";
import { textureMb } from "../image-size";
import { type AstcEntry, astcPageKey, readAstcCache, writeAstcCache } from "./cache";
import { edgeError } from "./edge";
import type { Pixels } from "./encode";
import { writeKtx2 } from "./ktx2";
import type { LayoutFrame } from "./layout";
import { bytesToMb, type MarkedContext, padToBlocks, premultiply } from "./marked";

/** What `--astc-try` asks of a pack. */
export type AstcTry = {
  /** The ids of the pages, or `"passing"` for every main page with no frame worse than its WebP by more than `edge`. */
  pages: "passing" | readonly string[];
  /** The limit: how much larger the edge error of a frame may be than its WebP's, in 0–255. */
  edge: number;
};

/** How one frame of a tried page compares: the edge error of the WebP and of the ASTC, in 0–255. */
export type TriedFrame = { key: string; webp: number; astc: number };

/** One page `--astc-try` looked at. */
export type TriedPage = {
  id: string;
  /** Whether the pack wrote its KTX2. */
  taken: boolean;
  /** The MB of the page as RGBA, and the block MB of its KTX2. */
  rgbaMb: number;
  mb: number;
  /** How many frames lie on it. */
  frames: number;
  /** How much worse than its WebP the worst of them is at the edge, in 0–255; 0 without a frame that has one. */
  excess: number;
  /** How many of them are worse than their WebP by more than the limit. */
  worse: number;
  /** Those frames, the worst first. */
  worst: TriedFrame[];
};

/** One page as the pack made it. */
export type PageSource = {
  id: string;
  /** The cache key of its group, which its pixels follow from, and its place in the group. */
  group: string;
  index: number;
  frames: readonly LayoutFrame[];
  width: number;
  height: number;
  webp: Uint8Array;
  /** Composes the straight pixels of the page; asked only when the cache has no KTX2 of it. */
  pixels: () => Promise<Pixels>;
};

/** The limit of `--astc-edge` when it is not given: what a person saw no difference at. */
export const ASTC_EDGE = 0.97;

/**
 * Compares the frames of a page in both copies with the composed page.
 *
 * @param frames - The frames of the page.
 * @param original - The page, premultiplied.
 * @param webp - What its WebP shows, premultiplied.
 * @param astc - What its ASTC shows, premultiplied.
 * @returns One entry per frame with a soft edge.
 */
function compare(
  frames: readonly LayoutFrame[],
  original: Pixels,
  webp: Pixels,
  astc: Pixels
): TriedFrame[] {
  return frames.flatMap(frame => {
    const lossy = edgeError(original, webp, frame);
    const blocks = edgeError(original, astc, frame);

    return lossy === undefined || blocks === undefined
      ? []
      : [{ key: frame.key, webp: lossy, astc: blocks }];
  });
}

/**
 * Encodes one page and compares it.
 *
 * @param context - The pack run.
 * @param page - The page.
 * @returns The cache entry with the comparison, and the KTX2.
 * @throws {Error} When the encoder wrote a wrong number of blocks.
 */
async function encodeTried(
  context: MarkedContext,
  page: PageSource
): Promise<{ entry: AstcEntry; ktx2: Uint8Array }> {
  const { encoder } = context.astc;
  const original = premultiply(await page.pixels());
  const padded = padToBlocks(original);
  const blocks = await encoder.encode(padded);
  const expected = blockBytes(padded.width, padded.height);

  if (blocks.length !== expected)
    throw new Error(`${blocks.length} bytes of blocks, not ${expected}`);

  // An encoder of a test or a tool may not decode: its pages are packed without a comparison.
  const astc = await encoder.decode?.(blocks, padded.width, padded.height);
  const frames =
    astc === undefined
      ? []
      : compare(page.frames, original, premultiply(await context.encoder.decode(page.webp)), astc);

  return {
    entry: {
      width: padded.width,
      height: padded.height,
      contentWidth: page.width,
      contentHeight: page.height,
      levels: [blocks.length],
      frames
    },
    ktx2: writeKtx2({ width: padded.width, height: padded.height, levels: [blocks] })
  };
}

/** A tried page: its report, and its KTX2 with the manifest object when it is taken. */
export type Tried = {
  report: TriedPage;
  ktx2?: { bytes: Uint8Array; astc: Omit<NonNullable<AtlasPage["astc"]>, "path"> };
};

/**
 * Tries one page: its KTX2 from the cache or encoded through the pack's one queue, its frames judged by the limit. A
 * failing encode is a problem of the pack.
 *
 * @param context - The pack run.
 * @param asked - What `--astc-try` asks.
 * @param page - The page.
 * @returns The report and the KTX2 of a taken page, or `undefined` after a problem.
 */
export async function tryPage(
  context: MarkedContext,
  asked: AstcTry,
  page: PageSource
): Promise<Tried | undefined> {
  if (asked.pages === "passing" && context.astc.encoder.decode === undefined) {
    context.problems.push('"--astc-try passing" needs an ASTC encoder that decodes.');

    return undefined;
  }

  const key = astcPageKey({
    group: page.group,
    index: page.index,
    encoder: context.astc.encoder.version
  });
  let made = await readAstcCache(context.cache, key);

  if (made?.entry.frames === undefined) {
    try {
      made = await context.astc.serial(() => encodeTried(context, page));
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);

      context.problems.push(`astcenc failed on the page "${page.id}": ${reason}.`);

      return undefined;
    }

    await writeAstcCache(context.cache, key, made.entry, made.ktx2);
  }

  // Judge its frames, and take it.
  const worst = (made.entry.frames ?? [])
    .filter(frame => frame.astc - frame.webp > asked.edge)
    .toSorted((left, right) => right.astc - right.webp - (left.astc - left.webp));
  const taken = asked.pages !== "passing" || worst.length === 0;
  const mb = bytesToMb(made.entry.levels.reduce((sum, length) => sum + length, 0));
  const rgbaMb = textureMb(page.width, page.height);
  const excess = Math.max(0, ...(made.entry.frames ?? []).map(frame => frame.astc - frame.webp));
  const report = {
    id: page.id,
    taken,
    rgbaMb,
    mb,
    frames: page.frames.length,
    excess,
    worse: worst.length,
    worst
  };

  if (!taken) return { report };

  return {
    report,
    ktx2: { bytes: made.ktx2, astc: { mb, width: page.width, height: page.height } }
  };
}

/**
 * Tells whether `--astc-try` wants a page of a group looked at: a named main or plain page, or every main one.
 *
 * @param asked - What it asks, or `undefined` without the option.
 * @param group - The group of the page.
 * @param id - The id of the page.
 * @returns True for a named page, and for every main page under `passing`.
 */
export function isAsked(asked: AstcTry | undefined, group: string, id: string): boolean {
  if (asked === undefined || group === "fx") return false;

  return asked.pages === "passing" ? group === "main" : asked.pages.includes(id);
}

/**
 * The problems of the ids `--astc-try` names: a page the pack does not write, an fx page.
 *
 * @param asked - What it asks, or `undefined` without the option.
 * @param written - The ids of the pages the pack wrote.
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
        `"--astc-try" names the page "${id}", which the pack does not write. ` +
          (near === ""
            ? "Look the id up in the packed manifest."
            : `The pages of "${bundle}": ${near}.`)
      ];
    }

    return id.slice(bundle.length + 1).startsWith("fx-")
      ? [`"--astc-try" cannot take "${id}": "${id}" is an fx page: fx textures stay WebP.`]
      : [];
  });
}
