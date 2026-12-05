/**
 * @file platform plugin — the phone's language list. The first source with a tag answers: the
 * config, the `languages` of the native shell (`__MOKU_NATIVE__` of version 1, read the way
 * `purchases/shell.ts` reads the global), then, in a page only, the `navigator`. Matching a tag
 * against the game's languages (`ru-UA` to `ru`) stays the game's rule.
 */
import type { NativeShell } from "../time/native";
import type { Config } from "./types";

/**
 * Reads one field of an object the shell sent.
 *
 * @param value - The object, or anything else.
 * @param key - The field.
 * @returns The field's value; `undefined` when `value` is no object or lacks it.
 */
function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;
}

/**
 * Finds the native shell of contract v1. Not `nativeShell()` of `time`: a shell without `display`
 * still lists languages.
 *
 * @returns The raw shell, or `undefined` on a browser page and on a shell of another version.
 */
function shellOfVersionOne(): unknown {
  const raw: unknown = Reflect.get(globalThis, "__MOKU_NATIVE__");

  return field(raw, "version") === 1 ? raw : undefined;
}

/**
 * Cleans a list of language tags: only strings, no empty one, and a tag listed again in another
 * case is dropped, so the first spelling stays. Nothing else about a tag changes.
 *
 * @param list - What a source sent.
 * @returns A new list, in the source's order; empty for anything that is no list.
 * @example
 * ```ts
 * cleaned(["ru-UA", "", 7, "ru-ua", "en-US"]); // ["ru-UA", "en-US"]
 * ```
 */
function cleaned(list: unknown): string[] {
  if (!Array.isArray(list)) return [];

  const listed = new Set<string>();

  return list.filter((tag: unknown): tag is string => {
    if (typeof tag !== "string" || tag === "") return false;

    const lower = tag.toLowerCase();

    if (listed.has(lower)) return false;

    listed.add(lower);

    return true;
  });
}

/**
 * Reads the languages of the page: `navigator.languages`, else `navigator.language`. Without a
 * `document` the `navigator` is not read: Node reports the host machine's locale there.
 *
 * @returns The tags; empty outside a page.
 */
function pageLanguages(): string[] {
  if (globalThis.document === undefined) return [];

  const listed = cleaned(globalThis.navigator.languages);

  return listed.length > 0 ? listed : cleaned([globalThis.navigator.language]);
}

/**
 * Reads the language list now: the config, else the shell, else the page. Every call reads the
 * sources anew, so a shell that answers late is seen by the next call.
 *
 * @param config - The plugin config.
 * @returns A new list, the most wanted tag first; empty when no source names one.
 */
export function readLanguages(config: Config): string[] {
  const configured = cleaned(config.languages);

  if (configured.length > 0) return configured;

  const shellListed = cleaned(field(shellOfVersionOne(), "languages"));

  return shellListed.length > 0 ? shellListed : pageLanguages();
}

/**
 * Finds the shell a start has to wait for: the config names no language, and a shell of version 1
 * has a `ready` promise and declares `languages` as `null`, a list it has not filled yet. A shell
 * without the field never sends a list, so a start never waits for it.
 *
 * @param config - The plugin config.
 * @returns The shell's `ready`, or `undefined` when there is nothing to wait for.
 */
export function unlistedShell(config: Config): Pick<NativeShell, "ready"> | undefined {
  if (cleaned(config.languages).length > 0) return undefined;

  const shell = shellOfVersionOne();
  const ready = field(shell, "ready");

  if (!(ready instanceof Promise)) return undefined;

  // Only a declared, unfilled field: a missing one and a filled one have nothing to wait for.
  if (field(shell, "languages") !== null) return undefined;

  return { ready };
}
