/**
 * @file assets packer, build time — the loose pictures that share one texture at runtime (F302). Two loose textures
 * whose written WebP and KTX2 and load options are the same get the same `twin` id in the packed manifest, in any
 * bundle; the runtime then uploads that texture once. Not the `Twins` of `notes.ts`, which are the same source bytes
 * under two keys, for the notes of a pack.
 */
import { createHash } from "node:crypto";
import type { ManifestBundle, ManifestFile } from "../../types";
import { LARGE_BUNDLE } from "../keys";
import type { LooseHashes } from "./copy";

/** How many hex characters of the SHA-256 a twin id carries. */
const ID_LENGTH = 32;

/** How many loose pictures must write one id before it is a `twin`: a picture alone shares with nobody. */
const MIN_SHARERS = 2;

/** The bundles with their `twin` ids, and how many pictures share how many textures. */
export type MarkedShared = {
  /** The packed bundles by name, `twin` written on every picture that has a partner; the input itself when none has. */
  bundles: Record<string, ManifestBundle>;
  /** The loose pictures that got a `twin`. */
  pictures: number;
  /** The textures they share: one per id. */
  textures: number;
};

/**
 * Builds the twin id of a loose texture: the first 32 lower-case hex chars (128 bits) of the SHA-256 over
 * `<webp sha256>|<ktx2 sha256 or "">|<width>x<height>|<drawn or "">|<mips ? 1 : 0>|<nine as l,t,r,b or "">`, the two
 * hashes in full (64 hex chars), not the ten of a file name. Two textures with the same id load the same bytes with the
 * same options.
 *
 * @param file - The packed entry: its source size, `drawn`, `mips` and `nine`.
 * @param hashes - The full SHA-256 of the WebP and the KTX2 it wrote.
 * @returns The 32-hex-char twin id; equal ids mean the same bytes and options.
 * @example
 * ```ts
 * const webp = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"; // the SHA-256 of "abc"
 * sharedId({ key: "ep01.ward-room", width: 64, height: 32, mb: 0.008 }, { webp, ktx2: undefined });
 * // "c8423ffe3d60277648e074fc6511a0e5": the SHA-256 of `${webp}||64x32||0|`, cut to 32 chars
 * ```
 */
export function sharedId(file: ManifestFile, hashes: LooseHashes): string {
  const { nine } = file;
  const borders = nine === undefined ? "" : `${nine.left},${nine.top},${nine.right},${nine.bottom}`;
  const text = [
    hashes.webp,
    hashes.ktx2 ?? "",
    `${file.width}x${file.height}`,
    file.drawn ?? "",
    file.mips === true ? 1 : 0,
    borders
  ].join("|");

  return createHash("sha256").update(text).digest("hex").slice(0, ID_LENGTH);
}

/**
 * Tells whether a packed file may share its texture: a loose texture (a `path`, no atlas frame, no kind) without a
 * large copy (`drawnLarge`: a sharer would draw the other key's large copy), outside a `<bundle>@large`.
 *
 * @param bundle - Name of its bundle.
 * @param file - The packed entry.
 * @returns True when it may get a `twin`.
 */
function mayShare(bundle: string, file: ManifestFile): boolean {
  return (
    !bundle.endsWith(LARGE_BUNDLE) &&
    file.path !== undefined &&
    file.atlas === undefined &&
    file.kind === undefined &&
    file.drawnLarge === undefined
  );
}

/**
 * Writes `twin` on every loose picture whose id another loose picture of the pack has too, the same bundle included.
 * A picture with no partner gets nothing, so a pack without such pictures keeps its bytes; with none the bundles come
 * back as they were given.
 *
 * @param bundles - The packed bundles, by name.
 * @param hashes - Every packed loose texture to the hashes of what it wrote.
 * @returns The bundles with their `twin` ids, and the counts for the summary.
 */
export function markShared(
  bundles: Record<string, ManifestBundle>,
  hashes: ReadonlyMap<ManifestFile, LooseHashes>
): MarkedShared {
  const ids = new Map<ManifestFile, string>();
  const counts = new Map<string, number>();
  const hasPartner = (id: string): boolean => (counts.get(id) ?? 0) >= MIN_SHARERS;

  // Count how many loose pictures write each id.
  for (const [name, bundle] of Object.entries(bundles)) {
    for (const file of bundle.files) {
      const written = hashes.get(file);

      if (written === undefined || !mayShare(name, file)) continue;

      const id = sharedId(file, written);

      ids.set(file, id);
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }

  const textures = [...counts.keys()].filter(id => hasPartner(id)).length;

  // Nothing is shared: hand the bundles back untouched.
  if (textures === 0) return { bundles, pictures: 0, textures: 0 };

  // Write twin on every picture whose id has a partner.
  const marked: Record<string, ManifestBundle> = {};
  let pictures = 0;

  for (const [name, bundle] of Object.entries(bundles)) {
    const files = bundle.files.map(file => {
      const id = ids.get(file);

      if (id === undefined || !hasPartner(id)) return file;

      pictures += 1;

      return { ...file, twin: id };
    });

    marked[name] = { ...bundle, files };
  }

  return { bundles: marked, pictures, textures };
}
