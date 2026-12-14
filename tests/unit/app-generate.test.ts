/**
 * @file The text builders of `moku-game dev` and `build`: the page HTML, the dev and build
 * `main.ts`, the dev flag module, the assets stamp module and the bunfig. Pure text in, text out.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { resolveConfig } from "../../src/app/config";
import {
  agentFlag,
  assetsStamp,
  buildMain,
  bunfigText,
  DEBUG_AGENT,
  debugMain,
  devFlag,
  devMain,
  pageHtml,
  scenarioFiles,
  scriptMark
} from "../../src/app/generate";
import type { GameConfig, ResolvedGameConfig } from "../../src/app/types";

/** The page of a game with a title only, every other field a default. */
const plain = resolveConfig({ page: { title: "mini-game" } });

/** The dev links of `.moku/index.html`. */
const devLinks = { toRoot: "../", script: "./main.ts" };

/**
 * Resolves a config with a page and the given extra fields.
 *
 * @param extra - The fields besides the page.
 * @returns The resolved config.
 */
function settingsWith(extra: Omit<GameConfig, "page">): ResolvedGameConfig {
  return resolveConfig({ page: { title: "T" }, ...extra });
}

/**
 * The page of a resolved config with some fields replaced.
 *
 * @param page - The page fields to set.
 * @returns The page.
 */
function pageWith(page: Partial<ResolvedGameConfig["page"]>): ResolvedGameConfig["page"] {
  return { ...plain.page, ...page };
}

/**
 * The boot rule of a page, from its leading space to the end of the style.
 *
 * @param page - The page.
 * @returns The rule, or `""` when the page has none.
 */
function bootRuleOf(page: ResolvedGameConfig["page"]): string {
  const style = /<style>(.*)<\/style>/.exec(pageHtml(page, devLinks))?.[1] ?? "";
  const start = style.indexOf(" #moku-boot");

  return start === -1 ? "" : style.slice(start);
}

/**
 * The relative import specifiers of a module text.
 *
 * @param text - The module.
 * @returns Every `from "./…"`, `from "../…"` and `import "./…"` specifier.
 */
function relativeImports(text: string): string[] {
  return [...text.matchAll(/(?:from|import) "(\.{1,2}\/[^"]+)"/g)].map(match => match[1] ?? "");
}

describe("pageHtml", () => {
  it("pageHtml escapes the title", () => {
    const html = pageHtml(pageWith({ title: `Tom & "Jerry" <'s>` }), devLinks);

    expect(html).toContain("<title>Tom &amp; &quot;Jerry&quot; &lt;&#39;s&gt;</title>");
  });

  it("pageHtml sets lang and theme-color from the resolved page", () => {
    const html = pageHtml(pageWith({ lang: "ru", background: "#10161d" }), devLinks);

    expect(html).toContain('<html lang="ru">');
    expect(html).toContain('<meta name="theme-color" content="#10161d" />');
    expect(html).toContain("background: #10161d;");
    expect(pageHtml(plain.page, devLinks)).toContain('<html lang="en">');
    expect(pageHtml(plain.page, devLinks)).toContain('content="#000000"');
  });

  it("pageHtml writes the page of the spec line for line", () => {
    const page = pageWith({
      title: "Лесной городок",
      lang: "ru",
      background: "#10161d",
      icons: { favicon: "assets/icon.png", appleTouch: "assets/icon-180.png" }
    });

    expect(pageHtml(page, devLinks)).toBe(
      [
        "<!doctype html>",
        '<html lang="ru">',
        "  <head>",
        '    <meta charset="utf-8" />',
        '    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />',
        '    <meta name="theme-color" content="#10161d" />',
        "    <title>Лесной городок</title>",
        '    <link rel="icon" href="../assets/icon.png" />',
        '    <link rel="apple-touch-icon" href="../assets/icon-180.png" />',
        "    <style>html, body { margin: 0; height: 100%; background: #10161d; } html, body { touch-action: pan-x pan-y; } " +
          "#game { width: 100%; height: 100%; touch-action: none; } " +
          "html, body, #game { -webkit-user-select: none; user-select: none; -webkit-touch-callout: none; -webkit-tap-highlight-color: transparent; } " +
          "input, textarea { -webkit-user-select: text; user-select: text; }</style>",
        "  </head>",
        "  <body>",
        '    <div id="game"></div>',
        '    <script type="module" src="./main.ts"></script>',
        "  </body>",
        "</html>",
        ""
      ].join("\n")
    );
  });

  it("pageHtml writes an icon link only when the icon is set", () => {
    expect(pageHtml(plain.page, devLinks)).not.toContain("<link");

    const favicon = pageHtml(pageWith({ icons: { favicon: "art/icon.png" } }), {
      toRoot: "../../",
      script: "./main.ts"
    });

    expect(favicon).toContain('<link rel="icon" href="../../art/icon.png" />');
    expect(favicon).not.toContain("apple-touch-icon");
  });

  it("pageHtml refuses an icon outside the game", () => {
    for (const icon of ["../icon.png", "/abs/icon.png", "art/../../icon.png", "C:/icon.png"]) {
      expect(() => pageHtml(pageWith({ icons: { appleTouch: icon } }), devLinks)).toThrow(
        new Error(`[game] moku-game: page.icons.appleTouch "${icon}" is not a file in the game.`)
      );
    }
  });

  it("pageHtml puts head strings in verbatim after the style", () => {
    const head = ['<meta name="robots" content="noindex" />', "<script>window.x = 1 < 2;</script>"];
    const html = pageHtml(pageWith({ head }), devLinks);
    const style = html.indexOf("<style>");

    expect(html.indexOf(`    ${head[0]}\n`)).toBeGreaterThan(style);
    expect(html.indexOf(`    ${head[1]}\n`)).toBeGreaterThan(html.indexOf(head[0] ?? ""));
    expect(html.indexOf(head[1] ?? "")).toBeLessThan(html.indexOf("</head>"));
  });

  it("pageHtml refuses a background that is not a CSS color", () => {
    const background = "red; } body { display: none";

    expect(() => pageHtml(pageWith({ background }), devLinks)).toThrow(
      new Error(`[game] moku-game: page.background "${background}" is not a CSS color.`)
    );
    expect(pageHtml(pageWith({ background: "rgb(16, 22, 29)" }), devLinks)).toContain(
      "background: rgb(16, 22, 29);"
    );
  });

  it("pageHtml refuses a lang that is not a language tag", () => {
    expect(() => pageHtml(pageWith({ lang: 'en" onload="x' }), devLinks)).toThrow(
      new Error(`[game] moku-game: page.lang "en" onload="x" is not a language tag.`)
    );
  });

  it("pageHtml uses no url() in the inline style", () => {
    const html = pageHtml(
      pageWith({ icons: { favicon: "icon.png", appleTouch: "icon-180.png" } }),
      devLinks
    );
    const style = /<style>(.*)<\/style>/.exec(html)?.[1] ?? "";

    expect(style).not.toBe("");
    expect(style).not.toContain("url(");
  });

  // Bug: the boot picture is missing, lands after the canvas, or its width and fade never reach the style.
  it("pageHtml with a boot writes the picture right before #game and its rule in the style; without one no moku-boot", () => {
    const boot = { image: "assets/boot.png", width: "52vmin", fadeMs: 250 };
    const lines = pageHtml(pageWith({ boot }), { toRoot: "../../", script: "./main.ts" }).split(
      "\n"
    );
    const style = lines.find(line => line.startsWith("    <style>")) ?? "";

    expect(lines.indexOf('    <img id="moku-boot" src="../../assets/boot.png" alt="" />')).toBe(
      lines.indexOf('    <div id="game"></div>') - 1
    );
    expect(style).toContain(
      " #moku-boot { position: fixed; left: 50%; top: 50%; width: 52vmin; height: auto; transform: translate(-50%, -50%); z-index: 1; pointer-events: none; transition: opacity 250ms linear; }</style>"
    );
    expect(style).not.toContain("url(");
    expect(pageHtml(plain.page, devLinks)).not.toContain("moku-boot");
  });

  // Bug: a placed still is centred by its width, transformed, or its frame lines measure the wrong sides.
  it("pageHtml with a placed boot writes the frame, the cover and the four calc() lines, portrait and landscape", () => {
    const settings = resolveConfig({
      page: {
        title: "A Memory Missing",
        boot: {
          image: "assets/splash/studio.webp",
          width: "52vmin",
          frame: { width: 1024, height: 1536 },
          rect: { x: 215, y: 402, width: 600, height: 640 },
          aspect: { min: 0.4, max: 2.6 },
          fadeMs: 0
        }
      }
    });
    const turned = resolveConfig({
      page: {
        title: "T",
        orientation: "landscape",
        boot: {
          image: "assets/splash/studio.webp",
          frame: { width: 1536, height: 1024 },
          rect: { x: 402, y: 215, width: 640, height: 600 }
        }
      }
    });
    expect(bootRuleOf(settings.page)).toBe(
      " #moku-boot { position: fixed; --moku-fw: min(100vw, calc(100vh / 0.4)); --moku-fh: min(100vh, calc(100vw * 2.6)); --moku-k: max(calc(var(--moku-fw) / 1024), calc(var(--moku-fh) / 1536)); left: calc(50vw + var(--moku-k) * -297); top: calc(50vh + var(--moku-k) * -366); width: calc(var(--moku-k) * 600); height: calc(var(--moku-k) * 640); z-index: 1; pointer-events: none; transition: opacity 0ms linear; }"
    );
    expect(bootRuleOf(turned.page)).toBe(
      " #moku-boot { position: fixed; --moku-fw: min(100vw, calc(100vh * 2.333333)); --moku-fh: min(100vh, calc(100vw / 1.333333)); --moku-k: max(calc(var(--moku-fw) / 1536), calc(var(--moku-fh) / 1024)); left: calc(50vw + var(--moku-k) * -366); top: calc(50vh + var(--moku-k) * -297); width: calc(var(--moku-k) * 640); height: calc(var(--moku-k) * 600); z-index: 1; pointer-events: none; transition: opacity 300ms linear; }"
    );
  });

  // Bug: a boot picture outside the game, or a width that closes the rule, reaches the page.
  it("pageHtml refuses a boot picture outside the game and a width that is not a CSS length", () => {
    const boot = { image: "assets/boot.png", width: "40vmin", fadeMs: 300 };

    for (const image of ["../boot.png", "/abs/boot.png", ""]) {
      expect(() => pageHtml(pageWith({ boot: { ...boot, image } }), devLinks)).toThrow(
        new Error(`[game] moku-game: page.boot.image "${image}" is not a file in the game.`)
      );
    }

    const width = "40vmin; background: red";

    expect(() => pageHtml(pageWith({ boot: { ...boot, width } }), devLinks)).toThrow(
      new Error(`[game] moku-game: page.boot.width "${width}" is not a CSS length.`)
    );
  });
});

describe("devMain", () => {
  it("devMain imports ./script.ts first and ./dev.ts second", () => {
    const text = devMain(plain, { scenarios: ["ready.ts"], devModules: [] });
    const imports = text.split("\n").filter(line => line.startsWith("import"));

    expect(imports.slice(0, 2)).toEqual(['import "./script.ts";', 'import "./dev.ts";']);
  });

  it("devMain imports the assets stamp right after the dev flag, from .moku/ at both depths", () => {
    const sources = { scenarios: ["ready.ts"], devModules: [] };
    const dev = devMain(plain, sources).split("\n");
    const visual = devMain(plain, sources, "../../").split("\n");

    expect(dev.slice(2, 4)).toEqual(['import "./dev.ts";', 'import "./assets-stamp.ts";']);
    expect(visual.slice(2, 4)).toEqual(['import "./dev.ts";', 'import "../assets-stamp.ts";']);
  });

  it("devMain writes .ts on every relative import", () => {
    const text = devMain(settingsWith({ system: ["back"] }), {
      scenarios: ["empty.ts", "full.ts"],
      devModules: ["features/board/board.dev.ts"],
      agents: ["@moku-labs/editor/agent/page", "/abs/agent.ts"]
    });
    const relative = relativeImports(text);

    expect(relative).toEqual([
      "./script.ts",
      "./dev.ts",
      "./assets-stamp.ts",
      "../index.ts",
      "../config.ts",
      "../tests/scenarios/empty.ts",
      "../tests/scenarios/full.ts",
      "../features/board/board.dev.ts"
    ]);
  });

  it("devMain at depth 2 reaches the game, its scenarios and its .dev modules from ../../", () => {
    const text = devMain(
      plain,
      {
        scenarios: ["ready.ts"],
        devModules: ["features/board/board.dev.ts"],
        agents: ["@moku-labs/editor/agent/page"]
      },
      "../../"
    );

    expect(relativeImports(text)).toEqual([
      "./script.ts",
      "./dev.ts",
      "../assets-stamp.ts",
      "../../index.ts",
      "../../config.ts",
      "../../tests/scenarios/ready.ts",
      "../../features/board/board.dev.ts"
    ]);
  });

  it("devMain maps scenario files to keys by stem, sorted, and skips test files", () => {
    const text = devMain(plain, {
      scenarios: ["ready.ts", "full.test.ts", "index.ts", "a.spec.ts", "types.d.ts", "empty.ts"],
      devModules: []
    });

    expect(text).toContain('import scenario0 from "../tests/scenarios/empty.ts";');
    expect(text).toContain('import scenario1 from "../tests/scenarios/ready.ts";');
    expect(text).toContain('  scenarios: { "empty": scenario0, "ready": scenario1 }');
    expect(text).not.toContain("full.test");
    expect(text).not.toContain("scenarios/index.ts");
    expect(text).not.toContain("spec");
    expect(text).not.toContain("types.d");
  });

  it("devMain passes scenarios: {} without scenario files", () => {
    expect(devMain(plain, { scenarios: [], devModules: [] })).toBe(
      [
        "// Written by moku-game dev. Do not edit.",
        'import "./script.ts";',
        'import "./dev.ts";',
        'import "./assets-stamp.ts";',
        'import { startPage } from "@moku-labs/game/app/page";',
        'import game from "../index.ts";',
        'import config from "../config.ts";',
        "",
        'performance.mark("moku:main");',
        "await startPage(game, config, {",
        "  scenarios: {}",
        "});",
        ""
      ].join("\n")
    );
  });

  it("devMain imports systemShellOf only for a system list or a store save", () => {
    const shell = 'import { systemShellOf } from "@moku-labs/game/app/system";';
    const sources = { scenarios: [], devModules: [] };

    expect(devMain(plain, sources)).not.toContain(shell);
    expect(devMain(settingsWith({ save: "local" }), sources)).not.toContain("systemShellOf");
    expect(devMain(settingsWith({ system: ["haptics"] }), sources)).toContain(shell);
    expect(devMain(settingsWith({ save: "store" }), sources)).toContain(shell);
  });

  it("devMain writes the loaders of the named plugins only", () => {
    const text = devMain(settingsWith({ system: ["haptics"] }), { scenarios: [], devModules: [] });

    expect(text).toContain(
      [
        "await startPage(game, config, {",
        "  scenarios: {},",
        "  system: systemShellOf({",
        '    system: () => import("@moku-labs/system"),',
        '    haptics: () => import("@moku-labs/system/haptics")',
        "  })",
        "});"
      ].join("\n")
    );
    expect(text).not.toMatch(/@moku-labs\/system\/(?:lifecycle|back|keep-awake|store)/);
  });

  it("devMain writes no loader and no shell for purchases: it is no @moku-labs/system plugin (bug: a page importing a module the package lacks)", () => {
    const sources = { scenarios: [], devModules: [] };
    const alone = devMain(settingsWith({ system: ["purchases"] }), sources);
    const mixed = devMain(settingsWith({ system: ["purchases", "haptics"] }), sources);

    expect(alone).not.toContain("systemShellOf");
    expect(alone).not.toContain("@moku-labs/system");
    expect(mixed).toContain('    haptics: () => import("@moku-labs/system/haptics")');
    expect(mixed).not.toContain("purchases");
  });

  it("devMain writes the loaders in the fixed order, keepAwake from keep-awake, the store for a store save", () => {
    const text = devMain(
      settingsWith({ system: ["keepAwake", "back", "lifecycle"], save: "store" }),
      {
        scenarios: [],
        devModules: []
      }
    );

    expect(text).toContain(
      [
        "  system: systemShellOf({",
        '    system: () => import("@moku-labs/system"),',
        '    lifecycle: () => import("@moku-labs/system/lifecycle"),',
        '    back: () => import("@moku-labs/system/back"),',
        '    keepAwake: () => import("@moku-labs/system/keep-awake"),',
        '    store: () => import("@moku-labs/system/store")',
        "  })"
      ].join("\n")
    );
    expect(text).not.toContain("haptics");
  });

  it("devMain writes the clipboard and opener loaders before the store (bug: config.system names them, main.ts loads nothing)", () => {
    const text = devMain(settingsWith({ system: ["opener", "clipboard"], save: "store" }), {
      scenarios: [],
      devModules: []
    });

    expect(text).toContain(
      [
        '    system: () => import("@moku-labs/system"),',
        '    clipboard: () => import("@moku-labs/system/clipboard"),',
        '    opener: () => import("@moku-labs/system/opener"),',
        '    store: () => import("@moku-labs/system/store")'
      ].join("\n")
    );
  });

  // Bug: config.system names notify and main.ts loads nothing, so the shell refuses it at start.
  it("devMain writes the notify loader after opener and before the store", () => {
    const text = devMain(settingsWith({ system: ["notify", "opener"], save: "store" }), {
      scenarios: [],
      devModules: []
    });

    expect(text).toContain(
      [
        '    system: () => import("@moku-labs/system"),',
        '    opener: () => import("@moku-labs/system/opener"),',
        '    notify: () => import("@moku-labs/system/notify"),',
        '    store: () => import("@moku-labs/system/store")'
      ].join("\n")
    );
  });

  it("devMain writes the store loader once when config.system names it for a store save", () => {
    const text = devMain(settingsWith({ system: ["store"], save: "store" }), {
      scenarios: [],
      devModules: []
    });

    expect(text.match(/@moku-labs\/system\/store/g)).toHaveLength(1);
  });

  it("devMain of a web-only game writes no loader", () => {
    const text = devMain(plain, { scenarios: [], devModules: [] });

    expect(text).not.toContain("@moku-labs/system");
    expect(text).not.toContain("import(");
  });

  it("devMain imports agents and .dev modules only when agents are passed", () => {
    const devModules = ["features/board/board.dev.ts", "features/a/a.dev.ts"];
    const without = devMain(plain, { scenarios: [], devModules });
    const withAgents = devMain(plain, {
      scenarios: [],
      devModules,
      agents: ["@moku-labs/editor/agent/page"]
    });

    expect(without).not.toContain("agents");
    expect(without).not.toContain("devModule");
    expect(withAgents).toContain('import agent0 from "@moku-labs/editor/agent/page";');
    expect(withAgents).toContain('import * as devModule0 from "../features/a/a.dev.ts";');
    expect(withAgents).toContain('import * as devModule1 from "../features/board/board.dev.ts";');
    expect(withAgents).toContain("  agents: [agent0],\n  devModules: [devModule0, devModule1]\n");
  });

  it.skipIf(typeof Bun === "undefined")(
    "devMain writes a scenario or .dev file name with a quote or a backslash as a valid import",
    () => {
      const text = devMain(plain, {
        scenarios: ['it"s.ts', String.raw`back\slash.ts`],
        devModules: ['features/a"b/x.dev.ts'],
        agents: ["@moku-labs/editor/agent/page"]
      });
      const imports = new Bun.Transpiler({ loader: "ts" })
        .scanImports(text)
        .map(found => found.path);

      expect(imports).toContain('../tests/scenarios/it"s.ts');
      expect(imports).toContain(String.raw`../tests/scenarios/back\slash.ts`);
      expect(imports).toContain('../features/a"b/x.dev.ts');
    }
  );

  it("devMain writes the main.ts of the startPage example line for line", () => {
    const page = readFileSync(new URL("../../src/app/page.ts", import.meta.url), "utf8");
    const block = /\* ```ts\n((?: \*.*\n)+?) \* ```\n \*\/\nexport async function startPage/.exec(
      page
    );
    const example = (block?.[1] ?? "")
      .split("\n")
      .map(line => line.replace(/^ \* ?/, ""))
      .join("\n");
    const text = devMain(settingsWith({ system: ["lifecycle"] }), {
      scenarios: ["full.ts", "empty.ts"],
      devModules: ["features/board/board.dev.ts"],
      agents: ["@moku-labs/editor/agent/page"]
    });

    expect(example).not.toBe("");
    expect(text).toBe(example);
  });
});

describe("buildMain", () => {
  it("buildMain has no dev flag, no stamp, no scenarios, no agents and no /control or /inspect import", () => {
    const text = buildMain(settingsWith({ system: ["back"] }));

    expect(text).toBe(
      [
        'import "./script.ts";',
        'import { startPage } from "@moku-labs/game/app/page";',
        'import { systemShellOf } from "@moku-labs/game/app/system";',
        'import game from "../../index.ts";',
        'import config from "../../config.ts";',
        "",
        'performance.mark("moku:main");',
        "await startPage(game, config, {",
        "  system: systemShellOf({",
        '    system: () => import("@moku-labs/system"),',
        '    back: () => import("@moku-labs/system/back")',
        "  })",
        "});",
        ""
      ].join("\n")
    );
    expect(text).not.toContain("dev.ts");
    expect(text).not.toContain("assets-stamp");
    expect(buildMain(plain)).not.toContain("assets-stamp");
    expect(text).not.toContain("scenario");
    expect(text).not.toContain("agent");
    expect(text).not.toMatch(/\/control|\/inspect/);
  });

  it("buildMain writes the main.ts of the systemShellOf example line for line", () => {
    const system = readFileSync(new URL("../../src/app/system.ts", import.meta.url), "utf8");
    const block = /\* ```ts\n((?: \*.*\n)+?) \* ```\n \*\/\nexport function systemShellOf/.exec(
      system
    );
    const example = (block?.[1] ?? "")
      .split("\n")
      .map(line => line.replace(/^ \* ?/, ""))
      .slice(1)
      .join("\n");

    expect(example).not.toBe("");
    expect(buildMain(settingsWith({ system: ["back"] }))).toBe(example);
  });

  it("buildMain of a haptics game with a memory save writes no store loader", () => {
    const text = buildMain(settingsWith({ system: ["haptics"], save: "memory" }));

    expect(text).toContain('    haptics: () => import("@moku-labs/system/haptics")');
    expect(text).not.toContain("@moku-labs/system/store");
  });

  it("buildMain of a web-only game passes no shell", () => {
    const text = buildMain(plain);

    expect(text).not.toContain("systemShellOf");
    expect(text).not.toContain("@moku-labs/system");
    expect(text).toContain("await startPage(game, config);\n");
  });
});

describe("devFlag", () => {
  // Bug: the dev page of a game with generated/pipelines.json never runs the Worker, or one without fetches a 404.
  it("devFlag sets the pipelines flag from whether the game has the file", () => {
    expect(devFlag("0.0.0+src", true)).toContain("globalThis.__MOKU_GAME_PIPELINES__ = true;");
    expect(devFlag("0.0.0+src")).toContain("globalThis.__MOKU_GAME_PIPELINES__ = false;");
  });

  it("devFlag writes the build, the engine id, CONTROL and AGENT, and sets DEV last, importing nothing", () => {
    expect(devFlag('0.0.0+"src"')).toBe(
      [
        "// Written by moku-game dev. Do not edit.",
        'globalThis.__MOKU_GAME_BUILD__ = "dev";',
        String.raw`globalThis.__MOKU_GAME_ENGINE__ = "0.0.0+\"src\"";`,
        "globalThis.__MOKU_GAME_CONTROL__ = true;",
        "globalThis.__MOKU_GAME_AGENT__ = true;",
        "globalThis.__MOKU_GAME_PIPELINES__ = false;",
        "globalThis.__MOKU_GAME_DEV__ = true;",
        ""
      ].join("\n")
    );
  });
});

/** What a `--debug` page is built with: the build id, the profile, the engine and the editor. */
const debugPage = {
  build: "debug-20261014T153012Z",
  control: false,
  engine: "0.14.12+9c41e0",
  editor: "127.0.0.1:47600"
};

describe("the debug page", () => {
  it("debugMain imports script.ts first and agent.ts second, then the page entry", () => {
    const imports = debugMain(plain, [])
      .split("\n")
      .filter(line => line.startsWith("import"));

    expect(imports.slice(0, 3)).toEqual([
      'import "./script.ts";',
      'import "./agent.ts";',
      'import { startPage } from "@moku-labs/game/app/page";'
    ]);
  });

  it("debugMain names the editor's page agent and the .dev modules, from ../../, and no scenario, stamp or dev flag", () => {
    const text = debugMain(settingsWith({ system: ["back"] }), [
      "features/board/board.dev.ts",
      "features/a/a.dev.ts"
    ]);

    expect(DEBUG_AGENT).toBe("@moku-labs/editor/agent/page");
    expect(text).toContain('import * as devModule0 from "../../features/a/a.dev.ts";');
    expect(text).toContain('import * as devModule1 from "../../features/board/board.dev.ts";');
    expect(text).toContain('import agent0 from "@moku-labs/editor/agent/page";');
    expect(text).toContain(
      '    back: () => import("@moku-labs/system/back")\n  }),\n  agents: [agent0],\n  devModules: [devModule0, devModule1]\n});\n'
    );
    expect(text).not.toMatch(/scenario|assets-stamp|"\.\/dev\.ts"/);
    expect(debugMain(plain, [])).toContain(
      "await startPage(game, config, {\n  agents: [agent0]\n});"
    );
  });

  it("devMain, debugMain and buildMain mark moku:main as the first statement after their imports", () => {
    const mains = [
      devMain(plain, { scenarios: ["ready.ts"], devModules: [], agents: [DEBUG_AGENT] }),
      debugMain(plain, ["features/a/a.dev.ts"]),
      buildMain(settingsWith({ system: ["back"] }))
    ];

    for (const text of mains) {
      const lines = text.split("\n");
      const firstStatement = lines.find(
        line => line !== "" && !line.startsWith("import") && !line.startsWith("//")
      );

      expect(firstStatement).toBe('performance.mark("moku:main");');
      expect(lines.findLastIndex(line => line.startsWith("import"))).toBeLessThan(
        lines.indexOf('performance.mark("moku:main");')
      );
    }
  });

  it("scriptMark marks moku:script with the URL of the chunk it lands in", () => {
    expect(scriptMark()).toBe('performance.mark("moku:script", { detail: import.meta.url });\n');
  });

  it("agentFlag sets CONTROL false for read and true for full, and writes the build, engine and editor JSON-quoted", () => {
    const hostile = 'host"name:47600';

    expect(agentFlag(debugPage)).toBe(
      [
        'globalThis.__MOKU_GAME_BUILD__ = "debug-20261014T153012Z";',
        'globalThis.__MOKU_GAME_ENGINE__ = "0.14.12+9c41e0";',
        'globalThis.__MOKU_GAME_EDITOR__ = "127.0.0.1:47600";',
        "globalThis.__MOKU_GAME_CONTROL__ = false;",
        "globalThis.__MOKU_GAME_AGENT__ = true;",
        "globalThis.__MOKU_GAME_DEV__ = false;",
        ""
      ].join("\n")
    );
    expect(agentFlag({ ...debugPage, control: true })).toContain(
      "globalThis.__MOKU_GAME_CONTROL__ = true;"
    );
    expect(agentFlag({ ...debugPage, editor: hostile })).toContain(
      `globalThis.__MOKU_GAME_EDITOR__ = ${JSON.stringify(hostile)};`
    );
  });

  it("agentFlag writes the app id after the editor when the game has one", () => {
    const lines = agentFlag({ ...debugPage, app: "com.mokulabs.timber.debug" }).split("\n");

    expect(lines.slice(2, 4)).toEqual([
      'globalThis.__MOKU_GAME_EDITOR__ = "127.0.0.1:47600";',
      'globalThis.__MOKU_GAME_APP__ = "com.mokulabs.timber.debug";'
    ]);
  });
});

describe("assetsStamp", () => {
  it("assetsStamp of no file is the empty stamp, and imports nothing", () => {
    expect(assetsStamp([], [])).toBe(
      "// Written by moku-game dev. Do not edit.\nexport default {\n  files: {},\n  changed: []\n};\n"
    );
  });

  it("assetsStamp writes one file with its stamp, and the changed paths", () => {
    expect(assetsStamp([["features/ui/assets/fx-spark.webp", "2554:1791536552578"]], [])).toBe(
      [
        "// Written by moku-game dev. Do not edit.",
        "export default {",
        "  files: {",
        '    "features/ui/assets/fx-spark.webp": "2554:1791536552578"',
        "  },",
        "  changed: []",
        "};",
        ""
      ].join("\n")
    );
    expect(
      assetsStamp(
        [["features/ui/assets/fx-spark.webp", "2556:1791536552900"]],
        ["features/ui/assets/fx-spark.webp"]
      )
    ).toContain('  changed: ["features/ui/assets/fx-spark.webp"]\n');
  });

  it("assetsStamp sorts the files and the changed paths", () => {
    const text = assetsStamp(
      [
        ["features/ui/assets/fx-spark.webp", "2554:3"],
        ["features/home/assets/popup.mp3", "900:2"],
        ["features/ui/assets/font-body.fnt", "1810:1"]
      ],
      ["features/ui/assets/fx-spark.webp", "features/home/assets/popup.mp3"]
    );

    expect(text.split("\n").slice(2, 8)).toEqual([
      "  files: {",
      '    "features/home/assets/popup.mp3": "900:2",',
      '    "features/ui/assets/font-body.fnt": "1810:1",',
      '    "features/ui/assets/fx-spark.webp": "2554:3"',
      "  },",
      '  changed: ["features/home/assets/popup.mp3", "features/ui/assets/fx-spark.webp"]'
    ]);
  });

  it("assetsStamp writes a path that needs escaping as a string the module reads back", async () => {
    const odd = 'features/ui/assets/say "hi" \\ {button}\n.png';
    const text = assetsStamp([[odd, "3:1"]], [odd]);
    const folder = mkdtempSync(path.join(tmpdir(), "moku-game-stamp-"));
    const file = path.join(folder, "assets-stamp.ts");

    try {
      writeFileSync(file, text);

      const loaded = (await import(pathToFileURL(file).href)) as { default: unknown };

      expect(text).toContain(`    ${JSON.stringify(odd)}: "3:1"\n`);
      expect(text).toContain(`  changed: [${JSON.stringify(odd)}]\n`);
      expect(loaded.default).toEqual({ files: { [odd]: "3:1" }, changed: [odd] });
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

describe("bunfigText", () => {
  it("bunfigText writes absolute paths as TOML strings, also Windows paths", () => {
    const text = bunfigText({
      hotPlugin: String.raw`C:\games\timber\node_modules\@moku-labs\game\dist\hot.mjs`,
      servePlugins: ['/abs/with "quote"/bundle.ts'],
      preload: []
    });

    expect(text).toContain(
      String.raw`plugins = ["C:\\games\\timber\\node_modules\\@moku-labs\\game\\dist\\hot.mjs", "/abs/with \"quote\"/bundle.ts"]`
    );
  });

  // Bug (E21): the dev page reads process.env.MOKU_PUBLIC_X as a bare `process` and throws, or a private variable reaches it.
  it("bunfigText puts the hot plugin first, inlines MOKU_PUBLIC_* only, ends process.env and defines the three flags true", () => {
    expect(
      bunfigText({
        hotPlugin: "/abs/game/node_modules/@moku-labs/game/dist/hot.mjs",
        servePlugins: ["/abs/engine/scripts/tree/bundle.ts"],
        preload: ["/abs/engine/scripts/tree/preload.ts"]
      })
    ).toBe(
      [
        "# Written by moku-game dev. Do not edit.",
        'preload = ["/abs/engine/scripts/tree/preload.ts"]',
        "",
        "[serve.static]",
        'plugins = ["/abs/game/node_modules/@moku-labs/game/dist/hot.mjs", "/abs/engine/scripts/tree/bundle.ts"]',
        'env = "MOKU_PUBLIC_*"',
        'define = { "process.env" = "{}", "__MOKU_GAME_DEV__" = "true", "__MOKU_GAME_AGENT__" = "true", "__MOKU_GAME_CONTROL__" = "true" }',
        ""
      ].join("\n")
    );
  });

  it("bunfigText writes preload only when given", () => {
    const text = bunfigText({ hotPlugin: "/hot.ts", servePlugins: [], preload: [] });

    expect(text).not.toContain("preload");
    expect(text).toContain('plugins = ["/hot.ts"]\n');
  });
});

describe("scenarioFiles", () => {
  it("keeps the .ts files of the folder, sorted, without tests, types and index", () => {
    expect(scenarioFiles(["b.ts", "a.tsx", "index.ts", "x.test.ts", "c.d.ts", "a.ts"])).toEqual([
      "a.ts",
      "b.ts"
    ]);
  });
});
