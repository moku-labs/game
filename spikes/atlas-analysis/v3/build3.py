"""Assembles report v3: report3/index.html from page3.html and the audit data. Pictures are made by pages.py, assets3.py, shots3.py."""
import json, os, re, html, collections
S = os.path.dirname(os.path.abspath(__file__)); R = S + "/../report3"
def n1(v, d=1): return f"{v:.{d}f}".replace(".", ",")
def esc(s): return html.escape(str(s), quote=True)
waste = json.load(open(S + "/waste.json")); pages = json.load(open(S + "/pages.json")); inline = json.load(open(S + "/inline.json"))
st = json.load(open(S + "/states3.json")); hyb = json.load(open(S + "/hybrid.json")); over = json.load(open(S + "/over.json")); astc = json.load(open(S + "/astcstats.json"))
drawn = json.load(open(S + "/drawn.json")); cl = {o["key"]: o for o in json.load(open(S + "/../classes2.json"))}
old = open(S + "/../report-v2/index.html").read()
A26 = os.path.exists(S + "/shots.json") and json.load(open(S + "/shots.json")).get("device") == "a26"

SUBS = {"panel-nine": "panel", "surface": "panel", "surface?": "panel", "gradient": "panel", "glow": "light", "glow?": "light", "ring": "light", "ring?": "light", "gloss": "light", "gloss?": "light",
        "veil": "light", "veil?": "light", "blur-copy": "light", "shadow-cast": "shadow", "shadow-fly": "shadow", "shadow-shelf": "shadow", "shadow": "shadow", "shadow?": "shadow", "dull-twin": "dull"}
def group_of(c, s): return "dup" if c == "dup" else "art" if c == "art" else SUBS.get(s, "panel")
NAMES = {"art": "арт", "panel": "панели", "light": "свет и блики", "shadow": "тени", "dull": "серые копии", "dup": "дубли"}

# ---- atlas pages: caption and class bar ------------------------------------------------------------------------------
CURATED = {
 "ui/main-0": "Общий интерфейс, страница 1. Два больших серых квадрата — «жемчужная» бумага с зерном. Остальное — панели и плашки с тенью внутри картинки.",
 "ui/main-1": "Общий интерфейс, страница 2. Одна скруглённая кнопка в четырёх цветах и четырёх высотах: каждая — отдельная картинка с запечённой тенью.",
 "ui/main-2": "Общий интерфейс, страница 3: стеклянные диски, кольца-свечения, мелкие панели, внизу иконки.",
 "board/main-0": "Поле: рамки выделения со свечением, туман закрытой клетки, диски ускорения, тени. Арта почти нет.",
 "board/fx-0": "Эффекты поля: вспышки, лёд, пузыри, золотое свечение.",
 "album/main-0": "Альбом: жемчужные панели, рамки, ленты, значки. Почти всё нарисовано скриптом по макету.",
 "colleagues/main-0": "Коллеги: три листа лучей в трёх размерах, пилюли одной формы в разных цветах, миниатюры мест.",
 "offers/main-0": "Предложения: праздничные панели, ленты, лучи.",
 "visitors/main-0": "Посетители: бюсты (арт), пузыри, блики, арки.",
 "ui.kit/main-0": "Набор сессии: сфера, клетка, подарок — крупные картинки.",
 "ui.memory/main-0": "Экран воспоминания: дымка плашек вместо живого размытия, тени страниц.",
}
RULES = [
 (r"^board\.family\.(\w+)/", lambda m: f"Семейство предметов «{m.group(1)}»: на каждый предмет арт 192 px, серая копия 192 px и три тени."),
 (r"^board\.rewards\.(\w+)/", lambda m: {"chests": "Сундуки и подарки", "currency": "Валюта и ресурсы", "pyramids": "Пирамидки", "tools": "Инструменты"}.get(m.group(1), "Награды") + ": арт и его тени."),
 (r"^album\.thumbs\.(\d+)/", lambda m: f"Миниатюры набора {int(m.group(1))} альбома: 9 карточек."),
 (r"^album\.reveal\.(\d)/", lambda m: f"Раскрытие пакета карточек на {m.group(1)} зв.: мешочек, лучи, блики."),
 (r"^album\.covers/", lambda m: "Обложки наборов альбома."),
 (r"^ep0(\d)\.pages/", lambda m: f"Эпизод {m.group(1)}: полные картинки материалов дела."),
 (r"^ep0(\d)\.case/", lambda m: f"Эпизод {m.group(1)}: экран дела, миниатюры материалов."),
 (r"^ep0(\d)\.ward/", lambda m: f"Эпизод {m.group(1)}: предметы и слои палаты."),
 (r"^ep0(\d)\.memory\.(\w+)/", lambda m: f"Эпизод {m.group(1)}, воспоминание «{m.group(2)}»: слои, предметы, вспышки, затемнения."),
 (r"^ep0(\d)/", lambda m: f"Эпизод {m.group(1)}: общие картинки — лица, плашки, значки."),
 (r"^puzzles\.g(\d+)/", lambda m: f"Кусочки пазла {m.group(1)} × {m.group(1)}: маски и кромки."),
 (r"^puzzles", lambda m: "Пазлы: окна, рамки, лучи."),
 (r"^colleagues\.tracks/", lambda m: "Коллеги: дорожки подарков."),
 (r"^colleagues", lambda m: "Коллеги: панели и значки экрана."),
 (r"^daily/", lambda m: "Ежедневная награда: метки дней, подарки, блики."),
 (r"^goals/", lambda m: "Цели: панели, значки, полосы прогресса."),
 (r"^ladder", lambda m: "Гонка: ступени, значки, панели."),
 (r"^pass", lambda m: "Пропуск: дорожка наград, панели, значки."),
 (r"^progression", lambda m: "Уровень и опыт: панели, звёзды, вспышки."),
 (r"^promo/", lambda m: "Вступление: слои и блики первой сцены."),
 (r"^quests", lambda m: "Задания: панели, окна, значки."),
 (r"^shop/", lambda m: "Магазин: панели товаров, ленты, значки."),
 (r"^splash/", lambda m: "Заставка: логотип, кольца, блики."),
 (r"^storage/", lambda m: "Склад: полки, панели."),
 (r"^casefile/", lambda m: "Дело: панели и рамки листа."),
 (r"^vitrine/", lambda m: "Жемчужная витрина: бусины, нити, панели."),
 (r"^visitors/", lambda m: "Посетители: бюсты, пузыри, блики."),
 (r"^ui\.portraits/", lambda m: "Портреты героев для плашек."),
 (r"^board\.", lambda m: "Окно поля: панели, лучи, значки."),
]
GROUP_RULES = [("ui", "Интерфейс", r"^(ui|progression|shop|goals|offers|pass|ladder|storage|casefile|quests|daily|vitrine|visitors|splash|promo|colleagues)"), ("board", "Поле и предметы", r"^(board|puzzles)"), ("album", "Альбом", r"^album"), ("ep", "Эпизоды", r"^ep\d")]
frames = json.load(open(R + "/data/frames.json"))
P = []
for p in sorted(pages, key=lambda p: (-p["mb"], p["id"])):
    fl = frames[p["name"]]; area = collections.Counter(); cnt = collections.Counter()
    for f in fl: g = group_of(f[5], f[6]); area[g] += f[3] * f[4]; cnt[g] += 1
    tot = sum(area.values()) or 1
    bar = [[g, round(area[g] / tot, 3)] for g in ("art", "panel", "light", "shadow", "dull", "dup") if area[g]]
    text = CURATED.get(p["id"])
    if text is None:
        for rx, fn in RULES:
            m = re.match(rx, p["id"])
            if m: text = fn(m); break
    mix = ", ".join(f"{NAMES[g]} {cnt[g]}" for g in ("art", "panel", "light", "shadow", "dull", "dup") if cnt[g])
    grp = next((g for g, _, rx in GROUP_RULES if re.match(rx, p["bundle"])), "ui")
    from PIL import Image
    tw, th = Image.open(f"{R}/thumbs/{p['name']}.webp").size; k = 260 / max(tw, th)
    P.append(dict(id=p["id"], name=p["name"], w=p["w"], h=p["h"], mb=p["mb"], d=p["disk"], n=p["n"], f=p["fill"], bar=bar, c=f"{text or ''} В составе: {mix}.".strip(), g=grp, t=inline[p["name"]], tw=round(tw * k), th=round(th * k)))
GROUPS = [["all", "Все", len(P)]] + [[g, label, sum(1 for p in P if p["g"] == g)] for g, label, _ in GROUP_RULES]

# ---- brief ---------------------------------------------------------------------------------------------------------------
known = [e for e in waste if e["src"] != "none"]; over2 = sum(1 for e in known if e["waste2.0"] > 0.001); over23 = sum(1 for e in known if e["waste2.3"] > 0.001)
state = {s["label"]: s for s in st["states"]}
ward = state["Палата (дом), эпизод 1"]; board = state["Поле, новое сохранение"]
BRIEF_NUMS = "".join(f"<div><b>{b}</b><span>{s}</span></div>" for b, s in [
    ("119", "страниц атласов, все открываются в полный размер"),
    (f"{over23} из {len(known)}", "картинок крупнее, чем нужно экрану при 2,3 px на единицу"),
    (f"{n1(ward['mb'], 0)} → {n1(ward['mb'] - ward['s23'], 0)} МБ", "палата (дом) после уменьшения до 2,3 px на единицу, оценка"),
    (f"{n1(board['mb'], 0)} → {n1(board['mb'] - board['s23'], 0)} МБ", "поле на новом сохранении, оценка"),
    ("192 → 84 px", "предмет поля: размер в файле и на экране при 2 px на единицу"),
])
BRIEF_OVERSIZE = (f"{over2} картинок из {len(known)} с известным размером крупнее, чем их рисует экран при 2 px на единицу. Предмет поля лежит квадратом 192 px, а на поле занимает 84 px. "
                  f"Бант ежедневной награды — 871 × 946 px при 113 × 122 нужных.")
hs = {s["label"]: s for s in hyb["states"]}; mem = hs["Воспоминание, эпизод 1 (три панорамы)"]
BRIEF_ASTC = (f"Крупный арт в ASTC выглядит на телефоне так же. Воспоминание: {n1(mem['now'], 0)} → {n1(mem['astc'], 0)} МБ. Но эти же картинки на диске вырастут с 53 до 249 МБ. "
              f"Уменьшение картинок даёт столько же ({n1(mem['small'], 0)} МБ) без этой цены.")

# ---- audit pieces -----------------------------------------------------------------------------------------------------
cnt = collections.Counter(e["src"] for e in waste); mbs = collections.Counter()
for e in waste: mbs[e["src"]] += e["mb"]
AUDIT_SOURCES = ("<div class=\"tw\"><table><thead><tr><th>Откуда известен размер на экране</th><th class=\"n\">Картинок</th><th class=\"n\">МБ в GPU</th></tr></thead><tbody>"
  + "".join(f"<tr><td>{label}</td><td class=\"n\">{cnt[k]}</td><td class=\"n\">{n1(mbs[k])}</td></tr>" for k, label in [
      ("seen", "Картинка встретилась в тестах"), ("sibling", "По соседям: то же семейство с номерами и тот же размер файла (карточка 03-07 как карточка 01-01)"),
      ("family", "По картинкам того же размера в том же семействе бандлов"), ("rule", "По коду: полные картинки материалов дела вписываются в окно 330 × 560 единиц"),
      ("none", "Не встретилась, размер на экране не известен")])
  + f"<tr class=\"total\"><td>Всего</td><td class=\"n\">{len(waste)}</td><td class=\"n\">{n1(sum(mbs.values()))}</td></tr></tbody></table></div>")
METHOD_SOURCES = (f"Из {len(waste)} картинок {cnt['seen']} встретились в тестах, {cnt['sibling']} получили размер от соседей по семейству, {cnt['family']} — от картинок того же размера, "
                  f"{cnt['rule']} — по правилу просмотрщика дела в коде, {cnt['none']} остались без размера ({n1(mbs['none'])} МБ).")
# items histogram
agg = collections.defaultdict(lambda: [0, ""])
WHERE = {"i": "поле", "o": "слот заказа", "g": "генератор на поле"}
for k, us in drawn["uses"].items():
    o = cl[k]
    if not o["bundle"].startswith("board.family") or o["w"] != 192 or k.endswith("-dull"): continue
    for u in us:
        if u[0] != "sprite": continue
        a = agg[round(max(u[1], u[2]))]; a[0] += u[3]; a[1] = a[1] or f"{u[4]} · {u[5]}"
LABEL = {30: "слот заказа", 42: "клетка поля", 46: "генератор на поле", 43: "дорожка пропуска", 54: "товар в магазине", 62: "окно ускорения", 32: "ускоритель на поле", 40: "приз пазла, плитка", 44: "окно пузыря",
         26: "карточка посетителя", 36: "стопка наград", 72: "полка склада", 56: "окно предмета", 88: "приз пазла", 116: "карточка награды воспоминания", 128: "окно нового генератора", 81: "выбор пирамидки", 73: "лист уровня", 52: "карточка нового уровня"}
rows = sorted(agg.items()); top = max(v[0] for _, v in rows)
big = [r for r in rows if r[1][0] >= 14 or r[0] >= 70]
ITEM_HIST = "".join(f"<span><b>{u}</b> ед.</span><span class=\"b\" style=\"width:{max(0.4, 100 * v[0] / top):.1f}%\"></span><span class=\"m\">{v[0]} раз · {LABEL.get(u, esc(v[1].split(' · ')[0]))} · нужно {round(u * 2)} px при 2,0 и {round(u * 2.3)} при 2,3</span>" for u, v in big)
PAIR_TEXT = {
 "daily-bow": ("Бант ежедневной награды", "Рисуется 56 × 61 единицу."), "daily-gift": ("Подарок на метке дня", "Три такие картинки, каждая рисуется 24 × 26 единиц."),
 "daily-lid": ("Крышка шкатулки ежедневной награды", "Рисуется 354 × 242 единицы."), "portrait": ("Портрет на плашке поля", "На поле 92 × 139 единиц. В кабинете Артура тот же портрет стоит 172 × 258, поэтому нужное считается от кабинета."),
 "puzzle-round": ("Круг пазла", "Пять картинок, рисуются 190 × 190 единиц."), "album-card": ("Карточка альбома", "135 карточек по 704 px с mip-уровнями. Крупнее всего — 246 единиц в просмотре."),
 "item-dull": ("Серая копия предмета", "115 копий. Крупнее 42 единиц их не рисуют нигде."), "talk-portrait": ("Портрет в диалоге", "24 таких портрета в шести эпизодах, рисуются 240 × 360 единиц."),
 "office": ("Кабинет Артура, фон", "Во весь экран: 390 × 845 единиц."), "sphere": ("Сфера набора сессии", "Рисуется 226 × 227 единиц."),
 "case-page": ("Страница дела", "В просмотре 330 × 427 единиц."), "inspect": ("Предмет осмотра", "Рисуется 270 × 270 единиц."),
}
OFF = []
for o in over:
    title, text = PAIR_TEXT.get(o["name"], (o["key"], ""))
    e = next(x for x in waste if x["key"] == o["key"])
    if o["name"] == "portrait": text = "На плашке поля 92 × 139 единиц."
    OFF.append(f"<figure class=\"pair\"><div class=\"pic\"><img src=\"over/{o['name']}.webp\" alt=\"{esc(title)}: размер файла и нужный размер\"></div><figcaption><b>{title}</b><span><code>{o['key']}</code></span>"
               f"<span>В файле {o['w']} × {o['h']} px, нужно {o['need'][0]} × {o['need'][1]}. {text} Это {n1(o['dens'], 1)} px на единицу. Лишнее: {n1(o['waste'], 2)} МБ на картинку.</span></figcaption></figure>")
OFFENDERS = "".join(OFF)
def fam_of(e):
    b = e["bundle"]
    b = re.sub(r"\.(associations|childhood|echo|garden|roads|scents|taste|threads)$", ".*", b); b = re.sub(r"ep0\d", "epNN", b); b = re.sub(r"\d+(-\d+)*$", "*", b); b = re.sub(r"\.(anna|eva|lukash)\.\w+$", ".*", b)
    b = re.sub(r"^(epNN\.memory)\.\w+$", r"\1.*", b); b = re.sub(r"^(album\.art)\..*$", r"\1.*", b); b = re.sub(r"^(album\.thumbs|album\.reveal|puzzles\.round|puzzles\.g)\.?.*$", r"\1*", b)
    return b
FAM_NAME = {"album.art.*": "Карточки альбома", "epNN": "Эпизоды: портреты, комнаты, общие картинки", "ui": "Общий интерфейс", "board.family.*": "Предметы поля", "album.thumbs*": "Миниатюры альбома", "daily": "Ежедневная награда",
            "epNN.ward": "Эпизоды: палата", "epNN.case": "Эпизоды: экран дела", "epNN.pages": "Эпизоды: материалы дела", "puzzles.round*": "Круги пазлов", "board": "Поле", "visitors": "Посетители",
            "quests.office": "Кабинет Артура", "epNN.memory.*": "Эпизоды: воспоминания", "ui.kit": "Набор сессии", "ui.portraits": "Портреты для плашек", "colleagues": "Коллеги", "colleagues.places.*": "Коллеги: места"}
fam = collections.defaultdict(lambda: [0, 0.0, 0.0, 0.0, []])
for e in known:
    a = fam[fam_of(e)]; a[0] += 1; a[1] += e["mb"]; a[2] += e["waste2.0"]; a[3] += e["waste2.3"]; a[4].append(e["dens"])
frows = sorted(fam.items(), key=lambda x: -x[1][2])
FAMILY_TABLE = "".join(f"<tr><td>{FAM_NAME.get(f, '')}{' ' if FAM_NAME.get(f) else ''}<code>{f}</code></td><td class=\"n\">{a[0]}</td><td class=\"n\">{n1(a[1])}</td><td class=\"n\">{n1(a[2])}</td><td class=\"n\">{n1(a[3])}</td><td class=\"n\">{n1(sorted(a[4])[len(a[4]) // 2], 2)}</td></tr>" for f, a in frows[:18])
rest = frows[18:]
FAMILY_TABLE += f"<tr><td>Остальные {len(rest)} семейств</td><td class=\"n\">{sum(a[0] for _, a in rest)}</td><td class=\"n\">{n1(sum(a[1] for _, a in rest))}</td><td class=\"n\">{n1(sum(a[2] for _, a in rest))}</td><td class=\"n\">{n1(sum(a[3] for _, a in rest))}</td><td class=\"n\"></td></tr>"
FAMILY_TABLE += f"<tr class=\"total\"><td>Вся игра, если загрузить всё сразу</td><td class=\"n\">{len(known)}</td><td class=\"n\">{n1(sum(e['mb'] for e in known))}</td><td class=\"n\">{n1(sum(e['waste2.0'] for e in known))}</td><td class=\"n\">{n1(sum(e['waste2.3'] for e in known))}</td><td class=\"n\"></td></tr>"
STATE_TABLE = "".join(f"<tr><td>{s['label']}</td><td class=\"n\">{n1(s['mb'])}</td><td class=\"n\">{n1(s['mb'] - s['s2'])}</td><td class=\"n\">{n1(s['mb'] - s['s23'])}</td><td class=\"n\">{n1(s['mb'] - s['s3'])}</td><td>{', '.join(f'<code>{b}</code> −{n1(v)}' for b, v in s['top'][:3] if v >= 1)}</td></tr>" for s in st["states"])
SRC = {"seen": "встретилась в тестах", "sibling": "по соседям", "family": "по тому же размеру", "rule": "по правилу в коде", "none": "не встретилась"}
def trow(e):
    on = "9-slice" if e["kind"] == "nine" else f"{round(e['du'][0])} × {round(e['du'][1])}" if e.get("du") else "свой размер"
    return (f"<tr><td class=\"k\">{e['key']}</td><td class=\"n\">{e['w']} × {e['h']}</td><td class=\"n\">{on}</td><td class=\"n\">{n1(e['dens'], 2)}</td><td class=\"n\">{e['need2.0'][0]} × {e['need2.0'][1]}</td>"
            f"<td class=\"n\">{n1(e['waste2.0'], 2)}</td><td><span class=\"tag s-{e['src']}\">{SRC[e['src']]}</span> {esc(e['cp'])}</td></tr>")
TOP_TABLE = "".join(trow(e) for e in sorted(known, key=lambda e: -e["waste2.0"])[:40])

# ---- hybrid --------------------------------------------------------------------------------------------------------------
HYBRID_STATES = "".join(f"<tr><td>{s['label']}</td><td class=\"n\">{n1(s['now'])}</td><td class=\"n\">{n1(s['astc'])}</td><td class=\"n\">{n1(s['small'])}</td><td class=\"n\">{n1(s['both'])}</td></tr>" for s in hyb["states"])
AN = {"album": "Карточка альбома", "portrait": "Портрет (прозрачный фон)", "pano": "Панорама воспоминания", "items": "Страница предметов", "ui": "Кнопка интерфейса"}
ASTC_STATS = "".join(f"<tr><td>{AN[r['id']]}</td><td class=\"n\">{n1(r['astc4']['mean'], 2)}</td><td class=\"n\">{n1(r['astc4']['over16'], 2)} %</td><td class=\"n\">{n1(r['astc8']['mean'], 2)}</td><td class=\"n\">{n1(r['astc8']['over16'], 2)} %</td>"
                     f"<td class=\"n\">{n1(r['webp'] / 1024)}</td><td class=\"n\">{n1(r['astc4']['gz'] / 1024)}</td></tr>" for r in astc)

# ---- duplicates ----------------------------------------------------------------------------------------------------------
dups = json.load(open(S + "/dups.json")); dshots = {d["name"]: d for d in json.load(open(S + "/dupshots.json"))}; near = json.load(open(S + "/../near.json"))
G_ = dups["groups"]; dst = {s["label"]: s for s in dups["states"]}
worst = max(dups["states"], key=lambda s: s["dup"]); home = dst["Палата (дом), эпизод 1"]
DUP_NUMS = "".join(f"<div><b>{b_}</b><span>{s_}</span></div>" for b_, s_ in [
    (str(len(G_)), "группы одинаковых картинок"), (str(sum(g["copies"] - 1 for g in G_)), "лишние копии"),
    (n1(sum(g["extra"] for g in G_), 0) + " МБ", "в GPU, если загрузить все копии сразу, оценка"), (n1(sum(g["disk"] for g in G_) / 2 ** 20) + " МБ", "лишних исходных файлов"),
    (n1(home["dup"]) + " МБ", "дублей в памяти дома"), (n1(worst["dup"]) + " МБ", "в худшем случае: " + worst["label"][0].lower() + worst["label"][1:])])
BRIEF_DUP_TITLE = f"{len(G_)} группы копий, в памяти вместе — немного"
BRIEF_DUP = (f"{sum(g['copies'] - 1 for g in G_)} лишние копии одинаковых картинок. Одновременно в памяти их мало: {n1(home['dup'])} МБ дома, до {n1(worst['dup'])} МБ в худшем случае. "
             f"Остальное — {n1(sum(g['disk'] for g in G_) / 2 ** 20)} МБ лишних файлов в установке. Убирается работой в игре, без нового API.")
FAMS = [("episodes", "Общие картинки эпизодов: комната палаты, портреты, лица, слои воспоминаний", "Почти нет: загружен один эпизод. Исключения: момент, когда подогревается следующий эпизод, и 2,5 МБ в эпизоде 5, где два воспоминания носят один слой.", "Раскладка игры: каждый эпизод носит всё своё в своей папке."),
        ("pages", "Окно воспоминания и та же картинка в материалах дела", "Да, если открыть дело, пока воспоминание загружено.", "Деление на бандлы: окно живёт в бандле воспоминания, материал — в бандле страниц."),
        ("portraits", "Два лица Миры: в общем бандле и в каждом эпизоде", "Всегда: общий бандл не выгружается.", "Раскладка игры: эпизод не ссылается на общий бандл."),
        ("tracks", "Иконки предметов в дорожках коллег", "Да, на экране коллеги при загруженных семействах.", "Деление на бандлы: чтобы экран коллег не грузил целые семейства предметов. Иконки лежат в 192 px, а рисуются в 44–64 единицы."),
        ("covers", "Обложки наборов альбома", "Да, на обзоре альбома после страницы набора.", "Деление на бандлы: обложка нужна и в обзоре, и на странице набора."),
        ("ui", "Детали интерфейса: крестик, лучи, свечение, часы", "Часть — всегда.", "Раскладка игры: фича держит свою копию общей детали."),
        ("inside", "Одинаковые картинки в одном бандле", "Всегда, когда бандл загружен.", "Упаковщик не сравнивает содержимое: два ключа — две рамки.")]
fd = dups["families"]
DUP_FAMILIES = "".join(f"<tr><td>{t}</td><td class=\"n\">{fd[k]['groups']}</td><td class=\"n\">{fd[k]['copies']}</td><td class=\"n\">{n1(fd[k]['mb'])}</td><td class=\"n\">{n1(fd[k]['disk'] / 2 ** 20)}</td><td>{tg}</td><td>{why}</td></tr>" for k, t, tg, why in FAMS if k in fd)
DUP_FAMILIES += f"<tr class=\"total\"><td>Всего</td><td class=\"n\">{len(G_)}</td><td class=\"n\">{sum(g['copies'] - 1 for g in G_)}</td><td class=\"n\">{n1(sum(g['extra'] for g in G_))}</td><td class=\"n\">{n1(sum(g['disk'] for g in G_) / 2 ** 20)}</td><td></td><td></td></tr>"
FN = {"episodes": "общие картинки эпизодов", "pages": "окна и материалы дела", "portraits": "лица Миры", "tracks": "иконки в дорожках", "covers": "обложки альбома", "ui": "детали интерфейса", "inside": "внутри бандла"}
DUP_STATES = "".join(f"<tr><td>{s['label']}</td><td class=\"n\">{n1(s['mb'])}</td><td class=\"n\">{n1(s['dup'])}</td><td>{', '.join(f'{FN[k]} {n1(v)}' for k, v in sorted(s['detail'].items(), key=lambda x: -x[1]))}</td></tr>" for s in dups["states"])
def grow(g):
    bs = list(dict.fromkeys(g["bundles"])); tg = g["together"]
    where = "нет, на проверенных экранах" if not tg else "всегда" if len(tg) >= 15 else f"на {len(tg)} из {len(dups['states'])} проверенных экранов"
    keys = g["keys"]; shown = ", ".join(f"<code>{k}</code>" for k in keys[:3]) + (f" и ещё {len(keys) - 3}" if len(keys) > 3 else "")
    return f"<tr><td>{shown}</td><td class=\"n\">{g['w']} × {g['h']}</td><td class=\"n\">{g['copies']}</td><td class=\"n\">{n1(g['mb'], 2)}</td><td>{', '.join(f'<code>{x}</code>' for x in bs[:4])}{' …' if len(bs) > 4 else ''}</td><td>{where}</td></tr>"
DUP_TOP = "".join(grow(g) for g in G_[:14]); DUP_ALL = "".join(grow(g) for g in G_)
def pic(name, title, text):
    d = dshots[name]
    return (f"<figure class=\"pair\"><div class=\"pic\"><img src=\"dup/{name}.webp\" alt=\"{esc(title)}\"></div><figcaption><b>{title}</b><span>{text}</span></figcaption></figure>")
roomg = next(g for g in G_ if "ep01.ward.room" in g["keys"]); faceg = next(g for g in G_ if "ui.portraits.mira-doubt" in g["keys"]); portg = next(g for g in G_ if "ep01.portraits.mira-doubt" in g["keys"]); keyg = next(g for g in G_ if "ep06.pages.keys" in g["keys"])
DUP_PICS = (pic("room", "Комната палаты", f"Одна картинка 1448 × 1086, {roomg['copies']} копий: в бандлах {', '.join('<code>' + x + '</code>' for x in roomg['bundles'])}. {n1(roomg['mb'])} МБ каждая. Вместе не загружены.")
  + pic("faces", "Лицо Миры", f"Слева копия из <code>ui.portraits</code>, справа из <code>ep01</code>. Всего копий {faceg['copies']}: общий бандл и шесть эпизодов. {n1(faceg['mb'])} МБ каждая. Две лежат в памяти всегда.")
  + pic("portrait", "Портрет Миры для диалога", f"768 × 1152, {portg['copies']} копии в эпизодах, {n1(portg['mb'], 2)} МБ каждая. Вместе не загружены.")
  + pic("window", "Крупный план из воспоминания", f"Слева <code>ep06.window.keys</code> в бандле воспоминания, справа <code>ep06.pages.keys</code> в материалах дела. {n1(keyg['mb'])} МБ каждая. Обе в памяти, если открыть дело при загруженном воспоминании."))
nk = collections.Counter(); npic = collections.Counter()
for g in near:
    k = max(g["kinds"], key=g["kinds"].get) if g["kinds"] else "?"; nk[k] += 1; npic[k] += len(g["keys"])
dull_n = sum(1 for o in cl.values() if o["sub"] == "dull-twin"); dull_mb = sum(o["mb"] for o in cl.values() if o["sub"] == "dull-twin")
NEAR_TABLE = (f"<tr><td>Та же картинка в другом размере</td><td class=\"n\">{nk['size']}</td><td class=\"n\">{npic['size']}</td><td>Копии, уменьшенные руками под мелкое место: комната палаты в четырёх видах, страница дела в трёх размерах, портрет 768 и лицо 512.</td><td>Это то же, что предлагает раздел «Предложение движку»: один оригинал, размеры делает упаковщик.</td></tr>"
  f"<tr><td>Та же картинка, сохранённая заново</td><td class=\"n\">{nk['same']}</td><td class=\"n\">{npic['same']}</td><td>Отличается на считанные уровни. Пример: телефон в окне воспоминания и в деле эпизода 2. Часть групп — не дубли, а два состояния одной сцены.</td><td>Настоящие — свести к одному файлу, как в шаге 2.</td></tr>"
  f"<tr><td>Та же форма в другом цвете</td><td class=\"n\">{nk['colour']}</td><td class=\"n\">{npic['colour']}</td><td>Кнопки, пилюли, пакеты карточек в разных цветах. В счёт попали и разные лица одного героя: число завышено.</td><td>Кандидаты на окраску шейдером. У кнопок двухцветный градиент, одним оттенком их не повторить.</td></tr>"
  f"<tr><td>Серые копии</td><td class=\"n\">{dull_n}</td><td class=\"n\">{dull_n * 2}</td><td>Арт с пониженной насыщенностью, {n1(dull_mb)} МБ.</td><td>Шейдер, см. раздел «Шейдеры».</td></tr>"
  f"<tr><td>Зеркальные копии</td><td class=\"n\">{len(dups['flips'])}</td><td class=\"n\">{len(dups['flips']) * 2}</td><td><code>ui.kit.curl-left</code> и <code>curl-right</code>, 0,05 МБ.</td><td>Не стоит внимания.</td></tr>")
ph = dshots["near-phone"]["diff"]
NEAR_PICS = (pic("scale-room", "Комната палаты в четырёх видах", "Слева направо: <code>ep01.ward.room</code> 1448 px, <code>splash.ward</code> 1448 px, её размытая половина 724 px и маленькая размытая подложка 301 px. Масштаб общий.")
  + pic("scale-case", "Страница дела в трёх размерах", "1102 × 1427 для просмотра, 456 × 590 для осмотра папки, 240 × 304 для списка.")
  + pic("near-phone", "Сохранена заново", f"<code>ep02.window.close-phone</code> и <code>ep02.case.phone</code>, обе 700 × 1000. Средняя разница {n1(ph['mean'])} уровня из 255, больше 16 уровней отличается {n1(ph['over16'])} % пикселей. Точное сравнение такие пары не ловит.")
  + pic("colour-packs", "Одна форма в пяти цветах", "Пакеты карточек альбома: форма одна, цвет и число звёзд разные. Пять картинок около 590 × 605.")
  + pic("colour-buttons", "Кнопка в трёх цветах и двух высотах", "Каждая — отдельная картинка 9-slice с запечённой тенью и своим градиентом."))
always = sum(v for k, v in dst["Постоянные бандлы (никогда не выгружаются)"]["detail"].items()) + home["detail"].get("portraits", 0)

# ---- device or Mac shots -----------------------------------------------------------------------------------------------
tag = "<span class=\"fact\">A26</span>" if A26 else "<span class=\"est\">Mac</span>"
where = "с телефона A26" if A26 else "сделаны на Mac, в окне браузера с WebGPU; с телефона их пока нет"
shots = json.load(open(S + "/shots.json")) if os.path.exists(S + "/shots.json") else {}
def shot(name, cap):
    return f"<figure class=\"shot\"><img src=\"a26/{name}.webp\" alt=\"{esc(re.sub('<[^>]+>', '', cap))[:120]}\"><figcaption>{cap}</figcaption></figure>" if os.path.exists(f"{R}/a26/{name}.webp") else ""
d42 = shots.get("items42", {}); d88 = shots.get("items88", {})
def diffs(d): return "; ".join(f"{k} px — {n1(v['over16'], 1)} %" for k, v in d.items()) if d else ""
A26_ITEMS = (f"<h4>Как выглядит предмет, упакованный в разном размере</h4><p>Снимки холста {where}. Увеличены в 3 раза без сглаживания. Уменьшенные копии сделаны так, как их сделал бы упаковщик. Нажмите на снимок, чтобы открыть его целиком.</p>"
  + shot("items42", f"<b>На поле, 42 единицы.</b> Слева направо: 192 px (как сейчас), 128, 112, 96 и 84 px. {tag} Доля пикселей, которые отличаются от «как сейчас» больше чем на 16 уровней из 255: {diffs(d42)}.")
  + shot("items88", f"<b>Крупно, 88 единиц (приз пазла).</b> Слева направо: 192, 128 и 96 px. {tag} Отличие от 192 px: {diffs(d88)}. Для крупного показа 96 px мало.")) if os.path.exists(f"{R}/a26/items42.webp") else ""
da = shots.get("astc", {})
A26_ASTC = (f"<p>Снимки холста {where}. Один пиксель текстуры — один пиксель экрана, увеличено в 2 раза. В каждой строке слева направо: RGBA как сейчас, ASTC 4 × 4, ASTC 8 × 8. Нажмите на снимок, чтобы открыть его в полном размере.</p>"
  + shot("astc", f"<b>Пять настоящих картинок игры.</b> {tag} Прозрачные картинки стоят на светлом и на тёмном фоне. Блок 8 × 8 показан для сравнения: для него в стенде пришлось дописать строку в таблицу Pixi; в игре это была бы правка Pixi."
         + (f" Отличие от RGBA на снимке, доля пикселей больше 16 уровней: " + "; ".join(f"{AN[k].lower()} — 4 × 4: {n1(v['astc4'], 2)} %, 8 × 8: {n1(v['astc8'], 2)} %" for k, v in da.items()) + "." if da else ""))) if os.path.exists(f"{R}/a26/astc.webp") else ""
A26_ZOOM = (shot("panel-x1", f"<b>Панель в обычном размере на холсте игры.</b> Слева картинка под 4 px на единицу, в середине под 2 px, справа шейдер. {tag}")
  + shot("panel-x3", f"<b>Та же панель, увеличенная в 3 раза.</b> Картинка под 2 px на единицу расплывается, шейдер нет. " + ("<span class=\"est\">Mac</span> На телефоне этот снимок вернулся пустым, причину не искал; показан снимок с Mac." if shots.get("panel-x3") == "mac" else tag))) if os.path.exists(f"{R}/a26/panel-x3.webp") else ""
METHOD_SHOTS = (("телефон A26, своё приложение <code>studio.kitto.memorymissing.assets.debug</code>, удалено после съёмки. Только снимки холста, без замера времени. " + shots.get("note", "")) if A26
                else "сняты на Mac в окне браузера с WebGPU, той же сборкой игры. На телефоне этот проход ещё не снят.")

# ---- sections of version 1 ----------------------------------------------------------------------------------------------
ids = ["short", "inventory", "atlases", "classes", "why", "shaders", "optimise", "method"]
pos = {i: old.index(f'<h2 id="{i}">') for i in ids}; end = old.index("</main>")
def sect(a, b): return old[pos[a]:(pos[b] if b else end)]
def body(a, b): s = sect(a, b); return s[s.index("</h2>") + 5:]
sh = body("shaders", "optimise"); sh = sh[:sh.index("<h3>Решение по каждому виду запечённого</h3>")]
op = body("optimise", "method")
cut = lambda s, a, b: s[:s.index(a)] + s[s.index(b):]
panel_fig = re.search(r'<figure class="cmp"><img[^>]*panel-half[^>]*>.*?</figure>', op, re.S).group(0)
op = cut(op, "<h3>Плотность картинок против экрана</h3>", "<h3>Память по телефону, а не по формуле</h3>")
op = cut(op, "<h3>Сжатые текстуры</h3>", "<h3>Все находки одной таблицей</h3>")
me = body("method", None); me = me[me.index("<ul>"):]
strip_lazy = lambda s: s.replace(' loading="lazy"', "")
out = open(S + "/page3.html").read()
item_art = sum(1 for e in waste if e["bundle"].startswith("board.family") and e["w"] == 192 and not e["key"].endswith("-dull")); item_dull = sum(1 for e in waste if e["bundle"].startswith("board.family") and e["key"].endswith("-dull"))
mb = lambda n, px: n * px * px * 4 / 2 ** 20
out = out.replace("арт 27,1 → 6,9 МБ, серые копии 17,9 → 4,6 МБ", f"арт {n1(mb(item_art, 192))} → {n1(mb(item_art, 96))} МБ ({item_art} картинки, полевой размер 96 px), серые копии {n1(mb(item_dull, 192))} → {n1(mb(item_dull, 97))} МБ ({item_dull} картинок, 97 px)")
out = out.replace("119 страниц атласов в 71 бандле и ещё 271 отдельная картинка", "119 страниц атласов в 106 бандлах и ещё 271 отдельная картинка")
rep = dict(DUP_NUMS=DUP_NUMS, BRIEF_DUP_TITLE=BRIEF_DUP_TITLE, BRIEF_DUP=BRIEF_DUP, DUP_FAMILIES=DUP_FAMILIES, DUP_STATES=DUP_STATES, DUP_PICS=DUP_PICS, DUP_TOP=DUP_TOP, DUP_ALL=DUP_ALL, DUP_COUNT=str(len(G_)), NEAR_TABLE=NEAR_TABLE, NEAR_PICS=NEAR_PICS, DUP_ALWAYS=n1(always), DUP_PAGES=n1(max(s["detail"].get("pages", 0) for s in dups["states"])), BRIEF_NUMS=BRIEF_NUMS, BRIEF_OVERSIZE=BRIEF_OVERSIZE, BRIEF_ASTC=BRIEF_ASTC, AUDIT_SOURCES=AUDIT_SOURCES, ITEM_HIST=ITEM_HIST, A26_ITEMS=A26_ITEMS, OFFENDERS=OFFENDERS, FAMILY_TABLE=FAMILY_TABLE,
           STATE_TABLE=STATE_TABLE, TOP_TABLE=TOP_TABLE, A26_ASTC=A26_ASTC, ASTC_STATS=ASTC_STATS, ASTC_N=str(hyb["n"]), ASTC_MB=n1(hyb["rgba_mb"], 0), HYBRID_STATES=HYBRID_STATES, A26_ZOOM=A26_ZOOM,
           OLD_INVENTORY=strip_lazy(sect("inventory", "atlases")), OLD_CLASSES=strip_lazy(sect("classes", "why")), OLD_WHY=strip_lazy(sect("why", "shaders")), OLD_SHADERS=strip_lazy(sh),
           OLD_OPTIMISE=strip_lazy(op), OLD_METHOD="<h3>Из первой версии</h3>" + me, METHOD_SOURCES=METHOD_SOURCES, METHOD_SHOTS=METHOD_SHOTS,
           PAGES_JSON=json.dumps(P, ensure_ascii=False, separators=(",", ":")), GROUPS_JSON=json.dumps(GROUPS, ensure_ascii=False))
for k, v in rep.items():
    assert "{{" + k + "}}" in out, k
    out = out.replace("{{" + k + "}}", v)
left = re.findall(r"\{\{[A-Z_0-9]+\}\}", out); assert not left, left
# the panel 4 px against 2 px figure of version 1 moves next to the audit's nine-slice note
out = out.replace("<h3>Самые заметные случаи</h3>", "<h3>Панели и плашки</h3><p>Панели 9-slice стоят ровно в той плотности, под которую нарисованы: во всех 849 состояниях 100 панелей — под 2 px на единицу, 28 — под 3, 98 — под 4. "
                  "Те, что под 3 и 4, можно упаковать под 2–2,3 без потери на экране.</p>" + strip_lazy(panel_fig) + "<h3>Самые заметные случаи</h3>", 1)
open(R + "/index.html", "w").write(out)
print("index.html", len(out) // 1024, "KB; pages", len(P), "; A26 shots:", A26)
