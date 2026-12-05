import { afterEach, describe, expect, it, vi } from "vitest";
import { Pressed } from "../../../input/components";
import type { Time } from "../../../time/types";
import { Scroll, ScrollState, type ScrollStateValue } from "../../components";
import type { Element, UiNode } from "../../jsx/types";
import type * as ScrollModule from "../../layout/scroll";
import type { ElementLookup, LayoutState } from "../../layout/types";
import type { UiCtx } from "../../types";
import {
  type DrawnApp,
  type DrawnPixi,
  type DrawnPoint,
  pointer,
  settle as settleDrawn,
  startDrawnApp,
  step
} from "../drawn-app";
import {
  FREE_TRACK,
  find,
  frames,
  type GlideTold,
  glideNode,
  mount,
  moveTo,
  PINNED,
  poseOf,
  press,
  ROW,
  release,
  renderRoot,
  type ScrollApp,
  startScrollApp,
  stateOf,
  TRACK,
  WINDOW,
  WINDOW_ROWS
} from "../scroll-app";

// ---------------------------------------------------------------------------
// Integration: soft scroll ends (change 2026-12-04-f299-soft-scroll-edges,
// E1–E10, T1). A scroll without `snap`, with something to scroll and without
// `edges="hard"` follows the finger past an end through the rubber band and
// springs back. Real world, real Yoga, plain Bun, inert renderer; a finger lands
// the way `input` lands it, except E9, where a real pointer goes through `input`.
// ---------------------------------------------------------------------------

/** What the settle of the solve was last called with. */
type SettleCall = {
  settle: typeof ScrollModule.settleScroll | undefined;
  ctx: UiCtx | undefined;
  state: LayoutState | undefined;
  containers: readonly Element[] | undefined;
  lookup: ElementLookup | undefined;
  time: Readonly<Time> | undefined;
};

/** The settle as `ui` calls it, and what it was last called with. */
const call = vi.hoisted(
  (): SettleCall => ({
    settle: undefined,
    ctx: undefined,
    state: undefined,
    containers: undefined,
    lookup: undefined,
    time: undefined
  })
);

// The solve hands the settle its context, state, containers, lookup and time: E6e calls the real
// settle with them, T1 reads the motion record of a live strip.
vi.mock("../../layout/scroll", async importOriginal => {
  const actual = await importOriginal<typeof ScrollModule>();

  call.settle = actual.settleScroll;

  return {
    ...actual,
    settleScroll: (...args: Parameters<typeof actual.settleScroll>): void => {
      [call.ctx, call.state, call.containers, call.lookup, call.time] = args;
      actual.settleScroll(...args);
    }
  };
});

/** The largest offset of the free strip: 3000 u of track in a 306 u window. */
const FREE_MAX = FREE_TRACK - PINNED;

/** The largest offset of the glide strip: the board's 696 u track in a 306 u window. */
const GLIDE_MAX = TRACK - PINNED;

/** The most a fling runs past an end of a 306 u window: w/8, rounded up. */
const OVERSHOOT = Math.ceil(PINNED / 8);

/** The app of the running test, stopped after it. */
let running: ScrollApp | undefined;

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await running?.stop();
  running = undefined;
});

/**
 * Starts the fixture, mounts one screen and keeps the app for the teardown.
 *
 * @param screen - The projection to mount.
 * @returns The app.
 */
async function start(screen: string): Promise<ScrollApp> {
  running = await startScrollApp();
  mount(running, screen);

  return running;
}

/**
 * The rubber band of the spec: how far the content shows past an end for a finger `distance` past
 * it in a window of `window`.
 *
 * @param distance - How far the finger is past the end.
 * @param window - The window length.
 * @returns How far the content shows past the end.
 */
function band(distance: number, window: number): number {
  return (1 - 1 / ((distance * 0.55) / window + 1)) * window;
}

/**
 * The slope of the rubber band of the spec `distance` past an end: what a release velocity is
 * scaled by.
 *
 * @param distance - How far the finger is past the end.
 * @param window - The window length.
 * @returns The slope.
 */
function slope(distance: number, window: number): number {
  return 0.55 / ((distance * 0.55) / window + 1) ** 2;
}

/**
 * Where one 16 ms frame of the spec's critically damped spring (ω 0.018 a ms) takes a pull.
 *
 * @param pulled - The pull before the frame.
 * @param velocity - Its velocity, units a ms.
 * @returns The pull after the frame.
 */
function springStep(pulled: number, velocity: number): number {
  return (pulled + (velocity + 0.018 * pulled) * 16) * Math.exp(-0.018 * 16);
}

/**
 * The `over` of a scroll as a game reads it.
 *
 * @param app - The running app.
 * @param key - The key of the scroll.
 * @returns `ScrollState.over`, NaN when it has none.
 */
function overOf(app: ScrollApp, key: string): number {
  return stateOf(app, key)?.over ?? Number.NaN;
}

/**
 * Renders the glide strip again with what the render tells it, and steps that frame.
 *
 * @param app - The running app.
 * @param told - What the render tells the strip.
 */
function tell(app: ScrollApp, told: GlideTold): void {
  renderRoot(app, "glide", glideNode(told));
}

/**
 * Holds the glide strip, which stands on 318, with the finger 100 u past its end (390).
 *
 * @param app - The running app.
 */
function holdGlidePast(app: ScrollApp): void {
  press(app, "glider", 500, 900);
  // 500 − 328 = 172 u against the finger: 318 + 172 = 490, 100 past 390.
  moveTo(app, 328, 900);
}

/**
 * Lets the glide strip spring back from 100 u past its end: the finger rests, then lifts with no
 * velocity, and two spring frames run.
 *
 * @param app - The running app.
 */
function springGlide(app: ScrollApp): void {
  holdGlidePast(app);
  frames(app, 3);
  release(app, "glider");
  frames(app, 2);
}

/**
 * Collects `ScrollState` of a scroll for some frames, one frame stepped before each read.
 *
 * @param app - The running app.
 * @param key - The key of the scroll.
 * @param count - How many frames.
 * @returns The states, in frame order.
 */
function statesOver(app: ScrollApp, key: string, count: number): ScrollStateValue[] {
  const states: ScrollStateValue[] = [];

  for (let frame = 0; frame < count; frame += 1) {
    frames(app, 1);

    const shown = stateOf(app, key);

    if (shown !== undefined) states.push({ ...shown });
  }

  return states;
}

/**
 * The live scroll element of a key, from the containers the last settle was handed.
 *
 * @param app - The running app.
 * @param key - The key of the scroll.
 * @returns The element.
 */
function elementOf(app: ScrollApp, key: string): Element {
  const entity = find(app, key);
  const element = call.containers?.find(container => container.entity === entity);

  if (element === undefined) throw new Error(`the settle never ran over "${key}"`);

  return element;
}

/**
 * The node of a keyed element in a tree.
 *
 * @param node - Where to look.
 * @param key - The key.
 * @returns The node, or `undefined`.
 */
function nodeOf(node: UiNode, key: string): UiNode | undefined {
  if (node.key === key) return node;

  for (const child of node.children) {
    const found = nodeOf(child, key);

    if (found !== undefined) return found;
  }

  return undefined;
}

describe("E1: drag past an end", () => {
  it("E1: follows the finger through the rubber band past either end, and drops it inside", async () => {
    // Bug caught: the strip stops hard at its end, runs past it one to one with the finger, shows
    // the pull in `offset`, or keeps a pull once the finger is back inside the range.
    const app = await start("free");

    app.ui.scroll("free", FREE_MAX);
    press(app, "free", 500, 900);
    moveTo(app, 400, 900);

    const past = Math.round(band(100, PINNED));

    expect(past).toBe(47);
    expect(stateOf(app, "free")).toEqual({
      offset: FREE_MAX,
      max: FREE_MAX,
      moving: true,
      over: past,
      rests: 0
    });
    expect(poseOf(app, "free")?.x).toBe(-(FREE_MAX + past));

    moveTo(app, 600, 900);

    expect(stateOf(app, "free")).toEqual({
      offset: FREE_MAX - 100,
      max: FREE_MAX,
      moving: true,
      over: 0,
      rests: 0
    });

    // 100 u before the start: the whole range against the finger, and 100 more.
    moveTo(app, 500 + FREE_MAX + 100, 900);

    expect(stateOf(app, "free")).toEqual({
      offset: 0,
      max: FREE_MAX,
      moving: true,
      over: -past,
      rests: 0
    });
    expect(poseOf(app, "free")?.x).toBe(past);
  });
});

describe("E2: a finger catches a spring", () => {
  it("E2: holds the strip where it is seen in the press frame and stops the spring", async () => {
    // Bug caught: the press takes the offset alone as its start, so the content jumps back to the
    // end under the finger; or the spring goes on under the finger.
    const app = await start("glide");

    springGlide(app);

    const before = poseOf(app, "glider")?.x ?? 0;

    press(app, "glider", 500, 900);

    const caught = poseOf(app, "glider")?.x ?? 0;

    expect(Math.abs(caught - before)).toBeLessThanOrEqual(1);
    expect(stateOf(app, "glider")?.moving).toBe(true);

    frames(app, 5);

    expect(poseOf(app, "glider")?.x).toBe(caught);
  });

  it("E2b: catches a spring the content grew under where it is drawn", async () => {
    // Bug caught: the catch takes the offset as the end it was pulled past, but a new range left
    // the offset inside it, so the press jumps the content by the band's inverse of the pull.
    const app = await start("glide");

    springGlide(app);
    tell(app, { at: 318, track: TRACK + 300 });

    expect(overOf(app, "glider")).toBeGreaterThan(0);

    const before = poseOf(app, "glider")?.x ?? 0;

    press(app, "glider", 500, 900);

    const caught = poseOf(app, "glider")?.x ?? 0;

    expect(Math.abs(caught - before)).toBeLessThanOrEqual(1);
    expect(stateOf(app, "glider")).toMatchObject({ max: GLIDE_MAX + 300, moving: true, over: 0 });

    frames(app, 5);

    expect(poseOf(app, "glider")?.x).toBe(caught);
  });
});

describe("E3: release past an end", () => {
  it("E3a: springs back from where it was let go still, never out, and asks for nothing at rest", async () => {
    // Bug caught: the release stops past the end for good, jumps to the end, springs out first,
    // never comes to rest, or keeps writing ScrollState after it rested.
    const app = await start("glide");

    holdGlidePast(app);
    frames(app, 3);
    release(app, "glider");

    expect(stateOf(app, "glider")?.moving).toBe(true);

    const overs = [
      overOf(app, "glider"),
      ...statesOver(app, "glider", 30).map(shown => shown.over)
    ];

    expect(overs[0]).toBeGreaterThan(0);

    for (let frame = 1; frame < overs.length; frame += 1) {
      expect(overs[frame]).toBeLessThanOrEqual(overs[frame - 1] ?? 0);
    }

    for (let frame = 5; frame < overs.length; frame += 1) {
      const earlier = overs[frame - 5] ?? 0;

      if (earlier > 0) expect(overs[frame]).toBeLessThan(earlier);
    }

    expect(stateOf(app, "glider")).toEqual({
      offset: GLIDE_MAX,
      max: GLIDE_MAX,
      moving: false,
      over: 0,
      rests: 1
    });

    const set = vi.spyOn(app.world.ecs, "set");

    frames(app, 10);

    expect(set.mock.calls.filter(written => written[1] === ScrollState)).toHaveLength(0);
  });

  it("E3b: carries a quick outward release on past where it was let go, then rests", async () => {
    // Bug caught: the release velocity is dropped, so a flick out past the end stops dead and only
    // springs back; or it is not scaled by the band, so the strip shoots far past.
    const app = await start("free");

    app.ui.scroll("free", FREE_MAX);
    // 50 u past the end in two frames: 1.5625 u a ms outward.
    press(app, "free", 500, 900);
    moveTo(app, 470, 900);
    moveTo(app, 450, 900);

    const held = overOf(app, "free");

    release(app, "free");

    // The release frame springs once from rb(50) with 1.5625 × rb'(50) u a ms: 33, not 25.
    expect(held).toBe(Math.round(band(50, PINNED)));
    expect(overOf(app, "free")).toBe(
      Math.round(springStep(band(50, PINNED), 1.5625 * slope(50, PINNED)))
    );
    expect(overOf(app, "free")).toBeGreaterThan(held);

    frames(app, 60);

    expect(stateOf(app, "free")).toEqual({
      offset: FREE_MAX,
      max: FREE_MAX,
      moving: false,
      over: 0,
      rests: 1
    });
  });

  it("E3c: hands a quick inward release past the end to a fling inside the range", async () => {
    // Bug caught: the spring crosses the end and shows a pull before the start of the far side,
    // or stops on the end, losing the velocity of the flick back in.
    const app = await start("free");

    app.ui.scroll("free", FREE_MAX);
    // 200 u past the end, a rest, then back to 20 u past it at 2.8 u a ms inward.
    press(app, "free", 500, 900);
    moveTo(app, 300, 900);
    frames(app, 3);
    moveTo(app, 440, 900);
    moveTo(app, 480, 900);
    release(app, "free");
    frames(app, 1);

    const flung = stateOf(app, "free");

    expect(flung?.over).toBe(0);
    expect(flung?.moving).toBe(true);
    expect(flung?.offset).toBeGreaterThan(0);
    expect(flung?.offset).toBeLessThan(FREE_MAX);
  });
});

/**
 * Flings the free strip at 2.5 u a ms from 200 u before an end toward it, then records its
 * state for 80 frames, long enough to rest.
 *
 * @param app - The running app.
 * @param towardEnd - True toward `max`, false toward 0.
 * @returns The states after the release, in frame order.
 */
function flingInto(app: ScrollApp, towardEnd: boolean): ScrollStateValue[] {
  const way = towardEnd ? -40 : 40;

  app.ui.scroll("free", towardEnd ? FREE_MAX - 200 : 200);
  press(app, "free", 500, 900);
  moveTo(app, 500 + way, 900);
  moveTo(app, 500 + 2 * way, 900);
  release(app, "free");

  return statesOver(app, "free", 80);
}

describe("E4: a fling reaches an end", () => {
  it("E4a: runs past the end by at most w/8 and springs back to rest on it", async () => {
    // Bug caught: the fling stops dead on the end, runs past it without a bound, or springs back
    // to somewhere else than the end.
    const app = await start("free");
    const states = flingInto(app, true);
    const peak = Math.max(...states.map(shown => shown.over ?? 0));
    const firstStill = states.findIndex(shown => !shown.moving);

    expect(peak).toBeGreaterThan(0);
    expect(peak).toBeLessThanOrEqual(OVERSHOOT);
    // It stops only after it ran past the end, never on the end while it still had speed.
    expect(states.slice(0, firstStill).some(shown => (shown.over ?? 0) > 0)).toBe(true);
    expect(stateOf(app, "free")).toEqual({
      offset: FREE_MAX,
      max: FREE_MAX,
      moving: false,
      over: 0,
      rests: 1
    });
  });

  it("E4b: runs before the start by at most w/8 and springs back to rest on 0", async () => {
    // Bug caught: the start of the strip is hard while its end is soft, or the pull before the
    // start has the wrong sign.
    const app = await start("free");
    const states = flingInto(app, false);
    const peak = Math.min(...states.map(shown => shown.over ?? 0));

    expect(peak).toBeLessThan(0);
    expect(peak).toBeGreaterThanOrEqual(-OVERSHOOT);
    expect(stateOf(app, "free")).toEqual({
      offset: 0,
      max: FREE_MAX,
      moving: false,
      over: 0,
      rests: 1
    });
  });
});

describe("E5: the spring step", () => {
  it("E5: holds a spring at a time scale of 0 and goes on once time runs again", async () => {
    // Bug caught: the spring runs on the wall clock, or a frame of no time rests it early.
    const app = await start("glide");

    springGlide(app);

    const held = overOf(app, "glider");

    app.time.setScale(0);

    for (let frame = 0; frame < 5; frame += 1) {
      frames(app, 1);
      expect(overOf(app, "glider")).toBe(held);
    }

    app.time.setScale(1);
    frames(app, 1);

    expect(overOf(app, "glider")).toBeLessThan(held);
  });

  it("E5: never leaves a pull of the wrong sign after a long frame across the end", async () => {
    // Bug caught: the exact step of a 100 ms frame runs the spring across the end, so the strip
    // shows a pull before the start of the far side, a negative `over` past the end.
    const app = await start("free");

    app.ui.scroll("free", FREE_MAX);
    // 300 u past the end, a rest, then back to 84 u past it at 3.4 u a ms inward.
    press(app, "free", 500, 900);
    moveTo(app, 200, 900);
    frames(app, 3);
    moveTo(app, 308, 900);
    moveTo(app, 416, 900);
    release(app, "free");

    expect(overOf(app, "free")).toBeGreaterThan(0);

    app.time.step(100);

    // Across the end within the frame: the pull is gone, the strip on its end, not 5 u before it.
    expect(stateOf(app, "free")).toMatchObject({ offset: FREE_MAX, over: 0 });
    expect(poseOf(app, "free")?.x).toBe(-FREE_MAX);
  });
});

describe("E6: what drops the pull", () => {
  it.each([
    { what: "a new offset prop", told: { at: 0 }, moving: true, restsAt: 0 },
    { what: "a new aim", told: { at: 318, aim: "order-7" }, moving: true, restsAt: 318 },
    {
      what: "a new offset prop with jump",
      told: { at: 100, jump: true },
      moving: false,
      restsAt: 100
    }
  ])("E6a: drops the pull of a spring at once for $what, then glides or stands as before", async ({
    told,
    moving,
    restsAt
  }) => {
    // Bug caught: the glide to the prop starts from the end with the pull still added, so the
    // content jumps by the pull; or the spring and the glide both run.
    const app = await start("glide");

    springGlide(app);

    expect(overOf(app, "glider")).toBeGreaterThan(0);

    tell(app, told);

    expect(stateOf(app, "glider")).toMatchObject({ over: 0, moving });

    frames(app, 40);

    expect(stateOf(app, "glider")).toEqual({
      offset: restsAt,
      max: GLIDE_MAX,
      moving: false,
      over: 0,
      rests: 0
    });
  });

  it("E6b: drops the pull and stands where app.ui.scroll puts a springing strip", async () => {
    // Bug caught: the program's scroll keeps the pull, or the spring goes on after it.
    const app = await start("glide");

    springGlide(app);

    expect(app.ui.scroll("glider", 200)).toBe(true);
    expect(stateOf(app, "glider")).toEqual({
      offset: 200,
      max: GLIDE_MAX,
      moving: false,
      over: 0,
      rests: 0
    });
    expect(poseOf(app, "glider")?.x).toBe(-200);

    frames(app, 5);

    expect(stateOf(app, "glider")).toEqual({
      offset: 200,
      max: GLIDE_MAX,
      moving: false,
      over: 0,
      rests: 0
    });
  });

  it("E6c: drops the pull of a spring whose content no longer runs past the window", async () => {
    // Bug caught: a strip with nothing to scroll keeps springing, or shows a pull it can no longer
    // have.
    const app = await start("glide");

    springGlide(app);
    tell(app, { at: 318, track: PINNED });

    expect(stateOf(app, "glider")).toEqual({ offset: 0, max: 0, moving: false, over: 0, rests: 1 });
    expect(poseOf(app, "glider")?.x).toBe(0);
  });

  it("E6c: glides a springing strip a render gives snap to its nearest stop, with no pull", async () => {
    // Bug caught: a strip with stops keeps the pull of its soft end, or springs back instead of
    // snapping.
    const app = await start("glide");

    springGlide(app);
    tell(app, { at: 318, snap: [0, 318] });

    expect(stateOf(app, "glider")).toEqual({
      offset: GLIDE_MAX,
      max: GLIDE_MAX,
      moving: true,
      over: 0,
      rests: 0
    });

    frames(app, 40);

    expect(stateOf(app, "glider")).toEqual({
      offset: 318,
      max: GLIDE_MAX,
      moving: false,
      over: 0,
      rests: 1
    });
  });

  it('E6c: stands a springing strip a render gives edges="hard" on its end at once', async () => {
    // Bug caught: the hard end lets the spring run on, or keeps the pull.
    const app = await start("glide");

    springGlide(app);
    tell(app, { at: 318, edges: "hard" });

    expect(stateOf(app, "glider")).toEqual({
      offset: GLIDE_MAX,
      max: GLIDE_MAX,
      moving: false,
      over: 0,
      rests: 1
    });
    expect(poseOf(app, "glider")?.x).toBe(-GLIDE_MAX);
  });

  it('E6c: keeps holding a strip a render gives edges="hard", with no pull from then on', async () => {
    // Bug caught: the hard end lets the finger go, or the finger still pulls the strip past it.
    const app = await start("glide");

    holdGlidePast(app);
    tell(app, { at: 318, edges: "hard" });

    expect(stateOf(app, "glider")).toEqual({
      offset: GLIDE_MAX,
      max: GLIDE_MAX,
      moving: true,
      over: 0,
      rests: 0
    });

    moveTo(app, 228, 900);

    expect(stateOf(app, "glider")).toEqual({
      offset: GLIDE_MAX,
      max: GLIDE_MAX,
      moving: true,
      over: 0,
      rests: 0
    });
  });

  it("E6d: springs back from where it is seen when a lock lets go of a finger past the end", async () => {
    // Bug caught: the lock drops the pull at once, so the content jumps to the end; or it stands
    // past the end for good.
    const app = await start("glide");

    holdGlidePast(app);

    const held = overOf(app, "glider");

    tell(app, { at: 318, locked: true });

    const locked = overOf(app, "glider");

    expect(held).toBe(47);
    expect(locked).toBeGreaterThanOrEqual(0.95 * held);
    expect(locked).toBeLessThanOrEqual(held);
    expect(stateOf(app, "glider")?.moving).toBe(true);

    frames(app, 30);

    expect(stateOf(app, "glider")).toEqual({
      offset: GLIDE_MAX,
      max: GLIDE_MAX,
      moving: false,
      over: 0,
      rests: 1
    });
  });

  it("E6d: lets a spring the lock finds running go on to rest", async () => {
    // Bug caught: the lock stops the spring where it is, past the end, or drops the pull at once.
    const app = await start("glide");

    springGlide(app);

    const before = overOf(app, "glider");

    tell(app, { at: 318, locked: true });

    expect(overOf(app, "glider")).toBeGreaterThan(0);
    expect(overOf(app, "glider")).toBeLessThan(before);

    frames(app, 30);

    expect(stateOf(app, "glider")).toEqual({
      offset: GLIDE_MAX,
      max: GLIDE_MAX,
      moving: false,
      over: 0,
      rests: 1
    });
  });

  it("E6e: stands a springing scroll nobody sees yet on its end, and asks for no frame", async () => {
    // Bug caught: a spring of a window held warm plays hidden, waking the loop, and is seen
    // springing at the open. A held root can neither be dragged nor found by key, so the settle of
    // the solve is called with the arguments `ui` handed it and a `stands` that answers true.
    const app = await start("glide");

    springGlide(app);

    const { settle, ctx, state, lookup, time } = call;

    if (settle === undefined || ctx === undefined || state === undefined) {
      throw new Error("the settle never ran");
    }

    if (lookup === undefined || time === undefined) throw new Error("the settle never ran");

    const wakes = app.time.wakes();

    settle(ctx, state, [elementOf(app, "glider")], lookup, time, () => true);

    expect(stateOf(app, "glider")).toEqual({
      offset: GLIDE_MAX,
      max: GLIDE_MAX,
      moving: false,
      over: 0,
      rests: 0
    });
    expect(app.time.wakes()).toBe(wakes);
  });

  it("E6f: keeps the offset and the spring when the content grows under it", async () => {
    // Bug caught: a new range stops the spring, drops its pull, or moves the offset.
    const app = await start("glide");

    springGlide(app);

    const before = overOf(app, "glider");

    tell(app, { at: 318, track: TRACK + 300 });

    expect(stateOf(app, "glider")).toMatchObject({
      offset: GLIDE_MAX,
      max: GLIDE_MAX + 300,
      moving: true
    });
    expect(overOf(app, "glider")).toBeGreaterThan(0);
    expect(overOf(app, "glider")).toBeLessThan(before);

    frames(app, 30);

    expect(stateOf(app, "glider")).toEqual({
      offset: GLIDE_MAX,
      max: GLIDE_MAX + 300,
      moving: false,
      over: 0,
      rests: 1
    });
  });
});

describe("E7: what readers see", () => {
  it("E7: cuts the rows of a windowed list at its end while it is pulled past it", async () => {
    // Bug caught: the pull reaches `Scroll`, so the window cuts rows past the last one.
    const app = await start("rows");
    const max = WINDOW_ROWS * ROW - WINDOW;

    app.ui.scroll("rows", max);
    press(app, "rows", 500, 1500);
    moveTo(app, 500, 1400);

    expect(overOf(app, "rows")).toBe(Math.round(band(100, WINDOW)));
    expect(app.world.ecs.get(find(app, "rows"), Scroll)?.offset).toBe(-max);
    expect(app.ui.find(`r${WINDOW_ROWS - 1}`)).toBeDefined();
    expect(app.ui.find(`r${WINDOW_ROWS}`)).toBeUndefined();
  });
});

/** The drawn app of the running E9 test, stopped after it. */
let drawn: DrawnApp | undefined;

afterEach(async () => {
  await drawn?.stop();
  drawn = undefined;
});

/**
 * Starts the drawn app on the ward, mounts a screen of nested scrolls over it and keeps the app.
 *
 * @param screen - The projection to mount.
 * @returns The app and its Pixi.
 */
async function startNested(screen: string): Promise<{ app: DrawnApp; pixi: DrawnPixi }> {
  const started = await startDrawnApp();

  drawn = started.app;
  started.app.world.projection.mount([screen], { kind: "plugin", name: "test" });
  await settleDrawn(started.app, 3);

  return started;
}

/**
 * Puts a real finger down and moves it in four steps, a frame after each, without lifting it.
 *
 * @param app - The running app.
 * @param pixi - Its Pixi.
 * @param from - Where the finger goes down.
 * @param to - Where it ends.
 */
function holdFinger(app: DrawnApp, pixi: DrawnPixi, from: DrawnPoint, to: DrawnPoint): void {
  pointer(app, pixi, "pointerdown", from);
  step(app);

  for (let move = 1; move <= 4; move += 1) {
    pointer(app, pixi, "pointermove", {
      x: from.x + ((to.x - from.x) * move) / 4,
      y: from.y + ((to.y - from.y) * move) / 4
    });
    step(app);
  }
}

/**
 * Where a scroll of the drawn app stands, as a game reads it.
 *
 * @param app - The running app.
 * @param key - The key of the scroll.
 * @returns Its `ScrollState`.
 */
function drawnState(app: DrawnApp, key: string): ScrollStateValue | undefined {
  // eslint-disable-next-line unicorn/no-array-callback-reference -- `ui.find` takes a key, not a callback.
  return app.world.ecs.get(app.ui.find(key) ?? 0, ScrollState);
}

describe("E9: nested scrolls", () => {
  it("E9a: pulls an x strip inside a y page past its end, and leaves the page alone", async () => {
    // Bug caught: the move the strip's end gives passes on to the page, or the page takes the press.
    const { app, pixi } = await startNested("drawn.shelf");

    holdFinger(app, pixi, { x: 150, y: 200 }, { x: -1500, y: 220 });

    expect(drawnState(app, "shelf")).toMatchObject({ offset: 600, max: 600, moving: true });
    expect(drawnState(app, "shelf")?.over).toBeGreaterThan(0);
    expect(drawnState(app, "shelfPage")).toEqual({
      offset: 0,
      max: 600,
      moving: false,
      over: 0,
      rests: 0
    });
    expect(app.world.ecs.has(app.ui.find("shelfPage") ?? 0, Pressed)).toBe(false);
  });

  it("E9b: pulls a y list inside a y page past its end, and leaves the page alone", async () => {
    // Bug caught: the list at its end hands the rest of the move to the page around it on the same
    // axis, or the page takes the press.
    const { app, pixi } = await startNested("drawn.listInPage");

    holdFinger(app, pixi, { x: 540, y: 380 }, { x: 540, y: -500 });

    expect(drawnState(app, "innerList")).toMatchObject({ offset: 600, max: 600, moving: true });
    expect(drawnState(app, "innerList")?.over).toBeGreaterThan(0);
    expect(drawnState(app, "outerPage")).toEqual({
      offset: 0,
      max: 600,
      moving: false,
      over: 0,
      rests: 0
    });
    expect(app.world.ecs.has(app.ui.find("outerPage") ?? 0, Pressed)).toBe(false);
  });
});

describe("E10: hard ends as before", () => {
  it("E10: stops a snap strip at its end with no pull", async () => {
    // Bug caught: a strip with stops gets a soft end, so its snap glide starts past the end.
    const app = await start("strip");

    press(app, "strip", 500, 900);
    moveTo(app, 328, 900);

    expect(stateOf(app, "strip")).toEqual({
      offset: 390,
      max: 390,
      moving: true,
      over: 0,
      rests: 0
    });
    expect(poseOf(app, "strip")?.x).toBe(-390);
  });

  it('E10: stops a strip with edges="hard" at its end with no pull', async () => {
    // Bug caught: `edges="hard"` is ignored and the strip gives at its end.
    const app = await start("hardFree");

    app.ui.scroll("hardFree", FREE_MAX);
    press(app, "hardFree", 500, 900);
    moveTo(app, 400, 900);

    expect(stateOf(app, "hardFree")).toEqual({
      offset: FREE_MAX,
      max: FREE_MAX,
      moving: true,
      over: 0,
      rests: 0
    });
    expect(poseOf(app, "hardFree")?.x).toBe(-FREE_MAX);
  });

  it("E10: never pulls a strip with nothing to scroll", async () => {
    // Bug caught: content that fits its window rubber-bands under the finger.
    const app = await start("glide");

    tell(app, { at: 0, track: PINNED });
    press(app, "glider", 500, 900);
    moveTo(app, 400, 900);

    expect(stateOf(app, "glider")).toEqual({ offset: 0, max: 0, moving: true, over: 0, rests: 0 });
    expect(poseOf(app, "glider")?.x).toBe(0);
  });
});

describe("T1: the tree", () => {
  it("T1: carries the pull of a scroll in its record, a small pull before the start as 0, not -0", async () => {
    // Bug caught: `tree()` leaves `over` out, reads it unrounded, or `tree()` or ScrollState hands
    // a reader -0, which `Object.is` and a JSON diff tell from 0.
    const app = await start("free");

    app.ui.scroll("free", FREE_MAX);
    press(app, "free", 500, 900);
    moveTo(app, 400, 900);

    expect(nodeOf(app.ui.tree(), "free")?.scroll).toEqual({
      axis: "x",
      offset: FREE_MAX,
      max: FREE_MAX,
      moving: true,
      over: 47,
      rests: 0
    });

    const motion = elementOf(app, "free").scroll;

    if (motion === undefined) throw new Error("the free strip has no motion");

    motion.over = -0.3;

    expect(Object.is(nodeOf(app.ui.tree(), "free")?.scroll?.over, 0)).toBe(true);

    // The same pull while it springs, held by a time scale of 0: ScrollState reads 0 too.
    release(app, "free");
    app.time.setScale(0);
    motion.mode = "spring";
    motion.over = -0.3;
    motion.velocity = -0.5;
    frames(app, 1);

    expect(Object.is(stateOf(app, "free")?.over, 0)).toBe(true);
  });
});
