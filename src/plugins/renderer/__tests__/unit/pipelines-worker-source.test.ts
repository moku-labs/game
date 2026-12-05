import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { GENERATED, workerSourceModule } from "../../../../../scripts/build-pipelines-worker";

// ---------------------------------------------------------------------------
// Unit (F258, R4): the committed source of the Worker is the bundle of its entry. The runner makes its Worker from
// `WORKER_SOURCE`, never from `worker.ts`: an entry changed without `bun scripts/build-pipelines-worker.ts` ships the
// old Worker while every test of the entry is green.
// ---------------------------------------------------------------------------

/** The committed source, and the Bun that bundled it: another Bun minifies to other text (CI pins this one). */
const committed = readFileSync(GENERATED, "utf8");
const bundledBy = /Bundled by Bun (\S+)\./.exec(committed)?.[1];

describe("worker-source.generated.ts", () => {
  // Bug: the generated source does not say which Bun bundled it, so the check below never runs anywhere.
  it("names the Bun that bundled it", () => {
    expect(bundledBy).toMatch(/^\d+\.\d+\.\d+/);
  });

  // Bug: a change of worker.ts (or of what it imports) was not written into the generated source.
  it.skipIf(bundledBy !== Bun.version)("equals a fresh bundle of the Worker entry", async () => {
    expect(committed).toBe(await workerSourceModule());
  });
});
