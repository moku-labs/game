/**
 * @file ui/jsx — the reconcile: a description tree diffed by identity into the entities `ui`
 * owns, and the solve that gives every one of them its rect before it is ever drawn. An element
 * that stays is compared prop by prop, by value: one that says what it said is neither styled nor
 * written. Beside it:
 * the range of a windowed scroll (`range.ts`), the rest and the motion of the extras
 * (`extras.ts`), the hint routed to a keyed element (`hints.ts`), the remeasure of the texts
 * `text` resolved again (`remeasure.ts`), a scene build in parts (`parts.ts`) and a new subtree wholly behind its
 * clip built in parts inside a live root (`clipped.ts`).
 */
import { printOf } from "../../anim/motion";
import { PointerOver, Pressed, Scrollable, Tappable, Touchable } from "../../input/components";
import type { Json } from "../../model/types";
import {
  NineSlice,
  OverlayLevel,
  Parent,
  Shape,
  Sprite,
  type SpriteValue,
  Transform,
  type TransformValue
} from "../../renderer/components";
import { Text } from "../../text/components";
import type { Time } from "../../time/types";
import { Exiting, Layer, Order, Tree as WORLD_TREE } from "../../world/ecs/define";
import type {
  AnyComponentType,
  AnyComponentValue,
  ComponentType,
  Entity,
  LayerSpec,
  MotionCause,
  MotionHandle,
  TweenOptions
} from "../../world/types";
import {
  Box,
  Escapable,
  LocalWrite,
  Scroll,
  ScrollState,
  UI_OWNER,
  UiCounters
} from "../components";
import { asHandle, rootFailure } from "../errors";
import type { KeptFields, LayoutModule, Rect } from "../layout/types";
import type { IsFlags, ResolvedStyle, Style, StylesModule } from "../styles/types";
import type { UiCtx } from "../types";
import {
  ANCHOR,
  CONTENT,
  fieldsLeftAlone,
  forgetWritten,
  keepWritten,
  keptChangedPatch,
  keptLivePatch,
  keptMovedPatch,
  livePatch,
  movedFieldsOf,
  namedKeyOf,
  namesFormat,
  takenFieldsOf,
  visualOf
} from "../visual";
import { createClipped } from "./clipped";
import { cancelExtra, recordRest } from "./extras";
import type { Fields } from "./fields";
import { hintOf } from "./hints";
import { dropHost, hostsMoved, hostsOf, hostViews, slotFor, slotOf, trackHost } from "./hosts";
import { forgetInstances, instanceFor, runView } from "./instances";
import { type LookWriter, otherFields, warnIdleChanges, writeLook } from "./look";
import { childOrder, SIBLING_SPAN } from "./order";
import { createSpan, enterOverlay, exitOverlay, overlayOf, settleOverlays } from "./overlay";
import { createParts } from "./parts";
import { settlePopups } from "./popups";
import { createRange } from "./range";
import { markResizedIcons, markResizedTexts } from "./remeasure";
import { sameValue } from "./same";
import { createAnchor } from "./state";
import type {
  DescriptionNode,
  Element,
  ElementMotion,
  JsxState,
  PointerFlag,
  PopupLink,
  Root,
  ScrollMotion
} from "./types";
import { axisOf, checkWindow, isOwnKey, scrollMotionOf } from "./window";

/** What the modules injected into `jsx` are. */
export type JsxModules = { styles: StylesModule; layout: LayoutModule };

/** The four components an element may be drawn with; a state change can trade one for another. */
const VISUALS: readonly AnyComponentType[] = [Sprite, NineSlice, Shape, Text];

/**
 * The input components of an element and the Escape marker; a disabled or covered button drops
 * the answering one and the marker. A scroll's three hold its runtime state.
 */
const INPUTS: readonly AnyComponentType[] = [
  Tappable,
  Touchable,
  LocalWrite,
  Scroll,
  Scrollable,
  ScrollState,
  Escapable
];

/** The components of a scroll that hold where it stands: added once, never patched by a render. */
const SCROLL_STATE: ReadonlySet<string> = namesOf([Scroll, Scrollable, ScrollState]);

/**
 * One list of the visual and the input types. Its own function, because lint rule L5 refuses a
 * collection built in a module-scope declaration.
 *
 * @param lists - The lists, in order.
 * @returns Their types, in order.
 */
function concatTypes(...lists: ReadonlyArray<readonly AnyComponentType[]>): AnyComponentType[] {
  return lists.flat();
}

/** Every type a live element may carry and drop again: the visuals, then the inputs. */
const LIVE_TYPES: readonly AnyComponentType[] = concatTypes(VISUALS, INPUTS);

/** What the values of a look write hold before the first play: no look. */
const NO_LOOK: object = Object.freeze({});

/** The owned fields of a type that gives none to a plugin: one list, never a new one. */
const NO_OWNED: readonly string[] = [];

/** The track a moved write starts under a running track: its landed fields at once, taken from any older track. */
const LAND_NOW: TweenOptions = Object.freeze({ ms: 0 });

/**
 * The fields of `Text` a write with no new content in the markup leaves alone: those the type gives
 * to `text` (the string it resolved), and the content and the style a game's system may have
 * written since (F167).
 */
const TEXT_KEPT: readonly string[] = Object.freeze([...Text.owned, "content", "style"]);

/**
 * The fields of `Text` a write leaves alone when the markup says what it said but its style names
 * another text style key for this frame (F182): the style is written, the content a game's system
 * may have written stays (F167).
 */
const TEXT_CONTENT_KEPT: readonly string[] = Object.freeze([...Text.owned, "content"]);

/** The time of a reconcile a test steps by hand: no ms pass, so no scroll moves. */
const NO_TIME: Readonly<Time> = Object.freeze({
  delta: 0,
  elapsed: 0,
  scale: 1,
  frame: 0,
  idle: false
});

/**
 * Tells whether a list of component values holds one of a type.
 *
 * @param values - The values.
 * @param type - The type.
 * @returns True when a value of that type is there.
 */
function carries(values: readonly AnyComponentValue[], type: AnyComponentType): boolean {
  // Per restyle, nine times: an index loop, which allocates nothing in every tier of V8 (measured).
  // eslint-disable-next-line unicorn/no-for-loop -- the iterator of `for…of` is not always optimised away here.
  for (let index = 0; index < values.length; index += 1) {
    if (values[index]?.type === type) return true;
  }

  return false;
}

/**
 * The names of a list of component types. Its own function, because lint rule L5 refuses a
 * collection built in a module-scope declaration.
 *
 * @param types - The component and tag types.
 * @returns Their names.
 */
function namesOf(types: readonly AnyComponentType[]): ReadonlySet<string> {
  return new Set(types.map(type => type.componentName));
}

/**
 * The components an element writes or reads on its own entity: the reconcile's own, every visual
 * and input it may trade for another, the exit tag, and the two pointer tags `input` writes. A
 * value of the `components` prop of one of these types is dropped, never written.
 */
export const ELEMENT_OWNED: ReadonlySet<string> = namesOf([
  Transform,
  Box,
  Layer,
  Order,
  Parent,
  ...VISUALS,
  ...INPUTS,
  Exiting,
  Pressed,
  PointerOver
]);

/** The style of a scroll's content: one object, so a render never reads as a new style. */
const CONTENT_STYLE: Style = Object.freeze({ origin: "topLeft" });

/** The style of an x scroll's content: its children stand side by side. */
const CONTENT_ROW_STYLE: Style = Object.freeze({ origin: "topLeft", direction: "row" });

/**
 * The props, besides `style`, `state`, `content` and `bind`, that a live element is written from:
 * `texture`, `name`, `fit` and `detail` reach its visual, `intent`, `payload`, `point`, `local` and `escape`
 * its input, `components` its extras. `bind` reaches its visual too; `compare` reads it itself, once,
 * because it also says whether a text keeps its `Text`. Every other prop is read from the node where
 * it is used, at every patch: `hosts`, the props of a windowed scroll, the props of a text field,
 * and the children. `motion` writes nothing: the patch stores it on the element at every render, and
 * a new identity of the same look rewrites nothing a running tween holds (F168).
 */
const WRITTEN: readonly string[] = [
  "texture",
  "name",
  "fit",
  "detail",
  "components",
  "intent",
  "payload",
  "point",
  "local",
  "escape"
];

/**
 * The state flags that do not come from the markup: the pointer's two, the keyboard's one and
 * the root's one.
 */
type LiveFlags = Pick<IsFlags, "pressed" | "hover" | "focus" | "covered">;

/**
 * What one patch found by comparing the node of this render with the one before it.
 */
type Change = {
  /** The state flags of this render. */
  is: IsFlags;
  /** The style of this render: the object the element holds when it was kept. */
  style: ResolvedStyle;
  /** The row height the style of this render is resolved on, for a row of a windowed scroll. */
  rowHeight: number | undefined;
  /** The style was resolved again, not kept. */
  resolved: boolean;
  /** A field of the style that reaches a rect changed. */
  moved: boolean;
  /** The layout node is written and measured again: a rect, a text or what it is measured in. */
  measures: boolean;
  /** The markup's `content`, `style` and `bind` say what they said: a write leaves `Text.content` and `Text.style` alone. */
  keepsText: boolean;
  /**
   * The text style key the style names for this frame is the one it named before (F182). While the
   * markup says the same but the key changed, a write sets `Text.style` and leaves the content alone.
   */
  keepsKey: boolean;
  /** The element says what it said: nothing is styled and nothing is written. */
  unchanged: boolean;
};

/**
 * Tells whether two nodes write the same visual, input and extras: every prop of `WRITTEN` says
 * the same, as `sameValue` reads it.
 *
 * @param previous - The props of the node the element was last patched from.
 * @param next - The props of the node of this render.
 * @returns True when no component of the element has to be written for these props.
 * @example
 * ```ts
 * writesSame({ payload: { id: 1 } }, { payload: { id: 2 } }); // false
 * ```
 */
function writesSame(previous: DescriptionNode["props"], next: DescriptionNode["props"]): boolean {
  // Per patch: an index walk, no callback.
  // eslint-disable-next-line unicorn/no-for-loop -- the indexed walk allocates nothing, also cold.
  for (let index = 0; index < WRITTEN.length; index += 1) {
    const name = WRITTEN[index] ?? "";

    if (!sameValue(previous[name], next[name])) return false;
  }

  return true;
}

/**
 * The children one element is diffed against. A scroll container holds exactly one of them: the
 * content the finger moves, which keeps the rects of its own children and carries them along. Its
 * pivot is its top-left corner, so the scroll step writes its offset straight into `x` or `y`; it
 * lays its children out as a column, or as a row on the `x` axis. The content of a windowed scroll
 * holds the slots of its window, the two spacers and the rows, instead of the markup's children.
 *
 * @param node - The node the markup wrote.
 * @param slots - The slots of a windowed scroll, top spacer to bottom spacer.
 * @param axis - The axis of a scroll, the one it spawned with.
 * @returns The children of the element.
 * @example
 * ```ts
 * childrenOf({ type: "scroll", props: {}, children: [] }).length; // 1
 * ```
 */
export function childrenOf(
  node: DescriptionNode,
  slots?: DescriptionNode[],
  axis: ScrollMotion["axis"] = "y"
): readonly DescriptionNode[] {
  if (node.type !== "scroll") return node.children;

  const style = axis === "x" ? CONTENT_ROW_STYLE : CONTENT_STYLE;

  return [{ type: CONTENT, props: { style }, children: slots ?? node.children }];
}

/**
 * The identity of one node: its parent, then the key or the type and index, then the type.
 *
 * @param parentIdentity - The identity of the parent element.
 * @param node - The node being placed.
 * @param index - Its position among its siblings.
 * @returns The identity the element keeps for its whole life.
 * @example
 * ```ts
 * identityOf("0", { type: "row", props: {}, children: [] }, 2); // "0|row@2|row"
 * ```
 */
export function identityOf(parentIdentity: string, node: DescriptionNode, index: number): string {
  const name = node.key ?? `${node.type}@${index}`;

  return `${parentIdentity}|${name}|${node.type}`;
}

/** The char code of `|`, the separator of an identity. */
const BAR = 124;

/** The char code of `@`, between the type and the index of an unkeyed name. */
const AT = 64;

/** The char code of `0`. */
const ZERO = 48;

/* eslint-disable unicorn/prefer-code-point -- an identity holds ASCII separators and digits: one UTF-16 unit each, so `charCodeAt` is the right read and never answers `undefined`. */
/**
 * Tells whether an identity is the one `identityOf` builds for a node, without building it: the
 * parent identity, `|`, the key or the type, `@` and the index, `|`, the type, compared in place.
 *
 * @param identity - The identity an element keeps.
 * @param parentIdentity - The identity of the parent element.
 * @param node - The node being placed.
 * @param index - Its position among its siblings.
 * @returns True when `identityOf(parentIdentity, node, index)` equals `identity`.
 * @example
 * ```ts
 * isIdentityOf("0|row@2|row", "0", { type: "row", props: {}, children: [] }, 2); // true
 * ```
 */
export function isIdentityOf(
  identity: string,
  parentIdentity: string,
  node: DescriptionNode,
  index: number
): boolean {
  const head = parentIdentity.length + 1;

  return (
    identity.length > head &&
    identity.charCodeAt(head - 1) === BAR &&
    identity.startsWith(parentIdentity) &&
    isNameOf(identity, head, node, index)
  );
}

/**
 * Tells whether the part of an identity after its parent's is the one `identityOf` builds for a node: the key or the
 * type, `@` and the index, `|`, the type. The parent part is not read: a child of the parent being diffed was built
 * under its identity, which an element keeps for its whole life, and a deep identity is hundreds of characters
 * (F244: the album's 572 elements compared their whole parent identity at every render).
 *
 * @param identity - The identity an element keeps.
 * @param head - Where its name starts: the length of the parent identity, plus one for `|`.
 * @param node - The node being placed.
 * @param index - Its position among its siblings.
 * @returns True when the name and the type are the node's.
 * @example
 * ```ts
 * isNameOf("0|row@2|row", 2, { type: "row", props: {}, children: [] }, 2); // true
 * ```
 */
export function isNameOf(
  identity: string,
  head: number,
  node: DescriptionNode,
  index: number
): boolean {
  const type = node.type;
  const tail = identity.length - type.length - 1;
  const framed =
    tail >= head && identity.charCodeAt(tail) === BAR && isTextAt(identity, type, tail + 1);

  if (!framed) return false;
  if (node.key !== undefined)
    return tail - head === node.key.length && isTextAt(identity, node.key, head);

  // An unkeyed name: the type, `@`, then the digits of the index.
  const at = head + type.length;

  if (!isTextAt(identity, type, head) || identity.charCodeAt(at) !== AT) return false;

  return isIndexAt(identity, at, tail, index);
}

/**
 * Tells whether a text stands in an identity at a place: `startsWith(text, at)` read in place, one unit a
 * step, so a short compare is no call into the string builtins.
 *
 * @param identity - The identity an element keeps.
 * @param text - The key or the type.
 * @param at - Where the text should start.
 * @returns True when the units from `at` are the text's.
 */
function isTextAt(identity: string, text: string, at: number): boolean {
  if (at < 0 || at + text.length > identity.length) return false;

  for (let unit = 0; unit < text.length; unit += 1) {
    if (identity.charCodeAt(at + unit) !== text.charCodeAt(unit)) return false;
  }

  return true;
}

/**
 * Tells whether the digits between an `@` and the `|` after it spell an index, read from the last one back.
 *
 * @param identity - The identity an element keeps.
 * @param at - Where its `@` stands.
 * @param tail - Where the `|` after the digits stands.
 * @param index - The index.
 * @returns True when the digits are the index's, no more and no fewer.
 */
function isIndexAt(identity: string, at: number, tail: number, index: number): boolean {
  let digit = tail - 1;
  let rest = index;

  do {
    const last = rest % 10;
    const mismatch = digit <= at || identity.charCodeAt(digit) !== ZERO + last;

    if (mismatch) return false;
    // An exact division: a small integer all the way, never a fraction boxed in unoptimized code.
    rest = (rest - last) / 10;
    digit -= 1;
  } while (rest > 0);

  return digit === at;
}
/* eslint-enable unicorn/prefer-code-point */

/**
 * The identity of a node placed where an element stood: the element's own string when it is the
 * one `identityOf` would build, so an element that stayed concatenates nothing; else a new one.
 *
 * @param parentIdentity - The identity of the parent element.
 * @param node - The node being placed.
 * @param index - Its position among its siblings.
 * @param old - The element that stood at that place at the last diff, if any.
 * @param parent - The entity of the parent element, when `old` is one of its children: its name alone is compared.
 * @returns The identity.
 */
function identityAt(
  parentIdentity: string,
  node: DescriptionNode,
  index: number,
  old: Element | undefined,
  parent?: Entity
): string {
  if (old === undefined) return identityOf(parentIdentity, node, index);

  // A child of the parent being diffed carries the parent's identity in front: only its name is read.
  const isChild = parent !== undefined && old.parent === parent;
  const same = isChild
    ? isNameOf(old.identity, parentIdentity.length + 1, node, index)
    : isIdentityOf(old.identity, parentIdentity, node, index);

  return same ? old.identity : identityOf(parentIdentity, node, index);
}

/**
 * Gives the subtree of a component the key the component tag carried, so the element is
 * addressable under the name the markup wrote.
 *
 * @param node - What the component's view returned.
 * @param key - The key of the component tag.
 * @returns The node, keyed.
 * @example
 * ```ts
 * withKey({ type: "column", props: {}, children: [] }, "panel").key; // "panel"
 * ```
 */
export function withKey(node: DescriptionNode, key: string | undefined): DescriptionNode {
  if (key === undefined) return node;

  return { ...node, key };
}

/**
 * The state flags of an element: what the markup declared, the two flags the pointer set, the
 * keyboard focus, and the covered flag of the root it belongs to. `hover`, `focus` and `covered`
 * never come from the markup.
 *
 * @param node - The node being placed.
 * @param live - Whether the pointer presses it or is over it, whether the keyboard focused it,
 *   and whether its root is covered.
 * @param live.pressed - The pointer is down on it.
 * @param live.hover - An idle mouse or pen is over it.
 * @param live.focus - The keyboard focus is on it.
 * @param live.covered - Its root is kept under another popup.
 * @returns The seven flags.
 * @example
 * ```ts
 * isFlagsOf({ type: "button", props: { state: { active: true } }, children: [] }, { pressed: false, hover: true, focus: false, covered: false }).active; // true
 * ```
 */
export function isFlagsOf(node: DescriptionNode, live: LiveFlags): IsFlags {
  const declared = node.props.state as Partial<IsFlags> | undefined;

  return {
    pressed: live.pressed,
    hover: live.hover,
    focus: live.focus,
    disabled: declared?.disabled === true,
    active: declared?.active === true,
    selected: declared?.selected === true,
    covered: live.covered
  };
}

/**
 * The layout style of a node. A `text` whose `style` prop is a style key carries no layout style.
 *
 * @param node - The node being placed.
 * @returns The style, or `undefined`.
 */
function styleOf(node: DescriptionNode): Style | undefined {
  const style = node.props.style;

  return typeof style === "object" && style !== null ? (style as Style) : undefined;
}

/**
 * Refuses the tags that cannot be placed: a text field that names no local field, and a windowed
 * scroll whose props do not hold.
 *
 * @param node - The node being placed.
 * @throws {Error} For an `input` tag without `local`, and for a windowed scroll whose props do
 *   not hold.
 */
function checkTag(node: DescriptionNode): void {
  if (node.type === "input" && typeof node.props.local !== "string") {
    throw new Error('[game] An input needs a local field.\n  Write <input local="name" />.');
  }

  checkWindow(node);
}

/**
 * What a button that answers carries: `Tappable` with its intent, or `Touchable` and
 * `LocalWrite` with its patch, or `Touchable` alone when it names neither. `point={true}` beside
 * the intent writes `point: true` into `Tappable`; any other value writes no `point` key, never
 * `false` or `undefined`, so a button without it stores and serialises as before.
 *
 * @param node - The node of the button.
 * @returns The component values.
 */
function answerOf(node: DescriptionNode): AnyComponentValue[] {
  const intent = node.props.intent;
  const local = node.props.local;

  if (typeof intent === "string") {
    const payload = (node.props.payload ?? {}) as Json;

    return [
      node.props.point === true
        ? Tappable({ intent, payload, point: true })
        : Tappable({ intent, payload })
    ];
  }

  if (typeof local === "object" && local !== null) {
    return [Touchable(), LocalWrite({ patch: local as Record<string, unknown> })];
  }

  return [Touchable()];
}

/**
 * The input components of an element: a button answers the gate, writes local state, or only
 * swallows the tap; a panel swallows the tap too, so nothing under it answers; a text field takes
 * the tap that starts its editing; a scroll container takes the press that moves its content and
 * carries where it stands, on the axis it spawned with, locked from the start when its first render
 * says `locked`. A button of a covered popup answers
 * nothing, so only the top popup answers the gate. A button with the `escape` prop that answers
 * also carries `Escapable`, the control the Escape key taps.
 *
 * @param element - The element to make touchable.
 * @returns The component values.
 */
function inputOf(element: Element): AnyComponentValue[] {
  const { type, node, is } = element;

  if (type === "scroll") {
    const axis = element.scroll?.axis ?? "y";
    // A scroll mounted locked is locked from its first frame; one that is not keeps no `locked`.
    const scrollable =
      node.props.locked === true
        ? Scrollable({ axis, moving: false, locked: true })
        : Scrollable({ axis, moving: false });

    return [Touchable(), Scroll({ axis }), scrollable, ScrollState()];
  }
  if (type === "panel" || type === "input") return [Touchable()];
  if (type !== "button") return [];
  if (is.disabled || is.covered) return [Touchable()];

  const answering = answerOf(node);

  return node.props.escape === true ? [...answering, Escapable()] : answering;
}

/**
 * The input values of a live element: the ones `inputOf` made last while its type, its `disabled` and `covered`
 * flags and the props they read say the same, else new ones, kept.
 *
 * @param element - The element to make touchable.
 * @returns The component values.
 */
function keptInputsOf(element: Element): AnyComponentValue[] {
  const { type, node, is } = element;
  const props = node.props;
  const axis = element.scroll?.axis;
  const kept = element.keptInputs;

  if (
    kept !== undefined &&
    kept.type === type &&
    kept.disabled === is.disabled &&
    kept.covered === is.covered &&
    kept.intent === props.intent &&
    kept.payload === props.payload &&
    kept.point === props.point &&
    kept.local === props.local &&
    kept.escape === props.escape &&
    kept.locked === props.locked &&
    kept.axis === axis
  ) {
    return kept.values;
  }

  const values = inputOf(element);

  element.keptInputs = {
    values,
    type,
    disabled: is.disabled,
    covered: is.covered,
    intent: props.intent,
    payload: props.payload,
    point: props.point,
    local: props.local,
    escape: props.escape,
    locked: props.locked,
    axis
  };

  return values;
}

/**
 * Creates the extras map of one element. Its own function, because lint rule L5 refuses a
 * collection built inside an exported declaration.
 *
 * @returns An empty map.
 */
function extrasMap(): Map<string, AnyComponentValue> {
  return new Map();
}

/**
 * Creates the set of owned names an element already logged. Its own function, because lint rule
 * L5 refuses a collection built inside an exported declaration.
 *
 * @returns An empty set.
 */
function nameSet(): Set<string> {
  return new Set();
}

/**
 * Creates the map of the motions the `change` hooks of an element's extras returned. Its own
 * function, because lint rule L5 refuses a collection built inside an exported declaration.
 *
 * @returns An empty map.
 */
function handleMap(): Map<string, MotionHandle> {
  return new Map();
}

/**
 * The `components` prop of a node as the markup wrote it.
 *
 * @param node - The node of this render.
 * @returns The values, or none when the prop is left out.
 */
function listedOf(node: DescriptionNode): readonly AnyComponentValue[] {
  const listed: unknown = node.props.components;

  // Per patch: a node without the prop answers one shared empty list, none is built.
  return Array.isArray(listed) ? (listed as readonly AnyComponentValue[]) : NO_VALUES;
}

/** The epoch of a basis whose write did not go through yet: no frame has it, so the style is resolved again. */
const NO_EPOCH = -1;

/**
 * Records what an element's style was resolved on, in the record it keeps: a patch of a changed element writes no new
 * object.
 *
 * @param element - The element whose write went through.
 * @param epoch - The viewport epoch of the frame.
 * @param rowHeight - The row height its style was resolved on.
 */
function keepBasis(element: Element, epoch: number, rowHeight: number | undefined): void {
  const basis = element.basis;

  if (basis === undefined) {
    element.basis = { epoch, rowHeight };

    return;
  }

  basis.epoch = epoch;
  basis.rowHeight = rowHeight;
}

/** The `components` of a node that writes none: one frozen list, read only. */
const NO_VALUES: readonly AnyComponentValue[] = Object.freeze([]);

/**
 * The extra components of an element: its `components` prop with every value whose type the
 * element owns dropped. Of two values of one type the last wins.
 *
 * @param element - The element, or anything that carries its node.
 * @param element.node - The node of this render.
 * @returns The values to carry, by component name.
 * @example
 * ```ts
 * [...extrasOf({ node: { type: "row", props: { components: [Transform({ x: 10 }), Held()] }, children: [] } }).keys()]; // ["Held"]
 * ```
 */
export function extrasOf(element: Pick<Element, "node">): ReadonlyMap<string, AnyComponentValue> {
  const extras = extrasMap();

  for (const value of listedOf(element.node)) {
    const name = value.type.componentName;

    if (!ELEMENT_OWNED.has(name)) extras.set(name, value);
  }

  return extras;
}

/**
 * Tells whether the loop of a new render is the loop that runs: the same hook, or two hooks
 * `defineMotion` built from the same keys, cycle and reduced-motion rule (their fingerprints are
 * equal). A hand-written hook of a new reference is another loop.
 *
 * @param previous - The loop hook the element runs, if any.
 * @param next - The loop hook of this render, if any.
 * @returns True when the running loop goes on.
 */
function sameLoop(previous: unknown, next: unknown): boolean {
  if (previous === next) return true;

  const print = printOf(previous);

  return print !== undefined && print === printOf(next);
}

/** How many patches in a row may rebuild a loop before a dev build names the element. */
const REBUILDS_WARNED = 3;

/** How many passes the solve gives the roots laid out in slots before it calls the rest a cycle. */
const SLOT_PASSES = 4;

/**
 * Tells whether a root was last solved in a box of this size and place.
 *
 * @param solved - The box it was last solved in, if any.
 * @param next - The box of this solve.
 * @returns True when nothing moved.
 * @example
 * ```ts
 * sameBox({ x: 0, y: 0, w: 10, h: 10 }, { x: 0, y: 0, w: 10, h: 10 }); // true
 * ```
 */
function sameBox(solved: Rect | undefined, next: Rect): boolean {
  return (
    solved !== undefined &&
    solved.x === next.x &&
    solved.y === next.y &&
    solved.w === next.w &&
    solved.h === next.h
  );
}

/**
 * Tells whether two values of one component carry the same fields: shallow, `Object.is` per
 * field. A tag value is the same as another tag value.
 *
 * @param previous - The value of the previous render.
 * @param next - The value of this render.
 * @returns True when nothing has to be written.
 * @example
 * ```ts
 * sameFields({ strength: 2 }, { strength: 2 }); // true
 * ```
 */
function sameFields(previous: object | true, next: object | true): boolean {
  if (previous === true || next === true) return previous === next;

  const before = new Map<string, unknown>(Object.entries(previous));
  const after = Object.entries(next) as [string, unknown][];

  return (
    before.size === after.length &&
    after.every(([field, value]) => before.has(field) && Object.is(before.get(field), value))
  );
}

/**
 * Tells whether a field is one a render of an extra dropped: the previous render gave it a value, this one leaves it out
 * or passes `undefined` (a game built without `exactOptionalPropertyTypes` can write `field: cond ? x : undefined`),
 * and its type does not give it to a plugin. Pure.
 *
 * @param field - The field.
 * @param previous - The value of the previous render.
 * @param next - The value of this render.
 * @param owned - The fields the type gives to a plugin.
 * @returns True when the entity should no longer carry it.
 * @example
 * ```ts
 * isDropped("hudReturn", { hud: "none", hudReturn: { delayMs: 1100, fadeMs: 700 } }, { hud: "none" }, []); // true
 * ```
 */
function isDropped(
  field: string,
  previous: object,
  next: object,
  owned: readonly string[]
): boolean {
  return (
    Object.hasOwn(previous, field) &&
    Reflect.get(previous, field) !== undefined &&
    Reflect.get(next, field) === undefined &&
    !owned.includes(field)
  );
}

/**
 * Tells whether a value carries a field holding `undefined`, which is no JSON. The walk makes no list. Pure.
 *
 * @param value - A component value.
 * @returns True when a field holds `undefined`.
 * @example
 * ```ts
 * hasUndefinedField({ label: "a", note: undefined }); // true
 * ```
 */
function hasUndefinedField(value: object): boolean {
  // A component value is a plain object: every key `for…in` walks is its own.
  for (const field in value) {
    if (Reflect.get(value, field) === undefined) return true;
  }

  return false;
}

/**
 * The patch of an extra without the fields that hold `undefined`: such a key must never reach the entity. The patch
 * itself when it holds none, so a render without one allocates nothing. Pure.
 *
 * @param patch - The fields to write.
 * @returns The fields to write, each with a value.
 * @example
 * ```ts
 * definedOnly({ label: "a", note: undefined }); // { label: "a" }
 * ```
 */
function definedOnly(patch: object): object {
  if (!hasUndefinedField(patch)) return patch;

  const kept: Record<string, unknown> = {};

  for (const field in patch) {
    const value = Reflect.get(patch, field);

    if (value !== undefined) kept[field] = value;
  }

  return kept;
}

/**
 * Tells whether this render of an extra drops a field the previous one declared. The walk reads the previous value's own
 * keys and makes no list, so a render that drops nothing allocates nothing. Pure.
 *
 * @param previous - The value of the previous render.
 * @param next - The value of this render.
 * @param owned - The fields the type gives to a plugin.
 * @returns True when at least one field dropped.
 * @example
 * ```ts
 * dropsField({ label: "a", note: "new" }, { label: "a" }, []); // true
 * ```
 */
function dropsField(previous: object, next: object, owned: readonly string[]): boolean {
  // A component value is a plain object: every key `for…in` walks is its own.
  for (const field in previous) {
    if (isDropped(field, previous, next, owned)) return true;
  }

  return false;
}

/**
 * The stored value of an extra without the fields a render dropped: every other field as the entity carries it, the
 * ones its type gives to a plugin included. A new object, made only at a drop. Pure.
 *
 * @param current - The value the entity carries.
 * @param previous - The value of the previous render.
 * @param next - The value of this render.
 * @param owned - The fields the type gives to a plugin.
 * @returns The value to store whole.
 * @example
 * ```ts
 * withoutDropped({ label: "a", seen: 7, note: "new" }, { label: "a", seen: 0, note: "new" }, { label: "a", seen: 0 }, ["seen"]);
 * // { label: "a", seen: 7 }
 * ```
 */
function withoutDropped(
  current: object,
  previous: object,
  next: object,
  owned: readonly string[]
): Record<string, unknown> {
  const kept: Record<string, unknown> = {};

  for (const field in current) {
    if (!isDropped(field, previous, next, owned)) kept[field] = Reflect.get(current, field);
  }

  return kept;
}

/**
 * Where the element of a root is drawn: the layer and the order of its root, and the slot it is
 * laid out in, with its place among the projections that slot hosts.
 */
export type RootPlacement = {
  layer: string;
  order: number;
  slot?: { host: Entity; order: number };
};

/**
 * Everything an entering element gets at once, so a display object never exists without a rect.
 * A child draws with its parent, always at an `Order`: its `zIndex` step and its place among its
 * siblings (`childOrder`), so siblings draw in markup order at equal `zIndex`; the root element
 * draws in the layer of its root, at its order, and ignores `zIndex`. A root element laid out in a
 * slot hangs under the slot at the place the slot lists its projection, an integer `Order` (a
 * non-element child of the slot), and keeps its layer to fall back to. The
 * extras of its `components` prop come after its own visual and input, before `Box`.
 *
 * @param element - The element whose rect, rest pose and extras are known.
 * @param root - Where the root the element belongs to draws.
 * @returns The component values the entity is filled with.
 */
export function componentsOf(element: Element, root: RootPlacement): AnyComponentValue[] {
  const values: AnyComponentValue[] = [Transform(element.rest)];

  if (element.parent === undefined) {
    values.push(Layer({ name: root.layer }), Order({ value: root.slot?.order ?? root.order }));

    if (root.slot !== undefined) values.push(Parent({ entity: root.slot.host }));
  } else {
    values.push(
      Parent({ entity: element.parent }),
      Order({ value: childOrder(element.style.zIndex, element.index) })
    );
  }

  // `Box` is last on purpose: the world applies a queued attach in call order and fires
  // `onAdded` as it goes, so the hook on `Box` is the moment the whole entity exists, extras too.
  return [
    ...values,
    ...visualOf(element),
    ...inputOf(element),
    ...element.extras.values(),
    Box(element.rect)
  ];
}

/**
 * Creates the key map of one root. Its own function, because lint rule L5 refuses a collection
 * built inside an exported declaration.
 *
 * @returns An empty key map.
 */
function keyMap(): Map<string, Entity> {
  return new Map();
}

/**
 * Tells a live element from a lookup that missed.
 *
 * @param element - What the element map answered.
 * @returns True when the element is there.
 */
function isElement(element: Element | undefined): element is Element {
  return element !== undefined;
}

/**
 * The pose a new element starts from before its first solve.
 *
 * @returns The identity transform.
 */
function identityPose(): TransformValue {
  return { x: 0, y: 0, rotation: 0, scale: 1, pivot: { x: 0, y: 0 } };
}

/**
 * Collects the entities of a change set. Its own function, because lint rule L5 refuses a
 * collection built inside an exported declaration.
 *
 * @param entities - What `changed()` answered.
 * @returns The entities as a set.
 */
function entitySet(entities: Iterable<Entity>): Set<Entity> {
  return new Set(entities);
}

/**
 * Tells whether the entities a diff placed are a child list as it stands: the same entities in the
 * same order.
 *
 * @param placed - The entities of this render, a scratch buffer.
 * @param count - How many of them this render placed.
 * @param children - The child list of the last diff.
 * @returns True when the list stays.
 */
function sameEntities(
  placed: readonly Entity[],
  count: number,
  children: readonly Entity[]
): boolean {
  if (count !== children.length) return false;

  for (let index = 0; index < count; index += 1) {
    if (placed[index] !== children[index]) return false;
  }

  return true;
}

/**
 * The change record a reconciler writes every compare into, before its first compare.
 *
 * @returns A record with no flag set and an empty style.
 */
function emptyChange(): Change {
  return {
    is: {
      pressed: false,
      hover: false,
      focus: false,
      disabled: false,
      active: false,
      selected: false,
      covered: false
    },
    style: {},
    rowHeight: undefined,
    resolved: false,
    moved: false,
    measures: false,
    keepsText: false,
    keepsKey: false,
    unchanged: false
  };
}

/**
 * Collects the identities of the children of one render. Its own function, because lint rule L5
 * refuses a collection built inside an exported declaration.
 *
 * @param identities - The identities, in markup order.
 * @returns The identities as a set.
 */
function identitySet(identities: readonly string[]): ReadonlySet<string> {
  return new Set(identities);
}

/** How many children a list may have and still be searched as it is, with no set built for it. */
const SHORT_LIST = 16;

/**
 * Tells whether one of the first `count` identities of a render is the given one.
 *
 * @param identities - The identities of the children of a render, a scratch buffer.
 * @param count - How many of them are this render's.
 * @param identity - The identity looked for.
 * @returns True when the render lists it.
 * @example
 * ```ts
 * listsIdentity(["a", "b", "c"], 2, "c"); // false
 * ```
 */
function listsIdentity(identities: readonly string[], count: number, identity: string): boolean {
  for (let index = 0; index < count; index += 1) if (identities[index] === identity) return true;

  return false;
}

/**
 * Tells whether an element is an `<anchor>` or lies under one: the anchor pass places it after
 * the solve, by its targets, so the solve leaves it alone.
 *
 * @param element - The element.
 * @param lookup - How a parent entity becomes its element.
 * @returns True for an anchor and everything under it.
 */
function isAnchored(element: Element, lookup: (entity: Entity) => Element | undefined): boolean {
  let current: Element | undefined = element;

  while (current !== undefined) {
    if (current.type === ANCHOR) return true;

    current = current.parent === undefined ? undefined : lookup(current.parent);
  }

  return false;
}

/**
 * Tells whether an element whose `Box` just came arrives with an enter: new, and not a row a
 * range change scrolled in.
 *
 * @param element - The element, if it is still known.
 * @returns True when its enter hook is to play.
 */
function arrives(element: Element | undefined): element is Element {
  return element !== undefined && !element.entered && !element.scrolledIn;
}

/**
 * Builds the reconcile half of the jsx module: the two systems of the frame and the root
 * bookkeeping around them.
 *
 * @param ctx - Domain context of the ui plugin.
 * @param modules - The styles and layout modules, injected in that order.
 * @param fields - The text fields: told when a field enters, changes, exits and despawns, and
 *   pulled once per reconcile.
 * @returns The two frame steps and the root registry.
 */
export function createReconciler(
  ctx: UiCtx,
  modules: JsxModules,
  fields: Pick<Fields, "enter" | "patch" | "exit" | "drop" | "pull">
) {
  const state: JsxState = ctx.state.jsx;
  const ecs = ctx.deps.world.ecs;
  const lookup = (entity: Entity): Element | undefined => state.elements.get(entity);
  const range = createRange(ctx, modules.layout, {
    diffSlots: (root, scroll, slots) =>
      diffChildren(root, scroll, childrenOf(scroll.node, slots), scroll.instance),
    forgetSubtree,
    despawnTree,
    failRoot
  });
  const parts = createParts(ctx, {
    enterChildren,
    applyElement,
    isMoving: range.isMoving,
    failRoot
  });
  const clipped = createClipped(ctx, {
    enterChildren,
    isMoving: range.isMoving,
    released: releaseClipped,
    failRoot
  });
  // The reconciler's per-frame scratch, kept so an idle frame allocates nothing: the roots to
  // reconcile, the scroll containers, the roots whose slot changed in this solve, the roots still
  // waiting in it, the viewport box, what the slots were last assigned for, and the layer list
  // the roots last took their order under.
  const dirtyList: Root[] = [];
  const scrollList: Element[] = [];
  const movedRoots: Root[] = [];
  let movedCount = 0;
  let waitingCount = 0;
  const viewportBox: Rect = { x: 0, y: 0, w: 0, h: 0 };
  let slotsVersion = -1;
  let slotsRoots = -1;
  let placedUnder: ReadonlyArray<LayerSpec> | undefined;
  // Whether the write pass under way leaves the content and the style of a `Text` alone (F167).
  let textKept = false;
  // Whether that pass also finds the text style key of the frame unchanged, so `Text.style` stays (F182).
  let keyKept = true;
  // Whether that pass writes a moved element: its visual takes the fields of its rect alone (F249).
  let movedOnly = false;
  // Whether that moved write is quiet: a `change` hook of its visual plays no more than its `change.Box` (F-FOLLOW-QUIET-VISUAL).
  let movedQuiet = false;
  // The patches of moved writes, kept by component name apart from the whole writes', so neither builds the other's.
  const movedPatches = new Map<string, KeptFields>();
  // The kept patches of the fields a move takes from a running entry, by the frozen list of those fields.
  const takenPatches = new Map<readonly string[], Map<string, KeptFields>>();
  // The patches of a visual written again with the fields its render changed (F-STYLE-OVER-MOTION), kept apart too.
  const changedPatches = new Map<string, Map<number, KeptFields>>();
  // The roots the reconcile of this frame diffed: a render may bring a scroll a new `offset` prop.
  let rendered = 0;
  // Whether an entity belongs to the scene `world` builds aside (spec 31). Asked every time: the
  // commit clears it with no word to `ui`.
  const isAside = (entity: Entity): boolean => ctx.deps.world.projection.isBuilding(entity);
  // The reconcile of this frame found a committed build: its solve gives the held enters their start pose.
  let released = false;
  // True while the anchor pass applies an element of an `<anchor>`: the solve leaves them alone.
  let anchoring = false;
  // True while a root shown before its parts were done is applied still: a live element whose rest
  // pose moved takes it at once, with no hook and no track, as a held one does (F200).
  let applyingStill = false;
  // The number of the solve `applyRects` applies, read off the root it stamped; none when no solve of the layout
  // stamps elements: the whole root is applied (F244).
  let applyStamp: number | undefined;
  // The live elements a restyle left to the solve with their layout fields written: emptied by `pop` at every solve.
  const restyledList: Element[] = [];
  // The membership version of the world's projections the last walk for a released root read, and the
  // one the last pass of the held enters read with the length of the queue it left: a frame with
  // windows held warm and at rest compares numbers and walks nothing (spec 33 B+D).
  let asideSeen = -1;
  let enteredSeen = -1;
  let heldEnters = -1;
  // A root built aside or held was laid out in the last solve: the next range step cuts the windowed
  // ranges of its scrolls once more, so its rows are made aside, not at its open.
  let asideSolved = false;
  // Whether a scroll belongs to a root built aside or held: it stands, as nobody sees it.
  const isAsideScroll = (container: Element): boolean =>
    state.asideRoots > 0 && state.roots.get(container.root)?.aside !== undefined;
  // The reconciler's side of a look write (F85): the write pass (one per reconcile with its solve,
  // one per pointer restyle), one values object filled in place for every play, and the writes.
  const lookWriter: LookWriter = {
    pass: 0,
    values: { previous: NO_LOOK, next: NO_LOOK },
    play: (element, name, values) =>
      modules.layout.changeExtra(element, name, values, hintOf(state, element)),
    whole: (element, value) => writeValue(element, value),
    others: (element, type, next) => writeOthers(element, next, type)
  };
  // The scratch of the diff (F230 U2), kept so an element that stayed allocates nothing of its own:
  // what a compare found, one object each compare writes and its patch reads before the next; the
  // two results of `expand`; and per depth of the child diff, the identities of a render and the
  // entities they placed, a stack of buffers the depth indexes.
  const change: Change = emptyChange();
  let expandedNode: DescriptionNode | undefined;
  let expandedInstance: string | undefined;
  const identityStack: string[][] = [];
  const entityStack: Entity[][] = [];
  // The elements of a changed child list, handed to the layout to place; the next commit empties it.
  const placing: Element[] = [];
  let depth = 0;
  // The number of the last child-list diff: each one stamps the keyed children it placed with its own, so a second
  // sibling of the list under the same key is seen with one read, and no set is built.
  let listPass = 0;
  // The scene roots whose failure the flow took: each is built again in the next frame, from the state the node's
  // rollback left, never in the frame it failed in. Filled only by a failure.
  const retrying = new Set<Root>();
  // The per-frame walks over the roots and the scrolls (F230 U3): a callback each, made once here,
  // and the fields it reads and counts. A `for…of` over a map or a set builds an iterator and its
  // results while the code runs unoptimized.
  let viewportMoved = false;
  let dirtyCount = 0;
  let pendingCount = 0;
  let scrollsAside = false;
  const listDirty = (root: Root): void => {
    if (state.removing.has(root.entity)) return;

    if (viewportMoved) root.needsSolve = true;
    else if (!root.dirty) return;

    // Per frame: written by index into the kept list, its count beside it.
    dirtyList[dirtyCount] = root;
    dirtyCount += 1;
  };
  const notePending = (root: Root): void => {
    const waits =
      root.element !== undefined &&
      lookup(root.element) !== undefined &&
      (root.needsSolve || root.slot !== undefined);

    root.pending = waits;
    if (waits) pendingCount += 1;
  };
  const listScroll = (entity: Entity): void => {
    const element = state.elements.get(entity);

    if (element?.live !== true) return;
    // Per frame: one number while no part of a build waits; one read of the root while a root
    // is built aside or held.
    if (parts.working() && parts.waits(state.roots.get(element.root))) return;
    if (!scrollsAside && isAsideScroll(element)) return;

    scrollList.push(element);
  };

  /**
   * Registers the key of an element under its root, so `find` and `entityOf` answer for it. A key
   * `ui` gave a node of its own, a spacer's, is never registered. A root built aside or held warm
   * is not on the screen: `find` leaves it out, and `world`'s `entityOf` answers nothing for an
   * entity it builds or holds, so a closed window's button is not reached by key (spec 33 B+D).
   *
   * @param root - The root the element belongs to.
   * @param element - The element that entered.
   */
  function registerKey(root: Root, element: Element): void {
    if (element.key === undefined || isOwnKey(element.key)) return;

    const keys = state.byKey.get(root.entity) ?? keyMap();

    if (keys.has(element.key)) logDuplicate(element.key);
    else keys.set(element.key, element.entity);

    state.byKey.set(root.entity, keys);

    shareKey(root, element);
  }

  /**
   * Logs `ui:duplicate-key`: an error in a dev build, where a key two elements share is a bug to fix now, a warning
   * in a release build.
   *
   * @param key - The key two elements share.
   * @param parent - For two siblings, the key or identity of their parent; nothing for two elements of one root.
   */
  function logDuplicate(key: string, parent?: string): void {
    const data = parent === undefined ? { key } : { key, parent };

    if (typeof __MOKU_GAME_DEV__ !== "undefined" && __MOKU_GAME_DEV__) {
      ctx.log.error("ui:duplicate-key", data);
    } else {
      ctx.log.warn("ui:duplicate-key", data);
    }
  }

  /**
   * Leaves out a keyed child whose key a sibling before it in the same list took: the two share one identity, so the
   * second would patch the element of the first and the list would hold one entity twice, which Yoga's `insertChild`
   * aborts on (F-ROOT-FAILED). The first sibling stays. Logged once per parent, so a list re-rendered every frame
   * neither floods the log nor allocates.
   *
   * @param parent - The element whose children are diffed.
   * @param key - The key the two siblings share.
   */
  function skipDuplicate(parent: Element, key: string): void {
    if (parent.warned.has("ui:duplicate-key")) return;

    parent.warned.add("ui:duplicate-key");
    logDuplicate(key, parent.key ?? parent.identity);
  }

  /**
   * Tells whether the element at an identity was placed by the child-list diff of this number: a keyed sibling
   * before this one in the same list took the identity.
   *
   * @param identity - The identity of the keyed child.
   * @param pass - The number of the diff running.
   * @returns True for a second sibling under one key.
   */
  function listedIn(identity: string, pass: number): boolean {
    const at = state.byIdentity.get(identity);

    return at !== undefined && state.elements.get(at)?.listed === pass;
  }

  /**
   * Tells whether the element at an identity already stands under a new element: its children are all new, so a
   * keyed child found there was made by a sibling before it under the same key, also in an earlier part.
   *
   * @param identity - The identity of the keyed child.
   * @param parent - The new element whose children are made.
   * @returns True for a second sibling under one key.
   */
  function standsUnder(identity: string, parent: Element): boolean {
    const at = state.byIdentity.get(identity);

    return at !== undefined && state.elements.get(at)?.parent === parent.entity;
  }

  /**
   * Places one child of a list `diffChildrenAt` diffs. A keyed child whose key a sibling before it took in this diff is
   * left out before it reaches the element of the first, with one map read; the element a keyed child placed is
   * stamped with the number of this diff: the element of the entity `diffNode` answered, which for a component is the
   * element its view returned. An unkeyed child pays nothing.
   *
   * @param root - The root being reconciled.
   * @param parent - The element whose children are diffed.
   * @param node - The child of this render.
   * @param index - Its position among its siblings.
   * @param identity - Its identity.
   * @param instance - The identity of the nearest component instance.
   * @param pass - The number of the diff running.
   * @returns The entity it placed, or `undefined` when it was left out or a component threw before its first view.
   */
  function diffChild(
    root: Root,
    parent: Element,
    node: DescriptionNode,
    index: number,
    identity: string,
    instance: string | undefined,
    pass: number
  ): Entity | undefined {
    if (node.key === undefined) return diffNode(root, parent, node, index, identity, instance);

    if (listedIn(identity, pass)) {
      skipDuplicate(parent, node.key);

      return undefined;
    }

    const entity = diffNode(root, parent, node, index, identity, instance);
    const element = entity === undefined ? undefined : state.elements.get(entity);

    if (element !== undefined) element.listed = pass;

    return entity;
  }

  /**
   * Makes one child of a new element, for `enterChildren`. A keyed child whose key a sibling before it took is left
   * out, also when the first was made in an earlier part.
   *
   * @param root - The root being built.
   * @param parent - The new element whose children are made.
   * @param node - The child.
   * @param index - Its position among its siblings.
   * @param instance - The identity of the nearest component instance.
   * @returns The entity it made, or `undefined` when it was left out or a component threw before its first view.
   */
  function enterChild(
    root: Root,
    parent: Element,
    node: DescriptionNode,
    index: number,
    instance: string | undefined
  ): Entity | undefined {
    const identity = identityOf(parent.identity, node, index);

    if (node.key !== undefined && standsUnder(identity, parent)) {
      skipDuplicate(parent, node.key);

      return undefined;
    }

    return diffNode(root, parent, node, index, identity, instance);
  }

  /**
   * Registers the key of an element with `world`, so `entityOf` answers for it.
   *
   * @param root - The root the element belongs to.
   * @param element - An element of the root on the screen.
   */
  function shareKey(root: Root, element: Element): void {
    if (element.key === undefined || isOwnKey(element.key)) return;

    element.dropKey = ctx.deps.world.projection.registerKey(root.name, element.key, element.entity);
  }

  /**
   * The resolved style of an element. A row of a windowed scroll is laid out at the row height,
   * whatever its style says.
   *
   * @param parent - The parent of the element.
   * @param node - The node of this render.
   * @param is - The state flags of the element.
   * @returns The style.
   */
  function styleFor(
    parent: Element | undefined,
    node: DescriptionNode,
    is: IsFlags
  ): ResolvedStyle {
    return range.rowStyle(parent, node, modules.styles.resolveElement(styleOf(node), is));
  }

  /**
   * Creates one element and its subtree. An element of a root built aside is marked as the build's
   * right after its spawn, before `applyFirst` gives it a visual: the renderer holds its view, and a
   * discard takes it with the rest (spec 31).
   *
   * @param root - The root being reconciled.
   * @param parent - The parent element, or nothing for a root element.
   * @param node - The node to place.
   * @param identity - The identity of the element.
   * @param instance - The identity of the nearest component instance.
   * @param index - Its place among the element children of its parent.
   * @returns The new entity.
   */
  function enter(
    root: Root,
    parent: Element | undefined,
    node: DescriptionNode,
    identity: string,
    instance: string | undefined,
    index: number
  ): Entity {
    checkTag(node);

    const entity = ecs.spawn(UI_OWNER, []);
    const aside = isAside(root.entity);

    if (aside) ctx.deps.world.projection.adopt(entity);

    const is = isFlagsOf(node, {
      pressed: false,
      hover: false,
      focus: false,
      covered: root.covered
    });
    const element: Element = {
      entity,
      identity,
      type: node.type,
      key: node.key,
      index,
      cause: state.building ?? "change",
      rebuilds: 0,
      parentType: parent?.type,
      root: root.entity,
      node,
      style: styleFor(parent, node, is),
      is,
      rect: { x: 0, y: 0, w: 0, h: 0 },
      previous: { x: 0, y: 0, w: 0, h: 0 },
      moved: true,
      fit: 1,
      rest: identityPose(),
      handles: [],
      loop: undefined,
      motion: node.props.motion as ElementMotion | undefined,
      parent: parent?.entity,
      children: [],
      instance,
      live: false,
      entered: false,
      dropKey: undefined,
      extras: extrasMap(),
      extraHandles: handleMap(),
      landing: undefined,
      holding: undefined,
      warnedOwned: nameSet(),
      warned: nameSet(),
      scrolledIn: range.isMoving(),
      look: undefined,
      listed: 0
    };

    state.styled += 1;
    state.elements.set(entity, element);
    state.byIdentity.set(identity, entity);
    trackHost(state, element);
    registerKey(root, element);

    if (element.type === "input") fields.enter(element);
    if (element.type === "scroll") {
      state.scrolls.add(entity);
      element.scroll = scrollMotionOf(node);
    }

    if (element.type === ANCHOR) state.anchors.set(entity, createAnchor());

    modules.layout.attach(element);
    // The style is on the layout node: from here an equal description keeps it.
    element.basis = { epoch: state.epoch, rowHeight: range.rowHeightOf(parent, node) };

    const nodes = childrenOf(node, range.slotsFor(element), element.scroll?.axis);

    // Past the frame's budget a root built aside makes the element and leaves its children for a
    // later frame (spec 33 A2). On a live root, a subtree wholly behind its clip is built in parts (spec 33 G).
    if (aside && parts.parks() && nodes.length > 0) parts.park(root, element, nodes, instance, 0);
    else if (aside) enterChildren(root, element, nodes, instance, 0);
    else if (!clipped.takes(root, parent, element, nodes, instance)) {
      diffChildren(root, element, nodes, instance);
    }

    root.needsSolve = true;

    return entity;
  }

  /**
   * The parent element of an element.
   *
   * @param element - The element.
   * @returns The parent, or `undefined` for a root element.
   */
  function parentOf(element: Element): Element | undefined {
    return element.parent === undefined ? undefined : lookup(element.parent);
  }

  /**
   * The rect of the parent of an element.
   *
   * @param element - The element.
   * @returns The rect, or `undefined` for a root element.
   */
  function parentRect(element: Element): Rect | undefined {
    return element.parent === undefined ? undefined : lookup(element.parent)?.rect;
  }

  /**
   * Writes the draw order of a live child again: its `zIndex` step and its place among its
   * siblings, so `renderer` sorts the siblings again. Nothing is written while the value stands;
   * a root keeps the order of its root.
   *
   * @param element - The element that changed or moved among its siblings.
   */
  function writeOrder(element: Element): void {
    if (element.parent === undefined) return;

    const current = ecs.get(element.entity, Order);
    const value = childOrder(element.style.zIndex, element.index);

    if (current === undefined) ecs.add(element.entity, Order({ value }));
    else if (current.value !== value) ecs.set(element.entity, Order, { value });
  }

  /**
   * Gives every child of a new list the place it has there: a live child whose place changed
   * writes its `Order` again; one that is not live yet takes it from `componentsOf`. A dev build
   * names a parent whose children spill over one `zIndex` step, once.
   *
   * @param parent - The element whose children were diffed.
   * @param next - Its children of this render, in markup order.
   * @param start - The first child whose place may have changed: 0, or the first one the rest of a
   *   list made in parts added.
   */
  function placeChildren(parent: Element, next: readonly Entity[], start = 0): void {
    for (let index = start; index < next.length; index += 1) {
      const entity = next[index];
      const element = entity === undefined ? undefined : state.elements.get(entity);

      if (element === undefined || element.index === index) continue;

      element.index = index;
      if (element.live) writeOrder(element);
    }

    if (typeof __MOKU_GAME_DEV__ === "undefined" || !__MOKU_GAME_DEV__) return;
    if (next.length < SIBLING_SPAN || parent.warned.has("too-many-children")) return;

    parent.warned.add("too-many-children");
    ctx.log.warn("ui:too-many-children", {
      key: parent.key ?? parent.identity,
      count: next.length
    });
  }

  /**
   * Logs every value of the `components` prop whose type the element owns, once per element and
   * name. The value is dropped and the element's own component stays as the tag wrote it.
   *
   * @param element - The element being mounted or patched.
   */
  function warnOwned(element: Element): void {
    for (const value of listedOf(element.node)) {
      const component = value.type.componentName;

      if (!ELEMENT_OWNED.has(component) || element.warnedOwned.has(component)) continue;

      element.warnedOwned.add(component);
      ctx.log.error("ui:component-owned", { key: element.key ?? element.identity, component });
    }
  }

  /**
   * Diffs the extras of a live element against the ones it added last time. A new name is added
   * and its rest recorded; a name that left is removed and its motion cancelled. A name whose
   * fields changed records its new rest and plays its `change` hook with the values before and
   * after and the routed hint; when the hook returns a motion, the track brings the value home and
   * nothing is written directly. Without a hook, or when it returns nothing or throws, the fields
   * are set without the ones its type gives to a plugin. The same fields write nothing, so a tween
   * a motion hook runs on one of them survives an unrelated re-render.
   *
   * @param element - The live element that changed.
   */
  function writeExtras(element: Element): void {
    const hasNoExtras = element.extras.size === 0 && listedOf(element.node).length === 0;

    if (hasNoExtras) return;

    // Read the extras of this render and warn about the ones the element owns itself.
    const next = extrasOf(element);

    warnOwned(element);
    removeLeftExtras(element, next);
    applyChangedExtras(element, next);

    // Remember them for the next diff.
    element.extras = next;
  }

  /**
   * Removes the extras that left the `components` prop, with the motion of their last change.
   *
   * @param element - The live element that changed.
   * @param next - The extras of this render, by component name.
   */
  function removeLeftExtras(element: Element, next: ReadonlyMap<string, AnyComponentValue>): void {
    for (const [name, previous] of element.extras) {
      if (next.has(name)) continue;

      cancelExtra(element, name);
      ecs.remove(element.entity, previous.type);
    }
  }

  /**
   * Plays or patches the changed fields of an extra the entity carries, never a field its type gives to a plugin. A
   * field this render dropped (an optional one it no longer declares, `Overlay.hudReturn`) cannot be patched away:
   * `ecs.set` merges, and a key holding `undefined` is no JSON, so the whole component would leave
   * `world.ecs.snapshot()` and the frame history. The value is then stored whole with `ecs.add`, as `dropsPoint` does:
   * the entity's fields without the dropped ones, the plugin's own as the entity carries them, and this render's patch
   * on top unless a `change` hook brings the numbers home. That add lands with the phase's commands, so the rest is
   * recorded from the value it stores. A render that drops nothing walks the previous value's keys and makes no more.
   * A field this render passes as `undefined` counts as dropped, and is never written as a key. A render that drops a
   * field writes the whole value at the end of the phase, so a `set` on the same extra later in that phase is replaced
   * when it lands.
   *
   * @param element - The live element that changed.
   * @param name - The extra's component name.
   * @param value - The extra of this render.
   * @param previous - Its value of the previous render.
   * @param next - Its value of this render, `value.value`.
   */
  function patchExtra(
    element: Element,
    name: string,
    value: AnyComponentValue,
    previous: object,
    next: object
  ): void {
    const owned = ecs.typeOf(name)?.owned ?? NO_OWNED;
    // The value stored in place of the entity's, made only at a drop.
    const stored = dropsField(previous, next, owned)
      ? withoutDropped(ecs.get(element.entity, asHandle(value.type)) ?? next, previous, next, owned)
      : undefined;

    recordRest(ctx, element, value, stored);

    const played = modules.layout.changeExtra(
      element,
      name,
      { previous, next },
      hintOf(state, element)
    );
    const patch = played ? undefined : definedOnly(livePatch(next, owned));

    if (stored !== undefined) {
      ecs.add(element.entity, { type: value.type, value: { ...stored, ...patch } });
    } else if (patch !== undefined) {
      ecs.set(element.entity, asHandle(value.type), patch);
    }
  }

  /**
   * Adds a new, tag or missing extra whole, and plays or patches the changed fields of the rest.
   * An extra with the same fields writes nothing.
   *
   * @param element - The live element that changed.
   * @param next - The extras of this render, by component name.
   */
  function applyChangedExtras(
    element: Element,
    next: ReadonlyMap<string, AnyComponentValue>
  ): void {
    for (const [name, value] of next) {
      const previous = element.extras.get(name);
      const isUnchanged = previous !== undefined && sameFields(previous.value, value.value);

      if (isUnchanged) continue;

      const needsAdd =
        previous === undefined ||
        previous.value === true ||
        value.value === true ||
        !ecs.has(element.entity, value.type);

      if (needsAdd) {
        ecs.add(element.entity, value);
        recordRest(ctx, element, value);

        continue;
      }

      patchExtra(element, name, value, previous.value, value.value);
    }
  }

  /**
   * Writes the visual and input components of a live element again. A visual or an input the
   * element no longer carries is removed, so a variant can trade the rectangle for a nine-slice and
   * back, and a button that became disabled stops answering the gate; a visual traded away takes
   * the motion of its `change` hook with it. `Scroll`, `Scrollable` and `ScrollState` are only ever
   * added: where a scroll stands belongs to the finger and the scroll step, and a new look or a new
   * rect never resets it. The look is recorded as the rest of the visual before it is written, so
   * the rest the world holds is always the one the element is drawn with (a restore brings it back
   * to exactly that) and a `change` hook of the visual brings it home with `toRest`. The extras of
   * the `components` prop are diffed last. Every call is one write pass of `UiCounters`. A write
   * whose markup says the same `content`, `style` and `bind` as the last one (a moved rect, a restyle, a
   * render that changed another prop) leaves the entity's `Text.content` and `Text.style` alone, so
   * what a game's system wrote there stays (F167).
   *
   * @param element - The element that changed.
   * @param keepsText - Whether the markup's `content`, `style` and `bind` say what they said.
   * @param keepsKey - Whether the text style key of this frame is the one before; a new one is
   *   written into `Text.style` even when the markup says the same (F182).
   * @param moved - Whether a solve or the anchor pass only moved the element: its visual takes the
   *   fields of its rect alone (`writeVisual`, F249).
   * @param quiet - Whether that move is quiet: a visual with a `change` hook takes its rect fields at once too,
   *   and the hook plays no more than the element's `change.Box` (F-FOLLOW-QUIET-VISUAL).
   */
  function writeLive(
    element: Element,
    keepsText: boolean,
    keepsKey = true,
    moved = false,
    quiet = false
  ): void {
    state.written += 1;
    textKept = keepsText;
    keyKept = keepsKey;
    movedOnly = moved;
    movedQuiet = moved && quiet;
    writeOrder(element);

    // Remove the visuals and inputs the element no longer carries. Per restyle: the two lists are
    // read as they come, with no joined copy and no closure per type.
    const visuals = visualOf(element);
    const inputs = keptInputsOf(element);

    for (const type of LIVE_TYPES) {
      const isDropped = !carries(visuals, type) && !carries(inputs, type);

      if (isDropped && ecs.has(element.entity, type)) {
        cancelExtra(element, type.componentName);
        ecs.remove(element.entity, type);
      }
    }

    // The look about to be written is the rest of the visual.
    for (const value of visuals) recordRest(ctx, element, value);

    // Add the ones the entity lacks; patch the fields of the rest, but never a tag or a scroll's state.
    for (const value of visuals) writeVisual(element, value);
    for (const value of inputs) writeValue(element, value);

    writeExtras(element);
  }

  /**
   * Writes the visual of a live element. Without a `change` hook of its name, or for a visual
   * traded in, it is written like every other value; on an element a solve only moved, the same
   * visual takes the fields of its rect alone (`writeMoved`, F249). With a hook, the look decides
   * what is written (`writeLook`, F85): nothing for the same look, the other fields alone, or the
   * hook's play, after which the track brings the numbers home; an element held for the swap of a
   * scene build plays none and is written whole. A quiet move (an anchor whose size follows its
   * targets, a root whose slot changed) plays no hook: the visual takes the fields of its rect at
   * once, as its `Box` does (F-FOLLOW-QUIET-VISUAL). Only a track of the hook still running toward
   * the old rest makes the hook play again, so it ends at the new one.
   *
   * @param element - The live element.
   * @param value - The visual of this render.
   */
  function writeVisual(element: Element, value: AnyComponentValue): void {
    const look = element.look;

    element.look = value;

    // Per restyle: one property read decides for an element with no `change` hook of its visual.
    const isHooked = element.motion?.change?.[value.type.componentName] !== undefined;
    // The look before, when it is one of this visual: a visual traded in has none to start from.
    const previous = look === undefined || look.type !== value.type ? true : look.value;
    const next = value.value;

    // No hook: what the render changed is written, what a motion or a system wrote since in the rest stays.
    if (!isHooked) {
      writeUnhooked(element, value, previous === true);

      return;
    }

    // A hook decides the write: what ui wrote without one is no longer the look before.
    element.written = undefined;

    // A quiet move lands the rect's fields, as the `Box` lands: a hook would take a follow for a change of the look. A
    // track of the hook still running aims at the old rest, so the hook plays again and aims it at the new one.
    const lands =
      movedQuiet &&
      previous !== true &&
      element.extraHandles.get(value.type.componentName)?.active() !== true &&
      !dropsDetail(element.entity, value);

    if (lands && writeMoved(element, value)) return;

    // Written whole, as before F85: nothing to compare, a value the entity lacks, or a sprite that drops its `detail`
    // (a patch would keep it).
    const writesWhole =
      previous === true ||
      next === true ||
      !ecs.has(element.entity, value.type) ||
      dropsDetail(element.entity, value);

    if (writesWhole) {
      writeValue(element, value);

      return;
    }

    // A hook may play: the look of this render against the one before decides the write.
    writeLook(lookWriter, element, value, previous, next);
  }

  /**
   * Writes the fields of the visual of a moved element that its rect gives (`movedFieldsOf`): its
   * size, an image's alpha while it is or was sized to nothing, a wrapped text's box. Never a field
   * `leftAlone` keeps.
   *
   * @param element - The moved live element.
   * @param value - The visual of this render, the same type as its look before.
   * @returns False when the entity lacks the visual or ui knows no rect fields of it: it is written whole.
   */
  function writeMoved(element: Element, value: AnyComponentValue): boolean {
    const { type } = value;
    const fields = movedFieldsOf(element, type);

    const writesWhole =
      fields === undefined || value.value === true || !ecs.has(element.entity, type);

    if (writesWhole) return false;

    const name = type.componentName;
    const owned = leftAlone(element, type, ecs.typeOf(name)?.owned ?? NO_OWNED);
    const patch = keptMovedPatch(movedPatches, name, value.value, fields, owned);

    if (patch === undefined) return true;

    ecs.set(element.entity, asHandle(type), patch);
    takeLanded(element, type, value.value, fields, patch, owned);

    return true;
  }

  /**
   * Takes the fields a moved write just landed from the track a hook started on the visual (F-FOLLOW-QUIET-ENTER). That
   * track (an `enter` that brings the whole visual home) aims at the old rest and would write the old size back next
   * frame: a 0 ms track of the landed fields takes them from it, and it plays on in its other fields. A follow or any
   * other move takes from the noted track (`element.landing`) only while that track still runs. The track is then
   * forgotten, so a later move starts nothing more and a track nobody noted (a timeline) is never taken from. Only the
   * fields of an axis that changed (`takenFieldsOf`): a move of the position alone leaves the track growing, and a new
   * height leaves it the width. Never while a track of the rect that repeats forever runs (`element.holding`): it holds
   * the fields, and a take would end it.
   *
   * @param element - The moved live element.
   * @param type - The type of its visual.
   * @param look - The value of its visual this render.
   * @param moved - The fields the moved write wrote (`movedFieldsOf`).
   * @param patch - The fields just landed.
   * @param owned - The fields left alone.
   */
  function takeLanded(
    element: Element,
    type: AnyComponentType,
    look: object,
    moved: readonly string[],
    patch: object,
    owned: readonly string[]
  ): void {
    const { landing } = element;
    const fields = landing === undefined ? undefined : takenFieldsOf(element, type);

    // A move of the position alone, or of an axis the visual is not sized by, leaves the track growing, still noted.
    if (landing === undefined || fields === undefined) return;

    element.landing = undefined;

    // The noted track is forgotten either way; it is taken from only while it runs and no endless track holds the size.
    const takes = landing.active() && element.holding?.active() !== true;

    if (!takes) return;

    // Both axes take the patch just written; one axis takes its own fields alone, from a record kept per field list.
    // The lists are frozen constants of `visual.ts`, so identity tells which: a copied list would take the second way.
    const taken =
      fields === moved
        ? patch
        : keptMovedPatch(takenOf(fields), type.componentName, look, fields, owned);

    if (taken === undefined) return;

    ctx.deps.world.projection
      .viewOf(element.entity, UI_OWNER)
      ?.tween(type as ComponentType<object>, taken, LAND_NOW);
  }

  /**
   * The kept patches of one list of taken fields (`takenFieldsOf`), made the first time that list is taken.
   *
   * @param fields - The frozen list of the fields taken.
   * @returns Its patches, by component name.
   */
  function takenOf(fields: readonly string[]): Map<string, KeptFields> {
    let patches = takenPatches.get(fields);

    if (patches === undefined) {
      patches = new Map();
      takenPatches.set(fields, patches);
    }

    return patches;
  }

  /**
   * Writes the visual of a live element with no `change` hook of it (F-STYLE-OVER-MOTION). A visual traded in, a value
   * the entity lacks or a sprite that drops its `detail` is written whole. Else a moved element takes the fields of its
   * rect alone (`writeMoved`, F249), and a render of the same visual the fields it changed against what ui last wrote
   * (`writeChanged`): a field the style says again keeps what a motion or a game's system left there, so a panel faded
   * to 0 stays at 0 through a new viewport, and a `view.set` of an `enter` stays through a render that widens it. What
   * ui wrote is kept for the next write: whole (`keepWritten`), the changed fields in place, the moved fields marked
   * not written (`forgetWritten`), so a restyle reads each field once and a move reads none.
   *
   * @param element - The live element.
   * @param value - The visual of this render.
   * @param traded - The look before is not one of this visual.
   */
  function writeUnhooked(element: Element, value: AnyComponentValue, traded: boolean): void {
    const { type } = value;
    const patches = !traded && !dropsDetail(element.entity, value);

    // Moved: the fields of its rect are written, and marked so the next write writes them again; nothing is read.
    if (patches && movedOnly && writeMoved(element, value)) {
      forgetWritten(element, movedFieldsOf(element, type) ?? NO_OWNED);

      return;
    }

    // Written again: the changed fields, and the record brought up to date with them.
    if (patches && !movedOnly && writeChanged(element, value)) return;

    writeValue(element, value);
    keepWritten(
      element,
      value.value,
      leftAlone(element, type, ecs.typeOf(type.componentName)?.owned ?? NO_OWNED)
    );
  }

  /**
   * Writes the fields of the visual of a live element whose value is not the one ui last wrote (`keptChangedPatch`),
   * never a field `leftAlone` keeps.
   *
   * @param element - The live element, the same visual as its look before.
   * @param value - The visual of this render.
   * @returns False when nothing was written before, the value is a tag or the entity lacks it: it is written whole.
   */
  function writeChanged(element: Element, value: AnyComponentValue): boolean {
    const { type } = value;
    const last = element.written;

    if (last === undefined || value.value === true || !ecs.has(element.entity, type)) return false;

    const name = type.componentName;
    const owned = leftAlone(element, type, ecs.typeOf(name)?.owned ?? NO_OWNED);
    const patch = keptChangedPatch(changedPatches, name, value.value, last, owned);

    if (patch !== undefined) ecs.set(element.entity, asHandle(type), patch);

    return true;
  }

  /**
   * Writes the fields of a visual that are no number, while a `change` hook brings the numbers
   * home, never a field its type gives to a plugin.
   *
   * @param element - The live element.
   * @param value - The fields of the visual of this render.
   * @param type - Its component type.
   */
  function writeOthers(element: Element, value: object, type: AnyComponentType): void {
    const owned = leftAlone(element, type, ecs.typeOf(type.componentName)?.owned ?? NO_OWNED);
    const others = otherFields(value, owned);

    if (others !== undefined) ecs.set(element.entity, asHandle(type), others);
  }

  /**
   * Tells whether a value is the `Tappable` of a button that stopped asking for its press point
   * while the entity still carries `point: true`. A patch keeps the fields it leaves out, so that
   * value replaces the stored one whole.
   *
   * @param entity - The element's entity.
   * @param value - The value of this render.
   * @returns True when the stored `Tappable` has the flag and the new one has not.
   */
  function dropsPoint(entity: Entity, value: AnyComponentValue): boolean {
    if (value.type !== Tappable || value.value === true) return false;

    return ecs.get(entity, Tappable)?.point === true && !("point" in value.value);
  }

  /**
   * Tells whether a value is the `Sprite` of an image whose `detail` prop was removed while the entity still carries
   * `detail` (spec 37): a patch keeps the fields it leaves out, so the stored value is replaced, back to the renderer's
   * pick. A live patch and an element reused for a node without the prop both meet it.
   *
   * @param entity - The element's entity.
   * @param value - The value of this render.
   * @returns True when the stored `Sprite` has `detail` and the new one has not.
   */
  function dropsDetail(entity: Entity, value: AnyComponentValue): boolean {
    if (value.type !== Sprite || value.value === true) return false;

    return ecs.get(entity, Sprite)?.detail !== undefined && !("detail" in value.value);
  }

  /**
   * The stored `Sprite` of an element without its `detail`, this render's patch over it: the fields ui leaves alone (a
   * size a game's system writes, F111) stay as the entity carries them.
   *
   * @param entity - The element's entity.
   * @param patch - The fields this render writes.
   * @returns The whole value to store.
   */
  function withoutDetail(entity: Entity, patch: Partial<SpriteValue>): SpriteValue {
    // Once per removal of the prop: the stored fields but `detail`.
    // eslint-disable-next-line sonarjs/no-unused-vars -- named only to leave it out of `kept`.
    const { detail: _dropped, ...kept } = ecs.get(entity, Sprite) ?? Sprite.defaults;

    return { ...kept, ...patch };
  }

  /**
   * The fields a write of the current pass leaves alone: those of `fieldsLeftAlone`, and on the
   * `Text` of a write with no new content in the markup its content, and its style too unless the
   * frame names another key for it (a style a named format answers always stays).
   *
   * @param element - The live element.
   * @param type - The component type of the value.
   * @param owned - The fields its type gives to a plugin.
   * @returns The fields left alone: a list of the module, never a new one, for a kept text.
   */
  function leftAlone(
    element: Element,
    type: AnyComponentType,
    owned: readonly string[]
  ): readonly string[] {
    if (type !== Text || !textKept) return fieldsLeftAlone(element, type, owned);

    const styleKept = keyKept || namesFormat(element);

    return styleKept ? TEXT_KEPT : TEXT_CONTENT_KEPT;
  }

  /**
   * Writes one visual or input value onto a live element: added when the entity lacks it, else
   * its fields patched, but never a tag or the state of a scroll, and never a field its type gives
   * to a plugin. A `Tappable` that drops `point` is added again: it replaces the stored one whole. A `Sprite` that
   * drops `detail` is stored whole without it, the fields left alone kept.
   *
   * @param element - The live element.
   * @param value - The value of this render.
   */
  function writeValue(element: Element, value: AnyComponentValue): void {
    if (!ecs.has(element.entity, value.type) || dropsPoint(element.entity, value)) {
      ecs.add(element.entity, value);

      return;
    }

    if (value.value === true || SCROLL_STATE.has(value.type.componentName)) return;

    const typeOwned = ecs.typeOf(value.type.componentName)?.owned ?? NO_OWNED;
    const owned = leftAlone(element, value.type, typeOwned);
    const patch = keptLivePatch(
      ctx.state.layout.livePatches,
      value.type.componentName,
      value.value,
      owned
    );

    // A removed `detail`: the whole sprite without it, so the renderer picks again (spec 37).
    if (dropsDetail(element.entity, value)) {
      ecs.add(element.entity, { type: value.type, value: withoutDetail(element.entity, patch) });

      return;
    }

    ecs.set(element.entity, asHandle(value.type), patch);
  }

  /**
   * Compares the node of this render with the one a live element was last patched from. The
   * resolved style is kept, and `styles.resolveElement` not called, while the raw `style` says the
   * same by value, the state flags are the same, and what a style is resolved on stands: the
   * epoch of the jsx state, which a new viewport ends, and the row height of a windowed row. The element is unchanged when its style is kept and its `content` and every
   * prop of `WRITTEN` say the same too. A plain object and an array are compared by value;
   * anything else by identity: a function, a `Set`, a `Map`, a `Date`, a class instance. The
   * same object always says the same: one changed in place is not seen.
   *
   * @param root - The root being reconciled: its covered flag is one of the state flags.
   * @param element - The element that stayed.
   * @param node - The node of this render.
   * @param parent - The element whose children are diffed, when it is the parent of `element`.
   * @returns The flags and the style of this render, and what they change.
   */
  function compare(
    root: Root,
    element: Element,
    node: DescriptionNode,
    parent: Element | undefined
  ): Change {
    // Each prop is read from each node once: a props object has the shape of its tag and its markup, so the
    // read is a lookup in a table of shapes, and a patch of a root of hundreds of elements makes thousands.
    const before = element.node.props;
    const after = node.props;
    // The flags the node and the root give, checked against the element's own first: while they
    // hold, the element keeps its flags object and none is built.
    const declared = after.state as Partial<IsFlags> | undefined;
    const kept = element.is;
    const flagsHold =
      kept.covered === root.covered &&
      kept.disabled === (declared?.disabled === true) &&
      kept.active === (declared?.active === true) &&
      kept.selected === (declared?.selected === true);
    const is = flagsHold
      ? kept
      : isFlagsOf(node, {
          pressed: kept.pressed,
          hover: kept.hover,
          focus: kept.focus,
          covered: root.covered
        });

    // What a style is resolved on besides the node itself.
    const rowHeight = range.rowHeightOf(parent, node);
    const stands = element.basis?.epoch === state.epoch && element.basis.rowHeight === rowHeight;

    // Keep the resolved style while the raw one and the flags say the same; else resolve again.
    const sameStyle = sameValue(before.style, after.style);
    const keepsStyle = stands && sameStyle && sameValue(element.is, is);
    const style = keepsStyle ? element.style : styleFor(parent, node, is);
    const sameContent = sameValue(before.content, after.content);
    const sameBind = sameValue(before.bind, after.bind);

    // A kept style names the key it named, and a raw style that says the same the key it wrote; else two
    // property reads: a new viewport may resolve the same markup to another key (F182).
    const keepsKey =
      keepsStyle || namedKeyOf(element.style, before.style) === namedKeyOf(style, after.style);

    // One object per reconciler, written in place: the patch reads it before the next compare.
    change.is = is;
    change.style = style;
    change.rowHeight = rowHeight;
    change.resolved = !keepsStyle;
    change.moved = !keepsStyle && modules.layout.affectsRect(element.style, style);
    change.measures = !stands || !sameStyle || !sameContent;
    change.keepsText = sameStyle && sameContent && sameBind;
    change.keepsKey = keepsKey;
    change.unchanged = keepsStyle && sameContent && sameBind && writesSame(before, after);

    return change;
  }

  /**
   * Writes what a patch changed on one element: its style onto the layout node when a rect or a
   * measure may move, which asks the root for a solve; then, on a live element, its visual, its
   * input and its extras, and its rest pose when no rect moved.
   *
   * @param root - The root being reconciled.
   * @param element - The element, its node, flags and style of this render already set.
   * @param change - What the patch found.
   */
  function rewrite(root: Root, element: Element, change: Change): void {
    // Read at once: the record is the reconciler's one, written again by the next compare.
    const { moved, keepsText, keepsKey } = change;
    const applies = moved || change.measures;

    // One style pass: the style was resolved again, or is written onto the layout node again.
    if (change.resolved || applies) state.styled += 1;

    if (applies) {
      modules.layout.applyStyle(element);
      root.needsSolve = true;
    }

    if (!element.live) return;

    writeLive(element, keepsText, keepsKey);

    // A new look that moves no rect moves the rest pose now; a new rect waits for the solve.
    if (moved) deferRepose(element);
    else modules.layout.repose(element, parentRect(element), false, hintOf(state, element));
  }

  /**
   * Leaves the rest pose of a live element whose layout fields were written to the solve, and keeps it on the list the
   * solve reposes at its end: the rect may come out the same, and then the application of the solve does not reach
   * the element (F244).
   *
   * @param element - The restyled element.
   */
  function deferRepose(element: Element): void {
    if (element.restyled === true) return;

    element.restyled = true;
    restyledList.push(element);
  }

  /**
   * Reposes the elements a restyle left to this solve that its application did not reach: their rects stayed, their
   * look may not have. An element the anchor pass places, and one on its way out, keeps the pose its owner gives it.
   * The list is emptied in place.
   */
  function reposeRestyled(): void {
    while (restyledList.length > 0) {
      const element = restyledList.pop();

      if (element?.restyled !== true) continue;

      element.restyled = false;

      const posed = isPosedHere(element);

      if (posed) modules.layout.repose(element, parentRect(element), false, hintOf(state, element));
    }
  }

  /**
   * Tells whether the solve owns the pose of a restyled element: it is still this element and live, no anchor places
   * it, and neither it nor an element above it is leaving.
   *
   * @param element - A restyled element.
   * @returns True when the solve reposes it.
   */
  function isPosedHere(element: Element): boolean {
    const current = element.live && state.elements.get(element.entity) === element;
    const anchored = state.anchors.size > 0 && isAnchored(element, lookup);

    if (!current || anchored) return false;

    let at: Element | undefined = element;

    // Per restyled element only: the walk up to its root, one set lookup a level.
    while (at !== undefined) {
      if (state.exiting.has(at.entity)) return false;

      at = at.parent === undefined ? undefined : lookup(at.parent);
    }

    return true;
  }

  /**
   * Updates one live element from its new node. An element whose description says what it said is
   * neither styled nor written: no `styles.resolveElement`, no `layout.applyStyle`, no solve asked
   * for, no component set, no rest recorded, no rest pose moved. What still runs for it reads a
   * prop the comparison leaves out, or costs nothing: the check of a windowed scroll's props; the
   * node of this render kept on the element, which the hosts, the rows of a windowed scroll, a
   * text field and the measure of a text read later; its motion, whose identity alone changes
   * nothing written (F168), and its instance; the host set;
   * the props of a text field; the loop of a new motion; and the diff of its children.
   *
   * @param root - The root being reconciled.
   * @param element - The element that stayed.
   * @param node - The node of this render.
   * @param instance - The identity of the nearest component instance.
   * @param parent - The element whose children are diffed: the parent of `element`, which is not looked up again.
   */
  function patch(
    root: Root,
    element: Element,
    node: DescriptionNode,
    instance: string | undefined,
    parent: Element | undefined
  ): void {
    checkWindow(node);
    warnAxis(element, node);

    // The element the diff came from is its parent: a lookup is for an element the diff reached another way.
    const change = compare(
      root,
      element,
      node,
      element.parent === parent?.entity ? parent : parentOf(element)
    );
    // The record is the reconciler's one: what the patch reads after a call out is taken now.
    const { unchanged, rowHeight } = change;
    const motion = node.props.motion as ElementMotion | undefined;
    const loopChanged = !sameLoop(element.motion?.loop, motion?.loop);
    const motionChanged = motion !== element.motion;

    // The guard is inline and positive: a release build drops the count (spec 16 U5.2).
    if (typeof __MOKU_GAME_DEV__ !== "undefined" && __MOKU_GAME_DEV__) {
      countRebuild(element, element.motion?.loop, motion?.loop);
    }

    // A changed element has no basis until its write went through: a patch that throws on the way
    // is done in full at the next render, not taken for one that says the same.
    // Marked stale in place (an epoch no frame has): a `delete` would leave the element's fields in dictionary mode.
    if (!unchanged && element.basis !== undefined) element.basis.epoch = NO_EPOCH;

    // A `change.Box` hook that went may have kept the two rects it was handed: the solve writes moves into them from
    // now on, so the element takes its own copies (F244).
    const boxHookLeft =
      motionChanged &&
      element.motion?.change?.Box !== undefined &&
      motion?.change?.Box === undefined;

    if (boxHookLeft) {
      element.rect = { ...element.rect };
      element.previous = { ...element.previous };
    }

    element.node = node;
    element.is = change.is;
    element.style = change.style;
    element.motion = motion;
    element.instance = instance;
    trackHost(state, element);

    if (element.type === "input") fields.patch(element);

    // A new loop replaces the running one, and a motion without a loop stops it. An element that
    // has not entered yet starts the loop of its motion when it enters.
    if (loopChanged && element.entered) modules.layout.loop(element);

    if (!unchanged) {
      rewrite(root, element, change);
      keepBasis(element, state.epoch, rowHeight);
    }

    // A dev build names a `change` hook of a new motion the element will not play.
    const isDev = typeof __MOKU_GAME_DEV__ !== "undefined" && __MOKU_GAME_DEV__;

    if (isDev && motionChanged && element.live) warnIdleChanges(ctx, element);

    diffChildren(
      root,
      element,
      childrenOf(node, range.slotsFor(element), element.scroll?.axis),
      instance
    );
  }

  /**
   * Warns once when a render gives a live scroll another `axis`: it keeps the one it spawned with.
   *
   * @param element - The element being patched.
   * @param node - The node of this render.
   */
  function warnAxis(element: Element, node: DescriptionNode): void {
    const axis = element.scroll?.axis;

    if (axis === undefined || axis === axisOf(node) || element.warned.has("scroll-axis-fixed")) {
      return;
    }

    element.warned.add("scroll-axis-fixed");
    ctx.log.warn("ui:scroll-axis-fixed", { key: element.key ?? element.identity, axis });
  }

  /**
   * Counts a patch that brings a loop of another reference that is not really another loop: the
   * same fingerprint, or a hook with none. A loop whose fingerprint changes is a loop that really
   * changes, and resets the count. At three in a row the element is named, once: its motion is
   * built in a view body and belongs at module level.
   *
   * @param element - The element being patched.
   * @param previous - The loop hook it runs.
   * @param next - The loop hook of this render.
   */
  function countRebuild(element: Element, previous: unknown, next: unknown): void {
    const rebuilt =
      previous !== undefined &&
      next !== undefined &&
      previous !== next &&
      (sameLoop(previous, next) || printOf(previous) === undefined || printOf(next) === undefined);

    element.rebuilds = rebuilt ? element.rebuilds + 1 : 0;

    if (element.rebuilds < REBUILDS_WARNED || element.warned.has("motion-rebuilt")) return;

    element.warned.add("motion-rebuilt");
    ctx.log.warn("ui:motion-rebuilt", {
      key: element.key ?? element.identity,
      fingerprinted: printOf(next) !== undefined
    });
  }

  /**
   * Expands a component node with its instance, so the view runs with the local state of that
   * identity. The subtree to place goes to `expandedNode`, the instance it belongs to to
   * `expandedInstance`: no object is built, and the caller reads both before it places anything.
   *
   * @param node - The node the markup wrote.
   * @param identity - Its identity.
   */
  function expand(node: DescriptionNode, identity: string): void {
    const definition = state.components.get(node.type);

    if (definition === undefined) {
      expandedNode = node;
      expandedInstance = undefined;

      return;
    }

    const instance = instanceFor(state, identity, definition, node.props);

    instance.dirty = false;

    // The two are written after the view ran: nothing it does on the way can change them.
    const produced = runView(ctx, definition, instance, node.key);

    expandedNode = produced;
    expandedInstance = identity;
  }

  /**
   * Places one node: enter, patch, or exit and enter when the element at its identity is another
   * one now: a component whose view returned another tag or another key. The old element leaves
   * first, with its exit, so the new one takes the keys they share; the component itself stays and
   * keeps its local state.
   *
   * @param root - The root being reconciled.
   * @param parent - The parent element, or nothing.
   * @param node - The node the markup wrote.
   * @param index - Its position among its siblings.
   * @param identity - Its identity: `identityOf` the parent, the node and the index.
   * @param instance - The identity of the nearest component instance.
   * @returns The entity of the element, or `undefined` when a component view threw.
   */
  function diffNode(
    root: Root,
    parent: Element | undefined,
    node: DescriptionNode,
    index: number,
    identity: string,
    instance?: string
  ): Entity | undefined {
    // Expand a component into its view; the view it produced takes the key of the component node.
    expand(node, identity);

    const view = expandedNode;
    const expansion = expandedInstance;
    const owner = expansion ?? instance;
    const isComponentView = view !== undefined && expansion !== undefined;
    const effective = isComponentView ? withKey(view, node.key) : view;

    if (effective === undefined) return state.byIdentity.get(identity);

    // Patch the element at this identity when its tag and its key held; otherwise replace it.
    const existing = state.byIdentity.get(identity);
    const element = existing === undefined ? undefined : state.elements.get(existing);
    const isSame =
      element !== undefined && element.type === effective.type && element.key === effective.key;

    if (isSame) {
      patch(root, element, effective, owner, parent);

      return element.entity;
    }

    if (element !== undefined) replaceElement(element, identity);

    return enter(root, parent, effective, identity, owner, index);
  }

  /**
   * Exits the element a component's view returned before, at the component's own identity. The
   * instances under it are forgotten with it; the component's own instance stays: the local state
   * belongs to the component, which is still there.
   *
   * @param element - The element the view returned before.
   * @param identity - The identity of the component node.
   */
  function replaceElement(element: Element, identity: string): void {
    const own = state.instances.get(identity);

    exitElement(element, "change");
    if (own !== undefined) state.instances.set(identity, own);
  }

  /**
   * The identity of a child node: the string of the element that stood at its place, or of a child of a short list
   * that its key moved, when it is the one `identityOf` builds; else a new one. So two keyed siblings that swap places
   * build no string (F244 В).
   *
   * @param parent - The element whose children are diffed.
   * @param node - The node being placed.
   * @param index - Its position among its siblings.
   * @param old - The element that stood at that place at the last diff, if any.
   * @returns The identity.
   */
  function childIdentity(
    parent: Element,
    node: DescriptionNode,
    index: number,
    old: Element | undefined
  ): string {
    const head = parent.identity.length + 1;
    const stays = old !== undefined && old.parent === parent.entity;

    if (stays && isNameOf(old.identity, head, node, index)) return old.identity;

    const before = parent.children;

    // A key names the same child at any index: a short list is searched for it, as it is.
    if (node.key !== undefined && before.length <= SHORT_LIST) {
      // eslint-disable-next-line unicorn/no-for-loop -- the indexed walk allocates nothing, also cold.
      for (let at = 0; at < before.length; at += 1) {
        const entity = before[at];
        const sibling = entity === undefined ? undefined : state.elements.get(entity);

        if (sibling?.parent === parent.entity && isNameOf(sibling.identity, head, node, index)) {
          return sibling.identity;
        }
      }
    }

    return identityAt(parent.identity, node, index, old, parent.entity);
  }

  /**
   * Diffs the children of one element and re-places them once when the list changed. The old
   * children the render leaves out start their exit before any new child enters.
   *
   * @param root - The root being reconciled.
   * @param parent - The element whose children are diffed.
   * @param nodes - The children of this render.
   * @param instance - The identity of the nearest component instance.
   */
  function diffChildren(
    root: Root,
    parent: Element,
    nodes: readonly DescriptionNode[],
    instance: string | undefined
  ): void {
    // The scratch of this depth: a child's own diff runs one level deeper, on buffers of its own.
    const level = depth;

    depth += 1;

    try {
      diffChildrenAt(root, parent, nodes, instance, level);
    } finally {
      depth = level;
    }
  }

  /**
   * The diff of `diffChildren` on the scratch buffers of one depth: the identities of this render
   * and the entities they placed, counted, so an element whose children stayed builds no array, no
   * set and no string, and keeps its child list. A keyed child whose key a sibling before it took
   * is left out and logged, before it reaches the layout.
   *
   * @param root - The root being reconciled.
   * @param parent - The element whose children are diffed.
   * @param nodes - The children of this render.
   * @param instance - The identity of the nearest component instance.
   * @param level - The depth whose buffers this diff uses.
   */
  function diffChildrenAt(
    root: Root,
    parent: Element,
    nodes: readonly DescriptionNode[],
    instance: string | undefined,
    level: number
  ): void {
    // A depth reached for the first time makes its two buffers; every later diff there reuses them.
    const identities = identityStack[level] ?? [];
    const placed = entityStack[level] ?? [];
    const before = parent.children;

    identityStack[level] = identities;
    entityStack[level] = placed;
    // This diff's own number: a child's diff, deeper, takes the next ones.
    listPass += 1;

    const pass = listPass;

    // The old children this render leaves out leave first, so a key a new child shares with one of
    // them, or with an element under it, is the new child's (F84). The walk that names the children
    // sees each old child at its index: while every one keeps its identity there and no child is
    // left over, none leaves, and `leaveOut` has nothing to find (and looks no child up again).
    let settled = before.length <= nodes.length;

    // eslint-disable-next-line unicorn/no-for-loop -- the indexed walk allocates nothing, also cold.
    for (let index = 0; index < nodes.length; index += 1) {
      const node = nodes[index];
      const old = before[index];

      if (node === undefined) {
        settled = false;
        continue;
      }

      const standing = old === undefined ? undefined : state.elements.get(old);
      const identity = childIdentity(parent, node, index, standing);

      identities[index] = identity;
      if (standing !== undefined && identity !== standing.identity) settled = false;
    }

    if (!settled) leaveOut(parent, identities, nodes.length);

    // Diff each child of this render; a component that threw before its first view has no entity.
    let count = 0;

    // eslint-disable-next-line unicorn/no-for-loop -- the indexed walk allocates nothing, also cold.
    for (let index = 0; index < nodes.length; index += 1) {
      const node = nodes[index];

      if (node === undefined) continue;

      const identity = identities[index] ?? identityOf(parent.identity, node, index);
      const entity = diffChild(root, parent, node, index, identity, instance, pass);

      if (entity === undefined) continue;
      placed[count] = entity;
      count += 1;
    }

    // The same children in the same order: the list stays, nothing leaves, nothing is placed again.
    if (sameEntities(placed, count, parent.children)) return;

    commitChildren(root, parent, placed.slice(0, count));
  }

  /**
   * Makes a changed list of children the parent's: an old child no entity of this render took leaves,
   * the new ones are drawn in the order of the render and laid out again, and the root solves again.
   *
   * @param root - The root being reconciled.
   * @param parent - The element whose children changed.
   * @param next - The entities of this render, in markup order.
   */
  function commitChildren(root: Root, parent: Element, next: Entity[]): void {
    // An old child no entity of this render took (one of two siblings under one key) leaves now.
    // A short list is searched as it is; a long one through a set, so a churn of a thousand rows stays linear.
    const kept = next.length > SHORT_LIST ? entitySet(next) : undefined;

    for (const old of parent.children) {
      if ((kept === undefined ? next.includes(old) : kept.has(old)) || state.exiting.has(old)) {
        continue;
      }

      const element = state.elements.get(old);

      if (element !== undefined) removeChild(parent, element);
    }

    parent.children = next;

    // Draw the children in the order of this render, then re-place them in the layout once, and solve again.
    placeChildren(parent, next);

    // The elements of the list, in a buffer of the reconciler that the layout only reads; emptied by the next commit.
    while (placing.length > 0) placing.pop();

    for (const entity of next) {
      const element = state.elements.get(entity);

      if (isElement(element)) placing.push(element);
    }

    modules.layout.place(parent, placing);
    root.needsSolve = true;
  }

  /**
   * Makes the children of a new element of a root built aside from the node at `from` on, after the
   * ones made before, and places only those it made: the ones before keep their places and their
   * Yoga nodes. While the root is built aside the rest of the list waits in its queue once the
   * frame's budget is spent (F201: a shop's track of 120 cards was made in one frame past its
   * budget); the first child of a call is always made, so a list always moves. A root shown
   * meanwhile makes the rest at once. A new element has no old children to leave, so nothing leaves
   * here. A keyed child whose key a sibling before it took is left out, as `diffChildrenAt` leaves it.
   *
   * @param root - The root built aside, or shown while its parts waited.
   * @param parent - The new element whose children are made.
   * @param nodes - Its children of the render it entered with.
   * @param instance - The identity of the nearest component instance.
   * @param from - The first node not made yet.
   */
  function enterChildren(
    root: Root,
    parent: Element,
    nodes: readonly DescriptionNode[],
    instance: string | undefined,
    from: number
  ): void {
    if (from >= nodes.length) return;

    const aside = isAside(root.entity);
    const start = parent.children.length;
    const next = [...parent.children];

    for (let index = from; index < nodes.length; index += 1) {
      const node = nodes[index];

      if (node === undefined) continue;

      if (index > from && aside && parts.stops()) {
        parts.park(root, parent, nodes, instance, index);
        break;
      }

      // A part of a subtree behind its clip stops where the frame's parts are over (spec 33 G).
      if (index > from && clipped.stops()) {
        clipped.park(parent, nodes, instance, index);
        break;
      }

      const entity = enterChild(root, parent, node, index, instance);

      if (entity !== undefined) next.push(entity);
    }

    if (next.length === start) return;

    parent.children = next;
    placeChildren(parent, next, start);
    modules.layout.append(
      parent,
      next
        .slice(start)
        .map(entity => state.elements.get(entity))
        .filter(element => isElement(element))
    );
    root.needsSolve = true;
  }

  /**
   * Takes out every old child of an element whose identity no node of this render has: its exit
   * starts, and everything under it plays its own, before a new child enters.
   *
   * @param parent - The element whose children are diffed.
   * @param identities - The identities of the children of this render, in markup order; a scratch
   *   buffer, of which the first `count` are this render's.
   * @param count - How many children this render has.
   */
  function leaveOut(parent: Element, identities: readonly string[], count: number): void {
    let listed: ReadonlySet<string> | undefined;
    const children = parent.children;

    // eslint-disable-next-line unicorn/no-for-loop -- the indexed walk allocates nothing, also cold.
    for (let index = 0; index < children.length; index += 1) {
      const old = children[index];
      const element = old === undefined ? undefined : state.elements.get(old);

      // A child that kept its place keeps its identity there: no set is built for a list that holds.
      if (element === undefined || (index < count && identities[index] === element.identity)) {
        continue;
      }

      // A short list is searched as it is; a long one through a set, built once.
      if (count <= SHORT_LIST) {
        if (!listsIdentity(identities, count, element.identity)) removeChild(parent, element);

        continue;
      }

      listed ??= identitySet(identities.slice(0, count));
      if (!listed.has(element.identity)) removeChild(parent, element);
    }
  }

  /**
   * Removes one child a render left out: its exit starts. A row that a range change took out of a
   * windowed scroll is not removed: it is dropped at once, with no exit motion.
   *
   * @param parent - The element whose children are diffed.
   * @param element - The child that leaves.
   */
  function removeChild(parent: Element, element: Element): void {
    if (range.dropsRowsOf(parent)) range.dropRow(element);
    else exitElement(element, "change");
  }

  /**
   * Starts the exit of an element and of everything under it. An element of a root built aside was
   * never seen: it goes at once, with no exit (spec 31). So does an element that has not entered: the
   * held view of a warm window opened on another item drops what only the warm item had (F220).
   *
   * @param element - The element that left the description.
   * @param cause - Why it leaves: `"change"` for a commit, `"mount"` when it goes with its screen.
   * @param leads - The element is the top of a root that goes with its screen.
   */
  function exitElement(element: Element, cause: MotionCause, leads = false): void {
    if (!element.entered || isAside(element.root)) {
      dropElement(element);

      return;
    }

    forgetSubtree(element);
    forgetInstances(state, element.identity);
    state.exiting.add(element.entity);
    exitSubtree(element, cause, false, leads);
  }

  /**
   * Plays the exit hook of an element and of everything under it, each told why it leaves. A child
   * keeps its rect and its `Exiting` tag until the whole subtree stopped moving. Under the top of a
   * root that goes with its screen and plays an exit of its own, the elements stand and go with it
   * (F55b): an exit of theirs would change the subtree in every frame of the top's, so a kept
   * picture of it would be drawn live through its filters.
   *
   * @param element - The element that leaves, or one of its children.
   * @param cause - Why the subtree leaves.
   * @param stands - The element stands under an exit that leads the leave: its own hook does not play.
   * @param leads - The element is the top of a root that goes with its screen.
   */
  function exitSubtree(
    element: Element,
    cause: MotionCause,
    stands: boolean,
    leads: boolean
  ): void {
    dropHost(state, element.entity);
    state.scrolls.delete(element.entity);

    // Its own exit, unless it stands under the one that leads.
    if (overlayOf(element) === undefined) {
      modules.layout.exit(element, cause, undefined, stands);
    } else {
      // The level of an overlay goes back with its exit motion, so the dim and the HUD are back before it goes.
      const span = createSpan();

      modules.layout.exit(element, cause, span, stands);
      exitOverlay(ctx, modules.layout, element, span);
    }

    if (element.type === "input") fields.exit(element);

    // Under a top that plays its exit with its screen, the children stand (F55b).
    const under = stands || (leads && !modules.layout.settled(element));

    for (const child of element.children) {
      const childElement = state.elements.get(child);

      if (childElement !== undefined) exitSubtree(childElement, cause, under, false);
    }
  }

  /**
   * Tells whether an exiting subtree stopped moving.
   *
   * @param element - The top of the subtree.
   * @returns True when no hook under it is still playing.
   */
  function subtreeSettled(element: Element): boolean {
    if (!modules.layout.settled(element)) return false;

    // Per exiting element and frame (two sweeps while anything leaves): an array `for…of`, no closure.
    for (const child of element.children) {
      const childElement = state.elements.get(child);

      if (childElement !== undefined && !subtreeSettled(childElement)) return false;
    }

    return true;
  }

  /**
   * Drops the identity, the key and the key registration of an element and of everything under
   * it, so `find` and `entityOf` stop answering for a subtree that is on its way out.
   *
   * @param element - The element that left the description.
   */
  function forgetSubtree(element: Element): void {
    state.byIdentity.delete(element.identity);

    const keys = state.byKey.get(element.root);

    if (element.key !== undefined && keys?.get(element.key) === element.entity) {
      keys.delete(element.key);
    }

    element.dropKey?.();
    element.dropKey = undefined;

    for (const child of element.children) {
      const childElement = state.elements.get(child);

      if (childElement !== undefined) forgetSubtree(childElement);
    }
  }

  /**
   * Despawns an exiting element and everything under it, and frees the Yoga nodes.
   *
   * @param element - The element whose motions finished.
   */
  function despawnTree(element: Element): void {
    for (const child of element.children) {
      const childElement = state.elements.get(child);

      if (childElement !== undefined) despawnTree(childElement);
    }

    modules.layout.free(element);

    // A text field being edited is done before it goes: a dropped row never passed an exit.
    if (element.type === "input") {
      fields.exit(element);
      fields.drop(element);
    }

    // A host that goes moves the hosts version, also one whose exit took it out of the host set
    // earlier: it still holds its views and a root may still be laid out in it until this despawn.
    if (hostsOf(element.node).length > 0) hostsMoved(state);

    state.hosts.delete(element.entity);
    state.scrolls.delete(element.entity);
    // An anchor that goes while a follow holds its position from a loop gives it back.
    state.anchors.get(element.entity)?.held?.();
    state.anchors.delete(element.entity);
    state.exiting.delete(element.entity);
    state.leading.delete(element.entity);
    state.overlays.delete(element.entity);
    state.elements.delete(element.entity);
    ecs.despawn(element.entity);
  }

  /**
   * Drops an element and everything under it at once, with no exit: its identity, its key and the
   * local state of its components are forgotten, its nodes freed and its entities despawned.
   *
   * @param element - An element of a root built aside that leaves before the swap.
   */
  function dropElement(element: Element): void {
    forgetSubtree(element);
    forgetInstances(state, element.identity);
    despawnTree(element);
  }

  /**
   * Despawns every exiting element whose motions finished, and closes a popup whose root is gone.
   */
  function sweep(): void {
    // Despawn the exiting subtrees that stopped moving; a frame with none walks no iterator.
    if (state.exiting.size > 0) sweepExiting();

    dropRemovedRoots();
  }

  /** Despawns the exiting subtrees that stopped moving. */
  function sweepExiting(): void {
    for (const entity of state.exiting) {
      const element = state.elements.get(entity);

      if (element === undefined) {
        state.exiting.delete(entity);

        continue;
      }

      // A root that left with its screen goes with its own exit: a longer one under it is cut (F55).
      const settled = state.leading.has(entity)
        ? modules.layout.settled(element)
        : subtreeSettled(element);

      if (!settled) continue;

      despawnTree(element);
    }
  }

  /**
   * Despawns every exiting element at once, finished or not, and drops the roots that were leaving:
   * what a restore or a load does, as a page reload would (F42).
   */
  function dropLeaving(): void {
    for (const entity of state.exiting) {
      const element = state.elements.get(entity);

      if (element === undefined) state.exiting.delete(entity);
      else despawnTree(element);
    }

    dropRemovedRoots();
  }

  /**
   * Drops every removed root whose element tree is gone, and closes its popup.
   */
  function dropRemovedRoots(): void {
    for (const entity of state.removing) {
      const root = state.roots.get(entity);

      if (root === undefined) continue;

      const isStillMounted = root.element !== undefined && state.elements.has(root.element);

      if (isStillMounted) continue;

      state.removing.delete(entity);
      state.roots.delete(entity);
      state.byKey.delete(entity);
      ecs.despawn(entity);
      root.popup?.close();
    }
  }

  /**
   * Applies a solved rect to an element that is already live. A moved one gets its `Box`, its
   * visual size and its `change.Box` motion; its rest pose then plays `change.Transform` unless
   * the `change` hook already moves it. One that slid with its parent by the same step writes its
   * `Box` alone: its rest pose, relative to the parent, and its visual stand. A quiet one plays
   * neither motion and no `change` hook of its visual, whose rect fields land at once
   * (F-FOLLOW-QUIET-VISUAL): its root changed its place (a slot came or went) or its anchor's size
   * followed its targets, so its rects changed units, not places. One of a root applied still
   * plays neither and takes its new rest pose at once: the window opened on another item than the
   * one it was built for, and stands where a cold open would (F200).
   *
   * @param element - The live element to apply.
   * @param parent - The rect of its parent, or nothing for a root.
   * @param quiet - Whether the rects apply with no motion.
   */
  function applyLive(element: Element, parent: Rect | undefined, quiet: boolean): void {
    // Commit a moved rect, rewrite the components and play the `change` hook with the routed hint.
    const hint = hintOf(state, element);
    let hooked = quiet;

    if (element.moved) {
      // Slid with its parent: its rest pose, relative to the parent, and its visual, sized by its box, stand; only
      // the `Box` in root coordinates moves (F244: every card of a page the album turns).
      if (element.slid === true) ecs.set(element.entity, Box, element.rect);
      else {
        modules.layout.commit(element, parent);
        writeLive(element, true, true, true, quiet);
      }

      if (!quiet) hooked = modules.layout.change(element, element.previous, hint);
    }

    const moves = element.restMoves;

    // Move the rest pose, which plays `change.Transform` only when no hook took it.
    modules.layout.repose(element, parent, hooked, hint);

    // Per moved element of a still application only: a rest pose that moved counts one more move.
    if (applyingStill && element.restMoves !== moves) writeStillPose(element);
  }

  /**
   * Writes the rest pose of a live element of a root applied still, as `applyFirst` and a held
   * element take it: at once, with no hook and no track. The content of a scroll keeps its
   * `Transform`: the scroll step owns it.
   *
   * @param element - A live element whose rest pose moved in this application.
   */
  function writeStillPose(element: Element): void {
    if (element.type === CONTENT) return;

    const pose = element.rest;

    ecs.set(element.entity, Transform, { ...pose, pivot: { ...pose.pivot } });
  }

  /**
   * Records the first look of a visual just spawned: the value a `change` hook of the visual gets as the value before,
   * at its first change; without a hook, what ui wrote, so the next write of the same visual writes only what its
   * render changed (F-STYLE-OVER-MOTION). A field a plugin or a game's system owns is not counted as written, whatever
   * the add stored.
   *
   * @param element - The element just spawned.
   * @param value - The visual it spawned with.
   */
  function recordFirstLook(element: Element, value: AnyComponentValue): void {
    element.look = value;

    if (element.motion?.change?.[value.type.componentName] !== undefined) {
      element.written = undefined;
      return;
    }

    const owned = ecs.typeOf(value.type.componentName)?.owned ?? NO_OWNED;

    keepWritten(element, value.value, fieldsLeftAlone(element, value.type, owned));
  }

  /**
   * Applies the first solved rect to an element that just entered: it takes its rect and rest
   * pose with no motion, then gets every component and becomes live.
   *
   * @param element - The element that entered.
   * @param parent - The rect of its parent, or nothing for a root.
   */
  function applyFirst(element: Element, parent: Rect | undefined): void {
    // Take the rect and the rest pose without a motion.
    modules.layout.commit(element, parent);
    modules.layout.repose(element, parent, true);

    // Spawn every component the element carries, extras included.
    const root = placementOf(state.roots.get(element.root));

    element.extras = extrasOf(element);
    warnOwned(element);

    for (const value of element.extras.values()) recordRest(ctx, element, value);
    // An overlay's level and landing are the engine's: they start at 0, and its enter (at `Box`) moves them.
    if (overlayOf(element) !== undefined) ecs.add(element.entity, OverlayLevel());

    for (const value of componentsOf(element, root)) {
      ecs.add(element.entity, value);
      if (VISUALS.includes(value.type)) recordFirstLook(element, value);
    }

    element.live = true;

    // A dev build names a `change` hook the element will not play. The guard is inline: a release build drops it.
    if (typeof __MOKU_GAME_DEV__ !== "undefined" && __MOKU_GAME_DEV__) {
      warnIdleChanges(ctx, element);
    }

    // A host that comes now hosts its views in this solve, so they are first drawn under it (spec 16 U2.1).
    if (state.hosts.has(element.entity)) state.risen.add(element.entity);
  }

  /**
   * Gives every element of a solved root its components, its rest pose and its motion. A live
   * element whose rect moved gets its `Box`, its visual size and its `change.Box` motion; one
   * whose rest pose moved (a new rect, a new fit scale) plays `change.Transform` or takes it.
   *
   * @param element - The element to apply.
   * @param quiet - Whether a live element takes its rect with no motion.
   * @param whole - Whether every element is applied, stamped by this solve or not.
   */
  function applyRects(element: Element, quiet = false, whole = false): void {
    // The solve stamps the root and every element with work, and their parents: a subtree it did not stamp has
    // nothing to apply (F244). A root the layout did not stamp is applied whole, and so is one whose elements an
    // earlier solve placed while their application waited: a root built aside or held warm, applied in parts or still.
    applyStamp = whole ? undefined : element.placed;
    applyTree(element, quiet);
  }

  /**
   * The walk of `applyRects`: the element, then its children with work in this solve, top-down.
   *
   * @param element - The element to apply.
   * @param quiet - Whether a live element takes its rect with no motion.
   */
  function applyTree(element: Element, quiet: boolean): void {
    applyElement(element, quiet);

    for (const child of element.children) {
      const childElement = lookup(child);

      if (childElement !== undefined && hasWork(childElement)) applyTree(childElement, quiet);
    }
  }

  /**
   * Tells whether the application of this solve has work under an element: the solve stamped it, or no solve of the
   * layout stamps anything here.
   *
   * @param element - A child of an applied element.
   * @returns True when it is applied.
   */
  function hasWork(element: Element): boolean {
    return (
      applyStamp === undefined || element.placed === undefined || element.placed === applyStamp
    );
  }

  /**
   * Applies the solved rect of one element: a live one moves, a new one spawns its components. An
   * `<anchor>` and everything under it wait for the anchor pass, which places them by their targets.
   *
   * @param element - The element to apply.
   * @param quiet - Whether a live element takes its rect with no motion.
   */
  function applyElement(element: Element, quiet: boolean): void {
    // Per solve: one number while no anchor exists.
    if (!anchoring && state.anchors.size > 0 && isAnchored(element, lookup)) return;

    const parent = parentRect(element);

    if (element.live) {
      applyLive(element, parent, quiet);
    } else {
      applyFirst(element, parent);
    }

    element.moved = false;
    // Reposed here: the end of the solve has nothing left to do for it.
    element.restyled = false;
  }

  /**
   * Where the element of a root draws: its layer and order, and its slot with the place the slot
   * lists the root's projection at.
   *
   * @param root - The root, or nothing for an element whose root is gone.
   * @returns The placement `componentsOf` takes.
   */
  function placementOf(root: Root | undefined): RootPlacement {
    if (root === undefined) return { layer: "ui", order: 0 };
    if (root.slot === undefined) return { layer: root.layer, order: root.order };

    return {
      layer: root.layer,
      order: root.order,
      slot: { host: root.slot, order: slotOrderOf(root) }
    };
  }

  /**
   * The place a slot lists the projection of a root at: the root's `Order` among the slot's
   * children, an integer, so it draws over the slot's element children at `zIndex` 0.
   *
   * @param root - A root laid out in a slot.
   * @returns The index of its projection in the slot's `hosts`, 0 when the slot no longer names it.
   */
  function slotOrderOf(root: Root): number {
    const host = root.slot === undefined ? undefined : state.elements.get(root.slot);
    const index = host === undefined ? -1 : hostsOf(host.node).indexOf(root.name);

    return Math.max(0, index);
  }

  /**
   * Hangs the live element of a root where its root is placed now: under its new slot, with the
   * slot's order, or back in its layer at the root's order. The renderer puts a view whose
   * `Parent` left back in its layer. An element that is not live yet takes its place from
   * `componentsOf`.
   *
   * @param root - A root whose slot changed.
   */
  function placeRoot(root: Root): void {
    const element = root.element === undefined ? undefined : lookup(root.element);

    if (element?.live !== true) return;

    if (root.slot === undefined) {
      ecs.remove(element.entity, Parent);
      ecs.set(element.entity, Order, { value: root.order });

      return;
    }

    ecs.add(element.entity, Parent({ entity: root.slot }));
    ecs.set(element.entity, Order, { value: slotOrderOf(root) });
  }

  /**
   * Names, in a dev build, every other host that names a root's projection besides its slot, once
   * per host and projection: the first host takes it, the others draw nothing for it.
   *
   * @param root - The root.
   * @param slot - The slot it took.
   */
  function warnTaken(root: Root, slot: Entity): void {
    for (const host of state.hosts) {
      const element = host === slot ? undefined : slotFor(state, root, host, isAside);
      const once = `slot-taken:${root.name}`;

      if (element === undefined || element.warned.has(once)) continue;

      element.warned.add(once);
      ctx.log.warn("ui:slot-taken", {
        projection: root.name,
        host: element.key ?? element.identity
      });
    }
  }

  /**
   * Tells whether a root was found slotted in a root slotted in it: it stays on the viewport.
   *
   * @param root - The root.
   * @returns True after a cycle of slots was logged for its element.
   */
  function isCyclic(root: Root): boolean {
    const element = root.element === undefined ? undefined : lookup(root.element);

    return element?.warned.has("slot-cycle") === true;
  }

  /**
   * Gives every root its slot for this solve (spec 16 U3.3). A root whose slot changed needs a
   * solve, and takes its new rects with no motion; a live root element hangs at its new place now.
   * The slots stand while no host moved and no root came or went: the hosts version and the root
   * count are those of the last assignment.
   */
  function assignSlots(): void {
    movedCount = 0;

    // Per frame: two numbers decide; an idle frame walks no root.
    if (state.hostsVersion === slotsVersion && state.roots.size === slotsRoots) return;

    slotsVersion = state.hostsVersion;
    slotsRoots = state.roots.size;

    for (const root of state.roots.values()) {
      if (state.removing.has(root.entity)) continue;

      const slot = isCyclic(root) ? undefined : slotOf(state, root, isAside);
      const dev = typeof __MOKU_GAME_DEV__ !== "undefined" && __MOKU_GAME_DEV__;

      if (dev && slot !== undefined) warnTaken(root, slot);
      if (slot === root.slot) continue;

      root.slot = slot;
      root.slotRect = undefined;
      root.needsSolve = true;
      movedRoots[movedCount] = root;
      movedCount += 1;
      placeRoot(root);
    }
  }

  /**
   * Tells whether the slot of a root changed in this solve.
   *
   * @param root - The root.
   * @returns True when it takes its rects with no motion.
   */
  function isMoved(root: Root): boolean {
    for (let index = 0; index < movedCount; index += 1) {
      if (movedRoots[index] === root) return true;
    }

    return false;
  }

  /**
   * Marks the roots this solve may lay out `pending`: every root marked for a solve, and every root
   * in a slot, whose slot may have been resized.
   *
   * @returns How many roots wait.
   */
  function pendingRoots(): number {
    pendingCount = 0;
    // Per solve: a flag on the root, not a new set.
    // eslint-disable-next-line unicorn/no-array-for-each, unicorn/no-array-callback-reference -- a callback made once: no iterator, no entry arrays, also cold.
    state.roots.forEach(notePending);

    return pendingCount;
  }

  /**
   * The box a root in a slot is solved in: the slot's content box, once the slot's own root needs
   * no solve in this call any more. The box is the layout's scratch: valid until the next call.
   *
   * @param root - A root laid out in a slot.
   * @returns The box, or `undefined` while the slot's root waits.
   */
  function slotBoxOf(root: Root): Rect | undefined {
    const host = root.slot === undefined ? undefined : state.elements.get(root.slot);

    if (host === undefined) return undefined;

    const hostRoot = state.roots.get(host.root);

    return hostRoot?.pending === true ? undefined : modules.layout.contentRect(host);
  }

  /**
   * Tells whether the solve of a root built aside waits for the next frame: its first solve, when the frame's budget is
   * spent (F61). A root that waited once is solved in the next frame whatever its budget, so a build always ends. A
   * root on the screen never waits.
   *
   * @param root - A root that needs a solve.
   * @returns True when it waits.
   */
  function solveWaits(root: Root): boolean {
    if (root.aside === undefined || root.solveWaited === true || !isAside(root.entity))
      return false;
    if (ctx.deps.world.projection.left() > 0) return false;

    root.solveWaited = true;

    return true;
  }

  /**
   * Solves one root in a box and applies its rects: a root on the viewport when it is marked, a
   * root in a slot also when its slot was resized. A root built aside waits while parts of it wait,
   * and is applied in parts. Its solve, which cannot be split (3–5 ms for a shop on a Galaxy A26),
   * waits for the next frame once the frame's budget is spent, and runs there whatever it has left.
   * A root shown before its parts were done is applied whole and still. A root whose application ended
   * in this solve waits for the next frame: the components of its last part land only at the flush of
   * phase `layout` (F-SOLVE-NO-BOX).
   *
   * @param root - The root.
   * @param box - The viewport, or the slot's content box.
   * @param quiet - Whether its live elements take their rects with no motion.
   * @returns True when the root was solved.
   */
  function solveOne(root: Root, box: Rect, quiet: boolean): boolean {
    const element = root.element === undefined ? undefined : lookup(root.element);

    // A root built aside is laid out whole once its last part is made, and not again while it is
    // applied in parts (spec 33 A5, A6).
    if (element === undefined || parts.waits(root)) return false;

    const resized = root.slot !== undefined && !sameBox(root.slotRect, box);

    if (!root.needsSolve && !resized) return false;
    if (solveWaits(root)) return false;
    // Its last part landed in this solve, its components still queued: the next frame solves it (F-SOLVE-NO-BOX).
    if (parts.landedIn(root)) {
      ctx.deps.time.wake();
      return false;
    }
    // Kept: a copy, the box may be scratch.
    if (root.slot !== undefined) root.slotRect = { x: box.x, y: box.y, w: box.w, h: box.h };

    modules.layout.solve(element, box, lookup);
    root.needsSolve = false;
    delete root.solveWaited;

    // A root not on the screen: its windowed ranges are cut once more in the next frame.
    if (root.aside !== undefined) asideSolved = true;

    // Only the first application goes in parts: a later solve of the same build (a state change, a
    // new viewport, a text measured again) applies in one block, so the build always reaches its end.
    if (root.aside !== undefined && isAside(root.entity) && !element.live) {
      parts.applyInParts(root, element, quiet);
    } else if (root.still === true) {
      applyStill(element);
      delete root.still;
    } else {
      // A root built aside or held warm may hold elements an earlier solve placed and no application reached yet.
      applyRects(element, quiet, root.aside !== undefined);
    }

    return true;
  }

  /**
   * Applies a root shown before its parts were done (a warm window opened while it was built): its
   * elements take their rects and rest poses with no motion, a live one whose rest pose moved at
   * once, so the window stands where a cold open stands, also on another item than the warm one
   * (F200). Its enters play next.
   *
   * @param element - The root element.
   */
  function applyStill(element: Element): void {
    applyingStill = true;

    try {
      applyRects(element, true, true);
    } finally {
      applyingStill = false;
    }
  }

  /**
   * Solves every root that needs it, in passes: a root in a slot waits for the root of its slot,
   * and a slot inside a slot takes one more pass. The roots still waiting after the last pass are
   * slotted in each other: each is laid out on the viewport instead. A root whose slot changed in
   * this solve takes its rects with no motion.
   *
   * @param size - The viewport.
   * @returns True when a root was solved.
   */
  function layOutRoots(size: Rect): boolean {
    let changed = false;

    waitingCount = pendingRoots();

    for (let pass = 0; pass < SLOT_PASSES && waitingCount > 0; pass += 1) {
      if (solvePass(size)) changed = true;
    }

    if (waitingCount === 0) return changed;

    for (const root of state.roots.values()) {
      if (root.pending !== true) continue;

      root.pending = false;
      breakCycle(root);
      if (solveOne(root, size, true)) changed = true;
    }

    waitingCount = 0;

    return changed;
  }

  /**
   * One pass over the waiting roots, in mount order: every root whose box is known now is solved
   * and stops waiting.
   *
   * @param size - The viewport.
   * @returns True when a root was solved.
   */
  function solvePass(size: Rect): boolean {
    let changed = false;

    for (const root of state.roots.values()) {
      if (root.pending !== true) continue;

      const box = root.slot === undefined ? size : slotBoxOf(root);

      if (box === undefined) continue;

      root.pending = false;
      waitingCount -= 1;
      if (solveOne(root, box, isMoved(root))) changed = true;
    }

    return changed;
  }

  /**
   * Lays out a root of a cycle of slots on the viewport instead, clears its slot and logs the
   * cycle once: it stays out of slots from then on.
   *
   * @param root - A root still waiting after the last pass.
   */
  function breakCycle(root: Root): void {
    const element = root.element === undefined ? undefined : lookup(root.element);

    root.slot = undefined;
    root.slotRect = undefined;
    root.needsSolve = true;
    placeRoot(root);

    if (element === undefined || element.warned.has("slot-cycle")) return;

    element.warned.add("slot-cycle");
    ctx.log.error("ui:slot-cycle", { projection: root.name });
  }

  /**
   * Keeps an element whose spawn has just been applied: the world calls it from the `Box` hook, at
   * the flush of phase `layout`. Its enter hook waits for `playEntered`, so the game's systems see
   * the entity first (F48). The hook itself plays at once, so they see the start pose it writes (F49);
   * `ui.enter` plays it again when one of them changed what it read. An element of a root built
   * aside or held warm plays nothing here: its enter waits for the swap or the open, and
   * `poseReleased` plays it at the same point of that frame (spec 31, spec 33 B+D). So does an element of
   * a subtree built in parts behind its clip, until the frame its build finishes (spec 33 G).
   *
   * @param entity - The entity the `Box` was attached to.
   */
  function queueEnter(entity: Entity): void {
    const entering = state.entering;

    // A slot past the end grows the array once; later frames write into the slots it kept.
    if (entering.count < entering.list.length) entering.list[entering.count] = entity;
    else entering.list.push(entity);

    entering.count += 1;

    const element = state.elements.get(entity);

    // Its hook plays now, so the game's systems see the element as it will be drawn (F49).
    if (arrives(element) && !isAside(element.root) && element.clipped !== true) {
      modules.layout.pose(element, overlayOf(element) === undefined ? undefined : createSpan());
    }
  }

  /**
   * Plays the enter hooks of the elements a committed build released, at the end of the swap
   * frame's solve, the point of the frame where a `Box` lands: the game's systems of `sync` see the
   * start pose they write, as after a mount (F49), and `ui.enter` keeps the play or plays it again
   * (F48). An element of a build still running, one that played already and a row a range change
   * scrolled in play nothing here.
   */
  function poseReleased(): void {
    const entering = state.entering;

    for (let index = 0; index < entering.count; index += 1) {
      const entity = entering.list[index];
      const element = entity === undefined ? undefined : state.elements.get(entity);

      if (!arrives(element) || element.posed !== undefined || element.clipped === true) continue;
      if (isAside(element.root)) continue;

      modules.layout.pose(element, overlayOf(element) === undefined ? undefined : createSpan());
    }
  }

  /**
   * Plays the enter hooks queued since the last call, in the order the elements came. The `ui.enter`
   * system calls it in phase `sync`: after the game's systems, which may have written what a hook
   * reads (a list's scroll), and before `renderer.sync`, so an element is never drawn at its rest
   * pose by mistake. An element despawned in between plays nothing. An element of a root built
   * aside or held warm stays queued, in its order, and plays in the first call after the swap or
   * the open (spec 31, spec 33 B+D), and so does an element of a subtree built in parts behind its clip,
   * until its finish (spec 33 G): its enter, posed by `poseReleased` in that frame's solve, its
   * loop and the level of an overlay start in the frame the root is first drawn. While nothing was
   * queued since the last call and no root was released, the queue holds only held enters and is
   * not walked.
   *
   * @param time - The frame's time: the level of a fading overlay starts that far into its fade (F205).
   */
  function playEntered(time: Readonly<Time> = NO_TIME): void {
    const entering = state.entering;
    const version = ctx.deps.world.projection.membershipVersion();

    // Per frame while windows rest held: two numbers, and the held enters stay where they are.
    if (entering.count === heldEnters && version === enteredSeen) return;

    let held = 0;

    enteredSeen = version;

    // An index loop over the kept slots, the count read every turn, as a hook may queue another
    // element. A held one moves to the front of the same array.
    for (let index = 0; index < entering.count; index += 1) {
      const entity = entering.list[index];
      const element = entity === undefined ? undefined : state.elements.get(entity);

      if (entity === undefined || element === undefined) continue;

      if (element.clipped === true || isAside(element.root)) {
        entering.list[held] = entity;
        held += 1;
      } else {
        playEnter(element, time);
      }
    }

    entering.count = held;
    heldEnters = held;
  }

  /**
   * Plays the enter hook of an element whose spawn has been applied, once. A row a range change
   * scrolled in is not new: it plays no `enter` hook, only its loop starts.
   *
   * @param element - The element the `Box` was attached to.
   * @param time - The time of the frame it enters in, whole: a fractional delta passed on is boxed (16 B) where V8 does
   *   not inline the call.
   */
  function playEnter(element: Element, time: Readonly<Time>): void {
    if (element.entered) return;

    element.entered = true;

    if (element.scrolledIn) {
      modules.layout.loop(element);
    } else if (overlayOf(element) === undefined) {
      modules.layout.enter(element);
    } else {
      // The level of an overlay follows its enter motion: the hook's tracks are measured as it plays.
      const span = createSpan();
      // Read before the hook runs, which is the game's code.
      const deltaMs = time.delta;

      modules.layout.enter(element, span);
      enterOverlay(ctx, state, modules.layout, { element, span, deltaMs });
    }
  }

  /**
   * Releases the enters a subtree built in parts behind its clip held, at its finish (spec 33 G): this frame's solve
   * poses them where a `Box` would land, and the next `ui.enter` walks the queue again and plays them.
   */
  function releaseClipped(): void {
    released = true;
    heldEnters = -1;
  }

  /**
   * Asks for every root to be built again. The world calls it after a restore or a load, when it
   * brought every element to its rest pose and ended every track on it. The next reconcile does
   * the work, because only then the tree of the restored state is here to build from.
   */
  function converged(): void {
    state.remount = true;
    ctx.deps.time.wake();
  }

  /**
   * Builds every root again from nothing: its element tree is dropped at once, with no exit, and
   * the reconcile of this pass enters it through the mount path. So after a restore or a load an
   * element stands exactly as if its root had just been mounted with the restored state: a new
   * entity with the components of the description, then its `enter` hook, then its loop. What a
   * mount does not bring is gone with the old tree: the local state of a component, a scroll
   * offset, the keyboard focus, a text being edited, a hover. An element or a root that is
   * leaving is dropped at once, as a page reload drops it.
   */
  function remountRoots(): void {
    state.remount = false;
    dropLeaving();

    for (const root of state.roots.values()) {
      if (state.removing.has(root.entity)) continue;

      const element = root.element === undefined ? undefined : lookup(root.element);

      parts.forgetParts(root);
      clipped.forgetRoot(root);

      if (element !== undefined) {
        forgetSubtree(element);
        forgetInstances(state, element.identity);
        despawnTree(element);
      }

      root.element = undefined;
      root.dirty = true;
      root.needsSolve = true;
      // A restore or a load is a mount: the rebuilt elements stand at rest under `when: "change"`.
      root.cause = "mount";
    }
  }

  /**
   * Reconciles one root from the node its `Tree` carries. Its first build reads how the root came,
   * from the world's view record, which exists by now; the elements entered by this diff take that
   * cause, and the elements of any later diff take `"change"` (spec 16 U4). A tree whose top has
   * another identity, another key or tag, replaces the root element: the old one exits first.
   *
   * @param root - The root to reconcile.
   */
  function reconcileRoot(root: Root): void {
    const first = root.element === undefined;

    if (first) root.cause ??= ctx.deps.world.projection.causeOf(root.entity) ?? "change";

    // A tree whose top names another key or tag is another element: the old top leaves first, with
    // its exit and out of `find`, and the new one enters with the keys they share (F83).
    const previous = root.element === undefined ? undefined : lookup(root.element);
    const identity = identityAt(String(root.entity), root.tree, 0, previous);

    if (previous !== undefined && previous.identity !== identity) exitElement(previous, "change");

    state.building = first ? root.cause : "change";

    try {
      root.element = diffNode(root, undefined, root.tree, 0, identity);
    } finally {
      state.building = undefined;
    }
  }

  /**
   * The live scroll containers. Read from the set the enter fills and the exit empties, so an idle
   * frame walks no other element. A scroll of a root built aside waits while parts of the root wait:
   * it is settled once the root is whole (spec 33 A7). Without `aside`, the scrolls the frame step
   * moves with the finger and ranges: a scroll of a root built aside or held warm is left out, as
   * nobody sees it and no finger reaches it, and it moves from the swap or the open on (spec 33 B+D).
   *
   * @param aside - Whether the scrolls of roots built aside or held, once whole, are in the list.
   * @returns Those live elements whose tag is `scroll`: the reconciler's own list, valid until the
   *   next call.
   */
  function scrollContainers(aside: boolean): readonly Element[] {
    // Per frame: one kept list, emptied by `pop` (a cut by `length` would free its store).
    while (scrollList.length > 0) scrollList.pop();

    scrollsAside = aside;
    // eslint-disable-next-line unicorn/no-array-for-each, unicorn/no-array-callback-reference -- a callback made once: no iterator, no entry arrays, also cold.
    state.scrolls.forEach(listScroll);

    return scrollList;
  }

  /**
   * Collects the roots that have work this frame into the dirty list: a changed tree, a dirty
   * instance or style, and every root when the viewport changed.
   *
   * @param viewportChanged - Whether the viewport moved since the last frame.
   * @returns How many roots the list holds, in mount order.
   */
  function dirtyRoots(viewportChanged: boolean): number {
    // A changed tree marks its root: the walk below then reads one flag per root.
    for (const entity of ecs.changed(WORLD_TREE)) {
      const root = state.roots.get(entity);

      if (root !== undefined && !state.removing.has(entity)) root.dirty = true;
    }

    dirtyCount = 0;
    viewportMoved = viewportChanged;
    // eslint-disable-next-line unicorn/no-array-for-each, unicorn/no-array-callback-reference -- a callback made once: no iterator, no entry arrays, also cold.
    state.roots.forEach(listDirty);

    return dirtyCount;
  }

  /**
   * Takes the order the projection wrote on a root's entity (spec 16 U1.6) and gives it to the
   * live root element when it changed, so the roots of a layer keep the order of the scene's list.
   *
   * @param root - A root with work this frame.
   */
  function refreshRootOrder(root: Root): void {
    const order = ecs.get(root.entity, Order)?.value;

    if (order === undefined || order === root.order) return;

    root.order = order;

    const element = root.element === undefined ? undefined : lookup(root.element);

    // A root in a slot draws at the place its slot lists it.
    if (element?.live === true && root.slot === undefined) {
      ecs.set(element.entity, Order, { value: order });
    }
  }

  /**
   * Gives every root the order its entity holds once a new scene stands: a scene that keeps a
   * projection both scenes list places it again (F23), and its tree stands, so no root is dirty.
   * The world places it only under a new layer list, so the walk runs once per new list, in the
   * first layout phase that runs after it, also when the switch came while the world was paused.
   */
  function reorderRoots(): void {
    const layers = ctx.deps.world.projection.layers();

    // Per frame: one identity compare while the scene stands.
    if (layers === placedUnder) return;

    placedUnder = layers;

    for (const root of state.roots.values()) {
      if (!state.removing.has(root.entity)) refreshRootOrder(root);
    }
  }

  /**
   * Reconciles one dirty root: reads its current tree and projection name, then diffs it. The root
   * stays dirty while the layout engine is not loaded, and a failure fails this root only (`failRoot`).
   * A root of the scene `world` builds aside is reconciled like any other and counted, so the
   * reconcile after the swap finds it (spec 31).
   *
   * @param root - A root with work this frame.
   */
  function reconcileDirtyRoot(root: Root): void {
    if (root.aside === undefined && isAside(root.entity)) {
      root.aside = true;
      state.asideRoots += 1;
    }

    // Take the tree and the name the projection holds now.
    const tree = ecs.get(root.entity, WORLD_TREE);
    const place = ctx.deps.world.projection.keyOf(root.entity);

    // The `Tree` hook mounts a root before the world knows its key: a name learned here moves the
    // hosts, so the next solve gives the root its slot even when the slots were given out without it.
    if (place !== undefined && place.projection !== root.name) {
      root.name = place.projection;
      hostsMoved(state);
    }

    if (tree !== undefined) root.tree = tree.node as DescriptionNode;

    refreshRootOrder(root);

    // Without the layout engine the root stays dirty and waits for a later frame.
    root.dirty = !modules.layout.loaded();

    if (root.dirty) return;

    // A failing root is logged and torn down, its node failed, and the other roots still reconcile.
    try {
      reconcileRoot(root);
    } catch (error) {
      failRoot(root, error);
    }
  }

  /**
   * Fails a root whose diff threw, here or in a part, a clipped build or a range step: one error names the root, the
   * node the flow stands on and what was thrown, with its stack frames, and is logged as `ui:root-failed`. The root
   * is torn down at once, with no exit, so no half-built tree stays on screen. A popup root's handler wait rejects
   * with the error, so the node that shows it fails (rollback, retry, then `flow.safeNode`), and the root leaves. A
   * scene root stays registered and fails the node through `flow.fail`: when a node took it, the root is built again
   * in the next frame, from the state the rollback left; when none runs, it stays empty until its tree changes.
   *
   * @param root - The root that threw.
   * @param thrown - What was thrown.
   */
  function failRoot(root: Root, thrown: unknown): void {
    const popup = root.popup;
    const error = rootFailure(root.name, ctx.deps.flow.state().path, thrown);

    ctx.log.error("ui:root-failed", { root: root.name }, error);

    if (state.removing.has(root.entity)) return;

    dropFailed(root);

    if (popup !== undefined) {
      popup.fail(error);
      unmountRoot(root.entity);
    } else if (ctx.deps.flow.fail(error)) {
      retrying.add(root);
    }
  }

  /**
   * Marks dirty the scene roots whose failure the flow took in the last frame, those still mounted, so this frame
   * builds each again from the state the node's rollback left. A root that fails again fails the retried node
   * again, so the retries of the flow bound the loop.
   */
  function rebuildFailed(): void {
    for (const root of retrying) {
      if (isStillMounted(root)) root.dirty = true;
    }

    retrying.clear();
  }

  /**
   * Tells whether a root is still the registered root of its entity and not on its way out.
   *
   * @param root - The root.
   * @returns `true` while it is mounted and not removing.
   */
  function isStillMounted(root: Root): boolean {
    return state.roots.get(root.entity) === root && !state.removing.has(root.entity);
  }

  /**
   * Drops the whole tree of a failed root at once, with no exit: its parked parts, open application and clipped
   * builds forgotten, every element of the root dropped (also one a half-done first build left outside the root
   * element) with its identity, key and Yoga node, and the local state of every component under the root forgotten,
   * also of a view that threw before it placed anything.
   *
   * @param root - The failed root.
   */
  function dropFailed(root: Root): void {
    parts.forgetParts(root);
    clipped.forgetRoot(root);

    // Collected first: a drop takes the children of an element with it.
    const owned: Element[] = [];

    for (const element of state.elements.values()) {
      if (element.root === root.entity) owned.push(element);
    }

    for (const element of owned) {
      if (state.elements.get(element.entity) === element) dropElement(element);
    }

    forgetInstances(state, String(root.entity));
    state.byKey.delete(root.entity);
    root.element = undefined;
    root.dirty = false;
    root.needsSolve = true;
    hostsMoved(state);
  }

  /**
   * Finds the roots the last scene build committed, and the held roots of the warm windows that
   * opened: a root counted aside that `world` builds or holds no more is released, the slots are
   * given out again, so a kept host takes its coming guest in the swap frame, and this frame's
   * solve poses the held enters (spec 31, spec 33 B+D). A root a discard dropped is gone from the
   * registry and is not counted. The roots are walked only when the membership of the world's
   * projections moved: every release moves it (a commit, an open, a discard), so windows held warm
   * and at rest, and a build between two of its moves, cost two numbers a frame. The budget is not
   * read here: a finite `left()` is a number the heap keeps, every frame of a build.
   */
  function settleAside(): void {
    // Per frame: one number while no root is built aside or held.
    if (state.asideRoots === 0) return;

    const version = ctx.deps.world.projection.membershipVersion();

    // Per frame while roots are held or built aside: one number, nothing released since the last walk.
    if (version === asideSeen) return;

    asideSeen = version;

    let left = 0;
    let committed = false;

    for (const root of state.roots.values()) {
      if (root.aside === undefined) continue;

      if (isAside(root.entity)) {
        left += 1;
      } else {
        releaseRoot(root);
        committed = true;
      }
    }

    state.asideRoots = left;

    if (!committed) return;

    hostsMoved(state);
    released = true;
  }

  /**
   * Releases a root `world` builds or holds no more. A root shown before its parts were done (a
   * warm window opened while it was built) has the rest made now, in one block, and is laid out
   * and applied whole in this frame's solve, with no motion, so no half-built frame is drawn.
   *
   * @param root - A root counted aside that `world` builds or holds no more.
   */
  function releaseRoot(root: Root): void {
    // Its parked children enter while it still counts aside: their keys go to `world` with the rest.
    if (parts.finish(root)) root.still = true;

    delete root.aside;
  }

  /**
   * The part of a scene build `ui` does, which `world` asks through `onBuild` (spec 31): done when no
   * root of the build is dirty (its tree not diffed yet, or the layout engine not loaded), has
   * parked parts, waits for its solve or is applied in parts (spec 33 A8). A root whose first diff
   * threw has no element to solve and does not hold the swap.
   *
   * @returns True when every root built aside is reconciled and solved.
   */
  function asideBuilt(): boolean {
    // Per call: two flags per root; the world is asked about a root with work left only.
    for (const root of state.roots.values()) {
      const solves =
        root.needsSolve && root.element !== undefined && lookup(root.element) !== undefined;

      if ((root.dirty || solves || parts.waits(root)) && isAside(root.entity)) return false;
    }

    return true;
  }

  /**
   * The first of the two systems of phase `layout`: the sweep, the roots a scene build committed, the
   * roots a restore asked to build again, the roots a scene placed again, the popups that may leave,
   * the pull of the text being typed, the scroll offsets and the windowed ranges, the bound texts
   * that show a string of another size, the viewport, the parked parts of a scene build, the dirty
   * roots and the hosted views.
   *
   * @param time - The frame's `Time`: the scrolls move by its `delta`.
   */
  function reconcile(time: Readonly<Time> = NO_TIME): void {
    // A new frame of a scene build: no element entered, the budget not read, no building unit run.
    parts.beginReconcile();

    // A scene root whose failure the flow took last frame is built again now, from the rolled-back state.
    if (retrying.size > 0) rebuildFailed();

    // Despawn what finished exiting, and count this pass.
    sweep();
    state.reconciles += 1;
    lookWriter.pass += 1;

    // The roots a scene build committed take their slots in this frame's solve.
    settleAside();

    // After a restore or a load every root is built again, the way a mount builds it.
    if (state.remount) remountRoots();

    // A root a new scene kept draws at its place in that scene's list.
    reorderRoots();

    // A released popup leaves once the flow rests on a node that shows none of its component.
    settlePopups(ctx, state, unmountRoot);

    // The text being typed reaches the local of its component before the roots re-render.
    fields.pull();

    // Move the scroll containers with the finger, a fling or a glide, then cut the windowed ranges
    // at that offset, before any root is diffed. The scrolls of a root built aside or held stand; a
    // root of them laid out in the last solve has its ranges cut once more, so its rows come aside.
    const containers = scrollContainers(false);
    const rangesAside = asideSolved || parts.hasLanded();

    asideSolved = false;
    modules.layout.scroll(containers, lookup, time);
    range.step(rangesAside ? scrollContainers(true) : containers);

    // A text that `text` wrote this frame and that measures to another size now asks its root
    // for a solve: a bound number, a new locale, a font that arrived.
    markResizedTexts(ctx, state, modules.layout);

    // An icon without a size carries no `Text`: it is measured again when the line it is squared
    // on moved, which is when the body font arrives.
    markResizedIcons(ctx, state, modules.layout);

    // Reconcile every root whose tree, instance or style changed, and all of them on a new viewport.
    const viewportChanged = modules.styles.useViewport(ctx.deps.renderer.viewport.size());

    // On a new viewport a style resolves to something else: a new epoch patches every element in
    // full, however equal its description is.
    if (viewportChanged) state.epoch += 1;

    const count = dirtyRoots(viewportChanged);

    rendered = count;

    // The parked parts of the roots built aside go first, then the subtrees behind a clip that meet it now finish
    // and the parts of the others are made, then the dirty roots, a root built aside while the budget lasts, a live
    // one once its open builds behind a clip are finished (spec 33 G).
    parts.drainParked();
    clipped.meet();
    clipped.drain();

    for (let index = 0; index < count; index += 1) {
      const root = dirtyList[index];

      if (root === undefined || parts.holdRoot(root)) continue;

      clipped.finishRoot(root);
      // A popup root a part of this frame failed is on its way out: it is not built again.
      if (!state.removing.has(root.entity)) reconcileDirtyRoot(root);
    }

    // Give the views a slot hosts their parent, take it back where the slot left, and publish the
    // frame's counters.
    hostViews(ctx, state);
    writeCounters();
  }

  /**
   * Copies the counters of the two modules into the resource the acceptance tests read. The three
   * of the layout are read from its state: `layout.counters()` would build an object per call.
   */
  function writeCounters(): void {
    const counters = ecs.resource(UiCounters);
    const layout = ctx.state.layout;

    counters.nodes = layout.nodes;
    counters.measured = layout.measured;
    counters.solves = layout.solves;
    counters.reconciles = state.reconciles;
    counters.windowRenders = state.windowRenders;
    counters.styled = state.styled;
    counters.written = state.written;
  }

  /**
   * The second system of phase `layout`: every root takes its slot, the open applications of roots
   * built aside take their next part, then one solve per marked root, a root in a slot after the
   * root of its slot and in its content box, then the rects, the rest poses and the hooks, the
   * scrolls settled on what the solve and the render gave them, the hosting of the hosts that came,
   * a sweep of what left with nothing to wait for, and, in the swap frame of a scene build, the
   * start pose of the enters it held. The hints released since the last frame step are dropped at
   * its end, so the `change.Box` and `change.Transform` hooks the solve plays get the hint the
   * reconcile routed, and the next frame starts with none.
   *
   * @param time - The frame's `Time`: a scroll left moving asks for a frame only while it runs.
   */
  function solve(time: Readonly<Time> = NO_TIME): void {
    const viewport = modules.styles.viewport();

    // Per frame: the viewport box is the reconciler's scratch; the solve keeps no reference to it.
    viewportBox.w = viewport?.width ?? 0;
    viewportBox.h = viewport?.height ?? 0;
    parts.beginSolve();
    assignSlots();
    // The open applications of roots built aside take their next part before any root is solved.
    parts.applyParts();

    const changed = layOutRoots(viewportBox);

    // The restyled elements whose rect stayed take their new rest pose now.
    reposeRestyled();

    if (changed) ctx.deps.time.wake();

    // A solve may give a scroll a new range and a render a new `offset` prop; a scroll that came in
    // this solve, or with the last part of its root, stands at its prop before it is first drawn.
    if (changed || rendered > 0 || parts.hasLanded()) {
      modules.layout.settleScroll(scrollContainers(true), lookup, time, isAsideScroll);
    }

    rendered = 0;

    // Land the overlays whose enter is over: the renderer reads it in this frame.
    settleOverlays(ctx, state, modules.layout);

    // The hosts that came in this solve take their views now: the parents land at the flush of phase
    // `layout`, before the first `sync` pass that draws the hosts (spec 16 U2.1, K4).
    if (state.risen.size > 0) {
      hostViews(ctx, state, state.risen);
      state.risen.clear();
    }

    // An element that left in this frame's reconcile with nothing to wait for (no exit hook, a hook that played
    // nothing) goes before this frame is drawn, not at the next reconcile (F46). Per frame: two size reads.
    if (state.exiting.size > 0 || state.removing.size > 0) sweep();

    // The swap frame of a scene build: the held enters take their start pose where a `Box` would land.
    if (released) {
      released = false;
      poseReleased();
    }

    state.hints.length = 0;
    writeCounters();
  }

  /**
   * Records a root: a projection view that returned a tree, or a popup this plugin spawned. The
   * `Tree` hook and the popup handler both call it, in either order, so a second call fills in
   * what the first one could not know.
   *
   * @param entity - The entity that carries `Tree`.
   * @param name - The projection name, or the component name of a popup.
   * @param layer - The layer it draws in.
   * @param popup - The popup side of the handler that shows it: what to call when the root is
   *   gone, whether its effect ended, and the root it was opened over.
   */
  function mountRoot(entity: Entity, name: string, layer: string, popup?: PopupLink): void {
    const known = state.roots.get(entity);

    if (known !== undefined) {
      known.order = ecs.get(entity, Order)?.value ?? known.order;

      if (popup !== undefined) {
        known.popup = popup;
        known.name = name;
        // A popup's open is an event: its elements play their motion whatever `when` says.
        known.cause = "change";
      }

      return;
    }

    const tree = ecs.get(entity, WORLD_TREE);

    // A new root takes its slot at the next solve.
    hostsMoved(state);
    state.roots.set(entity, {
      entity,
      name,
      order: ecs.get(entity, Order)?.value ?? 0,
      tree: (tree?.node ?? { type: "screen", props: {}, children: [] }) as DescriptionNode,
      layer,
      dirty: true,
      needsSolve: true,
      element: undefined,
      popup,
      covered: false,
      cause: popup === undefined ? undefined : "change",
      slot: undefined,
      slotRect: undefined,
      pending: false
    });
  }

  /**
   * Starts the teardown of a root: every element exits with its motion, then the sweep frees the
   * nodes and despawns the root entity. A popup leaves by an event; a projection root leaves the
   * way its view did, which the world still answers in its removal hook: `"mount"` with its scene,
   * a load or a restore. A root that goes with its screen ends with the exit of its top element
   * when that plays one, so a longer exit under it does not hold it and its bundles (F55). A root of
   * a scene built aside was never seen: a discard (`"discard"`), or its key leaving before the swap,
   * drops it at once with no exit (spec 31).
   *
   * @param entity - The root entity.
   */
  function unmountRoot(entity: Entity): void {
    const root = state.roots.get(entity);

    if (root === undefined || state.removing.has(entity)) return;

    const element = root.element === undefined ? undefined : lookup(root.element);
    const cause =
      root.popup === undefined ? (ctx.deps.world.projection.causeOf(entity) ?? "change") : "change";

    // Its build ends here, whichever way it goes: no parked part is diffed under a leaving tree.
    parts.forgetParts(root);
    clipped.forgetRoot(root);

    if (cause === "discard" || isAside(entity)) {
      dropRoot(root, element);

      return;
    }

    state.removing.add(entity);
    // A root that leaves gives its slot up at the next solve.
    hostsMoved(state);

    if (element !== undefined) {
      exitElement(element, cause, cause === "mount");
      // Its own exit is the leave of a root that goes with its screen; with none, its children's are (F55).
      const leadsItsLeave = cause === "mount" && !modules.layout.settled(element);

      if (leadsItsLeave) state.leading.add(element.entity);
    }

    ctx.deps.time.wake();
  }

  /**
   * Drops a root of a scene built aside at once: its elements are forgotten and despawned with no
   * exit, and the root leaves the registry. The world despawns the root entity itself: it is its
   * view, on its way out.
   *
   * @param root - The root.
   * @param element - Its root element, if it has one.
   */
  function dropRoot(root: Root, element: Element | undefined): void {
    if (element !== undefined) dropElement(element);

    state.roots.delete(root.entity);
    state.byKey.delete(root.entity);
    // A host it held lets its views go at the next hosting step.
    hostsMoved(state);
  }

  /**
   * Applies the rect the anchor pass gave one element of an `<anchor>` subtree, as the solve
   * applies any other element.
   *
   * @param element - The anchor or an element under it.
   * @param quiet - Whether a live element takes its rect with no motion.
   */
  function applyAnchored(element: Element, quiet: boolean): void {
    anchoring = true;

    try {
      applyElement(element, quiet);
    } finally {
      anchoring = false;
    }
  }

  /**
   * Re-resolves the style of one element whose pointer or focus flag changed: a press, a release,
   * the mouse coming over it or leaving it, the keyboard focus arriving or leaving. A new rect
   * waits for the solve; a new look and a new rest pose apply now. Only this element is restyled:
   * its root is not reconciled again, because no view reads a pointer or focus flag, and the next
   * render that does come finds the flags and the style already in step.
   *
   * @param entity - The element entity.
   * @param flag - Which flag changed.
   * @param on - Its value now.
   */
  function markPointer(entity: Entity, flag: PointerFlag, on: boolean): void {
    const element = state.elements.get(entity);

    if (element === undefined) return;

    // Per press: the flag flips in place; the flags object is the element's own. A restyle is a write pass of its own.
    element.is[flag] = on;
    lookWriter.pass += 1;

    const style = styleFor(parentOf(element), element.node, element.is);
    const root = state.roots.get(element.root);
    const moved = modules.layout.affectsRect(element.style, style);

    element.style = style;
    state.styled += 1;

    if (moved) {
      modules.layout.applyStyle(element);

      if (root !== undefined) root.needsSolve = true;
    }

    if (!element.live) return;

    writeLive(element, true);

    if (moved) deferRepose(element);
    else modules.layout.repose(element, parentRect(element), false);
  }

  /**
   * Sends an element home when a drag let it go: its `Held` went. An element that plays its exit,
   * or has not spawned, keeps its motions (F166).
   *
   * @param entity - The entity that lost `Held`.
   */
  function dropped(entity: Entity): void {
    const element = state.elements.get(entity);

    if (element === undefined || !element.live || state.exiting.has(entity)) return;

    modules.layout.settleHome(element);
  }

  return {
    reconcile,
    solve,
    mountRoot,
    unmountRoot,
    markPointer,
    dropped,
    queueEnter,
    playEntered,
    sweep,
    converged,
    asideBuilt,
    applyAnchored,
    checkClips: clipped.checkLate
  };
}
