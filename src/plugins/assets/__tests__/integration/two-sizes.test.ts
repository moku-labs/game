import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp, defineGame, screen, type } from "../../../../index";
import { defineScene } from "../../../scenes/define";
import type { Manifest, ManifestFile } from "../../types";
import { createFakeIo } from "../unit/mock-assets";

// ---------------------------------------------------------------------------
// Integration, change 2026-11-30-two-sizes stage 2 (R5): the real flow, scenes and assets over the fake io, the
// renderer inert. A window opened on the board names `board@large` through its scene's `bundles(state)`; the board
// keeps drawing its small copies while the large ones load (T11b, the assets half), and an empty packed
// `board@large` is entered at once (T11).
// ---------------------------------------------------------------------------

type Session = { open: boolean };

const { defineNode, defineFlow, defineFeature } = defineGame<{
  player: Record<string, never>;
  session: Session;
  assets: string;
  strings: Record<string, unknown>;
}>();

/**
 * Builds the packed manifest of the board: one item drawn 42 units on the board and 128 in its window.
 *
 * @param large - The files of `board@large`: the large copy, or none (a pack that shrank nothing).
 * @returns The manifest.
 */
function packedOf(large: readonly ManifestFile[]): Manifest {
  const bow: ManifestFile = {
    key: "board.items.bow",
    path: "board/board.items.bow-0a1b2c3d4e.webp",
    width: 192,
    height: 192,
    mb: 0.061,
    drawn: 42,
    ...(large.length > 0 ? { drawnLarge: 128 } : {})
  };

  return {
    version: 2,
    bundles: {
      board: { feature: "board", tier: "scene", mb: 0.061, files: [bow] },
      "board@large": {
        feature: "board",
        tier: "lazy",
        release: "leave",
        mb: large.length > 0 ? 0.141 : 0,
        files: large
      }
    }
  };
}

/** The large copy of the bow, loose in `board@large`. */
const BOW_LARGE: ManifestFile = {
  key: "board.items.bow#large",
  path: "board@large/board.items.bow~large-5f6e7d8c9b.webp",
  width: 192,
  height: 192,
  mb: 0.141,
  drawn: 128
};

// The board rests; "open" runs a transit node that commits the open window, and the window rests on the board scene,
// which names `board@large` while a window is open: the re-read at the window node asks for it.
const board = defineNode({ rest: true, scene: "board", outcomes: { open: type() } });
const toWindow = defineNode({
  outcomes: { shown: type() },
  run: ({ session, out }) => {
    session.open = true;

    return out.shown();
  }
});
const window = defineNode({ rest: true, outcomes: { close: type() } });
const main = defineFlow("main", {
  nodes: { board, toWindow, window },
  start: "board",
  outcomes: {},
  edges: { board: { open: "toWindow" }, toWindow: { shown: "window" }, window: { close: "board" } }
});
const boardFeature = defineFeature("board", {
  flows: [main],
  scenes: [
    defineScene("board", {
      bundle: "board",
      bundles: ({ session }) => ((session as Session).open ? ["board@large"] : []),
      layers: {},
      projections: []
    })
  ]
});

/**
 * Yields the microtask queue to the loop, the way a test waits without a timer.
 *
 * @param times - How many turns to give it.
 */
async function tick(times = 80): Promise<void> {
  for (let index = 0; index < times; index += 1) await Promise.resolve();
}

const running: Array<{ stop(): Promise<void> }> = [];

/**
 * Starts the game on the board over a packed manifest and collects what the log warned.
 *
 * @param manifest - The packed manifest.
 * @returns The app, its io and the warnings written so far.
 */
async function startBoard(manifest: Manifest) {
  const io = createFakeIo();
  const warnings: string[] = [];

  vi.spyOn(console, "warn").mockImplementation((...parts: unknown[]) => {
    warnings.push(JSON.stringify(parts));
  });

  const app = createApp({
    plugins: [...screen, boardFeature],
    pluginConfigs: {
      flow: { mainFlow: main },
      model: { initialPlayer: {}, initialSession: { open: false }, seed: 1 },
      assets: { manifest, io }
    }
  });

  await app.start();
  running.push(app);
  app.flow.run().catch(() => undefined);
  await tick();

  return { app, io, warnings };
}

afterEach(async () => {
  for (const app of running.splice(0)) await app.stop();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("T11b, the assets half: a window does not wait for board@large (R5)", () => {
  // Bug caught: the small copy is withheld while `board@large` loads (the window waits for the large copies), a miss
  // of the large copy starts a second load, or the dev build warns about a bundle the window did name.
  it("answers the small copy at once and the large one only after board@large landed, with no warning", async () => {
    vi.stubGlobal("__MOKU_GAME_DEV__", true);

    const { app, io, warnings } = await startBoard(packedOf([BOW_LARGE]));

    expect(app.flow.state().path).toBe("board");
    expect(app.assets.isLoaded("board")).toBe(true);

    io.control.gated = true;
    expect(app.flow.gate.answer({ intent: "open" })).toBe(true);
    await tick();

    // The window's state is committed; its node awaits board@large, which is held on the network.
    expect(app.model.store.snapshot().session).toEqual({ open: true });
    expect(io.held.map(entry => entry.url)).toEqual([`/${BOW_LARGE.path}`]);
    expect(app.assets.texture("board.items.bow")).toBeDefined();
    expect(app.assets.texture("board.items.bow#large")).toBeUndefined();
    expect(io.held).toHaveLength(1);

    io.releaseAll();
    await tick();

    expect(app.flow.state().path).toBe("window");
    expect(app.assets.texture("board.items.bow#large")).toBeDefined();
    expect(warnings.filter(line => line.includes("assets:"))).toEqual([]);
  });
});

describe("T11: an empty packed board@large (R3, R5)", () => {
  // Bug caught: the pack that shrank nothing writes board@large with no files, and a scene that names it never
  // enters, or the load warns.
  it("lets app.assets.load complete and the scene that names it enter, with no warning", async () => {
    const { app, io, warnings } = await startBoard(packedOf([]));

    await expect(app.assets.load("board@large")).resolves.toBeUndefined();
    expect(app.assets.isLoaded("board@large")).toBe(true);

    // Let it go again, so the window's scene meets it unloaded.
    app.assets.unload("board@large");
    expect(app.assets.isLoaded("board@large")).toBe(false);

    expect(app.flow.gate.answer({ intent: "open" })).toBe(true);
    await tick();

    expect(app.flow.state().path).toBe("window");
    expect(app.assets.isLoaded("board@large")).toBe(true);
    expect(io.fetched.some(url => url.includes("@large"))).toBe(false);
    expect(warnings.filter(line => line.includes("assets:"))).toEqual([]);
  });
});
