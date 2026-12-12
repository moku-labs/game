import { afterEach, describe, expect, it, vi } from "vitest";
import type { CompressedFile } from "../../../renderer/types";
import { createHandlers } from "../../handlers";
import { blockBytes } from "../../ktx2";
import { writeKtx2 } from "../../scan/pack/ktx2";
import type { AssetStamps, AssetsIo, CreateTextureOptions, Manifest, Texture } from "../../types";
import { createMockAssets, type FakeIo, type MockAssets } from "./mock-assets";

// ---------------------------------------------------------------------------
// T11 of change 2026-11-29-astc-large-art: which file a marked picture loads. The KTX2 when the io says the device
// has ASTC and can make a compressed texture, else the WebP; a KTX2 that is missing, refused or not made falls back
// to the WebP with one dev warning per key; an abort is no failure of the KTX2; the dev hot swap never reads one.
// ---------------------------------------------------------------------------

afterEach(() => {
  vi.unstubAllGlobals();
});

/** The WebP and the KTX2 of the marked card, and the WebP of the unmarked icon. */
const CARD_WEBP = "ui/ui.card-1111111111.webp";
const CARD_KTX2 = "ui/ui.card-2222222222.ktx2";
const HALL_WEBP = "ui/ui.hall-3333333333.webp";
const HALL_KTX2 = "ui/ui.hall-4444444444.ktx2";

/** The URL the fake io sees for a path of an inline manifest. */
const url = (path: string): string => `/${path}`;

/**
 * A packed manifest of the bundle `ui`: a marked card with mips (703×701, content 703×701), and a marked hall the pack
 * shrank from 1600×1200 to 600×450.
 *
 * @returns The manifest.
 */
function astcManifest(): Manifest {
  return {
    version: 2,
    bundles: {
      ui: {
        feature: "ui",
        tier: "scene",
        mb: 4,
        files: [
          {
            key: "ui.card",
            path: CARD_WEBP,
            width: 703,
            height: 701,
            mb: 2.507,
            mips: true,
            astc: { path: CARD_KTX2, mb: 0.631, width: 703, height: 701 }
          },
          {
            key: "ui.hall",
            path: HALL_WEBP,
            width: 1600,
            height: 1200,
            mb: 1.03,
            drawn: 200,
            astc: { path: HALL_KTX2, mb: 0.258, width: 600, height: 450 }
          }
        ]
      }
    }
  };
}

/**
 * Builds a KTX2 of zero blocks for a padded level 0, with the chain when asked.
 *
 * @param width - Padded width of level 0.
 * @param height - Padded height of level 0.
 * @param count - How many levels.
 * @returns The file, as the fake fetch answers it.
 */
function ktx2(width: number, height: number, count: number): ArrayBuffer {
  const levels = Array.from(
    { length: count },
    (_, level) =>
      new Uint8Array(blockBytes(Math.max(1, width >> level), Math.max(1, height >> level)))
  );

  const file = writeKtx2({ width, height, levels });
  const buffer = new ArrayBuffer(file.byteLength);

  new Uint8Array(buffer).set(file);

  return buffer;
}

/** What the harness records of the compressed textures. */
type Harness = {
  mock: MockAssets;
  io: FakeIo;
  compressed: ReturnType<typeof vi.fn<() => boolean>>;
  made: Array<{ file: CompressedFile; options: CreateTextureOptions | undefined }>;
};

/**
 * Builds the plugin over the fake io with the two ASTC members, unless a test leaves them out.
 *
 * @param options - How the device and the io behave.
 * @param options.device - Whether the device has ASTC; true by default.
 * @param options.members - False for an io without the two ASTC members.
 * @param options.throws - True when making a compressed texture throws.
 * @returns The plugin and what it recorded.
 */
function harness(options: { device?: boolean; members?: boolean; throws?: boolean } = {}): Harness {
  const made: Harness["made"] = [];
  const compressed = vi.fn(() => options.device ?? true);
  const mock = createMockAssets({ manifest: astcManifest() });
  const fake = mock.io;

  fake.bodies.set(url(CARD_KTX2), ktx2(704, 704, 10));
  fake.bodies.set(url(HALL_KTX2), ktx2(600, 452, 1));

  const members: Partial<AssetsIo> =
    options.members === false
      ? {}
      : {
          compressed,
          createCompressedTexture: (file, textureOptions) => {
            if (options.throws === true) throw new Error("the device refused the format");

            made.push({ file, options: textureOptions });

            return { id: `c${made.length}` } as unknown as Texture;
          }
        };

  Object.assign(fake, members);

  return { mock, io: fake, compressed, made };
}

/** The URLs a run fetched, without the manifest. */
function fetchedFiles(io: FakeIo): string[] {
  return io.fetched.filter(entry => entry.endsWith(".webp") || entry.endsWith(".ktx2"));
}

describe("T11: the load of a marked picture", () => {
  // Bug caught: the frame is the padded size (a seam of repeated pixels on the right and bottom edge), `mips` is
  // dropped (a minified card shimmers), or the shrunk hall answers 600×450 instead of its source size.
  it("loads the KTX2 on an ASTC device with the content frame, the chain and the source size", async () => {
    const { mock, io, made } = harness();

    await mock.start();
    await mock.api.load("ui");

    expect(fetchedFiles(io).toSorted()).toEqual([url(CARD_KTX2), url(HALL_KTX2)]);

    const card = made.find(entry => entry.file.width === 704);
    const hall = made.find(entry => entry.file.width === 600);

    expect(card?.file).toMatchObject({
      width: 704,
      height: 704,
      frameWidth: 703,
      frameHeight: 701
    });
    expect(card?.file.levels).toHaveLength(10);
    expect(card?.options).toMatchObject({ mips: true, size: { width: 703, height: 701 } });
    expect(hall?.file).toMatchObject({
      width: 600,
      height: 452,
      frameWidth: 600,
      frameHeight: 450
    });
    expect(hall?.options?.size).toEqual({ width: 1600, height: 1200 });
  });

  // Bug caught: a device without ASTC (WebGL, a desktop) fetches the KTX2 and cannot draw it, or an io written before
  // the change breaks.
  it("loads the WebP only when the device has no ASTC or the io has no members", async () => {
    for (const options of [{ device: false }, { members: false }]) {
      const { mock, io, made } = harness(options);

      await mock.start();
      await mock.api.load("ui");

      expect(fetchedFiles(io).toSorted()).toEqual([url(CARD_WEBP), url(HALL_WEBP)]);
      expect(made).toEqual([]);
      expect(io.created).toHaveLength(2);
    }
  });

  // Bug caught: the device is asked once per file (a GPU feature query per picture), or the answer of the last load
  // is kept after a device loss.
  it("asks the device once per started load", async () => {
    const { mock, compressed } = harness();

    await mock.start();
    await mock.api.load("ui");

    expect(compressed).toHaveBeenCalledTimes(1);
  });

  // Bug caught: a missing, broken or refused KTX2 fails the whole bundle, or warns on every load, or warns in a
  // release build.
  it("falls back to the WebP with one dev warning per key for a 404, a refused file and a throwing texture", async () => {
    vi.stubGlobal("__MOKU_GAME_DEV__", true);

    const missing = harness();

    missing.io.status.set(url(CARD_KTX2), 404);

    const broken = harness();

    broken.io.bodies.set(url(CARD_KTX2), new ArrayBuffer(8));

    const refusing = harness({ throws: true });

    for (const [{ mock, io }, reason] of [
      [missing, "404"],
      [broken, "ktx2: not a KTX 2.0 file"],
      [refusing, "the device refused the format"]
    ] as const) {
      await mock.start();
      await mock.api.load("ui");

      expect(fetchedFiles(io)).toContain(url(CARD_WEBP));
      expect(mock.api.texture("ui.card")).toBeDefined();
      expect(mock.log.warn).toHaveBeenCalledWith("assets:astc-fallback", {
        key: "ui.card",
        reason
      });

      mock.api.unload("ui");
      await mock.api.load("ui");

      // The second load of the same key falls back again, in silence.
      expect(
        vi
          .mocked(mock.log.warn)
          .mock.calls.filter(
            ([message, data]) =>
              message === "assets:astc-fallback" &&
              (data as { key?: string } | undefined)?.key === "ui.card"
          )
      ).toHaveLength(1);
    }
  });

  // Bug caught: a native asset server (Tauri on Android) answers a KTX2 with 200 and `text/html`; the content-type
  // guard took it for a missing file and every marked picture loaded as WebP, so ASTC was never used.
  it("loads a KTX2 served as text/html: no WebP fetch, no warning", async () => {
    vi.stubGlobal("__MOKU_GAME_DEV__", true);

    const { mock, io, made } = harness();

    io.contentTypes.set(url(CARD_KTX2), "text/html");
    io.contentTypes.set(url(HALL_KTX2), "text/html");
    await mock.start();
    await mock.api.load("ui");

    expect(fetchedFiles(io).toSorted()).toEqual([url(CARD_KTX2), url(HALL_KTX2)]);
    expect(made).toHaveLength(2);
    expect(mock.log.warn).not.toHaveBeenCalled();
  });

  // Bug caught: without the content-type guard on the KTX2, a dev server's index.html for the .ktx2 path reaches
  // Pixi, or breaks the bundle instead of falling back to the WebP.
  it("falls back to the WebP for an HTML page served for the .ktx2 path, with the reader's reason", async () => {
    vi.stubGlobal("__MOKU_GAME_DEV__", true);

    const { mock, io, made } = harness();
    const page = new TextEncoder().encode(`<!doctype html>${"<p>moku</p>".repeat(20)}`);

    io.contentTypes.set(url(CARD_KTX2), "text/html");
    io.bodies.set(url(CARD_KTX2), page.buffer as ArrayBuffer);
    await mock.start();
    await mock.api.load("ui");

    // The page never reaches the renderer: only the hall made a compressed texture.
    expect(made).toHaveLength(1);
    expect(made[0]?.file.width).toBe(600);
    expect(fetchedFiles(io)).toContain(url(CARD_WEBP));
    expect(io.created).toHaveLength(1);
    expect(mock.api.texture("ui.card")).toBe(io.created[0]);
    expect(mock.log.warn).toHaveBeenCalledTimes(1);
    expect(mock.log.warn).toHaveBeenCalledWith("assets:astc-fallback", {
      key: "ui.card",
      reason: "ktx2: not a KTX 2.0 file"
    });
  });

  // Bug caught: skipping the guard for every file would hand a dev server's index.html to the image decoder as a
  // WebP; the guard stays for everything but the KTX2.
  it("still counts a WebP served as text/html as missing", async () => {
    const { mock, io } = harness({ device: false });

    io.contentTypes.set(url(CARD_WEBP), "text/html");
    await mock.start();

    await expect(mock.api.load("ui")).rejects.toThrow(/failed at "ui\/ui\.card-1111111111\.webp"/);
  });

  // Bug caught: a release build logs the fallback, which only a developer can act on.
  it("falls back without a warning in a release build", async () => {
    vi.stubGlobal("__MOKU_GAME_DEV__", false);

    const { mock, io } = harness();

    io.status.set(url(CARD_KTX2), 404);
    await mock.start();
    await mock.api.load("ui");

    expect(fetchedFiles(io)).toContain(url(CARD_WEBP));
    expect(mock.log.warn).not.toHaveBeenCalled();
  });

  // Bug caught: an abort is taken for a broken KTX2, so a cancelled load fetches the WebP and warns.
  it("rethrows an abort: no WebP fetch, no warning", async () => {
    vi.stubGlobal("__MOKU_GAME_DEV__", true);

    const { mock, io } = harness();

    await mock.start();
    io.control.gated = true;

    const load = mock.api.load("ui");

    await vi.waitFor(() => expect(io.held.length).toBe(2));
    mock.api.unload("ui");

    await expect(load).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchedFiles(io).filter(entry => entry.endsWith(".webp"))).toEqual([]);
    expect(mock.log.warn).not.toHaveBeenCalled();
  });

  // Bug caught: the dev hot swap reloads a changed picture through its KTX2, which dev never writes.
  it("never reads a KTX2 in the dev hot swap", async () => {
    vi.stubGlobal("__MOKU_GAME_DEV__", true);

    const { mock, io } = harness();
    const stamp = "/game/.moku/assets-stamp.ts";
    const hook = createHandlers(mock.ctx, vi.fn())["ui:hot-swap"];
    const stamps = (changed: string[]): AssetStamps => ({
      files: Object.fromEntries(
        [CARD_WEBP, HALL_WEBP].map(path => [path, changed.includes(path) ? "200:2" : "100:1"])
      ),
      changed
    });

    await mock.start();
    await mock.api.load("ui");
    io.fetched.length = 0;
    hook({ file: stamp, module: { default: stamps([]) } });
    await mock.ctx.state.swapping;
    hook({ file: stamp, module: { default: stamps([CARD_WEBP]) } });
    await mock.ctx.state.swapping;

    expect(fetchedFiles(io)).toEqual([url(CARD_WEBP)]);
  });
});

describe("F273: what an ASTC bundle costs in the texture budget", () => {
  // Bug caught: the budget sums the manifest's nominal RGBA `mb` (4) for a bundle whose two pictures went up as KTX2
  // (0.631 + 0.258), so on an ASTC phone it evicts 3–6× too early; or a device without ASTC, or a KTX2 that fell back
  // to its WebP, is counted at the KTX2 size it never uploaded.
  // 4 − (2.507 − 0.631) − (1.03 − 0.258) on ASTC; the RGBA 4 without it, and when the KTX2 fell back to its WebP.
  it.each([
    { name: "the KTX2 on an ASTC device", options: {}, mb: 1.352 },
    { name: "the WebP on a device without ASTC", options: { device: false }, mb: 4 },
    { name: "the WebP a broken KTX2 fell back to", options: { throws: true }, mb: 4 }
  ])("counts each picture by the file the device uploaded: $name", async ({ options, mb }) => {
    const { mock } = harness(options);

    await mock.start();
    await mock.api.load("ui");

    const usage = mock.api.usage();

    expect(usage.textureMb).toBeCloseTo(mb, 6);
    expect(usage.bundles[0]?.mb).toBeCloseTo(mb, 6);
  });
});
