"""Near-duplicates: same shape at another size, or the same shape in another colour. Writes near.json."""
import json, os, collections
from PIL import Image
import numpy as np
S = os.path.dirname(os.path.abspath(__file__))
G = "/Users/hannakucherenko/projects/memory_missing"
cl = json.load(open(S + "/classes2.json"))
sig = []
for o in cl:
    if o["cls"] == "dup" or o["bundle"].startswith("album.art") or o["tw"] < 12 or o["th"] < 12:
        continue
    im = Image.open(G + "/" + o["path"]).convert("RGBA")
    a = np.asarray(im)
    ys, xs = np.where(a[:, :, 3] > 0)
    if len(xs) == 0: continue
    t = im.crop((int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1))
    pm = np.asarray(t).astype(np.float32)
    pm[:, :, :3] *= pm[:, :, 3:4] / 255
    small = np.asarray(Image.fromarray(pm.astype(np.uint8), "RGBA").resize((12, 12), Image.BOX)).astype(np.float32)
    sig.append((o, small[:, :, 3].flatten(), small[:, :, :3].reshape(-1), t.width / t.height))
print(len(sig))
A = np.stack([s[1] for s in sig]); C = np.stack([s[2] for s in sig]); R = np.array([s[3] for s in sig])
astd = A.std(axis=1)
parent = list(range(len(sig)))
def find(i):
    while parent[i] != i:
        parent[i] = parent[parent[i]]; i = parent[i]
    return i
kind = {}
for i in range(len(sig)):
    da = np.abs(A - A[i]).mean(axis=1)
    dc = np.abs(C - C[i]).mean(axis=1)
    ok = (da < 5) & (np.abs(R / R[i] - 1) < 0.04)
    for j in np.where(ok)[0]:
        if j <= i: continue
        oi, oj = sig[i][0], sig[j][0]
        same_size = abs(oi["tw"] - oj["tw"]) <= 2 and abs(oi["th"] - oj["th"]) <= 2
        if dc[j] < 6 and not same_size: k = "size"
        elif dc[j] < 6 and same_size: k = "same"
        elif astd[i] > 25 and dc[j] >= 6: k = "colour"
        else: continue
        a, b = find(i), find(j)
        if a != b: parent[b] = a
        kind.setdefault(find(i), collections.Counter())[k] += 1
groups = collections.defaultdict(list)
for i in range(len(sig)): groups[find(i)].append(i)
out = []
for root, members in groups.items():
    if len(members) < 2: continue
    ks = collections.Counter()
    for m in members:
        if m in kind: ks += kind[m]
    ms = [sig[m][0] for m in members]
    mbs = sorted((o["mb"] for o in ms), reverse=True)
    out.append({"keys": [o["key"] for o in ms], "sizes": [f"{o['w']}x{o['h']}" for o in ms], "mb": sum(mbs), "extra": sum(mbs[1:]),
                "kinds": dict(ks), "cls": ms[0]["cls"] + "/" + ms[0]["sub"]})
out.sort(key=lambda g: -g["extra"])
json.dump(out, open(S + "/near.json", "w"))
print(len(out), "groups;", sum(len(g["keys"]) for g in out), "pictures; extra MB", round(sum(g["extra"] for g in out), 1))
for g in out[:45]:
    print(f"{g['extra']:5.1f}MB n={len(g['keys']):3d} {g['kinds']} {g['cls']:18s} {', '.join(g['keys'][:5])} {g['sizes'][:4]}")
