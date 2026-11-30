import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runCli, type ScanUi } from "../../scan/cli";
import type { PackOptions, PackResult } from "../../scan/pack/pack";
import { makeTree, pngBytes, removeTree, stringsTools } from "./scan-fixtures";

// ---------------------------------------------------------------------------
// Change 2026-11-29-astc-large-art, P11–P12: the scan command line of a pack with marked pictures. `--no-astc`
// reaches the packer as `astc: false`, and the pack prints one line about ASTC. The packer is a fake.
// ---------------------------------------------------------------------------

/** Every option set the fake packer was called with, and the ASTC part it answers. */
const fake = vi.hoisted(() => ({
  calls: [] as PackOptions[],
  astc: { pictures: 0, ktx2Mb: 0 }
}));

vi.mock("../../scan/pack/pack", async importOriginal => {
  const original = await importOriginal<typeof import("../../scan/pack/pack")>();

  return {
    ...original,
    packAssets: (options: PackOptions): Promise<PackResult> => {
      fake.calls.push(options);

      return Promise.resolve({
        manifest: { version: 2, bundles: {} },
        pages: 0,
        loose: 0,
        bytes: 0,
        cacheHits: 0,
        notes: [],
        shrunk: 0,
        savedMb: 0,
        astc: fake.astc,
        large: 0,
        largeMb: 0
      });
    }
  };
});

const roots: string[] = [];

afterEach(async () => {
  fake.calls.length = 0;
  fake.astc = { pictures: 0, ktx2Mb: 0 };
  await Promise.all(roots.splice(0).map(root => removeTree(root)));
});

/**
 * Packs a game of two marked pictures and an unmarked one with the extra flags given.
 *
 * @param extra - Flags after `--pack`.
 * @returns The exit code and the console lines.
 */
async function packRun(extra: readonly string[]): Promise<{ code: number; lines: string[] }> {
  const root = await makeTree({
    "features/ui/assets.ts":
      'export const a = { kind: "bundles", map: { ui: { tier: "core", astc: ["art/**"] } } };\n',
    "features/ui/assets/art/card.png": pngBytes(64, 64),
    "features/ui/assets/art/hall.png": pngBytes(64, 64),
    "features/ui/assets/icon.png": pngBytes(64, 64)
  });
  const lines: string[] = [];
  const ui: ScanUi = {
    info: message => lines.push(`info ${message}`),
    warn: message => lines.push(`warn ${message}`),
    error: message => lines.push(`error ${message}`)
  };

  roots.push(root);

  const code = await runCli(
    ["--root", root, "--pack", path.join(root, "dist"), "--no-cache", ...extra],
    stringsTools(),
    ui
  );

  return { code, lines };
}

describe("runCli and astc", () => {
  // Bug caught: the pack summary says nothing about the KTX2 files, so a pack that marks the album looks the same as
  // one that silently packed WebP only.
  it("passes ASTC on by default and prints the pictures and MB of KTX2", async () => {
    fake.astc = { pictures: 2, ktx2Mb: 1.25 };

    const { code, lines } = await packRun([]);

    expect(code).toBe(0);
    expect(fake.calls.map(call => call.astc)).toEqual([true]);
    expect(lines).toContain("info astc: 2 pictures, 1.25 MB of KTX2");
  });

  // Bug caught: `--no-astc` is refused as an unknown option or parsed and dropped, so a web deploy without astcenc
  // fails; or the line does not say how many marked pictures went out as WebP.
  it("passes --no-astc as astc false and says how many marked pictures were packed as WebP only", async () => {
    const { code, lines } = await packRun(["--no-astc"]);

    expect(code).toBe(0);
    expect(fake.calls.map(call => call.astc)).toEqual([false]);
    expect(lines).toContain("info astc: off (--no-astc), 2 marked pictures packed as WebP only");
    expect(lines.some(line => line.includes("MB of KTX2"))).toBe(false);
  });
});
