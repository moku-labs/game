import { defineConfig } from "vitest/config";
import base from "../../vitest.config";

// Spike-only config: the repo projects do not collect spikes/. Reuses the repo's aliases.
// `bun --bun vitest run -c spikes/p22-two-sizes/vitest.config.ts` for s2/s3;
// `node ./node_modules/vitest/vitest.mjs run -c spikes/p22-two-sizes/vitest.config.ts --project perf` for s4.
export default defineConfig({
  resolve: base.resolve,
  esbuild: { jsx: "automatic", jsxImportSource: "@moku-labs/game" },
  test: {
    root: new URL("../..", import.meta.url).pathname,
    testTimeout: 60_000,
    projects: [
      {
        extends: true,
        test: { name: "spike", include: ["spikes/p22-two-sizes/s[23]/**/*.test.{ts,tsx}"] }
      },
      {
        extends: true,
        test: {
          name: "perf",
          include: ["spikes/p22-two-sizes/s4/**/*.perf.ts"],
          pool: "forks",
          execArgv: ["--expose-gc", "--min-semi-space-size=256", "--max-semi-space-size=256"],
          fileParallelism: false,
          benchmark: { include: ["spikes/p22-two-sizes/s4/**/*.bench.ts"] }
        }
      }
    ]
  }
});
