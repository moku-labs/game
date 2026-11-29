"""Disk cost of ASTC for the large-art set (the hybrid rule of atlas-analysis/v3/hybrid.py).

For every picture: the source file, the raw ASTC size by block (4x4, 6x6, 8x8, computed from the size), and,
for real encodes by ImageIO (enc.swift: 4x4 and 8x8 only), the bytes after deflate -9 (what an APK zip does) and
zstd -19 (what KTX2 supercompression does). Also the same at the size the pack-drawn-size lane would pack
(`need3.0`: drawn size at 3.0 px a unit). Writes disk.json.

Usage: python disk.py <waste.json> <game-root> <enc-binary> <work-dir> [limit]
"""
import json, os, re, sys, gzip, subprocess, math
from PIL import Image
import numpy as np

waste, game, enc, work = sys.argv[1:5]
limit = int(sys.argv[5]) if len(sys.argv) > 5 else 10 ** 9
os.makedirs(work, exist_ok=True)
UI = re.compile(r"^(ui|ui\.kit|board|progression|progression\.hud|shop|goals|offers|pass|pass\..*|ladder|ladder\..*|storage|casefile|quests|colleagues|colleagues\.entry|colleagues\.tracks|colleagues\.header|vitrine|visitors|album|album\.dim|album\.header.*|splash|puzzles|puzzles\.windows|puzzles\.g\d+|board\.(rewards|family|boostWindow|pyramidChoice).*)$")


def raw(w, h, b):
    """Bytes of one ASTC level: 16 bytes a block. raw(2048, 2048, 4) == 4194304"""
    return math.ceil(w / b) * math.ceil(h / b) * 16


def zstd(path):
    """Bytes after zstd -19 of a file."""
    return len(subprocess.run(["zstd", "-19", "-c", "-q", path], capture_output=True, check=True).stdout)


def encode(img, name, block):
    """Premultiplied, flipped (ImageIO writes rows bottom-up) PNG -> .astc; returns the path."""
    a = np.asarray(img.convert("RGBA")).astype(np.float32)
    a[:, :, :3] = a[:, :, :3] * a[:, :, 3:4] / 255
    png = f"{work}/{name}.pm.png"
    Image.fromarray(np.round(a).astype(np.uint8)[::-1], "RGBA").save(png)
    out = f"{work}/{name}-{block}.astc"
    subprocess.run([enc, png, out, str(block)], capture_output=True, check=True)
    os.remove(png)
    return out


rows = []
for e in json.load(open(waste)):
    if not (e["cls"] == "art" and min(e["w"], e["h"]) >= 256 and not UI.match(e["bundle"])):
        continue
    if len(rows) >= limit:
        break
    src = f"{game}/{e['path']}"
    img = Image.open(src)
    w, h = img.size
    r = dict(key=e["key"], bundle=e["bundle"], w=w, h=h, mips=e["mips"], src=os.path.getsize(src),
             rgba=w * h * 4, raw4=raw(w, h, 4), raw6=raw(w, h, 6), raw8=raw(w, h, 8))
    for block in (4, 8):
        p = encode(img, "full", block)
        r[f"def{block}"] = len(gzip.compress(open(p, "rb").read(), 9))
        r[f"zst{block}"] = zstd(p)
        os.remove(p)
    nw, nh = e.get("need3.0") or [w, h]
    nw, nh = min(nw, w), min(nh, h)
    r["nw"], r["nh"] = nw, nh
    if (nw, nh) != (w, h):
        small = img.convert("RGBA").resize((nw, nh), Image.LANCZOS)
    else:
        small = img
    p = encode(small, "small", 4)
    r["s_raw4"] = raw(nw, nh, 4)
    r["s_def4"] = len(gzip.compress(open(p, "rb").read(), 9))
    r["s_zst4"] = zstd(p)
    r["s_raw6"] = raw(nw, nh, 6)
    r["s_raw8"] = raw(nw, nh, 8)
    os.remove(p)
    rows.append(r)
    print(len(rows), e["key"], w, h, r["src"], r["def4"], r["zst4"], flush=True)

json.dump(rows, open(f"{work}/disk.json", "w"))
