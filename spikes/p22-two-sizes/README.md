# P22 — two sizes of one picture (spikes before the plan)

Change 2026-11-30-two-sizes. Throwaway measurements; results in RESULT.md.

- S1 swap: a sprite swaps a small copy for a large copy (same `orig`) mid-tween in Pixi 8 — bounds, pixels, load time of a large page.
- S2 rest pose at build: is the end pose (`restOf`) known when a view is built inside an enter motion.
- S3 two textures of one key: internal `key#large` keys against the budget (`used`, unload), `checkPacked`, invalidate fallback.
- S4 cost of the pick: rest-pose walk per view, time and bytes.
- S5 memory: board family bundles packed at drawn 42 and drawn 128 (manifest MB, Mac).
