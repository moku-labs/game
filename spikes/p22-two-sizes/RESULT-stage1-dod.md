# Stage 1 DoD: two sizes in the pack, measured (engine cfdf3008)

## Setup

- Engine: `git archive cfdf3008` extracted to a scratch dir, `node_modules` symlinked to this
  worktree's, `bun run build` there (nothing was built or run in this worktree).
- Game: `memory_missing` rsynced to scratch (no node_modules, .git, dist*, coverage, .claude, .planning,
  .moku, tests, tools). `node_modules` = symlinks into the game's own, except `@moku-labs/game` → the
  scratch engine. The game repo was not touched.
- In the copy: `assets: { density: 3, layers: { shared: "ui" } }` in `config.ts`; all 8
  `board.family.*` bundles get
  `drawn: { "items/*-shadow.png": 100000, "items/*-shelf.png": 100000, "items/*-fly42.png": 100000, "items/*.png": [42, 128] }`.
- `bun <engine>/bin/moku-game.mjs pack --no-cache` in the copy: exit 0.
- Kept: `scratchpad/s1dod/manifest.json` (the packed one), `scratchpad/s1dod/pack.log.keep`. `dist/` deleted.

## (c) Summary line printed by the CLI

```
› wrote ".../game/dist/assets/manifest.json": 141 pages, 308 loose files, 13 fonts, 271 sounds, 69390 KB, shrunk 230 (−18.4 MB), large copies 230 (32.43 MB). cache: off.
```

## (a) Small bundles (without @large), page MB from manifest.json

| bundle | MB | pages | page px | files | `drawn: 42` files | S5 @42 |
|---|---|---|---|---|---|---|
| associations | 5.572 | 1 | 1176×1242 | 146 | 44 | 5.57 |
| childhood | 4.897 | 1 | 1131×1135 | 127 | 36 | 4.90 |
| echo | 4.872 | 1 | 1162×1099 | 141 | 42 | 4.87 |
| garden | 3.374 | 1 | 939×942 | 97 | 24 | 3.37 |
| roads | 4.166 | 1 | 1053×1037 | 112 | 30 | 4.17 |
| scents | 2.702 | 1 | 818×866 | 70 | 14 | 2.70 |
| taste | 2.706 | 1 | 880×806 | 70 | 20 | 2.71 |
| threads | 2.721 | 1 | 844×845 | 74 | 20 | 2.72 |
| **total** | **31.010** | 8 | | | 230 | 31.01 |

**PASS**: 31.010 MB ≤ 31.1 MB (same as S5 single drawn 42). No `#large` key in any small bundle.
Small entries carry `drawn: 42, drawnLarge: 128`.

## (b) `@large` bundles

| bundle | MB | pages | page px (manifest = webp header) | webp on disk | loose | `#large` keys | tier / release |
|---|---|---|---|---|---|---|---|
| associations@large | 5.964 | 1 | 1316×1188 | 343 KB | 0 | 44 | lazy / leave |
| childhood@large | 4.501 | 1 | 1065×1108 | 288 KB | 0 | 36 | lazy / leave |
| echo@large | 5.420 | 1 | 1184×1200 | 302 KB | 0 | 42 | lazy / leave |
| garden@large | 2.928 | 1 | 850×903 | 166 KB | 0 | 24 | lazy / leave |
| roads@large | 3.996 | 1 | 1023×1024 | 235 KB | 0 | 30 | lazy / leave |
| scents@large | 1.947 | 1 | 702×727 | 98 KB | 0 | 14 | lazy / leave |
| taste@large | 2.832 | 1 | 912×814 | 124 KB | 0 | 20 | lazy / leave |
| threads@large | 2.843 | 1 | 941×792 | 124 KB | 0 | 20 | lazy / leave |
| **total** | **30.431** *(sum)* | 8 | | | 0 | **230** | |

- Every file in each `@large` is a `#large` key (no other files), all with `drawn: 128`.
- 230 `#large` keys in the whole manifest = the 230 shrunk pictures.
- `@large` release is "leave" for all 8, also for taste and threads whose parent bundle sets no release
  (fact from the manifest; whether intended is not checked).
- The CLI's "large copies 230 (32.43 MB)" differs from the page sum 30.431 MB. *(Derived guess: the CLI
  counts per-file areas, like "shrunk −18.4 MB" does; not verified in code.)*

## (d) Same width/height check

230 of 230 `<k>#large` entries checked against `<k>`: 0 width/height mismatches, 0 missing small keys.
Example: `board.items.association-01` 192×192 (atlas frame 119×114 on the small page) and
`board.items.association-01#large` 192×192 (frame 179×172 on the @large page).

## Warnings / notes / errors

No errors. 148 `⚠` lines, none mention large or drawn:
- 24× `ignored ".../ASSETS.md": the scanner reads .png, .webp, .fnt, .mp3 and .m4a only.`
- 124× `the same file (...) is kept under N keys: ...` (existing duplicate keys across bundles, e.g.
  `"board.items.roads-02", "colleagues.tracks.items-roads-02"`). Full list in `pack.log.keep`.
