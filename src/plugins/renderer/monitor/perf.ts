/**
 * @file renderer/monitor — the performance monitor of an agent build: attaching to the application that draws (once:
 * the ring, the time listener, the long-frame observer, the host's resolution, loss and restore; then per
 * application: the passes, the compile counting and the GPU timer), the agent's spans, marks, the flow path, the pause
 * events, the thermal line, the overdraw switch's `debug` event, and the stop. Reached only from the agent branches
 * of `monitor/api.ts`: a production bundle carries none of it.
 */
import type { Json } from "../../model/types";
import type { ThermalReading } from "../../time/types";
import { noteBootPath } from "./boot";
import { pageNow } from "./clock";
import { commitFrame } from "./commit";
import { attachCompileCounting } from "./compiles";
import { clearCounts } from "./counts";
import { createGlTimer } from "./gl-timer";
import { createGpuTimer } from "./gpu-timer";
import { displayOf, longFrameLine, markLine, thermalLine } from "./log";
import type { MonitorSections, PerfChange } from "./log-types";
import { observeLongFrames } from "./long-frames";
import { attachGlPasses, createPassSink } from "./passes";
import { resetProblems } from "./problems";
import { CHANGED, createFrameRing, internPath } from "./ring";
import { bitsOf, listsOf, switched } from "./sections";
import { deliver, flushPerf, writeEvent } from "./stream";
import { resetTicks } from "./ticks";
import { MEASURE, type MonitorSinks, type PerfCtx, type PerfState } from "./types";

/**
 * Notes the flow path of the frames from now on, interned once, and for the boot marks whether the flow rests at a gate;
 * a rest on a path other than the last rest path writes an auto mark named by it.
 *
 * @param pc - The perf context.
 * @param path - The flow path.
 * @param rest - True when the flow came to rest there.
 */
export function notePath(pc: PerfCtx, path: string, rest: boolean): void {
  const { perf } = pc;

  perf.pathId = internPath(perf, path);
  noteBootPath(perf.boot, rest);

  if (!rest || path === perf.restPath) return;

  perf.restPath = path;
  writeMark(pc, path, true);
}

/**
 * Writes a mark into the log, so what follows has a name.
 *
 * @param pc - The perf context.
 * @param label - What follows.
 * @param auto - True for the mark of a new rest path.
 */
export function writeMark(pc: PerfCtx, label: string, auto: boolean): void {
  if (pc.perf.listeners.length > 0) deliver(pc, markLine(label, auto));
}

/**
 * Writes the thermal line of a reading of the native shell.
 *
 * @param pc - The perf context.
 * @param reading - The reading.
 */
export function writeThermal(pc: PerfCtx, reading: ThermalReading): void {
  if (pc.perf.listeners.length > 0) deliver(pc, thermalLine(reading));
}

/**
 * Writes the pause or resume event of a change of the pause stack; a pause also flushes the partial second, and a
 * resume starts the next second with its first frame.
 *
 * @param pc - The perf context.
 * @param reasons - The pause reasons now.
 * @param paused - True when the clock just paused.
 * @param resumed - True when it just resumed.
 */
export function notePauses(
  pc: PerfCtx,
  reasons: readonly string[],
  paused: boolean,
  resumed: boolean
): void {
  const detail: Record<string, Json> = { reasons: [...reasons] };

  if (paused) {
    writeEvent(pc, "pause", detail);
    pc.perf.staged[1] = pageNow();
    flushPerf(pc);
  } else if (resumed) {
    writeEvent(pc, "resume", detail);
    pc.perf.lastFlushAt = Number.NaN;
  }
}

/**
 * Notes a change of the frame running now.
 *
 * @param perf - The perf state.
 * @param change - What changed.
 */
export function noteChange(perf: PerfState, change: PerfChange): void {
  perf.flags |= CHANGED[change];
}

/**
 * Opens an agent span unless one is open: a nested begin is ignored.
 *
 * @param perf - The perf state.
 */
export function beginAgent(perf: PerfState): void {
  if (Number.isNaN(perf.agentStart)) perf.agentStart = pageNow();
}

/**
 * Closes the open agent span: its time goes into the agent phase of the frame interval it falls in, and to
 * `time.chargeAgent`, so the adaptive frame rate leaves it out too. An end without a begin is ignored.
 *
 * @param pc - The perf context.
 */
export function endAgent(pc: PerfCtx): void {
  const { perf } = pc;

  if (Number.isNaN(perf.agentStart)) return;

  const span = pageNow() - perf.agentStart;

  perf.agentStart = Number.NaN;
  perf.agentMs += span;
  pc.ctx.deps.time.chargeAgent(span);
}

/**
 * The first attach of a renderer state: the ring gets its capacity (the paths interned so far kept), the time
 * listener and the long-frame observer start, the host's resolution, loss, restore and pool trims and the end of a
 * warm-up run are heard, the flow
 * path and the display of the moment are noted. The time listener and the observer stay across restores.
 *
 * @param pc - The perf context.
 */
function attachFirst(pc: PerfCtx): void {
  const { perf, ctx, deps } = pc;
  const { host } = deps;

  perf.attached = true;

  if (perf.ring.capacity !== perf.frames) {
    const ring = createFrameRing(perf.frames, perf.events, pc.sinks.kindNames);

    ring.paths = perf.ring.paths;
    perf.ring = ring;
    perf.scratch = new Float32Array(perf.frames);
  }

  perf.frame = ctx.deps.time.snapshot().frame + 1;
  perf.lastFlushAt = Number.NaN;
  ctx.state.host.cleanups.push(ctx.deps.time.measure(measure => commitFrame(pc, measure)));
  observeLongFrames(perf.longFrames, pc.sinks, record => {
    if (perf.listeners.length > 0) deliver(pc, longFrameLine(pc, record));
  });
  host.onResolution((from, to, reason) => {
    perf.flags |= CHANGED.resolution;
    writeEvent(pc, "resolution", { from, to, reason });
  });
  host.onLoss(() => writeEvent(pc, "device-lost", { kind: host.kind() }));
  host.onRestore(() => {
    perf.flags |= CHANGED.restore;
    writeEvent(pc, "device-restored", { kind: host.kind() });
  });
  // The trim reaches the log through the host (O24): `host/pool.ts` never imports the monitor. A target made soon after
  // it is churn (U5).
  host.onTrim((reason, freedMb) => {
    perf.problems.trimAt = pageNow();
    writeEvent(pc, "pool-trim", { reason, freedMb });
  });
  // The end of a warm-up run reaches it through sync the same way: `sync/warm.ts` never imports the monitor.
  deps.sync.onWarm(draws => writeEvent(pc, "warm", { draws }));
  // The overdraw heat map marks the frames it draws (U6): they are no real cost.
  deps.sync.onOverdraw(on => writeEvent(pc, "debug", { overdraw: on }));
  notePath(pc, ctx.deps.flow.state().path, false);
  perf.display = displayOf(pc);
}

/**
 * Attaches to a WebGPU application: the pass sink in the counting encoder, with the application's canvas target kept
 * to tell the canvas pass, the GPU timer on the engine's own device with `"timestamp-query"`, the compile counting on
 * that device.
 *
 * @param pc - The perf context.
 * @param counted - The counting classes are installed.
 * @returns The `MEASURE` bits.
 */
function attachGpu(pc: PerfCtx, counted: boolean): number {
  const { perf, sinks } = pc;
  const device = pc.ctx.state.host.ownGpu?.device;
  let bits = 0;

  if (counted) {
    const timer = device?.features.has("timestamp-query") ? createGpuTimer(device, pc) : undefined;

    sinks.passes = createPassSink(pc, timer, pc.ctx.state.host.app?.renderer.view.renderTarget);
    bits |= MEASURE.passes | MEASURE.stencilPasses | MEASURE.draws;

    if (timer !== undefined) {
      perf.timer = timer;
      perf.detach.push(() => timer.stop());
      bits |= MEASURE.gpu;
    }
  }

  if (device !== undefined) {
    perf.detach.push(attachCompileCounting(pc, device));
    bits |= MEASURE.compiles;
  }

  return bits;
}

/**
 * Attaches to a WebGL application: the passes on Pixi's runners, the compile counting on the context, the timer
 * where the browser has timer queries.
 *
 * @param pc - The perf context.
 * @returns The `MEASURE` bits.
 */
function attachGl(pc: PerfCtx): number {
  const { perf } = pc;
  const app = pc.ctx.state.host.app;
  const gl = pc.deps.host.gl();

  if (app === undefined || gl === undefined) return 0;

  const timer = createGlTimer(gl, app.renderer, pc);

  perf.detach.push(attachGlPasses(app.renderer, pc), attachCompileCounting(pc, gl));

  if (timer === undefined) return MEASURE.passes | MEASURE.compiles;

  perf.timer = timer;
  perf.detach.push(() => timer.stop());

  return MEASURE.passes | MEASURE.compiles | MEASURE.gpu;
}

/**
 * Attaches the measurement to the application that draws now: at the first ready and after every restore. The
 * removers of the previous application run first.
 *
 * @param pc - The perf context.
 */
export function attachPerf(pc: PerfCtx): void {
  const { perf, sinks, ctx } = pc;

  if (!perf.attached) attachFirst(pc);

  for (const off of perf.detach) off();

  perf.detach.length = 0;
  perf.timer = undefined;
  sinks.passes = undefined;
  sinks.filterKinds = ctx.state.sync.filterKinds;
  sinks.filterOwners = ctx.state.sync.filterOwners;
  sinks.sourceKinds = ctx.state.host.marks;
  // F258: `renderer:late-pipeline` reads the warm-up's counts and whether the renderer can warm.
  sinks.warm = ctx.state.sync.warm;
  sinks.canWarm = pc.deps.sync.canWarm;
  sinks.pipelines = ctx.state.pipelines;

  const counted = ctx.state.host.uninstallCounting !== undefined;
  const kind = pc.deps.host.kind();
  let bits = counted ? MEASURE.counted : 0;

  // Render targets are counted on the WebGPU texture system of the counting classes.
  if (counted && kind === "webgpu") bits |= MEASURE.targets;
  if (kind === "webgpu") bits |= attachGpu(pc, counted);
  else if (kind === "webgl") bits |= attachGl(pc);

  perf.measuring = bits;
}

/**
 * Stops the monitor of an agent build: the per-application removers run, the timer stops, the observer disconnects,
 * the listeners, the pending spikes, the paths, the display's ticks, the registered counts and the problem
 * accumulators go. The ring keeps its arrays (a restart of the same app reuses them), empty.
 *
 * @param perf - The perf state.
 * @param sinks - The sinks.
 */
export function stopPerf(perf: PerfState, sinks: MonitorSinks): void {
  for (const off of perf.detach) off();

  perf.detach.length = 0;
  perf.timer = undefined;
  perf.longFrames.disconnect?.();
  perf.longFrames.disconnect = undefined;
  perf.longFrames.type = undefined;
  perf.listeners = [];
  perf.waiting = [];
  perf.pendingCount = 0;
  perf.pathIds.clear();
  perf.ring.paths.length = 1;
  perf.pathId = 0;
  perf.restPath = undefined;
  // The second's costliest edge names a path id the cleared table no longer holds.
  perf.edgeSec.fill(0);
  perf.ring.size = 0;
  perf.ring.newest = -1;
  perf.ring.passes.size = 0;
  perf.ring.passes.newest = -1;
  perf.attached = false;
  perf.lastFlushAt = Number.NaN;
  perf.agentStart = Number.NaN;
  perf.agentMs = 0;
  perf.flags = 0;
  perf.drawn = false;
  perf.rate = undefined;
  resetTicks(perf.ticks);
  sinks.passes = undefined;
  sinks.filterKinds = undefined;
  sinks.filterOwners = undefined;
  sinks.sourceKinds = undefined;
  sinks.warm = undefined;
  sinks.canWarm = undefined;
  sinks.pipelines = undefined;
  sinks.probed = false;
  sinks.filterOwner = 0;
  sinks.inFrame = false;
  clearCounts(perf.counts);
  resetProblems({ perf, sinks });
}

/**
 * Switches the sections of a page with control: the answer changes now, the bits at the start of the next frame, and a
 * `sections` event says which are on and off. A switch that changes nothing writes nothing.
 *
 * @param pc - The perf context.
 * @param next - The switches asked for.
 * @returns The sections from the next frame on.
 */
export function switchSections(
  pc: PerfCtx,
  next: Partial<MonitorSections>
): Readonly<MonitorSections> {
  const { perf, sinks } = pc;
  const sections = switched(perf.sections, next);

  if (sections === perf.sections) return sections;

  perf.sections = sections;
  sinks.sectionsNext = bitsOf(sections);
  writeEvent(pc, "sections", listsOf(sections));

  return sections;
}

/** The message of a switch a read-only page refuses. */
const READ_ONLY_SECTIONS =
  "[game] monitor.sections switches the sections only on a page with control: this debug build is read-only.\n" +
  "  Build with moku-game build --debug to switch them.";

/**
 * Refuses a switch on a read-only page: the sections stay, and a switch that would have changed them throws an error
 * carrying `reason: "read-only"`, the shape the editor maps to its `read_only` answer. A switch that changes nothing
 * answers the sections.
 *
 * @param pc - The perf context.
 * @param next - The switches asked for.
 * @returns The sections as they are.
 * @throws {Error} With `reason: "read-only"` when the switch would change a section.
 */
export function refuseSections(
  pc: PerfCtx,
  next: Partial<MonitorSections>
): Readonly<MonitorSections> {
  const { sections } = pc.perf;

  if (switched(sections, next) === sections) return sections;

  throw Object.assign(new Error(READ_ONLY_SECTIONS), { reason: "read-only" as const });
}
