import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";
import { textureMb } from "../../scan/image-size";
import type { PagePart } from "../../scan/pack/encode";
import { type PackResult, packAssets } from "../../scan/pack/pack";
import { scanAssets } from "../../scan/scan";
import type { Manifest, ManifestBundle, ManifestFile } from "../../types";
import { makeTree, removeTree } from "./scan-fixtures";

// ---------------------------------------------------------------------------
// The pack of a game that says how large its pictures are drawn (R1–R6): a
// picture with a drawn size goes onto its page, or into its loose WebP, at the
// target size, and its entry keeps answering the source size.
// ---------------------------------------------------------------------------

/** Every page `encoder.page` was asked to compose, with the parts it was given. */
const spy = vi.hoisted(() => ({ composed: [] as { parts: readonly PagePart[] }[] }));

vi.mock("../../scan/pack/encode", async importOriginal => {
  const original = await importOriginal<typeof import("../../scan/pack/encode")>();

  return {
    ...original,
    loadEncoder: async () => {
      const encoder = await original.loadEncoder();

      return {
        ...encoder,
        page: (width: number, height: number, parts: readonly PagePart[]) => {
          spy.composed.push({ parts });

          return encoder.page(width, height, parts);
        }
      };
    }
  };
});

const folders: string[] = [];

/** A colour of a drawn test image. */
type Colour = { r: number; g: number; b: number };

const BLUE: Colour = { r: 20, g: 40, b: 230 };
const GREY: Colour = { r: 120, g: 120, b: 120 };

/** Draws an opaque PNG of one colour. */
async function png(width: number, height: number, colour: Colour): Promise<Uint8Array> {
  const image = sharp({
    create: { width, height, channels: 4, background: { ...colour, alpha: 1 } }
  });

  return new Uint8Array(await image.png().toBuffer());
}

/** Draws a lossless WebP of one colour. */
async function webp(width: number, height: number, colour: Colour): Promise<Uint8Array> {
  const image = sharp({
    create: { width, height, channels: 4, background: { ...colour, alpha: 1 } }
  });

  return new Uint8Array(await image.webp({ lossless: true }).toBuffer());
}

/** A transparent `width × height` PNG with an opaque inset rectangle `margin` px in. */
async function margined(width: number, height: number, margin: number): Promise<Uint8Array> {
  const data = new Uint8Array(width * height * 4);

  for (let row = margin; row < height - margin; row += 1) {
    for (let column = margin; column < width - margin; column += 1) {
      data.set([(column * 7) % 256, (row * 13) % 256, 90, 255], (row * width + column) * 4);
    }
  }

  return new Uint8Array(
    await sharp(data, { raw: { width, height, channels: 4 } })
      .png()
      .toBuffer()
  );
}

/** A temp folder that the test run deletes. */
async function temp(): Promise<string> {
  const folder = await mkdtemp(path.join(tmpdir(), "moku-pack-drawn-"));

  folders.push(folder);

  return folder;
}

/** What one pack of a tree gave, with its folders. */
type Packed = PackResult & { root: string; out: string; source: Manifest };

/** Scans a tree without writing anything. */
async function scanOf(root: string): Promise<Manifest> {
  const scratch = await temp();
  const { manifest } = await scanAssets({
    root,
    manifest: path.join(scratch, "manifest.json"),
    keys: path.join(scratch, "assets.ts"),
    write: false
  });

  return manifest;
}

/** Packs the scan of a tree (or a manifest made from it) at a density, with a cache or none. */
async function packOf(
  root: string,
  density: number | undefined,
  options: { cache?: string | false; source?: Manifest } = {}
): Promise<Packed> {
  const source = options.source ?? (await scanOf(root));
  const out = await temp();
  const result = await packAssets({
    root,
    manifest: source,
    out,
    manifestFile: path.join(out, "manifest.json"),
    cache: options.cache ?? false,
    density
  });

  return { ...result, root, out, source };
}

/** Writes a tree and packs it at a density. */
async function packTree(
  files: Record<string, Uint8Array | string>,
  density: number | undefined
): Promise<Packed> {
  const root = await makeTree(files);

  folders.push(root);

  return await packOf(root, density);
}

/** The bundle `ui` of a manifest. */
function uiOf(manifest: Manifest): ManifestBundle {
  const bundle = manifest.bundles.ui;

  if (bundle === undefined) throw new Error('no bundle "ui"');

  return bundle;
}

/** The entry of a key of the bundle `ui`, or a failure that names it. */
function entryOf(manifest: Manifest, key: string): ManifestFile {
  const file = uiOf(manifest).files.find(entry => entry.key === key);

  if (file === undefined) throw new Error(`no file "${key}"`);

  return file;
}

/** Every file of a folder, by its POSIX path inside it, with its bytes in base64. */
async function snapshot(folder: string): Promise<Map<string, string>> {
  const files = new Map<string, string>();

  for (const entry of await readdir(folder, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;

    const absolute = path.join(entry.parentPath, entry.name);
    const relative = path.relative(folder, absolute).split(path.sep).join("/");

    files.set(relative, Buffer.from(await readFile(absolute)).toString("base64"));
  }

  return files;
}

/** A manifest with every `drawn` field taken off its files. */
function withoutDrawn(manifest: Manifest): Manifest {
  const bundles: Record<string, ManifestBundle> = {};

  for (const [name, bundle] of Object.entries(manifest.bundles)) {
    bundles[name] = {
      ...bundle,
      files: bundle.files.map(({ drawn: _drawn, ...file }) => file)
    };
  }

  return { ...manifest, bundles };
}

afterEach(async () => {
  spy.composed.length = 0;
  for (const folder of folders.splice(0)) {
    await removeTree(folder).catch(() => rm(folder, { recursive: true, force: true }));
  }
});

describe("packAssets of a shrunk atlas member (R3, R6)", () => {
  it("cuts with a margin of ceil(1/s) source px, resizes the cut and keeps the source size of what it holds", async () => {
    // Bug caught: a frame without sourceWidth is drawn at the shrunk size; a margin of 1 source px
    // leaves less than an atlas px between the content and the frame's edge; a shrunk member that
    // loses `drawn` cannot be checked in dev.
    // 40×30 with content at 10..29 × 10..19, drawn 20 at density 1: s = 0.5, margin 2, cut 24×14
    // at (8, 8), frame 12×7. The content starts 2 source px, one atlas px, inside every edge.
    const { manifest } = await packTree(
      {
        "features/ui/assets/icon{max=20}.png": await margined(40, 30, 10),
        "features/ui/assets/other.png": await png(20, 20, BLUE)
      },
      1
    );
    const icon = entryOf(manifest, "ui.icon");

    expect(icon).toMatchObject({ key: "ui.icon", width: 40, height: 30, mb: 0, drawn: 20 });
    expect(icon.atlas).toMatchObject({
      width: 12,
      height: 7,
      offsetX: 8,
      offsetY: 8,
      origWidth: 40,
      origHeight: 30,
      sourceWidth: 24,
      sourceHeight: 14
    });
    expect(entryOf(manifest, "ui.other").atlas).not.toHaveProperty("sourceWidth");
  });

  it("puts the resized pixels on the page: a faint outer ring and an opaque inside", async () => {
    // Bug caught: the page gets the cut at its source size, or a resize that drops the margin.
    await packTree(
      {
        "features/ui/assets/icon{max=20}.png": await margined(40, 30, 10),
        "features/ui/assets/other.png": await png(20, 20, BLUE)
      },
      1
    );

    const part = spy.composed[0]?.parts.find(entry => entry.pixels.width === 12);
    const pixels = part?.pixels;
    const alphaAt = (x: number, y: number): number =>
      pixels?.data[(y * (pixels.width ?? 0) + x) * 4 + 3] ?? -1;

    expect(pixels).toMatchObject({ width: 12, height: 7 });
    // lanczos3 spreads the content into the ring of the margin: measured 14/255 there.
    expect(Math.max(alphaAt(0, 3), alphaAt(11, 3), alphaAt(6, 0), alphaAt(6, 6))).toBeLessThan(32);
    // Its ringing leaves the inside a little below 255 here and there: measured 253.
    expect(alphaAt(6, 3)).toBeGreaterThan(240);
  });

  it("resizes a nine-slice whole: no trim, the source size as what it holds, nine unchanged", async () => {
    // Bug caught: a trimmed nine-slice loses its borders; borders scaled to the frame break Pixi's
    // ratios of the source-sized orig.
    const { manifest } = await packTree(
      {
        "features/ui/assets/panel{nine=8}{max=32}.png": await margined(64, 64, 10),
        "features/ui/assets/other.png": await png(20, 20, BLUE)
      },
      1
    );
    const panel = entryOf(manifest, "ui.panel");

    expect(panel.nine).toEqual({ left: 8, top: 8, right: 8, bottom: 8 });
    expect(panel.atlas).toMatchObject({ width: 32, height: 32, sourceWidth: 64, sourceHeight: 64 });
    expect(Object.keys(panel.atlas ?? {})).toEqual([
      "page",
      "x",
      "y",
      "width",
      "height",
      "sourceWidth",
      "sourceHeight"
    ]);
  });

  it("groups a picture by its target size: a 1600×1200 background shrunk to 600×450 lands on a page", async () => {
    // Bug caught: the groups read the source size and keep the background a loose file (R4).
    const result = await packTree(
      {
        "features/ui/assets/bg{max=200}.png": await png(1600, 1200, GREY),
        "features/ui/assets/other.png": await png(20, 20, BLUE)
      },
      3
    );

    expect(entryOf(result.manifest, "ui.bg").atlas).toMatchObject({
      page: "ui/main-0",
      width: 600,
      height: 450,
      sourceWidth: 1600,
      sourceHeight: 1200
    });
    expect(result.loose).toBe(0);
  });

  it("gives two identical shrunk pictures one frame, each with its own source size", async () => {
    // Bug caught: the frame of a repeat is written without sourceWidth, and the repeat draws small.
    const same = await margined(40, 30, 10);
    const { manifest } = await packTree(
      {
        "features/ui/assets/a{max=20}.png": same,
        "features/ui/assets/b{max=20}.png": same,
        "features/ui/assets/c.png": await png(20, 20, BLUE)
      },
      1
    );
    const a = entryOf(manifest, "ui.a").atlas;
    const b = entryOf(manifest, "ui.b").atlas;

    expect(b).toEqual(a);
    expect(b).toMatchObject({ width: 12, height: 7, sourceWidth: 24, sourceHeight: 14 });
    expect(spy.composed[0]?.parts).toHaveLength(2);
  });
});

describe("packAssets of a shrunk loose texture (R5)", () => {
  it("writes a mipmapped picture at its target size, costs it there and keeps the source size", async () => {
    // Bug caught: the loose file is written at its source size, or its mb counts the source chain.
    const result = await packTree(
      {
        "features/ui/assets.ts":
          'export const a = { kind: "bundles", map: { ui: { tier: "core", mipmaps: ["cup*"] } } };\n',
        "features/ui/assets/cup{max=100}.png": await png(400, 200, GREY)
      },
      1
    );
    const cup = entryOf(result.manifest, "ui.cup");
    const written = await sharp(path.join(result.out, cup.path ?? "")).metadata();

    expect(cup).toMatchObject({
      width: 400,
      height: 200,
      mips: true,
      mb: textureMb(100, 50, true)
    });
    expect({ width: written.width, height: written.height }).toEqual({ width: 100, height: 50 });
  });

  it("encodes a shrunk WebP source again at its target size instead of copying it", async () => {
    // Bug caught: a WebP is copied byte for byte at its full size because it already is a WebP.
    const result = await packTree(
      { "features/ui/assets/sky{max=1000}.webp": await webp(2000, 40, GREY) },
      1
    );
    const sky = entryOf(result.manifest, "ui.sky");
    const written = await sharp(path.join(result.out, sky.path ?? "")).metadata();

    expect(sky).toMatchObject({ width: 2000, height: 40, mb: textureMb(1000, 20) });
    expect(sky.path).toMatch(/^ui\/ui\.sky-[0-9a-f]{10}\.webp$/);
    expect({ width: written.width, height: written.height }).toEqual({ width: 1000, height: 20 });
  });
});

/** A tree with a page, a trimmed picture and two loose ones; `tag` goes into the drawn names. */
async function sizedTree(tag: (max: number) => string): Promise<string> {
  const root = await makeTree({
    "features/ui/assets/a.png": await png(20, 20, BLUE),
    [`features/ui/assets/icon${tag(30)}.png`]: await margined(40, 30, 10),
    [`features/ui/assets/big${tag(900)}.png`]: await png(1019, 8, GREY),
    [`features/ui/assets/bg${tag(900)}.webp`]: await webp(1019, 20, GREY)
  });

  folders.push(root);

  return root;
}

describe("packAssets without a shrink (R1, T8)", () => {
  it("writes the same pages and loose files with drawn sizes and no density as with no drawn sizes", async () => {
    // Bug caught: a drawn size changes the pack of a game that set no density.
    const sized = await packOf(await sizedTree(max => `{max=${max}}`), undefined);
    const plain = await packOf(await sizedTree(() => ""), undefined);
    const sizedFiles = await snapshot(sized.out);
    const plainFiles = await snapshot(plain.out);

    sizedFiles.delete("manifest.json");
    plainFiles.delete("manifest.json");

    expect(sizedFiles).toEqual(plainFiles);
    expect(withoutDrawn(sized.manifest)).toEqual(plain.manifest);
    expect(entryOf(sized.manifest, "ui.icon").drawn).toBe(30);
  });

  it("writes the same bytes, manifest included, with a density and no drawn size as with none", async () => {
    // Bug caught: the density alone changes the pack, or the cut margin of an unshrunk picture.
    const root = await sizedTree(() => "");
    const dense = await packOf(root, 3);
    const none = await packOf(root, undefined);

    expect(await snapshot(dense.out)).toEqual(await snapshot(none.out));
    expect(dense.shrunk).toBe(0);
    expect(dense.savedMb).toBe(0);
  });
});

/** The scan of the tree with the line's drawn size set to the value given. */
function lineDrawn(source: Manifest, drawn: number): Manifest {
  const ui = uiOf(source);

  return {
    ...source,
    bundles: {
      ui: {
        ...ui,
        files: ui.files.map(file => (file.key === "ui.line" ? { ...file, drawn } : file))
      }
    }
  };
}

describe("packAssets cache of a shrunk group (R1, T9)", () => {
  it("misses on another scale whose target rounds the same, and hits on the same scale", async () => {
    // Bug caught: a cache keyed by the target replays a group cut at another scale.
    const root = await makeTree({
      "features/ui/assets/line.png": await png(1000, 10, GREY),
      "features/ui/assets/dot.png": await png(8, 8, BLUE)
    });

    folders.push(root);

    const cache = await temp();
    const scanned = await scanOf(root);
    // 1000 px at density 1: 95.1 → s 0.0951, 94.9 → s 0.0949; both targets are 95×1.
    const first = await packOf(root, 1, { cache, source: lineDrawn(scanned, 95.1) });
    const other = await packOf(root, 1, { cache, source: lineDrawn(scanned, 94.9) });
    const again = await packOf(root, 1, { cache, source: lineDrawn(scanned, 94.9) });

    expect(entryOf(first.manifest, "ui.line").atlas).toMatchObject({ width: 95, height: 1 });
    expect(entryOf(other.manifest, "ui.line").atlas).toMatchObject({ width: 95, height: 1 });
    expect(first.cacheHits).toBe(0);
    expect(other.cacheHits).toBe(0);
    expect(again.cacheHits).toBe(1);
    expect(again.manifest).toEqual(other.manifest);
  });
});

describe("packAssets summary of a shrink (R5b)", () => {
  it("counts the shrunk textures and the decoded megabytes they no longer cost", async () => {
    // Bug caught: the summary counts every texture, or the page area instead of the textures.
    const result = await packTree(
      {
        "features/ui/assets/bg{max=200}.png": await png(1600, 1200, GREY),
        "features/ui/assets/small{max=10}.png": await png(40, 40, BLUE),
        "features/ui/assets/plain.png": await png(20, 20, BLUE)
      },
      3
    );
    const saved =
      textureMb(1600, 1200) - textureMb(600, 450) + (textureMb(40, 40) - textureMb(30, 30));

    expect(result.shrunk).toBe(2);
    expect(result.savedMb).toBe(Math.round(saved * 1000) / 1000);
    expect(result.savedMb).toBeGreaterThan(6);
  });
});
