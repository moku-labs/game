"""Report pictures: tiny inline atlas thumbnails, the item family example, baked examples, offender pairs."""
import json, os, base64, io, re
import numpy as np
from PIL import Image, ImageDraw
S = os.path.dirname(os.path.abspath(__file__)); R = S + "/../report3"; G = "/Users/hannakucherenko/projects/memory_missing"
os.makedirs(R + "/ex", exist_ok=True); os.makedirs(R + "/over", exist_ok=True)
pages = json.load(open(S + "/pages.json")); waste = {e["key"]: e for e in json.load(open(S + "/waste.json"))}
cl = {o["key"]: o for o in json.load(open(S + "/../classes2.json"))}
# 1. inline thumbnails: they are part of the page itself, so the gallery shows even if no other file loads
inline = {}
for p in pages:
    im = Image.open(f"{R}/full/{p['name']}.webp").convert("RGBA")
    bg = Image.new("RGBA", im.size, (44, 47, 54, 255)); bg.alpha_composite(im); t = bg.convert("RGB"); t.thumbnail((260, 260), Image.LANCZOS)
    f = io.BytesIO(); t.save(f, "WEBP", quality=55, method=6); inline[p["name"]] = base64.b64encode(f.getvalue()).decode()
json.dump(inline, open(S + "/inline.json", "w")); print("inline thumbs", sum(len(v) for v in inline.values()) // 1024, "KB base64")
def on(im, colour, pad=8, scale=1):
    im = im.convert("RGBA")
    if scale != 1: im = im.resize((round(im.width * scale), round(im.height * scale)), Image.LANCZOS if scale < 1 else Image.NEAREST)
    bg = Image.new("RGBA", (im.width + pad * 2, im.height + pad * 2), colour); bg.alpha_composite(im, (pad, pad)); return bg.convert("RGB")
def save(im, name, q=90): im.save(f"{R}/{name}", "WEBP", quality=q, method=6); return im.size
# 2. one board item and its four companions, each at its true pixel size
I = G + "/features/board/assets/items/association-08"
sizes = {}
for suf, bg in (("", (235, 221, 190, 255)), ("-dull", (235, 221, 190, 255)), ("-shadow", (235, 221, 190, 255)), ("-shelf", (235, 221, 190, 255)), ("-fly42", (235, 221, 190, 255))):
    sizes[suf or "art"] = save(on(Image.open(I + suf + ".png"), bg, 6), f"ex/item{suf or '-art'}.webp")
print(sizes)
# the same item as the board draws it: 42 units = 84 px at 2 px a unit
save(on(Image.open(I + ".png").convert("RGBA").resize((84, 84), Image.LANCZOS), (235, 221, 190, 255), 6), "ex/item-drawn84.webp")
# 3. baked examples from the shared layer and the board
def find(key):
    return G + "/" + cl[key]["path"]
for key, name, bg in (("ui.panels.dock-r28", "panel-dock", (70, 96, 100, 255)), ("board.fx.gold-glow", "glow-gold", (42, 58, 64, 255))):
    im = Image.open(find(key)); print(key, im.size); save(on(im, bg, 10, 0.5 if im.width > 500 else 1), f"ex/{name}.webp")
# 4. padding: a corner of an atlas page, five times larger, with every frame outlined
fr = json.load(open(R + "/data/frames.json"))["board.family.echo__main-0"]
pg = Image.open(R + "/full/board.family.echo__main-0.webp").convert("RGBA")
x0, y0, w, h = 150, 150, 150, 110; z = 5
c = Image.new("RGBA", (w, h), (44, 47, 54, 255)); c.alpha_composite(pg.crop((x0, y0, x0 + w, y0 + h))); c = c.resize((w * z, h * z), Image.NEAREST)
d = ImageDraw.Draw(c)
for f in fr:
    x, y, fw, fh = f[1] - x0, f[2] - y0, f[3], f[4]
    if x + fw < 0 or y + fh < 0 or x > w or y > h: continue
    d.rectangle([x * z, y * z, (x + fw) * z - 1, (y + fh) * z - 1], outline=(255, 214, 10, 255), width=2)
save(c.convert("RGB"), "ex/padding.webp")
# 5. offender pairs: the source at its pixel size beside the size the screen needs at 2 px a unit (one common scale)
def pair(key, name, bg=(235, 221, 190, 255), cap=560):
    e = waste[key]; src = Image.open(find(key)).convert("RGBA")
    need = e["need2.0"]; k = min(1, cap / max(src.size))
    a = src.resize((round(src.width * k), round(src.height * k)), Image.LANCZOS)
    b = src.resize((max(1, round(need[0] * k)), max(1, round(need[1] * k))), Image.LANCZOS)
    gap = 28; W = a.width + gap + b.width + 24; H = max(a.height, b.height) + 24
    c = Image.new("RGBA", (W, H), bg); c.alpha_composite(a, (12, 12)); c.alpha_composite(b, (12 + a.width + gap, 12 + a.height - b.height))
    save(c.convert("RGB"), f"over/{name}.webp", 86)
    return dict(key=key, name=name, w=e["w"], h=e["h"], need=need, du=e["du"], dens=e["dens"], waste=e["waste2.0"], mb=e["mb"], cp=e["cp"], view=e["view"], src=e["src"], k=round(k, 3), typ=e.get("typ"))
picks = [("daily.bow-string", "daily-bow"), ("daily.gift-1", "daily-gift"), ("daily.case-lid", "daily-lid"), ("ui.portraits.mira-doubt", "portrait"), ("puzzles.rounds.round-01", "puzzle-round"),
         ("album.art.romance-01-01", "album-card"), ("board.items.association-08-dull", "item-dull"), ("ep01.portraits.mira-doubt", "talk-portrait"), ("quests.office.office", "office"), ("ui.kit.sphere-frost", "sphere"),
         ("ep01.case.alice", "case-page"), ("ep01.inspect.belongings", "inspect")]
out = []
for key, name in picks:
    if key in waste and waste[key]["src"] != "none": out.append(pair(key, name, (42, 58, 64, 255) if name in ("sphere",) else (235, 221, 190, 255)))
    else: print("skip", key)
json.dump(out, open(S + "/over.json", "w"), ensure_ascii=False)
for o in out: print(o["key"], o["w"], o["h"], "->", o["need"], "dens", o["dens"], "waste", o["waste"], o["cp"], o["view"])
