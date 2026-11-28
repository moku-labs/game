/**
 * Look scenes (2026-11-28), on top of bench.js: a scene is a list of textures (PNG, ASTC 4x4, ASTC 8x8, all as
 * base64) and of tiles that draw them at a given place of the canvas. A tile is sized in canvas px (`dw`, `dh`, one
 * texel a pixel when they equal the texture) or in design units (`u`, as the game draws it). The scene becomes a
 * bench variant, so `__ab.shot(name, box)` reads it back as the device drew it.
 */
(() => {
  const ab = globalThis.__ab;
  const R = game.renderer;
  const P = R.host.pixi();
  const canvas = R.host.canvas();
  const RES = R.host.resolution();
  const bytesOf = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));

  ab.look = async (name, scene) => {
    const c = new P.Container();
    c.visible = false;
    // canvas px a design unit: the frame's width over the reference width
    const k = canvas.width / R.viewport.size().width;
    c.addChild(new P.Graphics().rect(0, 0, canvas.width / RES, scene.h / RES).fill(scene.bg));
    for (const band of scene.bands ?? []) c.addChild(new P.Graphics().rect(band.x / RES, band.y / RES, band.w / RES, band.h / RES).fill(band.fill));
    const made = {};
    for (const [id, d] of Object.entries(scene.tex)) {
      if (d.kind === "png") {
        made[id] = P.Texture.from(await createImageBitmap(new Blob([bytesOf(d.b64)], { type: "image/png" })));
      } else {
        // an .astc file: 16 bytes of header, then the blocks; the picture was premultiplied before it was encoded
        const source = new P.CompressedSource({
          format: d.kind === "astc8" ? "astc-8x8-unorm" : "astc-4x4-unorm",
          width: d.w,
          height: d.h,
          resource: [bytesOf(d.b64).subarray(16)],
          alphaMode: "premultiplied-alpha"
        });
        made[id] = new P.Texture({ source });
      }
    }
    for (const t of scene.tiles) {
      const s = new P.Sprite(made[t.tex]);
      const dw = t.u ? t.u * k : t.dw;
      const dh = t.u ? t.u * k : t.dh;
      const x = t.u ? t.cx - dw / 2 : t.x;
      const y = t.u ? t.cy - dh / 2 : t.y;
      s.width = dw / RES;
      s.height = dh / RES;
      s.position.set(x / RES, y / RES);
      if (scene.tex[t.tex].flip) {
        s.scale.y = -s.scale.y;
        s.position.y += dh / RES;
      }
      c.addChild(s);
    }
    ab.layer.addChild(c);
    ab.variants[name] = { c, info: { what: scene.what } };
    return { name, k, tiles: scene.tiles.length, textures: Object.keys(made).length };
  };
  /** Draws a bench variant `times` larger from the canvas's top left, for a look at its edges. */
  ab.zoom = (name, times) => {
    ab.variants[name].c.scale.set(times);
    return true;
  };
  return true;
})();
