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
