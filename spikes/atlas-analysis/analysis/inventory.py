"""Inventory of the built game bundles: pages, fill, disk, GPU MB. Writes inventory.json."""
import json, os, sys, collections
from PIL import Image
import numpy as np

G = "/Users/hannakucherenko/projects/memory_missing"
OUT = os.path.dirname(os.path.abspath(__file__))
m = json.load(open(G + "/dist/web/manifest.json"))
A = G + "/dist/assets/"
inv = {}
for name, b in m["bundles"].items():
    pages = {}
    for p in b.get("pages", []):
        path = A + p["path"]
        im = Image.open(path)
        a = np.asarray(im.convert("RGBA"))[:, :, 3]
        pages[p["id"]] = {
            "path": p["path"], "w": p["width"], "h": p["height"], "mb": p["mb"],
            "disk": os.path.getsize(path), "fmt": im.format, "mode": im.mode,
            "alpha_cov": float((a > 0).mean()), "frames": 0, "frame_area": 0,
        }
    loose, audio, fonts = [], 0, []
    disk_audio = 0
    for f in b["files"]:
        at = f.get("atlas")
        if at:
            pg = pages[at["page"]]
            pg["frames"] += 1
            pg["frame_area"] += at["width"] * at["height"]
        elif f.get("kind") == "audio":
            audio += 1
            disk_audio += os.path.getsize(A + f["path"]) if "path" in f else 0
        elif f.get("kind") == "font":
            fonts.append({"key": f["key"], "mb": f["mb"], "pages": f.get("pages")})
        elif "path" in f and "width" in f:
            path = A + f["path"]
            loose.append({"key": f["key"], "path": f["path"], "w": f["width"], "h": f["height"],
                          "mb": f["mb"], "mips": f.get("mips", False), "nine": "nine" in f,
                          "disk": os.path.getsize(path)})
        else:
            loose.append({"key": f["key"], "other": {k: v for k, v in f.items() if k != "key"}})
    inv[name] = {
        "tier": b["tier"], "release": b.get("release"), "parent": b.get("parent"), "feature": b["feature"],
        "mb": b["mb"], "pages": pages, "loose": loose, "audio": audio, "disk_audio": disk_audio, "fonts": fonts,
        "nfiles": len(b["files"]),
    }
json.dump(inv, open(OUT + "/inventory.json", "w"))

# summary
tot_mb = sum(v["mb"] for v in inv.values())
pg_mb = sum(p["mb"] for v in inv.values() for p in v["pages"].values())
loose_mb = sum(l.get("mb", 0) for v in inv.values() for l in v["loose"])
font_mb = sum(f["mb"] for v in inv.values() for f in v["fonts"])
npages = sum(len(v["pages"]) for v in inv.values())
nloose = sum(1 for v in inv.values() for l in v["loose"] if "w" in l)
print(f"bundles={len(inv)} total_mb={tot_mb:.1f} pages={npages} page_mb={pg_mb:.1f} loose={nloose} loose_mb={loose_mb:.1f} font_mb={font_mb:.1f}")
bt = collections.defaultdict(lambda: [0, 0.0])
for v in inv.values():
    bt[v["tier"]][0] += 1; bt[v["tier"]][1] += v["mb"]
print(dict(bt))
print("PAGES (bundle page w h mb disk frames rectfill alphacov)")
rows = []
for n, v in inv.items():
    for pid, p in v["pages"].items():
        rows.append((p["mb"], n, pid, p))
for mb, n, pid, p in sorted(rows, key=lambda r: -r[0]):
    print(f"{pid:40s} {p['w']:5d}x{p['h']:<5d} {mb:7.2f}MB disk={p['disk']/1e3:7.0f}K fr={p['frames']:3d} rect={p['frame_area']/(p['w']*p['h']):.2f} alpha={p['alpha_cov']:.2f} {p['fmt']}")
others = [l for v in inv.values() for l in v["loose"] if "other" in l]
print("other kinds:", len(others), others[:3])
