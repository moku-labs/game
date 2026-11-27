"""Atlas pages as pictures: checker background, frame outlines. Writes sheets/<id>.webp (max 1100 px)."""
import json, os
from PIL import Image, ImageDraw
import numpy as np

G = "/Users/hannakucherenko/projects/memory_missing"
OUT = os.path.dirname(os.path.abspath(__file__)) + "/sheets2"
os.makedirs(OUT, exist_ok=True)
m = json.load(open(G + "/dist/web/manifest.json"))
CL = {o["key"]: o for o in json.load(open(os.path.dirname(os.path.abspath(__file__)) + "/classes.json"))}
COL = {"art": (74, 222, 128), "panel": (250, 204, 21), "shadow": (167, 139, 250), "light": (251, 146, 60), "blur": (251, 146, 60), "dull": (96, 165, 250), "dup": (244, 114, 182)}
def group(o):
    if o is None: return "art"
    if o["cls"] != "baked": return o["cls"]
    s = o["sub"].rstrip("?")
    if s.startswith("shadow"): return "shadow"
    if s == "dull-twin": return "dull"
    if s in ("panel-nine", "surface", "ring"): return "panel"
    if s == "blur-copy": return "blur"
    return "light"
A = G + "/dist/assets/"

def checker(w, h, s=16):
    yy, xx = np.mgrid[0:h, 0:w]
    c = (((xx // s) + (yy // s)) % 2).astype(np.uint8)
    base = np.where(c[:, :, None] == 1, np.array([58, 62, 70], np.uint8), np.array([44, 47, 54], np.uint8))
    return Image.fromarray(base.astype(np.uint8), "RGB")

for name, b in m["bundles"].items():
    frames = {}
    for f in b["files"]:
        at = f.get("atlas")
        if at:
            frames.setdefault(at["page"], []).append((f["key"], at))
    for p in b.get("pages", []):
        im = Image.open(A + p["path"]).convert("RGBA")
        bg = checker(im.width, im.height)
        bg.paste(im, (0, 0), im)
        d = ImageDraw.Draw(bg)
        for key, at in frames.get(p["id"], []):
            d.rectangle([at["x"], at["y"], at["x"] + at["width"] - 1, at["y"] + at["height"] - 1], outline=COL[group(CL.get(key))], width=3)
        scale = min(1.0, 1100 / max(im.width, im.height))
        if scale < 1:
            bg = bg.resize((round(im.width * scale), round(im.height * scale)), Image.LANCZOS)
        bg.save(OUT + "/" + p["id"].replace("/", "__") + ".webp", quality=72, method=4)
print(len(os.listdir(OUT)), sum(os.path.getsize(OUT + "/" + f) for f in os.listdir(OUT)) / 1e6)
