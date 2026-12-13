/**
 * @file E21: a real `Bun.build` of a tiny entry with the options every page is built with (`PUBLIC_ENV` and
 * `definesOf`), run in a context with no `process`, as a browser has none: a `MOKU_PUBLIC_` variable reads its
 * literal value, an unset one reads `undefined`, and a private one reads `undefined` and leaves no trace.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import vm from "node:vm";
import { afterAll, describe, expect, it } from "vitest";
import { REPO } from "./app-helpers";

/** The value of the private variable: a page that carries it leaked the environment. */
const SECRET = "x-secret-e21-4b7d";

/** The folder of the entry, removed after the file. */
const folder = mkdtempSync(path.join(tmpdir(), "moku-public-env-"));

afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});

/**
 * Bundles a tiny entry in a Bun child with the page options, `MOKU_PUBLIC_FOO=bar` and `SECRET_BAR` set: the
 * child's environment is the one the build sees.
 *
 * @returns The bundled code.
 */
function bundle(): string {
  const entry = path.join(folder, "entry.ts");

  writeFileSync(
    entry,
    [
      "const env = process.env;",
      'const key = "SECRET_BAR";',
      "read.push(process.env.MOKU_PUBLIC_FOO, process.env.MOKU_PUBLIC_MISSING, process.env.SECRET_BAR, env[key]);",
      ""
    ].join("\n")
  );

  const script = `
    import { definesOf } from ${JSON.stringify(path.join(REPO, "src", "app", "build.ts"))};
    import { PUBLIC_ENV } from ${JSON.stringify(path.join(REPO, "src", "app", "generate.ts"))};
    const result = await Bun.build({
      entrypoints: [${JSON.stringify(entry)}],
      target: "browser",
      minify: true,
      env: PUBLIC_ENV,
      define: definesOf(undefined)
    });
    if (!result.success) {
      console.error(result.logs.map(String).join(" "));
      process.exit(1);
    }
    process.stdout.write(await result.outputs[0].text());
  `;
  const scriptFile = path.join(folder, "bundle.ts");

  writeFileSync(scriptFile, script);

  const env: NodeJS.ProcessEnv = { ...process.env, MOKU_PUBLIC_FOO: "bar", SECRET_BAR: SECRET };

  delete env.MOKU_PUBLIC_MISSING;

  // eslint-disable-next-line sonarjs/no-os-command-from-path -- the Bun on PATH is the one the project scripts run.
  const built = spawnSync("bun", [scriptFile], { encoding: "utf8", env });

  if (built.status !== 0) throw new Error(`The Bun build failed.\n  ${built.stderr}.`);

  return built.stdout;
}

describe("the environment of a page (E21)", () => {
  it("inlines MOKU_PUBLIC_FOO, reads an unset one and a private one as undefined, and carries no private value", () => {
    const code = bundle();
    const read: unknown[] = [];

    // A context without `process`, as the browser runs the page.
    vm.runInNewContext(code, { read });

    expect(read).toEqual(["bar", undefined, undefined, undefined]);
    expect(code).toContain('"bar"');
    expect(code).not.toContain(SECRET);
    expect(code).not.toContain("process");
  }, 60_000);
});

/**
 * Bundles a tiny entry that reads `MOKU_PUBLIC_COMMIT`, with the page options and a commit in the defines, in a Bun
 * child whose environment holds the given value, or none.
 *
 * @param fromEnv - The value of `MOKU_PUBLIC_COMMIT` in the child's environment; `undefined` leaves it unset.
 * @param dirtyFromEnv - The value of `MOKU_PUBLIC_DIRTY` in the child's environment; `undefined` leaves it unset.
 * @returns The bundled code.
 */
function bundleCommit(fromEnv: string | undefined, dirtyFromEnv?: string): string {
  const entry = path.join(folder, "commit-entry.ts");

  writeFileSync(
    entry,
    "read.push(process.env.MOKU_PUBLIC_COMMIT, process.env.MOKU_PUBLIC_DIRTY);\n"
  );

  const scriptFile = path.join(folder, "commit-bundle.ts");

  writeFileSync(
    scriptFile,
    `
    import { definesOf } from ${JSON.stringify(path.join(REPO, "src", "app", "build.ts"))};
    import { PUBLIC_ENV } from ${JSON.stringify(path.join(REPO, "src", "app", "generate.ts"))};
    const result = await Bun.build({
      entrypoints: [${JSON.stringify(entry)}],
      target: "browser",
      minify: true,
      env: PUBLIC_ENV,
      define: definesOf(undefined, undefined, false, { hash: "fromdefine", dirty: true })
    });
    if (!result.success) {
      console.error(result.logs.map(String).join(" "));
      process.exit(1);
    }
    process.stdout.write(await result.outputs[0].text());
  `
  );

  const env: NodeJS.ProcessEnv = { ...process.env };

  delete env.MOKU_PUBLIC_COMMIT;
  delete env.MOKU_PUBLIC_DIRTY;

  if (fromEnv !== undefined) env.MOKU_PUBLIC_COMMIT = fromEnv;
  if (dirtyFromEnv !== undefined) env.MOKU_PUBLIC_DIRTY = dirtyFromEnv;

  // eslint-disable-next-line sonarjs/no-os-command-from-path -- the Bun on PATH is the one the project scripts run.
  const built = spawnSync("bun", [scriptFile], { encoding: "utf8", env });

  if (built.status !== 0) throw new Error(`The Bun build failed.\n  ${built.stderr}.`);

  return built.stdout;
}

describe("the commit of a page and the environment", () => {
  // Bug: the define of the build overrides what the game's own .env or CI set, so a release cannot name its own build.
  it("a MOKU_PUBLIC_COMMIT in the environment wins over the define of the read commit, per variable", () => {
    const read: unknown[] = [];

    vm.runInNewContext(bundleCommit("fromenv"), { read });

    expect(read).toEqual(["fromenv", "1"]);
  }, 60_000);

  // Bug: the define never reaches a page when the environment has nothing to say.
  it("without one the define of the read commit is what the page reads", () => {
    const read: unknown[] = [];

    vm.runInNewContext(bundleCommit(undefined), { read });

    expect(read).toEqual(["fromdefine", "1"]);
  }, 60_000);

  // Bug: only the commit is checked against the environment, so a MOKU_PUBLIC_DIRTY set there could lose to the define.
  it("a MOKU_PUBLIC_DIRTY in the environment wins over the define of the dirty flag, per variable", () => {
    const read: unknown[] = [];

    vm.runInNewContext(bundleCommit(undefined, "0"), { read });

    expect(read).toEqual(["fromdefine", "0"]);
  }, 60_000);
});

/**
 * Bundles a tiny entry that reads `MOKU_PUBLIC_BUILD_NUMBER`, with the page options and `buildNumber: 12` in the
 * defines, in a Bun child whose environment holds the given value, or none.
 *
 * @param fromEnv - The value of `MOKU_PUBLIC_BUILD_NUMBER` in the child's environment; `undefined` leaves it unset.
 * @returns The bundled code.
 */
function bundleBuildNumber(fromEnv: string | undefined): string {
  const entry = path.join(folder, "number-entry.ts");

  writeFileSync(entry, "read.push(process.env.MOKU_PUBLIC_BUILD_NUMBER);\n");

  const scriptFile = path.join(folder, "number-bundle.ts");

  writeFileSync(
    scriptFile,
    `
    import { definesOf } from ${JSON.stringify(path.join(REPO, "src", "app", "build.ts"))};
    import { PUBLIC_ENV } from ${JSON.stringify(path.join(REPO, "src", "app", "generate.ts"))};
    const result = await Bun.build({
      entrypoints: [${JSON.stringify(entry)}],
      target: "browser",
      minify: true,
      env: PUBLIC_ENV,
      define: definesOf(undefined, undefined, false, undefined, 12)
    });
    if (!result.success) {
      console.error(result.logs.map(String).join(" "));
      process.exit(1);
    }
    process.stdout.write(await result.outputs[0].text());
  `
  );

  const env: NodeJS.ProcessEnv = { ...process.env };

  delete env.MOKU_PUBLIC_BUILD_NUMBER;

  if (fromEnv !== undefined) env.MOKU_PUBLIC_BUILD_NUMBER = fromEnv;

  // eslint-disable-next-line sonarjs/no-os-command-from-path -- the Bun on PATH is the one the project scripts run.
  const built = spawnSync("bun", [scriptFile], { encoding: "utf8", env });

  if (built.status !== 0) throw new Error(`The Bun build failed.\n  ${built.stderr}.`);

  return built.stdout;
}

describe("the build number of a page and the environment", () => {
  // Bug: the define overrides the person's own MOKU_PUBLIC_BUILD_NUMBER (.env, CI).
  it("a MOKU_PUBLIC_BUILD_NUMBER in the environment wins over the define of the build number", () => {
    const read: unknown[] = [];

    vm.runInNewContext(bundleBuildNumber("99"), { read });

    expect(read).toEqual(["99"]);
  }, 60_000);

  // Bug: the define never reaches a page when the environment has nothing to say.
  it("without one the define of the build number is what the page reads", () => {
    const read: unknown[] = [];

    vm.runInNewContext(bundleBuildNumber(undefined), { read });

    expect(read).toEqual(["12"]);
  }, 60_000);
});
