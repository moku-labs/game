import { describe, expect, it } from "vitest";
import { BUDGET, NOISE_BYTES } from "./budgets";
import { changedPatchCall } from "./changed-patch.fixture";
import { bytesPerCall } from "./fixtures";

describe("ui visual written again: heap per call", () => {
  // Bug caught (F-STYLE-OVER-MOTION review): the patches were kept by component name alone, so a resized panel and a
  // faded one in the same pass built each other's record again at every pass.
  it("writes the changed fields of two panels that changed different fields within budget", async ({
    annotate
  }) => {
    const bytes = bytesPerCall(changedPatchCall());

    await annotate(`keptChangedPatch, a resize and a fade in one pass: ${bytes} B a call`);
    expect(bytes).toBeLessThanOrEqual(BUDGET.changedPatch + NOISE_BYTES);
  });
});
