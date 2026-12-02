import { describe, expect, it } from "vitest";
import { createTextState } from "../../state";

// ---------------------------------------------------------------------------
// The state starts empty: `onStart` fills the style table and the font keys,
// and the frame step fills everything else.
// ---------------------------------------------------------------------------

describe("createTextState", () => {
  it("hands every app its own collections", () => {
    const first = createTextState();
    const second = createTextState();

    first.dirty.add(1);

    expect(second.dirty.size).toBe(0);
    expect(second.styles).not.toBe(first.styles);
  });
});
