import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NineSlice, Shape, Sprite } from "../../../renderer/components";
import { Box } from "../../components";
import { entityOf, looks, PIECE } from "../anchor-app";
import {
  type AnchorPerf,
  type MovedPerf,
  startAnchorPerf,
  startEnteringPerf,
  startLoopPerf,
  startMovedPerf
} from "./anchor.fixture";
import { BUDGET, NOISE_BYTES } from "./budgets";
import { bytesPerCall } from "./fixtures";

/** The window of the tutorial. */
const WINDOW = { projection: "tutorial", key: "window" };

describe("ui anchor pass: heap per frame", () => {
  let perf: AnchorPerf;

  beforeAll(async () => {
    perf = await startAnchorPerf();
  });

  afterAll(async () => {
    await perf.app.stop();
  });

  it("keeps two anchors on still targets within budget", async ({ annotate }) => {
    const bytes = bytesPerCall(perf.still);

    await annotate(`ui.anchor, two anchors, targets still: ${bytes} B a frame`);
    expect(bytes).toBeLessThanOrEqual(BUDGET.anchorStill + NOISE_BYTES);
  });

  it("follows a target moving between fractional places within budget", async ({ annotate }) => {
    const bytes = bytesPerCall(perf.moving);

    // The window really follows: the piece of 64 u stands at a fractional x after each call.
    perf.moving();

    const window = perf.app.ui.rectOf(WINDOW);

    await annotate(`ui.anchor, two anchors, one following a moving view: ${bytes} B a frame`);
    expect(bytes).toBeLessThanOrEqual(BUDGET.anchorMoving + NOISE_BYTES);
    expect([480.25, 481.75]).toContain(window?.x);
  });
});

describe("ui anchor pass under a loop: heap per frame", () => {
  let perf: AnchorPerf;

  beforeAll(async () => {
    perf = await startLoopPerf();
  });

  afterAll(async () => {
    await perf.app.stop();
  });

  it("follows a moving target while a loop sways the anchor within budget", async ({
    annotate
  }) => {
    const bytes = bytesPerCall(perf.moving);

    // The root window follows: held at the piece's fractional place while it moves.
    perf.moving();

    const window = perf.app.ui.rectOf({ projection: "rootAnchor", key: "rootWindow" });

    await annotate(
      `ui.anchor, a root anchor under a loop, following a moving view: ${bytes} B a frame`
    );
    expect(bytes).toBeLessThanOrEqual(BUDGET.anchorMovingLoop + NOISE_BYTES);
    expect([480.25, 481.75]).toContain(window?.x);
  });
});

describe("ui moved write: heap per call", () => {
  let perf: MovedPerf;

  beforeAll(async () => {
    perf = await startMovedPerf();
  });

  afterAll(async () => {
    await perf.app.stop();
  });

  it("applies an image, a rectangle and a nine-slice an anchor resized within budget", async ({
    annotate
  }) => {
    const bytes = bytesPerCall(perf.moving);
    const { ecs } = perf.app.world;
    const at = (key: string): number => entityOf(perf.app, { projection: "pieceHand", key });

    // The three really follow: 64 u or 80 u wide after each call.
    perf.moving();

    const width = ecs.get(at("pieceImage"), Sprite)?.width;

    await annotate(`applyAnchored, three moved children of an anchor: ${bytes} B a call`);
    expect(bytes).toBeLessThanOrEqual(BUDGET.movedWrite + NOISE_BYTES);
    expect([64, 80]).toContain(width);
    expect(ecs.get(at("pieceFill"), Shape)?.w).toBe(width);
    expect(ecs.get(at("pieceFrame"), NineSlice)?.height).toBe(width);
  });
});

describe("ui quiet moved write of hooked visuals: heap per call", () => {
  let perf: MovedPerf;

  beforeAll(async () => {
    perf = await startMovedPerf("looking", ["lookPiece", "lookHand"]);
  });

  afterAll(async () => {
    await perf.app.stop();
  });

  it("lands a rectangle and an image with change hooks an anchor resized within budget", async ({
    annotate
  }) => {
    const plays = looks.shape + looks.sprite;
    const bytes = bytesPerCall(perf.moving);
    const { ecs } = perf.app.world;
    const at = (key: string): number => entityOf(perf.app, { projection: "looking", key });

    // Both land at once, with no play of their hooks: 64 u or 80 u after each call.
    perf.moving();

    const width = ecs.get(at("lookHand"), Sprite)?.width;

    await annotate(`applyAnchored, a hooked rectangle and image moved quietly: ${bytes} B a call`);
    expect(bytes).toBeLessThanOrEqual(BUDGET.movedQuietHooked + NOISE_BYTES);
    expect(looks.shape + looks.sprite).toBe(plays);
    expect([64, 80]).toContain(width);
    expect(width).toBe(ecs.get(at("lookHand"), Box)?.w);
    expect(ecs.get(at("lookPiece"), Shape)?.w).toBe(ecs.get(at("lookPiece"), Box)?.w);
  });
});

describe("ui quiet follow under a running enter track: heap per frame", () => {
  let perf: MovedPerf;

  beforeAll(async () => {
    perf = await startEnteringPerf();
  });

  afterAll(async () => {
    await perf.app.stop();
  });

  it("lands the window's size under its running entry within budget", async ({ annotate }) => {
    const bytes = bytesPerCall(perf.moving, 20_000);
    const window = entityOf(perf.app, { projection: "entering", key: "enterPiece" });

    // The window really follows under the running track: 64 u or 80 u after each frame, never the entry's old size.
    perf.moving();

    const shape = perf.app.world.ecs.get(window, Shape);

    await annotate(`a frame, the entering window following the piece under its entry: ${bytes} B`);
    expect(bytes).toBeLessThanOrEqual(BUDGET.movedQuietEntering + NOISE_BYTES);
    const piece = perf.app.world.ecs.get(entityOf(perf.app, PIECE), Sprite);

    expect([64, 80]).toContain(shape?.w);
    expect([shape?.w, shape?.h]).toEqual([piece?.width, piece?.height]);
  });
});
