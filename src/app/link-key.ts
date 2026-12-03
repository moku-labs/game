/**
 * @file The link key of a debug build: a random key the page carries and this computer keeps, so a
 * phone with the build links to the editor of this computer over the LAN without the pairing code.
 * The store is a contract with `@moku-labs/editor`, which reads it: the folder
 * `<home>/.moku/link-keys` (0700), one file `<id>.json` (0600) per build. Deleting a file, or the
 * folder, revokes. The key is never printed and never an argument of a process. Node and Bun only.
 */
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync
} from "node:fs";
import path from "node:path";

/** How long a key links a phone: 14 days. */
const KEY_LIFE_MS = 14 * 24 * 60 * 60 * 1000;

/** The random bytes of an id, which is public: the phone says it in the open. */
const ID_BYTES = 8;

/** The random bytes of a key: 256 bits. */
const KEY_BYTES = 32;

/** The folder of the store: its owner only. */
const STORE_MODE = 0o700;

/** A key file: its owner only. */
const KEY_FILE_MODE = 0o600;

/** The name of a key file. */
const KEY_FILE = /^[\da-f]{16}\.json$/;

/**
 * Tells whether a key file is past its time.
 *
 * @param file - The file.
 * @param now - The time, epoch ms.
 * @returns True for a readable key file whose `until` has come; false for anything else.
 */
function isExpired(file: string, now: number): boolean {
  try {
    const stored: unknown = JSON.parse(readFileSync(file, "utf8"));

    if (typeof stored !== "object" || stored === null) return false;

    const until: unknown = Reflect.get(stored, "until");

    return typeof until === "number" && until <= now;
  } catch {
    // Not a key file of ours, or gone: nothing to remove.
    return false;
  }
}

/**
 * Removes the expired key files of the store; every other file stays.
 *
 * @param store - The store folder.
 * @param now - The time, epoch ms.
 */
function pruneKeys(store: string, now: number): void {
  for (const name of readdirSync(store)) {
    const file = path.join(store, name);

    if (!KEY_FILE.test(name) || !isExpired(file, now)) continue;

    try {
      unlinkSync(file);
    } catch {
      // Another build removed it first.
    }
  }
}

/**
 * Makes the store folder, open to its owner only, when it is missing; closes one that was open to
 * others.
 *
 * @param store - The store folder.
 * @param uid - The user the folder must belong to.
 * @throws {Error} When the path is not a folder of this user.
 */
function openStore(store: string, uid: number): void {
  mkdirSync(store, { recursive: true, mode: STORE_MODE });

  const stats = lstatSync(store);

  if (!stats.isDirectory() || stats.uid !== uid) throw new Error("not a folder of this user");

  chmodSync(store, STORE_MODE);
}

/**
 * Writes a key file, owner only, never over another file; a half-written one does not stay.
 *
 * @param file - The file.
 * @param text - Its text.
 * @throws {Error} When the file cannot be written.
 */
function writeKey(file: string, text: string): void {
  try {
    writeFileSync(file, text, { flag: "wx", mode: KEY_FILE_MODE });
  } catch (error) {
    rmSync(file, { force: true });
    throw error;
  }
}

/**
 * Makes the link key of one debug build, keeps it in this computer's store and removes the expired
 * ones.
 *
 * @param home - The home folder.
 * @param now - The time, epoch ms.
 * @returns What the page carries as `__MOKU_GAME_LINK_KEY__`, `<id>.<key>` in hex; `undefined` when
 *   the store cannot be written, or the platform has no file owner to check (Windows).
 * @example
 * ```ts
 * makeLinkKey("/Users/anna", Date.now()); // "3f2a7b9c41e0d255.8c1f…", 81 characters
 * ```
 */
export function makeLinkKey(home: string, now: number): string | undefined {
  const uid = process.getuid?.();

  // No owner to check, or a home that would put the store under the working folder.
  if (uid === undefined || !path.isAbsolute(home)) return undefined;

  // The id is public, the key is the secret.
  const store = path.join(home, ".moku", "link-keys");
  const id = randomBytes(ID_BYTES).toString("hex");
  const key = randomBytes(KEY_BYTES).toString("hex");
  const file = path.join(store, `${id}.json`);

  try {
    openStore(store, uid);
    pruneKeys(store, now);
    writeKey(file, `${JSON.stringify({ v: 1, key, until: now + KEY_LIFE_MS })}\n`);
  } catch {
    // The build goes on without a key: the phone asks for the code. The error is not printed.
    return undefined;
  }

  return `${id}.${key}`;
}
