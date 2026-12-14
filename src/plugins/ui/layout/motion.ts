/**
 * @file ui/layout — `Box` plus the transform styles as the rest pose. Before every hook the rest
 * is written through `world.projection.setRest`, and the hook plays on the `ViewHandle` the
 * projection hands out for a ui-owned entity. Nothing but a track writes the pose between hooks.
 */

import type { Hint } from "../../flow/types";
import {
  NineSlice,
  Shape,
  Sprite,
  Transform,
  type TransformValue
} from "../../renderer/components";
import type { Point } from "../../renderer/types";
import { Text } from "../../text/components";
import { asError } from "../../time/error";
import type {
  Motion,
  MotionHandle,
  NumericFields,
  RestOptions,
  TweenOptions,
  ViewHandle
} from "../../world/projection/types";
import type { ComponentType } from "../../world/types";
import { UI_OWNER } from "../components";
import type { Element, PosedEnter, PoseWrite } from "../jsx/types";
import type { Origin, ResolvedStyle } from "../styles/types";
import type { UiCtx } from "../types";
import { CONTENT, fieldsLeftAlone, keptRestValue, samePose, visualOf } from "../visual";
import type { MotionSpan, Rect } from "./types";

/**
 * The local point an element turns and scales around, from the `origin` of its style.
 *
 * @param origin - What the style wrote; the centre when it wrote nothing.
 * @param width - The width of the box.
 * @param height - The height of the box.
 * @returns The pivot in the element's own units.
 * @example
 * ```ts
 * pivotOf("top", 200, 80); // { x: 100, y: 0 }
 * ```
 */
function pivotOf(origin: Origin | undefined, width: number, height: number): Point {
  if (origin === undefined || origin === "center") return { x: width / 2, y: height / 2 };
  if (origin === "top") return { x: width / 2, y: 0 };
  if (origin === "topLeft") return { x: 0, y: 0 };

  return { x: origin.x * width, y: origin.y * height };
}

/**
 * The rest pose of the `Transform` of an element. The pivot is the origin of the style on the
 * box; the position is where the pivot lands, chosen so the unscaled element sits on its rect,
 * relative to its parent. The offsets, the scale and the rotation of the style come on top: the
 * element turns around its pivot. A fitted element is scaled by its fit about the centre of its
 * box, so its centre stays where the solve put it.
 *
 * @param rect - The rect of the element in root coordinates.
 * @param parent - The rect of its parent, or nothing for a root element.
 * @param style - The resolved style, for `origin`, `offsetX`, `offsetY`, `scale`, `scaleX`, `scaleY` and `rotation`.
 * @param fit - The element's own fit scale, 1 without `fit: "contain"`.
 * @returns The rest transform.
 * @example
 * ```ts
 * restTransform({ x: 40, y: 80, w: 10, h: 10 }, undefined);
 * // { x: 45, y: 85, rotation: 0, scale: 1, pivot: { x: 5, y: 5 } }
 * restTransform({ x: 0, y: 0, w: 200, h: 80 }, undefined, { rotation: -0.026, origin: "top" });
 * // { x: 100, y: 0, rotation: -0.026, scale: 1, pivot: { x: 100, y: 0 } }
 * restTransform({ x: 0, y: 0, w: 200, h: 80 }, undefined, { scaleX: 0.5, origin: "topLeft" });
 * // { x: 0, y: 0, rotation: 0, scale: 1, scaleX: 0.5, pivot: { x: 0, y: 0 } }
 * ```
 */
export function restTransform(
  rect: Rect,
  parent: Rect | undefined,
  style: ResolvedStyle = {},
  fit = 1
): TransformValue {
  const pivot = pivotOf(style.origin, rect.w, rect.h);
  const centre = { x: rect.w / 2, y: rect.h / 2 };
  const local = { x: rect.x - (parent?.x ?? 0), y: rect.y - (parent?.y ?? 0) };

  const rest: TransformValue = {
    x: local.x + centre.x + fit * (pivot.x + (style.offsetX ?? 0) - centre.x),
    y: local.y + centre.y + fit * (pivot.y + (style.offsetY ?? 0) - centre.y),
    rotation: style.rotation ?? 0,
    scale: fit * (style.scale ?? 1),
    pivot
  };

  // A per-axis factor is the style's alone (`fit` is folded into `scale`); a style without one writes no key, and a
  // plain element's pose keeps the shape it always had.
  if (style.scaleX !== undefined) rest.scaleX = style.scaleX;
  if (style.scaleY !== undefined) rest.scaleY = style.scaleY;

  return rest;
}

/**
 * Writes the rest pose `restTransform` builds into a kept record, building nothing. A style without a per-axis factor
 * writes 1 there, which `samePose` reads as the factor a pose without the key has.
 *
 * @param out - The record written: the layout's scratch.
 * @param rect - The rect of the element in root coordinates.
 * @param parent - The rect of its parent, or nothing for a root element.
 * @param style - The resolved style.
 * @param fit - The element's own fit scale.
 * @returns `out`.
 */
function restInto(
  out: TransformValue & { scaleX: number; scaleY: number },
  rect: Rect,
  parent: Rect | undefined,
  style: ResolvedStyle,
  fit: number
): TransformValue {
  const origin = style.origin;
  const pivot = out.pivot;

  // `pivotOf`, inline.
  switch (origin) {
    case undefined:
    case "center": {
      pivot.x = rect.w / 2;
      pivot.y = rect.h / 2;
      break;
    }
    case "top": {
      pivot.x = rect.w / 2;
      pivot.y = 0;
      break;
    }
    case "topLeft": {
      pivot.x = 0;
      pivot.y = 0;
      break;
    }
    default: {
      pivot.x = origin.x * rect.w;
      pivot.y = origin.y * rect.h;
    }
  }

  const centreX = rect.w / 2;
  const centreY = rect.h / 2;

  out.x = rect.x - (parent?.x ?? 0) + centreX + fit * (pivot.x + (style.offsetX ?? 0) - centreX);
  out.y = rect.y - (parent?.y ?? 0) + centreY + fit * (pivot.y + (style.offsetY ?? 0) - centreY);
  out.rotation = style.rotation ?? 0;
  out.scale = fit * (style.scale ?? 1);
  out.scaleX = style.scaleX ?? 1;
  out.scaleY = style.scaleY ?? 1;

  return out;
}

/**
 * Writes a pose that `restInto` read into the element's own rest record, when the record has the per-axis factors the
 * style writes, so no key comes or goes. The pivot is no number a track writes: the world and the entity's `Transform`
 * hold it as it is, so a pivot that moved is a new point and one that stands is kept; a point is never written again.
 *
 * @param target - The element's rest record, never handed to a hook.
 * @param standing - The pose `restInto` read.
 * @param style - The resolved style, which says whether the pose has `scaleX` and `scaleY`.
 * @returns `target`, written; `undefined` when its keys are not the ones the pose needs.
 */
function poseOnto(
  target: TransformValue,
  standing: Readonly<TransformValue>,
  style: ResolvedStyle
): TransformValue | undefined {
  if ("scaleX" in target !== (style.scaleX !== undefined)) return undefined;
  if ("scaleY" in target !== (style.scaleY !== undefined)) return undefined;

  // A field is written only when it moved: a number written into a field that holds any value is a new box.
  if (target.x !== standing.x) target.x = standing.x;
  if (target.y !== standing.y) target.y = standing.y;
  if (target.rotation !== standing.rotation) target.rotation = standing.rotation;
  if (target.scale !== standing.scale) target.scale = standing.scale;
  if (style.scaleX !== undefined && target.scaleX !== style.scaleX) target.scaleX = style.scaleX;
  if (style.scaleY !== undefined && target.scaleY !== style.scaleY) target.scaleY = style.scaleY;

  const pivot = standing.pivot;

  if (target.pivot.x !== pivot.x || target.pivot.y !== pivot.y) target.pivot = pointAt(pivot);

  return target;
}

/**
 * The point a pivot that moved becomes: the one the last recorded rest holds when it stands there, else a new one. A
 * point is never written again, so the commit of a restyle and the repose after it share the point it made (F244 В).
 *
 * @param pivot - Where the pivot stands now: the layout's scratch.
 * @returns A point no one writes.
 */
function pointAt(pivot: Readonly<Point>): Point {
  const recorded = RECORDED.pivot;

  return recorded.x === pivot.x && recorded.y === pivot.y ? recorded : { x: pivot.x, y: pivot.y };
}

/** The rest pose `writeRest` hands `setRest`, which copies its fields: one record, written per call. */
const RECORDED: TransformValue = { x: 0, y: 0, rotation: 0, scale: 1, pivot: { x: 0, y: 0 } };

/**
 * The rest pose `setRest` records for an element, the one `restTransform` builds: written into one kept record for a
 * style without per-axis factors, its pivot the element's own while it stands (`setRest` keeps the point as it is);
 * built new for a style with them, which names more keys.
 *
 * @param ctx - Domain context of the ui plugin.
 * @param element - The element that entered or moved.
 * @param parent - The rect of its parent, or nothing.
 * @returns The pose, read by the call it is passed to.
 */
function recordedRest(ctx: UiCtx, element: Element, parent: Rect | undefined): TransformValue {
  const style = element.style;

  if (style.scaleX !== undefined || style.scaleY !== undefined) {
    return restTransform(element.rect, parent, style, element.fit);
  }

  const standing = restInto(ctx.state.layout.pose, element.rect, parent, style, element.fit);
  const own = element.rest.pivot;
  const pivot = standing.pivot;

  // A field is written only when it moved (`poseOnto`).
  if (RECORDED.x !== standing.x) RECORDED.x = standing.x;
  if (RECORDED.y !== standing.y) RECORDED.y = standing.y;
  if (RECORDED.rotation !== standing.rotation) RECORDED.rotation = standing.rotation;
  if (RECORDED.scale !== standing.scale) RECORDED.scale = standing.scale;
  RECORDED.pivot = own.x === pivot.x && own.y === pivot.y ? own : pointAt(pivot);

  return RECORDED;
}

/**
 * Records the rest pose of one element before a hook runs: the transform from `Box` and the
 * style, and the visual the element is actually drawn with. The content of a scroll records no
 * rest `Transform`: the scroll step owns its pose, and the world brings an element back to every
 * rest it holds after a restore.
 *
 * @param ctx - Domain context of the ui plugin.
 * @param element - The element that entered or moved.
 * @param parent - The rect of its parent, or nothing.
 */
export function writeRest(ctx: UiCtx, element: Element, parent: Rect | undefined): void {
  const projection = ctx.deps.world.projection;

  if (element.type !== CONTENT) {
    projection.setRest(element.entity, Transform, recordedRest(ctx, element, parent));
  }

  // The visual the element is drawn with; a self-sized image keeps the size its game wrote (F111).
  const [visual] = visualOf(element);

  if (visual === undefined || visual.value === true) return;

  const type = visual.type as ComponentType<object>;
  const left = fieldsLeftAlone(element, type, type.owned);
  const current = left.length === 0 ? undefined : ctx.deps.world.ecs.get(element.entity, type);

  projection.setRest(
    element.entity,
    type,
    keptRestValue(ctx.state.layout.restValues, type.componentName, current, visual.value, left)
  );
}

/**
 * Tells whether an element waits for the swap of a scene `world` builds aside (spec 31), or for the
 * open of a window held warm (spec 33 B+D): it has not entered, and it or its root belongs to the
 * build or to the held view. An element a held root makes while no warm work runs is not marked
 * by `world`; its root is. Its hooks wait for its enter at the swap; a change before it plays no
 * motion and is written at once, so the enter starts from where it stands. A live element that has
 * not entered is held too: it was never drawn. The open frame of a warm window opened on another item
 * than the one it was built for moves elements of the held root once `world` holds it no more, and
 * they stand where a cold open stands, with no `change` motion (F220).
 *
 * @param ctx - Domain context of the ui plugin.
 * @param element - The element a hook would play on.
 * @returns True while its motions are held.
 */
export function isHeld(ctx: UiCtx, element: Element): boolean {
  if (element.entered) return false;
  if (element.live) return true;

  const projection = ctx.deps.world.projection;

  return projection.isBuilding(element.entity) || projection.isBuilding(element.root);
}

/**
 * Asks the projection for the handle of a ui-owned entity. A foreign owner is an error in the
 * log and the caller writes the value directly.
 *
 * @param ctx - Domain context of the ui plugin.
 * @param element - The element the hook runs on.
 * @returns The handle, or `undefined`.
 */
export function handleOf(ctx: UiCtx, element: Element): ViewHandle<unknown> | undefined {
  const handle = ctx.deps.world.projection.viewOf(element.entity, UI_OWNER);

  if (handle === undefined) {
    ctx.log.error("ui:no-view-handle", { entity: element.entity, key: element.key });
  }

  return handle;
}

/**
 * Notes one track a hook started, when it is finite, timed and ends later than the ones noted before. A track whose
 * length is left to the world's `settleMs` is not noted.
 *
 * @param span - The span being measured.
 * @param options - The options the hook gave the track.
 */
function noteTrack(span: MotionSpan, options: TweenOptions | RestOptions | undefined): void {
  const ms = options?.ms;

  if (options === undefined || ms === undefined || !Number.isFinite(ms) || ms <= 0) return;

  const repeat = "repeat" in options ? options.repeat : undefined;

  if (repeat === "forever") return;

  const length = ms * (1 + (repeat ?? 0));
  const delayMs = options.delayMs ?? 0;

  if (delayMs + length <= span.end) return;

  span.end = delayMs + length;
  span.ms = length;
  span.delayMs = delayMs;
  span.ease = options.ease;
  span.reduced = options.reduced;
}

/** What a watched hook did: whether one of its tracks repeats forever. */
type Watch = { forever: boolean };

/**
 * Tells whether a component is the visual of an element: the one whose rect fields a quiet move lands. Pure.
 *
 * @param component - The component a hook's track writes.
 * @returns True for a `Sprite`, a `NineSlice`, a `Shape` or a `Text`.
 * @example
 * ```ts
 * isVisual(Shape); // true
 * isVisual(Transform); // false
 * ```
 */
function isVisual(component: ComponentType<object>): boolean {
  const type: unknown = component;

  return type === Shape || type === Sprite || type === NineSlice || type === Text;
}

/**
 * Tells whether the target of a track holds a field of the visual's rect, the fields a moved write lands: a size, a
 * wrapped text's box, an image's alpha. Pure.
 *
 * @param component - The visual the track writes.
 * @param to - The target of a tween.
 * @returns True when one of its fields is a rect field.
 * @example
 * holdsRect(Shape, { radius: 8 }); // false
 */
function holdsRect(component: ComponentType<object>, to: object): boolean {
  for (const field in to) {
    switch (field) {
      case "w":
      case "h":
      case "width":
      case "height":
      case "box": {
        return true;
      }
      case "alpha": {
        if (component === Sprite) return true;
      }
    }
  }

  return false;
}

/**
 * Notes a track a hook just started on the rect fields of the element's visual (F-FOLLOW-QUIET-ENTER). A finite
 * absolute one aims them at the rest of its start: the next move takes them from it while it runs
 * (`element.landing`). One that repeats forever holds them for good (`element.holding`): no move takes from it while
 * it runs. A track of no rect field, an additive one or one of another component is not noted.
 *
 * @param element - The element the hook plays on.
 * @param component - The component of the track.
 * @param to - The target of a tween, or nothing for a `toRest`, whose rest holds every field.
 * @param motion - The handle of the track.
 * @param endless - True when the track repeats forever.
 */
function noteLanding(
  element: Element,
  component: ComponentType<object>,
  to: object | undefined,
  motion: MotionHandle,
  endless: boolean
): void {
  if (!isVisual(component)) return;
  if (to !== undefined && !holdsRect(component, to)) return;

  if (endless) element.holding = motion;
  else element.landing = motion;
}

/**
 * The view handle of a watched hook: every call goes to the real handle; `tween` notes whether its track repeats
 * forever, and with a span `tween` and `toRest` note their track for the level of an overlay. A track of the
 * element's visual's rect is noted for the next move (`noteLanding`).
 *
 * @param handle - The real handle.
 * @param span - The span being measured, or nothing.
 * @param watch - Where a track that repeats forever is noted.
 * @param element - The element the hook plays on.
 * @returns The watching handle.
 */
function watched(
  handle: ViewHandle<unknown>,
  span: MotionSpan | undefined,
  watch: Watch,
  element: Element
): ViewHandle<unknown> {
  return {
    entity: handle.entity,
    key: handle.key,
    get: <Value extends object>(component: ComponentType<Value>) => handle.get(component),
    rest: <Value extends object>(component: ComponentType<Value>) => handle.rest(component),
    set: <Value extends object>(component: ComponentType<Value>, patch: Partial<Value>) =>
      handle.set(component, patch),
    tween: <Value extends object>(
      component: ComponentType<Value>,
      to: Partial<NumericFields<Value>>,
      options: TweenOptions
    ) => {
      const forever = options.repeat === "forever";

      if (forever) watch.forever = true;
      if (span !== undefined) noteTrack(span, options);

      const motion = handle.tween(component, to, options);

      if (options.additive !== true) noteLanding(element, component, to, motion, forever);

      return motion;
    },
    toRest: <Value extends object>(component: ComponentType<Value>, options?: RestOptions) => {
      if (span !== undefined) noteTrack(span, options);

      const motion = handle.toRest(component, options);

      noteLanding(element, component, undefined, motion, false);

      return motion;
    },
    all: (handles: readonly Motion[]) => handle.all(handles),
    peer: (key: string) => handle.peer(key)
  };
}

/**
 * A handle that keeps what an enter hook read and wrote: the components it read with `get`, the
 * components it wrote, and every `set` with the values it wrote over. Everything goes on to the
 * real handle.
 *
 * @param handle - The handle the hook plays on.
 * @param posed - Where it is kept.
 * @returns The recording handle.
 */
function recording(handle: ViewHandle<unknown>, posed: PosedEnter): ViewHandle<unknown> {
  const wrote = (component: ComponentType<object>): void => {
    if (!posed.written.includes(component.componentName))
      posed.written.push(component.componentName);
  };

  return {
    entity: handle.entity,
    key: handle.key,
    get: <Value extends object>(component: ComponentType<Value>) => {
      const known = posed.reads.some(read => read.component === (component as unknown));

      if (!known) posed.reads.push({ component: asAnyComponent(component), seen: {} });

      return handle.get(component);
    },
    rest: <Value extends object>(component: ComponentType<Value>) => handle.rest(component),
    set: <Value extends object>(component: ComponentType<Value>, patch: Partial<Value>) => {
      wrote(component);
      keepWrite(posed, asAnyComponent(component), patch, handle.get(component));
      handle.set(component, patch);
    },
    tween: <Value extends object>(
      component: ComponentType<Value>,
      to: Partial<NumericFields<Value>>,
      options: TweenOptions
    ) => {
      wrote(component);

      return handle.tween(component, to, options);
    },
    toRest: <Value extends object>(component: ComponentType<Value>, options?: RestOptions) => {
      wrote(component);

      return handle.toRest(component, options);
    },
    all: (handles: readonly Motion[]) => handle.all(handles),
    peer: (key: string) => handle.peer(key)
  };
}

/**
 * Keeps one `set` of an enter hook with the values its fields had before it. A component the
 * entity does not carry yet has nothing to go back to: a replay writes it again.
 *
 * @param posed - Where the write is kept.
 * @param component - The component the hook wrote.
 * @param patch - The fields it wrote.
 * @param current - The component's value before the write, if the entity carries it.
 */
function keepWrite(
  posed: PosedEnter,
  component: ComponentType<Record<string, unknown>>,
  patch: object,
  current: object | undefined
): void {
  if (current === undefined) return;

  const wrote: Record<string, unknown> = { ...patch };
  const was = current as Readonly<Record<string, unknown>>;
  const before: Record<string, unknown> = {};

  for (const field of Object.keys(wrote)) before[field] = was[field];
  posed.writes.push({ component, wrote, before });
}

/**
 * A component type as the record of an enter play keeps it.
 *
 * @param component - The component type a hook used.
 * @returns The same type, read as a record of fields.
 */
function asAnyComponent<Value extends object>(
  component: ComponentType<Value>
): ComponentType<Record<string, unknown>> {
  return component as unknown as ComponentType<Record<string, unknown>>;
}

/**
 * Plays the enter hook of an element at its `Box`, before the game's systems of phase `sync` see
 * the element, so they see its start pose (F49). What the hook read and wrote is kept on the
 * element: `enterPosed` plays it again in `ui.enter` when a game system changed a component it
 * read (F48), and keeps this play otherwise.
 *
 * @param ctx - Domain context of the ui plugin.
 * @param element - The element whose `Box` was just attached.
 * @param span - Notes the longest finite track the hook starts, for the level of an overlay.
 */
export function poseEnter(ctx: UiCtx, element: Element, span?: MotionSpan): void {
  const hook = element.motion?.enter;

  if (hook === undefined) return;

  const posed: PosedEnter = { motion: undefined, reads: [], written: [], writes: [], span };

  // The hook plays as it would in `ui.enter`, through a handle that notes what it read and wrote.
  posed.motion = play(
    ctx,
    element,
    view => hook(recording(view, posed), element.node, undefined, element.cause),
    span
  );
  element.posed = posed;

  // What a game system may change before `ui.enter`: a component the hook read and did not write itself.
  const ecs = ctx.deps.world.ecs;

  for (const read of posed.reads) {
    if (posed.written.includes(read.component.componentName)) continue;

    read.seen = { ...ecs.get(element.entity, read.component) };
  }
}

/**
 * Tells whether a game system changed a component the enter hook read at the `Box`.
 *
 * @param ctx - Domain context of the ui plugin.
 * @param element - The element.
 * @param posed - What the play at the `Box` kept.
 * @returns True when a field the hook could have read is not what it was.
 */
function readChanged(ctx: UiCtx, element: Element, posed: PosedEnter): boolean {
  const ecs = ctx.deps.world.ecs;

  // A component the hook read and did not write: only a game system can have changed it since.
  for (const read of posed.reads) {
    if (posed.written.includes(read.component.componentName)) continue;
    if (fieldsDiffer(read.seen, ecs.get(element.entity, read.component))) return true;
  }

  return false;
}

/**
 * Tells whether a component's value is not the one a play saw: a field differs, one came or went,
 * or the component itself went.
 *
 * @param seen - The fields as the play saw them.
 * @param now - The value now, or nothing when the entity lost the component.
 * @returns True when they differ.
 * @example
 * ```ts
 * fieldsDiffer({ dy: 300 }, { dy: 180 }); // true
 * ```
 */
function fieldsDiffer(seen: Readonly<Record<string, unknown>>, now: object | undefined): boolean {
  if (now === undefined) return Object.keys(seen).length > 0;

  const value = now as Readonly<Record<string, unknown>>;
  const fields = new Set([...Object.keys(seen), ...Object.keys(value)]);

  for (const field of fields) if (value[field] !== seen[field]) return true;

  return false;
}

/**
 * Undoes the play at the `Box` before the hook plays again: its motion is cancelled and forgotten,
 * and a field still holding what a `set` wrote gets its value from before. A field written since
 * keeps the new value. The later writes go back first, so the first one's value is what stays.
 *
 * @param ctx - Domain context of the ui plugin.
 * @param element - The element.
 * @param posed - What the play at the `Box` kept.
 */
function undoPosed(ctx: UiCtx, element: Element, posed: PosedEnter): void {
  // The play's motion stops and leaves the element's handles: no exit waits for it.
  forgetMotion(element, posed.motion);

  // What its `set` calls wrote goes back, the latest first.
  for (const write of posed.writes.toReversed()) revertWrite(ctx, element, write);
}

/**
 * Cancels the motion of a play that is undone and takes it out of the element's handles.
 *
 * @param element - The element.
 * @param motion - The motion the play returned, if any.
 */
function forgetMotion(element: Element, motion: MotionHandle | undefined): void {
  if (motion === undefined) return;

  motion.cancel();

  const at = element.handles.indexOf(motion);

  if (at !== -1) element.handles.splice(at, 1);
  element.endless?.delete(motion);
}

/**
 * Gives one `set` of an undone play back: each field still holding what it wrote gets the value it
 * had before.
 *
 * @param ctx - Domain context of the ui plugin.
 * @param element - The element.
 * @param write - The write to take back.
 */
function revertWrite(ctx: UiCtx, element: Element, write: PoseWrite): void {
  const ecs = ctx.deps.world.ecs;
  const current = ecs.get(element.entity, write.component);

  if (current === undefined) return;

  const kept = Object.keys(write.wrote).filter(field => current[field] === write.wrote[field]);

  if (kept.length === 0) return;

  ecs.set(
    element.entity,
    write.component,
    Object.fromEntries(kept.map(field => [field, write.before[field]]))
  );
}

/**
 * Settles the enter hook an element played at its `Box`, in `ui.enter`: when a game system of
 * `sync` changed a component the hook read, the play is undone and the hook plays again on what
 * the system wrote (F48); otherwise the play stands, and an overlay's span gets what it noted.
 *
 * @param ctx - Domain context of the ui plugin.
 * @param element - The element whose enter plays now.
 * @param span - Where the longest finite track is noted, for the level of an overlay.
 * @returns True when the play at the `Box` stands; false when there was none, or it was undone.
 */
export function enterPosed(ctx: UiCtx, element: Element, span?: MotionSpan): boolean {
  const posed = element.posed;

  if (posed === undefined) return false;

  element.posed = undefined;

  if (readChanged(ctx, element, posed)) {
    undoPosed(ctx, element, posed);

    return false;
  }

  if (span !== undefined && posed.span !== undefined) Object.assign(span, posed.span);

  return true;
}

/**
 * Runs one motion hook and keeps the handle it returned, so the exit sweep knows when the
 * element is still playing. A motion whose hook started a track that repeats forever is also
 * noted as endless: the sweep never waits for it. Without a hook the value the solve wrote stands;
 * a throwing hook is logged and the same happens.
 *
 * @param ctx - Domain context of the ui plugin.
 * @param element - The element the hook belongs to.
 * @param hook - What to run with the handle.
 * @param span - Notes the longest finite track the hook starts, for the level of an overlay.
 * @returns The motion the hook returned; `undefined` without a hook, a handle, or a motion.
 */
export function play(
  ctx: UiCtx,
  element: Element,
  hook: ((view: ViewHandle<unknown>) => Motion) | undefined,
  span?: MotionSpan
): MotionHandle | undefined {
  if (hook === undefined) return undefined;

  const handle = handleOf(ctx, element);

  if (handle === undefined) return undefined;

  try {
    const watch: Watch = { forever: false };
    const motion = hook(watched(handle, span, watch, element));

    if (motion === undefined) return undefined;

    element.handles.push(motion);
    // A motion over a track that repeats forever never ends: no exit waits for it (F42).
    if (watch.forever) noteEndless(element, motion);

    return motion;
  } catch (error) {
    ctx.log.error("ui:motion-failed", { key: element.key, type: element.type }, asError(error));

    return undefined;
  }
}

/** A `change` hook of `Box` or `Transform`: the value before and after, and the hint of the frame step. */
type ValueChange<Value> = (
  view: ViewHandle<unknown>,
  previous: Value,
  next: Value,
  hint?: Hint
) => Motion;

/**
 * Plays a `change` hook with the value before and after. Its own function, so the caller, which runs for every element
 * a solve reaches, builds no closure and keeps no context on the path that plays nothing (F244 В).
 *
 * @param ctx - Domain context of the ui plugin.
 * @param element - The element the hook belongs to.
 * @param hook - The `change` hook.
 * @param previous - The value before.
 * @param next - The value now.
 * @param hint - The hint routed to the element in this frame step.
 */
export function playChange<Value>(
  ctx: UiCtx,
  element: Element,
  hook: ValueChange<Value>,
  previous: Value,
  next: Value,
  hint: Hint | undefined
): void {
  play(ctx, element, view => hook(view, previous, next, hint));
}

/**
 * Notes a motion that never ends on its element, the set made with the first one.
 *
 * @param element - The element the motion plays on.
 * @param motion - The endless motion.
 */
function noteEndless(element: Element, motion: MotionHandle): void {
  element.endless ??= new Set();
  element.endless.add(motion);
}

/** A `change` hook of an extra component or of the visual, as `ui` calls it: the values before and after. */
type ExtraChange = (
  view: ViewHandle<unknown>,
  previous: object,
  next: object,
  hint?: Hint
) => Motion;

/**
 * Plays the `change` hook of one extra component whose fields changed, or of the visual whose
 * numbers moved (F85). The motion the last change of that name started is cancelled first, so its
 * value stays where it is and the new motion starts from there; the new motion is kept with the
 * element's handles, so an exit waits for it. An element held for the swap of a scene build plays
 * none: the caller writes the fields.
 *
 * @param ctx - Domain context of the ui plugin.
 * @param element - The element that carries the component.
 * @param name - The component name of the extra or the visual.
 * @param values - The value of the last render and of this one.
 * @param values.previous - The value of the last render.
 * @param values.next - The value of this render.
 * @param hint - The hint routed to the element in this frame step.
 * @returns True when the hook returned a motion: the caller writes nothing directly.
 */
export function playExtraChange(
  ctx: UiCtx,
  element: Element,
  name: string,
  values: { previous: object; next: object },
  hint: Hint | undefined
): boolean {
  const last = element.extraHandles.get(name);

  if (last !== undefined) {
    last.cancel();
    element.endless?.delete(last);
    element.extraHandles.delete(name);
  }

  const hook = element.motion?.change?.[name] as ExtraChange | undefined;

  if (hook === undefined || isHeld(ctx, element)) return false;

  const motion = play(ctx, element, view => hook(view, values.previous, values.next, hint));

  if (motion === undefined) return false;

  element.extraHandles.set(name, motion);

  return true;
}

/**
 * Starts the loop of an element's motion, and cancels the one it ran before: at enter, and again
 * whenever the `loop` hook of its motion prop changed. A motion without a loop only stops the old
 * one. The loop's motion is kept apart from the element's handles, so the exit sweep never waits
 * for it; a throwing hook is logged.
 *
 * @param ctx - Domain context of the ui plugin.
 * @param element - The element that entered, or whose motion changed.
 */
export function startLoop(ctx: UiCtx, element: Element): void {
  element.loop?.cancel();
  element.loop = undefined;

  const hook = element.motion?.loop;

  if (hook === undefined) return;

  const handle = handleOf(ctx, element);

  if (handle === undefined) return;

  try {
    // Watched, so a loop on the visual's rect is noted: no move takes from it (F-FOLLOW-QUIET-ENTER).
    const motion = hook(watched(handle, undefined, { forever: false }, element));

    if (motion !== undefined) element.loop = motion;
  } catch (error) {
    ctx.log.error("ui:motion-failed", { key: element.key, type: element.type }, asError(error));
  }
}

/**
 * Tells whether every motion of an element has finished, which is when an exiting element may
 * be despawned. A motion over a track that repeats forever never finishes, so it does not count:
 * waiting for it would keep the element for the life of the page (F42).
 *
 * @param element - The element to ask about.
 * @returns True when nothing that can end is still playing.
 */
export function still(element: Element): boolean {
  const { handles, endless } = element;

  // Per exiting element and frame: an array `for…of`, no closure.
  for (const handle of handles) {
    if (handle.active() && endless?.has(handle) !== true) return false;
  }

  return true;
}

/**
 * Moves the rest `Transform` of an element to where its rect, style and fit put it now. A live
 * element plays its `change.Transform` motion when it has one, else takes the pose through a
 * 0 ms rest track. That track writes the pose as it starts, so the pivot and the position land in
 * the same frame, and ends at the next frame step, where an additive loop re-bases on the new
 * rest. An element that has not spawned yet only records it, and so does one whose
 * `change.Box` motion already played. An element held for the swap of a scene build takes the
 * pose at once, with no hook and no track (spec 31). The content of a scroll keeps its `Transform`
 * and records no rest with the world: the scroll step owns it. An element whose rest pose is the
 * one it has is left alone: nothing is built or written and no hook plays.
 *
 * @param ctx - Domain context of the ui plugin.
 * @param element - The element whose rect, style or fit may have changed.
 * @param parent - The rect of its parent, or nothing.
 * @param hooked - Whether a `change.Box` motion already played for this change.
 * @param hint - The hint routed to the element in this frame step, handed to `change.Transform`.
 */
export function repose(
  ctx: UiCtx,
  element: Element,
  parent: Rect | undefined,
  hooked: boolean,
  hint?: Hint
): void {
  // The pose that stands is read into the layout's scratch first: a solve reposes every element it reaches, and most
  // of them keep their pose (F244).
  const standing = restInto(
    ctx.state.layout.pose,
    element.rect,
    parent,
    element.style,
    element.fit
  );

  if (samePose(element.rest, standing)) return;

  const previous = element.rest;
  const moves = element.type !== CONTENT && element.live && !hooked;
  const held = moves && isHeld(ctx, element);
  const hook = moves && !held ? element.motion?.change?.Transform : undefined;
  // A pose a hook is handed, now or before, is a value the game may keep: it is made new and never written again. Any
  // other is the element's own, and a turn of a page writes it in place (F244 В).
  const next =
    (hook === undefined && element.restLent !== true
      ? poseOnto(previous, standing, element.style)
      : undefined) ?? restTransform(element.rect, parent, element.style, element.fit);

  element.rest = next;
  element.restLent = hook !== undefined;
  element.restMoves = (element.restMoves ?? 0) + 1;

  if (element.type === CONTENT) return;

  ctx.deps.world.projection.setRest(element.entity, Transform, next);

  if (!moves) return;

  // Held for the swap: the pose is written as `applyFirst` writes it, and the enter starts from it.
  if (held) {
    ctx.deps.world.ecs.set(element.entity, Transform, { ...next, pivot: { ...next.pivot } });

    return;
  }

  if (hook !== undefined) {
    playChange(ctx, element, hook, previous, next, hint);

    return;
  }

  // A 0 ms track writes its target as it starts: the pivot `toRest` writes at once and the position
  // land in the same frame (F47), and the next frame step ends it, so an additive loop re-bases.
  handleOf(ctx, element)?.toRest(Transform, REST_NOW);
}

/** The options of the 0 ms rest track of a repose and a lift: one frozen object, read by the call. */
const REST_NOW: RestOptions = Object.freeze({ ms: 0 });

/** The components a drag leaves off their rest: the finger writes only the `Transform`. */
const DROPPED = ["Transform"] as const;

/**
 * Brings an element a drag let go home to its rest pose, as `world.projection.settle` does for a
 * world view (F166): its `settle` hook with the components that stand off their rest, else a
 * `toRest` of the `Transform` over the world's `settleMs`. An element at rest plays nothing.
 *
 * @param ctx - Domain context of the ui plugin.
 * @param element - The element whose `Held` went.
 */
export function settleHome(ctx: UiCtx, element: Element): void {
  const { ecs, projection } = ctx.deps.world;
  const rest = projection.restOf(element.entity, Transform);
  const now = ecs.get(element.entity, Transform);

  if (rest === undefined || now === undefined || samePose(now, rest)) return;

  const hook = element.motion?.settle;

  if (hook !== undefined) {
    play(ctx, element, view => hook(view, DROPPED));

    return;
  }

  play(ctx, element, view => view.toRest(Transform));
}

/**
 * Moves the rest `Transform` of a root element up by the keyboard lift, or back to its own rest
 * with 0, through a 0 ms rest track: the repose of a new rect, so a loop re-bases on the lifted
 * rest and nothing fights. The element's own rest stays unlifted, so the next repose writes the
 * layout's pose and the lift is written on top of it again.
 *
 * @param ctx - Domain context of the ui plugin.
 * @param element - The root element of the edited field.
 * @param units - How far up, in reference units.
 */
export function liftRest(ctx: UiCtx, element: Element, units: number): void {
  ctx.deps.world.projection.setRest(element.entity, Transform, {
    ...element.rest,
    y: element.rest.y - units
  });

  if (element.live) handleOf(ctx, element)?.toRest(Transform, REST_NOW);
}
