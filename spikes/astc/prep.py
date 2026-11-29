"""Phone data for the ASTC pass: look crops (gradients and alpha) as PNG + ASTC 4x4 + ASTC 8x8, and two whole pictures
for the load timing (WebP q80 as the packer writes it, ASTC 4x4). Writes <out>/look.json and <out>/load.json.

Usage: python prep.py <game-root> <enc-binary> <out-dir>
"""
import json, os, sys, io, base64, subprocess
import numpy as np
from PIL import Image

game, enc, out = sys.argv[1:4]
os.makedirs(out, exist_ok=True)
b64 = lambda data: base64.b64encode(data).decode()


def astc(img, block):
    """Premultiplied, flipped (ImageIO writes rows bottom-up) -> ASTC bytes without the 16-byte header."""
    a = np.asarray(img.convert("RGBA")).astype(np.float32)
    a[:, :, :3] = a[:, :, :3] * a[:, :, 3:4] / 255
    p = f"{out}/tmp.png"
    Image.fromarray(np.round(a).astype(np.uint8)[::-1], "RGBA").save(p)
    subprocess.run([enc, p, f"{out}/tmp.astc", str(block)], capture_output=True, check=True)
    data = open(f"{out}/tmp.astc", "rb").read()[16:]
    os.remove(p); os.remove(f"{out}/tmp.astc")
    return data


def crop(path, box):
    return Image.open(f"{game}/{path}").convert("RGBA").crop(box)


def synth_glow():
    y, x = np.mgrid[0:256, 0:256]
    r = np.sqrt((x - 127.5) ** 2 + (y - 127.5) ** 2) / 128
    a = np.clip(1 - r, 0, 1) ** 2
    px = np.zeros((256, 256, 4), np.uint8)
    px[:, :, 0], px[:, :, 1], px[:, :, 2] = 255, 236, 190
    px[:, :, 3] = np.round(a * 255)
    return Image.fromarray(px, "RGBA")


def synth_sky():
    t = np.linspace(0, 1, 256)[:, None]
    top, bottom = np.array([58, 90, 138]), np.array([84, 112, 156])
    rgb = np.round(top + (bottom - top) * t[:, :, None] * np.ones((1, 256, 1)))
    px = np.concatenate([rgb, np.full((256, 256, 1), 255)], axis=2).astype(np.uint8)
    return Image.fromarray(px, "RGBA")


CROPS = [
    ("sky-synthetic", "плавный градиент неба (синтетика, 26 уровней на 256 px)", synth_sky()),
    ("glow-synthetic", "мягкое свечение с прозрачностью (синтетика)", synth_glow()),
    ("hall-sky", "панорама зала, эпизод 1: верх", crop("features/episodes/ep01/assets/memory/hall.webp", (896, 0, 1152, 256))),
    ("hall-fog", "туман зала с прозрачностью", crop("features/episodes/ep01/assets/memory/hall-fog.webp", (384, 128, 640, 384))),
    ("bolt-blur", "размытая основа молнии", crop("features/episodes/ep01/assets/memory/bolt-base-blur.png", (384, 128, 640, 384))),
    ("mira-edge", "портрет Миры: край волос над прозрачным", crop("shared/assets/portraits/mira-confident.webp", (0, 64, 256, 320))),
    ("hint-glow", "свечение подсказки", crop("features/quests/assets/hint-glow.png", (52, 52, 308, 308))),
    ("pyramid-glow", "свечение пирамиды", crop("features/board/assets/pyramids/glow.png", (12, 12, 268, 268))),
]
look = []
for id_, what, img in CROPS:
    f = io.BytesIO(); img.save(f, "PNG"); img.save(f"{out}/src-{id_}.png")
    look.append(dict(id=id_, what=what, w=256, h=256, png=b64(f.getvalue()), astc4=b64(astc(img, 4)), astc8=b64(astc(img, 8))))
json.dump(look, open(f"{out}/look.json", "w"))

load = []
for id_, path in (("hall-2048x1024", "features/episodes/ep01/assets/memory/hall.webp"), ("mira-512x768", "shared/assets/portraits/mira-confident.webp")):
    img = Image.open(f"{game}/{path}").convert("RGBA")
    f = io.BytesIO(); img.save(f, "WEBP", quality=80, alpha_quality=80, method=6)
    load.append(dict(id=id_, w=img.width, h=img.height, webp=b64(f.getvalue()), astc4=b64(astc(img, 4))))
    print(id_, len(f.getvalue()))
json.dump(load, open(f"{out}/load.json", "w"))
print("look", len(look))
