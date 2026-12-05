/**
 * @file platform plugin — the two calls outside the game. `open` hands an `https:` or `mailto:`
 * URL to the system browser or the mail app, `copy` puts text on the clipboard. Each goes through
 * the provider when it has the method, else through the page, else nowhere. Neither throws, and
 * neither logs the URL or the text: a letter's body and a copied id can carry the player id.
 */
import type { Log } from "@moku-labs/common/browser";
import { safely } from "./provider";
import type { KernelSlice, PlatformProvider } from "./types";

/** The scheme the log names for a string that is no URL. */
const UNKNOWN_SCHEME = "unknown";

/** The features of a page opened in a new tab: it gets no handle back to the game. */
const NEW_TAB_FEATURES = "noopener,noreferrer";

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
 * The scheme of a URL as the browser parses it, so `" javascript:x"` and `"java\nscript:x"` both
 * read `javascript:`.
 *
 * @param url - The URL a game asked to open.
 * @returns The scheme with its colon, or `"unknown"` when the string is no URL.
 * @example
 * ```ts
 * schemeOf("tel:+100"); // "tel:"
 * ```
 */
function schemeOf(url: string): string {
  try {
    return new URL(url).protocol;
  } catch {
    return UNKNOWN_SCHEME;
  }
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
  } catch {
    // The error of the page may quote the URL, so only the scheme is logged.
    log.error("platform: open failed", { scheme });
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
  const scheme = schemeOf(url);

  if (!opens(scheme)) {
    ctx.log.warn("platform: open refuses the url", { scheme });

    return;
  }

  const provider = ctx.config.provider;

  if (provider?.open === undefined) {
    openInPage(ctx.log, url, scheme);

    return;
  }

  safely(ctx.log, "open", () => provider.open?.(url));
}

/**
 * Copies through the provider. A throw or a rejection is logged without the error, which may quote
 * the text.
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
  } catch {
    log.error("platform: the provider failed", { method: "copy" });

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

  const clipboard = pageClipboard();

  return clipboard === undefined
    ? Promise.resolve(false)
    : copyThroughPage(ctx.log, clipboard, text);
}
