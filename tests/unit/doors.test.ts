import * as engine from "@moku-labs/game";
import { describe, expect, it } from "vitest";

// ---------------------------------------------------------------------------
// Unit test: the two editor doors resolve by their package subpaths and
// re-export only; the root keeps none of them
// ---------------------------------------------------------------------------

describe("the editor doors", () => {
  it("the root exports neither door, nor any descriptor", () => {
    const names = Object.keys(engine);

    for (const name of ["sources", "commands", "read", "watch", "run", "defineSource"]) {
      expect(names).not.toContain(name);
    }
    // `Source` alone is the renderer's component (F126 stage 5, owner-approved form A), no door descriptor: those are
    // named `<what>Source` or `<what>Command`.
    expect(names.filter(name => /.(?:Source|Command)$/u.test(name))).toEqual([]);
    expect(names).not.toContain("Command");
  });
});
