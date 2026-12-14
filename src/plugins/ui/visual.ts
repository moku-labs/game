/**
 * @file ui plugin — the look of an element: the visual component it is drawn with, and where a
 * `fit: "contain"` ancestor really draws it. Pure: no ctx, no state. Shared by `jsx` (the
 * components of an entity, `lint`) and `layout` (the rest pose, the guide hole), which may not
 * import each other's run-time code.
 */
import {
  arcDefaults,
  NineSlice,
  Shape,
  type ShapeValue,
  Sprite,
  type SpriteBlend,
  type SpriteFit,
  type TransformValue
} from "../renderer/components";
import { Text } from "../text/components";
import { isTextFormat } from "../text/format";
import type { TextBind } from "../text/types";
import type { AnyComponentType, AnyComponentValue } from "../world/types";
import type { Element, KeptShape, KeptText } from "./jsx/types";
import type { ElementLookup, KeptFields, Rect } from "./layout/types";
import type { ResolvedStyle } from "./styles/types";

/** The tag of the one child a scroll container holds: everything inside it moves as one. */
export const CONTENT = "content";

/** The tag whose rect is where its targets are drawn: the anchor pass places it, not the solve. */
export const ANCHOR = "anchor";

/** The three ways a sized sprite fills its box, as the `fit` prop of `image` and `icon` names them. */
const FITS: readonly SpriteFit[] = ["contain", "cover", "fill"];

/** What a text is drawn in when its markup names no text style key. */
const DEFAULT_TEXT_STYLE = "body";

/**
 * The text style key the markup of a text names (F182): the key its resolved style took from its
 * base or from a `when` variant of this frame, else its `style` prop while that is a key. A
 * property read and a type check: nothing is built.
 *
 * @param style - The resolved style of the text.
 * @param property - Its `style` prop.
 * @returns The key, or `undefined` when the markup names none.
 * @example
 * ```ts
 * namedKeyOf({ text: "title.20.5" }, "title.19"); // "title.20.5"
 * ```
 */
export function namedKeyOf(style: ResolvedStyle, property: unknown): string | undefined {
  if (typeof style.text === "string") return style.text;

  return typeof property === "string" ? property : undefined;
}

/**
 * The text style key a text's markup writes into `Text.style` and is measured with until the
 * entity carries its `Text`: the key it names, else `body`. One reader for the measure, the
 * `Text` write and `lint()`; a format of a game still answers its own style where it does.
 *
 * @param element - The text, its style of this frame resolved.
 * @returns The key.
 */
export function writtenKeyOf(element: Element): string {
  return namedKeyOf(element.style, element.node.props.style) ?? DEFAULT_TEXT_STYLE;
}

/**
 * Tells whether a tag draws nothing of its own, so its `Shape` is invisible unless its style fills.
 *
 * @param type - The intrinsic tag.
 * @returns True for the seven container tags and the content of a scroll.
 * @example
 * ```ts
 * isContainer("row"); // true
 * ```
 */
export function isContainer(type: string): boolean {
  return CONTAINERS.has(type);
}

/** The tags that draw nothing of their own: one frozen set, read by every `visualOf` of a container. */
const CONTAINERS: ReadonlySet<string> = Object.freeze(
  new Set(["screen", "layer", "row", "column", "stack", "spacer", ANCHOR, CONTENT])
);

/**
 * Reads the asset key of an image or an icon out of its props.
 *
 * @param props - The props of the element.
 * @returns The texture key, empty when the markup named none.
 * @example
 * ```ts
 * textureOf({ name: "ui.gear" }); // "ui.gear"
 * ```
 */
function textureOf(props: Record<string, unknown>): string {
  const key = props.texture ?? props.name;

  return typeof key === "string" ? key : "";
}

/**
 * Reads the `fit` prop of an image or an icon.
 *
 * @param props - The props of the element.
 * @returns The fit, `"contain"` when the markup named none.
 * @example
 * ```ts
 * spriteFitOf({ fit: "cover" }); // "cover"
 * ```
 */
function spriteFitOf(props: Record<string, unknown>): SpriteFit {
  return FITS.find(fit => fit === props.fit) ?? "contain";
}

/**
 * Reads the content of a text out of its props.
 *
 * @param props - The props of the element.
 * @returns The string or message, empty when the markup named none.
 */
function contentOf(props: Record<string, unknown>): string {
  return (props.content ?? "") as string;
}

/**
 * The bind of a text, when the markup gave it one.
 *
 * @param element - The element to ask about.
 * @returns What `bind()` built, or `undefined` for any other element.
 */
export function bindOf(element: Element): TextBind | undefined {
  const { bind } = element.node.props;
  const isBound = element.type === "text" && typeof bind === "object" && bind !== null;

  return isBound ? (bind as TextBind) : undefined;
}

/**
 * Tells whether an element is a text whose bind names a format of the game, not one of the four
 * built-in ones: such a format answers the style of the label too, so `Text.style` is what the
 * label shows and its `style` prop is only where it starts.
 *
 * @param element - The element to ask about.
 * @returns True for a text whose bind names a format.
 */
export function namesFormat(element: Element): boolean {
  const bind = bindOf(element);

  return bind !== undefined && !isTextFormat(bind.format);
}

/**
 * Whether a nine-slice draws its rim alone: `true` while its style says so, `false` once it did and
 * no longer does, and no field on a panel that was never hollow, so a game's describe and saved
 * values stay as they were without it.
 *
 * @param element - The element framed by the nine-slice.
 * @param hollow - The style's `hollow`.
 * @returns `{ hollow }`, or nothing.
 */
function hollowOf(element: Element, hollow: boolean | undefined): { hollow?: boolean } {
  if (hollow === true) {
    element.hollowed = true;

    return { hollow: true };
  }

  return element.hollowed === true ? { hollow: false } : {};
}

/** The blend field a sprite or a nine-slice value is spread with: one field, or none. */
type BlendField = Readonly<{ blend?: SpriteBlend }>;

/** What an element that never blended spreads into its visual: no field at all. */
const NO_BLEND: BlendField = Object.freeze({});

/** What an element that blended once spreads once its style no longer blends: the glow turned off. */
const NORMAL_BLEND: BlendField = Object.freeze({ blend: "normal" });

/** What an element spreads while its style blends, one frozen object per mode. */
const BLENDS: Readonly<Record<NonNullable<ResolvedStyle["blend"]>, BlendField>> = Object.freeze({
  add: Object.freeze({ blend: "add" }),
  screen: Object.freeze({ blend: "screen" })
});

/**
 * How an image or a nine-slice lays its pixels over what is under it: the style's blend while it
 * says one, `"normal"` once it did and no longer does (a live element is patched, so the old blend
 * would stay), and no field on an element that never blended, so a game's describe and saved
 * values stay as they were without it. Each answer is a frozen module constant: nothing is built.
 *
 * @param element - The element drawn with the sprite or the nine-slice.
 * @param blend - The style's `blend`.
 * @returns `{ blend }`, or nothing.
 */
function blendOf(element: Element, blend: ResolvedStyle["blend"]): BlendField {
  if (blend !== undefined) {
    element.blended = true;

    return BLENDS[blend];
  }

  return element.blended === true ? NORMAL_BLEND : NO_BLEND;
}

/** The detail field a sprite value is spread with: one field, or none. */
type DetailField = Readonly<{ detail?: "small" | "large" }>;

/** What an image without a `detail` prop spreads into its sprite: no field at all. */
const NO_DETAIL: DetailField = Object.freeze({});

/** What an image spreads while its `detail` prop names a copy, one frozen object per copy. */
const DETAILS: Readonly<Record<"small" | "large", DetailField>> = Object.freeze({
  small: Object.freeze({ detail: "small" }),
  large: Object.freeze({ detail: "large" })
});

/**
 * Which copy of a picture with two drawn sizes an image or an icon draws (spec 37): the `detail` prop while it names
 * one, else no field, so the renderer picks and a game's describe and saved values stay as they were without it. The
 * prop removed from a live element is written by `reconcile` as the whole sprite without the field (`dropsDetail`).
 * Each answer is a frozen module constant: nothing is built.
 *
 * @param props - The props of the image or the icon.
 * @returns `{ detail }`, or nothing.
 * @example
 * ```ts
 * detailOf({ texture: "board.items.bow", detail: "large" }); // { detail: "large" }
 * ```
 */
function detailOf(props: Record<string, unknown>): DetailField {
  const detail = props.detail;

  return detail === "small" || detail === "large" ? DETAILS[detail] : NO_DETAIL;
}

/**
 * The box a text wraps at: its laid-out width while it wraps at it, 0 once it fits again, so a
 * text that wrapped draws on one line, and no field on a text that never wrapped.
 *
 * @param element - The text element, with its rect known.
 * @returns `{ box }`, or nothing.
 */
function boxOf(element: Element): { box?: number } {
  if (element.measuredWidth !== undefined) {
    element.boxed = true;

    return { box: element.rect.w };
  }

  return element.boxed === true ? { box: 0 } : {};
}

/**
 * Tells whether a style states the width of its element: a width, or both side edges of an absolute element.
 *
 * @param style - The resolved style.
 * @returns True when it does.
 */
function statesWidth(style: ResolvedStyle): boolean {
  return (
    style.width !== undefined ||
    (style.position === "absolute" && style.left !== undefined && style.right !== undefined)
  );
}

/**
 * Tells whether a style states the height of its element: a height, or both top and bottom edges of an absolute
 * element.
 *
 * @param style - The resolved style.
 * @returns True when it does.
 */
function statesHeight(style: ResolvedStyle): boolean {
  return (
    style.height !== undefined ||
    (style.position === "absolute" && style.top !== undefined && style.bottom !== undefined)
  );
}

/**
 * Whether the layout sized an image to nothing: an axis whose size its style states (a width or a
 * height, or both edges of an absolute element) came out at 0. An image whose style states no size
 * is 0 by 0 too, and draws as its `Sprite` says: at its texture's size, or at the size a game's own
 * system writes into the sprite.
 *
 * @param style - The resolved style of the image.
 * @param rect - Its laid-out rect.
 * @returns True when it draws nothing.
 */
function sizedToNothing(style: ResolvedStyle, rect: Rect): boolean {
  return (statesWidth(style) && rect.w <= 0) || (statesHeight(style) && rect.h <= 0);
}

/**
 * The patch a live element writes into one of its components: every field but the ones the
 * component type gives to a plugin. That plugin keeps such a field for the life of the entity, so
 * a re-render never puts it back to its default: a label keeps the string `text` resolved for it.
 *
 * @param value - The component value the element carries now.
 * @param owned - The fields the component type gives to a plugin.
 * @returns The fields to write.
 * @example
 * ```ts
 * livePatch({ content: "Play", resolved: "" }, ["resolved"]); // { content: "Play" }
 * ```
 */
export function livePatch(value: object, owned: readonly string[]): object {
  if (owned.length === 0) return value;

  return Object.fromEntries(Object.entries(value).filter(([field]) => !owned.includes(field)));
}

/**
 * The rest pose recorded for an extra component: the value of this render, but the fields the
 * component type gives to a plugin stay as the entity carries them, so a render never resets them.
 *
 * @param current - The value the entity carries now; none before the component is added.
 * @param value - The value of this render.
 * @param owned - The fields the component type gives to a plugin.
 * @returns The rest value.
 * @example
 * ```ts
 * restValueOf({ until: 2000, left: 42 }, { until: 5000, left: 0 }, ["left"]); // { until: 5000, left: 42 }
 * ```
 */
export function restValueOf(
  current: object | undefined,
  value: object,
  owned: readonly string[]
): object {
  if (current === undefined || owned.length === 0) return value;

  return { ...current, ...livePatch(value, owned) };
}

/**
 * Writes one field into a kept record at its slot: in place while the record names the same field there.
 *
 * @param kept - The kept record, or nothing yet.
 * @param slot - The slot of the field.
 * @param field - The field.
 * @param value - Its value.
 * @returns False once the record names another field at the slot: it has to be built again.
 */
function writeSlot(
  kept: KeptFields | undefined,
  slot: number,
  field: string,
  value: unknown
): boolean {
  if (kept === undefined || kept.names[slot] !== field) return false;

  kept.record[field] = value;

  return true;
}

/**
 * Keeps a new record under a component name: what a kept record is built from when its fields changed.
 *
 * @param cache - The kept patches or the kept rest values of the layout state.
 * @param name - The component name.
 * @returns The new, empty record, kept.
 */
function keepFields(cache: Map<string, KeptFields>, name: string): KeptFields {
  const kept: KeptFields = { names: [], record: {} };

  cache.set(name, kept);

  return kept;
}

/**
 * `livePatch`, written into a record kept per component name and read at once by the write it is passed to, which
 * copies it (`ecs.set`). A value whose fields change gets a new record.
 *
 * @param cache - The kept patches of the layout state (`livePatches`).
 * @param name - The component name.
 * @param value - The component value the element carries now.
 * @param owned - The fields left alone.
 * @returns The fields to write.
 */
export function keptLivePatch(
  cache: Map<string, KeptFields>,
  name: string,
  value: object,
  owned: readonly string[]
): object {
  if (owned.length === 0) return value;

  const fields = value as Readonly<Record<string, unknown>>;
  let kept = cache.get(name);
  let slot = 0;
  let same = kept !== undefined;

  // Per write: `for…in` over the value, no entries, no filter and no new object while the fields stand.
  for (const field in fields) {
    if (owned.includes(field)) continue;

    same = writeSlot(kept, slot, field, fields[field]) && same;
    slot++;
  }

  if (same && kept !== undefined && slot === kept.names.length) return kept.record;

  kept = keepFields(cache, name);

  for (const field in fields) {
    if (owned.includes(field)) continue;

    kept.names.push(field);
    kept.record[field] = fields[field];
  }

  return kept.record;
}

/**
 * `restValueOf`, written into a record kept per component name and read at once by the `setRest` it is passed to,
 * which copies it: the fields of the entity's value, those of this render over them but the ones left alone, then the
 * fields of this render the entity lacks. A value whose fields change gets a new record.
 *
 * @param cache - The kept rest values of the layout state (`restValues`).
 * @param name - The component name.
 * @param current - The value the entity carries now; none before the component is added.
 * @param value - The value of this render.
 * @param owned - The fields left alone.
 * @returns The rest value.
 */
export function keptRestValue(
  cache: Map<string, KeptFields>,
  name: string,
  current: object | undefined,
  value: object,
  owned: readonly string[]
): object {
  if (current === undefined || owned.length === 0) return value;

  const now = current as Readonly<Record<string, unknown>>;
  const fields = value as Readonly<Record<string, unknown>>;
  let kept = cache.get(name);
  let same = kept !== undefined;
  let slot = 0;

  // Per record: the two `for…in` walks the spread of `restValueOf` makes, written in place.
  for (const field in now) {
    const written = !owned.includes(field) && field in fields;

    same = writeSlot(kept, slot, field, written ? fields[field] : now[field]) && same;
    slot++;
  }

  for (const field in fields) {
    if (field in now || owned.includes(field)) continue;

    same = writeSlot(kept, slot, field, fields[field]) && same;
    slot++;
  }

  if (same && kept !== undefined && slot === kept.names.length) return kept.record;

  kept = keepFields(cache, name);

  const built = restValueOf(current, value, owned) as Readonly<Record<string, unknown>>;

  for (const field in built) {
    kept.names.push(field);
    kept.record[field] = built[field];
  }

  return kept.record;
}

/**
 * The fields of the visuals `visualOf` derives from the rect, all a moved element writes (F249), in one place: the size
 * of a `Sprite` or a `NineSlice`, the `w` and `h` of a `Shape`, the `box` of a `Text`, and the `alpha` of an image
 * while it is, or was, sized to nothing. The rest of a look depends on the style and the markup alone, which the render
 * that changed them wrote, so a motion or a game's system that wrote one of them since keeps it: the clips, the arc's
 * share and ends, the tint, the texture, the fit and the blend never depend on the rect.
 */
const MOVED_SIZE: readonly string[] = Object.freeze(["width", "height"]);
const MOVED_SPRITE_HIDING: readonly string[] = Object.freeze(["width", "height", "alpha"]);
const MOVED_SHAPE: readonly string[] = Object.freeze(["w", "h"]);
const MOVED_TEXT: readonly string[] = Object.freeze(["box"]);

/**
 * The fields of a visual a moved element writes (F249): its size, or a text's box, and on an image sized to nothing now
 * or before its move its alpha too, so it hides, and takes its style's alpha back once it has a size. Each answer is
 * one frozen list of the module.
 *
 * @param element - The moved element, its rect and the one before it known.
 * @param type - The component type of its visual.
 * @returns The fields to write, or nothing for a visual ui does not draw: it is written whole.
 */
export function movedFieldsOf(
  element: Element,
  type: AnyComponentType
): readonly string[] | undefined {
  if (type === Shape) return MOVED_SHAPE;
  if (type === NineSlice) return MOVED_SIZE;
  if (type === Text) return MOVED_TEXT;
  if (type !== Sprite) return undefined;

  const { style } = element;
  const hides = sizedToNothing(style, element.rect) || sizedToNothing(style, element.previous);

  return hides ? MOVED_SPRITE_HIDING : MOVED_SIZE;
}

/** The fields of one axis of a visual a move takes from a running entry (F-FOLLOW-QUIET-ENTER), by visual and axis. */
const TAKEN_SHAPE_W: readonly string[] = Object.freeze(["w"]);
const TAKEN_SHAPE_H: readonly string[] = Object.freeze(["h"]);
const TAKEN_SIZE_W: readonly string[] = Object.freeze(["width"]);
const TAKEN_SIZE_H: readonly string[] = Object.freeze(["height"]);
const TAKEN_HIDING_W: readonly string[] = Object.freeze(["width", "alpha"]);
const TAKEN_HIDING_H: readonly string[] = Object.freeze(["height", "alpha"]);

/**
 * The fields of the visual of a moved element whose axis changed (F-FOLLOW-QUIET-ENTER): a new width takes the width
 * and a text's box, a new height the height, both take all `movedFieldsOf` gives; an image sized to nothing keeps its
 * alpha in each. A move of the position alone, or of the height of a text, takes none. Each answer is one frozen list
 * of the module.
 *
 * @param element - The moved element, its rect and the one before it known.
 * @param type - The component type of its visual.
 * @returns The fields to take, or nothing when no axis of the visual changed.
 */
export function takenFieldsOf(
  element: Element,
  type: AnyComponentType
): readonly string[] | undefined {
  const { rect, previous } = element;
  const widens = rect.w !== previous.w;
  const heightens = rect.h !== previous.h;

  if (widens && heightens) return movedFieldsOf(element, type);
  if (!widens && !heightens) return undefined;
  if (type === Text) return widens ? MOVED_TEXT : undefined;
  if (type === Shape) return widens ? TAKEN_SHAPE_W : TAKEN_SHAPE_H;

  return axisFieldsOf(movedFieldsOf(element, type), widens);
}

/**
 * The fields of one axis of the size an image or a nine-slice writes when moved, its alpha kept while it hides. Pure:
 * `moved` is one of the module's frozen lists, compared by identity.
 *
 * @param moved - The fields its move writes (`movedFieldsOf`).
 * @param widens - True for the width, false for the height.
 * @returns The fields of that axis, or nothing for a visual not sized by width and height.
 */
function axisFieldsOf(
  moved: readonly string[] | undefined,
  widens: boolean
): readonly string[] | undefined {
  if (moved === MOVED_SIZE) return widens ? TAKEN_SIZE_W : TAKEN_SIZE_H;
  if (moved === MOVED_SPRITE_HIDING) return widens ? TAKEN_HIDING_W : TAKEN_HIDING_H;

  return undefined;
}

/**
 * The patch of the fields of a value a moved element writes, read at once by the write it is passed to, which copies
 * it (`ecs.set`): the fields of `fields` the value has and `owned` leaves to others, written into a record kept per
 * component name. Fields that change get a new record.
 *
 * @param cache - The kept patches of moved writes, by component name.
 * @param name - The component name.
 * @param value - The component value the element carries now.
 * @param fields - The fields a moved element writes (`movedFieldsOf`).
 * @param owned - The fields left alone.
 * @returns The fields to write, or nothing when none is left.
 */
export function keptMovedPatch(
  cache: Map<string, KeptFields>,
  name: string,
  value: object,
  fields: readonly string[],
  owned: readonly string[]
): object | undefined {
  const values = value as Readonly<Record<string, unknown>>;
  let kept = cache.get(name);
  let slot = 0;
  let same = kept !== undefined;

  // Per moved write: `for…in` over the value, as `keptLivePatch` walks it: no key array, no new object while the fields
  // stand.
  for (const field in values) {
    if (!fields.includes(field) || owned.includes(field)) continue;

    same = writeSlot(kept, slot, field, values[field]) && same;
    slot++;
  }

  if (slot === 0) return undefined;
  if (same && kept !== undefined && slot === kept.names.length) return kept.record;

  kept = keepFields(cache, name);

  // `undefined` first: the record's shape then holds each field as any value, not as a double, so `ecs.set` copies the
  // number the read above already boxed instead of boxing it again (16 B a field a write, measured).
  for (const field in values) {
    if (!fields.includes(field) || owned.includes(field)) continue;

    kept.names.push(field);
    kept.record[field] = undefined;
  }

  for (const field of kept.names) kept.record[field] = values[field];

  return kept.record;
}

/** What `keepWritten` records for a field ui did not write: equal to no value, so the next write writes it. */
const UNWRITTEN: unique symbol = Symbol("unwritten");

/**
 * The changed fields of the write under way, by slot, filled in place by `keptChangedPatch` and never shrunk: their
 * names, their values (each read once: a fractional number read twice is boxed twice), how many slots are filled, and
 * the ordinal of the next field `take` looks at, which is that field's bit in the mask.
 */
const slots: { names: string[]; values: unknown[]; filled: number; ordinal: number } = {
  names: [],
  values: [],
  filled: 0,
  ordinal: 0
};

/** The bits of a mask: a field past the last one shares a bit, which only costs a record built again. */
const MASK_BITS = 32;

/**
 * The patch of a visual written again (F-STYLE-OVER-MOTION): the fields of this render whose value is not the one ui
 * last wrote (`written`, see `keepWritten`), but the ones `owned` leaves to others, written into a record kept per
 * component name and per set of changed fields, and read at once by the write it is passed to, which copies it
 * (`ecs.set`). A field the style says again is not written: what a motion or a game's system left there since stays (a
 * hold panel faded to 0 stays at 0 through a resize). A field compares by identity, so a new object in a render is
 * written. `written` is brought up to date in place: a changed field takes its new value, a field left alone is marked
 * not written. Each field of the value is read once. Two elements that change other fields in one pass (one resized,
 * one faded) each find their own record, so neither builds the other's.
 *
 * @param cache - The kept patches of such writes, by component name, then by the mask of the changed fields.
 * @param name - The component name.
 * @param value - The value of this render.
 * @param written - What ui last wrote of this visual, brought up to date.
 * @param owned - The fields left alone.
 * @returns The fields to write, or nothing when none changed.
 */
export function keptChangedPatch(
  cache: Map<string, Map<number, KeptFields>>,
  name: string,
  value: object,
  written: Record<string, unknown>,
  owned: readonly string[]
): object | undefined {
  // A field left alone is not written: the next write that names it writes it.
  // eslint-disable-next-line unicorn/no-for-loop -- the hot path walks by index: a `for…of` here cost 497 B a moved pass (anchor.perf)
  for (let index = 0; index < owned.length; index++) {
    const field = owned[index];

    if (field !== undefined && Object.hasOwn(written, field)) written[field] = UNWRITTEN;
  }

  slots.filled = 0;
  slots.ordinal = 0;

  const mask =
    name === Shape.componentName
      ? shapeChanged(value as Readonly<ShapeValue>, written, owned)
      : fieldsChanged(value as Readonly<Record<string, unknown>>, written, owned);

  if (slots.filled === 0) return undefined;

  return keptRecord(cache, name, mask, slots.filled);
}

/**
 * Takes one field into the next slot when it changed: its value read once, `written` brought up to date with it. A
 * field left alone is not taken. Each call is the next field in order, so its bit in the mask is its ordinal.
 *
 * @param changed - Whether the field's value is not the one written.
 * @param values - The value of this render.
 * @param written - What ui last wrote.
 * @param field - The field.
 * @param owned - The fields left alone.
 * @returns The field's bit when it was taken, else 0.
 */
function take(
  changed: boolean,
  values: Readonly<Record<string, unknown>>,
  written: Record<string, unknown>,
  field: string,
  owned: readonly string[]
): number {
  const bit = 1 << (slots.ordinal++ % MASK_BITS);

  if (!changed || owned.includes(field)) return 0;

  fill(written, field, values[field]);

  return bit;
}

/**
 * Fills the next slot with a changed field and brings `written` up to date with it.
 *
 * @param written - What ui last wrote.
 * @param field - The field.
 * @param next - Its value of this render.
 */
function fill(written: Record<string, unknown>, field: string, next: unknown): void {
  slots.names[slots.filled] = field;
  slots.values[slots.filled] = next;
  written[field] = next;
  slots.filled++;
}

/**
 * The changed fields of a value of any visual, by a `for…in` over it: bit `i` for its `i`-th field, as `take` counts
 * them. Each field is read once; a fractional number boxes there.
 *
 * @param values - The value of this render.
 * @param written - What ui last wrote.
 * @param owned - The fields left alone.
 * @returns The mask of the fields taken.
 */
function fieldsChanged(
  values: Readonly<Record<string, unknown>>,
  written: Record<string, unknown>,
  owned: readonly string[]
): number {
  let mask = 0;

  for (const field in values) {
    const bit = 1 << (slots.ordinal++ % MASK_BITS);
    const next = values[field];

    if (next === written[field] || owned.includes(field)) continue;

    fill(written, field, next);
    mask |= bit;
  }

  return mask;
}

/**
 * The changed fields of a `Shape`, the visual kept in place on most elements (F244): each field compared by name, so
 * a fractional number is compared unboxed and only a changed one is read again (16 B for a fractional one), as
 * `shapeMoved` reads them. One bit per field, in the order of its type.
 *
 * @param after - The value of this render.
 * @param written - What ui last wrote.
 * @param owned - The fields left alone.
 * @returns The mask of the fields taken.
 */
function shapeChanged(
  after: Readonly<ShapeValue>,
  written: Record<string, unknown>,
  owned: readonly string[]
): number {
  const values = after as unknown as Readonly<Record<string, unknown>>;
  // An arc's share and ends: a value without them leaves them out, as a patch does.
  const arc = after.sweep !== undefined || after.cap !== undefined;

  return (
    take(after.kind !== written.kind, values, written, "kind", owned) |
    take(after.w !== written.w, values, written, "w", owned) |
    take(after.h !== written.h, values, written, "h", owned) |
    take(after.fill !== written.fill, values, written, "fill", owned) |
    take(after.fillAlpha !== written.fillAlpha, values, written, "fillAlpha", owned) |
    take(after.alpha !== written.alpha, values, written, "alpha", owned) |
    take(after.radius !== written.radius, values, written, "radius", owned) |
    take(after.stroke !== written.stroke, values, written, "stroke", owned) |
    take(after.strokeWidth !== written.strokeWidth, values, written, "strokeWidth", owned) |
    take(after.dash !== written.dash, values, written, "dash", owned) |
    take(after.clip !== written.clip, values, written, "clip", owned) |
    take(arc && after.sweep !== written.sweep, values, written, "sweep", owned) |
    take(arc && after.cap !== written.cap, values, written, "cap", owned)
  );
}

/**
 * The record of the patch of `count` changed fields in the slots, kept under the component name and the mask: filled
 * in place while its fields stand, built anew when they do not.
 *
 * @param cache - The kept patches, by component name, then by mask.
 * @param name - The component name.
 * @param mask - The mask of the changed fields.
 * @param count - How many slots are filled.
 * @returns The record to write.
 */
function keptRecord(
  cache: Map<string, Map<number, KeptFields>>,
  name: string,
  mask: number,
  count: number
): object {
  let byMask = cache.get(name);

  if (byMask === undefined) {
    byMask = new Map();
    cache.set(name, byMask);
  }

  const kept = byMask.get(mask);
  let same = kept !== undefined && kept.names.length === count;

  for (let slot = 0; slot < count; slot++) {
    same = writeSlot(kept, slot, slots.names[slot] ?? "", slots.values[slot]) && same;
  }

  if (same && kept !== undefined) return kept.record;

  const built: KeptFields = { names: slots.names.slice(0, count), record: {} };

  // `undefined` first, as in `keptMovedPatch`: the record's shape holds each field untyped, so a number is not boxed again.
  for (const field of built.names) built.record[field] = undefined;
  for (let slot = 0; slot < count; slot++)
    built.record[slots.names[slot] ?? ""] = slots.values[slot];

  byMask.set(mask, built);

  return built.record;
}

/**
 * Marks fields of what ui last wrote as not written (F-STYLE-OVER-MOTION): the fields of its rect a moved element wrote
 * (`movedFieldsOf`). Nothing is read, so nothing is boxed; the next write of the same visual writes them again, which
 * is right for a field ui gives from the rect.
 *
 * @param element - The live element.
 * @param fields - The fields to mark.
 */
export function forgetWritten(element: Element, fields: readonly string[]): void {
  const written = element.written;

  if (written === undefined) return;

  // eslint-disable-next-line unicorn/no-for-loop -- the hot path walks by index: a `for…of` here cost 497 B a moved pass (anchor.perf)
  for (let index = 0; index < fields.length; index++) {
    const field = fields[index];

    if (field !== undefined && Object.hasOwn(written, field)) written[field] = UNWRITTEN;
  }
}

/**
 * Keeps the fields of the visual ui just wrote on an element with no `change` hook of it (F-STYLE-OVER-MOTION): copied
 * into its `written` record in place, made at the first write; a tag keeps none. A field the write left alone, or one
 * the value no longer has, is recorded as not written, so a later render that names it writes it. The record holds each
 * field untyped (`undefined` first, as `keptMovedPatch` does), so a number read from the value is not boxed again.
 *
 * @param element - The live element.
 * @param value - The fields of its visual as this render has them, or `true` for a tag.
 * @param left - The fields the write left alone.
 */
export function keepWritten(element: Element, value: object | true, left: readonly string[]): void {
  if (value === true) {
    element.written = undefined;

    return;
  }

  const fields = value as Readonly<Record<string, unknown>>;
  let written = element.written;

  if (written === undefined) {
    written = {};
    for (const field in fields) written[field] = undefined;
    element.written = written;
  }

  for (const field in written) {
    if (!(field in fields)) written[field] = UNWRITTEN;
  }

  for (const field in fields) written[field] = left.includes(field) ? UNWRITTEN : fields[field];
}

/** The sizes of a sprite ui leaves alone, by axis: one list each, never a new one. */
const LEFT_NONE: readonly string[] = [];
const LEFT_WIDTH: readonly string[] = ["width"];
const LEFT_HEIGHT: readonly string[] = ["height"];
const LEFT_BOTH: readonly string[] = ["width", "height"];

/**
 * The list of sizes left alone for the axes that are.
 *
 * @param width - The width is left alone.
 * @param height - The height is left alone.
 * @returns One of the four lists.
 */
function leftSizes(width: boolean, height: boolean): readonly string[] {
  if (width && height) return LEFT_BOTH;
  if (width) return LEFT_WIDTH;

  return height ? LEFT_HEIGHT : LEFT_NONE;
}

/**
 * The fields of a value ui does not write onto a live element, or record as its rest: those its component type gives
 * to a plugin; for the `Sprite` of an image or an icon, the size on an axis its style does not state and the layout
 * left at 0; and for the `Text` of a label whose bind names a format, the style its format answered (F135). A game's own
 * system sizes such a sprite; written again by ui (a new viewport, a covered root, a restore) it went back to 0 by 0,
 * drawn at its texture's size (F111). On a first add the size is 0 anyway, the texture's. `element.node` is the node of
 * this render, so a bind that went back to a built-in format or left has its prop written as usual.
 *
 * @param element - The element.
 * @param type - The component type of the value.
 * @param owned - The fields its type gives to a plugin.
 * @returns The fields left alone.
 */
export function fieldsLeftAlone(
  element: Element,
  type: AnyComponentType,
  owned: readonly string[]
): readonly string[] {
  if (type === Text) return namesFormat(element) ? joined(owned, WITH_STYLE) : owned;

  const { style, rect } = element;
  const isImage = element.type === "image" || element.type === "icon";

  if (!isImage || type !== Sprite) return owned;

  const width = rect.w <= 0 && !statesWidth(style);
  const height = rect.h <= 0 && !statesHeight(style);
  const sizes = leftSizes(width, height);

  if (owned.length === 0) return sizes;

  return sizes.length === 0 ? owned : joined(owned, sizes);
}

/** The fields of `Text` ui leaves alone on a label whose format answered its style: one list, never a new one. */
const TEXT_FORMATTED: readonly string[] = [...Text.owned, "style"];

/** The fields of `Sprite` ui leaves alone with the sizes left alone, by axis: one list each, never a new one. */
const SPRITE_LEFT_WIDTH: readonly string[] = [...Sprite.owned, "width"];
const SPRITE_LEFT_HEIGHT: readonly string[] = [...Sprite.owned, "height"];
const SPRITE_LEFT_BOTH: readonly string[] = [...Sprite.owned, "width", "height"];

/**
 * Two lists of fields one after the other: one of the module's lists when the owned fields are the type's own, else a
 * new one, as a type registered with other owned fields has them.
 *
 * @param owned - The fields a component type gives to a plugin.
 * @param more - `["style"]`, or one of the lists of sizes left alone.
 * @returns The joined list.
 */
function joined(owned: readonly string[], more: readonly string[]): readonly string[] {
  if (owned === Text.owned && more === WITH_STYLE) return TEXT_FORMATTED;
  if (owned === Sprite.owned && more === LEFT_WIDTH) return SPRITE_LEFT_WIDTH;
  if (owned === Sprite.owned && more === LEFT_HEIGHT) return SPRITE_LEFT_HEIGHT;
  if (owned === Sprite.owned && more === LEFT_BOTH) return SPRITE_LEFT_BOTH;

  return [...owned, ...more];
}

/** The style of a text whose format answered it, as a list `fieldsLeftAlone` joins to the owned fields. */
const WITH_STYLE: readonly string[] = ["style"];

/**
 * The visual component of an element: a sprite for an image or an icon (at alpha 0 while its style
 * states a size the layout makes 0: the renderer draws a sprite of width 0 at its texture's size,
 * so the size alone cannot say "nothing"; with the copy its `detail` prop names), the text for a text (in the key of `writtenKeyOf`, with
 * its laid-out width as the box a `"box"` style wraps at), the nine-slice of its style (outlined
 * when the style sets `debug`, its rim alone when it sets `hollow`; the sprite and the nine-slice
 * blended by the style's `blend`), or a rounded rectangle, a triangle with `shape: "triangle"`, its
 * stroke dashed with `dash`, or an arc with `shape: "arc"`
 * over the `sweep` of its style, ended by its `cap`. A clipping element (`scroll`,
 * `overflow: "hidden"`) keeps the rectangle, which carries the clip; a text field's rectangle
 * clips too, and a nine-slice field draws its slices and clips to them. A style with a stroke and
 * no fill draws only the stroke, a ring. A container with no fill and no stroke gets a rectangle that draws
 * nothing, no fill and no stroke: the renderer hangs children under the display object of their
 * parent, so every parent needs one. It keeps the alpha of its style, because the alpha of an
 * entity fades its children too.
 *
 * @param element - The element to draw, with its rect known.
 * @returns The component values: one visual.
 */
export function visualOf(element: Element): AnyComponentValue[] {
  const { style, type, node, rect } = element;
  const alpha = style.alpha ?? 1;
  const tint = style.tint ?? Sprite.defaults.tint;

  if (type === "image" || type === "icon") {
    const hidden = sizedToNothing(style, rect);

    return [
      Sprite({
        texture: textureOf(node.props),
        tint,
        // Sized to nothing, it draws nothing and, below the hit test's alpha, takes no tap.
        alpha: hidden ? 0 : alpha,
        anchor: { x: 0, y: 0 },
        width: rect.w,
        height: rect.h,
        fit: spriteFitOf(node.props),
        // Only on an image that blended once: a variant that made it glow never leaves it glowing after.
        ...blendOf(element, style.blend),
        // Only while the prop names a copy: without it the renderer picks.
        ...detailOf(node.props)
      })
    ];
  }

  // No `change.Text` hook reads the value before: the element's kept value is written in place (F244 В).
  if (type === "text" && element.motion?.change?.Text === undefined) return keptTextOf(element);

  if (type === "text") {
    return [
      Text({
        content: contentOf(node.props),
        style: writtenKeyOf(element),
        bind: node.props.bind as undefined,
        anchor: { x: 0, y: 0 },
        alpha,
        // The laid-out width, only on a text of a style with `wrap: "box"` that wrapped at its box:
        // any other text carries no box, so a saved or described value has none.
        ...boxOf(element)
      })
    ];
  }

  const clip = type === "scroll" || style.overflow === "hidden";

  if (style.nineSlice !== undefined && !clip) {
    return [
      NineSlice({
        texture: style.nineSlice,
        width: rect.w,
        height: rect.h,
        alpha,
        tint,
        debug: style.debug ?? false,
        // A text field framed by slices clips its value to them, so a long one never leaves it.
        clip: type === "input",
        // Only on a panel that was hollow once: a variant that made it hollow never leaves it hollow after.
        ...hollowOf(element, style.hollow),
        ...blendOf(element, style.blend)
      })
    ];
  }

  const filled = style.fill !== undefined || style.stroke !== undefined;
  const invisible = isContainer(type) && !filled;

  // No `change.Shape` hook reads the value before: the element's kept value is written in place (F244 В).
  if (element.motion?.change?.Shape === undefined) {
    return keptShapeOf(element, style, rect, invisible, clip || type === "input");
  }

  const shape = {
    kind: style.shape ?? "rect",
    w: rect.w,
    h: rect.h,
    fill: style.fill ?? Shape.defaults.fill,
    // No `fill` paints nothing inside: a stroke-only ring, or a button whose label is all it shows.
    fillAlpha: style.fill === undefined ? 0 : Shape.defaults.fillAlpha,
    // The alpha fades the children too: a container that draws nothing keeps its style's.
    alpha,
    radius: style.radius ?? 0,
    stroke: style.stroke ?? Shape.defaults.stroke,
    strokeWidth: invisible ? 0 : (style.strokeWidth ?? 0),
    dash: style.dash ?? 0,
    // A text field clips its value to its box, so a long one never leaves it.
    clip: clip || type === "input"
  };

  // An arc writes its share and its ends, both, so the share of an earlier render never stays on it; a rectangle or a
  // triangle writes neither and ignores what an earlier arc left.
  if (shape.kind !== "arc") return [Shape(shape)];

  return [
    Shape({
      ...shape,
      sweep: style.sweep ?? arcDefaults.sweep,
      cap: style.cap ?? arcDefaults.cap
    })
  ];
}

/**
 * A new kept `Shape` of an element: the defaults of the type, in their order, its fields written by `keptShapeOf`.
 *
 * @param arc - Whether it draws an arc.
 * @returns The kept value and its one-value list.
 */
function newKeptShape(arc: boolean): KeptShape {
  const value: Record<string, unknown> = { ...Shape.defaults };
  const entry: AnyComponentValue = { type: Shape, value };

  return { arc, value, values: [entry] };
}

/**
 * A kept `Text` value: the defaults, a box when it carries one, and its one-value list.
 *
 * @param boxed - Whether the text carries a box.
 * @returns The kept value.
 */
function newKeptText(boxed: boolean): KeptText {
  const value: Record<string, unknown> = { ...Text.defaults, anchor: { x: 0, y: 0 } };

  if (boxed) value.box = 0;

  const entry: AnyComponentValue = { type: Text, value };

  return { boxed, value, values: [entry] };
}

/**
 * The `Text` of an element no `change.Text` hook watches, as `visualOf` builds it, written into the element's kept
 * value: the same fields `Text({ ... })` makes, in the same order. A text that starts to carry a box gets a new kept
 * value.
 *
 * @param element - The text element.
 * @returns The element's kept one-value list.
 */
function keptTextOf(element: Element): AnyComponentValue[] {
  const props = element.node.props;
  // `boxOf`, by its two cases: a text wrapped at its box carries it, and one that wrapped once carries 0.
  const measured = element.measuredWidth !== undefined;

  if (measured) element.boxed = true;

  const boxed = element.boxed === true;
  let kept = element.keptText;

  if (kept?.boxed !== boxed) {
    kept = newKeptText(boxed);
    element.keptText = kept;
  }

  const value = kept.value;

  value.content = contentOf(props);
  value.style = writtenKeyOf(element);
  value.bind = props.bind as TextBind | undefined;
  value.alpha = element.style.alpha ?? 1;
  if (boxed) value.box = measured ? element.rect.w : 0;

  return kept.values;
}

/**
 * The `Shape` of an element no `change.Shape` hook watches, as `visualOf` builds it, written into the element's kept
 * value: the same fields as `Shape({ ... })` makes, so every write, record and add copies what it did. An arc keeps
 * its share and its ends; a shape that turns into an arc, or back, gets a new kept value.
 *
 * @param element - The element to draw.
 * @param style - Its resolved style.
 * @param rect - Its rect.
 * @param invisible - Whether it is a container that draws nothing.
 * @param clip - Whether its rectangle clips.
 * @returns The element's kept one-value list.
 */
function keptShapeOf(
  element: Element,
  style: ResolvedStyle,
  rect: Rect,
  invisible: boolean,
  clip: boolean
): AnyComponentValue[] {
  const kind = style.shape ?? "rect";
  const arc = kind === "arc";
  let kept = element.keptShape;

  if (kept?.arc !== arc) {
    kept = newKeptShape(arc);
    element.keptShape = kept;
  }

  const value = kept.value;

  value.kind = kind;
  value.w = rect.w;
  value.h = rect.h;
  value.fill = style.fill ?? Shape.defaults.fill;
  // No `fill` paints nothing inside: a stroke-only ring, or a button whose label is all it shows.
  value.fillAlpha = style.fill === undefined ? 0 : Shape.defaults.fillAlpha;
  // The alpha fades the children too: a container that draws nothing keeps its style's.
  value.alpha = style.alpha ?? 1;
  value.radius = style.radius ?? 0;
  value.stroke = style.stroke ?? Shape.defaults.stroke;
  value.strokeWidth = invisible ? 0 : (style.strokeWidth ?? 0);
  value.dash = style.dash ?? 0;
  // A text field clips its value to its box, so a long one never leaves it.
  value.clip = clip;

  if (arc) {
    value.sweep = style.sweep ?? arcDefaults.sweep;
    value.cap = style.cap ?? arcDefaults.cap;
  }

  return kept.values;
}

/**
 * The element itself and every element above it, nearest first.
 *
 * @param element - Where the walk starts.
 * @param lookup - How a parent entity becomes its element.
 * @returns The chain up to the root element.
 */
function chainOf(element: Element, lookup: ElementLookup): Element[] {
  const chain: Element[] = [];
  let current: Element | undefined = element;

  while (current !== undefined) {
    chain.push(current);
    current = current.parent === undefined ? undefined : lookup(current.parent);
  }

  return chain;
}

/**
 * The scale an element is drawn at by the `fit: "contain"` of itself and its ancestors.
 *
 * @param element - The element to ask about.
 * @param lookup - How a parent entity becomes its element.
 * @returns The product of the fit scales, 1 when nothing on the way up fits.
 */
export function fitScaleOf(element: Element, lookup: ElementLookup): number {
  return chainOf(element, lookup).reduce((scale, above) => scale * above.fit, 1);
}

/**
 * Scales a rect about the centre of every fitted link of a chain, in order: the way ui draws a
 * `fit: "contain"`. A link with fit 1 leaves the rect alone.
 *
 * @param rect - The natural rect.
 * @param chain - The element and its ancestors, nearest first, each with its rect and fit scale.
 * @returns The drawn rect, a new object.
 * @example
 * ```ts
 * scaleByFits({ x: 0, y: 0, w: 100, h: 100 }, [{ rect: { x: 0, y: 0, w: 100, h: 100 }, fit: 0.5 }]); // { x: 25, y: 25, w: 50, h: 50 }
 * ```
 */
export function scaleByFits(
  rect: Readonly<Rect>,
  chain: readonly { readonly rect: Readonly<Rect>; readonly fit: number }[]
): Rect {
  let drawn: Rect = { ...rect };

  for (const above of chain) {
    if (above.fit === 1) continue;

    const centre = { x: above.rect.x + above.rect.w / 2, y: above.rect.y + above.rect.h / 2 };

    drawn = {
      x: centre.x + above.fit * (drawn.x - centre.x),
      y: centre.y + above.fit * (drawn.y - centre.y),
      w: drawn.w * above.fit,
      h: drawn.h * above.fit
    };
  }

  return drawn;
}

/**
 * Where an element is drawn at rest, in root coordinates: its natural rect, scaled about the
 * centre of every fitted element on the way up, the element itself included. The visual
 * transform styles (offset, scale) are left out: they are a state look, never a place.
 *
 * @param element - The element to place.
 * @param lookup - How a parent entity becomes its element.
 * @returns The drawn rect.
 */
export function visualRectOf(element: Element, lookup: ElementLookup): Rect {
  return scaleByFits(element.rect, chainOf(element, lookup));
}

/**
 * Tells whether two transforms put a view in the same place. A missing `scaleX` or `scaleY` counts as 1.
 *
 * @param first - One pose.
 * @param second - The other.
 * @returns True when every field and the pivot are equal.
 * @example
 * ```ts
 * samePose(
 *   { x: 1, y: 2, rotation: 0, scale: 1, pivot: { x: 0, y: 0 } },
 *   { x: 1, y: 2, rotation: 0, scale: 1, scaleX: 1, pivot: { x: 0, y: 0 } }
 * ); // true
 * samePose(
 *   { x: 1, y: 2, rotation: 0, scale: 1, pivot: { x: 0, y: 0 } },
 *   { x: 1, y: 2, rotation: 0, scale: 1, scaleX: 0.5, pivot: { x: 0, y: 0 } }
 * ); // false
 * ```
 */
export function samePose(
  first: Readonly<TransformValue>,
  second: Readonly<TransformValue>
): boolean {
  // `in`, not `?? 1` on the load: plain and stretched poses meet here, and a double read from one shape or `undefined`
  // from the other is boxed.
  const firstX = "scaleX" in first ? (first.scaleX ?? 1) : 1;
  const secondX = "scaleX" in second ? (second.scaleX ?? 1) : 1;
  const firstY = "scaleY" in first ? (first.scaleY ?? 1) : 1;
  const secondY = "scaleY" in second ? (second.scaleY ?? 1) : 1;

  return (
    first.x === second.x &&
    first.y === second.y &&
    first.rotation === second.rotation &&
    first.scale === second.scale &&
    firstX === secondX &&
    firstY === secondY &&
    first.pivot.x === second.pivot.x &&
    first.pivot.y === second.pivot.y
  );
}

/**
 * Where a local box of a view lands in root space: moved by the pose, scaled around its pivot, per axis
 * (`scale × scaleX` wide, `scale × scaleY` tall). A guide hole is axis-aligned, so the rotation is left out. A size is
 * a magnitude: a view flipped by a negative factor keeps its width and starts at its left edge.
 *
 * @param pose - The root pose of the view, `rootPoseOf` of `renderer`.
 * @param local - The box in the view's local units.
 * @returns The rect in root coordinates.
 * @example
 * ```ts
 * drawnRect({ x: 200, y: 200, rotation: 0, scale: 0.8, pivot: { x: 250, y: 250 } },
 *   { x: 50, y: 50, w: 100, h: 100 }); // { x: 40, y: 40, w: 80, h: 80 }
 * // A ribbon of 200 x 40 squeezed to half its width about its left edge.
 * drawnRect({ x: 0, y: 0, rotation: 0, scale: 1, scaleX: 0.5, pivot: { x: 0, y: 0 } },
 *   { x: 0, y: 0, w: 200, h: 40 }); // { x: 0, y: 0, w: 100, h: 40 }
 * ```
 */
export function drawnRect(pose: Readonly<TransformValue>, local: Rect): Rect {
  const factorX = pose.scale * (pose.scaleX ?? 1);
  const factorY = pose.scale * (pose.scaleY ?? 1);
  const w = local.w * Math.abs(factorX);
  const h = local.h * Math.abs(factorY);
  const left = pose.x + factorX * (local.x - pose.pivot.x);
  const top = pose.y + factorY * (local.y - pose.pivot.y);

  return { x: factorX < 0 ? left - w : left, y: factorY < 0 ? top - h : top, w, h };
}
