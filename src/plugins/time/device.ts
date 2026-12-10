/* eslint-disable unicorn/no-null -- the device is JSON-shaped: a value no source gave is `null`, never 0 or "". */
/**
 * @file time — the one reader of the phone's model and RAM, stateless. Each field on its own, the
 * first source with a value answers: the native shell's `device` (`__MOKU_NATIVE__` of version 1,
 * so the iOS shell counts), then the page's `navigator` (the Android model token of the user agent,
 * Chrome's `deviceMemory`). `device()` of platform and the performance log of the renderer both read
 * it through `readDevice()` (the log for where each value came from), so they agree; it lives here
 * because both already import from `time`, and the renderer cannot depend on platform.
 */
import { field } from "./native";
import { shellOfVersionOne } from "./shell";

/** What follows the Android model in a user agent: `…; SM-A266B Build/…`. */
const UA_BUILD = " Build/";

/**
 * A device and where each of its values came from: the perf log writes the sources.
 *
 * @example
 * ```ts
 * // A Galaxy A26 in an Android WebView with no shell: the user agent names it, the browser rounds the RAM.
 * const reading: DeviceReading = { model: "SM-A266B", modelFrom: "ua", ramGb: 4, ramFrom: "browser" };
 * ```
 */
export type DeviceReading = {
  /** The model, `null` when no source names it. */
  readonly model: string | null;
  /** The RAM in GB, `null` when no source has one. */
  readonly ramGb: number | null;
  /** Where `model` came from: the shell's `device`, the page's user agent, or `null` for no source. */
  readonly modelFrom: "shell" | "ua" | null;
  /** Where `ramGb` came from: the shell's `device`, the browser's `deviceMemory`, or `null` for no source. */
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
 * @param device - The shell's `device` object, or any value when the shell gave none.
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
 * @param device - The shell's `device` object, or any value when the shell gave none.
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
 * @example
 * ```ts
 * readDevice(); // { model: "SM-A266B", modelFrom: "shell", ramGb: 6, ramFrom: "shell" }
 * ```
 */
export function readDevice(): DeviceReading {
  const device = field(shellOfVersionOne(), "device");
  const navigator = typeof globalThis.navigator === "undefined" ? undefined : globalThis.navigator;

  return { ...modelOf(device, navigator), ...ramOf(device, navigator) };
}
