/* eslint-disable unicorn/no-null -- a log line is JSON: no scene before and an event between frames are null. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { epochOf } from "../../monitor/clock";
import type { PerfLogLine } from "../../monitor/log-types";
import { type AgentRenderer, linesOf, startAgent } from "../perf-harness";

// ---------------------------------------------------------------------------
// Unit: the boot of a first launch in the performance log (F260). Each boot phase is one auto mark `boot:<phase>`
// whose `t` is the epoch of the phase, written once, at the flush after the first scene frame; a phase that never came
// is never written. One file of a bundle load is an event with its own `boot` flag that marks no frame.
// ---------------------------------------------------------------------------

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Serves the page's timeline marks by name, at the given page-clock ms. */
function stubTimeline(marks: Record<string, number>): void {
  vi.spyOn(globalThis.performance, "getEntriesByName").mockImplementation((name: string) => {
    const at = marks[name];

    return at === undefined ? [] : [{ name, startTime: at } as PerformanceEntry];
  });
}

/** The boot marks a listener got: label and `t`. */
function bootMarks(lines: readonly PerfLogLine[]): [string, number, boolean][] {
  return linesOf(lines, "mark")
    .filter(mark => mark.label.startsWith("boot:"))
    .map(mark => [mark.label, mark.t, mark.auto]);
}

/** Swaps the first scene in, between frames, as `scenes` does. */
function swapScene(agent: AgentRenderer): void {
  agent.mock.api.monitor.event("scene", { from: null, to: "home" });
}

describe("the boot marks", () => {
  // Bug: a phase is missing, written twice, carries the time of the flush instead of its own, or the page phase is
  // read from the wrong mark.
  it("writes each phase once at the flush after the first scene frame, with the time of the phase", async () => {
    stubTimeline({
      "moku:script": 120,
      "moku:main": 180,
      "moku:init-start": 300,
      "moku:assets-ready": 900
    });
    const agent = await startAgent();
    const lines = agent.listen();

    agent.frame({ at: 0, workMs: 5 });
    swapScene(agent);
    agent.frame({ at: 1000, workMs: 5 });
    agent.mock.hooks["flow:rest"]({ path: "home", checkpoint: true });
    agent.frame({ at: 1100, workMs: 5 });
    agent.frame({ at: 2100, workMs: 5 });
    agent.frame({ at: 3200, workMs: 5 });

    expect(bootMarks(lines)).toEqual([
      ["boot:page", epochOf(120), true],
      ["boot:engine-start", epochOf(300), true],
      ["boot:assets-ready", epochOf(900), true],
      ["boot:first-scene-frame", epochOf(1005), true],
      ["boot:first-input", epochOf(1105), true]
    ]);
  });

  // Bug: a mark goes before there is a scene to measure against, a phase that never came is written (NaN as a time),
  // or the first input is taken while the flow left its gate by an edge.
  it("waits for a scene frame, skips a phase that never came, and takes input only at a resting gate", async () => {
    stubTimeline({ "moku:main": 180, "moku:init-start": 300 });
    const agent = await startAgent();
    const lines = agent.listen();

    agent.frame({ at: 0, workMs: 5 });
    agent.frame({ at: 1000, workMs: 5 });

    expect(bootMarks(lines)).toEqual([]);

    agent.mock.hooks["flow:rest"]({ path: "home", checkpoint: true });
    agent.mock.setPath("home/play");
    agent.mock.hooks["flow:edge"]();
    swapScene(agent);
    agent.frame({ at: 1100, workMs: 5 });
    agent.frame({ at: 2100, workMs: 5 });

    expect(bootMarks(lines)).toEqual([
      ["boot:page", epochOf(180), true],
      ["boot:engine-start", epochOf(300), true],
      ["boot:first-scene-frame", epochOf(1105), true]
    ]);

    agent.mock.hooks["flow:rest"]({ path: "board", checkpoint: false });
    agent.frame({ at: 2200, workMs: 5 });
    agent.frame({ at: 3200, workMs: 5 });

    expect(
      bootMarks(lines)
        .map(([label, t]) => [label, t])
        .slice(3)
    ).toEqual([["boot:first-input", epochOf(2205)]]);
  });

  // Bug: the commit keeps watching after both frame phases are known, paying for the boot every frame.
  it("stops watching the frames once the first input is known", async () => {
    stubTimeline({});
    const agent = await startAgent();

    swapScene(agent);
    agent.mock.hooks["flow:rest"]({ path: "home", checkpoint: true });
    agent.frame({ at: 0, workMs: 5 });

    expect(agent.pc.perf.boot.watching).toBe(false);
  });
});

describe("one file of a bundle load", () => {
  // Bug: a file line has no boot flag, or marks the frame as a bundle change, which the spike's `changed` then names
  // once per file instead of once per load.
  it("gets boot true before the first drawn frame, false after, and marks no frame", async () => {
    const agent = await startAgent({ config: { monitor: { budgetMs: 16.7, frames: 64 } } });
    const lines = agent.listen();
    const file = { bundle: "ui", action: "file", key: "ui.panel", kind: "image" };

    agent.mock.api.monitor.event("bundle", file);
    agent.mock.frames.push({
      phase: "render",
      callback: () => agent.mock.api.monitor.event("bundle", { ...file, key: "ui.icon" })
    });
    agent.frame({ at: 0, workMs: 30 });
    agent.mock.frames.length = 0;
    agent.mock.api.monitor.event("bundle", { ...file, key: "ui.badge" });
    agent.mock.modules.monitor.flush();

    const files = linesOf(lines, "event").filter(line => line.name === "bundle");

    expect(files.map(line => [line.detail.key, line.detail.boot, line.frame])).toEqual([
      ["ui.panel", true, null],
      ["ui.icon", true, 1],
      ["ui.badge", false, null]
    ]);
    expect(linesOf(lines, "spike")[0]?.frame.changed).toEqual([]);
  });
});
