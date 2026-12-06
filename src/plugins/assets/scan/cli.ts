/**
 * @file assets plugin, build time — the command line of the scanner, the packer and the string
 * tools. It is the only file here that touches the terminal: the scan, the emitters, the key rule
 * and the packer report back instead of printing. Output goes through the branded console of
 * `@moku-labs/common`, and `runCli` returns the exit code instead of taking it. The string tools
 * of i18n (compile, export, import) come in as a parameter: i18n sits above assets, so the door
 * `src/assets.ts` hands them over instead of this file importing them.
 */
import path from "node:path";
import { createBrandConsole } from "@moku-labs/common/cli";
import type { Manifest, ManifestBundle } from "../types";
import { CACHE_FOLDER } from "./pack/cache";
import { ASTC_EDGE, type AstcTry, type TriedPage } from "./pack/compress";
import { type PackResult, packAssets } from "./pack/pack";
import { applyOutputs, scanAssets } from "./scan";

const MANIFEST_FILE = "manifest.json";

const KEYS_FILE = path.join("generated", "assets.ts");

/** The locale translators read from when `--source` names none. */
const DEFAULT_SOURCE = "en";

/** The extension of an exchange file: the export writes `<dir>/<locale>.json`. */
const EXCHANGE_EXTENSION = ".json";

/** What `--density` takes, as its refusal names it. */
const DENSITY_VALUE = "a number above 0";

/** What `--astc-edge` takes. */
const EDGE_VALUE = "a number of 0 or more";

/** The note of a pack run that has drawn sizes and no density: nothing shrinks. */
const NO_DENSITY_NOTE = "drawn is read only with assets.density.";

/**
 * The part of the branded console the scanner writes through. A `BrandConsole` fits it, and a
 * test passes a recorder instead.
 */
export type ScanUi = {
  /** Writes one neutral line. */
  info(message: string): void;
  /** Writes one warning line. */
  warn(message: string): void;
  /** Writes one error line. */
  error(message: string, cause?: unknown): void;
};

/** What one strings compile reports back. `CompileReport` of i18n has this shape. */
export type StringsReport = {
  /** True when an output on disk differs from what the compile produced. */
  changed: boolean;
  /** Every locale a feature brought a file for, sorted. */
  locales: readonly string[];
  /** Every message key, sorted. */
  keys: readonly string[];
  /** One line per key a locale lacks. Nothing here stops a build. */
  notes: readonly string[];
};

/**
 * Compiles the feature strings of a root into a folder, or checks them in a check run; with
 * `pseudo` it writes the pseudo-locale `en-XA` too, and with `layers` it walks the `strings/` of
 * every layer as well. `compileStrings` of i18n fits it, and a test passes a stub instead.
 *
 * @example
 * ```ts
 * // A test of a wrapper script: a game with one English key.
 * const compile: StringsCompiler = async () => ({ changed: false, locales: ["en"], keys: ["hud.title"], notes: [] });
 * // runCli passes { check: false, pseudo: true, layers: { shared: "ui" } } for "--pseudo --layer shared=ui"
 * ```
 */
export type StringsCompiler = (
  root: string,
  out: string,
  options: { check: boolean; pseudo: boolean; layers?: Readonly<Record<string, string>> }
) => Promise<StringsReport>;

/**
 * Writes one exchange file per locale for the translators into a folder, and reports how many
 * keys each locale lacks. `exportStrings` of i18n fits it, and a test passes a stub instead.
 *
 * @example
 * ```ts
 * // A test of a wrapper script: two locales, Russian three keys short.
 * const exportStub: StringsExporter = async () => ({ locales: ["en", "ru"], missing: { en: 0, ru: 3 } });
 * ```
 */
export type StringsExporter = (
  root: string,
  dir: string,
  options: { source: string; layers?: Readonly<Record<string, string>> }
) => Promise<{ locales: readonly string[]; missing: Readonly<Record<string, number>> }>;

/**
 * Takes the translated exchange files of a folder back into the string files of the features,
 * then compiles into `out`. It reports the totals of the run: the locales read, the keys written
 * and the feature files rewritten. `importStrings` of i18n fits it, and a test passes a stub.
 *
 * @example
 * ```ts
 * // A test of a wrapper script: the Russian file brought two hud texts.
 * const importStub: StringsImporter = async () => ({ locales: ["ru"], keys: 2, files: ["features/hud/strings/ru.json"] });
 * ```
 */
export type StringsImporter = (
  root: string,
  dir: string,
  options: {
    source: string;
    pseudo: boolean;
    out: string;
    layers?: Readonly<Record<string, string>>;
  }
) => Promise<{ locales: readonly string[]; keys: number; files: readonly string[] }>;

/**
 * The string tools of i18n the command line runs: the compile of every dev and pack run, the
 * export of `--export` and the import of `--import`. The door `src/assets.ts` passes the real
 * three.
 *
 * @example
 * ```ts
 * // src/assets.ts hands the i18n tools to the command line.
 * const strings: StringsTools = { compile: compileStrings, exportStrings, importStrings };
 * await runCli(["--root", "src", "--export", "translations"], strings); // 0
 * ```
 */
export type StringsTools = {
  compile: StringsCompiler;
  exportStrings: StringsExporter;
  importStrings: StringsImporter;
};

/** What one import reports back, as its console line reads it. */
type ImportTotals = Awaited<ReturnType<StringsImporter>>;

/** A layer map: folder under the root to the name its keys and bundles take. */
type Layers = Readonly<Record<string, string>>;

/** What the flags asked for. */
type Options = {
  root: string;
  manifest: string;
  keys: string;
  check: boolean;
  /** The pack folder of `--pack`, or `undefined` for a dev run. */
  pack: string | undefined;
  /** False after `--no-cache`. */
  cache: boolean;
  /** True after `--pseudo`: the compile writes the pseudo-locale `en-XA` too. */
  pseudo: boolean;
  /** The locale translators read from, `--source`. `"en"` by default. */
  source: string;
  /** The folder of `--export`, resolved, or `undefined`. */
  exportDir: string | undefined;
  /** The folder of `--import`, resolved, or `undefined`. */
  importDir: string | undefined;
  /** The layers of every `--layer`, folder to name. Empty by default. */
  layers: Layers;
  /** Canvas px a unit of `--density`, read by a pack run only; `undefined` when not given. */
  density: number | undefined;
  /** False after `--no-astc`: a pack writes marked pictures as WebP only. */
  astc: boolean;
  /** What `--astc-try` asks of a pack. */
  astcTry: AstcTry | undefined;
  /** Prints what every main page would be as ASTC, and writes no pack. */
  astcReport: boolean;
};

/** The flags that take a value: a path, or the locale of `--source`. */
type ValueFlag =
  | "--root"
  | "--manifest"
  | "--keys"
  | "--pack"
  | "--export"
  | "--import"
  | "--source"
  | "--density"
  | "--astc-try"
  | "--astc-edge";

/** The flags that stand alone. */
type Switch = "--check" | "--no-cache" | "--pseudo" | "--no-astc" | "--astc-report";

/** The flags as they were given, before anything is resolved. */
type Flags = {
  values: Partial<Record<ValueFlag, string>>;
  switches: ReadonlySet<Switch>;
  /** The values of every `--layer`, in order: the one flag that repeats. */
  layers: readonly string[];
};

/** The flag that maps a folder under the root to the name its keys take. It repeats. */
const LAYER_FLAG = "--layer";

/**
 * Wraps a command line problem in the message shape of the framework.
 *
 * @param message - One sentence naming the option.
 * @returns The error to throw.
 */
function problem(message: string): Error {
  return new Error(`[game] assets: ${message}`);
}

/**
 * Reads the message of anything that was thrown.
 *
 * @param failure - What the `catch` caught.
 * @returns The message.
 */
function messageOf(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure);
}

/**
 * Tells whether an argument is one of the flags that take a value.
 *
 * @param flag - The argument.
 * @returns True for the path flags, `--source` and `--density`.
 */
function isValueFlag(flag: string | undefined): flag is ValueFlag {
  return (
    flag === "--root" ||
    flag === "--manifest" ||
    flag === "--keys" ||
    flag === "--pack" ||
    flag === "--export" ||
    flag === "--import" ||
    flag === "--source" ||
    flag === "--density" ||
    flag === "--astc-try" ||
    flag === "--astc-edge"
  );
}

/**
 * Names what a flag that takes a value takes, for its refusal.
 *
 * @param flag - The flag.
 * @returns `a locale`, `a number above 0` or `a path`.
 * @example
 * ```ts
 * valueWord("--source"); // "a locale"
 * ```
 */
function valueWord(flag: ValueFlag): string {
  if (flag === "--source") return "a locale";
  if (flag === "--density") return DENSITY_VALUE;
  if (flag === "--astc-try") return 'page ids or "passing"';
  if (flag === "--astc-edge") return EDGE_VALUE;

  return "a path";
}

/**
 * Tells whether an argument is one of the flags that stand alone.
 *
 * @param flag - The argument.
 * @returns True for `--check`, `--no-cache`, `--pseudo`, `--no-astc` and `--astc-report`.
 */
function isSwitch(flag: string | undefined): flag is Switch {
  return (
    flag === "--check" ||
    flag === "--no-cache" ||
    flag === "--pseudo" ||
    flag === "--no-astc" ||
    flag === "--astc-report"
  );
}

/**
 * Reads the value after a flag that takes one: the next argument, unless it is missing or is
 * another flag.
 *
 * @param argv - The arguments after the script name.
 * @param at - Where the flag is.
 * @param what - What the value is, as the refusal names it: `a path`, `a locale`.
 * @returns The value.
 * @throws {Error} When the value is missing or is another flag.
 * @example
 * ```ts
 * valueAt(["--root", "src"], 0, "a path"); // "src"
 * ```
 */
function valueAt(argv: readonly string[], at: number, what: string): string {
  const value = argv[at + 1];

  if (value === undefined || value.startsWith("--")) {
    throw problem(`"${String(argv[at])}" needs ${what}.`);
  }

  return value;
}

/**
 * Reads the flags as they were given.
 *
 * @param argv - The arguments after the script name.
 * @returns The value of each flag that takes one, the switches and the `--layer` values.
 * @throws {Error} When an option is unknown or misses its value.
 */
function readFlags(argv: readonly string[]): Flags {
  const values: Partial<Record<ValueFlag, string>> = {};
  const switches = new Set<Switch>();
  const layers: string[] = [];
  let index = 0;

  while (index < argv.length) {
    const flag = argv[index];

    // A switch stands alone.
    if (isSwitch(flag)) {
      switches.add(flag);
      index += 1;
      continue;
    }

    // `--layer` repeats: every value is kept, in order.
    if (flag === LAYER_FLAG) {
      layers.push(valueAt(argv, index, '"<folder>[=<name>]"'));
      index += 2;
      continue;
    }

    // Every other flag takes one value; the last one given wins.
    if (!isValueFlag(flag)) throw problem(`unknown option "${String(flag)}".`);

    values[flag] = valueAt(argv, index, valueWord(flag));
    index += 2;
  }

  return { values, switches, layers };
}

/**
 * Reads the `--layer` values into the layer map. `shared=ui` maps the folder to the name,
 * `shared` alone maps it to itself. Only the syntax is checked here; the scan refuses a folder or
 * a name that cannot be a layer.
 *
 * @param raw - The values as given, in order.
 * @returns Folder to name.
 * @throws {Error} When a value has an empty side or a folder repeats.
 * @example
 * ```ts
 * parseLayers(["shared=ui", "common"]); // { shared: "ui", common: "common" }
 * ```
 */
function parseLayers(raw: readonly string[]): Record<string, string> {
  const layers = new Map<string, string>();

  for (const value of raw) {
    const cut = value.indexOf("=");
    const folder = cut === -1 ? value : value.slice(0, cut);
    const name = cut === -1 ? value : value.slice(cut + 1);

    if (folder === "" || name === "" || name.includes("=")) {
      throw problem(`"--layer ${value}" needs a folder and a name: "<folder>[=<name>]".`);
    }

    if (layers.has(folder)) throw problem(`"--layer" names the folder "${folder}" twice.`);

    layers.set(folder, name);
  }

  return Object.fromEntries(layers);
}

/**
 * The layer member of the options a tool is handed: none for a run without `--layer`, so such a
 * run calls every tool exactly as before layers existed.
 *
 * @param layers - The layers of the run.
 * @returns `{ layers }`, or an empty object when there is no layer.
 * @example
 * ```ts
 * withLayers({}); // {}
 * withLayers({ shared: "ui" }); // { layers: { shared: "ui" } }
 * ```
 */
function withLayers(layers: Layers): { layers?: Layers } {
  return Object.keys(layers).length === 0 ? {} : { layers };
}

/**
 * Refuses `--astc-try` outside a pack with ASTC, and `--astc-edge` alone.
 *
 * @param flags - The flags as they were given.
 * @throws {Error} When they do not go together.
 */
function refuseAstcTry(flags: Flags): void {
  const { values, switches } = flags;

  const isReport = switches.has("--astc-report");
  const hasTry = values["--astc-try"] !== undefined;

  if (isReport && hasTry) {
    throw problem('"--astc-report" looks at every page; drop "--astc-try".');
  }

  // Neither: only a lonely --astc-edge is wrong.
  if (!isReport && !hasTry) {
    if (values["--astc-edge"] === undefined) return;

    throw problem('"--astc-edge" goes with "--astc-try".');
  }

  const flag = isReport ? "--astc-report" : "--astc-try";

  if (values["--pack"] === undefined) throw problem(`"${flag}" goes with "--pack".`);
  if (switches.has("--no-astc")) throw problem(`"${flag}" needs ASTC; drop "--no-astc".`);
}

/**
 * Refuses the flags that do not go together, before anything is read or written. An exchange
 * with the translators runs alone; only `--pseudo` may join an import, because the compile after
 * it writes the pseudo-locale too.
 *
 * @param flags - The flags as they were given.
 * @throws {Error} When two flags do not go together.
 */
function refuseConflicts(flags: Flags): void {
  const { values, switches } = flags;
  const exporting = values["--export"] !== undefined;
  const importing = values["--import"] !== undefined;
  const packing = values["--pack"] !== undefined;

  if (exporting || importing) {
    const joined =
      (exporting && importing) ||
      packing ||
      switches.has("--check") ||
      (exporting && switches.has("--pseudo"));

    if (joined) throw problem('"--export" and "--import" run alone; drop the other flags.');

    return;
  }

  if (values["--source"] !== undefined) {
    throw problem('"--source" goes with "--export" or "--import".');
  }

  if (packing && switches.has("--pseudo")) {
    throw problem('"--pseudo" is for a dev run; drop it from "--pack".');
  }

  refuseAstcTry(flags);

  if (packing && switches.has("--check")) throw problem('"--pack" writes files; drop "--check".');
}

/**
 * Reads the value of `--density`: a finite number above 0.
 *
 * @param given - The value of the flag, or `undefined` when it was not given.
 * @returns The density, or `undefined`.
 * @throws {Error} When the value is not a finite number above 0.
 * @example
 * ```ts
 * densityOf("3"); // 3
 * ```
 */
function densityOf(given: string | undefined): number | undefined {
  if (given === undefined) return undefined;

  const density = Number(given);

  if (!Number.isFinite(density) || density <= 0)
    throw problem(`"--density" needs ${DENSITY_VALUE}.`);

  return density;
}

/**
 * Reads `--astc-try` and `--astc-edge`. `moku-game` checks them before it starts this command line (`src/app/astc-try.ts`);
 * this one is run by other tools too, so it checks them itself.
 *
 * @param pages - The value of `--astc-try`: page ids apart by commas, or `passing`.
 * @param edge - The value of `--astc-edge`.
 * @returns What the pack tries, or `undefined` without the flag.
 * @throws {Error} When there is no id, or the limit is not a number of 0 or more.
 * @example
 * ```ts
 * readAstcTry("ui/main-0, ui/main-1", undefined); // { pages: ["ui/main-0", "ui/main-1"], edge: 0.97 }
 * ```
 */
function readAstcTry(pages: string | undefined, edge: string | undefined): AstcTry | undefined {
  if (pages === undefined) return undefined;

  const ids = pages
    .split(",")
    .map(id => id.trim())
    .filter(id => id !== "");
  const limit = edge === undefined ? ASTC_EDGE : Number(edge);

  const isPassing = ids.length === 1 && ids[0] === "passing";

  if (ids.length === 0) throw problem('"--astc-try" needs page ids or "passing".');
  if (!Number.isFinite(limit) || limit < 0) throw problem(`"--astc-edge" needs ${EDGE_VALUE}.`);

  return { pages: isPassing ? "passing" : ids, edge: limit };
}

/**
 * Resolves a folder flag against the working directory.
 *
 * @param given - The value of the flag, or `undefined` when it was not given.
 * @returns The absolute path, or `undefined`.
 */
function resolveGiven(given: string | undefined): string | undefined {
  return given === undefined ? undefined : path.resolve(given);
}

/**
 * Reads the flags. `--keys` defaults to `generated/assets.ts` inside the root; `--manifest` to
 * `manifest.json` inside the root, or inside the pack folder with `--pack`; `--source` to `"en"`.
 * `--density` and `--no-astc` are read by a pack run only; a dev run ignores them.
 *
 * @param argv - The arguments after the script name.
 * @returns The resolved paths, the folders of the three modes, the switches, the layers and the
 *   density.
 * @throws {Error} When an option is unknown, misses its value, does not go with another, a
 *   `--layer` value is not `<folder>[=<name>]`, or `--density` is not a number above 0.
 */
function parseArgv(argv: readonly string[]): Options {
  const flags = readFlags(argv);

  refuseConflicts(flags);

  const { values, switches } = flags;
  const root = path.resolve(values["--root"] ?? ".");
  const pack = resolveGiven(values["--pack"]);

  return {
    root,
    manifest: path.resolve(values["--manifest"] ?? path.join(pack ?? root, MANIFEST_FILE)),
    keys: path.resolve(values["--keys"] ?? path.join(root, KEYS_FILE)),
    check: switches.has("--check"),
    pack,
    cache: !switches.has("--no-cache"),
    pseudo: switches.has("--pseudo"),
    source: values["--source"] ?? DEFAULT_SOURCE,
    exportDir: resolveGiven(values["--export"]),
    importDir: resolveGiven(values["--import"]),
    layers: parseLayers(flags.layers),
    density: densityOf(values["--density"]),
    astc: !switches.has("--no-astc"),
    astcTry: readAstcTry(
      switches.has("--astc-report") ? "passing" : values["--astc-try"],
      values["--astc-edge"]
    ),
    astcReport: switches.has("--astc-report")
  };
}

/**
 * Counts a thing in words, so the summary reads as a sentence.
 *
 * @param count - How many.
 * @param word - The singular.
 * @returns The count and the word.
 */
function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

/**
 * Sums up what the scan found, for the closing line.
 *
 * @param manifest - What the scan produced.
 * @returns The summary line.
 */
function summary(manifest: Manifest): string {
  const bundles = Object.values(manifest.bundles);
  let files = 0;
  let mb = 0;

  for (const bundle of bundles) {
    files += bundle.files.length;
    mb += bundle.mb;
  }

  return `${plural(bundles.length, "bundle")}, ${plural(files, "file")}, ${Math.round(mb * 1000) / 1000} MB of textures.`;
}

/**
 * Names both output files, for the lines about them.
 *
 * @param options - The resolved paths.
 * @returns The two paths in one phrase.
 */
function outputNames(options: Options): string {
  return `"${options.manifest}" and "${options.keys}"`;
}

/**
 * One line about the compiled strings.
 *
 * @param report - What the compile produced.
 * @returns The line for the console.
 * @example
 * ```ts
 * stringsSummary({ changed: false, locales: ["en", "ru"], keys: ["a", "b"], notes: [] }); // "2 strings in 2 locales (en, ru)."
 * ```
 */
function stringsSummary(report: StringsReport): string {
  return `${report.keys.length} strings in ${report.locales.length} locales (${report.locales.join(", ")}).`;
}

/**
 * One line about one exported locale: its file and how many keys it lacks.
 *
 * @param dir - The export folder, resolved.
 * @param locale - The locale of the file.
 * @param missing - How many keys have no text in that locale.
 * @returns The line for the console.
 * @example
 * ```ts
 * exportLine("/game/translations", "ru", 3); // 'exported "/game/translations/ru.json": 3 missing.'
 * ```
 */
function exportLine(dir: string, locale: string, missing: number): string {
  const file = path.join(dir, locale + EXCHANGE_EXTENSION);

  return `exported "${file}": ${missing} missing.`;
}

/**
 * One line about an import. The importer reports the totals of the run, so one line sums up
 * every locale: the folder, the locales read, the keys written and the feature files rewritten.
 *
 * @param dir - The import folder, resolved.
 * @param report - What the import wrote.
 * @returns The line for the console.
 * @example
 * ```ts
 * importLine("/game/translations", { locales: ["ru"], keys: 3, files: ["a.json", "b.json"] });
 * // 'imported "/game/translations" (ru): 3 keys into 2 files.'
 * ```
 */
function importLine(dir: string, report: ImportTotals): string {
  const locales = report.locales.length === 0 ? "" : ` (${report.locales.join(", ")})`;

  return (
    `imported "${dir}"${locales}: ` +
    `${plural(report.keys, "key")} into ${plural(report.files.length, "file")}.`
  );
}

/**
 * One line about a packed bundle.
 *
 * @param name - Name of the bundle.
 * @param bundle - The packed bundle.
 * @returns The line for the console.
 * @example
 * ```ts
 * bundleLine("orders", { feature: "orders", tier: "scene", mb: 0.253, files: [] });
 * // "packed orders: 0 pages, 0 loose, 0 fonts, 0 sounds, 0.253 MB"
 * ```
 */
function bundleLine(name: string, bundle: ManifestBundle): string {
  const pages = bundle.pages?.length ?? 0;
  const loose = bundle.files.filter(file => file.kind === undefined && file.path !== undefined);
  const fonts = bundle.files.filter(file => file.kind === "font").length;
  const sounds = bundle.files.filter(file => file.kind === "audio").length;

  return (
    `packed ${name}: ${plural(pages, "page")}, ${loose.length} loose, ` +
    `${plural(fonts, "font")}, ${plural(sounds, "sound")}, ${bundle.mb} MB`
  );
}

/**
 * The part of the closing line of a pack that names what was shrunk, when anything was.
 *
 * @param result - What the pack wrote.
 * @returns `, shrunk N (−X MB)`, or `""` when nothing was shrunk.
 * @example
 * ```ts
 * shrunkPart({ manifest: { version: 2, bundles: {} }, pages: 0, loose: 0, bytes: 0, cacheHits: 0, notes: [], shrunk: 2, savedMb: 1.5, astc: { pictures: 0, ktx2Mb: 0 }, large: 0, largeMb: 0 });
 * // ", shrunk 2 (−1.5 MB)"
 * ```
 */
function shrunkPart(result: PackResult): string {
  return result.shrunk > 0 ? `, shrunk ${result.shrunk} (−${result.savedMb} MB)` : "";
}

/**
 * The part of the closing line of a pack that names the large copies of pictures with two drawn sizes, when it wrote
 * any.
 *
 * @param result - What the pack wrote.
 * @returns `, large copies N (X MB)`, or `""` when there is none.
 * @example
 * ```ts
 * largePart({ ...result, large: 2, largeMb: 0.282 }); // ", large copies 2 (0.282 MB)"
 * ```
 */
function largePart(result: PackResult): string {
  return result.large > 0 ? `, large copies ${result.large} (${result.largeMb} MB)` : "";
}

/**
 * The line of a pack about the loose pictures that share one texture at runtime (`twin`, F302). No line for a pack
 * that marked none.
 *
 * @param result - What the pack wrote.
 * @returns The line, or `undefined`.
 * @example
 * ```ts
 * sharedLine({ ...result, shared: { pictures: 3, textures: 1 } }); // "3 loose pictures share 1 texture (twin)"
 * ```
 */
function sharedLine(result: PackResult): string | undefined {
  const shared = result.shared;

  if (shared === undefined || shared.pictures === 0) return undefined;

  return `${shared.pictures} loose pictures share ${plural(shared.textures, "texture")} (twin)`;
}

/**
 * The line of a pack about ASTC: the pictures and MB of KTX2 it wrote, or, after `--no-astc`, how many marked
 * pictures went out as WebP only. No line for a pack that marks nothing.
 *
 * @param result - What the pack wrote.
 * @param astc - False after `--no-astc`.
 * @param marked - How many pictures the scan marked.
 * @returns The line, or `undefined`.
 * @example
 * ```ts
 * astcLine({ ...result, astc: { pictures: 2, ktx2Mb: 1.25 } }, true, 2); // "astc: 2 pictures, 1.25 MB of KTX2"
 * ```
 */
function astcLine(result: PackResult, astc: boolean, marked: number): string | undefined {
  if (!astc) {
    return marked > 0
      ? `astc: off (--no-astc), ${plural(marked, "marked picture")} packed as WebP only`
      : undefined;
  }

  const { pictures, ktx2Mb } = result.astc;

  return pictures > 0 ? `astc: ${plural(pictures, "picture")}, ${ktx2Mb} MB of KTX2` : undefined;
}

/**
 * Counts the pictures a scan marked for ASTC.
 *
 * @param manifest - The manifest of the scan.
 * @returns How many files carry `astc: true`.
 */
function markedCount(manifest: Manifest): number {
  return Object.values(manifest.bundles).reduce(
    (count, bundle) => count + bundle.files.filter(file => file.astc === true).length,
    0
  );
}

/**
 * Tells whether a scan gave any texture a drawn size.
 *
 * @param manifest - The manifest of the scan.
 * @returns True when a file carries `drawn`.
 */
function hasDrawn(manifest: Manifest): boolean {
  return Object.values(manifest.bundles).some(bundle =>
    bundle.files.some(file => file.drawn !== undefined)
  );
}

/**
 * The closing line of a pack: where the manifest went, what the folder holds, what was shrunk, the large copies
 * and what the cache gave.
 *
 * @param file - Path of the packed manifest.
 * @param result - What the pack wrote.
 * @param cache - False after `--no-cache`.
 * @returns The line for the console.
 */
function packSummary(file: string, result: PackResult, cache: boolean): string {
  const files = Object.values(result.manifest.bundles).flatMap(bundle => bundle.files);
  const fonts = files.filter(entry => entry.kind === "font").length;
  const sounds = files.filter(entry => entry.kind === "audio").length;
  const hits = cache ? `${result.cacheHits} of ${plural(result.pages, "page")}` : "off";

  return (
    `wrote "${file}": ${plural(result.pages, "page")}, ${plural(result.loose, "loose file")}, ` +
    `${plural(fonts, "font")}, ${plural(sounds, "sound")}, ${Math.round(result.bytes / 1024)} KB` +
    `${shrunkPart(result)}${largePart(result)}. cache: ${hits}.`
  );
}

/**
 * The dev run of `bun run assets:keys`: walk the features and the layers, write the manifest and
 * the key module, then compile the strings next to the key module (the pseudo-locale too with
 * `--pseudo`). With `--check` nothing is written and a difference fails the run.
 *
 * @param options - The parsed flags.
 * @param compile - The strings compiler.
 * @param ui - Where the lines go.
 * @returns The exit code: `1` when `--check` found a difference, else `0`.
 * @throws {Error} When the scan or the compile fails.
 */
async function runKeys(options: Options, compile: StringsCompiler, ui: ScanUi): Promise<number> {
  const { manifest, changed, notes } = await scanAssets({
    root: options.root,
    manifest: options.manifest,
    keys: options.keys,
    write: !options.check,
    ...withLayers(options.layers)
  });

  // The strings live next to the key module: one generated folder per game.
  const strings = await compile(options.root, path.dirname(options.keys), {
    check: options.check,
    pseudo: options.pseudo,
    ...withLayers(options.layers)
  });

  for (const note of [...notes, ...strings.notes]) ui.warn(note);

  if ((changed || strings.changed) && options.check) {
    ui.error(
      `${changed ? outputNames(options) : "the generated strings"} are out of date.\n` +
        '  Run "bun run assets:keys" and commit the result.'
    );

    return 1;
  }

  ui.info(changed ? `wrote ${outputNames(options)}.` : `${outputNames(options)} are up to date.`);
  ui.info(summary(manifest));
  if (strings.keys.length > 0) ui.info(stringsSummary(strings));

  return 0;
}

/**
 * Prints what `--astc-try` did: one line per page, and under it its frames that are worse than their WebP by more than
 * the limit, the worst first.
 *
 * @param result - What the pack wrote.
 * @param edge - The limit.
 * @param ui - Where the lines go.
 */
function reportTried(result: PackResult, edge: number, ui: ScanUi): void {
  for (const page of result.astcTry ?? []) {
    const state = page.taken ? `as ASTC, ${page.mb} MB` : "stays WebP";
    const line =
      `astc try: "${page.id}" ${state}, ${page.worse} of ${plural(page.frames, "frame")} ` +
      `worse than its WebP by more than ${edge}`;

    if (!page.taken || page.worse === 0) ui.info(line);
    else ui.warn(line);

    if (!page.taken) continue;

    for (const frame of page.worst) {
      ui.warn(`  ${frame.key}  edge ${frame.webp.toFixed(2)} → ${frame.astc.toFixed(2)}`);
    }
  }
}

/** How many worse frames of a page a pack lists. */
const LISTED_FRAMES = 10;

/**
 * Warns about the frames of the compressed pages (`astcAtlas`) that are worse than their WebP by more than
 * `ASTC_EDGE`, and says how to keep one plain. Never stops a pack.
 *
 * @param result - What the pack wrote.
 * @param ui - Where the lines go.
 */
function warnAtlas(result: PackResult, ui: ScanUi): void {
  for (const page of result.astcAtlas ?? []) {
    if (page.worse === 0) continue;

    const bundle = page.id.slice(0, page.id.lastIndexOf("/")).replace(/@large$/, "");
    const verb = page.worse === 1 ? "is" : "are";

    ui.warn(
      `"${page.id}" as ASTC: ${plural(page.worse, "frame")} ${verb} worse than its WebP by more than ${ASTC_EDGE}.`
    );

    for (const frame of page.worst.slice(0, LISTED_FRAMES)) {
      ui.warn(`  ${frame.key}  edge ${frame.webp.toFixed(2)} → ${frame.astc.toFixed(2)}`);
    }

    if (page.worse > LISTED_FRAMES) {
      ui.warn(`  and ${page.worse - LISTED_FRAMES} more: moku-game astc`);
    }

    ui.warn(`  To keep one plain, add it to astcAtlas.except of "${bundle}".`);
  }
}

/** What a path inside a feature or a layer has before the part a glob is written against. */
const ASSETS_FOLDER = "/assets/";

/** The head of the report of `--astc-report`. */
const REPORT_HEAD = [
  "page",
  "MB",
  "as ASTC",
  "pages",
  "frames",
  "worse",
  "worst edge",
  "passes",
  "astcAtlas"
] as const;

/**
 * Lists the pictures of a page that do not pass as globs for `astcAtlas.except`: the path inside `assets/`.
 *
 * @param page - The page.
 * @param paths - Asset key to the path of the scan.
 * @returns The globs, each once, sorted.
 */
function exceptOf(page: TriedPage, paths: ReadonlyMap<string, string>): string[] {
  const globs = page.worst.flatMap(frame => {
    const file = paths.get(frame.key.replace(/#large$/, ""));
    const at = file?.indexOf(ASSETS_FOLDER) ?? -1;

    return file === undefined || at === -1 ? [] : [file.slice(at + ASSETS_FOLDER.length)];
  });

  return [...new Set(globs)].toSorted((left, right) => left.localeCompare(right));
}

/**
 * The path of every picture of a scan by its key.
 *
 * @param manifest - The manifest of the scan.
 * @returns Asset key to path.
 */
function pathsOf(manifest: Manifest): ReadonlyMap<string, string> {
  return new Map(
    Object.values(manifest.bundles).flatMap(bundle =>
      bundle.files.flatMap(file =>
        file.path === undefined ? [] : [[file.key, file.path] as const]
      )
    )
  );
}

/**
 * The cells of one row of the report.
 *
 * @param page - The page.
 * @param isOn - Whether its bundle has `astcAtlas`.
 * @returns One cell per column of `REPORT_HEAD`.
 */
function reportRow(page: TriedPage, isOn: boolean): string[] {
  return [
    page.id,
    String(page.rgbaMb),
    String(page.mb),
    String(page.pages),
    String(page.frames),
    String(page.worse),
    `+${Math.max(0, page.excess).toFixed(2)}`,
    page.worse === 0 ? "yes" : "no",
    isOn ? "on" : "-"
  ];
}

/**
 * Pads a row of the report: the page on the left, the numbers on the right.
 *
 * @param cells - The cells.
 * @param widths - The width of every column.
 * @returns The line.
 * @example
 * ```ts
 * formatRow(["ui", "1"], [4, 3]); // "ui      1"
 * ```
 */
function formatRow(cells: readonly string[], widths: readonly number[]): string {
  return cells
    .map((cell, column) =>
      column === 0 ? cell.padEnd(widths[0] ?? 0) : cell.padStart(widths[column] ?? 0)
    )
    .join("  ");
}

/**
 * Prints the report of `--astc-report`: one row per main page, and under a page that does not pass an `except` of its
 * worse frames, which makes it pass: a frame's numbers do not depend on the others (`layoutCells`).
 *
 * @param result - What the dry pack found.
 * @param manifest - The manifest of the scan, for the paths of the pictures.
 * @param ui - Where the lines go.
 */
function printReport(result: PackResult, manifest: Manifest, ui: ScanUi): void {
  const paths = pathsOf(manifest);
  const on = result.astcAtlas ?? [];
  const pages = [...(result.astcTry ?? []), ...on];
  const rows = pages.map(page => reportRow(page, on.includes(page)));

  // Pad every column to its widest cell; the page names are on the left.
  const widths = REPORT_HEAD.map((head, column) =>
    Math.max(head.length, ...rows.map(row => row[column]?.length ?? 0))
  );

  ui.info(formatRow(REPORT_HEAD, widths));

  for (const [index, page] of pages.entries()) {
    const globs = exceptOf(page, paths);

    ui.info(formatRow(rows[index] ?? [], widths));
    if (globs.length > 0) ui.info(`  except: ${JSON.stringify(globs).replaceAll('","', '", "')}`);
  }
}

/**
 * The `--astc-report` run: a dry pack with every main page tried, and the report. Nothing of the game is written.
 *
 * @param options - The parsed flags.
 * @param pack - The pack folder, left as it is.
 * @param ui - Where the lines go.
 * @returns The exit code.
 * @throws {Error} When the scan or the pack fails.
 */
async function runReport(options: Options, pack: string, ui: ScanUi): Promise<number> {
  const { manifest } = await scanAssets({
    root: options.root,
    manifest: options.manifest,
    keys: options.keys,
    write: false,
    ...withLayers(options.layers)
  });
  const result = await packAssets({
    root: options.root,
    manifest,
    out: pack,
    manifestFile: options.manifest,
    cache: options.cache ? path.join(process.cwd(), CACHE_FOLDER) : false,
    density: options.density,
    astcTry: options.astcTry,
    dry: true
  });

  printReport(result, manifest, ui);

  return 0;
}

/**
 * The `--pack` run: the same scan and key list as a dev run, the strings compile, then the packer
 * at the density of `--density`, with ASTC unless `--no-astc`. The keys are written as a dev run writes them; the dev manifest
 * is not touched, the packed one goes to `--manifest`. Drawn sizes without a density are one
 * note: nothing shrinks.
 *
 * @param options - The parsed flags, with a pack folder.
 * @param pack - The pack folder.
 * @param compile - The strings compiler.
 * @param ui - Where the lines go.
 * @returns The exit code.
 * @throws {Error} When the scan, the compile or the pack fails.
 */
async function runPack(
  options: Options,
  pack: string,
  compile: StringsCompiler,
  ui: ScanUi
): Promise<number> {
  // A scan that writes nothing: the keys are written below, the manifest is the packer's.
  const scan = await scanAssets({
    root: options.root,
    manifest: options.manifest,
    keys: options.keys,
    write: false,
    ...withLayers(options.layers)
  });

  await applyOutputs([{ file: options.keys, text: scan.keysSource }], true);

  const strings = await compile(options.root, path.dirname(options.keys), {
    check: false,
    pseudo: false,
    ...withLayers(options.layers)
  });

  for (const note of [...scan.notes, ...strings.notes]) ui.warn(note);
  if (options.density === undefined && hasDrawn(scan.manifest)) ui.warn(NO_DENSITY_NOTE);

  const result = await packAssets({
    root: options.root,
    manifest: scan.manifest,
    out: pack,
    manifestFile: options.manifest,
    cache: options.cache ? path.join(process.cwd(), CACHE_FOLDER) : false,
    density: options.density,
    astc: options.astc,
    astcTry: options.astcTry
  });

  for (const [name, bundle] of Object.entries(result.manifest.bundles)) {
    ui.info(bundleLine(name, bundle));
  }

  ui.info(packSummary(options.manifest, result, options.cache));

  const astc = astcLine(result, options.astc, markedCount(scan.manifest));

  if (astc !== undefined) ui.info(astc);
  warnAtlas(result, ui);
  if (options.astcTry !== undefined) reportTried(result, options.astcTry.edge, ui);
  for (const note of result.notes) ui.warn(note);

  const shared = sharedLine(result);

  if (shared !== undefined) ui.info(shared);

  return 0;
}

/**
 * The `--export <dir>` run: the exchange files for the translators and nothing else. No asset
 * scan, no generated module.
 *
 * @param options - The parsed flags.
 * @param dir - The export folder, resolved.
 * @param exportStrings - The strings exporter.
 * @param ui - Where the lines go.
 * @returns The exit code.
 * @throws {Error} When the export fails.
 */
async function runExport(
  options: Options,
  dir: string,
  exportStrings: StringsExporter,
  ui: ScanUi
): Promise<number> {
  const report = await exportStrings(options.root, dir, {
    source: options.source,
    ...withLayers(options.layers)
  });

  for (const locale of report.locales) {
    ui.info(exportLine(dir, locale, report.missing[locale] ?? 0));
  }

  return 0;
}

/**
 * The `--import <dir>` run: the translated files go into the feature string files, and the
 * importer compiles into the folder of the key module. No asset scan.
 *
 * @param options - The parsed flags.
 * @param dir - The import folder, resolved.
 * @param importStrings - The strings importer.
 * @param ui - Where the lines go.
 * @returns The exit code.
 * @throws {Error} When the import or its compile fails.
 */
async function runImport(
  options: Options,
  dir: string,
  importStrings: StringsImporter,
  ui: ScanUi
): Promise<number> {
  const report = await importStrings(options.root, dir, {
    source: options.source,
    pseudo: options.pseudo,
    out: path.dirname(options.keys),
    ...withLayers(options.layers)
  });

  ui.info(importLine(dir, report));

  return 0;
}

/**
 * Runs the asset key scanner: walk the features, write the manifest and the key module, then
 * compile the feature strings next to the key module, or check that all of it is current. With
 * `--pack <dir>` it packs the art for production on the same scan (`--no-cache` for a cold run);
 * `--pseudo` adds the pseudo-locale to a dev run. `--export <dir>` and `--import <dir>` exchange
 * the strings with translators and run alone, from the locale of `--source`.
 * `--layer <folder>[=<name>]` (repeatable) scans a folder under the root like one more feature,
 * its keys and bundles under `<name>` (`<folder>` by default); it goes with every mode.
 * `--density <n>` (canvas px a unit) makes a pack shrink every texture with a drawn size to it.
 * `--no-astc` makes a pack write the pictures marked for ASTC as WebP only (no astcenc needed).
 * Nothing here calls `process.exit`; the caller does.
 *
 * @param argv - The arguments after the script name.
 * @param strings - The string tools of i18n: compile, export and import.
 * @param ui - Where the lines go. The branded console by default.
 * @returns The exit code: `1` when the flags, the scan, the compile, the pack, the export or the
 *   import failed or `--check` found a difference, else `0`.
 * @example
 * ```ts
 * const strings = { compile: compileStrings, exportStrings, importStrings };
 * await runCli(["--root", "src", "--keys", "src/generated/assets.ts", "--pack", "dist/assets"], strings);
 * // 0, and dist/assets holds the pages, the loose files and the packed manifest.json
 * await runCli(["--root", "src", "--export", "translations"], strings);
 * // 0, and translations/ holds one <locale>.json per locale for the translators
 * await runCli(["--root", "src", "--layer", "shared=ui"], strings);
 * // 0, shared/assets/* keyed ui.*, shared/strings/* compiled
 * ```
 */
export async function runCli(
  argv: string[],
  strings: StringsTools,
  ui: ScanUi = createBrandConsole()
): Promise<number> {
  try {
    const options = parseArgv(argv);

    if (options.exportDir !== undefined) {
      return await runExport(options, options.exportDir, strings.exportStrings, ui);
    }

    if (options.importDir !== undefined) {
      return await runImport(options, options.importDir, strings.importStrings, ui);
    }

    if (options.pack !== undefined)
      return options.astcReport
        ? await runReport(options, options.pack, ui)
        : await runPack(options, options.pack, strings.compile, ui);

    return await runKeys(options, strings.compile, ui);
  } catch (error) {
    ui.error(messageOf(error));

    return 1;
  }
}
