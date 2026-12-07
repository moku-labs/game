/**
 * @file assets plugin — the textures loose pictures with the same `twin` share (F302). A picture whose twin is loaded
 * takes that texture at load; a load that made its own copy registers it, or swaps it for the shared one, before it is
 * published; a release gives an owner back only while the entry of its id still holds that very texture. Imports
 * types only, so `tiers.ts` and `budget.ts` both read it without a cycle.
 */
import type {
  AssetsIo,
  LoadedAssets,
  ManifestBundle,
  ManifestFile,
  SharedTexture,
  Texture
} from "./types";

/** What the sharing of a running load reads and writes: `state.shared`, the load's maps and its KTX2 savings. */
type SharingRun = {
  shared: Map<string, SharedTexture>;
  assets: LoadedAssets;
  astcSavedMb: number;
};

/**
 * Takes the shared texture of a loose picture with `twin` when one is loaded: one more owner, the key answers it, and
 * nothing is fetched, decoded or uploaded. The record counts it at the MB its creator uploaded.
 *
 * @param run - The running load.
 * @param file - The loose texture.
 * @returns True when the picture took a shared texture; false when it loads its own.
 */
export function takeShared(run: SharingRun, file: ManifestFile): boolean {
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
 * Re-points every key whose shared texture the entry of its id no longer holds: a device loss forgot the entry while
 * the load ran, so the key holds a texture of the lost device. Its count is undone, and it takes the live entry when a
 * reload registered one. `refreshTaken` of `tiers.ts` loads the own copy of the others.
 *
 * @param run - The running load.
 * @param entry - The manifest entry of the bundle.
 * @returns The files that found no live entry and load their own copy.
 */
export function repointTaken(run: SharingRun, entry: ManifestBundle): ManifestFile[] {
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

  return missing;
}

/**
 * Shares the own copies a finished load made of its pictures with `twin`, in manifest order, before it is published.
 * An id nobody holds is registered with this copy; an id another load (or an earlier file of this bundle) registered
 * first takes this key as one more owner, and the own copy, never drawn, is destroyed.
 *
 * @param io - The I/O seam.
 * @param shared - `state.shared`.
 * @param entry - The manifest entry of the bundle.
 * @param assets - What the load made.
 * @returns How many MB the record's count changes by: each swapped copy counts the shared texture's MB instead.
 */
export function shareOwnCopies(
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
 * entries instead.
 *
 * @param assets - What the load made.
 * @returns The MB.
 */
export function sharedMbOf(assets: LoadedAssets): number {
  let mb = 0;

  for (const key of assets.sharedKeys.keys()) mb += assets.twinMb.get(key) ?? 0;

  return mb;
}

/**
 * Gives one owner of a shared texture back, but only while the entry of its id still holds that very texture: at the
 * last owner the texture is destroyed and the entry leaves. An id the map no longer has (a stop, a device loss forgot
 * it) or an entry with another texture under it (registered again after a device loss) is left alone.
 *
 * @param io - The I/O seam.
 * @param shared - `state.shared`.
 * @param id - The twin id the key holds its texture by.
 * @param texture - The texture the key holds.
 */
export function giveBack(
  io: AssetsIo,
  shared: Map<string, SharedTexture>,
  id: string,
  texture: Texture
): void {
  const entry = shared.get(id);

  if (entry?.texture !== texture) return;

  entry.owners -= 1;

  if (entry.owners > 0) return;

  shared.delete(id);
  io.destroyTexture(texture);
}
