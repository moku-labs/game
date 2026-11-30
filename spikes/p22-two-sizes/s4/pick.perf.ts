/**
 * S4 spike: bytes per call of the candidate pick (a board of 200 views, chain depth 3 / 8 / 15, with and without rest
 * poses) and of one sprite alpha-tween frame (the sync pass that runs writeSprite), same `bytesPerCall` as
 * sprite.perf.ts. Prints the numbers; asserts only that the pick answers.
 */
import { describe, expect, it } from "vitest";
import { Sprite, Transform } from "../../../src/plugins/renderer/components";
import { bytesPerCall, startSprites, storedSprite } from "../../../src/plugins/renderer/__tests__/perf/fixtures";
import { board, pick, pickBoard } from "./pick-fixture";

const VIEWS = 200;

describe("S4 pick bytes", () => {
  for (const rests of [true, false]) {
    for (const depth of [3, 8, 15]) {
      it(`board of ${VIEWS}, depth ${depth}, rests ${rests}`, () => {
        const stage = board(depth, VIEWS, rests);

        // 42 u views small, 128 u large, through the chain's scale.
        console.log(`S4 picks depth ${depth} rests ${rests}:`, stage.views.slice(0, 4).map(view => pick(stage.world, view)));

        const perBoard = bytesPerCall(() => pickBoard(stage), 2000);

        console.log(`S4 BYTES depth=${depth} rests=${rests}: ${perBoard.toFixed(2)} B per board, ${(perBoard / VIEWS).toFixed(4)} B per view`);
        expect(stage.sink.large).toBeGreaterThanOrEqual(0);
      });
    }
  }

  it("a pick right after a setRest of the view (the frozen rest copy is made again)", () => {
    const stage = board(3, 1, true);
    const view = stage.views[0] ?? 0;
    const world = stage.world;
    const rest = { x: 0, y: 0, rotation: 0, scale: 1, pivot: { x: 0, y: 0 } };
    const setOnly = bytesPerCall(() => world.projection.setRest(view, Transform, rest), 20_000);
    const setAndPick = bytesPerCall(() => {
      world.projection.setRest(view, Transform, rest);
      stage.sink.large = pick(world, view);
    }, 20_000);

    console.log(`S4 BYTES setRest only ${setOnly.toFixed(2)} B; setRest + pick ${setAndPick.toFixed(2)} B; the pick's share ${(setAndPick - setOnly).toFixed(2)} B`);
  });

  it("one sprite alpha-tween frame (sync pass with writeSprite), 20 sprites", async () => {
    const { mock, entities } = await startSprites(20);
    const entity = entities[10] ?? 0;

    mock.world.ecs.set(entity, Sprite, { alpha: 0.5 });

    const sprite = storedSprite(mock, entity);
    const bytes = bytesPerCall(() => {
      sprite.alpha = sprite.alpha === 0.5 ? 0.6 : 0.5;
      mock.modules.sync.pass();
    });

    console.log(`S4 BYTES sprite tween frame: ${bytes.toFixed(2)} B per frame`);
  });
});
