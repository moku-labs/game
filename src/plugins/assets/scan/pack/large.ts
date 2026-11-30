/**
 * @file assets packer, build time — the large copies of pictures with two drawn sizes: making a large copy of a small
 * one (`<key>#large`, in the bundle `<bundle>@large`) and checking, in `checkPacked`, that every large copy lies
 * where it belongs and lands as often as it must. Rules are those of the change "two sizes" (delta-spec R3 and R4).
 */
import type { Manifest, ManifestFile } from "../../types";
import { textureMb } from "../image-size";
import { LARGE_BUNDLE, LARGE_KEY } from "../keys";
import { scaleOf, targetOf } from "./shrink";

/** A texture of the pack that can have a large copy: the packed size and scale next to its scanned entry. */
type LargeSource = {
  key: string;
  width: number;
  height: number;
  mips?: true;
  file: ManifestFile;
  scale: number;
};

/** What the large copies of a pack run are kept in and counted by. */
type LargeRun<Texture extends LargeSource> = {
  /** Canvas px a unit, or `undefined` for a pack that shrinks nothing. */
  density: number | undefined;
  /** The name of a `<bundle>@large` to the large copies its bundle's pictures with two sizes get, in key order. */
  largeCopies: Map<string, Texture[]>;
  /** The large copies written so far. */
  large: number;
  /** Their decoded MB, not rounded yet. */
  largeMb: number;
};

/** The scan and the pack indexed for `checkPacked`: every key to its entry and to its bundle, on both sides. */
export type PackIndex = {
  scanned: Map<string, ManifestFile>;
  scannedIn: Map<string, string>;
  packedFiles: Map<string, ManifestFile>;
  packedIn: Map<string, string>;
};

/**
 * Copies a scanned entry without its `drawnLarge`: the small copy of a picture that gets no large copy.
 *
 * @param file - The texture of the scan.
 * @returns The entry, the same object when it carries no large size.
 */
export function withoutLarge(file: ManifestFile): ManifestFile {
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
function largeCopyOf<Texture extends LargeSource>(
  source: Texture,
  density: number | undefined
): Texture | undefined {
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
export function keepLargeCopies<Texture extends LargeSource>(
  run: LargeRun<Texture>,
  name: string,
  sources: readonly Texture[]
): void {
  const copies = sources.flatMap(source => largeCopyOf(source, run.density) ?? []);

  if (copies.length === 0) return;

  run.largeCopies.set(`${name}${LARGE_BUNDLE}`, copies);
  run.large += copies.length;

  for (const copy of copies) run.largeMb += textureMb(copy.width, copy.height, copy.mips === true);
}

/**
 * Lists the keys of two maps once each, so a key on both sides is checked once.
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
 * Checks one large copy `<key>#large`: its picture has two sizes in the scan, it lies in `<bundle>@large` of that
 * picture's bundle, the small copy is in that bundle and still announces it, and a loose copy answers the source size
 * (a frame is checked by `checkOriginal`). The landing count is checked by the caller.
 *
 * @param index - The scan and the pack by key.
 * @param name - The packed bundle the copy lies in.
 * @param file - The large copy.
 * @returns The problems, empty when it is right.
 */
export function checkLargeCopy(index: PackIndex, name: string, file: ManifestFile): string[] {
  const key = file.key.slice(0, -LARGE_KEY.length);
  const picture = index.scanned.get(key);
  const bundle = index.scannedIn.get(key);

  // The scan has the picture, and it declares two sizes.
  if (picture?.drawnLarge === undefined || bundle === undefined) {
    return [
      `the large copy "${file.key}" has no picture "${key}" with two drawn sizes in the scan.`
    ];
  }

  const home = `${bundle}${LARGE_BUNDLE}`;

  // The copy lies in the `@large` bundle of its picture's bundle.
  if (name !== home) {
    return [`the large copy "${file.key}" lies in bundle "${name}", not in "${home}".`];
  }

  const small = index.packedFiles.get(key);

  // The small copy is in the pack, in the picture's bundle.
  if (small === undefined || index.packedIn.get(key) !== bundle) {
    return [`the large copy "${file.key}" has no "${key}" in bundle "${bundle}".`];
  }

  // The small copy still announces the large one.
  if (small.drawnLarge === undefined) {
    return [`the large copy "${file.key}" landed, but "${key}" keeps no drawnLarge.`];
  }

  const { width, height } = answeredSize(file);

  // A frame is checked against its page by `checkOriginal`; a loose copy answers the source size.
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
export function checkLargeBundles(source: Manifest, packed: Manifest): string[] {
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
 * Checks that every key of either side, and every large copy a small copy announces, landed as often as it must.
 *
 * @param index - The scan and the pack by key.
 * @param landed - Every packed key to how often it landed.
 * @returns One sentence per key that is wrong.
 */
export function landingProblems(index: PackIndex, landed: ReadonlyMap<string, number>): string[] {
  const problems: string[] = [];

  for (const key of [...keysOfBoth(index.scanned, landed), ...announcedCopies(index, landed)]) {
    const count = landed.get(key) ?? 0;
    const expected = expectedLandings(index, key);

    if (expected === undefined) {
      problems.push(`the key "${key}" is in the pack but not in the scan.`);
      continue;
    }

    // Expected 0 means the small copy keeps no `drawnLarge`: nothing may land, and a copy that did has its own
    // sentence (`checkLargeCopy`).
    const landedWrongly = count !== expected && expected !== 0;

    if (landedWrongly) problems.push(`the key "${key}" landed ${count} times, not once.`);
  }

  return problems;
}
