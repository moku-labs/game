/* eslint-disable unicorn/no-null -- a log line is JSON: what was not measured is null. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { blockBytes } from "../../ktx2";
import { writeKtx2 } from "../../scan/pack/ktx2";
import { bootTiers, loadBundle } from "../../tiers";
import { sourceOf } from "../../trace";
import type { AssetsIo, Manifest, Texture } from "../../types";
import { createMockAssets, type MockAssets, manifestOf } from "./mock-assets";

// ---------------------------------------------------------------------------
// Unit: the file lines of a bundle load in an agent build's performance log (F260). One `bundle` event with
// `action: "file"` per file the load fetches (an atlas slice fetches nothing), written when the file is ready, with its
// key, kind, bytes, fetch and decode time, where it came from and when it was asked for; the `load` line adds the
// files, bytes and time of the whole load; each texture is labelled with its key; the boot tier marks the page.
// ---------------------------------------------------------------------------

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** A bundle with an atlas page and its slice, a loose picture, a font of one page and a sound: five fetches. */
const mixedManifest: Manifest = {
  version: 2,
  bundles: {
    ui: {
      feature: "ui",
      tier: "scene",
      mb: 1,
      pages: [{ id: "ui/main-1", path: "ui/main-1.webp", width: 64, height: 64, mb: 0.016 }],
      files: [
        {
          key: "ui.icon",
          width: 16,
          height: 16,
          mb: 0.001,
          atlas: { page: "ui/main-1", x: 0, y: 0, width: 16, height: 16 }
        },
        { key: "ui.panel", path: "ui/panel.webp", width: 128, height: 128, mb: 0.063 },
        {
          key: "ui.body",
          path: "ui/body.fnt",
          kind: "font",
          width: 0,
          height: 0,
          mb: 0.125,
          pages: [{ path: "ui/body_0.png", width: 256, height: 128, mb: 0.125 }]
        },
        { key: "ui.click", path: "ui/click.mp3", kind: "audio", width: 0, height: 0, mb: 0.02 }
      ]
    }
  }
};

/** The page clock the test moves; `performance.now()` answers it. */
function stubClock(): { now: number } {
  const clock = { now: 100 };

  vi.spyOn(globalThis.performance, "now").mockImplementation(() => clock.now);

  return clock;
}

/** An agent build of the plugin over the fake io. */
function agentAssets(manifest: Manifest): MockAssets {
  vi.stubGlobal("__MOKU_GAME_AGENT__", true);

  return createMockAssets({ manifest });
}

/** The `bundle` events the monitor got, by action. */
function bundleEvents(mock: MockAssets, action: string): Record<string, unknown>[] {
  const event = vi.mocked(mock.renderer.api.monitor.event);

  return event.mock.calls
    .filter(([name, detail]) => name === "bundle" && detail?.action === action)
    .map(([, detail]) => ({ ...detail }));
}

describe("the file lines of a bundle load", () => {
  // Bug: a file is missing (or the slice gets a line it never fetched), a kind or key is wrong, the bytes are not the
  // body's, a decode is reported for a file nobody decodes, or the load line lacks its totals.
  it("writes one line per fetched file with its key, kind and bytes, and the totals on the load line", async () => {
    stubClock();
    const mock = agentAssets(mixedManifest);

    mock.io.texts.set("/ui/body.fnt", "info face=Body\n");
    mock.io.bodies.set("/ui/click.mp3", new ArrayBuffer(300));
    await mock.start();
    await loadBundle(mock.assetsCtx, "ui", undefined, "request");

    const files = bundleEvents(mock, "file").map(detail => [
      detail.key,
      detail.kind,
      detail.bytes,
      detail.decodeMs === null
    ]);

    // A Blob of the URL is what the fake serves for a picture: its length is the body size.
    expect(files.toSorted()).toEqual(
      [
        ["ui/main-1", "page", "/ui/main-1.webp".length, false],
        ["ui.panel", "image", "/ui/panel.webp".length, false],
        ["ui.body", "font", 15, true],
        ["ui.body", "image", "/ui/body_0.png".length, false],
        ["ui.click", "audio", 300, true]
      ].toSorted()
    );
    expect(bundleEvents(mock, "load")).toEqual([
      {
        bundle: "ui",
        action: "load",
        tier: "scene",
        mb: 1,
        reason: "request",
        files: 5,
        bytes: 15 + 300 + "/ui/main-1.webp/ui/panel.webp/ui/body_0.png".length,
        ms: 0,
        startT: 100
      }
    ]);
  });

  // Bug: the fetch time includes the decode (or not the body read), the decode time is not the decode and upload, or
  // the request time is the ready time.
  it("times the fetch to the body read and the decode to the texture, from the request", async () => {
    const clock = stubClock();
    const mock = agentAssets(
      manifestOf({ board: { feature: "board", tier: "scene", keys: ["board.cell"] } })
    );
    const io: AssetsIo = mock.io;
    const { fetch, decode } = io;

    io.fetch = async (url, init) => {
      clock.now += 5;

      return fetch(url, init);
    };
    io.decode = async blob => {
      clock.now += 3;

      return decode(blob);
    };
    await mock.start();
    clock.now = 1000;
    await loadBundle(mock.assetsCtx, "board", undefined, "request");

    expect(bundleEvents(mock, "file")).toEqual([
      {
        bundle: "board",
        action: "file",
        key: "board.cell",
        kind: "image",
        bytes: expect.any(Number),
        fetchMs: 5,
        decodeMs: 3,
        source: null,
        startT: 1000
      }
    ]);
    expect(bundleEvents(mock, "load")[0]).toMatchObject({ files: 1, ms: 8, startT: 1000 });
  });

  // Bug: a KTX2 is written as the picture it replaces, or its bytes are not the file's.
  it("writes a KTX2 as its own kind with the bytes of the file", async () => {
    stubClock();
    const manifest: Manifest = {
      version: 2,
      bundles: {
        ui: {
          feature: "ui",
          tier: "scene",
          mb: 1,
          files: [
            {
              key: "ui.card",
              path: "ui/card.webp",
              width: 8,
              height: 8,
              mb: 0.001,
              astc: { path: "ui/card.ktx2", mb: 0.001, width: 8, height: 8 }
            }
          ]
        }
      }
    };
    const mock = agentAssets(manifest);
    const file = writeKtx2({ width: 8, height: 8, levels: [new Uint8Array(blockBytes(8, 8))] });

    mock.io.bodies.set("/ui/card.ktx2", file.slice().buffer);
    Object.assign(mock.io, {
      compressed: () => true,
      createCompressedTexture: () => ({ id: "c1" }) as unknown as Texture
    });
    await mock.start();
    await loadBundle(mock.assetsCtx, "ui", undefined, "request");

    expect(bundleEvents(mock, "file")).toMatchObject([
      { key: "ui.card", kind: "ktx2", bytes: file.byteLength }
    ]);
  });

  // Bug: the upload records of the renderer cannot name an asset (no label), a page is named by its path, or a build
  // without the agent flag writes lines or touches the textures.
  it("labels each texture with its key in an agent build only, a page with its id", async () => {
    for (const agent of [false, true]) {
      vi.stubGlobal("__MOKU_GAME_AGENT__", agent);
      const mock = createMockAssets({ manifest: mixedManifest });
      const sources: { label: string }[] = [];
      const { createTexture } = mock.io;

      mock.io.createTexture = (image, options) => {
        const source = { label: "" };

        sources.push(source);

        return Object.assign(createTexture(image, options), { source });
      };
      await mock.start();
      await loadBundle(mock.assetsCtx, "ui", undefined, "request");

      expect(sources.map(source => source.label).toSorted()).toEqual(
        agent ? ["ui.body", "ui.panel", "ui/main-1"] : ["", "", ""]
      );
      expect(bundleEvents(mock, "file")).toHaveLength(agent ? 5 : 0);
    }
  });
});

describe("the file line of the manifest", () => {
  // Bug: the first fetch of a cold start, the manifest, is missing from the log, or poses as a bundle's file.
  it("writes the manifest as a json file of no bundle, timed to its parsed JSON", async () => {
    const clock = stubClock();
    vi.stubGlobal("__MOKU_GAME_AGENT__", true);
    const manifest = manifestOf({
      board: { feature: "board", tier: "scene", keys: ["board.cell"] }
    });
    const mock = createMockAssets({ manifest: "/assets/manifest.json" }, manifest);
    const { fetch } = mock.io;

    mock.io.fetch = async (url, init) => {
      clock.now += 12;

      return fetch(url, init);
    };
    await mock.start();

    expect(bundleEvents(mock, "file")[0]).toEqual({
      bundle: null,
      action: "file",
      key: "/assets/manifest.json",
      kind: "json",
      bytes: null,
      fetchMs: 12,
      decodeMs: null,
      source: null,
      startT: 100
    });
  });
});

describe("where a file came from", () => {
  // Bug: a cached file reads as fetched (or the reverse), or a file without timing gets a guess.
  it("reads the resource timing entry of the URL: cache, network, or null", () => {
    const entries: Record<string, Partial<PerformanceResourceTiming>> = {
      "http://game.test/a.webp": { transferSize: 0, decodedBodySize: 4096 },
      "http://game.test/b.webp": { transferSize: 4396, decodedBodySize: 4096 },
      "http://game.test/c.webp": { transferSize: 0, decodedBodySize: 0 }
    };

    vi.stubGlobal("location", { href: "http://game.test/index.html" });
    vi.spyOn(globalThis.performance, "getEntriesByName").mockImplementation(name => {
      const entry = entries[name];

      return entry === undefined ? [] : [entry as PerformanceEntry];
    });

    expect(["/a.webp", "/b.webp", "/c.webp", "/d.webp"].map(url => sourceOf(url))).toEqual([
      "cache",
      "network",
      null,
      null
    ]);
  });
});

describe("the end of the boot tier", () => {
  // Bug: the boot mark `boot:assets-ready` has no moment to read, comes before the boot bundles are in, or a release
  // page gets the mark.
  it("marks the page once the boot bundles are loaded, in an agent build only", async () => {
    const manifest = manifestOf({ boot: { feature: "ui", tier: "boot", keys: ["ui.logo"] } });
    const mark = vi.spyOn(globalThis.performance, "mark");

    for (const agent of [false, true]) {
      vi.stubGlobal("__MOKU_GAME_AGENT__", agent);
      const mock = createMockAssets({ manifest });
      let created = -1;

      mark.mockImplementation(() => {
        created = mock.io.created.length;

        return undefined as unknown as PerformanceMark;
      });
      await mock.start();
      await bootTiers(mock.assetsCtx);

      expect(created).toBe(agent ? 1 : -1);
    }

    expect(mark).toHaveBeenCalledWith("moku:assets-ready");
  });
});
