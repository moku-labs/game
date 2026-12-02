import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { lookupTexture } from "../../api";
import { enforceBudget, releaseLeftBundles, releaseSceneSwitched } from "../../budget";
import { parseManifest, sliceOptionsOf, textureOptionsOf } from "../../manifest";
import { packAssets } from "../../scan/pack/pack";
import { scanAssets } from "../../scan/scan";
import type { Manifest, ManifestFile } from "../../types";
import { createMockAssets, graphOf } from "./mock-assets";
import { makeTree, removeTree } from "./scan-fixtures";

// ---------------------------------------------------------------------------
// Change 2026-11-30-two-sizes, stage 2 (R5, the `pair` part of R6): the assets runtime of a picture with two drawn
// sizes. One `<key>#large` index in dev and packed, a quiet miss of a large copy that loads nothing, the dev warning
// once per `<bundle>@large` nobody named, the release of `<bundle>@large` that its feature on the stack never holds,
// and the `pair` texture option in dev and release builds.
// ---------------------------------------------------------------------------

/** The dev warning of a large copy whose `@large` bundle nobody named (R5). */
const LARGE_WARNING =
  "assets: a large copy is wanted but board@large is not loaded — name it in the window's bundles";

/**
 * Builds one dev entry of an item drawn 42 units on the board and 128 in its window.
 *
 * @param name - The item's name under `items/`.
 * @returns The file entry.
 */
function item(name: string): ManifestFile {
  return {
    key: `board.items.${name}`,
    path: `features/board/assets/items/${name}.png`,
    width: 192,
    height: 192,
    mb: 0.141,
    drawn: 42,
    drawnLarge: 128
  };
}

/** A dev (v1) manifest as the scan writes it for two paired items: `board@large` holds no file. */
const devManifest: Manifest = {
  version: 1,
  bundles: {
    board: { feature: "board", tier: "scene", mb: 0.282, files: [item("bow"), item("cup")] },
    "board@large": { feature: "board", tier: "lazy", release: "leave", mb: 0, files: [] }
  }
};

/**
 * Starts the mock plugin over the dev manifest of two paired items.
 *
 * @returns The started mock.
 */
async function startDev() {
  const mock = createMockAssets({ manifest: devManifest });

  await mock.start();

  return mock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("T9: a miss of a large copy (R5)", () => {
  // Bug caught: a board view that asks for `k#large` starts loading `board@large` (every large copy in memory while
  // only the board shows), arms the F184 hold so the budget can never take it, or warns once per key.
  it("answers undefined, loads nothing, leaves the hold alone and warns once per bundle in a dev build", async () => {
    vi.stubGlobal("__MOKU_GAME_DEV__", true);

    const mock = await startDev();

    mock.ctx.state.budgetUnloaded.add("board@large");

    expect(lookupTexture(mock.assetsCtx, "board.items.bow#large")).toBeUndefined();
    expect(lookupTexture(mock.assetsCtx, "board.items.bow#large")).toBeUndefined();
    expect(lookupTexture(mock.assetsCtx, "board.items.cup#large")).toBeUndefined();

    expect(mock.ctx.state.records.has("board@large")).toBe(false);
    expect(mock.ctx.state.reloadHeld.size).toBe(0);
    expect(mock.ctx.state.warned.size).toBe(0);
    expect(mock.log.warn).toHaveBeenCalledTimes(1);
    expect(mock.log.warn).toHaveBeenCalledWith(LARGE_WARNING, { bundle: "board@large" });
  });

  // Bug caught: the dev warning ships in a release build, or the release build loads on a miss after all.
  it("warns nothing and loads nothing in a release build", async () => {
    const mock = await startDev();

    expect(lookupTexture(mock.assetsCtx, "board.items.bow#large")).toBeUndefined();

    expect(mock.ctx.state.records.has("board@large")).toBe(false);
    expect(mock.log.warn).not.toHaveBeenCalled();
  });

  // Bug caught: dev serves the sources, so a loaded dev `board@large` holds no texture; warning there would tell a
  // game that named the bundle to name it.
  it("is silent for a dev board@large that is loaded and holds no texture", async () => {
    vi.stubGlobal("__MOKU_GAME_DEV__", true);

    const mock = await startDev();

    await mock.api.load("board@large");

    expect(lookupTexture(mock.assetsCtx, "board.items.bow#large")).toBeUndefined();
    expect(mock.log.warn).not.toHaveBeenCalled();
  });

  // Bug caught: the window that named board@large warns in its first frames, while the load it started runs.
  it("is silent while board@large loads, and starts no second load", async () => {
    vi.stubGlobal("__MOKU_GAME_DEV__", true);

    const mock = createMockAssets({
      manifest: {
        version: 1,
        bundles: {
          board: devManifest.bundles.board as Manifest["bundles"][string],
          "board@large": {
            feature: "board",
            tier: "lazy",
            release: "leave",
            mb: 0.141,
            files: [{ ...item("bow"), key: "board.items.bow#large", drawn: 128 }]
          }
        }
      }
    });

    await mock.start();
    mock.io.control.gated = true;

    const loading = mock.api.load("board@large");

    expect(lookupTexture(mock.assetsCtx, "board.items.bow#large")).toBeUndefined();
    expect(mock.io.held).toHaveLength(1);
    expect(mock.log.warn).not.toHaveBeenCalled();

    mock.io.releaseAll();
    await loading;

    expect(lookupTexture(mock.assetsCtx, "board.items.bow#large")).toBeDefined();
  });
});

/**
 * Starts the mock plugin over a manifest whose `board@large` lists the bow's large copy, as a pack writes it.
 *
 * @returns The started mock.
 */
async function startPackedLarge() {
  const mock = createMockAssets({
    manifest: {
      version: 1,
      bundles: {
        board: devManifest.bundles.board as Manifest["bundles"][string],
        "board@large": {
          feature: "board",
          tier: "lazy",
          release: "leave",
          mb: 0.141,
          files: [{ ...item("bow"), key: "board.items.bow#large", drawn: 128 }]
        }
      }
    }
  });

  await mock.start();

  return mock;
}

describe("F262: a key whose base bundle is not loaded answers its large copy", () => {
  // Bug caught: a window that names only board@large draws nothing large until the base bundle loads too, and the
  // miss loads the base bundle, so the window holds the small pages beside the large ones.
  it("answers the large texture and loads no base bundle while only board@large is loaded", async () => {
    const mock = await startPackedLarge();

    await mock.api.load("board@large");

    const large = lookupTexture(mock.assetsCtx, "board.items.bow#large");

    expect(large).toBeDefined();
    expect(lookupTexture(mock.assetsCtx, "board.items.bow")).toBe(large);
    expect(mock.ctx.state.records.has("board")).toBe(false);
  });

  // Bug caught: the first frames of the window, while board@large still loads, start the base bundle's load.
  it("answers undefined and loads no base bundle while board@large loads", async () => {
    const mock = await startPackedLarge();

    mock.io.control.gated = true;

    const loading = mock.api.load("board@large");

    expect(lookupTexture(mock.assetsCtx, "board.items.bow")).toBeUndefined();
    expect(mock.ctx.state.records.has("board")).toBe(false);

    mock.io.releaseAll();
    await loading;
  });

  // Bug caught: a dev board@large, which holds no texture, keeps a key from ever loading its base bundle.
  it("loads the base bundle when board@large holds no texture of the key", async () => {
    const mock = await startDev();

    await mock.api.load("board@large");

    expect(lookupTexture(mock.assetsCtx, "board.items.bow")).toBeUndefined();
    expect(mock.ctx.state.records.get("board")?.status).toBe("loading");
  });

  // Bug caught: a view that waited for the key while board@large loaded is never told the key answers now, or a view
  // drawing the large copy under its own key keeps a freed texture after board@large goes.
  it("tells the renderer about the base keys when board@large loads and when it goes", async () => {
    const mock = await startPackedLarge();

    await mock.api.load("board@large");

    expect(mock.renderer.invalidated).toContainEqual(["board.items.bow", "board.items.cup"]);

    mock.renderer.invalidated.length = 0;
    mock.api.unload("board@large");

    expect(mock.renderer.invalidated).toContainEqual(["board.items.bow", "board.items.cup"]);
  });

  // Bug caught: the leave release frees board@large under a window view that draws it through the item's own key.
  it("keeps board@large while a view draws the large copy through its own key", async () => {
    const mock = await startPackedLarge();

    await mock.api.load("board@large");
    mock.renderer.drawn = new Set(["board.items.bow"]);
    releaseLeftBundles(mock.assetsCtx);

    expect(mock.api.isLoaded("board@large")).toBe(true);
  });

  // Bug caught: the stand-in hold outlives the base bundle's load, so a board view of the small copy holds board@large.
  it("lets board@large go when the base bundle is loaded and only small copies are drawn", async () => {
    const mock = await startPackedLarge();

    await mock.api.load("board@large");
    await mock.api.load("board");
    mock.renderer.drawn = new Set(["board.items.bow"]);
    releaseLeftBundles(mock.assetsCtx);

    expect(mock.api.isLoaded("board@large")).toBe(false);
  });

  // Bug caught (F266 with F262): a switch asks only for views of `<key>#large`, so the window's large copy, drawn
  // through its own key, is destroyed under the leaving scene.
  it("keeps board@large at a switch while a view draws the large copy through its own key", async () => {
    const mock = await startPackedLarge();

    await mock.api.load("board@large");
    mock.ctx.state.sceneNamed = ["board@large"];
    mock.renderer.drawn = new Set(["board.items.bow"]);
    releaseSceneSwitched(mock.assetsCtx);

    expect(mock.api.isLoaded("board@large")).toBe(true);

    // Nothing draws it any more: the switch lets it go.
    mock.renderer.drawn = new Set();
    releaseSceneSwitched(mock.assetsCtx);

    expect(mock.api.isLoaded("board@large")).toBe(false);
  });

  // Bug caught (F266 with F262): particles that ask the base key are answered the large copy, only the base bundle is
  // marked, and the switch destroys the large one under them.
  it("keeps board@large at a switch once app.assets.texture answered its large copy", async () => {
    const mock = await startPackedLarge();

    await mock.api.load("board@large");
    expect(mock.api.texture("board.items.bow")).toBeDefined();
    mock.ctx.state.sceneNamed = ["board@large"];
    releaseSceneSwitched(mock.assetsCtx);

    expect(mock.api.isLoaded("board@large")).toBe(true);
  });

  // Bug caught: every ask of a small copy marks the large bundle too, and no switch ever lets it go early.
  it("lets board@large go at a switch when app.assets.texture answered the small copy", async () => {
    const mock = await startPackedLarge();

    await mock.api.load("board@large");
    await mock.api.load("board");
    mock.api.texture("board.items.bow");
    mock.ctx.state.sceneNamed = ["board@large"];
    releaseSceneSwitched(mock.assetsCtx);

    expect(mock.api.isLoaded("board@large")).toBe(false);
  });

  // Bug caught: a loaded base bundle stops answering its small copy once board@large is loaded too.
  it("answers the small copy once the base bundle is loaded", async () => {
    const mock = await startPackedLarge();

    await mock.api.load("board@large");
    await mock.api.load("board");

    const small = lookupTexture(mock.assetsCtx, "board.items.bow");

    expect(small).toBeDefined();
    expect(small).not.toBe(lookupTexture(mock.assetsCtx, "board.items.bow#large"));
  });
});

/**
 * Starts the dev plugin with the board feature on the flow stack and both bundles loaded.
 *
 * @returns The started mock.
 */
async function startOnBoard() {
  const mock = await startDev();

  mock.flow.graph = graphOf({ main: { board: { owner: "board", scene: "board", rest: true } } });
  mock.flow.stack = [{ flow: "main", node: "board", input: 0 }];
  await mock.api.load("board");
  await mock.api.load("board@large");

  return mock;
}

describe("T10 (stage 2): the release of board@large (R5)", () => {
  // Bug caught: the feature "board" on the stack holds its `board@large` (whole-life hold), so every large copy stays
  // in memory under the board once a window opened.
  it("lets board@large go at the rest once no view wants a large copy, the board feature on the stack", async () => {
    const mock = await startOnBoard();

    // The board items draw their small copies; the window that drew the bow's large copy closed.
    mock.renderer.drawn = new Set(["board.items.bow", "board.items.cup"]);
    releaseLeftBundles(mock.assetsCtx);

    expect(mock.api.isLoaded("board@large")).toBe(false);
    expect(mock.api.isLoaded("board")).toBe(true);
    expect(mock.emitted.at(-1)).toEqual({
      name: "assets:bundle-unloaded",
      payload: {
        bundle: "board@large",
        tier: "lazy",
        mb: 0,
        reason: "leave",
        keys: ["board.items.bow#large", "board.items.cup#large"]
      }
    });
  });

  // Bug caught: the dev index has no `#large` keys, so `used()` is asked about none and the window's large copy is
  // released (or a budget victim) under the open window.
  it("keeps board@large while a window draws a large copy, also against a budget pass over budget", async () => {
    const mock = await startOnBoard();

    mock.renderer.drawn = new Set(["board.items.bow", "board.items.cup", "board.items.bow#large"]);
    releaseLeftBundles(mock.assetsCtx);

    expect(mock.api.isLoaded("board@large")).toBe(true);

    mock.config.textureBudgetMb = 0;
    enforceBudget(mock.assetsCtx);

    expect(mock.api.isLoaded("board@large")).toBe(true);
  });
});

describe("the release of a board@large whose owner stays on the budget", () => {
  // Bug caught (0.15.197, the pairs lane): every `@large` left on the leave rule, so a window opened again over a
  // budget bundle was cold, with its dim and its loader, though its small copies stayed.
  it("keeps board@large through a close and the rest after it, as its owner", async () => {
    const mock = createMockAssets({
      manifest: {
        version: 1,
        bundles: {
          board: { feature: "board", tier: "scene", mb: 0.282, files: [item("bow"), item("cup")] },
          "board@large": { feature: "board", tier: "lazy", mb: 0, files: [] }
        }
      }
    });

    await mock.start();
    mock.flow.graph = graphOf({ main: { board: { owner: "board", scene: "board", rest: true } } });
    mock.flow.stack = [{ flow: "main", node: "board", input: 0 }];
    await mock.api.load("board");
    await mock.api.load("board@large");

    // The window that drew the bow's large copy closed; the board draws its small copies.
    mock.renderer.drawn = new Set(["board.items.bow", "board.items.cup"]);
    releaseLeftBundles(mock.assetsCtx);

    expect(mock.api.isLoaded("board@large")).toBe(true);
  });
});

describe("T11: an empty packed board@large (R3, R5)", () => {
  // Bug caught: a pack that shrank nothing leaves board@large with no files, and its load never settles or warns.
  it("loads at once and warns nothing", async () => {
    vi.stubGlobal("__MOKU_GAME_DEV__", true);

    const mock = createMockAssets({
      manifest: {
        version: 2,
        bundles: {
          board: {
            feature: "board",
            tier: "scene",
            mb: 0.141,
            files: [
              { key: "board.items.bow", path: "board/bow.webp", width: 192, height: 192, mb: 0.141 }
            ]
          },
          "board@large": { feature: "board", tier: "lazy", release: "leave", mb: 0, files: [] }
        }
      }
    });

    await mock.start();
    await mock.api.load("board@large");

    expect(mock.api.isLoaded("board@large")).toBe(true);
    expect(mock.io.fetched).toEqual([]);
    expect(mock.log.warn).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// T12, T12b: the index and the `pair` option read from what the real scan and the real pack write.
// ---------------------------------------------------------------------------

/** The bundle map of the board: every item drawn 42 units on the board and 128 in its window. */
const BOARD =
  'export const a = { kind: "bundles", map: { board: { tier: "scene", drawn: { "items/*.png": [42, 128] } } } };\n';

/** What the scan and a pack at density 3 wrote for two 192-px items and one unpaired background. */
const written: { dev: Manifest; packed: Manifest; folders: string[] } = {
  dev: { version: 1, bundles: {} },
  packed: { version: 2, bundles: {} },
  folders: []
};

/**
 * Draws an opaque PNG of one grey.
 *
 * @param side - Width and height in pixels.
 * @param shade - Its grey level.
 * @returns The PNG bytes.
 */
async function png(side: number, shade: number): Promise<Uint8Array> {
  const image = sharp({
    create: {
      width: side,
      height: side,
      channels: 4,
      background: { r: shade, g: shade, b: shade, alpha: 1 }
    }
  });

  return new Uint8Array(await image.png().toBuffer());
}

beforeAll(async () => {
  const root = await makeTree({
    "features/board/assets.ts": BOARD,
    "features/board/assets/items/bow.png": await png(192, 40),
    "features/board/assets/items/cup.png": await png(192, 200),
    "features/board/assets/bg.png": await png(32, 120)
  });
  const scratch = await mkdtemp(path.join(tmpdir(), "moku-two-sizes-runtime-"));
  const out = path.join(scratch, "out");

  written.folders.push(root, scratch);

  const { manifest: source } = await scanAssets({
    root,
    manifest: path.join(scratch, "manifest.json"),
    keys: path.join(scratch, "assets.ts"),
    write: false
  });
  const packed = await packAssets({
    root,
    manifest: source,
    out,
    manifestFile: path.join(out, "manifest.json"),
    cache: false,
    density: 3
  });

  // Through the parser, as a game reads both.
  written.dev = parseManifest(structuredClone(source));
  written.packed = parseManifest(structuredClone(packed.manifest));
});

afterAll(async () => {
  await Promise.all(written.folders.map(folder => removeTree(folder)));
});

/**
 * Reads the entry of a key in a bundle of a manifest.
 *
 * @param manifest - The manifest.
 * @param bundle - The bundle.
 * @param key - The key.
 * @returns The entry; a failure that names the key when it is missing.
 */
function entryOf(manifest: Manifest, bundle: string, key: string): ManifestFile {
  const file = manifest.bundles[bundle]?.files.find(entry => entry.key === key);

  if (file === undefined) throw new Error(`no file "${key}" in "${bundle}"`);

  return file;
}

describe("T12b: one #large index in dev and packed (R5)", () => {
  // Bug caught: the dev index knows no `#large` key, so a dev window's large copy is untracked and `used()` and the
  // leave release behave otherwise in dev than in the packed build.
  it("indexes each large copy of the dev scan under board@large, whose files are empty", async () => {
    const mock = createMockAssets({ manifest: written.dev });

    await mock.start();

    expect(written.dev.bundles["board@large"]?.files).toEqual([]);
    expect(mock.ctx.state.bundleOfKey.get("board.items.bow#large")).toBe("board@large");
    expect(mock.ctx.state.keysOf.get("board@large")).toEqual([
      "board.items.bow#large",
      "board.items.cup#large"
    ]);
    expect(mock.ctx.state.bundleOfKey.has("board.bg#large")).toBe(false);
  });

  // Bug caught: a packed large copy is listed twice in the key list of board@large, once from the manifest and once
  // from the index of `drawnLarge`.
  it("keeps the packed key list of board@large as the pack wrote it", async () => {
    const mock = createMockAssets({ manifest: written.packed });

    await mock.start();

    expect(mock.ctx.state.keysOf.get("board@large")).toEqual([
      "board.items.bow#large",
      "board.items.cup#large"
    ]);
    expect(mock.ctx.state.bundleOfKey.get("board.items.cup#large")).toBe("board@large");
  });
});

describe("T12: the pair option (R5, R6)", () => {
  // Bug caught: the pair is passed only in a dev build (as `drawn` is), so a release renderer never learns that the
  // picture has a large copy; or it names a key the pack did not write.
  it("passes the pair of a packed atlas file in a release build, naming the key the pack wrote", () => {
    const bow = entryOf(written.packed, "board", "board.items.bow");

    expect(bow.atlas).toBeDefined();
    expect(sliceOptionsOf(bow)).toEqual({ pair: { small: 42, large: "board.items.bow#large" } });
    expect(entryOf(written.packed, "board@large", "board.items.bow#large")).toBeDefined();
  });

  // Bug caught: the dev path loses the pair (dev and release would pick otherwise), or drops `drawn` next to it.
  it("passes the pair of a dev file, with the drawn size in a dev build and without it in a release build", () => {
    const bow = entryOf(written.dev, "board", "board.items.bow");
    const size = { width: 192, height: 192 };
    const pair = { small: 42, large: "board.items.bow#large" };

    expect(textureOptionsOf(bow)).toEqual({ size, pair });

    vi.stubGlobal("__MOKU_GAME_DEV__", true);

    expect(textureOptionsOf(bow)).toEqual({ size, drawn: 42, pair });
  });

  // Bug caught: a picture with one size, or the large copy itself, gets a pair and the renderer looks for a large
  // copy that does not exist.
  it("passes no pair without drawnLarge: a plain picture and the large copy itself", () => {
    expect(textureOptionsOf(entryOf(written.dev, "board", "board.bg"))).toEqual({
      size: { width: 32, height: 32 }
    });
    expect(
      sliceOptionsOf(entryOf(written.packed, "board@large", "board.items.bow#large"))
    ).toBeUndefined();
  });
});
