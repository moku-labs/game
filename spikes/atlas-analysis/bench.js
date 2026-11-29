/**
 * Atlas analysis bench (2026-11-27). Injected into a running debug build of the game (CDP Runtime.evaluate or the
 * console). It draws its own Pixi objects over the game, in the game's frame, and reads the engine's frame ring
 * (GPU ms by timestamp query). Nothing of the engine or the game is changed. Variants come in pairs: the baked
 * picture the game ships, and a candidate (a shader on a mesh, a half-density texture, an ASTC texture).
 */
(() => {
  const R = game.renderer;
  const P = R.host.pixi();
  const canvas = R.host.canvas();
  const ab = (globalThis.__ab = { variants: {}, log: [] });
  const RES = R.host.resolution();
  const CW = canvas.width / RES;
  const CH = canvas.height / RES;

  ab.base = new URL(".", location.href).href;

  /** The bench layer: CSS px of the canvas, whatever the game's root scale is. */
  const layer = new P.Container();
  layer.zIndex = 1e9;
  layer.label = "atlas-bench";
  ab.layer = layer;
  ab.attach = () => {
    if (ab.entity === undefined || R.sync.displayOf(ab.entity) === undefined) ab.findEntity();
    let stage = ab.stage ?? R.sync.displayOf(ab.entity);
    while (stage.parent) stage = stage.parent;
    ab.stage = stage;
    if (layer.parent !== stage) stage.addChild(layer);
    const m = stage.worldTransform;
    layer.scale.set(1 / (m.a || 1), 1 / (m.d || 1));
    layer.position.set(-m.tx / (m.a || 1), -m.ty / (m.d || 1));
  };

  const loadImage = async path => {
    const blob = await (await fetch(ab.base + path)).blob();
    return createImageBitmap(blob);
  };
  const texOf = (bitmap, scale = 1) => {
    if (scale === 1) return P.Texture.from(bitmap);
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const c = new OffscreenCanvas(w, h);
    const g = c.getContext("2d");
    g.imageSmoothingQuality = "high";
    g.drawImage(bitmap, 0, 0, w, h);
    return P.Texture.from(c);
  };
  const sub = (tex, at, scale = 1) =>
    new P.Texture({
      source: tex.source,
      frame: new P.Rectangle(at.x * scale, at.y * scale, at.width * scale, at.height * scale)
    });

  // ---- shaders -----------------------------------------------------------------------------------------------------
  const HEAD = `
struct GlobalUniforms { uProjectionMatrix: mat3x3<f32>, uWorldTransformMatrix: mat3x3<f32>, uWorldColorAlpha: vec4<f32>, uResolution: vec2<f32>, }
struct LocalUniforms { uTransformMatrix: mat3x3<f32>, uColor: vec4<f32>, uRound: f32, }
@group(0) @binding(0) var<uniform> globalUniforms: GlobalUniforms;
@group(1) @binding(0) var<uniform> localUniforms: LocalUniforms;
struct VSOut { @builtin(position) position: vec4<f32>, @location(0) vUV: vec2<f32>, }
@vertex fn mainVert(@location(0) aPosition: vec2<f32>, @location(1) aUV: vec2<f32>) -> VSOut {
  let mvp = globalUniforms.uProjectionMatrix * globalUniforms.uWorldTransformMatrix * localUniforms.uTransformMatrix;
  var o: VSOut;
  o.position = vec4<f32>((mvp * vec3<f32>(aPosition, 1.0)).xy, 0.0, 1.0);
  o.vUV = aUV;
  return o;
}`;
  const DULL = `${HEAD}
@group(2) @binding(0) var uTexture: texture_2d<f32>;
@group(2) @binding(1) var uSampler: sampler;
@fragment fn mainFrag(@location(0) vUV: vec2<f32>) -> @location(0) vec4<f32> {
  let c = textureSample(uTexture, uSampler, vUV);
  // the game's dull twin: every channel keeps 0.533 of itself and takes 0.233 of each other one (premultiplied in, out)
  let s = c.r + c.g + c.b;
  return vec4<f32>(c.rgb * 0.3 + vec3<f32>(s * 0.2333333), c.a);
}`;
  const PLAIN = `${HEAD}
@group(2) @binding(0) var uTexture: texture_2d<f32>;
@group(2) @binding(1) var uSampler: sampler;
@fragment fn mainFrag(@location(0) vUV: vec2<f32>) -> @location(0) vec4<f32> { return textureSample(uTexture, uSampler, vUV); }`;
  // The dock panel (ui.panels.dock-r28): #FDF8EC -> #F6EAD1, rim 1 white .95, shadows 0 -6 16 .07 and 0 8 16 .1 of rgb(30,58,63).
  // vUV is the place in units from the body's top left; params: body size, radius.
  const PANEL = `${HEAD}
struct Params { uBody: vec2<f32>, uRadius: f32, uPad: f32, }
@group(2) @binding(0) var<uniform> params: Params;
fn sdBox(p: vec2<f32>, b: vec2<f32>, r: f32) -> f32 {
  let q = abs(p) - b + vec2<f32>(r);
  return length(max(q, vec2<f32>(0.0))) + min(max(q.x, q.y), 0.0) - r;
}
// A Gaussian-blurred rounded box, read off its distance field: exact on straight edges, close on the corners.
fn shadow(p: vec2<f32>, b: vec2<f32>, r: f32, sigma: f32) -> f32 {
  let d = sdBox(p, b, r);
  let t = clamp(d / (sigma * 2.2), -1.0, 1.0);
  return 0.5 - 0.5 * t * (1.5 - 0.5 * t * t);
}
@fragment fn mainFrag(@location(0) vUV: vec2<f32>) -> @location(0) vec4<f32> {
  let half = params.uBody * 0.5;
  let p = vUV - half;
  let d = sdBox(p, half, params.uRadius);
  let aa = 0.5 / max(globalUniforms.uResolution.x / ${CW.toFixed(1)}, 1.0) * 0.5 + 0.25;
  let body = clamp(0.5 - d / (2.0 * aa), 0.0, 1.0);
  let rim = clamp(0.5 - (abs(d + 0.5) - 0.5) / (2.0 * aa), 0.0, 1.0) * 0.95;
  let ink = vec3<f32>(30.0, 58.0, 63.0) / 255.0;
  let s1 = shadow(p - vec2<f32>(0.0, -6.0), half, params.uRadius, 8.0) * 0.07;
  let s2 = shadow(p - vec2<f32>(0.0, 8.0), half, params.uRadius, 8.0) * 0.10;
  let sa = s1 + s2 * (1.0 - s1);
  let top = vec3<f32>(253.0, 248.0, 236.0) / 255.0;
  let bottom = vec3<f32>(246.0, 234.0, 209.0) / 255.0;
  var fill = mix(top, bottom, clamp(vUV.y / params.uBody.y, 0.0, 1.0));
  fill = mix(fill, vec3<f32>(1.0), rim);
  let rgb = fill * body + ink * sa * (1.0 - body);
  let a = body + sa * (1.0 - body);
  return vec4<f32>(rgb, a);
}`;
  // board.fx.gold-glow: radial-gradient(closest-side, 255,248,224,1 @0; 255,226,150,.9 @38%; 242,195,94,.4 @70%; 242,195,94,0 @100%)
  const GLOW = `${HEAD}
@fragment fn mainFrag(@location(0) vUV: vec2<f32>) -> @location(0) vec4<f32> {
  let t = length(vUV * 2.0 - vec2<f32>(1.0));
  let c0 = vec4<f32>(255.0, 248.0, 224.0, 255.0) / 255.0;
  let c1 = vec4<f32>(255.0 * 0.9, 226.0 * 0.9, 150.0 * 0.9, 255.0 * 0.9) / 255.0;
  let c2 = vec4<f32>(242.0 * 0.4, 195.0 * 0.4, 94.0 * 0.4, 255.0 * 0.4) / 255.0;
  let c3 = vec4<f32>(0.0);
  var c = mix(c0, c1, clamp(t / 0.38, 0.0, 1.0));
  c = mix(c, c2, clamp((t - 0.38) / 0.32, 0.0, 1.0));
  c = mix(c, c3, clamp((t - 0.7) / 0.3, 0.0, 1.0));
  return c;
}`;
  const shaderOf = (source, resources) =>
    P.Shader.from({
      gpu: { vertex: { entryPoint: "mainVert", source }, fragment: { entryPoint: "mainFrag", source } },
      resources
    });

  /** One mesh of many quads: quads = [{x, y, w, h, u0, v0, u1, v1}]. */
  const meshOf = (quads, shader) => {
    const n = quads.length;
    const pos = new Float32Array(n * 8);
    const uv = new Float32Array(n * 8);
    const idx = new Uint32Array(n * 6);
    quads.forEach((q, i) => {
      pos.set([q.x, q.y, q.x + q.w, q.y, q.x + q.w, q.y + q.h, q.x, q.y + q.h], i * 8);
      uv.set([q.u0, q.v0, q.u1, q.v0, q.u1, q.v1, q.u0, q.v1], i * 8);
      idx.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3], i * 6);
    });
    return new P.Mesh({ geometry: new P.MeshGeometry({ positions: pos, uvs: uv, indices: idx }), shader });
  };

  /** A grid of boxes of `side` units that covers the canvas `layers` times; answers [{x, y, i}]. */
  const grid = (w, h, layers, gap = 0) => {
    const cells = [];
    for (let l = 0; l < layers; l += 1) {
      const off = (l * 7) % Math.max(1, Math.floor(w / 3));
      for (let y = -off; y < CH; y += h + gap) for (let x = -off; x < CW; x += w + gap) cells.push({ x, y, i: cells.length });
    }
    return cells;
  };

  ab.build = async opts => {
    const o = { layers: 4, ...opts };
    const manifest = await (await fetch(new URL("manifest.json", location.href))).json();
    const B = manifest.bundles;
    const frameOf = key => {
      for (const b of Object.values(B)) for (const f of b.files) if (f.key === key && f.atlas) return f.atlas;
      throw new Error(`no atlas frame ${key}`);
    };
    const pageOf = id => {
      for (const b of Object.values(B)) for (const p of b.pages ?? []) if (p.id === id) return p;
      throw new Error(`no page ${id}`);
    };
    const V = ab.variants;
    const add = (name, make, info = {}) => {
      const c = new P.Container();
      c.visible = false;
      make(c);
      layer.addChild(c);
      V[name] = { c, info };
    };

    // --- items: the board family "echo", native 192 px art drawn at 42 units, and the same page at half size -------
    const fam = B["board.family.echo"];
    const famPage = fam.pages[0];
    const famBmp = await loadImage(famPage.path);
    const famFull = texOf(famBmp);
    const famHalf = texOf(famBmp, 0.5);
    const items = fam.files.filter(f => f.atlas && /^(board\.items\.[a-z]+-\d+)$/.test(f.key));
    const dulls = fam.files.filter(f => f.atlas && /-dull$/.test(f.key));
    const byKey = Object.fromEntries(fam.files.map(f => [f.key, f]));
    const SIDE = 42;
    const cells = grid(SIDE, SIDE, o.layers);
    const place = (f, cell) => {
      // the trimmed frame inside its 192 box, at 42 units a box
      const a = f.atlas;
      const k = SIDE / 192;
      return { x: cell.x + (a.offsetX ?? 0) * k, y: cell.y + (a.offsetY ?? 0) * k, w: a.width * k, h: a.height * k };
    };
    const sprites = (list, tex, scale) => c => {
      const cache = new Map();
      for (const cell of cells) {
        const f = list[cell.i % list.length];
        if (!cache.has(f.key)) cache.set(f.key, sub(tex, f.atlas, scale));
        const s = new P.Sprite(cache.get(f.key));
        const r = place(f, cell);
        s.position.set(r.x, r.y);
        s.width = r.w;
        s.height = r.h;
        c.addChild(s);
      }
    };
    const quadsOf = (list, page) =>
      cells.map(cell => {
        const f = list[cell.i % list.length];
        const a = f.atlas;
        return { ...place(f, cell), u0: a.x / page.width, v0: a.y / page.height, u1: (a.x + a.width) / page.width, v1: (a.y + a.height) / page.height };
      });
    const fillMpx = list => cells.reduce((s, cell) => { const r = place(list[cell.i % list.length], cell); return s + r.w * r.h; }, 0) * RES * RES / 1e6;
    add("items-192", sprites(items, famFull, 1), { mpx: fillMpx(items), n: cells.length, what: "item art, page as shipped (4.57 px/unit), Pixi batch" });
    add("items-96", sprites(items, famHalf, 0.5), { mpx: fillMpx(items), n: cells.length, what: "item art, page at half size (2.29 px/unit), Pixi batch" });
    add("dull-baked", sprites(dulls, famFull, 1), { mpx: fillMpx(dulls), n: cells.length, what: "baked dull twins, Pixi batch" });
    const twins = dulls.map(d => byKey[d.key.replace(/-dull$/, "")]);
    add("dull-shader-1mesh", c => c.addChild(meshOf(quadsOf(twins, famPage), shaderOf(DULL, { uTexture: famFull.source, uSampler: famFull.source.style }))),
      { mpx: fillMpx(twins), n: 1, what: "colour art + saturation in the fragment shader, one mesh, one draw" });
    add("plain-shader-1mesh", c => c.addChild(meshOf(quadsOf(twins, famPage), shaderOf(PLAIN, { uTexture: famFull.source, uSampler: famFull.source.style }))),
      { mpx: fillMpx(twins), n: 1, what: "colour art through a plain mesh shader, one mesh (the mesh path's own cost)" });
    add("dull-shader-54mesh", c => {
      const sh = shaderOf(DULL, { uTexture: famFull.source, uSampler: famFull.source.style });
      const q = quadsOf(twins, famPage);
      const per = Math.ceil(q.length / 54);
      for (let i = 0; i < q.length; i += per) c.addChild(meshOf(q.slice(i, i + per), sh));
    }, { mpx: fillMpx(twins), n: 54, what: "the same fill split over 54 meshes: 54 draws, as 54 dull cells of a board would be" });

    // --- panel: ui.panels.dock-r28 as a nine-slice, and as a distance-field shader -------------------------------
    const ui = B.ui;
    const dock = ui.files.find(f => f.key === "ui.panels.dock-r28");
    const uiPage = pageOf(dock.atlas.page);
    const uiBmp = await loadImage(uiPage.path);
    const uiFull = texOf(uiBmp);
    const uiHalf = texOf(uiBmp, 0.5);
    const OUT = { l: 16, t: 22, r: 16, b: 24 };
    const BODY = { w: 150, h: 110 };
    const pw = BODY.w + OUT.l + OUT.r;
    const ph = BODY.h + OUT.t + OUT.b;
    const pcells = grid(pw, ph, o.layers);
    const nine = (tex, scale) => c => {
      const t = sub(tex, dock.atlas, scale);
      for (const cell of pcells) {
        const s = new P.NineSliceSprite({ texture: t, leftWidth: 176 * scale, topHeight: 200 * scale, rightWidth: 176 * scale, bottomHeight: 208 * scale });
        s.scale.set(1 / (4 * scale));
        s.width = pw * 4 * scale;
        s.height = ph * 4 * scale;
        s.position.set(cell.x, cell.y);
        c.addChild(s);
      }
    };
    const pmpx = pcells.length * pw * ph * RES * RES / 1e6;
    add("panel-nine-4x", nine(uiFull, 1), { mpx: pmpx, n: pcells.length, what: "dock panel, nine-slice of the shipped 4 px/unit picture" });
    add("panel-nine-2x", nine(uiHalf, 0.5), { mpx: pmpx, n: pcells.length, what: "dock panel, nine-slice of the page at half size (2 px/unit)" });
    add("panel-sdf", c => {
      const quads = pcells.map(cell => ({ x: cell.x, y: cell.y, w: pw, h: ph, u0: -OUT.l, v0: -OUT.t, u1: BODY.w + OUT.r, v1: BODY.h + OUT.b }));
      c.addChild(meshOf(quads, shaderOf(PANEL, { params: { uBody: { value: new Float32Array([BODY.w, BODY.h]), type: "vec2<f32>" }, uRadius: { value: 28, type: "f32" }, uPad: { value: 0, type: "f32" } } })));
    }, { mpx: pmpx, n: 1, what: "dock panel drawn by a distance-field shader: gradient, rim, two soft shadows, no texture" });

    // --- glow: board.fx.gold-glow (1 px/unit, 236 x 190) drawn at 236 x 190 units, and the same gradient in a shader --
    const glow = frameOf("board.fx.gold-glow");
    const boardPage = pageOf(glow.page);
    const boardTex = texOf(await loadImage(boardPage.path));
    const gcells = grid(236, 190, o.layers);
    const gmpx = gcells.length * 236 * 190 * RES * RES / 1e6;
    add("glow-baked", c => {
      const t = sub(boardTex, glow);
      for (const cell of gcells) { const s = new P.Sprite(t); s.position.set(cell.x, cell.y); s.width = 236; s.height = 190; c.addChild(s); }
    }, { mpx: gmpx, n: gcells.length, what: "gold glow, the shipped 236 x 190 picture" });
    add("glow-shader", c => c.addChild(meshOf(gcells.map(cell => ({ x: cell.x, y: cell.y, w: 236, h: 190, u0: 0, v0: 0, u1: 1, v1: 1 })), shaderOf(GLOW, {}))),
      { mpx: gmpx, n: 1, what: "gold glow, the radial gradient computed in the fragment shader" });

    // --- full-screen picture: an episode page at its shipped size and at half -----------------------------------
    const room = B["ep01"].files.find(f => f.key === "ep01.ward.room") ?? Object.values(B).flatMap(b => b.files).find(f => f.key === "ep01.ward.room");
    if (room?.path) {
      const bmp = await loadImage(room.path);
      const full = texOf(bmp);
      const half = texOf(bmp, 0.5);
      const cover = tex => c => {
        for (let l = 0; l < o.layers; l += 1) { const s = new P.Sprite(tex); s.width = CW; s.height = CH; s.alpha = 0.999; c.addChild(s); }
      };
      const mpx = o.layers * CW * CH * RES * RES / 1e6;
      add("room-full", cover(full), { mpx, n: o.layers, what: `ward room ${bmp.width} x ${bmp.height} stretched over the canvas` });
      add("room-half", cover(half), { mpx, n: o.layers, what: "the same picture at half size" });
    }
    ab.attach();
    return Object.fromEntries(Object.entries(V).map(([k, v]) => [k, v.info]));
  };

  /** ASTC: one 6x6 void-extent texture (every block one colour) beside an rgba8 one of the same size; answers what the device said. */
  ab.astc = (w = 1536, h = 1536) => {
    const device = R.host.device();
    const out = { features: [...device.features].filter(f => f.startsWith("texture-compression")) };
    if (!device.features.has("texture-compression-astc")) return out;
    const bw = Math.ceil(w / 4);
    const bh = Math.ceil(h / 4);
    const data = new Uint8Array(bw * bh * 16);
    for (let i = 0; i < bw * bh; i += 1) {
      const o16 = i * 16;
      // void-extent block, LDR: 0x1FC header, all-ones extents, then RGBA 16-bit
      data.set([0xfc, 0xfd, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff], o16);
      const x = i % bw;
      const y = Math.floor(i / bw);
      const r = ((x * 7) % 256) * 257;
      const g = ((y * 5) % 256) * 257;
      const b = (((x + y) * 3) % 256) * 257;
      data.set([r & 255, r >> 8, g & 255, g >> 8, b & 255, b >> 8, 255, 255], o16 + 8);
    }
    const source = new P.CompressedSource({ format: "astc-4x4-unorm", width: bw * 4, height: bh * 4, resource: [data], alphaMode: "no-premultiply-alpha" });
    const rgba = new Uint8Array(bw * 4 * bh * 4 * 4);
    for (let y = 0; y < bh * 4; y += 1) for (let x = 0; x < bw * 4; x += 1) {
      const bx = Math.floor(x / 4);
      const by = Math.floor(y / 4);
      rgba.set([(bx * 7) % 256, (by * 5) % 256, ((bx + by) * 3) % 256, 255], (y * bw * 4 + x) * 4);
    }
    const plain = new P.BufferImageSource({ resource: rgba, width: bw * 4, height: bh * 4, format: "rgba8unorm", alphaMode: "no-premultiply-alpha" });
    const cover = src => {
      const c = new P.Container();
      c.visible = false;
      for (let l = 0; l < 4; l += 1) { const s = new P.Sprite(new P.Texture({ source: src })); s.width = CW; s.height = CH; s.alpha = 0.999; c.addChild(s); }
      layer.addChild(c);
      return c;
    };
    const mpx = 4 * CW * CH * RES * RES / 1e6;
    ab.variants["tex-rgba8"] = { c: cover(plain), info: { mpx, n: 4, what: `${bw * 4} x ${bh * 4} rgba8unorm, ${(rgba.length / 1048576).toFixed(1)} MB` } };
    ab.variants["tex-astc4x4"] = { c: cover(source), info: { mpx, n: 4, what: `${bw * 4} x ${bh * 4} astc-4x4, ${(data.length / 1048576).toFixed(2)} MB` } };
    out.ok = true;
    out.bytes = { rgba8: rgba.length, astc4x4: data.length };
    return out;
  };

  // ---- memory: n textures of one kind, each drawn once as an 8 px sprite, so the device report can be read around them --
  const memLayer = new P.Container();
  layer.addChild(memLayer);
  ab.frames = n =>
    new Promise(resolve => {
      let left = n;
      const tick = () => {
        if (R.sync.displayOf(ab.entity) === undefined) ab.findEntity();
        if (ab.entity !== undefined) R.invalidate(ab.entity);
        layer.alpha = layer.alpha === 1 ? 0.9999 : 1;
        left -= 1;
        if (left > 0) requestAnimationFrame(tick);
        else resolve(true);
      };
      requestAnimationFrame(tick);
    });
  ab.memMake = async (kind, n) => {
    ab.attach();
    let bytes = 0;
    for (let i = 0; i < n; i += 1) {
      let source;
      if (kind === "astc4x4-2048") {
        const data = new Uint8Array(512 * 512 * 16);
        for (let b = 0; b < 512 * 512; b += 1) {
          const v = ((b * 31 + i * 97) % 256) * 257;
          data.set([0xfc, 0xfd, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, v & 255, v >> 8, (b + i) & 255, (b + i) & 255, v & 255, v >> 8, 255, 255], b * 16);
        }
        bytes += data.length;
        source = new P.CompressedSource({ format: "astc-4x4-unorm", width: 2048, height: 2048, resource: [data], alphaMode: "no-premultiply-alpha" });
      } else {
        const side = kind === "rgba8-1024" ? 1024 : 2048;
        const data = new Uint8Array(side * side * 4);
        for (let b = 0; b < data.length; b += 4) { data[b] = (b * 7 + i * 13) & 255; data[b + 1] = (b >> 6) & 255; data[b + 2] = (b >> 12) & 255; data[b + 3] = 255; }
        bytes += data.length;
        source = new P.BufferImageSource({ resource: data, width: side, height: side, format: "rgba8unorm", alphaMode: "no-premultiply-alpha" });
      }
      const s = new P.Sprite(new P.Texture({ source }));
      s.width = 8;
      s.height = 8;
      s.position.set(4 + i * 10, 4);
      memLayer.addChild(s);
    }
    await ab.frames(8);
    return { kind, n, bytes, engine: R.stats().textureMb };
  };
  ab.memFree = async () => {
    for (const c of memLayer.removeChildren()) c.destroy({ texture: true, textureSource: true });
    await ab.frames(8);
    return R.stats().textureMb;
  };

  const ring = () => R.monitor.frames();
  /** Shows one variant (or none) for `frames` drawn frames and answers the medians of the ring over them. */
  ab.run = (name, frames = 90, skip = 15) =>
    new Promise(resolve => {
      ab.attach();
      for (const [k, v] of Object.entries(ab.variants)) v.c.visible = k === name;
      back.visible = false;
      let left = frames + skip;
      const from = { at: 0 };
      const tick = () => {
        if (R.sync.displayOf(ab.entity) === undefined) ab.findEntity();
        if (ab.entity !== undefined) R.invalidate(ab.entity);
        layer.alpha = layer.alpha === 1 ? 0.9999 : 1;
        if (left === frames) from.at = ring().written;
        left -= 1;
        if (left > 0) return requestAnimationFrame(tick);
        const r = ring();
        const c = r.columns;
        const rows = [];
        for (let at = Math.max(from.at, r.written - r.capacity); at < r.written; at += 1) {
          const s = (((r.newest - (r.written - 1 - at)) % r.capacity) + r.capacity) % r.capacity;
          rows.push([c.gpuMs[s], c.workMs[s], c.draws[s]]);
        }
        const med = i => {
          const a = rows.map(x => x[i]).filter(x => !Number.isNaN(x)).sort((x, y) => x - y);
          return a.length ? Math.round(a[Math.floor(a.length / 2)] * 100) / 100 : null;
        };
        const p90 = i => {
          const a = rows.map(x => x[i]).filter(x => !Number.isNaN(x)).sort((x, y) => x - y);
          return a.length ? Math.round(a[Math.floor(a.length * 0.9)] * 100) / 100 : null;
        };
        const res = { name, drawn: rows.length, asked: frames, gpu: med(0), gpu90: p90(0), work: med(1), work90: p90(1), draws: med(2) };
        ab.log.push(res);
        resolve(res);
      };
      requestAnimationFrame(tick);
    });
  const back = new P.Graphics().rect(0, 0, CW, CH).fill(0x2a3a40);
  back.visible = false;
  layer.addChildAt(back, 0);
  ab.backdrop = on => { back.visible = on; };
  /** Shows one variant for `ms` and answers every drawn frame: the wall clock of its tick and its GPU ms from the ring. */
  ab.runFor = (name, ms = 7000) =>
    new Promise(resolve => {
      ab.attach();
      for (const [k, v] of Object.entries(ab.variants)) v.c.visible = k === name;
      back.visible = false;
      const stamps = [];
      const start = ring().written;
      const until = performance.now() + ms;
      const tick = () => {
        if (R.sync.displayOf(ab.entity) === undefined) ab.findEntity();
        if (ab.entity !== undefined) R.invalidate(ab.entity);
        layer.alpha = layer.alpha === 1 ? 0.9999 : 1;
        stamps.push(Date.now());
        if (performance.now() < until) return requestAnimationFrame(tick);
        const r = ring();
        const c = r.columns;
        const gpu = [];
        const work = [];
        const draws = [];
        for (let at = Math.max(start, r.written - r.capacity); at < r.written; at += 1) {
          const s = (((r.newest - (r.written - 1 - at)) % r.capacity) + r.capacity) % r.capacity;
          gpu.push(Number.isNaN(c.gpuMs[s]) ? -1 : Math.round(c.gpuMs[s] * 100) / 100);
          work.push(Math.round(c.workMs[s] * 10) / 10);
          draws.push(c.draws[s]);
        }
        resolve({ name, t: stamps.slice(-gpu.length), gpu, work, draws, ticks: stamps.length });
      };
      requestAnimationFrame(tick);
    });
  ab.hide = () => { for (const v of Object.values(ab.variants)) v.c.visible = false; layer.alpha = 1; if (ab.entity !== undefined) R.invalidate(ab.entity); };
  ab.show = name => { ab.attach(); for (const [k, v] of Object.entries(ab.variants)) v.c.visible = k === name; if (ab.entity !== undefined) R.invalidate(ab.entity); };
  ab.findEntity = () => {
    const size = R.viewport.size();
    for (let y = 0.05; y < 1; y += 0.05) for (let x = 0.1; x < 1; x += 0.1) {
      const e = R.sync.hitTest(size.width * x, size.height * y, () => true);
      if (e !== undefined) { ab.entity = e; return e; }
    }
    return undefined;
  };
  /**
   * The canvas as it was just drawn, as a PNG data URL of the box [x, y, w, h] in canvas px. A WebGPU canvas can be
   * read only in the frame that drew it, after the draw: the read is queued from a timer, so its frame callback is
   * registered after the engine's, and it is repeated until the copy is not empty.
   */
  ab.shot = (name, box) =>
    new Promise(resolve => {
      ab.show(name);
      back.visible = true;
      const [x, y, w, h] = box ?? [0, 0, canvas.width, canvas.height];
      const c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      const g = c.getContext("2d", { willReadFrequently: true });
      let n = 0;
      const poke = () => {
        if (R.sync.displayOf(ab.entity) === undefined) ab.findEntity();
        if (ab.entity !== undefined) R.invalidate(ab.entity);
        layer.alpha = layer.alpha === 1 ? 0.9999 : 1;
      };
      const read = () => {
        n += 1;
        g.clearRect(0, 0, w, h);
        g.drawImage(canvas, x, y, w, h, 0, 0, w, h);
        const probe = g.getImageData(Math.floor(w / 2), Math.floor(h / 2), 1, 1).data;
        if (n >= 6 && probe[3] > 0) return resolve(c.toDataURL("image/png"));
        if (n > 80) return resolve("");
        poke();
        setTimeout(() => requestAnimationFrame(read), 0);
      };
      poke();
      setTimeout(() => requestAnimationFrame(read), 0);
    });
  ab.facts = () => ({
    kind: R.host.kind(), resolution: RES, canvas: [canvas.width, canvas.height], css: [CW, CH], dpr: devicePixelRatio,
    units: R.viewport.size(), features: [...(R.host.device()?.features ?? [])], stats: R.stats(), path: game.flow.state().path,
    limits: { maxTextureDimension2D: R.host.device()?.limits.maxTextureDimension2D }
  });
  return true;
})();
