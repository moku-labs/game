"""Builds the data tables of the report as HTML fragments: tables.json {name: html}."""
import json, os, re, collections, html
S = os.path.dirname(os.path.abspath(__file__))
inv = json.load(open(S + "/inventory.json"))
cl = json.load(open(S + "/classes2.json"))

def group(o):
    if o["cls"] != "baked": return o["cls"]
    s = o["sub"].rstrip("?")
    if s.startswith("shadow"): return "shadow"
    if s == "dull-twin": return "dull"
    if s in ("panel-nine", "surface", "ring"): return "panel"
    return "light"
GROUPS = ["art", "panel", "light", "shadow", "dull", "dup"]
GNAME = {"art": "арт", "panel": "панели и детали UI", "light": "свет, дымка, блики", "shadow": "тени", "dull": "серые копии", "dup": "точные дубли"}

FAM = [
    ("ui", r"^ui$", "Общий UI: панели, кнопки, иконки, шрифты", "boot", "Старт игры, ждём целиком", "Никогда"),
    ("ui.portraits / ui.memory / ui.kit", r"^ui\.", "Портреты диалогов, детали экрана памяти, набор сессии", "core / scene / lazy", "Старт (портреты); экран памяти; окно набора", "Портреты никогда; остальное только бюджетом"),
    ("board", r"^board$", "Поле: фон, туман, эффекты, панели", "scene", "Сцена поля; на A26 подгружается заранее уже дома", "Только бюджетом"),
    ("board.family.* (8)", r"^board\.family\.", "Предметы поля по семействам", "scene / lazy", "Когда семейство на поле или в окне", "6 из 8 при уходе со сцены, threads и taste только бюджетом"),
    ("board.rewards.* (4)", r"^board\.rewards\.", "Сундуки, валюта, пирамиды, инструменты", "scene", "Сцена поля и почти все окна", "Только бюджетом"),
    ("board.boostWindow / pyramidChoice", r"^board\.(boostWindow|pyramidChoice)$", "Два окна поля", "lazy", "При открытии окна", "Только бюджетом"),
    ("album + covers, header, reveal, dim", r"^album(\.(covers|header.*|reveal\.\d|dim))?$", "Альбом: рамки, обложки, шапки, пакеты", "scene / lazy", "Линза альбома дома; открытие альбома; выбор коробки", "Пакеты вручную, остальное бюджетом"),
    ("album.thumbs.NN (15)", r"^album\.thumbs\.", "Миниатюры карточек, 9 на набор", "lazy", "Страница набора и два соседних", "Только бюджетом"),
    ("album.art.* (135)", r"^album\.art\.", "Большая карточка 704 px с мипами, по одной на бандл", "lazy", "Увеличение карточки, вскрытие пакета", "Только бюджетом: каждая новая +2,5 МБ"),
    ("epNN (6)", r"^ep\d\d$", "Эпизод: палата, лица, портреты, титул", "lazy", "Заставка; дом всегда держит текущий эпизод", "Вручную при переходе к следующему эпизоду"),
    ("epNN.ward / epNN.case", r"^ep\d\d\.(ward|case)$", "Предметы палаты, карточка дела", "lazy", "Шаги палаты; дело", "Только бюджетом"),
    ("epNN.pages (6)", r"^ep\d\d\.pages$", "Страницы материалов дела", "lazy, leave", "Остановка дела или осмотр со страницами", "При уходе"),
    ("epNN.memory.* (18)", r"^ep\d\d\.memory\.", "Панорамы воспоминаний и их слои", "lazy", "Когда поднимается карточка воспоминания; соседние в фоне", "Вручную при переходе к следующему эпизоду"),
    ("colleagues + entry, header, tracks, room", r"^colleagues(\.(entry|header|tracks|room\..*))?$", "Коллеги: карточки, пилюли, декор", "feature / lazy", "Экраны коллег; подгружается заранее дома", "Только бюджетом"),
    ("colleagues.places.* (18)", r"^colleagues\.places\.", "Картинка места 800×1200, по одной на бандл", "lazy", "Открытое место", "Только бюджетом: копятся"),
    ("Окна: daily, goals, offers, vitrine, pass, ladder, storage, casefile, visitors", r"^(daily|goals|offers|vitrine|pass(\..*)?|ladder(\..*)?|storage|casefile|visitors)$", "Окна событий и магазина", "feature / lazy", "Открытие окна; daily, goals, offers, vitrine подгружаются заранее дома", "Только бюджетом (pass.awakening при уходе)"),
    ("shop, progression, quests (core)", r"^(shop|progression(\.hud)?|quests)$", "Магазин, уровень, задания", "core", "Старт игры", "Никогда"),
    ("quests.office / quests.memory", r"^quests\.", "Кабинет и воспоминание заданий", "scene / lazy", "Сцена кабинета; после доставки", "Кабинет при уходе"),
    ("puzzles* (11)", r"^puzzles", "Пазлы: окна, куски, раунды", "feature / lazy", "Окна пазлов", "Только бюджетом"),
    ("splash, promo", r"^(splash|promo)$", "Заставка и вступление", "scene, leave", "Первый запуск", "При уходе"),
]
fam_of = {}
for b in inv:
    for i, f in enumerate(FAM):
        if re.search(f[1], b): fam_of[b] = i; break
    else:
        raise SystemExit("no family for " + b)

rows = []
for i, f in enumerate(FAM):
    bs = [b for b in inv if fam_of[b] == i]
    pages = [p for b in bs for p in inv[b]["pages"].values()]
    loose = [l for b in bs for l in inv[b]["loose"] if "w" in l]
    fonts = sum(x["mb"] for b in bs for x in inv[b]["fonts"])
    disk = sum(p["disk"] for p in pages) + sum(l["disk"] for l in loose)
    gmb = sum(p["mb"] for p in pages) + sum(l["mb"] for l in loose) + fonts
    area = sum(p["w"] * p["h"] for p in pages)
    rect = sum(p["frame_area"] for p in pages) / area if area else None
    alpha = sum(p["alpha_cov"] * p["w"] * p["h"] for p in pages) / area if area else None
    g = collections.defaultdict(float)
    for o in cl:
        if fam_of[o["bundle"]] == i: g[group(o)] += o["mb"]
    rows.append({"name": f[0], "what": f[2], "tier": f[3], "load": f[4], "drop": f[5], "bundles": len(bs), "pages": len(pages), "loose": len(loose),
                 "disk": disk / 1e6, "mb": gmb, "rect": rect, "alpha": alpha, "g": dict(g), "fonts": fonts,
                 "maxpage": max((max(p["w"], p["h"]) for p in pages), default=0)})

def n1(v): return f"{v:.1f}".replace(".", ",")
def pct(v): return "—" if v is None else f"{round(v * 100)} %"
out = {}
t = ["<table><thead><tr><th>Семейство</th><th>Что внутри</th><th class=n>Бандлов</th><th class=n>Страниц атласа</th><th class=n>Отдельных картинок</th><th class=n>На диске, МБ</th><th class=n>В GPU, МБ</th><th class=n>Занято рамками</th><th class=n>Непрозрачно</th></tr></thead><tbody>"]
for r in rows:
    t.append(f"<tr><td><code>{html.escape(r['name'])}</code></td><td>{r['what']}</td><td class=n>{r['bundles']}</td><td class=n>{r['pages']}</td><td class=n>{r['loose']}</td><td class=n>{n1(r['disk'])}</td><td class=n>{n1(r['mb'])}</td><td class=n>{pct(r['rect'])}</td><td class=n>{pct(r['alpha'])}</td></tr>")
tot = lambda k: sum(r[k] for r in rows)
t.append(f"<tr class=total><td>Всего</td><td></td><td class=n>{tot('bundles')}</td><td class=n>{tot('pages')}</td><td class=n>{tot('loose')}</td><td class=n>{n1(tot('disk'))}</td><td class=n>{n1(tot('mb'))}</td><td></td><td></td></tr></tbody></table>")
out["families"] = "".join(t)

t = ["<table><thead><tr><th>Семейство</th><th>Уровень</th><th>Когда грузится</th><th>Когда выгружается</th></tr></thead><tbody>"]
for r in rows:
    t.append(f"<tr><td><code>{html.escape(r['name'])}</code></td><td>{r['tier']}</td><td>{r['load']}</td><td>{r['drop']}</td></tr>")
t.append("</tbody></table>")
out["loading"] = "".join(t)

t = ["<table><thead><tr><th>Семейство</th>" + "".join(f"<th class=n>{GNAME[g]}</th>" for g in GROUPS) + "<th>Доля</th></tr></thead><tbody>"]
for r in rows:
    s = sum(r["g"].values()) or 1
    bar = "".join(f'<i class="b-{g}" style="width:{100 * r["g"].get(g, 0) / s:.1f}%"></i>' for g in GROUPS)
    t.append(f"<tr><td><code>{html.escape(r['name'])}</code></td>" + "".join(f"<td class=n>{n1(r['g'].get(g, 0)) if r['g'].get(g, 0) >= 0.05 else '·'}</td>" for g in GROUPS) + f'<td><span class="bar">{bar}</span></td></tr>')
gt = collections.defaultdict(float)
for o in cl: gt[group(o)] += o["mb"]
t.append("<tr class=total><td>Всего, МБ</td>" + "".join(f"<td class=n>{n1(gt[g])}</td>" for g in GROUPS) + "<td></td></tr></tbody></table>")
out["classes"] = "".join(t)
out["class_totals"] = {g: gt[g] for g in GROUPS}
out["class_counts"] = {g: sum(1 for o in cl if group(o) == g) for g in GROUPS}

# sub-types of baked effects with counts, MB, examples
SUBNAME = {"panel-nine": "Панель 9-slice (фон, рамка, тень внутри картинки)", "surface": "Деталь UI без растяжения (слот, диск, лента)", "ring": "Кольцо, ободок, рамка",
           "glow": "Свечение, ореол, лучи, вспышка", "veil": "Дымка, вуаль, затемнение, виньетка", "gloss": "Блик, стекло, капли", "gradient": "Градиент",
           "blur-copy": "Размытая копия картинки", "shadow": "Мягкая тень под панелью или предметом", "shadow-cast": "Тень предмета поля (силуэт, 106 px)",
           "shadow-shelf": "Тень предмета на полке (41 px)", "shadow-fly": "Тень летящего предмета (31 px)", "dull-twin": "Серая копия (насыщенность −0,7)"}
sub = collections.defaultdict(lambda: [0, 0.0, []])
for o in cl:
    if o["cls"] != "baked": continue
    s = o["sub"].rstrip("?")
    sub[s][0] += 1; sub[s][1] += o["mb"]
    if len(sub[s][2]) < 3 and not re.search(r"-\d\d-", o["key"]): sub[s][2].append(o["key"])
t = ["<table><thead><tr><th>Вид запечённого</th><th class=n>Картинок</th><th class=n>МБ в GPU</th><th>Примеры ключей</th></tr></thead><tbody>"]
for s, v in sorted(sub.items(), key=lambda kv: -kv[1][1]):
    t.append(f"<tr><td>{SUBNAME.get(s, s)}</td><td class=n>{v[0]}</td><td class=n>{n1(v[1])}</td><td>{', '.join('<code>' + k + '</code>' for k in v[2])}</td></tr>")
t.append("</tbody></table>")
out["subtypes"] = "".join(t)

# density
dens = collections.defaultdict(lambda: [0, 0.0, 0.0])
for o in cl:
    d = o.get("dens")
    if not d: continue
    k = "до 2" if d <= 2 else ("2,5–3" if d <= 3 else ("4" if d <= 4 else ("4,6 (предметы поля 192 px)" if d < 5 else "6–8")))
    dens[k][0] += 1; dens[k][1] += o["mb"]; dens[k][2] += o["mb"] * (1 - (2 / d) ** 2) if d > 2 else 0
t = ["<table><thead><tr><th>Плотность, px на единицу</th><th class=n>Картинок</th><th class=n>МБ в GPU</th><th class=n>Лишнее при 2 px, МБ</th></tr></thead><tbody>"]
for k in ["до 2", "2,5–3", "4", "4,6 (предметы поля 192 px)", "6–8"]:
    v = dens[k]; t.append(f"<tr><td>{k}</td><td class=n>{v[0]}</td><td class=n>{n1(v[1])}</td><td class=n>{n1(v[2])}</td></tr>")
t.append(f"<tr class=total><td>Всего с известной плотностью</td><td class=n>{sum(v[0] for v in dens.values())}</td><td class=n>{n1(sum(v[1] for v in dens.values()))}</td><td class=n>{n1(sum(v[2] for v in dens.values()))}</td></tr></tbody></table>")
out["density"] = "".join(t)

# states
PERM = ["album.dim", "colleagues.entry", "progression", "progression.hud", "quests", "shop", "ui", "ui.portraits"]
states = {
    "Дом (палата), эпизод 1": PERM + ["ep01", "ep01.case", "album"],
    "Поле, одно семейство": PERM + ["board", "board.family.associations", "puzzles"] + ["board.rewards." + x for x in ("chests", "currency", "pyramids", "tools")],
    "Поле, все 8 семейств": PERM + ["board", "puzzles"] + ["board.rewards." + x for x in ("chests", "currency", "pyramids", "tools")] + ["board.family." + x for x in ("associations", "echo", "childhood", "roads", "scents", "threads", "taste", "garden")],
    "Воспоминание, эпизод 2 (самое тяжёлое)": PERM + ["ui.memory", "ep02", "ep02.case", "album", "ep02.memory.room", "ep02.memory.table", "ep02.memory.hall", "ep02.memory.window"],
}
t = ["<table><thead><tr><th>Экран</th>" + "".join(f"<th class=n>{GNAME[g]}</th>" for g in GROUPS) + "<th class=n>Картинки всего</th><th class=n>Лишнее при 2 px</th></tr></thead><tbody>"]
for name, bs in states.items():
    g = collections.defaultdict(float); sv = 0
    for o in cl:
        if o["bundle"] in bs:
            g[group(o)] += o["mb"]
            if o.get("dens") and o["dens"] > 2: sv += o["mb"] * (1 - (2 / o["dens"]) ** 2)
    t.append(f"<tr><td>{name}</td>" + "".join(f"<td class=n>{n1(g[x])}</td>" for x in GROUPS) + f"<td class=n>{n1(sum(g.values()))}</td><td class=n>{n1(sv)}</td></tr>")
t.append("</tbody></table>")
out["states"] = "".join(t)

# every bundle
t = ["<table><thead><tr><th>Бандл</th><th>Уровень</th><th class=n>Файлов</th><th>Страницы атласа</th><th class=n>Отдельных</th><th class=n>Диск, МБ</th><th class=n>GPU, МБ</th><th class=n>Занято</th></tr></thead><tbody>"]
art_rows = [b for b in inv if b.startswith("album.art.")]
for b in sorted(inv, key=lambda b: -inv[b]["mb"]):
    if b.startswith("album.art."): continue
    v = inv[b]
    pg = ", ".join(f"{p['w']}×{p['h']}" for p in v["pages"].values())
    loose = [l for l in v["loose"] if "w" in l]
    disk = sum(p["disk"] for p in v["pages"].values()) + sum(l["disk"] for l in loose)
    area = sum(p["w"] * p["h"] for p in v["pages"].values())
    rect = sum(p["frame_area"] for p in v["pages"].values()) / area if area else None
    t.append(f"<tr><td><code>{b}</code></td><td>{v['tier']}{', leave' if v['release'] else ''}</td><td class=n>{v['nfiles']}</td><td>{pg or '—'}</td><td class=n>{len(loose)}</td><td class=n>{disk / 1e6:.2f}</td><td class=n>{v['mb']:.1f}</td><td class=n>{pct(rect)}</td></tr>")
t.append(f"<tr><td><code>album.art.*</code> × {len(art_rows)}</td><td>lazy</td><td class=n>1</td><td>—</td><td class=n>1 (704×704, мипы)</td><td class=n>{sum(l['disk'] for b in art_rows for l in inv[b]['loose']) / 1e6 / len(art_rows):.2f}</td><td class=n>2.5</td><td class=n>—</td></tr></tbody></table>")
out["bundles"] = "".join(t)

# big loose pictures
L = sorted([(l["mb"], b, l) for b, v in inv.items() for l in v["loose"] if "w" in l and not b.startswith("album.art")], key=lambda x: -x[0])
by = collections.defaultdict(lambda: [0, 0.0])
for mb, b, l in L:
    k = f"{l['w']}×{l['h']}"
    by[k][0] += 1; by[k][1] += mb
t = ["<table><thead><tr><th>Размер, px</th><th class=n>Картинок</th><th class=n>МБ в GPU</th><th class=n>Во сколько раз больше холста 768×1664 по длинной стороне</th></tr></thead><tbody>"]
for k, v in sorted(by.items(), key=lambda kv: -kv[1][1])[:12]:
    w, h = map(int, k.split("×"))
    t.append(f"<tr><td>{k}</td><td class=n>{v[0]}</td><td class=n>{n1(v[1])}</td><td class=n>{n1(max(w, h) / (1664 if h >= w else 768))}</td></tr>")
t.append("</tbody></table>")
out["loose"] = "".join(t)
out["loose_total"] = [len(L), sum(x[0] for x in L)]
out["dup"] = [sum(1 for o in cl if o["cls"] == "dup"), sum(o["mb"] for o in cl if o["cls"] == "dup")]
json.dump(out, open(S + "/tables.json", "w"), ensure_ascii=False)
print({k: (len(v) if isinstance(v, str) else v) for k, v in out.items()})
