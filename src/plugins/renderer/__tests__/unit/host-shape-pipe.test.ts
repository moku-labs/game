import { afterEach, describe, expect, it, vi } from "vitest";
import { SHAPE_PIPE } from "../../host/shape-pipe";
import { fakeExtensions, WEBGL_PIPES, WEBGPU_PIPES } from "../fake-pixi";
import { createMockRenderer } from "../mock-renderer";

// ---------------------------------------------------------------------------
// Unit test: the host puts the shape views' pipe into Pixi's registry before the application collects its pipes, and
// takes it out when it stops (hot path 5). Without it a shape view has no pipe and is never drawn.
// ---------------------------------------------------------------------------

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the host and the shape pipe", () => {
  // Bug: the pipe is never registered, so every arc, pager dot and rounded panel draws nothing.
  it("registers the pipe for WebGPU and WebGL when it starts, and removes it when it stops", async () => {
    const mock = createMockRenderer();

    await mock.start();

    expect(fakeExtensions.named(WEBGPU_PIPES, SHAPE_PIPE)).toBeDefined();
    expect(fakeExtensions.named(WEBGL_PIPES, SHAPE_PIPE)).toBeDefined();

    mock.stop();

    expect(fakeExtensions.named(WEBGPU_PIPES, SHAPE_PIPE)).toBeUndefined();
    expect(mock.ctx.state.host.uninstallShapePipe).toBeUndefined();
  });
});
