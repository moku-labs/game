import { describe, expect, it } from "vitest";
import { createWorldState } from "../../state";
import type { Config } from "../../types";

// ---------------------------------------------------------------------------
// Unit test: createWorldState (the two module states composed into one)
// ---------------------------------------------------------------------------

const config: Config = { settleMs: 350, reconciledEvent: false, history: true };

const build = (): ReturnType<typeof createWorldState> => createWorldState({ config });

describe("createWorldState", () => {
  it("starts with a frozen, empty layer list", () => {
    const state = build();

    expect(state.projection.layers).toEqual([]);
    expect(Object.isFrozen(state.projection.layers)).toBe(true);
  });

  it("gives every call its own collections, so two apps never share a world", () => {
    const first = build();
    const second = build();

    first.ecs.owners.set(1, { kind: "plugin", name: "test" });
    first.ecs.systems.input.push({
      definition: { name: "noop", phase: "input", query: [], run: () => {} },
      frame: 0,
      plan: { names: [], written: [] },
      stores: [],
      scenes: undefined,
      skipped: false,
      entry: -1
    });
    first.projection.hints.push({ kind: "merged", hint: true });

    expect(second.ecs.owners.size).toBe(0);
    expect(second.ecs.systems.input).toEqual([]);
    expect(second.projection.hints).toEqual([]);
    expect(first.ecs.systems).not.toBe(second.ecs.systems);
    expect(first.ecs.stores).not.toBe(second.ecs.stores);
    expect(first.projection.specs).not.toBe(second.projection.specs);
  });
});
