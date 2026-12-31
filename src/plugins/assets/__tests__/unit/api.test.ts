import { afterEach, describe, expect, it, vi } from "vitest";
import { shareAsks } from "../../../renderer/sync/asks";
import { createGoing } from "../../../renderer/sync/state";
import { lookupTexture } from "../../api";
import { releaseLeftBundles, releaseSceneLeft } from "../../budget";
import { loadBundle } from "../../tiers";
import type { Manifest } from "../../types";
import { createMockAssets, graphOf, leaving, manifestOf, packedManifest } from "./mock-assets";

const manifest = manifestOf({
  ui: { feature: "ui", tier: "core", keys: ["ui.panel"] },
  board: { feature: "board", tier: "scene", keys: ["board.cell", "board.item"] },
  "board.chains": { feature: "board", tier: "lazy", keys: ["board.chain"] }
});

/** One bundle of two sounds: an `.mp3` and an `.m4a`. */
const soundManifest: Manifest = {
  version: 1,
  bundles: {
    ui: {
      feature: "ui",
      tier: "scene",
      mb: 0.02,
      files: [
        {
          key: "ui.click",
          path: "features/ui/assets/click.mp3",
          kind: "audio",
          width: 0,
          height: 0,
          mb: 0.01
        },
        {
          key: "ui.theme",
          path: "features/ui/assets/theme.m4a",
          kind: "audio",
          width: 0,
          height: 0,
          mb: 0.01
        }
      ]
    }
  }
};

/**
 * A started mock over the test manifest.
 *
 * @returns The mock.
 */
async function createMockAssetsStarted(): Promise<ReturnType<typeof createMockAssets>> {
  const mock = createMockAssets({ manifest });

  await mock.start();

  return mock;
}

/**
 * Lets the microtask queue run.
 *
 * @returns A promise that resolves after the queue drained.
 */
function tick(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0));
}

describe("load", () => {
  it("loads the bundle through the API", async () => {
    const mock = createMockAssets({ manifest });

    await mock.start();
    await mock.api.load("board");

    expect(mock.api.isLoaded("board")).toBe(true);
  });

  it("rejects an unknown bundle", async () => {
    const mock = createMockAssets({ manifest });

    await mock.start();

    await expect(mock.api.load("bord")).rejects.toThrow('no bundle "bord" in the manifest');
  });
});

describe("unload", () => {
  it("frees a loaded scene bundle", async () => {
    const mock = createMockAssets({ manifest });

    await mock.start();
    await mock.api.load("board");
    mock.api.unload("board");

    expect(mock.api.isLoaded("board")).toBe(false);
    expect(mock.io.destroyed).toHaveLength(2);
  });

  it("refuses a permanent tier with a warning", async () => {
    const mock = createMockAssets({ manifest });

    await mock.start();
    await mock.api.load("ui");
    mock.api.unload("ui");

    expect(mock.api.isLoaded("ui")).toBe(true);
    expect(mock.log.warn).toHaveBeenCalledWith("assets: this bundle cannot be unloaded", {
      bundle: "ui",
      reason: "tier"
    });
  });

  it("refuses a pinned bundle with a warning", async () => {
    const mock = createMockAssets({ manifest });

    await mock.start();
    await mock.api.load("board");
    mock.ctx.state.pinned = new Set(["board"]);
    mock.api.unload("board");

    expect(mock.api.isLoaded("board")).toBe(true);
    expect(mock.log.warn).toHaveBeenCalledWith("assets: this bundle cannot be unloaded", {
      bundle: "board",
      reason: "pinned"
    });
  });

  it("aborts a running load", async () => {
    const mock = createMockAssets({ manifest });

    await mock.start();
    mock.io.control.gated = true;

    const running = mock.api.load("board");
    const failed = running.catch((error: unknown) => (error as Error).name);

    await tick();
    mock.api.unload("board");

    expect(await failed).toBe("AbortError");
    expect(mock.ctx.state.records.get("board")?.status).toBe("idle");
  });

  // Bug caught (F287): the caller waits for the aborted load and loads the bundle after the last word was unload.
  it("rejects a caller that waits for an aborted load, and serves one that comes after the unload", async () => {
    const mock = createMockAssets({ manifest });

    await mock.start();
    mock.io.control.gated = true;

    const ended = (): Promise<string> =>
      mock.api.load("board").then(
        () => "loaded",
        (error: Error) => error.name
      );
    const running = ended();

    await tick();
    mock.api.unload("board");

    const waiting = ended();

    mock.api.unload("board");

    const after = ended();

    await tick();
    mock.io.releaseAll();

    expect(await Promise.all([running, waiting, after])).toEqual([
      "AbortError",
      "AbortError",
      "loaded"
    ]);
  });

  it("keeps the bundle unloaded when nobody asks after the unload", async () => {
    const mock = createMockAssets({ manifest });

    await mock.start();
    mock.io.control.gated = true;

    const running = mock.api.load("board").catch(() => undefined);

    await tick();
    mock.api.unload("board");

    const waiting = mock.api.load("board").catch(() => undefined);

    mock.api.unload("board");
    await Promise.all([running, waiting]);

    expect(mock.ctx.state.records.get("board")?.status).toBe("idle");
  });

  // Bug caught (F287): the second warm joins the one the unload aborted, and fails with its abort.
  it("warms again after it aborted the load of a running warm", async () => {
    const mock = createMockAssets({ manifest });

    await mock.start();
    mock.io.control.gated = true;

    const first = mock.api.warm("board").catch((error: unknown) => (error as Error).name);

    await tick();
    mock.api.unload("board");

    const second = mock.api.warm("board").then(
      () => "warm",
      (error: Error) => error.name
    );

    await tick();
    mock.io.releaseAll();

    expect(await Promise.all([first, second])).toEqual(["AbortError", "warm"]);
  });

  // Bug caught (F287): the unload falls between the end of the rollback and the caller that waits for it.
  it("ends a waiting caller also when the unload comes as the rollback ends", async () => {
    const mock = createMockAssets({ manifest });

    await mock.start();
    mock.io.control.gated = true;

    const running = mock.api.load("board").catch(() => undefined);

    await tick();
    mock.api.unload("board");

    const { inflight } = mock.ctx.state.records.get("board") ?? {};
    const rolledBack = inflight?.promise.then(() => mock.api.unload("board"));
    const waiting = mock.api.load("board").catch((error: Error) => error.name);

    await Promise.all([running, rolledBack]);

    expect(await Promise.race([waiting, tick().then(() => "still loading")])).toBe("AbortError");
  });

  // Bug caught (F287): a sprite that misses while the load is cancelled starts nothing, nobody tells it when the load
  // is gone, and it keeps its stand-in for good.
  it.each([
    "before the cancel",
    "while it rolls back"
  ])("asks a sprite that missed %s again once the cancelled load is gone", async when => {
    const mock = createMockAssets({ manifest });

    await mock.start();
    mock.io.control.gated = true;

    const preload = new AbortController();
    const cancelled = loadBundle(mock.assetsCtx, "board", preload.signal, "preload").catch(
      () => undefined
    );

    await tick();
    mock.renderer.invalidated.length = 0;
    mock.time.wake.mockClear();

    if (when === "before the cancel") lookupTexture(mock.assetsCtx, "board.cell");
    preload.abort();
    if (when === "while it rolls back") {
      await cancelled;
      lookupTexture(mock.assetsCtx, "board.cell");
    }

    await tick();

    expect(mock.renderer.invalidated.flat()).toContain("board.cell");
    expect(mock.time.wake).toHaveBeenCalled();

    // The renderer resolves the invalidated key again, as in the next frame.
    lookupTexture(mock.assetsCtx, "board.cell");
    await tick();
    mock.io.releaseAll();
    await tick();

    expect(lookupTexture(mock.assetsCtx, "board.cell")).toBeDefined();
  });

  it("invalidates nothing when a cancelled load met no sprite", async () => {
    const mock = createMockAssets({ manifest });

    await mock.start();
    mock.io.control.gated = true;

    const preload = new AbortController();
    const cancelled = loadBundle(mock.assetsCtx, "board", preload.signal, "preload").catch(
      () => undefined
    );

    await tick();
    mock.renderer.invalidated.length = 0;
    preload.abort();
    await cancelled;
    await tick();

    expect(mock.renderer.invalidated).toEqual([]);
  });

  it("says once that a view still draws the bundle it unloads, and the views asking again add no warning per key (F250)", async () => {
    const mock = createMockAssets({ manifest });

    await mock.start();
    await mock.api.load("board");
    mock.renderer.drawn.add("board.cell");
    mock.renderer.drawn.add("board.item");
    mock.api.unload("board");
    // The views that drew it ask again in the next frame: the bundle loads back.
    lookupTexture(mock.assetsCtx, "board.cell");
    lookupTexture(mock.assetsCtx, "board.item");

    // Bug: the unload said nothing, and each drawn key logged "not loaded yet" on its own (12 lines on the ward).
    expect(mock.log.warn).toHaveBeenCalledTimes(1);
    expect(mock.log.warn).toHaveBeenCalledWith(
      "assets: a view still draws the unloaded bundle; it loads again",
      { bundle: "board" }
    );
  });

  // Bug caught (F287): the unload aborts a load a view on the screen waits for, the view asks again, and nothing says so.
  it.each([
    [true, 1],
    [false, 0]
  ])("says that the load it aborts is asked for again when a view draws the bundle: %s", async (drawn, warnings) => {
    const mock = createMockAssets({ manifest });

    await mock.start();
    mock.io.control.gated = true;

    const running = mock.api.load("board").catch(() => undefined);

    if (drawn) mock.renderer.drawn.add("board.cell");
    lookupTexture(mock.assetsCtx, "board.cell");
    mock.api.unload("board");
    await running;

    const said = vi
      .mocked(mock.log.warn)
      .mock.calls.filter(
        ([event]) => event === "assets: a view still draws the unloaded bundle; it loads again"
      );

    expect(said).toHaveLength(warnings);
  });

  it("unloads a bundle no view draws without a word", async () => {
    const mock = createMockAssets({ manifest });

    await mock.start();
    await mock.api.load("board");
    mock.api.unload("board");

    expect(mock.log.warn).not.toHaveBeenCalled();
  });

  it("does nothing while headless", async () => {
    const mock = createMockAssets({ manifest, io: undefined });

    await mock.start();
    mock.api.unload("board");

    expect(mock.log.warn).not.toHaveBeenCalled();
  });
});

describe("isLoaded", () => {
  it("is false before the load and true after it", async () => {
    const mock = createMockAssets({ manifest });

    await mock.start();

    expect(mock.api.isLoaded("board")).toBe(false);

    await mock.api.load("board");

    expect(mock.api.isLoaded("board")).toBe(true);
  });

  it("is true for every bundle of the manifest while headless", async () => {
    const mock = createMockAssets({ manifest, io: undefined });

    await mock.start();

    expect(mock.api.isLoaded("board")).toBe(true);
    expect(mock.api.isLoaded("bord")).toBe(false);
  });
});

describe("texture", () => {
  it("answers a loaded key and touches the use counter of its bundle", async () => {
    const mock = createMockAssets({ manifest });

    await mock.start();
    await mock.api.load("board");

    const before = mock.ctx.state.useCounter;
    const texture = mock.api.texture("board.cell");

    expect(texture).toBeDefined();
    expect(mock.ctx.state.useCounter).toBe(before + 1);
    expect(mock.ctx.state.records.get("board")?.lastUsed).toBe(before + 1);
  });

  it("warns once and loads the bundle in the background on a miss", async () => {
    const mock = createMockAssets({ manifest });

    await mock.start();

    expect(mock.api.texture("board.cell")).toBeUndefined();
    expect(mock.api.texture("board.cell")).toBeUndefined();
    expect(mock.log.warn).toHaveBeenCalledTimes(1);
    expect(mock.log.warn).toHaveBeenCalledWith("assets: texture is not loaded yet", {
      key: "board.cell",
      bundle: "board"
    });

    await tick();

    expect(mock.api.isLoaded("board")).toBe(true);
    expect(mock.renderer.invalidated.at(-1)).toEqual(["board.cell", "board.item"]);
  });

  // Bug (F221 note): a warm window held hidden asks for its art before its bundle loads, which latches the
  // warning of that key for good: a later miss of a view on the screen, after an unload, is silent.
  it("warns again for a key asked after its bundle was loaded and unloaded", async () => {
    const mock = createMockAssets({ manifest });

    await mock.start();

    expect(mock.api.texture("board.cell")).toBeUndefined();
    await tick();

    expect(mock.api.isLoaded("board")).toBe(true);

    mock.api.unload("board");

    expect(mock.api.texture("board.cell")).toBeUndefined();
    expect(mock.log.warn).toHaveBeenCalledTimes(2);
    expect(mock.log.warn).toHaveBeenLastCalledWith("assets: texture is not loaded yet", {
      key: "board.cell",
      bundle: "board"
    });
  });

  it("asks again after a failed background load, and still warns only once", async () => {
    const mock = createMockAssets({ manifest });

    await mock.start();
    mock.io.status.set("/features/board/assets/cell.png", 503);

    expect(mock.api.texture("board.cell")).toBeUndefined();
    await tick();

    expect(mock.ctx.state.records.get("board")?.status).toBe("idle");

    const attempts = mock.io.fetched.filter(url => url.endsWith("cell.png")).length;

    mock.io.status.delete("/features/board/assets/cell.png");

    expect(mock.api.texture("board.cell")).toBeUndefined();
    await tick();

    expect(mock.io.fetched.filter(url => url.endsWith("cell.png"))).toHaveLength(attempts + 1);
    expect(mock.api.isLoaded("board")).toBe(true);
    expect(mock.api.texture("board.cell")).toBeDefined();
    expect(mock.log.warn).toHaveBeenCalledTimes(1);
  });

  it("joins the running load instead of starting a second one", async () => {
    const mock = createMockAssets({ manifest });

    await mock.start();
    mock.io.control.gated = true;

    expect(mock.api.texture("board.cell")).toBeUndefined();
    await tick();

    const started = mock.io.fetched.length;

    expect(mock.api.texture("board.cell")).toBeUndefined();
    expect(mock.api.texture("board.item")).toBeUndefined();
    await tick();

    expect(mock.io.fetched).toHaveLength(started);

    mock.io.releaseAll();
    await tick();

    expect(mock.api.isLoaded("board")).toBe(true);
  });

  // Bug caught (F-GATE-MISS): a gated window builds its hidden view while the gate's bundles load, and every picture
  // wrote "texture is not loaded yet" and "no texture for asset key": 32 nameless analytics records per pass open.
  it("warns nothing, here or in the renderer, for a key whose bundle somebody is loading", async () => {
    const mock = await createMockAssetsStarted();
    const channel = {
      warned: new Set<string>(),
      askQuiet: false,
      going: createGoing()
    };

    shareAsks(mock.renderer.api.sync.textures, channel);
    mock.io.control.gated = true;

    const load = mock.api.load("board");

    expect(mock.api.texture("board.cell")).toBeUndefined();
    expect(mock.log.warn).not.toHaveBeenCalled();
    expect(channel.warned.has("board.cell")).toBe(true);

    mock.io.releaseAll();
    await load;

    expect(mock.api.texture("board.cell")).toBeDefined();
  });

  // Bug caught (F-GATE-MISS, the other way): a key whose bundle nobody loads went quiet with the in-flight case, and
  // the real defect (a hub that does not name its window's bundles) was no longer found.
  it("still warns, and lets the renderer warn, for a key whose bundle nobody loads", async () => {
    const mock = await createMockAssetsStarted();
    const channel = {
      warned: new Set<string>(),
      askQuiet: false,
      going: createGoing()
    };

    shareAsks(mock.renderer.api.sync.textures, channel);

    expect(mock.api.texture("board.cell")).toBeUndefined();
    expect(mock.log.warn).toHaveBeenCalledWith("assets: texture is not loaded yet", {
      key: "board.cell",
      bundle: "board"
    });
    expect(channel.warned.has("board.cell")).toBe(false);
  });

  it("answers undefined for a key of no bundle", async () => {
    const mock = createMockAssets({ manifest });

    await mock.start();

    expect(mock.api.texture("nowhere.key")).toBeUndefined();
    expect(mock.log.warn).not.toHaveBeenCalled();
  });

  it("answers undefined while headless", async () => {
    const mock = createMockAssets({ manifest, io: undefined });

    await mock.start();

    expect(mock.api.texture("board.cell")).toBeUndefined();
    expect(mock.log.warn).not.toHaveBeenCalled();
  });

  it("is the same function the texture provider uses", async () => {
    const mock = createMockAssets({ manifest });

    await mock.start();
    await loadBundle(mock.assetsCtx, "board", undefined, "request");

    expect(lookupTexture(mock.assetsCtx, "board.cell")).toBe(mock.api.texture("board.cell"));
  });
});

describe("usage", () => {
  it("reports the loaded bundles sorted by name", async () => {
    const mock = createMockAssets({ manifest, textureBudgetMb: 64 });

    await mock.start();
    await mock.api.load("board");
    await mock.api.load("ui");

    const usage = mock.api.usage();

    expect(usage.budgetMb).toBe(64);
    expect(usage.textureMb).toBeCloseTo(0.189, 3);
    expect(usage.bundles.map(entry => entry.name)).toEqual(["board", "ui"]);
    expect(usage.bundles[0]).toEqual({
      name: "board",
      tier: "scene",
      mb: 0.126,
      lastUsed: expect.any(Number)
    });
  });

  it("reports nothing while headless", async () => {
    const mock = createMockAssets({ manifest, io: undefined });

    await mock.start();

    expect(mock.api.usage()).toEqual({ textureMb: 0, budgetMb: 192, bundles: [] });
  });
});

describe("texture of a packed key", () => {
  it("answers the slice cut out of the page", async () => {
    const mock = createMockAssets({ manifest: packedManifest() });

    await mock.start();
    await mock.api.load("ui");

    expect(mock.api.texture("ui.panel")).toMatchObject({
      id: "s3",
      frame: { x: 2, y: 68, width: 256, height: 128 },
      nine: [48, 48, 48, 48]
    });
    expect(mock.api.texture("ui.bg")).toMatchObject({ from: "/ui/ui.bg-5e0a71bd42.webp" });
  });

  it("answers undefined while headless and fetches nothing", async () => {
    const mock = createMockAssets({ manifest: packedManifest(), io: undefined });

    await mock.start();
    await mock.api.load("ui");

    expect(mock.api.isLoaded("ui")).toBe(true);
    expect(mock.api.texture("ui.panel")).toBeUndefined();
    expect(mock.io.fetched).toEqual([]);
  });
});

describe("audio", () => {
  it("answers the bytes and the MIME type of a loaded sound and touches the use counter", async () => {
    const mock = createMockAssets({ manifest: soundManifest });

    await mock.start();
    await mock.api.load("ui");

    const before = mock.ctx.state.useCounter;

    expect(mock.api.audio("ui.theme")).toEqual({
      bytes: expect.any(ArrayBuffer),
      mime: "audio/mp4"
    });
    expect(mock.api.audio("ui.click")?.mime).toBe("audio/mpeg");
    expect(mock.ctx.state.useCounter).toBe(before + 2);
    expect(mock.ctx.state.records.get("ui")?.lastUsed).toBe(before + 2);
  });

  it("answers undefined while headless and fetches nothing", async () => {
    const mock = createMockAssets({ manifest: soundManifest, io: undefined });

    await mock.start();
    await mock.api.load("ui");

    expect(mock.api.audio("ui.click")).toBeUndefined();
    expect(mock.io.fetched).toEqual([]);
  });
});

describe("sceneBundles", () => {
  it("replaces the list of the mounted scene with a copy: a name the last call left out goes once nothing leaves", async () => {
    const mock = createMockAssets({ manifest: leaving(manifest, "board", "board.chains") });

    await mock.start();
    await mock.api.load("board");
    await mock.api.load("board.chains");

    const named = ["board", "board.chains"];

    mock.api.sceneBundles(named);
    mock.api.sceneBundles(["board"]);
    named.length = 0;
    releaseLeftBundles(mock.assetsCtx);
    releaseSceneLeft(mock.assetsCtx);

    expect(mock.ctx.state.sceneNamed).toEqual(["board"]);
    expect(mock.api.isLoaded("board")).toBe(true);
    expect(mock.api.isLoaded("board.chains")).toBe(false);
  });
});

describe("sceneComing (F61 S2)", () => {
  // Bug: the coming list outlived the commit, so the scene after next could never let the bundle go.
  it("is cleared by sceneBundles: after the commit a dropped name goes once nothing leaves", async () => {
    const mock = createMockAssets({ manifest: leaving(manifest, "board.chains") });

    await mock.start();
    await mock.api.load("board.chains");
    mock.api.sceneComing(["board.chains"]);
    mock.api.sceneBundles(["board.chains"]);
    mock.api.sceneBundles([]);
    releaseSceneLeft(mock.assetsCtx);

    expect(mock.ctx.state.sceneComing).toEqual([]);
    expect(mock.api.isLoaded("board.chains")).toBe(false);
  });

  // Bug: a discarded build kept holding its bundles, or the list grew instead of being replaced.
  it("is replaced by each call: sceneComing([]) on a discard lets the coming bundles go", async () => {
    const mock = createMockAssets({ manifest: leaving(manifest, "board", "board.chains") });

    await mock.start();
    await mock.api.load("board");
    await mock.api.load("board.chains");
    mock.api.sceneComing(["board", "board.chains"]);
    mock.api.sceneComing(["board"]);
    releaseLeftBundles(mock.assetsCtx);

    expect(mock.api.isLoaded("board")).toBe(true);
    expect(mock.api.isLoaded("board.chains")).toBe(false);

    mock.api.sceneComing([]);
    releaseLeftBundles(mock.assetsCtx);

    expect(mock.api.isLoaded("board")).toBe(false);
  });

  // Bug: a bundle the scene on screen no longer names went at the sync of a build frame, with nothing exiting: the
  // world holds that scene as it stood until the swap, so its pictures still draw, ask for the bundle and load it
  // again (the memory's window over the ward). It goes after the swap, once nothing leaves.
  it("holds what the scene on screen dropped while a scene is built aside, until the swap", async () => {
    const mock = createMockAssets({ manifest: leaving(manifest, "board.chains") });

    mock.connect();
    await mock.start();
    await mock.api.load("board");
    await mock.api.load("board.chains");
    mock.api.sceneBundles(["board", "board.chains"]);
    mock.api.sceneBundles(["board"]);
    mock.api.sceneComing(["ui"]);
    mock.world.sync();

    expect(mock.api.isLoaded("board.chains")).toBe(true);

    mock.api.sceneBundles(["ui"]);
    mock.world.sync();

    expect(mock.api.isLoaded("board.chains")).toBe(false);
  });
});

describe("the bundles of a leaving scene (F51)", () => {
  // Bug: the next rest released what the scene before named while its elements still played their exit.
  it("holds what the scene before named while anything carries Exiting, at a rest too", async () => {
    const mock = createMockAssets({ manifest: leaving(manifest, "board.chains") });

    mock.connect();
    await mock.start();
    await mock.api.load("board.chains");
    mock.api.sceneBundles(["board.chains"]);
    mock.world.startExit(7);
    mock.api.sceneBundles(["board"]);
    releaseLeftBundles(mock.assetsCtx);

    expect(mock.ctx.state.sceneLeaving).toEqual(["board.chains"]);
    expect(mock.api.isLoaded("board.chains")).toBe(true);
  });

  it("lets a leave bundle go at the first sync after the last exit ended, and keeps a budget bundle", async () => {
    const mock = createMockAssets({ manifest: leaving(manifest, "board.chains") });

    mock.connect();
    await mock.start();
    await mock.api.load("board");
    await mock.api.load("board.chains");
    mock.api.sceneBundles(["board", "board.chains"]);
    mock.world.startExit(7);
    mock.world.startExit(8);
    mock.api.sceneBundles([]);

    // One element still leaves: nothing goes.
    mock.world.endExit(7);
    mock.world.sync();
    expect(mock.api.isLoaded("board.chains")).toBe(true);

    mock.world.endExit(8);
    mock.world.sync();
    expect(mock.ctx.state.sceneLeaving).toEqual([]);
    expect(mock.api.isLoaded("board.chains")).toBe(false);
    expect(mock.api.isLoaded("board")).toBe(true);
  });

  it("keeps a name the next list takes back: it is the mounted scene's again", async () => {
    const mock = createMockAssets({ manifest: leaving(manifest, "board.chains") });

    mock.connect();
    await mock.start();
    await mock.api.load("board.chains");
    mock.api.sceneBundles(["board.chains"]);
    mock.world.startExit(7);
    mock.api.sceneBundles([]);
    mock.api.sceneBundles(["board.chains"]);
    mock.world.endExit(7);
    mock.world.sync();

    expect(mock.ctx.state.sceneLeaving).toEqual([]);
    expect(mock.api.isLoaded("board.chains")).toBe(true);
  });
});

describe("the bundles of a leaving scene whose exit has not started yet (F51b)", () => {
  // Bug: the rest that mounts the next scene released what the scene before named while nothing carried Exiting yet;
  // its elements were tagged by the reconcile of the next frame, so the hold ended before the leave began.
  it("holds a dropped name at the rest, and lets it go at a sync that finds nothing leaving", async () => {
    const mock = createMockAssets({ manifest: leaving(manifest, "board.chains") });

    mock.connect();
    await mock.start();
    await mock.api.load("board.chains");
    mock.api.sceneBundles(["board.chains"]);
    mock.api.sceneBundles(["board"]);
    releaseLeftBundles(mock.assetsCtx);

    expect(mock.api.isLoaded("board.chains")).toBe(true);

    // The reconcile of the next frame tags the leaving element: the sync after it keeps the bundle.
    mock.world.startExit(7);
    mock.world.sync();
    expect(mock.api.isLoaded("board.chains")).toBe(true);

    mock.world.endExit(7);
    mock.world.sync();
    expect(mock.api.isLoaded("board.chains")).toBe(false);
  });
});

describe("a leave bundle drawn when its release comes (F246)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // Bug: the scene stopped naming a bundle whose picture still flew (the level-13 reward to the board button), the
  // first sync with nothing exiting released it, and the drawn picture turned into a magenta placeholder.
  it("keeps a dropped scene bundle while a view draws it, warns once, and lets it go at the first sync after", async () => {
    vi.stubGlobal("__MOKU_GAME_DEV__", true);

    const mock = createMockAssets({ manifest: leaving(manifest, "board.chains") });

    mock.connect();
    await mock.start();
    await mock.api.load("board.chains");
    mock.api.sceneBundles(["board.chains"]);
    mock.api.sceneBundles(["board"]);
    mock.renderer.drawn.add("board.chain");
    mock.world.sync();
    mock.world.sync();

    expect(mock.api.isLoaded("board.chains")).toBe(true);
    expect(mock.ctx.state.sceneLeaving).toEqual([]);
    expect(mock.log.warn).toHaveBeenCalledTimes(1);
    expect(mock.log.warn).toHaveBeenCalledWith(
      'assets: a "leave" bundle is drawn when it would be released; it goes once nothing draws it',
      { bundle: "board.chains" }
    );

    mock.renderer.drawn.clear();
    mock.world.sync();

    expect(mock.api.isLoaded("board.chains")).toBe(false);
    expect(mock.ctx.state.leftDrawn).toEqual([]);
  });

  // F310: a companion held the bundle (a burst of its texture flew on), and the warning said a view drew it.
  it("names the companion, not a view, when only a companion holds the dropped bundle (F310)", async () => {
    vi.stubGlobal("__MOKU_GAME_DEV__", true);

    const mock = createMockAssets({ manifest: leaving(manifest, "board.chains") });
    let flying = true;

    mock.connect();
    await mock.start();
    await mock.api.load("board.chains");
    mock.api.companions.add({
      load: () => Promise.resolve(),
      unload: () => undefined,
      holds: (_bundle, keys) => flying && keys.includes("board.chain")
    });
    mock.api.sceneBundles(["board.chains"]);
    mock.api.sceneBundles(["board"]);
    mock.world.sync();

    expect(mock.api.isLoaded("board.chains")).toBe(true);
    expect(mock.log.warn).toHaveBeenCalledWith(
      'assets: a "leave" bundle is held by a companion (a live effect) when it would be released; it goes once the companion lets it go',
      { bundle: "board.chains" }
    );

    flying = false;
    mock.world.sync();

    expect(mock.api.isLoaded("board.chains")).toBe(false);
  });

  // Bug (F250): the shop closed, its open view went, and the retry unloaded its bundles while the shop's warm record
  // waited for the close motion; the warm view built a moment later loaded them back, and every open uploaded them.
  it("keeps a dropped bundle nothing draws while a warm record waits to be built, and lets it go after (F250)", async () => {
    const mock = createMockAssets({ manifest: leaving(manifest, "board.chains") });

    mock.connect();
    await mock.start();
    await mock.api.load("board.chains");
    mock.api.sceneBundles(["board.chains"]);
    mock.api.sceneBundles(["board"]);
    mock.renderer.drawn.add("board.chain");
    mock.world.sync();
    mock.renderer.drawn.clear();
    mock.world.waiting = true;
    mock.world.sync();

    expect(mock.api.isLoaded("board.chains")).toBe(true);
    expect(mock.ctx.state.leftDrawn).toEqual(["board.chains"]);

    mock.world.waiting = false;
    mock.world.sync();

    expect(mock.api.isLoaded("board.chains")).toBe(false);
    expect(mock.ctx.state.leftDrawn).toEqual([]);
  });

  // Bug: a skipped bundle that the next scene names again was released by the retry under the scene that uses it.
  it("forgets a skipped bundle the mounted scene names again: the retry does not release it", async () => {
    const mock = createMockAssets({ manifest: leaving(manifest, "board.chains") });

    mock.connect();
    await mock.start();
    await mock.api.load("board.chains");
    mock.api.sceneBundles(["board.chains"]);
    mock.api.sceneBundles([]);
    mock.renderer.drawn.add("board.chain");
    mock.world.sync();
    mock.api.sceneBundles(["board.chains"]);
    mock.renderer.drawn.clear();
    mock.world.sync();

    expect(mock.api.isLoaded("board.chains")).toBe(true);
    expect(mock.ctx.state.leftDrawn).toEqual([]);
  });

  // Bug: the swap with the last skipped or visited twice the entry it moved, or kept a bundle that went another way.
  it("forgets one of two waiting bundles that a caller unloaded, and keeps the other while it is drawn", async () => {
    const mock = createMockAssets({ manifest: leaving(manifest, "board", "board.chains") });

    mock.connect();
    await mock.start();
    await mock.api.load("board");
    await mock.api.load("board.chains");
    mock.api.sceneBundles(["board.chains", "board"]);
    mock.api.sceneBundles([]);
    mock.renderer.drawn.add("board.chain");
    mock.renderer.drawn.add("board.cell");
    mock.world.sync();

    expect(mock.ctx.state.leftDrawn).toEqual(["board.chains", "board"]);

    mock.api.unload("board.chains");
    mock.world.sync();

    expect(mock.ctx.state.leftDrawn).toEqual(["board"]);
    expect(mock.api.isLoaded("board")).toBe(true);

    mock.renderer.drawn.clear();
    mock.world.sync();

    expect(mock.ctx.state.leftDrawn).toEqual([]);
    expect(mock.api.isLoaded("board")).toBe(false);
  });

  // Bug: the rest released a left feature's bundle whose picture was still on screen.
  it("keeps a left bundle a view draws at a rest, and lets it go at a later rest", async () => {
    const mock = createMockAssets({ manifest: leaving(manifest, "board.chains") });

    await mock.start();
    await mock.api.load("board.chains");
    mock.renderer.drawn.add("board.chain");
    releaseLeftBundles(mock.assetsCtx);

    expect(mock.api.isLoaded("board.chains")).toBe(true);

    mock.renderer.drawn.clear();
    releaseLeftBundles(mock.assetsCtx);

    expect(mock.api.isLoaded("board.chains")).toBe(false);
  });

  // Bug (F295, A Memory Missing's album): the rest the closed sheet led to found its pictures drawn by the close, and
  // nothing asked again until the player's next tap: the still board kept 13–19 MB the next pack loaded on top of.
  it("asks again for a bundle a rest found drawn at every sync, warns once, and lets it go with no other rest", async () => {
    vi.stubGlobal("__MOKU_GAME_DEV__", true);

    const mock = createMockAssets({ manifest: leaving(manifest, "board.chains") });

    mock.connect();
    await mock.start();
    await mock.api.load("board.chains");
    mock.renderer.drawn.add("board.chain");
    releaseLeftBundles(mock.assetsCtx);
    releaseLeftBundles(mock.assetsCtx);
    mock.world.sync();

    expect(mock.api.isLoaded("board.chains")).toBe(true);
    expect(mock.ctx.state.restDrawn).toEqual(["board.chains"]);
    expect(mock.log.warn).toHaveBeenCalledTimes(1);

    // A warm record waiting under a motion holds it as it holds a scene's (F250).
    mock.renderer.drawn.clear();
    mock.world.waiting = true;
    mock.world.sync();

    expect(mock.api.isLoaded("board.chains")).toBe(true);

    mock.world.waiting = false;
    mock.world.sync();

    expect(mock.api.isLoaded("board.chains")).toBe(false);
    expect(mock.ctx.state.restDrawn).toEqual([]);
  });

  // Bug: a bundle a leaving scene parked and the next rest found drawn too sat on both lists and was warned twice.
  it("parks a drawn bundle on one list only and warns once, whichever release finds it first", async () => {
    vi.stubGlobal("__MOKU_GAME_DEV__", true);

    const mock = createMockAssets({ manifest: leaving(manifest, "board.chains") });

    mock.connect();
    await mock.start();
    await mock.api.load("board.chains");
    mock.renderer.drawn.add("board.chain");
    releaseLeftBundles(mock.assetsCtx);

    // A scene names it and drops it while a warm record waits, so the retry forgets nothing in between.
    mock.world.waiting = true;
    mock.api.sceneBundles(["board.chains"]);
    mock.api.sceneBundles([]);
    mock.world.sync();

    expect(mock.ctx.state.restDrawn).toEqual(["board.chains"]);
    expect(mock.ctx.state.leftDrawn).toEqual([]);
    expect(mock.log.warn).toHaveBeenCalledTimes(1);
  });

  // Bug: the retry held a rest's bundle as a leaving scene's, by nothing but a `feature`-tier: the sheet opened again
  // before its close ended, and its lazy pictures went under it once the old view was gone.
  it("holds a bundle a rest found drawn by its feature back on the stack, whatever its tier", async () => {
    const mock = createMockAssets({ manifest: leaving(manifest, "board.chains") });

    mock.connect();
    await mock.start();
    await mock.api.load("board.chains");
    mock.flow.graph = graphOf({ "board.main": { cells: { owner: "board" } } });
    mock.renderer.drawn.add("board.chain");
    releaseLeftBundles(mock.assetsCtx);

    mock.flow.stack = [{ flow: "board.main", node: "cells", input: 0 }];
    mock.renderer.drawn.clear();
    mock.world.sync();

    expect(mock.api.isLoaded("board.chains")).toBe(true);
    expect(mock.ctx.state.restDrawn).toEqual([]);
  });
});

describe("companions.add", () => {
  it("calls the companion on every load until its remover ran, and a second removal does nothing", async () => {
    const mock = createMockAssets({ manifest });
    const companion = { load: vi.fn(async () => undefined), unload: vi.fn() };
    const other = { load: vi.fn(async () => undefined), unload: vi.fn() };

    await mock.start();

    const remove = mock.api.companions.add(companion);

    mock.api.companions.add(other);
    await mock.api.load("board");
    remove();
    remove();
    await mock.api.load("board.chains");

    expect(companion.load.mock.calls).toEqual([["board"]]);
    expect(other.load.mock.calls).toEqual([["board"], ["board.chains"]]);
  });
});

describe("has", () => {
  it("answers from the manifest, live and headless alike", async () => {
    const live = createMockAssets({ manifest });
    const headless = createMockAssets({ manifest, io: undefined });

    await live.start();
    await headless.start();

    for (const mock of [live, headless]) {
      expect(mock.api.has("board.chains")).toBe(true);
      expect(mock.api.has("ep99")).toBe(false);
      expect(mock.api.has("toString")).toBe(false);
    }

    expect(live.api.isLoaded("board.chains")).toBe(false);
  });
});
