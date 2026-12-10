import { describe, expect, it } from "vitest";
import { withDeps } from "../../lifecycle";
import { particlesUse } from "../../particles/system";
import { BUDGET, NOISE } from "./budgets";
import { bytesPerCall, orphansFixture, particlesFixture } from "./fixtures";

// ---------------------------------------------------------------------------
// Perf: the particle system of `effects` (change 2026-10-18-cheap-idle-tick, E2) — three local-space emitters
// following a still host, their streams held, then emitting.
// ---------------------------------------------------------------------------

describe("effects:particles, heap bytes per frame step", () => {
  it("3 emitters following a still host, streams held", () => {
    const { run } = particlesFixture(false);

    expect(bytesPerCall(run)).toBeLessThanOrEqual(BUDGET.particlesStill + NOISE);
  });

  it("3 streams emitting while they follow a still host", () => {
    const { run } = particlesFixture(true);

    expect(bytesPerCall(run)).toBeLessThanOrEqual(BUDGET.particlesEmitting + NOISE);
  });

  // Bug (F304): the flight turn or the size multiplier allocates per particle per frame (a boxed double, a closure, an
  // array), which a phone pays in GC pauses while a level-up shows hundreds of streaks.
  it("3 streams of flight and size emitting while they follow a still host", () => {
    const { run } = particlesFixture(true, "perf.streak");

    expect(bytesPerCall(run)).toBeLessThanOrEqual(BUDGET.particlesFlight + NOISE);
  });

  // F303: a world-space burst outlives the short timeline that spawned it, so orphans fly in ordinary play.
  it("3 orphans flying after their hosts left", () => {
    const { mock, run } = orphansFixture();

    expect(mock.state.orphans.size).toBe(3);
    expect(bytesPerCall(run)).toBeLessThanOrEqual(BUDGET.particlesOrphans + NOISE);
    expect(mock.state.orphans.size).toBe(3);
  });

  // F310: `assets` asks it on every budget pass and in every sync while a released bundle waits.
  it("the hold asked by assets over 3 emitting instances, none of the keys drawn: nothing", () => {
    const { mock } = particlesFixture(true);
    const ectx = withDeps(mock.ctx);
    const keys = Object.freeze(["other.one", "other.two"]);

    expect(particlesUse(ectx, keys)).toBe(false);
    expect(particlesUse(ectx, Object.freeze(["perf.puff"]))).toBe(true);
    expect(bytesPerCall(() => void particlesUse(ectx, keys))).toBeLessThanOrEqual(
      BUDGET.particlesHold + NOISE
    );
  });
});
