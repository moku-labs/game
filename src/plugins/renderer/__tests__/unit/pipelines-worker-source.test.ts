import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { GENERATED, workerSourceModule } from "../../../../../scripts/build-pipelines-worker";

// ---------------------------------------------------------------------------
// Unit (F258, R4): the committed source of the Worker is the bundle of its entry. The runner makes its Worker from
// `WORKER_SOURCE`, never from `worker.ts`: an entry changed without `bun scripts/build-pipelines-worker.ts` ships the
// old Worker while every test of the entry is green.
// ---------------------------------------------------------------------------

describe("worker-source.generated.ts", () => {
  // Bug: a change of worker.ts (or of what it imports) was not written into the generated source.
  it("equals a fresh bundle of the Worker entry", async () => {
    expect(readFileSync(GENERATED, "utf8")).toBe(await workerSourceModule());
  });
});
