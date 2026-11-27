"""Pixel comparison of bench shots: python diff.py <dir> <prefix> a b [a b ...]. Writes <prefix>cmp-<a>--<b>.png (a | b | diff x8)."""
import sys
from PIL import Image, ImageChops
import numpy as np

d, prefix = sys.argv[1], sys.argv[2]
pairs = sys.argv[3:]
for i in range(0, len(pairs), 2):
    a, b = pairs[i], pairs[i + 1]
    A = Image.open(f"{d}/{prefix}{a}.png").convert("RGB")
    B = Image.open(f"{d}/{prefix}{b}.png").convert("RGB")
    D = np.abs(np.asarray(A).astype(np.int16) - np.asarray(B).astype(np.int16)).max(axis=2)
    print(f"{a} vs {b}: mean {D.mean():.2f} levels, p99 {np.percentile(D, 99):.0f}, max {D.max()}, over 4 levels {100 * (D > 4).mean():.2f} %, over 16 {100 * (D > 16).mean():.2f} %")
    diff = ImageChops.difference(A, B).point(lambda v: min(255, v * 8))
    out = Image.new("RGB", (A.width * 3 + 16, A.height), (20, 20, 20))
    out.paste(A, (0, 0)); out.paste(B, (A.width + 8, 0)); out.paste(diff, (A.width * 2 + 16, 0))
    out.save(f"{d}/{prefix}cmp-{a}--{b}.png")
