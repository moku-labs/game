/**
 * @file model/store — the id of a new player: pinned by a number seed, random under `"from-save"`.
 * Only `crypto.getRandomValues` is used: `crypto.randomUUID` is missing outside a secure context,
 * and the dev page on a phone over the LAN is plain http.
 */

/** The count of new players is written in 4 hex digits, so it wraps at 0x10000. */
const COUNT_MODULO = 0x1_00_00;

/** The byte of a UUID that holds the version nibble. */
const VERSION_BYTE = 6;

/** The byte of a UUID that holds the variant bits. */
const VARIANT_BYTE = 8;

/** Keeps the low nibble of a byte: the high nibble is replaced by the version. */
const LOW_NIBBLE_MASK = 0x0f;

/** The version nibble 4, in the high nibble of its byte. */
const VERSION_4 = 0x40;

/** Keeps the low 6 bits of a byte: the top 2 bits are replaced by the variant. */
const LOW_SIX_BITS_MASK = 0x3f;

/** The variant bits 10, in the top 2 bits of their byte. */
const VARIANT_10 = 0x80;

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
  return `00000000-0000-4000-8000-${hex(seed >>> 0, 8)}${hex(count % COUNT_MODULO, 4)}`;
}

/**
 * A random UUID v4 from 16 bytes of `crypto.getRandomValues`: the version nibble 4 in byte 6, the
 * variant bits 10 in byte 8, lowercase hex, 8-4-4-4-12.
 *
 * @returns The id.
 */
export function randomId(): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));

  bytes[VERSION_BYTE] = ((bytes[VERSION_BYTE] ?? 0) & LOW_NIBBLE_MASK) | VERSION_4;
  bytes[VARIANT_BYTE] = ((bytes[VARIANT_BYTE] ?? 0) & LOW_SIX_BITS_MASK) | VARIANT_10;

  const digits = Array.from(bytes, byte => hex(byte, 2)).join("");

  return [
    digits.slice(0, 8),
    digits.slice(8, 12),
    digits.slice(12, 16),
    digits.slice(16, 20),
    digits.slice(20)
  ].join("-");
}
