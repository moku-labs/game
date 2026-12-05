/**
 * @file renderer/pipelines — the Worker entry of the runner (F258, R4). No `reference lib="webworker"`: next to the dom
 * lib its globals clash, and the Worker uses only what the dom lib types too (`self`, `postMessage`, WebGPU). It runs in a Worker of its own, made from the
 * bundled source of `worker-source.generated.ts` (`scripts/build-pipelines-worker.ts`), never in the page bundle. Given
 * the file and the page's canvas format it asks for an adapter as Pixi does, compiles nothing when the adapter's sampler
 * limit is not the file's, and otherwise asks for Pixi's release device and compiles every pipeline of the file, one at
 * a time, in file order, the modules and layouts made when a pipeline first needs them. WebKit caches a compiled
 * program by its code, so the page later makes the same pipeline in a few ms instead of stopping its frames (spike D,
 * S1). A compile that fails counts and the run goes on. It posts `{ prefix: true }` once the file's prefix settled and
 * one end; it uses no DOM global, only the scope and the GPU it is handed.
 */
import { pixiDeviceRequest, samplerLimit } from "./device";
import type { PipelineFile, RecordedPipeline, Stage } from "./format";
import type { PipelineScope, StartMessage, WorkerMessage } from "./types";

/** The objects of the file made on the Worker's device so far, by index. */
type Made = {
  modules: (GPUShaderModule | undefined)[];
  groups: (GPUBindGroupLayout | undefined)[];
  layouts: (GPUPipelineLayout | undefined)[];
};

/** The device of a run, the file and what was made of it. */
type Run = { device: GPUDevice; file: PipelineFile; made: Made };

/** The loss of the run's device: `gone` once it was lost, `promise` resolves then. */
type Lost = { gone: boolean; promise: Promise<unknown> };

/**
 * The shader module of an index, made at its first use.
 *
 * @param run - The run.
 * @param index - The index in `modules`.
 * @returns The module.
 */
function moduleAt(run: Run, index: number): GPUShaderModule {
  const made =
    run.made.modules[index] ??
    run.device.createShaderModule({ code: run.file.modules[index]?.code ?? "" });

  run.made.modules[index] = made;

  return made;
}

/**
 * The bind group layout of an index, made at its first use.
 *
 * @param run - The run.
 * @param index - The index in `bindGroupLayouts`.
 * @returns The layout.
 */
function groupAt(run: Run, index: number): GPUBindGroupLayout {
  const made =
    run.made.groups[index] ??
    run.device.createBindGroupLayout({ entries: run.file.bindGroupLayouts[index]?.entries ?? [] });

  run.made.groups[index] = made;

  return made;
}

/**
 * The pipeline layout of a recorded pipeline, made at its first use; `"auto"` as recorded.
 *
 * @param run - The run.
 * @param layout - The index in `pipelineLayouts`, or `"auto"`.
 * @returns The layout.
 */
function layoutAt(run: Run, layout: number | "auto"): GPUPipelineLayout | "auto" {
  if (layout === "auto") return layout;

  const groups = run.file.pipelineLayouts[layout]?.bindGroupLayouts ?? [];
  const made =
    run.made.layouts[layout] ??
    run.device.createPipelineLayout({ bindGroupLayouts: groups.map(index => groupAt(run, index)) });

  run.made.layouts[layout] = made;

  return made;
}

/**
 * A recorded stage with its module made: what the descriptor of a stage takes (a fragment's targets are required).
 *
 * @param run - The run.
 * @param stage - The recorded stage.
 * @returns The stage of the descriptor.
 */
function stageOf(run: Run, stage: Stage): Omit<Stage, "module"> & { module: GPUShaderModule } {
  return { ...stage, module: moduleAt(run, stage.module) };
}

/**
 * Compiles one recorded pipeline, async, as WebKit caches it.
 *
 * @param run - The run.
 * @param pipeline - The recorded pipeline.
 * @returns Resolves when it compiled; rejects when it failed.
 */
async function compile(run: Run, pipeline: RecordedPipeline): Promise<unknown> {
  const { kind, layout, vertex, fragment, compute, ...rest } = pipeline;
  const shared = { ...rest, layout: layoutAt(run, layout) };

  if (kind === "compute" && compute !== undefined) {
    return run.device.createComputePipelineAsync({ ...shared, compute: stageOf(run, compute) });
  }

  if (vertex === undefined) throw new Error("a render pipeline without a vertex stage");

  return run.device.createRenderPipelineAsync({
    ...shared,
    vertex: stageOf(run, vertex),
    ...(fragment === undefined
      ? {}
      : { fragment: { ...stageOf(run, fragment), targets: fragment.targets ?? [] } })
  });
}

/**
 * The device of a run, as Pixi's release device: no adapter options, Pixi's features the adapter has and the two
 * sampler limits at the adapter's values. Nothing when the adapter's sampler limit is not the file's: Pixi's WGSL
 * differs there, so the file's programs are not the page's.
 *
 * @param gpu - The Worker's `navigator.gpu`.
 * @param start - The file and the canvas format.
 * @returns The device, or why there is none.
 */
async function deviceOf(
  gpu: GPU,
  start: StartMessage
): Promise<GPUDevice | Extract<WorkerMessage, { end: "skipped" }>> {
  const adapter = await gpu.requestAdapter();

  if (adapter === null) return { end: "skipped", reason: "adapter" };
  if (samplerLimit(adapter.limits) !== start.file.stamp.samplers) {
    return { end: "skipped", reason: "samplers" };
  }

  try {
    return await adapter.requestDevice(pixiDeviceRequest(adapter));
  } catch {
    return { end: "skipped", reason: "device" };
  }
}

/**
 * Compiles the file's pipelines one at a time in file order, each after the one before settled, and posts the prefix
 * once `prefix` of them settled (at once for 0). Stops at a lost device.
 *
 * @param scope - Where the messages go.
 * @param run - The run.
 * @param lost - Resolves when the device is lost.
 * @returns The failed compiles, or `undefined` when the device was lost.
 */
async function compileAll(scope: PipelineScope, run: Run, lost: Lost): Promise<number | undefined> {
  const { pipelines, prefix } = run.file;
  let failed = 0;

  if (prefix === 0) scope.postMessage({ prefix: true });

  for (const [index, pipeline] of pipelines.entries()) {
    try {
      await Promise.race([compile(run, pipeline), lost.promise]);
    } catch {
      failed += 1;
    }

    if (lost.gone) return undefined;
    if (index + 1 === prefix) scope.postMessage({ prefix: true });
  }

  return failed;
}

/**
 * One run of the Worker: the device, every compile, one end. The device is destroyed at the end.
 *
 * @param scope - Where the messages go.
 * @param gpu - The Worker's `navigator.gpu`.
 * @param start - The file and the page's canvas format.
 * @returns Resolves after the end was posted.
 */
async function runFile(scope: PipelineScope, gpu: GPU, start: StartMessage): Promise<void> {
  if (start.canvas !== start.file.stamp.canvas) {
    scope.postMessage({ end: "skipped", reason: "canvas" });

    return;
  }

  let device: GPUDevice | undefined;

  try {
    const answer = await deviceOf(gpu, start);

    if ("end" in answer) {
      scope.postMessage(answer);

      return;
    }

    device = answer;

    const lost: Lost = { gone: false, promise: Promise.resolve() };

    lost.promise = device.lost.then(() => {
      lost.gone = true;
    });

    const failed = await compileAll(scope, { device, file: start.file, made: emptyMade() }, lost);

    scope.postMessage(failed === undefined ? { end: "lost" } : { end: "done", failed });
  } catch {
    scope.postMessage({ end: "skipped", reason: "error" });
  } finally {
    device?.destroy();
  }
}

/**
 * Nothing made yet.
 *
 * @returns Three empty lists.
 */
function emptyMade(): Made {
  return { modules: [], groups: [], layouts: [] };
}

/**
 * Installs the Worker on its scope: the one message of the page starts the run. Exported for the tests, which hand it a
 * stand-in scope and GPU.
 *
 * @param scope - The worker's global scope, or a stand-in.
 * @param gpu - Its `navigator.gpu`.
 */
export function runPipelines(scope: PipelineScope, gpu: GPU): void {
  scope.addEventListener("message", (event: MessageEvent<StartMessage>) => {
    void runFile(scope, gpu, event.data);
  });
}

/**
 * Tells a worker's global scope: `importScripts` is there and nowhere else.
 *
 * @param scope - `globalThis`.
 * @returns True inside a Worker.
 */
function isWorkerScope(scope: object): scope is PipelineScope {
  return "importScripts" in scope && "postMessage" in scope && "addEventListener" in scope;
}

// Run as a Worker (the bundled source): install on the worker's own scope. Imported by a test: nothing.
if (isWorkerScope(globalThis)) runPipelines(globalThis, globalThis.navigator.gpu);
