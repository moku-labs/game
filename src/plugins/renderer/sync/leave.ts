/**
 * @file renderer/sync — the picture of a scene being left (spec 33, slice A2). `scenes` shows a look at the start of a
 * live switch: a veil over the whole canvas that fades in, and a loader that waits for its `afterMs`. Both hang in one
 * container of the engine, last on the stage, so above the root and every layer, overlay and HUD in it; the hit test
 * walks the layers of the root only, so neither takes a hit. The render phase steps the look on the clock: the veil's
 * level, the loader's turn, and a frame asked for while either moves. At the swap the veil fades out, and so does a
 * layer loader that shows, above it, whose layer then waits unseen until the loader's views left it; a ring or a
 * texture goes at once. An abort drops both at once. The objects are made once per application and kept; with no look
 * running a step reads three fields. A look with a transition (spec 36) ends its run at `play`, which `transition.ts`
 * draws from then on; the meetings of the two runs (a show, a land, a drop during a transition) are decided here.
 */
import type { Entity } from "../../world/types";
import type { ShapeValue } from "../components";
import type { PixiContainer } from "../types";
import type { ViewportSize } from "../viewport/types";
import { layerContainer } from "./layers";
import { detach } from "./pools";
import { paintShape } from "./shape-path";
import { placeholderTexture, resolveTexture, trackKey, untrackKey, warnMissing } from "./textures";
import {
  endTransition,
  playableOf,
  startTransition,
  stepTransition,
  stopTransition
} from "./transition";
import type { LeaveLook, LeaveObjects, LeaveParked, LeaveRun, SyncCtx, SyncState } from "./types";

/** Label of the container the look hangs in, last on the stage. */
const TOP_LABEL = "renderer.leave";

/** Clock milliseconds of one turn of the loader. */
const TURN_MS = 1000;

/** A whole turn, in radians. */
const TURN = 2 * Math.PI;

/** The most clock milliseconds `time` counts for one frame (its default `maxDeltaMs`). */
const MAX_DELTA_MS = 50;

/** The frames a parked layer waits beyond the veil's fade-out: the frame `scenes` starts counting in, and its last. */
const SPARE_FRAMES = 2;

/** The engine's ring: three quarters of a white circle 96 u across, 10 u wide, round ends, turned about its centre. */
const RING: Readonly<ShapeValue> = Object.freeze({
  kind: "arc",
  w: 96,
  h: 96,
  fill: 0xff_ff_ff,
  fillAlpha: 0,
  alpha: 1,
  radius: 0,
  stroke: 0xff_ff_ff,
  strokeWidth: 10,
  dash: 0,
  clip: false,
  sweep: 0.75,
  cap: "round"
});

/**
 * Makes the engine's objects of the picture, once per application: the top container with the veil and the frame, and
 * in the frame the holder of a lifted layer, the ring and the spinner. Nothing hangs on the stage yet.
 *
 * @param sctx - Domain context of the sync module.
 * @returns The objects, or `undefined` while nothing draws (inert, a lost device).
 */
function objectsOf(sctx: SyncCtx): LeaveObjects | undefined {
  const leave = sctx.ctx.state.sync.leave;

  // Made once per application: every later look reuses them.
  if (leave.objects !== undefined) return leave.objects;

  const pixi = sctx.deps.host.pixi();

  if (pixi === undefined || sctx.deps.host.stage() === undefined) return undefined;

  // The objects: the top container, the veil, the frame in reference units and the three loaders in it.
  const top = new pixi.Container();
  const veil = new pixi.Sprite(pixi.Texture.WHITE);
  const frame = new pixi.Container();
  const held = new pixi.Container();
  const ring = new pixi.Graphics();
  const spinner = new pixi.Sprite(pixi.Texture.WHITE);

  // Labels for the doors and the tests; the veil grows from its top left corner.
  top.label = TOP_LABEL;
  veil.label = `${TOP_LABEL}.cover`;
  veil.anchor.set(0, 0);
  held.label = `${TOP_LABEL}.layer`;
  ring.label = `${TOP_LABEL}.ring`;
  // Drawn once: a turn writes the rotation only.
  paintShape(ring, RING, RING.stroke);
  ring.pivot.set(RING.w / 2, RING.h / 2);
  spinner.label = `${TOP_LABEL}.texture`;
  spinner.anchor.set(0.5, 0.5);
  // The tree: the veil under the frame, the frame's loaders above it.
  frame.addChild(held);
  frame.addChild(ring);
  frame.addChild(spinner);
  top.addChild(veil);
  top.addChild(frame);
  leave.objects = { top, veil, frame, held, ring, spinner, picture: { shaders: new Map() } };

  return leave.objects;
}

/** The entity the loader's texture key is tracked under: no entity of the world is negative, and no view has it. */
const LOADER_ENTITY: Entity = -1;

/**
 * Forgets the loader's texture key of a look that ends or is replaced (F266).
 *
 * @param state - The sync branch of the plugin state.
 * @param run - The look's run.
 */
function forgetLoaderKey(state: SyncState, run: LeaveRun): void {
  const key = run.look.loader?.texture;

  if (run.texture !== undefined && key !== undefined) untrackKey(state, LOADER_ENTITY, key);
}

/**
 * What the loader of a look draws once due: a game texture, a layer above the veil, or the engine's ring. A texture key
 * no provider answers is warned once and draws the ring.
 *
 * @param sctx - Domain context of the sync module.
 * @param look - The look being shown.
 * @returns The loader's kind, and the texture of a `"texture"` loader.
 */
function loaderOf(sctx: SyncCtx, look: LeaveLook): Pick<LeaveRun, "loader" | "texture"> {
  const loader = look.loader;

  if (loader === undefined) return { loader: "none" };
  if (loader.texture === undefined) return { loader: loader.due === undefined ? "ring" : "layer" };

  const texture = resolveTexture(sctx, loader.texture);

  if (texture !== undefined) return { loader: "texture", texture };

  warnMissing(sctx, loader.texture);

  return { loader: "ring" };
}

/**
 * Puts a layer the look drew above the veil back under the root at alpha 1, at the place of its layer in the layer
 * list as it stands now: the list orders the root's children. A layer that list does not declare is let go. One that
 * no longer hangs above the veil (a layer list took it back, its application was lost) is left where it is.
 *
 * @param sctx - Domain context of the sync module.
 * @param container - The layer's container.
 * @param name - The layer.
 */
function putBack(sctx: SyncCtx, container: PixiContainer, name: string | undefined): void {
  const state = sctx.ctx.state.sync;

  // The fade-out after the swap wrote its alpha: the layer is drawn whole again.
  container.alpha = 1;

  if (container.parent !== state.leave.objects?.held) return;

  const at = state.layerList?.findIndex(spec => spec.name === name) ?? -1;
  const root = state.root;

  // The walks of `shown` and the render passes see the layer where it hangs now.
  state.passesVersion += 1;

  if (root === undefined || at === -1) {
    detach(container);

    return;
  }

  root.addChildAt(container, Math.min(at, root.children.length));
}

/**
 * The frames a loader layer waits at most after the veil's fade-out of `outMs`: `scenes` unmounts the loader once the
 * frame deltas it counts reach `outMs`, and `time` caps a delta at its `maxDeltaMs` (50 by default), so after a run of
 * long frames it counts at least 50 ms a frame; two frames more cover the frame it starts counting in and its last.
 *
 * @param outMs - The veil's fade-out.
 * @returns The frames.
 * @example
 * ```ts
 * parkFrames(300); // 8
 * ```
 */
function parkFrames(outMs: number): number {
  return Math.ceil(outMs / MAX_DELTA_MS) + SPARE_FRAMES;
}

/**
 * Leaves a loader layer waiting where it hangs, at alpha 0, until the loader's views left it, or for `framesLeft`
 * frames at most: one layer at a time, so an older one goes back now.
 *
 * @param sctx - Domain context of the sync module.
 * @param container - The layer's container.
 * @param name - The layer.
 * @param framesLeft - The frames it waits at most.
 */
function park(
  sctx: SyncCtx,
  container: PixiContainer,
  name: string | undefined,
  framesLeft: number
): void {
  const state = sctx.ctx.state.sync;
  const before = state.leave.parked;

  if (before !== undefined && before.container !== container) {
    putBack(sctx, before.container, before.layer);
  }

  container.alpha = 0;
  state.leave.parked = { container, layer: name, framesLeft };
  // The walks of `shown` see its views unseen.
  state.passesVersion += 1;
}

/**
 * Lets the layer a look drew above the veil go. Before the swap, and once no view hangs in it, it goes back under the
 * root (`putBack`). After the swap, while the loader's views still hang in it, it waits above the veil at alpha 0:
 * `scenes` unmounts the loader projection in the first frame `outMs` has passed in, which can come a frame after the
 * veil is gone, and under the root the layer would draw the loader whole in that frame. The step puts it back once
 * its views left, or after a bounded wait (`stepParked`).
 *
 * @param sctx - Domain context of the sync module.
 * @param run - The look whose layer goes.
 * @param outMs - The fade-out the layer waits after: the veil's, or 0 when a transition's picture took its place.
 */
function unlift(sctx: SyncCtx, run: LeaveRun, outMs: number): void {
  const lifted = run.lifted;

  if (lifted === undefined) return;

  delete run.lifted;

  if (run.landed && lifted.children.length > 0) {
    park(sctx, lifted, run.layer, parkFrames(outMs));
  } else {
    putBack(sctx, lifted, run.layer);
  }
}

/**
 * Puts a layer that waits for the loader's views back once they left it, or once it waited its frames: views another
 * owner draws there stay, and are drawn whole again. A frame is asked for while it waits, so the wait ends.
 *
 * @param sctx - Domain context of the sync module.
 * @param parked - The waiting layer.
 */
function stepParked(sctx: SyncCtx, parked: LeaveParked): void {
  // per frame while it waits: one length read and a count.
  if (parked.container.children.length > 0 && parked.framesLeft > 0) {
    parked.framesLeft -= 1;
    sctx.deps.demand.request();

    return;
  }

  delete sctx.ctx.state.sync.leave.parked;
  putBack(sctx, parked.container, parked.layer);
}

/**
 * Takes the look down at once: its layer goes back, its objects leave the stage and are kept for the next look, and the
 * spinner lets the game's texture go. A frame is asked for, so the screen without it is drawn.
 *
 * @param sctx - Domain context of the sync module.
 * @param outMs - The fade-out a layer loader's layer waits after; the veil's when left out.
 */
function takeDown(sctx: SyncCtx, outMs?: number): void {
  const leave = sctx.ctx.state.sync.leave;
  const run = leave.run;

  if (run !== undefined) {
    unlift(sctx, run, outMs ?? run.look.cover?.outMs ?? 0);
    forgetLoaderKey(sctx.ctx.state.sync, run);
  }

  delete leave.run;

  const objects = leave.objects;

  if (objects !== undefined) {
    detach(objects.top);

    const white = placeholderTexture(sctx);

    if (white !== undefined) objects.spinner.texture = white;
  }

  sctx.deps.demand.request();
}

/**
 * Moves the veil's level on the clock: up to 1 over `inMs` before the swap, down to 0 over `outMs` after it.
 *
 * @param run - The running look.
 * @param now - The clock now, ms.
 * @returns True when the level moved: the frame is drawn.
 */
function advance(run: LeaveRun, now: number): boolean {
  const cover = run.look.cover;
  const elapsed = Math.max(0, now - run.steppedAt);
  const before = run.level;

  run.steppedAt = now;

  if (cover === undefined) return false;

  if (run.landed) run.level = cover.outMs > 0 ? Math.max(0, before - elapsed / cover.outMs) : 0;
  else run.level = cover.inMs > 0 ? Math.min(1, before + elapsed / cover.inMs) : 1;

  return run.level !== before;
}

/**
 * Hangs the look last on the stage and over the canvas as it stands: the veil covers the screen, the frame carries the
 * root's transform, so what it holds lands where the scene's reference units do.
 *
 * @param sctx - Domain context of the sync module.
 * @param objects - The engine's objects.
 * @param stage - The stage of the application.
 * @param screen - The canvas in CSS pixels, the stage's own space.
 * @param screen.x - Its left edge.
 * @param screen.y - Its top edge.
 * @param screen.width - Its width.
 * @param screen.height - Its height.
 */
function hang(
  sctx: SyncCtx,
  objects: LeaveObjects,
  stage: PixiContainer,
  screen: { x: number; y: number; width: number; height: number }
): void {
  // Last on the stage: above the root, so above every layer, overlay and HUD in it.
  if (stage.children.at(-1) !== objects.top) stage.addChild(objects.top);

  // The frame a take of `shots` waits for shows no look: the look shows from the next frame, on its own clock.
  objects.top.visible = sctx.ctx.state.shots.wanted.length === 0;
  // The white texture is 1 x 1: its scale is its size.
  objects.veil.position.set(screen.x, screen.y);
  objects.veil.scale.set(screen.width, screen.height);
  sctx.deps.viewport.apply(objects.frame);
}

/**
 * Asks a `"layer"` loader's `due`, once, the first frame it is due: what it draws is made now, and it answers the
 * layer that holds it. No layer, or a throw (logged), draws the ring instead.
 *
 * @param sctx - Domain context of the sync module.
 * @param run - The running look, its loader due.
 */
function ask(sctx: SyncCtx, run: LeaveRun): void {
  run.asked = true;

  let layer: string | undefined;

  try {
    layer = run.look.loader?.due?.();
  } catch (error) {
    sctx.ctx.log.error("renderer: the loader of a scene being left threw", { error });
  }

  if (layer === undefined) run.loader = "ring";
  else run.layer = layer;
}

/**
 * Writes the veil of a running look: its colour, and its alpha at the level it stands at; hidden for a look without one.
 *
 * @param objects - The engine's objects.
 * @param run - The running look.
 */
function paintVeil(objects: LeaveObjects, run: LeaveRun): void {
  const cover = run.look.cover;

  objects.veil.visible = cover !== undefined;

  if (cover === undefined) return;

  objects.veil.tint = cover.color;
  objects.veil.alpha = cover.alpha * run.level;
}

/**
 * Keeps the layer of a shown `"layer"` loader in the holder above the veil, until the end of the fade-out after the
 * swap: the container lifted stays the look's, also when the next scene's layer list takes it back under the root or
 * does not declare it. After the swap its alpha is the veil's level. A layer the last loader left waiting is this
 * look's again, drawn whole. A layer the scene does not declare draws nothing.
 *
 * @param sctx - Domain context of the sync module.
 * @param objects - The engine's objects.
 * @param run - The running look, its loader shown.
 */
function lift(sctx: SyncCtx, objects: LeaveObjects, run: LeaveRun): void {
  const state = sctx.ctx.state.sync;
  const container =
    run.lifted ?? (run.layer === undefined ? undefined : layerContainer(state, run.layer));

  if (container === undefined) return;

  run.lifted = container;

  if (state.leave.parked?.container === container) {
    delete state.leave.parked;
    container.alpha = 1;
    state.passesVersion += 1;
  }

  if (container.parent !== objects.held) {
    objects.held.addChild(container);
    // The walks of `shown` and the render passes see the layer where it hangs now.
    state.passesVersion += 1;
  }

  // per frame of the fade-out: the loader fades with the veil, from whole at the swap to nothing.
  if (run.landed) container.alpha = run.landedLevel > 0 ? run.level / run.landedLevel : 0;
}

/**
 * Turns the ring or the spinner at the centre of the frame: one turn a second from the switch start.
 *
 * @param objects - The engine's objects.
 * @param run - The running look, its loader shown.
 * @param now - The clock now, ms.
 * @param size - The frame in reference units.
 */
function turn(
  objects: LeaveObjects,
  run: LeaveRun,
  now: number,
  size: Readonly<ViewportSize>
): void {
  const angle = (((now - run.startedAt) % TURN_MS) / TURN_MS) * TURN;
  const turned = run.loader === "ring" ? objects.ring : objects.spinner;

  if (run.texture !== undefined && objects.spinner.texture !== run.texture) {
    objects.spinner.texture = run.texture;
  }

  turned.position.set(size.width / 2, size.height / 2);
  turned.rotation = angle;
}

/**
 * Whether the loader of a running look shows in this frame: from `afterMs` after the switch start until the swap. After
 * the swap a layer loader that showed shows on, fading out with the veil; a ring, a texture, or a loader not due yet,
 * shows no more.
 *
 * @param run - The running look.
 * @param now - The clock now, ms.
 * @returns True while it shows.
 */
function loaderShown(run: LeaveRun, now: number): boolean {
  if (run.landed) return run.shown && run.loader === "layer";

  return run.loader !== "none" && now - run.startedAt >= (run.look.loader?.afterMs ?? 0);
}

/**
 * Shows the loader once the switch took `afterMs`, until the swap: a layer loader asks its `due` then and lifts the
 * layer it answers above the veil, where it stays and fades out with the veil after the swap; a ring or a texture
 * turns until the swap. A loader that comes or goes moves the walks of `shown`, so the loops of a lifted layer's views
 * run while it shows.
 *
 * @param sctx - Domain context of the sync module.
 * @param objects - The engine's objects.
 * @param run - The running look.
 * @param now - The clock now, ms.
 * @returns True when the loader came, went or turns in this frame: the frame is drawn.
 */
function paintLoader(sctx: SyncCtx, objects: LeaveObjects, run: LeaveRun, now: number): boolean {
  const shown = loaderShown(run, now);
  const due = shown && run.loader === "layer";

  // A layer loader asks for its layer once, the first frame it is due, and lifts it from then on.
  if (due && !run.asked) ask(sctx, run);
  if (due) lift(sctx, objects, run);

  const toggled = shown !== run.shown;

  if (toggled) {
    run.shown = shown;
    sctx.ctx.state.sync.passesVersion += 1;
  }

  // `ask` may have turned the layer loader into the ring.
  const isLayer = shown && run.loader === "layer";

  objects.held.visible = isLayer;
  objects.ring.visible = shown && run.loader === "ring";
  objects.spinner.visible = shown && run.loader === "texture";

  if (!shown || isLayer) return toggled;

  turn(objects, run, now, sctx.deps.viewport.size());

  return true;
}

/**
 * Shows a look from now, in place of one that runs: the veil fades in from where it stands (0, or the level of a veil
 * still fading out after the last swap), the loader waits for its `afterMs`. A layer the last loader faded out with
 * waits unseen for its views to leave. A transition still playing ends at once, its picture freed, so the new look's
 * own picture is the screen as it stands; with reduced motion on, a transition cut then is dropped. Inert, nothing is
 * kept.
 *
 * @param sctx - Domain context of the sync module.
 * @param look - The veil, the loader and the transition, resolved.
 */
export function showLeave(sctx: SyncCtx, look: LeaveLook): void {
  const state = sctx.ctx.state.sync;

  if (state.root === undefined) return;

  endTransition(sctx);

  const before = state.leave.run;

  if (before !== undefined) {
    unlift(sctx, before, before.look.cover?.outMs ?? 0);
    forgetLoaderKey(state, before);
  }

  const now = sctx.ctx.deps.clock.now();
  const level = before?.look.cover === undefined ? 0 : before.level;
  const loader = loaderOf(sctx, look);

  // No view draws the loader's texture: `used` counts it under an entity of its own while the look runs (F266).
  if (loader.texture !== undefined && look.loader?.texture !== undefined) {
    trackKey(state, LOADER_ENTITY, look.loader.texture);
  }

  state.leave.run = {
    look,
    startedAt: now,
    steppedAt: now,
    level,
    landed: false,
    landedLevel: 1,
    asked: false,
    shown: false,
    transition: playableOf(state.leave, look.transition),
    ...loader
  };
  sctx.deps.demand.request();
}

/**
 * The swap came: the veil fades out over its `outMs` from where it stands, and a layer loader that shows stays above
 * it and fades with it, its layer waiting unseen at the end until the loader's views left it; a ring or a texture goes
 * at once. A look without a veil, or with `outMs: 0`, is taken down at once, a layer loader's layer waiting the same.
 * A picture asked for and not played is freed; a transition playing goes on. Nothing runs, or the swap was told
 * already: nothing happens.
 *
 * @param sctx - Domain context of the sync module.
 */
export function landLeave(sctx: SyncCtx): void {
  const leave = sctx.ctx.state.sync.leave;

  if (leave.playing !== undefined && leave.playing.capture !== "playing") endTransition(sctx);

  const run = leave.run;

  if (run === undefined || run.landed) return;

  // A layer loader that shows stays lifted: the step fades it with the veil, the take-down leaves it waiting.
  run.landed = true;
  run.landedLevel = run.level;

  const cover = run.look.cover;

  if (cover === undefined || cover.outMs <= 0) {
    takeDown(sctx);

    return;
  }

  // The fade-out counts from the swap.
  run.steppedAt = sctx.ctx.deps.clock.now();
  sctx.deps.demand.request();
}

/**
 * The switch ended without a swap: the veil and the loader go at once, a lifted layer back under the root, and a
 * transition's picture, asked for or playing, is freed. Nothing runs: nothing happens.
 *
 * @param sctx - Domain context of the sync module.
 */
export function dropLeave(sctx: SyncCtx): void {
  endTransition(sctx);

  if (sctx.ctx.state.sync.leave.run === undefined) return;

  takeDown(sctx);
}

/**
 * The swap came with the picture taken: the transition plays from now. The veil, a ring or a texture loader leave at
 * once (they are in the picture), a layer loader's layer waits unseen for its views to leave as after `outMs: 0`, and
 * the look's run ends, so a `land` after it changes nothing. No picture taken: nothing happens.
 *
 * @param sctx - Domain context of the sync module.
 */
export function playLeave(sctx: SyncCtx): void {
  const leave = sctx.ctx.state.sync.leave;
  const playing = leave.playing;

  if (playing?.capture !== "taken") return;

  const run = leave.run;

  if (run !== undefined) {
    run.landed = true;
    run.landedLevel = run.level;
    takeDown(sctx, 0);
  }

  startTransition(sctx, playing);
}

/**
 * The look of this frame, before the decision: the veil's level from the clock, the loader once due, both placed over
 * the canvas as it stands, and a frame asked for while either moves. A look whose veil faded out after the swap is
 * taken down, a layer loader fading with it left waiting; a waiting layer whose views left goes back; a transition
 * that plays draws its frame (`stepTransition`). Three field reads and no allocation while no look runs, none during a
 * fade or a wait either; a lost device leaves the look waiting for the restore, which makes its objects again.
 *
 * @param sctx - Domain context of the sync module.
 */
export function stepLeave(sctx: SyncCtx): void {
  const leave = sctx.ctx.state.sync.leave;
  const run = leave.run;
  const playing = leave.playing;

  // per frame: no switch runs, no transition plays and no layer waits, three field reads.
  if (leave.parked !== undefined) stepParked(sctx, leave.parked);
  if (run === undefined && playing === undefined) return;

  const objects = objectsOf(sctx);
  const stage = sctx.deps.host.stage();
  const screen = sctx.deps.host.screen();

  if (objects === undefined || stage === undefined || screen === undefined) return;
  if (playing?.capture === "playing") stepTransition(sctx, objects, stage, screen, playing);
  if (run === undefined) return;

  const now = sctx.ctx.deps.clock.now();
  const moved = advance(run, now);

  if (run.landed && run.level <= 0) {
    takeDown(sctx);

    return;
  }

  hang(sctx, objects, stage, screen);
  paintVeil(objects, run);

  const loading = paintLoader(sctx, objects, run, now);

  if (moved || loading) sctx.deps.demand.request();
}

/**
 * Forgets the objects of a lost application: they go with its stage, and so does a layer lifted above the veil or
 * waiting there, and a transition's picture, whose transition ends. The running look stays: the step makes its
 * objects again on the restored device.
 *
 * @param state - The sync branch of the plugin state.
 */
export function forgetLeave(state: SyncState): void {
  // The picture went with the device: the transition ends, the new scene stays.
  delete state.leave.playing;
  delete state.leave.objects;
  delete state.leave.parked;

  if (state.leave.run !== undefined) delete state.leave.run.lifted;
}

/**
 * Drops the look and frees the engine's objects when the plugin stops, a transition's picture and what draws it first.
 * A lifted or waiting layer is the layer table's and the spinner's texture is the game's: neither is freed with them.
 *
 * @param state - The sync branch of the plugin state.
 */
export function stopLeave(state: SyncState): void {
  const objects = state.leave.objects;

  stopTransition(state);
  delete state.leave.run;
  delete state.leave.objects;
  delete state.leave.parked;

  if (objects === undefined) return;

  objects.held.removeChildren();
  objects.top.destroy({ children: true });
}
