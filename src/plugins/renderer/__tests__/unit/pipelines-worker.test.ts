/* eslint-disable unicorn/no-null -- `requestAdapter` answers null with no adapter, as the browser does. */
import { describe, expect, it } from "vitest";
import { PIXI_GPU_FEATURES } from "../../pipelines/device";
import { type PipelineFile, parsePipelineFile } from "../../pipelines/format";
import type { PipelineScope, StartMessage, WorkerMessage } from "../../pipelines/types";
import { runPipelines } from "../../pipelines/worker";
import s1 from "../fixtures/pipelines-s1.json";

// ---------------------------------------------------------------------------
// Unit (F258, R4): the Worker entry, run on a stand-in scope over a fake GPU (the `shots-gpu.ts` pattern: every compile
// is recorded and waits for a gate the test holds). It compiles the file in order, one at a time, posts the prefix
// once its pipelines settled, counts a failed compile and goes on, skips an adapter with another sampler limit, stops
// at a lost device and asks for Pixi's features the adapter has.
// ---------------------------------------------------------------------------

/** What one compile was asked for, and its gate. */
type Compile = { label: string; kind: "render" | "compute"; settle(failure?: Error): void };

/** The fake GPU and what it recorded. */
type FakeGpu = {
  gpu: GPU;
  compiles: Compile[];
  /** Compiles asked for and not settled yet. */
  pending(): number;
  /** The device request, once made. */
  request: GPUDeviceDescriptor | undefined;
  destroyed: boolean;
  /** Loses the device. */
  lose(): void;
  /** Settles every compile at once from now on. */
  autoSettle: boolean;
};

/**
 * A fake GPU: one adapter with the given sampler limits and features, one device whose async compiles wait for the
 * test, or settle at once with `autoSettle`.
 *
 * @param options - The adapter's limits and features.
 * @param options.sampled - Its sampled textures a stage.
 * @param options.samplers - Its samplers a stage.
 * @param options.features - Its features.
 * @param options.adapter - False: no adapter answers.
 * @param options.device - False: the device request rejects.
 * @returns The fake.
 */
function fakeGpu(
  options: {
    sampled?: number;
    samplers?: number;
    features?: string[];
    adapter?: boolean;
    device?: boolean;
  } = {}
): FakeGpu {
  const lost = Promise.withResolvers<GPUDeviceLostInfo>();
  const fake: FakeGpu = {
    gpu: undefined as unknown as GPU,
    compiles: [],
    pending: () => fake.compiles.filter(compile => !settled.has(compile)).length,
    request: undefined,
    destroyed: false,
    lose: () => lost.resolve({ reason: "unknown", message: "lost" } as GPUDeviceLostInfo),
    autoSettle: false
  };
  const settled = new Set<Compile>();
  const compileOf = (kind: Compile["kind"]) => (descriptor: { label?: string }) => {
    const gate = Promise.withResolvers<object>();
    const compile: Compile = {
      label: descriptor.label ?? kind,
      kind,
      settle: failure => {
        settled.add(compile);
        if (failure === undefined) gate.resolve({});
        else gate.reject(failure);
      }
    };

    fake.compiles.push(compile);
    if (fake.autoSettle) compile.settle();

    return gate.promise;
  };
  const device = {
    lost: lost.promise,
    createShaderModule: (descriptor: { code: string }) => ({ code: descriptor.code }),
    createBindGroupLayout: (descriptor: object) => descriptor,
    createPipelineLayout: (descriptor: object) => descriptor,
    createRenderPipelineAsync: compileOf("render"),
    createComputePipelineAsync: compileOf("compute"),
    destroy: () => {
      fake.destroyed = true;
    }
  };
  const adapter = {
    features: new Set(options.features ?? ["texture-compression-astc", "timestamp-query"]),
    limits: {
      maxSampledTexturesPerShaderStage: options.sampled ?? 44,
      maxSamplersPerShaderStage: options.samplers ?? 22
    },
    requestDevice: (descriptor: GPUDeviceDescriptor) => {
      fake.request = descriptor;

      return options.device === false
        ? Promise.reject(new Error("OperationError"))
        : Promise.resolve(device);
    }
  };

  fake.gpu = {
    requestAdapter: () => Promise.resolve(options.adapter === false ? null : adapter)
  } as unknown as GPU;

  return fake;
}

/** A started Worker on a stand-in scope. */
type Started = { posted: WorkerMessage[]; ended: Promise<void> };

/**
 * Installs the Worker on a stand-in scope and sends it the file.
 *
 * @param gpu - The fake GPU.
 * @param file - The file; the fixture when left out.
 * @param canvas - The page's canvas format.
 * @returns What it posted, and a promise of its end.
 */
function start(gpu: FakeGpu, file = fixture(), canvas: GPUTextureFormat = "bgra8unorm"): Started {
  const posted: WorkerMessage[] = [];
  const end = Promise.withResolvers<void>();
  const listeners: Array<(event: MessageEvent<StartMessage>) => void> = [];
  const scope: PipelineScope = {
    addEventListener: (_type, listener) => listeners.push(listener),
    postMessage: message => {
      posted.push(message);
      if ("end" in message) end.resolve();
    }
  };

  runPipelines(scope, gpu.gpu);

  for (const listener of listeners) {
    listener(new MessageEvent<StartMessage>("message", { data: { file, canvas } }));
  }

  return { posted, ended: end.promise };
}

/**
 * The fixture, parsed.
 *
 * @param prefix - Another prefix.
 * @returns The file.
 */
function fixture(prefix?: number): PipelineFile {
  const file = parsePipelineFile(structuredClone(s1));

  if (file === null) throw new Error("the fixture does not parse");
  if (prefix !== undefined) file.prefix = prefix;

  return file;
}

/** Lets the Worker's promises run. */
async function settle(): Promise<void> {
  for (let index = 0; index < 20; index += 1) await Promise.resolve();
}

/**
 * Settles the next compile and lets the Worker go on to the one after.
 *
 * @param gpu - The fake GPU.
 * @param failure - The compile's failure, if it fails.
 */
async function next(gpu: FakeGpu, failure?: Error): Promise<void> {
  const compile = gpu.compiles.at(-1);

  if (compile === undefined) throw new Error("no compile waits");

  compile.settle(failure);
  await settle();
}

describe("the Worker entry (runPipelines)", () => {
  // Bug: the Worker compiles all at once or out of order: the prefix's programs are not the first in WebKit's cache,
  // or the Worker's own device stalls like the page's did.
  it("compiles in file order, one at a time, the next after the one before settled", async () => {
    const gpu = fakeGpu();
    const run = start(gpu);

    await settle();

    for (let index = 0; index < 6; index += 1) {
      expect(gpu.pending()).toBe(1);
      await next(gpu);
    }

    await run.ended;

    expect(gpu.compiles.map(compile => compile.kind)).toEqual([
      "compute",
      "render",
      "render",
      "render",
      "render",
      "render"
    ]);
    expect(gpu.compiles[3]?.label).toBe("PIXI Pipeline (batch)");
    expect(run.posted.at(-1)).toEqual({ end: "done", failed: 0 });
    expect(gpu.destroyed).toBe(true);
  });

  // Bug: `ready` posts before the first screen's programs are cached, or waits for the whole file.
  it("posts the prefix once, right after exactly `prefix` compiles settled", async () => {
    const gpu = fakeGpu();
    const run = start(gpu);

    await settle();
    await next(gpu);
    await next(gpu);

    expect(run.posted).toEqual([]);

    await next(gpu);

    expect(run.posted).toEqual([{ prefix: true }]);

    gpu.autoSettle = true;
    await next(gpu);
    await run.ended;

    expect(run.posted.filter(message => "prefix" in message)).toHaveLength(1);
  });

  // Bug: a file whose first screen needs no program holds `ready` until the Worker's end.
  it("posts the prefix at once for a prefix of 0", async () => {
    const gpu = fakeGpu();
    const run = start(gpu, fixture(0));

    await settle();

    expect(run.posted).toEqual([{ prefix: true }]);
    expect(gpu.compiles).toHaveLength(1);
  });

  // Bug: one program WebKit refuses stops the run: the rest is compiled cold on the page.
  it("counts a failed compile and goes on", async () => {
    const gpu = fakeGpu();
    const run = start(gpu);

    await settle();
    await next(gpu, new Error("GPUPipelineError"));
    gpu.autoSettle = true;
    await next(gpu);
    await run.ended;

    expect(gpu.compiles).toHaveLength(6);
    expect(run.posted.at(-1)).toEqual({ end: "done", failed: 1 });
  });

  // Bug: an A26 (16 samplers) compiles a Mac file (22): programs the page never asks for, 9 of them invalid.
  it("skips an adapter whose sampler limit is not the file's, and makes no device", async () => {
    const gpu = fakeGpu({ sampled: 16, samplers: 16 });
    const run = start(gpu);

    await run.ended;

    expect(run.posted).toEqual([{ end: "skipped", reason: "samplers" }]);
    expect(gpu.request).toBeUndefined();
  });

  // Bug: a file of another canvas format is compiled: every canvas program misses the page's cache.
  it("skips a canvas format that is not the file's", async () => {
    const gpu = fakeGpu();
    const run = start(gpu, fixture(), "rgba8unorm");

    await run.ended;

    expect(run.posted).toEqual([{ end: "skipped", reason: "canvas" }]);
  });

  // Bug: a page without an adapter in its Worker waits on a run that never ends.
  it("skips when no adapter answers", async () => {
    const run = start(fakeGpu({ adapter: false }));

    await run.ended;

    expect(run.posted).toEqual([{ end: "skipped", reason: "adapter" }]);
  });

  // Bug: a device request WebKit refuses leaves the run without an end, and `ready` waits for the prefix cap.
  it("skips when the device request rejects", async () => {
    const run = start(fakeGpu({ device: false }));

    await run.ended;

    expect(run.posted).toEqual([{ end: "skipped", reason: "device" }]);
  });

  // Bug: a throw inside the run (here a device with no `lost`, as a partial implementation has) kills the Worker
  // silently: no end, and `ready` waits for the prefix cap.
  it("skips with error when the run throws, and destroys its device", async () => {
    const gpu = fakeGpu();
    const adapter = await gpu.gpu.requestAdapter();
    const device = (await adapter?.requestDevice()) as unknown as { lost: unknown };

    device.lost = undefined;

    const run = start(gpu);

    await run.ended;

    expect(run.posted).toEqual([{ end: "skipped", reason: "error" }]);
    expect(gpu.destroyed).toBe(true);
  });

  // Bug: a lost device hangs on a compile that never settles, and `ready` waits for a dead Worker.
  it("posts lost and compiles nothing more when its device is lost", async () => {
    const gpu = fakeGpu();
    const run = start(gpu);

    await settle();
    await next(gpu);
    gpu.lose();
    await run.ended;

    expect(run.posted).toEqual([{ end: "lost" }]);
    expect(gpu.compiles).toHaveLength(2);
  });

  // Bug: the Worker asks for a feature the adapter lacks (the device request fails) or drops one Pixi asks for (another
  // program than the page's release device makes).
  it("asks for Pixi's features the adapter has and the two limits at the adapter's values", async () => {
    const gpu = fakeGpu({
      features: ["texture-compression-astc", "timestamp-query", "bgra8unorm-storage"]
    });

    gpu.autoSettle = true;
    await start(gpu).ended;

    expect(gpu.request).toEqual({
      requiredFeatures: PIXI_GPU_FEATURES.filter(
        feature => feature === "texture-compression-astc" || feature === "bgra8unorm-storage"
      ),
      requiredLimits: { maxSampledTexturesPerShaderStage: 44, maxSamplersPerShaderStage: 22 }
    });
  });
});
