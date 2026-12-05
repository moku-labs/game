/**
 * @file renderer/pipelines — the recorder of the GPU programs (F258, R12, R12a): on a `?record-pipelines` page of an
 * agent build it wraps the engine's own device with own properties, before `app.init`, and keeps every shader module,
 * bind group layout, pipeline layout and pipeline the page creates, deduplicated and in call order, objects turned into
 * indexes. The file it gives is the one `parsePipelineFile` reads (R1), with Pixi's batch and the engine's SDF text
 * batch first. No prototype is touched, and its remover leaves a wrap made on top of it (the monitor's compile count)
 * in place. A wrap never throws into the page: a descriptor it cannot keep is left out.
 */
import {
  hashCodes,
  type PipelineFile,
  type PipelineStamp,
  type RecordedPipeline,
  type Stage
} from "./format";
import { restoreOwn } from "./own";
import type { Recorder } from "./types";

/** The descriptor and the result of each method the recorder wraps. */
type Made = {
  createShaderModule: [GPUShaderModuleDescriptor, GPUShaderModule];
  createBindGroupLayout: [GPUBindGroupLayoutDescriptor, GPUBindGroupLayout];
  createPipelineLayout: [GPUPipelineLayoutDescriptor, GPUPipelineLayout];
  createRenderPipeline: [GPURenderPipelineDescriptor, GPURenderPipeline];
  createRenderPipelineAsync: [GPURenderPipelineDescriptor, Promise<GPURenderPipeline>];
  createComputePipeline: [GPUComputePipelineDescriptor, GPUComputePipeline];
  createComputePipelineAsync: [GPUComputePipelineDescriptor, Promise<GPUComputePipeline>];
};

/** A method the recorder wraps. */
type Wrapped = keyof Made;

/**
 * Tells a pipeline of Pixi's default batcher or of the engine's SDF text batcher by the label Pixi gives it
 * (`PIXI Pipeline (<program>)`): they draw the splash, so they lead the file (R12a).
 *
 * @param label - The pipeline's label.
 * @returns True for a batcher.
 * @example
 * ```ts
 * batcher("PIXI Pipeline (moku-sdf-batch)"); // true
 * ```
 */
function batcher(label: string | undefined): boolean {
  return label === "PIXI Pipeline (batch)" || label === "PIXI Pipeline (moku-sdf-batch)";
}

/**
 * Creates an empty recording.
 *
 * @param startedAt - The clock when the recording starts.
 * @returns The recorder, with no device asked for yet.
 */
export function createRecorder(startedAt: number): Recorder {
  return {
    modules: [],
    moduleCodes: new Map(),
    groups: [],
    groupKeys: new Map(),
    layouts: [],
    layoutKeys: new Map(),
    pipelines: [],
    pipelineKeys: new Set(),
    indexes: new WeakMap(),
    remove: undefined,
    device: undefined,
    samplers: 0,
    startedAt,
    readySeen: false,
    counting: false,
    frames: 0,
    mark: undefined,
    tap: false
  };
}

/**
 * A plain JSON copy of a GPU dictionary: what the file keeps of it.
 *
 * @param value - The dictionary.
 * @returns The copy; a field that is `undefined` is left out.
 * @example
 * ```ts
 * plain({ format: "bgra8unorm", blend: undefined }); // { format: "bgra8unorm" }
 * ```
 */
function plain<T>(value: T): T {
  // eslint-disable-next-line unicorn/prefer-structured-clone -- the file is JSON: the copy keeps what JSON keeps, and drops what it drops.
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * The index of a value in a deduplicated list: the one it has, or a new one at the end.
 *
 * @param keys - The index of every key in the list.
 * @param key - The key of the value.
 * @param add - Appends the value to the list and answers its index.
 * @returns The index.
 */
function indexOf(keys: Map<string, number>, key: string, add: () => number): number {
  const known = keys.get(key);

  if (known !== undefined) return known;

  const index = add();

  keys.set(key, index);

  return index;
}

/**
 * Keeps a shader module: its code once, the module mapped to the code's index.
 *
 * @param recorder - The recording.
 * @param descriptor - The module descriptor.
 * @param made - The module.
 */
function noteModule(
  recorder: Recorder,
  descriptor: GPUShaderModuleDescriptor,
  made: GPUShaderModule
): void {
  const { code } = descriptor;

  recorder.indexes.set(
    made,
    indexOf(recorder.moduleCodes, code, () => recorder.modules.push({ code }) - 1)
  );
}

/**
 * Keeps a bind group layout: its entries once, the layout mapped to their index.
 *
 * @param recorder - The recording.
 * @param descriptor - The layout descriptor.
 * @param made - The layout.
 */
function noteGroup(
  recorder: Recorder,
  descriptor: GPUBindGroupLayoutDescriptor,
  made: GPUBindGroupLayout
): void {
  const entries = plain([...descriptor.entries]);

  recorder.indexes.set(
    made,
    indexOf(
      recorder.groupKeys,
      JSON.stringify(entries),
      () => recorder.groups.push({ entries }) - 1
    )
  );
}

/**
 * Keeps a pipeline layout: its list of group indexes once. A layout with a group the recorder does not know, or a hole,
 * is not kept, nor any pipeline on it.
 *
 * @param recorder - The recording.
 * @param descriptor - The layout descriptor.
 * @param made - The layout.
 */
function noteLayout(
  recorder: Recorder,
  descriptor: GPUPipelineLayoutDescriptor,
  made: GPUPipelineLayout
): void {
  const groups: number[] = [];

  for (const group of descriptor.bindGroupLayouts) {
    const index = group === null ? undefined : recorder.indexes.get(group);

    if (index === undefined) return;

    groups.push(index);
  }

  recorder.indexes.set(
    made,
    indexOf(
      recorder.layoutKeys,
      groups.join(","),
      () => recorder.layouts.push({ bindGroupLayouts: groups }) - 1
    )
  );
}

/**
 * A list of GPU dictionaries as the file keeps it: no hole, since the file has no way to write one.
 *
 * @param list - The list of the descriptor.
 * @returns The copy, or `undefined` when it has a hole.
 */
function denseCopy<Entry extends object>(list: readonly (Entry | null)[]): Entry[] | undefined {
  const copy: Entry[] = [];

  for (const entry of list) {
    if (entry === null) return undefined;

    copy.push(plain(entry));
  }

  return copy;
}

/**
 * A recorded stage: the index of its module and what the descriptor gave it.
 *
 * @param recorder - The recording.
 * @param stage - The stage of the descriptor.
 * @returns The stage, or `undefined` for a module the recorder does not know or a list with a hole.
 */
function stageOf(
  recorder: Recorder,
  stage: GPUProgrammableStage & {
    buffers?: (GPUVertexBufferLayout | null)[];
    targets?: (GPUColorTargetState | null)[];
  }
): Stage | undefined {
  const module = recorder.indexes.get(stage.module);

  if (module === undefined) return undefined;

  const recorded: Stage = { module };

  if (stage.entryPoint !== undefined) recorded.entryPoint = stage.entryPoint;
  if (stage.constants !== undefined) recorded.constants = plain(stage.constants);

  if (stage.buffers !== undefined) {
    const buffers = denseCopy(stage.buffers);

    if (buffers === undefined) return undefined;

    recorded.buffers = buffers;
  }

  if (stage.targets !== undefined) {
    const targets = denseCopy(stage.targets);

    if (targets === undefined) return undefined;

    recorded.targets = targets;
  }

  return recorded;
}

/**
 * The layout of a pipeline as the file names it: `"auto"`, or the index of a recorded layout.
 *
 * @param recorder - The recording.
 * @param layout - The layout of the descriptor.
 * @returns The layout, or `undefined` for one the recorder does not know.
 */
function layoutOf(
  recorder: Recorder,
  layout: GPUPipelineLayout | GPUAutoLayoutMode
): number | "auto" | undefined {
  return layout === "auto" ? "auto" : recorder.indexes.get(layout);
}

/**
 * Appends a pipeline the recording has not got yet.
 *
 * @param recorder - The recording.
 * @param pipeline - The pipeline, or `undefined` for one it cannot keep.
 */
function addPipeline(recorder: Recorder, pipeline: RecordedPipeline | undefined): void {
  if (pipeline === undefined) return;

  const key = JSON.stringify(pipeline);

  if (recorder.pipelineKeys.has(key)) return;

  recorder.pipelineKeys.add(key);
  recorder.pipelines.push(pipeline);
}

/**
 * A render pipeline as the file keeps it.
 *
 * @param recorder - The recording.
 * @param descriptor - The pipeline descriptor.
 * @returns The record, or `undefined` when a module or the layout is not known.
 */
function renderRecord(
  recorder: Recorder,
  descriptor: GPURenderPipelineDescriptor
): RecordedPipeline | undefined {
  const layout = layoutOf(recorder, descriptor.layout);
  const vertex = stageOf(recorder, descriptor.vertex);
  const fragment =
    descriptor.fragment === undefined ? undefined : stageOf(recorder, descriptor.fragment);

  if (layout === undefined || vertex === undefined) return undefined;
  if (descriptor.fragment !== undefined && fragment === undefined) return undefined;

  const record: RecordedPipeline = {
    kind: "render",
    ...(descriptor.label === undefined ? {} : { label: descriptor.label }),
    layout,
    vertex
  };

  if (fragment !== undefined) record.fragment = fragment;
  if (descriptor.primitive !== undefined) record.primitive = plain(descriptor.primitive);
  if (descriptor.depthStencil !== undefined) record.depthStencil = plain(descriptor.depthStencil);
  if (descriptor.multisample !== undefined) record.multisample = plain(descriptor.multisample);

  return record;
}

/**
 * A compute pipeline as the file keeps it.
 *
 * @param recorder - The recording.
 * @param descriptor - The pipeline descriptor.
 * @returns The record, or `undefined` when its module or its layout is not known.
 */
function computeRecord(
  recorder: Recorder,
  descriptor: GPUComputePipelineDescriptor
): RecordedPipeline | undefined {
  const layout = layoutOf(recorder, descriptor.layout);
  const compute = stageOf(recorder, descriptor.compute);

  if (layout === undefined || compute === undefined) return undefined;

  return {
    kind: "compute",
    ...(descriptor.label === undefined ? {} : { label: descriptor.label }),
    layout,
    compute
  };
}

/**
 * Wraps one method of the device with an own property that calls what was there and notes the call while the
 * recording is on. Its remover puts back what it found, unless another wrap stands on top of it now: that one keeps
 * calling it, and it only passes the calls on.
 *
 * @param device - The engine's own device.
 * @param name - The method.
 * @param live - The switch of the recording: off, a wrap only passes the calls on.
 * @param live.on - True while the recording notes calls.
 * @param note - Notes one call.
 * @returns The remover.
 */
function wrapOne<Name extends Wrapped>(
  device: GPUDevice,
  name: Name,
  live: { on: boolean },
  note: (descriptor: Made[Name][0], made: Made[Name][1]) => void
): () => void {
  const found = Reflect.getOwnPropertyDescriptor(device, name);
  const original = Reflect.get(device, name) as (
    this: GPUDevice,
    descriptor: Made[Name][0]
  ) => Made[Name][1];
  /**
   * The wrap: passes the call on, then notes it while the recording is live.
   *
   * @param this - The device.
   * @param descriptor - The descriptor of the call.
   * @returns What the device made.
   */
  const wrapped = function recorded(this: GPUDevice, descriptor: Made[Name][0]): Made[Name][1] {
    const made = original.call(this, descriptor);

    if (live.on) {
      try {
        note(descriptor, made);
      } catch {
        // A descriptor the file cannot hold is left out: the page goes on as without the recorder.
      }
    }

    return made;
  };

  Reflect.defineProperty(device, name, { configurable: true, writable: true, value: wrapped });

  return () => {
    if (Reflect.getOwnPropertyDescriptor(device, name)?.value === wrapped) {
      restoreOwn(device, name, found);
    }
  };
}

/**
 * Wraps the engine's own device: its shader modules, bind group layouts, pipeline layouts and render and compute
 * pipelines (sync and async) are recorded from now on, in call order, each once. Own properties only.
 *
 * @param recorder - The recording.
 * @param device - The engine's own device, before `app.init`.
 * @returns The remover: the recording stops, and every wrap not covered by another is taken off.
 */
export function wrapDevice(recorder: Recorder, device: GPUDevice): () => void {
  const live = { on: true };
  const render = (descriptor: GPURenderPipelineDescriptor): void =>
    addPipeline(recorder, renderRecord(recorder, descriptor));
  const compute = (descriptor: GPUComputePipelineDescriptor): void =>
    addPipeline(recorder, computeRecord(recorder, descriptor));
  const removers = [
    wrapOne(device, "createShaderModule", live, (descriptor, made) =>
      noteModule(recorder, descriptor, made)
    ),
    wrapOne(device, "createBindGroupLayout", live, (descriptor, made) =>
      noteGroup(recorder, descriptor, made)
    ),
    wrapOne(device, "createPipelineLayout", live, (descriptor, made) =>
      noteLayout(recorder, descriptor, made)
    ),
    wrapOne(device, "createRenderPipeline", live, render),
    wrapOne(device, "createRenderPipelineAsync", live, render),
    wrapOne(device, "createComputePipeline", live, compute),
    wrapOne(device, "createComputePipelineAsync", live, compute)
  ];

  return () => {
    live.on = false;
    for (const remove of removers) remove();
  };
}

/**
 * Moves the pipelines of Pixi's batch and of the engine's SDF text batch to the front, in their recorded order, the
 * others after them in theirs (R12a: the page compiled them itself before the Worker reached them). The prefix keeps
 * every pipeline it had: a batcher recorded after the mark joins it.
 *
 * @param pipelines - The pipelines, in recorded order.
 * @param mark - The prefix before the move.
 * @returns The pipelines in file order and the prefix.
 */
export function batchersFirst(
  pipelines: readonly RecordedPipeline[],
  mark: number
): { pipelines: RecordedPipeline[]; prefix: number } {
  const first: RecordedPipeline[] = [];
  const rest: RecordedPipeline[] = [];
  let late = 0;

  for (const [index, pipeline] of pipelines.entries()) {
    if (!batcher(pipeline.label)) {
      rest.push(pipeline);
      continue;
    }

    first.push(pipeline);
    if (index >= mark) late += 1;
  }

  return { pipelines: [...first, ...rest], prefix: Math.min(mark, pipelines.length) + late };
}

/**
 * The file of a recording that passed its mark: the stamp (its hash taken here), the prefix, every module and layout,
 * and the pipelines with the batchers first.
 *
 * @param recorder - The recording, its mark set.
 * @param stamp - The stamp of the recording build and device, without the hash.
 * @returns The file `parsePipelineFile` reads.
 */
export function recordedFile(recorder: Recorder, stamp: Omit<PipelineStamp, "hash">): PipelineFile {
  const { pipelines, prefix } = batchersFirst(
    recorder.pipelines,
    recorder.mark ?? recorder.pipelines.length
  );

  return {
    version: 1,
    stamp: { ...stamp, hash: hashCodes(recorder.modules.map(module => module.code)) },
    prefix,
    modules: [...recorder.modules],
    bindGroupLayouts: [...recorder.groups],
    pipelineLayouts: [...recorder.layouts],
    pipelines
  };
}
