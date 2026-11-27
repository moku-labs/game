"""Per-picture statistics from the SOURCE files of the game. Writes frames.json."""
import json, os, hashlib, sys
from PIL import Image
import numpy as np

G = "/Users/hannakucherenko/projects/memory_missing"
OUT = os.path.dirname(os.path.abspath(__file__))
src = json.load(open(G + "/generated/manifest.json"))
dist = json.load(open(G + "/dist/web/manifest.json"))
where = {}
for n, b in dist["bundles"].items():
    for f in b["files"]:
        at = f.get("atlas")
        where[f["key"]] = {"page": at["page"], "aw": at["width"], "ah": at["height"]} if at else {"page": None, "mb": f.get("mb", 0), "mips": f.get("mips", False)}

def lowfreq(pm, factor):
    h, w = pm.shape[:2]
    if w < factor * 4 or h < factor * 4:
        return None
    im = Image.fromarray(pm, "RGBA")
    small = im.resize((max(1, w // factor), max(1, h // factor)), Image.BOX)
    back = np.asarray(small.resize((w, h), Image.BILINEAR)).astype(np.int16)
    d = np.abs(back - pm.astype(np.int16))
    return float(d.mean()), float(np.percentile(d, 99.5)), int(d.max())

def dhash(a):
    g = Image.fromarray(a).resize((9, 8), Image.BILINEAR)
    x = np.asarray(g).astype(np.int16)
    bits = (x[:, 1:] > x[:, :-1]).flatten()
    return "".join("1" if b else "0" for b in bits)

rows = []
for n, b in src["bundles"].items():
    for f in b["files"]:
        if "width" not in f:
            continue
        p = G + "/" + f["path"]
        try:
            im = Image.open(p).convert("RGBA")
        except Exception as e:
            print("ERR", p, e, file=sys.stderr); continue
        a = np.asarray(im)
        al = a[:, :, 3]
        nz = al > 0
        ys, xs = np.where(nz)
        if len(xs) == 0:
            bbox = (0, 0, 1, 1)
        else:
            bbox = (int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1)
        t = a[bbox[1]:bbox[3], bbox[0]:bbox[2]]
        tal = t[:, :, 3].astype(np.float32) / 255
        pm = t.copy()
        pm[:, :, :3] = (t[:, :, :3].astype(np.float32) * tal[:, :, None]).round().astype(np.uint8)
        vis = t[:, :, 3] > 8
        rgb = t[:, :, :3][vis].astype(np.float32)
        rgb_std = float(rgb.std(axis=0).mean()) if len(rgb) else 0.0
        mean_rgb = [float(v) for v in rgb.mean(axis=0)] if len(rgb) else [0, 0, 0]
        tot = t.shape[0] * t.shape[1]
        partial = float(((t[:, :, 3] > 0) & (t[:, :, 3] < 250)).sum()) / tot
        opaque = float((t[:, :, 3] >= 250).sum()) / tot
        lf = {k: lowfreq(pm, k) for k in (2, 4, 8)}
        luma = (pm[:, :, :3].astype(np.float32).mean(axis=2) * 0.5 + pm[:, :, 3] * 0.5).astype(np.uint8)
        w = where.get(f["key"], {})
        rows.append({
            "key": f["key"], "bundle": n, "path": f["path"], "w": f["width"], "h": f["height"],
            "tw": t.shape[1], "th": t.shape[0], "nine": f.get("nine"), "mips": f.get("mips", False),
            "page": w.get("page"), "rgb_std": rgb_std, "mean_rgb": mean_rgb, "partial": partial, "opaque": opaque,
            "lf": lf, "sha": hashlib.sha1(pm.tobytes() + bytes(str(pm.shape), "ascii")).hexdigest(),
            "dhash": dhash(luma), "aspect": t.shape[1] / t.shape[0], "disk": os.path.getsize(p),
        })
json.dump(rows, open(OUT + "/frames.json", "w"))
print(len(rows))
