/**
 * @file renderer/host — the bitmap text pipe of distance-field (MSDF, SDF) text and the install of the three pieces
 * that draw it in a batch. Pixi 8.22 gives every distance-field label a shader of its own, which makes its graphics
 * context unbatchable: a draw per label. The renderer's pipe, a subclass of Pixi's, hands Pixi no shader
 * (`getSdfShader()` answers `null`), so the context stays batchable, forces it batchable at any length (Pixi's
 * `"auto"` gives up at 50 glyphs, and a context without a shader would then draw the glyph atlas as a plain texture),
 * and keeps the edge of the text's glyphs on its proxy graphics under `SDF`: Pixi's distance at scale 1, measured
 * again only when the font family or size changes. `host/sdf-batcher.ts` packs and draws them. The glyphs of a text
 * painted with a gradient (`SDF_PAINT`) are cut at its stops after Pixi laid them out (F286): a vertex colour runs
 * linearly through a quad, so a quad a stop passes through would lose the colour of the stop. `installSdfText` puts
 * the batcher, this pipe and the routing batch pipe into Pixi's extension registry before `app.init()`, under Pixi's
 * own names. No Pixi prototype and no Pixi instance is patched.
 */
import type { PixiModule } from "../types";
import {
  createSdfBatcher,
  createSdfBatcherPipe,
  SDF,
  SDF_PAINT,
  type SdfGlyphs,
  type SdfPaint,
  STOP_SIZE
} from "./sdf-batcher";

/** Pixi's bitmap text pipe class, the base of the renderer's. */
type BitmapTextPipeClass = PixiModule["BitmapTextPipe"];

/** Pixi's bitmap text pipe, as the renderer's subclasses it. */
type BitmapTextPipe = InstanceType<BitmapTextPipeClass>;

/** A bitmap text, as Pixi's pipe draws it. */
type BitmapText = Parameters<BitmapTextPipe["addRenderable"]>[0];

/** The instructions Pixi's pipe adds a text to. */
type InstructionSet = Parameters<BitmapTextPipe["addRenderable"]>[1];

/** The graphics a text is drawn through, with the edge of its glyphs. */
type TextProxy = ReturnType<BitmapTextPipe["initGpuText"]> & { [SDF]: SdfGlyphs };

/** A bitmap text, and the paint who built it may have given it. */
type PaintedText = BitmapText & { readonly [SDF_PAINT]?: SdfPaint };

/** The instructions a text's glyphs are laid out as: one texture instruction a glyph. */
type Instructions = TextProxy["context"]["instructions"];

/** A glyph as Pixi lays it out: its texture, its box in font px and the transform of its text. */
type GlyphQuad = Extract<Instructions[number], { action: "texture" }>["data"];

/** A Pixi texture. */
type Texture = InstanceType<PixiModule["Texture"]>;

/** A piece of a glyph's texture, from one cut to the next, atlas px below the glyph's top. */
type Piece = { readonly from: number; readonly to: number; readonly texture: Texture };

/** Answers the piece of a glyph's texture from one cut to another, atlas px below the glyph's top. */
type PieceOf = (glyph: Texture, from: number, to: number) => Texture;

/** The layout Pixi's text pipe makes of a text: private in Pixi's types, called for a painted text alone. */
type LayoutPipe = { _updateContext(text: BitmapText, proxy: TextProxy): void };

/** What the glyph edge reads of a text's style. */
type GlyphStyle = { readonly fontFamily: string | string[]; readonly fontSize: number };

/** What the glyph edge reads of a bitmap font in Pixi's cache. */
type DistanceFont = {
  readonly baseRenderedFontSize: number;
  readonly lineHeight: number;
  readonly distanceField?: { readonly type: string; readonly range: number };
};

/** The suffix of a bitmap font's key in Pixi's cache, the one `_updateDistanceField` reads. */
const CACHE_SUFFIX = "-bitmap";

/** Cuts sit on this fraction of an atlas px, so a cut is the same number at every text size. */
const CUT_GRID = 256;

/** A cut nearer than this to the edge of its quad, atlas px, is not made. */
const CUT_EDGE = 0.5;

/**
 * Measures the edge of a text's glyphs and the em box of its line again when its font family or size changed since:
 * Pixi's distance at scale 1 from the font in Pixi's cache, 0 for a font without a distance field or not in the cache.
 * The box is the font size high, in the middle of the font's line, as CSS centres it: it holds for a font that went
 * through `fonts.install`, which puts a glyph at its `yoffset` from the line top.
 *
 * @param pixi - The loaded Pixi module.
 * @param glyphs - The text's glyph record.
 * @param style - The text's style.
 */
function measureGlyphs(pixi: PixiModule, glyphs: SdfGlyphs, style: GlyphStyle): void {
  const family = style.fontFamily;
  const size = style.fontSize;

  // per text update: a family and size that did not change keep the number; a key is made only when they do.
  if (family === glyphs.family && size === glyphs.size) return;

  const key = `${String(family)}${CACHE_SUFFIX}`;
  // `has` first: Pixi's `get` warns about a key it does not hold.
  const font: DistanceFont | undefined = pixi.Cache.has(key) ? pixi.Cache.get(key) : undefined;
  const field = font?.distanceField;

  glyphs.family = family;
  glyphs.size = size;

  if (font === undefined || field === undefined || field.type === "none") {
    glyphs.perScale = 0;

    return;
  }

  // Pixi's formula: the range over the font's scale (`baseRenderedFontSize / fontSize`).
  glyphs.perScale = field.range * (1 / (font.baseRenderedFontSize / size));
  glyphs.height = size;
  glyphs.top = ((font.lineHeight / font.baseRenderedFontSize - 1) * size) / 2;
}

/**
 * Keeps the pieces of the glyph textures cut so far: a cut does not depend on the text's size, so every label that cuts
 * a glyph at the same places shares them. A piece goes with the page of its glyph. Its own function, because lint
 * rule L5 refuses a collection built inside an exported declaration.
 *
 * @param pixi - The loaded Pixi module.
 * @returns The piece of a glyph between two cuts, made the first time it is asked for.
 */
function piecesBy(pixi: PixiModule): PieceOf {
  const known = new WeakMap<Texture, Piece[]>();

  return (glyph, from, to): Texture => {
    let pieces = known.get(glyph);

    if (pieces === undefined) {
      pieces = [];
      known.set(glyph, pieces);
    }

    // per piece of a layout: a handful a glyph, walked by index.
    // eslint-disable-next-line unicorn/no-for-loop -- the indexed walk allocates nothing.
    for (let at = 0; at < pieces.length; at += 1) {
      const piece = pieces[at];

      if (piece !== undefined && piece.from === from && piece.to === to) return piece.texture;
    }

    const { x, y, width } = glyph.frame;
    const texture = new pixi.Texture({
      source: glyph.source,
      frame: new pixi.Rectangle(x, y + from, width, to - from)
    });

    pieces.push({ from, to, texture });

    return texture;
  };
}

/**
 * Cuts one glyph at the stops that pass through it, a stop on the top or the bottom of the em box too: every piece but
 * the last is a new instruction, the glyph's own instruction becomes the last. A glyph turned in its page is left whole
 * (`fonts.install` never makes one).
 *
 * @param pieceOf - The pieces of the glyph textures.
 * @param instructions - The instructions of the text, the new pieces go behind.
 * @param quad - The glyph, as Pixi laid it out.
 * @param glyphs - The glyph record of the text.
 * @param stops - The stops of its paint.
 */
function cutGlyph(
  pieceOf: PieceOf,
  instructions: Instructions,
  quad: GlyphQuad,
  glyphs: SdfGlyphs,
  stops: Float64Array
): void {
  const { image, dx, dy, dw, dh, transform, alpha, style } = quad;

  if (image.rotate !== 0) return;

  let from = 0;

  for (let stop = 0; stop < stops.length; stop += STOP_SIZE) {
    // Where the stop sits, font px below the glyph's top: Pixi's transform takes font px to the text's own space.
    const place = glyphs.top + (stops[stop] ?? 0) * glyphs.height;
    const cut = Math.round(((place - transform.ty) / transform.d - dy) * CUT_GRID) / CUT_GRID;

    if (cut < CUT_EDGE || cut > dh - CUT_EDGE || cut <= from) continue;

    instructions.push({
      action: "texture",
      data: {
        image: pieceOf(image, from, cut),
        dx,
        dy: dy + from,
        dw,
        dh: cut - from,
        transform,
        alpha,
        style
      }
    });
    from = cut;
  }

  if (from === 0) return;

  quad.image = pieceOf(image, from, dh);
  quad.dy = dy + from;
  quad.dh = dh - from;
}

/**
 * Cuts the glyphs of a painted text at the stops of its gradient, after Pixi laid them out and before the graphics
 * context is built from them. A text without a gradient, or in a font without a distance field, keeps its glyphs whole.
 *
 * @param pieceOf - The pieces of the glyph textures.
 * @param instructions - The instructions of the text's graphics context.
 * @param glyphs - The glyph record of the text, measured.
 */
function cutGlyphs(pieceOf: PieceOf, instructions: Instructions, glyphs: SdfGlyphs): void {
  const stops = glyphs.paint?.stops;

  if (stops === undefined || glyphs.perScale === 0) return;

  // The glyphs laid out; the pieces pushed behind them are cut already.
  const laid = instructions.length;

  for (let at = 0; at < laid; at += 1) {
    const instruction = instructions[at];

    if (instruction?.action === "texture") {
      cutGlyph(pieceOf, instructions, instruction.data, glyphs, stops);
    }
  }
}

/**
 * Builds the renderer's bitmap text pipe from the module object, at call time, because Pixi's pipe arrives with the
 * lazily loaded module. It keeps the base's `static extension` object, so the registry files it under the same types
 * and name. Every text's proxy graphics gets a batchable context and its glyph record when Pixi makes it; the record is
 * brought up to date before Pixi adds or updates the text, so the batcher packs the edge of the text's font.
 *
 * @param pixi - The loaded Pixi module.
 * @returns The pipe class.
 */
export function createSdfTextPipe(pixi: PixiModule): BitmapTextPipeClass {
  const pieceOf = piecesBy(pixi);

  /** Pixi's bitmap text pipe, with distance-field text drawn by the renderer's batcher. */
  class SdfTextPipe extends pixi.BitmapTextPipe {
    public static override readonly extension = pixi.BitmapTextPipe.extension;

    /**
     * Makes a text's proxy graphics as Pixi does, batchable at any length, with the edge of its glyphs. Pixi lays the
     * glyphs out here and again in the first `addRenderable`, which finds the text's update flag still set from its
     * construction: the layout made here is the text as it stands, so the flag is cleared, and a text changed later
     * sets it again (F195: the second layout was half the glyph work of every window's first draw). A painted text's
     * paint is copied into the record here, and the glyphs of a gradient are cut once the record is measured.
     *
     * @param text - The text.
     * @returns The proxy.
     */
    public override initGpuText(text: BitmapText): TextProxy {
      const proxy = super.initGpuText(text) as TextProxy;

      // The layout made above is the text as it stands: Pixi's first `addRenderable` must not lay it out again.
      text._didTextUpdate = false;

      // One shape for every proxy: the record's fields are all there from the start, the numbers doubles.
      const glyphs: SdfGlyphs = {
        perScale: Number.NaN,
        family: undefined,
        size: Number.NaN,
        paint: (text as PaintedText)[SDF_PAINT],
        top: Number.NaN,
        height: Number.NaN
      };

      proxy.context.batchMode = "batch";
      proxy[SDF] = glyphs;
      measureGlyphs(pixi, glyphs, text._style);
      cutGlyphs(pieceOf, proxy.context.instructions, glyphs);

      return proxy;
    }

    /**
     * Adds a text to the instructions as Pixi does, its glyph edge measured first and a gradient text whose glyphs
     * changed laid out and cut first.
     *
     * @param text - The text.
     * @param instructionSet - The instructions of its render group.
     */
    public override addRenderable(text: BitmapText, instructionSet: InstructionSet): void {
      const proxy = this.measure(text);

      // per text added to a build: one compare. A changed gradient text is laid out here, as Pixi does, and cut.
      if (proxy?.[SDF].paint?.stops !== undefined && text._didTextUpdate) {
        text._didTextUpdate = false;
        (this as unknown as LayoutPipe)._updateContext(text, proxy);
        cutGlyphs(pieceOf, proxy.context.instructions, proxy[SDF]);
      }

      super.addRenderable(text, instructionSet);
    }

    /**
     * Updates a text as Pixi does, its glyph edge measured first.
     *
     * @param text - The text.
     */
    public override updateRenderable(text: BitmapText): void {
      this.measure(text);
      super.updateRenderable(text);
    }

    /**
     * No shader: Pixi then leaves the text's context without one, and batchable.
     *
     * @returns `null`.
     */
    protected override getSdfShader(): null {
      // eslint-disable-next-line unicorn/no-null -- Pixi's abstract signature answers `SdfShader | null`.
      return null;
    }

    /**
     * Measures the glyph edge of a text Pixi made a proxy for already; a new text's proxy measures its own.
     *
     * @param text - The text.
     * @returns Its proxy, if Pixi made one.
     */
    private measure(text: BitmapText): TextProxy | undefined {
      const proxy = text._gpuData[this._renderer.uid] as TextProxy | undefined;

      if (proxy !== undefined) measureGlyphs(pixi, proxy[SDF], text._style);

      return proxy;
    }
  }

  return SdfTextPipe;
}

/**
 * Installs the three pieces of batched distance-field text in the module's extension registry: the batcher under its
 * own name, and the bitmap text pipe and the batch pipe under Pixi's, on both backends. Every application made
 * afterwards draws distance-field text with them. Every class is built before the registry is touched, so a module
 * without the pieces throws with the registry as it was. The registry is global to the module object, so the remover
 * matters: it swaps Pixi's own pipes back and leaves the batcher, which a pooled element may still name. A counting batch pipe of the monitor, which extends the routing pipe, is
 * installed after this one, in its place.
 *
 * @param pixi - The loaded Pixi module.
 * @returns The remover.
 * @throws {TypeError} When the module has no `Batcher`, `BitmapTextPipe` or `BatcherPipe` to subclass.
 */
export function installSdfText(pixi: PixiModule): () => void {
  const batcher = createSdfBatcher(pixi);
  const textPipe = createSdfTextPipe(pixi);
  const batchPipe = createSdfBatcherPipe(pixi);

  pixi.extensions.remove(pixi.BitmapTextPipe, pixi.BatcherPipe);
  pixi.extensions.add(batcher, textPipe, batchPipe);

  return (): void => {
    // The batcher stays registered: Pixi looks batchers up by name when an instruction set meets one, and pooled
    // elements keep the "moku-sdf" name, so another application on this module still finds it.
    pixi.extensions.remove(textPipe, batchPipe);
    pixi.extensions.add(pixi.BitmapTextPipe, pixi.BatcherPipe);
  };
}
