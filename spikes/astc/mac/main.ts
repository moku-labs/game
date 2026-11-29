/**
 * @file Spike page: does Pixi 8.22 draw ASTC of every block size, by default and with the extension uploader?
 * Each texture is made of void-extent blocks (one solid colour a block, a colour known per block), drawn 1:1 and
 * read back: every pixel must equal the colour of its block. Results go to `window.__astc` and to the page.
 */
import { CompressedSource, Container, Sprite, Texture, WebGPURenderer } from "pixi.js";
import { useAstcUploader } from "../uploader";

type Case = { name: string; block: [number, number]; w: number; h: number };
type Result = Case & { ok: boolean; bad: number; note: string };

/** One void-extent ASTC block of a solid LDR colour (8-bit channels). */
function voidBlock(out: Uint8Array, at: number, r: number, g: number, b: number, a: number): void {
  const head = [0xfc, 0xfd, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff];

  out.set(head, at);
  [r, g, b, a].forEach((value, i) => {
    const wide = value * 257;

    out[at + 8 + i * 2] = wide & 0xff;
    out[at + 9 + i * 2] = wide >> 8;
  });
}

/** The colour of block (bx, by): a ramp in red and green, so a wrong row pitch shows. */
const colourOf = (bx: number, by: number): [number, number, number] => [(bx * 37) % 256, (by * 53) % 256, ((bx + by) * 11) % 256];

function makeTexture(c: Case): Texture {
  const [bw, bh] = c.block;
  const across = Math.ceil(c.w / bw);
  const down = Math.ceil(c.h / bh);
  const data = new Uint8Array(across * down * 16);

  for (let by = 0; by < down; by++)
    for (let bx = 0; bx < across; bx++) voidBlock(data, (by * across + bx) * 16, ...colourOf(bx, by), 255);

  const source = new CompressedSource({
    format: `astc-${bw}x${bh}-unorm` as never,
    width: c.w,
    height: c.h,
    resource: [data] as never,
    alphaMode: "premultiplied-alpha"
  });

  source.scaleMode = "nearest";

  return new Texture({ source });
}

async function run(renderer: WebGPURenderer, c: Case, note: string): Promise<Result> {
  const errors: string[] = [];
  const device = (renderer as unknown as { gpu: { device: GPUDevice } }).gpu.device;

  device.pushErrorScope("validation");

  const stage = new Container();
  const sprite = new Sprite(makeTexture(c));

  stage.addChild(sprite);

  const { pixels, width } = renderer.extract.pixels({ target: stage, resolution: 1 });
  const scoped = await device.popErrorScope();

  if (scoped !== null) errors.push(scoped.message.slice(0, 160));

  let bad = 0;

  for (let y = 0; y < c.h; y++)
    for (let x = 0; x < c.w; x++) {
      const [r, g, b] = colourOf(Math.floor(x / c.block[0]), Math.floor(y / c.block[1]));
      const i = (y * width + x) * 4;

      if (Math.abs(pixels[i]! - r) > 1 || Math.abs(pixels[i + 1]! - g) > 1 || Math.abs(pixels[i + 2]! - b) > 1) bad++;
    }

  stage.destroy({ children: true, texture: true, textureSource: true });

  return { ...c, ok: bad === 0 && errors.length === 0, bad, note: [note, ...errors].join(" | ") };
}

const CASES: Case[] = [
  { name: "4x4 256", block: [4, 4], w: 256, h: 256 },
  { name: "5x5 255", block: [5, 5], w: 255, h: 255 },
  { name: "6x6 252", block: [6, 6], w: 252, h: 252 },
  { name: "6x6 256 (not a multiple)", block: [6, 6], w: 256, h: 256 },
  { name: "8x8 256", block: [8, 8], w: 256, h: 256 },
  { name: "10x10 250", block: [10, 10], w: 250, h: 250 },
  { name: "12x12 252", block: [12, 12], w: 252, h: 252 }
];

async function main(): Promise<void> {
  const adapter = await navigator.gpu.requestAdapter();
  const features = [...(adapter?.features ?? [])].filter(f => f.startsWith("texture-compression"));
  const results: Result[] = [];
  const plain = new WebGPURenderer();

  await plain.init({ width: 320, height: 320, preference: "webgpu" } as never);
  for (const c of CASES) results.push(await run(plain, c, "Pixi as is"));
  plain.destroy();

  useAstcUploader();

  const withExt = new WebGPURenderer();

  await withExt.init({ width: 320, height: 320, preference: "webgpu" } as never);
  for (const c of CASES) results.push(await run(withExt, c, "extension uploader"));

  const out = { userAgent: navigator.userAgent, features, results };

  (globalThis as unknown as { __astc: unknown }).__astc = out;
  document.body.textContent = JSON.stringify(out, null, 1);
}

main().catch((error: unknown) => {
  (globalThis as unknown as { __astc: unknown }).__astc = { error: String(error) };
  document.body.textContent = String(error);
});
