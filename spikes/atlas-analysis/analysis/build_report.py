"""Assembles the report: report/index.html plus report/sheets/*.webp and report/cmp/*.webp."""
import json, os, shutil, html, glob
from PIL import Image
S = os.path.dirname(os.path.abspath(__file__))
OUT = S + "/report"
os.makedirs(OUT + "/sheets", exist_ok=True)
os.makedirs(OUT + "/cmp", exist_ok=True)
T = json.load(open(S + "/tables.json"))
inv = json.load(open(S + "/inventory.json"))
near = json.load(open(S + "/near.json"))
exec(open(S + "/device_sections.py").read())  # SUMMARY, SHADERS, OPTIMISE, DEVICE_METHOD: html strings

for f in glob.glob(S + "/sheets2/*.webp"):
    shutil.copy(f, OUT + "/sheets/" + os.path.basename(f))

def n1(v): return f"{v:.1f}".replace(".", ",")
pages = {pid: (b, p) for b, v in inv.items() for pid, p in v["pages"].items()}
def fig(pid, text):
    b, p = pages[pid]
    f = pid.replace("/", "__") + ".webp"
    cap = f"<b><code>{pid}</code></b> · {p['w']}×{p['h']} px · {n1(p['mb'])} МБ в GPU (оценка) · {round(p['disk'] / 1024)} КБ на диске · {p['frames']} картинок · рамками занято {round(100 * p['frame_area'] / (p['w'] * p['h']))} %, непрозрачно {round(100 * p['alpha_cov'])} %"
    return f'<figure class="sheet"><img loading="lazy" src="sheets/{f}" alt="Страница атласа {pid}"><figcaption>{cap}<br>{text}</figcaption></figure>'

CURATED = [
    ("ui/main-0", "Общий UI, первая страница. Два больших серых квадрата слева вверху — «жемчужная» бумага с зерном (панели листов). Остальное — панели и плашки с тенью внутри картинки: видно, сколько места занимает прозрачное поле под тень. Справа столбик иконок — это арт."),
    ("ui/main-1", "Общий UI, вторая страница. Одна и та же скруглённая кнопка в бирюзовом, коралловом, кремовом и сером цвете и в четырёх высотах: каждая — отдельная картинка 9-slice с запечённой тенью."),
    ("ui/main-2", "Общий UI, третья страница: стеклянные диски и линзы, кольца-свечения, мелкие панели, внизу иконки. Конверты, глаз и монеты — арт."),
    ("board/main-0", "Поле: рамки выделения со свечением, капли и туман скрытой клетки, цветные диски ускорения, тени. Арта здесь почти нет."),
    ("board/fx-0", "Эффекты поля (страница <code>fx</code>): вспышки, лёд, пузыри, золотое свечение."),
    ("board.family.echo/main-0", "Семейство предметов «echo». На каждый предмет пять картинок: цветной арт 192 px, его серая копия того же размера, силуэт-тень 106 px и две маленькие тени (на полке 41 px и в полёте 31 px, они внизу)."),
    ("board.rewards.chests/main-0", "Сундуки и подарки: тот же набор «арт + тени»."),
    ("album/main-0", "Альбом: жемчужные панели, рамки, ленты, значки. Почти всё нарисовано скриптом по макету."),
    ("album.thumbs.01/main-0", "Миниатюры одного набора альбома: 9 карточек, страница заполнена на 98 %."),
    ("colleagues/main-0", "Коллеги: три листа лучей (одни и те же лучи в трёх размерах и тонах), пилюли одной формы в разных цветах, справа — миниатюры мест (арт)."),
    ("offers/main-0", "Предложения: праздничные панели, ленты, лучи."),
    ("visitors/main-0", "Посетители: бюсты (арт) и пузыри, блики, арки."),
    ("ui.kit/main-0", "Набор сессии: сфера, клетка, подарок — крупные картинки."),
    ("ui.memory/main-0", "Экран памяти: дымка плашек (заменила живое размытие фона), тени страниц."),
    ("ep05.pages/main-0", "Страницы материалов дела, эпизод 5: пять картинок по 1000×750 на странице 2006×1704."),
    ("ep04.memory.hall/main-0", "Слои одного воспоминания: предметы, вспышки, затемнения."),
    ("pass/main-0", "Пропуск: ячейки одной формы в разных состояниях и цветах."),
    ("ladder/main-0", "Лестница: аватары (арт) и стеклянные детали."),
]
curated = "".join(fig(p, t) for p, t in CURATED)
rest = "".join(fig(pid, "") for pid in sorted(pages, key=lambda k: -pages[k][1]["mb"]) if pid not in dict(CURATED))

rows = []
KN = {"size": "другой размер", "colour": "другой цвет", "same": "почти то же"}
for g in near[:28]:
    kinds = ", ".join(KN[k] for k in ("size", "colour", "same") if g["kinds"].get(k))
    keys = ", ".join(f"<code>{k}</code>" for k in g["keys"][:4]) + (f" и ещё {len(g['keys']) - 4}" if len(g["keys"]) > 4 else "")
    rows.append(f"<tr><td>{keys}</td><td class=n>{len(g['keys'])}</td><td>{kinds}</td><td class=n>{n1(g['mb'])}</td></tr>")
NEAR = "<table><thead><tr><th>Группа похожих картинок</th><th class=n>Штук</th><th>Чем отличаются</th><th class=n>МБ на всю группу</th></tr></thead><tbody>" + "".join(rows) + "</tbody></table>"

ct, cc = T["class_totals"], T["class_counts"]
allmb = sum(ct.values())
def share(g): return f"{round(100 * ct[g] / allmb)} %"
LEGEND = '<p class="legend"><span><i class="b-art"></i>арт</span><span><i class="b-panel"></i>панели и детали UI, нарисованные скриптом</span><span><i class="b-light"></i>свет, дымка, блики, размытые копии</span><span><i class="b-shadow"></i>тени</span><span><i class="b-dull"></i>серые копии</span><span><i class="b-dup"></i>точные дубли</span></p>'

PAGE = f"""<title>Графика игры: атласы и запечённое</title>
<meta name="claude:viewport-fit-sides" content="cover">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Manrope:wght@500;700;800&family=Inter:wght@400;500;600&family=JetBrains+Mono:wght@400;500&display=swap">
<style>
/* Layout: one reading column of 72ch; tables and atlas pictures break out to a wider 1180px track. */
:root {{
  --bg: #f5f7f6; --surface: #ffffff; --fg: #17201f; --muted: #5b6866; --line: #d9e0de; --accent: #1f6f70; --accent-soft: #e2efee;
  --fact: #0f6b4f; --fact-bg: #dff3ea; --est: #8a5a00; --est-bg: #fbeed2; --warn: #a23b2a;
  --c-art: #2f9e5b; --c-panel: #c79a08; --c-light: #e07a2c; --c-shadow: #7c62d6; --c-dull: #3b82d6; --c-dup: #d6468e;
  --display: "Manrope", "Inter", system-ui, sans-serif; --body: "Inter", system-ui, -apple-system, "Segoe UI", sans-serif; --mono: "JetBrains Mono", ui-monospace, "SF Mono", Menlo, monospace;
}}
@media (prefers-color-scheme: dark) {{ :root:not([data-theme="light"]) {{
  --bg: #0f1514; --surface: #17201f; --fg: #e6eceb; --muted: #9aa8a5; --line: #2a3634; --accent: #5cc4c0; --accent-soft: #17302f;
  --fact: #6fd6ae; --fact-bg: #123327; --est: #f0c36a; --est-bg: #3a2c0c; --warn: #f08a76;
  --c-art: #4ade80; --c-panel: #facc15; --c-light: #fb923c; --c-shadow: #a78bfa; --c-dull: #60a5fa; --c-dup: #f472b6; color-scheme: dark }} }}
:root[data-theme="dark"] {{
  --bg: #0f1514; --surface: #17201f; --fg: #e6eceb; --muted: #9aa8a5; --line: #2a3634; --accent: #5cc4c0; --accent-soft: #17302f;
  --fact: #6fd6ae; --fact-bg: #123327; --est: #f0c36a; --est-bg: #3a2c0c; --warn: #f08a76;
  --c-art: #4ade80; --c-panel: #facc15; --c-light: #fb923c; --c-shadow: #a78bfa; --c-dull: #60a5fa; --c-dup: #f472b6; color-scheme: dark }}
body {{ background: var(--bg); color: var(--fg); font: 400 16px/1.6 var(--body); padding-left: max(16px, env(safe-area-inset-left, 0px)); padding-right: max(16px, env(safe-area-inset-right, 0px)); padding-block: 32px 80px; }}
main {{ max-width: 1180px; margin: 0 auto; display: flex; flex-direction: column; gap: 20px; }}
main > * {{ min-width: 0; }}
h1, h2, h3 {{ font-family: var(--display); text-wrap: balance; line-height: 1.2; margin: 0; }}
h1 {{ font-size: clamp(28px, 4.5vw, 42px); font-weight: 800; letter-spacing: -0.02em; }}
h2 {{ font-size: 26px; font-weight: 800; margin-top: 36px; padding-top: 24px; border-top: 2px solid var(--fg); }}
h3 {{ font-size: 18px; font-weight: 700; margin-top: 14px; }}
p, ul, ol {{ max-width: 76ch; margin: 0; }}
li {{ margin: 4px 0; }}
.lede {{ font-size: 18px; color: var(--muted); max-width: 70ch; }}
code {{ font: 500 0.86em var(--mono); background: var(--accent-soft); padding: 1px 5px; border-radius: 4px; overflow-wrap: anywhere; }}
.fact, .est {{ font: 600 11px/1 var(--body); letter-spacing: 0.04em; text-transform: uppercase; padding: 3px 6px; border-radius: 4px; white-space: nowrap; vertical-align: 1px; }}
.fact {{ color: var(--fact); background: var(--fact-bg); }} .est {{ color: var(--est); background: var(--est-bg); }}
.tw {{ overflow-x: auto; border: 1px solid var(--line); border-radius: 10px; background: var(--surface); }}
table {{ border-collapse: collapse; width: 100%; font-size: 14px; line-height: 1.4; font-variant-numeric: tabular-nums; }}
th, td {{ padding: 8px 12px; text-align: left; vertical-align: top; border-bottom: 1px solid var(--line); }}
th {{ font: 600 12px/1.3 var(--body); color: var(--muted); letter-spacing: 0.02em; background: var(--bg); position: sticky; top: 0; }}
td.n, th.n {{ text-align: right; white-space: nowrap; }}
tr.total td {{ font-weight: 600; border-top: 2px solid var(--fg); border-bottom: 0; }}
tbody tr:last-child td {{ border-bottom: 0; }}
.answers {{ display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 14px; }}
.answers > div {{ background: var(--surface); border: 1px solid var(--line); border-left: 4px solid var(--accent); border-radius: 10px; padding: 16px 18px; display: flex; flex-direction: column; gap: 8px; min-width: 0; }}
.answers h3 {{ margin: 0; font-size: 16px; }}
.answers p {{ font-size: 15px; }}
.nums {{ display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; }}
.nums div {{ border-top: 3px solid var(--accent); padding-top: 8px; }}
.nums b {{ display: block; font: 800 28px/1.1 var(--display); letter-spacing: -0.02em; }}
.nums span {{ font-size: 13px; color: var(--muted); }}
.bar {{ display: flex; width: 160px; height: 12px; border-radius: 3px; overflow: hidden; background: var(--line); }}
.bar i, .legend i {{ display: block; height: 100%; }}
.b-art {{ background: var(--c-art); }} .b-panel {{ background: var(--c-panel); }} .b-light {{ background: var(--c-light); }} .b-shadow {{ background: var(--c-shadow); }} .b-dull {{ background: var(--c-dull); }} .b-dup {{ background: var(--c-dup); }}
.legend {{ display: flex; flex-wrap: wrap; gap: 6px 18px; font-size: 13px; color: var(--muted); max-width: none; }}
.legend span {{ display: inline-flex; align-items: center; gap: 6px; }}
.legend i {{ width: 14px; height: 14px; border-radius: 3px; }}
.sheets {{ display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 360px), 1fr)); gap: 16px; }}
.sheet {{ margin: 0; background: var(--surface); border: 1px solid var(--line); border-radius: 10px; overflow: hidden; display: flex; flex-direction: column; min-width: 0; }}
.sheet img {{ display: block; width: 100%; height: auto; background: #2c2f36; cursor: zoom-in; }}
.sheet figcaption {{ padding: 10px 12px; font-size: 13px; line-height: 1.45; color: var(--muted); }}
.sheet figcaption b {{ color: var(--fg); }}
.sheet.big {{ grid-column: 1 / -1; }} .sheet.big img {{ cursor: zoom-out; }}
.cmp {{ margin: 0; background: var(--surface); border: 1px solid var(--line); border-radius: 10px; overflow: hidden; }}
.cmp img {{ display: block; width: 100%; height: auto; }}
.cmp figcaption {{ padding: 10px 12px; font-size: 13px; color: var(--muted); }}
details {{ border: 1px solid var(--line); border-radius: 10px; background: var(--surface); }}
details > summary {{ cursor: pointer; padding: 12px 16px; font-weight: 600; }}
details > summary:focus-visible, .sheet img:focus-visible {{ outline: 2px solid var(--accent); outline-offset: 2px; }}
details > .in {{ padding: 0 16px 16px; display: flex; flex-direction: column; gap: 14px; }}
.note {{ border-left: 4px solid var(--est); background: var(--est-bg); padding: 12px 16px; border-radius: 0 10px 10px 0; max-width: 76ch; }}
nav {{ display: flex; flex-wrap: wrap; gap: 6px 16px; font-size: 14px; }}
nav a {{ color: var(--accent); text-decoration: none; border-bottom: 1px solid transparent; }} nav a:hover {{ border-bottom-color: var(--accent); }}
.verdict-yes {{ color: var(--fact); font-weight: 600; }} .verdict-no {{ color: var(--warn); font-weight: 600; }} .verdict-mid {{ color: var(--est); font-weight: 600; }}
</style>
<main>
<header style="display:flex;flex-direction:column;gap:12px">
<p style="font:600 12px var(--body);letter-spacing:.08em;text-transform:uppercase;color:var(--accent)">A Memory Missing · анализ 27 ноября 2026</p>
<h1>Графика игры: атласы и запечённое</h1>
<p class="lede">Что лежит в бандлах и атласах, что из этого арт, а что запечённый эффект, что можно вернуть шейдерам после F126 и где графика занимает больше памяти, чем нужно экрану.</p>
<p>Игра на коммите <code>44f643811</code>, движок 0.15.182. Метки в тексте: <span class="fact">A26</span> — число снято с телефона, <span class="est">оценка</span> — посчитано по файлам или по формуле «ширина × высота × 4 байта».</p>
<nav><a href="#short">Коротко</a><a href="#inventory">Опись</a><a href="#atlases">Как выглядят атласы</a><a href="#classes">Что арт, а что запечено</a><a href="#why">Почему запекли</a><a href="#shaders">Шейдеры вместо картинок</a><a href="#optimise">Что оптимизировать</a><a href="#method">Как считали</a></nav>
</header>

<h2 id="short">Коротко</h2>
{SUMMARY}

<h2 id="inventory">Опись: бандлы, атласы, отдельные картинки</h2>
<div class="nums">
<div><b>274</b><span>бандла</span></div>
<div><b>119</b><span>страниц атласов, все WebP</span></div>
<div><b>271</b><span>отдельная картинка вне атласа</span></div>
<div><b>2841</b><span>картинка всего</span></div>
<div><b>62 МБ</b><span>на диске: 48 картинки, 9 звук, 5 шрифты и манифест</span></div>
<div><b>1575 МБ</b><span>в GPU, если загрузить всё сразу <span class="est">оценка</span></span></div>
</div>
<p>Всё сразу игра не грузит: движок держит не больше 250 МБ и выгружает давно не нужные бандлы. Поэтому важна не общая сумма, а то, что лежит в памяти на конкретном экране (таблица ниже).</p>
<h3>Как движок пакует</h3>
<ul>
<li>Атлас собирается отдельно для каждого бандла. Картинка, нужная двум бандлам, пакуется дважды.</li>
<li>Страница не больше 2048×2048 и не обязана быть квадратной или степенью двойки: она ровно по размеру содержимого. Между картинками 2 px, край каждой повторён на 1 px.</li>
<li>Прозрачные поля обрезаются. Исключение — картинки 9-slice: их не обрезают, поэтому поле под запечённую тень остаётся в атласе.</li>
<li>Вне атласа остаются: картинки со стороной больше 1018 px (122 штуки), картинки с мипами (135 карточек альбома) и картинки, которые в своей группе одни (14 штук).</li>
<li>Страницы сохраняются как WebP с потерями, качество 80. Шрифты — PNG без потерь. Сжатых форматов для GPU (ASTC, ETC2, KTX2) в сборке нет: каждая картинка занимает в GPU 4 байта на пиксель.</li>
<li>На страницу <code>fx</code> попадают файлы из папки <code>fx</code>, всё остальное идёт на <code>main</code>.</li>
</ul>
<h3>Семейства бандлов</h3>
<p>«Занято рамками» — какая доля страницы отдана картинкам. «Непрозрачно» — какая доля пикселей страницы не пустая. МБ в GPU здесь <span class="est">оценка</span> по формуле.</p>
<div class="tw">{T['families']}</div>
<h3>Когда грузится и когда выгружается</h3>
<p>Из 266 бандлов, которые можно выгрузить, 16 уходят сами при выходе с экрана, 29 игра выгружает вручную, а 221 уходит только тогда, когда кончается бюджет 250 МБ.</p>
<div class="tw">{T['loading']}</div>
<h3>Что лежит в памяти на главных экранах</h3>
<p>Это минимум, который движок не может выгрузить, пока экран открыт: постоянные бандлы плюс то, что называет сцена. Только картинки, без шрифтов и звука. <span class="est">оценка</span></p>
<div class="tw">{T['states']}</div>
<p>На телефоне цифры выше минимума: дома через 10 секунд после запуска загружено 249,8 из 250 МБ, а в GPU из них 127 МБ <span class="fact">A26, 23.11</span>. Движок заранее подгружает поле, ежедневное окно, предложения, цели, витрину и коллег, хотя дом их не рисует.</p>
<details><summary>Все бандлы по одному</summary><div class="in"><div class="tw">{T['bundles']}</div></div></details>
<h3>Отдельные большие картинки</h3>
<p>Вне атласов лежит {T['loose_total'][0]} картинок на {n1(T['loose_total'][1])} МБ (не считая карточек альбома). Холст на A26 — 768×1664 px. Панорамы воспоминаний шире экрана, потому что их прокручивают, так что здесь размер оправдан сценой.</p>
<div class="tw">{T['loose']}</div>

<h2 id="atlases">Как выглядят атласы</h2>
<p>Цвет рамки показывает класс картинки. Нажмите на лист, чтобы развернуть его во всю ширину.</p>
{LEGEND}
<div class="sheets">{curated}</div>
<details><summary>Остальные страницы атласов ({len(pages) - len(CURATED)})</summary><div class="in"><div class="sheets">{rest}</div></div></details>

<h2 id="classes">Что арт, а что запечено</h2>
<p>Класс каждой картинки взят из заметок самой игры (<code>ASSETS.md</code> в каждой папке ассетов): там записано, пришла картинка от художника или её нарисовал скрипт по числам макета. Для 474 картинок без заметки класс определён по имени и по самим пикселям.</p>
<div class="nums">
<div><b>{n1(ct['art'])} МБ</b><span>арт: {cc['art']} картинок, {share('art')}</span></div>
<div><b>{n1(ct['panel'] + ct['light'] + ct['shadow'] + ct['dull'])} МБ</b><span>запечённые эффекты и поверхности: {cc['panel'] + cc['light'] + cc['shadow'] + cc['dull']} картинок, {round(100 * (ct['panel'] + ct['light'] + ct['shadow'] + ct['dull']) / allmb)} %</span></div>
<div><b>{n1(ct['dup'])} МБ</b><span>точные дубли: {cc['dup']} картинки, {share('dup')}</span></div>
</div>
<p>По числу картинок запечённого больше половины (1504 из 2841), по памяти — 13 %: это много мелких теней и панелей. Арт занимает три четверти памяти, и почти весь он в эпизодах и в альбоме. Все МБ в этом разделе <span class="est">оценка</span>.</p>
{LEGEND}
<div class="tw">{T['classes']}</div>
<h3>Виды запечённого</h3>
<div class="tw">{T['subtypes']}</div>
<h3>Точные дубли</h3>
<p>{T['dup'][0]} картинки совпадают с другой пиксель в пиксель, на диске это 7,4 МБ. Почти все — копии из эпизода 1 в эпизодах 2–6: палата, портреты Миры и Артура, туман растворения. Одновременно загружен один эпизод, так что память они не удваивают, только размер установки. Исключения, которые лежат в памяти дважды всегда: два лица Миры (<code>ui.portraits</code> и каждый <code>epNN</code>, 3,0 МБ) и предметы в <code>colleagues.tracks</code>, которые повторяют предметы поля (3,8 МБ).</p>
<h3>Почти-дубли: та же форма в другом цвете или размере</h3>
<p>Поиск по форме (контур совпадает, отличается цвет или размер) нашёл {len(near)} групп, в них {sum(len(g['keys']) for g in near)} картинок. Это грубая <span class="est">оценка</span>: в список попадают и законные пары, например две разные сцены с одним кадром. Самые крупные группы:</p>
<div class="tw">{NEAR}</div>
<p>Что здесь видно: одна скруглённая кнопка существует в 11 вариантах цвета и высоты; пять пакетов альбома и четыре подарка отличаются только цветом; лицо персонажа хранится дважды, 512×768 для диалога и 768×1152 для портрета; у страницы дела три размера одной картинки.</p>

<h2 id="why">Почему запекли: история</h2>
<p>Запекали четырьмя волнами. У трёх есть замер на телефоне, четвёртая — самая большая — шла по правилу, без замера каждого случая.</p>
<div class="tw"><table><thead><tr><th>Что запекли</th><th>Что это заменило</th><th>Когда</th><th>Причина и число</th><th>Чем подтверждено</th></tr></thead><tbody>
<tr><td>Серые копии предметов и кнопок, 122 картинки</td><td>Фильтр <code>ColorMatrix</code> (насыщенность)</td><td>12.10</td><td>«Поле в покое: 5 проходов → 1. Магазин: 17 → 11»</td><td>Стенд игры; телефон в записи не назван</td></tr>
<tr><td>Стекло слотов событий <code>ui.lens.*</code></td><td>Живое размытие фона под стеклом</td><td>19.10</td><td>12 проходов и худший кадр 41,7 мс против 4 проходов и 8,5–16,7 мс</td><td><span class="fact">A26</span></td></tr>
<tr><td>Дымка панелей <code>ui.panels.frost-haze-*</code>, плашек памяти, листов</td><td>Фильтры матового стекла на сцене</td><td>19–20.10</td><td>Экран памяти: 6 проходов → 1, кадров дольше 20 мс 6–11 → 0–1. Открытие листа: 11–13 проходов → 1. Первый кадр заставки: 175–217 → 75–84 мс. В покое под листом выигрыша не было</td><td><span class="fact">A26</span></td></tr>
<tr><td>Слои воспоминаний: размытые копии, туман, виньетки, свечения</td><td>Живое размытие, маски и дрейфующий туман</td><td>21–26.10</td><td>Экран просил 11–12 млн пикселей за кадр при посильных телефону 4–7. Снижение разрешения с 2 до 1 уменьшало время GPU с 19,9–22,7 до 9 мс</td><td><span class="fact">A26</span>, экран целиком</td></tr>
<tr><td>Тени предметов поля <code>-shadow</code> (258) и значок молнии с обводкой</td><td>Фильтр силуэта игры и <code>Outline</code> движка</td><td>30.10</td><td>Вход на поле: 71 проход, GPU 21,6 мс, худший кадр 54 мс → 3 прохода, 11,2 мс, 25 мс</td><td><span class="fact">A26</span>, до F126</td></tr>
<tr><td>Тени на полке, в полёте и в попапе: <code>-shelf</code>, <code>-fly42</code>, <code>-drop</code> (403)</td><td>Фильтр <code>Blur</code> на тёмной копии</td><td>30.10</td><td>Своего числа нет: запекли «по классу», вместе с тенями поля</td><td>Не мерили</td></tr>
<tr><td>Фон листа дела, тень шеврона, серые кнопки</td><td><code>Blur</code>, фильтр тени, <code>ColorMatrix</code></td><td>30.10</td><td>Своего числа нет</td><td>Не мерили</td></tr>
<tr><td>Все поверхности из макета: градиенты, внутренние и внешние тени, ободки, свечения, лучи (около 45 скриптов)</td><td>Живого кода в игре не было: это CSS макета</td><td>с 20.10 по сегодня</td><td>Правило: «движок заливает одним цветом, градиент и тень блока рисовать не умеет»</td><td>Не мерили</td></tr>
</tbody></table></div>
<h3>Что из этого названо компромиссом в самих записях</h3>
<ul>
<li>14 октября владелец: «я бы предпочёл шейдер и кеш… даёт больше гибкости». Запекать тень шеврона руками тогда отказались, через две недели её всё же запекли.</li>
<li>30 октября: игра обходится без фильтров, пока в движке не сделана большая задача по фильтрам (F126).</li>
<li>В запросе к движку записано: вернётся ли заменённый случай от картинки к фильтру — отдельная задача, решается после замера обоих.</li>
<li>Скрипт дымки <code>tools/prep/frost.ts</code> в запросе F40 назван «своим хаком»: он повторяет математику шейдера движка на процессоре и расходится с ним.</li>
<li>Картинка стекла совпадает с живым стеклом только над неподвижным известным фоном. В остальных местах это дымка вместо размытой сцены; Аня приняла, что плитки «чуть белее».</li>
<li>Картинки загрузочного экрана и вырезанные по контуру пакеты альбома записаны как временные: движок не умеет снимок уходящей сцены и обрезку по многоугольнику.</li>
</ul>

<h2 id="shaders">Шейдеры вместо картинок</h2>
{SHADERS}

<h2 id="optimise">Что оптимизировать</h2>
{OPTIMISE}

<h2 id="method">Как считали и чего не меряли</h2>
<ul>
<li>Опись — по собранной игре <code>dist/web/manifest.json</code> и файлам страниц. Заполнение страницы посчитано по самим пикселям.</li>
<li>МБ в GPU в описи — формула «ширина × высота × 4 байта», с мипами на треть больше. Это <span class="est">оценка</span>.</li>
<li>Классы — по заметкам игры <code>ASSETS.md</code> (2367 картинок) и по имени с пикселями (474). Спорные случаи возможны на границе «арт или поверхность».</li>
<li>История — по журналам git обоих репозиториев и папкам <code>.planning</code>. Полные выписки с путями и строками лежат в заметках сессий: <code>atlas-analysis-baked-history.md</code> и <code>atlas-analysis-load-map.md</code>.</li>
{DEVICE_METHOD}
<li>Код стенда и сценарий захода: ветка <code>moku/assets-atlas-analysis-79b82d</code> движка, папка <code>spikes/atlas-analysis</code>. В игру и в основную ветку движка ничего не внесено.</li>
</ul>
</main>
<script>
document.querySelectorAll(".sheet img").forEach(img => {{
  img.tabIndex = 0;
  const toggle = () => {{ const f = img.closest(".sheet"); f.classList.toggle("big"); if (f.classList.contains("big")) f.scrollIntoView({{ block: "nearest" }}); }};
  img.addEventListener("click", toggle);
  img.addEventListener("keydown", e => {{ if (e.key === "Enter" || e.key === " ") {{ e.preventDefault(); toggle(); }} }});
}});
</script>
"""
open(OUT + "/index.html", "w").write(PAGE)
print(len(PAGE), len(os.listdir(OUT + "/sheets")), sum(os.path.getsize(OUT + "/sheets/" + f) for f in os.listdir(OUT + "/sheets")) / 1e6)
