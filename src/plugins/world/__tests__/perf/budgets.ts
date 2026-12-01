/**
 * @file world plugin — the heap budgets of the perf tests, in bytes per call. Each line says what
 * the call kept before its fix (change 2026-10-18-cheap-idle-tick, Node 24.21 on the Mac) and why
 * a line above 0 stays there.
 */

/** What a measurement of a call that keeps nothing may read: the agreement of `alloc` itself. */
export const NOISE_BYTES = 1;

/**
 * Headroom of a query budget over its rows and walks: the size of a fresh row moves with V8's
 * array growth from run to run, so a query budget is relative and carries this margin. The 0 B
 * budgets stay strict.
 */
export const QUERY_MARGIN = 256;

/** Bytes per call each fixture may keep allocated. */
export const BUDGET = {
  /**
   * W1, W2, W5: an idle frame of 40 systems over 300 entities, 30 matching. Was 118 964 B: a walk,
   * an entity list and a closure per system, a row per match, new change sets, a context per phase.
   */
  worldWalkIdle: 0,
  /** W1: the same frame with 300 matching. Was 1 180 196 B: 12 000 rows. */
  worldWalkAllMatch: 0,
  /** W5: 4 phases of 40 empty-query systems. Was 578 B: a context and a `res` closure per phase, a walk per system. */
  runPhaseFrame: 0,
  /** W2: 100 marks and the clear. Was 5 393 B: a new `Set` per component per frame, and its growth. */
  changesMarkClear: 0,
  /** F70: one recorded frame of a dev build, 20 of 100 Spots moved. Was 18 110 B: a `structuredClone` per change, `isJson` arrays and closures, a fresh slot. */
  historyFrame: 0,
  /** F194: the same over 200 of 400 Spots, over the spare floor: the busiest-frame scan and the spare cut. New. */
  historyBusyFrame: 0,
  /** W2: `changed()` with nothing marked, walked. Was 32 B: a new empty array per call. */
  changedIdle: 0,
  /** W4: a sweep over 300 resting views. Was 2 848 B: copies of the queue and the live views, a filtered track table, map iterators. */
  sweepIdle: 0,
  /** W4: the same sweep with 10 tracks ending. Was 2 788 B. */
  sweepTracksEnding: 0,
  /** F192: the same sweep with 50 labelled tracks running: the label is read by `motionIdsOf` only. New: 0 B. */
  sweepRunningLabelled: 0,
  /** W3: 50 unmuted tracks asking for their muted fields. Was 7 605 B: a new `Set` per ask. */
  mutedUnmuted: 0,
  /** W3: 50 muted tracks of a type with an owned field. Was 29 212 B: a joined `Set` per ask. */
  mutedOwned: 0,
  /**
   * F91: 50 fades on views whose projection names `initialOnly` fields, asking for their muted fields: the seed every
   * view shares, joined once with the type's owned field. New: 0 B. F159 holds the same budget for 50 fades on views
   * a `when` covers half of: the `when` is asked at the birth only, each view keeps its seed.
   */
  initialOnlyAsks: 0,
  /**
   * F91: a still frame over 300 such views after their fade ended off the rest pose. New: 0 B. F159 holds the same
   * budget with a `when` that covers half of them.
   */
  initialOnlyStill: 0,
  /**
   * Nested mutes: 50 such fades, each view with two mutes of one field nested and the inner one released, asking for
   * their muted fields. New: 0 B. The counts live beside the field set and are read only by `mute()` and its release.
   */
  nestedMutes: 0,
  /** W6: `ecs.get`. Was 0 B. */
  ecsGet: 0,
  /**
   * W6: `ecs.set` of one double field. Was 16 B, and stays 16 B: V8 boxes a double it reads out
   * of a patch field of double representation (a literal like `{ x: 0.5 }`), with `Object.assign`
   * as with an own-key loop (both measured, 2026-10-18). The write into the stored field is in
   * place: a patch that holds its doubles in tagged fields costs 0 B.
   */
  ecsSet: 16,
  /** W6: `ecs.set` of three double fields. Was 48 B, stays 48 B: 16 B per double field, as `ecsSet`. */
  ecsSetThree: 48,
  /** W6: `ecs.set` of one integer field. Was 0 B. */
  ecsSetInteger: 0,
  /**
   * Q1: `ecs.query()` outside a phase, bytes per walk besides its rows. The rows stay fresh by
   * contract (games keep and spread them), so a query's budget is the rows measured in the same
   * process plus this per walk plus `QUERY_MARGIN`. 170 B: the walk object and the call's rest
   * array of terms (167 B measured). Before Q1 a 300-entity query over 30 matches kept 3 010 B
   * besides its rows: a new plan, a copy of the 300 keys, the walk and its step (5 177 B in all).
   */
  queryWalk: 170,
  /** W6: `ecs.has`. Was 0 B. */
  ecsHas: 0,
  /** W6: `ecs.resource(Now)`, the read behind `res(Now)`. Was 0 B. */
  ecsRes: 0,
  /**
   * D1: a frame whose 40 systems over `[Cell, mut(Ghost)]` find the `Ghost` store empty and are
   * skipped. Was 0 B at 10 086 frames/s: each of them ran and walked the 300 keys of `Cell` for
   * nothing. Now 0 B at 1 338 000 frames/s.
   */
  skipEmpty: 0,
  /** D2: a frame whose 40 systems run on a scene that is not mounted and are skipped. New: 0 B. */
  skipScene: 0,
  /**
   * D1, D2: the check before 40 systems that run, two stores each, half on the mounted scene and
   * half on a leaving one: 0 B. The same 40 systems without `scenes` ran at 1 193 000 frames/s
   * before the check and run at 731 000 with it: about 13 ns a system.
   */
  skipCheck: 0,
  /** F243: a frame that switches the scene and tells 40 systems `entered`. New: 0 B. */
  sceneEntry: 0,
  /** F61 S2: `projection.left()` with no build: one field read. New: 0 B. */
  buildLeftIdle: 0,
  /** F61 S2: `projection.left()` while a build runs: a clock read and a subtraction. New: 0 B. */
  buildLeft: 0,
  /** F61 S2: `projection.isBuilding(entity)` with no build: one field read. New: 0 B. */
  buildIsBuildingIdle: 0,
  /** F61 S2: `projection.isBuilding(entity)` while a build of 300 views runs: one `Set` lookup. New: 0 B. */
  buildIsBuilding: 0,
  /** F61 S2: `projection.built()` with no build: one field read. New: 0 B. */
  buildBuiltIdle: 0,
  /** F61 S2: `projection.built()` over two `onBuild` checks that answer true. New: 0 B. */
  buildBuilt: 0,
  /** F61 S2: the frame start of phase `input` with no build: one field read. New: 0 B. */
  buildStartFrameIdle: 0,
  /** F61 S2: the frame start of phase `input` while a build runs: one number written. New: 0 B. */
  buildStartFrame: 0,
  /** F61 B+D: the warm step at rest, a warm window held and ready: two field reads. New: 0 B. */
  warmStepRest: 0,
  /** F61 B+D: world's `input` step at rest with a warm window held: frame start, no reconcile, warm step. New: 0 B. */
  warmInputRest: 0,
  /** F61 B+D: the warm step while a held view builds: the poll of two `onBuild` checks. New: 0 B. */
  warmStepPoll: 0,
  /** F61 B+D: `projection.left()` while a held view builds: a clock read and a subtraction. New: 0 B. */
  warmLeft: 0,
  /** F61 B+D: `projection.isBuilding(entity)` of a held view: two lookups. New: 0 B. */
  warmIsBuilding: 0,
  /** F61 B+D: the sweep of a frame with a despawn, a warm window of 600 elements held: the prune of the dead. New: 0 B. */
  warmPruneSweep: 0,
  /** F202: the warm step while the open view of a gated window builds under its dim and an owned motion: the poll. New: 0 B. */
  warmNextPoll: 0,
  /** F202: the warm step under an owned motion with a closed sheet waiting: the walk that passes it over. New: 0 B. */
  warmWaitingWalk: 0,
  /** F258: `projection.waiting()` over a warm record that waits under an owned motion: an index loop. New: 0 B. */
  warmWaitingFlag: 0,
  /** F258: `projection.building()` with a scene build running: one field read. New: 0 B. */
  buildBuilding: 0,
  /** F202: `applyEntry` of a live key whose item is the same object, nothing warm. New: 0 B. */
  entrySame: 0,
  /** F202: the swap check of a live key with a new item, nothing warm: one size read. New: 0 B. */
  entrySwapCheck: 0,
  /**
   * F230: `applyEntry` of a live key handed a new object with the same content: one compare, no `view`. Measured 0 B
   * with the compare's `for…in` seen only on this item's shape, 40 B (Node 24, the Mac, 2026-11-23) after the other
   * fixtures of the file fed it many shapes: V8 then lists the 4 keys of the item into an array. `Object.keys` makes
   * that array on every call. The budget is a merge's compare of one item, not a `view` call.
   */
  entryEqual: 64,
  /** F103: world's `input` step at rest with a loader held ready: frame start, no reconcile, no owed show, warm step. New: 0 B. */
  heldInputRest: 0,
  /** F107: the same step with the loader fed: the switch of the standing scene, then one only stored. New: 0 B. */
  heldFedInputRest: 0,
  /** F107: `projection.feed` of a shown loader with the value it has, another object equal field by field. New: 0 B. */
  feedEqual: 0,
  /**
   * F107: one feed of a shown loader of 12 rows that moves its progress, and the reconcile of the next frame that
   * reads it: a live change of one view, as a commit makes it. Measured 7 645 B (Node 24, the Mac, 2026-10-28): the
   * item `from` builds, its description node of 12 rows, the item table, the diff, the view handle of the change and
   * the reconcile's options and counters. The budget leaves room for V8's growth of those objects, not for a second
   * reconcile.
   */
  feedShown: 8192
} as const;
