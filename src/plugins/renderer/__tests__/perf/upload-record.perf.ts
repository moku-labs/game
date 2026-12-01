import { beforeAll, describe, expect, it } from "vitest";
import { SECTION } from "../../monitor/types";
import type { AgentRenderer } from "../perf-harness";
import { BUDGET, NOISE } from "./budgets";
import { bytesPerCall, startPlainAgent } from "./fixtures";
import { ART_SOURCE, type UploadSystem, uploadSystem } from "./upload-record.fixture";

// ---------------------------------------------------------------------------
// Perf: one texture upload of an agent build (F260). The counting texture system times Pixi's upload and keeps one
// record in the pre-made upload ring: the frame path pays two clock reads and indexed stores, never an object, with
// the monitor's `passes` section on and with it off.
// ---------------------------------------------------------------------------

let agent: AgentRenderer;
let system: UploadSystem;

beforeAll(async () => {
  agent = await startPlainAgent();
  system = uploadSystem();
});

describe("one texture upload", () => {
  // Bug: the record builds its key or format (a template string, a copy), boxes its times, or grows the ring.
  it("allocates nothing with the passes section on, its record kept", () => {
    const before = agent.pc.sinks.uploads?.written ?? 0;

    expect(bytesPerCall(() => system.onSourceUpdate(ART_SOURCE))).toBeLessThanOrEqual(
      BUDGET.uploadRecordOn + NOISE
    );
    expect(agent.pc.sinks.uploads?.written).toBeGreaterThan(before);
  });

  // Bug: the switched-off path still reads the clock into a boxed number or makes the record.
  it("allocates nothing with the passes section off", () => {
    agent.pc.sinks.sections &= ~SECTION.passes;

    expect(bytesPerCall(() => system.onSourceUpdate(ART_SOURCE))).toBeLessThanOrEqual(
      BUDGET.uploadRecordOff + NOISE
    );
  });
});
