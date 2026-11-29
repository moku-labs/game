"""Pictures for the duplicates section: one strip per group, every copy at one common scale."""
import json, os
import numpy as np
from PIL import Image
S = os.path.dirname(os.path.abspath(__file__)); R = S + "/../report3"; G = "/Users/hannakucherenko/projects/memory_missing"; os.makedirs(R + "/dup", exist_ok=True)
cl = {o["key"]: o for o in json.load(open(S + "/../classes2.json"))}
def strip(name, keys, cap=300, bg=(235, 221, 190, 255), same_scale=True):
    ims = [Image.open(G + "/" + cl[k]["path"]).convert("RGBA") for k in keys]
    k = min(1, cap / max(max(i.size) for i in ims))
    parts = [i.resize((max(1, round(i.width * (k if same_scale else min(1, cap / max(i.size))))), max(1, round(i.height * (k if same_scale else min(1, cap / max(i.size)))))), Image.LANCZOS) for i in ims]
    W = sum(p.width for p in parts) + 12 * (len(parts) + 1); H = max(p.height for p in parts) + 24
    c = Image.new("RGBA", (W, H), bg); x = 12
    for p in parts: c.alpha_composite(p, (x, H - 12 - p.height)); x += p.width + 12
    c.convert("RGB").save(f"{R}/dup/{name}.webp", "WEBP", quality=86, method=6)
    a = [np.asarray(i).astype(int) for i in ims]
    d = None
    if len(ims) == 2 and ims[0].size == ims[1].size:
        x = np.abs(a[0] - a[1]); d = dict(mean=round(float(x.mean()), 2), over16=round(100 * float((x.max(axis=2) > 16).mean()), 2))
    return dict(name=name, keys=keys, sizes=[list(i.size) for i in ims], mb=[round(cl[k]["mb"], 2) for k in keys], bundles=[cl[k]["bundle"] for k in keys], diff=d, size=list(c.size))
out = [
 strip("room", ["ep01.ward.room"], 420),
 strip("faces", ["ui.portraits.mira-doubt", "ep01.faces.mira-doubt"], 260, (42, 58, 64, 255)),
 strip("portrait", ["ep01.portraits.mira-doubt"], 300, (42, 58, 64, 255)),
 strip("window", ["ep06.window.keys", "ep06.pages.keys"], 300),
 strip("track", ["colleagues.tracks." + next(k for k in cl if k.startswith("colleagues.tracks.") and cl[k]["w"] == 192).split(".")[-1]], 192),
 strip("scale-room", ["ep01.ward.room", "splash.ward", "splash.ward-blur", "ep01.ward.room-backdrop"], 420),
 strip("scale-case", ["ep01.case.alice", "ep01.case.alice-page", "ep01.case.alice-thumb"], 420),
 strip("scale-face", ["ep01.portraits.arthur-explaining", "ep01.faces.arthur-explaining"], 320, (42, 58, 64, 255)),
 strip("near-phone", ["ep02.window.close-phone", "ep02.case.phone"], 300),
 strip("near-photo", ["ep05.window.photo", "ep05.pages.photo"], 300),
 strip("colour-buttons", ["ui.buttons.coral-52", "ui.buttons.teal-52", "album.buttons.green-52", "ui.buttons.coral-56"], 200, (245, 247, 246, 255), False),
 strip("colour-packs", [f"album.reveal.pack-{i}-body" for i in range(1, 6)], 220, (42, 58, 64, 255)),
 strip("vary-dawn", ["ep05.memory.dawn", "ep05.memory.rescue"], 420),
]
json.dump(out, open(S + "/dupshots.json", "w"), ensure_ascii=False)
for o in out: print(o["name"], o["sizes"], o["bundles"], o["diff"])
