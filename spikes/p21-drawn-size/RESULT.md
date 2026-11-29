# P21 — a frame smaller than the size the texture answers (Pixi 8.22, no patch)

Question: does Pixi 8.22 draw a texture whose atlas frame has fewer pixels than its `orig`
(the size it answers), for a sprite, a nine-slice and a trimmed frame?

Answer: **yes, with no patch.** `orig` and `trim` stay in source pixels, `frame` is in atlas pixels.
Pixi takes the quad from `orig`/`trim` (`updateQuadBounds`) and the uvs from `frame`
(`Texture.updateUvs`); the nine-slice geometry and `TextureMatrix` use only ratios (`border / orig`,
`orig / trim`), so the frame's pixel size never enters the geometry.

## Run

`bun ./spikes/p21-drawn-size/index.html --port 3121`, then `?k=0.5` (atlas at half size), `?k=1`
(baseline: same atlas, no downscale), add `&gl` for WebGL. Mac, Chrome in the Claude browser pane,
2026-11-29. Each case is rendered twice (reference: the full source as its own texture; test: the
atlas frame), extracted alone and compared pixel by pixel (Δ in 0–255 per channel). The atlas page
is red around the frames, with the packer's 1 px extrude (F105), so a neighbour bleeding in shows.

## Measured (k = 0.5, WebGPU; WebGL gives the same or smaller Δ)

| Case | answered size / bounds | Δ mean / max | red bleed |
|---|---|---|---|
| sprite at the drawn size (scale 0.5) | equal | 0.00 / 0 | 0 |
| sprite at source size (×2 over the frame) | equal | 3.23 / 113 | 0 |
| sprite anchor 0.5, rotated 30°, w=180 | equal | 0.99 / 87 | 0 |
| nine-slice 400×120 at the drawn size | equal | 0.00 / 5 | 0 |
| nine-slice 400×120 at source size | equal | 2.22 / 255 | 0 |
| nine-slice squeezed 300×60 | equal | 1.94 / 255 | 0 |
| trimmed sprite at the drawn size | equal | 0.00 / 0 | 0 |
| trimmed sprite anchor 0.5, w=200 | equal | 1.53 / 255 (k=1: 0.48 / 255) | 0 |
| trimmed nine-slice | equal | 93 (k=1: 93 too) | 0 |

- Size, bounds, anchor and rotation are identical in every case, both renderers.
- At the drawn size the pixels are the same (Δ max 5). Drawn larger than the frame, the picture is
  softer: that is the expected cost of drawing a picture above its `drawn` size, not a Pixi fault.
- The trimmed nine-slice differs as much at k=1 as at 0.5, so it is not the downscale; and the
  packer never trims a nine-slice (`pack.ts`, "A nine-slice keeps its borders").

## What the engine must change (Pixi is fine; these are ours)

- `renderer/sync/textures.ts` `plainCrop`/`trimmedCrop` (`"cover"` sprites): the crop is in source
  pixels and is added to `frame.x/y` as if one source pixel were one atlas pixel. Needs the frame's
  scale (`frame.width / (trim ?? orig).width`).
- `frameFits` checks `offsetX + width <= origWidth` with the atlas width: the manifest needs the
  trim size in source pixels apart from the frame size in atlas pixels.
- `hollow.ts` (own nine-slice mesh) uses `texture.width` and `trim`, both source pixels — same
  arithmetic as Pixi, should hold; covered by a test in the build.

## A26 (Galaxy A26, Chrome, 2026-11-29, battery 27.4 °C, through the coordinator's queue)

- WebGL, k=0.5: the same as the Mac. At the drawn size Δmax 1 (sprite, trimmed sprite), 5 (nine-slice);
  upscaled ×2 mean 3.25; no bleed. k=1 baseline: 0 for sprites, 4–5 for nine-slices, trimmed
  nine-slice 93.6 as on the Mac (not the downscale).
- WebGPU, k=0.5: sizes and bounds equal in every case. The extract readback gave Δ 0 even for the
  trimmed nine-slice that differs by 93 on every other run, so readback on this phone's WebGPU is not
  a valid comparison; by eye on the screen the reference and the downscaled column look the same, the
  ×2 upscaled one slightly softer, as on the Mac.
