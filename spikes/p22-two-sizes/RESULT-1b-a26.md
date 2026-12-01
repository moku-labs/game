# PR 1b on the A26: item window open with the `@large` page (engine e96e3574)

Date 2026-12-01 00:48–00:52 CET. Phone Galaxy A26 (R5CY32V0J9M), Chrome 158.0.8127.42, renderer **webgpu**
(`app.renderer.name`, type 2), resolution 2, viewport 384×693, dpr 2.8125. Battery 309–311 (tenths °C) at
every pass (limit 335).

## Build (new build only)

- Engine: `git archive e96e3574` → `<scratch>/d1b/engine-e96`, node_modules → this worktree's, `bun run build` ok.
- Game copy `<scratch>/d1b/game` (same changes as RESULT-1b-demo.md: density 3, `[42,128]` drawn, item window
  names `<family>@large`), `@moku-labs/game` → `engine-e96`, `keys` + `build` exit 0:
  151 pages, large copies 230 (32.43 MB); `dist/web` 828 files, 79569 KB. Log `<scratch>/d1b/build-e96.log`.
- Served `dist/web` with `bunx serve -l 5391` (old server from the 80d085a4 run stopped first).

## Method

- Fresh Chrome tab (`am start … -d http://localhost:5391/`, CDP target 535). Recorder injected with
  `Page.addScriptToEvaluateOnNewDocument` (rAF timestamps, capture-phase `pointerdown` `timeStamp`,
  PerformanceObserver `resource` for URLs with `@large`, plus `__PIXI_APP_INIT__` hook to read the renderer).
  The existing save's `state.player` was replaced with the board-demo scenario player (rng kept), then
  `Page.reload({ignoreCache:true})`. `@large` entries before measuring: none.
- Real taps only (`adb shell input tap`, coordinates from screencaps): ward → board button (896,2065) → item
  "Accordion book Lv 4" (782,1597) → (i) (778,1969) = measured tap. Close: × (931,610), 2.5 s wait, then the
  next measured (i) tap. **All six opens are the same item** (Accordion book Lv 4, family
  `board.family.associations`).
- Frame duration = next rAF timestamp − this one. "Landing frame" = first rAF frame starting after the
  `@large` responseEnd; its duration is the pass criterion (≤ 25 ms).

## Results

All times ms, relative to the pointerdown `timeStamp`.

| open | tap→first frame | first frame dur | `@large` request start → responseEnd | transfer | landing frame start | **landing frame dur** | longest frame in 1.5 s (at) | frames > 25 ms |
|---|---|---|---|---|---|---|---|---|
| 1 cold | 4.8 | 8.3 | 17.6 → 44.0 | 351620 B (network) | 96.5 | **16.7** | 66.7 (frame starting +29.8) | 1 |
| 2 | 5.0 | 16.7 | 21.3 → 51.4 | 300 B (revalidated) | 63.3 | **16.7** | 41.6 (2nd frame, +21.7) | 1 |
| 3 | 0.6 | 8.4 | 11.5 → 18.8 | 300 B | 42.3 | **16.7** | 33.3 (2nd frame, +9.0) | 1 |
| 4 | 11.6 | 33.4 | 9.8 → 18.1 | 300 B | 45.0 | **16.7** | 33.4 (1st frame, +11.6) | 1 |
| 5 | 1.0 | 8.4 | 10.6 → 21.1 | 300 B | 42.7 | **16.7** | 33.3 (2nd frame, +9.4) | 1 |
| 6 | 1.1 | 8.2 | 11.5 → 19.6 | 300 B | 42.7 | **16.7** | 33.4 (2nd frame, +9.3) | 1 |

- Landing frame ≤ 25 ms: **PASS in all 6 opens** (16.7 each).
- Every other frame in each 1.5 s window: 16.6–16.8 (88–90 frames per window); exactly one long frame per open,
  and it falls **before** the `@large` response, in the first two frames after the tap (open 1: 66.7, re-opens:
  33.3–41.6).
- The `@large` page (`board.family.associations@large/main-0-4d4554aedb.webp`) is requested again on **every**
  open: it is not kept after the window closes. Re-opens get it from the HTTP cache with revalidation (300 B
  transfer), responseEnd +18–51 ms.
- Full frame lists: `<scratch>/cdp` run output (not saved separately); screencaps `open1..6.png`, `closed.png`
  in `<scratch>/cdp` (`<scratch>` = `/private/tmp/claude-501/-Users-hannakucherenko-projects-moku-game--claude-worktrees-f241-warm-enter-4d26ba/9e732a49-bf2c-4f7d-953c-92ea5e91d482/scratchpad`).

## Window visible at the first frame

Not measurable with screencap: `adb exec-out screencap` finished ~0.95–1.1 s after the tap command (Mac clock),
so each screencap shows the state ~1 s after the tap. All six screencaps show the window open with the four
tiles; `closed.png` shows the board after a close. Whether the window was on screen in the first frame after
the tap is **not measured**.

## Memory

- `performance.memory` (JS heap only): used 19.3 MB / total 29.4 MB after the six opens; 18 MB at each open.
- Pixi `renderer.texture.managedTextures.length` after the runs: 64.
- GPU texture memory: **not measured**.

## Phone cleanup

Tab 535 closed (`/json/close/535`, no 5391 tab left), `reverse --remove tcp:5391`, `forward --remove tcp:9444`,
both lists empty, my wake loop stopped, server on 5391 stopped. Another session's wake loop (900 s) was left
running untouched.
