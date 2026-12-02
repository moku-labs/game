/**
 * @file assets packer, build time — which atlas group a texture goes to, or whether it stays
 * loose. Pure over keys and sizes: the packer, its tests and the summary read the same rules.
 */

/**
 * The atlas group of a texture inside its bundle. `fx` holds the particle textures, which one
 * emitter binds as one page: a stem that starts with `fx-`, or anything in an `fx` folder. `main`
 * holds every other texture small enough to pack.
 *
 * @example
 * ```ts
 * const group: Group = "fx";
 * ```
 */
export type Group = "fx" | "main" | "plain";

/**
 * What the group rules read of a texture: its key, its size in pixels, whether it carries
 * mipmaps and whether it is marked for ASTC.
 */
export type Sized = {
  key: string;
  width: number;
  height: number;
  mips?: true;
  astc?: true;
  /** Excepted from its bundle's `astcAtlas`. */
  plain?: true;
};

/** The textures of one bundle, sorted: the atlas groups by name, and what stays loose. */
export type GroupPlan<Texture extends Sized> = {
  /** Group name to its members, sorted by key. A group always has two members or more. */
  groups: ReadonlyMap<Group, readonly Texture[]>;
  /** The textures that are written as files of their own, sorted by key. */
  loose: readonly Texture[];
};

/**
 * A `main` texture packs when both its header sides are at most this; above it stays loose: it is
 * not laid out at all.
 *
 * F198: the A26 measured the hybrid per-group page size (1024, 2048, 4096) no better than fixed 2048
 * pages (ward after one board visit: GL 378.5 vs 371.2 MB, draw calls 35 both), so pages stay 2048.
 */
export const LOOSE_SIDE = 1018;

/** The last segment of a key that names a particle texture starts with this. */
const FX_PREFIX = "fx-";

/** A folder of particle textures: every texture below it is one. */
const FX_FOLDER = "fx";

/** The groups in the order a bundle packs them. */
const GROUP_ORDER: readonly Group[] = ["fx", "main", "plain"];

/**
 * Picks the atlas group of one texture. A mipmapped texture stays loose whatever its key: Pixi
 * builds its full chain, and from the second level on the neighbours on a page would bleed into
 * it. A key whose last segment starts with `fx-`, or with a folder segment `fx` between the bundle
 * name and the stem, goes to `fx` whatever its size: the frames of an animation in `fx/` too. A
 * texture marked for ASTC stays loose whatever its size: its KTX2 is a file of its own. Any
 * other texture goes to `main`, or to `plain` when its bundle's `astcAtlas` excepts it, when no
 * header side is above `LOOSE_SIDE` (1018 px). The header size decides: nothing is decoded before
 * the groups are made, so a cache hit decodes nothing.
 *
 * @param texture - The key, the size and the mipmaps of the texture.
 * @returns The group, or `undefined` when the texture stays loose.
 * @example
 * ```ts
 * groupOf({ key: "ui.fx-rays", width: 504, height: 512 }); // "fx"
 * groupOf({ key: "ui.fx.leaf", width: 64, height: 64 }); // "fx", from assets/fx/leaf.webp of ui
 * groupOf({ key: "ui.fx", width: 64, height: 64 }); // "main": a stem, no folder
 * groupOf({ key: "ui.panel", width: 600, height: 600 }); // "main"
 * groupOf({ key: "ep01.items.cup", width: 336, height: 288, mips: true }); // undefined: loose
 * groupOf({ key: "album.card-01", width: 300, height: 300, astc: true }); // undefined: loose
 * groupOf({ key: "album.star", width: 64, height: 64, plain: true }); // "plain"
 * ```
 */
export function groupOf(texture: Sized): Group | undefined {
  if (texture.mips === true) return undefined;
  if (isFxKey(texture.key)) return "fx";
  if (texture.astc === true) return undefined;

  const fitsLooseSide = texture.width <= LOOSE_SIDE && texture.height <= LOOSE_SIDE;

  if (!fitsLooseSide) return undefined;

  return texture.plain === true ? "plain" : "main";
}

/**
 * Tells whether a key names a particle texture by the name rule of the `fx` group: a stem that starts with `fx-`, or
 * a folder segment `fx` between the bundle name and the stem. The rule reads the name only, so a mipmapped texture
 * with such a name is an fx texture too.
 *
 * @param key - The asset key.
 * @returns True for an fx texture.
 * @example
 * ```ts
 * isFxKey("ui.fx.leaf"); // true
 * ```
 */
export function isFxKey(key: string): boolean {
  const segments = key.split(".");
  const name = segments.at(-1) ?? "";
  // The folders sit between the bundle name and the stem.
  const folders = segments.slice(1, -1);

  return name.startsWith(FX_PREFIX) || folders.includes(FX_FOLDER);
}

/**
 * Compares two textures by key, so every list of the plan has one order.
 *
 * @param left - One texture.
 * @param right - Another texture.
 * @returns The sort order.
 */
function byKey(left: Sized, right: Sized): number {
  return left.key.localeCompare(right.key);
}

/**
 * Collects the atlas groups of sorted textures. A group of one is no group: its texture joins the
 * loose ones.
 *
 * @param sorted - The textures of a bundle, sorted by key.
 * @param loose - Where a texture of a group of one goes.
 * @returns Group name to its members, in the order a bundle packs them.
 */
function collectGroups<Texture extends Sized>(
  sorted: readonly Texture[],
  loose: Texture[]
): Map<Group, readonly Texture[]> {
  const groups = new Map<Group, readonly Texture[]>();

  for (const group of GROUP_ORDER) {
    const members = sorted.filter(texture => groupOf(texture) === group);

    if (members.length > 1) groups.set(group, members);
    else loose.push(...members);
  }

  return groups;
}

/**
 * Splits the textures of one bundle into atlas groups and loose files. A group of one stays
 * loose as well: an atlas of one file is one request either way, and costs its padding.
 *
 * @param textures - The textures of the bundle, in any order.
 * @returns The groups and the loose textures, each sorted by key.
 * @example
 * ```ts
 * planGroups([{ key: "orders.card", width: 218, height: 304 }]);
 * // { groups: Map {}, loose: [{ key: "orders.card", width: 218, height: 304 }] }
 * ```
 */
export function planGroups<Texture extends Sized>(
  textures: readonly Texture[]
): GroupPlan<Texture> {
  const sorted = textures.toSorted(byKey);
  const loose = sorted.filter(texture => groupOf(texture) === undefined);
  const groups = collectGroups(sorted, loose);

  return { groups, loose: loose.toSorted(byKey) };
}
