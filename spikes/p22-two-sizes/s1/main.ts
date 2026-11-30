// P22 S1: a sprite swaps its small copy for the large copy (same `orig`) in the middle of a scale tween.
// (1) bounds per frame against a sprite that had the large copy from the start; (2) pixels at the end;
// (3) the cost of bringing a large page in: decode + first draw, for 512, 1024 and 2048 px pages. `?gl` forces WebGL.
import { Application, Rectangle, Sprite, Texture, VERSION } from "pixi.js";

const ORIG = 384; // the size both copies answer (source px)
const SMALL = 126; // small copy px (42 units × 3)

/** A detailed picture of side `n`. */
function picture(n: number): OffscreenCanvas {
  const c = new OffscreenCanvas(n, n);
  const g = c.getContext("2d")!;
  const grad = g.createLinearGradient(0, 0, n, n);
  grad.addColorStop(0, "#1e90ff");
  grad.addColorStop(1, "#ffd700");
  g.fillStyle = grad;
  g.fillRect(0, 0, n, n);
  const cell = n / 24;
  for (let y = 0; y < 24; y++) for (let x = y % 2; x < 24; x += 2) {
    g.fillStyle = "rgba(0,0,0,0.25)";
    g.fillRect(x * cell, y * cell, cell, cell);
  }
  g.strokeStyle = "#fff";
  g.lineWidth = n / 60;
  g.beginPath();
  g.arc(n / 2, n / 2, n / 3, 0, Math.PI * 2);
  g.stroke();
  g.fillStyle = "#000";
  g.font = `bold ${n / 8}px sans-serif`;
  g.fillText("Aa", n / 20, n / 6);
  return c;
}

/** The copy at `px` on its own page, answering ORIG as the packer makes it (frame in page px, orig in source px). */
function copyOf(src: OffscreenCanvas, px: number): Texture {
  const page = new OffscreenCanvas(px + 2, px + 2);
  const g = page.getContext("2d")!;
  g.fillStyle = "#f00";
  g.fillRect(0, 0, page.width, page.height);
  g.imageSmoothingQuality = "high";
  g.clearRect(1, 1, px, px);
  g.drawImage(src, 0, 0, src.width, src.height, 1, 1, px, px);
  const source = Texture.from(page).source;
  return new Texture({ source, frame: new Rectangle(1, 1, px, px), orig: new Rectangle(0, 0, ORIG, ORIG) });
}

const report: string[] = [];
const log = (line: string) => {
  report.push(line);
  document.getElementById("report")!.textContent = report.join("\n");
};

const gl = location.search.includes("gl");
const app = new Application();
await app.init({ preference: gl ? "webgl" : "webgpu", width: 900, height: 500, background: "#202830", antialias: false, resolution: 1, autoStart: false });
document.getElementById("game")!.appendChild(app.canvas);
log(`renderer ${app.renderer.name}  pixi ${VERSION}  ua ${navigator.userAgent.slice(0, 80)}`);

const SRC = picture(ORIG);
const small = copyOf(SRC, SMALL);
const large = copyOf(SRC, ORIG);
log(`small ${small.width}×${small.height} frame ${small.frame.width}; large ${large.width}×${large.height} frame ${large.frame.width}`);

// (1) Swap mid-tween. A grows 42 → 128 units over 24 frames (1 unit = 1 px here, as the copies are made at 3 px per unit
// the sprite is drawn at width in px = units × 3 / 3); it starts small and takes the large copy at frame 8.
const a = new Sprite(small);
const b = new Sprite(large);
for (const s of [a, b]) {
  s.anchor.set(0.5);
  app.stage.addChild(s);
}
a.position.set(220, 250);
b.position.set(620, 250);
const FRAMES = 24;
const SWAP_AT = 8;
let worst = 0;
for (let f = 0; f <= FRAMES; f++) {
  if (f === SWAP_AT) a.texture = large;
  const side = 42 + ((128 - 42) * f) / FRAMES;
  a.width = a.height = side * 3;
  b.width = b.height = side * 3;
  app.render();
  const ba = a.getLocalBounds();
  const bb = b.getLocalBounds();
  const d = Math.max(Math.abs(ba.width - bb.width), Math.abs(ba.height - bb.height), Math.abs(a.scale.x - b.scale.x) * 1000);
  worst = Math.max(worst, d);
}
log(`(1) bounds/scale A (swapped at frame ${SWAP_AT}) vs B (large from start), worst diff over ${FRAMES + 1} frames: ${worst}`);

// (2) Pixels. Sprites that sat on the stage read back differently from fresh ones at the same place (a harness
// quirk, seen also on a sprite that never swapped), so this compares sprites that never sat on the stage:
// X is drawn with the small copy at three sizes, then swapped to the large copy, against a fresh large one.
async function pixelsOf(s: Sprite): Promise<Uint8ClampedArray> {
  return (await app.renderer.extract.pixels({ target: s })).pixels;
}
function delta(p: Uint8ClampedArray, q: Uint8ClampedArray): string {
  let sum = 0;
  let max = 0;
  for (let i = 0; i < p.length; i++) {
    const d = Math.abs(p[i]! - q[i]!);
    sum += d;
    if (d > max) max = d;
  }
  return `Δ mean ${(sum / p.length).toFixed(2)} max ${max}`;
}
function fresh(t: Texture): Sprite {
  const s = new Sprite(t);
  s.anchor.set(0.5);
  s.width = s.height = 384;
  s.position.set(300, 250);
  return s;
}
const x = fresh(small);
for (const w of [126, 200, 300]) {
  x.width = x.height = w;
  await pixelsOf(x);
}
x.texture = large;
x.width = x.height = 384;
const fl = await pixelsOf(fresh(large));
log(`(2) small drawn, then swapped to large, vs large from the start: ${delta(await pixelsOf(x), fl)}`);
log(`    small copy at 128 units vs large (what shows until a late large copy arrives): ${delta(await pixelsOf(fresh(small)), fl)}`);

// (3) Bringing a large page in: blob → createImageBitmap → texture → first draw (measured to the end of a
// readback of one pixel, so the GPU work is in). Median of 5.
async function pageCost(n: number): Promise<{ decode: number; draw: number; bytes: number }> {
  const blob = await picture(n).convertToBlob({ type: "image/webp", quality: 0.9 });
  const url = URL.createObjectURL(blob);
  const t0 = performance.now();
  const bmp = await createImageBitmap(await (await fetch(url)).blob(), { premultiplyAlpha: "premultiply" });
  const t1 = performance.now();
  const tex = Texture.from(bmp);
  const s = new Sprite(tex);
  s.width = s.height = 64;
  app.stage.addChild(s);
  app.render();
  await app.renderer.extract.pixels({ target: s, frame: new Rectangle(0, 0, 1, 1) });
  const t2 = performance.now();
  app.stage.removeChild(s);
  s.destroy();
  tex.destroy(true);
  URL.revokeObjectURL(url);
  return { decode: t1 - t0, draw: t2 - t1, bytes: blob.size };
}
const median = (xs: number[]) => [...xs].sort((p, q) => p - q)[Math.floor(xs.length / 2)]!;
for (const n of [512, 1024, 2048]) {
  const runs = [];
  for (let i = 0; i < 5; i++) runs.push(await pageCost(n));
  log(`(3) page ${n}px (${(runs[0]!.bytes / 1024).toFixed(0)} KB webp): decode ${median(runs.map((r) => r.decode)).toFixed(1)} ms, upload+first draw ${median(runs.map((r) => r.draw)).toFixed(1)} ms`);
}
log("done");
(window as unknown as { p22: string[] }).p22 = report;
