import { mkdtemp, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defineBundles } from "../../bundles";
import { blockBytes } from "../../ktx2";
import type { AstcEncoder } from "../../scan/pack/astc";
import type { Pixels } from "../../scan/pack/encode";
import { checkPacked, type PackOptions, type PackResult, packAssets } from "../../scan/pack/pack";
import { type ScanResult, scanAssets } from "../../scan/scan";
import type { Manifest } from "../../types";
import { makeTree, removeTree } from "../unit/scan-fixtures";

// ---------------------------------------------------------------------------
// Change 2026-12-02-f275-astc-atlas, part B: `astcAtlas` of a bundle, from the scan to the pack, with a fake encoder.
// ---------------------------------------------------------------------------

const folders: string[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(folders.splice(0).map(folder => removeTree(folder)));
});

/** A fake encoder that adds an error to every channel when it decodes; `decode: false` leaves the member out. */
function fakeEncoder(error = 0, decode = true): AstcEncoder {
  const seen: Pixels[] = [];

  return {
    version: `fake ${error} ${decode}`,
    encode: async level => {
      seen.push(level);

      return new Uint8Array(blockBytes(level.width, level.height));
    },
    ...(decode
      ? {
          decode: async (_blocks: Uint8Array, width: number, height: number): Promise<Pixels> => {
            const level = seen.findLast(entry => entry.width === width && entry.height === height);
            const data = Uint8Array.from(level?.data ?? [], (value, at) =>
              at % 4 === 3 ? value : Math.min(255, value + error)
            );

            return { width, height, data };
          }
        }
      : {})
  };
}

/** A disc of one colour with a soft edge. */
async function disc(red: number, side = 60): Promise<Uint8Array> {
  const data = new Uint8Array(side * side * 4);

  for (let y = 0; y < side; y += 1) {
    for (let x = 0; x < side; x += 1) {
      const alpha = Math.max(
        0,
        Math.min(1, (side / 2 - 1 - Math.hypot(x - side / 2, y - side / 2)) / 6)
      );

      data.set([red, 90, 40, Math.round(alpha * 255)], (y * side + x) * 4);
    }
  }

  return new Uint8Array(
    await sharp(data, { raw: { width: side, height: side, channels: 4 } })
      .png()
      .toBuffer()
  );
}

/** A game whose bundle `ui` has the options given. */
async function game(options: string, extra: Record<string, Uint8Array> = {}): Promise<string> {
  const root = await makeTree({
    "features/ui/assets.ts": `export const a = { kind: "bundles", map: { ui: { tier: "core"${options} } } };\n`,
    "features/ui/assets/a.png": await disc(250),
    "features/ui/assets/b.png": await disc(200),
    "features/ui/assets/kit/star-1.png": await disc(150),
    "features/ui/assets/kit/star-2.png": await disc(100),
    "features/ui/assets/fx/spark-1.png": await disc(60),
    "features/ui/assets/fx/spark-2.png": await disc(30),
    ...extra
  });

  folders.push(root);

  return root;
}

async function temp(): Promise<string> {
  const folder = await mkdtemp(path.join(tmpdir(), "moku-astc-atlas-"));

  folders.push(folder);

  return folder;
}

async function scanOf(root: string): Promise<ScanResult> {
  const scratch = await temp();

  return await scanAssets({
    root,
    manifest: path.join(scratch, "manifest.json"),
    keys: path.join(scratch, "assets.ts"),
    write: false
  });
}

type Packed = PackResult & { out: string; scanned: Manifest };

async function packOf(
  root: string,
  options: Partial<
    Pick<PackOptions, "astc" | "astcEncoder" | "density" | "dry" | "astcTry" | "cache">
  > = {}
): Promise<Packed> {
  const { manifest } = await scanOf(root);
  const out = await temp();
  const result = await packAssets({
    root,
    manifest,
    out,
    manifestFile: path.join(out, "manifest.json"),
    cache: false,
    ...options
  });

  return { ...result, out, scanned: manifest };
}

/** Page ids of a packed bundle, with whether each has a KTX2. */
const pagesOf = (manifest: Manifest, bundle = "ui"): Array<[string, boolean]> =>
  (manifest.bundles[bundle]?.pages ?? []).map(page => [page.id, page.astc !== undefined]);

/** The page of a key. */
const pageOf = (manifest: Manifest, key: string, bundle = "ui"): string | undefined =>
  manifest.bundles[bundle]?.files.find(file => file.key === key)?.atlas?.page;

describe("the scan of astcAtlas", () => {
  it.each([
    '"kit/**"',
    "1",
    "[]",
    "{}",
    '{ except: "a" }',
    "{ except: [1] }",
    "{ except: [], x: 1 }"
  ])("refuses %s", async value => {
    await expect(scanOf(await game(`, astcAtlas: ${value}`))).rejects.toThrow(
      /the bundle "ui" has astcAtlas .*: use true or \{ except: \[globs relative to assets\/\] \}\./
    );
  });

  it("notes an except glob that matches nothing", async () => {
    const { notes } = await scanOf(await game(', astcAtlas: { except: ["kit/**", "gone/*"] }'));

    expect(notes).toEqual([
      'the astcAtlas except glob "gone/*" of the bundle "ui" matches no texture of it.'
    ]);
  });

  // Bug caught: the copy of defineBundles shares the caller's list, or drops the option.
  it("is copied by defineBundles", () => {
    const except = ["kit/*"];
    const bundles = defineBundles({
      ui: { tier: "core", astcAtlas: { except } },
      b: { tier: "lazy", astcAtlas: true }
    });

    except.push("x");

    expect(bundles.map.ui?.astcAtlas).toEqual({ except: ["kit/*"] });
    expect(bundles.map.b?.astcAtlas).toBe(true);
  });
});

const numbers = async (options: string): Promise<Map<string, string>> => {
  const packed = await packOf(await game(options), { astcEncoder: fakeEncoder(40) });

  return new Map(
    (packed.astcAtlas ?? []).flatMap(page =>
      page.worst.map(frame => [frame.key, `${frame.webp} ${frame.astc}`] as const)
    )
  );
};

describe("the pack of astcAtlas", () => {
  // Bug caught: fx, a font page, a sound or a loose picture is compressed with the pages.
  it("gives every main page a KTX2, and nothing else", async () => {
    const root = await game(", astcAtlas: true", {
      "features/ui/assets/big.png": await disc(10, 1100)
    });
    const packed = await packOf(root, { astcEncoder: fakeEncoder() });
    const names = await readdir(packed.out, { recursive: true });

    expect(pagesOf(packed.manifest)).toEqual([
      ["ui/fx-0", false],
      ["ui/main-0", true]
    ]);
    expect(names.filter(name => name.endsWith(".ktx2"))).toHaveLength(1);
    expect(packed.manifest.bundles.ui?.files.every(file => file.astc === undefined)).toBe(true);
    expect(packed.astcAtlas).toMatchObject([{ id: "ui/main-0", taken: true, worse: 0 }]);
  });

  it("puts the excepted pictures on a plain page and the others on main", async () => {
    const packed = await packOf(await game(', astcAtlas: { except: ["kit/star-*.png"] }'), {
      astcEncoder: fakeEncoder()
    });

    expect(pagesOf(packed.manifest)).toEqual([
      ["ui/fx-0", false],
      ["ui/main-0", true],
      ["ui/plain-0", false]
    ]);
    expect(["ui.a", "ui.b"].map(key => pageOf(packed.manifest, key))).toEqual([
      "ui/main-0",
      "ui/main-0"
    ]);
    expect(["ui.kit.star-1", "ui.kit.star-2"].map(key => pageOf(packed.manifest, key))).toEqual([
      "ui/plain-0",
      "ui/plain-0"
    ]);
    expect(JSON.stringify(packed.manifest)).not.toContain("astcPlain");
  });

  // Bug caught: a lone excepted picture is dropped, or falls back onto the compressed page.
  it("keeps a single excepted picture as a loose WebP", async () => {
    const packed = await packOf(await game(', astcAtlas: { except: ["kit/star-1.png"] }'), {
      astcEncoder: fakeEncoder()
    });
    const file = packed.manifest.bundles.ui?.files.find(entry => entry.key === "ui.kit.star-1");

    expect(file?.atlas).toBeUndefined();
    expect(file?.path).toMatch(/\.webp$/);
    expect(JSON.stringify(file)).not.toContain("astc");
  });

  it("follows the bundle into its @large", async () => {
    const packed = await packOf(
      await game(
        ', astcAtlas: { except: ["kit/**"] }, drawn: { "a.png": [10, 20], "b.png": [10, 20], "kit/*.png": [10, 20] }'
      ),
      { astcEncoder: fakeEncoder(), density: 2 }
    );

    expect(pagesOf(packed.manifest, "ui@large")).toEqual([
      ["ui@large/main-0", true],
      ["ui@large/plain-0", false]
    ]);
    expect(pageOf(packed.manifest, "ui.kit.star-1#large", "ui@large")).toBe("ui@large/plain-0");
  });

  // Bug caught: a web deploy without ASTC pays for the cells and the plain page.
  it("with --no-astc packs as if the option were absent, byte for byte", async () => {
    const off = await packOf(await game(', astcAtlas: { except: ["kit/**"] }'), { astc: false });
    const without = await packOf(await game(""), { astc: false });

    expect(off.manifest).toEqual(without.manifest);
    // readdir lists in no set order: the same files may come back in another order.
    const offFiles = await readdir(off.out, { recursive: true });
    const withoutFiles = await readdir(without.out, { recursive: true });

    expect(offFiles.toSorted()).toEqual(withoutFiles.toSorted());
  });

  // Bug caught: excepting a picture moves the limit of those that stay: the WebP they are compared with is laid out
  // again, or their blocks are.
  it("gives every other frame the same numbers, whatever is excepted", async () => {
    const all = await numbers(", astcAtlas: true");
    const some = await numbers(', astcAtlas: { except: ["kit/**"] }');

    expect([...all.keys()].toSorted()).toEqual(["ui.a", "ui.b", "ui.kit.star-1", "ui.kit.star-2"]);
    expect([...some.keys()].toSorted()).toEqual(["ui.a", "ui.b"]);
    for (const [key, value] of some) expect(value).toBe(all.get(key));
  });

  it("needs astcenc, and names the bundle", async () => {
    vi.stubEnv("PATH", "");

    await expect(packOf(await game(", astcAtlas: true"))).rejects.toThrow(
      '"astcAtlas" in bundle "ui" needs ARM astcenc.'
    );
  });

  it("reports the worse frames, and packs without a comparison over an encoder that cannot decode", async () => {
    const worse = await packOf(await game(", astcAtlas: true"), { astcEncoder: fakeEncoder(40) });
    const blind = await packOf(await game(", astcAtlas: true"), {
      astcEncoder: fakeEncoder(0, false)
    });

    expect(worse.astcAtlas).toMatchObject([{ id: "ui/main-0", taken: true, worse: 4 }]);
    expect(blind.astcAtlas).toMatchObject([{ id: "ui/main-0", taken: true, worse: 0 }]);
  });

  // Bug caught: a page of the bundle went out uncompressed and nobody is told.
  it("is checked: a main page without its KTX2 is a problem, and so is one with --no-astc", async () => {
    const packed = await packOf(await game(", astcAtlas: true"), { astcEncoder: fakeEncoder() });
    const broken = structuredClone(packed.manifest);

    for (const page of broken.bundles.ui?.pages ?? []) delete page.astc;

    expect(checkPacked(packed.scanned, packed.manifest, true)).toEqual([]);
    expect(checkPacked(packed.scanned, broken, true)).toEqual([
      'the page "ui/main-0" is of a bundle with astcAtlas, but the pack has no KTX2 for it.'
    ]);
    expect(checkPacked(packed.scanned, packed.manifest, false)).toEqual([
      'the page "ui/main-0" carries astc, but the pack runs with --no-astc.'
    ]);
  });

  // Bug caught: the plain pages made for the comparison are counted as pages replayed, or the compressed ones are not.
  it("counts the pages replayed from the cache: every page of a second pack", async () => {
    const root = await game(', astcAtlas: { except: ["kit/**"] }');
    const options = { astcEncoder: fakeEncoder(), cache: await temp() };
    const first = await packOf(root, options);
    const second = await packOf(root, options);

    expect([first.cacheHits, first.pages]).toEqual([0, 3]);
    expect([second.cacheHits, second.pages]).toEqual([3, 3]);
    expect(second.manifest).toEqual(first.manifest);
  });

  // Bug caught: the report of moku-game astc replaces the pack of the game.
  it("dry writes no file, and reports the same pages", async () => {
    const root = await game("");
    const what = { astcTry: { pages: "passing", edge: 0.97 } as const, astcEncoder: fakeEncoder() };
    const dry = await packOf(root, { ...what, dry: true });
    const wet = await packOf(root, what);

    expect(await readdir(dry.out)).toEqual([]);
    expect(dry.astcTry).toEqual(wet.astcTry);
    expect(dry.astcTry).toHaveLength(1);
  });

  // Bug caught: without the option a page id, a frame or a byte of the pack changes.
  it("changes nothing for a bundle without it", async () => {
    const packed = await packOf(await game(""), { astcEncoder: fakeEncoder() });

    expect(pagesOf(packed.manifest)).toEqual([
      ["ui/fx-0", false],
      ["ui/main-0", false]
    ]);
    expect(packed.astcAtlas).toEqual([]);
    expect(JSON.stringify(packed.scanned)).not.toContain("astc");
  });
});
