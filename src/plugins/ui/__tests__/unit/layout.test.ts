import { describe, expect, it, vi } from "vitest";
import type { ViewportSize } from "../../../renderer/viewport/types";
import { asError } from "../../../time/error";
import { LocalWrite } from "../../components";
import { forgetInstances } from "../../jsx/instances";
import { Fragment, jsx } from "../../jsx/runtime";
import { createJsxState } from "../../jsx/state";
import { applyTap } from "../../jsx/tap";
import type { Element, Instance } from "../../jsx/types";
import { applyStyleToNode } from "../../layout/apply";
import { beginExit } from "../../layout/exit";
import {
  appendChildren,
  createNode,
  detachNode,
  freeNode,
  placeChildren
} from "../../layout/nodes";
import { contentRectOf, solveRoot } from "../../layout/solve";
import { createLayoutState } from "../../layout/state";
import { loadYogaModule } from "../../layout/yoga";
import { createStylesApi } from "../../styles/api";
import type { UiCtx } from "../../types";

/**
 * Builds the smallest element the layout helpers need.
 *
 * @param patch - What to change about it.
 * @returns The element.
 */
function elementOf(patch: Partial<Element> = {}): Element {
  return {
    entity: 1,
    identity: "0|row@0|row",
    type: "row",
    key: "bar",
    parentType: undefined,
    root: 0,
    node: { type: "row", props: {}, children: [] },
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
    rect: { x: 0, y: 0, w: 0, h: 0 },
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
    live: false,
    entered: false,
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

// ─── the two conversions ──────────────────────────────────────

describe("errors", () => {
  it("keeps an Error and wraps anything else", () => {
    const thrown = new Error("boom");

    expect(asError(thrown)).toBe(thrown);
    expect(asError("boom").message).toBe("boom");
  });
});

// ─── the Yoga lifetime before the module is there ─────────────

describe("the node lifetime while Yoga is still loading", () => {
  it("creates nothing and touches nothing", () => {
    const state = createLayoutState();
    const element = elementOf();

    expect(createNode(state, element)).toBeUndefined();
    expect(state.nodes).toBe(0);

    detachNode(state, element);
    freeNode(state, element);
    placeChildren(state, element, [elementOf({ entity: 2 })]);

    expect(state.byEntity.size).toBe(0);
  });

  it("solves nothing without a root node", () => {
    const state = createLayoutState();

    expect(solveRoot(state, elementOf(), { x: 0, y: 0, w: 100, h: 100 }, () => undefined)).toBe(
      false
    );
    expect(state.solves).toBe(0);
  });
});

// ─── exit of an element that never went live ──────────────────

describe("beginExit", () => {
  it("drops the key registration and tags nothing when the element never went live", () => {
    const state = createLayoutState();
    const drop = vi.fn();
    const tag = vi.fn();
    const ctx = { deps: { world: { ecs: { tag } } } } as unknown as UiCtx;

    beginExit(ctx, state, elementOf({ dropKey: drop, live: false }), "change");

    expect(drop).toHaveBeenCalledOnce();
    expect(tag).not.toHaveBeenCalled();
  });
});

/**
 * Builds the context `applyTap` reads, with one element and one stored write.
 *
 * @param element - The element the tap landed on.
 * @param write - What `LocalWrite` holds, or nothing.
 * @param warn - The spy the warning lands in.
 * @returns The context.
 */
function tapCtx(element: Element, write: object | undefined, warn: () => void): UiCtx {
  const state = createJsxState();

  state.elements.set(element.entity, element);

  return {
    state: { jsx: state },
    log: { warn },
    deps: {
      world: { ecs: { get: () => write } },
      time: { wake: () => undefined }
    }
  } as unknown as UiCtx;
}

/**
 * Builds one component instance record.
 *
 * @param identity - The identity it is kept under.
 * @returns The instance.
 */
function instanceOf(identity: string): Instance {
  return { identity, component: "Panel", local: {}, props: {}, dirty: false };
}

// ─── styles before the first viewport ─────────────────────────

describe("the styles module before a frame ran", () => {
  it("resolves against a zero viewport and takes the first one it sees", () => {
    const ctx = {
      config: { tapTargetPt: 44, breakpoints: { tall: 2, wide: 1.5 } },
      state: {
        styles: {
          flags: { portrait: true, landscape: false, tall: false, wide: false },
          viewport: undefined
        }
      }
    } as unknown as UiCtx;
    const styles = createStylesApi(ctx);
    const viewport: ViewportSize = {
      width: 1080,
      height: 1920,
      scale: 1,
      orientation: "portrait",
      safeArea: { top: 7, right: 0, bottom: 0, left: 0 }
    };

    expect(styles.viewport()).toBeUndefined();
    expect(
      styles.resolveElement({ padding: "safeArea.top" }, ctx.state.styles.flags as never)
    ).toEqual({
      padding: 0
    });
    expect(styles.useViewport(viewport)).toBe(true);
    expect(styles.useViewport(viewport)).toBe(false);
    expect(styles.viewport()).toBe(viewport);
  });
});

// ─── a local write with nowhere to go ─────────────────────────

describe("applyTap", () => {
  it("warns when the button stands outside every component", () => {
    const warn = vi.fn();
    const element = elementOf({ type: "button", key: "stray", live: true });

    applyTap(tapCtx(element, { patch: { tab: "video" } }, warn), element.entity);

    expect(warn).toHaveBeenCalledWith("ui:local-write-without-component", { key: "stray" });
  });

  it("does nothing for an unknown entity, a disabled button or a button with no write", () => {
    const warn = vi.fn();
    const element = elementOf({ type: "button", live: true });

    applyTap(tapCtx(element, undefined, warn), element.entity);
    applyTap(tapCtx(element, { patch: {} }, warn), 999);
    applyTap(
      tapCtx(
        elementOf({
          type: "button",
          is: {
            pressed: false,
            hover: false,
            focus: false,
            disabled: true,
            active: false,
            selected: false,
            covered: false
          }
        }),
        { patch: {} },
        warn
      ),
      1
    );

    expect(warn).not.toHaveBeenCalled();
    expect(LocalWrite.componentName).toBe("LocalWrite");
  });
});

// ─── instances of a subtree that left ─────────────────────────

describe("forgetInstances", () => {
  it("drops the instance of the identity and of everything under it", () => {
    const state = createJsxState();

    state.instances.set("0|a|Panel", instanceOf("0|a|Panel"));
    state.instances.set("0|a|Panel|b|Row", instanceOf("0|a|Panel|b|Row"));
    state.instances.set("0|c|Panel", instanceOf("0|c|Panel"));

    forgetInstances(state, "0|a|Panel");

    expect([...state.instances.keys()]).toEqual(["0|c|Panel"]);
  });
});

// ─── a plain function component with several roots ────────────

describe("the runtime with a function that returns many nodes", () => {
  it("lifts the results into the parent", () => {
    const Many = () => [jsx("row", {}), jsx("text", {})];
    const node = jsx("column", { children: jsx(Many, {}) });

    expect(node.children.map(child => child.type)).toEqual(["row", "text"]);
  });

  it("builds a fragment when it is called directly", () => {
    expect(Fragment({ children: ["a", "b"] }).children).toHaveLength(2);
  });
});

// ─── the content box of a slot (spec 16 U3.4) ─────────────────

describe("contentRectOf", () => {
  // Bug: a JSX root laid out in a slot covers the slot's padding.
  it("is the box less the computed padding, in the element's own units", async () => {
    const state = createLayoutState();
    const yoga = await loadYogaModule();
    const slot = elementOf({
      style: { width: 600, height: 300, padding: { top: 20, left: 30, right: 10, bottom: 40 } }
    });

    state.yoga = yoga;
    createNode(state, slot);

    const node = state.byEntity.get(slot.entity);

    if (node !== undefined) applyStyleToNode(yoga, node, slot.style, slot.type, undefined);
    solveRoot(state, slot, { x: 0, y: 0, w: 1080, h: 1920 }, () => undefined);

    expect(contentRectOf(state, slot)).toEqual({ x: 30, y: 20, w: 560, h: 240 });
  });

  it("is the whole box at 0, 0 without a Yoga node", () => {
    const slot = elementOf({ rect: { x: 40, y: 50, w: 600, h: 300 } });

    expect(contentRectOf(createLayoutState(), slot)).toEqual({ x: 0, y: 0, w: 600, h: 300 });
  });
});

// ─── a root solved in a fractional viewport (F116) ────────────

describe("solveRoot in a fractional viewport", () => {
  // Bug: Yoga rounds a root of 874.31 units to 874, so a full-screen fill stops 0.31 units short of the frame and
  // the last device row of the A26 (384 × 832 CSS px at 2.8125) shows the clear colour under it.
  it("lays a full-screen fill over the whole frame on both axes", async () => {
    const state = createLayoutState();
    const yoga = await loadYogaModule();
    const screen = elementOf({ entity: 1, style: { width: "100%", height: "100%" } });
    const ground = elementOf({ entity: 2, style: { width: "100%", height: "100%" } });
    const elements = new Map([
      [1, screen],
      [2, ground]
    ]);

    screen.children = [2];
    state.yoga = yoga;
    createNode(state, screen);
    createNode(state, ground);

    for (const element of [screen, ground]) {
      const node = state.byEntity.get(element.entity);

      if (node !== undefined) applyStyleToNode(yoga, node, element.style, element.type, undefined);
    }

    placeChildren(state, screen, [ground]);
    solveRoot(state, screen, { x: 0, y: 0, w: 403.2, h: 874.309 }, entity => elements.get(entity));

    expect(ground.rect).toEqual({ x: 0, y: 0, w: 404, h: 875 });
  });
});

// ─── F-ERROR-CAUSE: a Yoga call that fails names its call and its elements ─────

/**
 * A layout state with Yoga loaded and the nodes of the elements made, each styled.
 *
 * @param elements - The elements.
 * @returns The state.
 */
async function loaded(...elements: Element[]): Promise<ReturnType<typeof createLayoutState>> {
  const state = createLayoutState();
  const yoga = await loadYogaModule();

  state.yoga = yoga;
  for (const element of elements) {
    const node = createNode(state, element);

    if (node !== undefined) applyStyleToNode(yoga, node, element.style, element.type, undefined);
  }

  return state;
}

describe("a child placed where its node already sits", () => {
  // Bug (iPhone, ui:root-failed on 0.15.264): a key used twice in one list reaches Yoga's insertChild, which aborts
  // the wasm module with a bare "Aborted()", and every later Yoga call fails with errors of its own.
  it("is refused before Yoga with both elements named, and Yoga still lays out after", async () => {
    const list = elementOf({ entity: 1, type: "column", key: "list", style: { width: 100 } });
    const row = elementOf({ entity: 2, key: "merges100", style: { height: 30 } });
    const state = await loaded(list, row);

    list.children = [row.entity];
    expect(() => placeChildren(state, list, [row, row])).toThrow(
      '[game] Yoga insertChild refused <row key="merges100"> in <column key="list">: its node already sits in a ' +
        "parent.\n  Give each child of one list its own key, and each entity one parent."
    );
    expect(state.aborted).toBeUndefined();

    placeChildren(state, list, [row]);
    solveRoot(state, list, { x: 0, y: 0, w: 100, h: 100 }, entity =>
      entity === 2 ? row : undefined
    );

    expect(row.rect).toEqual({ x: 0, y: 0, w: 100, h: 30 });
  });

  // Bug: a removal path that forgets the placement makes the check refuse a node that sits in no parent.
  it("is not refused once its first parent was freed", async () => {
    const first = elementOf({ entity: 1, type: "column", key: "first" });
    const second = elementOf({ entity: 2, type: "column", key: "second" });
    const row = elementOf({ entity: 3 });
    const state = await loaded(first, second, row);

    placeChildren(state, first, [row]);
    freeNode(state, first);
    placeChildren(state, second, [row]);

    expect(state.byEntity.get(second.entity)?.getChildCount()).toBe(1);
  });

  // Bug: a placement the check does not know of aborts Yoga, and the log holds only "Aborted()".
  it("that reaches Yoga is wrapped with the call and the elements, and the next Yoga error names that abort", async () => {
    const list = elementOf({ entity: 1, type: "column", key: "list" });
    const row = elementOf({ entity: 2, key: "dup" });
    const state = await loaded(list, row);
    // An append to a parent with no record of its children does not record them either: the check cannot see it.
    const thrown = captured(() => appendChildren(state, list, [row, row]));

    // Yoga's own words after "Aborted()" belong to its build, not to this test.
    expect(thrown?.message).toMatch(
      /^\[game\] Yoga insertChild failed for <row key="dup"> in <column key="list">: Aborted\(\).*\.\n {2}Its cause is what Yoga threw; check the style and the measure of that element\.$/
    );
    expect(thrown?.cause).toBeInstanceOf(WebAssembly.RuntimeError);
    // The next failure points at the first abort.
    expect(captured(() => appendChildren(state, list, [row]))?.message).toMatch(
      /^\[game\] Yoga insertChild failed for <row key="dup"> in <column key="list">: .+\.\n {2}Yoga aborted before, in insertChild of <row key="dup"> in <column key="list">: the module may be broken after an abort, so fix that one first\.$/
    );
  });
});

describe("a solve whose Yoga call throws", () => {
  // Bug: a measure that throws inside calculateLayout reaches ui:root-failed without the call or the root element.
  it("names calculateLayout and the root, keeps the error as the cause, and marks no abort", async () => {
    const list = elementOf({ entity: 1, type: "column", key: "list" });
    const label = elementOf({ entity: 2, type: "text", key: "label" });
    const state = await loaded(list, label);
    const broken = new Error("measure broke");

    // A leaf whose height Yoga asks for: its measure throws.
    state.byEntity.get(label.entity)?.setMeasureFunc(() => {
      throw broken;
    });
    placeChildren(state, list, [label]);
    const thrown = captured(() =>
      solveRoot(state, list, { x: 0, y: 0, w: 100, h: 100 }, () => undefined)
    );

    expect(thrown?.message).toBe(
      '[game] Yoga calculateLayout failed for <column key="list">: measure broke.\n' +
        "  Its cause is what Yoga threw; check the style and the measure of that element."
    );
    expect(thrown?.cause).toBe(broken);
    expect(state.aborted).toBeUndefined();
  });
});

describe("a node freed for good whose Yoga free throws", () => {
  // Bug: a failing free reaches the log as Yoga's bare words, with no element named.
  it("names free and the element, with what Yoga threw as the cause", async () => {
    const row = elementOf({ entity: 1, key: "gone" });
    const state = await loaded(row);
    const node = state.byEntity.get(row.entity);
    const broken = new Error("free broke");

    if (node === undefined) throw new Error("no node");
    // A node with no kept record is freed for good, not put aside.
    state.kept.delete(node);
    node.free = () => {
      throw broken;
    };
    const thrown = captured(() => freeNode(state, row));

    expect(thrown?.message).toBe(
      '[game] Yoga free failed for <row key="gone">: free broke.\n' +
        "  Its cause is what Yoga threw; check the style and the measure of that element."
    );
    expect(thrown?.cause).toBe(broken);
  });
});

/**
 * Runs a call that should throw and hands back what it threw.
 *
 * @param call - The call.
 * @returns The error, or `undefined` when it did not throw.
 */
function captured(call: () => unknown): Error | undefined {
  try {
    call();
  } catch (error) {
    return asError(error);
  }

  return undefined;
}
