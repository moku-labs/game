"""ASTC on the five sample crops: bytes on disk (raw, gzip), bytes on the GPU, and the error against the RGBA original."""
import json, os, gzip, io, subprocess
import numpy as np
from PIL import Image
S = os.path.dirname(os.path.abspath(__file__)); A = S + "/astc"; L = S + "/look"
out = []
for id_ in ("album", "portrait", "pano", "items", "ui"):
    src = Image.open(f"{L}/src-{id_}.png").convert("RGBA"); a = np.asarray(src).astype(np.float64)
    pa = a[:, :, :3] * a[:, :, 3:4] / 255
    f = io.BytesIO(); src.save(f, "WEBP", quality=80, alpha_quality=80, method=6); webp = len(f.getvalue())
    row = dict(id=id_, rgba_gpu=256 * 256 * 4, webp=webp)
    for block in (4, 8):
        p = f"{A}/{id_}-{block}.astc"; raw = open(p, "rb").read()
        subprocess.run(["sips", "-s", "format", "png", p, "--out", f"{A}/{id_}-{block}.dec.png"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        b = np.asarray(Image.open(f"{A}/{id_}-{block}.dec.png").convert("RGBA")).astype(np.float64)
        # the file was written from a premultiplied, flipped picture; sips reads it back flipped once more
        best = None
        for cand in (b, b[::-1]):
            mse = ((np.concatenate([pa, a[:, :, 3:4]], axis=2) - cand) ** 2).mean()
            if best is None or mse < best[0]: best = (mse, cand)
        mse, dec = best; d = np.abs(np.concatenate([pa, a[:, :, 3:4]], axis=2) - dec)
        row[f"astc{block}"] = dict(gpu=len(raw) - 16, gz=len(gzip.compress(raw, 9)), psnr=round(10 * np.log10(255 * 255 / mse), 1), mean=round(d.mean(), 2), over16=round(100 * (d.max(axis=2) > 16).mean(), 2), max=int(d.max()))
    out.append(row); print(row)
json.dump(out, open(S + "/astcstats.json", "w"))
