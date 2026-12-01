import { describe, expect, it } from "vitest";
import { createEffectsState } from "../../state";

// ---------------------------------------------------------------------------
// Unit test: createEffectsState
// ---------------------------------------------------------------------------

describe("createEffectsState", () => {
  it("gives every app its own tables", () => {
    const first = createEffectsState();
    const second = createEffectsState();

    first.warned.add("emitter:fx.stars");
    first.broken.add("glow");
    first.checks.waiting = 3;
    first.removers.push(() => {});
    first.over.passes = 3;

    expect(second.warned.size).toBe(0);
    expect(second.broken.size).toBe(0);
    expect(second.checks.waiting).toBe(0);
    expect(second.removers).toEqual([]);
    expect(second.over.passes).toBe(0);
    expect(second.views).not.toBe(first.views);
    expect(second.instances).not.toBe(first.instances);
  });
});
