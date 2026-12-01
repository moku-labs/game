import { describe, expect, it } from "vitest";
import type { FeatureFilter } from "../../../flow/types";
import { FakeTexture } from "../../../renderer/__tests__/fake-pixi";
import { Glow, Outline } from "../../filters/builtins";
import { createWarmFilter } from "../../filters/instance";
import { checksSettled, warmDefinitions } from "../../filters/warm";
import {
  FakeFxAlphaFilter,
  FakeFxBlurFilter,
  FakeFxColorMatrixFilter,
  FakeFxDisplacementFilter,
  type FakeFxFilter,
  FakeFxGpuProgram,
  FakeFxNoiseFilter
} from "../fake-effects-pixi";
import { Along, Bad, Hazy, Small, Smaller, Soft, SoftDim, Veiled } from "../filter-fixtures";
import { createMockEffects, type MockEffects } from "./mock-effects";

// ---------------------------------------------------------------------------
// Unit test: the warm hooks spec 27 builds its probes from. The checks settle
// after the last answer; the list holds every definition an instance can draw
// whose check answered ok, each once, and none that failed.
// ---------------------------------------------------------------------------

/** Lets the compilation info resolve. */
async function settle(): Promise<void> {
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
}

/**
 * A started mock on WebGPU with the device the WGSL check compiles on; `Bad` does not compile.
 *
 * @param filters - The filters of the one feature.
 * @returns The mock.
 */
function started(filters: readonly FeatureFilter[]): MockEffects {
  const mock = createMockEffects();

  mock.renderer.device = mock.gpu.device;
  mock.gpu.answer = code =>
    code === Bad.filter.source ? [{ type: "error", lineNum: 1, linePos: 1, message: "bad" }] : [];
  mock.features.push({ name: "fixture", description: { filters } });
  mock.start();

  return mock;
}

describe("the warm hooks", () => {
  it("settles after the last answer, not before", async () => {
    const held = Promise.withResolvers<void>();
    let settled = false;
    const mock = started([Soft]);

    mock.gpu.waits.set(Along.filter.source, held.promise);
    checksSettled(mock.ectx).then(() => {
      settled = true;
    });
    mock.frame();
    await settle();

    expect(settled).toBe(false);

    held.resolve();
    await settle();

    expect(settled).toBe(true);
  });

  it("lists every checked definition once, in check order, and none that failed", async () => {
    const mock = started([Soft, Veiled, Hazy]);

    mock.frame();
    await settle();

    expect(
      warmDefinitions(mock.ectx).map(entry => [entry.definition.id, entry.role, entry.kind])
    ).toEqual([
      [Glow.filter.id, "kind", "effects.glow"],
      [Outline.filter.id, "kind", "effects.outline"],
      [Soft.filter.id, "kind", "fixture.soft"],
      [Small.filter.id, "stage", "fixture.soft"],
      [Smaller.filter.id, "stage", "fixture.soft"],
      [Along.filter.id, "stage", "fixture.soft"],
      [Veiled.filter.id, "kind", "fixture.veiled"],
      [SoftDim.filter.id, "fallback", "fixture.veiled"]
    ]);
  });

  it("builds a probe over the definition's programs, its inputs bound to the empty texture, and destroys it", () => {
    const mock = started([Soft]);
    const probe = createWarmFilter(mock.pixi.module, Soft.filter);
    const filter = probe.filter as unknown as FakeFxFilter;

    expect(filter.resources.softTexture).toBe(mock.pixi.module.Texture.EMPTY.source);
    expect(
      (filter.options.gpuProgram as { options: { fragment: { source: string } } }).options.fragment
        .source
    ).toBe(Soft.filter.source);

    probe.destroy();

    expect(filter.destroyed).toBe(true);
  });
});

/** The Pixi-core kinds in registration order, as the hand-over names them. */
const CORE = ["blur", "colorMatrix", "noise", "displacement", "alpha"];

/**
 * Names a filter handed to the renderer: the definition id of one of ours, the kind of a Pixi-core one.
 *
 * @param filter - The handed filter.
 * @returns Its name.
 */
function nameOf(filter: unknown): string {
  if (filter instanceof FakeFxBlurFilter) return "blur";
  if (filter instanceof FakeFxColorMatrixFilter) return "colorMatrix";
  if (filter instanceof FakeFxNoiseFilter) return "noise";
  if (filter instanceof FakeFxDisplacementFilter) return "displacement";
  if (filter instanceof FakeFxAlphaFilter) return "alpha";

  const program = (filter as FakeFxFilter).options.gpuProgram as { options: { name: string } };

  return program.options.name;
}

/**
 * The names of every filter handed to `renderer.sync.filters.warm`, in order.
 *
 * @param mock - The mock.
 * @returns The names.
 */
function handed(mock: MockEffects): string[] {
  return mock.renderer.warms.map(filter => nameOf(filter));
}

describe("the warm-up hand-over (spec 27 F4)", () => {
  // Bug: a probe of an unchecked shader is drawn: a broken program in the splash's first frame.
  it("nothing is handed over before the checks settled", async () => {
    const held = Promise.withResolvers<void>();
    const mock = started([Soft]);

    mock.renderer.warmAnswer = "later";
    mock.gpu.waits.set(Along.filter.source, held.promise);
    mock.frame();
    await settle();

    expect(mock.renderer.warms).toEqual([]);

    held.resolve();
    await settle();

    expect(handed(mock)).toContain(Soft.filter.id);
  });

  // Bug: a stage or a fallback is never warmed, and the first sheet compiles it in the frame it opens in.
  it("every definition warmDefinitions lists is handed over once, in its order: bodies, stages and fallbacks", async () => {
    const mock = started([Soft, Veiled, Hazy]);

    mock.renderer.warmAnswer = "later";
    mock.frame();
    await settle();
    mock.frame();
    await settle();

    expect(handed(mock)).toEqual([
      ...CORE,
      ...warmDefinitions(mock.ectx).map(entry => entry.definition.id)
    ]);
    expect(handed(mock).slice(5)).toEqual([
      Glow.filter.id,
      Outline.filter.id,
      Soft.filter.id,
      Small.filter.id,
      Smaller.filter.id,
      Along.filter.id,
      Veiled.filter.id,
      SoftDim.filter.id
    ]);
  });

  // Bug: the probe of a shader that does not compile is drawn; or a broken kind's fallback is cold the day it is needed.
  it("a definition that failed its check is never handed over; a broken kind's fallback is", async () => {
    const mock = started([Hazy]);

    mock.renderer.warmAnswer = "later";
    mock.frame();
    await settle();

    expect(handed(mock)).toEqual([...CORE, Glow.filter.id, Outline.filter.id, SoftDim.filter.id]);
    expect(handed(mock)).not.toContain(Bad.filter.id);
    expect(handed(mock)).not.toContain(Hazy.filter.id);
  });

  // Bug: a Displacement probe waits for a map that no screen has loaded yet, and its pipeline is never warmed.
  it("every Pixi-core kind is handed over with its defaults, a Displacement without its map", async () => {
    const mock = started([]);

    mock.renderer.warmAnswer = "later";
    mock.frame();
    await settle();

    const blur = mock.renderer.warms.find(filter => filter instanceof FakeFxBlurFilter);
    const displacement = mock.renderer.warms.find(
      filter => filter instanceof FakeFxDisplacementFilter
    ) as unknown as FakeFxDisplacementFilter | undefined;

    expect(handed(mock).slice(0, 5)).toEqual(CORE);
    // The defaults of Blur: strength 8.
    expect((blur as unknown as FakeFxBlurFilter).strength).toBe(8);
    expect(displacement?.sprite.texture).toBe(FakeTexture.WHITE);
  });

  // Bug: the Alpha probe is built at its default alpha 1 and switched off like any Alpha at 1: Pixi skips it, and its
  // pipeline compiles in the frame of the first fade.
  it("the Alpha probe is handed over switched on, though its default alpha is 1", async () => {
    const mock = started([]);

    mock.renderer.warmAnswer = "later";
    mock.frame();
    await settle();

    const alpha = mock.renderer.warms.find(filter => filter instanceof FakeFxAlphaFilter);

    expect(alpha?.enabled).toBe(true);
  });

  // Bug: with nothing to warm (warm: 0) every probe is built, a program compiled for each, and kept for the app's life.
  it("when the renderer has nothing to warm the probe is destroyed and no further probe is built", async () => {
    const mock = started([Soft]);

    mock.frame();

    // The checks compiled their modules; from here on, only the probes could build a program.
    const programs = FakeFxGpuProgram.made.length;

    await settle();

    expect(handed(mock)).toEqual(["blur"]);
    expect((mock.renderer.warms[0] as unknown as FakeFxBlurFilter).destroyed).toBe(true);
    // No program of a game's shader was built for the probes.
    expect(FakeFxGpuProgram.made).toHaveLength(programs);
    expect(mock.state.warm.probes).toEqual([]);

    mock.frame();
    await settle();

    expect(mock.renderer.warms).toHaveLength(1);
  });

  // Bug: the probes outlive the app, with their uniform buffers.
  it("the probes are destroyed when the app stops", async () => {
    const mock = started([Soft]);

    mock.renderer.warmAnswer = "later";
    mock.frame();
    await settle();

    const probes = [...mock.renderer.warms] as unknown as FakeFxFilter[];

    expect(probes.length).toBeGreaterThan(5);
    expect(probes.some(probe => probe.destroyed)).toBe(false);

    mock.stop();

    expect(probes.every(probe => probe.destroyed)).toBe(true);
    expect(mock.state.warm).toEqual({ started: false, core: [], probes: [] });
  });
});

/**
 * A mock started the way `app.start` does it, with the renderer up: the checks and the warm-up begin in `onStart`.
 *
 * @param filters - The filters of the one feature.
 * @returns The mock.
 */
function startedWithHost(filters: readonly FeatureFilter[]): MockEffects {
  const mock = createMockEffects();

  mock.renderer.device = mock.gpu.device;
  mock.renderer.warmAnswer = "later";
  mock.features.push({ name: "fixture", description: { filters } });
  mock.start(true);

  return mock;
}

describe("the start in app.start (F258)", () => {
  // Bug: the probes wait for the first world frame, which a splash that draws its first frames before the world's
  // first run (or a long scene build) never gives in time: the warm-up ends after `ready`.
  it("begins the checks and the hand-over with a ready host before any frame ran", async () => {
    const mock = startedWithHost([Soft]);

    expect(mock.state.checks.started).toBe(true);
    expect(mock.state.warm.started).toBe(true);

    await settle();

    expect(handed(mock)).toEqual([
      ...CORE,
      ...warmDefinitions(mock.ectx).map(entry => entry.definition.id)
    ]);
    expect(handed(mock)).toContain(Soft.filter.id);
  });

  // Bug: the token is taken after the checks started, or never: `warming()` goes false in the gap and `ready` posts
  // before the filters are even handed over.
  it("takes the renderer's token before the checks start and releases it after the last probe was handed", async () => {
    const held = Promise.withResolvers<void>();
    const mock = createMockEffects();

    mock.renderer.device = mock.gpu.device;
    mock.renderer.warmAnswer = "later";
    mock.gpu.waits.set(Along.filter.source, held.promise);
    mock.features.push({ name: "fixture", description: { filters: [Soft] } });
    mock.start(true);
    await settle();

    expect(mock.renderer.expects).toHaveLength(1);
    expect(mock.renderer.expects[0]?.checksStarted).toBe(false);
    // The checks wait on `Along`: the token is open and nothing was handed.
    expect(mock.renderer.expects[0]?.releasedAfterWarms).toBeUndefined();
    expect(mock.renderer.warms).toEqual([]);

    held.resolve();
    await settle();

    expect(mock.renderer.warms.length).toBeGreaterThan(5);
    expect(mock.renderer.expects[0]?.releasedAfterWarms).toBe(mock.renderer.warms.length);
    expect(mock.state.warm.expectRelease).toBeUndefined();
  });

  // Bug: a renderer with nothing to warm answers false at once and the token stays open: `ready` waits for ever.
  it("releases the token when the first answer is false, after that one probe", async () => {
    const mock = createMockEffects();

    mock.renderer.device = mock.gpu.device;
    mock.features.push({ name: "fixture", description: { filters: [Soft] } });
    mock.start(true);
    await settle();

    expect(mock.renderer.warms).toHaveLength(1);
    expect(mock.renderer.expects[0]?.releasedAfterWarms).toBe(1);
    expect(mock.state.warm.expectRelease).toBeUndefined();
  });

  // Bug: a rejected `checks.settled` leaves the hand-over without an end: the token stays open, `warming()` stays true
  // and a live `ready` waits with no cap until stop.
  it("checks that reject still release the hand-over token (warming() ends)", async () => {
    const mock = createMockEffects();

    mock.renderer.device = mock.gpu.device;
    mock.renderer.warmAnswer = "later";
    mock.features.push({ name: "fixture", description: { filters: [Soft] } });
    (mock.state.checks as { settled: Promise<void> }).settled = Promise.reject(new Error("boom"));
    mock.start(true);
    await settle();

    expect(mock.renderer.expects).toHaveLength(1);
    expect(mock.renderer.expects[0]?.releases).toBe(1);
    expect(mock.renderer.warms).toEqual([]);
    expect(mock.state.warm.expectRelease).toBeUndefined();
  });

  // Bug: an app that stops while its checks wait keeps the renderer warming, and a later hand-over of the dead run
  // pushes probes into the next one.
  it("releases the token at stop, and a hand-over of the stopped run hands nothing over", async () => {
    const mock = startedWithHost([Soft]);

    mock.stop();

    expect(mock.renderer.expects[0]?.releasedAfterWarms).toBe(0);
    expect(mock.state.warm.expectRelease).toBeUndefined();

    await settle();

    expect(mock.renderer.warms).toEqual([]);
  });

  // Bug: the host is not ready in `onStart` (a renderer that mounts late): nothing ever starts the checks, or the token
  // is taken after them and the gap lets `ready` through.
  it("with the host not ready at start, the first frame with one begins them and takes the token first", async () => {
    const mock = createMockEffects();

    mock.renderer.device = mock.gpu.device;
    mock.renderer.warmAnswer = "later";
    mock.features.push({ name: "fixture", description: { filters: [Soft] } });
    mock.start();

    expect(mock.state.checks.started).toBe(false);
    expect(mock.state.warm.started).toBe(false);
    expect(mock.renderer.expects).toEqual([]);

    mock.frame();
    await settle();

    expect(mock.state.checks.started).toBe(true);
    expect(mock.renderer.expects).toHaveLength(1);
    expect(mock.renderer.expects[0]?.checksStarted).toBe(false);
    expect(handed(mock)).toContain(Soft.filter.id);
  });

  // Bug: the fallback of the system starts a second hand-over after `onStart` did: every probe handed twice, a second
  // token never released.
  it("a frame after a start with a ready host starts nothing again", async () => {
    const mock = startedWithHost([Soft]);

    mock.frame();
    await settle();
    mock.frame();
    await settle();

    expect(mock.renderer.expects).toHaveLength(1);
    expect(new Set(handed(mock)).size).toBe(handed(mock).length);
  });
});

describe("a restart of the app (F258)", () => {
  // Bug: the hand-over of the stopped run ends after the next start and clears the token of the new run: the next stop
  // finds nothing to release and `ready` waits for ever.
  it("a hand-over of the old run that ends late leaves the new run's token in place", async () => {
    const held = Promise.withResolvers<void>();
    const mock = createMockEffects();

    mock.features.push({ name: "fixture", description: { filters: [Soft] } });
    // No device: the first run's checks answer ok at once, its hand-over waits one tick and ends after the new start.
    mock.start(true);
    mock.stop();
    mock.renderer.device = mock.gpu.device;
    mock.gpu.waits.set(Along.filter.source, held.promise);
    mock.start(true);
    await settle();

    expect(mock.renderer.expects).toHaveLength(2);
    expect(mock.state.warm.expectRelease).toBeDefined();

    mock.stop();

    expect(mock.renderer.expects[1]?.releasedAfterWarms).toBe(0);
  });
});
