import type { Alias } from "vite";
import { defineConfig } from "vitest/config";

/** The episodes fixture game, absolute, ending in `/`: the only importer of the aliases below. */
const EPISODES_GAME = new URL("tests/fixtures/episodes-game/", import.meta.url).pathname;

/**
 * An alias of the episodes fixture game: it applies only when the importer lies under
 * `tests/fixtures/episodes-game/`. For any other importer the resolver answers nothing, and the
 * import resolves as if the entry did not exist, so no game prefix reaches the engine's sources.
 *
 * @param find - The alias pattern.
 * @param replacement - The target inside the fixture, with `$1` for the captured rest.
 * @returns The alias entry.
 */
function episodesAlias(find: RegExp, replacement: string): Alias {
  return {
    find,
    replacement: `${EPISODES_GAME}${replacement}`,
    customResolver: {
      resolveId(id, importer) {
        if (importer?.startsWith(EPISODES_GAME) !== true) return;

        return this.resolve(id, importer, { skipSelf: true });
      }
    }
  };
}

export default defineConfig({
  // The mini game in tests/fixtures imports the engine by its package name, as a real game does.
  // The name must resolve to the source, not to a built dist.
  resolve: {
    alias: [
      {
        find: "@moku-labs/game/testing",
        replacement: new URL("src/testing.ts", import.meta.url).pathname
      },
      {
        find: "@moku-labs/game/inspect",
        replacement: new URL("src/inspect.ts", import.meta.url).pathname
      },
      {
        find: "@moku-labs/game/control",
        replacement: new URL("src/control.ts", import.meta.url).pathname
      },
      {
        find: "@moku-labs/game/hot",
        replacement: new URL("src/hot.ts", import.meta.url).pathname
      },
      {
        find: "@moku-labs/game/lint",
        replacement: new URL("src/lint.ts", import.meta.url).pathname
      },
      {
        find: "@moku-labs/game/project",
        replacement: new URL("src/project.ts", import.meta.url).pathname
      },
      {
        find: "@moku-labs/game/jsx-dev-runtime",
        replacement: new URL("src/jsx-dev-runtime.ts", import.meta.url).pathname
      },
      {
        find: "@moku-labs/game/jsx-runtime",
        replacement: new URL("src/jsx-runtime.ts", import.meta.url).pathname
      },
      {
        find: "@moku-labs/game/visual",
        replacement: new URL("src/visual.ts", import.meta.url).pathname
      },
      {
        find: "@moku-labs/game/app/page",
        replacement: new URL("src/app/page.ts", import.meta.url).pathname
      },
      {
        find: "@moku-labs/game/app/system",
        replacement: new URL("src/app/system.ts", import.meta.url).pathname
      },
      {
        find: "@moku-labs/game/app",
        replacement: new URL("src/app.ts", import.meta.url).pathname
      },
      {
        find: "@moku-labs/game/cli",
        replacement: new URL("src/cli.ts", import.meta.url).pathname
      },
      { find: "@moku-labs/game", replacement: new URL("src/index.ts", import.meta.url).pathname },
      // The aliases of the episodes fixture game, as its own tsconfig.json declares them. It is
      // their only importer: a file outside tests/fixtures/episodes-game/ never gets them.
      episodesAlias(/^@core\/(.*)$/, "core/$1"),
      episodesAlias(/^@features$/, "features/index.ts"),
      episodesAlias(/^@features\/(.*)$/, "features/$1/index.ts"),
      episodesAlias(/^@generated\/(.*)$/, "generated/$1")
    ]
  },
  test: {
    // The engine logs every warning of a test app through ctx.log. A passed test keeps them to
    // itself; a failed one prints them beside its error.
    silent: "passed-only",
    // A hang still fails; a slow machine does not. With several sessions testing at once (load average 100–300) the 5 s
    // default timed out 53 tests in one full run, each of them green alone in 0.5–4 s.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    projects: [
      {
        // An inline project inherits the root config only with `extends: true`.
        extends: true,
        test: {
          name: "unit",
          include: [
            "tests/unit/**/*.test.{ts,tsx}",
            "src/plugins/**/__tests__/unit/**/*.test.{ts,tsx}",
            "src/purchases/**/__tests__/unit/**/*.test.ts"
          ]
        }
      },
      {
        extends: true,
        test: {
          name: "integration",
          include: [
            "tests/integration/**/*.test.{ts,tsx}",
            "src/plugins/**/__tests__/integration/**/*.test.{ts,tsx}",
            "bench/filters/__tests__/**/*.test.ts"
          ]
        }
      },
      {
        // Heap bytes per call (`*.perf.ts`, asserted against budgets) and time per call
        // (`*.bench.ts`, reported only). Node only: `alloc` needs an exposed gc, and a 256 MB young
        // generation keeps a scavenge out of a measured window. One file at a time, so another
        // file's work never lands in a window.
        extends: true,
        test: {
          name: "perf",
          include: ["src/plugins/**/__tests__/perf/**/*.perf.ts", "tests/perf/**/*.perf.ts"],
          // The cold files run in the `perf-cold` project below, unoptimized.
          exclude: ["**/node_modules/**", "**/*.cold.perf.ts"],
          pool: "forks",
          // `--retain-maps-for-n-gc`: the full GC before each window let V8 drop the maps the optimized code of the
          // measured function embeds (no instance of them lives between windows), so that code was thrown away
          // ("embedded weak objects cleared") and some windows ran unoptimized, ~600 B a call more: alloc threw
          // "a GC inside the window" on CI (ui resolve.perf, PRs #268, #270, #271). Kept maps keep the code.
          execArgv: [
            "--expose-gc",
            "--min-semi-space-size=256",
            "--max-semi-space-size=256",
            "--retain-maps-for-n-gc=1000"
          ],
          fileParallelism: false,
          // Alloc measures three windows after a long warm-up; one renderer perf test hit the 5 s default once.
          testTimeout: 60_000,
          benchmark: {
            include: ["src/plugins/**/__tests__/perf/**/*.bench.ts", "tests/perf/**/*.bench.ts"]
          }
        }
      },
      {
        // The same bytes per call, measured while V8 runs the code in the interpreter and the baseline tier
        // (`--max-opt=1`: nothing optimizes), as a phone runs engine code in its first seconds. `allocCold`
        // throws without that flag. Same one-file-at-a-time rule as `perf`.
        extends: true,
        test: {
          name: "perf-cold",
          include: [
            "src/plugins/**/__tests__/perf/**/*.cold.perf.ts",
            "tests/perf/**/*.cold.perf.ts"
          ],
          pool: "forks",
          execArgv: [
            "--expose-gc",
            "--max-opt=1",
            "--min-semi-space-size=256",
            "--max-semi-space-size=256",
            "--retain-maps-for-n-gc=1000"
          ],
          fileParallelism: false,
          testTimeout: 60_000
        }
      }
    ],
    coverage: {
      provider: "istanbul",
      include: ["src/**/*.ts", "src/**/*.tsx"],
      exclude: [
        "src/**/types.ts",
        "src/**/types/**",
        "src/**/__tests__/**",
        // The bundled Worker of the pipeline runner, a string written by scripts/build-pipelines-worker.ts (F258).
        "src/plugins/renderer/pipelines/worker-source.generated.ts"
      ],
      reporter: ["text", "lcov"],
      thresholds: { lines: 90, functions: 90, branches: 90, statements: 90 }
    }
  }
});
