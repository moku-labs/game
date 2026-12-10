/**
 * @file platform plugin — the lookup of the native shell's global for the plugin's own readers
 * (`languages.ts` and `device.ts`). Not `nativeShell()` of `time`: that one needs `display`, and the
 * iOS shell has none.
 */

/**
 * Reads one field of an object the shell sent.
 *
 * @param value - The object, or anything else.
 * @param key - The field.
 * @returns The field's value; `undefined` when `value` is no object or lacks it.
 */
export function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;
}

/**
 * Finds the native shell of contract v1: `__MOKU_NATIVE__` with `version === 1` and no other
 * member required, so the iOS shell (`version`, `platform`, `build`, `device`, `ready`) counts.
 * Not `nativeShell()` of `time`: a shell without `display` still lists languages and names its
 * device. Read now, on every call.
 *
 * @returns The raw shell, or `undefined` on a browser page and on a shell of another version.
 */
export function shellOfVersionOne(): unknown {
  const raw: unknown = Reflect.get(globalThis, "__MOKU_NATIVE__");

  return field(raw, "version") === 1 ? raw : undefined;
}
