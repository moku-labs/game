/**
 * @file renderer plugin — what a filter's body needs to run on a quad: the numbers a filter pass hands it, the unit
 * square and the shader. The kept cache draws through them and the pipeline warm-up probes them. A plain module of the
 * plugin root, so neither module imports the other's run-time code (L1).
 */
import type {
  FilterSlotQuad,
  PixiMesh,
  PixiMeshGeometry,
  PixiModule,
  PixiShader,
  PixiTextureSource,
  PixiUniformGroup
} from "./types";

/** The name of the quad pipe in Pixi's registry, the `renderPipeId` of a quad's mesh (`host/quad-pipe.ts`). */
export const QUAD_PIPE = "mokuQuad";

/** Numbers of a vector of the global filter uniforms. */
export const VECTOR = 4;

/** `uOutputTexture.z` of a pass that ends on the canvas: Pixi's sign for a root target, which turns `y` over. */
export const ROOT_TARGET = -1;

/** A uniform of the group as Pixi takes it. */
type Vector = { value: Float32Array; type: "vec4<f32>" };

/** The six vectors of the group, under the names Pixi's filter system fills. */
export type FilterGlobals = {
  uInputSize: Float32Array;
  uInputPixel: Float32Array;
  uInputClamp: Float32Array;
  uOutputFrame: Float32Array;
  uGlobalFrame: Float32Array;
  uOutputTexture: Float32Array;
};

/** The group of the global filter uniforms, and its vectors: the arrays the group itself reads. */
export type FilterGlobalsHandle = {
  readonly group: PixiUniformGroup;
  readonly vectors: FilterGlobals;
};

/**
 * One vector of the group, over an array the caller keeps.
 *
 * @param value - The array.
 * @returns The uniform.
 */
function vector(value: Float32Array): Vector {
  return { value, type: "vec4<f32>" };
}

/**
 * The group of the numbers a filter pass hands a body, under the names Pixi's filter system fills, and the arrays it
 * reads, typed. Static: a group that is not is uploaded on every draw, and a shaded view changes these only when it
 * moves or its picture changes size.
 *
 * @param pixi - The module that draws.
 * @returns The group, zeros, and its vectors.
 */
export function filterGlobals(pixi: PixiModule): FilterGlobalsHandle {
  const vectors: FilterGlobals = {
    uInputSize: new Float32Array(VECTOR),
    uInputPixel: new Float32Array(VECTOR),
    uInputClamp: new Float32Array(VECTOR),
    uOutputFrame: new Float32Array(VECTOR),
    uGlobalFrame: new Float32Array(VECTOR),
    uOutputTexture: new Float32Array(VECTOR)
  };
  const group = new pixi.UniformGroup(
    {
      uInputSize: vector(vectors.uInputSize),
      uInputPixel: vector(vectors.uInputPixel),
      uInputClamp: vector(vectors.uInputClamp),
      uOutputFrame: vector(vectors.uOutputFrame),
      uGlobalFrame: vector(vectors.uGlobalFrame),
      uOutputTexture: vector(vectors.uOutputTexture)
    },
    { isStatic: true }
  );

  return { group, vectors };
}

/**
 * The unit square of a quad program, its uvs over the whole texture: the mesh's scale gives it its size.
 *
 * @param pixi - The module that draws.
 * @returns A new geometry.
 */
export function unitQuad(pixi: PixiModule): PixiMeshGeometry {
  return new pixi.MeshGeometry({
    positions: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
    uvs: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3])
  });
}

/**
 * A mesh a filter's body runs on, drawn through the engine's quad pipe: Pixi's own mesh pipe writes groups 0 and 1,
 * which are the filter's here (F258).
 *
 * @param pixi - The module that draws.
 * @param geometry - The unit quad.
 * @param shader - The shader; left out for a mesh that gets one later.
 * @returns The mesh.
 */
export function quadMesh(
  pixi: PixiModule,
  geometry: PixiMeshGeometry,
  shader?: PixiShader
): PixiMesh {
  const mesh = new pixi.Mesh(shader === undefined ? { geometry } : { geometry, shader });

  // Pixi types the name read-only and looks the pipe up by it at each build of the instructions.
  (mesh as { renderPipeId: string }).renderPipeId = QUAD_PIPE;

  return mesh;
}

/** The names a quad gives each input in `inputNames`: its texture, then its sampler. */
export const NAMES_PER_INPUT = 2;

/** What the shader of a quad binds by name: the uniform groups, the textures and their samplers. */
type QuadResources = Record<
  string,
  PixiUniformGroup | PixiTextureSource | PixiTextureSource["style"]
>;

/**
 * The shader of a quad over a texture. `fu` is left out for a filter that binds none: Pixi throws on an undefined
 * resource. Each input the quad names gets that texture too, its sampler that texture's style, until the kept cache
 * binds the held result there (`shade.ts`): Pixi builds a group only of what is bound, and a draw over a hole throws.
 * A backdrop's quad gets it under every name of its `back` too, until the Source and its results are bound (A12).
 *
 * @param pixi - The module that draws.
 * @param quad - The slot's quad.
 * @param gfu - The global filter uniforms.
 * @param source - The texture it reads.
 * @returns The shader.
 */
export function quadShader(
  pixi: PixiModule,
  quad: FilterSlotQuad,
  gfu: PixiUniformGroup,
  source: PixiTextureSource
): PixiShader {
  const { program, fu, inputNames = [] } = quad;
  const resources: QuadResources = { gfu, uTexture: source, uSampler: source.style };

  if (fu !== undefined) resources.fu = fu;

  // Texture then sampler, input by input; once, at the making of a shader.
  for (const [index, name] of inputNames.entries()) {
    resources[name] = index % NAMES_PER_INPUT === 0 ? source : source.style;
  }

  if (quad.back !== undefined) {
    for (const names of [quad.back, ...quad.back.inputs]) {
      resources[names.texture] = source;
      resources[names.sampler] = source.style;
    }
  }

  return new pixi.Shader({ gpuProgram: program, resources });
}
