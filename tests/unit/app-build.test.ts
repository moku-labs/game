/**
 * @file `moku-game build` in this process, over a stub asset scanner: the refused output folders
 * (the game, a folder above it, the pack, a folder of the game outside `dist`), a failed pack, the
 * bundled page beside the pack, a pack file at a page path, the bundler plugins of
 * `--serve-plugin`, and the icon fallback for links Bun left into the game. The bundle runs
 * `Bun.build` on a copy of the mini game, so those cases need Bun.
 */
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { appIdOf, buildIdOf, commitOf, definesOf, editorReadsOff } from "../../src/app/build";
import type { CliDeps } from "../../src/app/cli";
import { runCommand } from "../../src/app/cli";
import { captureCommand } from "../../src/cli";
import { copyMiniGame, freshPipelines, removeCopies } from "../integration/app-helpers";

/** What the stub seams saw. */
type Seen = { info: string[]; warnings: string[]; errors: string[]; scans: string[][] };

/** The copies of this file, removed after it. */
const copies: string[] = [];

/**
 * Writes a file, making its folder first.
 *
 * @param file - The absolute path.
 * @param text - The text.
 */
function put(file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

/**
 * Copies the mini game for one test.
 *
 * @returns The copy.
 */
function game(): string {
  const copy = copyMiniGame("build-unit");

  copies.push(copy);

  return copy;
}

/**
 * The home folder of a test build, inside the `dist` the game's own checks leave alone.
 *
 * @param root - The game folder.
 * @returns The folder; made by the build that writes into it.
 */
function homeOf(root: string): string {
  return path.join(root, "dist", "home");
}

/**
 * The key files of a test build's home.
 *
 * @param root - The game folder.
 * @returns The names; none when the store does not exist.
 */
function keyFiles(root: string): string[] {
  const store = path.join(homeOf(root), ".moku", "link-keys");

  return existsSync(store) ? readdirSync(store).toSorted() : [];
}

/**
 * Every text of a built page.
 *
 * @param out - The output folder.
 * @returns The texts, joined.
 */
function outputText(out: string): string {
  return readdirSync(out, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => readFileSync(path.join(entry.parentPath, entry.name), "utf8"))
    .join("\n");
}

/** The pack of a build that only needs a manifest. */
const MANIFEST_ONLY: Readonly<Record<string, string>> = {
  "manifest.json": '{ "version": 2, "bundles": {} }\n'
};

/**
 * A seam the build must not use.
 *
 * @throws {Error} Always.
 */
function unused(): never {
  throw new Error("The build uses no other seam.");
}

/**
 * Runs `moku-game build` over stub seams. The stub pack writes the given files into
 * `<root>/dist/assets` and answers the given code.
 *
 * @param argv - The arguments after the bin.
 * @param root - The game folder, also the working directory.
 * @param pack - The files the pack writes, by path under the pack folder.
 * @param code - What the pack answers.
 * @param change - Seams to replace; a debug build needs the clock.
 * @returns The exit code and what the seams saw.
 */
async function build(
  argv: string[],
  root: string,
  pack: Readonly<Record<string, string>> = MANIFEST_ONLY,
  code = 0,
  change: (seen: Seen) => Partial<CliDeps> = () => ({})
): Promise<{ code: number; seen: Seen }> {
  const seen: Seen = { info: [], warnings: [], errors: [], scans: [] };
  const deps: CliDeps = {
    ui: {
      info: message => seen.info.push(message),
      line: unused,
      warn: message => seen.warnings.push(message),
      error: message => seen.errors.push(message)
    },
    env: {},
    cwd: root,
    execPath: "/bin/bun",
    self: ["/bin/moku-game.mjs"],
    spawn: unused,
    onSignal: unused,
    watch: unused,
    watchKeys: unused,
    assets: async scan => {
      seen.scans.push(scan);
      for (const [file, text] of Object.entries(pack)) {
        put(path.join(root, "dist", "assets", file), text);
      }

      return code;
    },
    native: unused,
    // A release page reads the engine id: the resolver finds the engine of this repo.
    resolve: (specifier, from) => Bun.resolveSync(specifier, from),
    loadPage: unused,
    visual: unused,
    now: unused,
    home: homeOf(root),
    exists: unused,
    listFiles: unused,
    interfaces: unused,
    readPackageVersion: unused,
    scanManifest: unused,
    // Off a Mac the build records nothing: a game with no pipeline file builds as it always did (F258, R15).
    platform: "linux",
    capture: unused,
    ...change(seen)
  };
  const exit = await runCommand(["build", "--root", root, ...argv], deps);

  return { code: exit, seen };
}

afterAll(() => {
  removeCopies(copies);
});

/**
 * Writes a `--serve-plugin` into a game that keeps every `.webp` external, so Bun leaves its links
 * into the game and the build's fallback copies the files.
 *
 * @param root - The game folder.
 * @returns The plugin file.
 */
function keepWebp(root: string): string {
  const plugin = path.join(root, "keep-icons.ts");

  writeFileSync(
    plugin,
    [
      "export default {",
      '  name: "keep-icons",',
      "  setup(build) {",
      String.raw`    build.onResolve({ filter: /\.webp$/ }, args => ({ path: args.path, external: true }));`,
      "  }",
      "};",
      ""
    ].join("\n")
  );

  return plugin;
}

describe("the defines and the build id of a page", () => {
  it("a release page defines the three flags false, a debug page AGENT true and CONTROL by its profile", () => {
    const page = {
      build: "debug-20261014T153012Z",
      engine: "0.14.12+9c41e0",
      editor: "127.0.0.1:47600",
      app: undefined
    };

    expect(definesOf(undefined)).toEqual({
      "process.env": "{}",
      __MOKU_GAME_PIPELINES__: "false",
      __MOKU_GAME_DEV__: "false",
      __MOKU_GAME_AGENT__: "false",
      __MOKU_GAME_CONTROL__: "false"
    });
    expect(definesOf({ ...page, level: "read" })).toEqual({
      "process.env": "{}",
      __MOKU_GAME_PIPELINES__: "false",
      __MOKU_GAME_DEV__: "false",
      __MOKU_GAME_AGENT__: "true",
      __MOKU_GAME_CONTROL__: "false",
      __MOKU_GAME_BUILD__: '"debug-20261014T153012Z"',
      __MOKU_GAME_ENGINE__: '"0.14.12+9c41e0"',
      __MOKU_GAME_EDITOR__: '"127.0.0.1:47600"'
    });
    expect(definesOf({ ...page, level: "full" }).__MOKU_GAME_CONTROL__).toBe("true");
  });

  // Bug: the release page has no engine id, so the pipeline runner never knows which engine wrote the file.
  it("a release page defines the engine id when it has one, and leaves the define out when it has none", () => {
    expect(definesOf(undefined, "0.14.12+9c41e0")).toEqual({
      "process.env": "{}",
      __MOKU_GAME_PIPELINES__: "false",
      __MOKU_GAME_DEV__: "false",
      __MOKU_GAME_AGENT__: "false",
      __MOKU_GAME_CONTROL__: "false",
      __MOKU_GAME_ENGINE__: '"0.14.12+9c41e0"'
    });
    expect(definesOf(undefined, undefined)).not.toHaveProperty("__MOKU_GAME_ENGINE__");
  });

  // Bug: every release page with an engine id fetches pipelines.json, a 404 and a held warm-up for games without one.
  it("defines the pipelines flag true only for a game that ships the file, on a release and a debug page", () => {
    const page = {
      level: "full" as const,
      build: "b",
      engine: "e",
      editor: "127.0.0.1:47600",
      app: undefined
    };

    expect(definesOf(undefined, "e", true).__MOKU_GAME_PIPELINES__).toBe("true");
    expect(definesOf(undefined, "e", false).__MOKU_GAME_PIPELINES__).toBe("false");
    expect(definesOf(page, undefined, true).__MOKU_GAME_PIPELINES__).toBe("true");
    expect(definesOf(page).__MOKU_GAME_PIPELINES__).toBe("false");
  });

  it("a debug page of a game with a native identifier defines the app id; one without leaves it out", () => {
    const page = {
      level: "full" as const,
      build: "debug-20261014T153012Z",
      engine: "0.14.12+9c41e0",
      editor: "127.0.0.1:47600"
    };

    expect(definesOf({ ...page, app: "com.mokulabs.timber.debug" }).__MOKU_GAME_APP__).toBe(
      '"com.mokulabs.timber.debug"'
    );
    expect(definesOf({ ...page, app: undefined })).not.toHaveProperty("__MOKU_GAME_APP__");
  });

  it("the app id is the native identifier, with .debug when native builds its debug app", () => {
    const native = { name: "Timber", identifier: "com.mokulabs.timber" };

    expect(appIdOf(native, "debug")).toBe("com.mokulabs.timber.debug");
    expect(appIdOf(native, undefined)).toBe("com.mokulabs.timber");
    expect(appIdOf(undefined, "debug")).toBeUndefined();
  });

  // Bug: the editor pairs the stream of a test app with the wrong game.
  it("under the dev profile the app id is native.dev.identifier", () => {
    const native = {
      name: "Timber",
      identifier: "com.mokulabs.timber",
      dev: { identifier: "com.mokulabs.timber.dev" }
    };

    expect(appIdOf(native, "dev")).toBe("com.mokulabs.timber.dev");
    expect(appIdOf(native, "debug")).toBe("com.mokulabs.timber.debug");
    expect(appIdOf(native, "store")).toBe("com.mokulabs.timber");
    expect(appIdOf({ name: "Timber", identifier: "com.mokulabs.timber" }, "dev")).toBe(
      "com.mokulabs.timber"
    );
  });

  // Bug: 0.9.30 reads as newer than 0.10.19 in a text compare, and a test phone dials for ever.
  it("the editor reads off from 0.10.19 on, and an unreadable version does not", () => {
    const seen = ["0.10.19", "0.10.20", "0.11.0", "1.0.0", "0.9.30", "0.10.18", "0.10", "x"].map(
      version => editorReadsOff(version)
    );

    expect(seen).toEqual([true, true, true, true, false, false, false, false]);
    expect(editorReadsOff(undefined)).toBe(false);
  });

  it("names a debug build debug-<stamp> by the UTC time of the run, whatever its profile", () => {
    expect(buildIdOf(Date.UTC(2026, 9, 14, 15, 30, 12))).toBe("debug-20261014T153012Z");
  });
});

describe("moku-game build, the checks", () => {
  it("refuses an --out that is the game, holds it, or is, holds or lies in the pack", async () => {
    const root = game();

    for (const out of [".", "..", "dist", "dist/assets", "dist/assets/web"]) {
      const { code, seen } = await build(["--out", out], root);

      expect(code, out).toBe(1);
      expect(seen.errors).toEqual([
        `[game] build: --out "${path.resolve(root, out)}" would replace the game or its packed assets. Name another folder.`
      ]);
      expect(seen.scans).toEqual([]);
    }
  });

  it("refuses an --out inside the game but outside dist, and deletes nothing", async () => {
    const root = game();

    for (const out of ["features", "tests", "web", ".moku"]) {
      const { code, seen } = await build(["--out", out], root);

      expect(code, out).toBe(1);
      expect(seen.errors).toEqual([
        `[game] build: --out "${path.resolve(root, out)}" would replace the game or its packed assets. Name another folder.`
      ]);
      expect(seen.scans).toEqual([]);
    }

    expect(existsSync(path.join(root, "features", "ui", "assets", "fx-spark.webp"))).toBe(true);
    expect(existsSync(path.join(root, "tests", "scenarios"))).toBe(true);
  });

  it("a failed pack stops the build with its code", async () => {
    const root = game();
    const { code, seen } = await build([], root, {}, 2);

    expect(code).toBe(2);
    expect(seen.scans[0]).toContain("--pack");
    expect(existsSync(path.join(root, "dist", "web"))).toBe(false);
  });
});

describe.skipIf(typeof Bun === "undefined")("moku-game build, the bundle", () => {
  it("bundles the page into dist/web beside the pack and reports its size", async () => {
    const root = game();
    const out = path.join(root, "dist", "web");
    const { code, seen } = await build([], root, {
      "manifest.json": '{ "version": 2, "bundles": {} }\n',
      "ui/ui.dot-0123456789.png": "png"
    });
    const html = readFileSync(path.join(out, "index.html"), "utf8");
    const script = /<script type="module" crossorigin src="([^"]+)"/.exec(html)?.[1] ?? "";

    expect(seen.errors).toEqual([]);
    expect(code).toBe(0);
    expect(script).toMatch(/^\.\/.+\.js$/);
    expect(existsSync(path.join(out, script))).toBe(true);
    expect(readFileSync(path.join(out, "manifest.json"), "utf8")).toContain('"version": 2');
    expect(readFileSync(path.join(out, "ui", "ui.dot-0123456789.png"), "utf8")).toBe("png");
    expect(seen.info).toEqual([expect.stringMatching(/^built ".+": 4 files, \d+ KB\.$/)]);
  });

  it("a pack file at a page path is refused", async () => {
    const root = game();
    const { code, seen } = await build([], root, {
      "manifest.json": "{}\n",
      "index.html": "<html></html>"
    });

    expect(code).toBe(1);
    expect(seen.errors).toEqual([
      '[game] build: "index.html" is both a page file and a packed asset.'
    ]);
  });

  it("bundles with the --serve-plugin plugins and copies the icons they leave as links", async () => {
    const root = game();
    const plugin = keepWebp(root);

    writeFileSync(
      path.join(root, "config.ts"),
      'export default { page: { title: "t", icons: { favicon: "features/ui/assets/fx-spark.webp" } } };\n'
    );

    const { code, seen } = await build(["--serve-plugin", plugin, "--out", "dist/web"], root);
    const html = readFileSync(path.join(root, "dist", "web", "index.html"), "utf8");

    expect(seen.errors).toEqual([]);
    expect(code).toBe(0);
    expect(html).toContain('<link rel="icon" href="./fx-spark.webp" />');
    expect(existsSync(path.join(root, "dist", "web", "fx-spark.webp"))).toBe(true);
  });

  // Bug: a boot picture Bun left as a link points into the game, which the built page cannot reach.
  it("copies the boot picture a plugin leaves as a link beside the page and links it ./", async () => {
    const root = game();
    const plugin = keepWebp(root);

    put(path.join(root, "art", "boot.webp"), "webp");
    writeFileSync(
      path.join(root, "config.ts"),
      'export default { page: { title: "t", boot: { image: "art/boot.webp" } } };\n'
    );

    const { code, seen } = await build(["--serve-plugin", plugin, "--out", "dist/web"], root);
    const html = readFileSync(path.join(root, "dist", "web", "index.html"), "utf8");

    expect(seen.errors).toEqual([]);
    expect(code).toBe(0);
    expect(html).toContain('<img id="moku-boot" src="./boot.webp" alt="" />');
    expect(readFileSync(path.join(root, "dist", "web", "boot.webp"), "utf8")).toBe("webp");
  });

  // Bug: two page files with one name overwrite each other beside the page, and one link shows the other picture.
  it("refuses a boot picture and an icon left in the game with one name beside the page", async () => {
    const root = game();
    const plugin = keepWebp(root);

    put(path.join(root, "art", "fx-spark.webp"), "webp");
    writeFileSync(
      path.join(root, "config.ts"),
      'export default { page: { title: "t", icons: { favicon: "features/ui/assets/fx-spark.webp" }, boot: { image: "art/fx-spark.webp" } } };\n'
    );

    const { code, seen } = await build(["--serve-plugin", plugin, "--out", "dist/web"], root);

    expect(code).toBe(1);
    expect(seen.errors).toEqual([
      '[game] build: page.boot.image and page.icons.favicon share the name "fx-spark.webp" beside the page.'
    ]);
  });

  // Bug: the clash check of the boot picture also refuses a game with no boot whose two icons share a name.
  it("builds two icons left in the game with one name as before, with no boot", async () => {
    const root = game();
    const plugin = keepWebp(root);

    put(path.join(root, "art", "fx-spark.webp"), "webp");
    writeFileSync(
      path.join(root, "config.ts"),
      'export default { page: { title: "t", icons: { favicon: "features/ui/assets/fx-spark.webp", appleTouch: "art/fx-spark.webp" } } };\n'
    );

    const { code, seen } = await build(["--serve-plugin", plugin, "--out", "dist/web"], root);

    expect(seen.errors).toEqual([]);
    expect(code).toBe(0);
  });

  it("a --serve-plugin without a Bun plugin is refused", async () => {
    const root = game();
    const plugin = path.join(root, "not-a-plugin.ts");

    writeFileSync(plugin, "export default 42;\n");

    const { code, seen } = await build(["--serve-plugin", plugin], root);

    expect(code).toBe(1);
    expect(seen.errors).toEqual([
      `[game] build: --serve-plugin "${plugin}" default-exports no Bun plugin.\n  End it with: export default { name, setup(build) { … } }.`
    ]);
  });
});

/** The version of the engine repo: a debug page of a copy names the engine `<version>+src`. */
const VERSION = (
  JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as {
    version: string;
  }
).version;

/** What the probe line of a built game holds when the page defines no engine id. */
const NO_ENGINE_ID = "no-engine-id-probe";

/**
 * Makes the page of a game read the engine id the way the runtime does, with a `typeof` guard, and
 * keep it in a global the bundler cannot drop: the bundle then holds the id when the define is set,
 * and the fallback when it is not.
 *
 * @param root - The game folder.
 */
function probeEngineId(root: string): void {
  const entry = path.join(root, "index.ts");

  writeFileSync(
    entry,
    `${readFileSync(entry, "utf8")}\n(globalThis as { probe?: string }).probe = typeof __MOKU_GAME_ENGINE__ === "string" ? __MOKU_GAME_ENGINE__ : "${NO_ENGINE_ID}";\n`
  );
}

describe.skipIf(typeof Bun === "undefined")(
  "moku-game build, the engine id of a release page",
  () => {
    // Bug: only dev and debug pages carry the engine id, so a release page runs with no runner key.
    it("a release page defines the engine id of the engine it bundles", async () => {
      const root = game();

      probeEngineId(root);

      const { code, seen } = await build([], root);
      const bundled = outputText(path.join(root, "dist", "web"));

      expect(seen.errors).toEqual([]);
      expect(seen.warnings).toEqual([]);
      expect(code).toBe(0);
      expect(bundled).toContain(`${VERSION}+src`);
      expect(bundled).not.toContain(NO_ENGINE_ID);
    });

    // Bug: an engine that cannot be fingerprinted fails the release build, or goes on without telling.
    it("an engine that cannot be fingerprinted builds the page without the define, with one warning line", async () => {
      const root = game();

      probeEngineId(root);

      const { code, seen } = await build([], root, MANIFEST_ONLY, 0, () => ({
        resolve: () => {
          throw new Error("no such engine");
        }
      }));
      const bundled = outputText(path.join(root, "dist", "web"));

      expect(seen.errors).toEqual([]);
      expect(code).toBe(0);
      expect(seen.warnings).toHaveLength(1);
      expect(seen.warnings[0]).toMatch(
        /^build: no engine id for the page \(.+\)\. The page is built without it\.$/
      );
      expect(seen.warnings[0]).not.toContain("\n");
      expect(bundled).toContain(NO_ENGINE_ID);
      expect(bundled).not.toContain(`${VERSION}+src`);
      expect(existsSync(path.join(root, "dist", "web", "index.html"))).toBe(true);
    });
  }
);

describe.skipIf(typeof Bun === "undefined")("moku-game build, pipelines.json", () => {
  // Bug: the pipeline file stays in the game, so the built page fetches a 404 and never warms.
  it("copies generated/pipelines.json beside index.html, byte for byte", async () => {
    const root = game();
    // A fresh file: the stale check (F258, R15) ships only a file of this engine and Pixi.
    const text = freshPipelines(root);
    const { code, seen } = await build([], root);
    const out = path.join(root, "dist", "web");

    expect(seen.errors).toEqual([]);
    expect(code).toBe(0);
    expect(readFileSync(path.join(out, "pipelines.json"), "utf8")).toBe(text);
    expect(existsSync(path.join(out, "index.html"))).toBe(true);
  });

  // Bug: a game that never recorded a file fails its build, or gets an empty pipelines.json.
  it("builds a game with no pipeline file as before and writes no pipelines.json", async () => {
    const root = game();
    const { code, seen } = await build([], root);

    expect(seen.errors).toEqual([]);
    expect(code).toBe(0);
    expect(existsSync(path.join(root, "dist", "web", "pipelines.json"))).toBe(false);
  });

  // Bug: a packed file of the same name silently replaces the game's pipeline file (or crashes with EEXIST).
  it("refuses a packed asset named pipelines.json instead of replacing the copy", async () => {
    const root = game();

    freshPipelines(root);

    const { code, seen } = await build([], root, {
      "manifest.json": "{}\n",
      "pipelines.json": "{ }\n"
    });

    expect(code).toBe(1);
    expect(seen.errors).toEqual([
      '[game] build: "pipelines.json" is both a page file and a packed asset.'
    ]);
  });
});

/** What the probe of `probePipelines` leaves in a bundle when the page defines the flag true, and when false. */
const PIPELINES_ON = "pipelines-probe-on-4d1f";
const PIPELINES_OFF = "pipelines-probe-off-9b2c";

/**
 * Makes the page of a game read `__MOKU_GAME_PIPELINES__`: a flag defined true keeps one marker in the bundle, a flag
 * defined false the other.
 *
 * @param root - The game folder.
 */
function probePipelines(root: string): void {
  const entry = path.join(root, "index.ts");

  writeFileSync(
    entry,
    `${readFileSync(entry, "utf8")}\n(globalThis as { probe?: string }).probe = __MOKU_GAME_PIPELINES__ ? "${PIPELINES_ON}" : "${PIPELINES_OFF}";\n`
  );
}

/**
 * Writes the fresh file of a game, then stamps it with an engine that is not the one the game builds with.
 *
 * @param root - The game folder.
 * @returns The engine id of the stamp.
 */
function staleEngineFile(root: string): string {
  const file = path.join(root, "generated", "pipelines.json");
  const stale = "0.0.1+old";
  const parsed = JSON.parse(freshPipelines(root)) as { stamp: { engine: string } };

  parsed.stamp.engine = stale;
  writeFileSync(file, `${JSON.stringify(parsed)}\n`);

  return stale;
}

/** The remover of a signal listener the stub never keeps. */
function noListener(): void {
  // Nothing was listening.
}

/** The seams of a build on a Mac whose recorder is a stub: it never reaches a window or WebKit. */
type StubRecorder = { commands: string[][]; seams: () => Partial<CliDeps> };

/**
 * A Mac build whose `moku-game pipelines` child is a stub spawn: it records the command, writes what `writes` says into
 * the game (as a recording would) and exits with `code`. No `capture` is wired, so the Swift host can never start.
 *
 * @param root - The game folder.
 * @param code - The exit code of the stub child.
 * @param writes - Writes the file the recording leaves, or nothing.
 * @returns The commands the build spawned and the seams to give `build`.
 */
function stubRecorder(root: string, code: number, writes?: (root: string) => void): StubRecorder {
  const commands: string[][] = [];

  return {
    commands,
    seams: () => ({
      platform: "darwin",
      onSignal: () => noListener,
      spawn: command => {
        commands.push(command);
        writes?.(root);

        return { exited: Promise.resolve(code), kill: () => undefined };
      }
    })
  };
}

describe.skipIf(typeof Bun === "undefined")(
  "moku-game build, the stale check of pipelines.json (F258, R15)",
  () => {
    // Bug: a file recorded by another engine ships and the page fetches a Worker's worth of programs it can never use.
    it("off a Mac a file of another engine is not copied, the page defines the flag false, one warning names both engines", async () => {
      const root = game();

      probePipelines(root);

      const stale = staleEngineFile(root);
      const { code, seen } = await build([], root);
      const out = path.join(root, "dist", "web");

      expect(code).toBe(0);
      expect(seen.errors).toEqual([]);
      expect(seen.warnings).toEqual([
        `generated/pipelines.json is stale (engine ${stale}, building ${VERSION}+src): building without it`
      ]);
      expect(existsSync(path.join(out, "pipelines.json"))).toBe(false);
      expect(outputText(out)).toContain(PIPELINES_OFF);
      expect(outputText(out)).not.toContain(PIPELINES_ON);
    });

    // Bug: the flag stays false for a fresh file (the Worker never starts), or true for one that was not copied.
    it("a fresh file is copied and the page defines the flag true, with no word said", async () => {
      const root = game();

      probePipelines(root);

      const text = freshPipelines(root);
      const { code, seen } = await build([], root);
      const out = path.join(root, "dist", "web");

      expect(code).toBe(0);
      expect(seen.warnings).toEqual([]);
      expect(seen.info).toEqual([expect.stringMatching(/^built /)]);
      expect(readFileSync(path.join(out, "pipelines.json"), "utf8")).toBe(text);
      expect(outputText(out)).toContain(PIPELINES_ON);
      expect(outputText(out)).not.toContain(PIPELINES_OFF);
    });

    // Bug: the Mac build ships a stale file, or records again with a command no one can find, or never calls the recorder.
    it("on a Mac a stale file is recorded again first, and the build ships what the recording wrote", async () => {
      const root = game();

      probePipelines(root);
      staleEngineFile(root);

      const recorder = stubRecorder(root, 0, freshPipelines);
      const { code, seen } = await build([], root, MANIFEST_ONLY, 0, recorder.seams);
      const out = path.join(root, "dist", "web");

      expect(code).toBe(0);
      expect(seen.errors).toEqual([]);
      expect(seen.warnings).toEqual([]);
      expect(seen.info[0]).toBe("↻ pipelines: recording again (WebKit)…");
      expect(recorder.commands).toHaveLength(1);
      expect(recorder.commands[0]?.slice(-3)).toEqual(["pipelines", "--root", root]);
      expect(readFileSync(path.join(out, "pipelines.json"), "utf8")).toBe(
        readFileSync(path.join(root, "generated", "pipelines.json"), "utf8")
      );
      expect(JSON.parse(readFileSync(path.join(out, "pipelines.json"), "utf8"))).toMatchObject({
        stamp: { engine: `${VERSION}+src` }
      });
      expect(outputText(out)).toContain(PIPELINES_ON);
    });

    // Bug: a Mac without WebGPU or a host that times out fails every release build.
    it("on a Mac a recording that fails prints why and builds without the file, exit 0", async () => {
      const root = game();

      probePipelines(root);
      staleEngineFile(root);

      const recorder = stubRecorder(root, 3);
      const { code, seen } = await build([], root, MANIFEST_ONLY, 0, recorder.seams);
      const out = path.join(root, "dist", "web");

      expect(code).toBe(0);
      expect(seen.errors).toEqual([]);
      expect(seen.warnings).toEqual([
        "pipelines: recording failed (exit 3): building without generated/pipelines.json"
      ]);
      expect(recorder.commands).toHaveLength(1);
      expect(existsSync(path.join(out, "pipelines.json"))).toBe(false);
      expect(outputText(out)).toContain(PIPELINES_OFF);
    });

    // Bug: Ctrl+C or SIGTERM during the recording goes on to bundle the page and ends 0.
    it("on a Mac a recording a signal stopped stops the build with its code and writes no page", async () => {
      const root = game();

      staleEngineFile(root);

      const recorder = stubRecorder(root, 143);
      const { code, seen } = await build([], root, MANIFEST_ONLY, 0, recorder.seams);

      expect(code).toBe(143);
      expect(seen.warnings).toEqual([]);
      expect(recorder.commands).toHaveLength(1);
      expect(existsSync(path.join(root, "dist", "web"))).toBe(false);
    });

    // Bug: a fresh file starts a recording (up to 240 s) on every Mac build.
    it("on a Mac a fresh file is shipped with no recording", async () => {
      const root = game();

      freshPipelines(root);

      const recorder = stubRecorder(root, 0);
      const { code, seen } = await build([], root, MANIFEST_ONLY, 0, recorder.seams);

      expect(code).toBe(0);
      expect(recorder.commands).toEqual([]);
      expect(seen.info).toEqual([expect.stringMatching(/^built /)]);
      expect(existsSync(path.join(root, "dist", "web", "pipelines.json"))).toBe(true);
    });
  }
);

/** A string only the fake editor agent holds: a page that bundles it carries it. */
const AGENT_MARKER = "fake-editor-agent-3c9e1f";

/**
 * Writes a fake `@moku-labs/editor` into a game: `./agent/page` default-exports an agent that
 * logs a marker.
 *
 * @param root - The game folder.
 * @param version - The version of its `package.json`.
 */
function fakeEditor(root: string, version = "0.10.19"): void {
  const folder = path.join(root, "node_modules", "@moku-labs", "editor");

  put(
    path.join(folder, "package.json"),
    JSON.stringify({
      name: "@moku-labs/editor",
      version,
      type: "module",
      exports: { "./agent/page": "./page.js" }
    })
  );
  put(
    path.join(folder, "page.js"),
    `export default function agent({ app }) { app.log.info("${AGENT_MARKER}"); }\n`
  );
}

/**
 * The seams of a debug build: Bun's resolver, the clock at 2026-10-14 15:30:12 UTC, and the
 * warnings recorded.
 *
 * @param seen - What the seams saw.
 * @returns The seams to replace.
 */
function debugSeams(seen: Seen): Partial<CliDeps> {
  return {
    resolve: (specifier, from) => Bun.resolveSync(specifier, from),
    now: () => Date.UTC(2026, 9, 14, 15, 30, 12),
    ui: {
      info: message => seen.info.push(message),
      line: unused,
      warn: message => seen.warnings.push(message),
      error: message => seen.errors.push(message)
    }
  };
}

describe.skipIf(typeof Bun === "undefined")("moku-game build --debug, the bundle", () => {
  it("a debug build without @moku-labs/editor fails with the install line and writes nothing", async () => {
    const root = game();
    const { code, seen } = await build(["--debug"], root, MANIFEST_ONLY, 0, debugSeams);

    expect(code).toBe(1);
    expect(seen.errors).toEqual([
      "[game] build --debug needs @moku-labs/editor in the game.\n  Install it: bun add -d @moku-labs/editor."
    ]);
    expect(seen.scans).toEqual([]);
    expect(existsSync(path.join(root, "dist"))).toBe(false);
  });

  it("--debug=read builds a read-only page: CONTROL false, the debug-<stamp> id, the app id with .debug under the native debug profile, and no alias note", async () => {
    const root = game();

    fakeEditor(root);
    put(
      path.join(root, "config.ts"),
      'export default { page: { title: "mini-game" }, native: { name: "Mini", identifier: "com.mini.game" } };\n'
    );

    const { code, seen } = await build(["--debug=read"], root, MANIFEST_ONLY, 0, recorded => ({
      ...debugSeams(recorded),
      env: { MOKU_NATIVE_PROFILE: "debug" }
    }));
    const out = path.join(root, "dist", "web");
    const html = readFileSync(path.join(out, "index.html"), "utf8");
    const script = /<script type="module" crossorigin src="([^"]+)"/.exec(html)?.[1] ?? "";
    const bundled = readFileSync(path.join(out, script), "utf8");

    expect(seen.errors).toEqual([]);
    expect(code).toBe(0);
    expect(seen.warnings).toEqual([
      `build: a DEBUG page with the editor agent, control: read and cosmetic commands. Build debug-20261014T153012Z, engine ${VERSION}+src, editor 127.0.0.1:47600. Never ship it to a store.`
    ]);
    expect(seen.info).toEqual([expect.stringMatching(/^built ".+": \d+ files, \d+ KB\.$/)]);
    expect(html).toContain("<title>mini-game Debug</title>");
    expect(bundled).toContain(AGENT_MARKER);
    expect(bundled).toContain('"debug-20261014T153012Z"');
    expect(bundled).toContain('"com.mini.game.debug"');
    expect(bundled).toMatch(/__MOKU_GAME_CONTROL__\s*=\s*(?:false|!1)/);
  });

  // Bug: a tester's phone dials for ever, the overlay's toggles are greyed out, the editor pairs the
  // wrong game, or the build tells its maker never to ship it.
  it("under the dev profile --debug builds a full page that never dials: EDITOR off, CONTROL true, the test app's id", async () => {
    const root = game();

    fakeEditor(root);
    put(
      path.join(root, "config.ts"),
      'export default { page: { title: "mini-game" }, native: { name: "Mini", identifier: "com.mini.game", dev: { identifier: "com.mini.game.dev" } } };\n'
    );

    const { code, seen } = await build(["--debug"], root, MANIFEST_ONLY, 0, recorded => ({
      ...debugSeams(recorded),
      env: { MOKU_NATIVE_PROFILE: "dev" }
    }));
    const out = path.join(root, "dist", "web");
    const html = readFileSync(path.join(out, "index.html"), "utf8");
    const script = /<script type="module" crossorigin src="([^"]+)"/.exec(html)?.[1] ?? "";
    const bundled = readFileSync(path.join(out, script), "utf8");

    expect(seen.errors).toEqual([]);
    expect(code).toBe(0);
    expect(seen.warnings).toEqual([
      `build: a DEBUG page with the editor agent, control: every command, the state-changing ones too. Build debug-20261014T153012Z, engine ${VERSION}+src, editor off. This is a DEV page for the store test track: overlay, no editor link.`
    ]);
    expect(bundled).toContain(AGENT_MARKER);
    expect(bundled).toMatch(/__MOKU_GAME_EDITOR__\s*=\s*"off"/);
    expect(bundled).toMatch(/__MOKU_GAME_CONTROL__\s*=\s*(?:true|!0)/);
    expect(bundled).toContain('"com.mini.game.dev"');
  });

  it("under the dev profile --editor bakes that address and the warning names the link (bug: the link silently dropped on DEV)", async () => {
    const root = game();

    fakeEditor(root);
    put(
      path.join(root, "config.ts"),
      'export default { page: { title: "mini-game" }, native: { name: "Mini", identifier: "com.mini.game", dev: { identifier: "com.mini.game.dev" } } };\n'
    );

    const { code, seen } = await build(
      ["--debug", "--editor", "192.168.1.20:47600"],
      root,
      MANIFEST_ONLY,
      0,
      recorded => ({ ...debugSeams(recorded), env: { MOKU_NATIVE_PROFILE: "dev" } })
    );
    const out = path.join(root, "dist", "web");
    const html = readFileSync(path.join(out, "index.html"), "utf8");
    const script = /<script type="module" crossorigin src="([^"]+)"/.exec(html)?.[1] ?? "";
    const bundled = readFileSync(path.join(out, script), "utf8");

    expect(seen.errors).toEqual([]);
    expect(code).toBe(0);
    expect(seen.warnings).toEqual([
      `build: a DEBUG page with the editor agent, control: every command, the state-changing ones too. Build debug-20261014T153012Z, engine ${VERSION}+src, editor 192.168.1.20:47600. This is a DEV page for the store test track, with an editor link to 192.168.1.20:47600.`
    ]);
    expect(bundled).toMatch(/__MOKU_GAME_EDITOR__\s*=\s*"192\.168\.1\.20:47600"/);
    expect(bundled).toContain('"com.mini.game.dev"');
  });

  it("--debug --editor lan bakes the LAN address of en0 with port 47600, and the page is one never to ship (bug: lan baked as a host)", async () => {
    const root = game();

    fakeEditor(root);

    const { code, seen } = await build(
      ["--debug", "--editor", "lan"],
      root,
      MANIFEST_ONLY,
      0,
      recorded => ({
        ...debugSeams(recorded),
        interfaces: () => ({
          // eslint-disable-next-line sonarjs/no-hardcoded-ip -- a VPN address the pick skips.
          utun3: [{ address: "10.8.0.2", family: "IPv4", internal: false }],
          // eslint-disable-next-line sonarjs/no-hardcoded-ip -- the LAN address the pick bakes.
          en0: [{ address: "192.168.1.20", family: "IPv4", internal: false }]
        })
      })
    );
    const out = path.join(root, "dist", "web");
    const html = readFileSync(path.join(out, "index.html"), "utf8");
    const script = /<script type="module" crossorigin src="([^"]+)"/.exec(html)?.[1] ?? "";
    const bundled = readFileSync(path.join(out, script), "utf8");

    expect(seen.errors).toEqual([]);
    expect(code).toBe(0);
    expect(seen.warnings).toEqual([
      `build: a DEBUG page with the editor agent, control: every command, the state-changing ones too. Build debug-20261014T153012Z, engine ${VERSION}+src, editor 192.168.1.20:47600. Never ship it to a store.`
    ]);
    expect(bundled).toMatch(/__MOKU_GAME_EDITOR__\s*=\s*"192\.168\.1\.20:47600"/);
  });

  // Bug: the phone asks for the code again, or the key leaks into a print or the pack folder.
  it.each([
    ["no profile", {}],
    ["the native debug profile", { MOKU_NATIVE_PROFILE: "debug" }]
  ])("under %s --debug --editor bakes one link key into the page and keeps it for 14 days, owner-only, printed nowhere", async (_name, env) => {
    const root = game();

    fakeEditor(root);

    const { code, seen } = await build(
      ["--debug", "--editor", "192.168.1.20:47600"],
      root,
      MANIFEST_ONLY,
      0,
      recorded => ({ ...debugSeams(recorded), env })
    );
    const text = outputText(path.join(root, "dist", "web"));
    const found = [
      ...text.matchAll(/__MOKU_GAME_LINK_KEY__\s*=\s*"([\da-f]{16})\.([\da-f]{64})"/g)
    ];
    const [, id = "", key = ""] = found[0] ?? [];
    const store = path.join(homeOf(root), ".moku", "link-keys");

    expect(seen.errors).toEqual([]);
    expect(code).toBe(0);
    expect(found).toHaveLength(1);
    expect(text.split(key)).toHaveLength(2);
    expect(keyFiles(root)).toEqual([`${id}.json`]);
    expect(JSON.parse(readFileSync(path.join(store, `${id}.json`), "utf8"))).toEqual({
      v: 1,
      key,
      until: Date.UTC(2026, 9, 28, 15, 30, 12)
    });
    expect(statSync(path.join(store, `${id}.json`)).mode & 0o777).toBe(0o600);
    expect(statSync(store).mode & 0o777).toBe(0o700);
    expect(JSON.stringify(seen)).not.toContain(key);
    expect(JSON.stringify(seen)).not.toContain(id);
    expect(seen.info[0]).toContain("carries a link key");
  });

  it("a second build gets its own key, removes the expired one and closes a store left open; other files stay", async () => {
    const root = game();
    const store = path.join(homeOf(root), ".moku", "link-keys");

    fakeEditor(root);
    put(path.join(store, "00000000000000aa.json"), JSON.stringify({ v: 1, key: "a", until: 1 }));
    put(path.join(store, "notes.txt"), '{ "until": 1 }');
    put(path.join(store, "00000000000000bb.json"), "not json");
    chmodSync(store, 0o755);

    const argv = ["--debug", "--editor", "192.168.1.20:47600"];

    await build(argv, root, MANIFEST_ONLY, 0, debugSeams);
    await build(argv, root, MANIFEST_ONLY, 0, debugSeams);

    const files = keyFiles(root);

    expect(files).toHaveLength(4);
    expect(files).toEqual(expect.arrayContaining(["00000000000000bb.json", "notes.txt"]));
    expect(files).not.toContain("00000000000000aa.json");
    expect(statSync(store).mode & 0o777).toBe(0o700);
  });

  it("a home that cannot hold the store builds the page without a key and warns", async () => {
    const root = game();

    fakeEditor(root);
    put(path.join(homeOf(root), ".moku"), "a file in the way");

    const { code, seen } = await build(
      ["--debug", "--editor", "192.168.1.20:47600"],
      root,
      MANIFEST_ONLY,
      0,
      debugSeams
    );

    expect(code).toBe(0);
    expect(outputText(path.join(root, "dist", "web"))).not.toContain("LINK_KEY");
    expect(seen.warnings[0]).toBe(
      "build: no link key, ~/.moku/link-keys cannot be written. The phone will ask for the code."
    );
  });

  it("a refused store build leaves no key behind", async () => {
    const root = game();

    fakeEditor(root);

    const { code } = await build(
      ["--debug", "--editor", "192.168.1.20:47600"],
      root,
      MANIFEST_ONLY,
      0,
      recorded => ({ ...debugSeams(recorded), env: { MOKU_NATIVE_PROFILE: "store" } })
    );

    expect(code).toBe(1);
    expect(keyFiles(root)).toEqual([]);
  });

  // Bug: a page for a store, a tester or the wire carries a key.
  it.each([
    ["a release page", [], {}],
    ["a store page", [], { MOKU_NATIVE_PROFILE: "store" }],
    ["a debug page without --editor", ["--debug"], {}],
    ["a test app, store-signed", ["--debug"], { MOKU_NATIVE_PROFILE: "dev" }],
    [
      "a linked test app, store-signed",
      ["--debug", "--editor", "192.168.1.20:47600"],
      { MOKU_NATIVE_PROFILE: "dev" }
    ]
  ])("%s holds no link key and the store stays untouched", async (_name, argv, env) => {
    const root = game();

    fakeEditor(root);

    const { code } = await build(argv, root, MANIFEST_ONLY, 0, seen => ({
      ...debugSeams(seen),
      env
    }));

    expect(code).toBe(0);

    const text = outputText(path.join(root, "dist", "web"));

    expect(text.includes("LINK_KEY")).toBe(false);
    expect(/[\da-f]{16}\.[\da-f]{64}/.test(text)).toBe(false);
    expect(keyFiles(root)).toEqual([]);
  });

  // Bug: a page for an editor that does not read "off" dials for ever on a tester's phone.
  it("under the dev profile an editor below 0.10.19 is refused, naming it, and nothing is written", async () => {
    const root = game();

    fakeEditor(root, "0.10.18");

    const { code, seen } = await build(["--debug"], root, MANIFEST_ONLY, 0, recorded => ({
      ...debugSeams(recorded),
      env: { MOKU_NATIVE_PROFILE: "dev" }
    }));

    expect(code).toBe(1);
    expect(seen.errors).toEqual([
      "[game] build: a dev page needs @moku-labs/editor 0.10.19 or newer, found 0.10.18.\n  An older one dials the editor for ever. Run: bun add -d @moku-labs/editor@latest."
    ]);
    expect(seen.scans).toEqual([]);
    expect(existsSync(path.join(root, "dist"))).toBe(false);
  });
});

/** A full hash for the stubs, and a second one: a page that read the wrong one shows it. */
const HASH = "9c41e0a3b5d7f1e2c4a6b8d0f2e4c6a8b0d2f4e6";

/** The folders of the commit tests, removed after the file. */
const repos: string[] = [];

afterAll(() => {
  removeCopies(repos);
});

/**
 * Runs git in a folder with a name and an e-mail given on the line, whatever the machine's config says.
 *
 * @param cwd - The folder.
 * @param args - The arguments after `git`.
 * @returns What git printed on stdout.
 * @throws {Error} When git exits with a code other than 0.
 */
function git(cwd: string, ...args: string[]): string {
  const run = spawnSync(
    // eslint-disable-next-line sonarjs/no-os-command-from-path -- the git on PATH is the one the build runs.
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "-c",
      "commit.gpgsign=false",
      ...args
    ],
    { cwd, encoding: "utf8" }
  );

  if (run.status !== 0) throw new Error(`git ${args.join(" ")} failed.\n  ${run.stderr}.`);

  return run.stdout;
}

/**
 * A temp repository with one commit of `tracked.txt`.
 *
 * @returns The folder.
 */
function repo(): string {
  const folder = mkdtempSync(path.join(tmpdir(), "moku-commit-"));

  repos.push(folder);
  git(folder, "init", "--quiet");
  writeFileSync(path.join(folder, "tracked.txt"), "one\n");
  git(folder, "add", "tracked.txt");
  git(folder, "commit", "--quiet", "-m", "first");

  return folder;
}

/**
 * A `capture` as Bun's spawn is on a machine without git.
 *
 * @throws {Error} Always.
 */
function missingGit(): never {
  throw new Error("ENOENT: git");
}

describe("the commit of a build (commitOf)", () => {
  // Bug: a hash read from the wrong folder or cut short, so a bug report names a commit nobody ran.
  it.skipIf(typeof Bun === "undefined")(
    "a clean repository reads the full hash of HEAD and dirty false",
    async () => {
      const folder = repo();
      const commit = await commitOf(folder, captureCommand);

      expect(commit).toEqual({ hash: git(folder, "rev-parse", "HEAD").trim(), dirty: false });
      expect(commit?.hash).toMatch(/^[\da-f]{40}$/);
    }
  );

  // Bug: a build of edited code reports the clean commit, and a tester's crash is read against the wrong source.
  it.skipIf(typeof Bun === "undefined")("a modified tracked file reads dirty true", async () => {
    const folder = repo();

    writeFileSync(path.join(folder, "tracked.txt"), "two\n");

    expect((await commitOf(folder, captureCommand)) ?? { dirty: undefined }).toMatchObject({
      dirty: true
    });
  });

  // Bug: a staged change is invisible to a diff of the working tree only, so the build reads clean.
  it.skipIf(typeof Bun === "undefined")("a staged change reads dirty true", async () => {
    const folder = repo();

    writeFileSync(path.join(folder, "tracked.txt"), "two\n");
    git(folder, "add", "tracked.txt");

    expect((await commitOf(folder, captureCommand)) ?? { dirty: undefined }).toMatchObject({
      dirty: true
    });
  });

  // Bug: every game with a scratch file or a build folder outside .gitignore reads dirty for ever.
  it.skipIf(typeof Bun === "undefined")("an untracked file alone leaves dirty false", async () => {
    const folder = repo();

    writeFileSync(path.join(folder, "scratch.txt"), "x\n");

    expect((await commitOf(folder, captureCommand)) ?? { dirty: undefined }).toMatchObject({
      dirty: false
    });
  });

  // Bug: a game outside git fails the build, or ships the hash of a repository above it.
  it.skipIf(typeof Bun === "undefined")(
    "a folder outside any repository reads no commit",
    async () => {
      const folder = mkdtempSync(path.join(tmpdir(), "moku-no-commit-"));

      repos.push(folder);

      expect(await commitOf(folder, captureCommand)).toBeUndefined();
    }
  );

  // Bug: a machine without git (Bun.spawn throws ENOENT) fails every build.
  it("a capture that throws, as a missing git binary does, reads no commit", async () => {
    expect(await commitOf("/anywhere", missingGit)).toBeUndefined();
  });

  // Bug: a git that prints something else on exit 0, or a hash on a failed run, ships a made-up commit.
  it.each([
    [
      "a failed rev-parse that still printed a hash",
      { exitCode: 128, stdout: `${HASH}\n`, stderr: "" }
    ],
    ["a hash of the wrong length", { exitCode: 0, stdout: "9c41e0\n", stderr: "" }],
    ["a hash in capitals", { exitCode: 0, stdout: `${HASH.toUpperCase()}\n`, stderr: "" }]
  ])("%s reads no commit", async (_name, answer) => {
    // Only rev-parse answers wrongly: a clean status after it must not rescue the commit.
    const capture: CliDeps["capture"] = async command =>
      command[1] === "rev-parse" ? answer : { exitCode: 0, stdout: "", stderr: "" };

    expect(await commitOf("/anywhere", capture)).toBeUndefined();
  });

  // Bug: a failed status is taken for an empty one, and the page says it is clean.
  it("a failed git status reads no commit", async () => {
    const answers = [
      { exitCode: 0, stdout: `${HASH}\n`, stderr: "" },
      { exitCode: 128, stdout: "", stderr: "fatal" }
    ];

    expect(
      await commitOf(
        "/anywhere",
        async () => answers.shift() ?? answers[0] ?? { exitCode: 1, stdout: "", stderr: "" }
      )
    ).toBeUndefined();
  });

  it("asks git in the game folder, for HEAD and for the tracked files only", async () => {
    const asked: { command: string[]; cwd: string | undefined }[] = [];

    await commitOf("/games/timber", async (command, options) => {
      asked.push({ command, cwd: options.cwd });

      return { exitCode: 0, stdout: command[1] === "rev-parse" ? HASH : "", stderr: "" };
    });

    expect(asked).toEqual([
      { command: ["git", "rev-parse", "HEAD"], cwd: "/games/timber" },
      {
        command: ["git", "--no-optional-locks", "status", "--porcelain", "--untracked-files=no"],
        cwd: "/games/timber"
      }
    ]);
  });
});

describe("the commit variables of a page (definesOf)", () => {
  const page = {
    level: "full" as const,
    build: "debug-20261014T153012Z",
    engine: "0.14.12+9c41e0",
    editor: "127.0.0.1:47600",
    app: undefined
  };

  // Bug: the debug page, the one a phone tester runs, is the one that misses the commit.
  it.each([
    ["a release page", undefined],
    ["a debug page", page]
  ])("%s with a commit defines both variables, and without one neither", (_name, target) => {
    expect(definesOf(target, "e", false, { hash: HASH, dirty: false })).toMatchObject({
      "process.env.MOKU_PUBLIC_COMMIT": JSON.stringify(HASH),
      "process.env.MOKU_PUBLIC_DIRTY": '"0"'
    });
    expect(definesOf(target, "e", false, { hash: HASH, dirty: true })).toMatchObject({
      "process.env.MOKU_PUBLIC_DIRTY": '"1"'
    });
    expect(definesOf(target, "e", false, undefined)).not.toHaveProperty([
      "process.env.MOKU_PUBLIC_COMMIT"
    ]);
    expect(definesOf(target, "e", false)).not.toHaveProperty(["process.env.MOKU_PUBLIC_DIRTY"]);
  });

  // Bug: the store page reads undefined and analytics send build 0 (a release page); the store
  // --dev test app, a debug page, reads 0 the same way. A page with no number defines nothing.
  it.each([
    ["a release page", undefined],
    ["a debug page", page]
  ])("%s with a build number defines it as its digits, and without one the key is absent", (_name, target) => {
    expect(definesOf(target, "e", false, undefined, 12)).toMatchObject({
      "process.env.MOKU_PUBLIC_BUILD_NUMBER": '"12"'
    });
    expect(definesOf(target, "e", false, undefined, 2_100_000_000)).toMatchObject({
      "process.env.MOKU_PUBLIC_BUILD_NUMBER": '"2100000000"'
    });
    expect(definesOf(target, "e", false, undefined, undefined)).not.toHaveProperty([
      "process.env.MOKU_PUBLIC_BUILD_NUMBER"
    ]);
    expect(definesOf(target, "e", false)).not.toHaveProperty([
      "process.env.MOKU_PUBLIC_BUILD_NUMBER"
    ]);
  });
});

/**
 * Makes the page of a game keep the two commit variables in a global the bundler cannot drop.
 *
 * @param root - The game folder.
 */
function probeCommit(root: string): void {
  const entry = path.join(root, "index.ts");

  writeFileSync(
    entry,
    `${readFileSync(entry, "utf8")}\n(globalThis as { commit?: unknown }).commit = [process.env.MOKU_PUBLIC_COMMIT, process.env.MOKU_PUBLIC_DIRTY];\n`
  );
}

describe.skipIf(typeof Bun === "undefined")("moku-game build, the commit of a page", () => {
  // Bug: runBuild reads the commit but never hands it to the bundle, so every page reads undefined.
  it("a release build reads git before the pack and bakes the hash and the dirty flag into the page", async () => {
    const root = game();
    const order: string[] = [];

    probeCommit(root);

    const { code, seen } = await build([], root, MANIFEST_ONLY, 0, recorded => ({
      capture: async command => {
        order.push(command.includes("status") ? "status" : (command[1] ?? ""));

        return {
          exitCode: 0,
          stdout: command[1] === "rev-parse" ? HASH : " M tracked.txt\n",
          stderr: ""
        };
      },
      assets: async scan => {
        order.push("pack");
        recorded.scans.push(scan);
        put(
          path.join(root, "dist", "assets", "manifest.json"),
          MANIFEST_ONLY["manifest.json"] ?? ""
        );

        return 0;
      }
    }));
    const bundled = outputText(path.join(root, "dist", "web"));

    expect(seen.errors).toEqual([]);
    expect(seen.warnings).toEqual([]);
    expect(code).toBe(0);
    expect(order).toEqual(["rev-parse", "status", "pack"]);
    expect(bundled).toContain(HASH);
    expect(bundled).toContain('"1"');
  });

  // Bug: a machine without git fails the build, or prints a line for it.
  it("a build without git goes on, prints nothing about it and leaves the variables undefined", async () => {
    const root = game();

    probeCommit(root);

    const { code, seen } = await build([], root);
    const bundled = outputText(path.join(root, "dist", "web"));

    expect(code).toBe(0);
    expect(seen.errors).toEqual([]);
    expect(seen.warnings).toEqual([]);
    expect(seen.info).toHaveLength(1);
    expect(bundled).not.toContain(HASH);
  });
});

/**
 * Makes the page of a game keep the build number variable in a global the bundler cannot drop.
 *
 * @param root - The game folder.
 */
function probeBuildNumber(root: string): void {
  const entry = path.join(root, "index.ts");

  writeFileSync(
    entry,
    `${readFileSync(entry, "utf8")}\n(globalThis as { buildNumber?: unknown }).buildNumber = process.env.MOKU_PUBLIC_BUILD_NUMBER;\n`
  );
}

describe.skipIf(typeof Bun === "undefined")("moku-game build, the build number of a page", () => {
  // Bug: runBuildCommand drops --build-number, or bundlePage never hands the number to definesOf,
  // so the page reads undefined; or a build with no flag gets a number from nowhere.
  it("--build-number 12 bakes the digits into the page and without the flag the variable stays undefined", async () => {
    const root = game();

    probeBuildNumber(root);

    const numbered = await build(["--build-number", "12"], root);
    const withNumber = outputText(path.join(root, "dist", "web"));

    expect(numbered.seen.errors).toEqual([]);
    expect(numbered.code).toBe(0);
    expect(withNumber).toMatch(/buildNumber="12"/);

    const plain = await build([], root);
    const withoutNumber = outputText(path.join(root, "dist", "web"));

    expect(plain.code).toBe(0);
    // The page still reads the variable (`{}.MOKU_PUBLIC_BUILD_NUMBER`, undefined); no digits are assigned.
    expect(withoutNumber).toMatch(/buildNumber=/);
    expect(withoutNumber).not.toMatch(/buildNumber="\d/);
  });
});
