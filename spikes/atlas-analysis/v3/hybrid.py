"""Hybrid compression by state: large art goes to ASTC 4x4 (a quarter of RGBA8), everything else stays RGBA8. Writes hybrid.json."""
import json, os, collections, re, runpy, io, contextlib
S = os.path.dirname(os.path.abspath(__file__))
with contextlib.redirect_stdout(io.StringIO()): ns = runpy.run_path(S + "/states3.py")
m = ns["m"]; states = ns["states"]
w = json.load(open(S + "/waste.json"))
UI = re.compile(r"^(ui|ui\.kit|board|progression|progression\.hud|shop|goals|offers|pass|pass\..*|ladder|ladder\..*|storage|casefile|quests|colleagues|colleagues\.entry|colleagues\.tracks|colleagues\.header|vitrine|visitors|album|album\.dim|album\.header.*|splash|puzzles|puzzles\.windows|puzzles\.g\d+|board\.(rewards|family|boostWindow|pyramidChoice).*)$")
def astc(e):
    """Large art outside the interface bundles: panoramas, pages, cards, portraits, rooms."""
    return e["cls"] == "art" and min(e["w"], e["h"]) >= 256 and not UI.match(e["bundle"])
agg = collections.defaultdict(collections.Counter); fam = collections.Counter(); px = 0; n = 0
for e in w:
    a = agg[e["bundle"]]; a["mb"] += e["mb"]; small = e["mb"] - e.get("waste2.3", 0)
    a["small"] += small
    if astc(e):
        a["astc"] += e["mb"]; a["astc_small"] += small; n += 1
        fam[re.sub(r"\d+", "#", ".".join(e["bundle"].split(".")[:2]))] += e["mb"]; px += e["w"] * e["h"] * (4 / 3 if e["mips"] else 1)
out = []
for label, names in states:
    names = list(dict.fromkeys(names)); now = hyb = small = both = 0
    for b in names:
        mb = m[b]["mb"]; a = agg.get(b)
        if not a or not a["mb"]: now += mb; hyb += mb; small += mb; both += mb; continue
        k = mb / a["mb"]
        now += mb; hyb += (a["mb"] - a["astc"] * 0.75) * k; small += a["small"] * k; both += (a["small"] - a["astc_small"] * 0.75) * k
    out.append(dict(label=label, now=round(now, 1), astc=round(hyb, 1), small=round(small, 1), both=round(both, 1)))
    print(f"{label:46s} now {now:6.1f}  ASTC {hyb:6.1f}  size2.3 {small:6.1f}  both {both:6.1f}")
json.dump(dict(states=out, families=fam.most_common(), n=n, rgba_mb=round(sum(fam.values()), 1), astc_raw_mb=round(px / 2 ** 20, 1)), open(S + "/hybrid.json", "w"), ensure_ascii=False)
