import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type ScanResult, scanAssets } from "../../scan/scan";
import type { ManifestFile } from "../../types";
import { audioBytes, makeTree, pngBytes, removeTree } from "./scan-fixtures";

// ---------------------------------------------------------------------------
// The scanner reads the drawn size of a texture (R1, R12): from a `drawn` glob
// of its bundle, first match in written order, or from a `{max=N}` tag of its
// own name, which wins. It writes `drawn` on the texture entry.
// ---------------------------------------------------------------------------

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

/** Scans a tree without writing. */
async function scan(root: string): Promise<ScanResult> {
  return await scanAssets({
    root,
    manifest: path.join(root, "out", "manifest.json"),
    keys: path.join(root, "out", "assets.ts"),
    write: false
  });
}

/** The entry of a key of the bundle `ui`, or a failure that names it. */
function entryOf(result: ScanResult, key: string): ManifestFile {
  const file = result.manifest.bundles.ui?.files.find(entry => entry.key === key);

  if (file === undefined) throw new Error(`no file "${key}"`);

  return file;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => removeTree(root)));
});

describe("scan drawn globs (R1)", () => {
  it("gives each texture the value of the first glob that matches it, in written order", async () => {
    // Bug caught: the last match, or a sorted order, gives the dull items the general limit.
    const result = await scan(
      await game(
        '{ ui: { tier: "core", drawn: { "items/*-dull.png": 42, "items/*.png": 128 } } }',
        {
          "features/ui/assets/items/echo-dull.png": pngBytes(512, 256),
          "features/ui/assets/items/echo.png": pngBytes(512, 256)
        }
      )
    );

    expect(entryOf(result, "ui.items.echo-dull").drawn).toBe(42);
    expect(entryOf(result, "ui.items.echo").drawn).toBe(128);
    expect(result.notes).toEqual([]);
  });

  it("writes { perUnit: 4 } on a 200×100 picture as drawn 50, after nine", async () => {
    // Bug caught: the perUnit form left as an object, which the pack and the runtime cannot read.
    const result = await scan(
      await game('{ ui: { tier: "core", drawn: { "panels/*.png": { perUnit: 4 } } } }', {
        "features/ui/assets/panels/frame{nine=8}.png": pngBytes(200, 100)
      })
    );

    expect(entryOf(result, "ui.panels.frame")).toEqual({
      key: "ui.panels.frame",
      path: "features/ui/assets/panels/frame{nine=8}.png",
      width: 200,
      height: 100,
      mb: 0.076,
      nine: { left: 8, top: 8, right: 8, bottom: 8 },
      drawn: 50
    });
  });

  it("writes no drawn on a texture no glob matches", async () => {
    // Bug caught: a default drawn size shrinks pictures the game never sized.
    const result = await scan(
      await game('{ ui: { tier: "core", drawn: { "items/*.png": 42 } } }', {
        "features/ui/assets/items/cup.png": pngBytes(64, 64),
        "features/ui/assets/bg.png": pngBytes(64, 64)
      })
    );

    expect(entryOf(result, "ui.bg")).not.toHaveProperty("drawn");
  });

  it("refuses a drawn that is not a record and every bad value, naming the bundle", async () => {
    // Bug caught: a 0, a negative perUnit or a string reaches the pack and shrinks to 1 px or NaN.
    await expect(
      scan(await game('{ ui: { tier: "core", drawn: "items/*.png" } }', {}))
    ).rejects.toThrow(
      'the bundle "ui" has drawn "items/*.png": use a record of globs relative to assets/ to a size in units.'
    );
    await expect(
      scan(
        await game(
          '{ ui: { tier: "core", drawn: { "a.png": 0, "b.png": { perUnit: -1 }, "c.png": "big" } } }',
          {}
        )
      )
    ).rejects.toThrow(
      "[game] assets: the scan found 3 problems.\n" +
        '  the bundle "ui" has the drawn size 0 for "a.png": use a number above 0 or { perUnit: N } with N above 0.\n' +
        '  the bundle "ui" has the drawn size {"perUnit":-1} for "b.png": use a number above 0 or { perUnit: N } with N above 0.\n' +
        '  the bundle "ui" has the drawn size "big" for "c.png": use a number above 0 or { perUnit: N } with N above 0.\n'
    );
  });

  it("notes a glob that matches no texture of its bundle, and one shadowed by an earlier glob", async () => {
    // Bug caught: a typo in a glob leaves the picture at its full size in silence.
    const result = await scan(
      await game(
        '{ ui: { tier: "core", drawn: { "items/*.png": 42, "items/cup.png": 10, "gone/*.png": 8 } } }',
        {
          "features/ui/assets/items/cup.png": pngBytes(64, 64),
          "features/ui/assets/gone/click.mp3": audioBytes(64)
        }
      )
    );

    expect(entryOf(result, "ui.items.cup").drawn).toBe(42);
    expect(result.notes).toEqual([
      'the drawn glob "items/cup.png" of the bundle "ui" matches no texture of it.',
      'the drawn glob "gone/*.png" of the bundle "ui" matches no texture of it.'
    ]);
  });
});

describe("scan {max=N} names (R12)", () => {
  it("lets the name win over a glob, with no note, and counts the glob as matched", async () => {
    // Bug caught: the glob overrides the artist's own limit, or the unmatched-glob note fires.
    const result = await scan(
      await game('{ ui: { tier: "core", drawn: { "items/*.png": 128 } } }', {
        "features/ui/assets/items/bow{max=56}.png": pngBytes(256, 256)
      })
    );

    expect(entryOf(result, "ui.items.bow").drawn).toBe(56);
    expect(result.notes).toEqual([]);
  });

  it("reads a name alone, keeps nine next to it, and ignores the tag on a sound", async () => {
    // Bug caught: {max} read only next to a glob, {nine} lost next to {max}, or a sound given a size.
    const result = await scan(
      await game(undefined, {
        "features/ui/assets/bow{max=56}.png": pngBytes(256, 256),
        "features/ui/assets/panel{nine=24}{max=56}.png": pngBytes(100, 100),
        "features/ui/assets/hit{max=5}.mp3": audioBytes(64)
      })
    );

    expect(entryOf(result, "ui.bow").drawn).toBe(56);
    expect(entryOf(result, "ui.panel")).toMatchObject({
      nine: { left: 24, top: 24, right: 24, bottom: 24 },
      drawn: 56
    });
    expect(entryOf(result, "ui.hit")).not.toHaveProperty("drawn");
    expect(result.notes).toEqual([]);
  });

  it("refuses two files whose names differ only by the tag: they have one key", async () => {
    // Bug caught: the tag counted into the key gives two keys, and the game ships both pictures.
    await expect(
      scan(
        await game(undefined, {
          "features/ui/assets/items/bow{max=56}.png": pngBytes(64, 64),
          "features/ui/assets/items/bow.png": pngBytes(64, 64)
        })
      )
    ).rejects.toThrow(/key "ui\.items\.bow" comes from two files/);
  });
});
