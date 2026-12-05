import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { haptic } from "../../../anim/timeline/steps";
import { kindOf } from "../../haptic";
import { createMockPlatform, type MockPlatform } from "./mock-platform";

/** A started mock with a provider. */
function started(): MockPlatform {
  const mock = createMockPlatform();

  mock.start();

  return mock;
}

describe("kindOf", () => {
  it("reads the kind of the descriptor anim builds", () => {
    expect(kindOf(haptic("success"))).toBe("success");
  });

  it("names a missing or non-string kind by its text", () => {
    expect(kindOf({ kind: "haptic" })).toBe("undefined");
    expect(kindOf({ kind: "haptic", payload: { kind: 3 } })).toBe("3");
    expect(kindOf({ kind: "haptic", payload: ["light"] })).toBe("undefined");
    // eslint-disable-next-line unicorn/no-null -- a JSON payload may be null.
    expect(kindOf({ kind: "haptic", payload: null })).toBe("undefined");
  });
});

/**
 * A reader of `{ vibration }`, the shape a game's player holds.
 *
 * @param player - The committed player.
 * @returns Whether vibration is on.
 */
function vibration(player: unknown): boolean {
  return (player as { vibration: boolean }).vibration;
}

/**
 * A started mock whose `haptics` reads `player.vibration`.
 *
 * @param player - The committed player.
 * @param player.vibration - Whether vibration is on.
 * @returns The started mock.
 */
function startedWith(player: { vibration: boolean }): MockPlatform {
  const mock = createMockPlatform({ config: { haptics: vibration } });

  mock.model.player = player;
  mock.start();

  return mock;
}

describe("the haptics switch", () => {
  // Bug: the switch is ignored, or only checked at start, and a silenced player still feels ticks.
  it("plays no tick and calls no provider when the reader answers false", () => {
    const mock = startedWith({ vibration: false });

    mock.fx(haptic("success"));

    expect(mock.fake.provider.haptic).not.toHaveBeenCalled();
  });

  // Bug: any reader silences ticks, `true` included.
  it("plays the tick when the reader answers true", () => {
    const mock = startedWith({ vibration: true });

    mock.fx(haptic("success"));

    expect(mock.fake.provider.haptic).toHaveBeenCalledExactlyOnceWith("success");
  });

  // Bug: the answer is cached, so a commit that flips the switch waits for a restart.
  it("follows the committed player between two ticks", () => {
    const mock = startedWith({ vibration: true });

    mock.fx(haptic("light"));
    mock.model.player = { vibration: false };
    mock.fx(haptic("medium"));
    mock.model.player = { vibration: true };
    mock.fx(haptic("heavy"));

    expect(mock.fake.provider.haptic.mock.calls).toEqual([["light"], ["heavy"]]);
  });

  // Bug: a missing reader mutes the phone, or reads a player that is not there.
  it("plays every tick without a reader", () => {
    const mock = started();

    mock.fx(haptic("selection"));

    expect(mock.fake.provider.haptic).toHaveBeenCalledWith("selection");
  });

  // Bug: a broken save or a faulty reader mutes haptics, or throws into the frame, or floods the log.
  it("plays the tick and warns once when the reader throws", () => {
    const failure = new Error("no settings in this save");
    const mock = createMockPlatform({
      config: {
        haptics: () => {
          throw failure;
        }
      }
    });

    mock.start();
    mock.fx(haptic("light"));
    mock.fx(haptic("light"));

    expect(mock.fake.provider.haptic).toHaveBeenCalledTimes(2);
    expect(mock.log.warn).toHaveBeenCalledExactlyOnceWith("platform: the haptics function failed");
  });

  // Bug: only a strict `false` may silence; a reader that answers nothing must not mute the phone.
  it("plays the tick when the reader answers something that is not a boolean", () => {
    const mock = createMockPlatform({
      config: { haptics: (() => undefined) as unknown as () => boolean }
    });

    mock.start();
    mock.fx(haptic("warning"));

    expect(mock.fake.provider.haptic).toHaveBeenCalledWith("warning");
  });

  // Bug: the switch reads the player for a kind that plays nothing anyway, or warns twice.
  it("does not ask the reader for an unknown kind", () => {
    const reader = vi.fn(() => true);
    const mock = createMockPlatform({ config: { haptics: reader } });

    mock.start();
    mock.fx({ kind: "haptic", payload: { kind: "buzz" } });

    expect(reader).not.toHaveBeenCalled();
  });
});

describe("the haptic handler", () => {
  beforeEach(() => {
    vi.stubGlobal("__MOKU_GAME_DEV__", true);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("hands a known kind to the provider and resolves at once", () => {
    const mock = started();

    expect(mock.fx(haptic("success"))).toBeUndefined();
    expect(mock.fake.provider.haptic).toHaveBeenCalledWith("success");
  });

  it("plays every one of the seven kinds", () => {
    const mock = started();

    for (const kind of ["light", "medium", "heavy", "selection", "success", "warning", "error"]) {
      mock.fx({ kind: "haptic", payload: { kind } });
    }

    expect(mock.fake.provider.haptic).toHaveBeenCalledTimes(7);
  });

  it("warns once per unknown kind in a dev build and plays nothing", () => {
    const mock = started();

    mock.fx({ kind: "haptic", payload: { kind: "buzz" } });
    mock.fx({ kind: "haptic", payload: { kind: "buzz" } });
    mock.fx({ kind: "haptic", payload: { kind: "rumble" } });
    mock.fx({ kind: "haptic" });

    expect(mock.fake.provider.haptic).not.toHaveBeenCalled();
    expect(mock.log.warn).toHaveBeenCalledTimes(3);
    expect(mock.log.warn).toHaveBeenNthCalledWith(1, "platform: unknown haptic kind", {
      kind: "buzz"
    });
    expect(mock.log.warn).toHaveBeenNthCalledWith(2, "platform: unknown haptic kind", {
      kind: "rumble"
    });
    expect(mock.log.warn).toHaveBeenNthCalledWith(3, "platform: unknown haptic kind", {
      kind: "undefined"
    });
  });

  it("stays silent about an unknown kind in a production build", () => {
    vi.unstubAllGlobals();

    const mock = started();

    mock.fx({ kind: "haptic", payload: { kind: "buzz" } });

    expect(mock.log.warn).not.toHaveBeenCalled();
    expect(mock.fake.provider.haptic).not.toHaveBeenCalled();
  });

  it("logs a provider that throws instead of throwing into the frame", () => {
    const mock = started();
    const failure = new Error("no motor");

    mock.fake.provider.haptic.mockImplementation(() => {
      throw failure;
    });

    expect(() => mock.fx(haptic("light"))).not.toThrow();
    expect(mock.log.error).toHaveBeenCalledWith(
      "platform: the provider failed",
      { method: "haptic" },
      failure
    );
  });
});
