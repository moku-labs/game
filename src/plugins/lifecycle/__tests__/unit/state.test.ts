import { describe, expect, it } from "vitest";
import { createLifecycleState } from "../../state";
import type { Config } from "../../types";

const config: Config = {};

// ─── createLifecycleState ─────────────────────────────────────

describe("createLifecycleState", () => {
  it("starts with an empty stack of pause reasons", () => {
    const state = createLifecycleState({ config });

    expect(state).toEqual({ reasons: [] });
  });

  it("gives every app its own stack", () => {
    const first = createLifecycleState({ config });
    const second = createLifecycleState({ config });

    first.reasons.push("background");

    expect(second.reasons).toEqual([]);
  });
});
