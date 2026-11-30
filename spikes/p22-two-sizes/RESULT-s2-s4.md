# P22 two sizes — S2, S3, S4 results

Measured 2026-11-30 on the Mac (Node 24 for perf, Bun for the rest). Config: `spikes/p22-two-sizes/vitest.config.ts`
(reuses the repo aliases; the repo config is unchanged).

## S2 — rest pose at build

**Question.** When the renderer builds a view, are the end pose and the end size known, for ui and for projection
views with a tween, through the parent chain?

**How.** `s2/rest-at-build.test.tsx`, `bun --bun vitest run -c spikes/p22-two-sizes/vitest.config.ts --project spike spikes/p22-two-sizes/s2`.
Real `screen` plugins on the fake page. The hook is the texture provider: its first call for a key happens inside
`createView` → `writeVisual` → `writeSprite` → `resolveTexture` (views.ts:1723, :634). Setup: a ui panel whose enter
hook sets scale 0.92 and runs `toRest`, holding `inner` → `image` 56 u. Projection pieces: (a) the enter sets 0.3
and runs `toRest`, the rest is 1; (b) `view()` gives 0.3 and the enter tweens to 1. Both are in the scene (built aside)
and in a second projection that appears at a commit.

**Measured at build:**

| view | frame | ECS scale (view → ancestors) | restOf scale | rest Sprite |
|---|---|---|---|---|
| ui image | 9 (tap) | 1 → 1 → **0.92** (panel) → 1 | 1 → 1 → 1 → 1 | 56×56 |
| scene piece a/b | 1 (build aside, `isBuilding` true) | 1 / 0.3 | 1 / 0.3 | 128×128 |
| late piece a | 13 | **0.337** (a tween step ran before the build) | 1 | 128×128 |
| late piece b | 13 | 0.337 | **0.3** | 128×128 |

After the motions: late b ends at **0.3**, not at 1. The world logs `world:view-corrected` (motions.ts:814): a tween
to a value that is not the rest is put back to the rest. The scene-built pieces play no enter at all (scale stays 1
and 0.3 for 40 frames).

**Answer.** (a) ui: yes. Every link of the chain has `restOf(Transform)` at build. The image has `restOf(Sprite)`
56×56 while the panel's ECS scale is 0.92. (b) projection views: yes. `restOf` is what `view()` returned, and that is
the pose the view ends in. A tween to some other value is corrected back to it, so no end value lives only in the
anim driver. ECS cannot be used: at build it already holds the first tween step (0.337).

A "rest longer side" can read: per link `restOf(Transform) ?? ecs.get(Transform)`, then for the view
`restOf(Sprite) ?? ecs.get(Sprite)` width/height, or the texture `orig` when the box is 0. Not measured:
- a board item parented to a ui slot;
- a plain entity whose scale a game system writes with `world.set` (it has no rest, so the pick reads its ECS value,
  possibly mid-animation).

`entityOf` answers nothing during a scene build aside. `entitiesOf` answers.

## S3 — two textures of one key, today's code, data only

**How.** `s3/two-textures.test.ts`, the same command with `s3`. The pure functions were called directly. Runtime:
world + renderer (fake Pixi) + assets (fake io that makes FakeTexture) + flow, with a budget of 1 MB. Bundle sizes:
`b` 0.4 MB (`k`, frame 42), `b@large` 0.5 MB (`k#large`, frame 128), and `c` 0.5 MB as a filler.

**(A) separator `k` / `k#large`, measured:**
1. `parseManifest` accepts `b@large`, page id `b@large/main-0` and the key `k#large`.
2. `indexKeys`: k→b, k#large→b@large. `keysOf`: b=[k], b@large=[k#large].
3. `checkPacked(scan, A)` trips twice: `the key "k#large" is in the pack but not in the scan` (pack.ts:932), and
   `the frame of "k#large" is 256×256, its source 0×0` (pack.ts:857). There is no scanned source for that key.
4. Drawing works: the view of `k` draws the 42 frame and the view of `k#large` the 128 frame.
   `used([k])` = true, `used([k#large])` = false while only `k` is drawn.
5. Budget, only `k` drawn: loading `c` unloads `b@large` (reason budget, keys [k#large]). With `k#large` drawn, nothing
   is unloaded and `b@large` stays.
6. Release leave (`b@large` with release leave, its feature off the stack, one edge to a rest): with only `k` drawn it
   is unloaded (reason leave). With `k#large` drawn it is kept.
7. `assets.unload("b@large")` → the event keys are [k#large]. The view shows the placeholder (WHITE) for a frame. The
   miss reloads `b@large` (reason request), and the view draws the 128 frame again.
8. `emitKeys(packed A)` would list `"k#large"` in AssetKey and `"b@large"` in BundleKey. But `emitKeys` runs on the
   **scan** manifest (scan.ts:1501), so a bundle that only the packer makes never reaches `generated/assets.ts`.

**(N) naive, the same `k` in both bundles, measured:**
- `indexKeys`: k→**b@large**. The later bundle in sorted order wins (manifest.ts:464), so the small copy is never
  served: the view draws the 128 frame.
- `checkPacked`: `the key "k" landed 2 times, not once` (pack.ts:933).
- `keysOf` lists `k` in both bundles, so `used()` is true for both. The budget unloads neither while `k` is drawn.
- Unloading `b@large` invalidates `k`. The view asks again, `b@large` reloads (request), and the budget then evicts `c`.
- Unloading `b` invalidates `k` too, but the view keeps the 128 frame.

**Bundle names with `@`, measured:**
- `readSpec` refuses a declared `board@large`: the name must be the feature or start with `feature.` (scan.ts:661).
  `board.big@large` passes, and BundleKey prints it as a plain string literal.
- i18n companions compare bundle names exactly. `bundleOfKey` splits *string keys* on the first dot
  (i18n/bundles.ts:80). Read, not run: a `b@large` load or unload is not coupled and returns without touching `b`'s
  strings (bundles.ts:158, :228).
- Scene `bundles()` accepts any string. Read, not run: a scene naming `b` does not hold `b@large`, which is what lets it
  be evicted.

**Answer.** The separator works at runtime with no engine change. The budget, leave release, invalidate and re-resolve
are all correct. The naive form breaks the index, `checkPacked` and eviction. Engine changes needed:
- `checkPacked` (pack.ts:907-937) must accept a derived `<key>#large` in `<bundle>@large`, checked against the scan
  entry of `<key>`.
- The packer must make `@large` bundles itself. A user-declared `x@large` is refused by scan.ts:661, which is good:
  keep it reserved.
- The renderer must map `k` → `k#large` before it resolves (views.ts:634) and track `byKey` under the key it actually
  drew, so `used()` stays per copy.
- Guess, not proven: `retargetKey` (views.ts:631) and `trackKey` (views.ts:1777) need the drawn key, not
  `Sprite.texture`.

## S4 — cost of the pick

**How.** `s4/pick-fixture.ts` (the candidate `pick`), `s4/pick.perf.ts` (bytes, `bytesPerCall` from
perf/fixtures.ts, the same method as sprite.perf.ts) and `s4/pick.bench.ts`. Commands:
`node ./node_modules/vitest/vitest.mjs run -c spikes/p22-two-sizes/vitest.config.ts --project perf` and
`... bench --run ...`. One call is a board of 200 views under one chain. "rests" means every link has a rest Transform
and the view a rest Sprite; "no rests" means every link falls back to the ECS value.

| depth | rests: ns/view | no rests: ns/view | bytes/view (both) |
|---|---|---|---|
| 3 | 278 | 354 | 0.00 |
| 8 | 681 | 815 | 0.00 |
| 15 | 1322 | 1494 | 0.00 |

Board of 200 views: 56 µs (depth 3) to 299 µs (depth 15). For comparison, a sprite alpha-tween frame (sync pass plus
`writeSprite`) is 797 ns and 0.00 B, and a still pass is 488 ns. So `writeSprite` plus its change is about 309 ns, and
one pick costs about 0.9× (depth 3) to 4.8× (depth 15) of one `writeSprite`. This is Mac Node; the phone was not
measured.

**Allocation.** The steady pick is 0 B. A pick right after a `setRest` of the view costs **80 B**: `restOf` makes the
frozen copy again (`restValue`, rests.ts:222, through api.ts:296). `setRest` alone is 0 B. ui writes rests at every
layout, so a pick on a size change allocates 80 B per changed component.

**Answer.** The pick is cheap enough at appear and size change, about 0.1 µs per link. It must not run per frame. To get
to 0 B on a size change: read the kept record's fields without the frozen copy (a raw read beside `restOf` in
world/projection/api.ts:290-298), or pick from the value `setRest` was handed.
