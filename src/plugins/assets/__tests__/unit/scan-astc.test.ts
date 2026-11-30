import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { defineBundles } from "../../bundles";
import { type ScanResult, scanAssets } from "../../scan/scan";
import type { ManifestFile } from "../../types";
import { audioBytes, makeTree, pngBytes, removeTree } from "./scan-fixtures";

// ---------------------------------------------------------------------------
// T2 of change 2026-11-29-astc-large-art: the scanner reads `astc` of a declared bundle (A1–A6), marks the pictures
// it names with `astc: true`, never an fx texture, and notes a glob that marks nothing.
// ---------------------------------------------------------------------------

const roots: string[] = [];

/**
 * Writes a game whose feature `ui` declares the bundle map given, with the files given.
 *
 * @param map - The source of the bundle map `features/ui/assets.ts` exports.
 * @param files - The files of the tree.
 * @returns The root of the tree.
 */
async function game(map: string, files: Record<string, string | Uint8Array>): Promise<string> {
  const root = await makeTree({
    "features/ui/assets.ts": `export const a = { kind: "bundles", map: ${map} };\n`,
    ...files
  });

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

describe("T2: scan astc", () => {
  // Bug caught: a mistyped value (a bare glob, a number) is read as no ASTC, and the game ships WebP in silence.
  it("refuses a value that is not true, false or a list of globs (A1)", async () => {
    await expect(scan(await game('{ ui: { tier: "core", astc: "art/**" } }', {}))).rejects.toThrow(
      'the bundle "ui" has astc "art/**": use true or a list of globs relative to assets/.'
    );
    await expect(scan(await game('{ ui: { tier: "core", astc: [1] } }', {}))).rejects.toThrow(
      'the bundle "ui" has astc [1]: use true or a list of globs relative to assets/.'
    );
  });

  // Bug caught: `false` or an empty list marks every picture, or is refused although a cast description carries it.
  it("reads false and [] as no ASTC (A2)", async () => {
    for (const value of ["false", "[]"]) {
      const result = await scan(
        await game(`{ ui: { tier: "core", astc: ${value} } }`, {
          "features/ui/assets/card.png": pngBytes(64, 64)
        })
      );

      expect(entryOf(result, "ui.card")).not.toHaveProperty("astc");
      expect(result.notes).toEqual([]);
    }
  });

  // Bug caught: a glob marks a picture of another folder, `true` misses one, or a font or sound gets the mark.
  it("marks the pictures its globs match, every picture for true, never a sound", async () => {
    const globbed = await scan(
      await game('{ ui: { tier: "core", astc: ["art/**"] } }', {
        "features/ui/assets/art/card.png": pngBytes(64, 64),
        "features/ui/assets/icon.png": pngBytes(64, 64)
      })
    );
    const all = await scan(
      await game('{ ui: { tier: "core", astc: true } }', {
        "features/ui/assets/card.png": pngBytes(64, 64),
        "features/ui/assets/click.mp3": audioBytes(64)
      })
    );

    expect(entryOf(globbed, "ui.art.card").astc).toBe(true);
    expect(entryOf(globbed, "ui.icon")).not.toHaveProperty("astc");
    expect(entryOf(all, "ui.card")).toMatchObject({ astc: true });
    expect(entryOf(all, "ui.click")).not.toHaveProperty("astc");
  });

  // Bug caught: a typo in a glob leaves the album in WebP with no word about it.
  it("notes a glob that matches no texture of its bundle (A3)", async () => {
    const result = await scan(
      await game('{ ui: { tier: "core", astc: ["art/**", "gone/*.png"] } }', {
        "features/ui/assets/art/card.png": pngBytes(64, 64)
      })
    );

    expect(result.notes).toEqual([
      'the astc glob "gone/*.png" of the bundle "ui" matches no texture of it.'
    ]);
  });

  // Bug caught: a particle texture is marked, so the fx group loses a member and its emitter binds two pages; or the
  // glob that only matched it gets the "matches no texture" note on top.
  it("keeps an fx texture WebP: a note for a glob that matches it, silence for true (A4)", async () => {
    const globbed = await scan(
      await game('{ ui: { tier: "core", astc: ["*.png"] } }', {
        "features/ui/assets/fx-glow.png": pngBytes(32, 32),
        "features/ui/assets/fx/leaf.png": pngBytes(32, 32),
        "features/ui/assets/card.png": pngBytes(64, 64)
      })
    );
    const all = await scan(
      await game('{ ui: { tier: "core", astc: true } }', {
        "features/ui/assets/fx-glow.png": pngBytes(32, 32)
      })
    );

    expect(entryOf(globbed, "ui.fx-glow")).not.toHaveProperty("astc");
    expect(entryOf(globbed, "ui.card").astc).toBe(true);
    expect(globbed.notes).toEqual([
      'the astc glob "*.png" matches the fx texture "ui.fx-glow": fx textures stay WebP.'
    ]);
    expect(entryOf(all, "ui.fx-glow")).not.toHaveProperty("astc");
    expect(all.notes).toEqual([]);
  });

  // Bug caught: a glob counted as matched only when it marked a picture, so a glob that names only fx textures gets
  // both notes.
  it("counts a glob that matches only an fx texture as matched (A4)", async () => {
    const result = await scan(
      await game('{ ui: { tier: "core", astc: ["fx-*.png"] } }', {
        "features/ui/assets/fx-glow.png": pngBytes(32, 32)
      })
    );

    expect(result.notes).toEqual([
      'the astc glob "fx-*.png" matches the fx texture "ui.fx-glow": fx textures stay WebP.'
    ]);
  });

  // Bug caught: the astc mark also turns on the mip chain (or the mipmaps glob the mark), as one shared rule would.
  it("keeps astc and mipmaps apart on one bundle (A5)", async () => {
    const result = await scan(
      await game('{ ui: { tier: "core", astc: ["art/**"], mipmaps: ["items/**"] } }', {
        "features/ui/assets/art/card.png": pngBytes(64, 64),
        "features/ui/assets/items/cup.png": pngBytes(64, 64)
      })
    );

    expect(entryOf(result, "ui.art.card")).toMatchObject({ astc: true });
    expect(entryOf(result, "ui.art.card")).not.toHaveProperty("mips");
    expect(entryOf(result, "ui.items.cup")).toMatchObject({ mips: true });
    expect(entryOf(result, "ui.items.cup")).not.toHaveProperty("astc");
    expect(result.notes).toEqual([]);
  });

  // Bug caught: defineBundles drops astc, so a game's marks never reach the scanner; or shares the caller's list.
  it("is copied by defineBundles, detached from the caller's globs (A6)", () => {
    const globs = ["art/**"];
    const bundles = defineBundles({
      album: { tier: "scene", astc: globs },
      "album.all": { tier: "lazy", astc: true }
    });

    globs.push("ui/**");

    expect(bundles.map).toEqual({
      album: { tier: "scene", astc: ["art/**"] },
      "album.all": { tier: "lazy", astc: true }
    });
  });
});
