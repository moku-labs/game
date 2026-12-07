import { afterEach, describe, expect, it, vi } from "vitest";
import { blockBytes } from "../../ktx2";
import { releaseAll } from "../../lifecycle";
import { noteLoss, stepRestore } from "../../restore";
import { writeKtx2 } from "../../scan/pack/ktx2";
import type { AssetsIo, Manifest, ManifestBundle, ManifestFile, Texture } from "../../types";
import { createMockAssets, type FakeIo, type MockAssets } from "./mock-assets";

// ---------------------------------------------------------------------------
// Change 2026-12-06-f302-shared-twins, the runtime (T4–T10): a loose picture with `twin` whose twin is loaded takes
// that texture; loads that ran together end with one texture; an owner is given back only while the entry holds that
// very texture; the budget counts a shared texture once.
// ---------------------------------------------------------------------------

afterEach(() => {
  vi.unstubAllGlobals();
});

/** The twin id of the ward room in the manifests below. */
const ROOM_TWIN = "4e1c09b7a24e1c09b7a24e1c09b7a24e";

/** The URL the fake io sees for a path of an inline manifest. */
const url = (path: string): string => `/${path}`;

/** The WebP path of the room in one bundle: the pack names it by bundle, key and content hash. */
const roomPath = (bundle: string): string => `${bundle}/${bundle}.room-5e0a71bd42.webp`;

/** The WebP path of the cup in one bundle, a picture of its own. */
const cupPath = (bundle: string): string => `${bundle}/${bundle}.cup-9c4e2b7a10.webp`;

/**
 * The room of one bundle: 256×256, the same written bytes and options in every bundle.
 *
 * @param bundle - Name of the bundle.
 * @returns The file entry.
 */
function room(bundle: string): ManifestFile {
  return {
    key: `${bundle}.room`,
    path: roomPath(bundle),
    width: 256,
    height: 256,
    mb: 0.25,
    twin: ROOM_TWIN
  };
}

/**
 * The cup of one bundle: a picture no other bundle has.
 *
 * @param bundle - Name of the bundle.
 * @returns The file entry.
 */
function cup(bundle: string): ManifestFile {
  return { key: `${bundle}.cup`, path: cupPath(bundle), width: 128, height: 128, mb: 0.063 };
}

/**
 * A packed manifest: the bundles `a`, `b` and `c` each hold the room and a cup of their own; `ward` holds the room
 * twice, under two keys.
 *
 * @returns The manifest.
 */
function twinManifest(): Manifest {
  const bundle = (name: string) => ({
    feature: name,
    tier: "lazy" as const,
    mb: 0.313,
    files: [cup(name), room(name)]
  });

  return {
    version: 2,
    bundles: {
      a: bundle("a"),
      b: bundle("b"),
      c: bundle("c"),
      ward: {
        feature: "ward",
        tier: "lazy",
        mb: 0.5,
        files: [
          { ...room("ward"), key: "ward.left", path: "ward/ward.left-5e0a71bd42.webp" },
          { ...room("ward"), key: "ward.right", path: "ward/ward.right-5e0a71bd42.webp" }
        ]
      }
    }
  };
}

/**
 * Starts the plugin over the twin manifest.
 *
 * @param manifest - The manifest; the twin manifest by default.
 * @returns The mock.
 */
async function started(manifest: Manifest = twinManifest()): Promise<MockAssets> {
  const mock = createMockAssets({ manifest });

  mock.connect();
  await mock.start();

  return mock;
}

/**
 * Counts how often a texture was destroyed.
 *
 * @param io - The fake io.
 * @param texture - The texture.
 * @returns The count.
 */
function destroyedTimes(io: FakeIo, texture: Texture | undefined): number {
  return io.destroyed.filter(entry => entry === (texture as unknown)).length;
}

/**
 * Lists the room textures the fake io made, by the URL their bytes came from.
 *
 * @param io - The fake io.
 * @returns The made textures of every room.
 */
function roomsMade(io: FakeIo): Array<{ from: string }> {
  return io.created.filter(
    texture => texture.from.includes(".room-") || texture.from.includes("ward/")
  );
}

/**
 * Lets the macrotask queue drain once, so a load started without a waiter runs on.
 *
 * @returns A promise that resolves after the queue drained.
 */
function tick(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0));
}

describe("T4: a bundle whose twin is loaded takes the texture", () => {
  // Bug caught: the sharer fetches and uploads its copy anyway; the picture goes blank after the first owner leaves;
  // the texture leaks after the last one, or is destroyed twice.
  it("creates, fetches and traces nothing for B's room; unloading A keeps it; unloading B destroys it once", async () => {
    vi.stubGlobal("__MOKU_GAME_AGENT__", true);

    const mock = await started();

    await mock.api.load("a");

    const shared = mock.api.texture("a.room");
    const made = mock.io.created.length;

    mock.io.fetched.length = 0;
    vi.mocked(mock.renderer.api.monitor.event).mockClear();
    await mock.api.load("b");

    const fileLines = vi
      .mocked(mock.renderer.api.monitor.event)
      .mock.calls.map(([, detail]) => detail as { action?: string; key?: string })
      .filter(detail => detail.action === "file");

    expect(mock.io.created.length - made).toBe(1);
    expect(mock.io.fetched).toEqual([url(cupPath("b"))]);
    expect(fileLines.map(line => line.key)).toEqual(["b.cup"]);
    expect(mock.api.texture("b.room")).toBe(shared);

    mock.api.unload("a");

    expect(destroyedTimes(mock.io, shared)).toBe(0);
    expect(mock.api.texture("b.room")).toBe(shared);

    mock.api.unload("b");

    expect(destroyedTimes(mock.io, shared)).toBe(1);
  });
});

describe("T5: loads that ran together end with one texture", () => {
  // Bug caught: both copies stay on the GPU; or the copy a bundle was published with is the one destroyed.
  it("fetches both rooms, keeps one texture and destroys the other copy once, before B is published", async () => {
    const mock = await started();
    const destroy = mock.io.destroyTexture;
    const publishedAtDestroy: number[] = [];

    mock.io.destroyTexture = (texture: Texture): void => {
      publishedAtDestroy.push(
        mock.emitted.filter(entry => entry.name === "assets:bundle-loaded").length
      );
      destroy(texture);
    };
    mock.io.control.gated = true;

    const loads = [mock.api.load("a"), mock.api.load("b")];

    await vi.waitFor(() => expect(mock.io.held).toHaveLength(4));
    mock.io.releaseAll();
    await Promise.all(loads);

    const shared = mock.api.texture("a.room");
    const rooms = roomsMade(mock.io);
    const extra = rooms.find(texture => (texture as unknown) !== (shared as unknown));

    expect(mock.io.fetched).toEqual(
      expect.arrayContaining([url(roomPath("a")), url(roomPath("b"))])
    );
    expect(rooms).toHaveLength(2);
    expect(mock.api.texture("b.room")).toBe(shared);
    expect(destroyedTimes(mock.io, extra as unknown as Texture)).toBe(1);
    expect(destroyedTimes(mock.io, shared)).toBe(0);
    // One bundle was published when the copy of the other went: before its own publish.
    expect(publishedAtDestroy).toEqual([1]);
  });

  // Bug caught: two twins of one bundle keep two textures, or count the room twice in the budget.
  it("gives two twins of one bundle one texture, counted once", async () => {
    const mock = await started();

    await mock.api.load("ward");

    const left = mock.api.texture("ward.left");

    expect(roomsMade(mock.io)).toHaveLength(2);
    expect(mock.api.texture("ward.right")).toBe(left);
    expect(mock.io.destroyed).toHaveLength(1);
    expect(destroyedTimes(mock.io, left)).toBe(0);
    expect(mock.api.usage().textureMb).toBeCloseTo(0.25, 6);

    mock.api.unload("ward");

    expect(destroyedTimes(mock.io, left)).toBe(1);
  });
});

/** The KTX2 path of the room in one bundle. */
const roomKtx2 = (bundle: string): string => `${bundle}/${bundle}.room-7d2c90f1ab.ktx2`;

/**
 * A bundle of the ASTC manifest: the room alone, 6 MB as RGBA and 1.5 MB as its KTX2.
 *
 * @param name - Name of the bundle.
 * @returns The bundle.
 */
function astcRoomBundle(name: string): ManifestBundle {
  return {
    feature: name,
    tier: "lazy",
    mb: 6,
    files: [
      {
        key: `${name}.room`,
        path: roomPath(name),
        width: 1024,
        height: 1536,
        mb: 6,
        astc: { path: roomKtx2(name), mb: 1.5, width: 1024, height: 1536 },
        twin: ROOM_TWIN
      }
    ]
  };
}

/**
 * A packed manifest for an ASTC device: the room is 6 MB as RGBA and 1.5 MB as its KTX2, in `a` and in `b`; `c` holds
 * a cup alone.
 *
 * @returns The manifest.
 */
function astcManifest(): Manifest {
  return {
    version: 2,
    bundles: {
      a: astcRoomBundle("a"),
      b: astcRoomBundle("b"),
      c: { feature: "c", tier: "lazy", mb: 1, files: [{ ...cup("c"), mb: 1 }] }
    }
  };
}

/**
 * Builds a KTX2 of zero blocks, one level.
 *
 * @param width - Width of level 0.
 * @param height - Height of level 0.
 * @returns The file, as the fake fetch answers it.
 */
function ktx2(width: number, height: number): ArrayBuffer {
  const file = writeKtx2({ width, height, levels: [new Uint8Array(blockBytes(width, height))] });
  const buffer = new ArrayBuffer(file.byteLength);

  new Uint8Array(buffer).set(file);

  return buffer;
}

describe("T6: the budget counts a shared texture once, at the MB it went up at", () => {
  // Bug caught: the budget counts the room once per bundle (3 MB), or counts the sharer at its RGBA 6 MB; or the
  // eviction of one owner destroys the texture the other still draws.
  it("counts 1.5 MB in textureMb and in each row, and keeps the texture for B when A is evicted", async () => {
    const mock = createMockAssets({ manifest: astcManifest(), textureBudgetMb: 2 });
    const io: FakeIo = mock.io;
    const members: Partial<AssetsIo> = {
      compressed: () => true,
      createCompressedTexture: () => ({ id: "ktx2" }) as unknown as Texture
    };

    Object.assign(io, members);
    io.bodies.set(url(roomKtx2("a")), ktx2(1024, 1536));
    io.bodies.set(url(roomKtx2("b")), ktx2(1024, 1536));
    mock.connect();
    await mock.start();
    await mock.api.load("a");
    await mock.api.load("b");

    const usage = mock.api.usage();

    expect(usage.textureMb).toBeCloseTo(1.5, 6);
    expect(usage.bundles.map(row => [row.name, row.mb])).toEqual([
      ["a", 1.5],
      ["b", 1.5]
    ]);

    const shared = mock.api.texture("b.room");

    // B is drawn, A is not: the load of `c` (1 MB) takes A as its victim, which frees nothing for B's room.
    mock.renderer.drawn.add("b.room");
    await mock.api.load("c");

    expect(mock.ctx.state.records.get("a")?.status).toBe("idle");
    expect(destroyedTimes(io, shared)).toBe(0);
    expect(mock.api.texture("b.room")).toBe(shared);
    expect(mock.api.usage().textureMb).toBeCloseTo(2.5, 6);
  });
});

describe("T7: a rollback gives back the owners its load took", () => {
  // Bug caught: the failed load of B destroys A's room, or never gives its owner back, so A's unload leaks it.
  it("keeps A's room alive when a later file of B fails, and A's unload then destroys it once", async () => {
    const mock = await started();

    await mock.api.load("a");

    const shared = mock.api.texture("a.room");

    mock.io.status.set(url(cupPath("b")), 404);

    await expect(mock.api.load("b")).rejects.toThrow(/failed at "b\/b\.cup/);
    expect(destroyedTimes(mock.io, shared)).toBe(0);
    expect(mock.api.texture("a.room")).toBe(shared);

    mock.api.unload("a");

    expect(destroyedTimes(mock.io, shared)).toBe(1);
  });

  // Bug caught: an unload while B loads destroys the room A still draws, or leaves B's owner behind.
  it("keeps A's room alive when B is unloaded mid-load, and A's unload then destroys it once", async () => {
    const mock = await started();

    await mock.api.load("a");

    const shared = mock.api.texture("a.room");

    mock.io.control.gated = true;

    const load = mock.api.load("b");

    await vi.waitFor(() => expect(mock.io.held).toHaveLength(1));
    mock.api.unload("b");

    await expect(load).rejects.toMatchObject({ name: "AbortError" });
    expect(destroyedTimes(mock.io, shared)).toBe(0);

    mock.api.unload("a");

    expect(destroyedTimes(mock.io, shared)).toBe(1);
  });
});

describe("T8: the creator goes first", () => {
  // Bug caught: the bundle that loaded the room first is taken for its owner, so its unload destroys what A draws.
  it("lets B register its room, A share it, and keeps it for A when B is unloaded", async () => {
    const mock = await started();

    await mock.api.load("b");

    const shared = mock.api.texture("b.room");

    mock.io.fetched.length = 0;
    await mock.api.load("a");

    expect(mock.io.fetched).toEqual([url(cupPath("a"))]);
    expect(mock.api.texture("a.room")).toBe(shared);

    mock.api.unload("b");

    expect(destroyedTimes(mock.io, shared)).toBe(0);
    expect(mock.api.texture("a.room")).toBe(shared);

    mock.api.unload("a");

    expect(destroyedTimes(mock.io, shared)).toBe(1);
  });
});

describe("T9: a stop while a sharer loads", () => {
  // Bug caught: the stop leaks the room B's running load holds, or destroys it twice (once by the stop, once by B's
  // rollback), or B's rollback throws.
  it("destroys the shared room exactly once, and B's load ends as an abort", async () => {
    const mock = await started();

    await mock.api.load("a");

    const shared = mock.api.texture("a.room");

    mock.io.control.gated = true;

    const load = mock.api.load("b");

    await vi.waitFor(() => expect(mock.io.held).toHaveLength(1));
    releaseAll(mock.ctx.state);

    await expect(load).rejects.toMatchObject({ name: "AbortError" });
    expect(destroyedTimes(mock.io, shared)).toBe(1);
  });
});

describe("T10: a lost device", () => {
  // Bug caught: after the reload each bundle keeps a copy of its own, so the room costs twice from the loss on.
  it("reloads two owners into one shared texture", async () => {
    const mock = await started();

    await mock.api.load("a");
    await mock.api.load("b");

    const old = mock.api.texture("a.room");

    mock.renderer.ready = true;
    noteLoss(mock.ctx.state);
    stepRestore(mock.assetsCtx);
    await tick();
    await mock.api.load("a");
    await mock.api.load("b");

    const fresh = mock.api.texture("a.room");

    expect(fresh).toBeDefined();
    expect(fresh).not.toBe(old);
    expect(mock.api.texture("b.room")).toBe(fresh);
    expect(destroyedTimes(mock.io, old)).toBe(1);
    expect(destroyedTimes(mock.io, fresh)).toBe(0);
    expect(mock.api.usage().textureMb).toBeCloseTo(0.25 + 2 * 0.063, 6);
  });

  // Bug caught: the reload of A takes the dead device's room from the map; B, in flight at the loss, is published with
  // the dead device's room (a transparent picture, never destroyed, not in the budget); or it gives its owner back by
  // the id alone when it is unloaded and destroys the room A was reloaded with.
  it("never shares the old texture with the reload, and B's later unload leaves A's new texture alone", async () => {
    const mock = await started();

    await mock.api.load("a");

    const old = mock.api.texture("a.room");

    mock.io.control.gated = true;

    const loadB = mock.api.load("b");

    await vi.waitFor(() => expect(mock.io.held).toHaveLength(1));

    mock.renderer.ready = true;
    noteLoss(mock.ctx.state);
    stepRestore(mock.assetsCtx);
    await vi.waitFor(() => expect(mock.io.held).toHaveLength(3));
    mock.io.release(target => target.startsWith("/a/"));
    await mock.api.load("a");

    const fresh = mock.api.texture("a.room");

    expect(fresh).not.toBe(old);

    mock.io.releaseAll();
    await loadB;

    // B is re-pointed at publish: it shares A's new room, which counts once.
    expect(mock.api.texture("b.room")).not.toBe(old);
    expect(mock.api.texture("b.room")).toBe(fresh);
    expect(mock.api.usage().textureMb).toBeCloseTo(0.25 + 2 * 0.063, 6);

    mock.api.unload("b");

    expect(destroyedTimes(mock.io, fresh)).toBe(0);
    expect(mock.api.texture("a.room")).toBe(fresh);

    // A still owns its entry: its own unload is the one that destroys the new texture.
    mock.api.unload("a");

    expect(destroyedTimes(mock.io, fresh)).toBe(1);
  });

  // Bug caught: B, in flight at the loss, finishes before any reload registered the room and is published with the dead
  // device's room; or its own copy is not registered, so A's reload keeps a second texture.
  it("loads B's own room when nothing live holds the id at its publish, and A's reload then shares it", async () => {
    const mock = await started();

    await mock.api.load("a");

    const old = mock.api.texture("a.room");

    mock.io.control.gated = true;

    const loadB = mock.api.load("b");

    await vi.waitFor(() => expect(mock.io.held).toHaveLength(1));

    mock.renderer.ready = true;
    noteLoss(mock.ctx.state);
    stepRestore(mock.assetsCtx);
    await vi.waitFor(() => expect(mock.io.held).toHaveLength(3));
    mock.io.release(target => target.startsWith("/b/"));
    await vi.waitFor(() =>
      expect(mock.io.held.map(entry => entry.url)).toContain(url(roomPath("b")))
    );
    mock.io.release(target => target.startsWith("/b/"));
    await loadB;

    const own = mock.api.texture("b.room");

    expect(own).not.toBe(old);
    expect((own as unknown as { from: string }).from).toBe(url(roomPath("b")));

    mock.io.releaseAll();
    await mock.api.load("a");

    expect(mock.api.texture("a.room")).toBe(own);
    expect(mock.api.usage().textureMb).toBeCloseTo(0.25 + 2 * 0.063, 6);
  });
});
