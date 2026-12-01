/**
 * @file renderer plugin — the components a game writes (the five of a view, the overlay marker and the HUD
 * part), the engine's own overlay level, and the `sprite()` bundle helper. Pure: no ctx, no state, no Pixi. Made with the `component()` helper of `world`, so nothing has
 * to be registered.
 */
import { component, withNeutral } from "../world/ecs/define";
import type { ComponentValue, Ease, Entity, Narrowed } from "../world/types";
import type { Point } from "./types";

/**
 * Where a view sits, in reference units and radians. Relative to the `Parent` when there is one.
 * `pivot` is the local point the view turns and scales around, and `x`, `y` is where that point
 * lands; the default pivot `{ x: 0, y: 0 }` is the view's own origin.
 *
 * @example
 * ```ts
 * // A 200 x 80 button that grows around its centre.
 * const value: TransformValue = {
 *   x: 640, y: 340, rotation: 0, scale: 1.1, pivot: { x: 100, y: 40 }
 * };
 * // A ribbon title that unfurls: 1 % of its width, full height, around its centre.
 * const ribbon: TransformValue = { ...value, scale: 1, scaleX: 0.01, pivot: { x: 100, y: 40 } };
 * ```
 */
export type TransformValue = {
  x: number;
  y: number;
  rotation: number;
  scale: number;
  /**
   * A factor on `scale` along X alone: the view draws `scale × scaleX` wide. Absent by default and read as 1, so a view
   * that never sets it is stored, snapshotted and described exactly as before. A tween, a motion or `toRest` of it starts
   * from 1 while it is absent. A child under a parent that turns and stretches on one axis is not sheared: the factors
   * compose per axis, and the rotation adds.
   *
   * @example
   * ```ts
   * // The ribbon unfurls to its full width, 260 ms after the screen opened.
   * world.ecs.spawn(owner, [Layer({ name: "ui" }), Transform({ x: 540, y: 300, scaleX: 0.01, pivot: { x: 200, y: 40 } })]);
   * view.tween(Transform, { scaleX: 1 }, { ms: 260 }); // drawn 400 wide at the end, 80 high throughout
   * ```
   */
  scaleX?: number;
  /**
   * A factor on `scale` along Y alone: the view draws `scale × scaleY` high. Absent by default and read as 1, like
   * `scaleX`.
   *
   * @example
   * ```ts
   * // A squash on landing: wider and shorter for a beat.
   * world.ecs.set(blob, Transform, { scaleX: 1.2, scaleY: 0.8 });
   * ```
   */
  scaleY?: number;
  pivot: Point;
};

/**
 * How a sized sprite fills its box: `"fill"` stretches, `"contain"` scales uniformly inside the
 * box and centres, `"cover"` scales uniformly over the box and crops the overflow.
 *
 * @example
 * ```ts
 * const fit: SpriteFit = "cover";
 * ```
 */
export type SpriteFit = "fill" | "contain" | "cover";

/**
 * How a sprite or a nine-slice lays its own pixels over what is drawn under it. `"normal"` covers it by alpha, as a
 * view without the field does. `"screen"` lightens it: on a dark background it matches CSS `mix-blend-mode: screen`.
 * `"add"` adds the colours, brighter than `"screen"`. Both draw in the sprite batch, with no extra pass; each switch
 * between blends in draw order costs one more draw call.
 *
 * @example
 * ```ts
 * // The glow of the memory card: lightens the ward under it as the design's screen does.
 * const glow: SpriteBlend = "screen";
 * world.ecs.spawn(owner, [Layer({ name: "fx" }), Transform({ x: 540, y: 960 }), Sprite({ texture: "fx.glow", blend: glow })]);
 * ```
 */
export type SpriteBlend = "normal" | "add" | "screen";

/**
 * One textured quad. `texture` is an asset key; `defineGame` narrows it to the game's keys.
 * `width` and `height` are the box in reference units; 0 on an axis keeps the texture's own size
 * there. `anchor` is the point of the box that sits on the `Transform`. `alpha` fades the quad
 * and the entity's children. `blend` lays the quad over what is under it with `"add"` or `"screen"`.
 *
 * @example
 * ```ts
 * const value: SpriteValue = {
 *   texture: "board.bg-forest-meadow", tint: 0xffffff, alpha: 1, anchor: { x: 0, y: 0 },
 *   width: 1080, height: 1920, fit: "cover"
 * };
 * // A spark over the board: its pixels add to the board's.
 * const spark: SpriteValue = { ...value, texture: "fx.spark", width: 96, height: 96, blend: "add" };
 * ```
 */
export type SpriteValue = {
  texture: string;
  tint: number;
  alpha: number;
  anchor: Point;
  width: number;
  height: number;
  fit: SpriteFit;
  /**
   * How the quad lays its pixels over what is drawn under it: `"add"` adds them, `"screen"` lightens with them (CSS
   * `mix-blend-mode: screen` on a dark background), `"normal"` covers by alpha. It blends the quad alone, never the
   * entity's children. Absent by default, read as `"normal"`, so a sprite that never sets it keeps the values it had
   * before the field existed; `"normal"` is there so a patch can turn a glow off. Any other string draws normally and is
   * warned once (`renderer:blend-unknown`). A filtered view with a blended node inside is drawn live, never kept as a
   * picture (`renderer:kept-blend`, once).
   *
   * @example
   * ```ts
   * // The glow behind the found memory lightens the ward under it, then turns off.
   * const glow = world.ecs.spawn(owner, [Layer({ name: "fx" }), Transform({ x: 540, y: 960 }), Sprite({ texture: "fx.glow", alpha: 0.8, blend: "screen" })]);
   * world.ecs.set(glow, Sprite, { blend: "normal" });
   * ```
   */
  blend?: SpriteBlend;
  /**
   * Which copy of a picture with two drawn sizes (`drawn: [small, large]`) the quad draws: `"large"` the large copy,
   * `"small"` the small one. Absent by default: the renderer picks by the size the view is drawn at rest, the large
   * copy above 1.1 times the small size. The large copy is drawn once its bundle `<bundle>@large` is loaded; until then
   * the small one stands in. A key with one size ignores it.
   *
   * @example
   * ```ts
   * // The item window always shows the sharp bow, whatever size its layout gives it; the board's items pick by size.
   * world.ecs.spawn(owner, [Layer({ name: "window" }), Transform({ x: 540, y: 960 }), Sprite({ texture: "board.items.bow", width: 56, height: 56, detail: "large" })]);
   * ```
   */
  detail?: "small" | "large";
};

/**
 * A stretchable panel. The slice borders come with the texture, not with the component. `debug`
 * strokes the bounds and the four cut lines over the panel: cyan, red when the corners overlap or
 * the texture is missing. `clip` masks the children of the entity to the `width × height` box,
 * the same rule as `Shape.clip`: the mask is a filled rectangle and is never drawn, and the panel
 * itself is never masked. `alpha` fades the panel and the entity's children. `hollow` draws the
 * rim alone: the eight border pieces, never the centre. `blend` lays the panel over what is under it
 * with `"add"` or `"screen"`.
 *
 * @example
 * ```ts
 * const value: NineSliceValue = {
 *   texture: "ui.panel", width: 600, height: 320, alpha: 1, tint: 0xffffff, debug: false,
 *   clip: false
 * };
 * // The board tray, outlined while its insets are checked.
 * const tray: NineSliceValue = {
 *   ...value, texture: "board.board-tray", width: 1000, height: 1040, debug: true
 * };
 * // A text field: a long value never draws outside the frame.
 * const field: NineSliceValue = {
 *   ...value, texture: "ui.field", width: 480, height: 96, clip: true
 * };
 * // The frost frame of the memory screen: its rim is drawn, its empty centre costs no pixel.
 * const frost: NineSliceValue = {
 *   ...value, texture: "glass.frost", width: 960, height: 1400, hollow: true
 * };
 * ```
 */
export type NineSliceValue = {
  texture: string;
  width: number;
  height: number;
  alpha: number;
  tint: number;
  debug: boolean;
  clip: boolean;
  /**
   * Draws the rim alone: the four corners and the four edges of the slicing, never the centre cell, so a frame or a
   * glass panel whose middle is empty fills no pixel there. The hit box stays the whole `width × height`, and `debug`
   * and `clip` work as on a filled panel. Absent by default, read as `false`, so a panel that never sets it keeps the
   * values it had before the field existed.
   *
   * @example
   * ```ts
   * // A 960 x 1400 frame over the memory board, its slices 48 u wide: 8 rim pieces are drawn, the 864 x 1304 centre
   * // is not, and a tap in the middle still lands on the frame's entity.
   * world.ecs.spawn(owner, [Layer({ name: "ui" }), Transform(), NineSlice({ texture: "glass.frost", width: 960, height: 1400, hollow: true })]);
   * ```
   */
  hollow?: boolean;
  /**
   * How the panel lays its pixels over what is drawn under it, as `Sprite.blend`: `"add"` adds them, `"screen"`
   * lightens with them, `"normal"` covers by alpha. It blends the panel alone, filled or hollow, never the entity's
   * children. Absent by default, read as `"normal"`, so a panel that never sets it keeps the values it had before the
   * field existed.
   *
   * @example
   * ```ts
   * // The frost rim of the memory screen lightens the ward behind it; the centre stays empty.
   * world.ecs.spawn(owner, [Layer({ name: "ui" }), Transform(), NineSlice({ texture: "glass.frost", width: 960, height: 1400, hollow: true, blend: "screen" })]);
   * ```
   */
  blend?: SpriteBlend;
};

/**
 * "Moves with its parent". It never decides draw order between layers.
 *
 * @example
 * ```ts
 * const value: ParentValue = { entity: 1_048_576 };
 * ```
 */
export type ParentValue = { entity: Entity };

/**
 * The escape hatch: the game owns a Pixi object and `sync` only attaches and detaches it.
 *
 * @example
 * ```ts
 * const value: DisplayValue = { object: spineAnimation };
 * ```
 */
export type DisplayValue = { object: unknown };

/**
 * A filled rounded rectangle, a triangle or an arc, anchored at the top left of the `Transform`. `kind` picks the
 * outline: `"rect"` (the default), `"triangle"`, which fills its `w × h` box pointing right (rotate the element for
 * another direction) and ignores `radius`, or `"arc"`. `fillAlpha` is the alpha of the fill alone: 0 draws only the
 * stroke, a ring. `alpha` fades the whole shape and the entity's children: a disabled button at 0.6 draws its icon at
 * 0.6 too. `dash` is the dash length of the stroke in reference units, with gaps of half a dash; 0 strokes a solid
 * line. `clip` masks the children of the entity to the shape, always solid, which is how `ui` draws a scroll and an
 * overflow. The shape itself is never masked, so its stroke is drawn whole. An arc is a stroke on the circle inscribed
 * in the box: its diameter is `min(w, h) − strokeWidth`, centred, so the stroke stays inside the box. It starts at 12
 * o'clock and runs clockwise over `sweep` of the circle (0 to 1, clamped): 0 draws nothing, 1 a closed ring. `cap` ends
 * an open arc round or flat (`"butt"`). Both are optional: left out, `sweep` is 1 and `cap` is `"round"`
 * (`arcDefaults`). Only an arc reads them; a rectangle or a triangle ignores them. An arc draws only its stroke, in
 * `stroke`, `strokeWidth` and `alpha`: `fill`, `fillAlpha`, `radius` and `dash` are ignored, and `clip` masks the
 * children to its box. The path is built again only when a field it is drawn from changes: a still arc costs nothing a
 * frame, a new `fill` builds no arc again.
 *
 * @example
 * ```ts
 * const value: ShapeValue = {
 *   kind: "rect", w: 320, h: 96, fill: 0x101018, fillAlpha: 1, alpha: 1, radius: 16,
 *   stroke: 0x000000, strokeWidth: 0, dash: 0, clip: false
 * };
 * // The honey ring on a selected cell: a stroke and no fill.
 * const ring: ShapeValue = {
 *   kind: "rect", w: 140, h: 140, fill: 0xffffff, fillAlpha: 0, alpha: 1, radius: 24,
 *   stroke: 0xffc233, strokeWidth: 6, dash: 0, clip: false
 * };
 * // The play glyph of a watch button, and a dashed focus ring: 10 u dashes, 5 u gaps.
 * const play: ShapeValue = { ...ring, kind: "triangle", w: 36, h: 40, fillAlpha: 1, strokeWidth: 0 };
 * const focus: ShapeValue = { ...ring, w: 200, h: 80, stroke: 0x3a2212, strokeWidth: 4, dash: 10 };
 * // The time left on a slot's timer: 42 % of a ring 25.8 u across in a 28 u box, from 12 o'clock clockwise, round ends.
 * const timer: ShapeValue = { ...ring, kind: "arc", w: 28, h: 28, stroke: 0xc8a15a, strokeWidth: 2.2, sweep: 0.42 };
 * ```
 */
export type ShapeValue = {
  kind: "rect" | "triangle" | "arc";
  w: number;
  h: number;
  fill: number;
  fillAlpha: number;
  alpha: number;
  radius: number;
  stroke: number;
  strokeWidth: number;
  dash: number;
  clip: boolean;
  /** The share of the circle an arc sweeps, 0 to 1, from 12 o'clock clockwise; clamped. Only an arc reads it: 1 left out. */
  sweep?: number;
  /** How an open arc ends: `"round"` or `"butt"` (flat at its end). Only an arc reads it: `"round"` left out. */
  cap?: "round" | "butt";
};

/**
 * What an arc draws with when its `Shape` leaves `sweep` or `cap` out: the whole ring, round ends.
 *
 * @example
 * ```ts
 * arcDefaults.sweep; // 1
 * ```
 */
export const arcDefaults: Readonly<{ sweep: number; cap: "round" | "butt" }> = Object.freeze({
  sweep: 1,
  cap: "round"
});

/**
 * What `sprite()` takes: the two things every visual needs, and the four that have defaults.
 *
 * @example
 * ```ts
 * const options: SpriteOptions = { texture: "board.cell", at: { x: 540, y: 300 } };
 * ```
 */
export type SpriteOptions = {
  texture: string;
  at: Point;
  tint?: number;
  alpha?: number;
  anchor?: Point;
  scale?: number;
};

/**
 * How an overlay lies over what is drawn before it: the dim it brings, whether it hides what is under it, which parts
 * of the HUD stay shown and whether the kept parts still take a tap, and how long its dim and the HUD take to follow it when its root has no motion of its own.
 * The level the overlay is at and whether it has landed are the engine's: `app.renderer.sync.debug.overlays()`
 * reports them.
 *
 * @example
 * ```ts
 * // The shop: the board dims to 56 %, the energy and the gems stay shown above the dim, the dim takes 270 ms, and the
 * // glints of the board under it rest while the shop stands.
 * const shop: OverlayValue = {
 *   dim: 0.56, dimColor: 0x1b1430, cover: "none", hud: ["energy", "gems"], hudInert: false, fade: 270, hold: true
 * };
 * // The pyramid choice: the board and the whole HUD dim to 82 % together under it.
 * const pyramid: OverlayValue = {
 *   dim: 0.82, dimColor: 0x1e161a, cover: "none", hud: "under", hudInert: false, fade: 250, hold: false
 * };
 * // The daily suitcase: the board dims, the energy and the gems stay bright above the dim and only show.
 * const suitcase: OverlayValue = {
 *   dim: 0.7, dimColor: 0x1b1430, cover: "none", hud: ["energy", "gems"], hudInert: true, fade: 250, hold: false
 * };
 * ```
 */
export type OverlayValue = {
  /** How dark the dim is at full level, 0 to 1; 0 draws no dim. */
  dim: number;
  /** The colour of the dim, 0xRRGGBB. */
  dimColor: number;
  /** `"opaque"`: the overlay covers the whole screen once it has landed at alpha 1, so nothing under it is drawn. */
  cover: "none" | "opaque";
  /**
   * The HUD parts that stay shown above the dim: every part, none, or the parts with these keys. `"under"`: the whole
   * HUD layer is drawn under this overlay's dim, dimmed with the rest, every part kept, and it takes no tap while it is
   * there; with a dim of 0 it is `"all"`.
   */
  hud: "all" | "none" | "under" | readonly string[];
  /**
   * True: the HUD parts this overlay keeps shown above its dim take no tap while it stands, entering and leaving
   * included: no press, no `Pressed`, no press pose, no intent. They are drawn as they are; a tap on one goes where a
   * tap beside it goes. No effect with `hud: "none"` or `"under"`.
   */
  hudInert: boolean;
  /**
   * Milliseconds the dim and the HUD parts take to come and go when the root plays no enter or exit motion; a root
   * with a motion is followed for its own length. 0 follows at once.
   */
  fade: number;
  /**
   * True: the endless loops under the overlay (glows, glints, breathing) write nothing while it stands, as under an
   * opaque cover or a blurred picture; their phase follows time, so nothing jumps when it leaves. Real changes under it
   * still draw.
   */
  hold: boolean;
  /**
   * When the HUD parts this overlay hid come back after it leaves, on a clock of their own (`HudReturn`). Absent by
   * default: they come back with the overlay's own leave, as its level falls.
   *
   * @example
   * ```tsx
   * // The splash fades out over 800 ms; the pills wait until 1100 ms after its leave started, then fade in over 700.
   * <stack key="splash" components={[Overlay({ cover: "opaque", hud: "none", hudReturn: { delayMs: 1100, fadeMs: 700 } })]} />
   * ```
   */
  hudReturn?: HudReturn;
};

/**
 * When the HUD parts an overlay hid come back after it leaves: `delayMs` of game time counted from the frame its leave
 * starts, then a fade of `fadeMs` (0 shows them at once), linear or shaped by `ease`; `keyframes` move each part over
 * the same fade from its first key to where it rests. A key of `parts` takes its own delay, fade, curve or keys. Only
 * the parts the overlay hid wait: every part with `hud: "none"`, the parts not in the list with a list; `"all"` and
 * `"under"` hide none. While the overlay still leaves, the lower of its own fade and the return holds a part down
 * (they multiply). A paused game holds the return, a time scale slows it; with reduced motion on the fade and the walk
 * are cut and the delay is kept. A new scene ends it, and so does the same overlay showing again; the part is then at
 * rest at once. A part takes no tap until it is fully back and at rest. `HudKey` narrows the keys of `parts` to the
 * game's HUD keys, as `componentsFor` does. The value is data (names and numbers, no function): the world stores it.
 *
 * @example
 * ```ts
 * // The splash: every pill comes back 1100 ms after the leave started, over 700 ms: none at 800, half at 1450, all at 1800.
 * const splash: HudReturn = { delayMs: 1100, fadeMs: 700 };
 * // One pill after the other, each over 400 ms: energy at 1100, gems at 1250, stars at 1400.
 * const staggered: HudReturn<"energy" | "gems" | "stars"> = {
 *   delayMs: 1100, fadeMs: 400, parts: { gems: { delayMs: 1250 }, stars: { delayMs: 1400 } }
 * };
 * // exam-in: the pills slide down 8 units to their place as they fade in, on cubic-bezier(.25, .6, .3, 1). Alpha and
 * // offset: 0 and -8 at 1100 ms, 0.596 and -3.23 at 1275, 0.884 and -0.93 at 1450, 0.979 and -0.17 at 1625, 1 and 0 at 1800.
 * const examIn: HudReturn<"energy" | "gems"> = {
 *   delayMs: 1100, fadeMs: 700, ease: [0.25, 0.6, 0.3, 1], keyframes: [{ at: 0, Transform: { dy: -8 } }]
 * };
 * ```
 */
export type HudReturn<HudKey extends string = string> = {
  /** Milliseconds of game time from the frame the leave starts until a part starts to come back. */
  delayMs: number;
  /** Milliseconds a part takes to come back after its delay; 0 shows it at once. */
  fadeMs: number;
  /**
   * The curve of the fade and of the walk: the alpha is `ease(t)` over the fade, kept within 0..1. Linear without it,
   * as before. An unknown name or a tuple with x1 or x2 outside 0..1 is linear, with a dev warning
   * `renderer:hud-return-ease`.
   */
  ease?: HudEase;
  /**
   * The walk of each part over the fade: the part stands on the first key, walks the keys and rests where its
   * `Transform` puts it at `at: 1`. Drawn on the part's view, never in its `Transform`. Two things differ from the keys of
   * a `defineMotion` enter: a key without `ease` takes the return's curve (linear without one), not `"inOut"`; and
   * `rotation` adds to the rest pose while `scale`, `scaleX` and `scaleY` multiply it, where `defineMotion` sets them.
   * Keys that are empty, out of 0..1 or not ascending walk nothing, with a dev warning `renderer:hud-return-keys`.
   */
  keyframes?: readonly HudReturnKey[];
  /** Per HUD key, the delay, fade, curve or keys of that part; each one not given is taken from above. */
  parts?: Partial<
    Record<
      HudKey,
      { delayMs?: number; fadeMs?: number; ease?: HudEase; keyframes?: readonly HudReturnKey[] }
    >
  >;
};

/**
 * The curve of a `HudReturn` or of one of its keys: a named curve of the engine, or the four numbers of a CSS
 * `cubic-bezier(x1, y1, x2, y2)`, x1 and x2 in 0..1 (y may leave 0..1 to overshoot). No function: an `Overlay` is
 * stored in the world as JSON, and a function is not.
 *
 * @example
 * ```ts
 * // exam-in's curve: a quarter into a 700 ms fade the pills are at 0.596, halfway at 0.884.
 * const examIn: HudEase = [0.25, 0.6, 0.3, 1];
 * // A named curve: halfway into the fade the pills are at 0.875.
 * const settle: HudEase = "outCubic";
 * ```
 */
export type HudEase =
  | Exclude<Ease, (t: number) => number>
  | readonly [x1: number, y1: number, x2: number, y2: number];

/**
 * One key of the walk of a `HudReturn`, the `Transform` part of a `defineMotion` key: `at` is the share of `fadeMs`,
 * 0..1; `dx`, `dy` (reference units) and `rotation` (radians) add to where the part rests, `scale`, `scaleX` and
 * `scaleY` multiply it. A field a key leaves out holds the previous key's value; a field no key named yet is at rest.
 * `ease` shapes the segment that ends on this key (the return's curve without it); a key at `at: 1` gives the last
 * segment its curve, and the part still ends at rest.
 *
 * @example
 * ```ts
 * // exam-in: the pills start 8 units above their place and slide down to it over the fade.
 * const fromAbove: readonly HudReturnKey[] = [{ at: 0, Transform: { dy: -8 } }];
 * // A pop: from 80 % to 104 % at 60 % of the fade, then back to its own size on outCubic.
 * const pop: readonly HudReturnKey[] = [
 *   { at: 0, Transform: { scale: 0.8 } },
 *   { at: 0.6, ease: "out", Transform: { scale: 1.04 } },
 *   { at: 1, ease: "outCubic" }
 * ];
 * ```
 */
export type HudReturnKey = {
  readonly at: number;
  readonly ease?: HudEase;
  readonly Transform?: {
    readonly dx?: number;
    readonly dy?: number;
    readonly rotation?: number;
    readonly scale?: number;
    readonly scaleX?: number;
    readonly scaleY?: number;
  };
};

/**
 * A part of the HUD an overlay can keep shown or let fade: the view it is on and everything under it.
 *
 * @example
 * ```ts
 * const energy: HudPartValue = { key: "energy" };
 * ```
 */
export type HudPartValue = { key: string };

/**
 * The engine's state of one overlay: how much it is there (0 to 1, carried by its root's own enter and exit motion,
 * or by `fade`) and whether its enter motion is over. Written by `ui`, read by the renderer; a game reads it through
 * `app.renderer.sync.debug.overlays()`.
 *
 * @example
 * ```ts
 * const shown: OverlayLevelValue = { level: 1, landed: true };
 * ```
 */
export type OverlayLevelValue = { level: number; landed: boolean };

const overlayDefaults: OverlayValue = {
  dim: 0,
  dimColor: 0x00_00_00,
  cover: "none",
  hud: "all",
  hudInert: false,
  fade: 250,
  hold: false
};

const displayDefaults: DisplayValue = { object: undefined };

const shapeDefaults: ShapeValue = {
  kind: "rect",
  w: 0,
  h: 0,
  fill: 0xff_ff_ff,
  fillAlpha: 1,
  alpha: 1,
  radius: 0,
  stroke: 0x00_00_00,
  strokeWidth: 0,
  dash: 0,
  clip: false
};

const transformDefaults: TransformValue = {
  x: 0,
  y: 0,
  rotation: 0,
  scale: 1,
  pivot: { x: 0, y: 0 }
};

const spriteDefaults: SpriteValue = {
  texture: "",
  tint: 0xff_ff_ff,
  alpha: 1,
  anchor: { x: 0.5, y: 0.5 },
  width: 0,
  height: 0,
  fit: "fill"
};

/**
 * Where a view sits: reference units, radians, uniform scale (with an optional factor per axis), and the local point it
 * turns around.
 */
export const Transform = /*#__PURE__*/ withNeutral(component("Transform", transformDefaults), {
  scaleX: 1,
  scaleY: 1
});

/**
 * One textured quad. `texture` is an asset key, resolved through the texture providers; a size
 * and a `fit` draw it into a box. `blend: "add"` or `"screen"` lays it over what is under it.
 */
export const Sprite = /*#__PURE__*/ component("Sprite", spriteDefaults);

/**
 * What a `NineSlice` starts as, `hollow` and `blend` left out. Its own const, because a component takes a typed defaults
 * object.
 */
const nineSliceDefaults: NineSliceValue = {
  texture: "",
  width: 0,
  height: 0,
  alpha: 1,
  tint: 0xff_ff_ff,
  debug: false,
  clip: false
};

/**
 * A stretchable panel, sized in reference units, with its own alpha and tint. `debug: true` draws
 * the slice outline over it. `clip: true` masks the children of the entity to the panel box.
 * `hollow: true` draws its rim alone, never the centre cell. `blend: "add"` or `"screen"` lays it over what is under
 * it.
 */
export const NineSlice = /*#__PURE__*/ component("NineSlice", nineSliceDefaults);

/**
 * The entity this view moves with. `0` means no parent.
 */
export const Parent = /*#__PURE__*/ component("Parent", { entity: 0 });

/**
 * A display object the game owns. Never pooled, never destroyed by `sync`.
 */
export const Display = /*#__PURE__*/ component("Display", displayDefaults);

/**
 * A filled rounded rectangle, a right-pointing triangle or an arc (`kind: "arc"`, a stroke from 12 o'clock clockwise
 * over `sweep` of the circle in its box), drawn with Pixi `Graphics` and redrawn only when a field changed.
 * `fillAlpha: 0` draws only the stroke, `dash` above 0 dashes it. `clip: true` masks the children of the entity to the
 * shape.
 */
export const Shape = /*#__PURE__*/ component("Shape", shapeDefaults);

/**
 * Marks the view an overlay is drawn from. Everything drawn before the root of that view is kept as one picture while
 * the overlay is there, and drawn again in the same frame anything in it changes; `cover: "opaque"` draws nothing
 * under it while it is fully shown. The engine draws its dim and fades the HUD parts it does not keep, with the root's
 * own enter and exit motion (`fade` when it has none); `hud: "under"` draws the whole HUD under the dim instead.
 * `hudInert: true` makes the HUD parts it keeps shown take no tap while it stands. `hold: true` holds the endless loops
 * of what lies under it while it stands, so a dimmed sheet over a sharp scene draws no frame at rest.
 *
 * @example
 * ```tsx
 * // The case file: opaque once it has faded in, the ward under it is not drawn until it starts to leave.
 * <panel key="caseSheet" motion={sheetFade} components={[Overlay({ cover: "opaque" })]} />
 * // The shop: the ward dims to 56 % and its glints rest while the shop stands; the energy and the gems stay shown.
 * <stack key="shopDimLayer" components={[Overlay({ dim: 0.56, hold: true, hud: ["energy", "gems"] })]} />
 * // The pyramid choice: the ward and the whole HUD dim to 82 % under it, and the HUD takes no tap until it leaves.
 * <stack key="pyramidChoice" components={[Overlay({ dim: 0.82, dimColor: 0x1e161a, hud: "under" })]} />
 * // The daily suitcase: the energy and the gems stay bright above the dim and only show, a tap on them does nothing.
 * <stack key="dailySuitcase" components={[Overlay({ dim: 0.7, hud: ["energy", "gems"], hudInert: true })]} />
 * // The splash: the pills come back 1100 ms after its leave started, over 700 ms, not with its own 800 ms fade.
 * <stack key="splash" components={[Overlay({ cover: "opaque", hud: "none", hudReturn: { delayMs: 1100, fadeMs: 700 } })]} />
 * // exam-in: the pills slide down from 8 units above as they fade in, on a cubic-bezier; at 1450 ms alpha 0.884, y -0.93.
 * const HUD_RETURN: HudReturn = {
 *   delayMs: 1100, fadeMs: 700, ease: [0.25, 0.6, 0.3, 1], keyframes: [{ at: 0, Transform: { dy: -8 } }]
 * };
 * <stack key="ep06Title" components={[Overlay({ cover: "opaque", hud: "none", hold: true, hudReturn: HUD_RETURN })]} />
 * ```
 */
export const Overlay = /*#__PURE__*/ component("Overlay", overlayDefaults);

/**
 * Tags a view of the HUD layer as a part an overlay may keep or let fade, by `key`.
 *
 * @example
 * ```tsx
 * <stack key="resEnergy" components={[HudPart({ key: "energy" })]} />
 * ```
 */
export const HudPart = /*#__PURE__*/ component("HudPart", { key: "" });

/**
 * The level and the landing of an overlay, on the entity that carries `Overlay`. Engine state: `ui` writes it, the
 * renderer reads it; a game never writes it.
 */
export const OverlayLevel = /*#__PURE__*/ component("OverlayLevel", { level: 0, landed: false });

/** The share of the canvas resolution a `Source` is drawn at. */
export type SourceScale = 0.5 | 0.25;

/** The defaults of `Source`: a quarter of the canvas resolution (on the A26 an eighth was not cheaper). */
const sourceDefaults: { scale: SourceScale } = { scale: 0.25 };

/**
 * Marks the view a frosted window reads in place of the canvas (F126 stage 5): the engine draws that view and its
 * subtree ahead of the canvas pass into a small texture at `scale` of the canvas resolution (`0.5` or `0.25`, the
 * default; any other value draws at `0.25` and a dev build warns `renderer:source-scale`), and keeps it until something
 * inside it changes, the canvas is resized or restored. The view itself still draws on the canvas as before. A `Frost`
 * window reads the nearest `Source` drawn before it: no filter pass and no canvas break, its blur drawn once per take.
 * A `Source` no window reads holds no texture and costs nothing.
 *
 * @example
 * ```tsx
 * // views/ward.tsx: the room under the notes is taken at ¼; a note frosts it.
 * <view key="ward-room" components={[Source()]}>…</view>
 * <view key="note" components={[Frost({ blur: 12, tint: 0x62585b })]}>…</view>
 * // The frame after a bed in the room changes:
 * app.renderer.stats().sources.takes; // 1
 * ```
 */
export const Source = /*#__PURE__*/ component("Source", sourceDefaults);

/**
 * Bundles the two components every visual needs, so a projection `view` reads as one line.
 *
 * @param options - Texture key, position, and the four values that have defaults.
 * @returns The `Sprite` and the `Transform` value, in that order.
 * @example
 * ```ts
 * sprite({ texture: "board.cell", at: { x: 540, y: 300 } });
 * // [Sprite({ texture: "board.cell", tint: 0xffffff, alpha: 1, anchor: { x: 0.5, y: 0.5 },
 * //   width: 0, height: 0, fit: "fill" }),
 * //  Transform({ x: 540, y: 300, rotation: 0, scale: 1, pivot: { x: 0, y: 0 } })]
 * ```
 */
export function sprite(
  options: SpriteOptions
): [ComponentValue<SpriteValue>, ComponentValue<TransformValue>] {
  return [
    Sprite({
      texture: options.texture,
      tint: options.tint ?? Sprite.defaults.tint,
      alpha: options.alpha ?? Sprite.defaults.alpha,
      anchor: options.anchor ?? Sprite.defaults.anchor
    }),
    Transform({
      x: options.at.x,
      y: options.at.y,
      rotation: Transform.defaults.rotation,
      scale: options.scale ?? Transform.defaults.scale
    })
  ];
}

/**
 * The display helpers bound to one game's asset keys and HUD part keys: `texture` only takes a key the scanner
 * generated, `HudPart({ key })` and the `hud` list of `Overlay` only a key the game declared. The component objects
 * are the same; only the call signatures narrow.
 *
 * @example
 * ```ts
 * const kit: RendererKit<"board.cell", "energy" | "gems"> = componentsFor<"board.cell", "energy" | "gems">();
 * kit.sprite({ texture: "board.cell", at: { x: 90, y: 90 } });
 * kit.Overlay({ dim: 0.56, hud: ["energy"] }).value.hud; // ["energy"]
 * kit.Overlay({ dim: 0.82, dimColor: 0x1e161a, hud: "under" }).value.hud; // "under"
 * kit.Overlay({ dim: 0.7, hud: ["energy"], hudInert: true }).value.hudInert; // true
 * kit.Overlay({ hud: "none", hudReturn: { delayMs: 1100, fadeMs: 400, parts: { gems: { delayMs: 1250 } } } }).value.hudReturn?.delayMs; // 1100
 * kit.Overlay({
 *   hud: "none",
 *   hudReturn: { delayMs: 1100, fadeMs: 700, ease: [0.25, 0.6, 0.3, 1], keyframes: [{ at: 0, Transform: { dy: -8 } }] }
 * }).value.hudReturn?.ease; // [0.25, 0.6, 0.3, 1]
 * ```
 */
export type RendererKit<Asset extends string, HudKey extends string = string> = {
  sprite: (
    options: Omit<SpriteOptions, "texture"> & { texture: Asset }
  ) => ReturnType<typeof sprite>;
  Sprite: Narrowed<SpriteValue, Partial<Omit<SpriteValue, "texture">> & { texture?: Asset }>;
  NineSlice: Narrowed<
    NineSliceValue,
    Partial<Omit<NineSliceValue, "texture">> & { texture?: Asset }
  >;
  Overlay: Narrowed<
    OverlayValue,
    Partial<Omit<OverlayValue, "hud" | "hudReturn">> & {
      hud?: "all" | "none" | "under" | readonly HudKey[];
      hudReturn?: HudReturn<HudKey>;
    }
  >;
  HudPart: Narrowed<HudPartValue, { key: HudKey }>;
};

/**
 * Binds `sprite`, `Sprite` and `NineSlice` to one game's asset keys, and `Overlay` and `HudPart` to its HUD part keys.
 * Type-only: the same objects.
 *
 * @returns The five helpers with `texture` narrowed to `Asset` and the HUD keys to `HudKey`.
 * @example
 * ```ts
 * const { Sprite, HudPart } = componentsFor<"board.cell" | "board.item-wood-1", "energy">();
 * Sprite({ texture: "board.cell" }).value.texture; // "board.cell"
 * HudPart({ key: "energy" }).value.key; // "energy"
 * ```
 */
export function componentsFor<Asset extends string, HudKey extends string = string>(): RendererKit<
  Asset,
  HudKey
> {
  return { sprite, Sprite, NineSlice, Overlay, HudPart };
}
