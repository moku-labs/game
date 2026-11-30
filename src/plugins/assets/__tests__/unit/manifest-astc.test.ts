import { describe, expect, it } from "vitest";
import { parseManifest } from "../../manifest";
import { emitManifest } from "../../scan/emit";
import type { Manifest, ManifestFile } from "../../types";

// ---------------------------------------------------------------------------
// T10 of change 2026-11-29-astc-large-art: `astc` of a manifest file. The packer writes it after `mips`; the plugin
// keeps a valid one and drops anything else, so an older or broken manifest still loads its WebP.
// ---------------------------------------------------------------------------

/** A packed KTX2 entry, as the packer writes it. */
const PACKED = { path: "ui/ui.card-3b1d55a0c9.ktx2", mb: 0.473, width: 703, height: 701 };

/**
 * A manifest of one bundle `ui` holding one file.
 *
 * @param file - The file, as raw JSON.
 * @returns The manifest.
 */
function manifestWith(file: Record<string, unknown>): unknown {
  return { version: 2, bundles: { ui: { feature: "ui", tier: "core", mb: 1, files: [file] } } };
}

/**
 * Parses a manifest of one file and answers that file.
 *
 * @param astc - What the file carries as `astc`.
 * @returns The parsed file.
 */
function parsedWith(astc: unknown): ManifestFile | undefined {
  const raw = {
    key: "ui.card",
    path: "ui/ui.card-1.webp",
    width: 703,
    height: 701,
    mb: 1.88,
    astc
  };

  return parseManifest(manifestWith(raw)).bundles.ui?.files[0];
}

describe("T10: astc in the manifest", () => {
  // Bug caught: `astc` is written in another place, so the bytes of a packed manifest change with every edit of the
  // writer, or it is not written at all and the device never finds the KTX2.
  it("writes astc after mips and before nine", () => {
    const manifest: Manifest = {
      version: 2,
      bundles: {
        ui: {
          feature: "ui",
          tier: "core",
          mb: 1,
          files: [
            {
              key: "ui.card",
              path: "ui/ui.card-1.webp",
              width: 703,
              height: 701,
              mb: 2.507,
              mips: true,
              nine: { left: 1, top: 1, right: 1, bottom: 1 },
              astc: PACKED
            }
          ]
        }
      }
    };
    const text = emitManifest(manifest);
    const order = ['"mips"', '"astc"', '"nine"'].map(field => text.indexOf(field));

    expect(order).toEqual(order.toSorted((left, right) => left - right));
    expect(order[1]).toBeGreaterThan(-1);
    expect(JSON.parse(text).bundles.ui.files[0].astc).toEqual(PACKED);
  });

  // Bug caught: the plugin drops a valid mark or object, so the KTX2 of a packed game is never loaded.
  it("keeps astc true and a valid object", () => {
    expect(parsedWith(true)?.astc).toBe(true);
    expect(parsedWith(PACKED)?.astc).toEqual(PACKED);
  });

  // Bug caught: a broken `astc` reaches `loadFile`, which fetches `undefined` or builds a texture of NaN size.
  it("drops a path that is not a string, a negative mb, an object without width, and a string", () => {
    for (const broken of [
      { ...PACKED, path: 1 },
      { ...PACKED, mb: -1 },
      { path: PACKED.path, mb: PACKED.mb, height: PACKED.height },
      { ...PACKED, width: 0.5 },
      "x"
    ]) {
      expect(parsedWith(broken), JSON.stringify(broken)).not.toHaveProperty("astc");
    }
  });
});
