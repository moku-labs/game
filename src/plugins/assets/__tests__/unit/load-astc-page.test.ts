import { afterEach, describe, expect, it, vi } from "vitest";
import type { CompressedFile } from "../../../renderer/types";
import { unloadBundle } from "../../budget";
import { blockBytes } from "../../ktx2";
import { parseManifest } from "../../manifest";
import { emitManifest } from "../../scan/emit";
import { writeKtx2 } from "../../scan/pack/ktx2";
import type { AssetsIo, Manifest, Texture } from "../../types";
import { createMockAssets, type MockAssets } from "./mock-assets";

// ---------------------------------------------------------------------------
// Change 2026-12-02-f275-astc-atlas, part A: the load of an atlas page that also ships as KTX2. On a device with ASTC
// the page is the KTX2 and every frame is cut from it; without ASTC, or when the KTX2 does not load, it is the WebP.
// The unload frees the page, and `usage()` counts the block MB of a page loaded as KTX2.
// ---------------------------------------------------------------------------

afterEach(() => {
  vi.unstubAllGlobals();
});

const PAGE_WEBP = "ui/main-0-1111111111.webp";
const PAGE_KTX2 = "ui/main-0-2222222222.ktx2";
const url = (path: string): string => `/${path}`;

/**
 * A packed bundle of one 510×300 page (padded to 512×300) with a plain and a trimmed nine-less frame.
 *
 * @returns The manifest.
 */
function pageManifest(): Manifest {
  return {
    version: 2,
    bundles: {
      ui: {
        feature: "ui",
        tier: "scene",
        mb: 0.584,
        pages: [
          {
            id: "ui/main-0",
            path: PAGE_WEBP,
            width: 510,
            height: 300,
            mb: 0.584,
            astc: { path: PAGE_KTX2, mb: 0.146, width: 510, height: 300 }
          }
        ],
        files: [
          {
            key: "ui.coin",
            width: 64,
            height: 64,
            mb: 0,
            atlas: { page: "ui/main-0", x: 3, y: 5, width: 64, height: 64 }
          },
          {
            key: "ui.gear",
            width: 80,
            height: 90,
            mb: 0,
            atlas: {
              page: "ui/main-0",
              x: 71,
              y: 5,
              width: 60,
              height: 70,
              offsetX: 10,
              offsetY: 8,
              origWidth: 80,
              origHeight: 90
            }
          }
        ]
      }
    }
  };
}

type Made = { file: CompressedFile; texture: Texture };

/**
 * The plugin over the fake io, with the two ASTC members of a device.
 *
 * @param device - Whether the device draws ASTC.
 * @returns The plugin and the compressed textures made.
 */
function harness(device: boolean): { mock: MockAssets; made: Made[] } {
  const made: Made[] = [];
  const mock = createMockAssets({ manifest: pageManifest() });
  const file = writeKtx2({
    width: 512,
    height: 300,
    levels: [new Uint8Array(blockBytes(512, 300))]
  });
  const body = new ArrayBuffer(file.byteLength);

  new Uint8Array(body).set(file);
  mock.io.bodies.set(url(PAGE_KTX2), body);

  const members: Partial<AssetsIo> = {
    compressed: () => device,
    createCompressedTexture: compressed => {
      const texture = { id: `c${made.length}` } as unknown as Texture;

      made.push({ file: compressed, texture });

      return texture;
    }
  };

  Object.assign(mock.io, members);

  return { mock, made };
}

/** The page files a run fetched. */
const fetched = (mock: MockAssets): string[] =>
  mock.io.fetched.filter(entry => entry.endsWith(".webp") || entry.endsWith(".ktx2"));

describe("an atlas page with a KTX2", () => {
  // Bug caught: the page is loaded as RGBA, or both files are, and the memory the trial measures does not change.
  it("loads the KTX2 alone on an ASTC device and cuts every frame from it", async () => {
    const { mock, made } = harness(true);

    await mock.start();
    await mock.api.load("ui");

    expect(fetched(mock)).toEqual([url(PAGE_KTX2)]);
    expect(
      made.map(entry => [entry.file.width, entry.file.frameWidth, entry.file.frameHeight])
    ).toEqual([[512, 510, 300]]);
    expect(mock.io.sliced.map(slice => slice.page)).toEqual(["c0", "c0"]);
    expect(mock.io.created).toEqual([]);
  });

  it("loads the WebP on a device without ASTC", async () => {
    const { mock, made } = harness(false);

    await mock.start();
    await mock.api.load("ui");

    expect(fetched(mock)).toEqual([url(PAGE_WEBP)]);
    expect(made).toEqual([]);
  });

  // Bug caught: a missing KTX2 fails the whole bundle, or the fall back is counted at the block MB.
  it("falls back to the WebP with one warning, and counts its RGBA MB", async () => {
    vi.stubGlobal("__MOKU_GAME_DEV__", true);

    const { mock } = harness(true);

    mock.io.status.set(url(PAGE_KTX2), 404);
    await mock.start();
    await mock.api.load("ui");

    expect(fetched(mock)).toEqual([url(PAGE_KTX2), url(PAGE_WEBP)]);
    expect(
      vi
        .mocked(mock.log.warn)
        .mock.calls.filter(
          call =>
            call[0] === "assets:astc-fallback" &&
            (call[1] as { key?: string } | undefined)?.key === "ui/main-0"
        )
    ).toHaveLength(1);
    expect(mock.api.usage().textureMb).toBe(0.584);
  });

  // Bug caught: a truncated or foreign file that was fetched fails the bundle instead of falling back.
  it.each([
    ["a truncated file", (body: ArrayBuffer) => body.slice(0, body.byteLength - 1)],
    ["a file that is no KTX2", () => new ArrayBuffer(400)]
  ])("falls back to the WebP for %s", async (_name, broken) => {
    vi.stubGlobal("__MOKU_GAME_DEV__", true);

    const { mock } = harness(true);
    const whole = mock.io.bodies.get(url(PAGE_KTX2));

    mock.io.bodies.set(url(PAGE_KTX2), broken(whole ?? new ArrayBuffer(0)));
    await mock.start();
    await mock.api.load("ui");

    expect(mock.io.created).toHaveLength(1);
    expect(mock.api.isLoaded("ui")).toBe(true);
    expect(mock.api.usage().textureMb).toBe(0.584);
  });

  // Bug caught: the budget counts the RGBA size of a page the GPU holds at a quarter.
  it("counts the block MB of the page in usage()", async () => {
    const { mock } = harness(true);

    await mock.start();
    await mock.api.load("ui");

    expect(mock.api.usage().textureMb).toBeCloseTo(0.146, 6);
  });

  // Bug caught: the compressed page stays on the GPU after the bundle goes, or a reload reuses a destroyed one.
  it("frees the page on unload and loads a new one on the next load", async () => {
    const { mock, made } = harness(true);

    await mock.start();
    await mock.api.load("ui");
    unloadBundle(mock.assetsCtx, "ui", "request");

    expect(mock.io.destroyed).toContain(made[0]?.texture);
    expect(mock.api.usage().textureMb).toBe(0);

    await mock.api.load("ui");

    expect(made).toHaveLength(2);
    expect(mock.io.sliced.at(-1)?.page).toBe("c1");
  });
});

describe("the manifest of a page with a KTX2", () => {
  it("keeps the object through emit and parse", () => {
    const parsed = parseManifest(JSON.parse(emitManifest(pageManifest())));

    expect(parsed.bundles.ui?.pages).toEqual(pageManifest().bundles.ui?.pages);
  });

  // Bug caught: a page with a broken object loads nothing, or a pack without the option changes its bytes.
  it.each([
    ["no path", { mb: 1, width: 4, height: 4 }],
    ["a negative mb", { path: "a.ktx2", mb: -1, width: 4, height: 4 }],
    ["a half pixel", { path: "a.ktx2", mb: 1, width: 4.5, height: 4 }],
    ["a mark", true]
  ])("reads %s as absent", (_name, astc) => {
    const manifest = JSON.parse(emitManifest(pageManifest())) as {
      bundles: { ui: { pages: Array<Record<string, unknown>> } };
    };
    const page = manifest.bundles.ui.pages[0];

    if (page !== undefined) page.astc = astc;

    expect(parseManifest(manifest).bundles.ui?.pages?.[0]).not.toHaveProperty("astc");
  });

  it("writes no astc field for a page without one", () => {
    const manifest = pageManifest();
    const page = manifest.bundles.ui?.pages?.[0];

    delete page?.astc;

    expect(emitManifest(manifest)).not.toContain("astc");
  });
});
