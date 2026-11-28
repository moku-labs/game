"""Atlas pages for the report: a thumbnail, the full-size page, and the frames of every page with class and audit."""
import json, os, shutil, collections
from PIL import Image
S = os.path.dirname(os.path.abspath(__file__)); R = S + "/../report3"
D = "/Users/hannakucherenko/projects/memory_missing/dist/web"
m = json.load(open(D + "/manifest.json"))["bundles"]
waste = {e["key"]: e for e in json.load(open(S + "/waste.json"))}
cl = {o["key"]: o for o in json.load(open(S + "/../classes2.json"))}
pages = []; frames = {}
for b, v in m.items():
    for p in v.get("pages", []):
        pid = p["id"]; name = pid.replace("/", "__")
        shutil.copyfile(D + "/" + p["path"], f"{R}/full/{name}.webp")
        im = Image.open(D + "/" + p["path"]).convert("RGBA")
        t = im.copy(); t.thumbnail((560, 560), Image.LANCZOS); t.save(f"{R}/thumbs/{name}.webp", quality=72, method=6)
        fl = []
        for f in v["files"]:
            a = f.get("atlas")
            if not a or a["page"] != pid: continue
            e = waste.get(f["key"], {}); o = cl.get(f["key"], {})
            fl.append([f["key"], a["x"], a["y"], a["width"], a["height"], o.get("cls", "?"), o.get("sub", ""), f["width"], f["height"],
                       e.get("dens"), e.get("du"), e.get("need2.0"), round(e.get("waste2.0", 0), 3), e.get("src", "none"), e.get("cp", ""), 1 if f.get("nine") else 0])
        frames[name] = fl
        used = sum(x[3] * x[4] for x in fl)
        pages.append(dict(id=pid, name=name, bundle=b, tier=v["tier"], release=v.get("release", "budget"), w=p["width"], h=p["height"], mb=p["mb"], disk=os.path.getsize(D + "/" + p["path"]), n=len(fl), fill=round(used / (p["width"] * p["height"]), 3),
                          cls=dict(collections.Counter(x[5] for x in fl)), waste2=round(sum(x[12] for x in fl), 2)))
json.dump(frames, open(R + "/data/frames.json", "w"), separators=(",", ":"))
json.dump(pages, open(S + "/pages.json", "w"), ensure_ascii=False)
print(len(pages), sum(p["disk"] for p in pages) / 2 ** 20, os.path.getsize(R + "/data/frames.json"))
print(collections.Counter(c for p in pages for c in p["cls"]))
