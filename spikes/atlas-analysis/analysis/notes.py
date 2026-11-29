"""Parse every ASSETS.md of the game's main checkout: key -> section, description. Writes notes.json."""
import json, os, re, glob
G = "/Users/hannakucherenko/projects/memory_missing"
OUT = os.path.dirname(os.path.abspath(__file__))
files = [G + "/shared/assets/ASSETS.md"] + glob.glob(G + "/features/*/assets/ASSETS.md") + glob.glob(G + "/features/episodes/*/assets/ASSETS.md")
notes = {}
sections = {}
for p in files:
    h2 = h3 = ""
    header = []
    for line in open(p):
        line = line.rstrip("\n")
        if line.startswith("## "):
            h2, h3, header = line[3:].strip(), "", []
            continue
        if line.startswith("### "):
            h3, header = line[4:].strip(), []
            continue
        if not line.startswith("|"):
            if line.strip() == "": pass
            continue
        cells = [c.strip() for c in line.strip().strip("|").split("|")]
        if not header:
            header = cells; continue
        if set(cells[0]) <= set("-: "):
            continue
        mkey = re.match(r"`([^`]+)`", cells[0])
        if not mkey:
            continue
        key = mkey.group(1)
        sec = h2 + (" / " + h3 if h3 else "")
        notes[key] = {"file": os.path.relpath(p, G), "section": sec, "header": header, "cells": cells[1:], "text": " | ".join(cells[1:])}
        sections[sec] = sections.get(sec, 0) + 1
json.dump(notes, open(OUT + "/notes.json", "w"))
print(len(notes))
for s, n in sorted(sections.items(), key=lambda kv: -kv[1]):
    print(n, s[:110])
