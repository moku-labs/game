/**
 * @file assets plugin — shared fakes for the unit tests. Not a test file: the unit project only
 * collects `*.test.ts`. The real plugin files run over a fake `flow`, a fake `renderer`, a fake
 * `model` and a fake `AssetsIo`, so nothing touches the network, a GPU or Pixi.
 */
import type { Log } from "@moku-labs/common/browser";
import { type Mock, vi } from "vitest";
import type { Require } from "../../../../config";
import type { FeatureDescription } from "../../../flow/features/types";
import type { Frame } from "../../../flow/runner/types";
import type {
  EnterCallback,
  Api as FlowApi,
  FlowGraph,
  FlowState,
  FxHandler,
  GraphNode,
  Stage,
  WorldEvent
} from "../../../flow/types";
import type { Json, Api as ModelApi } from "../../../model/types";
import type { Api as RendererApi, SliceFrame, TextureProvider } from "../../../renderer/types";
import type { SceneDefinition, SceneState } from "../../../scenes/types";
import type { Api as TimeApi } from "../../../time/types";
import type { Entity, Api as WorldApi } from "../../../world/types";
import { createAssetsApi } from "../../api";
import { connectAssets, startAssets, withDeps } from "../../lifecycle";
import { createAssetsState } from "../../state";
import type {
  Api,
  AssetsCtx,
  AssetsIo,
  Config,
  CreateTextureOptions,
  DecodedImage,
  FetchResponse,
  KernelSlice,
  Manifest,
  Texture
} from "../../types";

/** A texture the fake io handed out. `from` is the URL its bytes came from. */
export type FakeTexture = {
  id: string;
  from: string;
  nine: CreateTextureOptions["nine"];
  mips: CreateTextureOptions["mips"];
};

/** The pixel size of a decoded image. */
export type FakeSize = { width: number; height: number };

/** The size the fake decodes an image to when no test scripted one: what `manifestOf` gives a file. */
const DEFAULT_SIZE: FakeSize = { width: 128, height: 128 };

/** A slice the fake io cut. `page` is the id of the page texture, `frame` what the loader passed. */
export type FakeSlice = {
  id: string;
  page: string;
  frame: SliceFrame;
  nine: CreateTextureOptions["nine"];
};

/** One fetch the fake io is holding back. */
export type Held = { url: string; resolve: () => void; reject: (error: unknown) => void };

/** The fake I/O seam: a scripted network and a texture factory that counts. */
export type FakeIo = AssetsIo & {
  created: FakeTexture[];
  sliced: FakeSlice[];
  /** Textures and slices, in the order they were destroyed. */
  destroyed: Array<FakeTexture | FakeSlice>;
  fetched: string[];
  /** URL to the status the fake answers with. Missing means `200`. */
  status: Map<string, number>;
  /** URL to the `content-type` the fake answers with. Missing means no header. */
  contentTypes: Map<string, string>;
  /** URL to the text a `.fnt` fetch answers with. Missing means the URL itself. */
  texts: Map<string, string>;
  /** URL to the bytes an `.mp3` fetch answers with. Missing means the URL as UTF-8. */
  bodies: Map<string, ArrayBuffer>;
  /** URL to the pixel size its decoded image has. Missing means 128×128. */
  sizes: Map<string, FakeSize>;
  /** While `gated` is true every fetch waits for `release`. */
  control: { gated: boolean };
  held: Held[];
  release(match: (url: string) => boolean): void;
  releaseAll(): void;
};

/**
 * Builds the abort error a cancelled fetch rejects with.
 *
 * @returns An error whose `name` is `"AbortError"`.
 */
function abortError(): Error {
  const error = new Error("aborted");

  error.name = "AbortError";

  return error;
}

/**
 * Creates the fake I/O seam.
 *
 * @param manifest - What a fetch of the manifest URL answers with.
 * @returns The fake io plus its recordings.
 */
export function createFakeIo(manifest?: unknown): FakeIo {
  const created: FakeTexture[] = [];
  const sliced: FakeSlice[] = [];
  const destroyed: Array<FakeTexture | FakeSlice> = [];
  const fetched: string[] = [];
  const status = new Map<string, number>();
  const contentTypes = new Map<string, string>();
  const texts = new Map<string, string>();
  const bodies = new Map<string, ArrayBuffer>();
  const sizes = new Map<string, FakeSize>();
  const control = { gated: false };
  const held: Held[] = [];
  // A counter, not the length of `created`: a test that empties the list still gets a new id.
  const made = { textures: 0 };

  const io: FakeIo = {
    created,
    sliced,
    destroyed,
    fetched,
    status,
    contentTypes,
    texts,
    bodies,
    sizes,
    control,
    held,
    release: (match: (url: string) => boolean): void => {
      const pending = held.filter(entry => match(entry.url));

      for (const entry of pending) {
        const at = held.indexOf(entry);

        if (at !== -1) held.splice(at, 1);
        entry.resolve();
      }
    },
    releaseAll: (): void => {
      const pending = held.splice(0);

      for (const entry of pending) entry.resolve();
    },
    fetch: async (url: string, init: { signal: AbortSignal }): Promise<FetchResponse> => {
      fetched.push(url);

      if (control.gated) {
        await new Promise<void>((resolve, reject) => {
          held.push({ url, resolve, reject });
          init.signal.addEventListener("abort", () => reject(abortError()), { once: true });
        });
      }

      if (init.signal.aborted) throw abortError();

      const code = status.get(url) ?? 200;

      return {
        ok: code < 400,
        status: code,
        headers: {
          get: (name: string) =>
            // eslint-disable-next-line unicorn/no-null -- a `Response` answers a missing header with null.
            name.toLowerCase() === "content-type" ? (contentTypes.get(url) ?? null) : null
        },
        json: async () => manifest,
        blob: async () => new Blob([url]),
        text: async () => texts.get(url) ?? url,
        arrayBuffer: async () => bodies.get(url) ?? new TextEncoder().encode(url).buffer
      };
    },
    decode: async (blob: Blob): Promise<DecodedImage> => {
      const url = await blob.text();

      return { url, ...(sizes.get(url) ?? DEFAULT_SIZE) } as unknown as DecodedImage;
    },
    createTexture: (image: DecodedImage, options?: CreateTextureOptions): Texture => {
      made.textures += 1;

      const texture: FakeTexture = {
        id: `t${made.textures}`,
        from: (image as unknown as { url?: string }).url ?? "",
        nine: options?.nine,
        mips: options?.mips
      };

      created.push(texture);

      return texture as unknown as Texture;
    },
    sliceTexture: (page: Texture, frame: SliceFrame, options?: CreateTextureOptions): Texture => {
      const slice: FakeSlice = {
        id: `s${sliced.length + 1}`,
        page: (page as unknown as FakeTexture).id,
        frame,
        nine: options?.nine
      };

      sliced.push(slice);

      return slice as unknown as Texture;
    },
    destroyTexture: (texture: Texture): void => {
      destroyed.push(texture as unknown as FakeTexture | FakeSlice);
    }
  };

  return io;
}

/** What the fake `renderer` recorded. */
export type FakeRenderer = {
  ready: boolean;
  /** What `sync.warming()` answers: the pipeline warm-up has probes left, or filters are not handed over. */
  warming: boolean;
  invalidated: string[][];
  providers: TextureProvider[];
  /** `sync.textures.upload`: answers `true` at once unless a test scripts another answer. */
  upload: Mock<(textures: readonly Texture[]) => Promise<boolean>>;
  /**
   * The keys a view draws now, as the renderer's `byKey` table holds them: `sync.textures.used` answers from it.
   * Empty by default, so a test that draws nothing keeps the plain LRU.
   */
  drawn: Set<string>;
  api: RendererApi;
};

/** The fake `model`: the committed player and session `store.snapshot()` answers with. */
export type FakeModel = { player: Json; session: Json; api: ModelApi };

/** The fake `time`: the one member `assets` calls when a load settles. */
export type FakeTime = { wake: Mock<() => void>; api: TimeApi };

/** What the fake `flow` recorded and what it answers with. */
export type FakeFlow = {
  graph: FlowGraph;
  stack: Frame[];
  mode: "live" | "fast";
  path: string;
  features: Array<{ name: string; description: FeatureDescription }>;
  enter: Array<{ stage: Stage; callback: EnterCallback }>;
  handlers: Map<string, { run: FxHandler; runInFast: boolean }>;
  /** What `inbox.post` received, in order. */
  posted: WorldEvent[];
  api: FlowApi;
};

/** Everything a unit test drives the plugin with. */
export type MockAssets = {
  ctx: KernelSlice;
  assetsCtx: AssetsCtx;
  /** The same object `ctx.config` points at, writable: a test moves the budget or the depth. */
  config: Config;
  api: Api;
  io: FakeIo;
  log: Log.LogApi;
  emitted: Array<{ name: string; payload: unknown }>;
  flow: FakeFlow;
  renderer: FakeRenderer;
  time: FakeTime;
  model: FakeModel;
  world: FakeWorld;
  connect(): void;
  start(): Promise<void>;
};

/**
 * Creates the fake `time`: `wake` is a spy, so a test sees that a settled load woke the loop.
 *
 * @returns The fake time and its spy.
 */
function createFakeTime(): FakeTime {
  const wake: Mock<() => void> = vi.fn();

  return { wake, api: { wake } as unknown as TimeApi };
}

/**
 * Creates the fake `model`: `store.snapshot()` answers a frozen snapshot of the two fields a test
 * writes.
 *
 * @returns The fake model.
 */
function createFakeModel(): FakeModel {
  const fake: FakeModel = { player: {}, session: {}, api: undefined as unknown as ModelApi };

  // As the real store: the same snapshot while the two trees are the same.
  let last: { player: unknown; session: unknown; rng: unknown } | undefined;

  fake.api = {
    store: {
      snapshot: () => {
        if (last?.player === fake.player && last.session === fake.session) return last;

        last = Object.freeze({
          player: fake.player,
          session: fake.session,
          rng: { seed: 1, streams: {} }
        });

        return last;
      }
    }
  } as unknown as ModelApi;

  return fake;
}

/** What a system of the fake world gets: the rows (none) and the frame's `Time`. */
type FakeSystemRun = (rows: readonly unknown[], frame: { time: { elapsed: number } }) => void;

/** The fake `world`: the start and the end of an exit, as the world tells its `Exiting` listeners. */
export type FakeWorld = {
  /** Tags one entity `Exiting` and calls the `onAdded(Exiting)` listeners. */
  startExit(entity: Entity): void;
  /** Takes the tag off one entity and calls the `onRemoved(Exiting)` listeners. */
  endExit(entity: Entity): void;
  /** Runs the systems registered on the fake, as one phase `sync` does, at a game clock (`Time.elapsed`, 0 unless given). */
  sync(elapsed?: number): void;
  /**
   * What `projection.left()` answers: `Infinity` while nothing is built, a finite number while a test holds a warm view
   * in work. `waiting` is what `projection.waiting()` answers.
   */
  left: number;
  /** What `projection.waiting()` answers: a warm record waits with pending work under an owned motion. */
  waiting: boolean;
  api: WorldApi;
};

/**
 * Creates the fake `world`: `ecs.onAdded`, `ecs.onRemoved` and `ecs.system` keep what they get, the fake's calls run
 * them, and `projection.left()` reads the fake's `left`.
 *
 * @returns The fake world.
 */
function createFakeWorld(): FakeWorld {
  const added: Array<(entity: Entity) => void> = [];
  const removed: Array<(entity: Entity) => void> = [];
  const systems: Array<{ run: FakeSystemRun }> = [];
  const keep = (list: Array<(entity: Entity) => void>, listener: (entity: Entity) => void) => {
    list.push(listener);

    return () => {
      list.splice(list.indexOf(listener), 1);
    };
  };
  const fake: FakeWorld = {
    startExit: entity => {
      for (const listener of added) listener(entity);
    },
    endExit: entity => {
      for (const listener of removed) listener(entity);
    },
    sync: (elapsed = 0) => {
      for (const entry of systems) entry.run([], { time: { elapsed } });
    },
    left: Number.POSITIVE_INFINITY,
    waiting: false,
    api: {
      ecs: {
        onAdded: (_tag: unknown, listener: (entity: Entity) => void) => keep(added, listener),
        onRemoved: (_tag: unknown, listener: (entity: Entity) => void) => keep(removed, listener),
        system: (definition: { run: FakeSystemRun }) => {
          systems.push(definition);

          return () => {
            systems.splice(systems.indexOf(definition), 1);
          };
        }
      },
      projection: { left: () => fake.left, waiting: () => fake.waiting }
    } as unknown as WorldApi
  };

  return fake;
}

/**
 * Creates the engine log as spies.
 *
 * @returns A log whose every method is a spy.
 */
function createMockLog(): Log.LogApi {
  return {
    addSink: vi.fn(),
    clearSinks: vi.fn(),
    debug: vi.fn(),
    error: vi.fn(),
    expect: vi.fn(),
    info: vi.fn(),
    reset: vi.fn(),
    trace: vi.fn(() => []),
    warn: vi.fn()
  };
}

/**
 * Creates the fake `renderer`: no Pixi, only the seven texture members and `host.ready()`. `used` reads the
 * test's `drawn` set.
 *
 * @param io - The fake io whose texture factory the renderer hands out.
 * @returns The fake renderer and its recordings.
 */
function createFakeRenderer(io: FakeIo): FakeRenderer {
  const fake: FakeRenderer = {
    ready: false,
    warming: false,
    invalidated: [],
    providers: [],
    upload: vi.fn(async () => true),
    drawn: new Set(),
    api: undefined as unknown as RendererApi
  };

  fake.api = {
    host: { ready: () => fake.ready, kind: () => "none", canvas: () => undefined },
    sync: {
      hitTest: () => undefined,
      displayOf: () => undefined,
      warming: () => fake.warming,
      textures: {
        provide: (fn: TextureProvider): (() => void) => {
          fake.providers.push(fn);

          return () => {
            const at = fake.providers.indexOf(fn);

            if (at !== -1) fake.providers.splice(at, 1);
          };
        },
        create: io.createTexture,
        slice: io.sliceTexture,
        destroy: io.destroyTexture,
        invalidate: (keys: readonly string[]): void => {
          fake.invalidated.push([...keys]);
        },
        upload: (textures: readonly Texture[]): Promise<boolean> => fake.upload(textures),
        // By index, as the real one: an alloc test of a caller measures the caller, not an iterator.
        used: (keys: readonly string[]): boolean => {
          // eslint-disable-next-line unicorn/no-for-loop -- the indexed walk allocates nothing.
          for (let index = 0; index < keys.length; index += 1) {
            if (fake.drawn.has(keys[index] as string)) return true;
          }

          return false;
        }
      }
    },
    monitor: { event: vi.fn() }
  } as unknown as RendererApi;

  return fake;
}

/**
 * Creates the fake `flow`: the six members `assets` calls, each backed by a field a test writes.
 *
 * @returns The fake flow and its recordings.
 */
function createFakeFlow(): FakeFlow {
  const fake: FakeFlow = {
    graph: { main: "main", flows: {}, slots: {} },
    stack: [],
    mode: "live",
    path: "",
    features: [],
    enter: [],
    handlers: new Map(),
    posted: [],
    api: undefined as unknown as FlowApi
  };

  // As the real runner: the same state while the position and the mode are the same.
  let view: FlowState | undefined;

  fake.api = {
    describe: () => fake.graph,
    state: (): FlowState => {
      if (view?.path === fake.path && view.stack === fake.stack && view.mode === fake.mode)
        return view;

      view = { running: true, path: fake.path, stack: fake.stack, pending: {}, mode: fake.mode };

      return view;
    },
    onEnter: (stage: Stage, callback: EnterCallback): (() => void) => {
      const registration = { stage, callback };

      fake.enter.push(registration);

      return () => {
        const at = fake.enter.indexOf(registration);

        if (at !== -1) fake.enter.splice(at, 1);
      };
    },
    features: { all: () => fake.features },
    inbox: {
      post: (event: WorldEvent): void => {
        fake.posted.push(event);
      }
    },
    fx: {
      handle: (kind: string, run: FxHandler, options?: { runInFast?: boolean }): (() => void) => {
        fake.handlers.set(kind, { run, runInFast: options?.runInFast === true });

        return (): void => {
          fake.handlers.delete(kind);
        };
      }
    }
  } as unknown as FlowApi;

  return fake;
}

/**
 * Creates the mock plugin: the real state, the real API and the real lifecycle over the fakes.
 *
 * @param options - Config overrides. `io` defaults to the fake io.
 * @param manifestResponse - What a fetch of a manifest URL answers with.
 * @returns The context, the API, the fakes and the two lifecycle steps.
 */
export function createMockAssets(
  options: Partial<Config> = {},
  manifestResponse?: unknown
): MockAssets {
  const io = createFakeIo(manifestResponse);
  const config: Config = {
    manifest: undefined,
    textureBudgetMb: 192,
    preloadDepth: 2,
    baseUrl: undefined,
    io,
    ...options
  };
  const state = createAssetsState();
  const log = createMockLog();
  const emitted: Array<{ name: string; payload: unknown }> = [];
  const flow = createFakeFlow();
  const renderer = createFakeRenderer(io);
  const time = createFakeTime();
  const model = createFakeModel();
  const world = createFakeWorld();
  const apis: Record<string, unknown> = {
    world: world.api,
    flow: flow.api,
    renderer: renderer.api,
    time: time.api,
    model: model.api
  };

  const ctx: KernelSlice = {
    config,
    state,
    emit: (name: string, payload: unknown): void => {
      emitted.push({ name, payload });
    },
    global: {},
    log,
    require: ((plugin: { name: string }): unknown => apis[plugin.name]) as unknown as Require
  };

  return {
    ctx,
    config,
    assetsCtx: withDeps(ctx),
    api: createAssetsApi(ctx),
    io,
    log,
    emitted,
    flow,
    renderer,
    time,
    model,
    world,
    connect: (): void => connectAssets(ctx),
    start: (): Promise<void> => startAssets(ctx)
  };
}

/**
 * Builds a manifest with one file per key, each 128×128 (0.063 MB).
 *
 * @param bundles - Bundle name to its feature, tier and asset keys.
 * @returns A manifest ready for the config.
 */
export function manifestOf(
  bundles: Record<string, { feature: string; tier: string; keys: readonly string[] }>
): Manifest {
  const entries = Object.entries(bundles).map(([name, spec]) => {
    const files = spec.keys.map(key => ({
      key,
      path: `features/${spec.feature}/assets/${key.split(".").slice(1).join("/")}.png`,
      width: 128,
      height: 128,
      mb: 0.063
    }));

    return [
      name,
      {
        feature: spec.feature,
        tier: spec.tier,
        mb: Number((files.length * 0.063).toFixed(3)),
        files
      }
    ];
  });

  return { version: 1, bundles: Object.fromEntries(entries) } as Manifest;
}

/**
 * Builds a packed (v2) manifest: the bundle `ui` has one atlas page with three packed files, one
 * of them a nine-slice, and one loose file next to them.
 *
 * @returns A manifest ready for the config.
 */
export function packedManifest(): Manifest {
  return {
    version: 2,
    bundles: {
      ui: {
        feature: "ui",
        tier: "scene",
        mb: 1.916,
        pages: [
          { id: "ui/main-0", path: "ui/main-0-3b1d55a0c9.webp", width: 512, height: 512, mb: 1 }
        ],
        files: [
          { key: "ui.bg", path: "ui/ui.bg-5e0a71bd42.webp", width: 600, height: 400, mb: 0.916 },
          {
            key: "ui.icon-coin",
            width: 64,
            height: 64,
            mb: 0,
            atlas: { page: "ui/main-0", x: 2, y: 2, width: 64, height: 64 }
          },
          {
            key: "ui.icon-gear",
            width: 64,
            height: 64,
            mb: 0,
            atlas: { page: "ui/main-0", x: 68, y: 2, width: 64, height: 64 }
          },
          {
            key: "ui.panel",
            width: 256,
            height: 128,
            mb: 0,
            nine: { left: 48, top: 48, right: 48, bottom: 48 },
            atlas: { page: "ui/main-0", x: 2, y: 68, width: 256, height: 128 }
          }
        ]
      }
    }
  };
}

/**
 * Builds a scene declaration as `defineScene` makes it, with no layer and no projection.
 *
 * @param id - Id of the scene.
 * @param bundle - Its scene bundle.
 * @param bundles - What it names of the committed state, when it names more.
 * @returns The declaration.
 */
export function sceneOf(
  id: string,
  bundle: string,
  bundles?: (state: SceneState) => readonly string[]
): SceneDefinition {
  return {
    id,
    bundle,
    music: undefined,
    layers: [],
    projections: [],
    ...(bundles === undefined ? {} : { bundles })
  };
}

/** One node of `graphOf`: the feature that owns it, its scene and whether the graph rests there. */
export type NodeOf = { owner?: string; scene?: string; rest?: boolean };

/**
 * Builds the graph `flow.describe()` answers with: flow id to node name to the node's owner and
 * scene. Slots are empty; the start of a flow is its first node.
 *
 * @param flows - Flow id to its nodes.
 * @param edges - Flow id to node to outcome to target; none by default.
 * @returns The graph description.
 */
export function graphOf(
  flows: Record<string, Record<string, NodeOf>>,
  edges: Record<string, Record<string, Record<string, string>>> = {}
): FlowGraph {
  const described: FlowGraph["flows"] = {};

  for (const [flow, nodes] of Object.entries(flows)) {
    const entries: Record<string, GraphNode> = {};

    for (const [node, spec] of Object.entries(nodes)) {
      entries[node] = {
        flow,
        node,
        rest: spec.rest ?? false,
        over: false,
        checkpoint: false,
        barrier: false,
        outcomes: [],
        ...(spec.owner === undefined ? {} : { owner: spec.owner }),
        ...(spec.scene === undefined ? {} : { scene: spec.scene })
      };
    }

    described[flow] = {
      start: Object.keys(nodes)[0] ?? "",
      nodes: entries,
      edges: edges[flow] ?? {}
    };
  }

  return { main: Object.keys(flows)[0] ?? "", flows: described, slots: {} };
}

/**
 * Gives the named bundles of a manifest `release: "leave"`.
 *
 * @param manifest - The manifest.
 * @param names - The bundles that leave with their feature.
 * @returns A copy with those bundles changed.
 */
export function leaving(manifest: Manifest, ...names: string[]): Manifest {
  const bundles = Object.entries(manifest.bundles).map(([name, entry]) => [
    name,
    names.includes(name) ? { ...entry, release: "leave" as const } : entry
  ]);

  return { ...manifest, bundles: Object.fromEntries(bundles) as Manifest["bundles"] };
}
