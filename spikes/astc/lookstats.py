"""A26 look shots: ASTC 4x4 and 8x8 against RGBA8 drawn by the same phone. Per crop and background: share of pixels
more than 16 levels off (any channel), mean error, max, and distinct colours along the middle column (banding).
Usage: python lookstats.py <shots-dir> -> <shots-dir>/lookstats.json"""
import json, sys
import numpy as np
from PIL import Image
d = sys.argv[1]
ids = "sky-synthetic glow-synthetic hall-sky hall-fog bolt-blur mira-edge hint-glow pyramid-glow".split()
out = []
for i in ids:
    ref = np.asarray(Image.open(f"{d}/a26-{i}-png.png").convert("RGB")).astype(int)
    for k in ("astc4", "astc8"):
        b = np.asarray(Image.open(f"{d}/a26-{i}-{k}.png").convert("RGB")).astype(int)
        for side, sl in (("grey", slice(0, 256)), ("dark", slice(256, 512))):
            diff = np.abs(ref[:, sl] - b[:, sl])
            col = b[:, sl][:, 128]; rcol = ref[:, sl][:, 128]
            out.append(dict(id=i, kind=k, bg=side, over16=round(100 * (diff.max(axis=2) > 16).mean(), 2), over8=round(100 * (diff.max(axis=2) > 8).mean(), 2),
                            mean=round(diff.mean(), 2), max=int(diff.max()), steps=len({tuple(x) for x in col}), stepsRef=len({tuple(x) for x in rcol})))
json.dump(out, open(f"{d}/lookstats.json", "w"))
for r in out: print(r)
