/**
 * @file ui plugin — the app of the anchor tests (F99). Not a test file. The board of "A Memory
 * Missing" cut down: an order strip (an x scroll of 306 u at 40, 1500 over a 696 u track of two
 * seats, 116 x 120 each), a fitted board (800 u drawn at 0.5 in a 400 u slot at 600, 200) with a
 * cell, and a world piece, a 64 u sprite centred at 500, 700. The tutorial screen holds the window,
 * an `<anchor>` whose targets a local `step` names, with a rim filling it and a button inside it;
 * a second anchor sits in a container fitted to 0.5. Other screens hold an anchor whose style sets
 * a size and a place, an anchor that is the root of its screen under a swaying loop, and two
 * anchors whose rectangles tween their look, and a counter whose print an anchor holding a hand and
 * a glow sits on (F249). Real flow, world, text and Yoga; inert renderer,
 * headless.
 */
import type { Log } from "@moku-labs/common/browser";
import {
  createApp,
  defineGame,
  defineTextStyles,
  projection,
  Shape,
  Sprite,
  Transform,
  type
} from "../../../index";
import { animPlugin } from "../../anim";
import { assetsPlugin } from "../../assets";
import { i18nPlugin } from "../../i18n";
import { inputPlugin } from "../../input";
import { rendererPlugin } from "../../renderer";
import { NineSlice } from "../../renderer/components";
import { scenesPlugin } from "../../scenes";
import { textPlugin } from "../../text";
import { Text } from "../../text/components";
import { worldPlugin } from "../../world";
import type { AnchorTarget } from "../../world/projection/types";
import { uiPlugin } from "../index";
import { defineComponent } from "../jsx/component";
import type { ElementMotion } from "../jsx/types";

/** How often the window played its `change.Box` motion. */
export const glides = { box: 0 };

/** The window's motion: every change of its targets glides it there over 300 ms, and is counted. */
const glide: ElementMotion = {
  change: {
    Box: view => {
      glides.box += 1;

      return view.toRest(Transform, { ms: 300 });
    }
  }
};

/** The first seat of the strip. */
export const SEAT0: AnchorTarget = { projection: "board.strip", key: "seat0" };

/** The second seat of the strip. */
export const SEAT1: AnchorTarget = { projection: "board.strip", key: "seat1" };

/** The cell of the fitted board. */
export const CELL: AnchorTarget = { projection: "board.strip", key: "cell" };

/** The world piece. */
export const PIECE: AnchorTarget = { projection: "board.pieces", key: "piece" };

/** A key no projection has. */
export const NOWHERE: AnchorTarget = { projection: "board.strip", key: "nowhere" };

/** The button inside the window: its own child. */
export const INNER: AnchorTarget = { projection: "tutorial", key: "inner" };

/** The window's targets for each step of the tutorial. */
const STEPS = {
  seat: SEAT0,
  seat1: SEAT1,
  cell: CELL,
  piece: PIECE,
  list: [SEAT0, CELL],
  listMissing: [NOWHERE, CELL],
  missing: NOWHERE,
  own: INNER
} as const;

/** A step of the tutorial. */
export type Step = keyof typeof STEPS;

/** The control buttons: one per step, and one that pads the window by 4. */
const CONTROLS: readonly Step[] = Object.keys(STEPS) as Step[];

/**
 * The tutorial: the window on the targets of its step, padded by `pad`, its rim half its height
 * and a note inside it once `thin`, and the controls at the bottom. The second window sits in a
 * container drawn at half its size, on the first seat, padded by 4.
 */
export const Tutorial = defineComponent("Tutorial", {
  local: { step: "seat" as Step, pad: 0, thin: false },
  view: (_props: object, local) => (
    <stack key="tutorialRoot" style={{ width: 1080, height: 1920 }}>
      <anchor key="window" to={STEPS[local.step]} pad={local.pad} motion={glide}>
        <stack key="rim" style={{ width: "100%", height: local.thin ? "50%" : "100%" }} />
        <button key="inner" intent="inner" style={{ width: 20, height: 20 }} />
        <stack
          key="mark"
          style={{ position: "absolute", left: 0, top: 0, width: 10, height: 10 }}
        />
        {local.thin ? <stack key="note" style={{ width: 30, height: 10 }} /> : undefined}
      </anchor>
      <stack key="half" style={{ width: 2160, height: 3840, fit: "contain" }}>
        <anchor key="halfWindow" to={SEAT0} pad={4}>
          <stack key="halfRim" style={{ width: "100%", height: "100%" }} />
        </anchor>
      </stack>
      <row key="controls" style={{ top: 1820, left: 0, width: 1080, height: 100 }}>
        {CONTROLS.map(step => (
          <button key={`go-${step}`} local={{ step }} style={{ width: 100, height: 100 }} />
        ))}
        <button key="go-pad" local={{ pad: 4 }} style={{ width: 100, height: 100 }} />
        <button key="go-thin" local={{ thin: true }} style={{ width: 100, height: 100 }} />
      </row>
    </stack>
  )
});

/** The board: the order strip and the fitted board. */
const boardStrip = projection({
  name: "board.strip",
  layer: "ui",
  from: () => ({ id: "board" }),
  view: () => (
    <stack key="boardRoot" style={{ width: 1080, height: 1920 }}>
      <scroll key="strip" axis="x" style={{ left: 40, top: 1500, width: 306, height: 120 }}>
        <row key="track" style={{ width: 696, height: 120 }}>
          <button key="seat0" intent="seat" style={{ width: 116, height: 120 }} />
          <button key="seat1" intent="seat" style={{ width: 116, height: 120 }} />
        </row>
      </scroll>
      <stack key="fitSlot" style={{ left: 600, top: 200, width: 400, height: 400 }}>
        <stack key="fitBoard" style={{ width: 800, height: 800, fit: "contain" }}>
          <button
            key="cell"
            intent="cell"
            style={{ left: 100, top: 100, width: 140, height: 140 }}
          />
        </stack>
      </stack>
    </stack>
  )
});

/** The world piece: a 64 u sprite centred on its `Transform`. */
const boardPieces = projection({
  name: "board.pieces",
  layer: "board",
  from: (): { id: string }[] => [{ id: "piece" }],
  key: (item: { id: string }) => item.id,
  view: () => [
    Sprite({ texture: "ui.coin", width: 64, height: 64, anchor: { x: 0.5, y: 0.5 } }),
    Transform({ x: 500, y: 700 })
  ]
});

/**
 * A screen whose anchor's style sets a size and a place, which its targets decide instead, and a
 * nine-slice it is drawn with; a square of 400 u fitted inside it.
 */
const styled = projection({
  name: "styled",
  layer: "ui",
  from: () => ({ id: "styled" }),
  view: () => (
    <stack key="styledRoot" style={{ width: 1080, height: 1920 }}>
      <anchor
        key="styledWindow"
        to={SEAT0}
        style={{ position: "absolute", left: 3, width: 500, height: 40, nineSlice: "ui.rim" }}
      >
        <stack key="styledRim" style={{ width: "100%", height: "100%" }} />
        <stack key="styledFit" style={{ width: 400, height: 400, fit: "contain" }} />
      </anchor>
    </stack>
  )
});

/** How often the root window's loop started. */
export const loops = { started: 0 };

/**
 * The root window's loop: its alpha breathes, and it sways 6 u to the right and back, added over
 * its position, forever.
 */
const breathing: ElementMotion = {
  loop: view => {
    loops.started += 1;

    return view.all([
      view.tween(Shape, { alpha: 0.5 }, { ms: 300, repeat: "forever" }),
      view.tween(
        Transform,
        { x: 0 },
        {
          ms: 300,
          additive: true,
          repeat: "forever",
          segments: [
            { at: 0.5, to: { x: 6 } },
            { at: 1, to: { x: 0 } }
          ]
        }
      )
    ]);
  }
};

/** A screen whose root element is an anchor on the world piece, with a loop that never ends. */
const rootAnchor = projection({
  name: "rootAnchor",
  layer: "ui",
  from: () => ({ id: "rootAnchor" }),
  view: () => (
    <anchor key="rootWindow" to={PIECE} motion={breathing}>
      <stack key="rootRim" style={{ width: "100%", height: "100%" }} />
    </anchor>
  )
});

/** How often the looking windows played their `change.Shape` hook, and the hand inside one its `change.Sprite`. */
export const looks = { shape: 0, sprite: 0 };

/** The look the looking windows take: a change of their rectangle's numbers tweens over 300 ms, and is counted. */
const lookTween: ElementMotion = {
  change: {
    Shape: view => {
      looks.shape += 1;

      return view.toRest(Shape, { ms: 300 });
    }
  }
};

/** The look of the hand inside the window on the world piece: a change of its numbers tweens over 300 ms, and is counted. */
const handTween: ElementMotion = {
  change: {
    Sprite: view => {
      looks.sprite += 1;

      return view.toRest(Sprite, { ms: 300 });
    }
  }
};

/**
 * Two windows whose rectangles round their corners on `go-round`, which plays their look tween:
 * one on the first seat of the strip, one on the world piece holding a hand that `go-round` dims.
 */
export const Looking = defineComponent("Looking", {
  local: { round: false },
  view: (_props: object, local) => (
    <stack key="lookRoot" style={{ width: 1080, height: 1920 }}>
      <anchor
        key="lookSeat"
        to={SEAT0}
        motion={lookTween}
        style={{ radius: local.round ? 12 : 0 }}
      />
      <anchor
        key="lookPiece"
        to={PIECE}
        motion={lookTween}
        style={{ radius: local.round ? 12 : 0 }}
      >
        <image
          key="lookHand"
          texture="ui.coin"
          motion={handTween}
          style={{ width: "100%", height: "100%", alpha: local.round ? 0.5 : 1 }}
        />
      </anchor>
      <button
        key="go-round"
        local={{ round: true }}
        style={{ left: 0, top: 1820, width: 100, height: 100 }}
      />
    </stack>
  )
});

/** The screen of the looking windows. */
const looking = projection({
  name: "looking",
  layer: "ui",
  from: () => ({ id: "looking" }),
  view: () => <Looking key="lookingView" />
});

/** The entry of the entering window: its rectangle fades in from alpha 0 with a `toRest` of the whole `Shape` over 300 ms. */
const fadeIn: ElementMotion = {
  enter: view => {
    view.set(Shape, { alpha: 0 });

    return view.toRest(Shape, { ms: 300 });
  }
};

/** The hand inside the entering window: it sways 6 u to the right and back, added over its position, forever. */
const sway: ElementMotion = {
  loop: view =>
    view.tween(
      Transform,
      { x: 0 },
      {
        ms: 300,
        additive: true,
        repeat: "forever",
        segments: [
          { at: 0.5, to: { x: 6 } },
          { at: 1, to: { x: 0 } }
        ]
      }
    )
};

/** A second window on the world piece whose rectangle's size pulses to 40 u and back, absolutely, forever. */
const pulse: ElementMotion = {
  loop: view => view.tween(Shape, { w: 40, h: 40 }, { ms: 300, repeat: "forever" })
};

/** An entry in one hook: the fade of the whole `Shape` and a sway of 6 u added over its position, forever. */
const fadeAndSway: ElementMotion = {
  enter: view => {
    view.set(Shape, { alpha: 0 });

    return view.all([
      view.toRest(Shape, { ms: 300 }),
      view.tween(
        Transform,
        { x: 0 },
        {
          ms: 300,
          additive: true,
          repeat: "forever",
          segments: [
            { at: 0.5, to: { x: 6 } },
            { at: 1, to: { x: 0 } }
          ]
        }
      )
    ]);
  }
};

/** An entry by fade, and a `change.Shape` hook that tweens the rectangle to 100 u square over 300 ms. */
const fadeAndLook: ElementMotion = {
  enter: view => {
    view.set(Shape, { alpha: 0 });

    return view.toRest(Shape, { ms: 300 });
  },
  change: { Shape: view => view.tween(Shape, { w: 100, h: 100 }, { ms: 300 }) }
};

/** An entry by fade of the whole `Shape`, and a loop that pulses the rectangle's width to 40 u and back, forever. */
const fadeAndPulse: ElementMotion = {
  enter: view => {
    view.set(Shape, { alpha: 0 });

    return view.toRest(Shape, { ms: 300 });
  },
  loop: view => view.tween(Shape, { w: 40 }, { ms: 300, repeat: "forever" })
};

/** An entry in one hook: the fade of the whole `Shape` and its corners rounding to 8 u and back, forever. */
const fadeAndRound: ElementMotion = {
  enter: view => {
    view.set(Shape, { alpha: 0 });

    return view.all([
      view.toRest(Shape, { ms: 300 }),
      view.tween(Shape, { radius: 8 }, { ms: 300, repeat: "forever" })
    ]);
  }
};

/**
 * Windows on the world piece: one entering with a fade and an endless sway in one hook, one entering with a fade and
 * tweening its size when `go-wide` rounds its corners, one entering with a fade under a loop of its size, one entering
 * with a fade and endless corners in one hook. Below them a box whose fill enters with a fade, and which `go-grow`
 * widens from 100 u to 200 u (F-FOLLOW-QUIET-ENTER).
 */
export const EnteringMore = defineComponent("EnteringMore", {
  local: { round: false, wide: false },
  view: (_props: object, local) => (
    <stack key="moreRoot" style={{ width: 1080, height: 1920 }}>
      <anchor key="loopEnter" to={PIECE} motion={fadeAndPulse} style={{ fill: 0xff_ff_ff }} />
      <anchor key="roundEnter" to={PIECE} motion={fadeAndRound} style={{ fill: 0xff_ff_ff }} />
      <stack
        key="growBox"
        style={{
          position: "absolute",
          left: 0,
          top: 1600,
          width: local.wide ? 200 : 100,
          height: 100
        }}
      >
        <stack
          key="growFill"
          motion={fadeIn}
          style={{ width: "100%", height: "100%", fill: 0xff_ff_ff }}
        />
      </stack>
      <button
        key="go-grow"
        local={{ wide: true }}
        style={{ position: "absolute", left: 200, top: 1820, width: 100, height: 100 }}
      />
      <anchor key="swayPiece" to={PIECE} motion={fadeAndSway} style={{ fill: 0xff_ff_ff }} />
      <anchor
        key="lookEnter"
        to={PIECE}
        motion={fadeAndLook}
        style={{ fill: 0xff_ff_ff, radius: local.round ? 12 : 0 }}
      />
      <button
        key="go-wide"
        local={{ round: true }}
        style={{ left: 0, top: 1820, width: 100, height: 100 }}
      />
    </stack>
  )
});

/** An entry that grows the rectangle from no width to its rest over 300 ms. */
const growShape: ElementMotion = {
  enter: view => {
    view.set(Shape, { w: 0 });

    return view.toRest(Shape, { ms: 300 });
  }
};

/** An entry that grows the rectangle from no height to its rest over 300 ms. */
const riseShape: ElementMotion = {
  enter: view => {
    view.set(Shape, { h: 0 });

    return view.toRest(Shape, { ms: 300 });
  }
};

/** An entry that grows the image from no width to 100 u over 300 ms, by an explicit tween of its width. */
const growSprite: ElementMotion = {
  enter: view => {
    view.set(Sprite, { width: 0 });

    return view.tween(Sprite, { width: 100 }, { ms: 300 });
  }
};

/** An entry that grows the nine-slice from no height to 50 u over 300 ms, by an explicit tween of its height. */
const growSlice: ElementMotion = {
  enter: view => {
    view.set(NineSlice, { height: 0 });

    return view.tween(NineSlice, { height: 50 }, { ms: 300 });
  }
};

/** An entry that grows the box a text wraps at from 1 u to 100 u over 300 ms, by an explicit tween of its box. */
const growText: ElementMotion = {
  enter: view => {
    view.set(Text, { box: 1 });

    return view.tween(Text, { box: 100 }, { ms: 300 });
  }
};

/** A loop that pulses the rectangle's width to 40 u and back, forever. */
const pulseWidth: ElementMotion = {
  loop: view => view.tween(Shape, { w: 40 }, { ms: 300, repeat: "forever" })
};

/** A loop that tweens the rectangle's height to 30 u once, over 300 ms. */
const settleHeight: ElementMotion = {
  loop: view => view.tween(Shape, { h: 30 }, { ms: 300 })
};

/** An entry that fades the image in, from alpha 0 to 1 over 400 ms, by an explicit tween of its alpha. */
const fadeSprite: ElementMotion = {
  enter: view => {
    view.set(Sprite, { alpha: 0 });

    return view.tween(Sprite, { alpha: 1 }, { ms: 400 });
  }
};

/**
 * A column of cards 100 u wide whose visuals grow in from no width: a rectangle, an image, a nine-slice and a text
 * wrapped at its box, a rectangle growing in from no height, and an image sized to nothing that fades in. `go-shift` grows a spacer above them, which moves
 * each 30 u down, its size unchanged; `go-widen` widens it to 200 u, makes the nine-slice 80 u high and gives the
 * fading image its size. Beside it, rows 100 u wide that `go-tall` makes 80 u high instead of 50 u, their widths
 * unchanged: a rectangle, an image and a text growing in by their width, and a rectangle whose width pulses forever
 * until `go-calm` trades its loop for one that tweens its height to 30 u once (F-FOLLOW-QUIET-ENTER).
 */
export const Cards = defineComponent("Cards", {
  local: { shift: false, wide: false, calm: false, tall: false },
  view: (_props: object, local) => (
    <stack key="cardsRoot" style={{ width: 1080, height: 1920 }}>
      <column
        key="cardBox"
        style={{
          position: "absolute",
          left: 0,
          top: 1000,
          width: local.wide ? 200 : 100
        }}
      >
        <stack key="cardSpacer" style={{ width: "100%", height: local.shift ? 30 : 0 }} />
        <stack
          key="cardFill"
          motion={growShape}
          style={{ width: "100%", height: 50, fill: 0xff_ff_ff }}
        />
        <image
          key="cardImage"
          texture="ui.coin"
          motion={growSprite}
          style={{ width: "100%", height: 50 }}
        />
        <stack
          key="cardFrame"
          motion={growSlice}
          style={{ width: "100%", height: local.wide ? 80 : 50, nineSlice: "ui.rim" }}
        />
        <text
          key="cardText"
          style="cards.wrap"
          motion={growText}
          content="a name long enough to wrap"
        />
        <stack
          key="cardRise"
          motion={riseShape}
          style={{ width: "100%", height: 50, fill: 0xff_ff_ff }}
        />
        <image
          key="cardFade"
          texture="ui.coin"
          motion={fadeSprite}
          style={{ width: local.wide ? "100%" : 0, height: 50 }}
        />
      </column>
      <button
        key="go-shift"
        local={{ shift: true }}
        style={{ position: "absolute", left: 0, top: 1820, width: 100, height: 100 }}
      />
      <button
        key="go-widen"
        local={{ wide: true }}
        style={{ position: "absolute", left: 400, top: 1820, width: 100, height: 100 }}
      />
      <button
        key="go-calm"
        local={{ calm: true }}
        style={{ position: "absolute", left: 800, top: 1820, width: 100, height: 100 }}
      />
      <column key="tallBox" style={{ position: "absolute", left: 600, top: 1000, width: 100 }}>
        <row key="tallFillRow" style={{ width: 100, height: local.tall ? 80 : 50 }}>
          <stack key="tallFill" motion={growShape} style={{ width: "100%", fill: 0xff_ff_ff }} />
        </row>
        <row key="tallImageRow" style={{ width: 100, height: local.tall ? 80 : 50 }}>
          <image key="tallImage" texture="ui.coin" motion={growSprite} style={{ width: "100%" }} />
        </row>
        <row key="tallTextRow" style={{ width: 100, height: local.tall ? 80 : 50 }}>
          <text
            key="tallText"
            style={{ text: "cards.wrap", width: "100%" }}
            motion={growText}
            content="a name long enough to wrap"
          />
        </row>
        <row key="tallLoopRow" style={{ width: 100, height: local.tall ? 80 : 50 }}>
          <stack
            key="tallLoop"
            motion={local.calm ? settleHeight : pulseWidth}
            style={{ width: "100%", fill: 0xff_ff_ff }}
          />
        </row>
      </column>
      <button
        key="go-tall"
        local={{ tall: true }}
        style={{ position: "absolute", left: 600, top: 1820, width: 100, height: 100 }}
      />
    </stack>
  )
});

/** The screen of the growing cards. */
const cards = projection({
  name: "cards",
  layer: "ui",
  from: () => ({ id: "cards" }),
  view: () => <Cards key="cardsView" />
});

/** The screen of the two windows of `EnteringMore`. */
const enteringMore = projection({
  name: "enteringMore",
  layer: "ui",
  from: () => ({ id: "enteringMore" }),
  view: () => <EnteringMore key="enteringMoreView" />
});

/**
 * A window on the world piece whose filled rectangle enters with a fade of its whole `Shape`, with a swaying hand
 * inside it, and a second window whose size pulses (F-FOLLOW-QUIET-ENTER).
 */
const entering = projection({
  name: "entering",
  layer: "ui",
  from: () => ({ id: "entering" }),
  view: () => (
    <stack key="enterRoot" style={{ width: 1080, height: 1920 }}>
      <anchor key="enterPiece" to={PIECE} motion={fadeIn} style={{ fill: 0xff_ff_ff }}>
        <image
          key="enterHand"
          texture="ui.coin"
          motion={sway}
          style={{ width: "100%", height: "100%" }}
        />
      </anchor>
      <anchor key="pulsePiece" to={PIECE} motion={pulse} style={{ fill: 0xff_ff_ff }} />
    </stack>
  )
});

/** The print of the counter screen: its count as text, empty at -1. */
export const PRINT: AnchorTarget = { projection: "counter", key: "print" };

/**
 * The hand's motion, as the game's tap hint plays it (F249): 400 ms after it is drawn, a one-shot
 * tween raises its alpha from the style's 0 to 0.9, then its scale pulses forever.
 */
const handLoop: ElementMotion = {
  loop: view =>
    view.all([
      view.tween(Sprite, { alpha: 0.9 }, { ms: 100, delayMs: 400 }),
      view.tween(
        Transform,
        { scale: 1 },
        {
          ms: 600,
          delayMs: 500,
          repeat: "forever",
          segments: [
            { at: 0.5, to: { scale: 1.1 } },
            { at: 1, to: { scale: 1 } }
          ]
        }
      )
    ])
};

/**
 * A counter whose print changes width with its count (two glyphs for 10, none for -1), and an
 * anchor on it, padded by 4 on `pad-up`, holding a hand at style alpha 0 that its loop raises, a
 * glow at 0.8 that a `go-bright` restyle halves and brightens to 1, and a nine-slice frame (F249).
 */
export const Counter = defineComponent("Counter", {
  local: { count: 9, bright: false, pad: 0 },
  view: (_props: object, local) => (
    <stack key="counterRoot" style={{ width: 1080, height: 1920 }}>
      <row key="printRow" style={{ left: 100, top: 100, width: 400, height: 60 }}>
        <text key="print" content={local.count < 0 ? "" : String(local.count)} />
      </row>
      <anchor key="handWindow" to={PRINT} pad={local.pad}>
        <image
          key="hand"
          texture="ui.coin"
          motion={handLoop}
          style={{ width: "100%", height: "100%", alpha: 0 }}
        />
        <image
          key="glow"
          texture="ui.coin"
          style={{
            position: "absolute",
            left: 0,
            top: 0,
            width: local.bright ? "50%" : "100%",
            height: "100%",
            alpha: local.bright ? 1 : 0.8
          }}
        />
        <stack
          key="frame"
          style={{
            position: "absolute",
            left: 0,
            top: 0,
            width: "100%",
            height: "100%",
            nineSlice: "ui.rim"
          }}
        />
      </anchor>
      <row key="counterControls" style={{ top: 1820, left: 0, width: 1080, height: 100 }}>
        <button key="count-up" local={{ count: 10 }} style={{ width: 100, height: 100 }} />
        <button key="count-none" local={{ count: -1 }} style={{ width: 100, height: 100 }} />
        <button key="go-bright" local={{ bright: true }} style={{ width: 100, height: 100 }} />
        <button key="pad-up" local={{ pad: 4 }} style={{ width: 100, height: 100 }} />
      </row>
    </stack>
  )
});

/** The counter screen. */
const counter = projection({
  name: "counter",
  layer: "ui",
  from: () => ({ id: "counter" }),
  view: () => <Counter key="counterView" />
});

/**
 * A screen of one anchor on the world piece holding the three visuals a size follows: an image at
 * style alpha 0, a filled rectangle and a nine-slice, each filling it. The perf fixture resizes the
 * piece every frame, so each is a moved element (F249).
 */
const pieceHand = projection({
  name: "pieceHand",
  layer: "ui",
  from: () => ({ id: "pieceHand" }),
  view: () => (
    <anchor key="pieceWindow" to={PIECE}>
      <image
        key="pieceImage"
        texture="ui.coin"
        style={{ width: "100%", height: "100%", alpha: 0 }}
      />
      <stack
        key="pieceFill"
        style={{
          position: "absolute",
          left: 0,
          top: 0,
          width: "100%",
          height: "100%",
          fill: 0xff_ff_ff
        }}
      />
      <stack
        key="pieceFrame"
        style={{
          position: "absolute",
          left: 0,
          top: 0,
          width: "100%",
          height: "100%",
          nineSlice: "ui.rim"
        }}
      />
    </anchor>
  )
});

/** The tutorial screen. */
const tutorial = projection({
  name: "tutorial",
  layer: "ui",
  from: () => ({ id: "tutorial" }),
  view: () => <Tutorial key="tutorialView" />
});

const { defineNode, defineFlow, defineFeature } = defineGame<{
  player: { visits: number };
  session: { visits: number };
  assets: string;
  strings: Record<string, never>;
}>();

const home = defineNode({ rest: true, outcomes: { seat: type(), cell: type(), inner: type() } });

const main = defineFlow("main", {
  nodes: { home },
  start: "home",
  outcomes: {},
  edges: { home: { seat: "home", cell: "home", inner: "home" } }
});

/** The feature of the anchor fixture. */
const anchorFeature = defineFeature("anchors", {
  flows: [main],
  projections: [
    boardStrip,
    boardPieces,
    tutorial,
    styled,
    rootAnchor,
    looking,
    entering,
    enteringMore,
    counter,
    pieceHand,
    cards
  ],
  ui: [Tutorial, Looking, Counter, EnteringMore, Cards],
  textStyles: defineTextStyles({
    "cards.wrap": { font: "ui.font-body", size: 19, fill: 0, wrap: "box" }
  })
});

/** Yields the microtask queue to the loop, the way a test waits without a timer. */
async function tick(times = 60): Promise<void> {
  for (let index = 0; index < times; index += 1) await Promise.resolve();
}

/**
 * Builds the screen set plus `ui` with the fixture, not started yet.
 *
 * @returns The app, before `start()`.
 */
export function createAnchorApp() {
  glides.box = 0;
  loops.started = 0;
  looks.shape = 0;
  looks.sprite = 0;

  return createApp({
    plugins: [
      worldPlugin,
      rendererPlugin,
      inputPlugin,
      assetsPlugin,
      scenesPlugin,
      animPlugin,
      i18nPlugin,
      textPlugin,
      uiPlugin,
      anchorFeature
    ],
    pluginConfigs: {
      flow: { mainFlow: main },
      i18n: { locale: "en", fallback: "en" },
      model: { initialPlayer: { visits: 0 }, initialSession: { visits: 0 }, seed: 1 }
    }
  });
}

/**
 * Lets the flow rest on `home`, sets the layers and runs one frame, with nothing mounted.
 *
 * @param app - The started app.
 */
export async function settleAnchorApp(app: ReturnType<typeof createAnchorApp>): Promise<void> {
  app.flow.run().catch(() => undefined);
  await tick();

  app.world.projection.setLayers([
    { name: "board", sort: "order" },
    { name: "ui", sort: "order" }
  ]);
  app.time.step(16);
}

/**
 * Starts the screen set plus `ui` headless, with nothing mounted.
 *
 * @returns The started app.
 */
export async function startAnchorApp() {
  const app = createAnchorApp();

  await app.start();
  await settleAnchorApp(app);

  return app;
}

/** The app `startAnchorApp` builds. */
export type AnchorApp = Awaited<ReturnType<typeof startAnchorApp>>;

/**
 * Steps frames of 16 ms.
 *
 * @param app - The running app.
 * @param count - How many.
 */
export function frames(app: AnchorApp, count: number): void {
  for (let frame = 0; frame < count; frame += 1) app.time.step(16);
}

/**
 * Mounts projections by hand, the way a scene mounts them, in draw order. No frame runs.
 *
 * @param app - The running app.
 * @param names - The projections.
 */
export function mount(app: AnchorApp, names: readonly string[]): void {
  app.world.projection.mount(names, { kind: "plugin", name: "test" });
}

/**
 * The entity of a keyed element or view, failing the test when it is not there.
 *
 * @param app - The running app.
 * @param target - Its projection and key.
 * @returns The entity.
 */
export function entityOf(app: AnchorApp, target: AnchorTarget): number {
  const entity = app.world.projection.entityOf(target.projection, target.key);

  if (entity === undefined) throw new Error(`no entity for "${target.key}"`);

  return entity;
}

/**
 * Taps a control of a screen and runs the frame that renders what it changed.
 *
 * @param app - The running app.
 * @param key - The key of the control: `go-<step>`, `go-pad`, `go-thin` or `go-round`.
 * @param screen - The projection of the control: the tutorial unless named.
 */
export function press(app: AnchorApp, key: string, screen = "tutorial"): void {
  app.input.tap(entityOf(app, { projection: screen, key }));
  app.time.step(16);
}

/**
 * The payloads of every log entry of one event so far.
 *
 * @param app - The running app.
 * @param event - The event name.
 * @returns The payloads, in order.
 */
export function logged(app: AnchorApp, event: string): Array<Log.LogEntry["data"]> {
  return app.log
    .trace()
    .filter(entry => entry.event === event)
    .map(entry => entry.data);
}
