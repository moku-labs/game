"""Savings by state: per-bundle waste share applied to the manifest MB of the bundles each state holds."""
import json, os, collections, re
S = os.path.dirname(os.path.abspath(__file__))
m = json.load(open('/Users/hannakucherenko/projects/memory_missing/dist/web/manifest.json'))['bundles']
w = json.load(open(S + "/waste.json"))
agg = collections.defaultdict(lambda: collections.Counter())
for e in w:
    a = agg[e["bundle"]]; a["mb"] += e["mb"]; a["n"] += 1
    if e["src"] != "none":
        a["known"] += e["mb"]; a["w2"] += e["waste2.0"]; a["w23"] += e["waste2.3"]; a["w3"] += e["waste3.0"]
    # ASTC classes: photo-like art without sharp UI edges goes to ASTC
    a["cls_" + e["cls"]] += e["mb"]
bund = {}
for b, mb in ((k, v["mb"]) for k, v in m.items()):
    a = agg.get(b)
    if not a or not a["mb"]: bund[b] = dict(mb=mb, s2=0, s23=0, s3=0, known=0); continue
    bund[b] = dict(mb=mb, s2=mb * a["w2"] / a["mb"], s23=mb * a["w23"] / a["mb"], s3=mb * a["w3"] / a["mb"], known=a["known"] / a["mb"], n=a["n"])
P = [n for n, b in m.items() if b['tier'] in ('boot', 'core')]
WARD = P + ['ep01', 'ep01.case', 'album']
PRE = ['board', 'board.rewards.chests', 'board.rewards.currency', 'casefile', 'colleagues', 'daily', 'goals', 'offers', 'ui.memory', 'vitrine']
BOARD = P + ['board', 'board.family.associations', 'board.rewards.chests', 'board.rewards.currency', 'board.rewards.pyramids', 'board.rewards.tools']
fam = [n for n in m if n.startswith('board.family.')]
art = sorted(n for n in m if n.startswith('album.art.'))
ALB = WARD + ['album.header', 'album.covers', 'board.rewards.currency', 'board.rewards.pyramids', 'album.thumbs.01', 'album.thumbs.02', 'album.thumbs.03']
states = [
 ("Постоянные бандлы (никогда не выгружаются)", P),
 ("Палата (дом), эпизод 1", WARD),
 ("Палата после фоновой подгрузки", WARD + PRE),
 ("Поле, новое сохранение", BOARD),
 ("Поле, все семейства предметов", BOARD + fam),
 ("Воспоминание, эпизод 1 (три панорамы)", P + ['ui.memory', 'ep01', 'ep01.case', 'album', 'ep01.memory.hall', 'ep01.memory.bolt', 'ep01.memory.street']),
 ("Воспоминание, эпизод 5 (зал и оранжерея)", P + ['ui.memory', 'ep05', 'ep05.case', 'album', 'ep05.memory.hall', 'ep05.memory.greenhouse']),
 ("Альбом: страница набора", ALB),
 ("Альбом: открыто 9 карточек", ALB + art[:9]),
 ("Альбом: открыто 27 карточек", ALB + art[:27]),
 ("Ежедневная награда поверх палаты", WARD + ['daily', 'board.rewards.chests', 'board.rewards.pyramids', 'board.rewards.tools']),
 ("Дело: просмотр материалов, эпизод 5", P + ['ep05', 'ep05.case', 'ep05.pages', 'album', 'casefile']),
 ("Кабинет Артура", P + ['quests.office', 'ep01', 'ep01.case', 'album']),
]
out = []
for label, names in states:
    names = list(dict.fromkeys(names)); miss = [n for n in names if n not in m]; assert not miss, miss
    t = sum(m[n]["mb"] for n in names)
    r = dict(label=label, mb=round(t, 1), s2=round(sum(bund[n]["s2"] for n in names), 1), s23=round(sum(bund[n]["s23"] for n in names), 1), s3=round(sum(bund[n]["s3"] for n in names), 1),
             top=sorted(((n, round(bund[n]["s2"], 1)) for n in names), key=lambda x: -x[1])[:4])
    out.append(r); print(f"{label:46s} {r['mb']:7.1f}  -{r['s2']:6.1f} @2.0  -{r['s23']:6.1f} @2.3  -{r['s3']:6.1f} @3.0   {r['top']}")
json.dump(dict(states=out, bundles=bund), open(S + "/states3.json", "w"), ensure_ascii=False)
tb = sorted(bund.items(), key=lambda x: -x[1]["s2"])[:16]
for b, v in tb: print(f"  {b:32s} {v['mb']:6.1f} -{v['s2']:5.1f} -{v['s23']:5.1f} known {v['known']:.2f}")
