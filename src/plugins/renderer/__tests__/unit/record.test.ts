/* eslint-disable unicorn/no-null -- the door answers JSON: a take without a file answers `null`. */
import * as pixi from "pixi.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LayerSpec } from "../../../world/types";
import { pipelinesTakeCommand } from "../../control";
import { attachCompileCounting } from "../../monitor/compiles";
import { parsePipelineFile, type RecordedPipeline } from "../../pipelines/format";
import { batchersFirst, createRecorder, recordedFile, wrapDevice } from "../../pipelines/record";
import { FIRST_WINDOW_FRAMES, START_CAP_MS, takePipelines } from "../../pipelines/recording";
import type { PipelinesTaken, Recorder } from "../../pipelines/types";
import type { Api } from "../../types";
import { startAgent } from "../perf-harness";
import { startWarmRun, type WarmRun } from "../warm-harness";

// ---------------------------------------------------------------------------
// Unit (F258, R12, R12a, R14): the recorder of the GPU programs. On the engine's own device it keeps every module, bind
// group layout, pipeline layout and pipeline as indexes, in call order, each once, with own-property wraps that a
// monitor wrap may cover in either order. A `?record-pipelines` page of an agent build holds its probes until the mark
// (600 drawn frames after the first scene build that ends after a `ready`, or the 120 s cap at a take), then lets the
// warm-up create the rest; the take answers the file once every probe was drawn, the batchers first.
// ---------------------------------------------------------------------------

/** The engine id the recording pages of these tests carry. */
const ENGINE = "0.15.231+9c41e0";

/** The owner of the scene builds of these tests. */
const OWNER = { kind: "plugin", name: "scenes" } as const;

/** The layers of the scene the tests build. */
const LAYERS: readonly LayerSpec[] = [{ name: "items", sort: "order" }];

const running: WarmRun[] = [];

afterEach(() => {
  for (const run of running.splice(0)) run.mock.stop();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** A GPU device whose methods live on its prototype, as a real one's do: an own property is a wrap. */
class FakeDevice {
  public readonly queue = {};
  public readonly features = new Set<string>();

  public createShaderModule(descriptor: GPUShaderModuleDescriptor): GPUShaderModule {
    return { label: descriptor.code } as unknown as GPUShaderModule;
  }

  public createBindGroupLayout(): GPUBindGroupLayout {
    return {} as GPUBindGroupLayout;
  }

  public createPipelineLayout(): GPUPipelineLayout {
    return {} as GPUPipelineLayout;
  }

  public createRenderPipeline(): GPURenderPipeline {
    return {} as GPURenderPipeline;
  }

  public createRenderPipelineAsync(): Promise<GPURenderPipeline> {
    return Promise.resolve({} as GPURenderPipeline);
  }

  public createComputePipeline(): GPUComputePipeline {
    return {} as GPUComputePipeline;
  }

  public createComputePipelineAsync(): Promise<GPUComputePipeline> {
    return Promise.resolve({} as GPUComputePipeline);
  }

  public destroy(): void {
    // Nothing to free.
  }
}

/**
 * A fresh fake device.
 *
 * @returns The device.
 */
function fakeDevice(): GPUDevice {
  return new FakeDevice() as unknown as GPUDevice;
}

/**
 * Creates one textured render pipeline the way Pixi does: two modules, a group, a layout, then the pipeline.
 *
 * @param device - The device.
 * @param label - The pipeline's label.
 * @param codes - The vertex and fragment codes.
 */
function drawPipeline(
  device: GPUDevice,
  label: string,
  codes: readonly [string, string] = ["vs", "fs"]
): void {
  const vertex = device.createShaderModule({ code: codes[0] });
  const fragment = device.createShaderModule({ code: codes[1] });
  const group = device.createBindGroupLayout({
    entries: [{ binding: 0, visibility: 1, buffer: { type: "uniform" } }]
  });
  const layout = device.createPipelineLayout({ bindGroupLayouts: [group] });

  device.createRenderPipeline({
    label,
    layout,
    vertex: {
      module: vertex,
      entryPoint: "main",
      buffers: [
        { arrayStride: 8, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x2" }] }
      ]
    },
    fragment: { module: fragment, entryPoint: "main", targets: [{ format: "bgra8unorm" }] },
    primitive: { topology: "triangle-list" }
  });
}

/**
 * A recorder on a fresh device.
 *
 * @returns The recorder, the device and the remover.
 */
function recorded(): { recorder: Recorder; device: GPUDevice; remove: () => void } {
  const recorder = createRecorder(0);
  const device = fakeDevice();

  return { recorder, device, remove: wrapDevice(recorder, device) };
}

describe("the recorder on the engine's device (R12)", () => {
  // Bug: an object reference or a label-free copy reaches the file, or the order of the calls is lost.
  it("keeps modules, group layouts, pipeline layouts and pipelines as indexes, in call order", async () => {
    const { recorder, device } = recorded();

    drawPipeline(device, "PIXI Pipeline (batch)");

    const shader = device.createShaderModule({ code: "cs" });

    await device.createComputePipelineAsync({ layout: "auto", compute: { module: shader } });

    expect(recorder.modules).toEqual([{ code: "vs" }, { code: "fs" }, { code: "cs" }]);
    expect(recorder.groups).toEqual([
      { entries: [{ binding: 0, visibility: 1, buffer: { type: "uniform" } }] }
    ]);
    expect(recorder.layouts).toEqual([{ bindGroupLayouts: [0] }]);
    expect(recorder.pipelines).toEqual([
      {
        kind: "render",
        label: "PIXI Pipeline (batch)",
        layout: 0,
        vertex: {
          module: 0,
          entryPoint: "main",
          buffers: [
            { arrayStride: 8, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x2" }] }
          ]
        },
        fragment: { module: 1, entryPoint: "main", targets: [{ format: "bgra8unorm" }] },
        primitive: { topology: "triangle-list" }
      },
      { kind: "compute", layout: "auto", compute: { module: 2 } }
    ]);
  });

  // Bug: a restore, or Pixi asking twice, doubles the Worker's work: every module and pipeline is compiled again.
  it("keeps each code, entry list, layout and pipeline once", () => {
    const { recorder, device } = recorded();

    drawPipeline(device, "PIXI Pipeline (batch)");
    drawPipeline(device, "PIXI Pipeline (batch)");
    drawPipeline(device, "PIXI Pipeline (graphics)", ["vs", "gs"]);

    expect(recorder.modules).toEqual([{ code: "vs" }, { code: "fs" }, { code: "gs" }]);
    expect(recorder.groups).toHaveLength(1);
    expect(recorder.layouts).toHaveLength(1);
    expect(recorder.pipelines.map(pipeline => pipeline.label)).toEqual([
      "PIXI Pipeline (batch)",
      "PIXI Pipeline (graphics)"
    ]);
    expect(recorder.pipelines[1]?.vertex?.module).toBe(0);
    expect(recorder.pipelines[1]?.fragment?.module).toBe(2);
  });

  // Bug: a pipeline on a module made before the wraps (or a hole in a list) throws into Pixi, or reaches the file with
  // an index that points nowhere.
  it("leaves out what it cannot hold, and the page gets its pipeline all the same", () => {
    const device = fakeDevice();
    const early = device.createShaderModule({ code: "early" });
    const recorder = createRecorder(0);

    wrapDevice(recorder, device);

    const made = device.createRenderPipeline({ layout: "auto", vertex: { module: early } });
    const vertex = device.createShaderModule({ code: "vs" });

    device.createRenderPipeline({
      layout: "auto",
      vertex: { module: vertex },
      fragment: { module: vertex, targets: [null] }
    });

    expect(made).toEqual({});
    expect(recorder.pipelines).toEqual([]);
  });

  // Bug: the recorder wraps the prototype (every device of the page) or leaves its wraps on after the stop.
  it("wraps with own properties only, and its remover takes them off", () => {
    const { recorder, device, remove } = recorded();

    expect(Object.hasOwn(device, "createRenderPipelineAsync")).toBe(true);
    expect(Object.hasOwn(FakeDevice.prototype, "createRenderPipeline")).toBe(true);

    remove();
    drawPipeline(device, "PIXI Pipeline (batch)");

    expect(Object.getOwnPropertyNames(device)).toEqual(["queue", "features"]);
    expect(recorder.pipelines).toEqual([]);
  });
});

describe("the recorder and the monitor's compile count on one device (R12)", () => {
  // Bug: the monitor's remover deletes the own property it found, and the recording stops at the monitor's detach.
  it("recorder first: the monitor's remover puts the recorder's wraps back", async () => {
    const agent = await startAgent();
    const { recorder, device, remove } = recorded();
    const detach = attachCompileCounting(agent.pc, device);
    const counted = device.createShaderModule({ code: "a" });

    expect(agent.pc.sinks.compiles.codes.get(counted)).toBe("a");

    detach();
    device.createShaderModule({ code: "b" });

    expect(recorder.modules).toEqual([{ code: "a" }, { code: "b" }]);
    drawPipeline(device, "PIXI Pipeline (after)");
    expect(recorder.pipelines.at(-1)?.label).toBe("PIXI Pipeline (after)");

    remove();

    expect(Object.hasOwn(device, "createShaderModule")).toBe(false);
  });

  // Bug: the recorder's remover deletes the monitor's wrap that stood under it, and the compile count goes blind.
  it("monitor first: the recorder's remover puts the monitor's wraps back", async () => {
    const agent = await startAgent();
    const device = fakeDevice();
    const detach = attachCompileCounting(agent.pc, device);
    const recorder = createRecorder(0);
    const remove = wrapDevice(recorder, device);

    device.createShaderModule({ code: "a" });
    remove();

    const counted = device.createShaderModule({ code: "b" });

    expect(recorder.modules).toEqual([{ code: "a" }]);
    expect(agent.pc.sinks.compiles.codes.get(counted)).toBe("b");

    detach();

    expect(Object.hasOwn(device, "createShaderModule")).toBe(false);
  });

  // Bug: a recorder taken off under a monitor wrap keeps recording through it.
  it("a recorder covered by the monitor's wrap stops recording at its remover", async () => {
    const agent = await startAgent();
    const { recorder, device, remove } = recorded();

    attachCompileCounting(agent.pc, device);
    remove();

    const counted = device.createShaderModule({ code: "late" });

    expect(recorder.modules).toEqual([]);
    // The monitor's wrap above it stays: the count goes on.
    expect(agent.pc.sinks.compiles.codes.get(counted)).toBe("late");
  });
});

/**
 * Ten recorded pipelines, Pixi's batch 5th and the SDF text batch 9th.
 *
 * @returns The recorder, its mark at 9.
 */
function tenPipelines(): Recorder {
  const { recorder, device } = recorded();
  const labels = Array.from({ length: 10 }, (_, index) => `PIXI Pipeline (p${index})`);

  labels[4] = "PIXI Pipeline (batch)";
  labels[8] = "PIXI Pipeline (moku-sdf-batch)";
  for (const label of labels) drawPipeline(device, label);
  recorder.mark = 9;

  return recorder;
}

describe("batchers first (R12a)", () => {
  // Bug (iPhone, PR 1a): the page compiles batch (1237 ms) and moku-sdf-batch (576 ms) itself on the splash, before
  // the Worker reached them.
  it("writes batch and moku-sdf-batch recorded 5th and 9th as 1st and 2nd, the rest in order, the prefix equal", () => {
    const file = recordedFile(tenPipelines(), {
      engine: ENGINE,
      pixi: "8.22.0",
      samplers: 22,
      canvas: "bgra8unorm"
    });

    expect(file.pipelines.map(pipeline => pipeline.label)).toEqual([
      "PIXI Pipeline (batch)",
      "PIXI Pipeline (moku-sdf-batch)",
      "PIXI Pipeline (p0)",
      "PIXI Pipeline (p1)",
      "PIXI Pipeline (p2)",
      "PIXI Pipeline (p3)",
      "PIXI Pipeline (p5)",
      "PIXI Pipeline (p6)",
      "PIXI Pipeline (p7)",
      "PIXI Pipeline (p9)"
    ]);
    expect(file.prefix).toBe(9);
    expect(parsePipelineFile(structuredClone(file))).not.toBeNull();
  });

  // Bug: a batcher variant first made after the mark pushes the last pipeline of the first screen out of the prefix.
  it("lets a batcher recorded after the mark join the prefix, which keeps every pipeline it had", () => {
    const pipelines: RecordedPipeline[] = ["a", "b", "c", "batch"].map(name => ({
      kind: "render",
      label: `PIXI Pipeline (${name})`,
      layout: "auto",
      vertex: { module: 0 }
    }));

    const ordered = batchersFirst(pipelines, 2);

    expect(ordered.pipelines.map(pipeline => pipeline.label)).toEqual([
      "PIXI Pipeline (batch)",
      "PIXI Pipeline (a)",
      "PIXI Pipeline (b)",
      "PIXI Pipeline (c)"
    ]);
    expect(ordered.prefix).toBe(3);
  });
});

/** A recording page: its warm run, its device and what the take answers. */
type RecordingPage = {
  run: WarmRun;
  /** The engine's own device of the page, once the renderer started. */
  device(): GPUDevice;
  /** What `game.pipelinesTake` answers now. */
  take(): PipelinesTaken;
  /** The recorder of the page. */
  recorder(): Recorder;
};

/**
 * Starts a renderer on a page of an agent build: `?record-pipelines`, an engine id, WebGPU with an adapter whose sampler
 * limit is 22, the first screen not yet stood.
 *
 * @param options - What the page has.
 * @param options.search - The page's `location.search`.
 * @param options.agent - The agent flag of the build.
 * @param options.adapter - False for a WebGPU without an adapter.
 * @returns The page.
 */
async function recordingPage(
  options: { search?: string; agent?: boolean; adapter?: boolean } = {}
): Promise<RecordingPage> {
  const devices: GPUDevice[] = [];
  const adapter = {
    features: new Set<string>(),
    limits: { maxSampledTexturesPerShaderStage: 44, maxSamplersPerShaderStage: 22 },
    requestDevice: () => {
      const device = fakeDevice();

      devices.push(device);

      return Promise.resolve(device);
    }
  };

  if (options.agent !== false) vi.stubGlobal("__MOKU_GAME_AGENT__", true);
  vi.stubGlobal("__MOKU_GAME_ENGINE__", ENGINE);
  vi.stubGlobal("location", { search: options.search ?? "?record-pipelines" });
  vi.stubGlobal("navigator", {
    userAgent: "",
    gpu: {
      requestAdapter: () => Promise.resolve(options.adapter === false ? null : adapter),
      getPreferredCanvasFormat: () => "bgra8unorm"
    }
  });

  const run = await startWarmRun({ warm: 1 }, undefined, false);

  running.push(run);

  return {
    run,
    device: () => {
      const device = devices.at(-1);

      if (device === undefined) throw new Error("no device was made");

      return device;
    },
    take: () => takePipelines(run.mock.api),
    recorder: () => {
      const recorder = run.mock.ctx.state.pipelines.recorder;

      if (recorder === undefined) throw new Error("no recorder");

      return recorder;
    }
  };
}

/**
 * A scene build that ends in the next frame, as `scenes` makes one.
 *
 * @param run - The running renderer.
 */
function buildScene(run: WarmRun): void {
  expect(run.mock.world.projection.build([], OWNER, LAYERS, 4)).toBe(true);
  run.frame();
  run.frame(() => {
    run.mock.world.projection.setLayers(LAYERS);
    run.mock.world.projection.commit();
  });
}

describe("a recording page (R12)", () => {
  // Bug: a normal agent page, or a release page with the parameter, wraps its device and holds its probes.
  it.each<[string, { search?: string; agent?: boolean }]>([
    ["an agent page without the parameter", { search: "" }],
    ["a release page with the parameter", { agent: false }]
  ])("records nothing and holds nothing on %s", async (_name, options) => {
    const page = await recordingPage(options);

    expect(page.run.mock.ctx.state.pipelines.recorder).toBeUndefined();
    expect(page.run.mock.ctx.state.pipelines.state).toBe("none");
    expect(page.take()).toEqual({ state: "ready", file: null, tap: false });
    expect(page.run.frame().probes).toEqual(["sprite"]);
  });

  // Bug: the probes overtake the first screen and the prefix holds programs it does not need; or the count starts at a
  // scene build before any `ready`, and the prefix ends before the first screen drew.
  it("holds every probe until 600 drawn frames after the first scene build that ends after a ready", async () => {
    const page = await recordingPage();
    const { run } = page;

    expect(Object.hasOwn(page.device(), "createRenderPipeline")).toBe(true);
    drawPipeline(page.device(), "PIXI Pipeline (batch)");
    buildScene(run);
    run.frames(10);

    expect(page.recorder().counting).toBe(false);

    // The splash's `ready` goes through: no hand-over token is open.
    expect(run.mock.api.sync.warming()).toBe(false);
    buildScene(run);
    drawPipeline(page.device(), "PIXI Pipeline (promo)", ["vs", "promo"]);
    run.frames(FIRST_WINDOW_FRAMES - 2);

    // A still screen gets its frames too: every counted frame asks for the next.
    expect(run.mock.ctx.state.demand.requests).toBe(1);
    expect(page.recorder().mark).toBeUndefined();
    expect(run.probes).toEqual([]);

    run.frame();

    expect(page.recorder().mark).toBe(2);
    expect(run.mock.ctx.state.pipelines.holding).toBe(false);
    expect(run.frame().probes).toEqual(["sprite"]);
  });

  // Bug: the command takes the file before the warm-up created the rest, or never; the stamp does not fit the build.
  it("answers recording until every probe was drawn and no token is open, then the file, stamped", async () => {
    const page = await recordingPage();
    const { run } = page;

    drawPipeline(page.device(), "PIXI Pipeline (p0)");
    drawPipeline(page.device(), "PIXI Pipeline (batch)", ["vs", "batch"]);
    run.mock.api.sync.warming();
    buildScene(run);
    run.frames(FIRST_WINDOW_FRAMES);

    const token = run.mock.api.sync.filters.expect();

    for (let frame = 0; frame < 40; frame += 1) run.frame();
    drawPipeline(page.device(), "PIXI Pipeline (graphics)", ["vs", "gs"]);

    expect(run.mock.ctx.state.sync.warm.done).toBe(run.mock.ctx.state.sync.warm.total);
    expect(page.take()).toEqual({ state: "recording", file: null, tap: false });

    token();

    const taken = page.take();

    expect(taken.state).toBe("ready");
    expect(taken.tap).toBe(false);
    expect(taken.file?.stamp).toMatchObject({
      engine: ENGINE,
      pixi: pixi.VERSION,
      samplers: 22,
      canvas: "bgra8unorm"
    });
    expect(taken.file?.prefix).toBe(2);
    expect(taken.file?.pipelines.map(pipeline => pipeline.label)).toEqual([
      "PIXI Pipeline (batch)",
      "PIXI Pipeline (p0)",
      "PIXI Pipeline (graphics)"
    ]);
    expect(parsePipelineFile(structuredClone(taken.file))).toEqual(taken.file);
  });

  // Bug: a game that rests on a tap at its start never reaches a mark, and the command waits for good.
  it("marks at the first take after 120 s without a scene build after a ready, with tap, and wakes the probes", async () => {
    const page = await recordingPage();
    const { run } = page;
    const demand = run.mock.ctx.state.demand;

    drawPipeline(page.device(), "PIXI Pipeline (batch)");
    run.mock.setNow(START_CAP_MS - 1);

    expect(page.take()).toEqual({ state: "recording", file: null, tap: false });

    run.mock.setNow(START_CAP_MS);
    demand.requests = 0;

    expect(page.take()).toEqual({ state: "recording", file: null, tap: true });
    expect(page.recorder().mark).toBe(1);
    expect(demand.requests).toBe(1);
    expect(run.frame().probes).toEqual(["sprite"]);
  });

  // Bug: a page that got no WebGPU device holds its probes for good and the command waits until its timeout.
  it("answers ready with no file and holds nothing without a WebGPU device", async () => {
    const page = await recordingPage({ adapter: false });

    expect(page.take()).toEqual({ state: "ready", file: null, tap: false });
    expect(page.run.frame().probes).toEqual(["sprite"]);
  });

  // Bug: the door command reads another app's renderer, or answers nothing on a recording page.
  it("is what the door command game.pipelinesTake answers", async () => {
    const page = await recordingPage();
    const app = { renderer: page.run.mock.api, log: page.run.mock.log } as unknown as Parameters<
      typeof pipelinesTakeCommand.run
    >[0];

    expect(await pipelinesTakeCommand.run(app, {})).toEqual({
      state: "recording",
      file: null,
      tap: false
    });
    expect(takePipelines({} as Api)).toEqual({ state: "ready", file: null, tap: false });
  });
});
