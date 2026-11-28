"""Oversized audit, step 2: source px against the largest drawn size. Writes waste.json and prints the summary."""
import json, os, re, collections, math
S = os.path.dirname(os.path.abspath(__file__))
cl = {o["key"]: o for o in json.load(open(S + "/../classes2.json"))}
d = json.load(open(S + "/drawn.json")); uses = d["uses"]
def best(k):
    """Largest use of a texture: for a sprite the largest drawn box, for a nine-slice the lowest density."""
    o = cl[k]; b = None
    for u in uses.get(k, []):
        kind = u[0]
        if kind == "sprite":
            dens = min(o["w"] / u[1], o["h"] / u[2]) if u[1] and u[2] else None
        elif kind == "nine": dens = min(u[1], u[2])
        else: dens = None   # natural size: drawn at 1 texture px per unit times the world scale
        if kind == "natural": dens = 1 / max(u[1], u[2])
        if dens is None: continue
        if b is None or dens < b["dens"]:
            b = dict(kind=kind, dens=dens, du=[u[1], u[2]] if kind == "sprite" else None, n=u[3], cp=u[4], view=u[5], box=u[6], wx=u[7])
    return b
def group(k):
    """Sibling pattern: digits replaced, so romance-03-07 and romance-11-02 are one family."""
    return re.sub(r"\d+", "#", k)
rows = {}
for k in cl:
    b = best(k)
    if b: rows[k] = dict(b, src="seen")
# unseen pictures take the lowest density of their seen siblings (same pattern, same source size)
bygroup = collections.defaultdict(list)
for k, r in rows.items(): bygroup[(group(k), cl[k]["w"], cl[k]["h"])].append(r)
for k, o in cl.items():
    if k in rows: continue
    sib = bygroup.get((group(k), o["w"], o["h"]))
    if sib:
        m = min(sib, key=lambda r: r["dens"]); rows[k] = dict(m, src="sibling")
# a family of numbered pictures of one size is used one way: every member takes the family's largest use
for (g, w_, h_), sib in list(bygroup.items()):
    pass
grp = collections.defaultdict(list)
for k, r in rows.items(): grp[(group(k), cl[k]["w"], cl[k]["h"])].append(k)
for gk, ks in grp.items():
    if len(ks) < 2 or gk[0].count("#") == 0: continue
    m = min((rows[k] for k in ks), key=lambda r: r["dens"])
    for k in ks:
        if rows[k]["dens"] > m["dens"] * 1.001: rows[k] = dict(m, src="sibling")
# second pass: a picture of the same pixel size in the same bundle family (ep05.pages and ep06.pages are one family)
def family(b):
    b = re.sub(r"\d+", "#", b); return ".".join(b.split(".")[:2])
byfam = collections.defaultdict(list)
for k, r in rows.items():
    if r["src"] == "seen" and r["kind"] == "sprite": byfam[(family(cl[k]["bundle"]), cl[k]["w"], cl[k]["h"])].append(r)
for k, o in cl.items():
    if k in rows: continue
    sib = byfam.get((family(o["bundle"]), o["w"], o["h"]))
    if sib:
        m = min(sib, key=lambda r: r["dens"]); rows[k] = dict(m, src="family")
# third pass: the full pictures of the case materials (ep##.pages) open in the case viewer, which fits them into
# 330 x 560 units and never stretches them (game features/casefile/rules/rows.ts, viewerSize)
for k, o in cl.items():
    if k in rows or not re.match(r"ep\d+\.pages$", o["bundle"]): continue
    a = o["w"] / o["h"]
    du = [330, 330 / a] if a >= 330 / 560 else [560 * a, 560]
    rows[k] = dict(kind="sprite", dens=o["w"] / du[0], du=[round(du[0], 1), round(du[1], 1)], n=0, cp="", view="caseViewImage", box=None, wx=1, src="rule")
def typical(k):
    """The size a picture is drawn at most often, and how many times it was seen in all."""
    us = [u for u in uses.get(k, []) if u[0] == "sprite"]
    if not us: return None
    agg = collections.Counter()
    for u in us: agg[(round(u[1]), round(u[2]))] += u[3]
    (w, h), n = agg.most_common(1)[0]
    return dict(du=[w, h], n=n, total=sum(agg.values()), sizes=len(agg))
def waste(o, dens, D):
    if dens <= D: return 0.0, o["w"], o["h"]
    f = D / dens; nw, nh = math.ceil(o["w"] * f), math.ceil(o["h"] * f)
    mip = 4 / 3 if o["mips"] else 1
    return (o["w"] * o["h"] - nw * nh) * 4 * mip / 2 ** 20, nw, nh
out = []
for k, o in cl.items():
    r = rows.get(k)
    e = dict(key=k, bundle=o["bundle"], w=o["w"], h=o["h"], tw=o["tw"], th=o["th"], mb=o["mb"], cls=o["cls"], sub=o["sub"], nine=o["nine"], mips=o["mips"], page=o["page"], path=o["path"])
    if r:
        e.update(src=r["src"], kind=r["kind"], dens=round(r["dens"], 3), du=r["du"], cp=r["cp"], view=r["view"], box=r["box"], uses=r["n"], typ=typical(k))
        for D in (2.0, 2.3, 3.0):
            w_, nw, nh = waste(o, r["dens"], D); e["waste%s" % D] = round(w_, 4); e["need%s" % D] = [nw, nh]
    else: e["src"] = "none"
    out.append(e)
json.dump(out, open(S + "/waste.json", "w"))
T = sum(e["mb"] for e in out)
for src in ("seen", "sibling", "family", "rule", "none"):
    l = [e for e in out if e["src"] == src]; print(f"{src:8s} n={len(l):5d} mb={sum(e['mb'] for e in l):8.1f}")
for D in (2.0, 2.3, 3.0):
    l = [e for e in out if e["src"] != "none"]
    print(f"D={D}: waste {sum(e['waste%s'%D] for e in l):7.1f} MB of {sum(e['mb'] for e in l):7.1f} known; pictures over: {sum(1 for e in l if e['waste%s'%D]>0.001)}; under-sized (dens<D): {sum(1 for e in l if e['dens']<D*0.98)}")
fam = collections.defaultdict(lambda: [0, 0.0, 0.0, 0.0, []])
for e in out:
    if e["src"] == "none": continue
    f = group(e["key"]).rsplit(".", 1)[0] if e["bundle"].startswith(("album.art", "album.thumbs")) else e["bundle"]
    f = re.sub(r"\.(associations|childhood|echo|garden|roads|scents|taste|threads)$", ".*", f); f = re.sub(r"ep0\d", "epNN", f); f = re.sub(r"\d+", "#", f)
    a = fam[f]; a[0] += 1; a[1] += e["mb"]; a[2] += e["waste2.0"]; a[3] += e["waste2.3"]; a[4].append(e["dens"])
print("\nby bundle family: n, MB, waste@2.0, waste@2.3, median density")
for f, a in sorted(fam.items(), key=lambda x: -x[1][2])[:45]:
    ds = sorted(a[4]); print(f"  {f:34s} {a[0]:4d} {a[1]:7.1f} {a[2]:7.1f} {a[3]:7.1f}  dens {ds[len(ds)//2]:.2f} [{ds[0]:.2f}..{ds[-1]:.2f}]")
print("\nnot seen and no sibling:")
nf = collections.Counter(); nm = collections.Counter()
for e in out:
    if e["src"] == "none": nf[re.sub(r"\d+", "#", e["bundle"])] += 1; nm[re.sub(r"\d+", "#", e["bundle"])] += e["mb"]
for f, n in sorted(nf.items(), key=lambda x: -nm[x[0]])[:25]: print(f"  {f:34s} {n:4d} {nm[f]:7.1f}")
