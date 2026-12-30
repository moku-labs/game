/**
 * @file renderer — the allocation budgets of the perf files: bytes per call, one line per case, measured on Node 24.21
 * (`bun run test:perf`). Each line says what it measured before its fix and what it holds now; a line above 0 names
 * its reason.
 */
/** The bytes per call the `alloc` helper itself tolerates (its own test of an empty function): every case adds it. */
export const NOISE = 1;

/** Bytes per call each case may keep allocated. */
export const BUDGET = {
  // R5: before 17 B (the clock reading of `begin` and `end` handed to the window as a boxed double, `lastStart` and
  // `frameStart` tagged fields). Now 0: measured 0.4 B, all of it the window's close once a second while V8 has not
  // optimized it yet (about 160 B a close), under the 1 B the helper tolerates.
  monitorCommitSteady: 0,
  // R5: before 16 B. A late frame's annotation and its pending slot allocate nothing.
  monitorCommitLate: 0,
  // hp-8: the flow times edges and none came since the previous commit: one read of `flow.edgeTimes()`, one compare.
  // New.
  monitorCommitNoEdges: 0,
  // hp-8: two flow edges before the frame: their ms summed, the costliest node's path read from the intern map, the
  // second's sums and each edge's frame stored into typed arrays. The two writes into the flow's ring are in it. New.
  monitorCommitEdges: 0,
  // N1/N2: every section on and timed, one clock read a lap (a browser's clock may box its own answer). Before: the
  // steady line, 17 B. Now 0, the window's close as `monitorCommitSteady`.
  monitorSectionsOn: 0,
  // N1: every section off. New.
  monitorSectionsOff: 0,
  // N1: `monitor.sections()` answers its one frozen object. New.
  monitorSectionsRead: 0,
  // R4: before 608 B (an empty array per change list, an iterator per walk, closures). Now the still pass returns first.
  syncPassStill: 0,
  // R4: before 824 B (the tree check's set of an agent build copied every pass). Now made only when the tree changed.
  syncPassStillAgent: 0,
  // R4: before 936 B (two closures per changed entity, a try per closure). Now one visitor made once per list.
  syncPassMove: 0,
  // R4: a move reads nothing of the tree check of an agent build. New case.
  syncPassMoveAgent: 0,
  // R2: before 1 344 B (a layout, its stretch, anchor and box objects, the texture answer, the cover answer, the hit
  // box, and the alpha boxed into its call). Now written into the view and one scratch layout.
  spriteAlphaTween: 0,
  // F68: the same tween of a sprite blending `"add"`. New, measured 0 B: the blend is read as the string Pixi holds and
  // compared, never written while it stands.
  spriteBlendTween: 0,
  // F68: the same tween of a sprite whose blend is refused (`"multiply"`). New, measured 0 B: warned at the first sync,
  // then one set lookup a sync.
  spriteBlendRefused: 0,
  // Audit row 20: before 2 720 B (six mark sets grown again every frame and given a new table at every `clear()`).
  // Now the marks sit in dense lists stamped with the decision's number, emptied by a new number.
  demandMarks: 0,
  // The same with `onDemand`, every mark judged for the decision. Before 2 720 B.
  demandMarksOnDemand: 0,
  // F69: the dev missed-mark check of a skipped frame, 300 views, 5 stale listed writes. Before: a map of every view's
  // objects built per frame. Now the owner comes from sync's back references.
  demandMissedMarks: 0,
  // Q2: before 768 B (the filter table walked with entry arrays, a closure per view, every tree walked again). Now the
  // count is kept until a change moves `passesVersion`; a still read compares the filters' `enabled` and reads one number.
  renderPassesStill: 0,
  // Q2: before 128 B (the layer table walked with entry arrays for the HUD layer's name every step). Now the name is
  // kept with the layers.
  hudPartsStill: 0,
  // F147: new. The overlay step of a resting sheet with `hud: "under"` over a kept ward, the HUD layer held under its
  // dim. Before, any resting overlay cost 2 150 B a step (2 770 B with `"under"`, one node more in the same walks): the
  // frozen layer list walked with entry pairs and iterators, the range lists set to length 0 and pushed again, the set
  // of the entries cleared, the freeze rules' context objects and closure. Now 0 B: the lists are written in place, the
  // set is refilled only when the entries change, and the hold compares the holder, the HUD container and Pixi's
  // `parentRenderLayer`; nothing is attached, detached or added to a set while it stands.
  hudUnderStill: 0,
  // F147 follow-up: the overlay step of a resting shop with `hud: ["energy"]` that fades the gems part. Before: 120 B a
  // step, the tap set of the faded parts cleared and filled again every frame (V8 gives a set a new table at every
  // `clear()`). Now 0 B: the faded tops are listed in place and compared with the tap set; it is built again only when
  // they change.
  hudPartsFaded: 0,
  // F164: new. The overlay step of a resting suitcase with `hudInert: true` that keeps two HUD parts shown: `inertOf`
  // walks the overlay order and the stored key list with `includes`, no closure, no object, no string; the tap set is
  // built again only when its members change.
  hudPartsInert: 0,
  // F240: new, measured 0 B. The overlay step of a landed overlay whose `hudReturn` has three keys in `parts`: one
  // reference compared a step, the copy made only on a new value. Bench (`hud-return.bench.ts`, Node 24.21 on
  // macOS): 1.46 µs a step, beside 1.35 µs for the resting shop of `hudPartsFaded`.
  hudReturnStanding: 0,
  // F240: new, measured 0 B. A run in progress after its record is gone, three HUD parts held: the frame's delta added
  // in place, one indexed walk of the runs per part, the clock woken only in an idle frame that counted game time
  // (`hudReturnIdle`). Bench: 0.76 µs a
  // step; `stepParts` alone 0.68 µs with the run, 0.61 µs without one.
  hudReturnRunning: 0,
  // F240: new, measured 0 B. Three HUD parts after the run ended, its object back in the pool: one length read per
  // part. Bench: 0.70 µs a step.
  hudReturnEnded: 0,
  // F240 verify: new, measured 0 B. The value of `hudReturnStanding` written again before every step as a new
  // object with the same times (an inline literal): compared field by field with a `for…in` walk, the copy kept.
  // Before the compare: 744 B (a Map and its objects every step).
  hudReturnRewritten: 0,
  // F240 verify: new, measured 0 B. A run in its fade, record gone: three parts drawn at a new factor every
  // step, the view marked each time.
  hudReturnFading: 0,
  // F240 verify: new, measured 0 B. A run taken from the warm pool, one frame counted, ended again: the list
  // of runs cut with `pop`. Before: 192 B, of it 152 B from `length = 0` (the list's backing store dropped, the next
  // start made a new one) and 40 B from the `for…of` over `parts` in `endsOf` (now a `forEach`).
  hudReturnCycle: 0,
  // F240 verify 2: new, measured 0 B. The cycle of `hudReturnCycle` with every leave under reduced motion: the end
  // walked over the delays alone, its scratch on the overlay state (`OverlayState.endsWalk`, the callback's `this`).
  hudReturnCycleReduced: 0,
  // F240 verify: new, measured 0 B. The run of `hudReturnRunning` in frames the clock marks idle: the clock
  // woken at every step.
  hudReturnIdle: 0,
  // F245: new. A run in its fade with a motion: a named top `ease`, a tuple in the gems' key of `parts` and a
  // three-key walk with a curve per key. Every step eases three factors in a cell (a name through `easeCell`, the tuple
  // through its table), samples three poses from the flattened keys into the module scratch, and draws them on the
  // parts' tops through `applyHudPose`.
  hudReturnWalking: 0,
  // F245: new. The value of `hudReturnWalking` on a landed overlay, written again before every step as a new object
  // with the same curves and keys: compared field by field and key by key, the copy kept (no curve solved, no keys
  // flattened again).
  hudReturnWalkRewritten: 0,
  // A26 heap profile: before 22 400 B (a new SDF shader made at every layout of a text and dropped by Pixi: its bind
  // groups, its resource accessors, its uniform group); then 2 831 B with the text's own shader kept. S: the text gets
  // no shader at all; measured 2 767 B, all of it Pixi laying the label out again (its graphics context's
  // instructions and the layout), not the engine's: the glyph edge is measured only on a font change.
  sdfTextUpdate: 2800,
  // `rootPoseInto` for effects' E2: `rootPoseOf` made 600 B through the same chain of three.
  rootPoseInto: 0,
  // S: new. The SDF batcher's pack of a glyph quad: Pixi's `DefaultBatcher` loop and the distance. Pixi's own pack of
  // the same element measured 0 B.
  sdfPack: 0,
  // F286: the pack of a gradient label's glyph, whole or in pieces, and Pixi's update of a moving one: the plain pack,
  // then the colours written over it from numbers read back out of the buffer.
  sdfPackGradient: 0,
  // F286: the pack of a soft glyph, of one with a gradient too, and Pixi's update of a moving soft label: the plain pack,
  // then one number written over the distances, its edge width read back out of the buffer.
  sdfPackSoft: 0,
  // F-TEXT-OUTLINE: new. The pack of an outline glyph, of one with a gradient too: the plain pack, then one number
  // written over the distances, its edge width read back out of the buffer, as the soft one's.
  sdfPackOutline: 0,
  // F286: one piece of a cut glyph of a gradient label laid out again: the texture instruction Pixi builds a quad from,
  // its transform and its texture shared. Measured 128 B a piece; the retext of a gradient label no stop cuts measured
  // the 2 929 B of the plain one.
  sdfCutPiece: 128,
  // S: new. The routing of a label's glyph to the SDF batcher and Pixi's add. Pixi's own `addToBatch` measured 0 B.
  sdfAddToBatch: 0,
  // S: new. A pooled element named for the SDF batcher, sent back to Pixi's default one.
  sdfAddToBatchPooled: 0,
  // S: new. The draw of an SDF batch whose resolution did not move: two compares before Pixi's own.
  sdfDrawStill: 0,
  // F195: a new 12-glyph label made, built once and destroyed (window of 2000). Before 30 800 B: Pixi laid it out twice;
  // now one layout, 24 000 B. The label, its proxy graphics and context, its glyph instructions.
  // 27 000 leaves room for small Pixi changes and still fails the double layout.
  sdfFirstBuild: 27_000,
  // E4: before 2 352 B (the held answers cleared at every pass, `for…of` over Pixi's frozen filter lists, Pixi's `alpha`
  // boxed at every node of every walk). Now an answer stands while `passesVersion` does.
  unseenStill: 0,
  // E4: before 2 352 B, the same walks. Now every view walked again reads the engine's records and indexes the lists.
  unseenMoving: 0,
  // E5: before 3 441 B (`for…of` over each record's frozen slot list in the stack read, the blend check and the
  // refresh). Now a calm frame draws a kept record that owes nothing as it stands.
  keptFlushQuiet: 0,
  // E5: before 3 444 B, the same lists. Now walked by index.
  keptFlushStepped: 0,
  // F54: new. A kept view of alphas whose alpha changes every frame writes its quad's alpha and renders nothing; before,
  // a stage-3 pass into its filter output every frame. Measured 16 B a frame, all of it Pixi's `AlphaFilter.alpha`
  // setter the fixture calls as `effects` does (0 B without that write); the mark, the collect and the flush add nothing.
  keptFade: 16,
  // F120: new. A kept view whose own alpha changes every frame writes its quad's alpha and renders nothing; before, a
  // stage-1 retake every frame, then live. Pixi's `alpha` setters box each new double: the fixture's write of the top
  // (as `applyAlpha` does) and the quad's; the mark, the collect and the flush add nothing.
  keptOwnFade: 32,
  // F67: 10 kept views drawn scaled under a camera zoom, a view elsewhere marked. Before: three retakes, then live.
  keptZoom: 0,
  // F113: 10 kept views stepped under a root at alpha 0.5, a view elsewhere marked (the fade's own alpha write is Pixi's:
  // 16 B a new value, its setter boxing the double). Before: every record went
  // live, its filter pass in every frame of the fade. Now each keeps its picture, which Pixi draws at the root's alpha.
  keptAncestorFade: 0,
  // F113: a still panorama wider than the canvas under a zoom. A cut take is refused once and remembered: the record
  // waits for rest. Before, a take was tried every third frame of the zoom, each try building its bounds (arrays, spans).
  keptCutZoom: 0,
  // F114: 10 views with an alpha filter off the canvas, stepped (a mark elsewhere). A take that rendered nothing is
  // remembered: before, each was tried again every few frames, building its bounds (arrays, spans) at each attempt.
  keptIdleAway: 0,
  // F119: 10 live views with a filter that turn every frame, never taken, a view elsewhere marked. New: every flush
  // counts the views drawn live that wait, each walk up to the stage by its parents, which allocates nothing.
  keptCrowd: 0,
  // F68: 10 kept views and a filtered view with a glow inside, drawn live, every record stepped (a mark elsewhere). New,
  // measured 0.005 B a frame, under the 1 B the helper tolerates: the refusal is remembered on the record, so its
  // subtree is walked once (the walk itself, by index, allocates nothing), not at every step.
  keptBlend: 0,
  // F126: new. 10 live views changed every frame: the step writes why each is live and how long it waits, and collect
  // who marked it, numbers on the record. Measured 0 B.
  keptWhy: 0,
  // F126 stage 2: 40 views on their own shader, a number of each written every frame. New. The step reads the same
  // numbers as a kept view's; the output's size is compared before a size object or a label is made, the origins and
  // the slot are walked by index, the group's numbers go through one scratch array, and no iterator walks the ranges.
  keptShaded: 0,
  // F126 stage 4: 12 views on their own shader whose filter reads one input (a `Bloom` whose strength moves), a number of
  // each written every frame over the chain the cache holds. New. The first slot with inputs is answered as its seam, not
  // an object a call; whether the chain is held and placed is read off the record; the held result is compared with what
  // the mesh binds and written only when it differs.
  keptShadedChain: 0,
  // F126 stage 2, part B: 12 placed views under a live filter, a number of each written every frame. New. Every step walks
  // the view's parents, a flag and a map read per ancestor, and asks whether the view fits its mesh, on one object.
  keptUnder: 0,
  // F126 stage 2, part C: 40 views whose bodies read the screen (`cache: false`), on their own shader from their first
  // take, a number of each written every frame. New. The step reads the place of each as a placed view's, through the
  // category on the record, and asks whether it fits its mesh on the frame's one object.
  keptScreen: 0,
  // F126 stage 5: new. Eight frosted windows over one Source, on their quads over one shared result. A calm flush with no
  // dirty Source; a flush that steps every window over its cached find; a mark walked up to its Source; eight windows
  // sliding every frame, their placement written in place, compare-then-write.
  sourceIdle: 0,
  sourceFind: 0,
  sourceDirty: 0,
  sourceServe: 0,
  // F126 stage 5 review, W6: a room that changes every frame under the same eight windows, the renders stubbed (Pixi's
  // own bytes and `host.renderTo`'s options object are not counted). Before: a label and a size object per take and per
  // target, and the shared result made again with new targets at every take, the old ones destroyed. Now 0: the label is
  // made only for a new texture, the size goes through one scratch object, the shared result is drawn again in place.
  sourceLive: 0,
  // F126 stage 5 review, W6: the same eight windows tweening their blur together over the room at rest, the renders
  // stubbed. Before: the first window whose steps moved made a new shared result with new targets (the old one was
  // still held by the seven others), the old one freed once they all moved, every frame; each seam's key asked twice.
  sourceTween: 0,
  // E3: new. Pixi holds only the enabled filters; with nothing switched the step compares and writes nothing. Before,
  // Pixi pushed and popped 12 disabled filters every frame: 672 B in its filter system, and 24 batch breaks.
  filterSwitchStill: 0,
  // Change 2026-10-18-memory-render, M4: an alpha filter switched off and on every frame on a board of 10 kept views:
  // the mark, the filter step, the collect and the flush. New, measured 380 B a switch, all of it in the write of the
  // view's list: the engine's array of the enabled filters and Pixi's `filters` setter (its frozen copy, the filter
  // effect added to or taken off the view's effects with an iterator, a splice and a sort); the kept collect and flush
  // add nothing. `effects` makes such a switch for an `Alpha` at most once a rest of `CALM_AFTER` frames at 1.
  filterSwitchAlpha: 400,
  // Change 2026-10-18-memory-render, B3: a bind of the canvas whose pass waits for its first draw (the apply of a
  // filter binds it this way). New, measured 0 B: copies of the viewport and the clear into the adaptor's own fields.
  lazyCanvasBind: 0,
  // B3: what the lazy pipeline system adds to a draw and to a batch of Pixi's own, over Pixi's (64 B a draw and 16 B a
  // batch, its pipeline key, both measured the same with and without). New, measured 0 B: two booleans tested.
  lazyCanvasDraw: 0,
  // Item 6 (2026-11-26): one draw and one batch through the lazy pipeline system, whole. Pixi 8.22's own boxes its
  // pipeline key (16 B a draw, ~27 MB over the A26 walk of the real game); the front table of small-integer keys asks
  // Pixi only on a miss. Measured 16 B before, 0 B after.
  pipelineDraw: 0,
  // B3: what a frame that starts with a filter adds over Pixi's own frame. New, measured −344 B: the empty canvas pass
  // Pixi begins at render start, its descriptor and attachment objects, is never begun.
  lazyCanvasFrame: 0,
  // F126: new. The monitor's listener of a canvas begin in an agent build, every section on: one typed-array increment
  // and one store into the pass ring. Measured 0 B.
  canvasBegin: 0,
  // F126: new. The listener of a build without the agent flag: one increment. Measured 0 B.
  canvasBeginRelease: 0,
  // Change 2026-10-19-glass-arc, A2: a pass that syncs a still slot-timer ring (its Shape in the change set, nothing of
  // it changed). New, measured 0 B: the drawn fields are compared and no path is built; a sweep that moves builds it.
  arcStill: 0,
  // Hot path 5: a pass whose ring sweeps on. Before, its `Graphics` was cleared and stroked again, Pixi's path and
  // polyline built anew (and the stage's draw list rebuilt on the GPU side). Now its shape view writes Pixi's vertices
  // into buffers made once. New, measured 0 B.
  arcSweep: 0,
  // Hot path 5: a pass whose pager dot tweens its width, a shape view's fill and stroke written in place. New, 0 B.
  dotTween: 0,
  // Hot path 5: one draw of a shape view of the real Pixi module, a dot's width moved: its points, fan and strip. 0 B.
  shapeViewDraw: 0,
  // Change 2026-10-20-overlay-hold, H2: the asks of 20 endless loops under a resting sheet with `hold: true` over a
  // sharp ward. New, measured 0 B: the owner's record read from the map and one boolean written on the range.
  loopsHeldHold: 0,
  // Change 2026-10-22-ready-warm-hollow, F60: the upload step of a drawn frame with nothing queued. New, measured 0 B:
  // two numbers compared.
  uploadIdle: 0,
  // F189: the release step after a drawn frame with no decoded image waiting. New: one length compared.
  releaseIdle: 0,
  // F189: the release step with 40 decoded images Pixi has not uploaded yet (a preloaded bundle). New: 40 slot reads,
  // the list rewritten in place.
  releaseWaiting: 0,
  // Change 2026-11-29-pack-drawn-size R9: the dev walk of the drawn size over 200 views of 10 keys with a limit, all
  // at a legal size. New, measured 0 B: the keys of the key map and each key's set walked with `for…of`, a texture
  // asked of the providers, a limit read from the weak map, a parent walk and the world transform read per view
  // (a walk of the `[key, set]` entries measured 640 B: one array a key).
  drawnWalk: 0,
  // Change 2026-11-30-two-sizes-1b T17: the same walk with pair views (spec 37): 10 keys, half the views on the small
  // copy, half wanting the large one, loaded for 5 keys and not for the other 5. New: a view that wants another copy
  // than the walked key is passed over by one compare; the small copy's limit is read from its pair.
  drawnWalkPairs: 0,
  // Change 2026-11-30-two-sizes-1b T18: the pick of 200 pair views under a chain of 3, 8 or 15 links with rests, each
  // keeping its result. New: one rest read a link through the frozen copy `restOf` keeps (spike P22 S4: 0 B steady),
  // one scratch layout, no entry of `byKey` touched.
  pickBoard: 0,
  // T18: the alpha tween of a sprite that wants its large copy while it is not loaded: two lookups a write, the large
  // key then the small. New.
  spriteFallbackTween: 0,
  // F59: a pass that syncs a hollow frame whose value stood (its NineSlice in the change set, nothing of it changed).
  // New, measured 0 B: the borders, the outline's shape and the clip's box of the write are written in place (before,
  // a nine-slice write made a texture answer, a borders object, a hit box, an outline shape and a clip value).
  hollowStill: 0,
  // F59: a hollow frame whose width changes every pass, as a size tween. New, measured 0 B: its 16 positions are
  // rewritten in the geometry's own array.
  hollowResize: 0,
  // F68: a hollow frame blending `"screen"` synced every pass. New, measured 0.002 B a pass, under the 1 B the helper
  // tolerates: the blend is compared, never written while it stands.
  hollowBlendStill: 0,
  // F61 S2: a still pass over 300 views while 40 held views of a scene build wait for the swap, made and held.
  // New: the held list's first slot asked of world, the empty aside queue read, a frame asked for.
  buildPassWaiting: 0,
  // F61 S2 R1: the build step of a drawn frame with no build (`takeBuildWork`). New: one number read and cleared.
  buildStepIdle: 0,
  // F61 S2: the renderer's readiness check of `world.projection.built()` while the views wait for the swap. New.
  buildReadyWaiting: 0,
  // F61 S3 slice A2: the step of the picture of a scene being left in a frame with no switch, after one look ran and
  // its objects were kept. New: one field read; two since F107 part 3 (the layer waiting for its views).
  leaveIdle: 0,
  // F107 part 3: a frame of the fade-out after a swap, the loader's layer above the veil, its alpha the veil's level.
  // New: the level, the veil's alpha and the layer's alpha written, a frame asked for.
  leaveFade: 0,
  // F107 part 3: a frame after the fade-out while the loader's layer waits, at alpha 0, for its views to leave. New:
  // two fields and one length read.
  leaveWait: 0,
  // F-UNLOAD-DRAWN: a still sync phase that opens the window of the textures destroyed in a frame, and the frame's end
  // that closes it, nothing waiting. New: two booleans written and one size read.
  unloadWindow: 0,
  // F126 s4 (spec 36): a frame of a scene switch's transition while it plays, per kind, after its first step made what
  // draws it, on real Pixi objects (sprite, mesh, shader, uniform groups, the bodies `effects` hands over). New: the
  // eased time in place, the sprite's alpha and place, or the body's uniforms and the global numbers compared and
  // written, a frame asked for. Measured 0 B for every kind, in any order of kinds in one process.
  // The place and scale go to Pixi's `copyFrom` from two point-data objects: Pixi's `position.x = x` takes the number as
  // an argument, and when the optimizer does not inline that setter the double is boxed at the call, 16 B a frame (a
  // slide measured 16 B on and off between runs of one build; the allocation sampler named `ObservablePoint.set x`).
  // The run's numbers a frame reads (`ms`, `angle`, an iris's `x`, `y` and radius) are copied once into a Float64Array of
  // the run: an iris read the transition's own `x` field and measured 16 B once a wipe had run in the process.
  transitionFade: 0,
  transitionSlide: 0,
  transitionWipe: 0,
  transitionIris: 0,
  transitionDissolve: 0,
  // F134: `shots.after` right after the stage render of a frame with nothing wanted, one shot held. New: one length read.
  shotsIdle: 0,
  // F134: the same in a game without `shots`. New: the same length read of an empty list.
  shotsOff: 0,
  // F61 S3 slice B+D: a still pass over 300 views while two warm windows rest held, each a root with 300 elements
  // built aside and ready. New: the held list's count and world's membership version compared, `left()` read.
  warmHeldPass: 0,
  // F61 S3 slice B+D: the build step of a dev build while the windows rest. Before: the frame request and the dev check
  // of building views, which walks every view into a list, every frame. Now it returns after a few field reads.
  warmHeldStepDev: 0,
  // F118: the hover hit test, a miss over a board of 540 views. Before: a sorted copy of every container's children,
  // the walk's list, two generators and two pose objects per view tested.
  hitTestMiss: 0,
  // F118: the drop lookup of a drag over the same board, found under an item and its shadow.
  hitTestDrop: 0,
  // F184: new. `textures.used` over 40 keys, the drawn one last: a map read per key by index, nothing made.
  texturesUsedHit: 0,
  // F184: new. The same over 40 keys none of which a view draws.
  texturesUsedMiss: 0,
  // F187: new. `afterFrame` of a drawn frame while a trim holds a target a bind group still binds: one listener count
  // a held target, nothing made.
  poolHeldFrame: 0,
  // F255: new. `afterFrame` while the close flag is set, drawn and at rest: one boolean read, nothing made.
  poolClosedFrame: 0,
  // 2в: new. A wrapper of a parent view through the pool: reset in place, stored, taken back; no container made.
  wrapperPoolTrip: 0,
  // R1.3a: new. What a blank adds to a view's life: its container out of the wrapper pool, "empty" on and off, back
  // through `releaseWrapper`. Pixi's tree steps left out.
  blankViewSteps: 0,
  // R1.3a: new. A box built empty and dropped, minus the same box built drawn and dropped: the blank allocates no more.
  blankViewBuild: 0,
  // R1.3a: new. `applyShape` on a blank whose fractional width and height change while it stays empty.
  blankViewResize: 0,
  // R1.3a: new. The first fill of a blank from the pool; Pixi's `addChildAt`, `removeChild`, the pool's `clear` and
  // V8's rebuild of the entity table's store (the entity moves from the container to the drawing object) taken off.
  blankViewFill: 0,
  // R1.3a: new. A miss and a hit over a board of blank hosts with children above and below their box: the host's box
  // tested among its children, one flag on the walk.
  hitTestBlankHost: 0,
  // F194: new. The release of a source from a bind group that still binds a live texture: its slots swapped in place.
  releaseBindLive: 0,
  // F194: new. The release of a group's last texture: its slots swapped, its listeners compacted out of EMPTY's lists
  // in place (eventemitter3's `off` would copy each list).
  releaseBindDead: 0,
  // F175: new. The trail's count of a drawn frame that uploaded: two small-integer adds.
  trailFrame: 0,
  // F175: new. What a started trail adds to a drawn frame of 20 sprites: the count only; it writes on its timer.
  trailDrawnFrame: 0,
  // F252: new. The push and pop of a filter whose area is wholly off its target: the bound target read, the binding
  // captured into the depth's own state, the scratch target bound with kept options, the binding replayed. Measured 0 B.
  filterOffTarget: 0,
  // F252: new. What the check of every push adds over Pixi's own push and pop of a filter it skips: a read and three
  // tests. Measured 0 B.
  filterPushCheck: 0,
  // F260: new. One upload of the counting texture system of an agent build with the `passes` section on: two staged
  // page-clock reads around Pixi's upload, one record of indexed stores and two references in the upload ring, and
  // the count. Measured 0 B.
  uploadRecordOn: 0,
  // F260: new. The same upload with the `passes` section off: one bit test, Pixi's upload. Measured 0 B.
  uploadRecordOff: 0,
  // F258: new. The warm-up step of a drawn frame with `warm: 0`: world's `building()` read, the queue's two numbers and
  // the config compared.
  warmStepEmpty: 0,
  // F258: new. The step while a scene build holds the content probes back: `building()` and `left()` read, a frame asked
  // for, the pair already sent compared.
  warmStepPaused: 0,
  // F258: new. The step after the run ended and its last pair was sent: no payload made again.
  warmStepEnded: 0,
  // F258: new. `sync.warming()`, which `ready` reads every frame it waits: the config, the host, the tree, two counts.
  warming: 0,
  // F258 Worker (R6): new. The step while the pipeline Worker holds every probe: one field read, the pair already sent
  // compared.
  warmStepHeld: 0
} as const;
