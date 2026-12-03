/**
 * @file renderer/host — the render pipe of a filter's body on a mesh (`renderPipeId` `mokuQuad`, F258). Its program has
 * the fragment of the filter pass, byte for byte, so the GPU compiles it once; that fragment binds groups 0 and 1, which
 * Pixi's own mesh pipe writes. This pipe does what Pixi's does (`MeshPipe.execute`, `GpuMeshAdapter.execute`) and puts
 * Pixi's global uniforms and the mesh's numbers into the last two groups of the program's layout. WebGPU only: WebGL has
 * no such program. A pipe of Pixi's extension registry; no Pixi class is patched. What it reads of Pixi's internals is
 * pinned by `host-quad-pipe-pixi.test.ts`.
 */
import { QUAD_PIPE } from "../quad";
import type { PixiMesh, PixiModule, PixiShader, PixiUniformGroup } from "../types";

/** A bind group, handed from Pixi to Pixi. */
type BindGroup = PixiShader["groups"][number];

/** What the renderer's encoder draws: one object, filled for each draw. */
type Draw = {
  geometry: PixiMesh["geometry"] | undefined;
  shader: PixiShader | undefined;
  state: PixiMesh["state"] | undefined;
};

/** The renderer, as the pipe reads it. */
type Renderer = {
  _roundPixels: number;
  globalUniforms: { bindGroup: BindGroup };
  encoder: { draw(draw: Draw): void };
  renderPipes: {
    batch: { break(instructionSet: unknown): void };
    uniformBatch: { getUniformBindGroup(group: PixiUniformGroup, duplicate: boolean): BindGroup };
  };
};

/** The mesh, with the fields Pixi's own pipe reads. */
type QuadMesh = PixiMesh & { _geometry: PixiMesh["geometry"]; _roundPixels: number };

/**
 * Writes Pixi's packed colour as the mesh stage takes it, premultiplied (`color32BitToUniform`).
 *
 * @param abgr - The colour, alpha in the high byte.
 * @param out - Its four numbers.
 * @example
 * ```ts
 * writeColor(0xff_ff_ff_ff, new Float32Array(4)); // writes 1, 1, 1, 1
 * ```
 */
function writeColor(abgr: number, out: Float32Array): void {
  const alpha = ((abgr >> 24) & 255) / 255;

  out[0] = ((abgr & 255) / 255) * alpha;
  out[1] = (((abgr >> 8) & 255) / 255) * alpha;
  out[2] = (((abgr >> 16) & 255) / 255) * alpha;
  out[3] = alpha;
}

/**
 * Builds the quad pipe class for the loaded Pixi module.
 *
 * @param pixi - The loaded Pixi module.
 * @returns The pipe class, with its extension record.
 */
export function createQuadPipe(pixi: PixiModule): unknown {
  /** The pipe: one instruction and one draw a mesh. */
  class QuadPipe {
    public static readonly extension = {
      type: [pixi.ExtensionType.WebGPUPipes],
      name: QUAD_PIPE
    };

    private readonly renderer: Renderer;
    private readonly locals = new pixi.UniformGroup({
      uTransformMatrix: { value: new pixi.Matrix(), type: "mat3x3<f32>" },
      uColor: { value: new Float32Array([1, 1, 1, 1]), type: "vec4<f32>" },
      uRound: { value: 0, type: "f32" }
    });
    private readonly call: Draw = { geometry: undefined, shader: undefined, state: undefined };

    /**
     * A pipe for one renderer.
     *
     * @param renderer - The renderer.
     */
    public constructor(renderer: Renderer) {
      this.renderer = renderer;
    }

    /**
     * Whether the stage's instructions must be built again: never, a mesh is one instruction.
     *
     * @returns False.
     */
    public validateRenderable(): boolean {
      return false;
    }

    /**
     * Adds the mesh as an instruction of its own.
     *
     * @param mesh - The mesh.
     * @param instructionSet - The instructions being built.
     * @param instructionSet.add - Adds one.
     */
    public addRenderable(
      mesh: QuadMesh,
      instructionSet: { add(instruction: unknown): void }
    ): void {
      this.renderer.renderPipes.batch.break(instructionSet);
      instructionSet.add(mesh);
    }

    /** Nothing to pack: `execute` reads the mesh. */
    public updateRenderable(): void {
      // Every number is read at the draw.
    }

    /**
     * Draws the mesh.
     *
     * @param mesh - The mesh.
     */
    public execute(mesh: QuadMesh): void {
      const { shader, state } = mesh;

      if (!mesh.isRenderable || !shader?.gpuProgram) return;

      // A quad's mesh has no texture of its own, so Pixi's adjustment of the blend to one changes nothing.
      if (state.blend) state.blendMode = mesh.groupBlendMode;

      const { renderer, locals, call } = this;
      const { uniforms } = locals;

      uniforms.uTransformMatrix = mesh.groupTransform;
      uniforms.uRound = renderer._roundPixels | mesh._roundPixels;
      locals.update();
      writeColor(mesh.groupColorAlpha, uniforms.uColor);

      const last = shader.gpuProgram.layout.length - 1;

      shader.groups[last - 1] = renderer.globalUniforms.bindGroup;
      shader.groups[last] = renderer.renderPipes.uniformBatch.getUniformBindGroup(locals, true);

      call.geometry = mesh._geometry;
      call.shader = shader;
      call.state = state;
      renderer.encoder.draw(call);
    }

    /** Frees the mesh's numbers and lets go of the last draw. */
    public destroy(): void {
      this.call.geometry = undefined;
      this.call.shader = undefined;
      this.call.state = undefined;
      this.locals.buffer?.destroy();
    }
  }

  return QuadPipe;
}

/**
 * Puts the quad pipe into Pixi's extension registry, before `app.init()` collects the pipes. It stays there, as the
 * shape pipe does: a second call adds nothing, Pixi keeps a name's first class.
 *
 * @param pixi - The loaded Pixi module.
 */
export function installQuadPipe(pixi: PixiModule): void {
  pixi.extensions.add(createQuadPipe(pixi) as Parameters<PixiModule["extensions"]["add"]>[0]);
}
