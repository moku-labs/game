import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// ---------------------------------------------------------------------------
// Integration: what a minified Bun build of a game carries. A game that
// composes `...screen` without `effectsPlugin` carries no effects code (design
// decision 7 of V5), and a production build carries no draw-call counter of
// the renderer, which a dev build does (07-renderer Delta 8 §2). And what the
// package build carries: `dist/index.mjs` never names the two packages of the
// production packer, which only `dist/assets.mjs` imports (09-assets Delta 8),
// and `dist/testing.mjs` imports no `node:` module, which `dist/visual.mjs` does. `isolate` in
// `/testing` reaches the root for `createApp`: the root is tree-shaken to the logic set, so the
// entry still imports no `node:` module and names no Pixi.
// ---------------------------------------------------------------------------

/** The root module of the package, as a game imports it. */
const rootModule = fileURLToPath(new URL("../../src/index.ts", import.meta.url));

/** The folder of the effects plugin, read for the names of its log events. */
const effectsFolder = fileURLToPath(new URL("../../src/plugins/effects/", import.meta.url));

/** The ids of every member of the engine's effect set and of the stages of its chain, as a bundle names them. */
const SET_IDS = [
  "effects.flash",
  "effects.grade",
  "effects.vignette",
  "effects.revealLine",
  "effects.revealRound",
  "effects.dissolve",
  "effects.shine",
  "effects.aura",
  "effects.fold",
  "effects.pixelate",
  "effects.gradientMap",
  "effects.wave",
  "effects.mirror",
  "effects.shadow",
  "effects.bloom",
  "effects.bloomDown",
  "effects.bloomBlur"
];

/**
 * The export names of the three members that double as transition bodies, as their mark names them (`markTransition`):
 * a bundle carries one only with the member a feature lists.
 */
const TRANSITION_MEMBERS = ["RevealLine", "RevealRound", "Dissolve"];

/** The names Pixi's three WebGPU draw classes go by: only the counting subclasses name them. */
const drawClasses = ["GpuBatchAdaptor", "GpuGraphicsAdaptor", "GpuEncoderSystem"];

/** The pass counter every build installs (spec 23 F8): the encoder alone stays in a release bundle. */
const passClass = "GpuEncoderSystem";

/** The command the dev install of the draw-call counter logs under `moku:dev`. */
const drawCallsMarker = '"renderer.monitor"';

/** The two packages of the production packer: only the node door `./assets` may name them. */
const packerPackages = ["sharp", "maxrects-packer"];

/**
 * What the game composes: the screen set, the screen set and `effectsPlugin`, or both with a feature that lists the
 * effect set's `Flash`, or its `RevealLine` (a transition body), in its `filters`.
 */
type Composition = "screen" | "screen+effects" | "screen+effects+flash" | "screen+effects+reveal";

/** The member a composition lists in its feature's `filters`, if it lists one. */
const LISTED: Partial<Record<Composition, string>> = {
  "screen+effects+flash": "Flash",
  "screen+effects+reveal": "RevealLine"
};

/** The flags as each page defines them. */
const PROFILES = {
  /** `moku-game build`. */
  release: {
    __MOKU_GAME_DEV__: "false",
    __MOKU_GAME_AGENT__: "false",
    __MOKU_GAME_CONTROL__: "false"
  },
  /** `moku-game build --debug=read`. */
  agent: {
    __MOKU_GAME_DEV__: "false",
    __MOKU_GAME_AGENT__: "true",
    __MOKU_GAME_CONTROL__: "false"
  },
  /** The bunfig of `moku-game dev`. */
  dev: { __MOKU_GAME_DEV__: "true", __MOKU_GAME_AGENT__: "true", __MOKU_GAME_CONTROL__: "true" }
} as const;

/** A page profile: which defines the bundle gets. */
type Profile = keyof typeof PROFILES;

/**
 * Every source file of the effects plugin, its tests left out.
 *
 * @param folder - The folder to walk.
 * @returns The absolute paths of the `.ts` files.
 */
function sourcesOf(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(folder, entry.name);

    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : sourcesOf(file);

    return entry.name.endsWith(".ts") ? [file] : [];
  });
}

/**
 * The events the effects plugin logs, read from its source: `effects:wgsl`, `effects:atlas` and
 * the rest. Each is a string only the plugin's systems and start carry, so a bundle that has one
 * kept effects code. A new event of the plugin joins the list by itself.
 *
 * @returns The event names, sorted, without repeats.
 */
function effectsMarkers(): string[] {
  const names = sourcesOf(effectsFolder).flatMap(file =>
    [...readFileSync(file, "utf8").matchAll(/"(effects:[a-z-]+)"/g)].map(match => match[1] ?? "")
  );

  return [...new Set(names)].toSorted();
}

/** The log events of the debug switches of effects: agent-only, so a release bundle drops them. */
const agentOnlyEffectsMarkers = ["effects:diagnostics", "effects:diagnostics-unknown"];

/**
 * The telemetry of a debug build for the editor's Mission control (0.15, U3 to U6): the problem rules, the count
 * registry and its leak count of input, the overdraw switch's log and its blend mode. Agent-only: a release bundle
 * drops every one of them, an agent bundle keeps them.
 */
const telemetryMarkers = [
  "filter-still",
  "target-churn",
  "not-eligible",
  "after-trim",
  "Monitor count table is full",
  "inputListeners",
  "renderer:overdraw",
  "add-npm"
];

/**
 * The dev warnings of the shader scan (LEAD-FIXES-4 item 3) and of a filter on a view that no feature lists (F126 stage
 * 3): dev-only, so a release bundle drops them.
 */
const devOnlyEffectsMarkers = ["effects:filter-reads-screen", "effects:filter-unlisted"];

/** The bundles built so far, by composition and profile: each build takes a second. */
const built = new Map<string, string>();

/**
 * Where the game's entry takes the engine from: the root module by path, or one module built from it first, as
 * `dist/` ships the engine. Inside one module the bundler drops an unused export by statement, so only there a lost
 * `/*#__PURE__*\/` or a concatenation at module scope keeps text a game never uses; by path the package's
 * `sideEffects` drops whole files.
 */
type EngineShape = "source" | "package";

/**
 * Bundles a game entry the way a game ships it: minified, for the browser, with the flags of a
 * page defined. The entry lives outside the package and imports the root module by path, or a one-module build of it;
 * it builds the game's kit with `defineGame` and composes the app inside an exported function, so nothing runs.
 * Vitest runs on Node, so the build runs in a Bun child process.
 *
 * @param composition - The plugins the entry composes.
 * @param profile - The page whose defines the bundle gets.
 * @param shape - Where the entry takes the engine from.
 * @returns The bundled code.
 */
function bundle(composition: Composition, profile: Profile, shape: EngineShape = "source"): string {
  const key = `${composition}:${profile}:${shape}`;
  const known = built.get(key);

  if (known !== undefined) return known;

  const effects = composition !== "screen";
  const listed = LISTED[composition];
  const feature = listed === undefined ? "" : `defineFeature, ${listed}, `;
  const engine = shape === "package" ? "./engine.mjs" : rootModule;
  const game = [
    `import { createApp, defineGame, ${effects ? "effectsPlugin, " : ""}${feature}screen } from ${JSON.stringify(engine)};`,
    "export const kit = defineGame();",
    ...(listed === undefined
      ? []
      : [`export const board = defineFeature("board", { filters: [${listed}] });`]),
    `export function start() { return createApp({ plugins: [...screen${effects ? ", effectsPlugin" : ""}] }); }`
  ].join("\n");
  const script = `
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { tmpdir } = await import("node:os");
    const dir = mkdtempSync(join(tmpdir(), "moku-game-"));
    const entry = join(dir, "game.ts");
    const define = ${JSON.stringify(PROFILES[profile])};
    if (${JSON.stringify(shape)} === "package") {
      // The engine's entry sits in a folder of its own: a build that read the game's folder before engine.mjs was
      // written kept its listing, and the game's build then could not resolve ./engine.mjs (flaky under load).
      await Bun.write(join(dir, "engine-src", "root.ts"), ${JSON.stringify(`export * from ${JSON.stringify(rootModule)};`)});
      const engine = await Bun.build({ entrypoints: [join(dir, "engine-src", "root.ts")], define, target: "browser", packages: "external" });
      if (!engine.success) {
        console.error(engine.logs.map(String).join(" "));
        process.exit(1);
      }
      await Bun.write(join(dir, "engine.mjs"), await engine.outputs[0].text());
    }
    await Bun.write(entry, ${JSON.stringify(game)});
    const result = await Bun.build({
      entrypoints: [entry],
      define,
      minify: true,
      target: "browser",
      ...(${JSON.stringify(shape)} === "package" ? { packages: "external" } : { external: ["pixi.js", "yoga-layout", "@moku-labs/*"] })
    });
    rmSync(dir, { recursive: true, force: true });
    if (!result.success) {
      console.error(result.logs.map(String).join(" "));
      process.exit(1);
    }
    process.stdout.write(await result.outputs[0].text());
  `;
  // eslint-disable-next-line sonarjs/no-os-command-from-path -- the Bun on PATH is the one the project scripts run.
  const run = spawnSync("bun", ["--eval", script], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024
  });

  if (run.status !== 0) throw new Error(`The Bun build failed.\n  ${run.stderr}.`);

  built.set(key, run.stdout);

  return run.stdout;
}

describe("a game build with and without effectsPlugin", () => {
  it("reads the log events of the effects plugin as its markers", () => {
    expect(effectsMarkers()).toEqual(
      expect.arrayContaining(["effects:pass-budget", "effects:particles", "effects:wgsl"])
    );
  });

  it("carries none of the effects markers when the game composes ...screen only", () => {
    const code = bundle("screen", "release");

    expect(code).toContain("createApp");
    expect(effectsMarkers().filter(marker => code.includes(marker))).toEqual([]);
    // Nor the WGSL of the built-in filters.
    expect(code).not.toContain("mainFragment");
  }, 60_000);

  it("carries every effects marker when the game composes effectsPlugin", () => {
    const code = bundle("screen+effects", "release");

    const markers = effectsMarkers().filter(
      marker => !agentOnlyEffectsMarkers.includes(marker) && !devOnlyEffectsMarkers.includes(marker)
    );

    expect(markers.filter(marker => !code.includes(marker))).toEqual([]);
    expect(devOnlyEffectsMarkers.filter(marker => code.includes(marker))).toEqual([]);

    const dev = bundle("screen+effects", "dev");

    expect(devOnlyEffectsMarkers.filter(marker => !dev.includes(marker))).toEqual([]);
    expect(code).toContain("mainFragment");
  }, 60_000);

  // Bug: a lost `/*#__PURE__*/`, a concatenation at module scope or a barrel of the set: every member's shader, or
  // the set head, ships in a game that lists none. The built-in `Outline` draws on the head's place helpers (F126 s4),
  // so one `inputPlace` ships with `effectsPlugin`, its own; the hash and a second copy of the helpers never do.
  it("carries no member of the effect set and no set head when the game lists none", () => {
    for (const profile of ["release", "dev"] as const) {
      for (const shape of ["source", "package"] as const) {
        const code = bundle("screen+effects", profile, shape);

        expect(code, `${profile}, ${shape}`).toContain("mainFragment");
        expect(
          SET_IDS.filter(id => code.includes(id)),
          `${profile}, ${shape}`
        ).toEqual([]);
        const places = code.split("fn inputPlace(").length - 1;

        expect(places, `${profile}, ${shape}`).toBeLessThanOrEqual(1);
        expect(code, `${profile}, ${shape}`).not.toContain("setHash");
        // Nor the mark of a transition body: its export name lives in the member's own module.
        expect(
          TRANSITION_MEMBERS.filter(name => code.includes(`"${name}"`)),
          `${profile}, ${shape}`
        ).toEqual([]);
      }
    }
  }, 60_000);

  // Bug: listing one member drags the others in through a shared module.
  it("carries the member a feature lists and no other", () => {
    const code = bundle("screen+effects+flash", "release", "package");

    expect(code).toContain('"effects.flash"');
    expect(code).toContain("inputPlace");
    expect(SET_IDS.filter(id => id !== "effects.flash" && code.includes(id))).toEqual([]);
  }, 60_000);

  // Bug: the mark of a transition body ships in a game that lists none, or listing one drags the other two in.
  it("carries the transition mark of the member a feature lists and of no other", () => {
    for (const shape of ["source", "package"] as const) {
      const code = bundle("screen+effects+reveal", "release", shape);

      expect(code, shape).toContain('"effects.revealLine"');
      expect(code, shape).toContain('"RevealLine"');
      expect(
        TRANSITION_MEMBERS.filter(name => name !== "RevealLine" && code.includes(`"${name}"`)),
        shape
      ).toEqual([]);
      expect(
        SET_IDS.filter(id => id !== "effects.revealLine" && code.includes(id)),
        shape
      ).toEqual([]);
    }
  }, 60_000);

  it("the striped mark of a broken filter leaves a release bundle and stays in a dev bundle", () => {
    expect(bundle("screen+effects", "release")).not.toContain("effects.broken-mark");
    expect(bundle("screen+effects", "dev")).toContain("effects.broken-mark");
  }, 60_000);
});

describe("the debug switches, the trigger counter and the overlay call in a game build", () => {
  it("the diagnostics bodies leave a release bundle and stay in an agent bundle", () => {
    const release = bundle("screen+effects", "release");
    const agent = bundle("screen+effects", "agent");

    expect(agentOnlyEffectsMarkers.filter(marker => release.includes(`"${marker}"`))).toEqual([]);
    expect(agentOnlyEffectsMarkers.filter(marker => !agent.includes(`"${marker}"`))).toEqual([]);
  }, 60_000);

  it("a release bundle carries no ui:debug-trigger and no debug:overlay-failed marker; an agent bundle does", () => {
    const release = bundle("screen", "release");
    const agent = bundle("screen", "agent");

    expect(release).not.toContain("ui:debug-trigger");
    expect(release).not.toContain("debug:overlay-failed");
    expect(agent).toContain("ui:debug-trigger");
    expect(agent).toContain("debug:overlay-failed");
  }, 60_000);

  it("a release bundle carries no text of the ASTC fallback warning; an agent bundle does", () => {
    const release = bundle("screen", "release");
    const agent = bundle("screen", "agent");

    expect(release).not.toContain("assets:astc-fallback");
    expect(agent).toContain("assets:astc-fallback");
  }, 60_000);
});

describe("the telemetry of a debug build in a game build", () => {
  it("leaves a release bundle and stays in an agent bundle", () => {
    const release = bundle("screen", "release");
    const agent = bundle("screen", "agent");

    expect(telemetryMarkers.filter(marker => release.includes(marker))).toEqual([]);
    expect(telemetryMarkers.filter(marker => !agent.includes(marker))).toEqual([]);
  }, 60_000);
});

describe("the draw-call counter of the renderer in a game build", () => {
  it("leaves the bundle when the three flags are defined false, the pass counter of the encoder stays", () => {
    const code = bundle("screen", "release");

    expect(code).not.toContain(drawCallsMarker);
    expect(drawClasses.filter(name => name !== passClass && code.includes(name))).toEqual([]);
    expect(code).toContain(passClass);
  }, 60_000);

  it("stays in the bundle, with the three counting classes, when the dev page defines the flags true", () => {
    const code = bundle("screen", "dev");

    expect(code).toContain(drawCallsMarker);
    expect(drawClasses.filter(name => !code.includes(name))).toEqual([]);
  }, 60_000);

  it("stays in the bundle with AGENT true and DEV false, as a debug page has it", () => {
    const code = bundle("screen", "agent");

    expect(code).toContain(drawCallsMarker);
    expect(drawClasses.filter(name => !code.includes(name))).toEqual([]);
  }, 60_000);
});

/**
 * Builds one entry of the package the way `tsdown` builds `dist/`: ESM for node, every package
 * left as an import, so a package the entry reaches shows up by its name. The entry lives outside
 * the package and re-exports the source file, for the `sideEffects` reason of
 * `doors-build.test.ts`. Vitest runs on Node, so the build runs in a Bun child process.
 *
 * @param source - The entry file under `src/`, or a module of one.
 * @returns The built code.
 */
function packageBuild(
  source: "index.ts" | "assets.ts" | "testing.ts" | "testing/isolate.ts" | "visual.ts"
): string {
  const file = fileURLToPath(new URL(`../../src/${source}`, import.meta.url));
  const script = `
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { tmpdir } = await import("node:os");
    const dir = mkdtempSync(join(tmpdir(), "moku-package-"));
    const entry = join(dir, "entry.ts");
    await Bun.write(entry, ${JSON.stringify(`export * from ${JSON.stringify(file)};`)});
    const result = await Bun.build({ entrypoints: [entry], target: "node", format: "esm", packages: "external" });
    rmSync(dir, { recursive: true, force: true });
    if (!result.success) {
      console.error(result.logs.map(String).join(" "));
      process.exit(1);
    }
    process.stdout.write(await result.outputs[0].text());
  `;
  // eslint-disable-next-line sonarjs/no-os-command-from-path -- the Bun on PATH is the one the project scripts run.
  const run = spawnSync("bun", ["--eval", script], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024
  });

  if (run.status !== 0) throw new Error(`The Bun build failed.\n  ${run.stderr}.`);

  return run.stdout;
}

describe("the packages of the production packer in the package build", () => {
  it("are named nowhere in dist/index.mjs", () => {
    const code = packageBuild("index.ts");

    expect(code).toContain("createApp");
    expect(packerPackages.filter(name => code.includes(name))).toEqual([]);
  }, 60_000);

  it("are imported, not bundled, by dist/assets.mjs: the check above would see them", () => {
    const code = packageBuild("assets.ts");

    expect(code).toContain('from "maxrects-packer"');
    expect(code).toContain('import("sharp")');
  }, 60_000);
});

/**
 * The `node:` modules a built entry imports, statically or with `import()`.
 *
 * @param code - The built code.
 * @returns The module specifiers, such as `node:path`.
 */
function nodeImports(code: string): string[] {
  return [...code.matchAll(/(?:from|import\(?)\s*"(node:[^"]+)"/g)].map(match => match[1] ?? "");
}

/**
 * The names a built entry exports, read from its `export { … }` clauses.
 *
 * @param code - The built code.
 * @returns The exported names, sorted: `isolate`, `stub` and the rest.
 */
function exportedNames(code: string): string[] {
  return [...code.matchAll(/export\s*\{([^}]*)\}/g)]
    .flatMap(match => (match[1] ?? "").split(","))
    .map(item => item.trim().split(" as ").at(-1) ?? "")
    .filter(name => name !== "")
    .toSorted();
}

describe("the node modules of the testing and visual entries in the package build", () => {
  it("are imported nowhere by dist/testing.mjs: a browser test can import it", () => {
    const code = packageBuild("testing.ts");

    expect(exportedNames(code)).toEqual(
      expect.arrayContaining(["createHeadless", "fakeClock", "isolate", "stub"])
    );
    expect(nodeImports(code)).toEqual([]);
    // `isolate` reaches the root for `createApp` only: the screen set, and Pixi with it, stays out.
    expect(code).not.toContain("pixi.js");
  }, 60_000);

  it("are imported nowhere by the isolate module of the testing entry", () => {
    const code = packageBuild("testing/isolate.ts");

    expect(exportedNames(code)).toEqual(expect.arrayContaining(["isolate", "stub"]));
    expect(code).toContain("createApp");
    expect(nodeImports(code)).toEqual([]);
  }, 60_000);

  it("are imported by dist/visual.mjs: the check above would see them", () => {
    const code = packageBuild("visual.ts");

    expect(code).toContain("runVisualTests");
    expect(nodeImports(code)).toContain("node:path");
  }, 60_000);
});
