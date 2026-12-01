import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { defineBundles } from "../../bundles";
import { parseManifest } from "../../manifest";
import { emitKeys, emitManifest } from "../../scan/emit";
import { type ScanResult, scanAssets } from "../../scan/scan";
import type { BundleSpec, Manifest, ManifestFile } from "../../types";
import { makeTree, pngBytes, removeTree } from "./scan-fixtures";

// ---------------------------------------------------------------------------
// Change 2026-11-30-two-sizes, the scan side (R1, R2): a pair `[small, large]` of drawn sizes, by glob or by
// `{max=a,b}`, becomes `drawn` and `drawnLarge` of the entry and a generated lazy bundle `<b>@large`; the reserved
// suffixes, a pair on a nine-slice and a pair on an ASTC picture are scan problems.
// ---------------------------------------------------------------------------

/** The door of a sub-feature: the scanner never reads it, it only has to be there. */
const DOOR = "export {};\n";

const roots: string[] = [];

/**
 * Writes a game whose feature `ui` declares the bundle map given, with the files given.
 *
 * @param map - The source of the bundle map `features/ui/assets.ts` exports, or none.
 * @param files - The files of the tree.
 * @returns The root of the tree.
 */
async function game(
  map: string | undefined,
  files: Record<string, string | Uint8Array>
): Promise<string> {
  const description =
    map === undefined
      ? {}
      : { "features/ui/assets.ts": `export const a = { kind: "bundles", map: ${map} };\n` };
  const root = await makeTree({ ...description, ...files });

  roots.push(root);

  return root;
}

/**
 * Scans a tree without writing.
 *
 * @param root - The game root.
 * @returns What the scan produced.
 */
async function scan(root: string): Promise<ScanResult> {
  return await scanAssets({
    root,
    manifest: path.join(root, "out", "manifest.json"),
    keys: path.join(root, "out", "assets.ts"),
    write: false
  });
}

/**
 * Finds the entry of a key in a bundle.
 *
 * @param result - The scan.
 * @param key - The key.
 * @param bundle - The bundle, `ui` by default.
 * @returns The entry; a failure that names the key when it is missing.
 */
function entryOf(result: ScanResult, key: string, bundle = "ui"): ManifestFile {
  const file = result.manifest.bundles[bundle]?.files.find(entry => entry.key === key);

  if (file === undefined) throw new Error(`no file "${key}"`);

  return file;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => removeTree(root)));
});

/** The module `defineBundles` comes from, imported by a written `assets.ts` as a game's door re-exports it. */
const BUNDLES_MODULE = fileURLToPath(new URL("../../bundles.ts", import.meta.url));

describe("T2: a pair of drawn sizes in a bundle map (R1)", () => {
  it("writes [42, 128] as drawn 42 and drawnLarge 128, never NaN", async () => {
    // Bug caught: the pair reaches the perUnit branch and becomes NaN, or only the small size is kept.
    const result = await scan(
      await game('{ ui: { tier: "core", drawn: { "items/*.png": [42, 128] } } }', {
        "features/ui/assets/items/bow.png": pngBytes(192, 192)
      })
    );

    expect(entryOf(result, "ui.items.bow")).toMatchObject({ drawn: 42, drawnLarge: 128 });
  });

  it("refuses every pair that is not two numbers with 0 < small < large, naming the bundle", async () => {
    // Bug caught: [128, 42] packs the large copy smaller than the small one, [0, 5] packs at 1 px, a list of one or
    // three numbers is read as a pair.
    const pairs = ["[128, 42]", "[0, 5]", "[42, 42]", "[NaN, 1]", "[42]", "[1, 2, 3]"];
    const globs = pairs.map((pair, at) => `"g${at}.png": ${pair}`).join(", ");
    const written = ["[128,42]", "[0,5]", "[42,42]", "[NaN,1]", "[42]", "[1,2,3]"];

    await expect(
      scan(await game(`{ ui: { tier: "core", drawn: { ${globs} } } }`, {}))
    ).rejects.toThrow(
      "[game] assets: the scan found 6 problems.\n" +
        written
          .map(
            (pair, at) =>
              `  the bundle "ui" has the drawn size ${pair} for "g${at}.png": a pair needs 0 < small < large.\n`
          )
          .join("")
    );
  });

  it("lets a name win over a glob pair: {max=40,100} with its own pair, {max=56} with one size", async () => {
    // Bug caught: the glob's pair overrides the artist's own sizes, or its large size leaks onto a one-size name.
    const result = await scan(
      await game('{ ui: { tier: "core", drawn: { "items/*.png": [42, 128] } } }', {
        "features/ui/assets/items/bow{max=40,100}.png": pngBytes(256, 256),
        "features/ui/assets/items/cup{max=56}.png": pngBytes(256, 256)
      })
    );

    expect(entryOf(result, "ui.items.bow")).toMatchObject({ drawn: 40, drawnLarge: 100 });
    expect(entryOf(result, "ui.items.cup").drawn).toBe(56);
    expect(entryOf(result, "ui.items.cup")).not.toHaveProperty("drawnLarge");
    expect(result.notes).toEqual([]);
  });

  it("is copied by defineBundles, detached from the caller's pair", () => {
    // Bug caught: copyDrawn reads `.perUnit` of the pair and copies { perUnit: undefined }, or shares the array.
    const pair: [number, number] = [42, 128];
    const spec: BundleSpec = { tier: "lazy", drawn: { "items/*.png": pair } };
    const copy = defineBundles({ ui: spec }).map.ui?.drawn?.["items/*.png"];

    pair[1] = 999;

    expect(copy).toEqual([42, 128]);
  });

  it('refuses [1, 2, 3], [42] and "42" written through defineBundles as scan problems, never an import error', async () => {
    // Bug caught (review W1): the copy of defineBundles reshapes a bad size before the scan sees it: [1, 2, 3] becomes
    // a valid [1, 2], [42] becomes [42, null], and a string throws a TypeError when the game's assets.ts is imported.
    const root = await makeTree({
      "features/ui/assets.ts":
        `import { defineBundles } from ${JSON.stringify(BUNDLES_MODULE)};\n` +
        'export const a = defineBundles({ ui: { tier: "core", drawn: ' +
        '{ "a.png": [1, 2, 3], "b.png": [42], "c.png": "42" } } });\n'
    });

    roots.push(root);

    await expect(scan(root)).rejects.toThrow(
      "[game] assets: the scan found 3 problems.\n" +
        '  the bundle "ui" has the drawn size [1,2,3] for "a.png": a pair needs 0 < small < large.\n' +
        '  the bundle "ui" has the drawn size [42] for "b.png": a pair needs 0 < small < large.\n' +
        '  the bundle "ui" has the drawn size "42" for "c.png": use a number above 0 or { perUnit: N } with N above 0.\n'
    );
  });
});

describe("T3: the scan of a picture with two sizes (R1, R2)", () => {
  it("writes drawn and drawnLarge, and the bundle ui@large: lazy, the same feature, its owner's release, no files", async () => {
    // Bug caught: the generated bundle takes the tier of its owner (loads at boot), or leaves on every close while its
    // owner stays on the budget release, so a second open of a window is cold again (0.15.197, the pairs lane).
    const result = await scan(
      await game(undefined, {
        "features/ui/assets/items/bow{max=42,128}.png": pngBytes(192, 192),
        "features/ui/assets/bg.png": pngBytes(64, 64)
      })
    );

    expect(entryOf(result, "ui.items.bow")).toEqual({
      key: "ui.items.bow",
      path: "features/ui/assets/items/bow{max=42,128}.png",
      width: 192,
      height: 192,
      mb: 0.141,
      drawn: 42,
      drawnLarge: 128
    });
    expect(result.manifest.bundles["ui@large"]).toEqual({
      feature: "ui",
      tier: "lazy",
      mb: 0,
      files: []
    });
    expect(Object.keys(result.manifest.bundles)).toEqual(["ui", "ui@large"]);
  });

  it('gives ui@large the release "leave" of an owner that leaves', async () => {
    // Bug caught: the generated bundle keeps the large copies of an owner that leaves for the whole game.
    const result = await scan(
      await game('{ ui: { tier: "scene", release: "leave" } }', {
        "features/ui/assets/items/bow{max=42,128}.png": pngBytes(192, 192)
      })
    );

    expect(result.manifest.bundles.ui).toMatchObject({ release: "leave" });
    expect(result.manifest.bundles["ui@large"]).toMatchObject({ tier: "lazy", release: "leave" });
  });

  it("gives the @large bundle of a sub-feature the parent and the folder of its bundle", async () => {
    // Bug caught: the hot swap and the leave rule find no owner folder for the generated bundle of an episode.
    const result = await scan(
      await game(undefined, {
        "features/episodes/index.ts": DOOR,
        "features/episodes/ep01/index.ts": DOOR,
        "features/episodes/ep01/assets/items/bow{max=42,128}.png": pngBytes(192, 192)
      })
    );

    expect(result.manifest.bundles["ep01@large"]).toEqual({
      feature: "ep01",
      parent: "episodes",
      dir: "features/episodes/ep01",
      tier: "lazy",
      mb: 0,
      files: []
    });
  });

  it("refuses a pair on a nine-slice and on a picture marked for ASTC", async () => {
    // Bug caught: a nine-slice swaps copies with borders of one size; an ASTC picture gets a large WebP and no KTX2.
    await expect(
      scan(
        await game(
          '{ ui: { tier: "core", astc: ["art/**"], drawn: { "art/*.png": [42, 128] } } }',
          {
            "features/ui/assets/panel{nine=8}{max=42,128}.png": pngBytes(64, 64),
            "features/ui/assets/art/card.png": pngBytes(256, 256)
          }
        )
      )
    ).rejects.toThrow(
      "[game] assets: the scan found 2 problems.\n" +
        '  the bundle "ui" marks "features/ui/assets/art/card.png" for ASTC and gives it two drawn sizes: ' +
        "a picture with two sizes is not packed as ASTC yet.\n" +
        '  "features/ui/assets/panel{nine=8}{max=42,128}.png" is a nine-slice with two drawn sizes: ' +
        "a nine-slice has one drawn size.\n"
    );
  });

  it("refuses a declared bundle ending in @large and a key ending in #large", async () => {
    // Bug caught: a game's own "ui.x@large" or "ui.bow#large" collides with the generated bundle or the large copy.
    await expect(
      scan(
        await game('{ "ui.x@large": { tier: "lazy", files: ["x/*.png"] } }', {
          "features/ui/assets/bow#large.png": pngBytes(64, 64)
        })
      )
    ).rejects.toThrow(
      "[game] assets: the scan found 2 problems.\n" +
        '  the bundle "ui.x@large" ends with "@large": "@large" is reserved for generated bundles.\n' +
        '  "features/ui/assets/bow#large.png" gives the key "ui.bow#large": "#large" is reserved for the large ' +
        "copy of a picture.\n"
    );
  });

  it("refuses a feature folder named ui@large that holds files when ui has a pair, instead of emptying it", async () => {
    // Bug caught (review I1): the generated ui@large overwrote the folder's own bundle, and its files left the manifest.
    await expect(
      scan(
        await game(undefined, {
          "features/ui/assets/items/bow{max=42,128}.png": pngBytes(192, 192),
          "features/ui@large/assets/bg.png": pngBytes(64, 64)
        })
      )
    ).rejects.toThrow(
      "[game] assets: the scan found 1 problem.\n" +
        '  the bundle "ui@large" holds files, and the scan generates it for the large copies of "ui": ' +
        '"@large" is reserved for generated bundles.\n'
    );
  });

  it("keeps every other @ and # legal: a bundle ui.a@b and a key with # inside", async () => {
    // Bug caught: the refusal reads any "@" or "#" and breaks a game that already uses them.
    const result = await scan(
      await game('{ "ui.a@b": { tier: "lazy", files: ["b/*.png"] } }', {
        "features/ui/assets/b/c#d.png": pngBytes(64, 64),
        "features/ui/assets/e#large2.png": pngBytes(64, 64)
      })
    );

    expect(entryOf(result, "ui.b.c#d", "ui.a@b").key).toBe("ui.b.c#d");
    expect(entryOf(result, "ui.e#large2").key).toBe("ui.e#large2");
  });
});

describe("T4: the key module of a game with two sizes (R2)", () => {
  it("names ui@large in BundleKey", async () => {
    // Bug caught: `load("ui@large")` in a scene does not compile, so a window cannot ask for its large copies.
    const result = await scan(
      await game(undefined, {
        "features/ui/assets/items/bow{max=42,128}.png": pngBytes(192, 192)
      })
    );

    expect(result.keysSource).toContain('export type BundleKey =\n  | "ui"\n  | "ui@large";');
  });

  it("never names a #large key of a packed manifest in the key table", () => {
    // Bug caught: `texture("ui.bow#large")` compiles, and a game reaches past the renderer's pick.
    const packed: Manifest = {
      version: 2,
      bundles: {
        ui: {
          feature: "ui",
          tier: "core",
          mb: 0.1,
          files: [
            { key: "ui.bow", path: "ui/ui.bow-0123456789.webp", width: 192, height: 192, mb: 0.1 }
          ]
        },
        "ui@large": {
          feature: "ui",
          tier: "lazy",
          release: "leave",
          mb: 0.1,
          files: [
            {
              key: "ui.bow#large",
              path: "ui@large/ui.bow~large-0123456789.webp",
              width: 192,
              height: 192,
              mb: 0.1
            }
          ]
        }
      }
    };
    const keys = emitKeys(packed);

    expect(keys).toContain('export type AssetKey =\n  | "ui.bow";');
    expect(keys).not.toContain("#large");
  });
});

describe("drawnLarge in manifest.json (R2)", () => {
  it("writes drawnLarge after drawn and reads it back", () => {
    // Bug caught: the field is dropped by the writer or the runtime parser, so the pack and stage 2 never see it.
    const manifest: Manifest = {
      version: 1,
      bundles: {
        ui: {
          feature: "ui",
          tier: "core",
          mb: 0.141,
          files: [
            {
              key: "ui.bow",
              path: "features/ui/assets/bow.png",
              width: 192,
              height: 192,
              mb: 0.141,
              drawn: 42,
              drawnLarge: 128
            }
          ]
        }
      }
    };
    const text = emitManifest(manifest);

    expect(text).toContain('"drawn": 42,\n          "drawnLarge": 128\n');
    expect(parseManifest(JSON.parse(text))).toEqual(manifest);
  });

  it("drops a drawnLarge that is not a finite number above drawn, or that has no drawn", () => {
    // Bug caught: a large size at or under the small one, or a large without a small, reaches the pack.
    const file = { key: "ui.bow", path: "a.png", width: 192, height: 192, mb: 0.141 };
    const values: unknown[] = [0, -1, Number.POSITIVE_INFINITY, "128", 42, 30];
    const files = [
      ...values.map(drawnLarge => ({ ...file, drawn: 42, drawnLarge })),
      { ...file, drawnLarge: 128 }
    ];
    const parsed = parseManifest({
      version: 1,
      bundles: { ui: { feature: "ui", tier: "core", mb: 0, files } }
    });

    for (const entry of parsed.bundles.ui?.files ?? [])
      expect(entry).not.toHaveProperty("drawnLarge");
    expect(parsed.bundles.ui?.files).toHaveLength(7);
  });
});
