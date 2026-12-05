/**
 * @file model/store — the id of a new player: pinned by a number seed, random under `"from-save"`.
 * Only `crypto.getRandomValues` is used: `crypto.randomUUID` is missing outside a secure context,
 * and the dev page on a phone over the LAN is plain http.
 */

/**
 * Writes a number as lowercase hex of a fixed width.
 *
 * @param value - A whole number that fits the width.
 * @param width - How many hex digits.
 * @returns The digits, padded with zeros.
 * @example
 * ```ts
 * hex(42, 8); // "0000002a"
 * ```
 */
function hex(value: number, width: number): string {
  return value.toString(16).padStart(width, "0");
}

/**
 * The pinned id of a new player on a number seed: a UUID v4 shape whose last group is the seed
 * and the count of new players the app made before.
 *
 * @param seed - The number seed of the app.
 * @param count - New players this app made before this one.
 * @returns The id.
 * @example
 * ```ts
 * pinnedId(42, 1); // "00000000-0000-4000-8000-0000002a0001"
 * ```
 */
export function pinnedId(seed: number, count: number): string {
  return `00000000-0000-4000-8000-${hex(seed >>> 0, 8)}${hex(count % 0x1_00_00, 4)}`;
}

/**
 * A random UUID v4 from 16 bytes of `crypto.getRandomValues`: the version nibble 4 in byte 6, the
 * variant bits 10 in byte 8, lowercase hex, 8-4-4-4-12.
 *
 * @returns The id.
 */
export function randomId(): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));

  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;

  const digits = Array.from(bytes, byte => hex(byte, 2)).join("");

  return [
    digits.slice(0, 8),
    digits.slice(8, 12),
    digits.slice(12, 16),
    digits.slice(16, 20),
    digits.slice(20)
  ].join("-");
}
