/**
 * @file text plugin — shared types: the component a game writes, the style table a feature
 * brings, the runs and lines a tagged string becomes, the advance table a `.fnt` is read into,
 * the plugin state, the API `ui.layout` stands on, and the bound numbers and countdowns a label
 * shows.
 */
import type { Log } from "@moku-labs/common/browser";
import type { PluginCtx } from "@moku-labs/core";
import type { Require } from "../../config";
import type { Api as AssetsApi, Events as AssetsEvents } from "../assets/types";
import type { Api as ClockApi } from "../clock/types";
import type { Api as FlowApi } from "../flow/types";
import type { I18nApi, Events as I18nEvents, Message } from "../i18n/types";
import type { SdfPaint } from "../renderer/host/sdf-batcher";
import type { PixiContainer, PixiModule, PixiTexture, Api as RendererApi } from "../renderer/types";
import type { Api as TimeApi } from "../time/types";
import type { AnyComponent, Entity } from "../world/ecs/types";
import type { NumericFields, Api as WorldApi } from "../world/types";

/**
 * A point in reference units: where a label sits, and which point of the block sits there.
 *
 * @example
 * ```ts
 * const anchor: Point = { x: 0.5, y: 0.5 };
 * ```
 */
export type Point = { x: number; y: number };

/**
 * The size of a measured block, in reference pixels.
 *
 * @example
 * ```ts
 * const size: Size = { width: 57.6, height: 38.4 };
 * ```
 */
export type Size = { width: number; height: number };

/**
 * How a bound number is shown. `"int"` rounds it; the three time formats take milliseconds and
 * show whole seconds, rounded up, so a timer never reads zero while time is left.
 *
 * @example
 * ```ts
 * const format: TextFormat = "mm:ss"; // 95_000 ms shows "01:35"
 * ```
 */
export type TextFormat = "int" | "mm:ss" | "h:mm:ss" | "duration";

/** The brand only `bind()` puts on a `TextBind`. Type-only: nothing is emitted for it. */
declare const textBind: unique symbol;

/**
 * Which numeric component field a label shows, and how. Plain data in the component, so a
 * snapshot lists it; nominal, so only `bind()` makes one and a hand-written literal does not
 * compile. `format` is one of the four of `TextFormat`, or a name a feature registered under its
 * `textFormats` key: the function itself never sits here, so a bind stays data.
 *
 * @example
 * ```ts
 * const Counter = component("Counter", { value: 0 });
 * const coins: TextBind = bind(Counter, "value");
 * // { component: "Counter", field: "value", format: "int" }
 * ```
 */
export type TextBind = {
  readonly component: string;
  readonly field: string;
  readonly format: string;
} & { readonly [textBind]: true };

/**
 * The numeric fields of a component value, by name: what `bind()` takes as its field.
 *
 * @example
 * ```ts
 * type Fields = BindField<{ value: number; name: string }>; // "value"
 * ```
 */
export type BindField<Value extends object> = keyof NumericFields<Value> & string;

/**
 * What `bind()` takes after the field. The format is `"int"` when left out. `FormatKey` is the
 * format names of a game: the root `bind` has none and takes the four of `TextFormat`, the `bind`
 * of `defineGame` takes the names the game passed as `textFormats` too.
 *
 * @example
 * ```ts
 * const timer: BindOptions = { format: "mm:ss" };
 * const pill: BindOptions<"pill.number"> = { format: "pill.number" };
 * ```
 */
export type BindOptions<FormatKey extends string = never> = { format?: TextFormat | FormatKey };

/**
 * What a named format answers for a whole number: what the label shows and the text style it is
 * drawn in. `style` is required: a format owns the style of its label.
 *
 * @example
 * ```ts
 * const small: TextFormatAnswer = { content: "950", style: "digits.17" };
 * // A sentence of the string table works too: it is formatted in the current locale.
 * const big: TextFormatAnswer = { content: tr("ui.number.thousand", { n: "1.5" }), style: "digits.14.5" };
 * ```
 */
export type TextFormatAnswer<StyleKey extends string = string> = {
  content: string | Message;
  style: StyleKey;
};

/**
 * A number format of a game: takes the whole value of a bound field, rounded as `"int"` rounds it,
 * and answers the content and the style. It must be pure over the value and the language: it is
 * asked when the whole value or the locale moves, never on a frame where they stand, and `ui` may
 * ask it again for the first solve of a label. A label bound to `Countdown.left` takes
 * milliseconds, so its format is called every frame the countdown runs: keep such a format cheap.
 *
 * @example
 * ```ts
 * // Pure over the value and the language. On a `Countdown` it is called every frame.
 * const pill: TextFormatFunction = value =>
 *   value < 1000
 *     ? { content: String(value), style: "digits.17" }
 *     : { content: `${value / 1000}K`, style: "digits.14.5" };
 *
 * pill(950); // { content: "950", style: "digits.17" }
 * pill(1500); // { content: "1.5K", style: "digits.14.5" }
 * ```
 */
export type TextFormatFunction<StyleKey extends string = string> = (
  value: number
) => TextFormatAnswer<StyleKey>;

/**
 * What `defineTextFormats` returns and a feature registers under its `textFormats` key.
 *
 * @example
 * ```ts
 * const formats: TextFormats = defineTextFormats({
 *   "pill.number": value => ({ content: String(value), style: "digits.17" })
 * });
 *
 * formats.kind; // "textFormats"
 * defineFeature("shared", { textStyles, textFormats: formats });
 * ```
 */
export type TextFormats = {
  readonly kind: "textFormats";
  readonly map: Readonly<Record<string, TextFormatFunction>>;
};

/**
 * What `app.text.formatted` answers: the finished string, tags and all, and the style a named
 * format picked for the number.
 *
 * @example
 * ```ts
 * // "pill.number" shows a thousand and more as "1.5K" in a smaller style.
 * const answer: FormattedNumber | undefined = app.text.formatted("pill.number", 1500);
 *
 * answer; // { text: "1.5K", style: "digits.14.5" }
 * ```
 */
export type FormattedNumber = { text: string; style: string };

/**
 * A moment to count down to, and how much is left. A game writes `until`, a moment of `clock` in
 * epoch milliseconds; `left` is engine-owned and follows what the label shows.
 *
 * @example
 * ```ts
 * // clock.now() is 1_790_000_000_000: the chest opens in 95 s.
 * const chest: CountdownValue = { until: 1_790_000_095_000, left: 95_000 };
 * ```
 */
export type CountdownValue = { until: number; left: number };

/**
 * What the `Text` component holds. `resolved` is engine-owned: a game writes `content`, `style`,
 * `bind`, `anchor` and `alpha`, and reads `resolved`. `alpha` fades every run, shadow and icon of
 * the block together, 1 by default; a change is written in place and a tween can drive it. `box`
 * is the width a style with `wrap: "box"` wraps at: `ui` writes the laid-out width of the text
 * element there, only on a text that wrapped at it, so a saved or described value has none; with no
 * box or 0 it is one line. A style that wraps otherwise ignores it.
 *
 * @example
 * ```ts
 * const value: TextValue = {
 *   content: "+5", style: "body", bind: undefined, anchor: { x: 0.5, y: 0.5 }, alpha: 1,
 *   resolved: "+5"
 * };
 * // The hint of an empty name field, at half alpha.
 * const hint: TextValue = { ...value, content: "Your name", alpha: 0.5, resolved: "Your name" };
 * // A player name in a "card.name" style with wrap "box", laid out 200 wide by ui: two lines.
 * const name: TextValue = {
 *   ...value, content: "Aleksandra Kucherenko", style: "card.name", box: 200,
 *   resolved: "Aleksandra Kucherenko"
 * };
 * ```
 */
export type TextValue = {
  content: string | Message;
  style: string;
  bind: TextBind | undefined;
  anchor: Point;
  alpha: number;
  box?: number;
  resolved: string;
};

/**
 * Where the lines of a block sit inside the widest of them.
 *
 * @example
 * ```ts
 * const align: TextAlign = "center";
 * ```
 */
export type TextAlign = "left" | "center" | "right";

/**
 * The wrap width of a style in reference pixels; `"box"` for the width the `ui` layout gave the
 * text element, one line outside a layout; or `"none"` for one line per `\n` segment.
 *
 * @example
 * ```ts
 * const wrap: TextWrap = 480;
 * // A name that wraps at the room its row leaves it: the boxes on the way need `shrink: 1`.
 * const name: TextWrap = "box";
 * ```
 */
export type TextWrap = number | "box" | "none";

/**
 * One stop of a gradient: where it sits down the em box of a run, 0 the top and 1 the bottom, and its colour.
 *
 * @example
 * ```ts
 * const middle: TextGradientStop = [0.6, 0xf7c64a]; // 60 % down the run's em box
 * ```
 */
export type TextGradientStop = readonly [at: number, color: number];

/**
 * A gradient of a text style: two or three stops from top to bottom, every place above the one before it. The colour
 * runs linearly from stop to stop; above the first and below the last it stands. It runs down the em box of each run of
 * glyphs: its look's `size` high, in the middle of its font's line, whatever `lineHeight` the style names. So every line
 * of a block shows the whole gradient, and the letters of one look in a line show the same colours; a `<b>` run whose
 * `boldStyle` names another `size` or `font`, or a `<span>` of another look, has a box of its own and shows the colours
 * at its own height.
 *
 * @example
 * ```ts
 * // CSS linear-gradient(180deg, #fff3b8, #f7c64a 60%, #e79a2c).
 * const gold: TextGradient = [[0, 0xfff3b8], [0.6, 0xf7c64a], [1, 0xe79a2c]];
 * ```
 */
export type TextGradient =
  | readonly [TextGradientStop, TextGradientStop]
  | readonly [TextGradientStop, TextGradientStop, TextGradientStop];

/**
 * The drop shadow of a style as the plugin stores it: a copy of every glyph run in `color`, at
 * `alpha`, moved by `dx` and `dy` reference pixels. `blur` is there only above 0.
 *
 * @example
 * ```ts
 * const shadow: TextShadow = { color: 0x5b3a1e, dx: 0, dy: 4, alpha: 1 };
 * ```
 */
export type TextShadow = { color: number; dx: number; dy: number; alpha: number; blur?: number };

/**
 * The glyph look of a piece of a line: what `boldStyle` lays over a style for its `<b>` runs.
 * Every field is optional; one left out comes from the style. `font` is the font the run draws
 * with, so it wins over `bold`. `shadow` is a drop shadow as on a style, `alpha` 1 and `blur` 0 when
 * left out.
 * `gradient` replaces the style's; a `fill` without a `gradient` draws the run flat in that fill.
 *
 * @example
 * ```ts
 * // The count of «<b>140★</b> можно потратить в магазине звёзд»: 16 px bold in a 13 px line.
 * const count: TextRunStyle = { font: "ui.fonts.alt-bold", size: 16 };
 *
 * defineTextStyles({
 *   "album.row.13": { font: "ui.fonts.text-medium", size: 13, fill: 0x3b2a1a, boldStyle: count }
 * }).map["album.row.13"]?.boldStyle; // { font: "ui.fonts.alt-bold", size: 16 }
 * ```
 */
export type TextRunStyle = {
  font?: string;
  size?: number;
  fill?: number;
  gradient?: TextGradient;
  letterSpacing?: number;
  stroke?: number;
  strokeWidth?: number;
  shadow?: { color: number; dx: number; dy: number; alpha?: number; blur?: number };
};

/**
 * One style as a game writes it: the font and the size are required, the rest has defaults.
 *
 * @example
 * ```ts
 * // A popup title: cream display glyphs over a brown shadow 4 px down.
 * const title: TextStyleInput = {
 *   font: "ui.font-display", size: 56, fill: 0xfff3d6, shadow: { color: 0x5b3a1e, dx: 0, dy: 4 }
 * };
 *
 * defineTextStyles({ "popup.title": title }).map["popup.title"]?.shadow;
 * // { color: 0x5b3a1e, dx: 0, dy: 4, alpha: 1 }
 * ```
 */
export type TextStyleInput = {
  font: string;
  bold?: string;
  italic?: string;
  size: number;
  fill: number;
  /**
   * Paints the glyphs in two or three colours from top to bottom instead of the flat `fill`: a list of
   * `[at, color]`, `at` from 0 (the top of the run's em box) to 1 (its bottom), ascending. Every line of
   * the block shows the whole gradient, also after a wrap; a run of another size or font has a box of
   * its own. Only the fill takes it: outline, shadow and icons keep their colours, a `<color>` run draws
   * flat. `fill` stays required: it is what a font that is not loaded, or has no distance field, draws
   * in. It never changes what `measure` answers. Anything else is refused.
   *
   * @example
   * ```ts
   * // The gift title: CSS linear-gradient(180deg, #fff3b8, #f7c64a 60%, #e79a2c).
   * defineTextStyles({
   *   "gift.title": {
   *     font: "ui.fonts.title", size: 48, fill: 0xf7c64a,
   *     gradient: [[0, 0xfff3b8], [0.6, 0xf7c64a], [1, 0xe79a2c]],
   *     shadow: { color: 0x7a3d0a, dx: 0, dy: 3 }
   *   }
   * }).map["gift.title"]?.gradient; // [[0, 0xfff3b8], [0.6, 0xf7c64a], [1, 0xe79a2c]]
   * ```
   */
  gradient?: TextGradient;
  /** The outline colour. Drawn only when `strokeWidth` is above 0. */
  stroke?: number;
  /**
   * The outline width in reference px, tinted `stroke`. 0 draws none. Within
   * `0.4 × distanceRange × size / (size of the .fnt)` the outline is one layer drawn from the font's
   * distance field, its edge pushed out by `strokeWidth`. Beyond that, or for a font without a field or
   * not loaded yet, it is 8 copies of each glyph run on a circle this wide (12 from 6 on), and
   * `text: outline beyond the font` is logged once per font with the range it needs. It never
   * changes what `measure` answers.
   */
  strokeWidth?: number;
  letterSpacing?: number;
  align?: TextAlign;
  wrap?: TextWrap;
  digits?: boolean;
  /**
   * A drop shadow under every glyph run, in reference px at the style size. `alpha` is 1 when
   * left out. `blur` softens its edge, the number of a CSS `text-shadow`; left out or 0 is a hard
   * edge. A font holds a blur up to `range × size / (1.25 × its .fnt size)`, the range its
   * `distanceRange`; above it the limit is drawn and `text: shadow blur beyond the font` is logged
   * once per style. A font that is not loaded, or has no distance field, draws a hard shadow. A
   * blur that is no number, below 0 or not finite is refused. A shadow never changes what `measure`
   * answers.
   *
   * @example
   * ```ts
   * // CSS text-shadow: 0 1px 2px rgba(10, 4, 40, 0.6).
   * defineTextStyles({
   *   "reward.count": {
   *     font: "ui.fonts.text", size: 22, fill: 0xffffff,
   *     shadow: { color: 0x0a0428, dx: 0, dy: 1, alpha: 0.6, blur: 2 }
   *   }
   * }).map["reward.count"]?.shadow; // { color: 0x0a0428, dx: 0, dy: 1, alpha: 0.6, blur: 2 }
   * ```
   */
  shadow?: { color: number; dx: number; dy: number; alpha?: number; blur?: number };
  /**
   * The line as a multiple of `size`, like a unitless CSS `line-height`: every line of a label is
   * `lineHeight × size` reference px high, and its glyphs sit in the middle of it. An inline icon
   * fills the line. Left out, the line is the font's own. Not a number above 0 is refused.
   *
   * @example
   * ```ts
   * // A plate caption: 14 px glyphs on 17.92 px lines.
   * defineTextStyles({ plate: { font: "text-medium", size: 14, fill: 0x3b2a1a, lineHeight: 1.28 } });
   *
   * app.text.measure("Old\nmill\nroad", "plate").height; // 53.76: three lines of 1.28 × 14
   * ```
   */
  lineHeight?: number;
  /**
   * Evens the lines of a wrapped block, like CSS `text-wrap: balance`: a block that wraps to 2 to 6
   * lines is laid out at the narrowest width that keeps its number of lines, so its last line is
   * no lone word. `wrap` keeps the width, `balance` says how it is used; no line is wider than the
   * wrap. One line, no wrap, more than 6 lines or a word wider than the wrap: the greedy lines.
   * `measure`, the `ui` layout and the drawn label share the answer. False when left out.
   *
   * @example
   * ```ts
   * // The hint under the order board: greedy, its second line was «один.» alone.
   * defineTextStyles({
   *   "shop.hint": { font: "ui.font-body", size: 32, fill: 0x3b2a1a, wrap: 800, balance: true }
   * });
   *
   * app.text.measure("Здесь то, что ждут ваши заказы. Возьмите один.", "shop.hint");
   * // { width: 441.6, height: 76.8 } on the 0.6 em fallback: «Здесь то, что ждут ваши» /
   * // «заказы. Возьмите один.». Without balance the width is its first line, 40 glyphs × 19.2.
   * ```
   */
  balance?: boolean;
  /**
   * The look of the `<b>` runs of this style: the style with these fields laid over it. Without
   * it a `<b>` run draws in the `bold` font, or as a synthetic bold when the style names none.
   * A key outside the eight of `TextRunStyle`, a `size` that is not a number above 0, a
   * `letterSpacing` or `strokeWidth` that is not finite, or a `gradient` that is none is refused when
   * the style is defined.
   *
   * @example
   * ```ts
   * // The game line: the count is 16 px alt-bold, the words 13 px text-medium.
   * defineTextStyles({
   *   "album.row.13": {
   *     font: "ui.fonts.text-medium", size: 13, fill: 0x3b2a1a, wrap: "box",
   *     boldStyle: { font: "ui.fonts.alt-bold", size: 16 }
   *   }
   * });
   *
   * // Every glyph 0.6 em while no font is loaded: "140" is 3 × 9.6, " можно" 6 × 7.8.
   * app.text.measure("<b>140</b> можно", "album.row.13"); // { width: 75.6, height: 19.2 }
   * ```
   */
  boldStyle?: TextRunStyle;
  /**
   * The indent of the first line of the block, in reference px, like CSS `text-indent`. The first
   * line wraps at the wrap less the indent, and its width counts it; a line after `\n` starts at
   * the edge. A number below 0 or not finite is refused; 0 is left out.
   *
   * @example
   * ```ts
   * defineTextStyles({
   *   "card.body.14": { font: "ui.font-body", size: 14, fill: 0x3b2a1a, wrap: 200, textIndent: 20 }
   * });
   *
   * // 0.6 em while no font is loaded: the indent and 12 glyphs of 8.4.
   * app.text.measure("Once upon a.", "card.body.14"); // { width: 120.8, height: 16.8 }
   * ```
   */
  textIndent?: number;
};

/**
 * One style as the plugin stores it: every field filled, `bold` and `italic` only when the game
 * shipped those MSDF fonts, `shadow` only when the style has one, `lineHeight` only when the style
 * names its line (`undefined` is the font's line), `gradient` only when the game gave one, and
 * `balance` only on a style that balances.
 * `boldStyle` holds the fields the game gave, its shadow with the alpha filled, and `textIndent`
 * is there only above 0: a style that names neither equals the literal below.
 *
 * @example
 * ```ts
 * const style: TextStyle = {
 *   font: "ui.font-body", bold: undefined, italic: undefined, size: 32, fill: 0xffffff,
 *   stroke: 0x000000, strokeWidth: 0, letterSpacing: 0, align: "left", wrap: "none",
 *   digits: false, shadow: undefined, lineHeight: undefined
 * };
 * ```
 */
export type TextStyle = {
  font: string;
  bold: string | undefined;
  italic: string | undefined;
  size: number;
  fill: number;
  stroke: number;
  strokeWidth: number;
  letterSpacing: number;
  align: TextAlign;
  wrap: TextWrap;
  digits: boolean;
  shadow: TextShadow | undefined;
  lineHeight: number | undefined;
  gradient?: TextGradient;
  balance?: true;
  boldStyle?: TextRunStyle;
  textIndent?: number;
};

/**
 * What `defineTextStyles` returns and a feature registers under its `textStyles` key. Structural
 * on purpose: `flow` carries the map, `text` reads it.
 *
 * @example
 * ```ts
 * const styles: TextStyles = { kind: "textStyles", map: { "hud.title": bodyStyle } };
 * ```
 */
export type TextStyles = { readonly kind: "textStyles"; readonly map: Record<string, TextStyle> };

/**
 * The advances of one font at the size the `.fnt` was exported with. Widths scale by
 * `style.size / size`; kerning pairs are ignored. `base` is how far the baseline sits below the
 * top of a line of the font (`common.base`), 0.8 × `size` when the file names none. `range` is the
 * distance range of a distance-field font, font px; a font without a distance field has none.
 *
 * @example
 * ```ts
 * const table: AdvanceTable = {
 *   size: 32, lineHeight: 40, base: 32, range: 6, advances: new Map([["1", 18]])
 * };
 * ```
 */
export type AdvanceTable = {
  size: number;
  lineHeight: number;
  base: number;
  range?: number;
  advances: Map<string, number>;
};

/**
 * One run of glyphs: the text and the flags every glyph in it shares. `span` is the key of the
 * style a `<span style=KEY>` around it borrows the look of, `undefined` outside a span.
 *
 * @example
 * ```ts
 * const run: TextRun = {
 *   kind: "text", text: "+5", bold: true, italic: false, color: 0xffe082, span: undefined
 * };
 * // "<span style=price.22>1 250</span>" is one run in the look of "price.22".
 * const price: TextRun = { ...run, text: "1 250", bold: false, color: undefined, span: "price.22" };
 * ```
 */
export type TextRun = {
  kind: "text";
  text: string;
  bold: boolean;
  italic: boolean;
  color: number | undefined;
  span: string | undefined;
};

/**
 * One inline icon: an asset key drawn square at the line of its look, the span's when it sits in
 * one.
 *
 * @example
 * ```ts
 * const run: IconRun = { kind: "icon", key: "hud.coin", span: undefined };
 * ```
 */
export type IconRun = { kind: "icon"; key: string; span: string | undefined };

/**
 * A piece of a line: glyphs or one inline icon.
 *
 * @example
 * ```ts
 * const runs: Run[] = [{ kind: "icon", key: "hud.coin", span: undefined }];
 * ```
 */
export type Run = TextRun | IconRun;

/**
 * One laid-out line: its runs, how wide it is, how high its line box is, and where its baseline
 * sits below its top. A line of one look is as high as that look's line; a piece of a taller look
 * makes it taller, and every piece stands on the one baseline.
 *
 * @example
 * ```ts
 * // An icon in `body` while no font is loaded: a line of 1.2 em, the baseline at 0.8 em.
 * const line: Line = {
 *   runs: [{ kind: "icon", key: "hud.coin", span: undefined }], width: 38.4, height: 38.4,
 *   baseline: 25.6
 * };
 * ```
 */
export type Line = { runs: Run[]; width: number; height: number; baseline: number };

/**
 * A laid-out block: its lines and the size `measure` answers with. `height` is the sum of the
 * heights of its lines.
 *
 * @example
 * ```ts
 * const layout: TextLayout = { lines: [], width: 0, height: 0 };
 * ```
 */
export type TextLayout = { lines: Line[]; width: number; height: number };

/**
 * What one label container was last filled from: the style object, the laid-out block and the
 * generation of the state at that moment. An update with the same style object, the same
 * generation, the same anchor and the same lines and runs writes the new text and positions into
 * the objects already there. An older generation means a dev hot swap replaced a font, an icon or
 * the styles since: the objects hold textures that are destroyed, or are in a look that changed,
 * so they are built again. `entity` is the entity the container was built for, so an update reads
 * the layout the text step fetched for it. A retext writes the new layout into this record.
 */
export type DrawnLabel = {
  style: TextStyle;
  layout: TextLayout;
  generation: number;
  entity: Entity | undefined;
};

/**
 * The layout the text step measured a label with last, and what it was laid out from: the
 * resolved string, the style name, the box and the epoch of the layout cache. The draw of the same
 * label takes it when all four still hold, so a changing label builds its cache key once a frame.
 * Made once per label, then written in place.
 */
export type ShownLayout = {
  resolved: string;
  style: string;
  box: number | undefined;
  epoch: number;
  layout: TextLayout;
};

/**
 * The paints of one look, one object each for every copy that is drawn with it: `fill` the gradient of its glyphs,
 * `shadow` the soft edge of its shadow, `outline` the edge of its outline layer pushed out by `strokeWidth`. A paint is
 * there once a run of the look was drawn with it.
 */
export type LookPaints = { fill?: SdfPaint; shadow?: SdfPaint; outline?: SdfPaint };

/**
 * Where a draw is: the container it writes into, the Pixi module, the index of the next child, and
 * where the run at hand starts (`at[0]` across, `at[1]` down, in a typed array so writing a spot
 * boxes no number). One per plugin, written in place by every fill and retext, so neither builds a
 * closure or a point.
 */
export type DrawCursor = {
  container: PixiContainer | undefined;
  pixi: PixiModule | undefined;
  index: number;
  at: Float64Array;
  /** The objects a label was drawn with before the fill at hand, for an icon whose bundle is away. */
  old: readonly PixiContainer[];
};

/**
 * A dev warning that is written once per key. Pure modules take it as an argument, so nothing
 * below the plugin context reaches the log itself.
 */
export type Warn = (key: string, message: string, data?: Record<string, unknown>) => void;

/**
 * What the pure layout needs next to the runs, the style and the tables: where a warning goes,
 * and the style table and the bold looks a run in a span or in `<b>` takes its look from. Left
 * out, every run is in the look of the paragraph.
 *
 * @example
 * ```ts
 * const options: LayoutOptions = { warn: () => undefined };
 * const looked: LayoutOptions = { warn: () => undefined, styles: state.styles, looks: state.looks };
 * ```
 */
export type LayoutOptions = {
  warn: Warn;
  styles?: ReadonlyMap<string, TextStyle>;
  looks?: ReadonlyMap<TextStyle, TextStyle>;
};

/**
 * What was resolved for one entity last, so the frame step knows whether anything moved. `style`
 * is the style the label shows: for a named format the one its answer picked. `unit` is what the
 * shown string of a bound label was built from: the rounded value for `"int"` and for a named
 * format, whole seconds for a time format. `bindRef` is the bind object `bind` was keyed from, so the key is
 * built once per attached bind and a frame compares one reference. `box` is the `Text.box` the
 * label was laid out at: a label of a `"box"` style is laid out again when it moves.
 *
 * @example
 * ```ts
 * const left = bind(Countdown, "left", { format: "mm:ss" });
 * const seen: SeenText = {
 *   content: "", style: "digits", bindRef: left, bind: "Countdown.left:mm:ss", locale: "ru",
 *   unit: 95, box: undefined
 * };
 * ```
 */
export type SeenText = {
  content: unknown;
  style: string;
  bindRef: TextBind | undefined;
  bind: string | undefined;
  locale: string;
  unit: number | undefined;
  box: number | undefined;
};

/**
 * text plugin config.
 *
 * @example
 * ```ts
 * createApp({ pluginConfigs: { text: { fonts: { body: "ui.body", digits: "ui.digits" } } } });
 * ```
 */
export type Config = {
  /** The two fonts every game ships in its boot bundle. They back the built-in styles. */
  fonts: { body: string; digits: string };
};

/**
 * text plugin state.
 */
export type State = {
  /** Built-in styles first, then the styles of every feature in feature order. */
  styles: Map<string, TextStyle>;
  /**
   * A style that has `boldStyle` to the look of its `<b>` runs: the style with `boldStyle` laid
   * over it. Built with the style table and again on every hot swap, so a layout and a draw read
   * a look and build none.
   */
  looks: Map<TextStyle, TextStyle>;
  /**
   * The paints of the looks with a gradient, a soft shadow or a field outline, by look. Built by the first run drawn
   * in a look and shared by every copy after; dropped with the looks on a hot swap, and when a font is installed.
   */
  paints: Map<TextStyle, LookPaints>;
  /** Style name to the feature that brought it, for the duplicate error. */
  styleOwner: Map<string, string>;
  /** The number formats of every feature by name, in feature order. */
  formats: Map<string, TextFormatFunction>;
  /** Format name to the feature that brought it, for the duplicate error. */
  formatOwner: Map<string, string>;
  /** The config fonts plus every `font`, `bold`, `italic` and `boldStyle.font` of every style. */
  fontKeys: Set<string>;
  /** The parsed advance table per font key, filled when `assets` has the font. */
  tables: Map<string, AdvanceTable>;
  /** The font keys handed to `renderer.sync.fonts.install`. */
  installed: Set<string>;
  /** The page texture each installed font draws with. One whose bundle left stays while a label draws in it. */
  pages: Map<string, PixiTexture>;
  /**
   * The keys of each bundle that was unloaded, until it loads again: a label drawn with one of them is built again then
   * from the new textures, its inline icons too (F-UNLOAD-DRAWN).
   */
  unloaded: Map<string, readonly string[]>;
  /** What was resolved for an entity last. */
  seen: Map<Entity, SeenText>;
  /** `bind.component` to its world type; `undefined` after the one warning. */
  bindTypes: Map<string, AnyComponent | undefined>;
  /** The measured size of every live label, for `ui`. */
  measured: Map<Entity, Size>;
  /** Layout per `style + resolved`, and the box width for a `"box"` style; oldest dropped first. */
  cache: Map<string, TextLayout>;
  /** Counts the times the layout cache was dropped, so a kept layout of an older count is stale. */
  epoch: number;
  /** The layout the text step measured each live label with last. */
  shown: Map<Entity, ShownLayout>;
  /** The draw in progress. */
  cursor: DrawCursor;
  /**
   * The width of every run a draw measured, by run: a run belongs to one cached layout, laid out
   * under one set of tables, so its width stands while the run lives. A retext reads it and
   * measures no glyph.
   */
  runWidths: WeakMap<Run, number>;
  /** What every live label container was last filled from, by container; the adapter takes a destroyed one out. */
  drawn: Map<PixiContainer, DrawnLabel>;
  /** Entities to re-resolve in the next layout phase. */
  dirty: Set<Entity>;
  /**
   * The labels whose `Text` came while the world was live since the layout system last ran. The
   * flush of phase `layout` brings the ones `ui` adds in its solve, and they are resolved right
   * after it.
   */
  added: Entity[];
  /**
   * The labels the step after the last layout flush resolved. The next system run writes their
   * `Text` once more, so `ui` measures the string they show.
   */
  rewrite: Entity[];
  /**
   * Counts the dev hot swaps that replaced a font, an inline icon or the styles of a live label. A
   * label container drawn under an older count is built again on its next update.
   */
  generation: number;
  /** Warning keys already written, so a style, a tag, a glyph or a font warns once. */
  warned: Set<string>;
  /** The `"box"` styles a layout measured at a width: a label of one with no box fits its row, it is not outside a layout (F65). */
  laidOut: Set<string>;
  /** The system, the step after the layout flush, the two world hooks and the display adapter. */
  removers: Array<() => void>;
};

/**
 * text plugin API, `app.text`. Four questions: how big a piece of text is, whether a font has a
 * glyph, which styles the game registered, and what a game's number format answers; and one order,
 * the dev hot swap of a styles file. Everything else happens in the frame.
 *
 * @example
 * ```ts
 * app.text.measure("120", "digits"); // { width: 57.6, height: 38.4 }
 * app.text.styles(); // ["body", "digits"]
 * ```
 */
export type TextApi = {
  /**
   * The size of a piece of text in reference pixels, from the advance table of the style's font.
   * A `Message` is formatted in the current locale first. Never touches a canvas, so the answer
   * is the same in a browser and in plain Bun. A block with pieces of other looks (`<span>`,
   * `boldStyle`) is as high as the line boxes of its lines, and the width counts `textIndent`.
   * Cached per style and resolved string, and per width for a `"box"` style. A call with a width is a layout's (`ui.layout` is the caller it is
   * meant for, and `ui.lint` measures at the laid-out width too): it marks the style as laid out, so a label of it with no box (one that fits its
   * row) no longer warns `wrap "box" outside layout` (F65).
   *
   * @param content - A plain string, or what `tr` returned.
   * @param style - A registered style name. An unknown one warns once and measures as `body`.
   * @param width - The width a style with `wrap: "box"` wraps at, in reference pixels. Left out
   *   (or 0) the block is one line. A style that wraps otherwise ignores it.
   * @returns The width and height of the block.
   * @example
   * ```ts
   * // `ui.layout` asks once per invalidation, from the Yoga measure function of a text element.
   * const text = ctx.require(textPlugin);
   *
   * text.measure("120", "digits"); // { width: 57.6, height: 38.4 } on the 0.6 em fallback
   * // "card.name" is a 32 px style with wrap "box": the width Yoga offers wraps it.
   * text.measure("Aleksandra Kucherenko", "card.name", 200); // { width: 192, height: 76.8 }
   * text.measure("Aleksandra Kucherenko", "card.name"); // { width: 403.2, height: 38.4 }
   * ```
   */
  measure(content: string | Message, style: string, width?: number): Size;

  /**
   * Whether the font of a style has a glyph for one character, the lookup Pixi draws by. A
   * character its font lacks is drawn as nothing and `measure` counts it 0 wide. While the font is
   * not loaded every character counts, as the 0.6 em fallback measures it. An unknown style warns
   * once and looks up `body`.
   *
   * @param char - One character, a whole code point.
   * @param style - A registered style name.
   * @returns False only for a character a loaded font has no glyph for.
   * @example
   * ```ts
   * // `ui` measures the caret of a text field over the characters the font draws.
   * const text = ctx.require(textPlugin);
   *
   * text.hasGlyph("A", "body"); // true
   * text.hasGlyph("😀", "body"); // false once the body font is loaded: it has no emoji glyph
   * ```
   */
  hasGlyph(char: string, style: string): boolean;

  /**
   * What a format a feature registered answers for a number, before a label shows it: `ui` asks
   * here in the first solve of a label, when there is no `Text` to read yet. The value is rounded
   * as the `"int"` format rounds it (0 for one that is not finite), and a `Message` answer is
   * formatted in the current locale. The format is called on every ask: it must be pure over the
   * value and the language. A label bound to `Countdown.left` takes milliseconds, so its format is
   * called every frame the countdown runs.
   *
   * @param name - A name a feature registered under its `textFormats` key.
   * @param value - The number to show.
   * @returns The string and the style; `undefined` for a name no feature registered, one of the
   *   four built-in formats included, and for a format that threw (reported once per name).
   * @example
   * ```ts
   * // `ui` asks in the first solve of a label bound through "pill.number", before its `Text`
   * // exists. Below a thousand the format answers the digits in "digits.17", from there "1.5K"
   * // in "digits.14.5".
   * const text = ctx.require(textPlugin);
   *
   * text.formatted("pill.number", 949.6); // { text: "950", style: "digits.17" }
   * text.formatted("pill.number", 1500); // { text: "1.5K", style: "digits.14.5" }
   * text.formatted("mm:ss", 95_000); // undefined: a built-in format has no answer here
   * ```
   */
  formatted(name: string, value: number): FormattedNumber | undefined;

  /**
   * The registered style names: the two built-ins first, then the styles of every feature in
   * feature order.
   *
   * @returns A frozen list of style names.
   * @example
   * ```ts
   * // A dev overlay lists what a game may write in a `style` prop.
   * app.text.styles(); // ["body", "digits", "hud.digits"]
   * ```
   */
  styles(): readonly string[];

  /**
   * The dev hot swap of a styles file: writes every style of the map over the table. A known
   * name keeps the feature that owns it, a new name is added and usable at once. The fonts the
   * styles name are read, the measured layouts are dropped, and every label is laid out again
   * on the next frame and built again, even when its text and its style name did not change: a
   * label whose `<span>` or `boldStyle` look changed redraws too. The game loop is woken for that
   * frame.
   *
   * @param styles - What `defineTextStyles` returned in the saved module.
   * @example
   * ```ts
   * // `ui` hot swaps a saved `hud/styles.ts`: the "hud.title" labels redraw at 64 px.
   * const uiStyles = defineTextStyles({
   *   "hud.title": { font: "ui.font-body", size: 64, fill: 0xff0000 }
   * });
   *
   * ctx.require(textPlugin).replaceStyles(uiStyles);
   * ctx.require(textPlugin).measure("12", "hud.title").height; // 76.8 on the 0.6 em fallback
   * ```
   */
  replaceStyles(styles: TextStyles): void;
};

/**
 * Resolved dependency APIs.
 */
export type Deps = {
  time: TimeApi;
  flow: FlowApi;
  world: WorldApi;
  renderer: RendererApi;
  assets: AssetsApi;
  i18n: I18nApi;
  clock: ClockApi;
};

/**
 * What the kernel context offers before the deps are attached.
 *
 * `text` owns no event, so `emit` is the kernel's and never called here.
 */
export type KernelSlice = PluginCtx<Config, State> & {
  readonly global: object;
  readonly log: Log.LogApi;
  readonly require: Require;
};

/**
 * Domain context shared by the files of the plugin: the kernel slice, the resolved deps, and the
 * layout options every layout and draw is handed, built once with the context: the warning of this
 * app, the style table and the bold looks (both kept in place, so the references stand).
 */
export type TextCtx = KernelSlice & { readonly deps: Deps; readonly layoutOptions: LayoutOptions };

/**
 * Payload of the `assets:bundle-loaded` hook: a bundle landed, so a font may be readable now.
 */
export type BundleLoaded = AssetsEvents["assets:bundle-loaded"];

/**
 * Payload of the `assets:bundle-unloaded` hook: `keys` names the assets that left.
 */
export type BundleUnloaded = AssetsEvents["assets:bundle-unloaded"];

/**
 * Payload of the `assets:replaced` hook: a dev hot swap put new bytes behind `keys`. Each of them
 * answers a new font or texture already, and the old pages and textures are destroyed.
 */
export type AssetsReplaced = AssetsEvents["assets:replaced"];

/**
 * Payload of the `i18n:locale-changed` hook: every message has to be resolved again.
 */
export type LocaleChanged = I18nEvents["i18n:locale-changed"];
