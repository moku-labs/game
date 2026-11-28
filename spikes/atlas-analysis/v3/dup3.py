"""Duplicates: pictures with the same pixels under several keys (also mirrored), and how much of that a screen holds at once."""
import json, os, hashlib, collections, re, runpy, io, contextlib
import numpy as np
from PIL import Image
S = os.path.dirname(os.path.abspath(__file__)); G = "/Users/hannakucherenko/projects/memory_missing"
cl = json.load(open(S + "/../classes2.json"))
with contextlib.redirect_stdout(io.StringIO()): ns = runpy.run_path(S + "/states3.py")
m = ns["m"]; states = ns["states"]
# one key in two bundles?
owners = collections.defaultdict(set)
for b, v in m.items():
    for f in v["files"]: owners[f["key"]].add(b)
print("keys named by more than one bundle:", sum(1 for k, v in owners.items() if len(v) > 1))
cache = S + "/pixhash.json"
if os.path.exists(cache): H = json.load(open(cache))
else:
    H = {}
    for o in cl:
        a = np.asarray(Image.open(G + "/" + o["path"]).convert("RGBA")); a = a.copy(); a[a[:, :, 3] == 0] = 0
        H[o["key"]] = [hashlib.md5(a.tobytes() + bytes(str(a.shape), "ascii")).hexdigest(), hashlib.md5(a[:, ::-1].tobytes() + bytes(str(a.shape), "ascii")).hexdigest()]
    json.dump(H, open(cache, "w"))
by = collections.defaultdict(list)
for o in cl: by[H[o["key"]][0]].append(o)
exact = [g for g in by.values() if len(g) > 1]
flips = []
for o in cl:
    h, hf = H[o["key"]]
    if hf != h and hf in by and by[hf][0]["key"] > o["key"]: flips.append((o["key"], by[hf][0]["key"], o["mb"]))
def why(g):
    bs = sorted({o["bundle"] for o in g})
    if len(bs) == 1: return "inside", "Внутри одного бандла"
    if all(re.match(r"ep\d+$", b) or b == "ui.portraits" for b in bs): return ("portraits" if "ui.portraits" in bs else "episodes"), ("Портрет лежит и в общем бандле, и в каждом эпизоде" if "ui.portraits" in bs else "Каждый эпизод носит свою копию общей картинки")
    if any(".pages" in b for b in bs) and any(".memory." in b for b in bs): return "pages", "Картинка есть и в воспоминании, и в материалах дела"
    if all(re.match(r"ep\d+", b) for b in bs): return "episodes", "Каждый эпизод носит свою копию общей картинки"
    if "colleagues.tracks" in bs: return "tracks", "Иконка предмета скопирована в дорожки коллег"
    if "album.covers" in bs: return "covers", "Обложка набора лежит и в обложках, и в миниатюрах"
    return "ui", "Общая деталь интерфейса скопирована в несколько фич"
out = []
for g in exact:
    g = sorted(g, key=lambda o: o["key"]); code, text = why(g)
    out.append(dict(keys=[o["key"] for o in g], bundles=[o["bundle"] for o in g], w=g[0]["w"], h=g[0]["h"], mb=round(g[0]["mb"], 3), copies=len(g), extra=round(sum(o["mb"] for o in g) - max(o["mb"] for o in g), 3),
                    disk=sum(o["disk"] for o in g) - max(o["disk"] for o in g), path=g[0]["path"], why=code, why_text=text))
out.sort(key=lambda r: -r["extra"])
print("exact groups", len(out), "pictures", sum(r["copies"] for r in out), "extra copies", sum(r["copies"] - 1 for r in out), "extra MB", round(sum(r["extra"] for r in out), 1), "extra disk MB", round(sum(r["disk"] for r in out) / 2 ** 20, 1))
print("mirrored pairs", len(flips), round(sum(f[2] for f in flips), 1), flips[:6])
fam = collections.defaultdict(lambda: [0, 0, 0.0, 0, ""])
for r in out: a = fam[r["why"]]; a[0] += 1; a[1] += r["copies"] - 1; a[2] += r["extra"]; a[3] += r["disk"]; a[4] = r["why_text"]
for k, a in sorted(fam.items(), key=lambda x: -x[1][2]): print(f"  {k:10s} groups {a[0]:3d} extra copies {a[1]:3d} extra MB {a[2]:6.1f} disk {a[3] / 2 ** 20:5.1f}  {a[4]}")
# what one screen holds at once: per bundle share, as the manifest counts pages
agg = collections.Counter()
for o in cl: agg[o["bundle"]] += o["mb"]
def resident(names):
    names = set(names); total = 0.0; detail = collections.Counter()
    for r in out:
        inside = [(b, r["mb"] * m[b]["mb"] / agg[b] if agg[b] else r["mb"]) for b in r["bundles"] if b in names]
        if len(inside) > 1:
            e = sum(x[1] for x in inside) - max(x[1] for x in inside); total += e; detail[r["why"]] += e
    return total, detail
EP = {"ep01": ["hall", "bolt", "street"], "ep02": ["room", "table", "hall", "window"], "ep03": ["study", "desk", "window"], "ep04": ["yard", "hall"], "ep05": ["hall", "greenhouse", "dawn"], "ep06": ["salon", "ditch", "roadside"]}
P = [n for n, b in m.items() if b['tier'] in ('boot', 'core')]
extra_states = list(states)
for ep, mems in EP.items():
    extra_states.append((f"Дело открыто при загруженном воспоминании, эпизод {ep[-1]}", P + [ep, ep + ".case", ep + ".pages", "album", "casefile", "ui.memory"] + [f"{ep}.memory.{x}" for x in mems if f"{ep}.memory.{x}" in m]))
fams = [n for n in m if n.startswith('board.family.')]
extra_states.append(("Экран коллеги при загруженных семействах предметов", P + ["colleagues", "colleagues.tracks", "colleagues.header", "colleagues.room.lukash", "board"] + fams))
extra_states.append(("Альбом: обзор после трёх страниц наборов", P + ["ep01", "ep01.case", "album", "album.header", "album.covers", "album.thumbs.01", "album.thumbs.02", "album.thumbs.03"]))
rows = []
for label, names in extra_states:
    names = [n for n in dict.fromkeys(names) if n in m]; t, d = resident(names)
    rows.append(dict(label=label, mb=round(sum(m[n]["mb"] for n in names), 1), dup=round(t, 1), detail={k: round(v, 1) for k, v in d.items() if v >= 0.05}))
    print(f"{label:58s} {rows[-1]['mb']:7.1f}  dup {t:5.1f}  {rows[-1]['detail']}")
sets = [(label, {n for n in names if n in m}) for label, names in extra_states]
for r in out:
    r["together"] = [label for label, names in sets if sum(1 for b in r["bundles"] if b in names) > 1]
print("groups resident twice on at least one checked screen:", sum(1 for r in out if r["together"]), "of", len(out), "; checked screens:", len(sets))
json.dump(dict(groups=out, states=rows, flips=flips, families={k: dict(groups=a[0], copies=a[1], mb=round(a[2], 1), disk=a[3], text=a[4]) for k, a in fam.items()}), open(S + "/dups.json", "w"), ensure_ascii=False)
for r in out[:14]: print(r["extra"], r["copies"], r["w"], r["h"], r["why"], r["keys"][:4])
