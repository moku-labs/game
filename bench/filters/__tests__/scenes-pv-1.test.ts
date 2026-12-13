import { afterEach, describe, expect, it } from "vitest";
import { PV_ARMS } from "../lib/a26";
import { complaints, open, partOf, stopRunning } from "./scenes-helpers";

// Part 1 of 2 of the pv arms; the parts run in parallel with the other scene files.

afterEach(stopRunning);

describe("every scene", () => {
  // Bug: a pv arm throws on mount or on its tick, or a filter of it is not in the feature.
  it.each(partOf(PV_ARMS, 0, 2))("%s mounts, draws and moves without a complaint", async name => {
    const { app, driver } = await open();

    app.bench.show(name, { k: 0 });
    await driver.frames(40);
    expect(app.bench.current()?.scene).toBe(name);
    expect(complaints(app)).toEqual([]);
  });
});
