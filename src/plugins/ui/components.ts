/**
 * @file ui plugin — the components `ui` owns, the `popup` effect descriptor and the binder
 * `defineGame` spreads. Pure: no ctx, no state, no Pixi. Made with the `component()` helper of
 * `world`, so nothing has to be registered.
 */
import type { Descriptor } from "../flow/fx/types";
import type { Answered } from "../flow/gate/types";
import type { Json } from "../model/types";
import { component, resource, tag } from "../world/ecs/define";
import { defineComponent } from "./jsx/component";
import type { IntrinsicElementsFor } from "./jsx/intrinsics";
import type { PopupComponent } from "./jsx/types";
import { defineStyle } from "./styles/define";
import { defineTokens } from "./styles/tokens";
import type { Style, TextTagStyle } from "./styles/types";

/**
 * The rect of a ui element in root coordinates, in reference units. Its `x` and `y` are the rest
 * pose of the `Transform` of that entity, so a motion never fights the layout.
 *
 * @example
 * ```ts
 * const value: BoxValue = { x: 0, y: 0, w: 1080, h: 96 };
 * ```
 */
export type BoxValue = { x: number; y: number; w: number; h: number };

/**
 * What a button with `local` writes into the local state of its nearest component instance.
 *
 * @example
 * ```ts
 * const value: LocalWriteValue = { patch: { tab: "audio" } };
 * ```
 */
export type LocalWriteValue = { patch: Record<string, unknown> };

/**
 * The scroll state of a container. Internal: the engine writes it, a game never does.
 */
export type ScrollValue = { axis: string; offset: number; min: number };

/**
 * Where a scroll container stands, as a game reads it: how far it is scrolled from the start,
 * the largest offset it can reach, both in whole reference units, whether it moves now (the
 * finger holds it, or it flings, glides or springs back), how far a soft end is pulled past
 * (`over`, F299), and how many times a motion the finger started came to rest (`rests`, F300).
 * `offset` runs from 0 to `max`.
 *
 * @example
 * ```ts
 * // The order strip of the board, 306 u wide over a 696 u track, opened on the orders.
 * const value: ScrollStateValue = { offset: 318, max: 390, moving: false, over: 0, rests: 0 };
 * ```
 */
export type ScrollStateValue = {
  offset: number;
  max: number;
  moving: boolean;
  /**
   * How far the content is pulled past a soft end, in whole reference units: negative before the
   * start, positive past the end, 0 inside the range and at rest, never `-0`. Only a scroll
   * without `snap`, with `max` above 0 and without `edges="hard"` has soft ends; any other stays 0.
   * While the finger holds it past an end it follows the rubber band `(1 − 1/(d·0.55/w + 1))·w` of
   * the finger's distance `d` past it, `w` the window; let go, it springs back to 0. Left out reads
   * as 0; `ui` always writes it.
   *
   * @example
   * ```ts
   * // The order strip without snap: a 306 u window over a 696 u track, the finger 100 u past the end.
   * app.world.ecs.get(app.ui.find("strip") ?? 0, ScrollState);
   * // { offset: 390, max: 390, moving: true, over: 47, rests: 0 }
   * // about 360 ms after a still release: { offset: 390, max: 390, moving: false, over: 0, rests: 1 }
   * ```
   */
  over?: number;
  /**
   * How many times a scroll motion a finger started came to rest (F300): 0 on a new scroll, one more
   * per gesture, in the frame `moving` turns false. A motion is the finger's when the finger moved
   * the drawn content half a unit or more from where the press began, or caught the scroll moving (a fling, a glide or a
   * spring); a drag and a still release, a fling, a spring back from a soft end, a `snap` glide and
   * a lock that lets the finger go each count once, when they rest. A glide or `jump` to an `offset`
   * prop or a new `aim`, `app.ui.scroll`, a clamp to a shorter track and a still tap count nothing,
   * and a finger motion the game takes over counts nothing either. A game compares it with the count
   * it saw last, so no rest is lost however seldom it reads. Left out reads as 0; `ui` always
   * writes it.
   *
   * @example
   * ```ts
   * // The order strip without snap, opened on 318: the finger drags it 50 u on and lifts still.
   * app.world.ecs.get(app.ui.find("strip") ?? 0, ScrollState);
   * // { offset: 368, max: 390, moving: false, over: 0, rests: 1 }
   * ```
   */
  rests?: number;
};

/**
 * Who owns every entity `ui` spawns. The projection module checks it before it hands out a view
 * handle, so only `ui` may move a ui element.
 */
export const UI_OWNER = { kind: "plugin", name: "ui" } as const;

/** Fresh defaults for the patch, so no two buttons share one object. */
const localWriteDefaults: LocalWriteValue = { patch: {} };

/**
 * The rect of a ui element in root coordinates. Written by the solve, read by `tree()`, `lint()`
 * and the hit test of `guide`.
 */
export const Box = /*#__PURE__*/ component("Box", { x: 0, y: 0, w: 0, h: 0 });

/**
 * On a button that writes local state instead of naming an intent. `input.onTap` reports the tap
 * and `ui` merges the patch into the nearest component instance.
 */
export const LocalWrite = /*#__PURE__*/ component("LocalWrite", localWriteDefaults);

/**
 * On a scroll container. Internal to `ui`: not exported from the package root.
 */
export const Scroll = /*#__PURE__*/ component("Scroll", { axis: "y", offset: 0, min: 0 });

/**
 * On every scroll container: where it stands, whether it moves and how many finger motions
 * rested, for a game system and the read door. `ui` writes it in a frame where the offset, `max`,
 * `over` or `moving` changed, and once more with `moving: false` when it stops, `rests` one more in that
 * write when the finger started the motion; a game reads it and never writes it.
 *
 * @example
 * ```ts
 * // A board system dims the events of the order strip while it rests on the orders.
 * export const stripMist = system({
 *   name: "board.stripMist",
 *   phase: "animate",
 *   query: [ScrollState, OrderStrip],
 *   run: entities => {
 *     for (const [entity, scroll] of entities) {
 *       // scroll: { offset: 318, max: 390, moving: false, over: 0, rests: 0 }
 *     }
 *   }
 * });
 * ```
 */
export const ScrollState = /*#__PURE__*/ component("ScrollState", {
  offset: 0,
  max: 0,
  moving: false,
  over: 0,
  rests: 0
});

/**
 * On the root entity of a popup kept beneath another popup (`popup(..., { over })`). Internal to
 * `ui`: not exported from the package root. Every element of that root resolves `is.covered`.
 */
export const Covered = /*#__PURE__*/ tag("Covered");

/**
 * On a button with the `escape` prop: the control the Escape key taps while its root is the top
 * one, meant for the close button or the backdrop of a dismissable popup. Internal to `ui`: the
 * game writes the prop, never the tag.
 */
export const Escapable = /*#__PURE__*/ tag("Escapable");

/**
 * On the view a player taps five times within three seconds to open the editor's overlay on a debug build: the
 * version line of the settings, usually. One helper on top of `app.debug.overlay.open()`; a game that wants another
 * gesture calls that itself. The view must take a press (a `button`, or any element with `Touchable`); a `button`
 * that names no intent is the plain choice. Without the agent flag the tag does nothing.
 *
 * @example
 * ```tsx
 * // The version line of the settings sheet. Five taps open the overlay of `moku-game build --debug` on the phone.
 * <button key="versionLine" style={versionLineStyle} components={[DebugTrigger()]}>
 *   <text key="version" style="settings.version" content={tr("settings.version", { version: "1.4.0" })} />
 * </button>
 * ```
 */
export const DebugTrigger = /*#__PURE__*/ tag("DebugTrigger");

/**
 * What the acceptance cases of the spikes count. Internal to `ui`: the numbers are written once
 * per frame step and read by the tests through `world.ecs.resource`, never by a game.
 * `windowRenders` counts the re-renders of a windowed list its range made.
 *
 * @example
 * ```ts
 * const value: UiCountersValue = {
 *   solves: 1, nodes: 12, measured: 1, reconciles: 3, windowRenders: 0, styled: 12, written: 0
 * };
 * ```
 */
export type UiCountersValue = {
  solves: number;
  nodes: number;
  measured: number;
  reconciles: number;
  windowRenders: number;

  /**
   * The style passes since the start: one for every element whose style `ui` resolved, at its
   * mount and again when its `style`, its state flags or the viewport changed, or
   * whose style it wrote onto its layout node again. An element whose description says what it
   * said adds none.
   *
   * @example
   * ```ts
   * // A HUD of 12 elements, every style written inline. A commit raises a field it does not draw.
   * const counters = app.world.ecs.resource(UiCounters);
   * const before = counters.styled; // 12: one per element, from the mount
   * app.time.step(16); // the frame of that commit: the view ran, the description says the same
   * counters.styled - before; // 0
   * ```
   */
  styled: number;

  /**
   * The write passes since the start: one each time `ui` wrote the visual, the input and the
   * extra components of a live element again. The mount is not counted. An element whose
   * description says what it said adds none, and no component of it is marked changed.
   *
   * @example
   * ```ts
   * // The same HUD. A commit raises the coins its counter shows: `components` of one text changed.
   * const counters = app.world.ecs.resource(UiCounters);
   * const before = counters.written;
   * app.time.step(16); // the frame of that commit
   * counters.written - before; // 1: the counter text, and none of the other 11 elements
   * ```
   */
  written: number;
};

/**
 * The three Yoga counters, the reconcile count of the frame, the range re-renders of the windowed
 * lists, and the style and write passes of the reconcile. Written by the two systems of `ui`, read
 * by the acceptance tests. Not part of `app.ui`.
 */
export const UiCounters = /*#__PURE__*/ resource("UiCounters", {
  solves: 0,
  nodes: 0,
  measured: 0,
  reconciles: 0,
  windowRenders: 0,
  styled: 0,
  written: 0
});

/**
 * Builds the effect a node awaits to show a popup. The gate opens for the outcomes of the
 * component, so the node resolves with the intent one of its buttons answered, its payload, and
 * `at`: the clock moment the answer arrived, in game ms. `over` names the
 * component of a popup that stays mounted beneath this one, drawn covered, until this one is gone.
 *
 * @param component - A component declared with `outcomes`.
 * @param props - What its view is called with.
 * @param options - How the popup stands to the others.
 * @param options.over - The component name of the popup kept beneath this one.
 * @returns The descriptor `fx()` takes.
 * @example
 * ```ts
 * const Reward = defineComponent("Reward", {
 *   outcomes: { claim: {} },
 *   view: () => ({ type: "panel", props: {}, children: [] })
 * });
 * popup(Reward, { gold: 5 });
 * // { kind: "popup", payload: { component: "Reward", props: { gold: 5 } }, answers: ["claim"] }
 * // The player claims 5 s after the popup opened at 60000.
 * await fx(popup(Reward, { gold: 5 })); // Answered<"claim">: { intent: "claim", at: 65000 }
 * ```
 * @example
 * ```ts
 * // The settings node asks before a reset; the settings stay beneath, covered.
 * const Confirm = defineComponent("Confirm", {
 *   outcomes: { reset: {}, cancel: {} },
 *   view: () => ({ type: "panel", props: {}, children: [] })
 * });
 * popup(Confirm, {}, { over: "Settings" });
 * // { kind: "popup", payload: { component: "Confirm", props: {}, over: "Settings" },
 * //   answers: ["reset", "cancel"] }
 * ```
 */
export function popup<
  Properties extends object,
  Local extends object,
  Outcomes extends Record<string, unknown>
>(
  component: PopupComponent<Properties, Local, Outcomes>,
  props: Properties,
  options?: { over?: string }
): Descriptor<Answered<keyof Outcomes & string>> {
  const over = options?.over;
  const payload =
    over === undefined
      ? { component: component.name, props: props as Json }
      : { component: component.name, props: props as Json, over };

  return { kind: "popup", payload, answers: Object.keys(component.outcomes) };
}

/**
 * The ui helpers bound to one game's asset keys, text style keys and message keys. `defineStyle`
 * takes a nine-slice of the game's asset keys only. `intrinsics` carries no value: it is the type
 * of the tags this game writes its screens with.
 *
 * @example
 * ```ts
 * const kit: UiKit<"ui.coin", "digits", "hud.coins"> = uiFor<"ui.coin", "digits", "hud.coins">();
 * kit.defineTokens({ space: { md: 16 } }).space.md; // 16
 * ```
 */
export type UiKit<Asset extends string, TextStyleKey extends string, StringKey extends string> = {
  defineComponent: typeof defineComponent;
  defineStyle: <const Given extends Style<Asset> | TextTagStyle<Asset, TextStyleKey>>(
    style: Given
  ) => Readonly<Given>;
  defineTokens: typeof defineTokens;
  popup: <
    Properties extends object,
    Local extends object,
    Outcomes extends Record<string, unknown>
  >(
    component: PopupComponent<Properties, Local, Outcomes>,
    props: Properties,
    options?: { over?: string }
  ) => Descriptor<Answered<keyof Outcomes & string>>;
  intrinsics: IntrinsicElementsFor<Asset, TextStyleKey, StringKey>;
};

/**
 * Binds the four ui helpers to one game. Type-only: the same four functions, plus the intrinsic
 * table this game's tags are checked against.
 *
 * @returns The helpers and the intrinsic type carrier.
 * @example
 * ```ts
 * const { defineStyle } = uiFor<"ui.coin", "digits", "hud.coins">();
 * defineStyle({ gap: 8 }).gap; // 8
 * ```
 */
export function uiFor<
  Asset extends string,
  TextStyleKey extends string,
  StringKey extends string
>(): UiKit<Asset, TextStyleKey, StringKey> {
  return {
    defineComponent,
    defineStyle,
    defineTokens,
    popup,
    intrinsics: {} as IntrinsicElementsFor<Asset, TextStyleKey, StringKey>
  };
}

export type { ComponentDefinition } from "./jsx/types";
