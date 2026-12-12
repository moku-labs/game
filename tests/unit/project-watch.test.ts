import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  utimesSync,
  watch,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openProject } from "../../src/project";
import { diffIndexes } from "../../src/project/change";
import { openSession, reindexPath, serialize, syncWithDisk } from "../../src/project/session";
import type { ProjectChange, ProjectIndex } from "../../src/project/types";
import { createBatcher, createHub, type WatchFunction, watchTree } from "../../src/project/watch";

// ---------------------------------------------------------------------------
// Unit test: how the index follows the disk. The batch walk runs directly, no
// OS events: the test edits the files of a temp game and calls the walk. The
// watcher and the debounce run against a fake fs.watch and fake timers; the
// real-watcher tests wait in windows scaled by PROJECT_TIMING_SLACK (1 by
// default, more on a slow box).
// ---------------------------------------------------------------------------

/** How much longer a slow box may take: every real-watcher window is multiplied by it. */
const TIMING_SLACK = Number(process.env.PROJECT_TIMING_SLACK ?? 1);

/**
 * How long a real-watcher test waits for its batch before it fails. On a loaded Mac the events of
 * fs.watch reach the process seconds late (a full run once saw 10 s for two batches), so only a
 * watcher that never reports fails at this ceiling; a passing test waits no longer for it.
 */
const WAIT_MS = 60_000 * TIMING_SLACK;

/** A backstop period no test reaches: the hub walks only when the platform reports an event. */
const NO_BACKSTOP_MS = 10 * 60 * 1000;

/** The kit of the tiny game. */
const KIT = `import { defineGame } from "@moku-labs/game";

export const { defineNode, defineFlow, defineScene } = defineGame<{ player: object }>();
`;

/** A node file. */
const TOAST = `import { defineNode } from "../kit";

export const toast = defineNode({ outcomes: {} });
`;

/** The flow that names the node through `../nodes/toast`. */
const BOARD = `import { defineFlow } from "../kit";
import { toast } from "../nodes/toast";

export const boardFlow = defineFlow("board", { nodes: { toast }, start: "toast", edges: {} });
`;

/** A scene file. */
const HOME = `import { defineScene } from "../kit";

export const homeScene = defineScene("home", {});
`;

/** The temp folders of this file, removed after each test. */
const made: string[] = [];

/**
 * Write a tiny game into a fresh temp folder.
 *
 * @returns The game root.
 */
function writeGame(): string {
  const root = mkdtempSync(path.join(tmpdir(), "moku-project-watch-"));

  made.push(root);
  put(root, "kit.ts", KIT);
  put(root, "nodes/toast.ts", TOAST);
  put(root, "flows/board.ts", BOARD);
  put(root, "features/home.ts", HOME);

  return root;
}

/**
 * Write one file of a game, making its folder first.
 *
 * @param root - The game root.
 * @param file - The root-relative path.
 * @param text - The contents.
 */
function put(root: string, file: string, text: string): void {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), text);
}

/**
 * An index with one anchor per key, for the diff.
 *
 * @param symbols - Key to the paths that define it.
 * @returns The index.
 */
function indexOf(symbols: Record<string, string[]>): ProjectIndex {
  return {
    schemaVersion: 1,
    revision: "r",
    symbols: Object.fromEntries(
      Object.entries(symbols).map(([key, paths]) => [
        key,
        { def: paths.map(file => ({ path: file })) }
      ])
    ),
    files: {},
    unresolved: []
  };
}

/** One watcher of the fake fs.watch: its listener, its error listener, and whether it was closed. */
type FakeWatcher = {
  listener: (event: string, file: string | null) => void;
  onError?: (error: Error) => void;
  closed: boolean;
};

/**
 * A fake fs.watch: records each watcher and lets the test fire its events.
 *
 * @param recursive - Whether the fake platform watches recursively.
 * @returns The watchers by folder, and the watch function.
 */
function fakeWatch(recursive: boolean): {
  watchers: Map<string, FakeWatcher>;
  watchFunction: WatchFunction;
} {
  const watchers = new Map<string, FakeWatcher>();
  const watchFunction: WatchFunction = (folder, options, listener) => {
    if (options.recursive && !recursive) throw new Error("ERR_FEATURE_UNAVAILABLE_ON_PLATFORM");

    const entry: FakeWatcher = { listener, closed: false };

    watchers.set(folder, entry);

    return {
      close: () => {
        entry.closed = true;
      },
      on: (_event, onError) => {
        entry.onError = onError;
        return entry;
      }
    };
  };

  return { watchers, watchFunction };
}

afterEach(() => {
  vi.useRealTimers();
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("the batch walk", () => {
  it("finds nothing when nothing changed, and nothing for a save with the same bytes", async () => {
    const root = writeGame();
    const session = await openSession({ root });
    const later = new Date(Date.now() + 5000);

    expect(await syncWithDisk(session)).toBeUndefined();

    put(root, "nodes/toast.ts", TOAST);
    utimesSync(path.join(root, "nodes/toast.ts"), later, later);

    expect(await syncWithDisk(session)).toBeUndefined();
  });

  it("re-reads an edited file and reports the new revision", async () => {
    const root = writeGame();
    const session = await openSession({ root });
    const before = session.index.revision;

    put(root, "features/home.ts", `// moved down\n${HOME}`);

    const change = await syncWithDisk(session);

    expect(change).toEqual({
      revision: session.index.revision,
      files: ["features/home.ts"],
      moved: [],
      removed: []
    });
    expect(change?.revision).not.toBe(before);
  });

  it("reports a node file moved to another folder as a move, and a deleted file as removed keys", async () => {
    const root = writeGame();
    const session = await openSession({ root });

    mkdirSync(path.join(root, "nodes/board"));
    renameSync(path.join(root, "nodes/toast.ts"), path.join(root, "nodes/board/toast.ts"));
    put(root, "nodes/board/toast.ts", TOAST.replace("../kit", "../../kit"));
    put(root, "flows/board.ts", BOARD.replace("../nodes/toast", "../nodes/board/toast"));
    rmSync(path.join(root, "features/home.ts"));

    expect(await syncWithDisk(session)).toEqual({
      revision: session.index.revision,
      files: ["features/home.ts", "flows/board.ts", "nodes/board/toast.ts", "nodes/toast.ts"],
      moved: [{ key: "node:board/toast", from: "nodes/toast.ts", to: "nodes/board/toast.ts" }],
      removed: ["scene:home"]
    });
  });

  it("reports a new file and keeps the entries of a file that breaks", async () => {
    const root = writeGame();
    const session = await openSession({ root });

    put(root, "features/board.ts", HOME.replaceAll("home", "board"));
    put(root, "features/home.ts", HOME.replace("{});", "{;"));

    const change = await syncWithDisk(session);

    expect(change?.files).toEqual(["features/board.ts", "features/home.ts"]);
    expect(session.index.symbols["scene:board"]).toBeDefined();
    expect(session.index.symbols["scene:home"]).toBeDefined();
    expect(session.index.files["features/home.ts"]?.state).toBe("broken");
  });
});

/** A scene file that reaches the kit through the alias `@kit`. */
const ALIASED = `import { defineScene } from "@kit";

export const aliasScene = defineScene("alias", {});
`;

/** A tsconfig that maps `@kit` to the kit of the tiny game. */
const TSCONFIG = JSON.stringify({ compilerOptions: { paths: { "@kit": ["./kit.ts"] } } });

/**
 * Move the time stamps of a file a few seconds ahead, so a rewrite with the same size and the
 * same second still moves its stamp.
 *
 * @param root - The game root.
 * @param file - The root-relative path.
 * @param seconds - How far ahead.
 */
function touch(root: string, file: string, seconds: number): void {
  const later = new Date(Date.now() + seconds * 1000);

  utimesSync(path.join(root, file), later, later);
}

describe("the batch walk and the tsconfig", () => {
  it("reads a tsconfig that appears, ignores the same bytes, and drops the aliases of a deleted one", async () => {
    const root = writeGame();

    put(root, "features/alias.ts", ALIASED);

    const session = await openSession({ root });

    expect(session.index.symbols["scene:alias"]).toBeUndefined();

    put(root, "tsconfig.json", TSCONFIG);

    expect(await syncWithDisk(session)).toEqual({
      revision: session.index.revision,
      files: ["tsconfig.json"],
      moved: [],
      removed: []
    });
    expect(session.index.symbols["scene:alias"]?.def).toEqual([
      { path: "features/alias.ts", binding: "aliasScene" }
    ]);
    expect(session.index.tsconfig).toBe("tsconfig.json");

    put(root, "tsconfig.json", TSCONFIG);
    touch(root, "tsconfig.json", 5);

    expect(await syncWithDisk(session)).toBeUndefined();

    rmSync(path.join(root, "tsconfig.json"));

    expect(await syncWithDisk(session)).toMatchObject({
      files: ["tsconfig.json"],
      removed: ["scene:alias"]
    });
    expect(session.index.tsconfig).toBeUndefined();
  });

  it("rebuilds when a file the tsconfig extends changes its paths, and not for a comment", async () => {
    const root = writeGame();

    put(root, "features/alias.ts", ALIASED);
    put(root, "tsconfig.json", JSON.stringify({ extends: "./tsconfig.base.json" }));
    put(root, "tsconfig.base.json", TSCONFIG);

    const session = await openSession({ root });

    expect(session.index.symbols["scene:alias"]).toBeDefined();

    put(
      root,
      "tsconfig.json",
      `// the game\n${JSON.stringify({ extends: "./tsconfig.base.json" })}`
    );

    expect(await syncWithDisk(session)).toBeUndefined();

    put(root, "tsconfig.base.json", TSCONFIG.replace("./kit.ts", "./lib/kit.ts"));

    expect(await syncWithDisk(session)).toMatchObject({
      files: ["tsconfig.json"],
      removed: ["scene:alias"]
    });
  });

  it("reads the paths a base file without them gains later: the base is stamped from the start", async () => {
    const root = writeGame();

    put(root, "features/alias.ts", ALIASED);
    put(root, "tsconfig.json", JSON.stringify({ extends: "./tsconfig.base.json" }));
    put(root, "tsconfig.base.json", JSON.stringify({ compilerOptions: { strict: true } }));

    const session = await openSession({ root });

    expect([...session.configStamps.keys()]).toEqual(["tsconfig.json", "tsconfig.base.json"]);
    expect(session.index.tsconfig).toBeUndefined();
    expect(await syncWithDisk(session)).toBeUndefined();

    put(root, "tsconfig.base.json", TSCONFIG);

    expect(await syncWithDisk(session)).toEqual({
      revision: session.index.revision,
      files: ["tsconfig.json"],
      moved: [],
      removed: []
    });
    expect(session.index.symbols["scene:alias"]?.def).toEqual([
      { path: "features/alias.ts", binding: "aliasScene" }
    ]);
    expect(session.index.tsconfig).toBe("tsconfig.json");
  });

  it("changes nothing for a tsconfig without paths that appears", async () => {
    const root = writeGame();
    const session = await openSession({ root });

    put(root, "tsconfig.json", JSON.stringify({ compilerOptions: { strict: true } }));

    expect(await syncWithDisk(session)).toBeUndefined();
    expect(session.index.tsconfig).toBeUndefined();
  });

  it("keeps the last good aliases while the tsconfig does not parse, and still reads the sources", async () => {
    const root = writeGame();

    put(root, "features/alias.ts", ALIASED);
    put(root, "tsconfig.json", TSCONFIG);

    const session = await openSession({ root });

    put(root, "tsconfig.json", TSCONFIG.slice(0, -1));
    put(root, "features/home.ts", `// moved down\n${HOME}`);

    const change = await syncWithDisk(session);

    expect(change?.files).toEqual(["features/home.ts"]);
    expect(session.index.symbols["scene:alias"]).toBeDefined();
    expect(await syncWithDisk(session)).toBeUndefined();

    put(root, "tsconfig.json", TSCONFIG.replace("@kit", "@engine"));

    expect(await syncWithDisk(session)).toMatchObject({
      files: ["tsconfig.json"],
      removed: ["scene:alias"]
    });
  });

  it("re-reads the tsconfig on reindexPath and rebuilds only when the aliases changed", async () => {
    const root = writeGame();

    put(root, "features/alias.ts", ALIASED);

    const session = await openSession({ root });

    put(root, "tsconfig.json", TSCONFIG);

    const index = await reindexPath(session, "tsconfig.json");

    expect(index.symbols["scene:alias"]).toBeDefined();
    expect(index.tsconfig).toBe("tsconfig.json");
    expect(await reindexPath(session, "tsconfig.json")).toBe(index);
    expect(await syncWithDisk(session)).toBeUndefined();
  });

  it("reads the tsconfig the options name, and the editor's changed() reaches it", async () => {
    const root = writeGame();

    put(root, "features/alias.ts", ALIASED);
    put(root, "tsconfig.json", TSCONFIG.replace("@kit", "@other"));

    const project = await openProject({ root, tsconfig: "tsconfig.game.json" });

    expect(project.index.symbols["scene:alias"]).toBeUndefined();

    put(root, "tsconfig.game.json", TSCONFIG);

    const index = await project.changed("tsconfig.game.json");

    expect(index.tsconfig).toBe("tsconfig.game.json");
    expect(index.symbols["scene:alias"]).toBeDefined();
    expect(await project.changed("tsconfig.json")).toBe(index);
    project.close();
  });

  it("refuses a tsconfig that does not parse or leaves the root when the project opens", async () => {
    const root = writeGame();

    put(root, "tsconfig.json", "{");

    await expect(openSession({ root })).rejects.toThrow(
      "[game] The tsconfig \"tsconfig.json\" does not parse: tsconfig.json:1:2 '}' expected."
    );
    await expect(openSession({ root, tsconfig: "../tsconfig.json" })).rejects.toThrow(
      'The path "../tsconfig.json" leaves the project root'
    );
  });
});

/** A door with nothing in it. */
const DOOR = "export {};\n";

/** The door of `episodes` that imports the code-only folder `tools` and lists it. */
const LISTING_DOOR = `import { toolsFeature } from "./tools";

export const episodesFeature = { features: [toolsFeature] };
`;

describe("the batch walk and the features", () => {
  it("records each feature's folder, and the parent of a sub-feature", async () => {
    const root = writeGame();

    put(root, "features/episodes/index.ts", DOOR);
    put(root, "features/episodes/ep01/index.ts", DOOR);
    put(root, "features/episodes/ep01/strings/en.json", "{}\n");

    const session = await openSession({ root });

    expect(session.index.features).toStrictEqual({
      episodes: { dir: "features/episodes" },
      ep01: { dir: "features/episodes/ep01", parent: "episodes" }
    });
  });

  it("a folder that becomes a sub-feature with no indexed file changing rebuilds: new revision, change.features names it, change.files is empty", async () => {
    const root = writeGame();

    put(root, "features/episodes/index.ts", DOOR);
    put(root, "features/episodes/ep03/index.ts", DOOR);

    const session = await openSession({ root });
    const before = session.index.revision;

    put(root, "features/episodes/ep03/strings/en.json", "{}\n");

    expect(await syncWithDisk(session)).toEqual({
      revision: session.index.revision,
      files: [],
      moved: [],
      removed: [],
      features: ["ep03"]
    });
    expect(session.index.revision).not.toBe(before);
    expect(await syncWithDisk(session)).toBeUndefined();
  });

  it("a name clash keeps the last good features and adds one unresolved item with the message", async () => {
    const root = writeGame();

    put(root, "features/episodes/index.ts", DOOR);
    put(root, "features/episodes/ep01/index.ts", DOOR);
    put(root, "features/episodes/ep01/strings/en.json", "{}\n");

    const session = await openSession({ root });
    const good = session.index.features;

    mkdirSync(path.join(root, "features/ep01"));

    const change = await syncWithDisk(session);

    expect(change?.files).toEqual([]);
    expect(session.index.features).toEqual(good);
    expect(session.index.unresolved).toEqual([
      {
        path: "features",
        reason: expect.stringContaining('the feature name "ep01" is taken by two folders')
      }
    ]);
    expect(await syncWithDisk(session)).toBeUndefined();

    rmSync(path.join(root, "features/ep01"), { recursive: true });

    expect(await syncWithDisk(session)).toBeDefined();
    expect(session.index.unresolved).toEqual([]);
  });

  it("changed(path) re-reads the features: a new door next to strings/ shows up at once", async () => {
    const root = writeGame();

    put(root, "features/episodes/index.ts", DOOR);
    put(root, "features/episodes/ep02/strings/en.json", "{}\n");

    const session = await openSession({ root });

    expect(session.index.features?.ep02).toBeUndefined();

    put(root, "features/episodes/ep02/index.ts", DOOR);

    const index = await reindexPath(session, "features/episodes/ep02/index.ts");

    expect(index.features?.ep02).toEqual({ dir: "features/episodes/ep02", parent: "episodes" });

    // A path that is no indexed file re-reads them too.
    rmSync(path.join(root, "features/episodes/ep02/strings"), { recursive: true });

    const after = await reindexPath(session, "features/episodes/ep02/strings");

    expect(after.features?.ep02).toBeUndefined();
  });

  it("a code-only folder enters features when the parent's door lists it, and leaves when the listing is removed: change.features names it", async () => {
    const root = writeGame();

    put(root, "features/episodes/index.ts", DOOR);
    put(root, "features/episodes/tools/index.ts", "export const toolsFeature = {};\n");

    const session = await openSession({ root });

    expect(session.index.features?.tools).toBeUndefined();

    put(root, "features/episodes/index.ts", LISTING_DOOR);

    expect(await syncWithDisk(session)).toMatchObject({
      files: ["features/episodes/index.ts"],
      features: ["tools"]
    });
    expect(session.index.features?.tools).toEqual({
      dir: "features/episodes/tools",
      parent: "episodes"
    });

    put(root, "features/episodes/index.ts", `// no listing\n${DOOR}`);

    const unlisted = await syncWithDisk(session);

    expect(unlisted?.features).toEqual(["tools"]);
    expect(session.index.features?.tools).toBeUndefined();
  });
});

describe("diffIndexes", () => {
  it("names the features added, removed, or moved to another folder or parent, sorted, and none when the tables agree", () => {
    const before: ProjectIndex = {
      ...indexOf({}),
      features: {
        home: { dir: "features/home" },
        ep01: { dir: "features/episodes/ep01", parent: "episodes" },
        ep02: { dir: "features/episodes/ep02", parent: "episodes" },
        gone: { dir: "features/gone" }
      }
    };
    const after: ProjectIndex = {
      ...indexOf({}),
      features: {
        home: { dir: "features/home" },
        ep01: { dir: "features/season/ep01", parent: "episodes" },
        ep02: { dir: "features/episodes/ep02", parent: "season" },
        added: { dir: "features/added" }
      }
    };

    expect(diffIndexes(before, after, []).features).toEqual(["added", "ep01", "ep02", "gone"]);
    expect("features" in diffIndexes(before, before, [])).toBe(false);
    expect("features" in diffIndexes(indexOf({}), indexOf({}), [])).toBe(false);
  });

  it("pairs the files a key left with the files it arrived in", () => {
    const before = indexOf({
      "jsx:row": ["a.tsx", "b.tsx"],
      "jsx:cell": ["a.tsx", "b.tsx"],
      "scene:home": ["home.ts"],
      "flow:x": ["x.ts"]
    });
    const after = indexOf({
      "jsx:row": ["b.tsx", "c.tsx"],
      "jsx:cell": ["c.tsx"],
      "scene:home": ["home.ts", "again.ts"]
    });
    const change: ProjectChange = diffIndexes(before, { ...after, revision: "s" }, [
      "x.ts",
      "a.tsx"
    ]);

    expect(change).toEqual({
      revision: "s",
      files: ["a.tsx", "x.ts"],
      moved: [
        { key: "jsx:row", from: "a.tsx", to: "c.tsx" },
        { key: "jsx:cell", from: "a.tsx", to: "c.tsx" }
      ],
      removed: ["flow:x"]
    });
  });
});

describe("watchTree", () => {
  it("watches the root recursively and ignores events in skipped folders", () => {
    const { watchers, watchFunction } = fakeWatch(true);
    const onEvent = vi.fn();
    const tree = watchTree("/game", onEvent, watchFunction);

    tree.rearm(["", "nodes"]);
    watchers.get("/game")?.listener("rename", "nodes/merge.ts");
    watchers.get("/game")?.listener("rename", "node_modules/pkg/index.ts");
    // eslint-disable-next-line unicorn/no-null -- fs.watch passes null when the platform names no file
    watchers.get("/game")?.listener("change", null);

    expect([...watchers.keys()]).toEqual(["/game"]);
    expect(onEvent).toHaveBeenCalledTimes(2);

    tree.close();

    expect(watchers.get("/game")?.closed).toBe(true);
  });

  it("falls back to one watcher per folder, re-armed on every walk", () => {
    const { watchers, watchFunction } = fakeWatch(false);
    const onEvent = vi.fn();
    const tree = watchTree("/game", onEvent, watchFunction);

    tree.rearm(["", "nodes", "flows"]);

    expect([...watchers.keys()]).toEqual(["/game", "/game/nodes", "/game/flows"]);

    tree.rearm(["", "flows", "features"]);
    watchers.get("/game/features")?.listener("rename", "home.ts");

    expect(watchers.get("/game/nodes")?.closed).toBe(true);
    expect(watchers.get("/game/flows")?.closed).toBe(false);
    expect(onEvent).toHaveBeenCalledTimes(1);

    tree.close();

    expect([...watchers.values()].every(entry => entry.closed)).toBe(true);
  });

  it("re-arms a folder whose watcher errored on the next walk", () => {
    const { watchers, watchFunction } = fakeWatch(false);
    const onEvent = vi.fn();
    const tree = watchTree("/game", onEvent, watchFunction);

    tree.rearm(["", "nodes"]);

    const failed = watchers.get("/game/nodes");

    failed?.onError?.(new Error("EPERM"));

    // The error itself pokes the walk: no wait for the backstop.
    expect(onEvent).toHaveBeenCalledTimes(1);

    tree.rearm(["", "nodes"]);

    const again = watchers.get("/game/nodes");

    again?.listener("rename", "merge.ts");

    expect(failed?.closed).toBe(true);
    expect(again).not.toBe(failed);
    expect(again?.closed).toBe(false);
    expect(onEvent).toHaveBeenCalledTimes(2);

    tree.close();
  });
});

describe("createBatcher", () => {
  it("runs once after a quiet period, however many events came", async () => {
    vi.useFakeTimers();

    const run = vi.fn(() => Promise.resolve());
    const batcher = createBatcher(75, run);

    batcher.poke();
    await vi.advanceTimersByTimeAsync(50);
    batcher.poke();
    await vi.advanceTimersByTimeAsync(50);

    expect(run).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(30);

    expect(run).toHaveBeenCalledTimes(1);
  });

  it("runs a batch during an endless burst once the longest wait is over", async () => {
    vi.useFakeTimers();

    const run = vi.fn(() => Promise.resolve());
    const batcher = createBatcher(75, run);

    for (let tick = 0; tick < 30; tick += 1) {
      batcher.poke();
      await vi.advanceTimersByTimeAsync(50);
    }

    expect(run).toHaveBeenCalledTimes(1);
    batcher.cancel();
  });

  it("queues one more batch for events that came while a batch ran", async () => {
    vi.useFakeTimers();

    const releases: (() => void)[] = [];
    const run = vi.fn(
      () =>
        new Promise<void>(resolve => {
          releases.push(resolve);
        })
    );
    const batcher = createBatcher(10, run);

    batcher.poke();
    await vi.advanceTimersByTimeAsync(10);
    batcher.poke();
    await vi.advanceTimersByTimeAsync(10);

    expect(run).toHaveBeenCalledTimes(1);

    releases.shift()?.();
    await vi.advanceTimersByTimeAsync(10);

    expect(run).toHaveBeenCalledTimes(2);

    releases.shift()?.();
    batcher.cancel();
  });
});

describe("createHub", () => {
  it("finds a write the platform watcher never reported: a walk at start, then the backstop", async () => {
    const root = writeGame();
    const session = await openSession({ root });
    const silent: WatchFunction = () => ({ close: () => root, on: () => root });
    const hub = createHub(session, 10, silent, 100);
    const listener = vi.fn();

    put(root, "features/home.ts", `// before watch\n${HOME}`);
    hub.add(listener);

    await vi.waitFor(() => expect(listener).toHaveBeenCalledTimes(1), { timeout: WAIT_MS });

    put(root, "features/home.ts", `// after the first walk\n${HOME}`);

    await vi.waitFor(() => expect(listener).toHaveBeenCalledTimes(2), { timeout: WAIT_MS });

    hub.close();

    expect(listener.mock.calls.map(call => call[1].files)).toEqual([
      ["features/home.ts"],
      ["features/home.ts"]
    ]);
  });

  it.skipIf(process.platform !== "darwin")(
    "hears a write through the native fs.watch with no backstop walk",
    { timeout: WAIT_MS * 3 },
    async () => {
      const root = writeGame();
      const session = await openSession({ root });
      const reported: (string | null)[] = [];
      const native: WatchFunction = (folder, options, listener) =>
        watch(folder, options, (event, file) => {
          reported.push(file);
          listener(event, file);
        });
      const hub = createHub(session, 20, native, NO_BACKSTOP_MS);
      const listener = vi.fn();

      hub.add(listener);

      // On macOS the stream goes live a while after fs.watch returns, and a write before that is
      // never reported. A probe under a skipped folder, which pokes no batch, is written until
      // the watcher reports it; each round waits on a timer longer than the quiet period, so the
      // walk at start is queued by then, and an update queued after it waits for it to end.
      await vi.waitFor(
        () => {
          put(root, "node_modules/probe.txt", String(reported.length));
          expect(reported).toContain("node_modules/probe.txt");
        },
        { timeout: WAIT_MS, interval: 50 }
      );
      await serialize(session, () => Promise.resolve());

      // The walk at start found nothing and is over, so only the watcher can report this write.
      expect(listener).not.toHaveBeenCalled();
      put(root, "features/home.ts", `// heard by the watcher\n${HOME}`);

      await vi.waitFor(() => expect(listener).toHaveBeenCalledTimes(1), { timeout: WAIT_MS });

      hub.close();

      expect(reported).toContain("features/home.ts");
      expect(listener.mock.calls[0]?.[1]).toMatchObject({ files: ["features/home.ts"] });
    }
  );

  it("stops the watcher with the last caller and starts it again with the next", async () => {
    const root = writeGame();
    const session = await openSession({ root });
    const { watchers, watchFunction } = fakeWatch(true);
    const hub = createHub(session, 10, watchFunction, 100);
    const stop = hub.add(vi.fn());

    stop();

    expect(watchers.get(session.root)?.closed).toBe(true);

    hub.add(vi.fn());

    expect(watchers.get(session.root)?.closed).toBe(false);
    hub.close();
  });
});

describe("ProjectApi.watch", () => {
  it("calls every caller once per batch, stops one caller, and closes", {
    timeout: WAIT_MS * 3
  }, async () => {
    const root = writeGame();
    const project = await openProject({ root, debounceMs: 20 });
    const first = vi.fn();
    const second = vi.fn(() => {
      throw new Error("a broken caller");
    });

    const stopFirst = project.watch(first);

    project.watch(second);
    put(root, "features/home.ts", `// one line down\n${HOME}`);

    await vi.waitFor(() => expect(first).toHaveBeenCalledTimes(1), { timeout: WAIT_MS });

    expect(second).toHaveBeenCalledTimes(1);
    expect(first.mock.calls[0]?.[1]).toMatchObject({ files: ["features/home.ts"] });

    stopFirst();
    put(root, "features/home.ts", `// two lines down\n\n${HOME}`);

    await vi.waitFor(() => expect(second).toHaveBeenCalledTimes(2), { timeout: WAIT_MS });

    expect(first).toHaveBeenCalledTimes(1);

    project.close();

    expect(() => project.watch(first)).toThrow("[game] The project is closed.");
  });
});
