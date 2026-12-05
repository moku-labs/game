import { afterEach, describe, expect, it, vi } from "vitest";
import { Pressed } from "../../../input/components";
import type { Time } from "../../../time/types";
import { ScrollState, type ScrollStateValue } from "../../components";
import type { Element, UiNode } from "../../jsx/types";
import type * as ScrollModule from "../../layout/scroll";
import type { ElementLookup, LayoutState } from "../../layout/types";
import type { UiCtx } from "../../types";
import {
  FREE_TRACK,
  find,
  frames,
  GLIDE_ROWS,
  type GlideTold,
  glideNode,
  glideRowsNode,
  mount,
  moveTo,
  PINNED,
  press,
  release,
  renderRoot,
  type ScrollApp,
  startScrollApp,
  stateOf,
  TRACK
} from "../scroll-app";

// ---------------------------------------------------------------------------
// Integration: rests after a finger (change 2026-12-05-f300-scroll-rest, R1–R12,
// N1–N8, T1). `ScrollState.rests` counts the times a scroll motion a finger
// started came to rest; a game's own motion, a clamp and a still tap count
// nothing. Real world, real Yoga, plain Bun, inert renderer; a finger lands the
// way `input` lands it: `Pressed` on the scroll and the `Pointer` resource.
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

// The solve hands the settle its context, state, containers, lookup and time: N8 calls the real
// settle with them and a `stands` that answers true, the way a root built aside is settled.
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

/** The largest offset of the glide strip: the board's 696 u track in a 306 u window. */
const GLIDE_MAX = TRACK - PINNED;

/** The largest offset of the free strip: 3000 u of track in a 306 u window. */
const FREE_MAX = FREE_TRACK - PINNED;

/** The stops of the board's order strip. */
const STOPS = [0, 318, GLIDE_MAX];

/** The app of the running test, stopped after it. */
let running: ScrollApp | undefined;

afterEach(async () => {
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
 * Renders the glide strip again with what the render tells it, and steps that frame.
 *
 * @param app - The running app.
 * @param told - What the render tells the strip.
 */
function tell(app: ScrollApp, told: GlideTold): void {
  renderRoot(app, "glide", glideNode(told));
}

/**
 * The rest count of a scroll as a game reads it.
 *
 * @param app - The running app.
 * @param key - The key of the scroll.
 * @returns `ScrollState.rests`, NaN when it has none.
 */
function restsOf(app: ScrollApp, key: string): number {
  return stateOf(app, key)?.rests ?? Number.NaN;
}

/**
 * Drags a strip on x from 500 to `to` and lets it go with no velocity: the finger rests for three
 * frames, more than 50 ms, before it lifts.
 *
 * @param app - The running app.
 * @param key - The key of the strip.
 * @param to - Where the finger ends, on x.
 */
function dragAndRest(app: ScrollApp, key: string, to: number): void {
  press(app, key, 500, 900);
  moveTo(app, to, 900);
  frames(app, 3);
  release(app, key);
}

/**
 * Flings a strip on x: the finger goes 80 u in two frames, 2.5 u a ms, toward `max` when `forward`.
 *
 * @param app - The running app.
 * @param key - The key of the strip.
 * @param forward - True toward `max`, false toward 0.
 */
function flick(app: ScrollApp, key: string, forward = true): void {
  const way = forward ? -40 : 40;

  press(app, key, 500, 900);
  moveTo(app, 500 + way, 900);
  moveTo(app, 500 + 2 * way, 900);
  release(app, key);
}

/**
 * Collects `ScrollState` of a scroll for some frames, one frame stepped before each read.
 *
 * @param app - The running app.
 * @param key - The key of the scroll.
 * @param count - How many frames.
 * @returns Copies of the states, in frame order.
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
 * Checks that a run of states counts one rest exactly where it stops: `before` while it moves,
 * `before + 1` from the first state that stands on.
 *
 * @param states - The states, in frame order, the first one moving.
 * @param before - The count before the motion rests.
 */
function expectOneRestAtStop(states: readonly ScrollStateValue[], before: number): void {
  const firstStill = states.findIndex(shown => !shown.moving);

  expect(states[0]?.moving).toBe(true);
  expect(firstStill).toBeGreaterThan(0);

  for (const [frame, shown] of states.entries()) {
    expect(shown.rests).toBe(frame < firstStill ? before : before + 1);
  }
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

describe("R1: a new scroll", () => {
  it("R1: reads rests 0 from its first frame", async () => {
    // Bug caught: the first ScrollState leaves `rests` out or the motion starts at another count,
    // so a game compares its own 0 with undefined and posts a rest nobody made.
    const app = await start("glide");

    expect(stateOf(app, "glider")).toEqual({
      offset: 318,
      max: GLIDE_MAX,
      moving: false,
      over: 0,
      rests: 0
    });
  });
});

describe("R2: a drag and a still release", () => {
  it("R2: counts one rest in the release frame, in the one write that says moving: false", async () => {
    // Bug caught: the rest is counted a frame late, in a second write, or not at all because the
    // mark is set only by a fling.
    const app = await start("glide");

    press(app, "glider", 500, 900);
    moveTo(app, 450, 900);
    frames(app, 3);

    expect(stateOf(app, "glider")).toEqual({
      offset: 368,
      max: GLIDE_MAX,
      moving: true,
      over: 0,
      rests: 0
    });

    const set = vi.spyOn(app.world.ecs, "set");

    release(app, "glider");

    expect(set.mock.calls.filter(written => written[1] === ScrollState)).toHaveLength(1);
    expect(stateOf(app, "glider")).toEqual({
      offset: 368,
      max: GLIDE_MAX,
      moving: false,
      over: 0,
      rests: 1
    });

    frames(app, 10);

    expect(restsOf(app, "glider")).toBe(1);
  });

  it("R2: keeps the mark of a finger that moved the strip and came back to where it pressed", async () => {
    // Bug caught: the mark is read from the offset at the release, so a finger that dragged the
    // strip away and back counts no rest.
    const app = await start("glide");

    press(app, "glider", 500, 900);
    moveTo(app, 450, 900);
    moveTo(app, 500, 900);
    frames(app, 3);
    release(app, "glider");

    expect(stateOf(app, "glider")).toEqual({
      offset: 318,
      max: GLIDE_MAX,
      moving: false,
      over: 0,
      rests: 1
    });
  });
});

describe("R3: a fling", () => {
  it("R3: keeps the count while it flings and adds one in its first still frame, once", async () => {
    // Bug caught: the rest is counted at the release instead of the stop, in every still frame,
    // or the fling clears the mark of the press that started it.
    const app = await start("free");

    app.ui.scroll("free", 1000);
    flick(app, "free");

    const states = statesOver(app, "free", 200);

    expectOneRestAtStop(states, 0);
    expect(stateOf(app, "free")).toMatchObject({ moving: false, over: 0, rests: 1 });
  });
});

describe("R4: a release past a soft end", () => {
  it("R4: counts the rest when the spring comes to rest, not before", async () => {
    // Bug caught: the spring is no finger motion to the counter, or the release past the end
    // counts at once while the content still springs back.
    const app = await start("glide");

    press(app, "glider", 500, 900);
    // 172 u against the finger: 100 past the end.
    moveTo(app, 328, 900);
    frames(app, 3);
    release(app, "glider");

    expect(stateOf(app, "glider")).toMatchObject({ moving: true, rests: 0 });

    expectOneRestAtStop(statesOver(app, "glider", 60), 0);
    expect(stateOf(app, "glider")).toEqual({
      offset: GLIDE_MAX,
      max: GLIDE_MAX,
      moving: false,
      over: 0,
      rests: 1
    });
  });
});

describe("R5: snap", () => {
  it("R5: counts the rest when the snap glide ends on its stop", async () => {
    // Bug caught: the snap glide counts as a game glide, so a strip with stops never says the
    // finger's motion rested.
    const app = await start("glide");

    tell(app, { at: 318, snap: STOPS });
    // The finger leaves it at 368, nearer to 390 than to 318.
    dragAndRest(app, "glider", 450);

    // The release frame glides its first step from 368 toward 390.
    expect(stateOf(app, "glider")).toMatchObject({ moving: true, rests: 0 });

    expectOneRestAtStop(statesOver(app, "glider", 40), 0);
    expect(stateOf(app, "glider")).toEqual({
      offset: GLIDE_MAX,
      max: GLIDE_MAX,
      moving: false,
      over: 0,
      rests: 1
    });
  });
});

describe("R6: a press that catches a moving scroll", () => {
  it("R6: counts one rest when the finger catches a game glide and lifts without moving", async () => {
    // Bug caught: the catch is taken for a still tap, so a player who stops the strip by hand never
    // tells the game where it stands now.
    const app = await start("glide");

    tell(app, { at: 0 });
    frames(app, 2);

    expect(stateOf(app, "glider")).toMatchObject({ moving: true, rests: 0 });

    press(app, "glider", 500, 900);
    frames(app, 3);
    release(app, "glider");

    expect(stateOf(app, "glider")).toMatchObject({ moving: false, over: 0, rests: 1 });
  });
});

describe("R7: a lock under the finger", () => {
  it("R7: counts the rest when the let-go spring of a locked strip comes to rest", async () => {
    // Bug caught: a lock that lets the finger go drops the mark, so the strip springs back and
    // rests while the game never hears of it.
    const app = await start("glide");

    press(app, "glider", 500, 900);
    moveTo(app, 328, 900);
    tell(app, { at: 318, locked: true });

    expect(stateOf(app, "glider")).toMatchObject({ moving: true, rests: 0 });

    expectOneRestAtStop(statesOver(app, "glider", 60), 0);
    expect(stateOf(app, "glider")).toEqual({
      offset: GLIDE_MAX,
      max: GLIDE_MAX,
      moving: false,
      over: 0,
      rests: 1
    });
  });
});

describe("R8: a track that shrinks under a fling", () => {
  it("R8: counts the rest when the fling rests in the new range", async () => {
    // Bug caught: a new range clears the mark the way the game taking over does, so a fling over a
    // list that lost items rests unseen.
    const app = await start("glide");

    tell(app, { at: 318, track: FREE_TRACK });
    flick(app, "glider");
    frames(app, 3);
    // 2500 u of track: max 2194, past where the fling runs out.
    tell(app, { at: 318, track: 2500 });

    expect(stateOf(app, "glider")).toMatchObject({ max: 2194, moving: true, rests: 0 });

    expectOneRestAtStop(statesOver(app, "glider", 200), 0);
    expect(stateOf(app, "glider")).toMatchObject({ max: 2194, moving: false, over: 0, rests: 1 });
  });
});

describe("R9: two gestures between two reads", () => {
  it("R9: adds two however seldom the game reads", async () => {
    // Bug caught: the field says only whether the last motion was a finger's, so a game that reads
    // before and after two gestures sees one change, or none.
    const app = await start("free");
    const before = restsOf(app, "free");

    dragAndRest(app, "free", 450);
    flick(app, "free", false);
    frames(app, 200);

    expect(before).toBe(0);
    expect(stateOf(app, "free")).toMatchObject({ moving: false, rests: 2 });
  });
});

describe("R10: a spring that crosses its end", () => {
  it("R10: counts one rest, when the fling it hands on to rests", async () => {
    // Bug caught: the spring's crossing ends the count early, or the spring and the fling after it
    // count once each.
    const app = await start("free");

    app.ui.scroll("free", FREE_MAX);
    // 200 u past the end, a rest, then back to 20 u past it at 2.8 u a ms inward.
    press(app, "free", 500, 900);
    moveTo(app, 300, 900);
    frames(app, 3);
    moveTo(app, 440, 900);
    moveTo(app, 480, 900);

    expect(stateOf(app, "free")?.over).toBeGreaterThan(0);

    release(app, "free");

    // The spring of the release crosses the end and flings on inside: moving, no pull.
    expect(stateOf(app, "free")).toMatchObject({ moving: true, over: 0, rests: 0 });
    const states = statesOver(app, "free", 200);

    // The next frame flings inside the range: the crossing happened, not an ordinary spring rest.
    expect(states[0]).toMatchObject({ moving: true, over: 0 });
    expect(states[0]?.offset).toBeLessThan(FREE_MAX);
    expectOneRestAtStop(states, 0);
  });
});

describe("R11: a stalled frame", () => {
  it("R11: counts the rest of a slow release in the long frame it lets go in", async () => {
    // Bug caught: the count waits for a frame after the stop, or a long frame that both lets go
    // and stands the strip skips it.
    const app = await start("glide");

    press(app, "glider", 500, 900);
    moveTo(app, 450, 900);
    app.world.ecs.untag(find(app, "glider"), Pressed);
    app.time.step(2000);

    expect(stateOf(app, "glider")).toEqual({
      offset: 368,
      max: GLIDE_MAX,
      moving: false,
      over: 0,
      rests: 1
    });
  });
});

describe("R12: ends a render makes hard", () => {
  it('R12: counts the rest of a finger spring that edges="hard" stands on its end', async () => {
    // Bug caught: the harden of the render stops the finger's spring without counting it, so the
    // game never hears the strip came back.
    const app = await start("glide");

    press(app, "glider", 500, 900);
    moveTo(app, 328, 900);
    frames(app, 3);
    release(app, "glider");

    expect(stateOf(app, "glider")).toMatchObject({ moving: true, rests: 0 });

    tell(app, { at: 318, edges: "hard" });

    expect(stateOf(app, "glider")).toEqual({
      offset: GLIDE_MAX,
      max: GLIDE_MAX,
      moving: false,
      over: 0,
      rests: 1
    });
  });
});

describe("N1, N2: the game's own glide and jump", () => {
  it.each([
    { what: "a glide to a new offset prop", told: { at: 0 }, offset: 0 },
    { what: "a glide under a new aim", told: { at: 318, aim: "order-7" }, offset: 318 },
    { what: "a jump to a new offset prop", told: { at: 100, jump: true }, offset: 100 }
  ])("N1/N2: counts nothing for $what after the finger's rest", async ({ told, offset }) => {
    // Bug caught: every motion that stops counts, so the game's own glide reads as a player's rest.
    const app = await start("glide");

    dragAndRest(app, "glider", 450);

    expect(restsOf(app, "glider")).toBe(1);

    tell(app, told);
    frames(app, 40);

    expect(stateOf(app, "glider")).toEqual({
      offset,
      max: GLIDE_MAX,
      moving: false,
      over: 0,
      rests: 1
    });
  });
});

describe("N3: app.ui.scroll", () => {
  it("N3: counts nothing when the program puts the strip somewhere", async () => {
    // Bug caught: the program's scroll, which stands the strip at once, counts as a rest.
    const app = await start("glide");

    expect(app.ui.scroll("glider", 200)).toBe(true);
    frames(app, 3);

    expect(stateOf(app, "glider")).toEqual({
      offset: 200,
      max: GLIDE_MAX,
      moving: false,
      over: 0,
      rests: 0
    });
  });
});

describe("N4: clamps", () => {
  it("N4: counts nothing when a shorter track clamps a strip the finger left standing", async () => {
    // Bug caught: the clamp to a new range counts as a rest, or a range change re-counts the rest
    // the finger already made.
    const app = await start("glide");

    dragAndRest(app, "glider", 450);
    // 500 u of track: max 194, under where the finger left it.
    tell(app, { at: 318, track: 500 });

    expect(stateOf(app, "glider")).toEqual({
      offset: 194,
      max: 194,
      moving: false,
      over: 0,
      rests: 1
    });
  });

  it("N4: counts nothing when a windowed list with fewer rows clamps", async () => {
    // Bug caught: the clamp of a windowed list, which writes ScrollState on its own path, counts a
    // rest.
    const app = await start("glideRows");

    press(app, "glideRows", 500, 900);
    moveTo(app, 500, 300);
    frames(app, 3);
    release(app, "glideRows");

    expect(stateOf(app, "glideRows")).toMatchObject({ offset: 600, moving: false, rests: 1 });

    // 25 rows of 80 u in a 1600 u list: max 400.
    renderRoot(app, "glideRows", glideRowsNode(0, GLIDE_ROWS - 15));

    expect(stateOf(app, "glideRows")).toEqual({
      offset: 400,
      max: 400,
      moving: false,
      over: 0,
      rests: 1
    });
  });
});

describe("N5: a tap and a nudge", () => {
  it("N5: counts nothing for a still tap on a still strip", async () => {
    // Bug caught: every press counts, so a tap on a card of the strip reads as a scroll rest.
    const app = await start("glide");

    press(app, "glider", 500, 900);
    frames(app, 3);
    release(app, "glider");
    frames(app, 3);

    expect(stateOf(app, "glider")).toEqual({
      offset: 318,
      max: GLIDE_MAX,
      moving: false,
      over: 0,
      rests: 0
    });
  });

  it("N5: counts nothing for a tap that trembles 0.2 u across a whole unit", async () => {
    // Bug caught: the mark compares rounded positions, so from 317.6 (seen as 318) a tremble of
    // 0.2 u draws 317 and a tap with no move counts a rest.
    const app = await start("glide");

    app.ui.scroll("glider", 317.6);
    press(app, "glider", 500, 900);
    moveTo(app, 500.2, 900);
    frames(app, 3);
    release(app, "glider");
    frames(app, 3);

    expect(stateOf(app, "glider")).toMatchObject({ offset: 317, moving: false, rests: 0 });
  });

  it("N5: counts nothing for a still tap that starts the snap glide of a strip off its stops", async () => {
    // Bug caught: the release of a still tap glides to the nearest stop, and that glide counts as
    // the finger's rest.
    const app = await start("glide");

    tell(app, { at: 318, snap: [0, GLIDE_MAX] });
    press(app, "glider", 500, 900);
    frames(app, 3);
    release(app, "glider");

    expect(stateOf(app, "glider")).toMatchObject({ moving: true, rests: 0 });

    frames(app, 60);

    expect(stateOf(app, "glider")).toEqual({
      offset: GLIDE_MAX,
      max: GLIDE_MAX,
      moving: false,
      over: 0,
      rests: 0
    });
  });

  it("N5: counts nothing under half a unit, and one rest from half a unit on", async () => {
    // Bug caught: the mark compares the exact offset, so a finger that trembles a tenth of a unit
    // counts a rest; or it compares the offset alone and misses a drawn move.
    const app = await start("glide");

    press(app, "glider", 500, 900);
    moveTo(app, 499.6, 900);
    frames(app, 3);
    release(app, "glider");

    expect(stateOf(app, "glider")).toMatchObject({ offset: 318, moving: false, rests: 0 });

    // From 318.4, the press sees 318; 0.6 u more draws 319.
    press(app, "glider", 500, 900);
    moveTo(app, 499.4, 900);
    frames(app, 3);
    release(app, "glider");

    expect(stateOf(app, "glider")).toMatchObject({ offset: 319, moving: false, rests: 1 });
  });
});

describe("N6, N7: the game takes over a finger fling", () => {
  it("N6: counts nothing when a new prop takes over the fling, also after the glide ends", async () => {
    // Bug caught: the mark of the fling survives the game's glide, so the game's own motion counts
    // as a player's rest.
    const app = await start("glide");

    tell(app, { at: 318, track: FREE_TRACK });
    flick(app, "glider");
    frames(app, 2);
    tell(app, { at: 0, track: FREE_TRACK });

    expect(stateOf(app, "glider")).toMatchObject({ moving: true, rests: 0 });

    frames(app, 60);

    expect(stateOf(app, "glider")).toEqual({
      offset: 0,
      max: FREE_MAX,
      moving: false,
      over: 0,
      rests: 0
    });
  });

  it("N6: counts nothing when a new aim takes over the fling, also after the glide ends", async () => {
    // Bug caught: only a new prop value clears the mark, so a new aim with the same offset lets the
    // game's glide count as a player's rest.
    const app = await start("glide");

    tell(app, { at: 318, track: FREE_TRACK });
    flick(app, "glider");
    frames(app, 2);
    tell(app, { at: 318, aim: "order-2", track: FREE_TRACK });

    expect(stateOf(app, "glider")).toMatchObject({ moving: true, rests: 0 });

    frames(app, 60);

    expect(stateOf(app, "glider")).toEqual({
      offset: 318,
      max: FREE_MAX,
      moving: false,
      over: 0,
      rests: 0
    });
  });

  it("N7: counts nothing when app.ui.scroll stops a finger fling", async () => {
    // Bug caught: the program's scroll stops the fling with the mark still set, so it counts.
    const app = await start("free");

    app.ui.scroll("free", 1000);
    flick(app, "free");
    frames(app, 2);

    expect(app.ui.scroll("free", 500)).toBe(true);

    frames(app, 10);

    expect(stateOf(app, "free")).toEqual({
      offset: 500,
      max: FREE_MAX,
      moving: false,
      over: 0,
      rests: 0
    });
  });
});

describe("N8: a strip nobody sees yet", () => {
  it("N8: counts nothing when a finger snap glide is stood at its target hidden, nor after", async () => {
    // Bug caught: the hidden stand rests the finger's glide with the mark still set, so a window
    // built aside counts a rest nobody saw, or a later game glide counts it.
    const app = await start("glide");

    tell(app, { at: 318, snap: STOPS });
    dragAndRest(app, "glider", 450);

    expect(stateOf(app, "glider")).toMatchObject({ moving: true, rests: 0 });

    const { settle, ctx, state, containers, lookup, time } = call;
    const strip = containers?.find(container => container.entity === find(app, "glider"));

    if (
      settle === undefined ||
      ctx === undefined ||
      state === undefined ||
      lookup === undefined ||
      time === undefined ||
      strip === undefined
    ) {
      throw new Error("the settle never ran over the strip");
    }

    settle(ctx, state, [strip], lookup, time, () => true);

    expect(stateOf(app, "glider")).toEqual({
      offset: GLIDE_MAX,
      max: GLIDE_MAX,
      moving: false,
      over: 0,
      rests: 0
    });

    tell(app, { at: 0, snap: STOPS });
    frames(app, 40);

    expect(stateOf(app, "glider")).toEqual({
      offset: 0,
      max: GLIDE_MAX,
      moving: false,
      over: 0,
      rests: 0
    });
  });
});

describe("T1: the tree", () => {
  it("T1: shows rests next to over", async () => {
    // Bug caught: tree() leaves the count out, so a test or a tool reading the screen sees no rest.
    const app = await start("glide");

    dragAndRest(app, "glider", 450);

    expect(nodeOf(app.ui.tree(), "glider")?.scroll).toEqual({
      axis: "x",
      offset: 368,
      max: GLIDE_MAX,
      moving: false,
      over: 0,
      rests: 1
    });
  });
});
