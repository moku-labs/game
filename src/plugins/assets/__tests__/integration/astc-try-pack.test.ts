import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, describe, expect, it } from "vitest";
import { blockBytes, readKtx2 } from "../../ktx2";
import type { AstcEncoder } from "../../scan/pack/astc";
import type { Pixels } from "../../scan/pack/encode";
import { type PackResult, packAssets } from "../../scan/pack/pack";
import { scanAssets } from "../../scan/scan";
import type { AtlasPage } from "../../types";
import { makeTree, removeTree } from "../unit/scan-fixtures";

// ---------------------------------------------------------------------------
// Change 2026-12-02-f275-astc-atlas, part A: the pack of `--astc-try`, with a fake ASTC encoder that keeps what it
// encoded and adds a chosen error when it decodes. A named main page gets a KTX2 beside its WebP, nothing else of the
// pack changes; `passing` takes the pages whose frames stay under the limit; a page that cannot be tried is a problem.
// ---------------------------------------------------------------------------

const folders: string[] = [];

afterEach(async () => {
  await Promise.all(folders.splice(0).map(folder => removeTree(folder)));
});

/** A fake encoder: what it encoded, and how many encodes and decodes ran. */
type Fake = AstcEncoder & { seen: Pixels[]; decodes: number };

/**
 * Builds an encoder whose decode answers the encoded level with an error added to the pixels of a column range.
 *
 * @param error - What is added to every colour channel.
 * @param from - The first column the error goes to.
 * @returns The fake.
 */
function fakeEncoder(error = 0, from = 0): Fake {
  const seen: Pixels[] = [];
  const fake: Fake = {
    version: `fake ${error} ${from}`,
    seen,
    decodes: 0,
    encode: async level => {
      seen.push(level);

      return new Uint8Array(blockBytes(level.width, level.height));
    },
    decode: async (_blocks, width, height) => {
      fake.decodes += 1;

      const level = seen.findLast(entry => entry.width === width && entry.height === height);

      if (level === undefined) throw new Error("nothing encoded at this size");

      const data = Uint8Array.from(level.data);

      for (let at = 0; at < data.length; at += 4) {
        if ((at / 4) % width < from) continue;

        for (let channel = 0; channel < 3; channel += 1) {
          data[at + channel] = Math.min(255, (data[at + channel] ?? 0) + error);
        }
      }

      return { width, height, data };
    }
  };

  return fake;
}

/**
 * A 60×60 disc with a soft edge, of one colour.
 *
 * @param colour - RGB.
 * @returns The PNG.
 */
async function disc(colour: readonly [number, number, number]): Promise<Uint8Array> {
  const side = 60;
  const data = new Uint8Array(side * side * 4);

  for (let y = 0; y < side; y += 1) {
    for (let x = 0; x < side; x += 1) {
      const alpha = Math.max(0, Math.min(1, (29 - Math.hypot(x - 29.5, y - 29.5)) / 6));

      data.set([...colour, Math.round(alpha * 255)], (y * side + x) * 4);
    }
  }

  return new Uint8Array(
    await sharp(data, { raw: { width: side, height: side, channels: 4 } })
      .png()
      .toBuffer()
  );
}

/** A game with four discs in `ui` and two fx sparks. */
async function game(): Promise<string> {
  const root = await makeTree({
    "features/ui/assets/a.png": await disc([250, 40, 30]),
    "features/ui/assets/b.png": await disc([30, 200, 40]),
    "features/ui/assets/c.png": await disc([40, 60, 250]),
    "features/ui/assets/d.png": await disc([250, 220, 10]),
    "features/ui/assets/fx/spark-1.png": await disc([255, 255, 255]),
    "features/ui/assets/fx/spark-2.png": await disc([200, 200, 200])
  });

  folders.push(root);

  return root;
}

async function temp(): Promise<string> {
  const folder = await mkdtemp(path.join(tmpdir(), "moku-astc-try-"));

  folders.push(folder);

  return folder;
}

type Options = {
  astcTry?: { pages: "passing" | readonly string[]; edge: number };
  astcEncoder?: AstcEncoder;
  cache?: string;
};

async function packOf(root: string, options: Options = {}): Promise<PackResult & { out: string }> {
  const scratch = await temp();
  const out = await temp();
  const { manifest } = await scanAssets({
    root,
    manifest: path.join(scratch, "manifest.json"),
    keys: path.join(scratch, "assets.ts"),
    write: false
  });
  const result = await packAssets({
    root,
    manifest,
    out,
    manifestFile: path.join(out, "manifest.json"),
    cache: options.cache ?? false,
    astcTry: options.astcTry,
    astcEncoder: options.astcEncoder
  });

  return { ...result, out };
}

/** Every file of a folder under its path, without the manifest. */
async function filesOf(out: string): Promise<Map<string, string>> {
  const names = await readdir(out, { recursive: true, withFileTypes: true });
  const files = new Map<string, string>();

  for (const entry of names) {
    if (!entry.isFile() || entry.name === "manifest.json") continue;

    const full = path.join(entry.parentPath, entry.name);

    files.set(path.relative(out, full), Buffer.from(await readFile(full)).toString("base64"));
  }

  return files;
}

/** The names of the KTX2 files of a pack folder. */
async function ktx2Of(out: string): Promise<string[]> {
  const files = await filesOf(out);

  return [...files.keys()].filter(name => name.endsWith(".ktx2"));
}

/** One page of the bundle `ui`. */
function pageOf(result: PackResult, id: string): AtlasPage {
  const page = result.manifest.bundles.ui?.pages?.find(entry => entry.id === id);

  if (page === undefined) throw new Error(`no page "${id}"`);

  return page;
}

const frames = (result: PackResult) =>
  (result.manifest.bundles.ui?.files ?? []).map(({ atlas, ...file }) => ({
    ...file,
    page: atlas?.page,
    size: [atlas?.width, atlas?.height]
  }));

describe("--astc-try with a named page", () => {
  // Bug caught: the try changes a page it does not name, or leaves the plain page of the one it names behind.
  it("writes the named page in cells with a KTX2, and changes no other file", async () => {
    const root = await game();
    const plain = await packOf(root);
    const tried = await packOf(root, {
      astcTry: { pages: ["ui/main-0"], edge: 0.97 },
      astcEncoder: fakeEncoder()
    });
    const page = pageOf(tried, "ui/main-0");
    const before = await filesOf(plain.out);
    const after = await filesOf(tried.out);
    const fx = pageOf(plain, "ui/fx-0").path;

    expect(page.astc?.path).toMatch(/^ui\/main-0-[0-9a-f]{10}\.ktx2$/);
    expect([...after.keys()].toSorted()).toEqual([fx, page.path, page.astc?.path].toSorted());
    expect(after.get(fx)).toBe(before.get(fx));
    expect([page.width % 4, page.height % 4]).toEqual([0, 0]);

    // Every picture answers as before, from a page of the same id; only its place moved.
    expect(frames(tried)).toEqual(frames(plain));
    expect(
      tried.manifest.bundles.ui?.files
        .filter(file => file.atlas?.page === "ui/main-0")
        .every(file => (file.atlas?.x ?? 0) % 4 === 1 && (file.atlas?.y ?? 0) % 4 === 1)
    ).toBe(true);
  });

  it("without the option writes no KTX2 and no astc, and never asks an encoder", async () => {
    const encoder = fakeEncoder();
    const plain = await packOf(await game(), { astcEncoder: encoder });

    expect(await ktx2Of(plain.out)).toEqual([]);
    expect(JSON.stringify(plain.manifest)).not.toContain("astc");
    expect(encoder.seen).toEqual([]);
    expect(plain.astcTry).toEqual([]);
  });

  // Bug caught: the KTX2 is made from the lossy WebP, not padded, or with straight alpha.
  it("encodes the composed page, premultiplied, and names its block MB", async () => {
    const encoder = fakeEncoder();
    const tried = await packOf(await game(), {
      astcTry: { pages: ["ui/main-0"], edge: 0.97 },
      astcEncoder: encoder
    });
    const page = pageOf(tried, "ui/main-0");
    const [level] = encoder.seen;
    const file = readKtx2(
      new Uint8Array(await readFile(path.join(tried.out, page.astc?.path ?? "")))
    );

    expect([level?.width, level?.height]).toEqual([page.width, page.height]);
    expect([file.width, file.height]).toEqual([level?.width, level?.height]);
    expect(page.astc).toMatchObject({ width: page.width, height: page.height });
    expect(page.astc?.mb).toBeCloseTo(((level?.width ?? 0) * (level?.height ?? 0)) / 1_048_576, 3);

    // The centre of disc "a" is its exact source colour, and no channel is above its alpha anywhere.
    const frame = tried.manifest.bundles.ui?.files.find(entry => entry.key === "ui.a")?.atlas;
    const x = (frame?.x ?? 0) + Math.floor((frame?.width ?? 0) / 2);
    const y = (frame?.y ?? 0) + Math.floor((frame?.height ?? 0) / 2);
    const at = (y * (level?.width ?? 0) + x) * 4;

    expect([...(level?.data.subarray(at, at + 4) ?? [])]).toEqual([250, 40, 30, 255]);

    const data = level?.data ?? new Uint8Array();
    let above = 0;

    for (let pixel = 0; pixel < data.length; pixel += 4) {
      if (
        Math.max(data[pixel] ?? 0, data[pixel + 1] ?? 0, data[pixel + 2] ?? 0) >
        (data[pixel + 3] ?? 0)
      )
        above += 1;
    }

    expect(above).toBe(0);
  });

  // Bug caught: the second page of a split shares the id of the first, and its frames are cut from the wrong one.
  it("gives a page that takes two in cells the ids ui/main-0 and ui/main-0.1", async () => {
    const tree: Record<string, Uint8Array> = {};

    // 22 strips of 1010×183 fill one plain page (11 rows of 185); in cells a row is 188 high, and ten fit.
    for (let at = 0; at < 22; at += 1) {
      tree[`features/ui/assets/strip-${at}.png`] = new Uint8Array(
        await sharp({
          create: {
            width: 1010,
            height: 183,
            channels: 4,
            background: { r: at * 11, g: 80, b: 40, alpha: 1 }
          }
        })
          .png()
          .toBuffer()
      );
    }

    const root = await makeTree(tree);

    folders.push(root);

    const plain = await packOf(root);
    const tried = await packOf(root, {
      astcTry: { pages: ["ui/main-0"], edge: 0.97 },
      astcEncoder: fakeEncoder()
    });
    const pages = tried.manifest.bundles.ui?.pages ?? [];
    const count = (id: string): number =>
      (tried.manifest.bundles.ui?.files ?? []).filter(file => file.atlas?.page === id).length;

    expect(plain.pages).toBe(1);
    expect(pages.map(page => [page.id, page.astc !== undefined])).toEqual([
      ["ui/main-0", true],
      ["ui/main-0.1", true]
    ]);
    expect([count("ui/main-0"), count("ui/main-0.1")]).toEqual([20, 2]);
    expect(tried.astcTry).toMatchObject([{ id: "ui/main-0", pages: 2, frames: 22 }]);
  });

  // Bug caught: the limit forbids a named page, which the plan says it never does.
  it("takes a named page whatever its frames are, and reports the worse ones, worst first", async () => {
    const tried = await packOf(await game(), {
      astcTry: { pages: ["ui/main-0"], edge: 0.97 },
      astcEncoder: fakeEncoder(40)
    });
    const [row] = tried.astcTry ?? [];

    expect(row).toMatchObject({ id: "ui/main-0", taken: true, frames: 4, worse: 4 });

    const excess = (row?.worst ?? []).map(frame => frame.astc - frame.webp);

    expect(excess).toHaveLength(4);
    expect(excess).toEqual([...excess].toSorted((left, right) => right - left));
    expect(Math.min(...excess)).toBeGreaterThan(0.97);
  });

  it.each([
    [["ui/main-7"], /"--astc-try" names the page "ui\/main-7", which the pack does not write/],
    [["ui/fx-0"], /"ui\/fx-0" is an fx page: fx textures stay WebP/]
  ])("refuses %j", async (pages, message) => {
    await expect(
      packOf(await game(), { astcTry: { pages, edge: 0.97 }, astcEncoder: fakeEncoder() })
    ).rejects.toThrow(message);
  });
});

describe("--astc-try passing", () => {
  it("takes every main page without a worse frame, and no fx page", async () => {
    const tried = await packOf(await game(), {
      astcTry: { pages: "passing", edge: 0.97 },
      astcEncoder: fakeEncoder(0)
    });

    expect(tried.astcTry?.map(row => [row.id, row.taken])).toEqual([["ui/main-0", true]]);
    expect(pageOf(tried, "ui/main-0").astc).toBeDefined();
    expect(pageOf(tried, "ui/fx-0").astc).toBeUndefined();
  });

  // Bug caught: one bad frame among good ones is averaged away.
  it("leaves a page with one worse frame, and writes no file for it", async () => {
    const tried = await packOf(await game(), {
      astcTry: { pages: "passing", edge: 0.97 },
      astcEncoder: fakeEncoder(60, 64)
    });
    const [row] = tried.astcTry ?? [];

    expect(row?.taken).toBe(false);
    expect(row?.worse).toBeGreaterThan(0);
    expect(row?.worse).toBeLessThan(4);
    expect(pageOf(tried, "ui/main-0").astc).toBeUndefined();
    expect(await ktx2Of(tried.out)).toEqual([]);
  });

  it("takes the same page under a higher limit", async () => {
    const tried = await packOf(await game(), {
      astcTry: { pages: "passing", edge: 200 },
      astcEncoder: fakeEncoder(60, 64)
    });

    expect(tried.astcTry).toMatchObject([{ id: "ui/main-0", taken: true, worse: 0 }]);
  });
});

describe("--astc-try and the cache", () => {
  // Bug caught: the second pack encodes every page again, or the limit of the first pack sticks to the second.
  it("encodes and decodes nothing on a second pack, and judges the cached page by the new limit", async () => {
    const root = await game();
    const cache = await temp();
    const first = fakeEncoder(60, 64);
    const second = fakeEncoder(60, 64);

    await packOf(root, { astcTry: { pages: "passing", edge: 0.97 }, astcEncoder: first, cache });

    const tried = await packOf(root, {
      astcTry: { pages: "passing", edge: 200 },
      astcEncoder: second,
      cache
    });

    expect([first.seen.length, first.decodes]).toEqual([1, 1]);
    expect([second.seen.length, second.decodes]).toEqual([0, 0]);
    expect(tried.astcTry).toMatchObject([{ taken: true, worse: 0 }]);
  });
});
