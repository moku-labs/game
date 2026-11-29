"""Oversized audit, step 1: every size each texture is drawn at in the checkpoints of the game's visual
tests (tests/visual/baselines/*/*/describe.json). Sizes are design units with the world scale applied."""
import json, glob, os, collections, sys
S = os.path.dirname(os.path.abspath(__file__))
G = "/Users/hannakucherenko/projects/memory_missing"
cl = {o["key"]: o for o in json.load(open(S + "/../classes2.json"))}
files = sorted(glob.glob(G + "/tests/visual/baselines/*/*/describe.json"))
uses = collections.defaultdict(dict)   # key -> {(kind, w, h or dens): [count, cp, view, box xywh]}
other = collections.defaultdict(set)
def sc(t):
    s = t.get("scale", 1)
    if isinstance(s, dict): return (abs(s.get("x", 1)), abs(s.get("y", 1)))
    return (abs(s), abs(s))
def strings(v, comp, out):
    if isinstance(v, str):
        if v in cl: out.append((v, comp))
    elif isinstance(v, dict):
        for x in v.values(): strings(x, comp, out)
    elif isinstance(v, list):
        for x in v: strings(x, comp, out)
for n, f in enumerate(files):
    cp = "/".join(f.split("/")[-3:-1])
    d = json.load(open(f))
    views = d.get("views", [])
    idx = {(v.get("projection"), v.get("key")): v for v in views}
    memo = {}
    def world(v, depth=0):
        k = (v.get("projection"), v.get("key"))
        if k in memo: return memo[k]
        c = v["components"]
        sx, sy = sc(c.get("Transform", {}))
        p = c.get("Parent")
        if p and depth < 60:
            pv = idx.get((p.get("projection"), p.get("key")))
            if pv is not None and pv is not v:
                px, py = world(pv, depth + 1); sx *= px; sy *= py
        memo[k] = (sx, sy); return memo[k]
    for v in views:
        c = v["components"]
        for kind in ("Sprite", "NineSlice"):
            if kind not in c: continue
            s = c[kind]; t = s.get("texture")
            if t not in cl: continue
            o = cl[t]; wx, wy = world(v)
            if wx < 0.02 or wy < 0.02 or s.get("alpha", 1) == 0: continue
            w, h = s.get("width"), s.get("height")
            box = c.get("Box") or {}
            if kind == "NineSlice":
                rec = ("nine", round(1 / wx, 2), round(1 / wy, 2))
            else:
                if not w or not h: rec = ("natural", round(wx, 3), round(wy, 3))
                else:
                    fit = s.get("fit") or "fill"
                    bw, bh = w * wx, h * wy
                    if fit == "contain": k = min(bw / o["w"], bh / o["h"]); du = (o["w"] * k, o["h"] * k)
                    elif fit == "cover": k = max(bw / o["w"], bh / o["h"]); du = (o["w"] * k, o["h"] * k)
                    else: du = (bw, bh)
                    rec = ("sprite", round(du[0], 1), round(du[1], 1))
            e = uses[t].get(rec)
            if e is None: uses[t][rec] = [1, cp, v.get("key"), [box.get("x"), box.get("y"), box.get("w"), box.get("h")], round(wx, 3)]
            else: e[0] += 1
        for comp, val in c.items():
            if comp in ("Sprite", "NineSlice"): continue
            out = []; strings(val, comp, out)
            for t, cn in out: other[t].add(cn)
    if n % 200 == 0: print(n, len(files), len(uses), file=sys.stderr)
out = {k: [[*rec, *e] for rec, e in v.items()] for k, v in uses.items()}
json.dump(dict(uses=out, other={k: sorted(v) for k, v in other.items()}, checkpoints=len(files)), open(S + "/drawn.json", "w"))
print("checkpoints", len(files), "textures drawn", len(out), "of", len(cl))
