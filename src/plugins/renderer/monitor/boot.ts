/**
 * @file renderer/monitor — the boot phases of an agent build (F260), each written once as an auto `mark` line
 * `boot:<phase>` whose `t` is the epoch of the phase: `page` (the page's `moku:script` mark, else `moku:main`),
 * `engine-start` (`moku:init-start`), `assets-ready` (`moku:assets-ready`, which `assets` marks once the boot tier
 * is in), `first-scene-frame` (the first drawn frame after the first scene swap) and `first-input` (the first drawn
 * frame from the first scene frame on at which the flow rests at a gate, `flow:rest`, with no edge taken since: the
 * first frame a tap can be answered). No `webview` phase: the native shell gives the page no WebView-ready time. The
 * marks wait for the first scene frame and a listener, then go at the flush; a phase that never came is never
 * written. Once both frame phases are known, the commit checks one flag.
 */
import type { FrameMeasure } from "../../time/types";
import { markLineAt } from "./log";
import type { PerfMarkLine } from "./log-types";
import type { BootMarks, PerfState } from "./types";
import { cellF64 } from "./units";

/** The boot phases in their order: the label of each mark is `boot:` and the phase. */
export const BOOT_PHASES = [
  "page",
  "engine-start",
  "assets-ready",
  "first-scene-frame",
  "first-input"
] as const;

/** Index of each phase in `BOOT_PHASES` and in `BootMarks.at`. */
const PHASE = { page: 0, engine: 1, assets: 2, scene: 3, input: 4 } as const;

/** The page's timeline marks of the three phases read there, in `BOOT_PHASES` order; the page has two of its own. */
const TIMELINE: readonly (readonly string[])[] = [
  ["moku:script", "moku:main"],
  ["moku:init-start"],
  ["moku:assets-ready"]
];

/**
 * Creates the boot marks of an agent build: no phase known, none written, the commit watching.
 *
 * @returns The boot marks.
 */
export function createBootMarks(): BootMarks {
  return {
    at: new Float64Array(BOOT_PHASES.length).fill(Number.NaN),
    written: 0,
    swapped: false,
    resting: false,
    watching: true,
    reading: true
  };
}

/**
 * Notes a scene swap: the next drawn frame is the first scene frame, unless one was seen already.
 *
 * @param boot - The boot marks.
 */
export function noteBootScene(boot: BootMarks): void {
  boot.swapped = true;
}

/**
 * Notes the flow: a rest at a gate opens it to input, an edge closes it.
 *
 * @param boot - The boot marks.
 * @param rest - True for `flow:rest`, false for `flow:edge`.
 */
export function noteBootPath(boot: BootMarks, rest: boolean): void {
  boot.resting = rest;
}

/**
 * Notes a committed drawn frame while the commit watches: its end is the first scene frame after a swap, and the first
 * input once a scene frame was drawn and the flow rests. Then the commit stops watching. No allocation.
 *
 * @param perf - The perf state; `perf.drawn` tells a drawn frame.
 * @param measure - What `time` measured of the frame: its end is `at + workMs`, as the first drawn frame's.
 */
export function noteBootFrame(perf: PerfState, measure: Readonly<FrameMeasure>): void {
  const { boot } = perf;

  if (!perf.drawn) return;

  const at = measure.at + measure.workMs;

  if (boot.swapped && Number.isNaN(cellF64(boot.at, PHASE.scene))) boot.at[PHASE.scene] = at;
  if (Number.isNaN(cellF64(boot.at, PHASE.scene)) || !boot.resting) return;

  boot.at[PHASE.input] = at;
  boot.watching = false;
}

/**
 * The start time of the first mark the page's timeline has among some names.
 *
 * @param names - The names, the first preferred.
 * @returns Page-clock ms, or NaN when the page has none.
 */
function timelineAt(names: readonly string[]): number {
  for (const name of names) {
    const mark = globalThis.performance.getEntriesByName(name, "mark")[0];

    if (mark !== undefined) return mark.startTime;
  }

  return Number.NaN;
}

/**
 * Reads the timeline phases not known yet; once all three are known, or the first input is, the reads stop.
 *
 * @param boot - The boot marks.
 */
function readTimeline(boot: BootMarks): void {
  let missing = false;

  for (const [index, names] of TIMELINE.entries()) {
    if (Number.isNaN(cellF64(boot.at, index))) boot.at[index] = timelineAt(names);
    if (Number.isNaN(cellF64(boot.at, index))) missing = true;
  }

  if (!missing || !Number.isNaN(cellF64(boot.at, PHASE.input))) boot.reading = false;
}

/**
 * The boot marks to write at this flush, in phase order: none before the first scene frame; then each phase known and
 * not written yet, marked written. The timeline is read first while it is read. Called at every flush with a listener,
 * where a second's lines are built anyway: once every phase is written it walks five numbers and finds nothing.
 *
 * @param boot - The boot marks.
 * @returns Fresh mark lines.
 */
export function takeBootMarks(boot: BootMarks): PerfMarkLine[] {
  const lines: PerfMarkLine[] = [];

  if (Number.isNaN(cellF64(boot.at, PHASE.scene))) return lines;
  if (boot.reading) readTimeline(boot);

  for (const [index, phase] of BOOT_PHASES.entries()) {
    const at = cellF64(boot.at, index);
    const bit = 1 << index;

    if ((boot.written & bit) !== 0 || Number.isNaN(at)) continue;

    boot.written |= bit;
    lines.push(markLineAt(`boot:${phase}`, at));
  }

  return lines;
}
