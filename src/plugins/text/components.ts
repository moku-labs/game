/**
 * @file text plugin — the components a game writes (`Text`, `Countdown`), the `bind` of a numeric
 * field, and the pure helpers `defineGame` binds to one game's keys. Pure: no ctx, no state,
 * no Pixi. Made with the `component()` helper of `world`, so nothing has to be registered.
 */
import type { Message } from "../i18n/types";
import { Transform, type TransformValue } from "../renderer/components";
import { component } from "../world/ecs/define";
import type { ComponentHandle, ComponentValue } from "../world/ecs/types";
import type {
  BindField,
  BindOptions,
  CountdownValue,
  Point,
  TextBind,
  TextFormatFunction,
  TextFormats,
  TextGradient,
  TextGradientStop,
  TextRunStyle,
  TextShadow,
  TextStyle,
  TextStyleInput,
  TextStyles,
  TextValue,
  TextWrap
} from "./types";

/** What a `Text` starts as. Its own const, because a component takes a typed defaults object. */
const textDefaults: TextValue = {
  content: "",
  style: "body",
  bind: undefined,
  anchor: { x: 0.5, y: 0.5 },
  alpha: 1,
  resolved: ""
};

/**
 * Words on the screen: a string or a message, the style it is drawn in, and the string `text`
 * resolved out of it. A game writes `content`, `style`, `bind`, `anchor` and `alpha`; `resolved`
 * is engine-owned and `ui` and the tests read it. `alpha` (1 by default) fades the whole block and
 * is patched in place, so a tween on it rebuilds nothing. `box` (none by default) is the width a
 * style with `wrap: "box"` wraps at; `ui` writes the laid-out width of a text element there.
 */
export const Text = /*#__PURE__*/ component("Text", textDefaults, { owned: ["resolved"] });

/** What a `Countdown` starts as. Its own const, because a component takes a typed defaults object. */
const countdownDefaults: CountdownValue = { until: 0, left: 0 };

/**
 * Shows a numeric component field of the label's own entity: read every frame, written to
 * `Text.resolved` only when the shown string changes. The field must hold a number; the format
 * is `"int"` (rounded) unless named. This root `bind` takes the four built-in formats; the `bind`
 * of `defineGame` is this function and takes the names of the game's `defineTextFormats` too. Reads
 * the component's own name, so a renamed component cannot drift from its label.
 *
 * @param component - The component whose field the label shows.
 * @param field - A numeric field of that component.
 * @param options - How the number is shown.
 * @returns The bind a `Text` carries.
 * @example
 * ```ts
 * const Counter = component("Counter", { value: 0 });
 *
 * bind(Counter, "value"); // { component: "Counter", field: "value", format: "int" }
 *
 * // The chest timer: the time left, as minutes and seconds.
 * Text({ style: "digits", bind: bind(Countdown, "left", { format: "mm:ss" }) });
 * // bind is { component: "Countdown", field: "left", format: "mm:ss" }; 95 s left shows "01:35"
 * ```
 */
export function bind<Value extends object>(
  component: ComponentHandle<Value>,
  field: BindField<Value>,
  options: BindOptions = {}
): TextBind {
  // The one place the brand is put on: the stored value is the three plain fields.
  return { component: component.componentName, field, format: options.format ?? "int" } as TextBind;
}

/**
 * A moment to count down to. A game writes `until`, a moment of `clock` in epoch milliseconds;
 * `text` keeps `left` at the time that is left, computed from one `clock.now()` per frame on the
 * render side, and writes it only when the label bound to it changes. At zero both stay at zero.
 * Nothing of it reaches the save.
 *
 * @example
 * ```ts
 * // The chest of the board opens at a moment of the save; clock.now() is 1_790_000_000_000.
 * view: chest => [
 *   Countdown({ until: chest.opensAt }), // opensAt: 1_790_000_095_000
 *   Text({ style: "digits", bind: bind(Countdown, "left", { format: "mm:ss" }) })
 * ]
 * // after the frame that spawns it: Text.resolved is "01:35", Countdown.left is 95000
 * ```
 */
export const Countdown = /*#__PURE__*/ component("Countdown", countdownDefaults, {
  owned: ["left"]
});

/**
 * What `label` takes: the two things every label needs, and the anchor that has a default.
 *
 * @example
 * ```ts
 * const options: LabelOptions = { text: "+5", style: "board.float", at: { x: 90, y: 180 } };
 * ```
 */
export type LabelOptions = {
  text: string | Message;
  style: string;
  at: Point;
  anchor?: Point;
};

/**
 * Bundles the two components a label needs, so a projection `view` reads as one line. The anchor
 * is the point of the block that sits on the transform.
 *
 * @param options - The text, its style, where it sits, and which point of it sits there.
 * @returns The `Text` and the `Transform` value, in that order.
 * @example
 * ```ts
 * label({ text: "+5", style: "board.float", at: { x: 90, y: 180 } });
 * // [Text({ content: "+5", style: "board.float", bind: undefined,
 * //   anchor: { x: 0.5, y: 0.5 }, alpha: 1, resolved: "" }),
 * //  Transform({ x: 90, y: 180, rotation: 0, scale: 1 })]
 * ```
 */
export function label(
  options: LabelOptions
): [ComponentValue<TextValue>, ComponentValue<TransformValue>] {
  return [
    Text({
      content: options.text,
      style: options.style,
      anchor: options.anchor ?? Text.defaults.anchor
    }),
    Transform({ x: options.at.x, y: options.at.y })
  ];
}

/**
 * Fills the alpha of a shadow a game wrote. Its own function, so the stored shadow carries the
 * four fields, the blur when it is above 0, and nothing else.
 *
 * @param input - The shadow of a style, when it has one.
 * @returns The shadow to draw with, or `undefined`.
 * @example
 * ```ts
 * shadowOf({ color: 0, dx: 0, dy: 4 }); // { color: 0, dx: 0, dy: 4, alpha: 1 }
 * shadowOf({ color: 0, dx: 0, dy: 4, blur: 2 }); // { color: 0, dx: 0, dy: 4, alpha: 1, blur: 2 }
 * ```
 */
function shadowOf(input: TextStyleInput["shadow"]): TextShadow | undefined {
  if (input === undefined) return undefined;

  const { color, dx, dy, alpha = 1, blur = 0 } = input;

  return blur > 0 ? { color, dx, dy, alpha, blur } : { color, dx, dy, alpha };
}

/**
 * Tells whether a wrap is one a style can carry: a width above zero, `"box"` or `"none"`. A style
 * read back from a feature may carry anything, so a word is checked as well as a number.
 *
 * @param wrap - The wrap a style names, as it was stored.
 * @returns False for a number that is not above zero, and for anything else.
 * @example
 * ```ts
 * isWrap("box"); // true
 * ```
 */
function isWrap(wrap: unknown): wrap is TextWrap {
  return typeof wrap === "number" ? wrap > 0 : wrap === "box" || wrap === "none";
}

/**
 * Tells whether a line height is one a style can carry: left out, or a finite number above zero.
 * A style read back from a feature may carry anything, so the type is checked as well.
 *
 * @param lineHeight - The line height a style names, as it was stored.
 * @returns False for a number that is not finite and above zero, and for anything else.
 * @example
 * ```ts
 * isLineHeight(1.28); // true
 * ```
 */
function isLineHeight(lineHeight: unknown): lineHeight is number | undefined {
  if (lineHeight === undefined) return true;

  return typeof lineHeight === "number" && Number.isFinite(lineHeight) && lineHeight > 0;
}

/** The fields `boldStyle` may name: the glyph look of a run. */
const RUN_STYLE_KEYS: readonly string[] = Object.freeze([
  "font",
  "size",
  "fill",
  "gradient",
  "letterSpacing",
  "stroke",
  "strokeWidth",
  "shadow"
]);

/**
 * Tells whether a value is a finite number.
 *
 * @param value - A field of a style, as it was stored.
 * @returns True for a number that is not `NaN` or infinite.
 * @example
 * ```ts
 * isFiniteNumber(Number.NaN); // false
 * ```
 */
function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** What to write instead of a bad gradient. */
const GRADIENT_FIX = "Use two or three [at, color] stops, at from 0 to 1 and ascending.";

/**
 * Tells whether a value is one stop of a gradient: a place from 0 to 1 and a colour.
 *
 * @param value - One entry of a gradient, as it was stored.
 * @returns True for a pair of finite numbers, the first from 0 to 1.
 * @example
 * ```ts
 * isStop([1.1, 0xffffff]); // false
 * ```
 */
function isStop(value: unknown): value is TextGradientStop {
  if (!Array.isArray(value) || value.length !== 2) return false;

  const [at, color] = value as readonly unknown[];

  return isFiniteNumber(at) && at >= 0 && at <= 1 && isFiniteNumber(color);
}

/**
 * Tells whether a value is a gradient a label can be painted with: two or three stops, every place above the one
 * before it.
 *
 * @param value - The gradient of a style, as it was stored.
 * @returns False for anything else.
 * @example
 * ```ts
 * isGradient([[0, 0xff0000], [1, 0x0000ff]]); // true
 * isGradient([[1, 0xff0000], [0, 0x0000ff]]); // false
 * ```
 */
function isGradient(value: unknown): value is TextGradient {
  if (!Array.isArray(value) || value.length < 2 || value.length > 3) return false;

  const stops: readonly unknown[] = value;
  let above = -1;

  for (const stop of stops) {
    if (!isStop(stop) || stop[0] <= above) return false;

    above = stop[0];
  }

  return true;
}

/**
 * Copies a gradient, so the stored style is its own.
 *
 * @param gradient - The gradient a game wrote, checked.
 * @returns The same stops.
 * @example
 * ```ts
 * gradientOf([[0, 0xff0000], [1, 0x0000ff]]); // [[0, 0xff0000], [1, 0x0000ff]]
 * ```
 */
function gradientOf(gradient: TextGradient): TextGradient {
  const [[top, topColor], [next, nextColor], third] = gradient;

  return third === undefined
    ? [
        [top, topColor],
        [next, nextColor]
      ]
    : [
        [top, topColor],
        [next, nextColor],
        [third[0], third[1]]
      ];
}

/**
 * A value as an error shows it.
 *
 * @param value - What the game wrote.
 * @returns Its JSON, or its string when it has none.
 * @example
 * ```ts
 * shown([[0, 1]]); // "[[0,1]]"
 * ```
 */
function shown(value: unknown): string {
  return JSON.stringify(value) ?? String(value);
}

/**
 * Refuses a gradient no label can be painted with.
 *
 * @param name - The style name, for the error.
 * @param gradient - What the game wrote, when it wrote one.
 * @throws {Error} When it is not two or three stops in ascending order.
 */
function checkGradient(name: string, gradient: unknown): void {
  if (gradient === undefined || isGradient(gradient)) return;

  throw new Error(
    `[game] Text style "${name}" has gradient ${shown(gradient)}.\n  ${GRADIENT_FIX}`
  );
}

/** What to write instead of a bad blur. */
const BLUR_FIX = "Use reference px of 0 or more, such as 2.";

/**
 * Tells whether a value is a blur a shadow can carry: left out, or a finite number of 0 or more. A
 * style read back from a feature may carry anything, so the type is checked as well.
 *
 * @param blur - The blur of a shadow, as it was stored.
 * @returns False for a number below 0 or not finite, and for anything else.
 * @example
 * ```ts
 * isBlur(2); // true
 * isBlur("2px"); // false
 * ```
 */
function isBlur(blur: unknown): blur is number | undefined {
  return blur === undefined || (isFiniteNumber(blur) && blur >= 0);
}

/**
 * Refuses a blur no shadow can be drawn with.
 *
 * @param name - The style name, for the error.
 * @param blur - What the game wrote, when it wrote one.
 * @throws {Error} When it is not a finite number of 0 or more.
 */
function checkBlur(name: string, blur: unknown): void {
  if (isBlur(blur)) return;

  throw new Error(`[game] Text style "${name}" has shadow.blur ${String(blur)}.\n  ${BLUR_FIX}`);
}

/**
 * Builds the error of one bad `boldStyle` field.
 *
 * @param name - The style name.
 * @param field - The field and its value, as the message shows them.
 * @param fix - What to write instead.
 * @returns The error to throw.
 */
function boldStyleError(name: string, field: string, fix: string): Error {
  return new Error(`[game] Text style "${name}" has boldStyle${field}.\n  ${fix}`);
}

/**
 * Refuses a field of `boldStyle` that is not one of the eight, and a value a run cannot be drawn
 * with: a size that is not a number above 0, a spacing or an outline width that is not finite, a
 * font that is not a key, a colour that is not a number, a gradient that is none, a shadow that is
 * no shadow, a blur that is below 0 or no finite number.
 *
 * @param name - The style name, for the error.
 * @param record - What the game wrote under `boldStyle`.
 * @throws {Error} When a field is unknown or its value is bad.
 */
function checkRunStyle(
  name: string,
  record: Record<string, unknown>
): asserts record is Record<string, unknown> & TextRunStyle {
  // Only the eight glyph fields: `wrap`, `align` and the rest are the paragraph's.
  const unknown = Object.keys(record).find(key => !RUN_STYLE_KEYS.includes(key));

  if (unknown !== undefined) {
    throw boldStyleError(
      name,
      `.${unknown}`,
      "Use only font, size, fill, gradient, letterSpacing, stroke, strokeWidth and shadow."
    );
  }

  const { font, size, fill, gradient, letterSpacing, stroke, strokeWidth, shadow } = record;

  // A size a run can be drawn at.
  if (size !== undefined && !(isFiniteNumber(size) && size > 0)) {
    throw boldStyleError(name, `.size ${String(size)}`, "Use a size above 0.");
  }

  // Spacings, widths and colours that are numbers.
  for (const [key, value] of [
    ["letterSpacing", letterSpacing],
    ["strokeWidth", strokeWidth],
    ["fill", fill],
    ["stroke", stroke]
  ] as const) {
    if (value !== undefined && !isFiniteNumber(value)) {
      throw boldStyleError(name, `.${key} ${String(value)}`, "Use a finite number.");
    }
  }

  if (gradient !== undefined && !isGradient(gradient)) {
    throw boldStyleError(name, `.gradient ${shown(gradient)}`, GRADIENT_FIX);
  }

  // A font key and a shadow the draw can read.
  if (font !== undefined && typeof font !== "string") {
    throw boldStyleError(name, `.font ${String(font)}`, "Use the asset key of a font.");
  }

  if (shadow === undefined) return;

  const read = readShadow(shadow);

  if (read === undefined) {
    throw boldStyleError(name, ".shadow", "Use { color, dx, dy, alpha?, blur? } of numbers.");
  }

  if (!isBlur(read.blur)) {
    throw boldStyleError(name, `.shadow.blur ${String(read.blur)}`, BLUR_FIX);
  }
}

/**
 * Checks the `boldStyle` of a style and stores the fields the game gave, the shadow with its
 * alpha filled. A field left out stays out, so the stored look equals what the game wrote.
 *
 * @param name - The style name, for the error.
 * @param input - What the game wrote under `boldStyle`, when it wrote one.
 * @returns The look to store, or `undefined` for none.
 * @throws {Error} When `boldStyle` is not a plain object, names another field, or has a bad value.
 */
function runStyleOf(name: string, input: unknown): TextRunStyle | undefined {
  if (input === undefined) return undefined;

  if (!isRecord(input)) {
    throw boldStyleError(
      name,
      ` ${shown(input)}`,
      "Use an object of font, size, fill, gradient, letterSpacing, stroke, strokeWidth and shadow."
    );
  }

  checkRunStyle(name, input);

  const look: TextRunStyle = input;
  const stored: TextRunStyle = {};

  if (look.font !== undefined) stored.font = look.font;
  if (look.size !== undefined) stored.size = look.size;
  if (look.fill !== undefined) stored.fill = look.fill;
  if (look.gradient !== undefined) stored.gradient = gradientOf(look.gradient);
  if (look.letterSpacing !== undefined) stored.letterSpacing = look.letterSpacing;
  if (look.stroke !== undefined) stored.stroke = look.stroke;
  if (look.strokeWidth !== undefined) stored.strokeWidth = look.strokeWidth;

  const shadow = shadowOf(look.shadow);

  if (shadow !== undefined) stored.shadow = shadow;

  return stored;
}

/**
 * Refuses a first-line indent that is below 0 or not finite.
 *
 * @param name - The style name, for the error.
 * @param textIndent - What the game wrote, when it wrote one.
 * @throws {Error} When the indent is not a finite number of 0 or more.
 */
function checkIndent(name: string, textIndent: unknown): void {
  if (textIndent === undefined || (isFiniteNumber(textIndent) && textIndent >= 0)) return;

  throw new Error(
    `[game] Text style "${name}" has textIndent ${String(textIndent)}.\n` +
      "  Use reference px of 0 or more, such as 20."
  );
}

/**
 * Fills the defaults of one style and refuses a wrap that is not a width, `"box"` or `"none"`,
 * a line height that is not a number above zero, a balance that is not true or false, a bad
 * `gradient`, a bad `shadow.blur`, a bad `boldStyle` and a bad `textIndent`. The stored style carries
 * `balance` only when it balances, `gradient` and `boldStyle` only when the game gave one and
 * `textIndent` and `shadow.blur` only above 0.
 *
 * @param name - The style name, for the error.
 * @param input - What the game wrote.
 * @returns The style with every field filled.
 * @throws {Error} When `wrap` is a number that is not greater than zero, or another word.
 * @throws {Error} When `lineHeight` is not a finite number greater than zero.
 * @throws {Error} When `balance` is neither left out nor a boolean.
 * @throws {Error} When `gradient`, `shadow.blur`, `boldStyle` or `textIndent` is bad: see `checkGradient`,
 *   `checkBlur`, `runStyleOf` and `checkIndent`.
 */
function normalizeStyle(name: string, input: TextStyleInput): TextStyle {
  // What no label can be laid out with is refused, in the order the fields are documented.
  const wrap = input.wrap ?? "none";

  if (!isWrap(wrap)) {
    throw new Error(
      `[game] Text style "${name}" has wrap ${wrap}.\n  Use a width in reference px, "box" or "none".`
    );
  }

  if (!isLineHeight(input.lineHeight)) {
    throw new Error(
      `[game] Text style "${name}" has lineHeight ${input.lineHeight}.\n` +
        "  Use a multiple of size above 0, such as 1.2."
    );
  }

  // A style read back from a feature may carry anything; a game's own literal is checked by tsc.
  if (input.balance !== undefined && typeof input.balance !== "boolean") {
    throw new Error(
      `[game] Text style "${name}" has balance ${String(input.balance)}.\n  Use true or false.`
    );
  }

  checkIndent(name, input.textIndent);
  checkGradient(name, input.gradient);
  checkBlur(name, input.shadow?.blur);

  const boldStyle = runStyleOf(name, input.boldStyle);

  // Every field filled with its default.
  const style: TextStyle = {
    font: input.font,
    bold: input.bold,
    italic: input.italic,
    size: input.size,
    fill: input.fill,
    stroke: input.stroke ?? 0x00_00_00,
    strokeWidth: input.strokeWidth ?? 0,
    letterSpacing: input.letterSpacing ?? 0,
    align: input.align ?? "left",
    wrap,
    digits: input.digits ?? false,
    shadow: shadowOf(input.shadow),
    lineHeight: input.lineHeight
  };

  // Present only on a style that names them, so every style that does not equals its old literal.
  if (input.gradient !== undefined) style.gradient = gradientOf(input.gradient);
  if (input.balance === true) style.balance = true;
  if (boldStyle !== undefined) style.boldStyle = boldStyle;
  if (input.textIndent !== undefined && input.textIndent > 0) style.textIndent = input.textIndent;

  return style;
}

/**
 * The look of the `<b>` runs of a style: the style with the glyph fields of its `boldStyle` laid
 * over it. The bold font is `boldStyle.font`, else the style's own `bold`; the font, the italic,
 * the line and the paragraph fields stay the style's. A `fill` of `boldStyle` without a `gradient`
 * is a flat look: the gradient of the style does not paint over it. Built once per style, at start
 * and on every hot swap, so a layout and a draw read it and build nothing.
 *
 * @param style - A stored style.
 * @param bold - Its `boldStyle`.
 * @returns The look a `<b>` run of the style measures and draws with.
 * @example
 * ```ts
 * const row = builtInStyles({ body: "ui.fonts.text-medium", digits: "ui.font-digits" }).body;
 *
 * boldLookOf(row, { font: "ui.fonts.alt-bold", size: 16 }).bold; // "ui.fonts.alt-bold"
 * boldLookOf(row, { font: "ui.fonts.alt-bold", size: 16 }).font; // "ui.fonts.text-medium"
 * ```
 */
export function boldLookOf(style: TextStyle, bold: TextRunStyle): TextStyle {
  const gradient = bold.gradient ?? (bold.fill === undefined ? style.gradient : undefined);
  const look: TextStyle = {
    font: style.font,
    bold: bold.font ?? style.bold,
    italic: style.italic,
    size: bold.size ?? style.size,
    fill: bold.fill ?? style.fill,
    stroke: bold.stroke ?? style.stroke,
    strokeWidth: bold.strokeWidth ?? style.strokeWidth,
    letterSpacing: bold.letterSpacing ?? style.letterSpacing,
    align: style.align,
    wrap: style.wrap,
    digits: style.digits,
    shadow: shadowOf(bold.shadow) ?? style.shadow,
    lineHeight: style.lineHeight
  };

  // Present only on a look that has one, so every other look equals its old literal.
  if (gradient !== undefined) look.gradient = gradient;

  return look;
}

/**
 * Declares the text styles of a feature. The result goes under the `textStyles` key of the
 * feature description, and `text` reads it in `onStart`.
 *
 * @param map - Style name to what that style looks like.
 * @returns The registration a feature carries.
 * @throws {Error} When a style names a wrap that is not a width, `"box"` or `"none"`.
 * @throws {Error} When a style names a lineHeight that is not a number above 0.
 * @throws {Error} When a style names a balance that is not true or false.
 * @throws {Error} When a style names a `gradient` that is not two or three ascending stops.
 * @throws {Error} When a style names a `shadow.blur` that is not a finite number of 0 or more.
 * @throws {Error} When a style names a bad `boldStyle` or a `textIndent` below 0.
 * @example
 * ```ts
 * defineTextStyles({ "hud.digits": { font: "ui.font-digits", size: 40, fill: 0xffe082 } });
 * // { kind: "textStyles", map: { "hud.digits": { font: "ui.font-digits", bold: undefined,
 * //   italic: undefined, size: 40, fill: 0xffe082, stroke: 0x000000, strokeWidth: 0,
 * //   letterSpacing: 0, align: "left", wrap: "none", digits: false, shadow: undefined,
 * //   lineHeight: undefined } } }
 * ```
 */
export function defineTextStyles(map: Record<string, TextStyleInput>): TextStyles {
  const styles: Record<string, TextStyle> = {};

  for (const [name, input] of Object.entries(map)) styles[name] = normalizeStyle(name, input);

  return { kind: "textStyles", map: styles };
}

/**
 * Declares the number formats of a feature. The result goes under the `textFormats` key of the
 * feature description, and `text` reads it in `onStart`; a label names a format in its `bind`. A
 * format takes the whole value and answers what the label shows and its style.
 *
 * @param map - Format name to its function. The four built-in names are refused at start.
 * @returns The registration a feature carries.
 * @example
 * ```ts
 * const formats = defineTextFormats({
 *   "pill.number": value => ({ content: String(value), style: "digits.17" })
 * });
 *
 * formats.kind; // "textFormats"
 * formats.map["pill.number"]?.(950); // { content: "950", style: "digits.17" }
 * ```
 */
export function defineTextFormats(map: Readonly<Record<string, TextFormatFunction>>): TextFormats {
  return { kind: "textFormats", map };
}

/**
 * Tells whether a value is a plain record, so its fields can be read one by one.
 *
 * @param value - What a feature put in its description.
 * @returns True for a plain object.
 * @example
 * ```ts
 * isRecord({ font: "ui.font-body" }); // true
 * ```
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Reads one entry of a registered style map back into a full style. A feature carries the map as
 * plain objects, so this is where it becomes a style again.
 *
 * @param name - The style name, for the error message.
 * @param value - One entry of a feature's `textStyles` map.
 * @returns The style, or `undefined` when the entry is not one.
 * @example
 * ```ts
 * readStyle("hud.body", { font: "ui.font-body", size: 32, fill: 0 })?.align; // "left"
 * ```
 */
export function readStyle(name: string, value: object): TextStyle | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value.font !== "string" || typeof value.size !== "number") return undefined;
  if (typeof value.fill !== "number") return undefined;

  const input: TextStyleInput = { font: value.font, size: value.size, fill: value.fill };
  const optional: Record<string, unknown> = {
    bold: value.bold,
    italic: value.italic,
    stroke: value.stroke,
    strokeWidth: value.strokeWidth,
    letterSpacing: value.letterSpacing,
    align: value.align,
    wrap: value.wrap,
    digits: value.digits,
    shadow: readShadow(value.shadow),
    lineHeight: value.lineHeight,
    gradient: value.gradient,
    balance: value.balance,
    boldStyle: readRunStyle(value.boldStyle),
    textIndent: value.textIndent
  };

  return normalizeStyle(name, { ...input, ...pruned(optional) });
}

/** A shadow as it was stored, its blur not checked yet. */
type ReadShadow = { color: number; dx: number; dy: number; alpha?: number; blur?: unknown };

/**
 * Reads the shadow of a registered style back. One that lacks a numeric colour or offset is not
 * a shadow and is left out, so the style still draws. Its blur is handed on as it is, so a bad one
 * is refused where the style is checked.
 *
 * @param value - The `shadow` field of a stored style.
 * @returns The shadow as a game writes it, or `undefined`.
 * @example
 * ```ts
 * readShadow({ color: 0, dx: 0, dy: 4, alpha: 1 }); // { color: 0, dx: 0, dy: 4, alpha: 1 }
 * ```
 */
function readShadow(value: unknown): ReadShadow | undefined {
  if (!isRecord(value)) return undefined;

  const { color, dx, dy, alpha, blur } = value;

  if (typeof color !== "number" || typeof dx !== "number" || typeof dy !== "number") {
    return undefined;
  }

  const shadow: ReadShadow = { color, dx, dy };

  if (typeof alpha === "number") shadow.alpha = alpha;
  if (blur !== undefined) shadow.blur = blur;

  return shadow;
}

/**
 * Reads the `boldStyle` of a registered style back: the eight fields of a plain record, the shadow
 * through `readShadow`. Anything else is handed on as it is, so `normalizeStyle` refuses it.
 *
 * @param value - The `boldStyle` field of a stored style.
 * @returns The look as a game writes it, or the value to refuse.
 * @example
 * ```ts
 * readRunStyle({ font: "ui.fonts.alt-bold", size: 16 }); // { font: "ui.fonts.alt-bold", size: 16 }
 * ```
 */
function readRunStyle(value: unknown): unknown {
  if (!isRecord(value)) return value;

  return pruned({
    font: value.font,
    size: value.size,
    fill: value.fill,
    gradient: value.gradient,
    letterSpacing: value.letterSpacing,
    stroke: value.stroke,
    strokeWidth: value.strokeWidth,
    shadow: readShadow(value.shadow)
  });
}

/**
 * Drops the fields a style did not name, so the defaults win over an explicit `undefined`.
 *
 * @param fields - The optional fields of a style, as they were stored.
 * @returns The fields that carry a value.
 * @example
 * ```ts
 * pruned({ bold: undefined, wrap: 480 }); // { wrap: 480 }
 * ```
 */
function pruned(fields: Record<string, unknown>): Record<string, unknown> {
  const kept: Record<string, unknown> = {};

  for (const [name, value] of Object.entries(fields)) if (value !== undefined) kept[name] = value;

  return kept;
}

/**
 * The two styles every game has, built from the fonts of the plugin config. A feature may
 * override either by name.
 *
 * @param fonts - The body and digits font keys of the config.
 * @param fonts.body - Font key of the built-in `body` style.
 * @param fonts.digits - Font key of the built-in `digits` style.
 * @returns The built-in styles, `body` first.
 * @example
 * ```ts
 * builtInStyles({ body: "ui.font-body", digits: "ui.font-digits" }).digits.digits; // true
 * ```
 */
export function builtInStyles(fonts: { body: string; digits: string }): {
  body: TextStyle;
  digits: TextStyle;
} {
  return {
    body: normalizeStyle("body", { font: fonts.body, size: 32, fill: 0xff_ff_ff }),
    digits: normalizeStyle("digits", {
      font: fonts.digits,
      size: 32,
      fill: 0xff_ff_ff,
      digits: true
    })
  };
}

/**
 * The text helpers bound to one game's style names, font keys and format names: a label only takes
 * a style the game registered, a style (and its `boldStyle`) only takes a font the asset scanner
 * generated, a format
 * only answers a style of the game, and a bind only takes a format the game named.
 *
 * @example
 * ```ts
 * const kit: TextKit<"body", "ui.font-body"> = textFor<"body", "ui.font-body">();
 * kit.label({ text: "+5", style: "body", at: { x: 0, y: 0 } })[0].value.style; // "body"
 * ```
 */
export type TextKit<
  StyleKey extends string,
  Font extends string,
  FormatKey extends string = never
> = {
  label: (options: Omit<LabelOptions, "style"> & { style: StyleKey }) => ReturnType<typeof label>;
  bind: <Value extends object>(
    component: ComponentHandle<Value>,
    field: BindField<Value>,
    options?: BindOptions<FormatKey>
  ) => TextBind;
  defineTextFormats: (map: Readonly<Record<string, TextFormatFunction<StyleKey>>>) => TextFormats;
  defineTextStyles: (
    map: Record<
      string,
      Omit<TextStyleInput, "font" | "bold" | "italic" | "boldStyle"> & { font: Font } & {
        bold?: Font;
        italic?: Font;
        boldStyle?: Omit<TextRunStyle, "font"> & { font?: Font };
      }
    >
  ) => TextStyles;
};

/**
 * Binds `label`, `bind`, `defineTextStyles` and `defineTextFormats` to one game's style names, font
 * keys and format names. Type-only: the same four functions.
 *
 * @returns The four helpers, with the style, font and format arguments narrowed.
 * @example
 * ```ts
 * const { label } = textFor<"body", "ui.font-body">();
 * label({ text: "+5", style: "body", at: { x: 90, y: 180 } })[1].value.x; // 90
 * ```
 */
export function textFor<
  StyleKey extends string,
  Font extends string,
  FormatKey extends string = never
>(): TextKit<StyleKey, Font, FormatKey> {
  // The same function: the type of the kit only lets it take the names of this game too.
  return {
    label,
    bind: bind as TextKit<StyleKey, Font, FormatKey>["bind"],
    defineTextStyles,
    defineTextFormats
  };
}
