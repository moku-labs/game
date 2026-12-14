/* eslint-disable unicorn/prevent-abbreviations -- "props" is the JSX word for the attributes of a tag; another name would hide the contract. */
/**
 * @file ui/jsx — type definitions: the description node the runtime builds, what
 * `defineComponent` returns, the records the reconcile keeps and the module shape.
 */

import type { Hint } from "../../flow/types";
import type { Message } from "../../i18n/types";
import type { KeyInput, RawSample } from "../../input/types";
import type { Json } from "../../model/types";
import type { TransformValue } from "../../renderer/components";
import type { AxisPose } from "../../renderer/sync/types";
import type { Time } from "../../time/types";
import type {
  AnchorTarget,
  ChangeHook,
  Motion,
  MotionHandle,
  ProjectionMotion,
  ViewHandle
} from "../../world/projection/types";
import type { AnyComponentValue, ComponentType, Entity, MotionCause } from "../../world/types";
import type { BoxValue } from "../components";
import type { MotionSpan } from "../layout/types";
import type { IsFlags, ResolvedStyle, Style } from "../styles/types";
import type { UiCtx } from "../types";
import type { ElementComponents } from "./intrinsics";

/**
 * One node of an element description, as the JSX runtime builds it. `key` is the third argument
 * of `jsx`, never a member of `props`.
 *
 * @example
 * ```ts
 * const node: DescriptionNode = { type: "row", key: "tabs", props: {}, children: [] };
 * ```
 */
export type DescriptionNode = {
  type: string;
  key?: string;
  props: Record<string, unknown>;
  children: DescriptionNode[];
};

/**
 * What may sit between the tags of a node before `flatten` is done with it: nodes, arrays,
 * strings, numbers and the three values that drop.
 *
 * @example
 * ```ts
 * const child: JsxChild = "5 coins";
 * ```
 */
export type JsxChild =
  | DescriptionNode
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly JsxChild[];

/**
 * One `change` hook of a ui element: its handle, the value before and the value after.
 *
 * @example
 * ```ts
 * const moved: ElementChange<BoxValue> = (view, previous, next) =>
 *   next.y > previous.y ? view.toRest(Transform, { ms: 200 }) : undefined;
 * ```
 */
export type ElementChange<Value> = (
  view: ViewHandle<unknown>,
  previous: Value,
  next: Value,
  hint?: Hint
) => Motion;

/**
 * The motion hooks of one element: the hook triple of `world.projection`, which `defineMotion`
 * of `anim` returns. `ui` plays the `change` hooks of `Box` (the rects), of `Transform` (the rest
 * poses), of the visual the element is drawn with (`Shape`, `Sprite`, `NineSlice` or `Text`: its
 * values before and after, when a render or a restyle moves a number of it) and of every extra
 * component of the `components` prop (its values before and after). A hook for any other
 * component name is accepted, so every `defineMotion` result fits; `ui` never plays it, and a dev
 * build names it once (`ui:change-never-plays`). Every hook gets the hint routed to the element's
 * key in that frame step. `settle` plays when a drag lets a `Draggable` element go, with
 * `["Transform"]`; without it the element takes its rest `Transform` over the world's `settleMs`.
 *
 * @example
 * ```ts
 * // An order card that grows into its ready pose sways once on the way.
 * const cardMotion: ElementMotion = {
 *   change: {
 *     Transform: (view, previous, next) =>
 *       next.scale > previous.scale
 *         ? view.all([
 *             view.toRest(Transform, { ms: 240 }),
 *             view.tween(Transform, { rotation: 0.12 }, { ms: 520, additive: true })
 *           ])
 *         : view.toRest(Transform, { ms: 240 })
 *   }
 * };
 * ```
 */
export type ElementMotion = Omit<ProjectionMotion<unknown>, "change"> & {
  readonly change?: {
    readonly [component: string]: ChangeHook<never>;
    Box?(view: ViewHandle<unknown>, previous: BoxValue, next: BoxValue, hint?: Hint): Motion;
    Transform?(
      view: ViewHandle<unknown>,
      previous: TransformValue,
      next: TransformValue,
      hint?: Hint
    ): Motion;
  };
};

/**
 * What a game hands `defineComponent`: the local state one instance starts with, the outcomes a
 * popup of it resolves with, and the view that runs at every reconcile.
 *
 * @example
 * ```ts
 * const spec: ComponentSpec<{ volume: number }, { tab: string }, never> = {
 *   local: { tab: "audio" },
 *   view: (props, local) => ({ type: "column", props: {}, children: [] })
 * };
 * ```
 */
export type ComponentSpec<Properties extends object, Local extends object, Outcomes> = {
  readonly local?: Local;
  readonly outcomes?: Outcomes;
  view(props: Properties, local: Local): DescriptionNode;
};

/**
 * What `defineComponent` returns: a function JSX may call, carrying the name, the outcomes and
 * the local state a fresh instance is cloned from.
 *
 * @example
 * ```ts
 * const Settings = defineComponent("Settings", { view: () => ({ type: "column", props: {}, children: [] }) });
 * Settings.name; // "Settings"
 * ```
 */
export type ComponentDefinition<
  Properties extends object = object,
  Local extends object = object,
  Outcomes = undefined
> = {
  (props: Properties): DescriptionNode;
  readonly name: string;
  readonly outcomes: Outcomes;
  readonly local: Local;
  readonly view: (props: Properties, local: Local) => DescriptionNode;
  readonly isUiComponent: true;
};

/**
 * A component that names outcomes, which is what `popup` takes. `Local` stays a parameter
 * because the `local` argument of `view` is contravariant: pinned to `object` it would refuse
 * every component that keeps local state. `Outcomes` are its outcomes, so the popup's answer names
 * one of them.
 *
 * @example
 * ```ts
 * const settings: PopupComponent<{ volume: number }, { tab: string }, { close: { saved: boolean } }> = Settings;
 * ```
 */
export type PopupComponent<
  Properties extends object,
  Local extends object = object,
  Outcomes extends Record<string, unknown> = Record<string, unknown>
> = ComponentDefinition<Properties, Local, Outcomes>;

/**
 * A component definition with its type arguments erased, as the registry stores it.
 */
export type AnyComponentDefinition = ComponentDefinition<never, never, unknown>;

/**
 * One live instance of a component: the local state kept by identity across renders.
 */
export type Instance = {
  identity: string;
  component: string;
  local: Record<string, unknown>;
  props: object;
  dirty: boolean;
};

/**
 * The range a windowed scroll holds and what it was cut with: `rows` rows of `rowHeight`, the
 * indexes `first` to `last` alive, `overscan` of them beyond each edge of the viewport. `last` is
 * `first - 1` for an empty list.
 *
 * @example
 * ```ts
 * // P18's list scrolled to -3840 u: 24 of its 1000 rows exist.
 * const window: ScrollWindow = { rows: 1000, rowHeight: 120, overscan: 5, first: 27, last: 50 };
 * ```
 */
export type ScrollWindow = {
  rows: number;
  rowHeight: number;
  overscan: number;
  first: number;
  last: number;
};

/**
 * How a scroll container moves, kept on its element: the axis it spawned with, what moves it now
 * (the finger `"held"`, a `"fling"` after a release, a `"glide"` to a stop or to a new `offset`
 * prop, a `"spring"` back to the end it was pulled past, or nothing, `"still"`), and the numbers of
 * that motion in offsets from the start, 0 to `max`. `offset` is exact: the components get it in
 * whole units. `over` is how far a soft end (F299) is pulled past, exact and signed: negative
 * before the start, positive past the end, 0 inside. `velocity` is in units a ms, positive toward
 * `max`: of the offset in a fling, of `over` in a spring. A glide runs from `from` to `to` over `duration` ms, `elapsed` of them
 * gone. `pointer` and `start` are the finger on the axis and the offset where the press began.
 * `seen` is the `offset` prop of the last render, 0 when it is left out; `placed` turns true when
 * the first solve put the scroll at it. `aim` is the `aim` prop of the last render, a string or a
 * finite number, `undefined` for any other value; a new one follows the prop again. `glideMs` is
 * the `glideMs` prop of the last settle, `NaN` when it gives no length: a glide to the prop that a
 * new range re-aims takes it. `atProp` is true while the scroll follows that prop: it stands at it
 * or glides to it, so a new range puts it at the prop again. The first place and a glide to a new
 * prop set it; a press and `app.ui.scroll` clear it, and a fling or a snap glide only comes after a
 * press. `locked` is the `locked` prop of the last place or settle, true only for the value `true`
 * (F177): the finger neither moves nor stops the scroll, the program still does. `finger` is
 * true while the motion running now was started by a finger (F300): one that moved the drawn
 * content half a unit or more from `pressedAt` (the exact `offset + over` where the press began), or caught a fling, a glide
 * or a spring; the game taking the scroll over (a new prop or aim, `app.ui.scroll`, a hidden stand)
 * clears it. `rests` counts the times such a motion came to rest, what `ScrollState.rests` shows.
 * Plain values written in place: a frame allocates nothing.
 */
export type ScrollMotion = {
  axis: "x" | "y";
  mode: "still" | "held" | "fling" | "glide" | "spring";
  offset: number;
  over: number;
  max: number;
  velocity: number;
  from: number;
  to: number;
  duration: number;
  elapsed: number;
  pointer: number;
  start: number;
  seen: number;
  aim: string | number | undefined;
  glideMs: number;
  locked: boolean;
  placed: boolean;
  atProp: boolean;
  finger: boolean;
  pressedAt: number;
  rests: number;
};

/**
 * What the style of an element was resolved on besides its own node: the epoch of the jsx state,
 * and the row height when the element is a row of a windowed scroll. While both stand, and the
 * raw `style` and the state flags say what they said, the resolved style is kept.
 */
export type StyleBasis = { epoch: number; rowHeight: number | undefined };

/**
 * The `Text` of an element `visualOf` writes in place: whether it carries a box, the value, and the one-value list
 * handed out. Kept while no `change.Text` hook reads the value before.
 */
export type KeptText = {
  boxed: boolean;
  value: Record<string, unknown>;
  values: AnyComponentValue[];
};

/**
 * The `Shape` of an element `visualOf` writes in place: whether it draws an arc (its fields differ), the value, and the
 * one-value list handed out. Kept while no `change.Shape` hook reads the value before.
 */
export type KeptShape = {
  arc: boolean;
  value: Record<string, unknown>;
  values: AnyComponentValue[];
};

/**
 * The input values of an element as `inputOf` made them, and what they were made from: its type, its two flags that
 * change them, and the props they read. The values are frozen and copied by every write, so a write with the same
 * props takes them again (F244 В).
 */
export type KeptInputs = {
  readonly values: AnyComponentValue[];
  readonly type: string;
  readonly disabled: boolean;
  readonly covered: boolean;
  readonly intent: unknown;
  readonly payload: unknown;
  readonly point: unknown;
  readonly local: unknown;
  readonly escape: unknown;
  readonly locked: unknown;
  readonly axis: string | undefined;
};

/**
 * One live element: the entity, the Yoga node, the resolved style and the place in the tree.
 * `rect` is natural: under a `fit` ancestor it is the rect before that ancestor's scale. `fit` is
 * the element's own fit scale (1 without `fit: "contain"`), and `rest` the rest `Transform` last
 * written for it. `loop` is the motion of the running `loop` hook, kept apart from `handles`: it
 * never ends, so the exit sweep must not wait for it. `extras` holds the values of the
 * `components` prop added last time, by component name; `extraHandles` the motion the last
 * `change` hook of each of them and of the visual returned; `warnedOwned` the names of the
 * `components` values the element owns that were already logged. A windowed scroll carries its
 * `window` and the one-time warnings of its props in `warned`; `scrolledIn` marks an element a
 * range change of a windowed scroll created: it plays no `enter` hook. A scroll carries its
 * `scroll` motion from its enter. A text or an icon that sizes itself keeps in `measuredSize` what
 * its measure function last answered, before Yoga's clamp: a bound text whose new string measures
 * the same asks for no solve. `measuredWidth` is the width Yoga offered that call when the text
 * wrapped at it (only a `"box"` style does), `undefined` otherwise: such a text is measured again
 * at its laid-out width and gets a `Text.box`, any other gets none. `basis` is what `style` was
 * resolved on, set once the style is on the layout node and the components are written; an
 * element without one is patched in full at its next patch. `index` is its place among the
 * element children of its parent at the last diff (0 for a root element): with its `zIndex` it
 * gives the child its `Order`. `cause` is why the element appeared: `"mount"` when it came with
 * the first build of its root and the root came by a mount, `"change"` otherwise; its `enter` hook
 * is told. `rebuilds` counts the patches in a row that brought a loop of another reference that is
 * not really another loop: a dev build names the element once it reaches three. `endless` holds
 * the motions a hook returned after it started a track that repeats forever: they never end, so
 * no exit waits for them (F42).
 */
export type Element = {
  entity: Entity;
  identity: string;
  type: string;
  key: string | undefined;
  index: number;
  cause: MotionCause;
  rebuilds: number;
  parentType: string | undefined;
  root: Entity;
  node: DescriptionNode;
  style: ResolvedStyle;
  is: IsFlags;
  rect: { x: number; y: number; w: number; h: number };
  previous: { x: number; y: number; w: number; h: number };
  moved: boolean;
  /**
   * The last solve moved the element with its parent, by the parent's step, its size and fit kept: its rest pose and
   * its visual stand, only its `Box` moves (F244).
   */
  slid?: boolean;
  /**
   * The number of the last solve that gave the application work on the element: a new rect or fit, a parent that
   * moved, its first application. A subtree with no element of the current solve is not walked by the application.
   * None while no solve of the layout placed it.
   */
  placed?: number;
  /**
   * A restyle wrote a layout field and left the rest pose to the solve: the solve reposes the element even when its
   * rect stays and the application of the solve does not reach it (F244).
   */
  restyled?: boolean;
  /** The `Shape` the element is drawn with while no `change.Shape` hook reads it, written in place (F244 В). */
  keptShape?: KeptShape;
  /** The `Text` `visualOf` writes in place while no `change.Text` hook reads the value before. */
  keptText?: KeptText;
  /** The input values `inputOf` made last, with the props they were made from: a restyle that keeps them reuses them. */
  keptInputs?: KeptInputs;
  fit: number;
  /**
   * The rest pose. Written in place by a repose with no `change.Transform` hook; made new while a hook is handed it
   * (`restLent`), since the game may keep that value. Ask `restMoves` whether it moved, not its identity.
   */
  rest: TransformValue;
  /** The rest pose was handed to a `change.Transform` hook: the next repose makes a new one (F244 В). */
  restLent?: boolean;
  /** How many times a repose moved the rest pose: a pose compared by this count, as it is written in place. */
  restMoves?: number;
  handles: MotionHandle[];
  loop: MotionHandle | undefined;
  motion: ElementMotion | undefined;
  parent: Entity | undefined;
  children: Entity[];
  instance: string | undefined;
  live: boolean;
  entered: boolean;
  dropKey: (() => void) | undefined;
  extras: ReadonlyMap<string, AnyComponentValue>;
  extraHandles: Map<string, MotionHandle>;
  /**
   * The finite absolute track a hook last started on the element's visual (F-FOLLOW-QUIET-ENTER): aimed at the rest of
   * its start, it holds the fields of the visual's rect. The next move takes them from it while it runs.
   */
  landing?: MotionHandle | undefined;
  /** The last track a hook started on the rect fields of the element's visual that repeats forever (F-FOLLOW-QUIET-ENTER): no move takes from a landing while it runs. */
  holding?: MotionHandle | undefined;
  warnedOwned: Set<string>;
  warned: Set<string>;
  scrolledIn: boolean;
  window?: ScrollWindow;
  scroll?: ScrollMotion;
  measuredSize?: { width: number; height: number };
  measuredWidth?: number | undefined;
  /** True once the text wrapped at its box: from then on `ui` writes its box, 0 when it fits. */
  boxed?: boolean;
  /** True once its nine-slice was hollow: from then on `ui` writes `hollow`, false when the style drops it. */
  hollowed?: boolean;
  /** True once its image or nine-slice blended: from then on `ui` writes `blend`, `"normal"` when the style drops it. */
  blended?: boolean;
  basis?: StyleBasis;
  /** The motions of its hooks that started a `repeat: "forever"` track; made with the first one. */
  endless?: Set<MotionHandle>;
  /**
   * The element belongs to a subtree built in parts behind its clip whose build is open (spec 33 G): it is not seen
   * yet, so its enter waits for the finish. Deleted at the finish, never written as `undefined`.
   */
  clipped?: true;
  /** What its enter hook did at the `Box`, until `ui.enter` keeps the play or plays it again (F49). */
  posed?: PosedEnter | undefined;
  /** The value of its visual last written: what a `change` hook of the visual gets as the value before (F85). */
  look?: AnyComponentValue | undefined;
  /** The write pass in which a `change` hook of its visual last returned a motion. */
  lookPass?: number | undefined;
  /**
   * The number of the child-list diff that placed the element last, for a keyed child: a second sibling of that list
   * with the same key finds it stamped and is left out, so Yoga never takes one node twice. 0 from its enter.
   */
  listed?: number;
  /** The value of its visual before that pass: a second write in the pass plays the hook from it. */
  lookFrom?: object | undefined;
  /**
   * The fields of its visual as ui last wrote them, with no `change` hook of it, copied in place (F-STYLE-OVER-MOTION):
   * a write of the same visual again writes only the fields its render changed against these, so what a motion or a
   * game's system left in the others stays. The kept values of a visual are written in place, so `look` cannot tell.
   * Made at the first such write, dropped when a hook of the visual decides the write or the visual is traded.
   */
  written?: Record<string, unknown> | undefined;
};

/**
 * One `set` of an enter hook: the fields it wrote, and the values they had before. A hook may write any component of
 * the game, so the fields are kept by name, as records.
 */
export type PoseWrite = {
  component: ComponentType<Record<string, unknown>>;
  wrote: Record<string, unknown>;
  before: Record<string, unknown>;
};

/**
 * What the play of an enter hook at the `Box` kept: the motion it returned, the components it read
 * (with their fields as they stood after the play), the names of the components it wrote, its
 * `set` writes, and the span noted for an overlay.
 */
export type PosedEnter = {
  motion: MotionHandle | undefined;
  reads: Array<{
    component: ComponentType<Record<string, unknown>>;
    seen: Record<string, unknown>;
  }>;
  written: string[];
  writes: PoseWrite[];
  span: MotionSpan | undefined;
};

/**
 * The popup side of a root: the handler that shows it now and the root it was opened over.
 * `released` turns true when that handler's effect ended (answered, or its node aborted): the
 * root then stays until the flow rests on a node that shows no popup of its component. `fail` rejects the wait of
 * that handler when the root throws: the root is torn down, and the node that shows it fails.
 */
export type PopupLink = {
  close: () => void;
  fail: (error: Error) => void;
  released?: boolean;
  over?: Entity;
};

/**
 * Tells whether an entity belongs to the scene `world` builds aside (spec 31): what
 * `world.projection.isBuilding` answers. The readers leave such a root out, and a host and a slot
 * take nothing across the line until the swap.
 */
export type AsideOf = (entity: Entity) => boolean;

/**
 * One part of a root built aside that waits for a later frame (spec 33 A2): an element that exists
 * and whose children were not all made yet, the nodes it would have diffed, the first of them that
 * waits (0, or the rest of a long list past the budget, F201), the nearest component instance and
 * the cause its children enter with. Back in the pool it holds no element.
 */
export type Parked = {
  element: Element | undefined;
  nodes: readonly DescriptionNode[];
  instance: string | undefined;
  cause: MotionCause | undefined;
  from: number;
};

/**
 * The application of a solved root built aside, in parts (spec 33 A6): the elements still to
 * apply, the next one on top, and whether a live one takes its rect with no motion.
 */
export type ApplyCursor = { stack: Element[]; quiet: boolean };

/**
 * One reconciled tree: a projection view or a popup, with the flags the frame step reads.
 * `covered` is true while the root is kept under another popup; every element of the root then
 * resolves `is.covered`. `cause` is how the root came, read at its first build: `"change"` for a
 * popup (its open is an event), the cause of its projection view otherwise, `"mount"` after a
 * restore or a load. `slot` is the host element the root is laid out in (`undefined` for the
 * viewport), `slotRect` the content box it was last solved in, in the host's own units.
 * `pending` is true while the solve running now still waits to lay the root out; `mountRoot`
 * creates it `false`. A root built aside carries its parked parts in `parked` and its
 * application in parts in `applying` (spec 33 slice A).
 */
export type Root = {
  entity: Entity;
  name: string;
  tree: DescriptionNode;
  layer: string;
  order: number;
  dirty: boolean;
  needsSolve: boolean;
  element: Entity | undefined;
  popup: PopupLink | undefined;
  covered: boolean;
  cause: MotionCause | undefined;
  slot: Entity | undefined;
  slotRect: { x: number; y: number; w: number; h: number } | undefined;
  pending?: boolean;
  /**
   * Present from the reconcile that found the root in the scene `world` builds aside (spec 31), or
   * held warm (spec 33 B+D), until the reconcile that finds it committed or shown, which gives the
   * slots out again and registers its element keys with `world`. Absent on every other root.
   */
  aside?: true;
  /**
   * The parts of a root built aside whose children wait for a later frame, in the order they were
   * parked. Made with its first part and kept, empty, after its last: a later part reuses it.
   */
  parked?: Parked[];
  /** The application of a root built aside in parts, while it is open; absent otherwise. */
  applying?: ApplyCursor;
  /**
   * Present from the release of a root whose parts still waited (a warm window opened while it was
   * built) until the solve that lays it out whole: its elements take their rects with no motion,
   * as their enters play next. Absent on every other root.
   */
  still?: true;
  /**
   * The solve of this root built aside waited for the next frame once, its frame's budget spent (F61): the next solve
   * runs whatever the budget. Deleted at the solve, never written as `undefined`.
   */
  solveWaited?: true;
};

/**
 * Where the focus ring was last drawn: the layer and order of its root, the rect grown by the
 * ring offset, and the corner radius.
 */
export type DrawnRing = {
  layer: string;
  order: number;
  x: number;
  y: number;
  w: number;
  h: number;
  radius: number;
};

/**
 * The keyboard focus: the focused element, the two entities of the ring drawn around it, where
 * the ring was last drawn, and whether ui itself is tapping, so its own Enter tap does not read
 * as a pointer tap that clears the focus.
 */
export type FocusState = {
  entity: Entity | undefined;
  ring: { halo: Entity; ring: Entity } | undefined;
  drawn: DrawnRing | undefined;
  tapping: boolean;
  /** The focus came from a finger on a text field: the element is focused, no ring is drawn. */
  ringless: boolean;
};

/**
 * The text of the field being edited, as the frame step last read it from the hidden input, or
 * as `fill` wrote it. Indexes count UTF-16 units, as the DOM does.
 *
 * @example
 * ```ts
 * // "Alex" typed, the caret at the end, nothing selected.
 * const mirror: Mirror = { value: "Alex", selectionStart: 4, selectionEnd: 4, direction: "none" };
 * ```
 */
export type Mirror = {
  value: string;
  selectionStart: number;
  selectionEnd: number;
  direction: "forward" | "backward" | "none";
};

/**
 * The part of the value an IME is composing, between `compositionstart` and `compositionend`.
 *
 * @example
 * ```ts
 * const composing: Composing = { start: 4, end: 6 };
 * ```
 */
export type Composing = { start: number; end: number };

/** The keyboard a text field opens. */
export type FieldKind = "text" | "number" | "email";

/** The four ui-owned entities a field is drawn with besides its own, each with `Parent` = field. */
export type FieldParts = { selection: Entity; text: Entity; caret: Entity; composing: Entity };

/**
 * One text field: its entity and the props of the `input` tag, filled at enter and dropped at the
 * despawn. `instance` is the nearest component instance, the one whose `local` the field writes.
 */
export type Field = {
  entity: Entity;
  key: string | undefined;
  root: Entity;
  instance: string | undefined;
  local: string;
  submit: string | undefined;
  maxLength: number | undefined;
  kind: FieldKind;
  textStyle: string;
  placeholder: string | Message | undefined;
  parts: FieldParts | undefined;
  /** What the parts were last written with, so a field laid out the same way writes nothing. */
  drawn: string | undefined;
  /**
   * A fingerprint of what the field was last laid out from, so a still field is neither measured
   * nor laid out. `undefined` lays it out again: before its first placement, and after `text`
   * resolved its text part again, as it does when a font arrives.
   */
  inputs: string | undefined;
};

/**
 * Where the keyboard stands, in CSS px: the height it covers at the bottom of the window, the
 * window height it was read with, and the lift the editing field's root is moved up by.
 */
export type Keyboard = { inset: number; innerHeight: number; lift: number };

/**
 * The root the keyboard lift was last written on: its root element, the lift in reference units,
 * and the count of rest moves of the root it was added to (`Element.restMoves`), so a new rest is lifted again.
 */
export type Lifted = { element: Entity; units: number; moves: number };

/**
 * The text input: the one hidden DOM input (none headless), the field being edited, the mirror of
 * the text, the composing range, the keyboard, the root lifted above it, the listeners of the
 * element (removed in `onStop`) and the viewport watcher (removed when the editing ends).
 */
export type TextState = {
  element: HTMLInputElement | undefined;
  editing: Entity | undefined;
  mirror: Mirror;
  composing: Composing | undefined;
  keyboard: Keyboard;
  lifted: Lifted | undefined;
  placed: string | undefined;
  watching: (() => void) | undefined;
  cleanups: Array<() => void>;
};

/**
 * The walks of the hosting step over `hosts` and `hosted`, a callback each made once per jsx state
 * (F230 U3), and the fields the walk under way reads and answers: the context of the step, the
 * projection whose owner is looked for and the owner found.
 */
export type HostWalk = {
  ctx: UiCtx | undefined;
  name: string;
  owner: Entity | undefined;
  /** Notes the first live host that names `name` in `owner`. */
  owners: (host: Entity) => void;
  /** Hosts the views of one live host. */
  hosting: (host: Entity) => void;
  /** Takes the parent back from one hosted view its host no longer holds. */
  releasing: (host: Entity, view: Entity) => void;
};

/**
 * The walk of the popup step over `roots`, a callback made once per jsx state (F230 U3), and
 * whether the walk under way found a root that waits.
 */
export type PopupWalk = {
  found: boolean;
  /** Notes a root that waits for the settle step. */
  waiting: (root: Root) => void;
};

/**
 * jsx module state. `hosts` holds the elements with a `hosts` prop; `hosted` maps a world view to
 * the element that hosts it; `fields` holds the text fields by entity. `hints` buffers the hints
 * released since the last frame step; `scrolls` holds the scroll containers; `windowRenders`
 * counts the re-renders of a windowed list its range made. `styled` and `written` count the style
 * passes and the write passes of the reconcile, for `UiCounters`. `hostsVersion` moves on when a
 * host came, went, became live or was patched, and when a view lost its `Parent` or its `Held`;
 * `hostsSeen` and `membershipSeen` are that version and the world's membership version at the
 * last full hosting step, which runs again only when one of them moved.
 */
export type JsxState = {
  components: Map<string, AnyComponentDefinition>;
  roots: Map<Entity, Root>;
  elements: Map<Entity, Element>;
  byIdentity: Map<string, Entity>;
  byKey: Map<Entity, Map<string, Entity>>;
  instances: Map<string, Instance>;
  exiting: Set<Entity>;
  /** The tops of roots that left with their screen and whose own exit plays: each goes when that exit ends (F55). */
  leading: Set<Entity>;
  removing: Set<Entity>;
  hosts: Set<Entity>;
  hosted: Map<Entity, Entity>;
  /** The walks of the hosting step, made at their first use. */
  hostWalk?: HostWalk;
  /** The walk of the popup step, made at its first use. */
  popupWalk?: PopupWalk;
  hostsVersion: number;
  hostsSeen: number;
  membershipSeen: number;
  /** The host elements that became live in this solve: the solve hosts their views in the same frame (spec 16 U2). */
  risen: Set<Entity>;
  /** The views the full hosting step of this frame took back from their host; their removal lands at the flush. */
  released: Set<Entity>;
  /** The cause the elements entered by the diff running now take: the root's for its first build, else `"change"`. */
  building: MotionCause | undefined;
  reconciles: number;
  focus: FocusState;
  fields: Map<Entity, Field>;
  text: TextState;
  hints: Hint[];
  /**
   * The elements whose `Box` came since the last `sync`: their enter hooks played at the `Box` (F49) and are settled
   * there, after the game's systems, played again when a system changed what a hook read (F48). The first `count` slots are the queue; the array keeps its length, so a frame allocates nothing.
   * An element of a scene `world` builds aside stays queued, its hook unplayed, until the swap (spec 31).
   */
  entering: { list: Entity[]; count: number };
  scrolls: Set<Entity>;
  windowRenders: number;
  /** True from a restore or a load until the next reconcile built every root again. */
  remount: boolean;
  /**
   * Counts what changes every style at once: a new viewport, a dev hot swap. An element last
   * patched in an earlier epoch is patched in full, however equal its description is. A new
   * locale and a font that arrives are no epoch: `text` resolves the labels again and the
   * remeasure step measures them.
   */
  epoch: number;
  styled: number;
  written: number;
  /** The wall times of the last taps on a `DebugTrigger` view, five at the most. */
  debugTaps: number[];
  /** Whether `ui:debug-trigger-no-agent` was logged: once per app. */
  debugWarned: boolean;
  /** Elements that carry `Overlay`, from their enter to their despawn (spec 22 O4.5). */
  overlays: Set<Entity>;
  /**
   * How many roots carry `aside`, as the last reconcile counted them: 0 while no scene is built
   * aside and no window is held warm.
   */
  asideRoots: number;
  /**
   * Whether the renderer draws, read once at the start: only then is a subtree wholly behind its clip built in parts
   * (spec 33 G). False in a headless app.
   */
  draws: boolean;
  /** Every `<anchor>` from its enter to its despawn, with what the anchor pass keeps for it. */
  anchors: Map<Entity, Anchor>;
};

/**
 * What the anchor pass keeps for one `<anchor>` from frame to frame, every object written in place.
 * `node` is the description `to` and `pad` were last read from; `to` the targets read from it
 * (`undefined` for a prop that names none);
 * `retarget` is true from a render that gave another `to` until the anchor is next shown. `seen`
 * holds the entities the keys resolved to in this frame (0 for none, `count` of them), `shown` the
 * ones of the last frame the anchor was shown (`shownCount` of them). `screen` is the union of the
 * shown targets in screen reference units, `part` one target's rect, `next` the anchor's rect in
 * root coordinates and `pose` the root pose the resolver writes. `placed` turns true at the first
 * application of the anchor and its subtree; `hidden` is true while no target is shown; `missing`
 * counts the frames in a row a key resolved to no entity. `owed` is true while the
 * `Transform` waits for a motion to end before it takes the rest pose; `stale` while the world's
 * rest pose lags the element's; `boxes` while the `Box` of the anchor and its subtree lags their
 * rects, written once it stands. `held` lets go of the anchor's `x` and `y`, which a follow holds
 * from a loop until the anchor stands. While a motion that ends plays, `aim` is the position it lands on,
 * `track` the position it last wrote and `wrote` the position the pass wrote over it: the motion is
 * carried by how far the targets moved since it began.
 */
export type Anchor = {
  node: DescriptionNode | undefined;
  to: AnchorTarget | readonly AnchorTarget[] | undefined;
  retarget: boolean;
  seen: Entity[];
  shown: Entity[];
  count: number;
  shownCount: number;
  screen: { x: number; y: number; w: number; h: number };
  part: { x: number; y: number; w: number; h: number };
  next: { x: number; y: number; w: number; h: number };
  pose: AxisPose;
  placed: boolean;
  hidden: boolean;
  missing: number;
  owed: boolean;
  stale: boolean;
  boxes: boolean;
  held: (() => void) | undefined;
  aim: { x: number; y: number };
  track: { x: number; y: number };
  wrote: { x: number; y: number };
  /** The one-time logs written for it: a missing target, its own child, an ignored style. */
  warned: { missing: boolean; own: boolean; style: boolean };
};

/**
 * One node of the snapshot `tree()` answers with. `rect` is natural: under a `fit` ancestor it
 * is the rect before that ancestor's scale. It is on screen for a scroll: an element inside a
 * `scroll` is reported moved back by the scroll's current offset on its axis (every scroll above
 * it adds its own), the scroll itself stays in place. An element with `fit: "contain"` adds `fitScale`,
 * the scale it is drawn at. A `text` adds `content`: the words it draws. A `text` given a text
 * style key adds `textStyle`. An `input` adds `value`: the text being typed while it is edited,
 * else the local field it writes. A windowed `scroll` adds `window`: the rows that exist, which
 * are the children of its content, and how many the list has. An element whose `motion` carries an
 * id adds `motion`; a `scroll` adds `scroll`. A root node (the one `tree()` answers with, or each
 * child of its `screen` wrapper) adds `draw`: where it is drawn among the roots.
 *
 * @example
 * ```ts
 * // A profile screen before the player types: its name field shows the value, not its parts.
 * const field = app.ui.tree().children[0];
 * field?.key; // "nickField"
 * field?.rect; // { x: 0, y: 0, w: 400, h: 80 }
 * field?.value; // ""
 * field?.children; // []
 * ```
 */
export type UiNode = {
  key: string | undefined;
  type: string;
  rect: { x: number; y: number; w: number; h: number };
  style: ResolvedStyle;
  state: IsFlags;
  local?: Record<string, unknown>;
  fitScale?: number;
  /**
   * The words a `text` draws, as one plain string: the string `text` resolved after `tr()` and
   * `bind`, its tags and icons left out, else its `content` prop while that is a plain string.
   * Absent on any other tag and on a text that draws nothing.
   *
   * @example
   * ```ts
   * // Home in Russian: `<text key="title" content={tr("home.title")} />` under the root row.
   * const title = app.ui.tree().children.find(node => node.key === "title");
   * title?.content; // "Лесной городок"
   * ```
   */
  content?: string;
  /**
   * The text style key a `text` draws with: the key its style object took for this frame (the base
   * `text` or one a `when` variant set), else its `style` prop while that is a key; for a text bound
   * to a named format, the style that format answered. Absent on any other tag and on a text whose
   * style names none.
   *
   * @example
   * ```ts
   * // Home: `<text key="homePlayLabel" style="ui.button" content="Play" />` under the root row.
   * const label = app.ui.tree().children.find(node => node.key === "homePlayLabel");
   * label?.textStyle; // "ui.button"
   * ```
   * @example
   * ```ts
   * // `<text key="title" style={{ text: "title.19", when: { tall: { text: "title.20.5" } } }} />`
   * // on a tall viewport (1080 x 2400), under the root row.
   * const title = app.ui.tree().children.find(node => node.key === "title");
   * title?.textStyle; // "title.20.5"
   * ```
   */
  textStyle?: string;
  value?: string;
  /**
   * The rows of a windowed scroll that exist and how many the list has.
   *
   * @example
   * ```ts
   * // P18's shop list of 1000 rows, 120 u each in 1600 u, scrolled to -3840 u: 24 rows exist.
   * const window: UiNode["window"] = { first: 27, last: 50, rows: 1000 };
   * ```
   */
  window?: { first: number; last: number; rows: number };
  /**
   * The id of the element's `motion` prop, when it was built by `defineMotion({ id })`. Absent on
   * an element without a motion and on a motion without an id. A loop that an equal re-render
   * kept under another id still runs under its old `<id>.loop` label: this shows the new id.
   *
   * @example
   * ```ts
   * // Home: `<column key="card" motion={cardMotion} />`, `cardMotion = defineMotion({ id: "hud.card", ... })`.
   * const card = app.ui.tree().children.find(node => node.key === "card");
   * card?.motion; // "hud.card"
   * ```
   */
  motion?: string;
  /**
   * Where a scroll stands and how it rests: its axis, offset, max, `over` and `rests` (as
   * `ScrollState` has them), whether it moves, and its snap stops as a release uses them: numbers only, each kept inside
   * 0 to `max` (`Infinity` reads as `max`), in prop order, `NaN` and non-numbers left out. `snap` is absent when the scroll names no stops. Absent on any
   * other tag; offset, max, `over`, `rests` and `moving` are 0 and false until the first solve placed the scroll.
   *
   * @example
   * ```ts
   * // The board's order strip: `<scroll key="strip" axis="x" snap={[0, 318, 390]} offset={318} />`,
   * // a 306 u window over a 696 u track.
   * const strip = app.ui.tree().children.find(node => node.key === "strip");
   * strip?.scroll;
   * // { axis: "x", offset: 318, max: 390, moving: false, over: 0, rests: 0, snap: [0, 318, 390] }
   * ```
   */
  scroll?: {
    axis: "x" | "y";
    offset: number;
    max: number;
    moving: boolean;
    /**
     * How far a soft end is pulled past, in whole reference units (F299): negative before the
     * start, positive past the end, 0 inside the range and at rest; never `-0`. Left out reads as 0;
     * `ui` always writes it.
     *
     * @example
     * ```ts
     * // The order strip without snap, a 306 u window: the finger holds it 100 u past its end.
     * app.ui.tree().children.find(node => node.key === "strip")?.scroll?.over; // 47
     * ```
     */
    over?: number;
    /**
     * How many times a scroll motion a finger started came to rest (F300), as `ScrollState.rests`
     * has it; 0 until the first solve placed the scroll. Left out reads as 0; `ui` always writes it.
     *
     * @example
     * ```ts
     * // The order strip without snap, a 306 u window: the finger dragged it from 318 to 368 and lifted.
     * app.ui.tree().children.find(node => node.key === "strip")?.scroll?.rests; // 1
     * ```
     */
    rests?: number;
    snap?: number[];
  };
  /**
   * Where a root is drawn among the roots of the screen: the higher number draws over the lower,
   * as the renderer draws them (the layer of the scene, then the `Order` or the `y` its layer sorts
   * by, then the place of its view; a HUD an overlay holds under its dim ranks just under that
   * overlay). Only comparisons mean anything: the numbers are ranks counted
   * from 1 and may skip. A root laid out in a slot takes the number of the root that holds the
   * slot. Present on a root node alone: the node `tree()` answers with when one root is mounted,
   * or each child of the `screen` wrapper; absent below a root and on the empty `screen`. The list
   * keeps its order (popups first): `draw` is the one that says what draws over what. Without a
   * live view (a headless app) two roots of equal sort keys compare by entity id, an approximation.
   *
   * @example
   * ```ts
   * // The room screen with the settings window open over it.
   * app.ui.tree().children.map(node => [node.key, node.draw]); // [["settings", 2], ["room", 1]]
   * ```
   */
  draw?: number;
  children: UiNode[];
};

/**
 * One thing `lint()` found on the live screen.
 *
 * @example
 * ```ts
 * const finding: Finding = { rule: "tap-target", key: "claim", detail: "32x32 pt" };
 * ```
 */
export type Finding = {
  rule:
    | "tap-target"
    | "text-overflow"
    | "absolute-without-reason"
    | "nine-slice-clipped"
    | "hollow-without-nine-slice"
    | "z-index-on-root";
  key: string;
  detail: string;
};

/**
 * What the common props of every intrinsic tag accept. A tag's own props are added to it.
 *
 * @example
 * ```ts
 * const props: CommonProps = { style: { gap: 8 }, state: { active: true } };
 * ```
 */
export type CommonProps = {
  key?: string;
  style?: Style;
  state?: { active?: boolean; disabled?: boolean; selected?: boolean };
  /** The motion hooks; `undefined` written out stops a running loop, as leaving it out does. */
  motion?: ElementMotion | undefined;
  children?: JsxChild;
  /** Extra components the element's entity carries, beside the ones the tag writes itself. */
  components?: ElementComponents;
};

/**
 * The payload a button sends to the gate, or the patch it writes into the nearest instance.
 * `escape` makes it the control the Escape key taps while its root is the top one. `point`, only
 * beside `intent`, adds the press point of a finger tap to the payload under `point`, in the
 * button's own layout units: (0, 0) its top-left corner. A keyboard tap adds none.
 *
 * @example
 * ```ts
 * const props: ButtonProps = { intent: "claim", payload: { orderId: "o1" } };
 * const close: ButtonProps = { intent: "close", escape: true };
 * // A finger 10 in from the sphere's left edge and 150 down answers
 * // { intent: "kitTap", payload: { point: { x: 10, y: 150 } } }.
 * const sphere: ButtonProps = { intent: "kitTap", point: true };
 * ```
 */
export type ButtonProps = CommonProps & { escape?: boolean } & (
    | { intent?: string; payload?: Json; point?: boolean; local?: never }
    | { intent?: never; payload?: never; point?: never; local?: Record<string, unknown> }
  );

/**
 * The three state flags set on an element from outside the markup: `input` tags it `Pressed`
 * from down to up and `PointerOver` while an idle mouse or pen is over it, and the keyboard
 * focus sets `focus`.
 */
export type PointerFlag = "pressed" | "hover" | "focus";

/**
 * jsx module shape, injected onto the plugin API. `tree`, `find`, `lint`, `fill` and `scroll` are
 * the public half.
 */
export type JsxModule = {
  tree(): UiNode;
  find(key: string): Entity | undefined;
  lint(): readonly Finding[];
  fill(key: string, value: string): boolean;
  scroll(key: string, to: number): boolean;
  open(): void;
  pointer(sample: RawSample): void;
  tapped(entity: Entity): void;
  /**
   * The first system of phase `layout`. `time` is the frame's: the scrolls move by its `delta`.
   * Called without it, as a test steps the system by hand, they move by 0 ms.
   *
   * @param time - The frame's `Time`.
   */
  reconcile(time?: Readonly<Time>): void;
  /**
   * The second system of phase `layout`. `time` is the frame's: a scroll the solve leaves moving
   * wakes the loop only while it runs. Called without it, as a test steps the system by hand, it
   * wakes none.
   *
   * @param time - The frame's `Time`.
   */
  solve(time?: Readonly<Time>): void;
  register(definition: AnyComponentDefinition): void;
  /**
   * Swaps the registered definition of that name, or adds it; the dev hot swap calls it.
   *
   * @param definition - The new definition, registered under its `name`.
   */
  replace(definition: AnyComponentDefinition): void;
  /**
   * Marks every root for a reconcile and a solve and every measured text for a new measure, and
   * starts a new epoch, so each view runs again on the next frame at the size of the current text
   * styles and every element is styled and written again.
   */
  refreshAll(): void;
  mountRoot(entity: Entity, name: string, layer: string, popup?: PopupLink): void;
  unmountRoot(entity: Entity): void;
  reclaimPopup(component: string, props: object, link: PopupLink): Entity | undefined;
  coverPopup(over: string, coverer: Entity): void;
  releasePopup(entity: Entity, link: PopupLink): void;
  releaseHosted(): void;
  applyTap(entity: Entity): void;
  markPointer(entity: Entity, flag: PointerFlag, on: boolean): void;
  /**
   * Sends an element home when a drag let it go (its `Held` went): its `settle` hook, else a
   * `toRest` of its `Transform` (F166).
   *
   * @param entity - The entity that lost `Held`.
   */
  dropped(entity: Entity): void;
  /**
   * Plays the enter hook of an element whose `Box` was just attached, and keeps it for `playEntered`.
   *
   * @param entity - The entity the `Box` was attached to.
   */
  queueEnter(entity: Entity): void;
  /**
   * Settles the enter hooks of the elements queued since the last call, in the order they came. The
   * `ui.enter` system calls it in phase `sync`, after the game's systems and before the frame is drawn.
   *
   * @param time - The frame's time: the level of a fading overlay starts that far into its fade (F205).
   */
  playEntered(time?: Readonly<Time>): void;
  /**
   * Asks for every root to be built again by the next reconcile, after the world brought the
   * elements to their rest pose and ended every track on them: a restore or a load.
   */
  converged(): void;
  /**
   * The part of a scene build `ui` does, as `world.projection.onBuild` asks it: true when no root
   * of the scene built aside is dirty, has parked parts, waits for its solve, is applied in parts
   * or waits for the layout engine. Walks the roots and allocates nothing.
   *
   * @returns True when every root built aside is reconciled and solved.
   */
  asideBuilt(): boolean;
  /**
   * Applies the rect the anchor pass gave one element of an `<anchor>` subtree, the way the solve
   * applies any other: a new element spawns its components, a live one is committed and moved. The
   * solve itself leaves these elements alone.
   *
   * @param element - The anchor or an element under it.
   * @param quiet - Whether a live element takes its rect with no motion.
   */
  applyAnchored(element: Element, quiet: boolean): void;
  /**
   * The check of a dev build in phase `sync`, before `ui.enter`: names, once, a subtree built in parts behind its clip
   * that meets the clip only after a game system wrote a `Transform` late; it finishes at the next layout (spec 33 G).
   */
  checkClips(): void;
  key(input: KeyInput): boolean;
  blur(): void;
};
