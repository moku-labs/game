/**
 * @file platform plugin — the two calls outside the game. `open` hands an `https:` or `mailto:`
 * URL to the system browser or the mail app, `copy` puts text on the clipboard. Each goes through
 * the provider when it has the method, else through the page, else nowhere. Neither throws, and
 * neither logs the URL or the text, nor the message of an error that may quote them: a letter's
 * body and a copied id can carry the player id.
 */
import type { Log } from "@moku-labs/common/browser";
import type { KernelSlice, PlatformProvider } from "./types";

/** The scheme the log names for a string that is no URL. */
const UNKNOWN_SCHEME = "unknown";

/** The features of a page opened in a new tab: it gets no handle back to the game. */
const NEW_TAB_FEATURES = "noopener,noreferrer";

/** The message of an error that may have quoted the URL or the copied text. */
const WITHHELD = "message withheld: it may quote the url or the text";

/** One stack frame: V8 `    at fn (file:1:2)`, or JavaScriptCore and Gecko `fn@file:1:2`. */
const STACK_FRAME = /^(\s+at\s.*:\d+:\d+\)?|[^@\n]*@\S*:\d+:\d+)$/;

/** The part of the page's clipboard `copy` writes through. */
type PageClipboard = { writeText(text: string): Promise<void> };

/**
 * Whether `open` lets a scheme through: a web page over TLS and a letter, nothing else.
 *
 * @param scheme - The scheme with its colon.
 * @returns `true` for `https:` and `mailto:`.
 * @example
 * ```ts
 * opens("http:"); // false
 * ```
 */
function opens(scheme: string): boolean {
  return scheme === "https:" || scheme === "mailto:";
}

/**
 * Parses a URL as the browser does, so `" javascript:x"` and `"java\nscript:x"` both read
 * `javascript:`. The check and the opener read this one parse.
 *
 * @param url - The URL a game asked to open.
 * @returns The parsed URL, or `undefined` when the string is no URL.
 * @example
 * ```ts
 * parseUrl("tel:+100")?.protocol; // "tel:"
 * ```
 */
function parseUrl(url: string): URL | undefined {
  try {
    return new URL(url);
  } catch {
    return undefined;
  }
}

/**
 * Warns once per app that the native shell fell back to the page because the game did not name
 * the system plugin. The page fallback is for the web page and the editor only. The log carries
 * the plugin name, never the URL or the text.
 *
 * @param ctx - Kernel context of the platform plugin.
 * @param plugin - The system plugin the game should name in `config.system`.
 */
function warnNativeFallback(ctx: KernelSlice, plugin: "opener" | "clipboard"): void {
  if (!("__TAURI_INTERNALS__" in globalThis)) return;

  const key = `system:${plugin}`;

  if (ctx.state.warned.has(key)) return;

  ctx.state.warned.add(key);
  ctx.log.warn("platform:native-fallback", { plugin });
}

/**
 * Rebuilds a caught value as an error that is safe to log: the `name` and the stack frames of the
 * original, never its message, which may quote the URL or the copied text. Only the lines that read
 * as frames are kept (V8 `    at …`, JavaScriptCore and Gecko `name@file:line:column`), so a header
 * that went stale, a hand-set stack or a multi-line message leaves nothing behind.
 *
 * @param error - What the page or the provider threw.
 * @returns An error with the original name and frames and a message that says it was withheld.
 * @example
 * ```ts
 * withheld(new TypeError("bad https://x.test")).message; // "message withheld: it may quote the url or the text"
 * ```
 */
function withheld(error: unknown): Error {
  const redacted = new Error(WITHHELD);

  if (!(error instanceof Error)) return redacted;

  const frames = (error.stack ?? "").split("\n").filter(line => STACK_FRAME.test(line));

  redacted.name = error.name;
  redacted.stack = [`${error.name}: ${WITHHELD}`, ...frames].join("\n");

  return redacted;
}

/**
 * Opens a checked URL in the page: a web page in a new tab, a letter in the same window, which
 * hands it to the mail app and leaves the page in place. Headless, it only logs.
 *
 * @param log - The engine log.
 * @param url - The checked URL.
 * @param scheme - Its scheme, `https:` or `mailto:`.
 */
function openInPage(log: Log.LogApi, url: string, scheme: string): void {
  if (typeof globalThis.open !== "function") {
    log.info("platform: nothing opens urls here");

    return;
  }

  try {
    if (scheme === "mailto:") globalThis.open(url, "_self");
    else globalThis.open(url, "_blank", NEW_TAB_FEATURES);
  } catch (error) {
    // The error of the page may quote the URL, so its message is withheld.
    log.error("platform: open failed", { scheme }, withheld(error));
  }
}

/**
 * Opens an `https:` or `mailto:` URL through the provider, else through the page. Any other
 * scheme opens nothing and warns with the scheme only.
 *
 * @param ctx - Kernel context of the platform plugin.
 * @param url - The URL a game asked to open.
 */
export function openUrl(ctx: KernelSlice, url: string): void {
  const parsed = parseUrl(url);
  const scheme = parsed?.protocol ?? UNKNOWN_SCHEME;

  if (parsed === undefined || !opens(scheme)) {
    ctx.log.warn("platform: open refuses the url", { scheme });

    return;
  }

  const href = parsed.href;
  const provider = ctx.config.provider;

  if (provider?.open === undefined) {
    warnNativeFallback(ctx, "opener");
    openInPage(ctx.log, href, scheme);

    return;
  }

  try {
    provider.open(href);
  } catch (error) {
    // The error of the provider may quote the URL, so its message is withheld.
    ctx.log.error("platform: the provider failed", { method: "open", scheme }, withheld(error));
  }
}

/**
 * Copies through the provider. A throw or a rejection is logged with its message withheld, which
 * may quote the text.
 *
 * @param log - The engine log.
 * @param provider - The provider, with its `copy`.
 * @param text - The text to copy.
 * @returns Whether the provider answered `true`.
 */
async function copyThroughProvider(
  log: Log.LogApi,
  provider: PlatformProvider,
  text: string
): Promise<boolean> {
  try {
    return (await provider.copy?.(text)) === true;
  } catch (error) {
    log.error("platform: the provider failed", { method: "copy" }, withheld(error));

    return false;
  }
}

/**
 * The page's clipboard, absent headless and outside a secure context.
 *
 * @returns The clipboard, or `undefined`.
 */
function pageClipboard(): PageClipboard | undefined {
  if (typeof globalThis.navigator === "undefined") return undefined;

  const navigator: { clipboard?: PageClipboard } = globalThis.navigator;

  return navigator.clipboard;
}

/**
 * Copies through the page's clipboard. A refusal (no tap activation, denied) warns with the name
 * of the error, never its message.
 *
 * @param log - The engine log.
 * @param clipboard - The page's clipboard.
 * @param text - The text to copy.
 * @returns Whether the clipboard took the text.
 */
async function copyThroughPage(
  log: Log.LogApi,
  clipboard: PageClipboard,
  text: string
): Promise<boolean> {
  try {
    await clipboard.writeText(text);

    return true;
  } catch (error) {
    log.warn("platform: copy was refused", {
      name: error instanceof Error ? error.name : typeof error
    });

    return false;
  }
}

/**
 * Puts the text on the clipboard through the provider, else through the page, else nowhere.
 * Never rejects.
 *
 * @param ctx - Kernel context of the platform plugin.
 * @param text - The text to copy.
 * @returns Whether the text reached the clipboard.
 */
export function copyText(ctx: KernelSlice, text: string): Promise<boolean> {
  const provider = ctx.config.provider;

  if (provider?.copy !== undefined) return copyThroughProvider(ctx.log, provider, text);

  warnNativeFallback(ctx, "clipboard");

  const clipboard = pageClipboard();

  return clipboard === undefined
    ? Promise.resolve(false)
    : copyThroughPage(ctx.log, clipboard, text);
}
