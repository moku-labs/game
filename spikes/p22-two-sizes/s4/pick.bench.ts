/**
 * S4 spike: time of the candidate pick over a board of 200 views (one bench call = 200 picks), and of one sprite
 * alpha-tween frame (writeSprite inside a sync pass) and a still pass (nothing changed), modelled on sprite.bench.ts.
 */
import { bench, describe } from "vitest";
import { BENCH_OPTIONS } from "../../../tests/perf/alloc";
import { Sprite } from "../../../src/plugins/renderer/components";
import { startSprites, storedSprite } from "../../../src/plugins/renderer/__tests__/perf/fixtures";
import { board, pickBoard } from "./pick-fixture";

const OPTIONS = { ...BENCH_OPTIONS, time: 1000, warmupTime: 200 } as const;
const stages = [3, 8, 15].flatMap(depth => [true, false].map(rests => ({ depth, rests, stage: board(depth, 200, rests) })));

const { mock, entities } = await startSprites(20);
const entity = entities[10] ?? 0;

mock.world.ecs.set(entity, Sprite, { alpha: 0.5 });

const sprite = storedSprite(mock, entity);
const still = await startSprites(20);

describe("S4 pick, board of 200 views", () => {
  for (const { depth, rests, stage } of stages) {
    bench(`pick x200, depth ${depth}, rests ${rests}`, () => pickBoard(stage), OPTIONS);
  }
});

describe("S4 writeSprite reference", () => {
  bench(
    "one sprite alpha-tween frame (sync pass + writeSprite)",
    () => {
      sprite.alpha = sprite.alpha === 0.5 ? 0.6 : 0.5;
      mock.modules.sync.pass();
    },
    OPTIONS
  );
  bench("a still sync pass (nothing changed)", () => still.mock.modules.sync.pass(), OPTIONS);
});
