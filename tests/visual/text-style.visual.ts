/**
 * @file The browser leg of text styles (F286): labels of the shipped MSDF font on the real engine, the real Pixi and the
 * real GPU, in Chrome, on WebGPU and on WebGL, at resolution 1 and 2. Every gradient scene is read row by row against
 * its stops and every blur scene against the edge, the halo and the colour it should have; a kept picture must equal its
 * live frame; a gradient or a blurred label adds no draw, no text program and no text pipeline; the WebGL capture of a
 * blur scene and of an outline scene is within 8/255 of the WebGPU one on 99.5 % of the pixels. The outline scenes
 * (`text-style/outline.ts`) load two fixture fonts, served under `/outline-fonts/`, and print what they measured; their
 * crops of the sizes 13 and 14 are written beside the captures. WebGL counts its own draw calls. Not a vitest file:
 * `bun tests/visual/text-style.visual.ts`. With `--base <checkout>` the plain set of the page is bundled from that
 * checkout too, and every plain capture must equal the checkout's pixel for pixel, with as many text pipelines.
 * `--out <dir>` writes the captures. Exits 1 when a run fails.
 */
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { launchChrome, loadChromium } from "../../src/visual/leg-browser";
import type { TextStyleResult } from "./text-style/page";

/** The flags of a dev page. */
const DEV = {
  __MOKU_GAME_DEV__: "true",
  __MOKU_GAME_AGENT__: "true",
  __MOKU_GAME_CONTROL__: "true"
};

const RENDERERS = ["webgpu", "webgl"] as const;
const RESOLUTIONS = [1, 2] as const;

/** The share of pixels a WebGL capture must hold to the WebGPU one within `CROSS_OFF`. */
const CROSS_SHARE = 0.995;

/** How far a channel of a WebGL capture may be off the WebGPU one. */
const CROSS_OFF = 8;

/** The text programs of a page: the one SDF program. */
const TEXT_PROGRAMS = 1;

/** The page, and the mini game whose font and picture it loads. */
const PAGE = new URL("text-style/page.ts", import.meta.url).pathname;
const FILES = new URL("../fixtures/mini-game/", import.meta.url).pathname;

/** The fixtures, whose fonts of the outline scenes are served under `/outline-fonts/`. */
const FIXTURES = new URL("../fixtures/", import.meta.url).pathname;

/**
 * A value of the command line.
 *
 * @param flag - The flag before it.
 * @returns The value, or `undefined`.
 */
function argument(flag: string): string | undefined {
  const at = process.argv.indexOf(flag);

  return at === -1 ? undefined : process.argv[at + 1];
}

/**
 * Bundles the page, its engine imports taken from a checkout.
 *
 * @param checkout - The checkout to take `src/` from; this one when left out.
 * @returns The script.
 */
async function bundle(checkout?: string): Promise<string> {
  const built = await Bun.build({
    entrypoints: [PAGE],
    define: DEV,
    target: "browser",
    plugins:
      checkout === undefined
        ? []
        : [
            {
              name: "base-engine",
              setup: build => {
                // The page imports the engine as `../../../src/…` and nothing else does.
                build.onResolve({ filter: /^\.\.\/\.\.\/\.\.\/src\// }, args => ({
                  path: Bun.resolveSync(
                    path.join(checkout, args.path.slice("../../../".length)),
                    checkout
                  )
                }));
              }
            }
          ]
  });
  const [output] = built.outputs;

  if (!built.success || output === undefined) {
    throw new Error(`The page did not bundle.\n  ${built.logs.map(String).join(" ")}.`);
  }

  return output.text();
}

const base = argument("--base");
const out = argument("--out");
const scripts = new Map([["/page.js", await bundle()]]);

if (base !== undefined) scripts.set("/base.js", await bundle(path.resolve(base)));

const server = Bun.serve({
  port: 0,
  fetch: async request => {
    const url = new URL(request.url);
    const script = scripts.get(url.pathname);

    if (script !== undefined) {
      return new Response(script, { headers: { "content-type": "text/javascript" } });
    }

    if (url.pathname.startsWith("/features/")) {
      return new Response(Bun.file(path.join(FILES, url.pathname)));
    }

    if (url.pathname.startsWith("/outline-fonts/")) {
      return new Response(Bun.file(path.join(FIXTURES, url.pathname)));
    }

    const name = url.searchParams.get("script") ?? "page";

    return new Response(
      `<!doctype html><html><body style="margin:0;background:#000"><script type="module" src="/${name}.js"></script></body></html>`,
      { headers: { "content-type": "text/html" } }
    );
  }
});
const browser = await launchChrome(await loadChromium(), undefined);
let failed = 0;

/**
 * Plays the page once.
 *
 * @param renderer - The backend.
 * @param resolution - Device px per CSS px.
 * @param query - More of the query.
 * @returns What the page answered.
 */
async function play(
  renderer: string,
  resolution: number,
  query: string
): Promise<TextStyleResult | { error: string }> {
  const context = await browser.newContext({
    viewport: { width: 480, height: 640 },
    deviceScaleFactor: resolution,
    isMobile: false,
    hasTouch: false
  });

  const page = await context.newPage();

  try {
    await page.goto(`${server.url.href}?renderer=${renderer}${query}`);
    await page.waitForFunction(() => "textStyle" in globalThis, undefined, { timeout: 90_000 });

    return (await page.evaluate(() => Reflect.get(globalThis, "textStyle"), undefined)) as
      | TextStyleResult
      | { error: string };
  } finally {
    await page.close();
  }
}

/**
 * How many pixels of two PNGs differ.
 *
 * @param one - A PNG data URL.
 * @param other - Another.
 * @param slack - How far a channel may be off in a pixel that does not.
 * @returns The differing pixels, their share, and the largest difference of a channel; -1 pixels for two sizes.
 */
async function differing(
  one: string,
  other: string,
  slack = 0
): Promise<{ pixels: number; share: number; most: number }> {
  if (one === other) return { pixels: 0, share: 0, most: 0 };

  const context = await browser.newContext({
    viewport: { width: 480, height: 640 },
    deviceScaleFactor: 1,
    isMobile: false,
    hasTouch: false
  });
  const page = await context.newPage();

  try {
    await page.goto(`${server.url.href}?script=none`);

    return (await page.evaluate(
      async ([pngs, allowed]) => {
        const read = async (png: string): Promise<ImageData> => {
          const response = await fetch(png);
          const bitmap = await createImageBitmap(await response.blob());
          const canvas = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d");

          if (canvas === null) throw new Error("no 2d context");

          canvas.drawImage(bitmap, 0, 0);

          return canvas.getImageData(0, 0, bitmap.width, bitmap.height);
        };
        const [first, second] = await Promise.all(pngs.map(png => read(png)));

        if (first === undefined || second?.data.length !== first.data.length) {
          return { pixels: -1, share: 1, most: 255 };
        }

        let pixels = 0;
        let most = 0;

        for (let at = 0; at < first.data.length; at += 4) {
          let off = 0;

          for (let channel = 0; channel < 4; channel += 1) {
            off = Math.max(
              off,
              Math.abs((first.data[at + channel] ?? 0) - (second.data[at + channel] ?? 0))
            );
          }

          if (off > allowed) pixels += 1;
          most = Math.max(most, off);
        }

        return { pixels, share: pixels / (first.data.length / 4), most };
      },
      [[one, other], slack] as const
    )) as { pixels: number; share: number; most: number };
  } finally {
    await page.close();
  }
}

/**
 * Compares the plain set of this checkout with the base's.
 *
 * @param renderer - The backend.
 * @param resolution - Device px per CSS px.
 * @returns The problems, in words.
 */
async function againstBase(renderer: string, resolution: number): Promise<string[]> {
  const mine = await play(renderer, resolution, "&set=plain");
  const theirs = await play(renderer, resolution, "&set=plain&script=base");

  if ("error" in mine || "error" in theirs) {
    return ["error" in mine ? mine.error : "", "error" in theirs ? theirs.error : ""];
  }

  const problems: string[] = [];

  if (mine.textPipelines.all !== theirs.textPipelines.all) {
    problems.push(`${mine.textPipelines.all} text pipelines, the base ${theirs.textPipelines.all}`);
  }

  for (const [at, scene] of mine.scenes.entries()) {
    const other = theirs.scenes[at];
    const off =
      other === undefined
        ? { pixels: -1, share: 1, most: 255 }
        : await differing(scene.png, other.png);

    if (off.pixels !== 0) {
      problems.push(`base, ${scene.name}: ${off.pixels} px differ, by ${off.most}`);
    }

    if (other?.draws !== scene.draws) {
      problems.push(`base, ${scene.name}: ${scene.draws} draws, the base ${other?.draws}`);
    }
  }

  console.log(
    `${renderer} ${resolution}x against the base: ${mine.scenes.length} plain captures, ${problems.length === 0 ? "every pixel equal" : "FAIL"}`
  );

  return problems;
}

/**
 * Holds the WebGL captures of the blur scenes against the WebGPU ones.
 *
 * @param gpu - The scenes of the WebGPU run.
 * @param gl - The scenes of the WebGL run.
 * @returns The problems, in words.
 */
async function againstWebGpu(
  gpu: TextStyleResult["scenes"],
  gl: TextStyleResult["scenes"]
): Promise<string[]> {
  const problems: string[] = [];

  for (const scene of gl.filter(({ cross }) => cross)) {
    const other = gpu.find(({ name }) => name === scene.name);
    const off =
      other === undefined
        ? { pixels: -1, share: 1, most: 255 }
        : await differing(other.png, scene.png, CROSS_OFF);

    console.log(
      `webgl against webgpu, ${scene.name}: ${(off.share * 100).toFixed(3)} % of the pixels off by more than ${CROSS_OFF}, ${off.most} at most`
    );

    if (off.share > 1 - CROSS_SHARE) {
      problems.push(
        `${scene.name}: ${(off.share * 100).toFixed(2)} % of the pixels off WebGPU, by ${off.most} at most`
      );
    }
  }

  return problems;
}

/**
 * Writes the captures of a run.
 *
 * @param folder - Where to.
 * @param run - The name of the run.
 * @param result - What the page answered.
 */
async function writeCaptures(folder: string, run: string, result: TextStyleResult): Promise<void> {
  await mkdir(folder, { recursive: true });

  for (const scene of result.scenes) {
    const name = `${run}-${scene.name.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-")}.png`;

    await Bun.write(
      path.join(folder, name),
      Buffer.from(scene.png.slice(scene.png.indexOf(",") + 1), "base64")
    );

    for (const crop of scene.crops) {
      for (const [suffix, png] of [
        ["", crop.png],
        ["-x4", crop.big]
      ] as const) {
        await Bun.write(
          path.join(folder, `${run}-crop-${crop.name}${suffix}.png`),
          Buffer.from(png.slice(png.indexOf(",") + 1), "base64")
        );
      }
    }
  }
}

/** The scenes of the WebGPU run of each resolution, which comes first. */
const gpuScenes = new Map<number, TextStyleResult["scenes"]>();

try {
  for (const renderer of RENDERERS) {
    for (const resolution of RESOLUTIONS) {
      const answer = await play(renderer, resolution, "");
      const problems: string[] = [];

      if ("error" in answer) problems.push(answer.error);
      else {
        if (answer.backend !== renderer) problems.push(`drew with ${answer.backend}`);
        for (const scene of answer.scenes) {
          problems.push(...scene.problems.map(problem => `${scene.name}: ${problem}`));
          for (const note of scene.notes)
            console.log(`${renderer} ${resolution}x, ${scene.name}: ${note}`);
        }
        for (const warning of answer.warnings) {
          problems.push(`${warning.event} ${JSON.stringify(warning.data)}`);
        }
        if (answer.textPipelines.all !== answer.textPipelines.plain) {
          problems.push(
            `${answer.textPipelines.all} text pipelines, ${answer.textPipelines.plain} without gradients and blurs`
          );
        }
        if (renderer === "webgl" && answer.textPipelines.all !== TEXT_PROGRAMS) {
          problems.push(`${answer.textPipelines.all} text programs`);
        }
        if (renderer === "webgpu") gpuScenes.set(resolution, answer.scenes);
        else
          problems.push(...(await againstWebGpu(gpuScenes.get(resolution) ?? [], answer.scenes)));
        if (out !== undefined) await writeCaptures(out, `${renderer}-${resolution}x`, answer);
      }

      if (base !== undefined) problems.push(...(await againstBase(renderer, resolution)));
      if (problems.length > 0) failed += 1;

      console.log(
        `${renderer} ${resolution}x: ${problems.length === 0 ? "ok" : "FAIL"}`,
        "error" in answer
          ? ""
          : `${JSON.stringify(answer.textPipelines)} ${JSON.stringify(
              answer.scenes.map(scene => [scene.name, scene.draws, scene.lit])
            )}`,
        problems.join("; ")
      );
    }
  }
} finally {
  await browser.close();
  await server.stop(true);
}

process.exitCode = failed === 0 ? 0 : 1;
