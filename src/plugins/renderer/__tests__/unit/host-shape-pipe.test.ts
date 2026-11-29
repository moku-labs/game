import { afterEach, describe, expect, it, vi } from "vitest";
import { SHAPE_PIPE } from "../../shape-parts";
import { fakeExtensions, WEBGL_PIPES, WEBGPU_PIPES } from "../fake-pixi";
import { createMockRenderer } from "../mock-renderer";

// ---------------------------------------------------------------------------
// Unit test: the host puts the shape views' pipe into Pixi's registry before the application collects its pipes, and
// leaves it there when it stops, for another application on the module (hot path 5). Without it a shape view has no
// pipe and is never drawn.
// ---------------------------------------------------------------------------

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the host and the shape pipe", () => {
  // Bug: the pipe is never registered, so every arc, pager dot and rounded panel draws nothing; or the first host to
  // stop takes it from another application on the same module, whose restore then draws no shape.
  it("registers the pipe for WebGPU and WebGL when it starts, and leaves it when it stops", async () => {
    const mock = createMockRenderer();

    await mock.start();

    expect(fakeExtensions.named(WEBGPU_PIPES, SHAPE_PIPE)).toBeDefined();
    expect(fakeExtensions.named(WEBGL_PIPES, SHAPE_PIPE)).toBeDefined();

    mock.stop();

    expect(fakeExtensions.named(WEBGPU_PIPES, SHAPE_PIPE)).toBeDefined();
    expect(fakeExtensions.named(WEBGL_PIPES, SHAPE_PIPE)).toBeDefined();
  });
});
