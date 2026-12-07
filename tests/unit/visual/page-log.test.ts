import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defineVisualTest } from "../../../src/visual/define";
import { pageLog, pageStep } from "../../../src/visual/page-script";
import { runVisualTests } from "../../../src/visual/run";
import type { AllowedError, Chromium, VisualApp, VisualOptions } from "../../../src/visual/types";
import { createTinyGame } from "./game";
import { type BrowserFaults, fakeChromium, installCodec, startPageGame } from "./page";

// ---------------------------------------------------------------------------
// Unit (the tiny game, both legs through the runner, F284 slice 2): an
// error-level log entry of the page fails the test as one of the headless leg
// does. The page runs in this process, on a fake chromium
// ---------------------------------------------------------------------------

/** The browser the runner loads; every test puts its own launch in. */
const fake = vi.hoisted((): Partial<Chromium> => ({}));

vi.mock("playwright-core", () => ({ chromium: fake }));

/** The event the tests log, as a fly to a target that is not drawn does. */
const MISSING = "anim:target-missing";

/** The data of that event. */
const data = { projection: "board.items", key: "c300" };

/** An allowance of that event. */
const allowed: AllowedError = { event: MISSING, data: { key: "c300" }, why: "it flies" };

/** What a tap of one leg does before it taps. */
type OnTap = (app: Pick<VisualApp, "log">) => void;

/** Logs the event of the tests. */
const logMissing: OnTap = app => app.log.error(MISSING, data);

/** Logs an `Error` in each way an entry carries one, beside data JSON cannot hold. */
const logThrown: OnTap = app => {
  app.log.error("world:system-failed", { phase: "tick", id: 7n }, new Error("boom"));
  app.log.error("game:thrown", new Error("odd"));
  app.log.error("game:late", { key: "c300", error: new Error("late") });
};

/** A tap that logs nothing. */
const quiet: OnTap = () => {};

let dir = "";
let lines: string[] = [];
let stop = (): Promise<void> => Promise.resolve();

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "moku-visual-page-log-"));
  lines = [];

  for (const method of ["log", "error"] as const) {
    vi.spyOn(console, method).mockImplementation((line: unknown) => {
      // The log of the game prints its entries here too, as objects.
      if (typeof line === "string") lines.push(line);
    });
  }
});

afterEach(async () => {
  await stop();
  stop = () => Promise.resolve();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

/**
 * Gives an app whose tap does something first.
 *
 * @param app - The app.
 * @param onTap - What its tap does first.
 * @returns The app.
 */
function tapping<A extends Pick<VisualApp, "log" | "input">>(app: A, onTap: OnTap): A {
  const tap: VisualApp["input"]["tap"] = (...target) => {
    onTap(app);

    return app.input.tap(...target);
  };

  return { ...app, input: { ...app.input, tap } };
}

/** What a run of the two legs does at the tap, and around it. */
type Legs = {
  headless?: OnTap;
  page?: OnTap;
  load?: OnTap;
  restore?: OnTap;
  faults?: BrowserFaults;
  allowErrors?: readonly AllowedError[];
  options?: VisualOptions;
};

/**
 * Runs one test that taps Open and checks the popup through both legs of the runner.
 *
 * @param legs - What each leg logs, how the browser misbehaves, the allowed errors and the options.
 * @returns The report.
 */
async function report(legs: Legs) {
  const {
    headless = quiet,
    page = quiet,
    load = quiet,
    restore = quiet,
    faults,
    allowErrors,
    options
  } = legs;

  installCodec();

  const started = await startPageGame();

  stop = started.stop;
  load(started.app);

  const game = tapping(started.game, page);

  vi.stubGlobal("game", {
    ...game,
    flow: {
      ...game.flow,
      restore: (...input: Parameters<typeof game.flow.restore>) => {
        restore(game);

        return game.flow.restore(...input);
      }
    }
  });
  fake.launch = fakeChromium(faults).chromium.launch;

  const test = defineVisualTest("strip", {
    start: { player: { coins: 7 }, checkpoint: "home" },
    steps: [{ tap: { key: "open" } }, { checkpoint: "open" }],
    ...(allowErrors === undefined ? {} : { allowErrors })
  });

  return runVisualTests(
    {
      app: () => tapping(createTinyGame(), headless),
      page: { url: "http://localhost:3000/" }
    },
    [test],
    { argv: [], dir, pixels: true, ...options }
  );
}

describe("the page's log of a visual test", () => {
  // Bug caught: an error only the page logs passes the test, or ends it before its checkpoint is compared.
  it("lists an error only the page logged with its prefix, compares the checkpoint and answers not ok", async () => {
    const { ok, tests } = await report({ page: logMissing, options: { verifyFrames: false } });

    expect(ok).toBe(false);
    expect(tests).toEqual([
      {
        name: "strip",
        checkpoints: [{ name: "open", state: "written", describe: "written", pixels: "written" }],
        log: {
          errors: [{ where: "the page, step 1 (tap)", event: MISSING, data, count: 1 }],
          unused: []
        },
        timings: expect.any(Object)
      }
    ]);
    expect(lines.join("\n")).toContain(
      'the page, step 1 (tap): anim:target-missing {"projection":"board.items","key":"c300"}'
    );
  });

  // Bug caught: the copy that leaves the page differs from the headless entry, so one error is two lines.
  it("lists an error both legs logged once, with its place in the headless leg", async () => {
    const { tests } = await report({ headless: logThrown, page: logThrown });
    const where = "step 1 (tap)";

    expect(tests[0]?.log?.errors).toEqual([
      {
        where,
        event: "world:system-failed",
        data: { phase: "tick", id: "7n" },
        message: "boom",
        count: 1
      },
      { where, event: "game:thrown", message: "odd", count: 1 },
      { where, event: "game:late", data: { key: "c300" }, message: "late", count: 1 }
    ]);
  });

  // Bug caught: an allowance for an error of the page only can never be green.
  it.each<[string, Legs]>([
    ["the page only", { page: logMissing }],
    ["the headless leg only", { headless: logMissing }]
  ])("passes a test whose allowed error was logged by %s", async (_, legs) => {
    const { ok, tests } = await report({ ...legs, allowErrors: [allowed] });

    expect(ok).toBe(true);
    expect(tests[0]).not.toHaveProperty("log");
  });

  it("fails on an allowed error neither leg logged", async () => {
    const { ok, tests } = await report({ allowErrors: [allowed] });

    expect(ok).toBe(false);
    expect(tests[0]?.log).toEqual({ errors: [], unused: [allowed] });
  });

  // Bug caught: the sink starts after the load, so what the page logged before it is lost.
  it("lists an error the page logged while it loaded", async () => {
    const { tests } = await report({ load: logMissing });

    expect(tests[0]?.log?.errors).toEqual([
      { where: "the page, the start", event: MISSING, data, count: 1 }
    ]);
  });

  // Bug caught: the log is not read after the restore, so its errors are reported at step 1.
  it("lists an error the restore of the start logged in the page at the start", async () => {
    const { tests } = await report({ restore: logMissing });

    expect(tests[0]?.log?.errors).toEqual([
      { where: "the page, the start", event: MISSING, data, count: 1 }
    ]);
  });

  // Bug caught: the errors that led to the failed step are lost, or the steps left out blame the list.
  it("reports the log of a step that failed, with no unused error", async () => {
    const { tests } = await report({
      page: app => {
        logMissing(app);

        throw new Error("the canvas moved");
      },
      allowErrors: [{ event: "game:later", why: "a later step logs it" }]
    });

    expect(tests[0]?.error).toContain("step 1 (tap) failed");
    expect(tests[0]?.log).toEqual({
      errors: [{ where: "the page, step 1 (tap)", event: MISSING, data, count: 1 }],
      unused: []
    });
  });

  // Bug caught: the read of the log of a dead page throws over the error of the step that killed it.
  it("keeps the error of the step whose page died", async () => {
    let dead = false;
    const { tests } = await report({
      faults: {
        evaluate: fn => {
          dead ||= fn === pageStep;

          if (!dead) return undefined;

          return fn === pageStep ? "Target crashed" : "Target closed";
        }
      }
    });

    expect(tests[0]?.error).toBe(
      '[game] Visual test "strip", the start failed.\n  Target crashed.'
    );
    expect(tests[0]).not.toHaveProperty("log");
  });

  // Bug caught: a page whose log cannot be read passes the test with the check off.
  it("ends a test whose page gives no log", async () => {
    const { ok, tests } = await report({
      faults: { evaluate: fn => (fn === pageLog ? "no log" : undefined) }
    });

    expect(ok).toBe(false);
    expect(tests[0]?.error).toBe('[game] Visual test "strip", the start failed.\n  no log.');
  });

  // Bug caught: the flag covers the headless leg only, or hides the messages of the page.
  it("prints the errors of the page and answers ok with --no-log-errors", async () => {
    const { ok, tests } = await report({
      page: logMissing,
      options: { argv: ["--no-log-errors"] }
    });

    expect(ok).toBe(true);
    expect(tests[0]?.log?.errors).toHaveLength(1);
    expect(lines).toContain(
      '[game] Visual test "strip" logged 1 error.\n' +
        '  the page, step 1 (tap): anim:target-missing {"projection":"board.items","key":"c300"}\n' +
        "  Fix the cause, or list the error in allowErrors of the test."
    );
  });

  // Bug caught: a page that does not open prints "Remove it from allowErrors" for an error only the page logs.
  it("calls no allowed error unused when the browser leg fails as a whole", async () => {
    const failed = report({
      headless: app => app.log.error("game:late"),
      faults: { ready: false },
      allowErrors: [allowed]
    });

    await expect(failed).rejects.toThrow("exposes no game and doors");
    expect(lines.join("\n")).toContain("step 1 (tap): game:late");
    expect(lines.join("\n")).not.toContain("never logged an error it allows");
  });
});
