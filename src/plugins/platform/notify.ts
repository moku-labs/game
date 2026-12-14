/**
 * @file platform plugin — `app.platform.notify`, the local reminders. Each call goes to the
 * provider's `notify`, read at the call, as `open` and `copy` read theirs. Without one (the web page,
 * the editor, headless) the five result calls answer one frozen `unsupported`, `takeTap` answers
 * `null` and `onTap` subscribes nothing. A provider call that throws or rejects is logged and
 * answered as an `"error"`, so no call throws or rejects.
 */
import type { Log } from "@moku-labs/common/browser";
import { asError } from "../time/error";
import { safely } from "./provider";
import type { KernelSlice, NotifyApi, NotifyResult, ReminderTap } from "./types";

/** The answer of every result call without a notify provider. */
const UNSUPPORTED: NotifyResult<never> = Object.freeze({ ok: false, reason: "unsupported" });

/**
 * Removes nothing: the remover of `onTap` when nothing was subscribed.
 *
 * @returns Nothing.
 */
const removeNothing = Object.freeze((): void => undefined);

/**
 * The answer of a result call whose provider threw or rejected.
 *
 * @param error - What the provider threw.
 * @returns The error answer, with the message.
 * @example
 * ```ts
 * failed(new Error("bridge gone")); // { ok: false, reason: "error", message: "bridge gone" }
 * ```
 */
function failed(error: Error): NotifyResult<never> {
  return { ok: false, reason: "error", message: error.message };
}

/**
 * The answer of `takeTap` whose provider threw or rejected: no tap.
 *
 * @returns `null`.
 * @example
 * ```ts
 * noTap(); // null
 * ```
 */
function noTap(): null {
  // eslint-disable-next-line unicorn/no-null -- `null` is the answer of takeTap with no tap.
  return null;
}

/**
 * Runs one asynchronous provider call and logs a throw or a rejection, answering `fallback` of it.
 *
 * @param log - The engine log.
 * @param call - The provider call.
 * @param fallback - The answer of a call that failed.
 * @returns What the provider answered, or the fallback.
 */
async function guarded<Answer>(
  log: Log.LogApi,
  call: () => Promise<Answer>,
  fallback: (error: Error) => Answer
): Promise<Answer> {
  try {
    return await call();
  } catch (error) {
    const thrown = asError(error);

    log.error("platform: the provider failed", { method: "notify" }, thrown);

    return fallback(thrown);
  }
}

/**
 * Asks the provider's `notify` one result call, or answers `unsupported` without one.
 *
 * @param ctx - Kernel context of the platform plugin.
 * @param call - The call on the provider's `notify`.
 * @returns What the provider answered, or why there is no answer.
 */
function ask<T>(
  ctx: KernelSlice,
  call: (notify: NotifyApi) => Promise<NotifyResult<T>>
): Promise<NotifyResult<T>> {
  const notify = ctx.config.provider?.notify;

  if (notify === undefined) return Promise.resolve(UNSUPPORTED);

  return guarded<NotifyResult<T>>(ctx.log, () => call(notify), failed);
}

/**
 * Takes the tap on a reminder through the provider, or answers `null` without one.
 *
 * @param ctx - Kernel context of the platform plugin.
 * @returns The tapped reminder, or `null`.
 */
function takeTap(ctx: KernelSlice): Promise<ReminderTap | null> {
  const notify = ctx.config.provider?.notify;

  if (notify === undefined) return Promise.resolve(noTap());

  return guarded<ReminderTap | null>(ctx.log, () => notify.takeTap(), noTap);
}

/**
 * Subscribes `fn` to the taps through the provider, or subscribes nothing without one.
 *
 * @param ctx - Kernel context of the platform plugin.
 * @param fn - Called with each tapped reminder.
 * @returns A remover that calls the provider's, guarded, or one that removes nothing.
 */
function onTap(ctx: KernelSlice, fn: (tap: ReminderTap) => void): () => void {
  const notify = ctx.config.provider?.notify;

  if (notify === undefined) return removeNothing;

  const off = safely(ctx.log, "notify", () => notify.onTap(fn));

  if (off === undefined) return removeNothing;

  return () => {
    safely(ctx.log, "notify", off);
  };
}

/**
 * Creates `app.platform.notify` over the provider of the plugin.
 *
 * @param ctx - Kernel context of the platform plugin.
 * @returns The reminder calls.
 */
export function createNotifyApi(ctx: KernelSlice): NotifyApi {
  return {
    permission: () => ask(ctx, notify => notify.permission()),
    requestPermission: () => ask(ctx, notify => notify.requestPermission()),
    schedule: reminder => ask(ctx, notify => notify.schedule(reminder)),
    cancel: ids => ask(ctx, notify => (ids === undefined ? notify.cancel() : notify.cancel(ids))),
    pending: () => ask(ctx, notify => notify.pending()),
    takeTap: () => takeTap(ctx),
    onTap: fn => onTap(ctx, fn)
  };
}
