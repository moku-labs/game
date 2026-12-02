/**
 * @file effects/filters — the WGSL the engine writes around a fragment body: the inputs Pixi's
 * filter system fills, the vertex stage, and the uniform struct generated from the declaration,
 * so the shader and the uniform layout cannot drift. For each input the engine declares the texture,
 * its sampler (WGSL only), its scale and clamp uniforms and `sample<Name>(uv)`; for a backdrop, the
 * texture Pixi copies the canvas under the view into (`uBackTexture`, group 0 binding 3), its scale, clamp and offset
 * uniforms and `sampleBack(uv)`. A body that can also run on a mesh (a kept view whose numbers change, F126 stage 2)
 * has one fragment text for both, so the GPU compiles it once (F258): only the two vertex stages differ, and the mesh's
 * colour reaches the fragment as flat varyings, white for a filter pass. Pure strings.
 */
import type { FilterInputDefinition, UniformSpec } from "./types";

/**
 * The head of every filter shader: the global filter uniforms and the input texture and sampler
 * in `@group(0)` bindings 0 to 2, under the names Pixi's `FilterSystem` fills; then the vertex
 * stage that maps the filter quad to its output frame and hands the fragment its `uv`.
 */
export const HEADER = /* wgsl */ `struct GlobalFilterUniforms {
  uInputSize: vec4<f32>,
  uInputPixel: vec4<f32>,
  uInputClamp: vec4<f32>,
  uOutputFrame: vec4<f32>,
  uGlobalFrame: vec4<f32>,
  uOutputTexture: vec4<f32>,
};

@group(0) @binding(0) var<uniform> gfu: GlobalFilterUniforms;
@group(0) @binding(1) var uTexture: texture_2d<f32>;
@group(0) @binding(2) var uSampler: sampler;

struct VSOutput {
  @builtin(position) position: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn mainVertex(@location(0) aPosition: vec2<f32>) -> VSOutput {
  var clip = aPosition * gfu.uOutputFrame.zw + gfu.uOutputFrame.xy;

  clip.x = clip.x * (2.0 / gfu.uOutputTexture.x) - 1.0;
  clip.y = clip.y * (2.0 * gfu.uOutputTexture.z / gfu.uOutputTexture.y) - gfu.uOutputTexture.z;

  return VSOutput(vec4<f32>(clip, 0.0, 1.0), aPosition * (gfu.uOutputFrame.zw * gfu.uInputSize.zw));
}

`;

/**
 * The uniform struct of a filter in declaration order and its `fu` binding in `@group(1)`; the
 * resource key of the instance is `fu` too. Nothing without uniforms.
 *
 * @param uniforms - The uniforms in declaration order.
 * @returns The WGSL lines, or `""`.
 * @example
 * ```ts
 * uniformStruct([{ name: "amount", type: "f32", form: "number", size: 1 }]); // "struct FilterUniforms {\n  amount: f32,\n};\n\n@group(1) @binding(0) var<uniform> fu: FilterUniforms;\n"
 * ```
 */
export function uniformStruct(uniforms: readonly UniformSpec[]): string {
  if (uniforms.length === 0) return "";

  const fields = uniforms.map(uniform => `  ${uniform.name}: ${uniform.type},\n`).join("");

  return (
    `struct FilterUniforms {\n${fields}};\n\n` +
    "@group(1) @binding(0) var<uniform> fu: FilterUniforms;\n"
  );
}

/**
 * Where an input's helper reads on its texture: the body's uv in CSS px times its scale, plus its offset for an input
 * that starts from back (0 on the live path; the window's place on a Source on its quad, F126 stage 5).
 *
 * @param input - The input.
 * @param prefix - What a uniform is read through: `"fu."` in WGSL, nothing in GLSL.
 * @param size - The CSS size of the body's input: `gfu.uInputSize.xy` in WGSL, `uInputSize.xy` in GLSL.
 * @returns The expression.
 * @example
 * ```ts
 * placeOf({ scale: { name: "softScale" }, offset: undefined } as never, "fu.", "gfu.uInputSize.xy"); // "uv * gfu.uInputSize.xy * fu.softScale"
 * ```
 */
export function placeOf(
  input: Pick<FilterInputDefinition, "scale" | "offset">,
  prefix: string,
  size: string
): string {
  const scaled = `uv * ${size} * ${prefix}${input.scale.name}`;

  return input.offset === undefined ? scaled : `${scaled} + ${prefix}${input.offset.name}`;
}

/**
 * The engine's members of a filter's uniform struct after its own uniforms, in the one order the live source, the quad
 * text, the GLSL twin and the instance's uniform group share (A2): per input its scale, its clamp and, for an input
 * from back, its offset; then a backdrop's back scale, clamp and offset; then `keptOrigin`. A struct that differs from
 * the group by one member reads the wrong numbers, a blank view with nothing in the logs.
 *
 * @param uniforms - The uniforms in declaration order.
 * @param inputs - The inputs in declaration order.
 * @param origin - The `keptOrigin` uniform, for a body that calls `canvasPixel`.
 * @param backdrop - True for a filter that reads what was drawn under its view.
 * @returns Every member, in struct order.
 * @example
 * ```ts
 * structMembers([], [], undefined, true).map(member => member.name); // ["backScale", "backClamp", "backOffset"]
 * ```
 */
export function structMembers(
  uniforms: readonly UniformSpec[],
  inputs: readonly FilterInputDefinition[],
  origin: UniformSpec | undefined,
  backdrop: boolean
): UniformSpec[] {
  return [
    ...uniforms,
    ...inputs.flatMap(input =>
      input.offset === undefined
        ? [input.scale, input.clamp]
        : [input.scale, input.clamp, input.offset]
    ),
    ...(backdrop ? [BACK_SCALE, BACK_CLAMP, BACK_OFFSET] : []),
    ...(origin === undefined ? [] : [origin])
  ];
}

/**
 * The engine's half of each input: the texture and the sampler in the group of `fu`, after it (input `k` at bindings
 * `1 + 2k` and `2 + 2k`), and the function that reads the input at the body's uv, its scale, its offset (an input from
 * back) and its clamp applied. Nothing without inputs.
 *
 * @param inputs - The inputs in declaration order.
 * @returns The WGSL lines, or `""`.
 * @example
 * ```ts
 * const soft = { name: "soft", from: "input", texture: "softTexture", sampler: "softSampler", sample: "sampleSoft", scale: { name: "softScale", type: "vec2<f32>", form: "vector", size: 2 }, clamp: { name: "softClamp", type: "vec4<f32>", form: "vector", size: 4 }, stages: [], chain: () => [] } as const;
 *
 * inputBindings([soft]).includes("fn sampleSoft(uv: vec2<f32>) -> vec4<f32>"); // true
 * inputBindings([soft]).startsWith("@group(1) @binding(1) var softTexture: texture_2d<f32>;"); // true
 * ```
 */
export function inputBindings(inputs: readonly FilterInputDefinition[]): string {
  return inputs
    .map(
      (input, index) =>
        `@group(1) @binding(${1 + 2 * index}) var ${input.texture}: texture_2d<f32>;\n` +
        `@group(1) @binding(${2 + 2 * index}) var ${input.sampler}: sampler;\n\n` +
        `fn ${input.sample}(uv: vec2<f32>) -> vec4<f32> {\n` +
        `  return textureSampleLevel(${input.texture}, ${input.sampler}, clamp(${placeOf(input, "fu.", "gfu.uInputSize.xy")}, fu.${input.clamp.name}.xy, fu.${input.clamp.name}.zw), 0.0);\n` +
        "}\n\n"
    )
    .join("");
}

/**
 * The helper a body that needs its canvas position calls (spec 23 P8.3): the pixel's canvas position in CSS px. Drawn
 * live `keptOrigin` is `(0, 0)`; inside a kept picture the renderer writes the picture's canvas origin there, so the
 * answer is the same.
 */
export const CANVAS_PIXEL = /* wgsl */ `fn canvasPixel(uv: vec2<f32>) -> vec2<f32> {
  return gfu.uOutputFrame.xy + fu.keptOrigin + uv * gfu.uInputSize.xy;
}

`;

/**
 * The engine's uniform a backdrop's `sampleBack` scales its uv by: one over the size of the back texture's backing,
 * CSS px. Filled by every apply from the texture Pixi copied.
 */
export const BACK_SCALE: UniformSpec = Object.freeze({
  name: "backScale",
  type: "vec2<f32>",
  form: "vector",
  size: 2
});

/** The engine's uniform a backdrop's `sampleBack` clamps to: half a texel inside the copied part of the back texture. */
export const BACK_CLAMP: UniformSpec = Object.freeze({
  name: "backClamp",
  type: "vec4<f32>",
  form: "vector",
  size: 4
});

/**
 * The engine's uniform a backdrop's `sampleBack` moves its uv by on the back texture: `(0, 0)` on the live path, the
 * window's place on a Source on its quad (F126 stage 5).
 */
export const BACK_OFFSET: UniformSpec = Object.freeze({
  name: "backOffset",
  type: "vec2<f32>",
  form: "vector",
  size: 2
});

/**
 * What a backdrop's body reads what was drawn under its view through: the texture Pixi's filter system copies the
 * canvas into and binds at group 0 binding 3 (`Filter.blendRequired`), sampled at the body's uv with the engine's
 * scale, offset and clamp, as an input is.
 */
export const SAMPLE_BACK = /* wgsl */ `@group(0) @binding(3) var uBackTexture: texture_2d<f32>;

fn sampleBack(uv: vec2<f32>) -> vec4<f32> {
  return textureSampleLevel(uBackTexture, uSampler, clamp(uv * gfu.uInputSize.xy * fu.backScale + fu.backOffset, fu.backClamp.xy, fu.backClamp.zw), 0.0);
}

`;

/**
 * The back texture of a backdrop's shared fragment: group 0 binding 3, where Pixi's filter system puts the copy of the
 * canvas and a quad the Source the window reads; its own sampler after the inputs' (input `k` at `1 + 2k` and `2 + 2k`),
 * and `sampleBack` over it.
 *
 * @param count - The number of the filter's inputs.
 * @returns The WGSL lines.
 * @example
 * ```ts
 * sharedBack(1).includes("@group(1) @binding(3) var uBackSampler: sampler;"); // true
 * ```
 */
export function sharedBack(count: number): string {
  return (
    "@group(0) @binding(3) var uBackTexture: texture_2d<f32>;\n" +
    `@group(1) @binding(${1 + 2 * count}) var uBackSampler: sampler;\n\n` +
    "fn sampleBack(uv: vec2<f32>) -> vec4<f32> {\n" +
    "  return textureSampleLevel(uBackTexture, uBackSampler, clamp(uv * gfu.uInputSize.xy * fu.backScale + fu.backOffset, fu.backClamp.xy, fu.backClamp.zw), 0.0);\n" +
    "}\n\n"
  );
}

/**
 * The whole source of a filter: the header, the uniform struct (`structMembers`: the uniforms, then the scale, the
 * clamp and the offset of each input, then a backdrop's back scale, clamp and offset, then the engine's `keptOrigin`),
 * the input bindings, a backdrop's `sampleBack`, the `canvasPixel` helper, the body. A body without either helper
 * assembles byte-identically to one without the cache and without the backdrop. What a body draws through that has no
 * shared fragment (`assembleShared`).
 *
 * @param uniforms - The uniforms in declaration order.
 * @param inputs - The inputs in declaration order.
 * @param body - The fragment body the game wrote.
 * @param origin - The `keptOrigin` uniform, for a body that calls `canvasPixel`.
 * @param backdrop - True for a filter that reads what was drawn under its view.
 * @returns The WGSL source both stages are built from.
 * @example
 * ```ts
 * assemble([], [], "", undefined, true).includes("fn sampleBack(uv: vec2<f32>) -> vec4<f32>"); // true
 * ```
 */
export function assemble(
  uniforms: readonly UniformSpec[],
  inputs: readonly FilterInputDefinition[],
  body: string,
  origin?: UniformSpec,
  backdrop = false
): string {
  const struct = uniformStruct(structMembers(uniforms, inputs, origin, backdrop));
  const back = backdrop ? SAMPLE_BACK : "";
  const helper = origin === undefined ? "" : CANVAS_PIXEL;

  return `${HEADER}${struct}${inputBindings(inputs)}${back}${helper}${body}`;
}

/**
 * What a shared fragment's two vertex stages hand it: the `uv`, then the mesh's colour and the world's alpha, one number
 * for the whole quad each. Two, not their product: the fragment multiplies in the order Pixi's own mesh shader does.
 */
const SHARED_OUTPUT = /* wgsl */ `struct VSOutput {
  @builtin(position) position: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) @interpolate(flat) tint: vec4<f32>,
  @location(2) @interpolate(flat) world: vec4<f32>,
};

`;

/**
 * The vertex stage of a filter with a shared fragment: `HEADER`'s, and white for the two colours, which changes no pixel.
 */
export const FILTER_VERTEX = /* wgsl */ `struct GlobalFilterUniforms {
  uInputSize: vec4<f32>,
  uInputPixel: vec4<f32>,
  uInputClamp: vec4<f32>,
  uOutputFrame: vec4<f32>,
  uGlobalFrame: vec4<f32>,
  uOutputTexture: vec4<f32>,
};

@group(0) @binding(0) var<uniform> gfu: GlobalFilterUniforms;

${SHARED_OUTPUT}@vertex
fn mainVertex(@location(0) aPosition: vec2<f32>) -> VSOutput {
  var clip = aPosition * gfu.uOutputFrame.zw + gfu.uOutputFrame.xy;

  clip.x = clip.x * (2.0 / gfu.uOutputTexture.x) - 1.0;
  clip.y = clip.y * (2.0 * gfu.uOutputTexture.z / gfu.uOutputTexture.y) - gfu.uOutputTexture.z;

  return VSOutput(vec4<f32>(clip, 0.0, 1.0), aPosition * (gfu.uOutputFrame.zw * gfu.uInputSize.zw), vec4<f32>(1.0), vec4<f32>(1.0));
}
`;

/**
 * The vertex stage of a filter's body on a mesh. Groups 0 and 1 are the filter's, as in a filter pass, so the mesh's own
 * two come after them: the renderer's quad pipe binds Pixi's global uniforms and the mesh's numbers as the last two
 * groups of the layout. A body with no group 1 gets them at 1 and 2: a layout with an empty group between is refused.
 *
 * @param bindsUniforms - Whether the fragment declares group 1.
 * @returns The WGSL text.
 * @example
 * ```ts
 * quadVertex(true).includes("@group(2) @binding(0) var<uniform> globalUniforms: GlobalUniforms;"); // true
 * quadVertex(false).includes("@group(1) @binding(0) var<uniform> globalUniforms: GlobalUniforms;"); // true
 * ```
 */
export function quadVertex(bindsUniforms: boolean): string {
  const group = bindsUniforms ? 2 : 1;

  return /* wgsl */ `struct GlobalUniforms {
  uProjectionMatrix: mat3x3<f32>,
  uWorldTransformMatrix: mat3x3<f32>,
  uWorldColorAlpha: vec4<f32>,
  uResolution: vec2<f32>,
};
struct LocalUniforms { uTransformMatrix: mat3x3<f32>, uColor: vec4<f32>, uRound: f32 };
@group(${group}) @binding(0) var<uniform> globalUniforms: GlobalUniforms;
@group(${group + 1}) @binding(0) var<uniform> localUniforms: LocalUniforms;

${SHARED_OUTPUT}@vertex
fn mainVertex(@location(0) aPosition: vec2<f32>, @location(1) aUV: vec2<f32>) -> VSOutput {
  let mvp = globalUniforms.uProjectionMatrix * globalUniforms.uWorldTransformMatrix * localUniforms.uTransformMatrix;
  let clip = mvp * vec3<f32>(aPosition, 1.0);

  return VSOutput(vec4<f32>(clip.xy, 0.0, 1.0), aUV, localUniforms.uColor, globalUniforms.uWorldColorAlpha);
}
`;
}

/** The head of a shared fragment: the bindings of `HEADER`, no vertex stage. */
const SHARED_HEADER = /* wgsl */ `struct GlobalFilterUniforms {
  uInputSize: vec4<f32>,
  uInputPixel: vec4<f32>,
  uInputClamp: vec4<f32>,
  uOutputFrame: vec4<f32>,
  uGlobalFrame: vec4<f32>,
  uOutputTexture: vec4<f32>,
};

@group(0) @binding(0) var<uniform> gfu: GlobalFilterUniforms;
@group(0) @binding(1) var uTexture: texture_2d<f32>;
@group(0) @binding(2) var uSampler: sampler;

`;

/**
 * The entry point of a shared fragment: the body times what Pixi's own mesh shader multiplies by
 * (`defaultProgramTemplate.mjs:42`), `uColor` premultiplied, so the view's alpha and tint reach the mesh.
 */
const SHARED_TAIL = /* wgsl */ `

@fragment
fn mainFragment(
  @location(0) uv: vec2<f32>,
  @location(1) @interpolate(flat) tint: vec4<f32>,
  @location(2) @interpolate(flat) world: vec4<f32>
) -> @location(0) vec4<f32> {
  return filterBody(uv) * tint * world;
}
`;

/** A line comment or a block comment of WGSL. */
const COMMENT = /\/\/[^\n]*|\/\*[\s\S]*?\*\//g;

/** What the rewrite looks at: a comment, which it leaves alone, or the head of an entry point up to its opening brace. */
const QUAD_WALK = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|@fragment\s[^{]*[^{\s]/g;

/** The one head the rewrite fits, without its whitespace: its group names the `uv`. */
const PLAIN_HEAD =
  /^@fragmentfnmainFragment\(@location\(0\)(\w+):vec2<f32>\)->@location\(0\)vec4<f32>$/;

/** Whitespace, which a head may hold anywhere the plain one has a space, a newline or nothing. */
const SPACE = /\s/g;

/** What a body cannot carry onto the mesh: a builtin the wrapper does not pass, a name the engine's stages declare. */
const QUAD_REFUSED =
  /@builtin\s*\(|\b(?:filterBody|VSOutput|mainVertex|[Gg]lobalUniforms|[Ll]ocalUniforms)\b/;

/**
 * A fragment body as a function the wrapper calls: the plain signature found once outside a comment, rewritten to
 * `filterBody`, the rest of the text as it is. Whitespace and newlines of the signature may vary. A body read outside
 * its comments that takes a `@builtin` or declares a name of the quad program stays out.
 *
 * @param wgsl - The fragment body the game wrote.
 * @returns The rewritten body, or `undefined` when the rewrite does not fit.
 * @example
 * ```ts
 * quadBody("@fragment fn mainFragment(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> { return vec4<f32>(uv, 0.0, 1.0); }"); // "fn filterBody(uv: vec2<f32>) -> vec4<f32> { return vec4<f32>(uv, 0.0, 1.0); }"
 * ```
 */
function quadBody(wgsl: string): string | undefined {
  let found = 0;

  const rewritten = wgsl.replaceAll(QUAD_WALK, head => {
    const name = PLAIN_HEAD.exec(head.replaceAll(SPACE, ""))?.[1];

    if (name === undefined) return head;

    found += 1;

    return `fn filterBody(${name}: vec2<f32>) -> vec4<f32>`;
  });

  return found === 1 && !QUAD_REFUSED.test(wgsl.replaceAll(COMMENT, "")) ? rewritten : undefined;
}

/**
 * The fragment a filter pass and a quad share: the bindings Pixi's filter system fills (group 0), the uniform struct at
 * group 1 (`structMembers`, so it matches the instance's group member for member: a shader that asks for more than the
 * group holds fails only as an asynchronous GPU validation error, a blank view with nothing in the logs), each input's
 * texture and sampler after `fu` with its `sample<Name>` helper (a pass binds the chain's result there, the renderer the
 * held one), a backdrop's back texture and sampler with `sampleBack`, the `canvasPixel` helper, the body as
 * `filterBody`, the entry point. One text, so one compile (F258).
 *
 * @param uniforms - The uniforms in declaration order.
 * @param body - The fragment body the game wrote.
 * @param origin - The `keptOrigin` uniform, for a body that calls `canvasPixel`.
 * @param inputs - The inputs in declaration order: each from the view's own input, or each from back for a backdrop;
 *   none by default.
 * @param backdrop - True for a backdrop, whose quad reads a Source in place of the canvas under the view.
 * @returns The WGSL source of the fragment stage, or `undefined` for a body the rewrite does not fit.
 * @example
 * ```ts
 * assembleShared([], "@fragment fn mainFragment(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> { return vec4<f32>(uv, 0.0, 1.0); }")?.includes("fn filterBody(uv: vec2<f32>) -> vec4<f32>"); // true
 * assembleShared([], "@fragment fn mainFragment(@builtin(position) at: vec4<f32>) -> @location(0) vec4<f32> { return at; }"); // undefined
 * assembleShared(Bloom.filter.uniforms, BLOOM_WGSL, undefined, Bloom.filter.inputs)?.includes("@group(1) @binding(2) var brightSampler: sampler;"); // true
 * ```
 */
export function assembleShared(
  uniforms: readonly UniformSpec[],
  body: string,
  origin?: UniformSpec,
  inputs: readonly FilterInputDefinition[] = [],
  backdrop = false
): string | undefined {
  const rewritten = quadBody(body);

  if (rewritten === undefined) return undefined;

  const struct = uniformStruct(structMembers(uniforms, inputs, origin, backdrop));
  const back = backdrop ? sharedBack(inputs.length) : "";
  const helper = origin === undefined ? "" : CANVAS_PIXEL;

  return `${SHARED_HEADER}${struct}${inputBindings(inputs)}${back}${helper}${rewritten}${SHARED_TAIL}`;
}
