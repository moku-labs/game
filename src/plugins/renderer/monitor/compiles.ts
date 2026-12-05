/* eslint-disable unicorn/no-null -- a compile without a label is named `null` in the log (spec 11 R5). */
/**
 * @file renderer/monitor — pipeline compiles of an agent build (R5). Pixi creates its WebGPU pipelines in a private
 * method, so no subclass sees a creation; the count is taken one level lower, on GPU objects that belong to this
 * application, never on a prototype and never on a Pixi object (OQ4): own properties on the engine's own device, and
 * `linkProgram` on this application's WebGL context. The remover puts back the own property it found (the wrap of the
 * recorder of the programs, F258), or deletes it, so the prototype's method shows through again. A restore attaches to the new device or context. Each record also notes where it happened:
 * the pass of the frame, and the filter kind and its owner while a filter applies; a compile of a plain batch has
 * none. The flush turns the records into `shader` events. On WebGPU a pipeline costs its frame on the GPU queue, not in
 * its call (F258: ~370 ms of queue wait for a 0–1 ms call on an iPhone): a pipeline made in a frame waits for the
 * queue's answer at the end of that frame, and its `ms` is the wait. Every record of a frame shares one wait, so the
 * `ms` of one frame's records are never summed. A pipeline made in a frame the warm-up drew nothing in, once the
 * warm-up is over, is one it missed: `renderer:late-pipeline`, once per label and filter, with whether its modules are in
 * the file the Worker of the runner compiled (F258).
 */
import { restoreOwn } from "../pipelines/own";
import { warmUpRuns } from "../pipelines/warming";
import { pageNow } from "./clock";
import { SHADER_WHATS, type ShaderEventDetail } from "./log-types";
import {
  COUNT,
  type CompileRecord,
  type CompileRing,
  type MonitorSinks,
  type PerfCtx,
  SECTION
} from "./types";
import { cellF64, roundTo } from "./units";

/** How long a record waits for the GPU queue's answer before it takes the call's time: the queue may never answer. */
const WAIT_LIMIT_MS = 2000;

/**
 * Keeps one compile or shader module in the next of the 64 pre-made records: its frame, its label by reference, the
 * CPU time of the creation call, the part a frame waits for, and the pass, filter kind and owner of the moment.
 *
 * @param sinks - The sinks.
 * @param frame - The frame running now.
 * @param label - The pipeline's or module's label, or `null`.
 * @param ms - The time of the call.
 * @param module - True for a WebGPU shader module.
 */
function writeRecord(
  sinks: MonitorSinks,
  frame: number,
  label: string | null,
  ms: number,
  module: boolean
): void {
  const ring = sinks.compiles;
  const record = ring.records[ring.next];
  const applying = sinks.filterDepth > 0;

  ring.next = (ring.next + 1) % ring.records.length;
  ring.size = Math.min(ring.size + 1, ring.records.length);
  ring.written += 1;

  if (record === undefined) return;

  record.frame = frame;
  record.label = label;
  record.ms = ms;
  record.started = Number.NaN;
  record.callMs = ms;
  record.pending = false;
  record.module = module;
  record.pass = sinks.inFrame ? cellF64(sinks.counts, COUNT.passes) - 1 : -1;
  record.kind = applying ? sinks.filterKind + 1 : 0;
  record.owner = applying ? sinks.filterOwner : 0;
}

/**
 * Counts one compile of the frame and keeps its record, while the `shaders` section is on.
 *
 * @param sinks - The sinks.
 * @param frame - The frame running now.
 * @param label - The pipeline's label, or `null`.
 * @param ms - The time of the call.
 */
export function recordCompile(
  sinks: MonitorSinks,
  frame: number,
  label: string | null,
  ms: number
): void {
  if ((sinks.sections & SECTION.shaders) === 0) return;

  sinks.counts[COUNT.compiles] = cellF64(sinks.counts, COUNT.compiles) + 1;
  writeRecord(sinks, frame, label, ms, false);
}

/**
 * Keeps the record of one shader module: not a compile of the frame's count, a `shader` event of its own. Nothing
 * while the `shaders` section is off.
 *
 * @param sinks - The sinks.
 * @param frame - The frame running now.
 * @param label - The module's label, or `null`.
 * @param ms - The time of the call.
 */
export function recordModule(
  sinks: MonitorSinks,
  frame: number,
  label: string | null,
  ms: number
): void {
  if ((sinks.sections & SECTION.shaders) === 0) return;

  sinks.compiles.shaderModules += 1;
  writeRecord(sinks, frame, label, ms, true);
}

/**
 * The compiles of one frame still in the ring, oldest first; shader modules left out.
 *
 * @param sinks - The sinks.
 * @param frame - The frame number.
 * @returns Label and time of each.
 */
export function compilesOf(
  sinks: MonitorSinks,
  frame: number
): { label: string | null; ms: number }[] {
  const ring = sinks.compiles;
  const found: { label: string | null; ms: number }[] = [];

  for (let age = ring.size - 1; age >= 0; age -= 1) {
    const record = ring.records[(ring.next - 1 - age + ring.records.length) % ring.records.length];

    if (record?.frame === frame && !record.module) {
      found.push({ label: record.label, ms: record.ms });
    }
  }

  return found;
}

/**
 * Tells whether a record still waits for the GPU queue's answer; one that waited 2 s waits no more and keeps the call's
 * time.
 *
 * @param record - The record.
 * @param now - The page clock.
 * @returns True while its answer may still come.
 */
function stillWaits(record: CompileRecord, now: number): boolean {
  if (!record.pending) return false;
  if (now - record.started <= WAIT_LIMIT_MS) return true;

  record.pending = false;

  return false;
}

/**
 * The details of the `shader` events not sent yet, oldest first, from the records still in the ring (the 64 newest);
 * marks them sent. Stops at the first record that still waits for the GPU queue, unless it waited 2 s: that one takes
 * the call's time. Built at the flush: it allocates.
 *
 * @param pc - The perf context.
 * @param viewOf - The label of an entity's view now, or `null`.
 * @returns One detail per compile or module.
 */
export function takeShaderEvents(
  pc: PerfCtx,
  viewOf: (entity: number) => string | null
): ShaderEventDetail[] {
  const ring = pc.sinks.compiles;
  const { kindNames } = pc.sinks;
  const first = Math.max(ring.sent, ring.written - ring.records.length);
  const boot = pc.perf.firstDrawnFrame;
  const now = pageNow();
  const details: ShaderEventDetail[] = [];

  for (let sequence = first; sequence < ring.written; sequence += 1) {
    const record = ring.records[sequence % ring.records.length];

    if (record === undefined) continue;

    // The queue's answer may still come: this record and every later one wait for the next flush.
    if (stillWaits(record, now)) {
      ring.sent = sequence;

      return details;
    }

    details.push({
      what: record.module ? SHADER_WHATS[1] : SHADER_WHATS[0],
      label: record.label,
      ms: roundTo(record.ms, 2),
      frame: record.frame,
      boot: Number.isNaN(boot) || record.frame <= boot,
      during: {
        pass: record.pass < 0 ? null : record.pass,
        filter: record.kind === 0 ? null : (kindNames[record.kind - 1] ?? "other"),
        owner: record.owner === 0 ? null : record.owner,
        view: record.owner === 0 ? null : viewOf(record.owner)
      }
    });
  }

  ring.sent = ring.written;

  return details;
}

/**
 * Gives the records of one frame that wait for the GPU queue their time: the answer's page clock minus each one's
 * start, or the call's time when there is no answer. A record of another frame, or one overwritten since, is left.
 *
 * @param ring - The compile ring.
 * @param frame - The frame.
 * @param answer - The page clock when the queue answered; NaN for no answer.
 */
function settleWaits(ring: CompileRing, frame: number, answer: number): void {
  for (let index = 0; index < ring.records.length; index += 1) {
    const record = ring.records[index];

    if (record === undefined || !record.pending || record.frame !== frame) continue;

    record.pending = false;
    record.ms = Number.isNaN(answer) ? record.callMs : answer - record.started;
  }
}

/**
 * Asks the GPU queue, once, when the work of a frame that made pipelines is done (F258), at the end of that frame:
 * after Pixi submitted it. A frame that was not drawn, a device that went, a call that throws or an answer that is a
 * rejection give the frame's records the call's time. One promise per frame that made a pipeline; nothing otherwise.
 *
 * @param pc - The perf context.
 * @param drawn - True when the render phase drew the frame.
 */
export function askQueueWait(pc: PerfCtx, drawn: boolean): void {
  const ring = pc.sinks.compiles;

  if (!ring.waiting) return;

  ring.waiting = false;

  const frame = pc.perf.frame;
  const device = ring.device;

  if (!drawn || device === undefined) {
    settleWaits(ring, frame, Number.NaN);

    return;
  }

  try {
    device.queue.onSubmittedWorkDone().then(
      () => settleWaits(ring, frame, pageNow()),
      () => settleWaits(ring, frame, Number.NaN)
    );
  } catch {
    settleWaits(ring, frame, Number.NaN);
  }
}

/**
 * Marks the newest record as waiting for the GPU queue: a pipeline made inside a frame on a device whose queue can tell
 * when the frame's work is done. Its frame's end asks the queue.
 *
 * @param ring - The compile ring.
 * @param started - The page clock at the call.
 */
function holdForQueue(ring: CompileRing, started: number): void {
  const record = ring.records[(ring.next - 1 + ring.records.length) % ring.records.length];

  if (record === undefined) return;

  record.started = started;
  record.pending = true;
  ring.waiting = true;
}

/**
 * Tells whether the modules of a pipeline are in the file the Worker of the runner compiled (F258, R8): its vertex and
 * fragment module codes are among the file's. A module the engine's device made before the count was attached is not
 * known: not recorded.
 *
 * @param sinks - The sinks.
 * @param descriptor - The pipeline descriptor.
 * @returns True or false with a loaded file; `null` without one.
 */
function recordedOf(sinks: MonitorSinks, descriptor: GPURenderPipelineDescriptor): boolean | null {
  const codes = sinks.pipelines?.codes;

  if (codes === undefined) return null;

  const known = (module: GPUShaderModule): boolean => {
    const code = sinks.compiles.codes.get(module);

    return code !== undefined && codes.has(code);
  };

  return (
    known(descriptor.vertex.module) &&
    (descriptor.fragment === undefined || known(descriptor.fragment.module))
  );
}

/**
 * Warns `renderer:late-pipeline` for a pipeline made in a frame the warm-up drew nothing in, once the warm-up is over by
 * the rule `warming()` answers with (F258, R7: after the Worker compiled the file's prefix, only an open hand-over token
 * keeps it on): a pipeline it missed, compiled in play. Once per label and filter kind; never with `warm: 0` or on a
 * renderer that cannot warm. `recorded` tells whether the file of the Worker holds its modules.
 *
 * @param pc - The perf context.
 * @param label - The pipeline's label, or `null`.
 * @param descriptor - The pipeline descriptor.
 */
function noteLate(
  pc: PerfCtx,
  label: string | null,
  descriptor: GPURenderPipelineDescriptor
): void {
  const { sinks } = pc;
  const warm = sinks.warm;
  const run = sinks.pipelines;

  // Judge only a play frame of a renderer that warms, once its warm-up has finished and expects nothing more. A page
  // that records the programs compiles them on purpose: nothing is late there.
  const cannotJudge =
    !sinks.inFrame ||
    sinks.probed ||
    warm === undefined ||
    run === undefined ||
    run.state === "recording" ||
    sinks.canWarm?.() !== true;

  if (cannotJudge || warmUpRuns(warm, run)) return;

  const filter = sinks.filterDepth > 0 ? (sinks.kindNames[sinks.filterKind] ?? "other") : null;
  const key = `${String(label)}|${String(filter)}`;

  if (warm.late.has(key)) return;

  warm.late.add(key);
  pc.ctx.log.warn("renderer:late-pipeline", {
    label,
    filter,
    recorded: recordedOf(sinks, descriptor)
  });
}

/**
 * Counts the render pipelines and the shader modules the engine's own device creates. A pipeline made inside a frame
 * waits for the GPU queue when the device's queue can tell when a frame's work is done.
 *
 * @param pc - The perf context.
 * @param device - The engine's own device.
 * @returns The remover; it gives every record still waiting the call's time.
 */
function wrapDevice(pc: PerfCtx, device: GPUDevice): () => void {
  const { sinks } = pc;
  const ring = sinks.compiles;
  const createRenderPipeline = device.createRenderPipeline;
  const createShaderModule = device.createShaderModule;
  // F258: the recorder of the programs may have wrapped them first; the remover puts its wraps back.
  const ownPipeline = Reflect.getOwnPropertyDescriptor(device, "createRenderPipeline");
  const ownModule = Reflect.getOwnPropertyDescriptor(device, "createShaderModule");
  const queued =
    typeof (device.queue as Partial<GPUQueue> | undefined)?.onSubmittedWorkDone === "function";

  ring.device = queued ? device : undefined;

  Reflect.defineProperty(device, "createRenderPipeline", {
    configurable: true,
    writable: true,
    /**
     * Creates the pipeline and counts it, with the time the call took; inside a frame it waits for the GPU queue.
     *
     * @param descriptor - The pipeline descriptor.
     * @returns The pipeline.
     */
    value: function countedPipeline(
      this: GPUDevice,
      descriptor: GPURenderPipelineDescriptor
    ): GPURenderPipeline {
      const started = pageNow();
      const made = createRenderPipeline.call(this, descriptor);
      const label = descriptor.label ?? null;
      const written = ring.written;

      recordCompile(sinks, pc.perf.frame, label, pageNow() - started);

      if (ring.written !== written && sinks.inFrame && ring.device === device) {
        holdForQueue(ring, started);
      }

      noteLate(pc, label, descriptor);

      return made;
    }
  });
  Reflect.defineProperty(device, "createShaderModule", {
    configurable: true,
    writable: true,
    /**
     * Creates the shader module and keeps its record: counted for the header and sent as a `shader` event, not a
     * compile of the frame.
     *
     * @param descriptor - The module descriptor.
     * @returns The module.
     */
    value: function countedModule(
      this: GPUDevice,
      descriptor: GPUShaderModuleDescriptor
    ): GPUShaderModule {
      const started = pageNow();
      const made = createShaderModule.call(this, descriptor);

      // F258: `renderer:late-pipeline` tells whether a pipeline's modules were in the file of the Worker.
      ring.codes.set(made, descriptor.code);
      recordModule(sinks, pc.perf.frame, descriptor.label ?? null, pageNow() - started);

      return made;
    }
  });

  return (): void => {
    restoreOwn(device, "createRenderPipeline", ownPipeline);
    restoreOwn(device, "createShaderModule", ownModule);
    // A detach, a restore or a stop: the old queue's answer is not waited for.
    for (let index = 0; index < ring.records.length; index += 1) {
      const record = ring.records[index];

      if (record?.pending === true) {
        record.pending = false;
        record.ms = record.callMs;
      }
    }

    ring.device = undefined;
    ring.waiting = false;
  };
}

/**
 * Counts the programs this application's WebGL context links: one program, one compile.
 *
 * @param pc - The perf context.
 * @param gl - The application's context.
 * @returns The remover.
 */
function wrapGl(pc: PerfCtx, gl: WebGL2RenderingContext): () => void {
  const { sinks } = pc;
  const linkProgram = gl.linkProgram;

  Reflect.defineProperty(gl, "linkProgram", {
    configurable: true,
    writable: true,
    /**
     * Links the program and counts it, with the time the call took.
     *
     * @param program - The program.
     */
    value: function countedLink(this: WebGL2RenderingContext, program: WebGLProgram): void {
      const started = pageNow();

      linkProgram.call(this, program);
      // A WebGL program has no label: the log says null.
      recordCompile(sinks, pc.perf.frame, null, pageNow() - started);
    }
  });

  return (): void => {
    Reflect.deleteProperty(gl, "linkProgram");
  };
}

/**
 * Installs the compile counting on the GPU object of this application: the engine's own device on WebGPU, the
 * context on WebGL.
 *
 * @param pc - The perf context.
 * @param target - The device or the context.
 * @returns The remover, which deletes the own properties again.
 */
export function attachCompileCounting(
  pc: PerfCtx,
  target: GPUDevice | WebGL2RenderingContext
): () => void {
  return "createRenderPipeline" in target ? wrapDevice(pc, target) : wrapGl(pc, target);
}
