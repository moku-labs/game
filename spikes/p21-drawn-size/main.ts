// P21: does Pixi 8.22 draw a frame whose pixel size is smaller than the size the texture answers
// (`orig`), for a sprite, a nine-slice and a trimmed frame, with no patch? `?gl` forces WebGL.
import { Application, Container, NineSliceSprite, Rectangle, Sprite, Texture } from "pixi.js";

const K = Number(new URLSearchParams(location.search).get("k") ?? "0.5"); // atlas px per source px; ?k=1 is the no-downscale baseline
const D = 0.5; // the drawn scale of the "at drawn size" cases

/** A detailed picture: gradient, checker, rings, text, a 1 px frame. */
function picture(w: number, h: number, pad?: { x: number; y: number; w: number; h: number }): OffscreenCanvas {
  const c = new OffscreenCanvas(w, h);
  const g = c.getContext("2d")!;
  const r = pad ?? { x: 0, y: 0, w, h };
  const grad = g.createLinearGradient(r.x, r.y, r.x + r.w, r.y + r.h);
  grad.addColorStop(0, "#1e90ff");
  grad.addColorStop(1, "#ffd700");
  g.fillStyle = grad;
  g.fillRect(r.x, r.y, r.w, r.h);
  for (let y = 0; y < r.h; y += 16) for (let x = (y / 16) % 2 ? 16 : 0; x < r.w; x += 32) {
    g.fillStyle = "rgba(0,0,0,0.25)";
    g.fillRect(r.x + x, r.y + y, 16, 16);
  }
  g.strokeStyle = "#fff";
  g.lineWidth = 6;
  g.beginPath();
  g.arc(r.x + r.w / 2, r.y + r.h / 2, Math.min(r.w, r.h) / 3, 0, Math.PI * 2);
  g.stroke();
  g.fillStyle = "#000";
  g.font = "bold 28px sans-serif";
  g.fillText("Aa", r.x + 12, r.y + 36);
  g.strokeStyle = "#0f0";
  g.lineWidth = 2;
  g.strokeRect(r.x + 1, r.y + 1, r.w - 2, r.h - 2);
  return c;
}

/** A panel for nine-slice: rounded corners of radius `b` and a border, plain middle. */
function panel(w: number, h: number, b: number): OffscreenCanvas {
  const c = new OffscreenCanvas(w, h);
  const g = c.getContext("2d")!;
  g.fillStyle = "#7a3cff";
  g.beginPath();
  g.roundRect(0, 0, w, h, b);
  g.fill();
  g.strokeStyle = "#fff";
  g.lineWidth = 8;
  g.beginPath();
  g.roundRect(4, 4, w - 8, h - 8, b - 4);
  g.stroke();
  g.fillStyle = "#ff0";
  for (const [x, y] of [[b / 2, b / 2], [w - b / 2, b / 2], [b / 2, h - b / 2], [w - b / 2, h - b / 2]]) {
    g.beginPath();
    g.arc(x!, y!, 5, 0, Math.PI * 2);
    g.fill();
  }
  return c;
}

/** The downscaled copy, as the packer would make it (the browser's high-quality smoothing stands in for Lanczos). */
function shrink(src: OffscreenCanvas, sx: number, sy: number, sw: number, sh: number): OffscreenCanvas {
  const c = new OffscreenCanvas(Math.round(sw * K), Math.round(sh * K));
  const g = c.getContext("2d")!;
  g.imageSmoothingQuality = "high";
  g.drawImage(src, sx, sy, sw, sh, 0, 0, c.width, c.height);
  return c;
}

const report: string[] = [];
const log = (line: string) => {
  report.push(line);
  document.getElementById("report")!.textContent = report.join("\n");
};

const gl = location.search.includes("gl");
const app = new Application();
await app.init({ preference: gl ? "webgl" : "webgpu", width: 1100, height: 1200, background: "#202830", antialias: false, resolution: 1 });
document.getElementById("game")!.appendChild(app.canvas);
log(`k=${K} renderer: ${app.renderer.name}  pixi ${(await import("pixi.js")).VERSION}`);

// Sources.
const PIC = picture(256, 256);
const PANEL = panel(192, 96, 32);
const TRIM_BOX = { x: 48, y: 32, w: 160, h: 192 };
const TRIMMED = picture(256, 256, TRIM_BOX); // transparent around TRIM_BOX

// The "atlas page": red everywhere, so any bleed of a neighbour shows as red.
const page = new OffscreenCanvas(1024, 512);
{
  const g = page.getContext("2d")!;
  g.fillStyle = "#f00";
  g.fillRect(0, 0, 1024, 512);
}
const place = (img: OffscreenCanvas, x: number, y: number) => {
  const g = page.getContext("2d")!;
  g.clearRect(x - 1, y - 1, img.width + 2, img.height + 2);
  // EXTRUDE = 1, as the packer does (F105): edges copied one pixel out.
  g.drawImage(img, 0, 0, img.width, 1, x, y - 1, img.width, 1);
  g.drawImage(img, 0, img.height - 1, img.width, 1, x, y + img.height, img.width, 1);
  g.drawImage(img, 0, 0, 1, img.height, x - 1, y, 1, img.height);
  g.drawImage(img, img.width - 1, 0, 1, img.height, x + img.width, y, 1, img.height);
  g.drawImage(img, x, y);
  return new Rectangle(x, y, img.width, img.height);
};
const fPic = place(shrink(PIC, 0, 0, 256, 256), 8, 8);
const fPanel = place(shrink(PANEL, 0, 0, 192, 96), 8 + 256 + 8, 8);
const fTrim = place(shrink(TRIMMED, TRIM_BOX.x, TRIM_BOX.y, TRIM_BOX.w, TRIM_BOX.h), 8 + 256 + 8 + 192 + 8, 8);
const pageTex = Texture.from(page);

// Downscaled textures: frame in atlas px, orig and trim in source px (the size the texture answers).
const small = {
  pic: new Texture({ source: pageTex.source, frame: fPic, orig: new Rectangle(0, 0, 256, 256) }),
  panel: new Texture({
    source: pageTex.source, frame: fPanel, orig: new Rectangle(0, 0, 192, 96),
    defaultBorders: { left: 32, top: 32, right: 32, bottom: 32 }
  }),
  trim: new Texture({
    source: pageTex.source, frame: fTrim, orig: new Rectangle(0, 0, 256, 256),
    trim: new Rectangle(TRIM_BOX.x, TRIM_BOX.y, TRIM_BOX.w, TRIM_BOX.h)
  })
};
// References: the full-size sources as their own textures.
const full = {
  pic: Texture.from(PIC),
  panel: new Texture({ source: Texture.from(PANEL).source, defaultBorders: { left: 32, top: 32, right: 32, bottom: 32 } }),
  trim: Texture.from(TRIMMED)
};

type Make = (t: typeof full) => Container;
const cases: [string, Make, number][] = [
  ["sprite natural size", t => new Sprite(t.pic), D],
  ["sprite 1:1 source (upscaled x2)", t => new Sprite(t.pic), 1],
  ["sprite anchor .5 rot 30 w=180", t => { const s = new Sprite(t.pic); s.anchor.set(0.5); s.width = 180; s.height = 180; s.rotation = Math.PI / 6; return s; }, 1],
  ["nine-slice 400x120", t => new NineSliceSprite({ texture: t.panel, width: 400, height: 120 }), D],
  ["nine-slice 400x120 1:1", t => new NineSliceSprite({ texture: t.panel, width: 400, height: 120 }), 1],
  ["nine-slice 300x60 (squeezed)", t => new NineSliceSprite({ texture: t.panel, width: 300, height: 60 }), 1],
  ["trimmed sprite", t => new Sprite(t.trim), D],
  ["trimmed sprite anchor .5 w=200", t => { const s = new Sprite(t.trim); s.anchor.set(0.5); s.width = 200; s.height = 200; return s; }, 1],
  ["trimmed nine-slice 300x300", t => new NineSliceSprite({ texture: t.trim, width: 300, height: 300, leftWidth: 64, topHeight: 64, rightWidth: 64, bottomHeight: 64 } as never), 1]
];

const view = new Container();
app.stage.addChild(view);
let row = 0;
let col = 0;
for (const [name, make, scale] of cases) {
  const a = make(full);
  const b = make(small as never);
  const wrapA = new Container();
  const wrapB = new Container();
  wrapA.addChild(a);
  wrapB.addChild(b);
  wrapA.scale.set(scale);
  wrapB.scale.set(scale);
  // Same answered size, same bounds?
  const la = a.getLocalBounds();
  const lb = b.getLocalBounds();
  const sameSize = a.width === b.width && a.height === b.height;
  const sameBounds = la.minX === lb.minX && la.minY === lb.minY && la.maxX === lb.maxX && la.maxY === lb.maxY;
  // Pixels: render each alone, compare.
  const outA = new Container();
  const outB = new Container();
  outA.addChild(wrapA);
  outB.addChild(wrapB);
  const pa = app.renderer.extract.pixels({ target: outA, resolution: 1 });
  const pb = app.renderer.extract.pixels({ target: outB, resolution: 1 });
  outA.removeChild(wrapA);
  outB.removeChild(wrapB);
  let sum = 0;
  let max = 0;
  let red = 0;
  const n = Math.min(pa.pixels.length, pb.pixels.length);
  for (let i = 0; i < n; i += 4) {
    for (let c = 0; c < 4; c += 1) {
      const d = Math.abs(pa.pixels[i + c]! - pb.pixels[i + c]!);
      sum += d;
      if (d > max) max = d;
    }
    // A red neighbour bleeding in: strong red, little green/blue, where the reference has none.
    const r = pb.pixels[i]!, g = pb.pixels[i + 1]!, bl = pb.pixels[i + 2]!, al = pb.pixels[i + 3]!;
    if (al > 40 && r > 180 && g < 90 && bl < 90 && !(pa.pixels[i]! > 180 && pa.pixels[i + 1]! < 90)) red += 1;
  }
  log(
    `${name.padEnd(34)} size ${a.width.toFixed(1)}x${a.height.toFixed(1)} vs ${b.width.toFixed(1)}x${b.height.toFixed(1)} ` +
      `same=${sameSize} bounds=${sameBounds} extract ${pa.width}x${pa.height}/${pb.width}x${pb.height} ` +
      `meanΔ=${(sum / n).toFixed(2)} maxΔ=${max} redBleed=${red}`
  );
  // On screen: reference left, small right.
  const x = 20 + col * 540;
  const y = 20 + row * 230;
  wrapA.position.set(x - la.minX * scale, y - la.minY * scale);
  wrapB.position.set(x + 260 - lb.minX * scale, y - lb.minY * scale);
  view.addChild(wrapA, wrapB);
  col += 1;
  if (col === 2) { col = 0; row += 1; }

}
// The page itself, for the eye.
const pageSprite = new Sprite(pageTex);
pageSprite.scale.set(0.5);
pageSprite.position.set(20, 1180 - 256);
app.stage.addChild(pageSprite);
(window as unknown as { done: boolean }).done = true;
