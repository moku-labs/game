import { afterEach, describe, expect, it, vi } from "vitest";
import { cue, music } from "../../descriptors";
import { createFakeContext } from "../fake-audio-context";
import { installFakeAudio, installFakeUrl } from "../fake-media";
import { createMockAudio, type MockAudio } from "./mock-audio";

/** A started plugin over the fake context. `unlock` says whether the context may run. */
function started(options: { unlock?: boolean; music?: "decode" | "stream" } = {}): MockAudio {
  const mock = createMockAudio({
    context: createFakeContext(),
    config: { music: options.music ?? "decode", journal: 10 }
  });

  mock.start();
  mock.state.unlocked = options.unlock ?? false;

  return mock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("cue", () => {
  it("decodes once on a locked context, starts no source and writes no journal entry", async () => {
    // Bug caught: a cue routed through playSfx/playMusic drops while locked, so the first
    // frame after the unlock would still wait for the decode.
    const mock = started();

    await expect(mock.fx("cue", cue("splash.theme"))).resolves.toBeUndefined();

    expect(mock.context?.decodes).toEqual(["splash.theme"]);
    expect(mock.context?.sources).toHaveLength(0);
    expect(mock.state.music).toBeUndefined();
    expect(mock.api.journal()).toEqual([]);
  });

  it("shares the cache with music: cue then music decodes once and the track starts", async () => {
    // Bug caught: a cue that decodes into a private cache makes `music` decode again.
    const mock = started({ unlock: true });

    await mock.fx("cue", cue("splash.theme"));
    await mock.fx("music", music("splash.theme"));

    expect(mock.context?.decodes).toEqual(["splash.theme"]);
    expect(mock.context?.sources).toHaveLength(1);
    expect(mock.state.music?.key).toBe("splash.theme");
  });

  it("resolves only after the decode resolved", async () => {
    // Bug caught: a handler that starts the decode and returns at once lets a node go on
    // before the track is ready.
    const mock = started();
    let finish: ((buffer: AudioBuffer) => void) | undefined;

    if (mock.context === undefined) throw new Error("no context");

    mock.context.decodeAudioData = () =>
      new Promise<AudioBuffer>(resolve => {
        finish = resolve;
      });

    let done = false;
    const running = mock.fx("cue", cue("splash.theme")).then(() => {
      done = true;
    });

    for (let index = 0; index < 5; index += 1) await Promise.resolve();

    expect(done).toBe(false);

    finish?.({} as unknown as AudioBuffer);
    await running;

    expect(done).toBe(true);
  });

  it('decodes nothing when the track will stream (music: "stream" with a media element)', async () => {
    // Bug caught: decoding a track that streams costs the memory the stream mode exists to save.
    installFakeAudio();
    installFakeUrl();

    const mock = started({ music: "stream" });

    await mock.fx("cue", cue("splash.theme"));

    expect(mock.context?.decodes).toEqual([]);
    expect(mock.state.decoded.size).toBe(0);
  });

  it('decodes at music: "stream" when there is no media element, as music does', async () => {
    // Bug caught: the stream check without the canStream fallback would leave the track cold
    // although `music` will decode it.
    const mock = started({ music: "stream" });

    vi.stubGlobal("Audio", undefined);
    await mock.fx("cue", cue("splash.theme"));

    expect(mock.context?.decodes).toEqual(["splash.theme"]);
  });

  it("resolves at once headless, with nothing decoded", async () => {
    // Bug caught: a handler that needs the context throws where a game runs without audio.
    const mock = createMockAudio();

    mock.start();

    await expect(mock.fx("cue", cue("splash.theme"))).resolves.toBeUndefined();
    expect(mock.state.decoded.size).toBe(0);
  });

  it("is registered not to run in a fast walk", () => {
    // Bug caught: a handler that runs in fast mode decodes during a walk that should cost nothing.
    const mock = started();
    const entry = mock.flow.registered.find(registration => registration.kind === "cue");

    expect(entry?.runInFast).toBe(false);
  });

  it("warns once for a key the assets do not carry, and resolves", async () => {
    // Bug caught: a missing key throws into the node or warns on every cue.
    const mock = started();

    mock.assets.missing.add("splash.gone");
    await expect(mock.fx("cue", cue("splash.gone"))).resolves.toBeUndefined();
    await mock.fx("cue", cue("splash.gone"));

    expect(mock.log.warn).toHaveBeenCalledTimes(1);
    expect(mock.context?.decodes).toEqual([]);
  });

  it("ignores a payload without a string key", async () => {
    // Bug caught: a hand-written descriptor with a bad key decodes "undefined".
    const mock = started();

    await mock.fx("cue", { kind: "cue", payload: {}, cosmetic: true });

    expect(mock.context?.decodes).toEqual([]);
    expect(mock.log.warn).not.toHaveBeenCalled();
  });

  it("keeps a cued buffer until its bundle unloads, then evicts it", async () => {
    // Bug caught: a cued key that never plays leaks its buffer past the bundle.
    const mock = started();

    await mock.fx("cue", cue("splash.theme"));
    await mock.fx("cue", cue("board.theme"));

    expect([...mock.state.decoded.keys()]).toEqual(["splash.theme", "board.theme"]);

    mock.hooks["assets:bundle-unloaded"]({
      bundle: "splash",
      tier: "scene",
      mb: 1,
      reason: "budget",
      keys: ["splash.theme"]
    });

    expect([...mock.state.decoded.keys()]).toEqual(["board.theme"]);
  });
});

describe("cue descriptor", () => {
  it("is frozen cosmetic data with the key in a frozen payload", () => {
    // Bug caught: a mutable or non-cosmetic descriptor would fail a node on a missing sound
    // and could be edited between the journal and the handler.
    const descriptor = cue("splash.theme");

    expect(descriptor).toEqual({ kind: "cue", payload: { key: "splash.theme" }, cosmetic: true });
    expect(Object.isFrozen(descriptor)).toBe(true);
    expect(Object.isFrozen(descriptor.payload)).toBe(true);
  });
});
