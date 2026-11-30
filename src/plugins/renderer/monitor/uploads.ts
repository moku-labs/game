/* eslint-disable unicorn/no-null -- the log is JSON: a source without a format is `null` (F260). */
/**
 * @file renderer/monitor — the texture uploads of an agent build one by one (F260). The counting texture systems time
 * Pixi's `onSourceUpdate` with two reads of the page clock and write one record into a pre-made ring: indexed stores
 * and two references, nothing made. The flush turns the records into `upload` events with the key, the MiB, the ms,
 * the size, the format, the frame and the boot flag, boot frames included, and counts the records the ring lost.
 */
import type { Json } from "../../model/types";
import type { PixiModule } from "../types";
import type { MonitorSinks, PerfCtx, UploadRing } from "./types";
import { BYTES_PER_MB, cellF32, cellF64, cellU8, cellU32, roundTo } from "./units";

/** A texture source a texture system uploads. */
export type Source = InstanceType<PixiModule["Texture"]>["source"];

/** The records the ring holds: the uploads of a cold start's busiest second fit. */
export const UPLOAD_SLOTS = 512;

/** Bytes of one pixel of an uncompressed source: the engine's sources are 8-bit RGBA. */
const BYTES_PER_PIXEL = 4;

/** The key of a render target's upload. */
const TARGET_KEY = "target";

/** The key of a page `sync` marked as text that carries no label. */
const TEXT_KEY = "text";

/** The key of any other source without a label. */
const OTHER_KEY = "other";

/**
 * Creates the empty upload ring of an agent build: every column made once, at its full size.
 *
 * @returns The ring, empty, in the boot.
 */
export function createUploadRing(): UploadRing {
  return {
    mb: new Float32Array(UPLOAD_SLOTS),
    ms: new Float32Array(UPLOAD_SLOTS),
    width: new Uint32Array(UPLOAD_SLOTS),
    height: new Uint32Array(UPLOAD_SLOTS),
    frame: new Uint32Array(UPLOAD_SLOTS),
    boot: new Uint8Array(UPLOAD_SLOTS),
    key: Array.from({ length: UPLOAD_SLOTS }, () => null),
    format: Array.from({ length: UPLOAD_SLOTS }, () => null),
    staged: new Float64Array(2),
    frameNow: 0,
    bootNow: 1,
    written: 0,
    sent: 0,
    lost: 0
  };
}

/**
 * Tells whether a source is a render target: it has no upload method.
 *
 * @param source - The source.
 * @returns True for a render target.
 */
export function isTarget(source: Source): boolean {
  return source.uploadMethodId === "unknown";
}

/**
 * The bytes one upload of a source sends: 4 a pixel, or for a compressed source the sum of its levels' `byteLength`.
 *
 * @param source - The source.
 * @returns The bytes.
 */
export function uploadBytes(source: Source): number {
  const resource: unknown = source.resource;

  if (source.uploadMethodId !== "compressed" || !Array.isArray(resource)) {
    return source.pixelWidth * source.pixelHeight * BYTES_PER_PIXEL;
  }

  let bytes = 0;

  for (const level of resource) if (ArrayBuffer.isView(level)) bytes += level.byteLength;

  return bytes;
}

/**
 * The key of an upload: `"target"` for a render target, else the source's label (the asset key `assets` gave it),
 * else `"text"` for a page `sync` marked as text, else `"other"`. A reference, never a new string.
 *
 * @param sinks - The sinks, with the marks of `sync`.
 * @param source - The source.
 * @returns The key.
 */
export function uploadKey(sinks: MonitorSinks, source: Source): string {
  if (isTarget(source)) return TARGET_KEY;

  const label: unknown = source.label;

  if (typeof label === "string" && label !== "") return label;

  return sinks.sourceKinds?.get(source) === TEXT_KEY ? TEXT_KEY : OTHER_KEY;
}

/**
 * Writes one upload into the next record: its key and format by reference, its MiB (0 for a render target, which
 * sends nothing), the ms between the two staged clock reads, its size, the frame and the boot flag. A full ring
 * overwrites the oldest record not sent yet and counts it lost. No allocation.
 *
 * @param sinks - The sinks.
 * @param ring - The upload ring.
 * @param source - The source the texture system just uploaded.
 */
export function recordUpload(sinks: MonitorSinks, ring: UploadRing, source: Source): void {
  const slot = ring.written % UPLOAD_SLOTS;

  if (ring.written - ring.sent >= UPLOAD_SLOTS) {
    ring.sent += 1;
    ring.lost += 1;
  }

  const format: unknown = source.format;

  ring.key[slot] = uploadKey(sinks, source);
  ring.format[slot] = typeof format === "string" ? format : null;
  ring.mb[slot] = isTarget(source) ? 0 : uploadBytes(source) / BYTES_PER_MB;
  ring.ms[slot] = cellF64(ring.staged, 1) - cellF64(ring.staged, 0);
  ring.width[slot] = source.pixelWidth;
  ring.height[slot] = source.pixelHeight;
  ring.frame[slot] = ring.frameNow;
  ring.boot[slot] = ring.bootNow;
  ring.written += 1;
}

/**
 * Follows the commit: the frame running from now on, and the end of the boot once the first drawn frame is committed.
 *
 * @param ring - The upload ring.
 * @param frame - The frame running from now on.
 * @param booted - True once the first drawn frame is committed.
 */
export function noteUploadFrame(ring: UploadRing, frame: number, booted: boolean): void {
  ring.frameNow = frame;
  ring.bootNow = booted ? 0 : 1;
}

/**
 * The details of the `upload` events not sent yet, oldest first, and a `{ lost }` detail first when the ring
 * overwrote records since the last flush; marks them sent. Built at the flush: it allocates.
 *
 * @param pc - The perf context.
 * @returns The details, each with the frame of its line.
 */
export function takeUploadEvents(
  pc: PerfCtx
): { detail: Record<string, Json>; frame: number | null }[] {
  const ring = pc.sinks.uploads;
  const taken: { detail: Record<string, Json>; frame: number | null }[] = [];

  if (ring === undefined) return taken;

  if (ring.lost > 0) {
    taken.push({ detail: { lost: ring.lost }, frame: null });
    ring.lost = 0;
  }

  for (let sequence = ring.sent; sequence < ring.written; sequence += 1) {
    const slot = sequence % UPLOAD_SLOTS;
    const frame = cellU32(ring.frame, slot);

    taken.push({
      detail: {
        key: ring.key[slot] ?? null,
        mb: roundTo(cellF32(ring.mb, slot), 3),
        ms: roundTo(cellF32(ring.ms, slot), 2),
        width: cellU32(ring.width, slot),
        height: cellU32(ring.height, slot),
        format: ring.format[slot] ?? null,
        frame,
        boot: cellU8(ring.boot, slot) === 1
      },
      frame
    });
  }

  ring.sent = ring.written;

  return taken;
}
