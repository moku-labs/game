import { afterEach, describe, expect, it } from "vitest";
import { type } from "../../../../index";
import { Animation } from "../../../anim/components";
import { defineAnimation, tween } from "../../../anim/timeline/steps";
import type { Target } from "../../../anim/types";
import { NineSlice, Shape, Sprite } from "../../../renderer/components";
import { Text } from "../../../text/components";
import { Box } from "../../components";
import {
  type AnchorApp,
  entityOf,
  frames,
  looks,
  mount,
  PIECE,
  press,
  startAnchorApp
} from "../anchor-app";

// ---------------------------------------------------------------------------
// Integration: what a moved element writes (F249). A solve or the anchor pass
// that only moves or resizes a live element writes the fields its rect gives:
// its size, and the alpha of an image sized to nothing. The rest of its look
// was written by the render that made it, and what a motion or a game's system
// wrote since stays. Real world, real Yoga, plain Bun, inert renderer: a glyph
// of the fallback font is 19.2 u wide, rounded up to whole units by ui.
// ---------------------------------------------------------------------------

/** The hand on the counter's print: style alpha 0, raised to 0.9 by its loop. */
const HAND = { projection: "counter", key: "hand" };

/** The glow on the counter's print: style alpha 0.8, no motion. */
const GLOW = { projection: "counter", key: "glow" };

/** The nine-slice frame filling the anchor. */
const FRAME = { projection: "counter", key: "frame" };

/** The counter's print. */
const PRINT = { projection: "counter", key: "print" };

/** The app of the running test, stopped after it. */
let running: AnchorApp | undefined;

afterEach(async () => {
  await running?.stop();
  running = undefined;
});

/**
 * Starts the fixture with the counter mounted, its print showing 9, after `count` frames.
 *
 * @param count - The frames to run after the mount.
 * @returns The app.
 */
async function counter(count = 3): Promise<AnchorApp> {
  running = await startAnchorApp();
  mount(running, ["counter"]);
  frames(running, count);

  return running;
}

/**
 * The stored `Sprite` of a keyed image, failing the test when it has none.
 *
 * @param app - The running app.
 * @param target - The image.
 * @returns Its `Sprite`.
 */
function spriteOf(app: AnchorApp, target: typeof HAND) {
  const sprite = app.world.ecs.get(entityOf(app, target), Sprite);

  if (sprite === undefined) throw new Error(`no Sprite on "${target.key}"`);

  return sprite;
}

/**
 * The `Box` of a keyed element.
 *
 * @param app - The running app.
 * @param target - The element.
 * @returns Its `Box`.
 */
function boxOf(app: AnchorApp, target: typeof HAND) {
  return app.world.ecs.get(entityOf(app, target), Box) ?? { x: 0, y: 0, w: 0, h: 0 };
}

describe("an image on an anchor whose target resizes (F249)", () => {
  it("keeps the alpha its loop raised while its size follows the new print", async () => {
    // Bug caught (F249): the re-layout wrote the hand's whole Sprite from its style, alpha back to
    // 0, and nothing raised it again: the tap hint vanished when the counter's print grew.
    const app = await counter();

    // The loop waits 400 ms, then raises the alpha in 100 ms.
    frames(app, 40);
    expect(spriteOf(app, HAND).alpha).toBeCloseTo(0.9);

    const narrow = boxOf(app, PRINT).w;

    press(app, "count-up", "counter");
    frames(app, 3);

    const print = boxOf(app, PRINT);
    const hand = spriteOf(app, HAND);

    expect(print.w).toBeGreaterThan(narrow);
    expect(hand.alpha).toBeCloseTo(0.9);
    expect(hand.width).toBe(print.w);
    expect(hand.height).toBe(print.h);
  });

  it("gives an image with no hook its new size and keeps the alpha a system wrote", async () => {
    // Bug caught: a moved write that skips the size leaves the glow at the print's old width; one
    // that writes the whole look puts the system's alpha back to the style's.
    const app = await counter();

    app.world.ecs.set(entityOf(app, GLOW), Sprite, { alpha: 0.5 });
    press(app, "count-up", "counter");
    frames(app, 3);

    const print = boxOf(app, PRINT);
    const glow = spriteOf(app, GLOW);

    expect(glow.width).toBe(print.w);
    expect(glow.height).toBe(print.h);
    expect(glow.alpha).toBe(0.5);
  });

  it("gives a nine-slice both sides of an anchor padded around the print", async () => {
    // Bug caught: a moved write that drops a size field of the nine-slice leaves the frame at the
    // height of the unpadded print.
    const app = await counter();

    press(app, "pad-up", "counter");
    frames(app, 3);

    const print = boxOf(app, PRINT);
    const frame = app.world.ecs.get(entityOf(app, FRAME), NineSlice);

    expect(frame?.width).toBe(print.w + 8);
    expect(frame?.height).toBe(print.h + 8);
  });

  it("hides an image sized to nothing and gives it its style's alpha back once sized", async () => {
    // Bug caught: a moved write without the alpha leaves an image sized to nothing drawn at its
    // texture's size (a sprite of width 0 draws whole), or leaves it at alpha 0 once it has a size.
    const app = await counter();

    press(app, "count-none", "counter");
    frames(app, 3);

    expect(boxOf(app, GLOW).w).toBe(0);
    expect(spriteOf(app, GLOW).alpha).toBe(0);

    press(app, "count-up", "counter");
    frames(app, 3);

    const glow = spriteOf(app, GLOW);

    expect(glow.width).toBe(boxOf(app, PRINT).w);
    expect(glow.alpha).toBe(0.8);
  });

  it("writes the new alpha of a restyle that also resizes the image", async () => {
    // Bug caught: a restyle whose size change moves the element loses its new alpha when the moved
    // write is taken for the whole write of the render.
    const app = await counter();

    app.world.ecs.set(entityOf(app, GLOW), Sprite, { alpha: 0.5 });
    press(app, "go-bright", "counter");
    frames(app, 3);

    const glow = spriteOf(app, GLOW);

    expect(glow.width).toBe(Math.round(boxOf(app, PRINT).w / 2));
    expect(glow.alpha).toBe(1);
  });
});

/** The window on the world piece: a `change.Shape` hook. */
const LOOK_PIECE = { projection: "looking", key: "lookPiece" };

/** The hand inside it, filling it: a `change.Sprite` hook. */
const LOOK_HAND = { projection: "looking", key: "lookHand" };

/** The window on the world piece whose rectangle enters with a fade of its whole `Shape`. */
const ENTER_PIECE = { projection: "entering", key: "enterPiece" };

/** The window entering with a fade and an endless sway in one hook. */
const SWAY_PIECE = { projection: "enteringMore", key: "swayPiece" };

/** The window entering with a fade that tweens a change of its look. */
const LOOK_ENTER = { projection: "enteringMore", key: "lookEnter" };

/** The window entering with a fade under a loop that pulses its size forever. */
const LOOP_ENTER = { projection: "enteringMore", key: "loopEnter" };

/** The window entering with a fade and corners that round forever, in one hook. */
const ROUND_ENTER = { projection: "enteringMore", key: "roundEnter" };

/** The fill entering with a fade inside the box that `go-grow` widens. */
const GROW_FILL = { projection: "enteringMore", key: "growFill" };

/** A game's timeline that brings a window's rectangle to 40 u square over a long time. */
const widen = defineAnimation("test.widen", {
  slots: { window: type<Target>() },
  build: ({ window }) => tween(window, Shape, { w: 40, h: 40 }, { ms: 100_000 })
});

/**
 * Starts the fixture with the world piece and the two windows of `EnteringMore` mounted, after two frames.
 *
 * @returns The app.
 */
async function enteringMore(): Promise<AnchorApp> {
  running = await startAnchorApp();
  mount(running, ["board.pieces", "enteringMore"]);
  frames(running, 2);

  return running;
}

/** The window beside it whose rectangle's size pulses forever. */
const PULSE_PIECE = { projection: "entering", key: "pulsePiece" };

/**
 * Starts the fixture with the world piece and the looking windows mounted, after two frames.
 *
 * @returns The app.
 */
async function looking(): Promise<AnchorApp> {
  running = await startAnchorApp();
  mount(running, ["board.pieces", "looking"]);
  frames(running, 2);

  return running;
}

describe("the visuals of an anchor whose size follows its target (F-FOLLOW-QUIET-VISUAL)", () => {
  it("takes the new size at once and plays no change.Shape or change.Sprite hook", async () => {
    // Bug caught (F-FOLLOW-QUIET-VISUAL): the follow kept `change.Box` quiet but played the visual's
    // hooks, so the game's tutorial veil took a pressed target's scale for a new target and glided
    // some strips while others landed: one strip drew twice, a dark band.
    const app = await looking();
    const shapes = looks.shape;
    const sprites = looks.sprite;

    app.world.ecs.set(entityOf(app, PIECE), Sprite, { width: 80, height: 80 });
    frames(app, 1);

    const shape = app.world.ecs.get(entityOf(app, LOOK_PIECE), Shape);
    const hand = app.world.ecs.get(entityOf(app, LOOK_HAND), Sprite);

    expect(looks.shape).toBe(shapes);
    expect(looks.sprite).toBe(sprites);
    expect([shape?.w, shape?.h]).toEqual([80, 80]);
    expect([hand?.width, hand?.height]).toEqual([80, 80]);
  });

  it("ends a look tween at the size the target grew to while it ran", async () => {
    // Bug caught: a quiet follow that writes the new size beside a running look tween leaves the
    // tween aimed at the old rest, so the window and the hand shrink back to 64 u and stay there.
    const app = await looking();

    press(app, "go-round", "looking");
    app.world.ecs.set(entityOf(app, PIECE), Sprite, { width: 80, height: 80 });
    frames(app, 30);

    const shape = app.world.ecs.get(entityOf(app, LOOK_PIECE), Shape);
    const hand = app.world.ecs.get(entityOf(app, LOOK_HAND), Sprite);

    expect([shape?.w, shape?.h]).toEqual([80, 80]);
    expect([hand?.width, hand?.height]).toEqual([80, 80]);
  });

  it("keeps a growing size while an enter toRest of the whole Shape still runs (F-FOLLOW-QUIET-ENTER)", async () => {
    // Bug caught (F-FOLLOW-QUIET-ENTER): the quiet follow landed `h` beside a running enter track
    // aimed at the entry size, and the next frame the track wrote the old size back: the window
    // fell one unit behind its target every other frame, 7 u off by frame 15.
    running = await startAnchorApp();
    mount(running, ["board.pieces", "entering"]);
    frames(running, 2);

    const app = running;
    const window = entityOf(app, ENTER_PIECE);

    for (let size = 65; size <= 80; size += 1) {
      app.world.ecs.set(entityOf(app, PIECE), Sprite, { width: size, height: size });
      frames(app, 1);

      const shape = app.world.ecs.get(window, Shape);

      expect([shape?.w, shape?.h]).toEqual([size, size]);
    }

    // The fade still plays its own field: halfway in, then home at the style's alpha.
    expect(app.world.ecs.get(window, Shape)?.alpha).toBeLessThan(1);
    frames(app, 20);

    const shape = app.world.ecs.get(window, Shape);

    expect([shape?.w, shape?.h, shape?.alpha]).toEqual([80, 80, 1]);
  });

  it("keeps a loop on the size of a following window running (F-FOLLOW-QUIET-ENTER)", async () => {
    // Bug caught: a take of the landed fields from every track the element's hooks started also takes them from an
    // absolute loop of its size, which loses its last field and ends for good: the pulse stops at the first follow.
    running = await startAnchorApp();
    mount(running, ["board.pieces", "entering"]);
    frames(running, 2);

    const app = running;
    const pulse = entityOf(app, PULSE_PIECE);

    for (let size = 65; size <= 70; size += 1) {
      app.world.ecs.set(entityOf(app, PIECE), Sprite, { width: size, height: size });
      frames(app, 1);
    }

    frames(app, 30);

    expect(app.world.ecs.has(pulse, Animation)).toBe(true);
  });

  it("keeps the size of an entry that fades and sways forever in one hook (F-FOLLOW-QUIET-ENTER)", async () => {
    // Bug caught: a hook whose motion also starts an endless track was taken for an endless motion as a whole, so its
    // finite fade of the whole Shape was never taken from and wrote the entry size back: 64 u after the follow.
    const app = await enteringMore();
    const window = entityOf(app, SWAY_PIECE);

    for (let size = 65; size <= 80; size += 1) {
      app.world.ecs.set(entityOf(app, PIECE), Sprite, { width: size, height: size });
      frames(app, 1);
    }

    frames(app, 20);

    const shape = app.world.ecs.get(window, Shape);

    expect([shape?.w, shape?.h, shape?.alpha]).toEqual([80, 80, 1]);
  });

  it("takes nothing from a timeline on the window's size once its entry ended (F-FOLLOW-QUIET-ENTER)", async () => {
    // Bug caught: a mark of the entry that outlives it lets the next quiet follow take the size from whatever track
    // holds it then: a game's timeline tweening the window loses its fields and ends at the first follow.
    running = await startAnchorApp();
    mount(running, ["board.pieces", "entering"]);
    frames(running, 30);

    const app = running;
    const window = entityOf(app, ENTER_PIECE);

    // The entry is over: no track runs on the window before the timeline.
    expect(app.world.ecs.has(window, Animation)).toBe(false);

    const handle = app.anim.play(widen, { window: ENTER_PIECE });

    app.world.ecs.set(entityOf(app, PIECE), Sprite, { width: 70, height: 70 });
    frames(app, 3);

    expect(handle.active()).toBe(true);
    expect(app.world.ecs.has(window, Animation)).toBe(true);
  });

  it("still lets a later change.Shape hook tween the size after a follow took it from the entry (F-FOLLOW-QUIET-ENTER)", async () => {
    // Bug caught: a take that outlives the follow (a mark left set and taken from the next track, or fields kept from
    // tracks for good) stops the hook's tween of the size: it stands at 70 u instead of growing to 100 u.
    const app = await enteringMore();
    const window = entityOf(app, LOOK_ENTER);

    for (let size = 65; size <= 70; size += 1) {
      app.world.ecs.set(entityOf(app, PIECE), Sprite, { width: size, height: size });
      frames(app, 1);
    }

    frames(app, 30);
    expect(app.world.ecs.get(window, Shape)?.w).toBe(70);

    press(app, "go-wide", "enteringMore");
    frames(app, 4);

    const midway = app.world.ecs.get(window, Shape)?.w ?? 0;

    frames(app, 30);

    expect(midway).toBeGreaterThan(70);
    expect(midway).toBeLessThan(100);
    expect(app.world.ecs.get(window, Shape)?.w).toBe(100);
  });

  it("keeps the element's own loop on its size running through a follow under its entry (F-FOLLOW-QUIET-ENTER)", async () => {
    // Bug caught: the loop took the size from the entry, which still ran on its alpha and stayed noted; the first follow
    // took the size from the loop, its current owner, and the pulse ended for good.
    const app = await enteringMore();
    const window = entityOf(app, LOOP_ENTER);

    for (let size = 65; size <= 70; size += 1) {
      app.world.ecs.set(entityOf(app, PIECE), Sprite, { width: size, height: size });
      frames(app, 1);
    }

    frames(app, 30);
    expect(app.world.ecs.has(window, Animation)).toBe(true);

    // The pulse still writes the size: it moves under the followed 70 u.
    let least = Number.POSITIVE_INFINITY;

    for (let frame = 0; frame < 20; frame += 1) {
      frames(app, 1);
      least = Math.min(least, app.world.ecs.get(window, Shape)?.w ?? least);
    }

    expect(least).toBeLessThan(70);
  });

  it("keeps the size of an entry that fades and rounds its corners forever in one hook (F-FOLLOW-QUIET-ENTER)", async () => {
    // Bug caught: the endless track of the corners, started last on the visual, dropped the note of the fade, so its
    // finite fade of the whole Shape was never taken from and wrote the entry size back.
    const app = await enteringMore();
    const window = entityOf(app, ROUND_ENTER);

    for (let size = 65; size <= 80; size += 1) {
      app.world.ecs.set(entityOf(app, PIECE), Sprite, { width: size, height: size });
      frames(app, 1);
    }

    frames(app, 20);

    const shape = app.world.ecs.get(window, Shape);

    expect([shape?.w, shape?.h, shape?.alpha]).toEqual([80, 80, 1]);
  });

  it("keeps the new size of a fill whose box widens under its entry (F-FOLLOW-QUIET-ENTER)", async () => {
    // Bug caught: a move that is not a follow (a box widened by a render) landed the width, and the entry still aimed
    // at the old rest wrote 100 u back the next frame.
    const app = await enteringMore();
    const fill = entityOf(app, GROW_FILL);

    expect(app.world.ecs.get(fill, Shape)?.w).toBe(100);

    press(app, "go-grow", "enteringMore");
    frames(app, 2);

    expect(app.world.ecs.get(fill, Shape)?.alpha).toBeLessThan(1);
    expect(app.world.ecs.get(fill, Shape)?.w).toBe(200);

    frames(app, 30);

    const shape = app.world.ecs.get(fill, Shape);

    expect([shape?.w, shape?.alpha]).toEqual([200, 1]);
  });

  it("still plays both hooks for a render that changes the look", async () => {
    // Bug caught: a fix that silences the visual hooks of every element under an anchor loses a
    // real restyle's tween.
    const app = await looking();
    const shapes = looks.shape;
    const sprites = looks.sprite;

    press(app, "go-round", "looking");

    expect(looks.shape).toBe(shapes + 1);
    expect(looks.sprite).toBe(sprites + 1);
  });
});

/**
 * Starts the fixture with the growing cards mounted, after two frames: each card is about a tenth into its entry.
 *
 * @returns The app.
 */
async function startCards(): Promise<AnchorApp> {
  running = await startAnchorApp();
  mount(running, ["cards"]);
  frames(running, 2);

  return running;
}

/**
 * The growing size of each card: the rectangle's width, the image's width, the nine-slice's height, the text's box.
 *
 * @param app - The running app.
 * @returns The four sizes, in that order.
 */
function cardSizes(app: AnchorApp): number[] {
  const { ecs } = app.world;
  const at = (key: string) => entityOf(app, { projection: "cards", key });

  return [
    ecs.get(at("cardFill"), Shape)?.w ?? Number.NaN,
    ecs.get(at("cardImage"), Sprite)?.width ?? Number.NaN,
    ecs.get(at("cardFrame"), NineSlice)?.height ?? Number.NaN,
    ecs.get(at("cardText"), Text)?.box ?? Number.NaN
  ];
}

describe("visuals that grow in while their element moves (F-FOLLOW-QUIET-ENTER)", () => {
  it("keeps growing each card in when a sibling pushes it down during its entry", async () => {
    // Bug caught: a move of the position alone landed the size the rect already had and took it from the entry, so
    // every card jumped from a tenth of its size to all of it.
    const app = await startCards();

    press(app, "go-shift", "cards");
    frames(app, 1);

    const [fill, image, frame, box] = cardSizes(app);

    for (const [size, rest] of [
      [fill, 100],
      [image, 100],
      [frame, 50],
      [box, 100]
    ] as const) {
      expect(size).toBeGreaterThan(0);
      expect(size).toBeLessThan(rest);
    }

    frames(app, 30);
    expect(cardSizes(app)).toEqual([100, 100, 50, 100]);
  });

  it("gives each card its new size at once when its column widens under its entry", async () => {
    // Bug caught: a size field missing from the tracks noted (a tween of an image's width, a nine-slice's height or a
    // text's box) was never taken from: the entry tweened the old size back, 100 u where the column is 200 u.
    const app = await startCards();

    press(app, "go-widen", "cards");
    frames(app, 1);
    expect(cardSizes(app)).toEqual([200, 200, 80, 200]);

    frames(app, 30);
    expect(cardSizes(app)).toEqual([200, 200, 80, 200]);
  });

  it("lets an image's explicit fade of its alpha play on when it gets its size", async () => {
    // Bug caught: the alpha of an image counted as a size field, so a tween of it alone was noted and the move that
    // sized the image took its alpha from it: the 400 ms fade ended at once.
    const app = await startCards();
    const image = entityOf(app, { projection: "cards", key: "cardFade" });

    press(app, "go-widen", "cards");
    frames(app, 2);

    const alpha = app.world.ecs.get(image, Sprite)?.alpha ?? Number.NaN;

    expect(alpha).toBeGreaterThan(0);
    expect(alpha).toBeLessThan(1);

    frames(app, 30);
    expect(app.world.ecs.get(image, Sprite)?.alpha).toBe(1);
  });

  it("keeps growing the width of a card in when only its height changes during its entry", async () => {
    // Bug caught: a move that changed the height alone took every size field from the entry, the width too, so a card
    // growing in from no width jumped to all of it when its row grew taller.
    const app = await startCards();
    const at = (key: string) => entityOf(app, { projection: "cards", key });

    press(app, "go-tall", "cards");
    frames(app, 1);

    const fill = app.world.ecs.get(at("tallFill"), Shape);
    const image = app.world.ecs.get(at("tallImage"), Sprite);

    expect(fill?.h).toBe(80);
    expect(image?.height).toBe(80);

    for (const width of [fill?.w ?? Number.NaN, image?.width ?? Number.NaN]) {
      expect(width).toBeGreaterThan(0);
      expect(width).toBeLessThan(100);
    }

    frames(app, 30);

    const rested = [
      app.world.ecs.get(at("tallFill"), Shape)?.w,
      app.world.ecs.get(at("tallImage"), Sprite)?.width
    ];

    expect(rested).toEqual([100, 100]);
  });

  it("keeps growing the height of a card in when only its width changes during its entry", async () => {
    // Bug caught: a move that changed the width alone took the height from the entry too, so a card growing in from no
    // height jumped to all of it when its column widened.
    const app = await startCards();
    const card = entityOf(app, { projection: "cards", key: "cardRise" });

    press(app, "go-widen", "cards");
    frames(app, 1);

    const shape = app.world.ecs.get(card, Shape);

    expect(shape?.w).toBe(200);
    expect(shape?.h).toBeGreaterThan(0);
    expect(shape?.h).toBeLessThan(50);

    frames(app, 30);
    expect(app.world.ecs.get(card, Shape)?.h).toBe(50);
  });

  it("lets a text's tween of its box play on when only its height changes", async () => {
    // Guards the case of the review: the box of a text depends on its width alone, so a move of its height must take
    // nothing from its tween. It passed before the per-axis take too: here a text's height move reaches no take.
    const app = await startCards();
    const text = entityOf(app, { projection: "cards", key: "tallText" });

    press(app, "go-tall", "cards");
    frames(app, 1);

    const box = app.world.ecs.get(text, Text)?.box ?? Number.NaN;

    expect(box).toBeGreaterThan(1);
    expect(box).toBeLessThan(100);

    frames(app, 30);
    expect(app.world.ecs.get(text, Text)?.box).toBe(100);
  });

  it("takes again once a loop that held the size forever is gone", async () => {
    // Bug caught: a loop on the size that once repeated forever kept every later move from taking, so the finite loop
    // that took its place tweened the height on to 30 u where the row made the card 80 u high. A tween of the height
    // alone not noted fails the same way.
    const app = await startCards();
    const card = entityOf(app, { projection: "cards", key: "tallLoop" });

    press(app, "go-calm", "cards");
    frames(app, 1);
    press(app, "go-tall", "cards");
    frames(app, 1);
    expect(app.world.ecs.get(card, Shape)?.h).toBe(80);

    frames(app, 30);
    expect(app.world.ecs.get(card, Shape)?.h).toBe(80);
  });
});
