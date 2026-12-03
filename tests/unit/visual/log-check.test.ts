import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defineVisualTest } from "../../../src/visual/define";
import { runHeadlessLeg } from "../../../src/visual/leg-headless";
import { createLogCheck, logMessages } from "../../../src/visual/log-check";
import { resolveVisualOptions, runVisualTests } from "../../../src/visual/run";
import type {
  AllowedError,
  VisualApp,
  VisualOptions,
  VisualSetup
} from "../../../src/visual/types";
import { createTinyGame } from "./game";

// ---------------------------------------------------------------------------
// Unit (the tiny game in plain Bun, F284): an error-level log entry of a
// visual test is collected with its place, fails the test unless allowErrors
// lists it, and an allowed error nobody logged fails it too
// ---------------------------------------------------------------------------

let dir = "";
let lines: string[] = [];

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "moku-visual-log-"));
  lines = [];

  for (const method of ["log", "error"] as const) {
    vi.spyOn(console, method).mockImplementation((line: unknown) => {
      // The log of the game prints its entries here too, as objects.
      if (typeof line === "string") lines.push(line);
    });
  }
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

/** The event the tests log, as a fly to a target that is not drawn does. */
const MISSING = "anim:target-missing";

/** The data of that event for one item of the board. */
const item = (key: string) => ({ projection: "board.items", key });

/**
 * A setup whose app runs `onTap` right before every tap.
 *
 * @param onTap - What a tap does first.
 * @returns The setup.
 */
function onTap(onTap: (app: VisualApp) => void): VisualSetup {
  return {
    app: (): VisualApp => {
      const app = createTinyGame();

      return {
        ...app,
        input: {
          ...app.input,
          tap: (...target) => {
            onTap(app);

            return app.input.tap(...target);
          }
        }
      };
    }
  };
}

/** A setup whose tap logs the errors of two items. */
const twoMissing = onTap(app => {
  app.log.error(MISSING, item("c300"));
  app.log.error(MISSING, item("c301"));
});

/**
 * A test that taps Open and checks the popup.
 *
 * @param allowErrors - The errors it may log.
 * @param key - The key it taps.
 * @returns The test.
 */
function stripTest(allowErrors?: readonly AllowedError[], key = "open") {
  return defineVisualTest("strip", {
    start: { player: { coins: 7 }, checkpoint: "home" },
    steps: [{ tap: { key } }, { checkpoint: "open" }],
    ...(allowErrors === undefined ? {} : { allowErrors })
  });
}

/**
 * Runs one test headless into the temp dir.
 *
 * @param setup - The setup.
 * @param test - The test.
 * @param options - More options of the run.
 * @returns The report.
 */
function report(setup: VisualSetup, test = stripTest(), options: VisualOptions = {}) {
  return runVisualTests(setup, [test], { argv: [], dir, pixels: false, ...options });
}

/** The checkpoint of the test on its first run. */
const written = { name: "open", state: "written", describe: "written", pixels: "skipped" };

describe("the log of a visual test", () => {
  // Bug caught: an error of a step passes the test, or ends it before its checkpoint is compared.
  it("lists an error of a step with its place, compares the next checkpoint and answers not ok", async () => {
    const { ok, tests } = await report(twoMissing);

    expect(ok).toBe(false);
    expect(tests).toEqual([
      {
        name: "strip",
        checkpoints: [written],
        log: {
          errors: [
            { where: "step 1 (tap)", event: MISSING, data: item("c300"), count: 1 },
            { where: "step 1 (tap)", event: MISSING, data: item("c301"), count: 1 }
          ],
          unused: []
        }
      }
    ]);
    expect(lines.join("\n")).toContain("open: state written");
    expect(lines.join("\n")).toContain('[game] Visual test "strip" logged 2 errors.');
    expect(lines.join("\n")).toContain(
      'step 1 (tap): anim:target-missing {"projection":"board.items","key":"c300"}'
    );
  });

  // Bug caught: the log is watched too late or let go too early.
  it("lists the errors of the building of the app, its start, a checkpoint and its stop", async () => {
    const setup: VisualSetup = {
      app: (): VisualApp => {
        const app = createTinyGame();

        app.log.error("game:building");

        return {
          ...app,
          start: async () => {
            await app.start();
            app.log.error("game:starting");
          },
          ui: {
            ...app.ui,
            tree: () => {
              app.log.error("game:reading");

              return app.ui.tree();
            }
          },
          stop: async () => {
            app.log.error("game:stopping");
            await app.stop();
          }
        };
      }
    };
    const { tests } = await report(setup);

    expect(tests[0]?.error).toBeUndefined();
    expect(tests[0]?.log?.errors).toEqual([
      { where: "the start", event: "game:building", count: 1 },
      { where: "the start", event: "game:starting", count: 1 },
      { where: "step 2 (checkpoint)", event: "game:reading", count: 1 },
      { where: "the stop", event: "game:stopping", count: 1 }
    ]);
  });

  // Bug caught: the collector is asked only after a start that worked.
  it("lists the errors of an app whose start throws", async () => {
    const setup: VisualSetup = {
      app: (): VisualApp => {
        const app = createTinyGame();

        return {
          ...app,
          start: () => {
            app.log.error("game:no-save");

            return Promise.reject(new Error("no save"));
          }
        };
      }
    };
    const { tests } = await report(setup, stripTest([{ event: MISSING, why: "a flight" }]));

    expect(tests[0]).toEqual({
      name: "strip",
      checkpoints: [],
      error: "no save",
      log: { errors: [{ where: "the start", event: "game:no-save", count: 1 }], unused: [] }
    });
  });

  // Bug caught: the data of an allowed error is not matched, or has to match whole.
  it("lets an allowed error through: by its data the one item, without data both", async () => {
    const one = await report(
      twoMissing,
      stripTest([{ event: MISSING, data: { key: "c300" }, why: "it flies" }])
    );
    const both = await report(twoMissing, stripTest([{ event: MISSING, why: "they fly" }]));

    expect(one.ok).toBe(false);
    expect(one.tests[0]?.log?.errors.map(error => error.data)).toEqual([item("c301")]);
    expect(both.ok).toBe(true);
    expect(both.tests[0]).not.toHaveProperty("log");
  });

  // Bug caught: a list that outlived its error stays green, or a broken step blames the list.
  it("fails on an allowed error it never logged, not when a step ended the test early", async () => {
    const allowed = [{ event: MISSING, data: item("c300"), why: "it flies" }];
    const ended = await report({ app: createTinyGame }, stripTest(allowed, "missing"));
    const played = await report({ app: createTinyGame }, stripTest(allowed));

    expect(ended.tests[0]?.error).toContain("step 1 (tap) failed");
    expect(ended.tests[0]).not.toHaveProperty("log");
    expect(played.ok).toBe(false);
    expect(played.tests[0]?.log).toEqual({ errors: [], unused: allowed });
    expect(lines.join("\n")).toContain(
      '[game] Visual test "strip" never logged an error it allows.'
    );
  });

  // Bug caught: a system that throws each frame prints 600 lines, or the bounded trace hides the first ones.
  it("makes one line of 600 equal errors, after the error of the step that did not settle", async () => {
    const setup: VisualSetup = {
      app: (): VisualApp => {
        const app = createTinyGame();
        let stuck = false;

        return {
          ...app,
          input: {
            ...app.input,
            tap: () => {
              stuck = true;

              return true;
            }
          },
          flow: {
            ...app.flow,
            state: () => (stuck ? { ...app.flow.state(), pending: {} } : app.flow.state())
          },
          time: {
            ...app.time,
            step: delta => {
              if (stuck) {
                // Fills the trace beside the errors: it holds 2000 entries at most.
                for (let filler = 0; filler < 4; filler += 1) app.log.debug("game:frame");

                app.log.error("world:system-failed", { phase: "tick" }, new Error("boom"));
              }

              app.time.step(delta);
            }
          }
        };
      }
    };
    const { tests } = await report(setup);

    expect(tests[0]?.error).toContain("did not settle in 600 frames");
    expect(tests[0]?.log?.errors).toEqual([
      {
        where: "step 1 (tap)",
        event: "world:system-failed",
        data: { phase: "tick" },
        message: "boom",
        count: 600
      }
    ]);

    const text = lines.join("\n");

    expect(text).toContain('step 1 (tap): world:system-failed {"phase":"tick"} ×600 — boom');
    expect(text.indexOf("did not settle")).toBeLessThan(text.indexOf("logged 600 errors."));
  });

  it("passes a test that logs warnings only", async () => {
    const { ok, tests } = await report(onTap(app => app.log.warn(MISSING, item("c300"))));

    expect(ok).toBe(true);
    expect(tests[0]).not.toHaveProperty("log");
  });

  // Bug caught: the flag hides the messages, or keeps failing the run.
  it("prints the same messages and answers ok with --no-log-errors", async () => {
    const { ok, tests } = await report(twoMissing, stripTest(), { argv: ["--no-log-errors"] });

    expect(ok).toBe(true);
    expect(tests[0]?.log?.errors).toHaveLength(2);
    // Word for word, so without the cross of a failed line.
    expect(lines).toContain(
      '[game] Visual test "strip" logged 2 errors.\n' +
        '  step 1 (tap): anim:target-missing {"projection":"board.items","key":"c300"}\n' +
        '  step 1 (tap): anim:target-missing {"projection":"board.items","key":"c301"}\n' +
        "  Fix the cause, or list the error in allowErrors of the test."
    );
  });

  it("rewrites the baselines with --update and stays not ok", async () => {
    const state = path.join(dir, "strip", "open", "state.json");

    await mkdir(path.dirname(state), { recursive: true });
    await writeFile(state, '{ "path": "wrong" }');

    const { ok } = await report(twoMissing, stripTest(), { argv: ["--update"] });

    expect(ok).toBe(false);
    expect(JSON.parse(await readFile(state, "utf8"))).toMatchObject({ path: "reward" });
  });

  it("keeps the errors of one test out of the next", async () => {
    let first = true;
    const setup = onTap(app => {
      if (first) app.log.error(MISSING);

      first = false;
    });
    const run = resolveVisualOptions(setup, { argv: [], dir, pixels: false });
    const results = await runHeadlessLeg(setup, [stripTest(), stripTest()], run);

    expect(results.map(result => result.log?.errors.length)).toEqual([1, undefined]);
  });

  // Bug caught: a hand-written descriptor slips an allowance without a reason past the runner.
  it("refuses a hand-written test whose allowed error has no why", async () => {
    const test = { ...stripTest(), allowErrors: [{ event: MISSING, why: "" }] };

    await expect(report(twoMissing, test)).rejects.toThrow(
      '[game] Visual test "strip", allowErrors entry 1 has an empty why.\n  Say why the test may log this error.'
    );
  });
});

/**
 * Logs one error on a fresh app and answers what a collector made of it.
 *
 * @param data - The data of the error.
 * @param allowed - The errors the collector allows.
 * @returns The errors left to report.
 */
function collected(data: unknown, allowed: readonly AllowedError[] = []) {
  const app = createTinyGame();
  const check = createLogCheck(allowed);

  check.watch(app.log);
  app.log.error("game:odd", data);

  return check.found(false)?.errors;
}

describe("createLogCheck", () => {
  // Bug caught: data JSON cannot hold throws into the app, which then breaks on its own log.
  it("keeps an entry whose data does not serialise, with the fields that do", () => {
    const loop: Record<string, unknown> = { key: "c300" };

    loop.self = loop;

    expect(collected({ key: "c300", id: 7n, loop })).toMatchObject([
      { event: "game:odd", data: { key: "c300", id: "7n", loop: "[not plain data]" } }
    ]);
    expect(
      collected({ key: "c300", loop }, [{ event: "game:odd", data: { key: "c300" }, why: "odd" }])
    ).toBeUndefined();
  });

  // Bug caught: the engine's records are reused, so an entry read at the end shows the last frame's.
  it("keeps the data as it was when it was logged", () => {
    const app = createTinyGame();
    const check = createLogCheck([]);
    const data = { key: "c300" };

    check.watch(app.log);
    app.log.error("game:odd", data);
    data.key = "c301";

    expect(check.found(false)?.errors[0]?.data).toEqual({ key: "c300" });
  });

  it("reads the data that is an error as its message, and other data as it is", () => {
    expect(collected(new Error("boom"))).toMatchObject([{ message: "boom", count: 1 }]);
    expect(collected("c300")).toMatchObject([{ data: "c300" }]);
    expect(collected({ error: "late" })).toMatchObject([{ data: { error: "late" } }]);
  });

  it("matches the list of an allowed error item by item", () => {
    const allowed = [{ event: "game:odd", data: { keys: ["c300", { x: 1 }] }, why: "odd" }];

    expect(collected({ keys: ["c300", { x: 1, y: 2 }] }, allowed)).toBeUndefined();
    expect(collected({ keys: ["c300"] }, allowed)).toHaveLength(1);
    expect(collected({ keys: "c300" }, allowed)).toHaveLength(1);
  });
});

describe("logMessages", () => {
  it("writes the errors as one message: the place, the event, the data, the count and the reason", () => {
    const failed = { system: "puzzles.cometFlights", phase: "tick" };

    expect(
      logMessages("x", {
        errors: [
          {
            where: "step 1 (walk)",
            event: "world:system-failed",
            data: failed,
            message: "[game] Boom.\n  Fix it.",
            count: 600
          },
          { where: "the stop", event: "game:late", count: 1 }
        ],
        unused: []
      })
    ).toEqual([
      '[game] Visual test "x" logged 601 errors.\n' +
        '  step 1 (walk): world:system-failed {"system":"puzzles.cometFlights","phase":"tick"} ×600 — [game] Boom. Fix it.\n' +
        "  the stop: game:late\n" +
        "  Fix the cause, or list the error in allowErrors of the test."
    ]);
  });

  it("writes one error in the singular, then a message per allowed error that was never logged", () => {
    expect(
      logMessages("x", {
        errors: [{ where: "the start", event: "game:late", message: "boom", count: 1 }],
        unused: [
          { event: MISSING, data: item("c300"), why: "it flies" },
          { event: "game:odd", why: "odd" }
        ]
      })
    ).toEqual([
      '[game] Visual test "x" logged 1 error.\n  the start: game:late — boom\n  Fix the cause, or list the error in allowErrors of the test.',
      '[game] Visual test "x" never logged an error it allows.\n  anim:target-missing {"projection":"board.items","key":"c300"}\n  Remove it from allowErrors.',
      '[game] Visual test "x" never logged an error it allows.\n  game:odd\n  Remove it from allowErrors.'
    ]);
  });
});
