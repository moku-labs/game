import { describe, expect, it } from "vitest";
import { parseManifest } from "../../manifest";
import { emitManifest } from "../../scan/emit";
import type { Manifest } from "../../types";

// ---------------------------------------------------------------------------
// Change 2026-12-06-f302-shared-twins, the manifest (T3): `twin` is kept only as 32 lower-case hex chars of a packed
// manifest, and written right after `astc`.
// ---------------------------------------------------------------------------

/** A valid twin id: 32 lower-case hex chars. */
const TWIN = "4e1c09b7a24e1c09b7a24e1c09b7a24e";

/**
 * A manifest of one loose picture carrying the given `twin`.
 *
 * @param version - The version of the manifest.
 * @param twin - What the `twin` field carries.
 * @returns The raw JSON object.
 */
function rawWith(version: number, twin: unknown): unknown {
  return {
    version,
    bundles: {
      ep01: {
        feature: "ep01",
        tier: "lazy",
        mb: 0.25,
        files: [
          {
            key: "ep01.room",
            path: "ep01/ep01.room-5e0a71bd42.webp",
            width: 256,
            height: 256,
            mb: 0.25,
            twin
          }
        ]
      }
    }
  };
}

/**
 * Reads the `twin` the parser kept for the one picture.
 *
 * @param raw - The raw manifest.
 * @returns The kept id, or `undefined`.
 */
function keptTwin(raw: unknown): string | undefined {
  return parseManifest(raw).bundles.ep01?.files[0]?.twin;
}

describe("T3: the twin of a manifest file", () => {
  // Bug caught: the id of a packed manifest is dropped, so no picture ever shares.
  it("keeps 32 lower-case hex chars in a packed manifest", () => {
    expect(keptTwin(rawWith(2, TWIN))).toBe(TWIN);
  });

  // Bug caught: a malformed id ("", upper case, a ten-char id of an older pack, a wrong length, a number) makes unrelated pictures share one texture.
  it.each([
    ["an empty string", ""],
    ["upper case", TWIN.toUpperCase()],
    ["the old ten-char id", "4e1c09b7a2"],
    ["a wrong length: 31 chars", TWIN.slice(1)],
    ["a wrong length: 33 chars", `${TWIN}1`],
    ["a non-hex char", `${TWIN.slice(1)}g`],
    ["a number", 4_109_772],
    ["an object", { id: TWIN }]
  ])("drops %s", (_name, twin) => {
    expect(keptTwin(rawWith(2, twin))).toBeUndefined();
  });

  // Bug caught: a dev (version 1) manifest shares textures, and the hot swap of one key changes the picture of another.
  it("drops a valid id in a version 1 manifest", () => {
    expect(keptTwin(rawWith(1, TWIN))).toBeUndefined();
  });

  // Bug caught: the packer writes the field in a place of its own, or drops it, and two packs of the same tree differ.
  it("is written right after astc and read back the same", () => {
    const manifest: Manifest = {
      version: 2,
      bundles: {
        ep01: {
          feature: "ep01",
          tier: "lazy",
          mb: 0.25,
          files: [
            {
              key: "ep01.room",
              path: "ep01/ep01.room-5e0a71bd42.webp",
              width: 256,
              height: 256,
              mb: 0.25,
              astc: { path: "ep01/ep01.room-7d2c90f1ab.ktx2", mb: 0.063, width: 256, height: 256 },
              twin: TWIN,
              nine: { left: 8, top: 8, right: 8, bottom: 8 }
            }
          ]
        }
      }
    };
    const text = emitManifest(manifest);
    const fields = Object.keys(
      (JSON.parse(text) as { bundles: { ep01: { files: Array<Record<string, unknown>> } } }).bundles
        .ep01.files[0] ?? {}
    );

    expect(fields).toEqual(["key", "path", "width", "height", "mb", "astc", "twin", "nine"]);
    expect(parseManifest(JSON.parse(text))).toEqual(manifest);
  });
});
