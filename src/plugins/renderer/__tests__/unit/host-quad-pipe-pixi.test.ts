import * as pixi from "pixi.js";
import { describe, expect, it } from "vitest";
import { defineFilter } from "../../../effects/filters/define";
import { assembleShared, FILTER_VERTEX, quadVertex } from "../../../effects/filters/wgsl";
import { createQuadPipe } from "../../host/quad-pipe";
import { filterGlobals, QUAD_PIPE, quadMesh, quadShader, unitQuad } from "../../quad";
import type { PixiMesh, PixiModule } from "../../types";
import { quadOfFilter } from "../quad-harness";

// ---------------------------------------------------------------------------
// Guard test against the real pixi.js module, no GPU (F258): the quad pipe is an extension, no patch, and leans on four
// things of Pixi 8.22 that are not public API. Each test below fails when an upgrade changes one:
// 1. Pixi caches a shader module by the text of its stage, and lays a program's groups out from both stages' texts;
// 2. a mesh's collect step finds its pipe by `renderPipeId`, an instruction is executed by it;
// 3. the encoder binds `shader.groups[i]` for each group of the layout;
// 4. what `MeshPipe.execute` fills: the group transform, the packed colour, the rounding.
// ---------------------------------------------------------------------------

/** A body with one uniform. */
const BODY =
  "@fragment fn mainFragment(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> { return textureSample(uTexture, uSampler, uv) * fu.amount; }";

/** A body without uniforms. */
const BARE =
  "@fragment fn mainFragment(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> { return textureSample(uTexture, uSampler, uv); }";

/** A filter with one uniform. */
const Tint = defineFilter("fx.pipeTint", {
  wgsl: BODY,
  glsl: "void main() { finalColor = texture(uTexture, vTextureCoord) * amount; }",
  uniforms: { amount: 1 }
});

/** What the pipe handed the encoder, copied: the pipe fills one object. */
type Draw = { geometry: unknown; shader: pixi.Shader; state: unknown; groups: unknown[] };

/** The pipe, as the test calls it. */
type Pipe = {
  validateRenderable(): boolean;
  addRenderable(mesh: unknown, set: unknown): void;
  execute(mesh: unknown): void;
  destroy(): void;
};

/**
 * A program of the real module over the engine's texts.
 *
 * @param vertex - The vertex stage.
 * @param source - The fragment.
 * @returns The program.
 */
function program(vertex: string, source: string): pixi.GpuProgram {
  return new pixi.GpuProgram({
    name: "test",
    vertex: { source: vertex, entryPoint: "mainVertex" },
    fragment: { source, entryPoint: "mainFragment" }
  });
}

/**
 * The pipe over a renderer that records.
 *
 * @returns The pipe, the draws, the breaks and the locals taken.
 */
function pipeOver(): {
  pipe: Pipe;
  draws: Draw[];
  objects: Set<unknown>;
  taken: { transform: unknown; color: number[]; round: number }[];
  breaks: () => number;
  globals: pixi.BindGroup;
} {
  const draws: Draw[] = [];
  const objects = new Set<unknown>();
  const taken: { transform: unknown; color: number[]; round: number }[] = [];
  const globals = new pixi.BindGroup();
  let breaks = 0;
  const renderer = {
    _roundPixels: 1,
    globalUniforms: { bindGroup: globals },
    encoder: {
      draw: (call: { geometry: unknown; shader: pixi.Shader; state: unknown }) => {
        objects.add(call);
        draws.push({ ...call, groups: { ...call.shader.groups } as unknown as unknown[] });
      }
    },
    renderPipes: {
      batch: {
        break: () => {
          breaks += 1;
        }
      },
      uniformBatch: {
        getUniformBindGroup: (group: pixi.UniformGroup, duplicate: boolean) => {
          const { uTransformMatrix, uColor, uRound } = group.uniforms as unknown as {
            uTransformMatrix: unknown;
            uColor: Float32Array;
            uRound: number;
          };

          expect(duplicate).toBe(true);
          taken.push({ transform: uTransformMatrix, color: [...uColor], round: uRound });

          return new pixi.BindGroup();
        }
      }
    }
  };
  const Made = createQuadPipe(pixi as unknown as PixiModule) as new (from: unknown) => Pipe;

  return { pipe: new Made(renderer), draws, objects, taken, breaks: () => breaks, globals };
}

/**
 * A mesh of the engine over a quad.
 *
 * @returns The mesh and its shader.
 */
function made(): { mesh: PixiMesh; shader: pixi.Shader } {
  const module = pixi as unknown as PixiModule;
  const source = new pixi.TextureSource({ width: 8, height: 8 });
  const shader = quadShader(module, quadOfFilter(), filterGlobals(module).group, source);

  return { mesh: quadMesh(module, unitQuad(module), shader), shader };
}

describe("one fragment for a filter's pass and its quad", () => {
  // Bug: the two programs' layouts differ in the filter's groups: the pass's bind group does not fit, a blank view.
  it("lays the filter's groups out the same, the mesh's after them", () => {
    const { source } = Tint.filter;
    const pass = program(FILTER_VERTEX, source);
    const quad = program(quadVertex(true), source);

    expect(pass.fragment?.source).toBe(quad.fragment?.source);
    expect(pass.layout).toEqual([{ gfu: 0, uTexture: 1, uSampler: 2 }, { fu: 0 }]);
    expect(quad.layout).toEqual([...pass.layout, { globalUniforms: 0 }, { localUniforms: 0 }]);
    expect(quad.gpuLayout.slice(0, 2)).toEqual(pass.gpuLayout);
    expect(quad.autoAssignGlobalUniforms || quad.autoAssignLocalUniforms).toBe(false);
  });

  // Bug: a group of nothing between the filter's and the mesh's: an empty bind group nobody sets.
  it("leaves no hole in the layout of a body without uniforms", () => {
    const quad = program(quadVertex(false), assembleShared([], BARE) ?? "");

    expect(quad.layout).toEqual([
      { gfu: 0, uTexture: 1, uSampler: 2 },
      { globalUniforms: 0 },
      { localUniforms: 0 }
    ]);
  });
});

describe("the quad pipe on Pixi's internals", () => {
  it("is the pipe a quad's collect step calls, on WebGPU only", () => {
    const { mesh } = made();
    const added: unknown[] = [];
    const renderer = {
      renderPipes: {
        blendMode: { pushBlendMode: () => undefined, popBlendMode: () => undefined },
        [QUAD_PIPE]: { addRenderable: (view: unknown) => added.push(view) }
      }
    };

    (
      mesh as unknown as {
        collectRenderablesSimple(set: unknown, r: unknown, layer: undefined): void;
      }
    ).collectRenderablesSimple(new pixi.InstructionSet(), renderer, undefined);

    expect(added).toEqual([mesh]);
    expect(
      (createQuadPipe(pixi as unknown as PixiModule) as { extension: unknown }).extension
    ).toEqual({ name: QUAD_PIPE, type: [pixi.ExtensionType.WebGPUPipes] });
  });

  // Bug: a batch runs past the mesh and draws over it.
  it("breaks the batch and adds the mesh, and never asks for a rebuild", () => {
    const { pipe, breaks } = pipeOver();
    const { mesh } = made();
    const set = new pixi.InstructionSet();

    pipe.addRenderable(mesh, set);

    expect(breaks()).toBe(1);
    expect(set.instructions.slice(0, set.instructionSize)).toEqual([mesh]);
    expect(pipe.validateRenderable()).toBe(false);
  });

  // Bug: the filter's groups written over, or the mesh drawn with another's place or colour.
  it("binds Pixi's globals and the mesh's numbers after the filter's groups", () => {
    const { pipe, draws, taken, globals } = pipeOver();
    const { mesh, shader } = made();
    const filterGroups = [shader.groups[0], shader.groups[1]];

    mesh.alpha = 0.5;
    mesh.tint = 0xff_00_00;
    mesh.groupAlpha = 0.5;
    mesh.groupColorAlpha = 0x7f_00_00_ff;
    mesh.groupBlendMode = "add";
    pipe.execute(mesh);

    const [draw] = draws;

    expect(draw?.geometry).toBe(mesh.geometry);
    expect(draw?.shader).toBe(shader);
    expect(draw?.state).toBe(mesh.state);
    expect(mesh.state.blendMode).toBe("add");
    expect([draw?.groups[0], draw?.groups[1]]).toEqual(filterGroups);
    expect(draw?.groups[2]).toBe(globals);
    expect(draw?.groups[3]).toBeInstanceOf(pixi.BindGroup);
    expect(taken[0]?.transform).toBe(mesh.groupTransform);
    expect(taken[0]?.round).toBe(1);

    const pixis = new Float32Array(4);

    pixi.color32BitToUniform(0x7f_00_00_ff, pixis, 0);
    expect(taken[0]?.color).toEqual([...pixis]);
  });

  // Bug: an object for each draw: garbage in every frame of a moving view (the hot-path rule).
  it("draws through one object, and nothing for a mesh that is not shown or has lost its shader", () => {
    const { pipe, draws, objects } = pipeOver();
    const { mesh, shader } = made();

    pipe.execute(mesh);
    pipe.execute(mesh);
    expect([draws.length, objects.size]).toEqual([2, 1]);

    mesh.visible = false;
    mesh.localDisplayStatus = 0;
    mesh.globalDisplayStatus = 0;
    pipe.execute(mesh);
    mesh.globalDisplayStatus = 7;
    shader.destroy();
    pipe.execute(mesh);
    expect(draws).toHaveLength(2);
    pipe.destroy();
  });
});
