/**
 * @file platform plugin — the handler of the effect kind `haptic`. `anim` builds the descriptor,
 * a node awaits it or a timeline reaches it, and this file hands the kind to the provider.
 * `HAPTIC_KINDS` is a plain constant `anim` owns: importing it adds no `depends` edge on purpose,
 * so a game without `anim` (a headless one) still runs `platform`.
 */
import { HAPTIC_KINDS } from "../anim/timeline/steps";
import { isDev } from "../flow/doors/dev";
import type { Descriptor, Hint } from "../flow/types";
import type { StoreApi } from "../model/types";
import { safely } from "./provider";
import type { HapticKind, KernelSlice, PlatformProvider } from "./types";

/**
 * Tells a JSON object from an array, null or a scalar. `isPlainObject([1]); // false`
 *
 * @param value - The payload to check.
 * @returns True for a non-null, non-array object.
 */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Reads the kind out of a `haptic` descriptor. The payload is plain JSON, so a missing or
 * non-string kind is named by its text and takes the unknown-kind path.
 *
 * @param descriptor - The descriptor the handler was called with.
 * @returns The kind, as text.
 * @example
 * ```ts
 * kindOf({ kind: "haptic", payload: { kind: "light" } }); // "light"
 * ```
 */
export function kindOf(descriptor: Descriptor | Hint): string {
  const payload = descriptor.payload;
  const kind = isPlainObject(payload) ? payload.kind : undefined;

  return typeof kind === "string" ? kind : String(kind);
}

/**
 * Checks a kind against the seven `anim` lists.
 *
 * @param kind - The kind a descriptor named.
 * @returns True for one of `HAPTIC_KINDS`.
 * @example
 * ```ts
 * isHapticKind("buzz"); // false
 * ```
 */
function isHapticKind(kind: string): kind is HapticKind {
  const known: readonly string[] = HAPTIC_KINDS;

  return known.includes(kind);
}

/**
 * Asks the `haptics` function of the game whether the player switched ticks off, over the
 * committed player. Allocates nothing: a tick the player silenced must cost no garbage. A function
 * that throws never silences a tick (a broken save must not mute the phone) and warns once.
 *
 * @param ctx - Kernel context of the platform plugin.
 * @param store - The model store the committed player is read from.
 * @returns True only when the function answered `false`.
 */
function isSilenced(ctx: KernelSlice, store: StoreApi): boolean {
  const haptics = ctx.config.haptics;

  if (haptics === undefined) return false;

  try {
    return haptics(store.snapshot().player) === false;
  } catch {
    if (!ctx.state.warnedHaptics) {
      ctx.state.warnedHaptics = true;
      ctx.log.warn("platform: the haptics function failed");
    }

    return false;
  }
}

/**
 * Plays one tick: the handler of the kind `"haptic"`. A known kind goes to the provider unless the
 * player's `haptics` switch answers `false`; an unknown one warns once per kind in a dev build and
 * plays nothing.
 *
 * @param ctx - Kernel context of the platform plugin.
 * @param provider - The provider of the game.
 * @param store - The model store of the app, read for the `haptics` switch on every tick.
 * @param kind - The kind the descriptor named.
 */
export function playHaptic(
  ctx: KernelSlice,
  provider: PlatformProvider,
  store: StoreApi,
  kind: string
): void {
  if (isHapticKind(kind)) {
    if (isSilenced(ctx, store)) return;

    safely(ctx.log, "haptic", () => provider.haptic(kind));

    return;
  }

  if (!isDev() || ctx.state.warned.has(kind)) return;

  ctx.state.warned.add(kind);
  ctx.log.warn("platform: unknown haptic kind", { kind });
}
