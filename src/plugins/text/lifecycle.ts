/**
 * @file text plugin — lifecycle: the dependency resolution, the style table read out of the
 * feature descriptions and written again by the dev hot swap, the number formats read out of them
 * too, the four registrations `onStart` opens, and the teardown that closes exactly those.
 */
import { assetsPlugin } from "../assets";
import { clockPlugin } from "../clock";
import { flowPlugin } from "../flow";
import { i18nPlugin } from "../i18n";
import { rendererPlugin } from "../renderer";
import { addDrawer } from "../renderer/sync/asks";
import { timePlugin } from "../time";
import { worldPlugin } from "../world";
import { boldLookOf, builtInStyles, readStyle, Text } from "./components";
import { closeCursor, createTextAdapter, installFonts, noteLabels } from "./display";
import { isTextFormat } from "./format";
import { warnBlurs, warnOutlines } from "./paint";
import {
  createTextFrame,
  createTextSystem,
  dropLayouts,
  forgetText,
  layoutOptionsOf,
  markDirty,
  noteAdded,
  resolveAdded
} from "./resolve";
import type { Deps, KernelSlice, State, TextCtx, TextFormatFunction, TextStyles } from "./types";

/** The owner of the two built-in styles, which no feature can collide with. */
const BUILT_IN = "text";

/** The owner of a style name the dev hot swap added, which no feature registered at start. */
const HOT_SWAP = "hot swap";

/**
 * Resolves the seven dependency APIs with `ctx.require`.
 *
 * @param ctx - Kernel context of the text plugin.
 * @returns The seven dependency APIs.
 */
function resolveDeps(ctx: KernelSlice): Deps {
  return {
    time: ctx.require(timePlugin),
    flow: ctx.require(flowPlugin),
    world: ctx.require(worldPlugin),
    renderer: ctx.require(rendererPlugin),
    assets: ctx.require(assetsPlugin),
    i18n: ctx.require(i18nPlugin),
    clock: ctx.require(clockPlugin)
  };
}

/**
 * Builds the domain context the API, the hooks and the frame step share, with the layout options
 * every layout and draw reads, made here once.
 *
 * @param ctx - Kernel context of the text plugin.
 * @returns The domain context of the text plugin.
 */
export function withDeps(ctx: KernelSlice): TextCtx {
  return { ...ctx, deps: resolveDeps(ctx), layoutOptions: layoutOptionsOf(ctx) };
}

/**
 * Tells whether a feature entry is a style map `text` can read.
 *
 * @param entry - What the feature put under its `textStyles` key.
 * @returns True when it carries a map of styles.
 */
function isStyleMap(entry: unknown): entry is { map: Record<string, object> } {
  return (
    typeof entry === "object" &&
    entry !== null &&
    "kind" in entry &&
    entry.kind === "textStyles" &&
    "map" in entry &&
    typeof entry.map === "object" &&
    entry.map !== null
  );
}

/**
 * Refuses a style name a second feature defines. A built-in name is free: a feature may
 * override it.
 *
 * @param state - The plugin state, its owners so far.
 * @param name - The style name.
 * @param feature - The feature that defines it now.
 * @throws {Error} When another feature defined the name already.
 */
function checkOwner(state: State, name: string, feature: string): void {
  const owner = state.styleOwner.get(name);

  if (owner === undefined || owner === BUILT_IN) return;

  throw new Error(
    `[game] Text style "${name}" is defined by features "${owner}" and "${feature}".\n` +
      "  Keep it in one feature or rename one of them."
  );
}

/**
 * Fills the style table: the two built-ins first, then the styles of every feature in feature
 * order. A feature may override a built-in; two features may not share a name.
 *
 * @param ctx - Domain context of the text plugin.
 * @throws {Error} When two features define the same style name.
 */
function buildStyles(ctx: TextCtx): void {
  // The built-ins first: a feature may override them.
  for (const [name, style] of Object.entries(builtInStyles(ctx.config.fonts))) {
    ctx.state.styles.set(name, style);
    ctx.state.styleOwner.set(name, BUILT_IN);
  }

  // Then every feature in feature order, each style read back from the plain map it carries.
  for (const feature of ctx.deps.flow.features.all()) {
    const entry = feature.description.textStyles;

    if (!isStyleMap(entry)) continue;

    for (const [name, value] of Object.entries(entry.map)) {
      checkOwner(ctx.state, name, feature.name);

      const style = readStyle(name, value);

      if (style === undefined) continue;

      ctx.state.styles.set(name, style);
      ctx.state.styleOwner.set(name, feature.name);
    }
  }
}

/**
 * Builds the bold look of every style that has `boldStyle`, and forgets the looks of styles that
 * are gone and the paints of every look: a hot swap replaces the style objects both are keyed by.
 *
 * @param state - The plugin state, its style table filled.
 */
function buildLooks(state: State): void {
  state.looks.clear();
  state.paints.clear();

  for (const style of state.styles.values()) {
    if (style.boldStyle !== undefined) state.looks.set(style, boldLookOf(style, style.boldStyle));
  }
}

/**
 * Tells whether a feature entry is a format map `text` can read.
 *
 * @param entry - What the feature put under its `textFormats` key.
 * @returns True when it carries a map of formats.
 */
function isFormatMap(entry: unknown): entry is { map: Record<string, unknown> } {
  return (
    typeof entry === "object" &&
    entry !== null &&
    "kind" in entry &&
    entry.kind === "textFormats" &&
    "map" in entry &&
    typeof entry.map === "object" &&
    entry.map !== null
  );
}

/**
 * Tells whether an entry of a format map is a function. What it answers shows only when it runs.
 *
 * @param value - What the feature put under a format name.
 * @returns True for a function.
 */
function isFormatFunction(value: unknown): value is TextFormatFunction {
  return typeof value === "function";
}

/**
 * Refuses one entry of a feature's format map, or hands its function back.
 *
 * @param ctx - Domain context of the text plugin.
 * @param feature - The name of the feature that brought it.
 * @param name - The format name.
 * @param value - What the feature put under that name.
 * @returns The function.
 * @throws {Error} When the name is a built-in format, another feature's, or holds no function.
 */
function checkedFormat(
  ctx: TextCtx,
  feature: string,
  name: string,
  value: unknown
): TextFormatFunction {
  if (isTextFormat(name)) {
    throw new Error(
      `[game] Text format "${name}" of feature "${feature}" is a built-in format.\n` +
        "  Rename it: the engine owns this name."
    );
  }

  const owner = ctx.state.formatOwner.get(name);

  if (owner !== undefined) {
    throw new Error(
      `[game] Text format "${name}" is defined by features "${owner}" and "${feature}".\n` +
        "  Keep it in one feature or rename one of them."
    );
  }

  if (!isFormatFunction(value)) {
    throw new TypeError(
      `[game] Text format "${name}" of feature "${feature}" is not a function.\n` +
        "  Use a function of the value that answers { content, style }."
    );
  }

  return value;
}

/**
 * Fills the format table from every feature, in feature order.
 *
 * @param ctx - Domain context of the text plugin.
 * @throws {Error} When a name is a built-in format, two features define it, or it holds no function.
 */
function buildFormats(ctx: TextCtx): void {
  for (const feature of ctx.deps.flow.features.all()) {
    const entry = feature.description.textFormats;

    if (!isFormatMap(entry)) continue;

    for (const [name, value] of Object.entries(entry.map)) {
      ctx.state.formats.set(name, checkedFormat(ctx, feature.name, name, value));
      ctx.state.formatOwner.set(name, feature.name);
    }
  }
}

/**
 * Collects every font a style can draw with: the two of the config, then the regular, bold,
 * italic and `boldStyle` font of every registered style.
 *
 * @param ctx - Domain context of the text plugin.
 */
function collectFonts(ctx: TextCtx): void {
  ctx.state.fontKeys.add(ctx.config.fonts.body);
  ctx.state.fontKeys.add(ctx.config.fonts.digits);

  for (const style of ctx.state.styles.values()) {
    ctx.state.fontKeys.add(style.font);

    if (style.bold !== undefined) ctx.state.fontKeys.add(style.bold);
    if (style.italic !== undefined) ctx.state.fontKeys.add(style.italic);
    if (style.boldStyle?.font !== undefined) ctx.state.fontKeys.add(style.boldStyle.font);
  }
}

/**
 * Writes the styles of a saved styles file over the table: a known name keeps its owner, a new
 * name is added, and the bold looks are built again. Then the fonts of the new styles are read and
 * the blurs of the new shadows and the new outlines checked against them, the layouts measured
 * with the old styles are dropped, every label is marked and the generation moves, so the next
 * frame lays every label out again and the display adapter builds it again: a label whose own
 * style stood still may draw a span or a bold look that changed.
 *
 * @param ctx - Domain context of the text plugin.
 * @param styles - What `defineTextStyles` returned in the saved module.
 */
export function replaceStyles(ctx: TextCtx, styles: TextStyles): void {
  for (const [name, value] of Object.entries(styles.map)) {
    const style = readStyle(name, value);

    if (style === undefined) continue;

    ctx.state.styles.set(name, style);

    if (!ctx.state.styleOwner.has(name)) ctx.state.styleOwner.set(name, HOT_SWAP);
  }

  // The bold looks of the new styles, and the fonts they name.
  buildLooks(ctx.state);
  collectFonts(ctx);
  installFonts(ctx);
  warnBlurs(ctx);
  warnOutlines(ctx);

  // Throw away what was measured with the old styles, and ask every label again.
  dropLayouts(ctx.state);
  ctx.state.generation += 1;
  markDirty(ctx);
  ctx.deps.time.wake();
}

/**
 * Opens what the plugin owns: the style table, the number formats, the font keys, the layout system, the step after
 * the layout flush, the two world hooks of `Text` and the display adapter. The step is a frame
 * callback of phase `layout`: `world` registered its own in its `onStart`, which runs before this
 * one (`text` depends on `world`), so the step runs after the world's layout phase and its flush,
 * and before phase `sync`. The fonts of a bundle that is already loaded are read at once, because
 * the boot bundle lands before this runs.
 *
 * @param ctx - Kernel context of the text plugin.
 * @throws {Error} When two features define the same style name.
 * @throws {Error} When a number format is refused: see `buildFormats`.
 */
export function startText(ctx: KernelSlice): void {
  const tctx = withDeps(ctx);
  const ecs = tctx.deps.world.ecs;
  const frame = createTextFrame(tctx);

  buildStyles(tctx);
  buildLooks(tctx.state);
  buildFormats(tctx);
  collectFonts(tctx);

  tctx.state.removers.push(
    ecs.system(createTextSystem(tctx, frame)),
    tctx.deps.time.onFrame("layout", () => resolveAdded(tctx, frame)),
    ecs.onAdded(Text, entity => noteAdded(tctx, entity)),
    ecs.onRemoved(Text, entity => {
      forgetText(tctx.state, entity);
    }),
    tctx.deps.renderer.sync.displays.provide(Text, createTextAdapter(tctx)),
    addDrawer(tctx.deps.renderer.sync.textures, note => noteLabels(tctx, note))
  );

  installFonts(tctx);
}

/**
 * Closes what the plugin opened: the system, the step after the layout flush, the two world hooks
 * and the adapter. The Pixi objects the adapter built are the renderer's, and it frees them in its
 * own teardown.
 *
 * @param state - The plugin state, the only thing a teardown context carries.
 */
export function stopText(state: State): void {
  // What onStart opened.
  for (const off of state.removers) off();

  state.removers.length = 0;

  // The tables read at start: styles, looks and their paints, formats and fonts.
  state.styles.clear();
  state.looks.clear();
  state.paints.clear();
  state.styleOwner.clear();
  state.formats.clear();
  state.formatOwner.clear();
  state.fontKeys.clear();
  state.tables.clear();
  state.installed.clear();
  state.pages.clear();
  state.unloaded.clear();

  // What the frames kept about the labels, and the layouts.
  state.seen.clear();
  state.bindTypes.clear();
  state.measured.clear();
  dropLayouts(state);
  state.shown.clear();
  closeCursor(state.cursor);

  // The queues and the warnings.
  state.dirty.clear();
  state.added.length = 0;
  state.rewrite.length = 0;
  state.warned.clear();
  state.laidOut.clear();
}
