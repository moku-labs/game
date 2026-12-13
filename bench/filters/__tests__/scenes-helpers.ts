/**
 * @file The bench on the fake page, for the scene tests. The scene tests are split over several files so that
 * Vitest runs them in parallel workers: each scene steps hundreds of frames, and one file of all of them ran 60–90 s,
 * the longest file of the suite.
 */
import { readFile } from "node:fs/promises";
import { expect, vi } from "vitest";
import type { Assets } from "../../../src/index.ts";
import { fakeClock } from "../../../src/testing.ts";
import { diskIo, openPage, type Watched, watch } from "../../../tests/integration/drawn-helpers";
import game from "../index";

/** The bench folder: the manifest and the files of the game. */
const FOLDER = new URL("../", import.meta.url);

/** Every scene the spec and R11 name. */
export const EVERY_SCENE = [
  "ballast",
  "slope-0",
  "slope-1",
  "slope-2",
  "slope-4",
  "slope-8",
  "slope-0-mask",
  "slope-1-mask",
  "slope-2-mask",
  "slope-4-mask",
  "slope-8-mask",
  "full",
  "fade",
  "entry",
  "glow",
  "sweep",
  "fog",
  "fog-local",
  "flip",
  "scale",
  "scale-up",
  "lens",
  "promo",
  "rows",
  "rows-live",
  "rest",
  "rows-enter",
  "set-flash",
  "set-grade",
  "set-vignette",
  "set-grade-full",
  "sweep-grade",
  "set-reveal-line",
  "set-reveal-round",
  "set-dissolve",
  "set-shine",
  "set-aura",
  "set-fold",
  "set-pixelate",
  "set-gradient-map",
  "set-wave",
  "set-mirror",
  "set-shadow",
  "set-outline",
  "set-bloom",
  "set-bloom-held",
  "set-bloom-one",
  "sweep-blur",
  "sweep-blur-q4",
  "trans-fade",
  "trans-slide",
  "trans-wipe",
  "trans-iris",
  "trans-dissolve"
] as const;

/**
 * One of `parts` equal runs of a list, the last one taking the rest: the parts together are the list, in its order.
 *
 * @param list - The list.
 * @param part - The run, from 0.
 * @param parts - How many runs.
 * @returns The run.
 * @example
 * partOf([1, 2, 3, 4, 5], 2, 3); // [5]
 */
export function partOf<T>(list: readonly T[], part: number, parts: number): T[] {
  const size = Math.ceil(list.length / parts);

  return list.slice(part * size, part === parts - 1 ? list.length : (part + 1) * size);
}

/** The running game of a test. */
export type App = ReturnType<typeof game.screen>["app"];

/** The apps the tests of a file started: `stopRunning` stops them after each test. */
const running: App[] = [];

/**
 * Stops every app a test started and takes back the globals it stubbed. Each file runs it after each test.
 *
 * @returns Resolves once every app stopped.
 */
export async function stopRunning(): Promise<void> {
  for (const app of running.splice(0)) await app.stop();

  vi.unstubAllGlobals();
}

/**
 * Starts the bench on the fake page, over Pixi's own objects, and waits for its first scene.
 *
 * @param onPage - Runs once the fake page stands, before the app starts.
 * @returns The app and its frame driver.
 */
export async function open(onPage?: () => void): Promise<{ app: App; driver: Watched }> {
  const page = openPage();

  onPage?.();

  const clock = fakeClock(1_000_000);
  const manifest = JSON.parse(
    await readFile(new URL("generated/manifest.json", FOLDER), "utf8")
  ) as Assets.Manifest;
  const { app } = game.screen({
    manifest,
    io: diskIo(FOLDER, manifest),
    renderer: page.renderer,
    clock
  });

  running.push(app);
  await app.start();
  app.flow.run().catch(() => undefined);

  // The fake canvas has no WebGPU context: the picture of a transition cannot be copied, and the engine gives the
  // transition up (the switch itself goes on). The copy is the engine's own test, `renderer/__tests__`.
  Object.assign(page.stage.last().canvas, { getContext: () => undefined });

  const driver = watch(app, page, clock);

  for (let frame = 0; frame < 200 && app.bench.current() === undefined; frame += 1) {
    await driver.frames(1);
  }

  return { app, driver };
}

/** The warnings a run may log: the fake GPU has no texture system, and the bench is over budget on purpose. */
const EXPECTED = new Set([
  "renderer:upload-failed",
  "effects:pass-budget",
  "effects:full-screen-filters"
]);

/**
 * The warnings and errors the app logged, in words, but for the ones a bench is meant to cause.
 *
 * @param app - The app.
 * @returns Their events.
 */
export function complaints(app: App): string[] {
  return app.log
    .trace()
    .filter(entry => entry.level === "warn" || entry.level === "error")
    .map(entry => entry.event)
    .filter(event => !EXPECTED.has(event));
}

/** The scenes whose loop turns after 4 s (`scale-up`, `rows-enter`) or whose first step comes at 2 s (`scale`). */
const LONG_LOOPS: ReadonlySet<string> = new Set(["scale", "scale-up", "rows-enter"]);

/**
 * Frames of 16 ms that take a scene once past the turn of its loop: 4.2 s for a long loop, 2.1 s for every other (the
 * longest of them turns at 2 s). The file ran 3–6 minutes when every scene got 4.2 s.
 *
 * @param name - The scene.
 * @returns The frames to step.
 * @example
 * loopFrames("scale"); // 260
 */
function loopFrames(name: string): number {
  return LONG_LOOPS.has(name) ? 260 : 130;
}

/**
 * The test of one scene of the spec: it mounts, draws and loops without a complaint.
 * Bug: a scene of the spec is missing from the table, a filter is not registered in the feature,
 * or a tick throws on a stale entity once its loop turns.
 *
 * @param name - The scene.
 * @returns Resolves once the scene looped.
 */
export async function mountsDrawsAndLoops(name: string): Promise<void> {
  const { app, driver } = await open();

  app.bench.show(name, { k: 2 });
  await driver.frames(2);
  expect(app.bench.current()?.scene).toBe(name);
  // Two sprites of the ballast, and the views of the scene on top.
  expect(app.world.ecs.count()).toBeGreaterThan(name === "ballast" ? 1 : 2);

  await driver.frames(loopFrames(name));
  expect(complaints(app)).toEqual([]);
}
