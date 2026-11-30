/**
 * @file assets plugin, build time — the key rule. An asset key is the feature name, a dot and the
 * path inside `assets/` with every "/" turned into a dot; the extension and the `{tag=value}`
 * groups (`{nine=…}`, `{max=N}`, `{max=N,M}`) are dropped, unless a group is malformed: then the name stays
 * whole and the scan notes why. Pure and free of the file system, so the editor applies the same rule later.
 */
import type { AssetKind, NineSlice } from "../types";

const TEXTURE = /\.(?:png|webp)$/i;

const FONT = /\.fnt$/i;

const AUDIO = /\.(?:mp3|m4a)$/i;

const TAG_GROUPS = /^(?:\{[^{}]*\})*$/;

const WHOLE_NUMBER = /^\d+$/;

/** The value of a max tag: one whole number, or two separated by a comma. */
const MAX_VALUE = /^\d+(?:,\d+)?$/;

/**
 * The suffix of the bundle the scan generates for the large copies of a bundle's pictures with two drawn sizes:
 * `board.family.ring` gets `board.family.ring@large`. A declared bundle may not end with it.
 */
export const LARGE_BUNDLE = "@large";

/** The suffix of the internal key of a large copy: `ui.items.bow#large`. A key of a file may not end with it. */
export const LARGE_KEY = "#large";

/** The drawn sizes of a name or a bundle: one size, or the pair `[small, large]` with `0 < small < large`. */
export type DrawnSizes = number | readonly [number, number];

/**
 * Which number of a nine tag each side takes, in the order left, top, right, bottom, by how many
 * numbers the tag carries: `{nine=N}`, `{nine=H,V}` and `{nine=L,T,R,B}`.
 */
const NINE_SIDES: Readonly<Record<number, readonly [number, number, number, number]>> = {
  1: [0, 0, 0, 0],
  2: [0, 1, 0, 1],
  4: [0, 1, 2, 3]
};

/**
 * A file name after its extension and its tags were read.
 */
export type ParsedName = {
  /**
   * The name without the extension and without the tag groups; the whole name without the
   * extension when a tag is malformed.
   */
  stem: string;
  /** The four borders of a nine tag, or `undefined` when the name carries none or a bad one. */
  nine: NineSlice | undefined;
  /**
   * The drawn size of a `{max=N}` tag, in units of the longer side, or the pair `[N, M]` of a `{max=N,M}` tag;
   * `undefined` when the name carries none, a bad one, or two.
   */
  max: DrawnSizes | undefined;
  /** The one line the scan notes when a tag is malformed or repeated, or `undefined`. */
  note: string | undefined;
};

/** One well-formed tag group: the borders of `{nine=…}` or the drawn sizes of `{max=N}` / `{max=N,M}`. */
type Tag = { name: "nine"; nine: NineSlice } | { name: "max"; max: DrawnSizes };

/**
 * Wraps a scanner problem in the message shape of the framework.
 *
 * @param message - One sentence naming the file.
 * @returns The error to throw.
 */
function problem(message: string): Error {
  return new Error(`[game] assets: ${message}`);
}

/**
 * Tells what the scanner makes of a file: one texture per PNG or WebP, one font per `.fnt` with
 * the pages it names, one sound per MP3 or M4A (AAC in an MP4 container). Everything else is left
 * out with a note.
 *
 * @param fileName - Name of the file, with its extension.
 * @returns The kind of the asset, or `undefined` when the scanner reads no such file.
 * @example
 * ```ts
 * assetKindOf("body.fnt"); // "font"
 * assetKindOf("theme.m4a"); // "audio"
 * assetKindOf("theme.ogg"); // undefined
 * ```
 */
export function assetKindOf(fileName: string): AssetKind | undefined {
  if (TEXTURE.test(fileName)) return "texture";
  if (FONT.test(fileName)) return "font";
  if (AUDIO.test(fileName)) return "audio";

  return undefined;
}

/**
 * Tells whether the scanner reads this file.
 *
 * @param fileName - Name of the file, with its extension.
 * @returns True for a PNG, a WebP, a `.fnt`, an MP3 or an M4A.
 * @example
 * ```ts
 * isAssetFile("star-on.webp"); // true
 * isAssetFile("notes.md"); // false
 * ```
 */
export function isAssetFile(fileName: string): boolean {
  return assetKindOf(fileName) !== undefined;
}

/**
 * Reads the borders of a nine tag: one number for every side, two for the horizontal and the
 * vertical sides, or four in the order left, top, right, bottom.
 *
 * @param value - What stood behind the `=`.
 * @returns The four borders, or `undefined` when the value is none of the three forms.
 * @example
 * ```ts
 * readNine("24,12"); // { left: 24, top: 12, right: 24, bottom: 12 }
 * ```
 */
function readNine(value: string): NineSlice | undefined {
  const numbers = value.split(",");
  const sides = NINE_SIDES[numbers.length];

  if (sides === undefined || !numbers.every(number => WHOLE_NUMBER.test(number))) return undefined;

  const side = (at: number): number => Number(numbers[at]);

  return {
    left: side(sides[0]),
    top: side(sides[1]),
    right: side(sides[2]),
    bottom: side(sides[3])
  };
}

/**
 * Reads the drawn sizes of a max tag: one whole number above 0, or two with `0 < small < large`.
 *
 * @param value - What stood behind the `=`.
 * @returns The size in units of the longer side, the pair, or `undefined` for anything else.
 * @example
 * ```ts
 * readMax("42,128"); // [42, 128]
 * ```
 */
function readMax(value: string): DrawnSizes | undefined {
  if (!MAX_VALUE.test(value)) return undefined;

  const [small = 0, large] = value.split(",").map(Number);

  if (large === undefined) return small > 0 ? small : undefined;

  return small > 0 && small < large ? [small, large] : undefined;
}

/**
 * Reads one tag group.
 *
 * @param content - What stood between the braces.
 * @param file - Path of the file, for the message.
 * @returns The tag the group describes, or `undefined` when the group is malformed: not
 *   `name=value`, or a value of none of the forms of its tag.
 * @throws {Error} When the tag is `name=value` but its name is neither `nine` nor `max`.
 */
function readTag(content: string, file: string): Tag | undefined {
  const equals = content.indexOf("=");

  if (equals <= 0) return undefined;

  const name = content.slice(0, equals);
  const value = content.slice(equals + 1);

  if (name === "nine") {
    const nine = readNine(value);

    return nine === undefined ? undefined : { name, nine };
  }

  if (name === "max") {
    const max = readMax(value);

    return max === undefined ? undefined : { name, max };
  }

  throw problem(`"${file}" has the unknown tag "${name}".`);
}

/**
 * Says in one line why a file keeps its whole name.
 *
 * @param file - Path of the file.
 * @param content - What stood between the braces of the malformed group.
 * @returns The note.
 * @example
 * ```ts
 * malformedNote("features/ui/assets/bar{nine=1,2,3}.png", "nine=1,2,3");
 * // 'kept the whole name of "features/ui/assets/bar{nine=1,2,3}.png": the tag "{nine=1,2,3}" is not {nine=N}, {nine=H,V}, {nine=L,T,R,B}, {max=N} or {max=N,M}.'
 * ```
 */
function malformedNote(file: string, content: string): string {
  return (
    `kept the whole name of "${file}": the tag "{${content}}" is not ` +
    "{nine=N}, {nine=H,V}, {nine=L,T,R,B}, {max=N} or {max=N,M}."
  );
}

/**
 * Picks the metadata of well-formed tags: the last `{nine}` (a repeated nine keeps its old
 * behaviour) and every `{max}`, so a caller can tell a repeated max.
 *
 * @param tags - The tags of a name, in written order.
 * @returns The borders and the drawn sizes.
 */
function metadataOf(tags: readonly Tag[]): { nine: NineSlice | undefined; maxes: DrawnSizes[] } {
  let nine: NineSlice | undefined;
  const maxes: DrawnSizes[] = [];

  for (const tag of tags) {
    if (tag.name === "nine") nine = tag.nine;
    else maxes.push(tag.max);
  }

  return { nine, maxes };
}

/**
 * Splits a file name into the name the key is built from and the metadata its tags carry: the
 * nine-slice borders of `{nine=…}` and the drawn size of `{max=N}` (or the pair of `{max=N,M}`, `0 < N < M`), in
 * either order. A malformed
 * tag, or `{max}` written twice, is not a problem: the name stays whole, so the key shows the
 * mistake, and one note says why.
 *
 * @param fileName - Name of the file, with its extension.
 * @param file - Path of the file, for the messages.
 * @returns The stem, the nine-slice borders, the drawn size and the note of a malformed tag.
 * @throws {Error} When a brace is not a trailing tag group, a tag is unknown, the name is only
 *   tags, the name before the tags carries a "." that would fake a folder, or a malformed tag
 *   carries a "." that cannot stay in the whole name.
 * @example
 * ```ts
 * parseTags("panel{nine=48}.png", "features/ui/assets/panel{nine=48}.png");
 * // { stem: "panel", nine: { left: 48, top: 48, right: 48, bottom: 48 }, max: undefined, note: undefined }
 * parseTags("bow{max=56}.png", "features/ui/assets/items/bow{max=56}.png").max; // 56
 * parseTags("bow{max=42,128}.png", "features/ui/assets/items/bow{max=42,128}.png").max; // [42, 128]
 * parseTags("bow{max=128,42}.png", "features/ui/assets/items/bow{max=128,42}.png").stem; // "bow{max=128,42}", with a note
 * ```
 */
export function parseTags(fileName: string, file: string): ParsedName {
  // Cut the name into the part before the tags and the trailing tag groups.
  const dot = fileName.lastIndexOf(".");
  const base = dot > 0 ? fileName.slice(0, dot) : fileName;
  const open = base.indexOf("{");
  const stem = open === -1 ? base : base.slice(0, open);
  const tags = open === -1 ? "" : base.slice(open);

  if (stem.includes("}") || !TAG_GROUPS.test(tags)) {
    throw problem(`the name of "${file}" has a brace that is not a tag group.`);
  }

  if (stem === "") throw problem(`"${file}" has no name before its tags.`);
  if (stem.includes(".")) {
    throw problem(`"${file}" has a "." in "${stem}", which would fake a folder.`);
  }

  // Read every group; well-formed tags leave the name and become metadata.
  const contents = tags === "" ? [] : tags.slice(1, -1).split("}{");
  const read = contents.map(content => readTag(content, file));
  const malformed = contents.find((_content, at) => read[at] === undefined);

  if (malformed === undefined) {
    const { nine, maxes } = metadataOf(read.filter(tag => tag !== undefined));

    // Two drawn sizes in one name: neither is taken, and the whole name shows it.
    if (maxes.length > 1) {
      return {
        stem: base,
        nine: undefined,
        max: undefined,
        note: `kept the whole name of "${file}": the tag {max} is written twice.`
      };
    }

    return { stem, nine, max: maxes[0], note: undefined };
  }

  // A malformed tag keeps the whole name, unless its "." would make that name no key at all.
  const dotted = contents.find(content => content.includes("."));

  if (dotted !== undefined) {
    throw problem(
      `"${file}" has the malformed tag "{${dotted}}", whose "." cannot stay in a key. ` +
        "Use {nine=N}, {nine=H,V}, {nine=L,T,R,B}, {max=N} or {max=N,M} with whole numbers."
    );
  }

  return { stem: base, nine: undefined, max: undefined, note: malformedNote(file, malformed) };
}

/**
 * Builds the asset key of one file.
 *
 * @param feature - Name of the feature folder.
 * @param relative - POSIX path of the file inside the feature's `assets/`.
 * @param file - Path of the file from the scan root, for the messages.
 * @returns The asset key.
 * @throws {Error} When a folder or the file name carries a "." that would fake a folder, or a tag
 *   is unknown.
 * @example
 * ```ts
 * keyOf("ui", "button/primary.png", "features/ui/assets/button/primary.png"); // "ui.button.primary"
 * ```
 */
export function keyOf(feature: string, relative: string, file: string): string {
  const cut = relative.lastIndexOf("/");
  const folders = cut === -1 ? [] : relative.slice(0, cut).split("/");

  for (const folder of folders) {
    if (folder.includes(".")) {
      throw problem(`"${file}" has a "." in "${folder}", which would fake a folder.`);
    }
  }

  return [feature, ...folders, parseTags(relative.slice(cut + 1), file).stem].join(".");
}
