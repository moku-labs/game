/**
 * @file The store of link keys: which files a build removes, and which places it refuses to write
 * to. The pages that carry a key are in `app-build.test.ts`.
 */
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeLinkKey } from "../../src/app/link-key";

/** The time of the tests. */
const NOW = Date.UTC(2026, 11, 3);

/** The home of one test. */
let home = "";

beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "moku-link-key-"));
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(home, { recursive: true, force: true });
});

describe("makeLinkKey", () => {
  it("removes a key whose time has come, and keeps one with a millisecond left (bug: a live phone loses its key)", () => {
    const store = path.join(home, ".moku", "link-keys");

    mkdirSync(store, { recursive: true });
    writeFileSync(path.join(store, "00000000000000aa.json"), JSON.stringify({ until: NOW }));
    writeFileSync(path.join(store, "00000000000000bb.json"), JSON.stringify({ until: NOW + 1 }));

    const made = makeLinkKey(home, NOW);

    expect(made).toMatch(/^[\da-f]{16}\.[\da-f]{64}$/);
    expect(readdirSync(store).toSorted()).toEqual(
      ["00000000000000bb.json", `${made?.slice(0, 16)}.json`].toSorted()
    );
  });

  it("makes no key in a store that is a link, and leaves its target alone", () => {
    const target = path.join(home, "target");

    mkdirSync(target);
    chmodSync(target, 0o755);
    mkdirSync(path.join(home, ".moku"));
    symlinkSync(target, path.join(home, ".moku", "link-keys"));

    expect(makeLinkKey(home, NOW)).toBeUndefined();
    expect(readdirSync(target)).toEqual([]);
    expect(statSync(target).mode & 0o777).toBe(0o755);
  });

  it("makes no key in a store of another user, or for a home that is not absolute", () => {
    expect(makeLinkKey("relative-home", NOW)).toBeUndefined();

    vi.spyOn(process, "getuid").mockReturnValue(4242);

    expect(makeLinkKey(home, NOW)).toBeUndefined();
    expect(readdirSync(path.join(home, ".moku", "link-keys"))).toEqual([]);
  });
});
