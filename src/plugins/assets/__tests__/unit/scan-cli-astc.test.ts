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
  astc: { pictures: 0, ktx2Mb: 0 },
  tried: [] as PackResult["astcTry"],
  atlas: [] as PackResult["astcAtlas"]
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
        astcTry: fake.tried ?? [],
        astcAtlas: fake.atlas ?? [],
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
  fake.tried = [];
  fake.atlas = [];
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

// Change 2026-12-02-f275-astc-atlas, part A.
describe("runCli and --astc-try", () => {
  it("hands the pages and the default limit to the pack, and nothing without the flag", async () => {
    await packRun(["--astc-try", "ui/main-0, ui/main-1"]);
    await packRun(["--astc-try", "passing", "--astc-edge", "1.5"]);
    await packRun([]);

    expect(fake.calls.map(call => call.astcTry)).toEqual([
      { pages: ["ui/main-0", "ui/main-1"], edge: 0.97 },
      { pages: "passing", edge: 1.5 },
      undefined
    ]);
  });

  // Bug caught: a page that went out with bad frames prints nothing, and a person has to find them in the game.
  it("prints each page with its worse frames, and a page it left as WebP", async () => {
    fake.tried = [
      {
        id: "ui/main-0",
        taken: true,
        rgbaMb: 15.805,
        pages: 2,
        mb: 3.953,
        excess: 1.042,
        frames: 92,
        worse: 1,
        worst: [{ key: "ui.gift", webp: 1.97, astc: 3.012 }]
      },
      {
        id: "ui/main-1",
        taken: true,
        rgbaMb: 15.844,
        pages: 1,
        mb: 3.961,
        excess: 0.56,
        frames: 50,
        worse: 0,
        worst: []
      },
      {
        id: "vitrine/main-0",
        taken: false,
        rgbaMb: 5.7,
        pages: 1,
        mb: 1.4,
        excess: 2,
        frames: 41,
        worse: 2,
        worst: []
      }
    ];

    const { lines } = await packRun(["--astc-try", "passing"]);

    expect(lines).toEqual(
      expect.arrayContaining([
        'warn astc try: "ui/main-0" as ASTC, 3.953 MB, 1 of 92 frames worse than its WebP by more than 0.97',
        "warn   ui.gift  edge 1.97 → 3.01",
        'info astc try: "ui/main-1" as ASTC, 3.961 MB, 0 of 50 frames worse than its WebP by more than 0.97',
        'info astc try: "vitrine/main-0" stays WebP, 2 of 41 frames worse than its WebP by more than 0.97'
      ])
    );
  });

  it.each([
    [["--astc-try", "ui/main-0", "--no-astc"], '"--astc-try" needs ASTC; drop "--no-astc".'],
    [["--astc-edge", "1"], '"--astc-edge" goes with "--astc-try".'],
    [["--astc-try", "passing", "--astc-edge", "-1"], '"--astc-edge" needs a number of 0 or more.'],
    [["--astc-try", " , "], '"--astc-try" needs page ids or "passing".']
  ])("refuses %j", async (flags, message) => {
    const { code, lines } = await packRun(flags);

    expect(code).toBe(1);
    expect(lines.join("\n")).toContain(message);
    expect(fake.calls).toEqual([]);
  });
});

/** A compressed page with worse frames. */
const page = (worse: number): NonNullable<PackResult["astcAtlas"]>[number] => ({
  id: "ui/main-0",
  taken: true,
  rgbaMb: 8,
  pages: 1,
  mb: 2,
  frames: 40,
  excess: worse === 0 ? 0.4 : 2.02,
  worse,
  worst: Array.from({ length: worse }, (_, index) => ({
    key: `ui.art.star-${index}`,
    webp: 1.18,
    astc: 3.2
  }))
});

// Change 2026-12-02-f275-astc-atlas, part B.
describe("runCli and astcAtlas", () => {
  it("warns about the worse frames of a compressed page and says how to keep one plain", async () => {
    fake.atlas = [page(2)];

    const { code, lines } = await packRun([]);

    expect(code).toBe(0);
    expect(lines).toEqual(
      expect.arrayContaining([
        'warn "ui/main-0" as ASTC: 2 frames are worse than its WebP by more than 0.97.',
        "warn   ui.art.star-0  edge 1.18 → 3.20",
        "warn   ui.art.star-1  edge 1.18 → 3.20",
        'warn   To keep one plain, add it to astcAtlas.except of "ui".'
      ])
    );
  });

  // Bug caught: a page of a hundred bad frames fills the console of every build.
  it("lists ten frames and counts the rest, and says nothing of a page without one", async () => {
    fake.atlas = [page(13), { ...page(0), id: "ui/main-1" }];

    const { lines } = await packRun([]);

    expect(lines.filter(line => line.includes("edge 1.18"))).toHaveLength(10);
    expect(lines).toContain("warn   and 3 more: moku-game astc");
    expect(lines.join("\n")).not.toContain("ui/main-1");
  });
});

describe("runCli and --astc-report", () => {
  // Bug caught: the report writes the pack, or the dev keys, of the game it only looks at.
  it("packs dry, every main page at the limit, and prints the pages and an except", async () => {
    fake.tried = [
      {
        ...page(0),
        id: "ui/main-1",
        taken: true,
        rgbaMb: 15.844,
        mb: 3.961,
        frames: 50,
        excess: 0.56
      },
      {
        ...page(1),
        taken: false,
        worst: [{ key: "ui.art.card", webp: 2.46, astc: 3.5 }],
        excess: 1.04
      }
    ];
    fake.atlas = [
      { ...page(0), id: "visitors/main-0", rgbaMb: 6.341, mb: 1.588, frames: 42, excess: 0 }
    ];

    const { code, lines } = await packRun(["--astc-report"]);

    expect(code).toBe(0);
    expect(fake.calls.map(call => [call.dry, call.astcTry])).toEqual([
      [true, { pages: "passing", edge: 0.97 }]
    ]);
    expect(lines).toEqual([
      "info page                 MB  as ASTC  pages  frames  worse  worst edge  passes  astcAtlas",
      "info ui/main-1        15.844    3.961      1      50      0       +0.56     yes          -",
      "info ui/main-0             8        2      1      40      1       +1.04      no          -",
      'info   except: ["art/card.png"]',
      "info visitors/main-0   6.341    1.588      1      42      0       +0.00     yes         on"
    ]);
  });

  it("takes --astc-edge, and refuses --astc-try beside it", async () => {
    await packRun(["--astc-report", "--astc-edge", "1.5"]);

    expect(fake.calls.map(call => call.astcTry?.edge)).toEqual([1.5]);

    const { code, lines } = await packRun(["--astc-report", "--astc-try", "passing"]);

    expect(code).toBe(1);
    expect(lines.join("\n")).toContain('"--astc-report" looks at every page; drop "--astc-try".');
  });
});
