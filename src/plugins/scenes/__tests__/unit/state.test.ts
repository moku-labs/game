import { describe, expect, it } from "vitest";
import { createScenesState } from "../../state";

describe("createScenesState", () => {
  it("gives every app its own registry", () => {
    const first = createScenesState();
    const second = createScenesState();

    first.scenes.set("board", {
      id: "board",
      bundle: "board",
      music: undefined,
      layers: [],
      projections: []
    });

    expect(second.scenes.size).toBe(0);
  });
});
