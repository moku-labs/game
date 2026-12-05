/**
 * @file ui/layout — scroll. A scroll container moves its content on its axis: with the finger,
 * then in a fling that slows down, or in a glide to a `snap` stop; it starts at its `offset`
 * prop, glides there again when the prop or its `aim` changes (in `glideMs` when it gives one),
 * stands there at once with `jump`, and keeps its offset inside the range every solve gives it.
 * A scroll with `snap`, with `edges="hard"` or with nothing to scroll stops hard at its ends. Any
 * other has soft ends, a phone's (F299): the finger pulls the content past an end through a rubber
 * band, and a release there, or a fling that reaches an end, springs back on a critically damped
 * spring; how far it is pulled past is `over`, beside the offset. While its `locked` prop is true
 * (F177) the finger neither moves nor stops it: a finger on it counts as none, a finger that holds
 * it when the lock comes is let go with no velocity, and the props still move it. The content
 * moves by one `Transform` write on the axis: no solve, no motion, the children keep their rects.
 * `Scroll` holds the offset the way the windowed range is cut with (0 and below), `ScrollState`
 * the way a game reads it (0 to `max`, `over`, and `rests`: how many motions a finger started came
 * to rest, F300), `Scrollable` whether it moves and whether it is locked, for `input`.
 * The exact numbers live on the element's `scroll` record and the samples of the press in the
 * layout state, written in place; the components get whole reference units. A frame allocates
 * nothing.
 */
import { Pointer, type PointerValue, Pressed, Scrollable } from "../../input/components";
import { Transform } from "../../renderer/components";
import type { Time } from "../../time/types";
import { Scroll, ScrollState } from "../components";
import type { Element, ScrollMotion } from "../jsx/types";
import type { UiCtx } from "../types";
import type { ElementLookup, LayoutState } from "./types";

/** How far ahead a release carries its velocity before the nearest `snap` stop is taken, in ms. */
const PROJECT_MS = 260;

/** What a fling keeps of its velocity per ms. */
const DECAY_PER_MS = 0.998;

/** The speed under which a fling stops, in reference units per ms. */
const STOP_SPEED = 0.02;

/** The shortest glide, in ms. */
const GLIDE_MS = 260;

/** The ms each reference unit of distance adds to a glide. */
const GLIDE_MS_PER_UNIT = 1.1;

/** The longest glide, in ms. */
const GLIDE_MAX_MS = 620;

/** The samples of the last ms before a release give its velocity. */
const VELOCITY_MS = 100;

/** A finger that stood still for longer than this before its release lets go with no velocity, in ms. */
const STILL_MS = 50;

/** The numbers of one sample in the ring: where the finger was on the axis, and when. */
const SAMPLE_STRIDE = 2;

/** The fewest samples a release velocity is read from. */
const MIN_SAMPLES = 2;

/** How much a soft end gives to the finger: the constant of the rubber band (F299). */
const RUBBER = 0.55;

/** How fast a soft end springs back: ω of the critically damped spring, per ms. */
const SPRING_PER_MS = 0.018;

/** The pull past an end under which a slow spring comes to rest, in reference units. */
const REST_OVER = 0.5;

/** How far the finger moves the drawn content from where the press began before the motion is its own (F300), in reference units. */
const FINGER_MOVE = 0.5;

/** The share of the window a fling runs past an end at most. */
const OVERSHOOT_SHARE = 1 / 8;

/**
 * How far the content shows past an end for a finger that went `distance` past it: the rubber
 * band of a phone, which gives less the farther it is pulled and never reaches the window.
 *
 * @param distance - How far the finger went past the end, 0 or more.
 * @param window - The length of the scroll's window on its axis.
 * @returns How far the content shows past the end.
 * @example
 * ```ts
 * rubber(100, 306); // 46.62…
 * ```
 */
export function rubber(distance: number, window: number): number {
  return (1 - 1 / ((distance * RUBBER) / window + 1)) * window;
}

/**
 * How far the finger has to be past an end for the content to show `shown` past it: the rubber
 * band backwards, `shown` kept at most one unit under the window.
 *
 * @param shown - How far the content shows past the end, 0 or more.
 * @param window - The length of the scroll's window on its axis.
 * @returns How far the finger is past the end.
 * @example
 * ```ts
 * unrubber(153, 306); // 556.36…: half the window shows for a finger 556 past the end
 * ```
 */
export function unrubber(shown: number, window: number): number {
  const kept = Math.min(shown, window - 1);

  return (kept * window) / (RUBBER * (window - kept));
}

/**
 * How much the content moves past an end for each unit the finger moves, `distance` past it: the
 * slope of the rubber band.
 *
 * @param distance - How far the finger is past the end, 0 or more.
 * @param window - The length of the scroll's window on its axis.
 * @returns The slope, 0.55 at the end and less past it.
 * @example
 * ```ts
 * rubberSlope(0, 306); // 0.55
 * ```
 */
function rubberSlope(distance: number, window: number): number {
  const grown = (distance * RUBBER) / window + 1;

  return RUBBER / (grown * grown);
}

/**
 * How far a held scroll is pulled past its ends for the offset the finger asks: the rubber band of
 * the part past 0, negative, or past `max`, positive; 0 inside.
 *
 * @param raw - The offset the finger asks, which may run past the range.
 * @param max - The largest offset.
 * @param window - The length of the scroll's window on its axis.
 * @returns The pull, signed.
 * @example
 * ```ts
 * pulledPast(490, 390, 306); // 46.62…
 * ```
 */
function pulledPast(raw: number, max: number, window: number): number {
  if (raw < 0) return -rubber(-raw, window);

  return raw > max ? rubber(raw - max, window) : 0;
}

/**
 * Keeps an offset inside the scrollable range: never below the end of the content, never above
 * the top.
 *
 * @param offset - Where the content would go.
 * @param min - The most negative offset, which is viewport height minus content height.
 * @returns The offset the content is written with.
 * @example
 * ```ts
 * clampOffset(40, -300); // 0
 * ```
 */
export function clampOffset(offset: number, min: number): number {
  return Math.min(0, Math.max(min, offset));
}

/**
 * Keeps an offset from the start inside 0 to `max`.
 *
 * @param offset - Where the content would stand, from the start.
 * @param max - The largest offset.
 * @returns The offset it stands at.
 * @example
 * ```ts
 * within(420, 390); // 390
 * ```
 */
function within(offset: number, max: number): number {
  return Math.min(max, Math.max(0, offset));
}

/**
 * How far a length runs past a window, in whole reference units: 0 when it fits.
 *
 * @param length - What is scrolled.
 * @param window - What shows of it.
 * @returns The largest offset.
 * @example
 * ```ts
 * extent(696, 306); // 390
 * ```
 */
function extent(length: number, window: number): number {
  return Math.max(0, Math.round(length - window));
}

/**
 * The content entity of a scroll container: its single child.
 *
 * @param container - The scroll element.
 * @param lookup - How a child entity becomes its element.
 * @returns The content element, or `undefined`.
 */
function contentOf(container: Element, lookup: ElementLookup): Element | undefined {
  const first = container.children[0];

  return first === undefined ? undefined : lookup(first);
}

/**
 * The padding of a scroll at the far end of its axis: bottom for y, right for x.
 *
 * @param container - The scroll element.
 * @param axis - The axis it moves on.
 * @returns The padding there, 0 when the style gives none.
 */
function trailingPadding(container: Element, axis: ScrollMotion["axis"]): number {
  const padding = container.style.padding;

  if (padding === undefined) return 0;
  if (typeof padding === "number") return padding;

  return (axis === "x" ? padding.right : padding.bottom) ?? 0;
}

/**
 * What a scroll runs over on its axis, as CSS overflow counts it (F271): from its own start edge to
 * the content's far edge, then its own padding there. The lead is read off the solved rects, so it
 * holds the padding at the start and the content's margin there.
 *
 * @param container - The scroll element, with a solved rect.
 * @param content - Its content element, with a solved rect.
 * @param axis - The axis it moves on.
 * @param length - The content's length on the axis.
 * @returns The scrolled length.
 */
function scrolledLength(
  container: Element,
  content: Element,
  axis: ScrollMotion["axis"],
  length: number
): number {
  const lead = axis === "x" ? content.rect.x - container.rect.x : content.rect.y - container.rect.y;

  return lead + length + trailingPadding(container, axis);
}

/**
 * The largest offset of a scroll on its axis: its padded content past its own rect, the content
 * being `rows × rowHeight` for a windowed scroll.
 *
 * @param container - The scroll element, with a solved rect.
 * @param content - Its content element.
 * @param axis - The axis it moves on.
 * @returns The largest offset, in whole reference units.
 */
function maxOf(container: Element, content: Element, axis: ScrollMotion["axis"]): number {
  if (axis === "x") {
    return extent(scrolledLength(container, content, axis, content.rect.w), container.rect.w);
  }

  const window = container.window;
  const length = window === undefined ? content.rect.h : window.rows * window.rowHeight;

  return extent(scrolledLength(container, content, axis, length), container.rect.h);
}

/**
 * The `offset` prop of the scroll's last render: 0 when it is left out or is no finite number.
 *
 * @param container - The scroll element.
 * @returns The offset it asks for, from the start.
 */
function askedOffsetOf(container: Element): number {
  const offset = container.node.props.offset;

  return typeof offset === "number" && Number.isFinite(offset) ? offset : 0;
}

/**
 * Whether the scroll's last render asks it to stand at its `offset` prop at once: a new prop or a
 * new `aim` stands there instead of gliding, and a glide to the prop that runs ends at its target.
 *
 * @param container - The scroll element.
 * @returns True when its `jump` prop is true.
 */
function jumpsOf(container: Element): boolean {
  return container.node.props.jump === true;
}

/**
 * The `glideMs` prop of the scroll's last render: the length of a glide to the prop, `NaN` when
 * it is left out or is no finite number of 0 or more.
 *
 * @param container - The scroll element.
 * @returns The length in ms, or `NaN` for the default length.
 */
function glideMsOf(container: Element): number {
  const glideMs = container.node.props.glideMs;

  return typeof glideMs === "number" && Number.isFinite(glideMs) && glideMs >= 0
    ? glideMs
    : Number.NaN;
}

/**
 * The `aim` prop of the scroll's last render: a string or a finite number is kept, any other
 * value is none.
 *
 * @param container - The scroll element.
 * @returns The aim, or `undefined`.
 */
function aimOf(container: Element): string | number | undefined {
  const aim = container.node.props.aim;

  if (typeof aim === "string") return aim;

  return typeof aim === "number" && Number.isFinite(aim) ? aim : undefined;
}

/**
 * Whether the scroll's last render keeps the finger from moving it: only the value `true` locks.
 *
 * @param container - The scroll element.
 * @returns True when its `locked` prop is true.
 */
function lockedOf(container: Element): boolean {
  return container.node.props.locked === true;
}

/**
 * The `snap` prop of the scroll's last render.
 *
 * @param container - The scroll element.
 * @returns The stops, or `undefined` when it names none.
 */
function snapOf(container: Element): readonly unknown[] | undefined {
  const snap: unknown = container.node.props.snap;

  return Array.isArray(snap) && snap.length > 0 ? snap : undefined;
}

/**
 * The length of a scroll's window on its axis: its own rect's width for x, its height for y.
 *
 * @param container - The scroll element, with a solved rect.
 * @param axis - The axis it moves on.
 * @returns The length.
 */
function windowOf(container: Element, axis: ScrollMotion["axis"]): number {
  return axis === "x" ? container.rect.w : container.rect.h;
}

/**
 * The window of a scroll whose ends are soft (F299), 0 for one whose ends stop hard: a scroll with
 * `snap`, with `edges="hard"`, with nothing to scroll (`max` 0), or with a window under one unit.
 * Any other `edges` value counts as left out.
 *
 * @param container - The scroll element, with a solved rect.
 * @param motion - Its motion, its range the one of the last solve.
 * @returns The length of its window on its axis, or 0.
 */
function softWindow(container: Element, motion: ScrollMotion): number {
  const window = windowOf(container, motion.axis);
  const soft =
    motion.max > 0 &&
    window >= 1 &&
    container.node.props.edges !== "hard" &&
    snapOf(container) === undefined;

  return soft ? window : 0;
}

/**
 * The stop nearest to an offset, each stop kept inside 0 to `max`; the first of two as near.
 *
 * @param snap - The stops the scroll names.
 * @param offset - Where the release would carry it.
 * @param max - The largest offset.
 * @param fallback - Where it stays when no stop is a number.
 * @returns The stop.
 * @example
 * ```ts
 * nearestStop([0, 318, 390], 300, 390, 300); // 318
 * ```
 */
function nearestStop(
  snap: readonly unknown[],
  offset: number,
  max: number,
  fallback: number
): number {
  let nearest = fallback;
  let distance = Number.POSITIVE_INFINITY;

  for (const candidate of snap) {
    // A stop that is no number is skipped; a NaN one is never nearer than another.
    if (typeof candidate !== "number") continue;

    const kept = within(candidate, max);

    if (Math.abs(kept - offset) < distance) {
      nearest = kept;
      distance = Math.abs(kept - offset);
    }
  }

  return nearest;
}

/**
 * The stops a scroll's `snap` prop names, as a release uses them: numbers only, each kept inside 0
 * to `max`, in prop order. A `NaN` and a stop that is no number are left out; `Infinity` is kept
 * clamped to `max`, so every stop is finite and no `null` reaches a reader's JSON.
 *
 * @param snap - The `snap` prop of the scroll, any value.
 * @param max - The largest offset.
 * @returns The stops, or `undefined` when the prop is no array or no numeric stop remains.
 * @example
 * ```ts
 * stopsOf([-10, 318, Number.NaN, "end", 500, Infinity], 390); // [0, 318, 390, 390]
 * ```
 */
export function stopsOf(snap: unknown, max: number): number[] | undefined {
  if (!Array.isArray(snap)) return undefined;

  const stops: number[] = [];

  for (const candidate of snap) {
    if (typeof candidate === "number" && !Number.isNaN(candidate)) {
      stops.push(within(candidate, max));
    }
  }

  return stops.length === 0 ? undefined : stops;
}

/**
 * Stops a scroll where it stands.
 *
 * @param motion - Its motion.
 */
function stop(motion: ScrollMotion): void {
  motion.mode = "still";
  motion.velocity = 0;
}

/**
 * Starts a glide to an offset, kept inside the range, on the curve `1 − (1 − p)³` from where the
 * scroll stands, over `length` ms, or `min(620, 260 + distance × 1.1)` ms when `length` is `NaN`.
 * A scroll already there stops instead; a length of 0 stands it there at once.
 *
 * @param motion - Its motion.
 * @param target - Where it goes, from the start.
 * @param length - How long the glide lasts, in ms; `NaN` for the default length.
 */
function glideTo(motion: ScrollMotion, target: number, length: number): void {
  const to = within(target, motion.max);
  const distance = Math.abs(to - motion.offset);

  if (distance === 0 || length === 0) {
    motion.offset = to;
    stop(motion);

    return;
  }

  motion.mode = "glide";
  motion.velocity = 0;
  motion.from = motion.offset;
  motion.to = to;
  motion.elapsed = 0;
  motion.duration = Number.isNaN(length)
    ? Math.min(GLIDE_MAX_MS, GLIDE_MS + distance * GLIDE_MS_PER_UNIT)
    : length;
}

/**
 * Drops the pull of a scroll whose ends are no longer soft (F299): a render gave it `snap` or
 * `edges="hard"`, or its range shrank to 0. A spring stops where the offset stands, then, with
 * `snap`, glides to the nearest stop as a release does; a held scroll stays held, and the finger
 * pulls it past no end from then on. A scroll with no pull and no spring is left as it is.
 *
 * @param container - The scroll element.
 * @param motion - Its motion.
 */
function harden(container: Element, motion: ScrollMotion): void {
  if (motion.over === 0 && motion.mode !== "spring") return;

  motion.over = 0;

  if (motion.mode === "held") return;

  stop(motion);

  const snap = snapOf(container);

  if (snap !== undefined) {
    glideTo(motion, nearestStop(snap, motion.offset, motion.max, motion.offset), Number.NaN);
  }
}

/**
 * Where a sample of the press starts in the ring: `back` samples before the newest one, 0 being
 * the newest. The position is at the index, the time right after it.
 *
 * @param state - The layout state, which keeps the samples of the press.
 * @param back - How many samples before the newest; 0 to the number of slots minus 1.
 * @returns The index of the sample in `scrollRing`.
 */
function slotBefore(state: LayoutState, back: number): number {
  const slots = state.scrollRing.length / SAMPLE_STRIDE;

  return ((state.scrollHead + slots - 1 - back) % slots) * SAMPLE_STRIDE;
}

/**
 * Where the finger stands for a scroll pulled past an end, as an offset that may run past the
 * range: from where the content is drawn, `offset + over`, the part past an end taken back through
 * the rubber band, so a press that catches a spring keeps the content under the finger. A spring a
 * new range left inside it (the content grew under it) is caught where it is drawn. The offset
 * itself when nothing is pulled.
 *
 * @param motion - The motion of the scroll.
 * @param window - Its soft window, 0 when its ends are hard.
 * @returns The offset the finger asks.
 */
function caughtAt(motion: ScrollMotion, window: number): number {
  if (motion.over === 0 || window === 0) return motion.offset;

  const seen = motion.offset + motion.over;

  if (seen > motion.max) return motion.max + unrubber(seen - motion.max, window);

  return seen < 0 ? -unrubber(-seen, window) : seen;
}

/**
 * Follows the finger on a held scroll. The first frame of a press, a hand-off included, takes the
 * finger where it is as the start, stops a fling, a glide or a spring where it is seen, and ends
 * the scroll's standing at its `offset` prop; the offset then moves against the finger, inside 0
 * to `max`, and a soft end follows the finger past it through the rubber band, in `over`. Every
 * frame adds the finger's sample to the ring. The motion is the finger's (F300) from a new press
 * that caught it moving, or from the first frame the drawn content stands half a unit or more from
 * where the press began (measured exactly, so a tremble across a whole unit counts nothing); a
 * hand-off keeps the mark it had.
 *
 * @param state - The layout state, which keeps the samples of the press.
 * @param container - The held scroll.
 * @param motion - Its motion.
 * @param pointer - The `Pointer` resource of this frame.
 * @param window - Its soft window, 0 when its ends are hard.
 */
function hold(
  state: LayoutState,
  container: Element,
  motion: ScrollMotion,
  pointer: Readonly<PointerValue>,
  window: number
): void {
  const at = motion.axis === "x" ? pointer.x : pointer.y;
  const ring = state.scrollRing;
  const slots = ring.length / SAMPLE_STRIDE;

  // A new press starts here: the finger where it is, the scroll where it is seen, an empty ring.
  // The player moves the scroll now, so it no longer follows its `offset` prop.
  const startsNewPress = motion.mode !== "held" || state.scrolling !== container.entity;

  if (startsNewPress) {
    // A press that catches the scroll moving makes the motion the finger's; one on a still scroll
    // waits for the finger to move it. A hand-off, held already, keeps its mark.
    if (motion.mode !== "held") motion.finger = motion.mode !== "still";

    motion.pressedAt = motion.offset + motion.over;
    motion.mode = "held";
    motion.velocity = 0;
    motion.pointer = at;
    motion.start = caughtAt(motion, window);
    motion.atProp = false;
    state.scrolling = container.entity;
    state.scrollSamples = 0;
    state.scrollMoved = state.scrollClock;
  }

  // The offset moves against the finger, inside the range; a soft end gives past it.
  const raw = motion.start - (at - motion.pointer);

  motion.offset = within(raw, motion.max);
  motion.over = window > 0 ? pulledPast(raw, motion.max, window) : 0;

  // The first frame the finger drew the content on another whole unit marks the motion its own.
  if (Math.abs(motion.offset + motion.over - motion.pressedAt) >= FINGER_MOVE) motion.finger = true;

  // Per frame: the sample goes into the ring in place; the finger moved when it left the last one.
  if (state.scrollSamples > 0 && ring[slotBefore(state, 0)] !== at) {
    state.scrollMoved = state.scrollClock;
  }

  ring[state.scrollHead * SAMPLE_STRIDE] = at;
  ring[state.scrollHead * SAMPLE_STRIDE + 1] = state.scrollClock;
  state.scrollHead = (state.scrollHead + 1) % slots;
  state.scrollSamples = Math.min(slots, state.scrollSamples + 1);
}

/**
 * The velocity of the offset at a release, in units a ms, positive toward `max`: the finger's
 * move over its samples of the last 100 ms, against the finger. 0 when the finger stood still for
 * more than 50 ms before it let go, or left a single sample.
 *
 * @param state - The layout state, which keeps the samples of the press.
 * @returns The velocity.
 */
function releaseVelocity(state: LayoutState): number {
  const ring = state.scrollRing;
  const now = state.scrollClock;

  // A single sample, or a finger that stood still before it lifted, carries no velocity.
  if (state.scrollSamples < MIN_SAMPLES || now - state.scrollMoved > STILL_MS) return 0;

  // Back from the newest sample to the oldest one of the last 100 ms.
  const newest = slotBefore(state, 0);
  let oldest = newest;

  for (let back = 1; back < state.scrollSamples; back += 1) {
    const slot = slotBefore(state, back);

    if ((ring[slot + 1] ?? 0) < now - VELOCITY_MS) break;

    oldest = slot;
  }

  // The finger's move over that span, against the finger: the offset grows as the finger goes back.
  const span = (ring[newest + 1] ?? 0) - (ring[oldest + 1] ?? 0);

  return span > 0 ? ((ring[oldest] ?? 0) - (ring[newest] ?? 0)) / span : 0;
}

/**
 * Lets go of a scroll the finger held. With `snap` it glides to the stop nearest to where its
 * velocity carries in 260 ms; pulled past a soft end, it springs back from where it is seen, the
 * velocity scaled by the slope of the rubber band there; else it flings, or stands when it was let
 * go too slowly. A press whose samples a later press took, and a press a lock let go, let go with
 * no velocity.
 *
 * @param state - The layout state, which keeps the samples of the press.
 * @param container - The scroll that was held.
 * @param motion - Its motion.
 * @param owned - Whether the samples are this press's.
 */
function letGo(state: LayoutState, container: Element, motion: ScrollMotion, owned: boolean): void {
  const velocity = owned ? releaseVelocity(state) : 0;
  const snap = snapOf(container);

  if (snap !== undefined) {
    const projected = motion.offset + velocity * PROJECT_MS;

    // A snap glide keeps the default length: `glideMs` is the length of a glide to the prop.
    glideTo(motion, nearestStop(snap, projected, motion.max, motion.offset), Number.NaN);

    return;
  }

  // Only a soft end is pulled past: the finger's velocity carries as far as the band gives there.
  if (motion.over !== 0) {
    const window = windowOf(container, motion.axis);
    const slope = rubberSlope(unrubber(Math.abs(motion.over), window), window);

    motion.mode = "spring";
    motion.velocity = velocity * slope;

    return;
  }

  if (Math.abs(velocity) < STOP_SPEED) {
    stop(motion);

    return;
  }

  motion.mode = "fling";
  motion.velocity = velocity;
}

/**
 * Moves a flinging scroll by the frame: the offset by its velocity, the velocity down by 0.998 a
 * ms. It stops under 0.02 units a ms. On a hard end it stops there; on a soft end it stands there
 * and springs on past it with the velocity it came with, kept under what carries it `w/8` past.
 * Nothing passes the rest of the fling to a parent.
 *
 * @param motion - Its motion.
 * @param time - The frame's `Time`.
 * @param window - Its soft window, 0 when its ends are hard.
 */
function fling(motion: ScrollMotion, time: Readonly<Time>, window: number): void {
  // Move by the frame; a fling that stays inside the range just slows down.
  const delta = time.delta;
  const velocity = motion.velocity;
  const next = motion.offset + velocity * delta;

  motion.offset = within(next, motion.max);
  motion.velocity *= DECAY_PER_MS ** delta;

  if (motion.offset === next) {
    if (Math.abs(motion.velocity) < STOP_SPEED) stop(motion);

    return;
  }

  if (window === 0) {
    stop(motion);

    return;
  }

  // A spring from 0 at speed v peaks at v / (ω·e): this speed peaks at w/8.
  const fastest = window * OVERSHOOT_SHARE * SPRING_PER_MS * Math.E;

  motion.mode = "spring";
  motion.over = 0;
  motion.velocity = Math.sign(velocity) * Math.min(Math.abs(velocity), fastest);
}

/**
 * Moves a springing scroll by the frame: `over` and its velocity by the exact step of a critically
 * damped spring of ω 0.018 a ms over the frame's scaled time, so a long frame lands where many short
 * ones would. A spring that crosses its end flings on inside the range with the velocity it has,
 * or stops when that is under 0.02 units a ms; one that comes within half a unit of its end that
 * slowly rests there. A frame of no time moves nothing.
 *
 * @param motion - Its motion.
 * @param time - The frame's `Time`.
 */
function spring(motion: ScrollMotion, time: Readonly<Time>): void {
  const delta = time.delta;

  if (delta === 0) return;

  const pulled = motion.over;
  const decay = Math.exp(-SPRING_PER_MS * delta);
  const carried = motion.velocity + SPRING_PER_MS * pulled;
  const next = (pulled + carried * delta) * decay;
  const velocity = (motion.velocity - SPRING_PER_MS * carried * delta) * decay;

  // Across the end: the pull is gone, and what is left of the velocity flings inside the range.
  if (pulled !== 0 && Math.sign(next) !== Math.sign(pulled)) {
    motion.over = 0;

    if (Math.abs(velocity) > STOP_SPEED) {
      motion.mode = "fling";
      motion.velocity = velocity;
    } else {
      stop(motion);
    }

    return;
  }

  motion.over = next;
  motion.velocity = velocity;

  if (Math.abs(next) < REST_OVER && Math.abs(velocity) < STOP_SPEED) {
    motion.over = 0;
    stop(motion);
  }
}

/**
 * Moves a gliding scroll by the frame along `1 − (1 − p)³`; at its end it stands on its target.
 *
 * @param motion - Its motion.
 * @param time - The frame's `Time`.
 */
function glide(motion: ScrollMotion, time: Readonly<Time>): void {
  motion.elapsed += time.delta;

  const progress = Math.min(1, motion.elapsed / motion.duration);

  if (progress === 1) {
    motion.offset = motion.to;
    stop(motion);

    return;
  }

  const left = 1 - progress;

  motion.offset = motion.from + (motion.to - motion.from) * (1 - left * left * left);
}

/**
 * Runs one step of the mode a scroll is in after the finger's part of the frame: a fling, a glide
 * or a spring; nothing for a held or a still scroll. A mode the step turns to waits for the next
 * frame, so a fling that reaches a soft end springs from the next frame on.
 *
 * @param motion - Its motion.
 * @param time - The frame's `Time`.
 * @param window - Its soft window, 0 when its ends are hard.
 */
function stepMode(motion: ScrollMotion, time: Readonly<Time>, window: number): void {
  switch (motion.mode) {
    case "fling": {
      fling(motion, time, window);
      break;
    }
    case "glide": {
      glide(motion, time);
      break;
    }
    case "spring": {
      spring(motion, time);
      break;
    }
    default: {
      break;
    }
  }
}

/**
 * Moves the content to a whole offset on the scroll's axis, from where the solve put it, the pull
 * past a soft end added: one `Transform` write, none when it stands there already. The rects of the
 * solve are whole numbers that Yoga hands out as doubles; rounded, the pose is a small integer,
 * which `Object.assign` copies into the world without a box.
 *
 * @param ctx - Domain context of the ui plugin.
 * @param state - The layout state, which keeps the patches.
 * @param container - The scroll element.
 * @param content - Its content element.
 * @param motion - Its motion.
 */
function moveContent(
  ctx: UiCtx,
  state: LayoutState,
  container: Element,
  content: Element,
  motion: ScrollMotion
): void {
  const ecs = ctx.deps.world.ecs;
  const pose = ecs.get(content.entity, Transform);
  const offset = Math.round(motion.offset + motion.over);

  if (pose === undefined) return;

  if (motion.axis === "x") {
    const x = Math.round(content.rect.x - container.rect.x) - offset;

    if (pose.x === x) return;

    state.scrollPatches.x.x = x;
    ecs.set(content.entity, Transform, state.scrollPatches.x);

    return;
  }

  const y = Math.round(content.rect.y - container.rect.y) - offset;

  if (pose.y === y) return;

  state.scrollPatches.y.y = y;
  ecs.set(content.entity, Transform, state.scrollPatches.y);
}

/**
 * Writes `Scrollable` when `moving` or `locked` changed, in one write: with `locked` once the lock
 * differs from the world's, with `moving` alone otherwise, so a scroll never locked keeps a
 * `Scrollable` without the field. Nothing when both are the same.
 *
 * @param ctx - Domain context of the ui plugin.
 * @param state - The layout state, which keeps the patches.
 * @param container - The scroll element.
 * @param moving - Whether it moves now.
 * @param locked - Whether its `locked` prop holds.
 */
function writeScrollable(
  ctx: UiCtx,
  state: LayoutState,
  container: Element,
  moving: boolean,
  locked: boolean
): void {
  const ecs = ctx.deps.world.ecs;
  const scrollable = ecs.get(container.entity, Scrollable);

  if (scrollable === undefined) return;

  if ((scrollable.locked === true) !== locked) {
    state.scrollPatches.scrollLock.moving = moving;
    state.scrollPatches.scrollLock.locked = locked;
    ecs.set(container.entity, Scrollable, state.scrollPatches.scrollLock);
  } else if (scrollable.moving !== moving) {
    state.scrollPatches.scrollable.moving = moving;
    ecs.set(container.entity, Scrollable, state.scrollPatches.scrollable);
  }
}

/**
 * Writes what changed of a scroll, in whole units: `Scroll` when its offset or range moved,
 * `ScrollState` when the offset, `max`, `moving`, `over` or `rests` changed, `Scrollable` when
 * `moving` or `locked` did, and the content's pose. A finger's motion that stands now counts its
 * rest first (F300), so the count rides the write that says `moving: false`. A frame where nothing
 * changed writes nothing.
 *
 * @param ctx - Domain context of the ui plugin.
 * @param state - The layout state, which keeps the patches.
 * @param container - The scroll element.
 * @param content - Its content element.
 * @param motion - Its motion.
 */
function show(
  ctx: UiCtx,
  state: LayoutState,
  container: Element,
  content: Element,
  motion: ScrollMotion
): void {
  const ecs = ctx.deps.world.ecs;
  const patches = state.scrollPatches;

  // A finger's motion that stands now has rested once: the mark goes, the count grows.
  if (motion.mode === "still" && motion.finger) {
    motion.finger = false;
    motion.rests += 1;
  }

  const offset = Math.round(motion.offset);
  // A pull of less than half a unit before the start rounds to -0: + 0 makes it 0.
  const over = Math.round(motion.over) + 0;
  const moving = motion.mode !== "still";
  const scroll = ecs.get(container.entity, Scroll);
  const shown = ecs.get(container.entity, ScrollState);
  const rangeMoved =
    scroll !== undefined && (scroll.offset !== 0 - offset || scroll.min !== 0 - motion.max);
  const stateMoved =
    shown !== undefined &&
    (shown.offset !== offset ||
      shown.max !== motion.max ||
      shown.moving !== moving ||
      (shown.over ?? 0) !== over ||
      (shown.rests ?? 0) !== motion.rests);

  // The windowed range is cut from `Scroll`, in offsets of 0 and below.
  if (rangeMoved) {
    patches.scroll.offset = 0 - offset;
    patches.scroll.min = 0 - motion.max;
    ecs.set(container.entity, Scroll, patches.scroll);
  }

  // A game reads `ScrollState`: it is written only when it says something new.
  if (stateMoved) {
    patches.state.offset = offset;
    patches.state.max = motion.max;
    patches.state.moving = moving;
    patches.state.over = over;
    patches.state.rests = motion.rests;
    ecs.set(container.entity, ScrollState, patches.state);
  }

  // `input` reads `moving` to let a finger catch the scroll, `locked` to keep the finger off it.
  writeScrollable(ctx, state, container, moving, motion.locked);

  moveContent(ctx, state, container, content, motion);
}

/**
 * Tells whether a scroll has nothing to do this frame: its first solve has not placed it yet, or
 * it stands still and no finger is on it.
 *
 * @param motion - Its motion.
 * @param pressed - Whether a finger is on it.
 * @returns True when the frame leaves it alone.
 */
function isIdle(motion: ScrollMotion, pressed: boolean): boolean {
  return !motion.placed || (!pressed && motion.mode === "still");
}

/**
 * Moves one scroll by the frame: the finger while it is pressed, the release when it lets go,
 * then a fling, a glide or a spring, and writes what changed. A scroll whose ends a render made
 * hard drops its pull first. `Pressed` on a locked scroll counts as no finger: `input` drops that
 * press at its next step, and the settle of the lock already let a held scroll go. A still scroll no
 * finger is on costs a tag check, a locked one a flag check more.
 *
 * @param ctx - Domain context of the ui plugin.
 * @param state - The layout state.
 * @param container - The live scroll element.
 * @param lookup - How a child entity becomes its element.
 * @param pointer - The `Pointer` resource of this frame.
 * @param time - The frame's `Time`.
 * @returns True while the scroll moves.
 */
function stepOne(
  ctx: UiCtx,
  state: LayoutState,
  container: Element,
  lookup: ElementLookup,
  pointer: Readonly<PointerValue>,
  time: Readonly<Time>
): boolean {
  const ecs = ctx.deps.world.ecs;
  const motion = container.scroll;
  const pressed = ecs.has(container.entity, Pressed) && motion?.locked !== true;
  // The press the samples belong to ends whatever the container holds now.
  const released = !pressed && state.scrolling === container.entity;

  if (released) state.scrolling = undefined;

  if (motion === undefined || isIdle(motion, pressed)) return false;

  const content = contentOf(container, lookup);

  if (content === undefined || !ecs.has(container.entity, Scroll)) return false;

  const window = softWindow(container, motion);

  if (window === 0) harden(container, motion);

  if (pressed) hold(state, container, motion, pointer, window);
  else if (motion.mode === "held") letGo(state, container, motion, released);

  stepMode(motion, time, window);
  show(ctx, state, container, content, motion);

  return motion.mode !== "still";
}

/**
 * Moves every scroll container by the frame: with the finger while it is pressed, then in a
 * fling, a glide or a spring after it lets go. Time is the frame's `delta`, so a time scale and a
 * pause apply. While a scroll moves, `time.wake()` keeps the frames coming; at a time scale of 0 no
 * frame is asked for: a fling, a glide or a spring stands where it is and goes on once time runs again,
 * and a finger's samples wake the loop themselves.
 *
 * @param ctx - Domain context of the ui plugin.
 * @param state - The layout state, which keeps the samples of the press.
 * @param containers - The live scroll elements.
 * @param lookup - How a child entity becomes its element.
 * @param time - The frame's `Time`.
 */
export function stepScroll(
  ctx: UiCtx,
  state: LayoutState,
  containers: readonly Element[],
  lookup: ElementLookup,
  time: Readonly<Time>
): void {
  const pointer = ctx.deps.world.ecs.resource(Pointer);
  let moving = false;

  state.scrollClock += time.delta;

  // Per frame: an indexed walk, no iterator, also cold.
  // eslint-disable-next-line unicorn/no-for-loop -- the indexed walk allocates nothing, also cold.
  for (let index = 0; index < containers.length; index += 1) {
    const container = containers[index];

    if (container !== undefined && stepOne(ctx, state, container, lookup, pointer, time))
      moving = true;
  }

  if (moving && time.delta > 0) ctx.deps.time.wake();
}

/**
 * Takes a new range: the offset keeps inside it at once, and so does a running glide. A scroll
 * that follows its `offset` prop goes on following it in the new range: standing, it stands at
 * the prop at once; gliding to it, it starts the glide again from where it is, over the `glideMs`
 * of the last settle. So a prop the first range was too short for is reached once the content
 * grows, a text measured again when its font arrives.
 *
 * @param motion - The motion of the scroll.
 * @param max - The largest offset the solve gives it now.
 */
function resize(motion: ScrollMotion, max: number): void {
  if (max === motion.max) return;

  motion.max = max;
  motion.offset = within(motion.offset, max);
  motion.from = within(motion.from, max);
  motion.to = within(motion.to, max);

  if (!motion.atProp) return;

  if (motion.mode === "glide") glideTo(motion, motion.seen, motion.glideMs);
  else motion.offset = within(motion.seen, max);
}

/**
 * Puts a scroll the solve just spawned at its `offset` prop, inside its range, and lets it follow
 * the prop from there. Its `aim`, `glideMs` and `locked` are recorded: the first `aim` moves
 * nothing more, and the first `Scrollable` already carries the lock; its first `ScrollState` reads
 * `rests: 0`. Its spawn waits in the queue
 * of the phase: these values replace the queued ones at the flush, before the first draw.
 *
 * @param ctx - Domain context of the ui plugin.
 * @param container - The scroll element, live since this solve.
 * @param content - Its content element.
 * @param motion - Its motion, not placed yet.
 */
function place(ctx: UiCtx, container: Element, content: Element, motion: ScrollMotion): void {
  const ecs = ctx.deps.world.ecs;
  const rest = content.rest;

  motion.placed = true;
  motion.atProp = true;
  motion.max = maxOf(container, content, motion.axis);
  motion.seen = askedOffsetOf(container);
  motion.aim = aimOf(container);
  motion.glideMs = glideMsOf(container);
  motion.locked = lockedOf(container);
  motion.offset = within(motion.seen, motion.max);

  const offset = Math.round(motion.offset);
  const pose =
    motion.axis === "x"
      ? { ...rest, x: content.rect.x - container.rect.x - offset }
      : { ...rest, y: content.rect.y - container.rect.y - offset };

  ecs.add(container.entity, Scroll({ axis: motion.axis, offset: 0 - offset, min: 0 - motion.max }));
  ecs.add(
    container.entity,
    ScrollState({ offset, max: motion.max, moving: false, over: 0, rests: 0 })
  );
  ecs.add(content.entity, Transform(pose));
}

/**
 * Follows the `offset` prop again, after a new prop or a new `aim`: with `jump` the scroll stands
 * at it at once and stops, without it glides there from where it stands, over `glideMs`, even out
 * of a running glide, fling, spring or snap glide; a pull past a soft end is dropped at once.
 * Either way it follows the prop from then on, and the game's motion is no finger's: its rest
 * counts nothing (F300). A scroll the finger holds only remembers it, and keeps its pull.
 *
 * @param motion - The motion of the scroll, its range and `glideMs` already the ones of this solve.
 * @param container - The scroll element.
 * @param asked - The `offset` prop, from the start.
 */
function followOffset(motion: ScrollMotion, container: Element, asked: number): void {
  if (motion.mode === "held") return;

  motion.over = 0;
  motion.finger = false;

  // After the resize: a jump wins over the glide a new range re-aimed at the earlier prop.
  if (jumpsOf(container)) {
    motion.offset = within(asked, motion.max);
    stop(motion);
  } else {
    glideTo(motion, asked, motion.glideMs);
  }

  motion.atProp = true;
}

/**
 * Settles a placed scroll on what the solve and the render of this frame gave it: its `glideMs`,
 * a new range at once, then a glide to a new `offset` prop or to the same one under a new `aim`,
 * which the scroll follows from then on. With `jump` it stands at the prop at once instead, in the
 * solve that gave the content its new rects; a glide to the prop that runs, the one a new range
 * re-aimed too, ends at its target. A scroll the finger holds only remembers the prop and the aim,
 * unless this render locks it: the finger is let go first, with no velocity, so a new prop or aim
 * of the same render is followed, and a prop only remembered before is not.
 *
 * @param ctx - Domain context of the ui plugin.
 * @param state - The layout state, which keeps the patches.
 * @param container - The scroll element.
 * @param content - Its content element.
 * @param motion - Its motion, placed.
 */
function settle(
  ctx: UiCtx,
  state: LayoutState,
  container: Element,
  content: Element,
  motion: ScrollMotion
): void {
  motion.glideMs = glideMsOf(container);
  motion.locked = lockedOf(container);
  resize(motion, maxOf(container, content, motion.axis));

  // Ends this render made hard drop their pull, before a lock lets the finger go.
  if (softWindow(container, motion) === 0) harden(container, motion);

  // A lock lets go of the finger before the prop is followed: the press's samples are no longer
  // the scroll's, so it stands, springs back from past a soft end with no velocity, or glides to
  // the stop nearest to where it stands.
  if (motion.locked && motion.mode === "held") {
    if (state.scrolling === container.entity) state.scrolling = undefined;
    letGo(state, container, motion, false);
  }

  const asked = askedOffsetOf(container);
  const aim = aimOf(container);
  const aimed = !Object.is(aim, motion.aim);

  // The aim is taken whatever the scroll does: a held one remembers it, as it does the prop.
  if (aimed) motion.aim = aim;

  if (asked !== motion.seen || aimed) {
    motion.seen = asked;
    followOffset(motion, container, asked);
  }

  // A jump ends a glide to the prop where it was going; a snap glide after a release goes on.
  const endsGlideAtTarget = jumpsOf(container) && motion.atProp && motion.mode === "glide";

  if (endsGlideAtTarget) {
    motion.offset = motion.to;
    stop(motion);
  }

  show(ctx, state, container, content, motion);
}

/**
 * Ends a glide at its target at once, where its `offset` prop puts it, or a spring at its end,
 * its pull dropped. The game took the scroll over, as a new prop does: a finger's mark goes without a count (F300).
 *
 * @param ctx - Domain context of the ui plugin.
 * @param state - The layout state, which keeps the patches.
 * @param container - The scroll element.
 * @param content - Its content element.
 * @param motion - Its motion, gliding or springing.
 */
function standAtTarget(
  ctx: UiCtx,
  state: LayoutState,
  container: Element,
  content: Element,
  motion: ScrollMotion
): void {
  if (motion.mode === "glide") motion.offset = motion.to;

  motion.over = 0;
  motion.finger = false;
  stop(motion);
  show(ctx, state, container, content, motion);
}

/**
 * Settles every scroll on what the solve and the render of this frame gave it. A scroll the solve
 * just spawned takes its place at its `offset` prop and records its `aim`. A placed one keeps
 * inside a new range at once, a running glide's target too, and glides to a new `offset` prop, or
 * to the same one under a new `aim`, in `glideMs` when it gives one; the same value and aim on a
 * re-render do nothing, `jump` ends a glide to the prop at its target, and a scroll the finger
 * holds only remembers the prop and the aim; a render that locks it lets the finger go first. A
 * scroll nobody sees yet (`stands`: a root built aside or held warm) stands at its target at once
 * instead of gliding, and at its end instead of springing, so neither plays hidden or at its open.
 * A scroll left moving wakes the loop the way `stepScroll` does: not at a time scale of 0, where it
 * stands.
 *
 * @param ctx - Domain context of the ui plugin.
 * @param state - The layout state, which keeps the patches.
 * @param containers - The live scroll elements.
 * @param lookup - How a child entity becomes its element.
 * @param time - The frame's `Time`.
 * @param stands - Whether a scroll is not on the screen yet; none for every scroll on it.
 */
export function settleScroll(
  ctx: UiCtx,
  state: LayoutState,
  containers: readonly Element[],
  lookup: ElementLookup,
  time: Readonly<Time>,
  stands?: (container: Element) => boolean
): void {
  let moving = false;

  // Per solve: an indexed walk, no iterator, also cold.
  // eslint-disable-next-line unicorn/no-for-loop -- the indexed walk allocates nothing, also cold.
  for (let index = 0; index < containers.length; index += 1) {
    const container = containers[index];
    const motion = container?.scroll;
    const content = container === undefined ? undefined : contentOf(container, lookup);

    if (container === undefined || motion === undefined || content === undefined) continue;

    if (motion.placed) settle(ctx, state, container, content, motion);
    else place(ctx, container, content, motion);

    const playsHidden = motion.mode === "glide" || motion.mode === "spring";

    if (playsHidden && stands?.(container) === true) {
      standAtTarget(ctx, state, container, content, motion);
    }

    if (motion.mode !== "still") moving = true;
  }

  if (moving && time.delta > 0) ctx.deps.time.wake();
}

/**
 * Re-clamps a live windowed scroll to the content height of its new rows before its range is
 * cut, so a list that shrank below the window moves up in the same frame. A glide to the prop
 * that the new range re-aims starts again from where the list stands, over the `glideMs` of this
 * render.
 *
 * @param ctx - Domain context of the ui plugin.
 * @param state - The layout state, which keeps the patches.
 * @param container - The live scroll element.
 * @param contentHeight - `rows × rowHeight` of this render.
 * @param lookup - How a child entity becomes its element.
 * @returns The offset the content stands at, 0 and below, as `Scroll` holds it.
 */
export function clampScroll(
  ctx: UiCtx,
  state: LayoutState,
  container: Element,
  contentHeight: number,
  lookup: ElementLookup
): number {
  const motion = container.scroll;
  const content = contentOf(container, lookup);

  // A live scroll was placed by the solve that spawned it; before that it stands at 0.
  if (motion === undefined || !motion.placed || content === undefined) return 0;

  // The glideMs of this render, which settle reads only after this: a glide re-aimed here takes it.
  motion.glideMs = glideMsOf(container);
  resize(motion, extent(scrolledLength(container, content, "y", contentHeight), container.rect.h));

  // A list whose rows no longer run past its window has hard ends: its pull is dropped now.
  if (softWindow(container, motion) === 0) harden(container, motion);

  show(ctx, state, container, content, motion);

  return 0 - Math.round(motion.offset);
}

/**
 * Puts a placed scroll at an offset at once, inside its range: a fling, a glide or a spring stops,
 * a pull past a soft end is dropped, the scroll no longer follows its `offset` prop, and
 * `ScrollState` says it stands; a finger's motion it stops counts no rest (F300). A finger that
 * holds it goes on from there.
 *
 * @param ctx - Domain context of the ui plugin.
 * @param state - The layout state, which keeps the patches.
 * @param container - The scroll element.
 * @param to - Where it goes, from the start; `NaN` leaves it where it is.
 * @param lookup - How a child entity becomes its element.
 * @returns True when the scroll took it; false before its first solve placed it.
 */
export function scrollTo(
  ctx: UiCtx,
  state: LayoutState,
  container: Element,
  to: number,
  lookup: ElementLookup
): boolean {
  const motion = container.scroll;
  const content = contentOf(container, lookup);

  if (motion === undefined || !motion.placed || content === undefined) return false;

  motion.offset = within(Number.isNaN(to) ? motion.offset : to, motion.max);
  motion.over = 0;
  motion.atProp = false;
  motion.finger = false;
  stop(motion);
  show(ctx, state, container, content, motion);
  ctx.deps.time.wake();

  return true;
}
