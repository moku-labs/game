import { afterEach, describe, expect, it, vi } from "vitest";
import { createMockRenderer } from "../mock-renderer";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("renderer api", () => {
  it("groups the API by module", () => {
    const mock = createMockRenderer({ dom: false });

    expect(Object.keys(mock.api).toSorted()).toEqual([
      "capture",
      "host",
      "invalidate",
      "monitor",
      "shots",
      "stats",
      "sync",
      "viewport"
    ]);
    expect(Object.keys(mock.api.shots).toSorted()).toEqual(["has", "take"]);
    expect(Object.keys(mock.api.viewport).toSorted()).toEqual(["size", "toReference", "toScreen"]);
    expect(Object.keys(mock.api.host).toSorted()).toEqual([
      "canvas",
      "device",
      "gl",
      "kind",
      "pixi",
      "ready",
      "resolution"
    ]);
    expect(Object.keys(mock.api.sync).toSorted()).toEqual([
      "boundsOf",
      "debug",
      "displayOf",
      "displays",
      "filters",
      "fonts",
      "hitAll",
      "hitBoxOf",
      "hitTest",
      "leave",
      "loopsHeld",
      "renderPasses",
      "textures",
      "warming"
    ]);
    expect(Object.keys(mock.api.sync.leave).toSorted()).toEqual([
      "body",
      "capture",
      "drop",
      "land",
      "play",
      "setReducedMotion",
      "show"
    ]);
    expect(Object.keys(mock.api.sync.textures).toSorted()).toEqual([
      "create",
      "createCompressed",
      "destroy",
      "invalidate",
      "provide",
      "slice",
      "upload",
      "used"
    ]);
    expect(Object.keys(mock.api.sync.displays)).toEqual(["provide"]);
    expect(Object.keys(mock.api.sync.filters).toSorted()).toEqual([
      "area",
      "expect",
      "onUnserved",
      "set",
      "warm"
    ]);
    expect(Object.keys(mock.api.sync.fonts).toSorted()).toEqual(["install", "installed"]);
    expect(Object.keys(mock.api.sync.debug).toSorted()).toEqual([
      "hudReturns",
      "kept",
      "nineSlice",
      "overdraw",
      "overlays",
      "state",
      "verifyFrames",
      "why"
    ]);
  });

  it("answers nothing about a renderer that never started", () => {
    const mock = createMockRenderer({ dom: false });

    expect(mock.api.host.ready()).toBe(false);
    expect(mock.api.host.kind()).toBe("none");
    expect(mock.api.host.canvas()).toBeUndefined();
    expect(mock.api.sync.hitTest(10, 10, () => true)).toBeUndefined();
    expect(mock.api.sync.displayOf(1)).toBeUndefined();
  });

  it("maps a pointer to itself while inert", () => {
    const mock = createMockRenderer({ dom: false });

    expect(mock.api.viewport.toReference(120, 340)).toEqual({ x: 120, y: 340 });
  });

  it("answers the aspect.min frame, grown to hold referenceLong, while inert", () => {
    const mock = createMockRenderer({ dom: false });

    expect(mock.api.viewport.size()).toEqual({
      width: 1440,
      height: 1920,
      scale: 1,
      orientation: "portrait",
      safeArea: { top: 0, right: 0, bottom: 0, left: 0 }
    });
  });

  it("turns the aspect.min frame round for a landscape game", () => {
    const mock = createMockRenderer({ dom: false, orientation: "landscape" });

    expect(mock.api.viewport.size()).toEqual({
      width: 1920,
      height: 1440,
      scale: 1,
      orientation: "landscape",
      safeArea: { top: 0, right: 0, bottom: 0, left: 0 }
    });
  });

  // Spec 25 F11 reverses the old rule ("a fresh size object every call"): one frozen object until the frame changes.
  it("returns the same size object every call while the frame stays", () => {
    const mock = createMockRenderer({ dom: false });

    expect(mock.api.viewport.size()).toBe(mock.api.viewport.size());
  });

  it("takes texture providers while inert and removes them once", () => {
    const mock = createMockRenderer({ dom: false });
    const off = mock.api.sync.textures.provide(() => undefined);

    expect(mock.ctx.state.sync.providers).toHaveLength(1);
    off();
    off();
    expect(mock.ctx.state.sync.providers).toHaveLength(0);
  });

  it("refuses to make a texture while nothing can draw", () => {
    const mock = createMockRenderer({ dom: false });

    expect(() => mock.api.sync.textures.create({ width: 8, height: 8 } as never)).toThrow(
      "[game] renderer.sync.textures.create needs a ready renderer.\n" +
        "  Check app.renderer.host.ready() first."
    );
  });

  it("invalidates nothing while inert", () => {
    const mock = createMockRenderer({ dom: false });

    mock.api.sync.textures.invalidate(["board.cell"]);

    expect(mock.ctx.state.sync.invalidated.size).toBe(0);
  });

  // Bug: `used` reads a table a headless renderer never fills, or throws on its missing root.
  it("answers false to `used` while inert, a key a table holds included", () => {
    const mock = createMockRenderer({ dom: false });

    mock.ctx.state.sync.byKey.set("board.cell", new Set([1]));

    expect(mock.api.sync.textures.used(["board.cell"])).toBe(false);
  });
});
