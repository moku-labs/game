import { describe, expect, it, vi } from "vitest";
import { Transform } from "../../../renderer/components";
import { createJsxState } from "../../jsx/state";
import { readTree, sortedRoots } from "../../jsx/tree";
import type { Element, JsxModule, Root } from "../../jsx/types";
import { createPopupHandler } from "../../layout/popup";
import { stepScroll } from "../../layout/scroll";
import { createLayoutState } from "../../layout/state";
import type { UiCtx } from "../../types";

/** One frame of 16 ms, as the scroll step gets it from the system. */
const FRAME = { delta: 16, elapsed: 16, scale: 1, frame: 1, idle: false };

/**
 * Builds one root record for the order tests.
 *
 * @param patch - What to change about it.
 * @returns The root.
 */
function rootOf(patch: Partial<Root>): Root {
  return {
    entity: 1,
    name: "hud",
    tree: { type: "row", props: {}, children: [] },
    layer: "ui",
    order: 0,
    dirty: false,
    needsSolve: false,
    element: undefined,
    popup: undefined,
    covered: false,
    cause: undefined,
    slot: undefined,
    slotRect: undefined,
    ...patch
  };
}

/**
 * Builds one element record for the scroll tests.
 *
 * @param patch - What to change about it.
 * @returns The element.
 */
function elementOf(patch: Partial<Element>): Element {
  return {
    entity: 1,
    identity: "0|listBox@0|scroll",
    type: "scroll",
    key: "listBox",
    parentType: undefined,
    root: 0,
    node: { type: "scroll", props: {}, children: [] },
    style: {},
    is: {
      pressed: false,
      hover: false,
      focus: false,
      disabled: false,
      active: false,
      selected: false,
      covered: false
    },
    rect: { x: 0, y: 0, w: 100, h: 100 },
    previous: { x: 0, y: 0, w: 0, h: 0 },
    moved: false,
    fit: 1,
    rest: { x: 0, y: 0, rotation: 0, scale: 1, pivot: { x: 0, y: 0 } },
    handles: [],
    loop: undefined,
    motion: undefined,
    parent: undefined,
    children: [],
    instance: undefined,
    live: true,
    entered: true,
    dropKey: undefined,
    extras: new Map(),
    extraHandles: new Map(),
    warnedOwned: new Set(),
    warned: new Set(),
    index: 0,
    cause: "change",
    rebuilds: 0,
    scrolledIn: false,
    ...patch
  };
}

/** What a popup root calls when it is gone. */
function close(): void {
  // The tests only check the order of the roots, so nothing has to happen here.
}

/**
 * Builds the context the scroll step reads.
 *
 * @param pressed - Whether the container is under the finger.
 * @param stored - What `Scroll` holds, or nothing.
 * @param set - The spy every write lands in.
 * @returns The context.
 */
function scrollCtx(pressed: boolean, stored: object | undefined, set: () => void): UiCtx {
  return {
    deps: {
      world: {
        ecs: {
          resource: () => ({ x: 0, y: 0 }),
          get: () => stored,
          has: () => pressed,
          set
        }
      }
    }
  } as unknown as UiCtx;
}

/**
 * Builds the context and the jsx module the popup handler drives.
 *
 * @param registered - The component names the registry knows.
 * @returns The context, the module and the two spies.
 */
function popupParts(registered: readonly string[]) {
  const state = createJsxState();

  for (const name of registered) state.components.set(name, { name } as never);

  const mountRoot = vi.fn();
  const unmountRoot = vi.fn();
  const jsx = { mountRoot, unmountRoot } as unknown as JsxModule;
  const ctx = {
    state: { jsx: state },
    deps: {
      world: { ecs: { spawn: () => 7 } },
      time: { wake: () => undefined }
    }
  } as unknown as UiCtx;

  return { ctx, jsx, mountRoot, unmountRoot };
}

/**
 * Builds the context the layout module reads, with spies for the three writes.
 *
 * @returns The context and the spies.
 */
function layoutParts() {
  const set = vi.fn();
  // The entities of the scene the fake world builds aside.
  const building = new Set<number>();
  const setRest = vi.fn();
  const error = vi.fn();
  const handle = {
    entity: 1,
    key: "",
    get: () => undefined,
    rest: () => undefined,
    set: vi.fn(),
    tween: vi.fn(),
    toRest: vi.fn(() => ({
      finish: () => undefined,
      cancel: () => undefined,
      active: () => true
    })),
    all: vi.fn(),
    peer: () => undefined
  };
  const ctx = {
    state: { layout: createLayoutState() },
    log: { error, warn: vi.fn() },
    deps: {
      text: { measure: () => ({ width: 10, height: 10 }), hasGlyph: () => true },
      world: {
        ecs: { set },
        projection: {
          setRest,
          viewOf: () => handle,
          isBuilding: (entity: number): boolean => building.has(entity)
        }
      }
    }
  } as unknown as UiCtx;

  return { ctx, set, setRest, error, handle, building };
}

// ─── the order the readers walk the roots in ──────────────────

describe("sortedRoots", () => {
  it("puts the popups first, the highest order of them first", () => {
    const state = createJsxState();

    state.roots.set(1, rootOf({ entity: 1, layer: "board" }));
    state.roots.set(2, rootOf({ entity: 2, layer: "ui" }));
    state.roots.set(3, rootOf({ entity: 3, order: 1, popup: { close, fail: vi.fn() } }));
    state.roots.set(4, rootOf({ entity: 4, order: 9, popup: { close, fail: vi.fn() } }));

    expect(sortedRoots(state, ["board", "ui"]).map(root => root.entity)).toEqual([4, 3, 1, 2]);
  });

  it("puts a root of an unknown layer last", () => {
    const state = createJsxState();

    state.roots.set(1, rootOf({ entity: 1, layer: "nowhere" }));
    state.roots.set(2, rootOf({ entity: 2, layer: "ui" }));

    expect(sortedRoots(state, ["ui"]).map(root => root.entity)).toEqual([2, 1]);
  });

  // Bug: `find`, `tree` and the doors answer the coming scene before it is on the screen.
  it("leaves out a root of a scene built aside", () => {
    const state = createJsxState();

    state.roots.set(1, rootOf({ entity: 1 }));
    state.roots.set(2, rootOf({ entity: 2, order: 1 }));
    state.roots.set(3, rootOf({ entity: 3, popup: { close, fail: vi.fn() } }));

    expect(sortedRoots(state, ["ui"], entity => entity === 2).map(root => root.entity)).toEqual([
      3, 1
    ]);
  });

  it("wraps several roots under one screen node", () => {
    const state = createJsxState();

    for (const entity of [1, 2]) {
      const element = elementOf({ entity, type: "row", key: `root${entity}` });

      state.elements.set(entity, element);
      state.roots.set(entity, rootOf({ entity, element: entity }));
    }

    const tree = readTree(state, ["ui"]);

    expect(tree.type).toBe("screen");
    expect(tree.children).toHaveLength(2);
  });
});

// ─── the scroll step without a content element ────────────────

describe("stepScroll", () => {
  it("does nothing for a container with no content and forgets a released one", () => {
    const state = createLayoutState();
    const set = vi.fn();
    const container = elementOf({ children: [] });

    stepScroll(
      scrollCtx(true, { axis: "y", offset: 0, min: 0 }, set),
      state,
      [container],
      () => undefined,
      FRAME
    );

    expect(set).not.toHaveBeenCalled();

    state.scrolling = container.entity;
    stepScroll(
      scrollCtx(false, { axis: "y", offset: 0, min: 0 }, set),
      state,
      [elementOf({ children: [2] })],
      () => elementOf({ entity: 2 }),
      FRAME
    );

    expect(state.scrolling).toBeUndefined();
  });

  it("does nothing when the container carries no Scroll", () => {
    const state = createLayoutState();
    const set = vi.fn();

    stepScroll(
      scrollCtx(true, undefined, set),
      state,
      [elementOf({ children: [2] })],
      () => elementOf({ entity: 2 }),
      FRAME
    );

    expect(set).not.toHaveBeenCalled();
  });
});

// ─── the popup handler on its own ─────────────────────────────

describe("createPopupHandler", () => {
  it("refuses a component no feature registered", () => {
    const { ctx, jsx } = popupParts([]);
    const handler = createPopupHandler(ctx, createLayoutState(), jsx);

    expect(() =>
      handler(
        { kind: "popup", payload: { component: "RewardPopup", props: {} } },
        { signal: new AbortController().signal, mode: "live" }
      )
    ).toThrow(
      '[game] Popup "RewardPopup" is not registered.\n  Add it to the ui key of a feature.'
    );
  });

  it("never mounts in fast mode", () => {
    const { ctx, jsx, mountRoot } = popupParts(["RewardPopup"]);
    const handler = createPopupHandler(ctx, createLayoutState(), jsx);

    expect(
      handler(
        { kind: "popup", payload: { component: "RewardPopup", props: {} } },
        { signal: new AbortController().signal, mode: "fast" }
      )
    ).toBeUndefined();
    expect(mountRoot).not.toHaveBeenCalled();
  });

  it("unmounts at once when the signal already aborted", () => {
    const { ctx, jsx, mountRoot, unmountRoot } = popupParts(["RewardPopup"]);
    const controller = new AbortController();

    controller.abort();

    const handler = createPopupHandler(ctx, createLayoutState(), jsx);

    handler(
      { kind: "popup", payload: { component: "RewardPopup", props: {} } },
      { signal: controller.signal, mode: "live" }
    );

    expect(mountRoot).toHaveBeenCalledOnce();
    expect(unmountRoot).toHaveBeenCalledWith(7);
  });
});

// ─── the layout module driven without Yoga ────────────────────

describe("createLayoutApi", () => {
  it("writes the Box of a live element and the rest of every element", async () => {
    const { ctx, set, setRest } = layoutParts();
    const { createLayoutApi } = await import("../../layout/api");
    const layout = createLayoutApi(ctx);

    layout.commit(elementOf({ live: false }), undefined);

    expect(set).not.toHaveBeenCalled();
    expect(setRest).toHaveBeenCalled();

    layout.commit(elementOf({ live: true }), { x: 0, y: 0, w: 0, h: 0 });

    expect(set).toHaveBeenCalledOnce();
  });

  // Bug: a Yoga abort of the last run stays marked after Yoga is loaded fresh, and every error of the new run blames it.
  it("forgets the Yoga abort of the module it replaces when Yoga is loaded again", async () => {
    const { ctx } = layoutParts();
    const { createLayoutApi } = await import("../../layout/api");
    const layout = createLayoutApi(ctx);

    ctx.state.layout.aborted = 'insertChild of <row key="dup"> in <column key="list">';
    await layout.load();

    expect(ctx.state.layout.aborted).toBeUndefined();
  });

  // Bug: the rest pose a `change.Transform` hook was handed is written in place by the next repose once the element has
  // no hook any more, so a value the game kept moves under it.
  it("keeps the pose a change.Transform hook was handed as it was after a later repose with no hook", async () => {
    const { ctx } = layoutParts();
    const { createLayoutApi } = await import("../../layout/api");
    const layout = createLayoutApi(ctx);
    const handed: unknown[] = [];
    const element = elementOf({
      type: "row",
      rect: { x: 40, y: 0, w: 10, h: 10 },
      motion: {
        change: {
          Transform: (_view, _previous, next) => {
            handed.push(next);

            return undefined;
          }
        }
      }
    });

    layout.repose(element, undefined, false);

    const held = handed[0] as { x: number };
    const was = { ...held };

    element.motion = undefined;
    element.rect = { x: 80, y: 0, w: 10, h: 10 };
    layout.repose(element, undefined, false);

    expect(held).toEqual(was);
    expect(element.rest.x).toBe(85);
  });

  it("plays the enter and change hooks and keeps their handles", async () => {
    const { ctx, handle } = layoutParts();
    const { createLayoutApi } = await import("../../layout/api");
    const layout = createLayoutApi(ctx);
    const moved = elementOf({
      motion: {
        enter: view => view.toRest({ componentName: "Transform" } as never),
        change: { Box: view => view.toRest({ componentName: "Transform" } as never) }
      }
    });

    layout.enter(moved);
    layout.change(moved, { x: 0, y: 0, w: 0, h: 0 });

    expect(handle.toRest).toHaveBeenCalledTimes(2);
    expect(moved.handles).toHaveLength(2);
    expect(layout.settled(moved)).toBe(false);
  });

  // Bug: a re-solve of the coming scene (a text measured again) plays its change motions unseen, so
  // the scene shows up mid-motion at the swap; or its pose is never written and it shows up at the
  // pose of its first solve.
  it("plays no change hook of an element held for the swap and writes its pose at once", async () => {
    const { ctx, set, handle, building } = layoutParts();
    const { createLayoutApi } = await import("../../layout/api");
    const layout = createLayoutApi(ctx);
    const box = vi.fn();
    const transform = vi.fn();
    const mark = vi.fn();
    const held = elementOf({
      entered: false,
      motion: { change: { Box: box, Transform: transform, Mark: mark } }
    });

    building.add(held.entity);

    const answers = [
      layout.change(held, { x: 0, y: 0, w: 0, h: 0 }),
      layout.changeExtra(held, "Mark", { previous: { level: 1 }, next: { level: 2 } }, undefined)
    ];

    layout.repose(held, undefined, false);

    expect(answers).toEqual([false, false]);
    expect([box, transform, mark].map(hook => hook.mock.calls.length)).toEqual([0, 0, 0]);
    expect(handle.toRest).not.toHaveBeenCalled();
    expect(set).toHaveBeenCalledWith(held.entity, Transform, {
      x: 50,
      y: 50,
      rotation: 0,
      scale: 1,
      pivot: { x: 50, y: 50 }
    });

    // Bug (F220): an element of a warm window's root, live and not entered at its open, is the build's no
    // more, and plays its `change` hook with the enter. Not entered, it was never drawn: it is held too.
    building.clear();

    expect(layout.change(held, { x: 0, y: 0, w: 0, h: 0 })).toBe(false);
    expect(box).not.toHaveBeenCalled();

    // Once it entered, it plays its hook.
    held.entered = true;

    expect(layout.change(held, { x: 0, y: 0, w: 0, h: 0 })).toBe(true);
    expect(box).toHaveBeenCalledOnce();
  });

  it("does nothing for an element with no hooks and reports a throwing one", async () => {
    const { ctx, error } = layoutParts();
    const { createLayoutApi } = await import("../../layout/api");
    const layout = createLayoutApi(ctx);
    const plain = elementOf({});

    layout.enter(plain);
    layout.change(plain, { x: 0, y: 0, w: 0, h: 0 });

    expect(plain.handles).toHaveLength(0);
    expect(layout.settled(plain)).toBe(true);

    layout.enter(
      elementOf({
        motion: {
          enter: () => {
            throw new Error("bad hook");
          }
        }
      })
    );

    expect(error).toHaveBeenCalledOnce();
    expect(layout.counters()).toEqual({ nodes: 0, measured: 0, solves: 0 });
    expect(layout.loaded()).toBe(false);
  });
});

// ─── how a finding names an element ───────────────────────────

describe("nameOf", () => {
  it("is the key, or the type when the markup wrote none", async () => {
    const { nameOf } = await import("../../jsx/lint");

    expect(nameOf(elementOf({ key: "claim" }))).toBe("claim");
    expect(nameOf(elementOf({ key: undefined, type: "button" }))).toBe("button");
  });
});

// ─── a hollow style with nothing to hollow ────────────────────

describe("lint of a hollow style", () => {
  // Bug: `hollow` on a style with no nine-slice draws nothing different and nobody is told, or a
  // hollow frame that does name its nine-slice is reported.
  it("names an element that is hollow with no nine-slice, and not one with a nine-slice", async () => {
    const { runLint } = await import("../../jsx/lint");
    const bare = elementOf({ entity: 1, key: "frostBare", type: "stack", style: { hollow: true } });
    const framed = elementOf({
      entity: 2,
      key: "frost",
      type: "stack",
      style: { nineSlice: "glass.frost", hollow: true }
    });
    // No element is tappable and none is a text: the other rules read nothing more.
    const ctx = {
      config: { tapTargetPt: 44 },
      state: {
        jsx: { elements: new Map([bare, framed].map(element => [element.entity, element])) }
      },
      deps: {
        renderer: { viewport: { size: () => ({ scale: 1 }) } },
        world: { ecs: { has: () => false }, projection: { isBuilding: () => false } }
      }
    } as unknown as UiCtx;

    expect(runLint(ctx)).toEqual([
      { rule: "hollow-without-nine-slice", key: "frostBare", detail: "stack" }
    ]);
  });
});

describe("lint of a scene built aside", () => {
  // Bug: `lint()` reports the coming scene before it is on the screen.
  it("reports no element of a root built aside", async () => {
    const { runLint } = await import("../../jsx/lint");
    const ward = elementOf({ entity: 1, key: "wardFrost", type: "stack", style: { hollow: true } });
    const board = elementOf({
      entity: 2,
      root: 20,
      key: "boardFrost",
      type: "stack",
      style: { hollow: true }
    });
    const ctx = {
      config: { tapTargetPt: 44 },
      state: {
        jsx: { elements: new Map([ward, board].map(element => [element.entity, element])) }
      },
      deps: {
        renderer: { viewport: { size: () => ({ scale: 1 }) } },
        world: {
          ecs: { has: () => false },
          projection: { isBuilding: (entity: number): boolean => entity === 20 }
        }
      }
    } as unknown as UiCtx;

    expect(runLint(ctx).map(finding => finding.key)).toEqual(["wardFrost"]);
  });
});

// ─── the component registry ───────────────────────────────────

describe("the component registry", () => {
  it("refuses a second component of the same name", async () => {
    const { createJsxApi } = await import("../../jsx/api");
    const ctx = {
      state: { jsx: createJsxState() },
      log: { warn: vi.fn(), error: vi.fn() },
      deps: {
        world: {
          ecs: { changed: () => [], resource: () => ({}) },
          projection: { layers: () => [] }
        },
        renderer: { viewport: { size: () => ({ scale: 1 }) } },
        time: { wake: () => undefined }
      }
    } as unknown as UiCtx;
    const jsx = createJsxApi(ctx, {
      styles: {
        flagsOf: vi.fn(),
        resolveElement: vi.fn(),
        viewport: vi.fn(),
        useViewport: vi.fn()
      },
      layout: { counters: () => ({ nodes: 0, measured: 0, solves: 0 }) } as never
    } as never);
    const Settings = { name: "Settings", isUiComponent: true } as never;

    jsx.register(Settings);

    expect(() => jsx.register(Settings)).toThrow(
      '[game] Component "Settings" is defined twice.\n  Use one defineComponent() call and import it.'
    );
    expect(jsx.find("nothing")).toBeUndefined();
    expect(jsx.tree().type).toBe("screen");
  });
});

// ─── the layer names the readers sort by ──────────────────────

describe("the layer names of tree, find and the focus", () => {
  it("are read once per layer list the scene set, not on every call", async () => {
    const { createJsxApi } = await import("../../jsx/api");
    const first = [{ name: "board", sort: "none" }];
    const second = [{ name: "ui", sort: "none" }];
    const firstMap = vi.spyOn(first, "map");
    const secondMap = vi.spyOn(second, "map");
    let current = first;
    const ctx = {
      state: { jsx: createJsxState() },
      log: { warn: vi.fn(), error: vi.fn() },
      deps: {
        world: {
          ecs: { changed: () => [], resource: () => ({}) },
          projection: { layers: () => current }
        },
        renderer: { viewport: { size: () => ({ scale: 1 }) } },
        time: { wake: () => undefined }
      }
    } as unknown as UiCtx;
    const jsx = createJsxApi(ctx, {
      styles: {
        flagsOf: vi.fn(),
        resolveElement: vi.fn(),
        viewport: vi.fn(),
        useViewport: vi.fn()
      },
      layout: { counters: () => ({ nodes: 0, measured: 0, solves: 0 }) } as never
    } as never);

    jsx.tree();
    jsx.find("claim");
    jsx.tree();

    expect(firstMap).toHaveBeenCalledOnce();

    current = second;
    jsx.find("claim");
    jsx.tree();

    expect(firstMap).toHaveBeenCalledOnce();
    expect(secondMap).toHaveBeenCalledOnce();
  });
});
