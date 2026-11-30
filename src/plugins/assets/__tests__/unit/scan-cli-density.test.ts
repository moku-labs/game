import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runCli, type ScanUi } from "../../scan/cli";
import type { PackOptions, PackResult } from "../../scan/pack/pack";
import { makeTree, pngBytes, removeTree, stringsTools } from "./scan-fixtures";

// ---------------------------------------------------------------------------
// The scan command line of a shrink (R1, R5b): `--density <n>` reaches the
// packer, a bad value is one problem, a drawn size without a density is one
// note, and the pack summary names what was shrunk. The packer is a fake.
// ---------------------------------------------------------------------------

/** Every option set the fake packer was called with, and what it answers. */
const fake = vi.hoisted(() => ({ calls: [] as PackOptions[] }));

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
        shrunk: 2,
        savedMb: 1.5,
        astc: { pictures: 0, ktx2Mb: 0 },
        large: 0,
        largeMb: 0
      });
    }
  };
});

const roots: string[] = [];

/** A recorder of the CLI lines. */
function recorder(): ScanUi & { lines: string[] } {
  const lines: string[] = [];

  return {
    lines,
    info: message => lines.push(`info ${message}`),
    warn: message => lines.push(`warn ${message}`),
    error: message => lines.push(`error ${message}`)
  };
}

/** A game with one texture whose name carries a drawn size, or none. */
async function game(name: string): Promise<string> {
  const root = await makeTree({ [`features/ui/assets/${name}`]: pngBytes(64, 64) });

  roots.push(root);

  return root;
}

/** Runs a pack of a game into a temp folder under its root, with the extra flags given. */
async function packRun(
  root: string,
  extra: readonly string[]
): Promise<{ code: number; lines: string[] }> {
  const ui = recorder();
  const code = await runCli(
    ["--root", root, "--pack", path.join(root, "dist"), "--no-cache", ...extra],
    stringsTools(),
    ui
  );

  return { code, lines: ui.lines };
}

/** The note of a drawn size on a pack run without a density. */
const NO_DENSITY = "warn drawn is read only with assets.density.";

afterEach(async () => {
  fake.calls.length = 0;
  await Promise.all(roots.splice(0).map(root => removeTree(root)));
});

describe("runCli --density", () => {
  it("hands the density to the packer and prints what it shrank", async () => {
    // Bug caught: the flag is parsed and dropped, so a game's density never shrinks a picture.
    const { code, lines } = await packRun(await game("bow{max=56}.png"), ["--density", "3"]);

    expect(code).toBe(0);
    expect(fake.calls.map(call => call.density)).toEqual([3]);
    expect(lines.at(-1)).toContain("0 KB, shrunk 2 (−1.5 MB). cache: off.");
    expect(lines).not.toContain(NO_DENSITY);
  });

  it("refuses a density of 0 or one that is not a number", async () => {
    // Bug caught: a 0 or NaN reaches the packer and shrinks every picture to 1 px.
    const root = await game("bow.png");

    for (const value of ["0", "abc", "-2"]) {
      const { code, lines } = await packRun(root, ["--density", value]);

      expect(code).toBe(1);
      expect(lines).toEqual(['error [game] assets: "--density" needs a number above 0.']);
    }

    expect(fake.calls).toEqual([]);
  });

  it("notes once that drawn needs a density when a pack runs without one", async () => {
    // Bug caught: the game's sizes are ignored in silence, or the note repeats per texture.
    const root = await makeTree({
      "features/ui/assets/bow{max=56}.png": pngBytes(64, 64),
      "features/ui/assets/cup{max=30}.png": pngBytes(64, 64)
    });

    roots.push(root);

    const { code, lines } = await packRun(root, []);

    expect(code).toBe(0);
    expect(lines.filter(line => line === NO_DENSITY)).toHaveLength(1);
    expect(fake.calls.map(call => call.density)).toEqual([undefined]);
  });

  it("has no note for a game without drawn sizes, and a dev run ignores the density", async () => {
    // Bug caught: the note fires on every pack, or a dev run packs because of the flag.
    const root = await game("bow.png");
    const pack = await packRun(root, []);
    const ui = recorder();

    expect(pack.lines).not.toContain(NO_DENSITY);
    expect(await runCli(["--root", root, "--density", "3"], stringsTools(), ui)).toBe(0);
    expect(fake.calls).toHaveLength(1);
  });
});
