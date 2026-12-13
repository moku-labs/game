/**
 * @file `moku-game build --debug` in this process, over a stub asset scanner: the debug page and its editor, the link
 * keys of a debug build, the commit of a build and of a page, and the build number of a page. Split from
 * app-build.test.ts so that the two files run in parallel workers; the bundle runs `Bun.build` on a copy of the mini
 * game, so those cases need Bun.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { commitOf, definesOf } from "../../src/app/build";
import type { CliDeps } from "../../src/app/cli";
import { captureCommand } from "../../src/cli";
import { removeCopies } from "../integration/app-helpers";
import {
  build,
  game,
  homeOf,
  keyFiles,
  MANIFEST_ONLY,
  outputText,
  put,
  removeGameCopies,
  type Seen,
  unused,
  VERSION
} from "./app-build-helpers";

afterAll(removeGameCopies);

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
