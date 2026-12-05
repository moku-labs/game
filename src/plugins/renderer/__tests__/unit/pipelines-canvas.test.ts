import { afterEach, describe, expect, it, vi } from "vitest";
import type { RegisteredFeature } from "../../../flow/types";
import { canvasFormat, wantsBackBuffer } from "../../pipelines/canvas";

// ---------------------------------------------------------------------------
// Unit (F258, R5): the canvas format, one rule for the host that hands it to Pixi and the runner that checks a file's
// stamp against it. A game with a backdrop filter keeps Pixi's `bgra8unorm`; else the platform's preferred format.
// ---------------------------------------------------------------------------

afterEach(() => {
  vi.unstubAllGlobals();
});

/**
 * A registered feature with one filter.
 *
 * @param backdrop - The filter reads what was drawn under its view.
 * @returns The feature.
 */
function featureWith(backdrop: boolean): RegisteredFeature {
  return {
    description: { filters: [{ filter: backdrop ? { backdrop: true } : {} }] }
  } as unknown as RegisteredFeature;
}

describe("the canvas format", () => {
  // Bug: a backdrop filter is missed, so the runner checks the file against the platform format the host never used.
  it("tells a backdrop filter from a plain one", () => {
    expect(wantsBackBuffer([featureWith(false)])).toBe(false);
    expect(wantsBackBuffer([featureWith(false), featureWith(true)])).toBe(true);
  });

  // Bug: the runner and the host disagree on the format, and a file of the page's own canvas is dropped as stale.
  it("is the preferred format without a backdrop and Pixi's own with one", () => {
    vi.stubGlobal("navigator", { gpu: { getPreferredCanvasFormat: () => "rgba8unorm" } });

    expect(canvasFormat([featureWith(false)])).toBe("rgba8unorm");
    expect(canvasFormat([featureWith(true)])).toBe("bgra8unorm");
  });

  // Bug: an embedder's partial `navigator.gpu` throws in the start.
  it("is Pixi's own when navigator.gpu has no preferred format", () => {
    vi.stubGlobal("navigator", { gpu: {} });

    expect(canvasFormat([])).toBe("bgra8unorm");
  });
});
