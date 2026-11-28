"""Builds the look scenes for the phone: items in five packed sizes, and real pictures as RGBA, ASTC 4x4 and ASTC 8x8."""
import json, os, base64, subprocess, io, sys
import numpy as np
from PIL import Image
S = os.path.dirname(os.path.abspath(__file__)); G = "/Users/hannakucherenko/projects/memory_missing"; A = S + "/astc"; OUT = S + "/look"
FLIP = len(sys.argv) > 1 and sys.argv[1] == "flip"
def b64(b): return base64.b64encode(b).decode()
def png_bytes(im):
    f = io.BytesIO(); im.save(f, "PNG"); return f.getvalue()
def premult(im):
    a = np.asarray(im.convert("RGBA")).astype(np.float32); a[:, :, :3] *= a[:, :, 3:4] / 255
    return a
def resize(im, side):
    """Lanczos in premultiplied space, as a packer would shrink a picture."""
    p = premult(im); chans = [Image.fromarray(p[:, :, i]).resize((side, side), Image.LANCZOS) for i in range(4)]
    r = np.stack([np.asarray(c) for c in chans], axis=2); al = np.clip(r[:, :, 3:4], 0, 255)
    rgb = np.where(al > 0, r[:, :, :3] * 255 / np.maximum(al, 1e-6), 0)
    return Image.fromarray(np.clip(np.concatenate([rgb, al], axis=2), 0, 255).round().astype(np.uint8), "RGBA")
def astc(im, block, name):
    """ImageIO's ASTC encoder; the picture goes in premultiplied, so the texture is premultiplied on the GPU."""
    p = premult(im); pm = Image.fromarray(np.clip(np.concatenate([p[:, :, :3], p[:, :, 3:4]], axis=2), 0, 255).round().astype(np.uint8), "RGBA")
    if FLIP: pm = pm.transpose(Image.FLIP_TOP_BOTTOM)
    src = f"{A}/{name}.png"; dst = f"{A}/{name}-{block}.astc"; pm.save(src)
    subprocess.run([A + "/enc", src, dst, str(block)], check=True, stdout=subprocess.DEVNULL)
    return open(dst, "rb").read()
# ---- scene 1: items ----------------------------------------------------------------------------------------------
names = ["association-08", "echo-07", "childhood-04", "roads-06", "workshop-02"]
sizes = [192, 128, 112, 96, 84]
tex = {}; tiles = []; marks = []
for r, n in enumerate(names):
    im = Image.open(f"{G}/features/board/assets/items/{n}.png").convert("RGBA")
    for c, s in enumerate(sizes):
        t = im if s == 192 else resize(im, s)
        tex[f"{n}@{s}"] = dict(kind="png", w=s, h=s, b64=b64(png_bytes(t)))
        tiles.append(dict(tex=f"{n}@{s}", u=42, cx=60 + c * 100, cy=60 + r * 100)); marks.append(dict(scene="items", row=n, col=s, u=42, cx=60 + c * 100, cy=60 + r * 100))
for r, n in enumerate(names[:3]):
    for c, s in enumerate([192, 128, 96]):
        tiles.append(dict(tex=f"{n}@{s}", u=88, cx=110 + c * 200, cy=640 + r * 190)); marks.append(dict(scene="items", row=n, col=s, u=88, cx=110 + c * 200, cy=640 + r * 190))
json.dump(dict(what="board items packed at 192, 128, 112, 96 and 84 px, drawn at 42 and at 88 units", bg=0xEBDDBE, h=1130, tex=tex, tiles=tiles), open(OUT + "/items.json", "w"))
# ---- scene 2: RGBA against ASTC, one texel a canvas pixel -------------------------------------------------------------
def crop(path, box, bg=None):
    im = Image.open(path).convert("RGBA").crop(box); return im
D = G + "/dist/web"; m = json.load(open(D + "/manifest.json"))["bundles"]
def page(pid):
    for b in m.values():
        for p in b.get("pages", []):
            if p["id"] == pid: return D + "/" + p["path"]
ui = Image.open(page("ui/main-1")); k = ui.width / 560
fam = Image.open(page("board.family.echo/main-0"))
rows = [
 ("album", "карточка альбома (арт)", crop(G + "/features/album/assets/art/romance-01-01.webp", (150, 190, 406, 446))),
 ("portrait", "портрет (арт с прозрачным фоном)", crop(G + "/shared/assets/portraits/mira-doubt.webp", (130, 40, 386, 296))),
 ("pano", "панорама воспоминания (арт)", crop(G + "/features/episodes/ep05/assets/memory/hall.webp", (330, 230, 586, 486))),
 ("items", "страница атласа предметов (прозрачность)", fam.convert("RGBA").crop((0, 0, 256, 256))),
 ("ui", "интерфейс: кнопки с тенью и градиентом", ui.convert("RGBA").crop((int(20 * k), int(120 * k), int(20 * k) + 256, int(120 * k) + 256))),
]
tex = {}; tiles = []; bands = []
for r, (id_, label, im) in enumerate(rows):
    y = r * 256
    im.save(f"{OUT}/src-{id_}.png")
    tex[id_ + "/rgba"] = dict(kind="png", w=256, h=256, b64=b64(png_bytes(im)))
    tex[id_ + "/astc4"] = dict(kind="astc4", w=256, h=256, b64=b64(astc(im, 4, id_)), flip=not FLIP and False)
    tex[id_ + "/astc8"] = dict(kind="astc8", w=256, h=256, b64=b64(astc(im, 8, id_)), flip=not FLIP and False)
    for c, kind in enumerate(["rgba", "astc4", "astc8"]):
        tiles.append(dict(tex=f"{id_}/{kind}", x=c * 256, y=y, dw=256, dh=256)); marks.append(dict(scene="astc", row=id_, label=label, col=kind, x=c * 256, y=y))
    # transparent pictures stand on the game's cream and on a dark band, half and half
    bands.append(dict(x=0, y=y, w=768, h=128, fill=0xEBDDBE)); bands.append(dict(x=0, y=y + 128, w=768, h=128, fill=0x2A3A40))
json.dump(dict(what="five real pictures as RGBA8, ASTC 4x4 and ASTC 8x8, one texel a canvas pixel", bg=0xEBDDBE, h=1280, bands=bands, tex=tex, tiles=tiles), open(OUT + "/astc.json", "w"))
json.dump(marks, open(OUT + "/marks.json", "w"), ensure_ascii=False)
for f in ("items.json", "astc.json"): print(f, os.path.getsize(OUT + "/" + f))
sz = {k: len(base64.b64decode(v["b64"])) for k, v in tex.items()}; print(sz)
