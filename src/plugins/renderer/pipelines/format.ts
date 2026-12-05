/* eslint-disable unicorn/no-null -- a file that fails its check parses to `null` (delta spec R1). */
/**
 * @file renderer/pipelines — the file of recorded GPU programs (F258, R1): `generated/pipelines.json` of a game, served
 * as `pipelines.json` next to its `index.html`. It holds every shader module, bind group layout, pipeline layout and
 * pipeline one boot of the game creates in WebKit, in compile order, and the stamp of the build that recorded it. The
 * Worker of the runner compiles it on a device of its own while the page loads, so the page later creates the same
 * programs from the cache instead of stopping a frame for each. Objects refer to each other by index. Parsing checks the
 * structure, every index, the prefix and the hash of the module codes: a hand-edited or truncated file parses to `null`.
 */

/**
 * One shader stage of a recorded pipeline: the index of its module in `modules`, and what the descriptor gave it.
 *
 * @example
 * ```ts
 * const stage: Stage = { module: 4, entryPoint: "main", targets: [{ format: "bgra8unorm" }] };
 * ```
 */
export type Stage = {
  module: number;
  entryPoint?: string;
  constants?: Record<string, number>;
  buffers?: GPUVertexBufferLayout[];
  targets?: GPUColorTargetState[];
};

/**
 * One pipeline as the page created it: a render pipeline (vertex, and a fragment unless it draws none) or a compute
 * pipeline, its layout an index in `pipelineLayouts` or `"auto"`.
 *
 * @example
 * ```ts
 * const batch: RecordedPipeline = {
 *   kind: "render",
 *   label: "PIXI Pipeline (batch)",
 *   layout: 0,
 *   vertex: { module: 3, entryPoint: "main" },
 *   fragment: { module: 4, entryPoint: "main", targets: [{ format: "bgra8unorm" }] }
 * };
 * ```
 */
export type RecordedPipeline = {
  kind: "render" | "compute";
  label?: string;
  layout: number | "auto";
  vertex?: Stage;
  fragment?: Stage;
  compute?: Stage;
  primitive?: GPUPrimitiveState;
  depthStencil?: GPUDepthStencilState;
  multisample?: GPUMultisampleState;
};

/**
 * The build and the device a file was recorded on: the Worker runs only where they match the page's.
 *
 * @example
 * ```ts
 * const stamp: PipelineStamp = {
 *   engine: "0.15.231+9c41e0",
 *   pixi: "8.22.0",
 *   samplers: 22,
 *   canvas: "bgra8unorm",
 *   hash: "5f0a3c1e"
 * };
 * ```
 */
export type PipelineStamp = {
  /** The engine id (`__MOKU_GAME_ENGINE__`) of the recording build. */
  engine: string;
  /** `pixi.VERSION` of the recording build. */
  pixi: string;
  /** `min(maxSampledTexturesPerShaderStage, maxSamplersPerShaderStage)` of the recording adapter. */
  samplers: number;
  /** The canvas format of the recording run. */
  canvas: GPUTextureFormat;
  /** FNV-1a 32 of the module codes in order (`hashCodes`), 8 hex digits. */
  hash: string;
};

/**
 * The file of recorded GPU programs, version 1.
 *
 * @example
 * ```ts
 * const file = parsePipelineFile(await (await fetch("pipelines.json")).json());
 * file?.pipelines.length; // 119
 * file?.prefix; // 16: compiled before `ready` may post
 * ```
 */
export type PipelineFile = {
  version: 1;
  stamp: PipelineStamp;
  /** `pipelines[0..prefix)` are compiled before `ready` may post (R8). */
  prefix: number;
  modules: { code: string }[];
  bindGroupLayouts: { entries: GPUBindGroupLayoutEntry[] }[];
  /** Each layout lists indexes in `bindGroupLayouts`. */
  pipelineLayouts: { bindGroupLayouts: number[] }[];
  /** In compile order. */
  pipelines: RecordedPipeline[];
};

/** The offset basis of FNV-1a 32. */
const FNV_OFFSET = 0x81_1c_9d_c5;

/** The prime of FNV-1a 32. */
const FNV_PRIME = 0x01_00_01_93;

/**
 * One step of FNV-1a 32.
 *
 * @param hash - The hash so far.
 * @param unit - The next code point.
 * @returns The hash with the unit.
 * @example
 * ```ts
 * fnvStep(0x811c9dc5, 97).toString(16); // "e40c292c", the hash of "a"
 * ```
 */
function fnvStep(hash: number, unit: number): number {
  return Math.imul(hash ^ unit, FNV_PRIME) >>> 0;
}

/**
 * The hash of the stamp: FNV-1a 32 over the module codes in order, a NUL between two codes, one step per code point
 * (WGSL is ASCII, so these are its bytes), as 8 hex digits.
 *
 * @param codes - The module codes, in file order.
 * @returns The hash.
 * @example
 * ```ts
 * hashCodes(["a"]); // "e40c292c"
 * hashCodes([]); // "811c9dc5"
 * ```
 */
export function hashCodes(codes: readonly string[]): string {
  let hash = FNV_OFFSET;

  for (const [index, code] of codes.entries()) {
    if (index > 0) hash = fnvStep(hash, 0);

    for (const char of code) hash = fnvStep(hash, char.codePointAt(0) ?? 0);
  }

  return hash.toString(16).padStart(8, "0");
}

/**
 * Tells a JSON object from an array, `null` and a scalar.
 *
 * @param value - A parsed JSON value.
 * @returns True for an object.
 * @example
 * ```ts
 * isObject({ code: "" }); // true
 * ```
 */
function isObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Tells a string.
 *
 * @param value - A parsed JSON value.
 * @returns True for a string.
 * @example
 * ```ts
 * isString("main"); // true
 * ```
 */
function isString(value: unknown): value is string {
  return typeof value === "string";
}

/**
 * Tells an index into a list of `length` entries.
 *
 * @param value - A parsed JSON value.
 * @param length - The length of the list.
 * @returns True for a whole number from 0 to `length - 1`.
 * @example
 * ```ts
 * isIndex(3, 4); // true
 * ```
 */
function isIndex(value: unknown, length: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value < length;
}

/**
 * Tells a list whose every entry passes a check.
 *
 * @param value - A parsed JSON value.
 * @param check - The check of one entry.
 * @returns True for such a list, an empty one too.
 */
function isList<Entry>(
  value: unknown,
  check: (entry: unknown) => entry is Entry
): value is Entry[] {
  return Array.isArray(value) && value.every(entry => check(entry));
}

/**
 * Tells a list of objects: the GPU dictionaries the file passes on as they were recorded (vertex buffers, color
 * targets, bind group entries). WebGPU checks their fields when the Worker compiles: a bad one counts as a failure.
 *
 * @param value - A parsed JSON value.
 * @returns True for a list of objects.
 * @example
 * ```ts
 * isObjectList([{ format: "bgra8unorm" }]); // true
 * ```
 */
function isObjectList<Entry extends object>(value: unknown): value is Entry[] {
  return Array.isArray(value) && value.every(entry => isObject(entry));
}

/**
 * Tells an object of pipeline constants: numbers by name.
 *
 * @param value - A parsed JSON value.
 * @returns True for such an object.
 * @example
 * ```ts
 * isConstants({ TEST_VALUE: 1 }); // true
 * ```
 */
function isConstants(value: unknown): value is Record<string, number> {
  return isObject(value) && Object.values(value).every(entry => typeof entry === "number");
}

/**
 * Tells whether a field the file may leave out is absent or passes its check.
 *
 * @param record - The object.
 * @param key - The field.
 * @param check - The check of a present field.
 * @returns True when it is absent or passes.
 */
function optional(
  record: Readonly<Record<string, unknown>>,
  key: string,
  check: (value: unknown) => boolean
): boolean {
  return !Object.hasOwn(record, key) || check(record[key]);
}

/**
 * Tells a recorded stage whose module is in the file.
 *
 * @param value - A parsed JSON value.
 * @param modules - The modules of the file.
 * @returns True for a stage.
 */
function isStage(value: unknown, modules: number): value is Stage {
  return (
    isObject(value) &&
    isIndex(value.module, modules) &&
    optional(value, "entryPoint", isString) &&
    optional(value, "constants", isConstants) &&
    optional(value, "buffers", isObjectList) &&
    optional(value, "targets", isObjectList)
  );
}

/**
 * Tells whether the stages of a pipeline fit its kind: a render pipeline has a vertex stage, may have a fragment and has
 * no compute stage; a compute pipeline has a compute stage alone.
 *
 * @param pipeline - The pipeline object.
 * @param modules - The modules of the file.
 * @returns True when they fit.
 */
function stagesFit(pipeline: Readonly<Record<string, unknown>>, modules: number): boolean {
  const stage = (value: unknown): boolean => isStage(value, modules);

  if (pipeline.kind === "render") {
    return (
      stage(pipeline.vertex) &&
      optional(pipeline, "fragment", stage) &&
      !Object.hasOwn(pipeline, "compute")
    );
  }

  return (
    pipeline.kind === "compute" &&
    stage(pipeline.compute) &&
    !Object.hasOwn(pipeline, "vertex") &&
    !Object.hasOwn(pipeline, "fragment")
  );
}

/**
 * Tells a recorded pipeline whose modules and layout are in the file.
 *
 * @param value - A parsed JSON value.
 * @param modules - The modules of the file.
 * @param layouts - The pipeline layouts of the file.
 * @returns True for a pipeline.
 */
function isPipeline(value: unknown, modules: number, layouts: number): value is RecordedPipeline {
  return (
    isObject(value) &&
    stagesFit(value, modules) &&
    (value.layout === "auto" || isIndex(value.layout, layouts)) &&
    optional(value, "label", isString) &&
    optional(value, "primitive", isObject) &&
    optional(value, "depthStencil", isObject) &&
    optional(value, "multisample", isObject)
  );
}

/**
 * Tells the stamp of a file.
 *
 * @param value - A parsed JSON value.
 * @returns True for a stamp.
 */
function isStamp(value: unknown): value is PipelineStamp {
  return (
    isObject(value) &&
    isString(value.engine) &&
    isString(value.pixi) &&
    isString(value.canvas) &&
    isString(value.hash) &&
    typeof value.samplers === "number" &&
    Number.isInteger(value.samplers) &&
    value.samplers >= 0
  );
}

/**
 * Tells a shader module of the file.
 *
 * @param value - A parsed JSON value.
 * @returns True for `{ code }`.
 */
function isModule(value: unknown): value is { code: string } {
  return isObject(value) && isString(value.code);
}

/**
 * Tells a bind group layout of the file.
 *
 * @param value - A parsed JSON value.
 * @returns True for `{ entries }`.
 */
function isGroupLayout(value: unknown): value is { entries: GPUBindGroupLayoutEntry[] } {
  return isObject(value) && isObjectList(value.entries);
}

/**
 * Parses the file of recorded GPU programs: its structure, every index (a module, a bind group layout, a pipeline
 * layout), the prefix (at most the pipelines) and the hash of the module codes. Never throws.
 *
 * @param json - What `response.json()` gave.
 * @returns The file, or `null` on any mismatch: a hand-edited or truncated file, another version.
 * @example
 * ```ts
 * parsePipelineFile({ version: 2 }); // null
 * ```
 */
export function parsePipelineFile(json: unknown): PipelineFile | null {
  if (!isObject(json) || json.version !== 1) return null;

  const { stamp, prefix, modules, bindGroupLayouts, pipelineLayouts, pipelines } = json;

  if (!isStamp(stamp) || !isList(modules, isModule) || !isList(bindGroupLayouts, isGroupLayout)) {
    return null;
  }

  const groups = bindGroupLayouts.length;
  const isLayout = (value: unknown): value is { bindGroupLayouts: number[] } =>
    isObject(value) &&
    isList(value.bindGroupLayouts, (index): index is number => isIndex(index, groups));

  if (!isList(pipelineLayouts, isLayout)) return null;

  const layouts = pipelineLayouts.length;
  const isOne = (value: unknown): value is RecordedPipeline =>
    isPipeline(value, modules.length, layouts);

  if (!isList(pipelines, isOne) || !isIndex(prefix, pipelines.length + 1)) return null;
  if (stamp.hash !== hashCodes(modules.map(module => module.code))) return null;

  return { version: 1, stamp, prefix, modules, bindGroupLayouts, pipelineLayouts, pipelines };
}
