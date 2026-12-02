import * as pixi from "pixi.js";
import { describe, expect, it } from "vitest";
import { createQuadPipe } from "../../host/quad-pipe";
import { filterGlobals, quadMesh, quadShader, unitQuad } from "../../quad";
import type { PixiModule } from "../../types";
import { quadOfFilter } from "../quad-harness";
import { NOISE } from "./budgets";
import { bytesPerCall } from "./fixtures";

// ---------------------------------------------------------------------------
// Perf: the draw of a filter's body on a mesh (F258), the engine's half of it: the pipe over a renderer that does nothing.
// ---------------------------------------------------------------------------

describe("the quad pipe", () => {
  // Bug: an options object, a colour or a group for each draw of a moving view.
  it("allocates nothing a draw", () => {
    const module = pixi as unknown as PixiModule;
    const group = new pixi.BindGroup();
    const Pipe = createQuadPipe(module) as new (
      renderer: unknown
    ) => { execute(mesh: unknown): void };
    const pipe = new Pipe({
      _roundPixels: 0,
      globalUniforms: { bindGroup: group },
      encoder: { draw: () => undefined },
      renderPipes: { uniformBatch: { getUniformBindGroup: () => group } }
    });
    const source = new pixi.TextureSource({ width: 8, height: 8 });
    const shader = quadShader(module, quadOfFilter(), filterGlobals(module).group, source);
    const mesh = quadMesh(module, unitQuad(module), shader);

    mesh.groupColorAlpha = 0x7f_80_40_20;

    expect(bytesPerCall(() => pipe.execute(mesh))).toBeLessThanOrEqual(NOISE);
  });
});
