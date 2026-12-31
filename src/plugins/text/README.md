# text

Complex tier. Words on the screen: a `Text` component holds a string or an i18n `Message`; one
`world` system in phase `layout` resolves it, writes `resolved`, and measures the block from the
font's advance table. No canvas anywhere, so `app.text.measure(content, style)` answers the same
numbers in a browser and in plain Bun — that is the contract `ui.layout` stands on.

- **Config:** `fonts: { body, digits }`, the two boot fonts behind the built-in styles. No glyph
  is drawn or measured in place of a missing one (see Missing glyphs).
- **API:** `measure(content, style, width?)`, `hasGlyph(char, style)`,
  `formatted(name, value)`, `styles()`. `width` is
  the width a `wrap: "box"` style wraps at (`ui` passes the width Yoga offers); without it such a
  style measures one line, and any other style ignores it. `hasGlyph` answers
  whether the loaded font of a style has a character, the lookup Pixi draws by; it is true while
  the font is not loaded. `ui` measures a text field's caret over the characters it is true for.
  `formatted` answers `{ text, style }` of a format a feature registered, see Number formats.
  `replaceStyles(styles)` is the dev hot swap of a saved styles file, called by `ui`: every style
  of the map is written over the table (a new name is added, a known one keeps its owner), the
  fonts are read, the layout cache is dropped, every label is marked and the loop is woken. The
  next frame redraws a label with the new style even when its text and its style name did not
  change: the swap moves the generation the display adapter compares, so a label whose `<span>`
  or bold look changed under a style that stood is built again too. For a label
  it leaves as it was (the same string, style and anchor, and the same alpha) the adapter answers
  `false`, so a renderer drawing on demand (`renderer.onDemand`) skips the frame.
- **Missing glyphs:** a character the loaded font has no glyph for (an emoji, CJK) is drawn as
  nothing by Pixi, so it measures 0 wide, letter spacing included, and is reported once per font
  and character. `"ab😀"` measures as `"ab"`, and a label is as wide as what is drawn.
- **Helpers:** `Text`, `Countdown`, `bind(Component, field, { format })`,
  `label({ text, style, at, anchor? })`, `defineTextStyles(map)`, `defineTextFormats(map)`,
  `textFor<TextStyles, Fonts, TextFormats>()` for `defineGame`.
- **Styles:** `font`, `size` and `fill` are required. `bold`, `italic`, `stroke`, `strokeWidth`,
  `letterSpacing`, `align`, `wrap`, `digits`, `shadow`, `lineHeight`, `balance`, `gradient`,
  `boldStyle` and `textIndent` have defaults.
  `lineHeight` is the line as a multiple of `size`, like a unitless CSS `line-height`:
  `{ font: "text-medium", size: 14, fill: 0, lineHeight: 1.28 }` lays every line 17.92 px high, so
  three lines measure 53.76. The glyphs sit in the middle of the line (half the leading above,
  half below, as CSS does), and an inline icon fills the line. Left out, the line is the font's.
  It must be a number above 0. Wrap widths do not change with it.
  `shadow: { color, dx, dy, alpha?, blur? }` is a drop shadow under every glyph run. The offset is
  in reference px at the style size. `alpha` defaults to 1, and the shadow draws at it: `0.55` is
  0.55. A shadow never changes what `measure` answers.

  `blur` softens the edge of the shadow (F286): reference px at the style size, the number of a CSS
  `text-shadow`. `shadow: { color: 0x0a0428, dx: 0, dy: 1, alpha: 0.6, blur: 2 }` is CSS
  `0 1px 2px rgba(10, 4, 40, 0.6)`. Left out or 0 is a hard edge, and 0 is not stored. It works in
  `boldStyle.shadow` too. The edge is drawn from the font's distance field, so a font holds a blur
  only up to `distanceRange × size / (1.25 × the size of the .fnt)`: a font exported at 48 px with a
  range of 6 holds a tenth of the text size, 4.8 at 48 px and 2 at 20 px. Above the limit the limit
  is drawn, and `text: shadow blur beyond the font` `{ style, blur, limit }` is logged once per
  style, when the font's table arrives or after `replaceStyles`; the font that counts is the style's
  `font`, and for the bold look `boldStyle.font`, else `bold`, else `font`. A wider range at export
  (a bigger page) holds a wider blur. A font that is not loaded, or has no distance field, draws a
  hard shadow; the label is built again when the font lands. The glyphs, their outline and icons
  stay sharp. A blur that is no number, below 0 or not finite is a thrown
  `[game] Text style "<name>" has shadow.blur…` (or `boldStyle.shadow.blur`) error at start.

  `stroke` and `strokeWidth` draw an outline (F-TEXT-OUTLINE). When the run's font is loaded with
  a distance field that holds the width, the outline is one layer of the run, tinted `stroke`, its
  edge pushed out by `strokeWidth` in the field: smooth, and drawn under the run in the same batch.
  A font holds `strokeWidth ≤ 0.4 × distanceRange × size / (the size of the .fnt)`: a font
  exported at 48 px with a range of 6 holds 0.7 at 14 px; with a range of 20, 2.17 at 13 px.
  Beyond it, for a font without a distance field, or while the font is not loaded, the outline is
  8 white copies of each glyph run (12 when `strokeWidth` is 6 or more) on a circle of radius
  `strokeWidth`, tinted `stroke`, as before; the label is built again when the font lands. A font
  whose field is too narrow for a style is named once, when its table arrives or after
  `replaceStyles`: `text: outline beyond the font` `{ font, range, needed, style, strokeWidth,
  size }`, with `needed` the `distanceRange` to export it with, for the style that needs the most.
  The bold look counts with its own font and size. An outline never changes what `measure`
  answers.

  `gradient` paints the glyphs in two or three colours from top to bottom (F286):

  ```ts
  defineTextStyles({
    "gift.title": {
      font: "ui.fonts.title", size: 48, fill: 0xf7c64a,
      gradient: [[0, 0xfff3b8], [0.6, 0xf7c64a], [1, 0xe79a2c]],
      shadow: { color: 0x7a3d0a, dx: 0, dy: 3 }
    }
  });
  ```

  Each stop is `[at, color]`, `at` from 0 (the top) to 1 (the bottom), ascending; above the first
  stop and below the last their colours stand. It runs down the em box of each run of glyphs: its look's `size`
  high, in the middle of its font's line, as CSS `line-height: 1` draws it; `lineHeight` does not
  move it, and every line of a wrapped block shows the whole gradient. A run of another `size` or
  font (a `<b>` of a bigger `boldStyle`, a `<span>`) has a box of its own, so its colours stand at
  its own height; one box for the whole line would need a paint per line, not one per look. A `<b>` run takes
  `boldStyle.gradient`; without one, a `boldStyle.fill` draws it flat and anything else keeps the
  style's gradient. A `<span>` takes the gradient of its style, a `<color>` run draws flat over
  it. Synthetic bold and italic draw in it; outlines, shadows and icons keep their colours. Tint
  and alpha multiply it as they do a flat fill. It never changes what `measure` answers. `fill`
  stays required: a font that is not loaded, or has no distance field, draws in it, and the label
  is built again in the gradient when the font lands. Anything but two or three ascending stops of
  finite numbers is a thrown `[game] Text style "<name>" has gradient…` (or `boldStyle.gradient`)
  error at start. The stored style has the field only when the game gave one.

  `boldStyle` is the look of the `<b>` runs of the style (F152): a `TextRunStyle` of up to eight
  fields, `font`, `size`, `fill`, `gradient`, `letterSpacing`, `stroke`, `strokeWidth` and
  `shadow`, laid over the style. A field left out is the style's. `boldStyle.font` is the font a `<b>` run draws with
  and wins over `bold`; a look with neither draws the synthetic bold at its own `size / 20`.

  ```ts
  defineTextStyles({
    "album.row.13": {
      font: "ui.fonts.text-medium", size: 13, fill: ink, wrap: "box",
      boldStyle: { font: "ui.fonts.alt-bold", size: 16 }
    }
  });
  // ru.json: "<b>{n}★</b> можно потратить в магазине звёзд"
  ```

  The stored style keeps the fields the game gave (a shadow with its alpha filled), and a style
  with no `boldStyle` has no such field. Another field, a `size` that is not a number above 0, a
  `letterSpacing` or `strokeWidth` (or a colour) that is not finite, or a `boldStyle` that is not
  an object is a thrown `[game] Text style "<name>" has boldStyle…` error at start. A `<b>` run of
  `boldStyle` stands by the metrics of the font it is drawn with (see Wrap, line box), so its
  glyphs share the baseline of the words.

  `textIndent` is the indent of the first line of the block in reference px, like CSS
  `text-indent`: `{ font: "ui.font-body", size: 14, fill: ink, wrap: 200, textIndent: 20 }`. Only
  the very first line is indented; a line after `\n` starts at the edge. The first line wraps at
  the wrap less the indent (a box or a width), and a first word wider than that breaks between its
  glyphs. The indent counts in the width of the first line, so `measure` and the block's width
  include it; a `center` or `right` style aligns the first line in the room after the indent.
  `balance` keeps the indent in every width it tries and never splits a first word that fits the
  wrap. With `wrap: "none"` the first line is shifted and wider by the indent. Below 0 or not
  finite is refused at start; 0 is not stored.
- **Wrap:** `wrap` is one of three, `"none"` by default.

  | `wrap` | lines |
  |---|---|
  | `"none"` | one line per `\n` segment |
  | a width, `480` | wrapped at that many reference px |
  | `"box"` | wrapped at the laid-out width of its `ui` text element, which `ui` writes into `Text.box`; one line outside a ui layout, with a dev warning `text: wrap "box" outside layout` once per style; a style a layout measured at a width (`measure(content, style, width)`) never warns: its label with no box fits its row (F65) |

  Words break between them, and inside a word after a hyphen (`-` or U+2010) that joins two parts,
  the hyphen kept on the first line: `купли-продажи` may break as `купли-` / `продажи`; never after
  a leading hyphen or before a digit. A soft hyphen (U+00AD) draws nothing unless the line breaks
  there, then it draws `-`; the word before it moves to the next line when that `-` would not fit.
  The display draws exactly the measured lines. A word wider than the wrap breaks between its glyphs. A word made
  of pieces of two looks (`9<span style=small>%</span>`) wraps whole. A `"box"` text
  is measured at the width Yoga offers, so its element is as high as its lines, and is drawn again
  only when its box changes: a still frame compares one number per label and allocates nothing. A
  box is laid out per width and string, a number or `"none"` style once per string. Shrink is 0
  by default in `ui`: put `shrink: 1` on the boxes on the way to the text, or the row grows past
  its room instead of the text wrapping. A line may be 0.0001 px wider than its box, the tolerance
  `ui` rounds a measure to whole units with. Any other wrap, `0` or `-1`, is refused when the
  style is defined.

  **Box align (F153).** A `wrap: "box"` text with a box aligns its lines in
  `max(widest line, box)`, not in its widest line, and its anchor moves by that width too. `ui`
  writes a box only once the text wrapped at it: so a centred label centres in its box while it
  wraps, and on its own widest line while it fits on one line. `measure` answers the widest line
  either way, and every other wrap aligns in its widest line as before. So a centred one-line text
  in a box wider than its line (a stretched column, a fixed width) draws from the box's left edge
  (F208, kept by design): centre it with a `row` of `justify: "center"` that shrinks to it.
  `wrap: "box"` does not help a line that fits: it gets no box.

  **Line box and baseline (F152).** Every line is a CSS line box. A piece in a look of its own,
  a `<span>` of a known style or a `<b>` run of `boldStyle`, stands by the metrics of the font it
  is drawn with (its `bold` / `italic` / `boldStyle.font` one for a `<b>` or `<i>` run): it stands
  in the line of its look (`lineHeight × size`, else that font's line), that font's line centred
  in it, and its baseline that font's `base` below that line's top (`common.base` of the `.fnt`,
  0.8 of the size when the file names none or the font is not loaded). A plain `<b>` or `<i>`, in
  the style's `bold` or `italic` font or synthetic, keeps the paragraph's line and the paragraph
  font's metrics, as before. Every line also holds a strut, an empty piece of the paragraph's
  look, as CSS does: a line is never shorter than the paragraph's line, and its baseline never
  above the paragraph's. The baseline of the line is the lowest of its pieces' and the strut's,
  the line reaches as far below it as the deepest of them, and every glyph and icon of the line
  stands on that one baseline. So a piece of a larger look makes its line taller, and only that
  line; a piece of a smaller look stands on the paragraph's baseline in the paragraph's line. A
  line no piece reaches past the strut is exactly the paragraph's line: every label with no span
  and no `boldStyle` measures and draws as before. A block is as high as the sum of its lines;
  `measure`, the `ui` layout and the drawn label share the answer.
- **Balance:** `balance: true` evens the lines of a wrapped style, like CSS `text-wrap: balance`
  (F148): `wrap` keeps the width, `balance` says how it is used. A block that wraps to 2 to 6 lines
  is laid out at the narrowest width that keeps its number of lines (16 halvings between the widest
  word and the wrap), so «Здесь то, что ждут ваши заказы. Возьмите / один.» becomes «Здесь то, что
  ждут ваши / заказы. Возьмите один.». No line is wider than the wrap, and hyphen and soft-hyphen
  breaks work as in a greedy block. One line, no wrap, more than 6 lines (as Chrome) or a word wider
  than the wrap keep the greedy lines. `measure`, the `ui` layout and the drawn label share one
  answer, cached as any layout: a still frame over balanced labels allocates nothing. The stored
  style carries `balance` only when it balances; anything but `true` or `false` is refused.
- **Tags:** `<b>`, `<i>`, `<color=#rrggbb>`, `<span style=KEY>`, `<icon=key>`, `\<`, `\n`. An
  unknown tag stays literal and is reported once.

  `<span style=KEY>…</span>` draws what it holds in the glyph look of the style `KEY`: its font,
  `bold` and `italic` fonts, size, fill, gradient, letter spacing, outline, shadow and line. `align`,
  `wrap`, `balance`, `textIndent` and `digits` stay the paragraph's.

  ```ts
  "price.22": { font: "ui.fonts.alt-bold", size: 22, fill: teal, letterSpacing: 0.5 },
  // "<span style=price.22>{n}</span> монет за весь набор"
  ```

  The key is unquoted: `<span style="price.22">` is not the grammar, stays literal and is
  reported as an unknown tag. Inside a span `<b>` takes the span style's `bold` font or
  `boldStyle`, `<i>`, `<color>` (over the fill) and `<icon>` work, and a nested span replaces the
  outer one until it closes. A span may cross `\n` and wrap points; the space after `</span>` is
  a space like any other. A key no style has draws in the paragraph's look and warns
  `text: unknown span style` once per string, when the string is laid out.
- **Icons:** `<icon=key>` is one glyph, square at the line of its look and as wide as that line is
  high plus `letterSpacing`: the paragraph's, or inside a `<span>` the span style's, standing on
  the baseline of its line. It is untinted: inside a 16 px span a star is about 19 px high, so a
  game that wants a smaller or coloured star uses a pre-coloured asset or a `★` glyph of the font. In a wrapped style it wraps with its word: `×<icon=hud.coin>5` moves to the
  next line as one word, and `a <icon=hud.coin> b` makes the icon a word of its own. A word wider
  than `wrap` breaks between glyphs and never inside the icon; an icon wider than `wrap` gets a line
  of its own.
- **Alpha:** `Text({ alpha })` fades the whole block once: runs, shadows, outlines and icons. It is
  1 by default and is the alpha of the label's container, so a change is written in place,
  rebuilds no run, and a tween on `Text.alpha` costs one assignment a frame. It draws at its value
  on a distance-field font too: the renderer's own SDF shader applies every alpha once, where Pixi
  8.22's applies it twice (renderer README, "Distance-field text"). `ui` draws a field's
  placeholder at `alpha: 0.5`.
- **Numbers:** `bind(Component, field, { format })` shows a numeric component field of the same
  entity, read every frame, written only when the shown string changes. Formats: `int` (the
  default, `Math.round`), `mm:ss`, `h:mm:ss` and `duration`. The time formats take milliseconds
  and show whole seconds rounded up, so a timer reads `00:01` until it is really at zero.
  `duration` reads as words in the current locale through `i18n.duration(ms)` and is built again
  after a locale change. `bind(Counter, "name")` on a string field does not compile, and neither
  does a hand-written `{ component, field }`: only `bind()` makes a `TextBind`.
- **Number formats:** a game's own format, for what the four cannot say: `1.5K`, and a smaller
  style from a thousand on. A feature declares it by name under its `textFormats` key, and a bind
  names it. Nothing of a game (the K, the tiers, the sizes) enters the engine.

  ```ts
  export const { bind, defineTextFormats } = defineGame<{ /* … */ textStyles: StyleKey; textFormats: "pill.number" }>();

  export const pillFormats = defineTextFormats({
    "pill.number": value =>
      value < 1000
        ? { content: String(value), style: "digits.17" }
        : { content: tr("ui.number.thousand", { n: String(value / 1000) }), style: "digits.14.5" }
  });

  defineFeature("shared", { textStyles, textFormats: pillFormats });

  <text bind={bind(Counter, "value", { format: "pill.number" })} style="digits.17" components={[Counter({ value })]} />;

  app.text.formatted("pill.number", 1500); // { text: "1.5K", style: "digits.14.5" }
  ```

  A format takes the whole value (`Math.round`, 0 for a value that is not finite, never `-0`) and
  answers `{ content, style }`; `content` is a string or a `Message`, and `style` is required. It
  must be pure over the value and the language: it is asked once when the whole value or the
  locale moves, or when another writer put another `Text.style` on the label. While they stand a
  frame is reads and compares, nothing is kept and the format is not called, also over fractions
  of one whole number and for a mark. An answer that says the same writes nothing. A
  `Countdown.left` is in milliseconds, so a countdown calls its format every frame.

  The format owns `Text.style`: the `style` prop is where the label starts, `ui` measures by the
  answer and leaves the style alone on a commit and on a new viewport. No style is checked for
  `digits` under a named format. The root `bind` keeps the four built-in formats; the `bind` of
  `defineGame` takes the game's names, and `TextBind.format` is a `string`.

  | What goes wrong | What happens |
  |---|---|
  | two features define a name, a name is a built-in format, a value is no function | a thrown `[game]` error at start |
  | the format throws | `text: bind format threw` once per name; the label shows the whole value as digits, `Text.style` stays; `formatted` answers `undefined` |
  | a name no feature registered | `text: bad bind format` once per entity; shown as `"int"`, `Text.style` stays; `formatted` answers `undefined` |
  | a value that is not finite | `text: bad bind format` once per entity; the format takes 0 |

  A format has no hot swap: a saved module that exports one reloads the page (ui README).
- **The spawn frame:** a label shows its string in the frame it is spawned. The layout system
  resolves every label that exists when phase `layout` starts; `ui` adds the `Text` of a JSX
  label in its solve, after that system, and the flush at the end of the phase attaches it with
  the rest of its batch, a bound component included. Right after that flush, before phase `sync`,
  `text` resolves exactly the labels whose `Text` came since its system ran (the step is a
  `time.onFrame("layout")` callback registered after the world's own), so the renderer builds
  them with their string and their glyphs. `ui` measured them before they were resolved, so the
  next system run writes their `Text` once more, with no field: the change reaches the remeasure
  of `ui` in that layout phase, and a bound label whose listed value measures otherwise than its
  string gets its size. The same step resolves a label whose content or style `ui` changed in
  its reconcile, after the system ran: it shows the new string in the frame of the change (`ui`
  measured that content itself, so it is not written once more). A system of phase `sync` that
  writes `resolved` itself (a typing effect) so finds a spawned label resolved in its first run,
  and a label whose content a re-render of `ui` changed in the frame of that re-render. A label that comes while the world is
  paused or fast is not listed: it is resolved by the next live run of the system, as before.
- **Countdown:** `Countdown({ until })` plus `bind(Countdown, "left", { format })` on the same
  entity. `until` is a moment of `clock` in epoch ms. `left` is engine-owned: computed from one
  `clock.now()` per frame on the render side, written with the label and only when its string
  changes, never committed to the save. At zero both stay at zero and nothing fires; a node that
  needs the moment schedules it with `clock.scheduleAt`. Phase `layout` does not run while the
  world is paused, so a countdown does not tick there.
- **Screen:** a `DisplayAdapter` registered with `renderer.sync.displays.provide(Text, …)` builds
  one `BitmapText` per run and one `Sprite` per icon, through `renderer.host.pixi()`. With a
  shadow, each glyph run gets a second `BitmapText` drawn first: the same glyphs in white,
  tinted with `color`, at `alpha`, moved by `dx` and `dy`. It sits in the same container, so it
  follows every update, reflow and destroy of its run. Icons cast no shadow, as in CSS
  `text-shadow`. Drawing order per run: shadow, outline (one layer in an outline paint of the
  look, `{ soft: 0, stops: undefined, outline: strokeWidth }`, or the copies), synthetic bold copies (a `<b>` run
  whose look names no bold font: 8 copies at `size / 20` of the look, in the run colour), the glyphs. A
  run in a gradient look is built in its `fill` (what it draws in where nothing paints it), its glyphs and its synthetic bold copies handed the paint
  of the look (the stops as numbers, one object per look in `state.paints`, built by the first run
  drawn in it and dropped on a styles swap and a font install) before their first draw; the shadow
  of a look with a `blur` is handed a paint of its own, a soft edge `blur × 1.25` wide (the straight
  ramp with the slope of CSS's Gaussian). The renderer draws both (renderer README, Distance-field
  text). No
  stroke is handed to Pixi `BitmapText`: it draws nothing on an MSDF font. Headless nothing is built and no font is installed.
- **Hot swap:** `replaceStyles` (a saved styles file) builds the bold looks again and moves the
  generation, so every label is built again on the next frame: a label whose `<span>` style or
  `boldStyle` changed redraws though its own style object stood still. A swapped style keeps its
  `boldStyle` and `textIndent`. `assets:replaced` (dev builds only) installs a replaced font again
  and marks the labels drawn with a replaced font or inline icon, a font a `<span>` look or a
  `boldStyle` look of the label draws with included. The next frame builds each of them again from
  the new textures, even when its string did not change. No other font is read and no other label
  is written; a replaced font drops the layout cache once. A `.fnt` that cannot be read logs
  `text:font-replace-failed` and reloads the page.
- **A bundle that left:** a label on the screen keeps its fonts and inline icons, also when its text changes, and asks
  for the icons again (F-UNLOAD-DRAWN); their memory returns when the label goes. A font stays installed while a label
  draws in it, so a new label of that font draws in it too; a new label's icon is empty until the bundle is back. A font
  no label draws in is released. The bundle's next load builds the labels again from the new fonts and icons.
- **Depends:** `time`, `flow`, `world`, `renderer`, `assets`, `i18n`, `clock`. Emits nothing; listens to
  `assets:bundle-loaded`, `assets:bundle-unloaded`, `assets:replaced` and `i18n:locale-changed`.
