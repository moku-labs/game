/**
 * ASTC pass (2026-11-29), injected into a running debug build of the game over CDP. Everything runs in renderers of
 * its own, made from the game's Pixi module: one as Pixi is, one after the extension uploader (spikes/astc/uploader.ts,
 * same code) is registered. The game's renderer is not touched.
 *   __astc.blocks()            every block size, void-extent blocks, read back: as is and with the extension
 *   __astc.alloc(set, kind)    allocates a screen's art set as rgba8 / astc4 / astc6 / astc8, drawn once
 *   __astc.free()              destroys it
 *   __astc.load(item, kind)    WebP decode + upload, or ASTC upload, ms until the GPU is done
 *   __astc.look(crop, kind)    draws a crop 1:1 over grey and over dark, reads it back as PNG (data URL)
 */
(() => {
  const P = game.renderer.host.pixi();
  const A = (globalThis.__astc = { log: [] });

  const blockOf = format => {
    const m = /^astc-(\d+)x(\d+)-unorm/.exec(format);
    if (m) return { blockBytes: 16, blockWidth: Number(m[1]), blockHeight: Number(m[2]) };
    return P.blockDataMap[format] ?? { blockBytes: 4, blockWidth: 1, blockHeight: 1 };
  };
  const uploader = {
    extension: { type: P.ExtensionType.TextureUploaderWebGPU, name: "compressed" },
    type: "compressed",
    upload(source, gpuTexture, gpu, z = 0) {
      const b = blockOf(source.format);
      let w = source.pixelWidth;
      let h = source.pixelHeight;
      for (let level = 0; level < source.resource.length; level++) {
        const across = Math.ceil(w / b.blockWidth);
        const down = Math.ceil(h / b.blockHeight);
        gpu.device.queue.writeTexture(
          { texture: gpuTexture, mipLevel: level, origin: { x: 0, y: 0, z } },
          source.resource[level],
          { offset: 0, bytesPerRow: across * b.blockBytes },
          { width: across * b.blockWidth, height: down * b.blockHeight, depthOrArrayLayers: 1 }
        );
        w = Math.max(w >> 1, 1);
        h = Math.max(h >> 1, 1);
      }
    }
  };

  const make = async () => {
    const r = new P.WebGPURenderer();
    // the platform's canvas format, as the engine picks it (rgba8unorm on Android): Pixi's read-back copies need it
    await r.init({ width: 512, height: 512, preference: "webgpu", backgroundAlpha: 0, format: navigator.gpu.getPreferredCanvasFormat() });
    return r;
  };
  const deviceOf = r => r.gpu.device;

  /** Draws `stage` into the renderer's own canvas and copies it to a 2D canvas: Pixi's extract copy fails on the A26. */
  const readBack = (r, stage, w, h) => {
    r.resize(w, h);
    r.render({ container: stage, clear: true });
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const g = c.getContext("2d", { willReadFrequently: true });
    g.drawImage(r.canvas, 0, 0, w, h);
    return c;
  };

  const voidData = (w, h, bw, bh, seed = 0) => {
    const across = Math.ceil(w / bw);
    const down = Math.ceil(h / bh);
    const data = new Uint8Array(across * down * 16);
    for (let by = 0; by < down; by++)
      for (let bx = 0; bx < across; bx++) {
        const o = (by * across + bx) * 16;
        data.set([0xfc, 0xfd, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff], o);
        const c = [(bx * 37 + seed) % 256, (by * 53) % 256, ((bx + by) * 11) % 256, 255];
        for (let i = 0; i < 4; i++) { const v = c[i] * 257; data[o + 8 + i * 2] = v & 255; data[o + 9 + i * 2] = v >> 8; }
      }
    return data;
  };
  const colourOf = (bx, by) => [(bx * 37) % 256, (by * 53) % 256, ((bx + by) * 11) % 256];

  const CASES = [[4, 4, 256], [5, 5, 255], [6, 6, 252], [6, 6, 256], [8, 8, 256], [10, 10, 250], [12, 12, 252]];

  const runBlocks = async (r, note) => {
    const out = [];
    for (const [bw, bh, size] of CASES) {
      const device = deviceOf(r);
      device.pushErrorScope("validation");
      const source = new P.CompressedSource({ format: `astc-${bw}x${bh}-unorm`, width: size, height: size, resource: [voidData(size, size, bw, bh)], alphaMode: "premultiplied-alpha" });
      source.scaleMode = "nearest";
      const stage = new P.Container();
      stage.addChild(new P.Sprite(new P.Texture({ source })));
      const width = size;
      const pixels = readBack(r, stage, size, size).getContext("2d").getImageData(0, 0, size, size).data;
      const err = await device.popErrorScope();
      let bad = 0;
      for (let y = 0; y < size; y++)
        for (let x = 0; x < size; x++) {
          const [cr, cg, cb] = colourOf(Math.floor(x / bw), Math.floor(y / bh));
          const i = (y * width + x) * 4;
          if (Math.abs(pixels[i] - cr) > 1 || Math.abs(pixels[i + 1] - cg) > 1 || Math.abs(pixels[i + 2] - cb) > 1) bad++;
        }
      stage.destroy({ children: true, texture: true, textureSource: true });
      out.push({ block: `${bw}x${bh}`, size, note, bad, error: err ? err.message.slice(0, 140) : null });
    }
    return out;
  };

  A.blocks = async () => {
    const adapter = await navigator.gpu.requestAdapter();
    const features = [...adapter.features].filter(f => f.startsWith("texture-compression"));
    const plain = await make();
    const asIs = await runBlocks(plain, "Pixi as is");
    plain.destroy();
    P.extensions.add(uploader);
    A.r = await make();
    const ext = await runBlocks(A.r, "extension uploader");
    return { features, asIs, ext };
  };

  // ---- memory -----------------------------------------------------------------------------------------------------
  let held = [];
  const pad = (v, b) => Math.ceil(v / b) * b;
  const levelsOf = (w, h, mips) => (mips ? Math.floor(Math.log2(Math.max(w, h))) + 1 : 1);

  const sourceOf = (w, h, mips, kind, seed) => {
    if (kind === "rgba8") {
      const data = new Uint8Array(w * h * 4);
      for (let i = 0; i < data.length; i += 4) { data[i] = (i * 7 + seed) & 255; data[i + 1] = (i >> 7) & 255; data[i + 2] = (i >> 13) & 255; data[i + 3] = 255; }
      const s = new P.BufferImageSource({ resource: data, width: w, height: h, format: "rgba8unorm", alphaMode: "premultiplied-alpha" });
      if (mips) s.autoGenerateMipmaps = true;
      return { s, bytes: data.length * (mips ? 4 / 3 : 1) };
    }
    const b = Number(kind.slice(4));
    const pw = pad(w, b);
    const ph = pad(h, b);
    const resource = [];
    let bytes = 0;
    let lw = pw;
    let lh = ph;
    for (let l = 0; l < levelsOf(pw, ph, mips); l++) {
      const d = voidData(lw, lh, b, b, seed + l);
      resource.push(d);
      bytes += d.length;
      lw = Math.max(lw >> 1, 1);
      lh = Math.max(lh >> 1, 1);
    }
    const s = new P.CompressedSource({ format: `astc-${b}x${b}-unorm`, width: pw, height: ph, resource, alphaMode: "premultiplied-alpha" });
    if (mips) s.mipLevelCount = resource.length;
    return { s, bytes };
  };

  A.alloc = async (set, kind) => {
    const r = A.r;
    const device = deviceOf(r);
    device.pushErrorScope("validation");
    const stage = new P.Container();
    let bytes = 0;
    set.forEach(([w, h, mips], i) => {
      const { s, bytes: b } = sourceOf(w, h, mips, kind, i * 13);
      bytes += b;
      const sp = new P.Sprite(new P.Texture({ source: s }));
      sp.width = 8;
      sp.height = 8;
      sp.position.set((i % 60) * 8, Math.floor(i / 60) * 8);
      stage.addChild(sp);
    });
    r.render({ container: stage });
    await device.queue.onSubmittedWorkDone();
    const err = await device.popErrorScope();
    held.push(stage);
    return { kind, n: set.length, mb: Math.round((bytes / 1048576) * 10) / 10, error: err ? err.message.slice(0, 140) : null };
  };
  A.free = async () => {
    for (const s of held) s.destroy({ children: true, texture: true, textureSource: true });
    held = [];
    A.r.render({ container: new P.Container() });
    await deviceOf(A.r).queue.onSubmittedWorkDone();
    return true;
  };

  // ---- load time --------------------------------------------------------------------------------------------------
  const bytesOf = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));
  A.items = {};
  A.put = (id, item) => { A.items[id] = { ...item, webpBytes: bytesOf(item.webp), astcBytes: bytesOf(item.astc4) }; return id; };
  A.load = async (id, kind) => {
    const it = A.items[id];
    const r = A.r;
    const t0 = performance.now();
    let source;
    if (kind === "webp") {
      const bitmap = await createImageBitmap(new Blob([it.webpBytes], { type: "image/webp" }), { premultiplyAlpha: "premultiply" });
      source = new P.ImageSource({ resource: bitmap });
    } else {
      source = new P.CompressedSource({ format: "astc-4x4-unorm", width: it.w, height: it.h, resource: [it.astcBytes.slice()], alphaMode: "premultiplied-alpha" });
    }
    const stage = new P.Container();
    const sp = new P.Sprite(new P.Texture({ source }));
    sp.width = 8; sp.height = 8;
    stage.addChild(sp);
    r.render({ container: stage });
    await deviceOf(r).queue.onSubmittedWorkDone();
    const ms = performance.now() - t0;
    stage.destroy({ children: true, texture: true, textureSource: true });
    return Math.round(ms * 100) / 100;
  };

  // ---- look -------------------------------------------------------------------------------------------------------
  A.look = async (crop, kind) => {
    const r = A.r;
    let tex;
    if (kind === "png") {
      const bitmap = await createImageBitmap(new Blob([bytesOf(crop.png)], { type: "image/png" }), { premultiplyAlpha: "premultiply" });
      tex = new P.Texture({ source: new P.ImageSource({ resource: bitmap }) });
    } else {
      const source = new P.CompressedSource({ format: kind === "astc8" ? "astc-8x8-unorm" : "astc-4x4-unorm", width: crop.w, height: crop.h, resource: [bytesOf(crop[kind])], alphaMode: "premultiplied-alpha" });
      tex = new P.Texture({ source });
    }
    const stage = new P.Container();
    for (const [x, bg] of [[0, 0x5a5a5a], [crop.w, 0x161616]]) {
      stage.addChild(new P.Graphics().rect(x, 0, crop.w, crop.h).fill(bg));
      const sp = new P.Sprite(tex);
      sp.position.set(x, 0);
      stage.addChild(sp);
    }
    const url = readBack(r, stage, crop.w * 2, crop.h).toDataURL("image/png");
    stage.destroy({ children: true });
    tex.destroy(true);
    return url;
  };
  return true;
})();
