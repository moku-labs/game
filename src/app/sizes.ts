/**
 * @file `moku-game sizes`: the size every texture is drawn at, read from the visual baselines. It
 * takes the manifest in memory from the asset scan (nothing is written), reads every
 * `tests/visual/baselines/<test>/<checkpoint>/describe.json`, works out how large each picture is
 * on screen in reference units (the world scale of its view, up the `Parent` chain, its box and its
 * fit) and prints, per bundle, the `drawn` block a game pastes into its `defineBundles` entry. A
 * sprite gets whole units of its longer side (rounded up), a nine-slice `{ perUnit }` (rounded
 * down, never below 1): both round towards a larger picture. A picture the ui kit draws is listed
 * and given no size. Node and Bun only: the bin bundles it.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { Manifest, ManifestBundle, ManifestFile } from "../plugins/assets/types";
import type { Json } from "../plugins/model/types";
import type { CliDeps } from "./cli";
import { DEV_MANIFEST } from "./serve";

/** One `moku-game sizes` run, its flags read and its paths absolute. */
export type SizesRun = {
  /** The game folder. */
  root: string;
  /** The asset layers of `config.ts`, as `moku-game keys` scans them. */
  layers: Readonly<Record<string, string>>;
  /** True to print JSON instead of the blocks. */
  json: boolean;
};

/** The size of one picture in a bundle's `drawn`: units of its longer side, or source px a unit. */
type DrawnSize = number | { perUnit: number };

/** What `moku-game sizes` knows of one bundle: the sizes, the ui pictures and the unseen ones. */
type BundleSizes = {
  /** The size to paste, by path under the owner's `assets/`, sorted. */
  drawn: Record<string, DrawnSize>;
  /** The pictures the ui draws, by path, sorted: no size is given for them. */
  ui: string[];
  /** The pictures no baseline shows, by path, sorted. */
  unseen: string[];
};

/** A record of JSON values, as a describe file keeps an object. */
type JsonRecord = { [key: string]: Json };

/** The world scale of a view along each axis. */
type Scale = { x: number; y: number };

/** One keyed view of a baseline, with the components that matter. */
type View = { projection: string; key: string; components: JsonRecord };

/** A baseline: its ui tree and its views. */
type Baseline = { ui: Json | undefined; views: readonly View[] };

/** The largest drawn size and the smallest nine-slice unit seen for one texture key. */
type Seen = { drawn: number; perUnit: number };

/** A texture of the manifest, with where it lives. */
type Picture = { bundle: string; file: ManifestFile; asset: string };

/** The baselines of a game, under the game folder. */
const BASELINES = path.join("tests", "visual", "baselines");

/** The file a checkpoint saves its screen in. */
const DESCRIBE = "describe.json";

/** The line of a game with no baseline to read. */
const NO_BASELINES =
  'sizes: no visual baselines under tests/visual/baselines. Run "moku-game visual --update" first.';

/** How many `Parent` links up the world scale of a view reads. */
const MAX_DEPTH = 60;

/** A view drawn at less than this scale on an axis is not read: it is on its way in or out. */
const MIN_SCALE = 0.02;

/** The slack that keeps `3.0000000000000004` from rounding to 4 units: far below a unit. */
const EPSILON = 1e-9;

/**
 * Orders two texts by their code units, the same in every locale.
 *
 * @param left - The first text.
 * @param right - The second text.
 * @returns A negative number, 0 or a positive one.
 * @example
 * ```ts
 * ["b", "a"].toSorted(byText); // ["a", "b"]
 * ```
 */
function byText(left: string, right: string): number {
  if (left < right) return -1;

  return left > right ? 1 : 0;
}

/**
 * Tells whether a JSON value is an object.
 *
 * @param value - The value.
 * @returns True for an object that is not an array.
 */
function isRecord(value: Json | undefined): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Reads a number field, a fallback for anything else.
 *
 * @param value - The JSON value.
 * @param fallback - What a missing or non-numeric value reads as.
 * @returns The number.
 * @example
 * ```ts
 * numberOf(1.25, 1); // 1.25
 * ```
 */
function numberOf(value: Json | undefined, fallback: number): number {
  return typeof value === "number" ? value : fallback;
}

/**
 * Reads one view of a describe file.
 *
 * @param entry - The JSON of the view.
 * @returns The view, or `undefined` for another shape.
 */
function viewOf(entry: Json): View | undefined {
  if (!isRecord(entry) || typeof entry.projection !== "string" || typeof entry.key !== "string") {
    return undefined;
  }

  return {
    projection: entry.projection,
    key: entry.key,
    components: isRecord(entry.components) ? entry.components : {}
  };
}

/**
 * Reads a `describe.json`.
 *
 * @param file - The file, absolute.
 * @param root - The game folder, to name the file in the message.
 * @returns The ui tree and the views.
 * @throws {Error} When the file is not JSON or has no `views` list.
 */
function readBaseline(file: string, root: string): Baseline {
  const refusal = new Error(
    `[game] sizes: ${path.relative(root, file)} is not a describe.json.\n  Run "moku-game visual --update" to write it again.`
  );
  let data: Json;

  try {
    data = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw refusal;
  }

  if (!isRecord(data) || !Array.isArray(data.views)) throw refusal;

  return {
    ui: data.ui,
    views: data.views.flatMap(entry => viewOf(entry) ?? [])
  };
}

/**
 * Tells whether a path is a folder.
 *
 * @param target - The path.
 * @returns True for a folder that exists.
 */
function isFolder(target: string): boolean {
  return statSync(target, { throwIfNoEntry: false })?.isDirectory() === true;
}

/**
 * Lists the `describe.json` of every checkpoint of every test: the folders at two levels under the
 * baselines.
 *
 * @param folder - The baselines folder.
 * @returns The files, absolute, sorted; none for a missing folder.
 */
function describeFiles(folder: string): string[] {
  if (!isFolder(folder)) return [];

  const namesIn = (parent: string): string[] =>
    readdirSync(parent)
      .toSorted(byText)
      .map(name => path.join(parent, name))
      .filter(target => isFolder(target));

  return namesIn(folder)
    .flatMap(test => namesIn(test))
    .map(checkpoint => path.join(checkpoint, DESCRIBE))
    .filter(file => statSync(file, { throwIfNoEntry: false })?.isFile() === true);
}

/**
 * Finds the path of a texture under the `assets/` of its owner: the part of its manifest path after
 * the owner's folder and `assets`. The owner's folder is the `dir` of a sub-feature's bundle, else
 * `<features>/<feature>`, else a layer's `<folder>`.
 *
 * @param bundle - The bundle that holds the file.
 * @param file - The file.
 * @returns The path with forward slashes; the whole manifest path when it has no `assets/` folder.
 * @example
 * ```ts
 * assetPathOf({ feature: "ui", tier: "core", mb: 0, files: [] }, { key: "ui.a", path: "features/ui/assets/items/a.png", width: 1, height: 1, mb: 0 }); // "items/a.png"
 * ```
 */
function assetPathOf(bundle: ManifestBundle, file: ManifestFile): string {
  const full = file.path ?? file.key;
  const segments = full.split("/");
  const isFeature = segments[1] === bundle.feature && segments[2] === "assets";
  const featureDepth = isFeature ? 2 : 1;
  const depth = bundle.dir === undefined ? featureDepth : bundle.dir.split("/").length;

  return segments[depth] === "assets" ? segments.slice(depth + 1).join("/") : full;
}

/**
 * Collects the pictures of a manifest: its textures, by key.
 *
 * @param manifest - The manifest the scan answered.
 * @returns The textures by asset key.
 */
function picturesOf(manifest: Manifest): Map<string, Picture> {
  const pictures = new Map<string, Picture>();

  for (const [name, bundle] of Object.entries(manifest.bundles)) {
    for (const file of bundle.files) {
      if ((file.kind ?? "texture") !== "texture") continue;

      pictures.set(file.key, { bundle: name, file, asset: assetPathOf(bundle, file) });
    }
  }

  return pictures;
}

/**
 * The address a view is found by: its projection and its key.
 *
 * @param projection - The projection name.
 * @param key - The view key.
 * @returns One text for the pair.
 */
function addressOf(projection: string, key: string): string {
  return `${projection}\u0000${key}`;
}

/**
 * The view a `Parent` component names. A `Parent` of `{}` (an unkeyed parent) and an address no view
 * has name none.
 *
 * @param view - The child.
 * @param index - The views of the baseline by address.
 * @returns The parent, or `undefined`.
 */
function parentOf(view: View, index: ReadonlyMap<string, View>): View | undefined {
  const parent = view.components.Parent;

  if (
    !isRecord(parent) ||
    typeof parent.projection !== "string" ||
    typeof parent.key !== "string"
  ) {
    return undefined;
  }

  return index.get(addressOf(parent.projection, parent.key));
}

/**
 * The world scale of a view per axis: `|scale × (scaleX ?? 1)|` of its `Transform` (1 without one),
 * times the same of every `Parent` up the chain, at most 60 links.
 *
 * @param view - The view.
 * @param index - The views of the baseline by address.
 * @returns The scale along X and along Y.
 */
function worldScale(view: View, index: ReadonlyMap<string, View>): Scale {
  const scale: Scale = { x: 1, y: 1 };
  let current: View | undefined = view;

  for (let depth = 0; current !== undefined && depth <= MAX_DEPTH; depth += 1) {
    const transform = current.components.Transform;

    if (isRecord(transform)) {
      const uniform = numberOf(transform.scale, 1);

      scale.x *= Math.abs(uniform * numberOf(transform.scaleX, 1));
      scale.y *= Math.abs(uniform * numberOf(transform.scaleY, 1));
    }

    current = parentOf(current, index);
  }

  return scale;
}

/**
 * How large a sprite is drawn, in reference units of its longer side: with no box the texture's
 * own size at the world scale; with a box (a missing or 0 axis takes the texture's size, as the
 * renderer does) the box at the world scale, by `fill`, `contain` or `cover`.
 *
 * @param sprite - The `Sprite` component.
 * @param width - The texture width in source px.
 * @param height - The texture height in source px.
 * @param scale - The world scale of the view.
 * @returns The drawn size of the longer side.
 * @example
 * ```ts
 * spriteDrawnOf({ width: 100, height: 200, fit: "cover" }, 100, 50, { x: 1, y: 1 }); // 400
 * ```
 */
function spriteDrawnOf(sprite: JsonRecord, width: number, height: number, scale: Scale): number {
  const boxWidth = numberOf(sprite.width, 0);
  const boxHeight = numberOf(sprite.height, 0);

  if (boxWidth <= 0 && boxHeight <= 0) return Math.max(width * scale.x, height * scale.y);

  const drawnWidth = (boxWidth > 0 ? boxWidth : width) * scale.x;
  const drawnHeight = (boxHeight > 0 ? boxHeight : height) * scale.y;
  const longer = Math.max(width, height);

  if (sprite.fit === "contain") {
    return longer * Math.min(drawnWidth / width, drawnHeight / height);
  }

  if (sprite.fit === "cover") {
    return longer * Math.max(drawnWidth / width, drawnHeight / height);
  }

  return Math.max(drawnWidth, drawnHeight);
}

/**
 * Notes one view of a baseline: a sprite's drawn size and a nine-slice's unit, kept as the largest
 * and the smallest seen for its texture. A view too small on an axis or fully transparent is not
 * read.
 *
 * @param view - The view.
 * @param index - The views of the baseline by address.
 * @param pictures - The textures of the manifest.
 * @param seen - What every texture was seen at so far.
 */
function noteView(
  view: View,
  index: ReadonlyMap<string, View>,
  pictures: ReadonlyMap<string, Picture>,
  seen: Map<string, Seen>
): void {
  const { Sprite: sprite, NineSlice: slice } = view.components;
  const component = isRecord(sprite) ? sprite : slice;

  if (!isRecord(component) || typeof component.texture !== "string") return;

  const picture = pictures.get(component.texture);

  if (picture === undefined || component.alpha === 0) return;

  const scale = worldScale(view, index);

  if (scale.x < MIN_SCALE || scale.y < MIN_SCALE) return;

  const entry = seen.get(component.texture) ?? { drawn: 0, perUnit: Number.POSITIVE_INFINITY };

  if (isRecord(sprite)) {
    entry.drawn = Math.max(
      entry.drawn,
      spriteDrawnOf(sprite, picture.file.width, picture.file.height, scale)
    );
  } else {
    entry.perUnit = Math.min(entry.perUnit, 1 / Math.max(scale.x, scale.y));
  }

  seen.set(component.texture, entry);
}

/**
 * Collects the texture keys written anywhere in a value: a string equal to a key of the manifest.
 *
 * @param value - A `style` or `local` of a ui node.
 * @param pictures - The textures of the manifest.
 * @param found - Where the keys go.
 */
function collectKeys(
  value: Json | undefined,
  pictures: ReadonlyMap<string, Picture>,
  found: Set<string>
): void {
  if (typeof value === "string") {
    if (pictures.has(value)) found.add(value);
  } else if (Array.isArray(value)) {
    for (const item of value) collectKeys(item, pictures, found);
  } else if (isRecord(value)) {
    for (const item of Object.values(value)) collectKeys(item, pictures, found);
  }
}

/**
 * Collects the texture keys the ui tree names in the `style` or `local` of any node.
 *
 * @param node - A node of `describe.ui`, its children after it.
 * @param pictures - The textures of the manifest.
 * @param found - Where the keys go.
 */
function collectUi(
  node: Json | undefined,
  pictures: ReadonlyMap<string, Picture>,
  found: Set<string>
): void {
  if (!isRecord(node)) return;

  collectKeys(node.style, pictures, found);
  collectKeys(node.local, pictures, found);

  if (Array.isArray(node.children)) {
    for (const child of node.children) collectUi(child, pictures, found);
  }
}

/**
 * Turns what was seen of a texture into the line to paste: whole units of the longer side for a
 * sprite, `{ perUnit }` for a nine-slice (the nine-slice rule wins when both were seen).
 *
 * @param entry - The largest drawn size and the smallest unit seen.
 * @returns The size, or `undefined` for a texture nothing drew.
 */
function sizeOf(entry: Seen | undefined): DrawnSize | undefined {
  if (entry === undefined) return undefined;

  if (Number.isFinite(entry.perUnit)) {
    return { perUnit: Math.max(1, Math.floor(entry.perUnit + EPSILON)) };
  }

  return entry.drawn > 0 ? Math.ceil(entry.drawn - EPSILON) : undefined;
}

/**
 * Sorts the textures of a manifest into the sizes to paste, the ui pictures and the unseen ones,
 * per bundle. Bundles with no texture are left out.
 *
 * @param pictures - The textures of the manifest.
 * @param seen - What every texture was seen at.
 * @param ui - The keys the ui tree names.
 * @returns The bundles by name, sorted.
 */
function bundlesOf(
  pictures: ReadonlyMap<string, Picture>,
  seen: ReadonlyMap<string, Seen>,
  ui: ReadonlySet<string>
): Record<string, BundleSizes> {
  const sorted = [...pictures.values()].toSorted((a, b) => byText(a.asset, b.asset));
  const bundles = new Map<string, BundleSizes>();

  for (const picture of sorted) {
    const bundle = bundles.get(picture.bundle) ?? { drawn: {}, ui: [], unseen: [] };
    const size = sizeOf(seen.get(picture.file.key));

    if (ui.has(picture.file.key)) bundle.ui.push(picture.asset);
    else if (size === undefined) bundle.unseen.push(picture.asset);
    else bundle.drawn[picture.asset] = size;

    bundles.set(picture.bundle, bundle);
  }

  return Object.fromEntries([...bundles].toSorted((a, b) => byText(a[0], b[0])));
}

/**
 * Writes the value of one line of a block.
 *
 * @param size - The size of a picture.
 * @returns `42` for a sprite, `{ perUnit: 4 }` for a nine-slice.
 * @example
 * ```ts
 * sizeText({ perUnit: 4 }); // "{ perUnit: 4 }"
 * ```
 */
function sizeText(size: DrawnSize): string {
  return typeof size === "number" ? String(size) : `{ perUnit: ${size.perUnit} }`;
}

/**
 * Writes one bundle as the block a game pastes into its `defineBundles` entry.
 *
 * @param name - The bundle name.
 * @param bundle - What is known of it.
 * @returns The lines of the block.
 */
function blockOf(name: string, bundle: BundleSizes): string[] {
  const entries = Object.entries(bundle.drawn).map(
    ([asset, size]) => `  ${JSON.stringify(asset)}: ${sizeText(size)}`
  );
  const comment = `// ${name} — ${entries.length} drawn, ${bundle.ui.length} seen in the ui (no size), ${bundle.unseen.length} never seen`;

  if (entries.length === 0) return [comment, "drawn: {},"];

  return [
    comment,
    "drawn: {",
    ...entries.map((line, at) => (at < entries.length - 1 ? `${line},` : line)),
    "},"
  ];
}

/**
 * Runs `moku-game sizes`: reads the baselines, takes the manifest from the scan in memory and prints
 * the blocks (or `--json`). It writes no file.
 *
 * @param run - The game folder, its layers and the `--json` flag.
 * @param deps - The process seams.
 * @returns `0` once it printed, `1` when the game has no baseline.
 * @throws {Error} When the scan fails or a baseline is not a describe file.
 */
export async function runSizes(run: SizesRun, deps: CliDeps): Promise<number> {
  // Find the baselines first: without a checkpoint there is nothing to measure.
  const files = describeFiles(path.join(run.root, BASELINES));

  if (files.length === 0) {
    deps.ui.error(NO_BASELINES);

    return 1;
  }

  // Scan the assets in memory (no file written) to know every picture's source size.
  const manifest = await deps.scanManifest({
    root: run.root,
    manifest: path.join(run.root, DEV_MANIFEST),
    keys: path.join(run.root, "generated", "assets.ts"),
    layers: run.layers,
    write: false
  });
  // Read the baselines: the largest size each picture is drawn at across all checkpoints.
  const pictures = picturesOf(manifest);
  const seen = new Map<string, Seen>();
  const ui = new Set<string>();

  for (const file of files) {
    const baseline = readBaseline(file, run.root);
    const index = new Map(baseline.views.map(view => [addressOf(view.projection, view.key), view]));

    for (const view of baseline.views) noteView(view, index, pictures, seen);

    collectUi(baseline.ui, pictures, ui);
  }

  // Print: the sizes grouped by bundle, as JSON or as paste-ready `drawn` blocks.
  const bundles = bundlesOf(pictures, seen, ui);

  if (run.json) {
    deps.ui.line(JSON.stringify({ bundles, checkpoints: files.length }, undefined, 2));

    return 0;
  }

  for (const [at, [name, bundle]] of Object.entries(bundles).entries()) {
    if (at > 0) deps.ui.line("");

    for (const line of blockOf(name, bundle)) deps.ui.line(line);
  }

  return 0;
}
