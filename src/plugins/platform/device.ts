/* eslint-disable unicorn/no-null -- the device is JSON-shaped: a value no source gave is `null`, never 0 or "". */
/**
 * @file platform plugin — the one reader of the phone's model and RAM. Each field on its own, the
 * first source with a value answers: the native shell's `device` (`__MOKU_NATIVE__` of version 1,
 * so the iOS shell counts), then the page's `navigator` (the Android model token of the user agent,
 * Chrome's `deviceMemory`). The perf log of the renderer reads it too, through `readDevice()`, for
 * where each value came from.
 */
import { field, shellOfVersionOne } from "./shell";
import type { Device } from "./types";

/** What follows the Android model in a user agent: `…; SM-A266B Build/…`. */
const UA_BUILD = " Build/";

/** A device and where each of its values came from: the perf log writes the sources. */
export type DeviceReading = Device & {
  readonly modelFrom: "shell" | "ua" | null;
  readonly ramFrom: "shell" | "browser" | null;
};

/**
 * The model token of an Android user agent: what stands between the last `;` before ` Build/` and
 * ` Build/`. A scan of the string, no backtracking.
 *
 * @param userAgent - The user agent.
 * @returns The model, or `undefined` for a user agent without one.
 * @example
 * ```ts
 * uaModel("Mozilla/5.0 (Linux; Android 15; SM-A266B Build/AP3A)"); // "SM-A266B"
 * ```
 */
function uaModel(userAgent: string): string | undefined {
  const end = userAgent.indexOf(UA_BUILD);

  if (end === -1) return undefined;

  const token = userAgent.slice(userAgent.lastIndexOf(";", end) + 1, end).trim();

  return token === "" || token.includes(")") ? undefined : token;
}

/**
 * A RAM size a source sent: a finite number above 0.
 *
 * @param value - What the source sent.
 * @returns The size, or `undefined`.
 * @example
 * ```ts
 * gigabytesOf(0.5); // 0.5
 * ```
 */
function gigabytesOf(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

/**
 * The model: the shell's, trimmed and with its case, else the user agent's token.
 *
 * @param device - The shell's `device`, or anything else.
 * @param navigator - The page's `navigator`, when there is one.
 * @returns The model and where it came from.
 */
function modelOf(
  device: unknown,
  navigator: Navigator | undefined
): Pick<DeviceReading, "model" | "modelFrom"> {
  const shellModel = field(device, "model");
  const trimmed = typeof shellModel === "string" ? shellModel.trim() : "";

  if (trimmed !== "") return { model: trimmed, modelFrom: "shell" };

  const userAgent: unknown =
    navigator === undefined ? undefined : Reflect.get(navigator, "userAgent");
  const token = typeof userAgent === "string" ? uaModel(userAgent) : undefined;

  return token === undefined ? { model: null, modelFrom: null } : { model: token, modelFrom: "ua" };
}

/**
 * The RAM in GB: the shell's installed size, else Chrome's coarse `deviceMemory`.
 *
 * @param device - The shell's `device`, or anything else.
 * @param navigator - The page's `navigator`, when there is one.
 * @returns The size and where it came from.
 */
function ramOf(
  device: unknown,
  navigator: Navigator | undefined
): Pick<DeviceReading, "ramGb" | "ramFrom"> {
  const shellRam = gigabytesOf(field(device, "ramGb"));

  if (shellRam !== undefined) return { ramGb: shellRam, ramFrom: "shell" };

  const browserRam =
    navigator === undefined ? undefined : gigabytesOf(Reflect.get(navigator, "deviceMemory"));

  return browserRam === undefined
    ? { ramGb: null, ramFrom: null }
    : { ramGb: browserRam, ramFrom: "browser" };
}

/**
 * Reads the device now, each field from the first source that has a value. The shell's model is
 * trimmed and keeps its case; its `ramGb` is the installed size rounded up. The page's are the
 * Android user-agent token and Chrome's `deviceMemory`, which is coarser. An old shell (`device`
 * `null`, or no `ramGb`) falls through per field. Every call reads anew and returns a new object.
 *
 * @returns The model and the RAM, `null` where no source has one, and where each came from.
 */
export function readDevice(): DeviceReading {
  const device = field(shellOfVersionOne(), "device");
  const navigator = typeof globalThis.navigator === "undefined" ? undefined : globalThis.navigator;

  return { ...modelOf(device, navigator), ...ramOf(device, navigator) };
}
