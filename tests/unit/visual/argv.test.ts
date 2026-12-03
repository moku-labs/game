import { describe, expect, it } from "vitest";
import { parseVisualArgv, resolveVisualOptions } from "../../../src/visual/run";
import type { VisualSetup } from "../../../src/visual/types";

// ---------------------------------------------------------------------------
// Unit (pure): the four flags of the command line, the defaults, and an
// explicit option winning over a flag
// ---------------------------------------------------------------------------

/** A setup whose app is never built: the options do not start a game. */
const headless: VisualSetup = {
  app: () => {
    throw new Error("not built");
  }
};

const withPage: VisualSetup = { ...headless, page: { url: "http://localhost:3000/" } };

describe("parseVisualArgv", () => {
  it("reads nothing from an empty command line", () => {
    expect(parseVisualArgv([])).toEqual({});
  });

  it("reads the four flags; --only repeats", () => {
    expect(
      parseVisualArgv([
        "--update",
        "--no-pixels",
        "--only",
        "reward-popup",
        "--only",
        "home",
        "--dir",
        "visual"
      ])
    ).toEqual({ update: true, pixels: false, only: ["reward-popup", "home"], dir: "visual" });
  });

  it("reads --webgl as the WebGL leg", () => {
    expect(parseVisualArgv(["--webgl", "--only", "home"])).toEqual({
      renderer: "webgl",
      only: ["home"]
    });
  });

  it("reads --pixels as the pixel leg forced on; the last of --pixels and --no-pixels wins", () => {
    expect(parseVisualArgv(["--pixels"])).toEqual({ pixels: true });
    expect(parseVisualArgv(["--no-verify-frames"])).toEqual({ verifyFrames: false });
    expect(parseVisualArgv(["--no-log-errors"])).toEqual({ logErrors: false });
    expect(parseVisualArgv(["--pixels", "--no-pixels"])).toEqual({ pixels: false });
    expect(parseVisualArgv(["--no-pixels", "--pixels"])).toEqual({ pixels: true });
  });

  it("reads --packed as the packed run", () => {
    expect(parseVisualArgv(["--packed"])).toEqual({ packed: true });
    expect(parseVisualArgv(["--pixels", "--packed", "--webgl"])).toEqual({
      pixels: true,
      packed: true,
      renderer: "webgl"
    });
  });

  it("leaves arguments it does not know to the script that got them", () => {
    expect(parseVisualArgv(["run", "--project", "unit", "--update"])).toEqual({ update: true });
  });

  it("refuses --only and --dir without a value", () => {
    expect(() => parseVisualArgv(["--only"])).toThrow(
      "[game] The flag --only needs a value.\n  Write it as --only <name>."
    );
    expect(() => parseVisualArgv(["--dir", "--update"])).toThrow(
      "[game] The flag --dir needs a value.\n  Write it as --dir <path>."
    );
  });
});

describe("resolveVisualOptions", () => {
  it("fills the defaults", () => {
    expect(resolveVisualOptions(headless, { argv: [] })).toEqual({
      dir: "tests/visual",
      update: false,
      pixels: false,
      packed: false,
      verifyFrames: true,
      logErrors: true,
      renderer: "webgpu",
      settleFrames: 600,
      tolerance: { ratio: 0.001, threshold: 24 }
    });
  });

  it("turns pixels on by default only with a page on a Mac", () => {
    expect(resolveVisualOptions(withPage, { argv: [] }).pixels).toBe(process.platform === "darwin");
    expect(resolveVisualOptions(headless, { argv: [] }).pixels).toBe(false);
  });

  it("keeps pixels off off a Mac, even with a page", () => {
    const platform = Object.getOwnPropertyDescriptor(process, "platform") ?? { value: "darwin" };

    try {
      Object.defineProperty(process, "platform", { value: "linux" });
      expect(resolveVisualOptions(withPage, { argv: [] }).pixels).toBe(false);

      Object.defineProperty(process, "platform", { value: "darwin" });
      expect(resolveVisualOptions(withPage, { argv: [] }).pixels).toBe(true);
    } finally {
      Object.defineProperty(process, "platform", platform);
    }
  });

  it("takes the flags of argv", () => {
    const run = resolveVisualOptions(withPage, {
      argv: ["--update", "--no-pixels", "--only", "home", "--dir", "shots"]
    });

    expect(run).toMatchObject({ update: true, pixels: false, only: ["home"], dir: "shots" });
  });

  it("lets an explicit option win over a flag", () => {
    const run = resolveVisualOptions(withPage, {
      argv: ["--update", "--no-pixels", "--only", "home", "--dir", "shots", "--webgl"],
      update: false,
      pixels: true,
      only: ["reward-popup"],
      dir: "baselines",
      renderer: "webgpu",
      settleFrames: 30,
      tolerance: { ratio: 0, threshold: 0 }
    });

    expect(run).toEqual({
      update: false,
      pixels: true,
      packed: false,
      verifyFrames: true,
      logErrors: true,
      only: ["reward-popup"],
      dir: "baselines",
      renderer: "webgpu",
      settleFrames: 30,
      tolerance: { ratio: 0, threshold: 0 }
    });
  });

  it("checks the skipped frames unless --no-verify-frames or the option says no", () => {
    expect(resolveVisualOptions(withPage, { argv: ["--no-verify-frames"] }).verifyFrames).toBe(
      false
    );
    expect(resolveVisualOptions(withPage, { argv: [], verifyFrames: false }).verifyFrames).toBe(
      false
    );
    expect(
      resolveVisualOptions(withPage, { argv: ["--no-verify-frames"], verifyFrames: true })
        .verifyFrames
    ).toBe(true);
  });

  it("counts the logged errors unless --no-log-errors or the option says no", () => {
    const argv = ["--no-log-errors"];

    expect(resolveVisualOptions(withPage, { argv }).logErrors).toBe(false);
    expect(resolveVisualOptions(withPage, { argv: [], logErrors: false }).logErrors).toBe(false);
    expect(resolveVisualOptions(withPage, { argv, logErrors: true }).logErrors).toBe(true);
  });

  it("takes the WebGL leg from --webgl or from the renderer option", () => {
    expect(resolveVisualOptions(withPage, { argv: ["--webgl"] }).renderer).toBe("webgl");
    expect(resolveVisualOptions(withPage, { argv: [], renderer: "webgl" }).renderer).toBe("webgl");
  });

  it("takes the packed run from --packed or from the packed option", () => {
    expect(resolveVisualOptions(withPage, { argv: ["--pixels", "--packed"] }).packed).toBe(true);
    expect(resolveVisualOptions(withPage, { argv: [], pixels: true, packed: true }).packed).toBe(
      true
    );
    expect(resolveVisualOptions(withPage, { argv: [], pixels: true }).packed).toBe(false);
  });

  // The pack's compression moves up to 1.3 % of the pixels of a screen the sources draw the same (F259 noise measure).
  it("tolerates 1.5 % of the pixels in a packed run, 0.1 % in a source run", () => {
    expect(resolveVisualOptions(withPage, { argv: ["--pixels", "--packed"] }).tolerance).toEqual({
      ratio: 0.015,
      threshold: 24
    });
    expect(resolveVisualOptions(withPage, { argv: ["--pixels"] }).tolerance).toEqual({
      ratio: 0.001,
      threshold: 24
    });
  });

  it("keeps the tolerance a script gives to a packed run", () => {
    const tolerance = { ratio: 0.002, threshold: 24 };

    expect(
      resolveVisualOptions(withPage, { argv: ["--pixels", "--packed"], tolerance }).tolerance
    ).toEqual({ ratio: 0.002, threshold: 24 });
  });

  // A pack that rewrote a baseline would make the next source run fail on the pack's bytes.
  it("refuses --packed with --update, from the flags and from the options", () => {
    const message =
      "[game] visual: --packed only reads baselines.\n  Write them from the sources: run with --update and without --packed.";

    expect(() =>
      resolveVisualOptions(withPage, { argv: ["--pixels", "--packed", "--update"] })
    ).toThrow(message);
    expect(() =>
      resolveVisualOptions(withPage, { argv: [], pixels: true, packed: true, update: true })
    ).toThrow(message);
  });

  // A packed run with no pixel leg would compare nothing and still answer ok.
  it("refuses --packed without the pixel leg", () => {
    const message =
      "[game] visual: --packed needs the pixel leg.\n  Run it on a Mac or pass --pixels, or drop --packed.";

    expect(() => resolveVisualOptions(withPage, { argv: ["--packed", "--no-pixels"] })).toThrow(
      message
    );
    expect(() => resolveVisualOptions(headless, { argv: ["--packed"] })).toThrow(message);
    expect(() => resolveVisualOptions(withPage, { argv: [], packed: true, pixels: false })).toThrow(
      message
    );
  });

  it("reads process.argv when no argv is given", () => {
    const saved = process.argv;

    process.argv = ["bun", "tests/visual/run.ts", "--update"];

    try {
      expect(resolveVisualOptions(headless).update).toBe(true);
    } finally {
      process.argv = saved;
    }
  });
});
