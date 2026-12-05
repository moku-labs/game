/* eslint-disable unicorn/no-null -- the file is JSON, and a parse that fails answers null. */
import { describe, expect, it } from "vitest";
import { hashCodes, type PipelineFile, parsePipelineFile } from "../../pipelines/format";
import s1 from "../fixtures/pipelines-s1.json";

// ---------------------------------------------------------------------------
// Unit (F258, R1): the file of recorded GPU programs. The fixture is the S1 file of the real game (Mac WKWebView),
// trimmed to its first six pipelines, in R1's shape; its hash was computed by an FNV-1a over UTF-8 bytes of its own.
// A file that fails any check parses to null and never throws.
// ---------------------------------------------------------------------------

/**
 * A fresh copy of the fixture, for a test to break one field of.
 *
 * @returns The copy, as parsed JSON.
 */
function copy(): Record<string, unknown> & PipelineFile {
  return structuredClone(s1) as Record<string, unknown> & PipelineFile;
}

/**
 * Restamps a changed copy with the hash of its codes, so only the change under test can fail it; a copy whose stamp or
 * codes the change broke stays as it is.
 *
 * @param file - The copy.
 * @returns The copy.
 */
function restamped<File extends PipelineFile>(file: File): File {
  const codes = file.modules.map(module => module.code);

  if (file.stamp !== undefined && codes.every(code => typeof code === "string")) {
    file.stamp.hash = hashCodes(codes);
  }

  return file;
}

describe("parsePipelineFile", () => {
  // Bug: the runner drops the file the recorder wrote, and the Worker never runs on the iPhone.
  it("parses the S1-shaped file with its prefix, its modules and its layouts", () => {
    const file = parsePipelineFile(s1);

    expect(file?.pipelines).toHaveLength(6);
    expect(file?.prefix).toBe(3);
    expect(file?.modules).toHaveLength(8);
    expect(file?.pipelines[0]?.kind).toBe("compute");
    expect(file?.pipelines[3]?.layout).toBe(0);
  });

  // Bug: a hand-edited module (or a file cut short) reaches the Worker, which compiles programs the page never asks
  // for while `ready` waits.
  it("answers null when a module's code no longer matches the hash", () => {
    const file = copy();

    file.modules[0] = { code: `${file.modules[0]?.code ?? ""}\n` };

    expect(parsePipelineFile(file)).toBeNull();
  });

  // Bug: a stale or broken field throws inside the start, and the renderer never comes up.
  it.each<[string, (file: Record<string, unknown> & PipelineFile) => void]>([
    ["another version", file => Object.assign(file, { version: 2 })],
    ["no stamp", file => Reflect.deleteProperty(file, "stamp")],
    ["a stamp without the engine", file => Reflect.deleteProperty(file.stamp, "engine")],
    ["a sampler limit that is no count", file => Object.assign(file.stamp, { samplers: -1 })],
    ["a prefix past the pipelines", file => Object.assign(file, { prefix: 7 })],
    ["a prefix that is no count", file => Object.assign(file, { prefix: 1.5 })],
    ["a module without code", file => Object.assign(file.modules, { 1: { text: "" } })],
    [
      "a stage module out of range",
      file => Object.assign(file.pipelines[3]?.vertex ?? {}, { module: 8 })
    ],
    ["a layout out of range", file => Object.assign(file.pipelines[3] ?? {}, { layout: 6 })],
    [
      "a bind group layout out of range",
      file => Object.assign(file.pipelineLayouts[0] ?? {}, { bindGroupLayouts: [0, 4] })
    ],
    [
      "a render pipeline without a vertex stage",
      file => Reflect.deleteProperty(file.pipelines[3] ?? {}, "vertex")
    ],
    [
      "a compute pipeline with a vertex stage",
      file => Object.assign(file.pipelines[0] ?? {}, { vertex: { module: 0 } })
    ],
    ["an unknown kind", file => Object.assign(file.pipelines[1] ?? {}, { kind: "renderAsync" })],
    ["a null label", file => Object.assign(file.pipelines[1] ?? {}, { label: null })],
    [
      "constants that are not numbers",
      file => Object.assign(file.pipelines[0]?.compute ?? {}, { constants: { TEST_VALUE: "1" } })
    ],
    [
      "targets that are no list",
      file => Object.assign(file.pipelines[1]?.fragment ?? {}, { targets: {} })
    ],
    [
      "bind group entries that are no list",
      file => Object.assign(file.bindGroupLayouts[0] ?? {}, { entries: 3 })
    ],
    ["pipelines that are no list", file => Object.assign(file, { pipelines: {} })]
  ])("answers null for %s", (_name, breakIt) => {
    const file = copy();

    breakIt(file);

    expect(parsePipelineFile(restamped(file))).toBeNull();
  });

  // Bug: the runner's `JSON.parse` of a 404 page or of `null` throws instead of falling back.
  it.each([null, "pipelines", 3, []])("answers null for %j", value => {
    expect(parsePipelineFile(value)).toBeNull();
  });

  // Bug: a file with no prefix (the first screen needs nothing) is refused, so the Worker never runs for it.
  it("parses a prefix of 0 and one of every pipeline", () => {
    const none = copy();
    const all = copy();

    none.prefix = 0;
    all.prefix = 6;

    expect(parsePipelineFile(none)?.prefix).toBe(0);
    expect(parsePipelineFile(all)?.prefix).toBe(6);
  });
});

describe("hashCodes", () => {
  // Bug: the hash moves between the recorder and the page (another walk of the codes), and every file is stale.
  it("is FNV-1a 32 of the codes joined by NUL, as 8 hex digits", () => {
    expect(hashCodes([])).toBe("811c9dc5");
    expect(hashCodes(["a"])).toBe("e40c292c");
    expect(hashCodes(["ab", "c"])).not.toBe(hashCodes(["a", "bc"]));
    expect(hashCodes(["fn main() {}", "x"])).toBe(hashCodes(["fn main() {}", "x"]));
  });
});
