/* eslint-disable unicorn/no-null -- a compile without a filter is named `null` in the log. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Layer } from "../../../world/ecs/define";
import type { Entity } from "../../../world/types";
import { Sprite, Transform } from "../../components";
import type { PerfEventLine, PerfLogLine } from "../../monitor/log-types";
import type { WarmObjects } from "../../sync/types";
import type { FilterSlot, PixiFilter } from "../../types";
import {
  FakeContainer,
  FakeFilter,
  FakeFilterSystem,
  FakeGraphics,
  FakeSprite,
  FakeTexture,
  fakeExtensions,
  WEBGPU_SYSTEM
} from "../fake-pixi";
import { type AgentRenderer, linesOf, startAgent } from "../perf-harness";

// ---------------------------------------------------------------------------
// Unit: the WebGPU `shader` events of an agent build carry the GPU-queue wait
// of a pipeline made in a drawn frame (F258): a cold pipeline costs its frame
// ~370 ms on the GPU queue while its JS call takes 0–1 ms. And the warning
// `renderer:late-pipeline`, once per label and filter, for a pipeline made in
// a frame the warm-up drew nothing in, once the warm-up is over.
// ---------------------------------------------------------------------------

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  FakeFilterSystem.onApply = undefined;
});

/** The owner of the entities these tests spawn. */
const OWNER = { kind: "plugin", name: "test" } as const;

/** The engine's own device, faked: each pipeline call takes 1 ms of the page clock. */
type FakeDevice = {
  device: GPUDevice;
  /** Every `onSubmittedWorkDone` asked, in order. */
  waits: Array<{ answer(): void; fail(): void }>;
};

/**
 * Hands the monitor a WebGPU device of its own and attaches to it.
 *
 * @param agent - The started agent build.
 * @param queued - False for a device whose queue has no `onSubmittedWorkDone`.
 * @returns The device and the waits it was asked for.
 */
function ownDevice(agent: AgentRenderer, queued = true): FakeDevice {
  const waits: FakeDevice["waits"] = [];
  const onSubmittedWorkDone = vi.fn(
    () =>
      new Promise<undefined>((resolve, reject) => {
        waits.push({ answer: () => resolve(undefined), fail: () => reject(new Error("lost")) });
      })
  );
  const device = {
    features: new Set<string>(),
    createRenderPipeline: vi.fn(() => {
      agent.clock.now += 1;

      return {};
    }),
    createShaderModule: vi.fn(() => ({})),
    destroy: vi.fn(),
    queue: queued ? { onSubmittedWorkDone } : {}
  } as unknown as GPUDevice;

  agent.mock.ctx.state.host.ownGpu = { adapter: {} as GPUAdapter, device };
  agent.mock.modules.monitor.attach();

  return { device, waits };
}

/** What the stage render of every frame does after Pixi's own: the work of a test. */
type StageHook = { work: (() => void) | undefined };

/** The hook of each started agent build: its stage render is wrapped once. */
const hooks = new WeakMap<AgentRenderer, StageHook>();

/**
 * The hook of the stage render of an agent build: Pixi makes a pipeline in the frame that first draws it, inside the
 * stage pass, after the warm-up's probes.
 *
 * @param agent - The started agent build.
 * @returns The hook; its `work` runs after every render of the stage.
 */
function stageHook(agent: AgentRenderer): StageHook {
  const known = hooks.get(agent);

  if (known !== undefined) return known;

  const hook: StageHook = { work: undefined };
  const app = agent.mock.pixi.last();
  const renderer = app.renderer as unknown as { render(target?: unknown): void };
  const own = renderer.render;

  renderer.render = (target?: unknown): void => {
    own(target);

    if (target === app.stage) hook.work?.();
  };
  hooks.set(agent, hook);

  return hook;
}

/**
 * Makes the pipelines of `labels` inside the stage render of every frame from now on; `undefined` stops it.
 *
 * @param agent - The started agent build.
 * @param device - The device.
 * @param labels - The labels, or `undefined`.
 */
function pipelinesInStage(
  agent: AgentRenderer,
  device: GPUDevice,
  labels: readonly string[] | undefined
): void {
  stageHook(agent).work =
    labels === undefined
      ? undefined
      : () => {
          for (const label of labels) {
            device.createRenderPipeline({ label } as GPURenderPipelineDescriptor);
          }
        };
}

/**
 * Lets the promises answered so far run.
 */
async function settle(): Promise<void> {
  for (let index = 0; index < 4; index += 1) await Promise.resolve();
}

/**
 * The `shader` events a listener got.
 *
 * @param lines - The lines.
 * @returns `[label, ms]` of each.
 */
function shaders(lines: readonly PerfLogLine[]): Array<[string | null, number]> {
  return linesOf(lines, "event")
    .filter((line: PerfEventLine) => line.name === "shader")
    .map(line => [line.detail.label as string | null, line.detail.ms as number]);
}

describe("the GPU-queue wait of a WebGPU pipeline", () => {
  // Bug: the event says 1 ms for a pipeline the frame waited 370 ms for on the GPU queue.
  it("gives a pipeline made in a drawn frame the time until the queue's work of that frame was done", async () => {
    const agent = await startAgent();
    const lines = agent.listen();
    const { device, waits } = ownDevice(agent);

    agent.clock.now = 100;
    pipelinesInStage(agent, device, ["blur"]);
    agent.frame({ at: 0 });
    pipelinesInStage(agent, device, undefined);

    expect(waits).toHaveLength(1);

    agent.clock.now = 470;
    waits[0]?.answer();
    await settle();
    agent.mock.modules.monitor.flush();

    expect(shaders(lines)).toEqual([["blur", 370]]);
  });

  // Bug: two pipelines of a frame each ask the queue, or the second takes the first one's start.
  it("asks the queue once for the pipelines of one frame, each measured from its own call, in order", async () => {
    const agent = await startAgent();
    const lines = agent.listen();
    const { device, waits } = ownDevice(agent);

    agent.clock.now = 100;
    pipelinesInStage(agent, device, ["blur", "glow"]);
    agent.frame({ at: 0 });
    pipelinesInStage(agent, device, undefined);
    agent.clock.now = 500;
    waits[0]?.answer();
    await settle();
    agent.mock.modules.monitor.flush();

    expect(waits).toHaveLength(1);
    expect(shaders(lines)).toEqual([
      ["blur", 400],
      ["glow", 399]
    ]);
  });

  // Bug: a flush sends the call's 1 ms before the queue answered, and the real wait is lost.
  it("holds the shader events back from the first record still waiting", async () => {
    const agent = await startAgent();
    const lines = agent.listen();
    const { device, waits } = ownDevice(agent);

    agent.clock.now = 100;
    pipelinesInStage(agent, device, ["blur"]);
    agent.frame({ at: 0 });
    pipelinesInStage(agent, device, undefined);
    agent.mock.modules.monitor.flush();

    expect(shaders(lines)).toEqual([]);

    agent.clock.now = 150;
    waits[0]?.answer();
    await settle();
    agent.mock.modules.monitor.flush();

    expect(shaders(lines)).toEqual([["blur", 50]]);
  });

  // Bug: a lost device's rejected wait leaves the record pending, and every later shader event waits behind it.
  it("takes the call's time when the wait is rejected", async () => {
    const agent = await startAgent();
    const lines = agent.listen();
    const { device, waits } = ownDevice(agent);

    pipelinesInStage(agent, device, ["blur"]);
    agent.frame({ at: 0 });
    pipelinesInStage(agent, device, undefined);
    waits[0]?.fail();
    await settle();
    agent.mock.modules.monitor.flush();

    expect(shaders(lines)).toEqual([["blur", 1]]);
  });

  // Bug: a pipeline made between frames (a capture's extract) waits for a queue no frame submits.
  it("takes the call's time for a pipeline made outside a frame, and asks no wait", async () => {
    const agent = await startAgent();
    const lines = agent.listen();
    const { device, waits } = ownDevice(agent);

    agent.frame({ at: 0 });
    device.createRenderPipeline({ label: "extract" } as GPURenderPipelineDescriptor);
    agent.frame({ at: 8 });
    agent.mock.modules.monitor.flush();

    expect(waits).toEqual([]);
    expect(shaders(lines)).toEqual([["extract", 1]]);
  });

  // Bug: a device without the call throws in the frame, or holds every record pending for good.
  it("takes the call's time on a device whose queue cannot tell when its work is done", async () => {
    const agent = await startAgent();
    const lines = agent.listen();
    const { device } = ownDevice(agent, false);

    pipelinesInStage(agent, device, ["blur"]);
    agent.frame({ at: 0 });
    agent.mock.modules.monitor.flush();

    expect(shaders(lines)).toEqual([["blur", 1]]);
  });

  // Bug: a queue that never answers holds every later shader event back for the rest of the session.
  it("takes the call's time for a record still waiting after 2 s", async () => {
    const agent = await startAgent();
    const lines = agent.listen();
    const { device, waits } = ownDevice(agent);

    agent.clock.now = 100;
    pipelinesInStage(agent, device, ["blur"]);
    agent.frame({ at: 0 });
    pipelinesInStage(agent, device, undefined);
    agent.clock.now = 2102;
    agent.mock.modules.monitor.flush();

    expect(shaders(lines)).toEqual([["blur", 1]]);

    waits[0]?.answer();
    await settle();
    agent.mock.modules.monitor.flush();
    expect(shaders(lines)).toEqual([["blur", 1]]);
  });

  // Bug: a restore detaches the old device with records pending, and the late answer of the old queue rewrites them.
  it("settles every waiting record with its call's time at detach, and a late answer changes nothing", async () => {
    const agent = await startAgent();
    const lines = agent.listen();
    const { device, waits } = ownDevice(agent);

    pipelinesInStage(agent, device, ["blur"]);
    agent.frame({ at: 0 });
    pipelinesInStage(agent, device, undefined);
    // A restore attaches to the new application: the removers of the old one run first.
    agent.mock.modules.monitor.attach();
    agent.clock.now += 300;
    waits[0]?.answer();
    await settle();
    agent.mock.modules.monitor.flush();

    expect(shaders(lines)).toEqual([["blur", 1]]);
  });

  // Bug: a spike line, written before the queue answered, carries a wait that is not known yet.
  it("a spike written while its record waits carries the call's time", async () => {
    const agent = await startAgent({ config: { monitor: { budgetMs: 16.7, frames: 64 } } });
    const lines = agent.listen();
    const { device } = ownDevice(agent);

    pipelinesInStage(agent, device, ["blur"]);
    agent.frame({ at: 0, workMs: 30 });
    agent.mock.modules.monitor.flush();

    expect(linesOf(lines, "spike")[0]?.compiles).toEqual([{ label: "blur", ms: 1 }]);
  });
});

/**
 * Spawns a sprite with its view in the layer `items`.
 *
 * @param agent - The started agent build.
 * @returns The entity.
 */
function spawnView(agent: AgentRenderer): Entity {
  const { mock } = agent;

  mock.world.projection.setLayers([{ name: "items", sort: "none" }]);
  mock.modules.sync.pass();

  const entity = mock.world.ecs.spawn(OWNER, [
    Layer({ name: "items" }),
    Transform(),
    Sprite({ texture: "board.fog" })
  ]);

  mock.modules.sync.pass();

  return entity;
}

/**
 * Hangs a filter of a kind on a view and makes the pipeline `label` inside its apply in every stage render from now on.
 *
 * @param agent - The started agent build.
 * @param device - The device.
 * @param label - The pipeline's label.
 */
function pipelineInFilter(agent: AgentRenderer, device: GPUDevice, label: string): void {
  const filter = new FakeFilter();
  const slot: FilterSlot = { filter: filter as unknown as PixiFilter, passes: 1, kind: "fog.blur" };
  const Filters = fakeExtensions.named(WEBGPU_SYSTEM, "filter") as unknown as new () => {
    applyFilter(...args: unknown[]): void;
  };
  const filters = new Filters();

  agent.mock.api.sync.filters.set(spawnView(agent), [slot]);
  stageHook(agent).work = () => {
    FakeFilterSystem.onApply = () =>
      device.createRenderPipeline({ label } as GPURenderPipelineDescriptor);
    filters.applyFilter(
      filter,
      { frame: { width: 8, height: 8 }, source: { resolution: 1 } },
      {},
      true
    );
    FakeFilterSystem.onApply = undefined;
  };
}

/**
 * Starts an agent build whose warm-up has ended: the content probes drawn, or abandoned on the fake Pixi.
 *
 * @param warm - `renderer.warm`.
 * @returns The started agent build.
 */
async function afterWarmUp(warm = 16): Promise<AgentRenderer> {
  const agent = await startAgent({ config: { warm } });

  // The first screen stood (F281).
  agent.mock.ctx.state.sync.warm.open = true;

  for (let frame = 0; frame < 8 && agent.mock.api.sync.warming(); frame += 1) {
    agent.frame({ at: frame * 8 });
  }

  expect(agent.mock.api.sync.warming()).toBe(false);

  return agent;
}

/** A fake container the warm-up can take down after its render, as Pixi's `removeFromParent`. */
class ProbeNode extends FakeContainer {
  /**
   * Leaves the parent, if any.
   */
  public removeFromParent(): void {
    // eslint-disable-next-line unicorn/prefer-dom-node-remove -- a fake Pixi container, not a DOM node.
    this.parent?.removeChild(this);
  }
}

/**
 * A node of the fake probe tree.
 *
 * @returns A fresh node.
 */
function probeNode(): FakeContainer {
  return new ProbeNode();
}

/**
 * Hands the warm-up a probe tree of fake objects: the fake Pixi has no `RenderTexture`, so the renderer cannot build
 * its own, and every probe would be abandoned.
 *
 * @param agent - The started agent build.
 */
function fakeProbeTree(agent: AgentRenderer): void {
  const node = probeNode;

  agent.mock.ctx.state.sync.warm.objects = {
    root: node(),
    clipFrame: node(),
    clip: node(),
    mask: new FakeGraphics(),
    target: new FakeTexture({}),
    plain: new FakeTexture({}),
    holder: node(),
    list: [],
    sprite: new FakeSprite(),
    spriteAdd: new FakeSprite(),
    spriteScreen: new FakeSprite(),
    graphics: new FakeGraphics(),
    particlesNormal: node(),
    particlesAdd: node(),
    text: undefined,
    quad: undefined
  } as unknown as WarmObjects;
}

/**
 * The `renderer:late-pipeline` warnings logged.
 *
 * @param agent - The started agent build.
 * @returns Their details.
 */
function lateWarnings(agent: AgentRenderer): unknown[] {
  return vi
    .mocked(agent.mock.log.warn)
    .mock.calls.filter(([message]) => message === "renderer:late-pipeline")
    .map(([, detail]) => detail);
}

describe("renderer:late-pipeline", () => {
  // Bug: a pipeline the warm-up missed compiles in play with nothing in the log; or the same one warns every frame.
  it("warns once per label and filter for a pipeline made in a frame with no probe, after the warm-up", async () => {
    const agent = await afterWarmUp();
    const { device } = ownDevice(agent);

    pipelinesInStage(agent, device, ["sprite"]);
    agent.frame({ at: 100 });
    agent.frame({ at: 108 });

    expect(lateWarnings(agent)).toEqual([{ label: "sprite", filter: null, recorded: null }]);

    pipelinesInStage(agent, device, undefined);
    pipelineInFilter(agent, device, "sprite");
    agent.frame({ at: 116 });
    agent.frame({ at: 124 });

    expect(lateWarnings(agent)).toEqual([
      { label: "sprite", filter: null, recorded: null },
      { label: "sprite", filter: "fog.blur", recorded: null }
    ]);
  });

  // Bug: the probes' own pipelines, made in the warm-up's frames, are reported as late.
  it("does not warn in a frame whose warm-up step drew probes", async () => {
    const agent = await afterWarmUp();
    const { device } = ownDevice(agent);

    fakeProbeTree(agent);
    agent.mock.api.sync.filters.warm(new FakeFilter() as unknown as PixiFilter);
    pipelinesInStage(agent, device, ["sprite"]);
    // The filter's four probes and the stage, whose pipeline is made after the last probe.
    agent.frame({ at: 100 });

    expect(agent.mock.api.sync.warming()).toBe(false);
    expect(lateWarnings(agent)).toEqual([]);

    // The frame after draws no probe: the same pipeline is late there.
    agent.frame({ at: 108 });
    expect(lateWarnings(agent)).toEqual([{ label: "sprite", filter: null, recorded: null }]);
  });

  // Bug: a pipeline made while the warm-up still runs (its probe not drawn yet) is reported as one it missed.
  it("does not warn while the warm-up is warming", async () => {
    const agent = await afterWarmUp();
    const { device } = ownDevice(agent);
    const handedOver = agent.mock.api.sync.filters.expect();

    pipelinesInStage(agent, device, ["sprite"]);
    agent.frame({ at: 100 });

    expect(lateWarnings(agent)).toEqual([]);

    handedOver();
    agent.frame({ at: 108 });

    expect(lateWarnings(agent)).toEqual([{ label: "sprite", filter: null, recorded: null }]);
  });

  // Bug: a game that turned the warm-up off gets a warning for every pipeline it ever makes.
  it("does not warn with warm: 0", async () => {
    const agent = await afterWarmUp(0);
    const { device } = ownDevice(agent);

    pipelinesInStage(agent, device, ["sprite"]);
    agent.frame({ at: 100 });

    expect(lateWarnings(agent)).toEqual([]);
  });
});

/**
 * Makes a pipeline in every stage render from now on, of two modules the device made from these codes.
 *
 * @param agent - The started agent build.
 * @param device - The device.
 * @param label - The pipeline's label.
 * @param codes - The vertex and the fragment module codes.
 */
function pipelineOfCodes(
  agent: AgentRenderer,
  device: GPUDevice,
  label: string,
  codes: readonly [string, string]
): void {
  stageHook(agent).work = () => {
    const vertex = device.createShaderModule({ code: codes[0] });
    const fragment = device.createShaderModule({ code: codes[1] });

    device.createRenderPipeline({
      label,
      layout: "auto",
      vertex: { module: vertex },
      fragment: { module: fragment, targets: [] }
    });
  };
}

describe("renderer:late-pipeline with the pipeline Worker (F258, R8)", () => {
  // Bug: the monitor keeps its own copy of the warm-up rule: a cold pipeline after the Worker's prefix, while the held
  // probes are still queued, is never reported, and the iPhone gate's late count reads 0 whatever happens.
  it("judges by warming()'s rule: none while the Worker compiles, reported after the prefix with probes queued", async () => {
    const agent = await afterWarmUp();
    const { device } = ownDevice(agent);
    const run = agent.mock.ctx.state.pipelines;

    run.state = "compiling";
    pipelinesInStage(agent, device, ["promo"]);
    agent.frame({ at: 100 });

    expect(lateWarnings(agent)).toEqual([]);

    run.state = "prefix";
    run.prefixReached = true;
    // The probes the Worker held back are still queued: the old rule called that "warming".
    agent.mock.ctx.state.sync.warm.total += 4;
    agent.frame({ at: 108 });

    expect(lateWarnings(agent)).toEqual([{ label: "promo", filter: null, recorded: null }]);
  });

  // Bug: a page that records the programs (PR 1b) compiles every one of them on purpose and floods the log with
  // warnings once its probes were released.
  it("does not warn on a page that records the programs", async () => {
    const agent = await afterWarmUp();
    const { device } = ownDevice(agent);

    agent.mock.ctx.state.pipelines.state = "recording";
    pipelinesInStage(agent, device, ["promo"]);
    agent.frame({ at: 100 });

    expect(lateWarnings(agent)).toEqual([]);
  });

  // Bug: a late pipeline does not say whether the file had it: a stale file and a missed screen look the same.
  it.each<[string, readonly [string, string], boolean]>([
    ["both modules in the file", ["vertex-a", "fragment-a"], true],
    ["a module not in the file", ["vertex-a", "fragment-b"], false]
  ])("tells recorded for %s", async (_name, codes, recorded) => {
    const agent = await afterWarmUp();
    const { device } = ownDevice(agent);

    agent.mock.ctx.state.pipelines.codes = new Set(["vertex-a", "fragment-a"]);
    pipelineOfCodes(agent, device, "promo", codes);
    agent.frame({ at: 100 });

    expect(lateWarnings(agent)).toEqual([{ label: "promo", filter: null, recorded }]);
  });
});
