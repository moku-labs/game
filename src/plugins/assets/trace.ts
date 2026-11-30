/* eslint-disable unicorn/no-null -- the log is JSON: what was not measured is `null` (F260). */
/**
 * @file assets plugin — the file lines of an agent build's performance log (F260): one `bundle` event with
 * `action: "file"` per file a bundle load fetches, written when the file is ready, and the totals the bundle's `load`
 * line adds. The page clock is read here, for measurement only: never a game's state. Each texture made gets its asset
 * key as its source's label, so the renderer's upload records name it. Reached only through a trace made in an agent
 * build: a production `define` folds the guard that makes one, and nothing here runs.
 */
import type { Json } from "../model/types";
import type { AssetsCtx, Texture } from "./types";

/** What a file of a load is: a loose picture, its KTX2, an atlas page, a font, a sound, the manifest. */
export type FileKind = "image" | "ktx2" | "page" | "font" | "audio" | "json";

/** The key and the kind a loader writes a file under. */
export type FileAs = { key: string; kind: FileKind };

/** The resource timing entries the page keeps: the default 250 drop the files of a large first boot. */
const RESOURCE_ENTRIES = 2000;

/**
 * The trace of one bundle load in an agent build: where its lines go, when it was asked for, and the files and bytes
 * it read so far.
 */
export type LoadTrace = {
  bundle: string;
  /** Page-clock ms at the request. */
  startT: number;
  files: number;
  bytes: number;
  /** Page-clock ms once every file and page settled; NaN before. */
  readyT: number;
  /** Writes one detail as a `bundle` event of the renderer's monitor. */
  write: (detail: Record<string, Json>) => void;
};

/** What a loader measured of one file, in page-clock ms. */
export type FileTiming = FileAs & {
  url: string;
  startT: number;
  /** When the body was read. */
  fetchEnd: number;
  /** Bytes of the body; `null` when the reader cannot tell. */
  bytes: number | null;
  /** When the decode step ended; `null` for a file this plugin does not decode. */
  decodeEnd: number | null;
};

/**
 * Reads the page clock for a trace, or 0 without one: a load without a trace reads no clock.
 *
 * @param trace - The trace of the load, or `undefined`.
 * @returns Page-clock ms, or 0.
 */
export function clockOf(trace: LoadTrace | undefined): number {
  return trace === undefined ? 0 : globalThis.performance.now();
}

/**
 * Rounds ms to 0.01.
 *
 * @param ms - Milliseconds.
 * @returns The rounded value.
 * @example
 * ```ts
 * round2(12.3456); // 12.35
 * ```
 */
function round2(ms: number): number {
  return Math.round(ms * 100) / 100;
}

/**
 * Makes a URL absolute against the page, as resource timing names its entries.
 *
 * @param url - The URL a load fetched.
 * @returns The absolute URL, or the URL as it is when the page has no location.
 */
function absoluteOf(url: string): string {
  const href: unknown = globalThis.location?.href;

  try {
    return new URL(url, typeof href === "string" ? href : undefined).href;
  } catch {
    return url;
  }
}

/**
 * The last resource timing entry of a URL.
 *
 * @param url - The URL a load fetched.
 * @returns The entry, or `undefined` when the page has none.
 */
function resourceOf(url: string): PerformanceResourceTiming | undefined {
  const entries = globalThis.performance.getEntriesByName(absoluteOf(url), "resource");

  return entries.at(-1) as PerformanceResourceTiming | undefined;
}

/**
 * Where a file came from, by its resource timing entry: no bytes transferred for a body is the cache, bytes
 * transferred is the network; without an entry, or with neither (a cross-origin file without timing), `null`.
 *
 * @param url - The URL a load fetched.
 * @returns `"cache"`, `"network"` or `null`.
 */
export function sourceOf(url: string): "cache" | "network" | null {
  const entry = resourceOf(url);

  if (entry === undefined) return null;
  if (entry.transferSize > 0) return "network";

  return entry.decodedBodySize > 0 ? "cache" : null;
}

/**
 * The body size resource timing gives a URL, for a body this plugin reads without its bytes (the manifest's JSON).
 *
 * @param url - The URL.
 * @returns The bytes, or `null` when the page has no entry with a size.
 */
function timedBytesOf(url: string): number | null {
  const size = resourceOf(url)?.decodedBodySize;

  return size !== undefined && size > 0 ? size : null;
}

/**
 * Names a texture by its asset key, so an upload record of the renderer carries the key. A texture without a source
 * (a stand-in of a test) is left alone.
 *
 * @param texture - The texture a loader made.
 * @param key - Its asset key; the page id for an atlas page.
 */
function labelTexture(texture: Texture, key: string): void {
  const source: unknown = (texture as { source?: unknown }).source;

  if (typeof source === "object" && source !== null) (source as { label: string }).label = key;
}

/**
 * Builds the detail of one file line.
 *
 * @param bundle - The bundle the file belongs to; `null` for the manifest.
 * @param timing - What the loader measured.
 * @returns The detail; the monitor adds `boot`.
 */
export function fileDetail(bundle: string | null, timing: FileTiming): Record<string, Json> {
  return {
    bundle,
    action: "file",
    key: timing.key,
    kind: timing.kind,
    bytes: timing.bytes,
    fetchMs: round2(timing.fetchEnd - timing.startT),
    decodeMs: timing.decodeEnd === null ? null : round2(timing.decodeEnd - timing.fetchEnd),
    source: sourceOf(timing.url),
    startT: round2(timing.startT)
  };
}

/**
 * Notes one ready file of a traced load: its line goes out, its bytes count toward the load, and its texture, when it
 * made one, is named by its key.
 *
 * @param trace - The trace of the load.
 * @param timing - What the loader measured.
 * @param texture - The texture the file made, if any.
 */
export function noteFile(trace: LoadTrace, timing: FileTiming, texture?: Texture): void {
  if (texture !== undefined) labelTexture(texture, timing.key);

  trace.files += 1;
  trace.bytes += timing.bytes ?? 0;
  trace.write(fileDetail(trace.bundle, timing));
}

/**
 * Starts the trace of one bundle load, at its request. The page keeps enough resource timing entries for the files
 * of a large boot.
 *
 * @param ctx - Domain context of the plugin.
 * @param bundle - Name of the bundle.
 * @returns The trace.
 */
export function startTrace(ctx: AssetsCtx, bundle: string): LoadTrace {
  globalThis.performance.setResourceTimingBufferSize?.(RESOURCE_ENTRIES);

  return {
    bundle,
    startT: globalThis.performance.now(),
    files: 0,
    bytes: 0,
    readyT: Number.NaN,
    write: detail => ctx.deps.renderer.monitor.event("bundle", detail)
  };
}

/**
 * Notes that every file and page of a traced load settled.
 *
 * @param trace - The trace, or `undefined` outside an agent build.
 */
export function noteReady(trace: LoadTrace | undefined): void {
  if (trace !== undefined) trace.readyT = globalThis.performance.now();
}

/**
 * The fields a traced load adds to its `load` line: the files and bytes it read, the ms from the request until every
 * file was ready, and the request's page ms.
 *
 * @param trace - The trace of the load.
 * @returns The fields.
 */
export function loadTotals(trace: LoadTrace): Record<string, Json> {
  return {
    files: trace.files,
    bytes: trace.bytes,
    ms: Number.isNaN(trace.readyT) ? null : round2(trace.readyT - trace.startT),
    startT: round2(trace.startT)
  };
}

/**
 * The file line of the manifest (F260): bundle `null`, kind `json`, the fetch up to the parsed JSON (the body is not
 * read apart from its parse, so there is no decode), the bytes from resource timing.
 *
 * @param url - Where the manifest lives.
 * @param startT - Page-clock ms at the request.
 * @returns The detail; the monitor adds `boot`.
 */
export function manifestDetail(url: string, startT: number): Record<string, Json> {
  return fileDetail(null, {
    key: url,
    kind: "json",
    url,
    startT,
    fetchEnd: globalThis.performance.now(),
    bytes: timedBytesOf(url),
    decodeEnd: null
  });
}
