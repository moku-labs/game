import type { Log } from "@moku-labs/common/browser";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRngView } from "../../rng/api";
import { createModelState } from "../../state";
import { createStoreApi } from "../../store/api";
import { memory, saveOf } from "../../store/providers/memory";
import type { Config, Json, ModelCtx } from "../../types";

// ---------------------------------------------------------------------------
// store.fresh and the new player of load(): the trees, the seed and the id of a new player
// ---------------------------------------------------------------------------

const createMockLog = (): Log.LogApi => ({
  addSink: vi.fn(),
  clearSinks: vi.fn(),
  debug: vi.fn(),
  error: vi.fn(),
  expect: vi.fn(),
  info: vi.fn(),
  reset: vi.fn(),
  trace: vi.fn(() => []),
  warn: vi.fn()
});

const setup = (config: Partial<Config> = {}, provider = memory()) => {
  const resolved: Config = {
    playerProvider: provider,
    initialPlayer: { coins: 0 },
    initialSession: { screen: "boot" },
    seed: 42,
    schemaVersion: 1,
    migrations: [],
    ...config
  };
  const state = createModelState({ config: resolved });
  const ctx: ModelCtx = {
    config: resolved,
    emit: vi.fn(),
    global: {},
    log: createMockLog(),
    state
  };

  return { api: createStoreApi(ctx, { createRngView }), config: resolved, provider, state };
};

/** The bytes the stubbed `getRandomValues` hands a 16-byte request: byte 6 and byte 8 need the masks. */
const uuidBytes = [
  0x00, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0xf8, 0x99, 0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff
];

/** A UUID v4 in lowercase hex, 8-4-4-4-12. */
const uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/**
 * Stubs `crypto`: a seed request gets 123456789, a 16-byte request gets `uuidBytes`.
 *
 * @returns The two spies.
 */
const stubCrypto = () => {
  const getRandomValues = vi.fn(<View extends ArrayBufferView>(view: View): View => {
    if (view instanceof Uint32Array) view.fill(123_456_789);
    if (view instanceof Uint8Array) view.set(uuidBytes);

    return view;
  });
  const randomUUID = vi.fn(() => "11111111-1111-4111-8111-111111111111");

  vi.stubGlobal("crypto", { getRandomValues, randomUUID });

  return { getRandomValues, randomUUID };
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("store.fresh", () => {
  it("answers the seed, the initial session and a player built with the pinned id per new player", () => {
    const initialPlayer = vi.fn((id: string): Json => ({ coins: 0, id }));
    const { api } = setup({ initialPlayer, seed: 42 });

    expect(api.fresh()).toEqual({
      player: { coins: 0, id: "00000000-0000-4000-8000-0000002a0000" },
      session: { screen: "boot" },
      rng: { seed: 42, streams: {} }
    });
    expect(api.fresh().player).toEqual({ coins: 0, id: "00000000-0000-4000-8000-0000002a0001" });
    expect(initialPlayer.mock.calls).toEqual([
      ["00000000-0000-4000-8000-0000002a0000"],
      ["00000000-0000-4000-8000-0000002a0001"]
    ]);
  });

  it("draws the seed and a random UUID v4 from getRandomValues on a from-save seed", () => {
    const { getRandomValues, randomUUID } = stubCrypto();
    const initialPlayer = vi.fn((id: string): Json => ({ id }));
    const { api } = setup({ initialPlayer, seed: "from-save" });

    const fresh = api.fresh();
    const id = initialPlayer.mock.calls[0]?.[0];

    expect(fresh.rng).toEqual({ seed: 123_456_789, streams: {} });
    expect(id).toBe("00112233-4455-4677-b899-aabbccddeeff");
    expect(id).toMatch(uuidV4);
    expect(getRandomValues).toHaveBeenCalledTimes(2);
    expect(randomUUID).not.toHaveBeenCalled();
  });

  // Bug: a game that pins its seed gave every install of the real page the same id.
  it("draws a random id from getRandomValues and keeps the pinned seed when ids is random", () => {
    const { getRandomValues } = stubCrypto();
    const initialPlayer = vi.fn((id: string): Json => ({ id }));
    const { api } = setup({ initialPlayer, seed: 7, ids: "random" });

    expect(api.fresh()).toMatchObject({
      player: { id: "00112233-4455-4677-b899-aabbccddeeff" },
      rng: { seed: 7, streams: {} }
    });
    // One 16-byte request for the id; the pinned seed draws nothing.
    expect(getRandomValues).toHaveBeenCalledTimes(1);
  });

  it("pins the id of a from-save seed when ids is pinned", () => {
    stubCrypto();
    const initialPlayer = vi.fn((id: string): Json => ({ id }));
    const { api } = setup({ initialPlayer, seed: "from-save", ids: "pinned" });

    expect(api.fresh()).toMatchObject({
      player: { id: "00000000-0000-4000-8000-075bcd150000" },
      rng: { seed: 123_456_789 }
    });
  });

  it("builds the player from the argument, clones an object initialPlayer and leaves the game's object unfrozen", () => {
    const initialPlayer = vi.fn((): Json => ({ coins: 0 }));
    const { api } = setup({ initialPlayer });
    const built = { coins: 9 };

    expect(api.fresh({ player: () => built }).player).toEqual({ coins: 9 });
    expect(initialPlayer).not.toHaveBeenCalled();
    expect(Object.isFrozen(built)).toBe(false);

    const object = setup({ initialPlayer: { coins: 3 } });
    const player = object.api.fresh().player;

    expect(player).toEqual({ coins: 3 });
    expect(player).not.toBe(object.config.initialPlayer);
    expect(Object.isFrozen(object.config.initialPlayer)).toBe(false);
  });

  it("applies nothing: snapshot, pending and rest point stay as they were", async () => {
    const { api, state } = setup();

    await api.load();

    const transaction = api.begin();

    (transaction.player as { coins: number }).coins = 5;
    transaction.commit();

    const before = {
      snapshot: api.snapshot(),
      pending: state.store.pending,
      restPoint: state.store.restPoint
    };

    api.fresh({ player: () => ({ coins: 100 }) });

    expect(api.snapshot()).toBe(before.snapshot);
    expect(state.store.pending).toBe(before.pending);
    expect(state.store.pending).toHaveLength(1);
    expect(state.store.restPoint).toBe(before.restPoint);
  });
});

describe("load and a function initialPlayer", () => {
  it("stores a new player built with the count-0 id, and the next fresh player gets count 1", async () => {
    const initialPlayer = vi.fn((id: string): Json => ({ id }));
    const { api, provider } = setup({ initialPlayer });

    await api.load();

    expect(api.snapshot().player).toEqual({ id: "00000000-0000-4000-8000-0000002a0000" });
    // The provider holds the new player's whole document from the load on.
    expect(provider.calls).toEqual([
      { method: "load" },
      {
        method: "commit",
        patches: [
          {
            op: "replace",
            path: [],
            value: {
              player: { id: "00000000-0000-4000-8000-0000002a0000" },
              rng: { seed: 42, streams: {} }
            }
          }
        ],
        version: 1
      }
    ]);
    expect(api.fresh().player).toEqual({ id: "00000000-0000-4000-8000-0000002a0001" });
  });

  it("never calls the function for a stored save: the placeholder player is {} and load reads the save", async () => {
    const initialPlayer = vi.fn((id: string): Json => ({ id }));
    const { api } = setup(
      { initialPlayer },
      memory({ state: saveOf({ coins: 5 }, 42), version: 1 })
    );

    expect(api.snapshot().player).toEqual({});

    await api.load();

    expect(api.snapshot().player).toEqual({ coins: 5 });
    expect(initialPlayer).not.toHaveBeenCalled();
  });
});
