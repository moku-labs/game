/**
 * @file platform plugin — lifecycle: the subscriptions to the provider, the haptic handler and
 * keep-awake on start, the wait for the shell's languages, and the teardown that removes exactly
 * what was opened.
 */
import { flowPlugin } from "../flow";
import { lifecyclePlugin } from "../lifecycle";
import { modelPlugin } from "../model";
import { whenShellReady } from "../time/native";
import { runBack } from "./api";
import { kindOf, playHaptic } from "./haptic";
import { unlistedShell } from "./languages";
import { safely, setAwake } from "./provider";
import type { KernelSlice, PlatformProvider, ProviderMethod, State } from "./types";

/** The pause reason the provider's pause pushes. `renderer` pushes the same one; lifecycle dedupes. */
const BACKGROUND = "background";

/** How long start waits for a shell to list the phone's languages. A proposed bound, not measured. */
const LANGUAGES_WAIT_MS = 500;

/**
 * Opens one provider subscription and keeps its remover, guarded, for the stop. A subscription
 * that throws is logged and leaves nothing to remove.
 *
 * @param ctx - Kernel context of the platform plugin.
 * @param method - The provider method, named in the log.
 * @param open - Makes the subscription and returns its remover.
 */
function subscribe(ctx: KernelSlice, method: ProviderMethod, open: () => () => void): void {
  const remove = safely(ctx.log, method, open);

  if (remove !== undefined) ctx.state.offs.push(() => safely(ctx.log, method, remove));
}

/**
 * Connects the provider: the pause and the resume become the `"background"` reason of `lifecycle`,
 * the Back press runs the Back chain, the `haptic` effect reaches the provider (never in a fast
 * walk), and with `keepAwake` the screen stays on while the game is not paused.
 *
 * @param ctx - Kernel context of the platform plugin.
 * @param provider - The provider of the config.
 */
function connectProvider(ctx: KernelSlice, provider: PlatformProvider): void {
  const lifecycle = ctx.require(lifecyclePlugin);
  const fx = ctx.require(flowPlugin).fx;
  const store = ctx.require(modelPlugin).store;

  // The provider's pause, resume and Back press.
  subscribe(ctx, "onPause", () => provider.onPause(() => lifecycle.push(BACKGROUND)));
  subscribe(ctx, "onResume", () => provider.onResume(() => lifecycle.pop(BACKGROUND)));
  subscribe(ctx, "onBack", () => provider.onBack(() => runBack(ctx) !== "none"));

  // Haptic effects reach the provider; on stop, the screen may sleep again.
  ctx.state.offs.push(
    fx.handle("haptic", descriptor => playHaptic(ctx, provider, store, kindOf(descriptor)), {
      runInFast: false
    }),
    () => {
      if (ctx.state.awake) setAwake(ctx, provider, false);
    }
  );

  // Keep the screen on from the start, unless the game starts paused.
  if (ctx.config.keepAwake && !lifecycle.isPaused()) setAwake(ctx, provider, true);
}

/**
 * Starts the plugin in `onStart`. With a provider it is connected, synchronously; without one a
 * `haptic` effect has no handler and resolves at once. Then, with or without a provider and only
 * when `config.languages` names no tag, a native shell of version 1 with a `ready` promise and
 * `languages` still `null` is waited for, at most 500 ms, so the first node already reads its list.
 *
 * @param ctx - Kernel context of the platform plugin.
 * @returns The wait for the shell, which never rejects; `undefined` when there is nothing to wait
 *   for.
 */
export function startPlatform(ctx: KernelSlice): Promise<void> | undefined {
  const provider = ctx.config.provider;

  if (provider !== undefined) connectProvider(ctx, provider);

  const shell = unlistedShell(ctx.config);

  return shell === undefined ? undefined : whenShellReady(shell, LANGUAGES_WAIT_MS);
}

/**
 * Frees everything `onStart` opened, in order: the three provider subscriptions, the haptic
 * handler, then keep-awake. Each remover is guarded, so one that throws is logged and the rest
 * still run.
 *
 * @param state - The plugin state, all a teardown context needs.
 */
export function stopPlatform(state: State): void {
  for (const off of state.offs.splice(0)) off();
}
