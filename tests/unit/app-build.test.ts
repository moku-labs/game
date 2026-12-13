/**
 * @file `moku-game build` in this process, over a stub asset scanner: the refused output folders
 * (the game, a folder above it, the pack, a folder of the game outside `dist`), a failed pack, the
 * bundled page beside the pack, a pack file at a page path, the bundler plugins of
 * `--serve-plugin`, and the icon fallback for links Bun left into the game. The bundle runs
 * `Bun.build` on a copy of the mini game, so those cases need Bun. The debug page, the commit and the build number
 * are in app-build-debug.test.ts: the two files run in parallel workers.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { appIdOf, buildIdOf, definesOf, editorReadsOff } from "../../src/app/build";
import type { CliDeps } from "../../src/app/cli";
import { freshPipelines } from "../integration/app-helpers";
import {
  build,
  game,
  MANIFEST_ONLY,
  outputText,
  put,
  removeGameCopies,
  VERSION
} from "./app-build-helpers";

afterAll(removeGameCopies);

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
