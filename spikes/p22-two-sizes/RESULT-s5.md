# s5 — board item bundles packed for 42 vs 128 units (measured)

## Setup

- Game copy: `memory_missing` rsynced to the scratch dir (no node_modules, .git, dist*, coverage,
  .claude, .planning, .moku, tests, tools). `node_modules` = symlinks into the game's own, except
  `@moku-labs/game` → symlink to this engine worktree (dist built 2026-11-30 08:04, newer than src).
  Pack run as `bun <engine>/bin/moku-game.mjs pack --no-cache` in the copy. The game repo was not touched.
- **Density: the game's `config.ts` sets none** (`assets: { layers: { shared: "ui" } }`), so runs b–e
  add `density: 3` (the default asked for).
- `drawn` added to all 8 `board.family.*` bundles, first match wins:
  `{ "items/*-shadow.png": 100000, "items/*-shelf.png": 100000, "items/*-fly42.png": 100000, "items/*.png": N }`
  — the bakes stay at source size; `items/*.png` takes the 115 base **and the 115 `-dull`** pictures
  (both 192×192). The log says "shrunk 230" for N = 42 and 56. `parts/` and `generators/` are not touched.

## Result (decoded MB = page `mb` from the packed manifest.json; every bundle is 1 page in every run)

| bundle | baseline (no density) | D3, no drawn | @42 | @56 | @128 |
|---|---|---|---|---|---|
| associations | 8.70 | 8.70 | 5.57 | 7.48 | 8.70 |
| childhood | 7.34 | 7.34 | 4.90 | 6.17 | 7.34 |
| echo | 7.61 | 7.61 | 4.87 | 6.35 | 7.61 |
| garden | 4.96 | 4.96 | 3.37 | 4.16 | 4.96 |
| roads | 5.96 | 5.96 | 4.17 | 5.41 | 5.96 |
| scents | 3.69 | 3.69 | 2.70 | 3.37 | 3.69 |
| taste | 3.86 | 3.86 | 2.71 | 3.53 | 3.86 |
| threads | 4.00 | 4.00 | 2.72 | 3.46 | 4.00 |
| **total (8 pages)** | **46.12** | **46.12** | **31.01** | **39.94** | **46.12** |
| on disk, 8 bundle dirs | 2912 KB | 2912 KB | 2252 KB | 2736 KB | 2912 KB |

Whole pack summary: @42 "shrunk 230 (−18.4 MB)", @56 "−7.59 MB", @128 nothing shrunk.
The −18.4 MB of the summary counts per-file areas; the pages fall by 15.1 MB (46.12 → 31.01).

## One item (base picture, `board.items.association-01`, source 192×192)

| | @42 (D3 → 126 px) | @128 (= source) |
|---|---|---|
| target size | 126×126 | 192×192 |
| atlas frame after trim (this item) | 119×114 | 179×172 |
| decoded, untrimmed RGBA | 0.061 MB | 0.141 MB |
| decoded, mean trimmed frame over 115 items | 0.048 MB | 0.109 MB |
| base + its `-dull` (mean trimmed) | 0.096 MB | 0.217 MB |

On disk per picture: not separable inside a webp page. Mean = (2912 − 2252) KB / 230 shrunk pictures
≈ 2.9 KB saved per picture *(an average, not a per-file measure)*.

## What the "large" copy is

At D = 3, 128 units wants 384 px > 192 px, so s = 2 → clamped to 1: **the large copy of an item is
the 192-px source itself**; the @128 run is byte-identical in size to the baseline. With
`SHRINK_AT = 0.95` any drawn above 192 × 0.95 / 3 ≈ 60.8 units keeps the source, so the 72/96/100
draws (pass, visitors) also get the source; 56 shrinks (s = 0.875).

## Against the estimate

- Estimate "193 pictures, 27.1 MB → 6.8 MB at 96 px": not what the bundles hold. The 8 family pages
  are 46.1 MB (items, -dull, bakes, parts, generators). The 230 item pictures (base + dull) are 25.0 MB
  of trimmed frame area at source and 11.0 MB at 42. Measured page saving at 42: **15.1 MB (−33 %)**.
- "+0.6 MB per item while its window is open": the measured cost of one item at source size is
  **0.11 MB decoded** (0.22 MB with its -dull) over the 0.05 MB (0.10) small copy.
  Extra for the large copy = ~0.06 MB per base picture, ~0.12 MB with the dull. *(Assumes the window
  loads base + dull; guess.)*
