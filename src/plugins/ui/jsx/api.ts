/**
 * @file ui/jsx — the module factory: the three public readers, `fill`, `scroll`, the frame half the
 * lifecycle registers, the keyboard focus and the text fields. Built last, with `styles` and
 * `layout` injected.
 */
import type { KeyInput, RawSample } from "../../input/types";
import { rootPoseOf } from "../../renderer/sync/pose";
import { Text } from "../../text/components";
import type { Time } from "../../time/types";
import type { Entity, LayerSpec } from "../../world/types";
import { rankRoots, topOf } from "../draw";
import type { UiCtx } from "../types";
import { createFields } from "./fields";
import { createFocus, focusRoot } from "./focus";
import { releaseHosted } from "./hosts";
import { runLint } from "./lint";
import { coverPopup, reclaimPopup, releasePopup } from "./popups";
import { createReconciler, type JsxModules } from "./reconcile";
import { applyTap } from "./tap";
import { readTree, sortedRoots } from "./tree";
import type {
  AnyComponentDefinition,
  Element,
  Finding,
  JsxModule,
  PopupLink,
  Root,
  UiNode
} from "./types";

/** The layers of the scene in draw order: their names, their specs, and the name of its HUD layer. */
type SceneLayers = {
  names: readonly string[];
  specs: readonly LayerSpec[];
  hud: string | undefined;
};

/**
 * The layer names of the scene in draw order and its HUD layer (`above: "overlays"`), read again
 * only when the scene set a new layer list: `projection.layers()` answers the same frozen array
 * until then.
 *
 * @param ctx - Domain context of the ui plugin.
 * @returns The reader `tree`, `find` and the focus share.
 */
function sceneLayersOf(ctx: UiCtx): () => SceneLayers {
  let seen: readonly LayerSpec[] | undefined;
  let scene: SceneLayers = { names: [], specs: [], hud: undefined };

  return (): SceneLayers => {
    const layers = ctx.deps.world.projection.layers();

    if (layers !== seen) {
      seen = layers;
      scene = {
        names: layers.map(layer => layer.name),
        specs: layers,
        hud: layers.find(layer => layer.above === "overlays")?.name
      };
    }

    return scene;
  };
}

/**
 * Builds the jsx module.
 *
 * @param ctx - Domain context of the ui plugin.
 * @param modules - The styles and layout modules, injected in that order.
 * @returns The module: `tree`, `find`, `lint`, `fill` and `scroll` reach the game, the rest the
 *   frame.
 */
export function createJsxApi(ctx: UiCtx, modules: JsxModules): JsxModule {
  const state = ctx.state.jsx;
  const sceneLayers = sceneLayersOf(ctx);
  const layerNames = (): readonly string[] => sceneLayers().names;
  // The roots of a scene built aside are not on the screen yet: `tree`, `find` and the focus leave them out.
  const isAside = (entity: Entity): boolean => ctx.deps.world.projection.isBuilding(entity);
  const topRoot = (): Root | undefined => {
    const scene = sceneLayers();

    return focusRoot(state, scene.names, scene.hud, isAside);
  };
  const fields = createFields(ctx, { layout: modules.layout, topRoot });
  const frame = createReconciler(ctx, modules, fields);
  const focus = createFocus(ctx, frame.markPointer, topRoot, fields);
  const resolvedOf = (entity: Entity): string | undefined =>
    ctx.deps.world.ecs.get(entity, Text)?.resolved;
  const shownStyleOf = (entity: Entity): string | undefined =>
    ctx.deps.world.ecs.get(entity, Text)?.style;
  const lookup = (entity: Entity): Element | undefined => state.elements.get(entity);
  const find = (key: string): Entity | undefined => {
    for (const root of sortedRoots(state, layerNames(), isAside)) {
      const entity = state.byKey.get(root.entity)?.get(key);

      if (entity !== undefined && !state.exiting.has(entity)) return entity;
    }

    return undefined;
  };

  return {
    tree: (): UiNode => {
      const ecs = ctx.deps.world.ecs;
      // No root mounted: nothing to number, and the world is not asked.
      const ranking =
        state.roots.size === 0
          ? undefined
          : rankRoots({
              ecs,
              layers: sceneLayers().specs,
              displayOf: entity => ctx.deps.renderer.sync.displayOf(entity),
              isBuilding: isAside
            });

      return readTree(
        state,
        layerNames(),
        resolvedOf,
        slot => rootPoseOf(ecs, slot),
        isAside,
        shownStyleOf,
        modules.layout.stopsOf,
        element => ranking?.ranks.get(topOf(ecs, element))
      );
    },

    find,

    lint: (): readonly Finding[] => runLint(ctx),

    // A live text field takes the text and the quiet focus; any other key is one warning.
    fill: (key: string, value: string): boolean => {
      const entity = find(key);

      if (entity === undefined || !fields.isField(entity)) {
        ctx.log.warn("ui:fill-without-input", { key });

        return false;
      }

      focus.quiet(entity);
      fields.fill(entity, value);

      return true;
    },

    // A placed scroll takes the offset at once. Any other key is one warning: only a scroll
    // carries the motion `scrollTo` moves, and a scroll its first solve has not placed yet has no
    // range to keep the offset in.
    scroll: (key: string, to: number): boolean => {
      const entity = find(key);
      const element = entity === undefined ? undefined : lookup(entity);

      if (element?.scroll === undefined) {
        ctx.log.warn("ui:scroll-without-scroll", { key });

        return false;
      }

      if (!modules.layout.scrollTo(element, to, lookup)) {
        ctx.log.warn("ui:scroll-before-solve", { key });

        return false;
      }

      return true;
    },

    open: fields.open,

    pointer: (sample: RawSample): void => fields.pointer(sample),

    tapped: (entity: Entity): void => focus.tapped(entity),

    reconcile: frame.reconcile,

    // The focus follows the solved rects, and drops when its element or its root left; the text
    // fields draw their parts and lift the edited one above the keyboard.
    solve: (time?: Readonly<Time>): void => {
      frame.solve(time);
      focus.refresh();
      fields.place();
    },

    register: (definition: AnyComponentDefinition): void => {
      if (state.components.has(definition.name)) {
        throw new Error(
          `[game] Component "${definition.name}" is defined twice.\n` +
            "  Use one defineComponent() call and import it."
        );
      }

      state.components.set(definition.name, definition);
    },

    // The instances stay: their identity does not change, so the new view gets their local.
    replace: (definition: AnyComponentDefinition): void => {
      state.components.set(definition.name, definition);
    },

    // A swapped text style keeps its name, so every measured text is measured again. The new
    // epoch patches every element in full, as a swap of anything a description only names needs.
    refreshAll: (): void => {
      state.epoch += 1;

      for (const element of state.elements.values()) modules.layout.markMeasured(element);

      for (const root of state.roots.values()) {
        root.dirty = true;
        root.needsSolve = true;
      }
    },

    mountRoot: frame.mountRoot,

    unmountRoot: frame.unmountRoot,

    reclaimPopup: (component: string, props: object, link: PopupLink): Entity | undefined =>
      reclaimPopup(ctx, state, component, props, link),

    coverPopup: (over: string, coverer: Entity): void => coverPopup(ctx, state, over, coverer),

    releasePopup: (entity: Entity, link: PopupLink): void => releasePopup(ctx, state, entity, link),

    releaseHosted: (): void => releaseHosted(ctx, state),

    applyTap: (entity: Entity): void => applyTap(ctx, entity),

    markPointer: frame.markPointer,

    dropped: frame.dropped,

    queueEnter: frame.queueEnter,

    playEntered: frame.playEntered,

    converged: frame.converged,

    asideBuilt: frame.asideBuilt,

    applyAnchored: frame.applyAnchored,

    checkClips: frame.checkClips,

    key: (input: KeyInput): boolean => focus.key(input),

    blur: focus.blur
  };
}
