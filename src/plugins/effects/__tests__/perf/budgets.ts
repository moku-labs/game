/**
 * @file effects plugin — the heap budgets of the perf tests, in bytes per frame step, measured on Node 24.21
 * (`bun run test:perf`). Each line says what the step measured before its fix (change 2026-10-18-cheap-idle-tick,
 * items E1 and E2) and what it holds now; a line above 0 names its reason.
 */

/** The bytes per call the `alloc` helper itself tolerates (its own test of an empty function): every case adds it. */
export const NOISE = 1;

/** Bytes per frame step each fixture may keep allocated. */
export const BUDGET = {
  // E1: 12 filtered views, nothing changed. Before: 4 610 B (every view synced every frame: entry pairs of the views
  // map, a `for…of` iterator over each frozen uniform list, a sort per view, the budget walk). Now 0: no view syncs.
  filtersIdle: 0,
  // E1: one `Glow` strength tweened on one of 12 filtered views, the tween's own write subtracted. Before: 4 698 B. Now
  // 0: one view syncs, its uniforms walked by index. Also the budget of the `Flash`, `Wave` and `Pixelate` tweens of
  // the effect set. `Pixelate`'s `size` measured 32 (16 when its case ran alone): V8 kept the stored `size` as a raw
  // double, and each of the sync's two reads of it by the uniform's name (the compare, the write) handed back a new box.
  // Now 0, by the tagged fields of `tagNumbers` (instance.ts).
  filtersTween: 0,
  // Change 2026-10-18-memory-render, M4: the `Alpha` of one of 12 filtered views touches 1 in every other step, the
  // fade's own write subtracted; its filter stays on (it is switched off only after `CALM_AFTER` syncs at 1). Before:
  // 16 B (the alpha `numberOf` handed back and the keyed copy of the fields the setters were given each boxed a
  // fraction). Now 0: an `Alpha` reads and copies its two fields by name.
  filtersFadeCrossing: 0,
  // M4: the same `Alpha` rests at 1 for `CALM_AFTER` steps, its view synced again each step, then its filter is
  // switched off, and a fraction switches it on again: the union of the view judged twice a round. New.
  filtersFadeResting: 0,
  // M4: an `Alpha` at resolution 0.5 fading between two fractions: its resolution is not written again. New.
  filtersFadeHalf: 0,
  // Change 2026-10-18-memory-render, B1: the apply of a backdrop without inputs in a drawn frame: `sampleBack`'s scale
  // and clamp compared with the back Pixi copied, then the body drawn. New.
  backdropApply: 0,
  // B1: the apply of a backdrop whose chain starts from back: three places drawn from the back into pooled textures,
  // the last one bound, the body drawn, the textures given back. Before the fix: 152 B, for any filter with inputs
  // (the list of taken textures cut with `length = 0` gave up its store, and the next apply grew a new one). Now 0.
  backdropChainApply: 0,
  // B1: the `spread` of a backdrop tweened, the tween's own write subtracted: its view synced, its slot compared (a
  // backdrop's chains are read for what the slot says it blurs). Was 16: V8 kept the stored `spread` as a raw double,
  // and the sync's read of it by the uniform's name handed back a new box. Now 0: an instance moves the number fields
  // of its stored value and of its uniform group to V8's tagged form once, as it is built (`tagNumbers`, instance.ts).
  backdropTween: 0,
  // Change 2026-11-05-f126-s3-bloom: the chain of `Bloom` alone, called as a tween calls it, its radius stepping between
  // the two ladders. New. 0: it answers one of two arrays made once, their threshold and sigma written in place.
  bloomChain: 0,
  // The same change: the `strength` of a `Bloom` tweened on one of 12 filtered views, the tween's own write subtracted.
  // Any uniform write marks its chain stale (`writeFilter`), so the sync runs the engine's `evaluate` again in every
  // frame. Before: 2 920 B on Node 24.21 over a window of 10 000 steps: its `entries()` walks and their `[index, item]` pairs (the inputs, the checked steps, the placed steps), `Object.keys`
  // of each step's uniforms and the `for…of` iterators over frozen lists in `stepProblem`, and the `{ place, built }`
  // `placeFor` answers per step, each step's `scale` boxed by `Reflect.get`. Now 32, over the usual window: index loops,
  // a `for…in` over the step's own keys, the scale read plainly, the place answered alone (a rebuild seen as a new place
  // in its slot), the places past the steps cut by index. The 32 B left are V8's: the down step's `threshold` (0.7),
  // read by a uniform's name from step objects of more than one shape, comes back boxed (16 B) at both of its reads,
  // the check and the compare-on-write. A chain whose uniforms hold whole numbers measures 0. Measured again on the
  // two-step chain (`BloomDown`, `BloomBlur`): 32. Its `reach` is written as a whole number: made as `1 / (4 × scale)`,
  // a double, it came back boxed at both reads too, 64. Measured again with its quad handed over, its input named
  // (change 2026-11-06-f126-s4-quad-chain): 32. The names are made once with the quad; the renderer holds the chain,
  // whose answer did not change, but this sync still evaluates it, and the 32 B are that walk's.
  // F126 stage 5 review: now 0. A step's numbers are tagged when its place is built (`placeFor`, instance.ts), so the
  // threshold's two reads by name hand it as it is.
  filtersBloomTween: 0,
  // F126 stage 5 review, B2: the `radius` of a `Bloom` or the `blur` of a `Frost` tweened on one of 12 filtered views,
  // the tween's own write subtracted, with and without the key a window over a Source asks. Each frame changes the
  // chain's steps (its sigma). Before the fix every such frame folded the steps into the key through an array of
  // strings, `String()` of each number, `[...vector].join` and a `join(";")`, in every game. Now the key is folded only
  // when a reader asks for it, once per version, from numbers, the id hashed once per place, into a 30-bit integer every
  // call hands back unboxed; the sync runs the chains at the resolutions the state holds, none handed to a call (a
  // fraction passed is boxed: 32 B a frame on a canvas of a fractional resolution); `Frost`'s chain reads its scales by
  // index (a scale read off a ladder through `??` was boxed, 32 B); a step's numbers are tagged when its place is built,
  // so the engine's reads by name hand them as they are. Measured 16 (48 and 96 on the way). Not measured apart, read
  // from the code: the chain writes a new sigma every frame into a field that is tagged now, and a fraction stored in a
  // tagged field is a new number, as the tween's own write is (subtracted here); before the tag the field was a double
  // and the engine's two reads of it by name boxed it, 32.
  filtersChainTween: 16,
  // E2: three local-space emitters following a still host, their streams held. Before: 890 B (a root pose and its
  // chain per emitter, the container's `Transform` written every frame, `[...orphans]`, the count's iterators, the
  // frame's delta boxed into each step call). Now 0: nothing is written for a still host.
  particlesStill: 0,
  // E2: the same three streams emitting. Before: 897 B. Now 0: a birth draws from a random source whose state is a
  // typed cell and whose step hands nothing back; a particle's colour is read from a baked table, not returned by a call.
  particlesEmitting: 0,
  // F304: three streams of `rotate: "flight"` with a `size` range emitting: one more Float32Array read and multiply per
  // particle, one `atan2` and one compare for a flight. New.
  particlesFlight: 0,
  // F303: three world-space orphans flying after their hosts left. Before: the walk copied the orphan set every frame
  // (`[...orphans]`). Now 0: a `forEach` with a module-level callback.
  particlesOrphans: 0,
  // F310: `holds` of the companion: a walk of the instances and orphans by module-level callbacks. New.
  particlesHold: 0,
  // F-EMITTER-PLACE-ONCE: three held streams hung under a board root after their start, each container checking its
  // top's `Layer` and `Order` every frame: a chain walk and four reads, writes only on a difference. New.
  particlesPlaced: 0,
  // Change 2026-11-22-f126-s4-transitions: the renderer writes the uniforms of a transition body by name every frame
  // (`progress`, `radius`, ...), a changing double, into the real `UniformGroup` `effects` hands over. Before the fix: 16 B
  // a frame and member (the group built by `createWarmFilter` holds tagged number fields, after `tagNumbers`, and every write
  // of a new double boxed it). Now 0: `createTransitionBody` moves the fields to double form (`transition.ts`).
  transitionBodyWrite: 0,
  // The same group read back by name, as Pixi's upload reads it, after those writes, through the upload's own template (`v = uv.progress`). 0. Keyed reads of a double field box, 16 B each:
  // nobody reads the handed group by a name known only at run time.
  transitionBodyRead: 0
} as const;
