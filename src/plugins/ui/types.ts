/**
 * @file ui plugin — shared types of the plugin and its three modules: the config, the composed
 * state, the domain context and the public API the game calls.
 */
import type { Log } from "@moku-labs/common/browser";
import type { PluginCtx } from "@moku-labs/core";
import type { Events as GlobalEvents, Require } from "../../config";
import type { AnimApi } from "../anim/types";
import type { Api as DebugApi } from "../debug/types";
import type { Api as FlowApi } from "../flow/types";
import type { I18nApi } from "../i18n/types";
import type { InputApi } from "../input/types";
import type { Api as RendererApi } from "../renderer/types";
import type { TextApi } from "../text/types";
import type { Api as TimeApi } from "../time/types";
import type { AnchorTarget } from "../world/projection/types";
import type { Entity, Api as WorldApi } from "../world/types";
import type { Finding, JsxState, UiNode } from "./jsx/types";
import type { LayoutState } from "./layout/types";
import type { StylesState } from "./styles/types";

/**
 * The look of the keyboard focus ring: a dashed ring with a solid halo under it, drawn around the
 * focused control. Colours are `0xRRGGBB`, lengths reference units.
 *
 * @example
 * ```ts
 * // A dashed ink ring with a cream halo, 9 u outside the control.
 * const ring: FocusRing = {
 *   stroke: 0x3a2212, strokeWidth: 4, dash: 10, offset: 9, halo: 0xfff3d6, haloWidth: 12
 * };
 * ```
 */
export type FocusRing = {
  /** The colour of the dashed ring. */
  stroke: number;
  /** The stroke width of the dashed ring. */
  strokeWidth: number;
  /** The dash length of the ring, with gaps of half a dash; 0 draws it solid. */
  dash: number;
  /** How far outside the control's rect the ring runs, on every side. */
  offset: number;
  /** The colour of the solid halo drawn under the ring. */
  halo: number;
  /** The stroke width of the halo, centred on the same path as the ring. */
  haloWidth: number;
};

/**
 * The look of a text field while it is edited: the caret, the selection box and the IME
 * underline. Colours are `0xRRGGBB`, lengths reference units, `keyboardMargin` CSS px. The caret
 * does not blink.
 *
 * @example
 * ```ts
 * // A thick ink caret, a pale blue selection, the field 16 px above the keyboard.
 * const look: TextInputLook = {
 *   caretWidth: 3, caret: 0x3a2212, selection: 0x3390ff, selectionAlpha: 0.35,
 *   composingUnderline: 3, keyboardMargin: 16
 * };
 * ```
 */
export type TextInputLook = {
  /** The width of the caret. */
  caretWidth: number;
  /** The colour of the caret and of the underline under an IME composing range. */
  caret: number;
  /** The colour of the selection box. */
  selection: number;
  /** The alpha of the selection box. */
  selectionAlpha: number;
  /** The height of the underline under an IME composing range. */
  composingUnderline: number;
  /** How far above the keyboard the bottom of the edited field is lifted, in CSS px. */
  keyboardMargin: number;
};

/**
 * ui plugin config.
 *
 * @example
 * ```ts
 * createApp({ pluginConfigs: { ui: { tapTargetPt: 48, breakpoints: { tall: 2, wide: 1.5 } } } });
 * // A game with a white focus ring on a dark board.
 * createApp({
 *   pluginConfigs: {
 *     ui: {
 *       focusRing: {
 *         stroke: 0xffffff, strokeWidth: 4, dash: 10, offset: 9, halo: 0x000000, haloWidth: 12
 *       }
 *     }
 *   }
 * });
 * // A game whose text fields have an ink caret.
 * createApp({
 *   pluginConfigs: {
 *     ui: {
 *       textInput: {
 *         caretWidth: 3, caret: 0x3a2212, selection: 0x3390ff, selectionAlpha: 0.35,
 *         composingUnderline: 3, keyboardMargin: 16
 *       }
 *     }
 *   }
 * });
 * ```
 */
export type Config = {
  /** Smallest tap target `lint()` accepts, in CSS px (points). */
  tapTargetPt: number;
  /** `when` flags: `tall` when height / width is at least `tall`, `wide` the other way round. */
  breakpoints: { tall: number; wide: number };
  /**
   * The ring drawn around the control the keyboard focused. Shallow merge: a game that sets
   * `focusRing` gives all six fields.
   */
  focusRing: FocusRing;
  /**
   * The caret, the selection and the IME underline of a text field. Shallow merge: a game that
   * sets `textInput` gives all six fields.
   */
  textInput: TextInputLook;
};

/**
 * ui plugin state: one branch per module.
 */
export type State = { jsx: JsxState; styles: StylesState; layout: LayoutState };

/**
 * Resolved dependency APIs. `anim` is here for the dev hot swap, which replaces animations; the
 * motions of `ui` reach `anim` through the tween driver behind every `ViewHandle`.
 */
export type Deps = {
  anim: AnimApi;
  debug: DebugApi;
  time: TimeApi;
  flow: FlowApi;
  world: WorldApi;
  renderer: RendererApi;
  input: InputApi;
  i18n: I18nApi;
  text: TextApi;
};

/**
 * What the kernel context offers before the deps are attached.
 *
 * `ui` owns no event of its own; `emit` sends the global `ui:hot-swap` of the dev hot swap.
 */
export type KernelSlice = PluginCtx<Config, State, GlobalEvents> & {
  readonly global: object;
  readonly log: Log.LogApi;
  readonly require: Require;
};

/**
 * Domain context shared by the three modules: the kernel slice plus the resolved deps.
 */
export type UiCtx = KernelSlice & { readonly deps: Deps };

/**
 * ui plugin API, `app.ui`. The screen is one more projection, so three members read it the way a
 * test reads the board: a snapshot, a key lookup and a list of findings; the fourth types into a
 * text field, the fifth scrolls a `scroll`, the sixth measures where a view or an element is drawn.
 *
 * @example
 * ```ts
 * // A headless scenario taps the claim button of the reward popup.
 * app.ui.tree().type; // "row", the root element of the HUD
 * app.input.tap(app.ui.find("claim") ?? 0);
 * app.ui.lint(); // []
 * ```
 */
export type UiApi = {
  /**
   * The live screen as plain data: every root in layer order, every element in child order, with
   * its rect in root coordinates, its resolved style and its seven state flags. A rect is natural:
   * under a `fit: "contain"` element it is the rect before that scale, and the fitted element
   * adds `fitScale`. A windowed scroll adds `window`, and its content lists the live rows only.
   * Works headless.
   *
   * @returns The root node; several roots come back under one `screen` node.
   * @example
   * ```ts
   * // On an iPhone SE the 970 u board is drawn smaller to fit the slot between the bars.
   * const screen = app.ui.tree();
   * screen.children.map(child => child.key); // ["fitTop", "slot", "fitBottom"]
   * const board = screen.children[1]?.children[0];
   * board?.rect.w; // 970, the natural width
   * board?.fitScale; // 0.805, the 781 u the slot leaves over 970 u
   * ```
   */
  tree(): UiNode;

  /**
   * The entity of a keyed element, so a test can tap it and `anim` can aim at it. Popup roots
   * come first, then the projection roots in layer order.
   *
   * @param key - The `key` prop of the element.
   * @returns The entity, or `undefined` for an unknown or exiting element.
   * @example
   * ```ts
   * // A headless scenario answers the gate through the button of the popup.
   * app.input.tap(app.ui.find("claim") ?? 0); // true
   * app.ui.find("nothing"); // undefined
   * ```
   */
  find(key: string): Entity | undefined;

  /**
   * Reads the live screen against the six rules: a tap target under `tapTargetPt` at the size
   * it is drawn (a `fit: "contain"` on it or above it shrinks it), a text that does not fit its
   * box in some registered locale, an absolute element with no `reason`, a clipping element
   * (`scroll`, `overflow: "hidden"`) whose style names a nine-slice it never draws, a style that
   * is `hollow` with no nine-slice to hollow, and a root element whose style sets a `zIndex` it
   * ignores. Never throws; empty when nothing is mounted.
   *
   * @returns One finding per rule and element.
   * @example
   * ```ts
   * // A game test keeps the board honest on an iPhone SE: a 140 u cell in the 0.8 slot.
   * app.ui.lint(); // [{ rule: "tap-target", key: "cell", detail: "39 x 39 pt" }]
   * // A list styled with a nine-slice: the clip keeps it from drawing.
   * app.ui.lint(); // [{ rule: "nine-slice-clipped", key: "orders", detail: "scroll" }]
   * // A frame made hollow before its nine-slice was named: there is no rim to draw.
   * app.ui.lint(); // [{ rule: "hollow-without-nine-slice", key: "memFrost", detail: "stack" }]
   * // A screen root that asks to be drawn over the others: the layer decides that.
   * app.ui.lint(); // [{ rule: "z-index-on-root", key: "board", detail: "zIndex 2" }]
   * ```
   */
  lint(): readonly Finding[];

  /**
   * Types into a text field the way a player does, for a headless test or an agent: the field
   * becomes the one being edited, `value` cut to its `maxLength` is written into it, and the
   * local field it names is written, so the component re-renders on the next frame. Nothing
   * reaches the gate: Enter submits.
   *
   * @param key - The `key` prop of the `input` element.
   * @param value - The text to type.
   * @returns True when the field took the text; false with one warning when no live `input` has
   *   the key.
   * @example
   * ```ts
   * // A headless test renames the player through the Rename popup.
   * app.ui.fill("nameField", "Alex"); // true
   * app.time.step(16);
   * app.input.pressKey("Enter"); // true: the gate took { intent: "save", payload: { name: "Alex" } }
   * app.ui.fill("nothing", "Alex"); // false, with the warning "ui:fill-without-input"
   * ```
   */
  fill(key: string, value: string): boolean;

  /**
   * Scrolls a `scroll` element to an offset from its start, at once: the offset is kept inside 0
   * to `max`, a fling, a glide or a spring stops, a pull past a soft end is dropped, and
   * `ScrollState` reads the new offset with `moving: false, over: 0`. A finger's fling or spring it
   * stops counts no rest: `rests` stays as it was. A finger that holds the scroll goes on from there.
   * Works headless, for a test, an agent or a visual test (the `game.scroll` command, the step
   * `{ scroll: { key, to } }`).
   *
   * @param key - The `key` prop of the `scroll` element.
   * @param to - How far from the start, in reference units. `NaN` leaves the scroll where it is.
   * @returns True when a live scroll took it. False in two cases, each with one warning `{ key }`:
   *   `ui:scroll-without-scroll` when no live `scroll` has the key, and `ui:scroll-before-solve`
   *   when the `scroll` came in this frame and its first solve has not placed it yet: call it
   *   again after the frame.
   * @example
   * ```ts
   * // A test shows the order strip on its events: the strip is 306 u over a 696 u track.
   * app.ui.scroll("strip", 0); // true
   * app.world.ecs.get(app.ui.find("strip") ?? 0, ScrollState);
   * // { offset: 0, max: 390, moving: false, over: 0, rests: 0 }
   * app.ui.scroll("strip", 999); // true: it stands on the end, offset 390
   * app.ui.scroll("nothing", 0); // false, with the warning "ui:scroll-without-scroll"
   * ```
   */
  scroll(key: string, to: number): boolean;

  /**
   * Where a target is drawn, in screen reference units: the rect an `<anchor>` sits on. A ui
   * element's layout box, a nine-slice's panel, a shape's rectangle or a sprite's box, through its
   * root pose, so a fit, a slot, a scroll's offset and the motion of an ancestor move it; the
   * rotation is left out. A list gives the bounding rect of its shown targets. A target of no area
   * (an empty element, a width or a height of 0) answers its point, `{ x, y, w: 0, h: 0 }`. Not
   * shown: the key names no entity, or one leaving, built aside or drawn at alpha 0 (an image laid
   * out at no size is drawn at alpha 0), or a world sprite of no width or height, which the
   * renderer draws at its texture's size. Works in every build and headless; every call answers a
   * new object.
   *
   * @param target - A view or an element by projection and key, or a list of them.
   * @returns The rect, or `undefined` when no target is shown.
   * @example
   * ```ts
   * // The tutorial puts its hint beside the first seat of the board's order strip.
   * app.ui.rectOf({ projection: "board.strip", key: "seat0" }); // { x: 40, y: 1500, w: 116, h: 120 }
   * // The seat and the cell of the board fitted to 0.5: the rect around both.
   * app.ui.rectOf([
   *   { projection: "board.strip", key: "seat0" },
   *   { projection: "board.strip", key: "cell" }
   * ]); // { x: 40, y: 250, w: 680, h: 1370 }
   * app.ui.rectOf({ projection: "board.strip", key: "nowhere" }); // undefined
   * // An empty element of no area, the spot a card lands on: its point.
   * app.ui.rectOf({ projection: "point.board", key: "dot" }); // { x: 300, y: 400, w: 0, h: 0 }
   * ```
   */
  rectOf(
    target: AnchorTarget | readonly AnchorTarget[]
  ): Readonly<{ x: number; y: number; w: number; h: number }> | undefined;
};

export type { AnchorTarget } from "../world/projection/types";
export type { ElementChange, ElementMotion, Finding, UiNode } from "./jsx/types";
