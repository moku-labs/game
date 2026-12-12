/**
 * @file assets plugin — the fixtures of the perf tests and benches. Not a test file. Each fixture builds the mock
 * plugin outside any measured window and hands back the call it measures: what the world calls when an element lost
 * `Exiting` (whether the bundles a leaving scene named may go, F51), a view's ask for a loaded key, and the victim pick
 * of a budget pass (F184).
 */
import { alloc } from "../../../../../tests/perf/alloc";
import type { NodeInfo } from "../../../flow/types";
import { lookupTexture } from "../../api";
import { pickVictim, releaseLeftBundles, releaseSceneLeft } from "../../budget";
import { blockBytes } from "../../ktx2";
import { neighbourhood } from "../../preload";
import { passReadyNode, stepReady } from "../../ready";
import { writeKtx2 } from "../../scan/pack/ktx2";
import { loadBundle } from "../../tiers";
import { createMockAssets, graphOf, leaving, manifestOf, sceneOf } from "../unit/mock-assets";

/** Calls before a window: the check reaches its optimized tier first. */
const WARM_CALLS = 30_000;

/** Calls of a window. */
const CALLS = 100_000;

/**
 * The heap bytes one call keeps: the call run until V8 optimized it, outside the window, then `alloc` over a window
 * of `CALLS`.
 *
 * @param fn - The call.
 * @returns Bytes per call.
 */
export function bytesPerCall(fn: () => void): number {
  for (let call = 0; call < WARM_CALLS; call += 1) fn();

  return alloc(fn, CALLS);
}

/** The frame a system of phase `sync` gets: one kept object, its game clock moved by the fixture. */
type Frame = { time: { elapsed: number } };

/**
 * One frame of the system `assets.ready` (F202): at rest, no `ready` waiting for a warm view, or while one waits for a
 * build that goes on, under its cap.
 *
 * @param waiting - Whether a `ready` waits for a warm view in work.
 * @returns The run the world makes in phase `sync`.
 */
export function readyStep(waiting: boolean): () => void {
  const mock = createMockAssets();
  const frame: Frame = { time: { elapsed: 0 } };

  if (waiting) {
    mock.world.left = 3;
    mock.ctx.state.readyWait = "warm";
    mock.ctx.state.readySince = 0;
  }

  // The fixture must measure the path it names.
  stepReady(mock.assetsCtx, frame);

  if (mock.ctx.state.readyWait !== (waiting ? "warm" : "none") || mock.flow.posted.length > 0) {
    throw new Error("readyStep: the wait is not as asked");
  }

  return () => stepReady(mock.assetsCtx, frame);
}

/**
 * One frame of the system `assets.ready` (F258) while a `ready` waits at rest for the renderer's pipeline warm-up: the
 * view rests, `warming()` stays true, the clock stands, so the wait stays under its cap (F-READY-CAP).
 *
 * @returns The run the world makes in phase `sync`.
 */
export function readyStepWarming(): () => void {
  const mock = createMockAssets();
  const frame: Frame = { time: { elapsed: 0 } };

  mock.renderer.warming = true;
  mock.ctx.state.readyWait = "warm";

  // The fixture must measure the path it names.
  stepReady(mock.assetsCtx, frame);

  if (mock.ctx.state.readyWait !== "warm" || mock.flow.posted.length > 0) {
    throw new Error("readyStepWarming: the wait is not as asked");
  }

  return () => stepReady(mock.assetsCtx, frame);
}

/**
 * The end of an exit while no scene leaves.
 *
 * @returns The call the world makes.
 */
export function exitEndNothingLeaves(): () => void {
  const mock = createMockAssets();

  return () => releaseSceneLeft(mock.assetsCtx);
}

/**
 * The end of one exit of many while a scene leaves: another element still carries `Exiting`, so nothing goes.
 *
 * @returns The call the world makes.
 */
export function exitEndStillExiting(): () => void {
  const mock = createMockAssets();

  mock.ctx.state.sceneLeaving = ["board.chains"];
  mock.ctx.state.exiting = 2;

  return () => releaseSceneLeft(mock.assetsCtx);
}

/**
 * The sync of a frame while a dropped `"leave"` bundle is still drawn by a view (a reward picture in flight, F246):
 * the retry asks `used` again and keeps it.
 *
 * @returns The call the world makes.
 */
export async function leftStillDrawn(): Promise<() => void> {
  const mock = createMockAssets({
    manifest: leaving(
      manifestOf({ board: { feature: "board", tier: "scene", keys: ["board.cell", "board.bg"] } }),
      "board"
    )
  });

  await mock.start();
  await loadBundle(mock.assetsCtx, "board", undefined, "request");
  mock.renderer.drawn.add("board.bg");
  mock.ctx.state.sceneLeaving = ["board"];
  releaseSceneLeft(mock.assetsCtx);

  // The fixture must measure the path it names.
  if (mock.ctx.state.leftDrawn.length !== 1 || !mock.api.isLoaded("board")) {
    throw new Error("leftStillDrawn: the bundle is not kept for a retry");
  }

  return () => releaseSceneLeft(mock.assetsCtx);
}

/**
 * The sync of a frame while a `"leave"` bundle the release of a rest found drawn is still drawn (a closed sheet's
 * pictures in its close, F295): the retry reads the features on the stack and asks `used` again, and keeps it.
 *
 * @returns The call the world makes.
 */
export async function restStillDrawn(): Promise<() => void> {
  const mock = createMockAssets({
    manifest: leaving(
      manifestOf({
        album: { feature: "album", tier: "lazy", keys: ["album.card", "album.cover"] }
      }),
      "album"
    )
  });

  await mock.start();
  await loadBundle(mock.assetsCtx, "album", undefined, "request");
  mock.flow.graph = graphOf({ "board.main": { board: { owner: "board" } } });
  mock.flow.stack = [{ flow: "board.main", node: "board", input: 0 }];
  mock.renderer.drawn.add("album.cover");
  releaseLeftBundles(mock.assetsCtx);

  // The fixture must measure the path it names.
  if (mock.ctx.state.restDrawn.length !== 1 || !mock.api.isLoaded("album")) {
    throw new Error("restStillDrawn: the bundle is not kept for a retry");
  }

  return () => releaseSceneLeft(mock.assetsCtx);
}

/**
 * The sync of a frame while a `"leave"` bundle no view draws is still held by a companion (`holds`: a confetti burst
 * of its texture flies on, F310): the retry asks `used`, then the companion, and keeps it.
 *
 * @returns The call the world makes.
 */
export async function restCompanionHeld(): Promise<() => void> {
  const mock = createMockAssets({
    manifest: leaving(
      manifestOf({ win: { feature: "win", tier: "lazy", keys: ["win.confetti", "win.ribbon"] } }),
      "win"
    )
  });

  await mock.start();
  await loadBundle(mock.assetsCtx, "win", undefined, "request");
  mock.api.companions.add({
    load: () => Promise.resolve(),
    unload: () => undefined,
    holds: (_bundle, keys) => keys.includes("win.ribbon")
  });
  releaseLeftBundles(mock.assetsCtx);

  // The fixture must measure the path it names.
  if (mock.ctx.state.restDrawn.length !== 1 || !mock.api.isLoaded("win")) {
    throw new Error("restCompanionHeld: the bundle is not kept for a retry");
  }

  return () => releaseSceneLeft(mock.assetsCtx);
}

/**
 * A view's ask for a key whose bundle is loaded: the hit path of the texture provider, which `renderer` calls for
 * every view after an invalidate (F184 keeps it as it was: a touch and a map read).
 *
 * @returns The call the renderer makes.
 */
export async function lookupHit(): Promise<() => void> {
  const mock = createMockAssets({
    manifest: manifestOf({
      board: { feature: "board", tier: "scene", keys: ["board.cell", "board.bg"] }
    })
  });

  await mock.start();
  await loadBundle(mock.assetsCtx, "board", undefined, "request");

  return () => void lookupTexture(mock.assetsCtx, "board.cell");
}

/**
 * A view's ask for a frame cut out of an atlas page that loaded as KTX2 (`astcAtlas`, F275): the hit path, as for a
 * page of WebP.
 *
 * @returns The call the renderer makes.
 */
export async function lookupAstcFrame(): Promise<() => void> {
  const page = { id: "ui/main-0", path: "ui/main-0.webp", width: 128, height: 128, mb: 0.063 };
  const mock = createMockAssets({
    manifest: {
      version: 2,
      bundles: {
        ui: {
          feature: "ui",
          tier: "scene",
          mb: 0.063,
          pages: [
            { ...page, astc: { path: "ui/main-0.ktx2", mb: 0.016, width: 128, height: 128 } }
          ],
          files: [
            {
              key: "ui.coin",
              width: 64,
              height: 64,
              mb: 0,
              atlas: { page: "ui/main-0", x: 2, y: 2, width: 64, height: 64 }
            }
          ]
        }
      }
    }
  });
  const file = writeKtx2({
    width: 128,
    height: 128,
    levels: [new Uint8Array(blockBytes(128, 128))]
  });
  const body = new ArrayBuffer(file.byteLength);

  new Uint8Array(body).set(file);
  mock.io.bodies.set("/ui/main-0.ktx2", body);
  Object.assign(mock.io, {
    compressed: () => true,
    createCompressedTexture: () => ({ id: "compressed" })
  });

  await mock.start();
  await loadBundle(mock.assetsCtx, "ui", undefined, "request");

  // The fixture must measure the path it names: the page is the KTX2, and the frame answers.
  if (mock.api.usage().textureMb > 0.02 || lookupTexture(mock.assetsCtx, "ui.coin") === undefined) {
    throw new Error("lookupAstcFrame: the page did not load as KTX2");
  }

  return () => void lookupTexture(mock.assetsCtx, "ui.coin");
}

/**
 * A board view's ask for the large copy of its picture while `board@large` is not loaded (change
 * 2026-11-30-two-sizes, delta-spec R5): a quiet miss, no load. With the dev flag on, the one warning of the bundle is
 * written here, outside the measured window; the caller stubs the flag, and the `afterEach` of the test file
 * (`lookup.perf.ts`) unstubs it.
 *
 * @returns The call the renderer makes.
 */
export async function lookupLargeMiss(): Promise<() => void> {
  const mock = createMockAssets({
    manifest: {
      version: 1,
      bundles: {
        board: {
          feature: "board",
          tier: "scene",
          mb: 0.141,
          files: [
            {
              key: "board.items.bow",
              path: "features/board/assets/items/bow.png",
              width: 192,
              height: 192,
              mb: 0.141,
              drawn: 42,
              drawnLarge: 128
            }
          ]
        },
        "board@large": { feature: "board", tier: "lazy", release: "leave", mb: 0, files: [] }
      }
    }
  });

  await mock.start();
  lookupTexture(mock.assetsCtx, "board.items.bow#large");

  // The fixture must measure the path it names: a quiet miss that loads nothing.
  if (mock.ctx.state.records.has("board@large")) {
    throw new Error("lookupLargeMiss: the miss started a load");
  }

  return () => void lookupTexture(mock.assetsCtx, "board.items.bow#large");
}

/**
 * A window's ask for a key whose base bundle `board` is not loaded while `board@large` is, as a pack writes it (F262):
 * the key answers its large copy and loads nothing.
 *
 * @returns The call the renderer makes.
 */
export async function lookupLargeAlone(): Promise<() => void> {
  const bow = {
    key: "board.items.bow",
    path: "features/board/assets/items/bow.png",
    width: 192,
    height: 192,
    mb: 0.141,
    drawn: 42,
    drawnLarge: 128
  };
  const mock = createMockAssets({
    manifest: {
      version: 1,
      bundles: {
        board: { feature: "board", tier: "scene", mb: 0.141, files: [bow] },
        "board@large": {
          feature: "board",
          tier: "lazy",
          release: "leave",
          mb: 0.141,
          files: [{ ...bow, key: "board.items.bow#large", drawn: 128 }]
        }
      }
    }
  });

  await mock.start();
  await loadBundle(mock.assetsCtx, "board@large", undefined, "request");

  // The fixture must measure the path it names: the large copy answers, the base bundle is never asked for.
  if (
    lookupTexture(mock.assetsCtx, "board.items.bow") === undefined ||
    mock.ctx.state.records.has("board")
  ) {
    throw new Error("lookupLargeAlone: the key did not answer its large copy");
  }

  return () => void lookupTexture(mock.assetsCtx, "board.items.bow");
}

/**
 * The victim pick of a budget pass over 20 loaded bundles of 3 keys each, every other one drawn by a view by its last
 * key, the oldest among them: the pick walks every record and asks `used` of each bundle older than its best so far.
 *
 * @returns The call `enforceBudget` makes once per eviction.
 */
export async function pickHalfDrawn(): Promise<() => void> {
  const names = Array.from({ length: 20 }, (_, index) => `b${index}`);
  const bundles = Object.fromEntries(
    names.map(name => [
      name,
      { feature: name, tier: "lazy", keys: [`${name}.one`, `${name}.two`, `${name}.three`] }
    ])
  );
  const mock = createMockAssets({ manifest: manifestOf(bundles) });

  await mock.start();

  for (const name of names) await loadBundle(mock.assetsCtx, name, undefined, "request");

  mock.renderer.drawn = new Set(
    names.filter((_, index) => index % 2 === 0).map(name => `${name}.three`)
  );

  return () => void pickVictim(mock.assetsCtx);
}

/**
 * The look-ahead of one rest on a hub with six windows, as A Memory Missing's ward rests between them (F194): each
 * window has a scene whose `bundles` reads the session, the manifest holds 48 bundles of 8 features, and the committed
 * state stays the same from one rest to the next.
 *
 * @returns The call the `flow:rest` hook makes through `startPreload`.
 */
export async function restLookAhead(): Promise<() => void> {
  const features = ["ward", "shop", "goals", "mail", "album", "daily", "quests", "storage"];
  const bundles: Record<string, { feature: string; tier: "feature" | "scene"; keys: string[] }> =
    {};

  for (const feature of features) {
    for (let index = 0; index < 6; index += 1) {
      bundles[`${feature}.${index}`] = {
        feature,
        tier: index === 0 ? "scene" : "feature",
        keys: [`${feature}.k${index}`]
      };
    }
  }

  const mock = createMockAssets({ manifest: manifestOf(bundles), preloadDepth: 2 });
  const windows = features.slice(1, 7);

  await mock.start();
  mock.flow.graph = graphOf(
    {
      main: {
        hub: { owner: "ward", scene: "ward", rest: true },
        ...Object.fromEntries(windows.map(name => [name, { owner: name, scene: name }]))
      }
    },
    { main: { hub: Object.fromEntries(windows.map(name => [`open.${name}`, name])) } }
  );
  mock.flow.stack = [{ flow: "main", node: "hub", input: 0 }];
  mock.model.session = { episode: "ep01" };
  mock.ctx.state.scenes = new Map(
    features.map(name => [
      name,
      sceneOf(name, `${name}.0`, ({ session }) => [
        `${(session as { episode: string }).episode}.${name}`
      ])
    ])
  );
  mock.ctx.state.featureOfFlow = new Map([["main", "ward"]]);
  mock.ctx.state.current = {
    path: "hub",
    flow: "main",
    node: "hub",
    rest: true,
    over: false,
    checkpoint: false,
    barrier: false,
    scene: "ward"
  } as NodeInfo;

  return () => void neighbourhood(mock.assetsCtx, 2);
}

/**
 * Builds the info of a node of the flow "main".
 *
 * @param node - The node's name.
 * @param rest - Whether the graph rests there.
 * @returns The info.
 */
function infoOf(node: string, rest: boolean): NodeInfo {
  return { path: node, flow: "main", node, rest, over: false, checkpoint: false, barrier: false };
}

/**
 * A node entered while no `ready` ask waits for its rest: the common case of every node (F204).
 *
 * @returns The call the `load` stage makes.
 */
export function readyNodeNoAsk(): () => void {
  const mock = createMockAssets();
  const board = infoOf("board", true);

  return () => passReadyNode(mock.assetsCtx, board);
}

/**
 * The first rest entered after a transit node's `ready` ask, a rest that does not list `ready`: the graph is read and
 * the ask ends. The ask is set again before each call (F204).
 *
 * @returns The call the `load` stage makes.
 */
export function readyNodeRestWithoutReady(): () => void {
  const mock = createMockAssets();
  const board = infoOf("board", true);
  const state = mock.assetsCtx.state;

  mock.flow.graph = graphOf({ main: { show: {}, board: { rest: true } } });

  return () => {
    state.readyPlace = "before";
    passReadyNode(mock.assetsCtx, board);
  };
}
