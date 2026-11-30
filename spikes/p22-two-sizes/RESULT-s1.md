# P22 S1 — swapping the small copy for the large one mid-animation (Pixi 8.22, no patch)

Question: when a sprite that grows takes the large copy in the middle of the growth, does anything jump
(size, bounds, anchor) and does the result equal a sprite that had the large copy from the start? What does
it cost to bring a large page in?

Run: `bun ./spikes/p22-two-sizes/s1/index.html --port 3122` (`.claude/launch.json` entry `p22-s1`), `?gl`
for WebGL. Mac, Chrome in the Claude browser pane, 2026-11-30. Both copies answer `orig` 384×384; the small
frame is 126 px (42 units × 3), the large 384 px, each on its own page with a red border (bleed shows).

## Measured (Mac)

| | WebGPU | WebGL |
|---|---|---|
| Bounds and scale, swapped at frame 8 of 24 vs large from the start, worst diff per frame | 0 | 0 |
| Pixels after the swap vs a fresh large sprite | Δ 0 / max 0 | Δ 0 / max 0 |
| Small copy drawn at 128 units vs large (what shows until a late copy arrives) | Δ mean 4.48 / max 192 | same |
| Page 512 px, webp 20 KB: decode / upload + first draw | 2.3 / 2.8 ms | 2.4 / 2.2 ms |
| Page 1024 px, 38 KB | 4.9 / 3.2 ms | 5.0 / 3.3 ms |
| Page 2048 px, 78 KB | 12.6 / 4.7 ms | 12.5 / 7.8 ms |

(Decode is `createImageBitmap` off the main thread's frame; "upload + first draw" is to the end of a
one-pixel readback. Synthetic picture, so the webp is smaller than real art; time is by pixels.)

Harness note: sprites that sat on the stage read back differently from fresh ones even without a swap
(a readback quirk), so (2) compares sprites that never sat on the stage.

## Measured (A26, Chrome through tcp:9444, 2026-11-30, 28.1 °C, two passes each, median of 5 per pass)

| | WebGPU | WebGL |
|---|---|---|
| Bounds and scale, swap mid-tween | 0 | 0 |
| Pixels after the swap vs large from the start | readback not valid on this phone's WebGPU (as P21) | Δ 0 / max 0 |
| Small copy at 128 units vs large | — | Δ mean 4.96 / max 139 |
| Page 512 px: decode / upload + first draw | 5.3–5.6 / 10.0–10.1 ms | 5.0–5.3 / 3.2–3.3 ms |
| Page 1024 px | 10.2–10.4 / 13.2–14.4 ms | 10.1–10.3 / 5.3–5.6 ms |
| Page 2048 px | 26.0–26.2 / 33.3–34.3 ms | 25.7–29.7 / 11.9–31.8 ms |

On the A26 a 1024 px large page costs ~14 ms of upload + first draw on WebGPU on the frame it lands: close to
a whole 16.7 ms frame. Decode (`createImageBitmap`) runs off that frame. So a large page landing during the
window's grow can cost one visible frame drop; 2048 px pages cost two frames. The plan must land the upload
through the engine's upload queue (`sync/upload.ts`) and keep large pages ≤ 1024 px, or measure the
window open with real pages.

## Answer

- A swap between two copies with the same `orig` changes nothing but the pixels: no jump in size, bounds or
  anchor, frame by frame, both renderers. After the swap the picture is exactly the large one.
- Until a late large copy arrives the window shows the small copy upscaled ×3: visibly softer (mean 4.5/255,
  edges up to 192). Sharpening is a one-frame change of pixels only.
- On the Mac a 1024 px page costs ~5 ms to decode plus ~3 ms to upload and draw. The upload lands on a frame:
  if it happens during the window's 380 ms grow it costs that frame a few ms on the Mac — **the A26 number is
  the open question** (needs the phone through the coordinator; the engine's `sync/upload.ts` queue spreads
  uploads, to check in the plan).
- Engine consequence: the renderer may set the large copy at any frame (also mid-animation) without
  touching layout, hit boxes or the anchor, as long as both copies answer the same `orig` — the packer must
  keep that invariant (a check in `checkPacked`).
