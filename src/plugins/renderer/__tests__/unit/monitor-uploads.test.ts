/* eslint-disable unicorn/no-null -- a log line is JSON: a source without a format is null. */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PerfEventLine } from "../../monitor/log-types";
import { createMonitorState } from "../../monitor/state";
import { UPLOAD_SLOTS } from "../../monitor/uploads";
import { FakeGpuTextureSystem, fakeExtensions, WEBGPU_SYSTEM } from "../fake-pixi";
import { type AgentRenderer, linesOf, startAgent } from "../perf-harness";

// ---------------------------------------------------------------------------
// Unit: the texture uploads one by one (F260). The counting texture system of an agent build times each
// `onSourceUpdate` and keeps one record; the flush writes one `upload` event per record, boot frames included, with
// the key the source's label gives (or "target", "text", "other"), and counts the records a full ring overwrote.
// ---------------------------------------------------------------------------

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** A source as the counting texture system reads it. */
type TestSource = {
  label: string;
  uploadMethodId: string;
  resource: unknown;
  pixelWidth: number;
  pixelHeight: number;
  format?: string;
};

/** The counting WebGPU texture system the registry holds, made for one application. */
function textureSystem(): { onSourceUpdate(source: TestSource): void } {
  const Counting = fakeExtensions.named(WEBGPU_SYSTEM, "texture") as unknown as new () => {
    onSourceUpdate(source: TestSource): void;
  };

  return new Counting();
}

/** Makes every upload of the fake take `ms` of page clock. */
function uploadsTake(agent: AgentRenderer, ms: number): void {
  const prototype = FakeGpuTextureSystem.prototype as unknown as { onSourceUpdate(): void };

  vi.spyOn(prototype, "onSourceUpdate").mockImplementation(() => {
    agent.clock.now += ms;
  });
}

/** An art source of the assets plugin: labelled with its asset key. */
function art(label: string, width: number, height: number): TestSource {
  return {
    label,
    uploadMethodId: "image",
    resource: {},
    pixelWidth: width,
    pixelHeight: height,
    format: "rgba8unorm"
  };
}

/** The `upload` events that carry a key: one per upload. */
function perUpload(lines: Parameters<typeof linesOf>[0]): PerfEventLine[] {
  return linesOf(lines, "event").filter(line => line.name === "upload" && "key" in line.detail);
}

describe("the uploads one by one", () => {
  // Bug: the per-upload record is missing, its timing or key is wrong, or the uploads of the boot (before and in the
  // first drawn frame) are dropped as the per-frame `upload` line drops them.
  it("writes one upload event per upload with its key, MiB, ms, size, format, frame and boot", async () => {
    const agent = await startAgent();
    const system = textureSystem();
    const lines = agent.listen();
    let first = true;

    agent.mock.modules.monitor.attach();
    uploadsTake(agent, 2.5);
    // The first upload lands in the render phase of the first drawn frame: still the boot.
    agent.mock.frames.push({
      phase: "render",
      callback: () => {
        if (first) system.onSourceUpdate(art("ui.panel", 512, 256));
        first = false;
      }
    });
    agent.frame({ at: 0, workMs: 4 });
    system.onSourceUpdate(art("board/main-1", 1024, 1024));
    agent.frame({ at: 1000, workMs: 4 });

    expect(perUpload(lines).map(line => [line.frame, line.detail])).toEqual([
      [
        0,
        {
          key: "ui.panel",
          mb: 0.5,
          ms: 2.5,
          width: 512,
          height: 256,
          format: "rgba8unorm",
          frame: 0,
          boot: true
        }
      ],
      // Between frames: the frame that runs next, as `perf.frame` counts it.
      [
        2,
        {
          key: "board/main-1",
          mb: 4,
          ms: 2.5,
          width: 1024,
          height: 1024,
          format: "rgba8unorm",
          frame: 2,
          boot: false
        }
      ]
    ]);
  });

  // Bug: a render target is named by its label or counted with bytes it never sends; a text page without a label, or
  // a source with neither label nor mark, is named "" or crashes the record.
  it("names a render target, a text page and an unlabelled source, and sends no MiB for a target", async () => {
    const agent = await startAgent();
    const system = textureSystem();
    const lines = agent.listen();
    const page: TestSource = { ...art("", 256, 256), format: "bgra8unorm" };

    agent.mock.modules.monitor.attach();
    agent.mock.modules.host.mark(page, "text");
    system.onSourceUpdate({
      ...art("kept:ward", 64, 64),
      uploadMethodId: "unknown",
      resource: null
    });
    system.onSourceUpdate(page);
    system.onSourceUpdate({
      label: "",
      uploadMethodId: "image",
      resource: {},
      pixelWidth: 2,
      pixelHeight: 2
    });
    agent.frame({ at: 0 });
    agent.frame({ at: 1000 });

    expect(
      perUpload(lines).map(line => [line.detail.key, line.detail.mb, line.detail.format])
    ).toEqual([
      ["target", 0, "rgba8unorm"],
      ["text", 0.25, "bgra8unorm"],
      ["other", 0, null]
    ]);
  });

  // Bug: the ring records while its section is off, so a switched-off `passes` still pays the clock reads.
  it("records nothing while the passes section is off", async () => {
    const agent = await startAgent({
      config: { monitor: { budgetMs: "rate", frames: 64, sections: { passes: false } } }
    });
    const system = textureSystem();

    system.onSourceUpdate(art("ui.panel", 8, 8));

    expect(agent.pc.sinks.uploads?.written).toBe(0);
  });

  // Bug: a full ring grows, drops the newest instead of the oldest, or loses records without saying so.
  it("keeps the newest records of a full ring and writes how many it overwrote first", async () => {
    const agent = await startAgent();
    const system = textureSystem();

    for (let index = 0; index < UPLOAD_SLOTS + 8; index += 1) {
      system.onSourceUpdate(art(`key-${index}`, 4, 4));
    }

    const lines = agent.listen();

    agent.frame({ at: 0 });
    agent.frame({ at: 1000 });

    const uploads = linesOf(lines, "event").filter(line => line.name === "upload");

    expect(uploads[0]?.detail).toEqual({ lost: 8 });
    expect(uploads.slice(1).map(line => line.detail.key)).toHaveLength(UPLOAD_SLOTS);
    expect(uploads[1]?.detail.key).toBe("key-8");
    expect(uploads.at(-1)?.detail.key).toBe(`key-${UPLOAD_SLOTS + 7}`);
  });

  // Bug: a build without the agent flag makes the ring, so a game pays its columns.
  it("makes no ring outside an agent build", () => {
    expect(createMonitorState({ budgetMs: "rate", frames: 64 }).sinks.uploads).toBeUndefined();
  });
});
