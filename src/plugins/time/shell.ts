/**
 * @file time — the lookup of the native shell's global for the readers that need no `display`
 * (`device.ts`, and `languages.ts` of platform). Not `nativeShell()` of `native.ts`: that one needs
 * `display.setFrameRate`, and the iOS shell has none.
 */
import { field } from "./native";

/**
 * Finds the native shell of contract v1: `__MOKU_NATIVE__` with `version === 1` and no other
 * member required, so the iOS shell (`version`, `platform`, `build`, `device`, `ready`) counts.
 * Not `nativeShell()`: a shell without `display` still lists languages and names its device.
 * Read now, on every call.
 *
 * @returns The raw shell, or `undefined` on a browser page and on a shell of another version.
 * @example
 * ```ts
 * shellOfVersionOne(); // undefined on a browser page
 * ```
 */
export function shellOfVersionOne(): unknown {
  const raw: unknown = Reflect.get(globalThis, "__MOKU_NATIVE__");

  return field(raw, "version") === 1 ? raw : undefined;
}
