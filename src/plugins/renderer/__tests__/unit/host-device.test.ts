import { afterEach, describe, expect, it, vi } from "vitest";
import { component, Layer } from "../../../world/ecs/define";
import { Display, NineSlice, Parent, Shape, Sprite, Transform } from "../../components";
import { FakeContainer } from "../fake-pixi";
import { createMockRenderer, type MockRenderer } from "../mock-renderer";

afterEach(() => {
  vi.unstubAllGlobals();
});

/**
 * Yields the microtask queue, so a promise chain inside the renderer can finish.
 *
 * @param times - How many microtasks to wait.
 */
async function tick(times = 20): Promise<void> {
  for (let index = 0; index < times; index += 1) await Promise.resolve();
}

const owner = { kind: "plugin", name: "test" } as const;

/** A 1x1 canvas, as the browser makes it. */
class FakeCanvas {
  /**
   * Answers a context, as a canvas does.
   *
   * @returns A stand-in context.
   */
  public getContext(): object {
    return {};
  }
}

async function drawing(): Promise<MockRenderer> {
  const mock = createMockRenderer();

  await mock.start();
  mock.world.projection.setLayers([{ name: "items", sort: "none" }]);
  mock.modules.sync.pass();

  return mock;
}

describe("host device loss", () => {
  it("keeps the display object the game owns alive across a restore", async () => {
    const mock = await drawing();
    const object = new FakeContainer();

    mock.world.ecs.spawn(owner, [Layer({ name: "items" }), Transform(), Display({ object })]);
    mock.modules.sync.pass();

    const first = mock.pixi.last();

    first.lose("unknown");
    await tick();

    expect(first.destroyed).toBe(true);
    expect(object.destroyed).toBe(false);
    expect(object.parent).not.toBeNull();
  });

  it("destroys the pooled objects of the application it lost", async () => {
    const mock = await drawing();
    const entity = mock.world.ecs.spawn(owner, [
      Layer({ name: "items" }),
      Transform(),
      Sprite({ texture: "board.cell" })
    ]);

    mock.modules.sync.pass();
    mock.world.ecs.despawn(entity);
    mock.modules.sync.pass();

    const pooled = [...mock.ctx.state.sync.pools.values()].flat();

    expect(pooled).toHaveLength(1);

    mock.pixi.last().lose("unknown");
    await tick();

    expect(pooled[0]?.destroyed).toBe(true);
    expect(mock.ctx.state.sync.pooled).toBe(0);
    expect(mock.ctx.state.sync.pools.size).toBe(0);
  });

  it("measures the new canvas before it draws on it", async () => {
    const mock = createMockRenderer();

    await mock.start();

    const first = mock.pixi.last();

    first.lose("unknown");
    await tick();

    const second = mock.pixi.last();

    expect(second).not.toBe(first);
    expect(second.renderer.resizes).toHaveLength(0);

    mock.runPhase("render");

    expect(second.renderer.resizes).toEqual([{ width: 1080, height: 1920 }]);
  });

  it("reports a device promise that rejected instead of resolving", async () => {
    const mock = createMockRenderer();

    await mock.start();
    mock.pixi.last().fail(new Error("no info"));
    await tick();

    expect(mock.log.error).toHaveBeenCalledWith(
      "renderer: restore failed",
      expect.objectContaining({ error: expect.any(Error) })
    );
    expect(mock.emitted).toHaveLength(0);
  });

  it("gives the restore up when the mount is gone", async () => {
    const mock = createMockRenderer();

    await mock.start();
    mock.ctx.state.host.mount = undefined;
    mock.pixi.last().lose("unknown");
    await tick();

    expect(mock.api.host.ready()).toBe(false);
    expect(mock.pixi.applications).toHaveLength(1);
    expect(mock.pauses).toEqual([{ action: "push", reason: "device-lost" }]);
  });

  it("ignores a loss that arrives after the application was replaced", async () => {
    const mock = createMockRenderer();

    await mock.start();

    const app = mock.pixi.last();

    mock.ctx.state.host.app = undefined;
    app.lose("unknown");
    await tick();

    expect(mock.emitted).toHaveLength(0);
    expect(mock.pauses).toHaveLength(0);
  });

  it("stops listening to the canvas when the plugin stopped", async () => {
    const mock = createMockRenderer({ kind: "webgl" });

    await mock.start();

    const canvas = mock.pixi.last().canvas;

    mock.stop();
    canvas.dispatch("webglcontextlost");
    canvas.dispatch("webglcontextrestored");

    expect(mock.emitted).toHaveLength(0);
    expect(mock.pauses).toHaveLength(0);
  });

  it("pauses the game and emits the event when the GPU device goes", async () => {
    const mock = createMockRenderer();

    await mock.start();
    const first = mock.pixi.last();

    first.lose("unknown");
    await tick();

    expect(mock.emitted[0]).toEqual({
      name: "renderer:device-lost",
      payload: { kind: "webgpu", reason: "unknown", lossId: "0-1" }
    });
    expect(mock.pauses[0]).toEqual({ action: "push", reason: "device-lost" });
  });

  it("re-initialises Pixi and rebuilds the tree after a lost WebGPU device", async () => {
    const mock = createMockRenderer();

    await mock.start();
    const first = mock.pixi.last();

    first.lose("unknown");
    await tick();

    expect(mock.pixi.applications.length).toBe(2);
    expect(first.destroyed).toBe(true);
    expect(mock.api.host.ready()).toBe(true);
    expect(mock.api.host.canvas()).toBe(mock.pixi.last().canvas);
    expect(mock.pauses.at(-1)).toEqual({ action: "pop", reason: "device-lost" });
    expect(mock.ctx.state.sync.root).toBeDefined();
  });

  it("gives every visual of a ui tree its view back: a child names a parent, no layer (F131)", async () => {
    const mock = createMockRenderer();
    const Label = component("test.restoreLabel", { text: "" });

    await mock.start();
    mock.api.sync.displays.provide(Label, {
      create: () => new FakeContainer(),
      update: () => false,
      destroy: () => undefined
    });
    mock.world.projection.setLayers([
      { name: "items", sort: "none" },
      { name: "hud", sort: "none", above: "overlays" }
    ]);

    const ecs = mock.world.ecs;
    const root = ecs.spawn(owner, [
      Layer({ name: "hud" }),
      Transform(),
      Shape({ w: 100, h: 100, fillAlpha: 1 })
    ]);
    const under = (...visual: Parameters<typeof ecs.spawn>[1]) =>
      ecs.spawn(owner, [Parent({ entity: root }), Transform(), ...visual]);
    const children = [
      under(Sprite({ texture: "hud.gem" })),
      under(NineSlice({ texture: "hud.panel", width: 40, height: 40 })),
      under(Shape({ w: 10, h: 10, fillAlpha: 1 })),
      under(Display({ object: new FakeContainer() })),
      under(Label({ text: "12" }))
    ];
    const item = ecs.spawn(owner, [
      Layer({ name: "items" }),
      Transform(),
      Sprite({ texture: "board.cell" })
    ]);

    mock.modules.sync.pass();
    mock.pixi.last().lose("unknown");
    await tick();

    const { views, root: tree } = mock.ctx.state.sync;
    const host = views.get(root)?.wrapper;

    expect(host?.parent).toBe(mock.modules.sync.layerContainer("hud"));
    expect(mock.modules.sync.layerContainer("hud")?.parent).toBe(tree);
    expect(mock.modules.sync.layerContainer("items")?.parent).toBe(tree);
    expect(views.get(item)?.object.parent).toBe(mock.modules.sync.layerContainer("items"));

    for (const child of children) {
      const view = views.get(child);

      expect((view?.wrapper ?? view?.object)?.parent).toBe(host);
      expect(view?.object.renderable).toBe(true);
    }
  });

  it("shows the unsupported screen when the restore fails, and keeps the pause", async () => {
    const mock = createMockRenderer();

    await mock.start();
    mock.pixi.settings.failInit = true;
    mock.pixi.last().lose("unknown");
    await tick();

    expect(mock.api.host.ready()).toBe(false);
    expect(mock.api.host.kind()).toBe("none");
    expect(mock.pauses.filter(entry => entry.action === "pop")).toHaveLength(0);
    expect(mock.dom?.mount.children.some(child => child.attributes.role === "alert")).toBe(true);
  });

  it("catches a lost WebGL context on the canvas and lets Pixi restore it", async () => {
    const mock = createMockRenderer({ kind: "webgl" });

    await mock.start();

    let prevented = false;

    mock.pixi.last().canvas.dispatch("webglcontextlost", {
      preventDefault: () => {
        prevented = true;
      }
    });
    await tick();

    expect(prevented).toBe(true);
    expect(mock.api.host.ready()).toBe(false);
    expect(mock.emitted[0]).toEqual({
      name: "renderer:device-lost",
      payload: { kind: "webgl", reason: "webglcontextlost", lossId: "0-1" }
    });
    expect(mock.pixi.applications).toHaveLength(1);

    mock.pixi.last().canvas.dispatch("webglcontextrestored");
    await tick();

    expect(mock.api.host.ready()).toBe(true);
    expect(mock.pauses.at(-1)).toEqual({ action: "pop", reason: "device-lost" });
  });

  // Bug (F189): textures whose decoded image was freed are restored onto a new device as transparent pictures.
  it.each([
    "webgpu",
    "webgl"
  ] as const)("restores nothing on %s when a loss callback answers that the page leaves", async kind => {
    const mock = createMockRenderer({ kind });
    const heard: unknown[] = [];

    await mock.start();
    mock.modules.host.decideLoss(info => {
      heard.push(info);

      return true;
    });

    if (kind === "webgpu") {
      mock.pixi.last().lose("unknown");
    } else {
      mock.pixi.last().canvas.dispatch("webglcontextlost", { preventDefault: () => undefined });
      mock.pixi.last().canvas.dispatch("webglcontextrestored");
    }

    await tick();

    expect(heard).toEqual([expect.objectContaining({ kind, textureBytes: expect.any(Number) })]);
    expect(mock.pixi.applications).toHaveLength(1);
    expect(mock.api.host.ready()).toBe(false);
    expect(mock.pauses.filter(entry => entry.action === "pop")).toHaveLength(0);
  });

  // Bug (F189): the plugin root never asks, and a loss with freed textures restores blank pictures instead of a
  // reload.
  it("reloads the page on a loss once a texture had its decoded image freed", async () => {
    const reload = vi.fn();

    vi.stubGlobal("location", { reload });

    const mock = createMockRenderer();

    await mock.start();
    mock.ctx.state.sync.release.freed.add({} as never);
    mock.pixi.last().lose("unknown");
    await tick();

    expect(reload).toHaveBeenCalledTimes(1);
    expect(mock.pixi.applications).toHaveLength(1);
  });

  // Bug (F189): the frame never calls the release step, and every decoded bitmap stays open next to its GPU copy.
  it("frees a decoded bitmap Pixi has on the GPU after a drawn frame", async () => {
    vi.stubGlobal("OffscreenCanvas", FakeCanvas);

    const mock = createMockRenderer();

    await mock.start();

    const close = vi.fn();
    const uid = String((mock.pixi.last().renderer as { uid?: unknown }).uid);
    const source = { destroyed: false, resource: { close }, _gpuData: { [uid]: {} } };

    mock.ctx.state.sync.release.pending.push(source as never);
    mock.modules.demand.request();
    mock.drawFrame();

    expect(close).toHaveBeenCalledTimes(1);
    expect(source.resource).toBeInstanceOf(FakeCanvas);
  });

  it("ignores a device that goes away while the plugin stops", async () => {
    const mock = createMockRenderer();

    await mock.start();
    const app = mock.pixi.last();

    mock.stop();
    app.lose("destroyed");
    await tick();

    expect(mock.emitted).toHaveLength(0);
    expect(mock.pauses).toHaveLength(0);
    expect(mock.pixi.applications).toHaveLength(1);
  });
});

describe("renderer:device-lost payload", () => {
  it("accepts the declared payload on the kernel emit", () => {
    const mock = createMockRenderer({ dom: false });

    mock.ctx.emit("renderer:device-lost", { kind: "webgpu", reason: "destroyed" });

    expect(mock.emitted[0]).toEqual({
      name: "renderer:device-lost",
      payload: { kind: "webgpu", reason: "destroyed" }
    });
  });

  it("rejects a wrong payload on the kernel emit", () => {
    const mock = createMockRenderer({ dom: false });

    // @ts-expect-error — `kind` is "webgpu" | "webgl", never a number.
    mock.ctx.emit("renderer:device-lost", { kind: 7, reason: "destroyed" });

    expect(mock.emitted).toHaveLength(1);
  });
});

describe("host.device()", () => {
  it("answers undefined while inert and before the renderer is ready", async () => {
    const inert = createMockRenderer({ dom: false });

    await inert.start();

    expect(inert.api.host.device()).toBeUndefined();

    const mock = createMockRenderer();

    expect(mock.api.host.device()).toBeUndefined();
  });

  it("answers the device of the live WebGPU application", async () => {
    const mock = createMockRenderer();

    await mock.start();

    expect(mock.api.host.device()).toBeDefined();
    expect(mock.api.host.device()).toBe(mock.pixi.last().renderer.gpu?.device);
  });

  it("answers undefined while the device is lost, and the new device after the restore", async () => {
    const mock = createMockRenderer();

    await mock.start();

    const first = mock.pixi.last();
    const before = mock.api.host.device();
    let duringLoss: unknown = before;

    mock.modules.host.onLoss(() => {
      duringLoss = mock.api.host.device();
    });
    first.lose("unknown");
    await tick();

    const second = mock.pixi.last();

    expect(duringLoss).toBeUndefined();
    expect(second).not.toBe(first);
    expect(mock.api.host.device()).toBe(second.renderer.gpu?.device);
    expect(mock.api.host.device()).not.toBe(before);
  });

  it("answers undefined on the WebGL fallback", async () => {
    const mock = createMockRenderer({ kind: "webgl" });

    await mock.start();

    expect(mock.api.host.ready()).toBe(true);
    expect(mock.api.host.device()).toBeUndefined();
  });

  it("answers undefined on the unsupported-device screen", async () => {
    const mock = createMockRenderer({ failInit: true });

    await mock.start();

    expect(mock.api.host.device()).toBeUndefined();
  });
});
