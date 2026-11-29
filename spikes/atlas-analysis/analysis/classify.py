"""Classify every picture. Writes classes.json and prints summaries."""
import json, os, re, collections
S = os.path.dirname(os.path.abspath(__file__))
fr = json.load(open(S + "/frames.json"))
notes = json.load(open(S + "/notes.json"))

GEN_SECTIONS = ("Generated surfaces", "Drawn from numbers", "Pieces", "The prototype's gradients", "Ice cube",
                "Theme art / Coloured pieces", "Resident pieces", "The rain", "Pieces for the print window",
                "The print window's pieces", "Materials of the case screen")
def mb(f): return f["w"] * f["h"] * 4 / 1048576 * (4 / 3 if f["mips"] else 1)

KW = [
    ("shadow", r"shadow|silhouette|\bshade\b|-drop\b|cast"),
    ("blur-copy", r"blur"),
    ("glow", r"glow|halo|bloom|flash|glint|spark|shine|rays|burst|beam|flare|light\b|lamp"),
    ("veil", r"veil|fog|mist|haze|scrim|\bdim\b|dark|falloff|fade|vignette|smoke|gust|puff|shafts"),
    ("gloss", r"gloss|sheen|sweep|glass|lens|dew|bubble|bead"),
    ("ring", r"ring|rim|outline|contour|frame|stroke"),
    ("gradient", r"gradient|radial|vertical rgba|linear"),
]
def subtype(key, text):
    last = key.split(".")[-1]
    for name, rx in KW:
        if re.search(rx, last): return name
    for name, rx in KW:
        if re.search(rx, text[:400]): return name
    return "surface"

sha_first = {}
out = []
for f in fr:
    key = f["key"]; last = key.split(".")[-1]
    n = notes.get(key)
    text = (n or {}).get("text", "").lower()
    sec = (n or {}).get("section", "")
    cls = sub = None
    why = ""
    if f["sha"] in sha_first and sha_first[f["sha"]] != key:
        cls, sub, why = "dup", "exact", "same pixels as " + sha_first[f["sha"]]
    else:
        sha_first.setdefault(f["sha"], key)
    if cls is None:
        if re.search(r"-fly\d+$", last): cls, sub = "baked", "shadow-fly"
        elif last.endswith("-shelf"): cls, sub = "baked", "shadow-shelf"
        elif last.endswith("-shadow") and "silhouette" in text: cls, sub = "baked", "shadow-cast"
        elif last.endswith("-dull") or "dull twin" in text: cls, sub = "baked", "dull-twin"
        elif sec.startswith("Copied from"): cls, sub = "dup", "copied"
        elif n and any(sec.startswith(g) for g in GEN_SECTIONS):
            if re.search(r"resized to|lanczos|cropped|\bcrop\b|^copy|, copy", text) and not re.search(r"blur|shadow|glow|gradient|radial", text): cls, sub = "art", "art"
            else: cls = "baked"; sub = "panel-nine" if f["nine"] else subtype(key, text)
        elif n and (sec.startswith("Art") or "art" in sec.lower() or sec.startswith("Sources")):
            if re.search(r"blurred|gaussian|blur ", text) : cls, sub = "baked", "blur-copy"
            else: cls, sub = "art", "art"
        else:
            # no note: statistics + name
            soft = f["partial"] > 0.45 and f["rgb_std"] < 14
            if f["nine"]: cls, sub = "baked", "panel-nine"
            elif soft: cls, sub = "baked", subtype(key, "") + "?"
            else:
                st = subtype(key, "")
                if st != "surface" and f["rgb_std"] < 25: cls, sub = "baked", st + "?"
                else: cls, sub = "art", "art?"
    lf = f["lf"]
    safe = 1
    for k in ("2", "4", "8"):
        v = lf.get(k)
        if v and v[0] <= 1.0 and v[1] <= 4: safe = int(k)
    out.append({**{k: f[k] for k in ("key", "bundle", "w", "h", "tw", "th", "page", "mips", "partial", "rgb_std", "disk", "path")},
                "nine": bool(f["nine"]), "mb": mb(f), "cls": cls, "sub": sub, "why": why, "sec": sec, "lowfreq": safe,
                "note": (n or {}).get("text", "")[-300:]})
json.dump(out, open(S + "/classes.json", "w"))

tot = collections.defaultdict(lambda: [0, 0.0])
for o in out:
    tot[(o["cls"], o["sub"])][0] += 1; tot[(o["cls"], o["sub"])][1] += o["mb"]
allmb = sum(o["mb"] for o in out)
print("all", len(out), round(allmb, 1))
for k, v in sorted(tot.items(), key=lambda kv: -kv[1][1]):
    print(f"{k[0]:6s} {k[1]:16s} n={v[0]:4d} {v[1]:8.1f}MB")
c = collections.defaultdict(float)
for o in out: c[o["cls"]] += o["mb"]
print(dict(c))
# low-frequency candidates: big pictures that survive 4x/8x downscale
lfc = [o for o in out if o["lowfreq"] >= 4 and o["mb"] >= 0.5]
print("lowfreq>=4 & >=0.5MB:", len(lfc), round(sum(o["mb"] for o in lfc), 1), "MB; saved if stored at 1/f:",
      round(sum(o["mb"] * (1 - 1 / o["lowfreq"] ** 2) for o in lfc), 1))
for o in sorted(lfc, key=lambda o: -o["mb"])[:70]:
    print(f"  {o['key']:44s} {o['w']}x{o['h']} {o['mb']:5.1f}MB x{o['lowfreq']} {o['cls']}/{o['sub']} page={o['page']}")
