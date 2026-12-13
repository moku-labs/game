/**
 * @file The seams of `moku-game build` in this process, for the build tests: a stub asset scanner, copies of the mini
 * game, and readers of what a build wrote. The build tests are split over two files so that Vitest runs them in
 * parallel workers: each of them bundles the mini game with `Bun.build`.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { CliDeps } from "../../src/app/cli";
import { runCommand } from "../../src/app/cli";
import { copyMiniGame, removeCopies } from "../integration/app-helpers";

/** What the stub seams saw. */
export type Seen = { info: string[]; warnings: string[]; errors: string[]; scans: string[][] };

/** The copies of the mini game the tests made: `removeGameCopies` removes them. */
const copies: string[] = [];

/**
 * Writes a file, making its folder first.
 *
 * @param file - The absolute path.
 * @param text - The text.
 */
export function put(file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

/**
 * Copies the mini game for one test.
 *
 * @returns The copy.
 */
export function game(): string {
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
export function homeOf(root: string): string {
  return path.join(root, "dist", "home");
}

/**
 * The key files of a test build's home.
 *
 * @param root - The game folder.
 * @returns The names; none when the store does not exist.
 */
export function keyFiles(root: string): string[] {
  const store = path.join(homeOf(root), ".moku", "link-keys");

  return existsSync(store) ? readdirSync(store).toSorted() : [];
}

/**
 * Every text of a built page.
 *
 * @param out - The output folder.
 * @returns The texts, joined.
 */
export function outputText(out: string): string {
  return readdirSync(out, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => readFileSync(path.join(entry.parentPath, entry.name), "utf8"))
    .join("\n");
}

/** The pack of a build that only needs a manifest. */
export const MANIFEST_ONLY: Readonly<Record<string, string>> = {
  "manifest.json": '{ "version": 2, "bundles": {} }\n'
};

/**
 * A seam the build must not use.
 *
 * @throws {Error} Always.
 */
export function unused(): never {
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
export async function build(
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

/** The version of the engine repo: a debug page of a copy names the engine `<version>+src`. */
export const VERSION = (
  JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as {
    version: string;
  }
).version;

/**
 * Removes the copies of the mini game the tests of a file made. Each build test file runs it after all its tests.
 */
export function removeGameCopies(): void {
  removeCopies(copies);
}
