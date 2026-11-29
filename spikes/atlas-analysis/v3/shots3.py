"""Turns the look shots (a phone pass or the Mac dry run) into the report's pictures and their difference numbers.
shots3.py <dir> <prefix> <a26|mac> [note]"""
import json, os, sys
import numpy as np
from PIL import Image
S = os.path.dirname(os.path.abspath(__file__)); R = S + "/../report3"; os.makedirs(R + "/a26", exist_ok=True)
src, prefix, device = sys.argv[1], sys.argv[2], sys.argv[3]; note = sys.argv[4] if len(sys.argv) > 4 else ""
def load(name): return Image.open(f"{src}/{prefix}{name}.png").convert("RGB")
def save(im, name, q=88): im.save(f"{R}/a26/{name}.webp", "WEBP", quality=q, method=6); print(name, im.size, os.path.getsize(f"{R}/a26/{name}.webp") // 1024, "KB")
def over16(a, b): d = np.abs(np.asarray(a).astype(int) - np.asarray(b).astype(int)).max(axis=2); return round(100 * float((d > 16).mean()), 2)
out = {"note": note, "device": device}
items = load("look-items")
# rows of 100 px cells, five columns: 192, 128, 112, 96, 84
block = items.crop((10, 10, 510, 510)); save(block.resize((1500, 1500), Image.NEAREST), "items42", 90)
d = {}
for c, size in enumerate([128, 112, 96, 84], start=1):
    vals = [over16(items.crop((10, 10 + r * 100, 110, 110 + r * 100)), items.crop((10 + c * 100, 10 + r * 100, 110 + c * 100, 110 + r * 100))) for r in range(5)]
    d[str(size)] = dict(over16=round(sum(vals) / len(vals), 2), rows=vals)
out["items42"] = d
big = items.crop((10, 545, 610, 1115)); save(big.resize((1200, 1140), Image.NEAREST), "items88", 90)
d = {}
for c, size in enumerate([128, 96], start=1):
    vals = [over16(items.crop((10, 545 + r * 190, 210, 735 + r * 190)), items.crop((10 + c * 200, 545 + r * 190, 210 + c * 200, 735 + r * 190))) for r in range(3)]
    d[str(size)] = dict(over16=round(sum(vals) / len(vals), 2), rows=vals)
out["items88"] = d
a = load("look-astc"); save(a.resize((1536, 2560), Image.NEAREST), "astc", 90)
d = {}
for r, id_ in enumerate(["album", "portrait", "pano", "items", "ui"]):
    t = lambda c: a.crop((c * 256, r * 256, c * 256 + 256, r * 256 + 256))
    d[id_] = dict(astc4=over16(t(0), t(1)), astc8=over16(t(0), t(2)))
out["astc"] = d
def trio(suffix, box, name):
    parts = [load(n + suffix).crop(box) for n in ("panel-nine-4x", "panel-nine-2x", "panel-sdf")]
    if all(len(set(p.getdata())) < 3 for p in parts):
        # an empty read (backdrop only): the picture of the Mac dry run stands in, and the page says so
        parts = [Image.open(f"{S}/mac/mac-{n}{suffix}.png").convert("RGB").crop(box) for n in ("panel-nine-4x", "panel-nine-2x", "panel-sdf")]; out[name] = "mac"
    w, h = parts[0].size; c = Image.new("RGB", (w * 3 + 16, h), (245, 247, 246))
    for i, p in enumerate(parts): c.paste(p, (i * (w + 8), 0))
    save(c, name, 90)
trio("", (0, 0, 380, 330), "panel-x1"); trio("-x3", (0, 0, 480, 420), "panel-x3")
json.dump(out, open(S + "/shots.json", "w"), ensure_ascii=False)
print(json.dumps({k: v for k, v in out.items() if k != "note"}))
