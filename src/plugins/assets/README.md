# assets

> Complex plugin — the art of the game: bundles of textures by key, a graph-driven preload and a texture-memory budget.

The plugin knows which image files a game has (the manifest), loads them in bundles, hands textures
to `renderer` by key and keeps GPU memory under a budget. Bundles belong to features. Loading is
driven by the graph: the node being entered gets its bundles, the neighbourhood of a rest node is
preloaded in the background.

Nothing here imports `pixi.js`, not even dynamically. A texture is made by
`renderer.sync.textures.create`, a packed file is cut out of its atlas page by
`renderer.sync.textures.slice`, and both are freed by `renderer.sync.textures.destroy`; `types.ts`
only uses the texture *type*.

## API

| Method | Behaviour |
|---|---|
| `load(bundle): Promise<void>` | Loads every file of the bundle and waits for its companions. Already loaded: resolves at once. Loading: joins the running load; an aborted one that still rolls back is waited for, then the bundle loads again (F287). Unknown bundle: rejects with `[game] assets: no bundle "bord" in the manifest.\n  Run "bun run assets:keys".` Headless: resolves at once, state untouched. |
| `warm(bundle): Promise<void>` | Puts the bundle's textures on the GPU before a scene shows them (F60). Loads it first when it is not loaded (`loadBundle(…, "request")`), then hands every texture and atlas page of its record to `renderer.sync.textures.upload`, which uploads `renderer.uploads` of them a drawn frame (one by default), and resolves after the upload answered. An upload answer `false` (no device, `uploads: 0`, a stop) still resolves: the first draw uploads, as before. A second call joins the running or finished warm (`state.warmed`); the unload of the bundle forgets it, so a reload warms again; a failed warm is forgotten too, so the next call tries again. Unknown bundle: rejects as `load` does. A failed load rejects. Headless: resolves at once, whatever the name, as `load` does. |
| `unload(bundle): void` | Destroys the textures through `io.destroyTexture`. The memory of a picture on the screen returns when it leaves the screen: the renderer keeps it for who draws it now, and frees it when the last of them lets go or the bundle is loaded again (renderer README, "A texture destroyed while it is drawn"). Then it calls every companion's `unload`, calls `renderer.sync.textures.invalidate` with the keys of the bundle, emits `assets:bundle-unloaded` with reason `"request"`. A pinned bundle and the tiers `boot` and `core` are refused with a `ctx.log.warn`. A running load is aborted. |
| `isLoaded(bundle): boolean` | `status === "loaded"`. Headless: `true` for every bundle of the manifest. |
| `texture(key): Texture \| undefined` | The texture of a loaded key; touches the use counter of its bundle. A key of a bundle that is not loaded: `undefined`, one dev warning naming key and bundle, and a background `load` of that bundle. The warning is once per key until its bundle loads: a miss after an unload warns again, so the early ask of a window held warm hides no later miss. A key whose bundle is already loading (a gate or a `load` named it) warns nothing, here or in the renderer (`renderer: no texture for asset key`): the texture comes (F-GATE-MISS). A key no bundle holds and a bundle nobody loads keep their warnings. Headless: `undefined`. |
| `font(key): { fnt, texture } \| undefined` | The `.fnt` file as text and the texture of its first page; touches the use counter. `text` installs it with `renderer.sync.fonts.install`. A bundle that is not loaded, another kind and headless: `undefined`, silently — no warning and no background load. |
| `audio(key): { bytes, mime } \| undefined` | A loaded sound: its bytes, undecoded, and the MIME type of its container, `"audio/mpeg"` for an `.mp3` and `"audio/mp4"` for an `.m4a`. `audio` decodes the bytes once, or streams them from a `blob:` URL built with `mime`, and drops them when `assets:bundle-unloaded` names the key. Same silent miss as `font`. |
| `usage(): { textureMb, budgetMb, bundles }` | Loaded bundles only, sorted by name. `lastUsed` is the use counter, never a clock. `textureMb` is what the loaded bundles uploaded, counted from the load on, drawn or not: the manifest's RGBA `mb`, a picture loaded as its KTX2 at its `astc.mb` (F273), and a texture loose pictures of two bundles share (`twin`) once (F302); the budget evicts by it. Each row's `mb` is what that bundle's load counts, a shared picture included at the MB its texture went up at, so the rows can add up to more than `textureMb`. It is not GPU memory: `renderer.stats().textureMb` is, split by kind in `textureMbSplit`. |
| `has(bundle): boolean` | Whether the manifest carries the bundle, loaded or not; the same live and headless. A strings-only sub-feature has a file-less bundle, so `has` is true for it; a code-only sub-feature has none. |
| `sceneBundles(named): void` | Called by `scenes` after every switch and every re-read whose list changed: the bundles the mounted scene names (its `bundle`, then its `bundles(state)`). Each call replaces the list. A listed bundle is held: never a budget victim, never released by `release: "leave"`. A bundle the list named before and names no more stays held until a phase `sync` finds nothing carrying `Exiting` (F51, F51b). It empties the coming list (`sceneComing`): the coming scene is the mounted one now. A game never calls it. |
| `sceneComing(named): void` | Called by `scenes` at the build start of a live switch, while the scene before stays mounted (F61 S2): the bundles the scene being built names. Each call replaces the list. A listed bundle is held as a mounted scene's: never a budget victim, never released by `release: "leave"`. While the list is set, a bundle the scene on screen no longer names (a re-read before the switch) stays held too: the world keeps that scene as it stood until the swap, so its pictures still draw. The next `sceneBundles` empties it; a discarded build calls `sceneComing([])`. A game never calls it. |
| `companions.add(companion): () => void` | Adds a `BundleCompanion` (see Companions). Returns the remover; a second removal does nothing. Bundles loaded before are not replayed, so a plugin adds it in `onInit`. |

```ts
const assets = ctx.require(assetsPlugin);

await assets.load("board");
assets.texture("board.cell"); // the Pixi texture
assets.usage(); // { textureMb: 3.5, budgetMb: 192, bundles: [{ name: "board", ... }] }

// Outside a node: the board's art goes to the GPU while the menu still shows.
await app.assets.warm("ep01.board"); // the board's textures are on the GPU, 1 per drawn frame
```

Why `warm`: a texture reaches the GPU at its first draw, inside the frame that shows it. On a Galaxy
A26 (Chrome, WebGPU, Pixi 8.22) one upload costs about 9 ms whatever its size: the frame that showed
the 6 cold textures (9.4 MB) of A Memory Missing's memory screen took 55 ms, and 8 ms once they were
uploaded before. `warm` moves that work into the frames before the scene mounts. A live scene
switch warms the bundles of the new scene by itself (scenes README, the switch); a game calls `warm`
for what shows without a switch, such as a popup over the mounted scene. A warmed bundle stays on the
GPU until `unloadBundle` frees it, however long a screen stands: the budget owns its life, not Pixi's
collector (F129).

`load` has no `signal` parameter. Internal callers — the enter callback, the `load` effect and the
preload queue — call `loadBundle(ctx, bundle, signal, reason)` of `tiers.ts` directly.

## Authoring helpers

All three are pure and exported from the package root; `defineGame` returns them typed by the
game's `BundleKey`, so a name the scanner never saw does not compile.

```ts
// features/board/assets.ts
export const boardAssets = defineBundles({
  board: { tier: "scene" },
  "board.chains": { tier: "lazy", files: ["chains/*.png"], release: "leave" }
});

// features/episodes/ep01/assets.ts: the episode's art leaves with the episode; the items get mipmaps
export const ep01Assets = defineBundles({
  ep01: { tier: "lazy", release: "leave", mipmaps: ["items/**"] }
});

// a loading node
await fx(load("board.chains")); // { loaded: ["board.chains"], mb: 1.25 }

// a transit node in front of a rest node: true when the memory is loaded and on the GPU
await fx(ready("ep01.memory")); // { kind: "ready", payload: { bundles: ["ep01.memory"] } } as data
```

| Rule | Detail |
|---|---|
| Default | A feature or sub-feature without `assets.ts` has one bundle, named as the feature, tier `"feature"`, all files of `assets/`: `features/episodes/ep02/` gives the bundle `ep02`. A sub-feature with `strings/` and no file still has it (file-less), so its lazy strings travel with it. |
| Names | A bundle name is the feature name, or starts with `feature.`. Anything else is a scanner error. A sub-feature's name is its inner folder name: `features/episodes/ep01/assets.ts` declares `ep01` and `ep01.*`, never `episodes.ep01`, and its parent cannot declare `ep01`. |
| `release` | `"budget"` (the default, written as nothing) or `"leave"`: also unloaded, by one of two paths (Preload and budget): a bundle a scene dropped goes once that scene's exit is over, also while its feature is on the stack (a `feature`-tier bundle waits for its feature); a bundle no scene named (warmed ahead) goes at a rest once its feature left the stack. `"leave"` on `boot` or `core` is a scanner error; any other value too. `defineBundles` copies it. |
| `mipmaps` | `true` (every texture of the bundle) or globs relative to `assets/` (`["items/**"]`); a glob of one bundle marks its own files only, and a glob that matches no texture is a note. Any other value is a scanner error. A mipmapped texture is uploaded with its full chain, costs about a third more and stays loose in a pack. `defineBundles` copies the list. |
| `astc` | `true` or globs relative to `assets/`, read like `mipmaps`: the pictures that also ship as ASTC 4×4 (a quarter of the GPU memory on a phone). Never an fx texture. A marked picture is always loose in a pack, gets a `.webp` and a `.ktx2`, and needs ARM astcenc to pack (or `--no-astc`); a device without ASTC loads its WebP. `defineBundles` copies the list. See "ASTC 4×4". |
| `astcAtlas` | `true` or `{ except: globs relative to assets/ }` (F275): the bundle's `main` atlas pages also ship as ASTC 4×4, cut into the same frames. The excepted pictures go to pages of their own, `<bundle>/plain-<n>` (one alone stays loose), and are never compressed; nor are fx pages, fonts and loose pictures. `<bundle>@large` follows its bundle. Needs ARM astcenc, or `--no-astc` (packed as if the option were absent). See "ASTC 4×4". |
| `files` | A bundle with `files` takes the matching files out of the feature's default bundle. A file matched by two bundles is a scanner error naming both bundles. |
| Layers | A folder under the root scanned like one more feature, under a mapped name: `--layer shared=ui` (`layers: { shared: "ui" }` for `scanAssets`) reads `shared/assets.ts` and `shared/assets/` exactly as `features/ui/` would be read, so every key and bundle stays `ui.*`. The layer's `assets.ts` names its bundles after the mapped name. |

### Resting on a load: `ready`

`load` awaited inside a node holds the node until the bundle is there, so Back does nothing while it
runs. `ready(bundle | bundles)` (F52) lets the node rest instead and stay answerable. Its handler,
registered in `onInit` next to `load` and run in fast mode too (a fast walk gets the answer the live
game would), answers in this order:

| Case | Answer |
|---|---|
| Headless (no io) | `true`, before any name check, as the `load` effect does. |
| A name the manifest lacks | Throws `[game] assets: no bundle "bord" in the manifest.\n  Run "bun run assets:keys".` |
| Every bundle there, no warm view in work, no pipeline warm-up | `true` at once; nothing is posted. A bundle is there when it is loaded **and** warmed (`warm` resolved for it), or when its last warm for `ready` failed. |
| Every bundle there, a warm view in work or a pipeline warm-up running (live mode) | `false`; `{ type: "ready" }` is posted once they ended (see below). `ready([])` waits for these alone. |
| Otherwise | `false`. It starts `warm` for each bundle that is not there (loading it first), and posts `{ type: "ready" }` into `flow.inbox` once every one of them settled and, in live mode, no warm view is in work and no warm-up runs. |

**A `ready` waits for the warm view in work (F202).** The open view of a gated window is built aside
under its dim (world README, "A gated window"), so its open motion starts with a built view: while
`world.projection.left()` is finite, `ready` answers `false`, and the post waits until it turns
infinite again, whatever ended the build (it is ready, discarded, paused, dropped by a scene build or
a restore). The system `assets.ready` of phase `sync` posts it; at rest it reads one field a frame,
0 B (`__tests__/perf/ready.perf.ts`). The wait is capped: `READY_WARM_CAP_MS` (400 ms of game clock)
after the bundles settled it posts anyway, and the next `ready` counts the warm part as done (the
bundles are still checked) until the build ends, so the node's re-ask goes on and nothing posts every
frame. `left()` is finite also during a scene build and while an unrelated warm window builds (a
settings sheet after a commit); a `ready` asked then waits for that too, at most the cap. A fast walk
and a headless app wait for no build. With nothing in work the post comes from the promise, as before,
with no extra frame.

**A `ready` also waits for the pipeline warm-up (F258), not for a waiting warm record (F272).** A warm record whose
spawn waits under an owned motion is not waited for: `world.projection.waiting()` is true for any window's record held
behind any motion (a sheet's behind a ring's pulse), and waiting for it held every `ready` for the whole 400 ms cap
(0.15.204–0.15.207). A game whose window must be built before it opens waits out its own motion first. Once the view
rests (`left()` infinite) `ready` waits for
`renderer.sync.warming()` too (pipeline probes left, or effects' filters not handed over), for at most
`READY_WARMING_CAP_MS` of game clock at rest (F-READY-CAP): the renderer's own cap on compiling the prefix, 30 s, so a
real cold-open warm-up is never cut. It is a safety net, not a timeout: a hand-over token of `filters.expect()` that is
never closed keeps `warming()` true for ever, and a node resting on `ready` waited for ever. When it passes, one warn
`assets:ready-warming-capped` `{ waitedMs, reason }` is logged, the `ready` posts, and no `ready` waits for that
warm-up again until `warming()` answers false. While a build is
in work the 400 ms cap decides as above, whatever `warming()` says, because the probes are paused during a build; a
re-ask after that post, while the view still does not rest, answers `true`. `ready([])` waits for the warm view and the
warm-up alone. A restore in the middle of the wait can turn `warming()` false for a moment and let the post go early;
this is accepted, the new run's probes are drawn behind the next `ready`. The system `assets.ready` stays at 0 B in
all of these frames (`__tests__/perf/ready.perf.ts`).

A bundle the preload or a node entry brought but nobody warmed is not there: it answers `false` once
and posts `ready` after its upload. A warm that rejects (not an abort) puts the bundle in
`state.readyFailed` and logs `ctx.log.warn("assets:ready-failed", { bundle, error })`; the next
`ready` counts it as there, so a broken file never hangs a node, and a later successful load of the
bundle takes it out again. An abort (an unload, a stop) marks nothing: the next `ready` starts the
bundle again. The posting does not wait on the node's signal: the warm is shared work.

**A `ready` goes only to the rest its ask leads to (F204).** That rest is the rest whose body asked,
or else the first rest entered after the ask (`passReadyNode`, from the `load` stage of every node).
The event is posted while that rest is the active node and has the outcome `ready` (every `inbox`
type is an outcome); settled before the rest is entered, it waits and is posted on entry. A newer
`false` ask takes the event over; a rest without `ready`, or any node entered after the rest, drops
it. So `fx.start(ready(...))`, an ask left by Back, or the second of two asks of one warm posts
nothing, and the next window's wait does not end at once on a stale event (on the A26 it cost every
cold window two frames and the dim of its first wait).

**The rest on a `ready` holds its bundles (F190).** Every bundle of a list `ready` answered `false`
for is rested on (`state.readyWaiting`), also the ones that are there already (F282): neither the budget
nor the `release: "leave"` release takes one until a `ready` that names it answers `true`. Letting go of
the ones that are there made two bundles of one list swap forever: each ask found the other gone. A held list that
does not fit the budget goes over it, with the warning, and is trimmed once the hold ends. Without the hold the rest node the transit node goes to released it on its
own arrival (its `flow:rest` marks the release, its `load` stage runs it), the bundle a scene of the
next node names but no mounted scene names yet; the transit node asked again, found it gone, and the
two nodes cycled forever: a fetch-and-free loop in a browser, a microtask loop that hung headless
runs (A Memory Missing's `ui.memory`). Each live rest ages the hold: it lasts through the rest the
node waits on and ends at the second rest with no new `ready` for the bundle (Back left the wait), so
a left wait holds nothing.
An app without `assets`, such as the headless app of `game.headless()`, has no handler: the effect
resolves `undefined`, which the recipe reads as "there", hence `=== false`.

The recipe: a rest node waits for `ready` (and here for `elapsed` too) and answers Back; a transit
node, entered from it on either event, asks again.

```ts
import { ready, schedule } from "@moku-labs/game";

const wait = defineNode({
  rest: true,
  inbox: ["elapsed", "ready"],
  outcomes: { elapsed: type<{ now: number }>(), ready: type(), close: type(), back: type() }
});

// transit node `resume`, entered from wait on `elapsed` or `ready`:
const resume = defineNode({
  outcomes: { wait: type(), open: type() },
  run: async ({ fx, now, out }) => {
    if (now < dueAt) {
      fx.start(schedule(dueAt));

      return out.wait();
    }

    if ((await fx(ready(bundlesOfView(view)))) === false) return out.wait();

    return out.open();
  }
});
```

## Configuration

| Key | Type | Default | Meaning |
|---|---|---|---|
| `manifest` | `string \| Manifest \| undefined` | `undefined` | URL of `manifest.json`, or the parsed manifest itself (tests, headless). `undefined`: an empty manifest. |
| `textureBudgetMb` | `number` | `192` | Texture memory budget in MB. |
| `preloadDepth` | `number` | `2` | How many edges from a rest node the background preload looks ahead. `0` turns preload off. |
| `baseUrl` | `string \| undefined` | `undefined` | Prefix of every file URL — the CDN seam. `undefined`: the folder of the manifest URL, or `"/"` for an inline manifest. |
| `io` | `AssetsIo \| undefined` | `undefined` | The I/O seam. `undefined`: `browser.ts` plus `renderer.sync.textures` when `renderer.host.ready()`, otherwise headless. Tests pass a fake. |

```ts
createApp({
  plugins: [...screen, boardFeature],
  pluginConfigs: { assets: { manifest: "/assets/manifest.json", textureBudgetMb: 192 } }
});
```

`AssetsIo` is `fetch(url, { signal })`, `decode(blob)`, `createTexture(image, options?)`,
`sliceTexture(page, frame, options?)` and `destroyTexture(texture)` — the same test seam as
`clock.source`. A fake `sliceTexture` returns a counted `{ id, page, frame }`. The response it answers with
carries the four readers this plugin uses: `json()` for the manifest, `blob()` for an image,
`text()` for a `.fnt` file and `arrayBuffer()` for a sound, plus `headers.get(name)` for the
`content-type`. A real `Response` fits it as it is. A fake answers `headers: { get: () => null }`.

### A missing file on `tauri://`

The Tauri protocol answers a missing file with `200`, `content-type: text/html` and the body of
`index.html`. So a response counts as missing when it is not `ok`, or when its `content-type`
starts with `text/html` and the path does not end in `.html`. It fails with the same error as a
`404`: `(200, text/html)` instead of `(404)`. Nothing else reads the type. Decoding goes by the
extension, so a `.ktx2` served as `application/octet-stream` loads as before.

## The manifest

The dev manifest of `bun run assets:keys` is version 1: loose files, straight from the features. A game with `config.ts` gets it from `moku-game keys` in `generated/manifest.json`, and `moku-game dev` serves it on `/manifest.json`. Its paths stay relative to the game folder.

```json
{
  "version": 1,
  "bundles": {
    "ui": {
      "feature": "ui", "tier": "core", "mb": 0.188,
      "files": [
        { "key": "ui.panel", "path": "features/ui/assets/panel{nine=48}.png",
          "width": 256, "height": 128, "mb": 0.125,
          "nine": { "left": 48, "top": 48, "right": 48, "bottom": 48 } }
      ]
    }
  }
}
```

| Field | Rule |
|---|---|
| `version` | `1` (the scanner) or `2` (the packer, below). Any other value is refused: `[game] assets: manifest version 3 is not supported (expected 1 or 2).` |
| `path` | POSIX, relative to the scan root. The URL is `baseUrl` + `path`. Absent on a texture packed in an atlas. |
| `kind` | `"font"` or `"audio"`. A file without a `kind` is a texture, so a manifest written before fonts and audio reads the same. |
| `pages` | A font only: the page images of its `.fnt`, in declaration order, each with `path`, `width`, `height` and `mb`. A page has no key: it belongs to the font. |
| `mb` | Estimated memory: `width × height × 4 / 1 048 576` for a texture, the sum of the pages for a font, the file size for audio. A texture with `mips` counts every level of the chain Pixi builds: `floor(log2(max(width, height))) + 1` levels, each side halved and floored, never below 1 px (256 × 128 is 0.167 instead of 0.125). Rounded to 3 decimals; the bundle `mb` is the sum. |
| `mips` | `true` on a texture its bundle's `mipmaps` selects: uploaded with `autoGenerateMipmaps`. Never on an atlas frame. Any other value reads as absent. |
| `astc` | `true` in a scan: the picture is marked by its bundle's `astc`. In a packed manifest `{ path, mb, width, height }`: its KTX2, the block MB of all its levels and the encoded content size. Anything else (a path that is not a string, a negative `mb`, a size that is not a whole number above 0) reads as absent, and the file loads its WebP. The manifest `version` is unchanged. |
| `drawn` | Optional, on a texture a `drawn` glob of its bundle or a `{max=N}` in its name matched: the largest size it is drawn at, in units of its longer side (`{ perUnit: p }` is written as `max(width, height) / p`). The pack reads it with `assets.density`; the dev warning reads it too (see "Drawn size"). Not a number above 0 reads as absent. For a picture with two sizes it is the small one. |
| `drawnLarge` | Optional, after `drawn`, on a picture with two drawn sizes (`[small, large]` or `{max=N,M}`, see "Two sizes of one picture"): the large size. A packed entry keeps it only when the pack wrote the large copy. Not a number above `drawn`, or no `drawn`, reads as absent. |
| `parent`, `dir` | A sub-feature's bundle only: its parent feature and its owner folder relative to the scan root (`"features/episodes/ep01"`). A top-level feature's and a layer's bundle carry neither, so a flat game's manifest keeps its bytes. |
| `release` | `"leave"` only; absent means `"budget"`, and any other value reads as absent (the scanner refuses a wrong one). |
| `nine` | Optional, always four numbers, whichever of the three tag forms wrote them. Passed to `createTexture` as the tuple `[left, top, right, bottom]`. |
| `atlas` | `{ page, x, y, width, height }`, and for a trimmed file `offsetX`, `offsetY`, `origWidth`, `origHeight` after them (see "Manifest v2"): the file is cut out of the page of its bundle with that id. Written by the packer. |
| Order | Bundles sorted by name, files sorted by key. A bundle writes `feature`, `parent`, `dir`, `tier`, `release`, `mb`, `pages`, `files`; a texture `key`, `path`, `width`, `height`, `mb`, `mips`, `astc`, `nine`, `drawn`, `drawnLarge`, `atlas`; a field it does not carry is left out. Unknown fields are ignored. |

## Manifest v2

`bun run assets:pack` writes version 2. The runtime reads both versions through one path: a file
with `atlas` is sliced from its page, a file with `path` is fetched. A v1 manifest still loads as
it is.

```json
{
  "version": 2,
  "bundles": {
    "ui": {
      "feature": "ui", "tier": "core", "mb": 8.865,
      "pages": [
        { "id": "ui/fx-0", "path": "ui/fx-0-2a7f9c04e1.webp", "width": 595, "height": 516, "mb": 1.171 },
        { "id": "ui/main-0", "path": "ui/main-0-3b1d55a0c9.webp", "width": 966, "height": 1365, "mb": 5.03 }
      ],
      "files": [
        { "key": "ui.bg-splash", "path": "ui/ui.bg-splash-5e0a71bd42.webp", "width": 1024, "height": 1536, "mb": 6 },
        { "key": "ui.click", "path": "ui/ui.click-9c4e2b7a10.mp3", "kind": "audio", "mb": 0.012 },
        { "key": "ui.font-body", "path": "ui/ui.font-body-7d2c90f1ab.fnt", "kind": "font", "mb": 1,
          "pages": [{ "path": "ui/ui.font-body-0-c81f3e2d55.png", "width": 512, "height": 512, "mb": 1 }] },
        { "key": "ui.fx-sparkle", "width": 85, "height": 96, "mb": 0,
          "atlas": { "page": "ui/fx-0", "x": 2, "y": 2, "width": 85, "height": 96 } },
        { "key": "ui.panel", "width": 256, "height": 128, "mb": 0,
          "nine": { "left": 48, "top": 48, "right": 48, "bottom": 48 },
          "atlas": { "page": "ui/main-0", "x": 583, "y": 595, "width": 256, "height": 128 } },
        { "key": "ui.star", "width": 300, "height": 200, "mb": 0,
          "atlas": { "page": "ui/main-0", "x": 2, "y": 2, "width": 256, "height": 128,
                     "offsetX": 20, "offsetY": 36, "origWidth": 300, "origHeight": 200 } }
      ]
    }
  }
}
```

| Field | Rule |
|---|---|
| `bundle.pages` | Optional, sorted by `id`: `{ id, path, width, height, mb, astc? }`; `astc` is `{ path, mb, width, height }`, the KTX2 of the page, and any other shape reads as absent. `id` is `<bundle>/<group>-<index>`; `path` follows the `path` rule of a file; `mb` is `width × height × 4 / 1 048 576`. |
| `file.path` | Present on a loose texture, a font and a sound; absent on a packed texture. |
| `file.atlas` | `{ page, x, y, width, height }`, in that order. `page` is a page id of the same bundle, never a file name; `x`, `y`, `width`, `height` are the pixels on the page. Without the four fields below, `width` and `height` equal the file's own, so `nine` stays valid as it is. |
| `atlas.offsetX`, `atlas.offsetY` | Optional: x and y of the frame's first column and row inside the original image. Written only for a texture the packer trimmed. |
| `atlas.origWidth`, `atlas.origHeight` | Optional: the size of the original image (the file's own `width` and `height`). All four trim fields are there together or none is; none means the frame is the whole image, as in every manifest written before trim. The loader reads each as a finite number of 0 or more and keeps them only when all four pass: `offsetX: 0` is kept, three of four are all dropped. A `nine` texture never carries them. `renderer.sync.textures.slice` takes the frame as it is and answers the original size (`orig`) with the cut at its offset (`trim`), so a trimmed sprite keeps its size and its place. |
| `atlas.sourceWidth`, `atlas.sourceHeight` | Optional, both or none: the size, in source px, of what the frame holds. Written only when the pack made the frame smaller (see "Drawn size"): then `width` and `height` are atlas px and smaller. A trimmed frame keeps `offsetX`, `offsetY`, `origWidth`, `origHeight` in source px, and `sourceWidth × sourceHeight` is the cut. An untrimmed one: the source size. The loader drops an incomplete pair, a value that is not a whole number above 0 and a value below the frame's own size, as it drops an incomplete trim. |
| `file.mb` | `0` for a packed texture: its page carries the cost. A loose texture the pack shrank has the cost of the smaller image, and `width` and `height` stay the source size. |
| `file.twin` | Optional, version 2 only (F302): 32 lower-case hex chars (128 bits). Written on a loose texture (`path`, no `atlas`, no `kind`, no `drawnLarge`, its bundle not a `<b>@large`) when at least one other such texture of the pack, in any bundle (the same one included), has the same id: the first 32 hex chars of SHA-256 over `<webp sha256>\|<ktx2 sha256 or "">\|<width>x<height>\|<drawn or "">\|<mips ? 1 : 0>\|<nine as l,t,r,b or "">`, from the full SHA-256 (64 hex chars, not the ten of a file name) of the files it wrote and its source size. A picture with no partner gets no field, so a pack without such pictures writes the bytes it wrote before. The loader keeps it only as 32 lower-case hex chars and drops it on a version 1 manifest. See "Shared pictures (F302)". |
| `bundle.mb` | Pages + loose textures + font pages + audio bytes. `usage()` reports it unchanged. |
| Order | Bundles by name, pages by id, files by key. Field order of a file: `key`, `path`, `kind`, `width`, `height`, `mb`, `mips`, `astc`, `twin`, `pages`, `nine`, `drawn`, `drawnLarge`, `atlas`. |

## Tiers and the boot sequence

| Tier | When it loads | Can it be unloaded |
|---|---|---|
| `boot` | awaited in `onStart` | no |
| `core` | started in `onStart`, not awaited | no |
| `scene` | with the scene the node names | yes: by the budget; with `release: "leave"` also once the scene left |
| `feature` | with any node of the feature's flow | yes |
| `lazy` | only on request | yes |

`onStart` reads `assets`, `scenes` and `flows` from `flow.features.all()`, gets the manifest,
builds the key index, and warns once per bundle a feature declares that the manifest does not
carry, or whose tier or release (absent means `"budget"`) disagrees with it. A dev build also
warns once per manifest bundle with a `parent` whose feature nobody registered (`fix: 'List it in
features: [...] of "episodes".'`); a flat feature's and a layer's bundle are not checked. A
manifest that cannot be read rejects `onStart` in a browser; headless it is a warning and an
empty manifest.

A sub-feature without flows (a `kit`) has a `feature`-tier bundle nothing enters: give it tier
`core`, or name it in a scene's `bundles`, or its art and strings wait for a texture miss.

## Loading one bundle

One running load per bundle; every caller that joins it is a waiter. A caller that meets an
aborted load waits for its rollback and looks again; an `unload` or a stop in the meantime ends it
with an `AbortError`, also one that comes after the last fetch, while a picture is decoded or a companion
loads. A texture asked for while a load ran starts none of its own; when that load is aborted,
`renderer` is told its keys, so a view that still draws them asks again and the bundle loads (F287). The `reason` of `assets:bundle-loaded` is
the reason of the caller that started the load — a later waiter changes nothing. A caller's
`signal` rejects only that caller with an `AbortError`; when the last waiter leaves, the shared
controller aborts the fetches and the record goes back to `idle`.

A file is loaded by what the manifest says it is: a texture is fetched, decoded and uploaded; a
font reads its `.fnt` as text and uploads every page it lists; an audio file is kept as the raw
`ArrayBuffer` with the MIME type its extension names (`.m4a` is `"audio/mp4"`, anything else
`"audio/mpeg"`) and is never decoded here. A packed sound keeps its extension, so it keeps its type.

A packed bundle starts one load per atlas page first (fetched and uploaded with no borders). A
packed file waits for its page and becomes `io.sliceTexture(page, atlas, { nine })` (the manifest's
`atlas` is passed as it is, trim fields included): nothing is
fetched twice in one load. A page id the bundle does not list fails the file with
`[game] assets: file "ui.icon-coin" of bundle "ui" names page "ui/main-9", which the bundle does
not list.\n  Run "bun run assets:pack".`; a page that fails rejects every file on it with the
usual message, naming the page path and the status. A file with neither `path` nor `atlas` fails
with a message naming its key.

Every file that settles, loaded or failed, sends `assets:bundle-progress` with `loaded` (the
settled files so far) and `total` (the files of the bundle). A font counts once, when its `.fnt`
and all its pages are there. A page is not a file: the files of one page settle together, when
their slices exist. The last one of a load has `loaded === total`, and
`assets:bundle-loaded` comes after it. The files of an aborted load send nothing, so a loading bar
never moves for a load that will not finish.

The companions registered when a load starts load next to its files, and the bundle counts as
loaded only after them (Companions). On success the assets are stored,
`renderer.sync.textures.invalidate` is called with the keys of the bundle, the event goes out, `time.wake()` lifts the idle frame cap — the picture changes now —
and the budget is enforced. On failure every texture made so far is
destroyed (slices and loose textures first, then the pages, then the font pages, as on unload), every companion of the load gets its `unload`, the record goes back to `idle`, `ctx.log.error("assets: bundle failed", { bundle, file,
status, contentType }, error)` is written, the exception as the third argument, and every waiter rejects with
`[game] assets: bundle "board" failed at "features/board/assets/cell.png" (404).` When the
response had a `content-type`, it follows the status: `(200, text/html)`. An abort is not
a failure and is never logged.

### In the performance log of an agent build

An agent build (`__MOKU_GAME_AGENT__`) writes each bundle load into `renderer.monitor` (F260). Every file the load
fetches is one `bundle` event, written when the file is ready; a slice of an atlas page fetches nothing and has no line:

```json
{ "bundle": "ui", "action": "file", "key": "ui.panel", "kind": "image", "bytes": 48213, "fetchMs": 31.5,
  "decodeMs": 9.25, "source": "network", "startT": 812.4, "boot": true }
```

| Field | What |
|---|---|
| `key` | The asset key; the page id for an atlas page; the font's key for a font's `.fnt` and for each of its pages; the URL for the manifest. |
| `kind` | `"image"` (a loose picture, a font page), `"ktx2"` (the ASTC file of a marked picture), `"page"` (an atlas page), `"font"` (the `.fnt`), `"audio"`, `"json"` (the manifest: `bundle` is `null`). |
| `bytes` | The size of the body read; for the manifest, the `decodedBodySize` of its resource timing entry, `null` without one. |
| `fetchMs` | From the request to the body read; for the manifest, to its parsed JSON. |
| `decodeMs` | The decode step: image decode and `createTexture`, or `readKtx2` and `createCompressedTexture`. `null` for a font (`text` parses and installs it later, at its first use), a sound (never decoded here) and the manifest. |
| `source` | From the URL's `PerformanceResourceTiming`: `"cache"` when `transferSize` is 0 and `decodedBodySize` above 0, `"network"` when `transferSize` is above 0, else `null` (no entry, or a cross-origin file without timing). The page keeps 2000 resource entries from the first load on. |
| `startT` | Page ms (`performance.now()`) at the request of the file. |
| `boot` | Added by the monitor: `true` before the first drawn frame. |

A KTX2 that did not load writes no line: its WebP's line follows. The bundle's own line (`action: "load"`) adds the
files and bytes the load read, `ms` from the request until every file and page was ready, and `startT`, the page ms of
the request: `{ bundle, action: "load", tier, mb, reason, files, bytes, ms, startT }`. Each texture a load makes gets
its key as its source's `label` (the page id for a page), so the renderer's `upload` events name it. Once the `boot`
tier is in, `bootTiers` marks the page `moku:assets-ready`, which the monitor writes as `boot:assets-ready`. Nothing of
this runs in another build.

## Preload and budget

The `flow:rest` hook marks the release (below), enforces the budget and rebuilds the background
queue. The walk is
breadth-first over `flow.describe()` from the current node, at most `preloadDepth` edges:
`"node"` and `"map:node"` move inside the flow, a node with `subFlow` adds the start node of that
flow at the same distance, a node with `slot` adds the start nodes of `graph.slots[slot]`, and
`"exit:name"` continues on the parent frame taken from `flow.state().stack`. Bundles come out
ordered by distance, then by name; the `lazy` tier, a `"leave"` bundle nobody holds, what is
loaded and what is loading outside the running queue are skipped. A scene of the walk names its
bundles for the committed state of now (`model.store.snapshot()`); a `bundles` that throws there
costs only that scene's extra names. A rest at the place of the last walk (the node and the
frames below it), with the same committed trees, graph, manifest, scenes and depth, walks nothing:
it takes the last order and only filters it again, since what is loaded and the budget move; at
such a rest the look-ahead allocates nothing (F196, `__tests__/perf/look-ahead.perf.ts`). The queue stops at the first bundle that would break the budget —
preload never evicts. A rest node with the same neighbourhood keeps the running queue, so a node
the graph comes back to often (a splash that commits its progress through a transit node) does
not restart its loads. A different neighbourhood replaces the queue and aborts the old one. A
fast walk skips the preload.

`enforceBudget` runs after every load and at every rest node: while `usedMb > textureBudgetMb` it
unloads the bundle with the smallest use counter that is not pinned, not named by the mounted
scene (`sceneBundles`), a leaving scene or the scene being built (`sceneComing`), not rested on
through `ready` (F190), not `boot` or `core`, not loading and not in the queue, with reason
`"budget"`. It does not read `release`. When nothing may go it writes one warning
naming the five heaviest loaded entries, loose files and atlas pages together (a page row reads
`page "ui/main-0"` with its `mb`) — the cure is smaller art or a split bundle.

**What a megabyte of the budget is (F189).** A texture costs `width × height × 4` bytes, its mip chain included
(`mb` of the manifest): once in the decoded image until its first upload, once on the GPU after it, since `renderer`
closes the decoded `ImageBitmap` as soon as the texture is on the GPU. The budget therefore counts a texture once,
also on WebKit, which charges a page for both copies: before F189 every loaded texture cost twice its `mb` there
(an open `ImageBitmap` is graphics memory of the page in WebKit, 4 bytes a pixel, measured). A lost device now reloads the page (see
the renderer's "Decoded images"). Every lost device is noted (`renderer:device-lost`): once the renderer draws again,
on a restore or on the renderer's own recovery when the reload did not happen (F293), every bundle loaded at that
moment that holds pictures is unloaded and loaded again from its files (reason `"request"`; a bundle of sounds alone is left alone), so no freed image is drawn as a transparent
picture on the new device. Decoded sounds are not in the budget: see the `audio` plugin.

**A drawn bundle is never evicted (F184).** Before a bundle becomes the victim the budget asks
`renderer.sync.textures.used(keys)` with the bundle's keys: a bundle with a key a sprite or a
nine-slice view draws now (the magenta placeholder of an unanswered key included) stays. The pass
after a load never takes the bundle that load just published either. Everything left in use means
the warning above and no eviction: the budget never destroys a texture still bound to a view, and
two drawn bundles that do not fit together load once each instead of evicting each other forever.

**The reload hold.** Four consumers take textures that `renderer` does not track by view:
particles, filter inputs, inline images in text and the leave loader. For their bundles a texture
miss guards the loop: when a key misses for a bundle the budget unloaded since the last rest, the
bundle is held from then on and is never a budget victim again, and the first time per bundle (per
session) one warning goes out: `assets: a view asked again for a bundle the budget unloaded`
`{ bundle, budgetMb }`. So such a bundle costs one evict/reload at most. A rest ends the "since"
window, not the hold: a held bundle stays held until it leaves another way (`app.assets.unload`, or
`release: "leave"`). A bundle asked again only after a rest that followed its eviction is not held.

The pinned bundles of a node are what its scene names — its `bundle`, then what its
`bundles(state)` returns for the committed `player` and `session` of `model.store.snapshot()` —
and the `feature`-tier bundles of its flow's feature. A node without a scene keeps the scene of the
node before it. A `bundles` that throws fails the `load` stage, and flow rolls the node back.

**`release: "leave"`.** A loaded `"leave"` bundle is unloaded with reason `"leave"` once nothing
holds it. Held: pinned, named by the mounted scene (the last `sceneBundles` list), named by the
scene being built aside (the last `sceneComing` list, from the build start to the swap), named by a
scene that left while anything still carries `Exiting` (its elements play their exit), rested on
through `ready` (F190, above), its feature on the stack (a frame — the outer frames of a sub-flow too — whose node's owner in
`flow.describe()` is that feature; a node of the parent does not hold the child's bundle), or a
permanent tier. `flow:rest` fires before the arriving node's stages, while its bundles are not
pinned yet, so a live rest only marks the release; the arriving node's `load` stage runs it right
after it pinned its own bundles. A bundle the arriving scene names is therefore never released on
the rest that leads into it. A bundle only the outgoing scene named is not released at a rest at
all: it is a leaving scene's, held while its elements play their exit (F51). The system
`assets.leave` of phase `sync` lets each loaded `"leave"` bundle of a leaving scene that nobody else
holds go at the first `sync` that finds nothing carrying `Exiting`; there its feature on the stack
holds only a `feature`-tier bundle, so a scene's bundle goes with its scene also while another scene
of the same feature shows, a re-read of the same scene at a later node of its feature included. A
bundle no scene ever named (warmed ahead through `assets.warm`) is not a leaving scene's: the rest
path above holds it while its feature is on the stack. It runs after the reconcile of
`layout`, so an exit that starts only in the frame after the switch (a root both scenes list, whose
memory leaves when the state moves on) still holds the bundle (F51b); a scene that leaves with no
exit lets it go in the frame after the switch. A fast walk marks nothing; a transit node marks
nothing. A running load is never aborted by the release.

**A drawn `"leave"` bundle waits (F246).** Before either release unloads a bundle it asks
`renderer.sync.textures.used(keys)`, as the budget does (F184): a bundle a sprite or nine-slice view
draws now stays, so a picture still in flight after its scene stopped naming the bundle (a reward
that flies to a button) never turns into the magenta placeholder. A dev build warns
`assets: a "leave" bundle is drawn when it would be released; it goes once nothing draws it`
`{ bundle }`, once per bundle. Either kind is kept on a list that `assets.leave` asks again in
every `sync`, drawn frame or not: it goes at the first `sync` no view draws it, or leaves the list
when something holds it again (a scene names it) or it went another way. The one a leaving scene
dropped is held as at its scene's leave; the one the rest found drawn (a closed sheet's pictures
still playing its close over a board that then stands still) is held as at a rest, by any feature on
the stack, and goes about a frame after its close ends, not at the player's next tap (F295). The
lists are empty in normal play and cost two length reads; a frame with a bundle on one walks its
keys and allocates nothing; no frame is drawn for it. The four consumers outside the view table (particles,
filter inputs, inline images in text, the leave loader) do not count, as for the budget.
The preload fetches a `"leave"` bundle only while it is held, so entering its feature from outside
waits for its load. `"leave"` adds a way out, never a protection: the budget may still evict the
bundle, and `app.assets.unload` works as for any other.

### Shared pictures (F302)

The pack gives every loose picture whose written WebP and KTX2 and load options (`width`, `height`, `drawn`, `mips`,
`nine`) equal another loose picture's the same `file.twin` (the ward room of two episodes, the window page of the
memory and of the pages). At run time `state.shared` keeps one entry per live shared texture by its id:
`{ texture, owners, mb }`, where `mb` is what the texture cost when it went up (its `astc.mb` when it was loaded as a
KTX2, else the file's `mb`).

- **Load.** A picture with `twin` whose id is in `state.shared` takes that texture: one more owner, nothing fetched,
  decoded or uploaded, no monitor `file` line. Its bundle's `mb` counts it at the entry's `mb`, as if it had gone up
  the way its creator did. Any other picture loads as before.
- **Finish.** Before a load is published, each picture with `twin` that loaded its own copy, in manifest order,
  registers it (`owners: 1`) when nobody holds its id, or, when a load that ran at the same time finished first (or an
  earlier file of the same bundle registered it), becomes one more owner of the entry and its own copy is destroyed,
  never drawn. Two twins in one bundle, boot tiers loaded together and a reload all end with one texture; the extra
  fetch is the price, not memory. A shared texture keeps its creator's key as its label, so renderer upload records
  name the creator.
- **Unload** (request, budget, leave, restore) **and rollback.** A key held through `state.shared` gives its owner back,
  but only while the entry of its id still holds that very texture; the last owner destroys it. A rollback never
  destroys a texture another bundle holds. `renderer.sync.textures.invalidate` and the event name the bundle's own keys
  as before.
- **Stop.** After the loaded bundles are released, every texture left in `state.shared` (owners held by running loads)
  is destroyed once; their rollback finds no id.
- **Device loss.** The reload unloads every bundle with pictures, then forgets what is still in `state.shared` (held by
  a load that was running at the loss) without destroying it, so no reload takes a texture of the lost device; the
  reloads share again. A load that was running at the loss and took a shared texture before it is re-pointed at its
  publish: a key whose texture the entry of its id no longer holds takes the live entry a reload registered, or, with
  none, loads its own copy, which it then registers. It never publishes a texture of the lost device.
- **Budget.** `usedMb` is `Σ (record.mb − record.sharedMb)` over the loaded bundles plus `Σ entry.mb` over
  `state.shared`: a shared texture counts once. Evicting a bundle whose shared texture another bundle holds frees
  nothing for it, and the pass takes the next victim. `usage().bundles` rows keep `record.mb`.

The `--pack` summary prints `<n> loose pictures share <m> textures (twin)` when any were marked. Atlas frames, font
pages, sounds and dev (v1) manifests never share; the pack still writes each file once per bundle.

## Companions

A `BundleCompanion` is a `load(bundle): Promise<void>` and `unload(bundle): void` pair that loads
and unloads with every bundle; `i18n` registers one so the lazy strings of a sub-feature travel
with the bundle named like it. `i18n` adds it in its own `onInit`, only when `assets` is composed
(`if (ctx.has("assets"))`): `assets` registers before `i18n` in the screen order, so the companion
is there before the boot and core tiers load.

| Guarantee | Rule |
|---|---|
| Load | Called once per load of a bundle, with its name, started before the files. The bundle counts as loaded — `assets:bundle-loaded`, every waiter of `load`, a node entry, a scene's switch, a restore, a `safeNode` recovery — only after it resolved. Every bundle, so a companion resolves at once for one it has nothing for. Never for a bundle that is already loaded. |
| Failure | A rejection, or a synchronous throw, fails the bundle like a broken file: its files are destroyed, every companion's `unload` runs, every waiter rejects, `assets: bundle failed` is logged. |
| Unload | Synchronous, once per release: budget, request, leave, after the textures are destroyed and before the event; also after a failed or aborted load, so it is safe for a bundle the companion holds nothing of. A throw is logged (`assets: a companion failed to unload`, the exception as the third argument) and the next companion still runs. |
| Hold | Optional `holds(bundle, keys): boolean`. While a companion answers true for a loaded bundle, the budget passes it over and a `"leave"` release keeps it, as for a bundle a view draws, and asks again in every `sync` (F310). `keys` is the bundle's frozen key list. `assets.unload` does not ask. Asked on every budget pass and release check: it must be cheap and allocate nothing. `effects` answers true while a live particle instance or orphan draws with one of the keys. |
| Headless | No call at all: no bundle really loads, and every bundle of the manifest counts as loaded. |
| Stop | `onStop` forgets the companions without calling `unload`: their plugin stopped before `assets`. |

## Dev hot swap

Dev builds only. The hook body sits inside the inline dev guard, written as a positive branch
(`typeof __MOKU_GAME_DEV__ !== "undefined" && __MOKU_GAME_DEV__`): a production `define` folds it
and `swap.ts`, `stamp.ts` and `paths.ts` leave the bundle. Bun 1.3.14 keeps code that follows a folded early `return`, so
the guard is not written that way. The keys watch of `moku-game dev` writes `.moku/assets-stamp.ts`, whose default export is
an `AssetStamps`: `files` maps every asset file of the game to its `size:mtimeMs`, `changed` lists
the paths the last batch changed. `ui` forwards the module on the global `ui:hot-swap`, and
`assets` hooks it with no `depends` on `ui`, as `effects` does. New bytes are swapped in place;
a changed set of files reloads the page; a file that cannot be read keeps the old asset.

```ts
// .moku/assets-stamp.ts after a save of fx-spark.webp
export default {
  files: {
    "features/ui/assets/font-body.fnt": "1810:1791536000000",
    "features/ui/assets/fx-spark.webp": "2554:1791536552578"
  },
  changed: ["features/ui/assets/fx-spark.webp"]
};
```

| Step | Rule |
|---|---|
| Which files | Every path whose stamp differs from the `files` map applied last (`state.stamps`). The first update after boot has no map, so `changed` stands. |
| Reload instead | A path of the manifest (a file or a font page) that is not in `files`, or a changed path that the manifest does not know and that is a new asset: a new file, a removed file, a rename, a changed nine-slice tag. `ctx.log.info("assets:swap-refused", { reason })`, then `location.reload()`. Nothing is replaced. A hook cannot refuse by throwing: the core bus catches what a hook throws. |
| A new asset | An unknown changed path is one when it lies under a folder the manifest names (the path cut after its `assets/` segment; a path with none gives its own folder, and every bundle's `<dir>/assets/`), where the scanner reads a top-level owner (`<layer>/assets/…` or `<features>/<feature>/assets/…`: `assets` is its second or third segment, and any folder counts, since the page knows neither the layers nor the features folder), or under the `assets/` of a new owner of a home: `<home>/<name>/assets/…`, where the homes are every bundle's owner folder and the folder that holds it. The owner folder is the bundle's `dir`; without one (a flat feature, a layer, an older manifest) the part of its first file path before `/assets/`, and `features/<feature>` for a bundle with no file. So the first file of a new sub-feature at any depth reloads too. An image under `<owner>/<kind>/assets/` reloads the page although the scanner never reads it, an accepted false positive. |
| Ignored | The watch stamps every image of the game tree. Any other unknown path is ignored, changed or not: a favicon at the root, `features/home/outside.webp`, an image of `web/`. |
| Not loaded | Nothing happens: the next load fetches the new bytes, the dev server answers `no-store`. A bundle that is loading is swapped after its load settled. |
| A texture | Fetched, decoded and uploaded through `io`, with the nine-slice, the mipmaps and (dev) the drawn size of its manifest entry, and stored under the same key. Then the old texture is destroyed. It gets no `size`: dev serves the sources, never shrunk, and the entry still holds the size from before the save, so a picture the artist saved smaller answers the size of the new image. |
| A font | A changed `.fnt` or a changed page reads the whole font again, once. Then the old pages are destroyed. |
| A sound | The bytes are fetched again and stored under the same key. |
| The manifest | `width`, `height` and `mb` of a texture (its chain with `mips`) and of a font page come from the decoded image, the font `mb` from its pages, the bundle `mb` from its files and atlas pages. Then `enforceBudget` runs. |
| After | `renderer.sync.textures.invalidate(keys)`, `time.wake()`, then `assets:replaced`: one event per bundle per swap. |
| Unloaded on the way | A bundle that left while its files were fetched gets nothing: the new textures are destroyed and no event goes out. |
| A failure | Every changed file of a bundle is loaded before one is stored. When a fetch, a decode or a parse fails, `ctx.log.error("assets:replace-failed", { path }, error)` is written and the bundle keeps its old textures, fonts and bytes: the new textures of that bundle are destroyed, nothing is stored, no `assets:replaced` goes out for it, and the page does not reload. `state.stamps` records the new stamp all the same, so the broken file is not read again until it is saved again; its next good save swaps. The other bundles of the same swap are still replaced. |
| A replace that breaks | A throw after the files arrived (from a destroy, the views or the budget) leaves a state nobody knows: every file of that bundle is logged as `assets:replace-failed`, the page reloads and the swap stops. |
| Order | One swap at a time (`state.swapping`): the swap of a second save starts when the first one settled. |

The reload is one private function over `globalThis.location?.reload()`. `createHandlers(ctx,
reload)` takes a replacement as its second argument: the kernel passes none, a test passes a spy.

Limits: a `.fnt` that starts naming another page file is seen only when that page file is new,
which reloads. The `mb` of a sound is not written again. There is no swap in `--packed` mode, in
a built game and headless.

## Events

| Event | Payload |
|---|---|
| `assets:bundle-progress` | `{ bundle, loaded, total }` |
| `assets:bundle-loaded` | `{ bundle, tier, mb, reason: "boot" \| "enter" \| "request" \| "preload" }` |
| `assets:bundle-unloaded` | `{ bundle, tier, mb, reason: "budget" \| "request" \| "leave", keys }`; `"leave"`: its feature left, or a scene that named it finished its exit (`release: "leave"`). After a lost GPU device every loaded bundle with pictures, of any tier, goes with `"request"` and is loaded again at once (F293) |
| `assets:replaced` | `{ bundle, keys }`, dev builds only |

No plugin event belongs to `ready`: it posts the world event `{ type: "ready" }` into `flow.inbox`,
which a rest node takes when its `inbox` lists `"ready"` (see "Resting on a load: `ready`").

`assets:bundle-progress` is for the game, and for `scenes`: during a live switch whose leave loader
is a projection, `scenes` listens to it and feeds that loader the share of the switch's bundles
loaded (scenes README, "The switch it reads"). A game's own hook comes after the one of `scenes`
(the kernel awaits each handler of an event in plugin order), so it runs a microtask after the
emit. A splash screen fills its loading bar from it.

```ts
createPlugin("loadingBar", {
  depends: [assetsPlugin],
  createState: () => ({ share: 0 }),
  hooks: ctx => ({
    "assets:bundle-progress": ({ loaded, total }) => {
      ctx.state.share = loaded / total; // 0.25, 0.5, 0.75, 1 for a bundle of four files
    }
  })
});
```

`keys` names every asset the bundle carried, so `text` drops the fonts it installed and `audio`
drops the buffers it decoded, per key. For a `<bundle>@large` they are the `<key>#large` keys of its large copies, in a
dev build too (see "Two sizes of one picture").

`assets:replaced` comes after a dev hot swap replaced files of one loaded bundle. `keys` names
the assets with new bytes: `texture(key)`, `font(key)` and `audio(key)` answer the new object, and
the old textures are destroyed. A plugin that built something from one of those keys drops it and
builds it again.

```ts
// The audio plugin drops the buffer it decoded from a sound a dev save replaced.
hooks: ctx => ({
  "assets:replaced": ({ keys }) => {
    for (const key of keys) ctx.state.decoded.delete(key); // the next play decodes the new bytes
  }
}); // a save of features/ui/assets/click.mp3 sends { bundle: "ui", keys: ["ui.click"] }
```

`onStop` emits nothing: a teardown context has no `emit`.

## Headless

No `io` and a renderer that does not draw: the manifest is read and nothing else. `load` and `warm`
resolve at once, `isLoaded` is `true` for every bundle of the manifest, `texture` is `undefined`, the
`load` effect resolves `{ loaded: [], mb: 0 }`, the `ready` effect answers `true`, and there is no
preload, no event and no budget work.

## Files

| File | What |
|---|---|
| `index.ts` | The `createPlugin` call and the default config. |
| `types.ts` | Config, State, Events, `Api`, `AssetsIo`, `AssetStamps`, the manifest types and the authoring types. |
| `state.ts` | `createAssetsState`. |
| `api.ts` | `createAssetsApi`, `lookupTexture` (the function the texture provider stands on) and the silent lookups behind `font` and `audio`. |
| `handlers.ts` | The `flow:rest` hook and the dev `ui:hot-swap` hook. |
| `lifecycle.ts` | `connectAssets` (onInit), `startAssets` (onStart), `releaseAll` (onStop), the enter callback, the `load` effect and the registration of the `ready` effect. |
| `bundles.ts` | `defineBundles`, the `load` and `ready` descriptors and `bundlesFor`. |
| `ready.ts` | `warmBundle` (the body of `warm`: load, then `renderer.sync.textures.upload`, one warm per bundle in `state.warmed`) and `answerReady` (the handler of the `ready` effect, `state.readyFailed`, the inbox event `ready`), `stepReady` (the body of the system `assets.ready`: the wait for a warm view in work, `READY_WARM_CAP_MS`, and for the pipeline warm-up at rest). |
| `manifest.ts` | `parseManifest` (versions 1 and 2), `indexKeys`, `keysOfBundles`, `indexLargeKeys` (the `<key>#large` of every picture with two sizes), `kindOf`, `resolveBaseUrl`, `fileUrl`, the options a texture is made with (`sliceOptionsOf` for a frame of a page, `sourceOptionsOf` for a source the dev server serves, `textureOptionsOf` for a loose file of a pack), and the megabyte arithmetic `textureMb` and `sumMb`. |
| `tiers.ts` | `loadBundle`, `bootTiers`, `isPermanent`, and the loaders of one file: `loadImage`, `loadFont`, `loadSound`. |
| `stamp.ts` | The stamp of the keys watch: the type guard `isAssetStamps`, `stampsOf` (the stamp out of a `ui:hot-swap`) and `changedPaths`. |
| `paths.ts` | The paths of the manifest for the hot swap: `indexPaths`, `refusalOf` (why the page reloads instead) and `batchesOf` (the changed files by bundle). |
| `swap.ts` | The replace itself: `createSwap` (the handler behind `ui:hot-swap`), one bundle after another. |
| `preload.ts` | `bundlesOfNode`, `neighbourhood`, the background queue. |
| `budget.ts` | `usedMb`, `bundleKeys` (the frozen key list of a bundle), `pickVictim` (skips a drawn or reload-held bundle), `enforceBudget`, `unloadBundle` (it forgets the bundle's warm), `releaseAssets` (slices, then pages, then font pages; a shared texture gives an owner back through `giveBack` of `shared.ts`, F302), `releaseLeftBundles` (the release a rest marked), `nameSceneBundles`, `nameComingBundles`, `isHeld`, `featuresOnStack`, and `releaseSceneLeft` (the body of the system `assets.leave`). |
| `shared.ts` | The textures loose pictures with the same `twin` share (F302): `takeShared` (a picture whose twin is loaded takes it), `repointTaken` (a taken texture a device loss forgot, re-pointed at publish), `shareOwnCopies` (register or swap an own copy before publish), `sharedMbOf` and `giveBack` (an owner back only while the entry holds that very texture). Imports types only. |
| `inspect.ts` | The `game.assets` and `game.warming` sources of the `/inspect` door. |
| `api.ts` → `renderer/sync/asks.ts` | Not public: `lookupTexture` latches the renderer's missing-key warning of a key whose bundle loads (`quietMissing`), and `warnLargeMissing` stays silent inside a quiet ask of the renderer (`asksQuietly`), keyed by the app's `sync.textures`. |
| `warming.ts` | `warmingOf` (what the warms in flight of a state wait for), `shareWarming` (a dev build's API factory shares the reader, keyed by the API) and `readWarming` (the body of `game.warming`). |
| `browser.ts` | The default io: the global `fetch`, `createImageBitmap`, `renderer.sync.textures` (`create`, `slice`, `destroy`). |
| `scan/` | Build time only, reachable through `@moku-labs/game/assets`: the walk, the key rule, the image and font readers, the two emitters and the CLI. |
| `scan/pack/` | Build time only: the production packer behind `--pack` (`pack`, `groups`, `layout`, `cells` (the layout of a compressed page), `compress` (its KTX2 and its report), `edge` (how it compares), `trim`, `shrink`, `large`, `encode`, `astc` (astcenc), `marked`, `ktx2`, `names`, `cache`, `copy`, `repeats`, `notes`, `shared` (the `twin` ids of loose pictures, F302)). The only place that imports `sharp` and `maxrects-packer` (lint rule L11). |

## What the scanner reads

The scanner reads the `assets/` and `assets.ts` of every feature owner, and of every layer of
`--layer` after the features. A layer is keyed by its mapped name: `shared/assets/button/primary.png`
with `--layer shared=ui` is `ui.button.primary`, in the bundle `ui` whose `feature` is `"ui"`.

The owners come from `findFeatureOwners` of `src/project/features.ts`, by folder structure alone
(no door is parsed): every folder of the features folder, and inside an owner every folder that is
not a kind folder (`flow/`, `views/`, `assets/`, `strings/` …) and has a door `index.ts` and
resources of its own (`assets/`, `assets.ts` or `strings/`), at any depth.
`features/episodes/ep01/assets/ward/room.png` is `ep01.ward.room` in the bundle `ep01`, whose
`feature` is `"ep01"`, `parent` `"episodes"` and `dir` `"features/episodes/ep01"`; only a
sub-feature's bundle carries `parent` and `dir`. The parent's `assets/` never holds a child's
files. A sub-feature with `strings/` and no file gets a file-less bundle; a code-only sub-feature
(a door and no resources, listed by its parent or not) is no owner and gets none. One feature name
in two folders (`features/episodes/kit` and `features/minigames/kit`) is one scan problem naming
both folders, and nothing is written. A layer mapped to any owner's name, a sub-feature's too, is
refused. A direct child folder of an owner with `assets/` or `assets.ts` but no door is a note:
`the folder "features/episodes/ep03" has assets but is no feature: its files are not in the
manifest. A sub-feature needs a door index.ts.` `release` and `mipmaps` of `assets.ts` are checked
here (Authoring helpers).

| File | Becomes |
|---|---|
| `.png`, `.webp` | one texture per file |
| `.fnt` with its `.png` pages | one font: the key is the `.fnt`'s, the pages are listed under it and are never keys of their own |
| `.mp3`, `.m4a` | one sound, sized by its bytes. `.m4a` is AAC in an MP4 container |
| `.aac`, `.ogg`, `.opus`, `.wav`, `.flac`, `.ttf`, anything else | left out with a note. Only MP3 and AAC in MP4 decode on every target WebView (a raw ADTS `.aac` has no container), and text is drawn from bitmap fonts |

`click.mp3` next to `click.m4a` is one key from two files: the scan fails and names both.

A nine-slice texture carries its borders in the file name. The key drops the tag.

| Tag | Borders | Example | Key |
|---|---|---|---|
| `{nine=N}` | every side `N` | `panel{nine=48}.png` | `ui.panel` |
| `{nine=H,V}` | left and right `H`, top and bottom `V` | `bar{nine=24,12}.png` | `ui.bar` |
| `{nine=L,T,R,B}` | left, top, right, bottom: the order `textures.create` takes | `sign{nine=30,10,40,20}.webp` | `ui.sign` |
| `{max=N}` | drawn at most `N` units on the longer side (a whole number above 0; see "Drawn size") | `bow{max=56}.png` | `ui.bow` |
| `{max=N,M}` | two sizes: drawn `N` units in one place and `M` in another, `0 < N < M` (see "Two sizes of one picture") | `bow{max=42,128}.png` | `ui.bow` |

Both tags may stand in one name, in either order (`panel{nine=24}{max=56}.png`), each at most once; a tag written twice keeps the whole name and adds a note. `{max}` on a font or a sound is ignored, as `{nine}` is.

Left plus right and top plus bottom must stay below the sides of the image, or the scan fails.
A malformed tag (`{nine=4,5,6}`, `{nine}`, `{max=0}`, `{max=}`, `{max=128,42}`, `{max=4,}`) is not a problem: the key keeps the whole name,
`ui.panel{nine=4,5,6}`, and the scan adds one note for the file. An unknown tag
(`{atlas=ui}`) is still a problem, and so is a fraction (`{nine=12.5}`): its `.` cannot stay in a
key, so the scan fails with a message that names the malformed tag (`Use {nine=N}, {nine=H,V}, {nine=L,T,R,B}, {max=N} or {max=N,M} with whole numbers.`).

Two suffixes are reserved: a declared bundle name may not end with `@large` (`"@large" is reserved for generated
bundles`) and a key may not end with `#large` (`"#large" is reserved for the large copy of a picture`). Both are
scan problems. Any other `@` in a bundle name or `#` in a key stays legal.

`generated/assets.ts` carries `AssetKey` over every kind, plus the narrower `FontKey` and
`AudioKey` next to it, so a text style takes only a font and a sound only an MP3 or an M4A.

## Production packing

Dev stays on the loose pipeline above. A production build packs the same scan and key list into
atlas pages with `--pack <dir>`:

```jsonc
// game package.json
"assets:keys": "moku-game-assets --root src --manifest public/assets/manifest.json --keys src/generated/assets.ts",
"assets:pack": "moku-game-assets --root src --keys src/generated/assets.ts --pack dist/assets"
// a game on the layered layout passes its shared/ layer to both
"assets:keys": "moku-game-assets --root src --manifest public/assets/manifest.json --keys src/generated/assets.ts --layer shared=ui",
"assets:pack": "moku-game-assets --root src --keys src/generated/assets.ts --pack dist/assets --layer shared=ui"
```

| Flag | Rule |
|---|---|
| `--pack <dir>` | Packs on the same scan and key list. `<dir>` belongs to the command: it is created, written and pruned. A folder that holds the game sources is refused. |
| `--manifest <file>` | With `--pack`: where the packed manifest goes, `<dir>/manifest.json` by default. The dev manifest is not touched by a pack run. |
| `--keys <file>` | Written as in a dev run, same bytes: keys do not change between the two modes. The strings compile runs as in a dev run. |
| `--density <n>` | A number above 0, else `[game] assets: "--density" needs a number above 0.`: the canvas px a unit the pack is made for. Without it nothing is shrunk. `moku-game` passes it from `assets.density` of the game config. A dev run ignores it. See "Drawn size". |
| `--no-cache` | Skips the cache, reads and writes. |
| `--no-astc` | Packs the pictures marked by `astc` as WebP only (still loose): no `.ktx2`, no `astc` in the packed manifest, no astcenc needed. `moku-game pack --no-astc` and `moku-game build --no-astc` pass it. See "ASTC 4×4". |
| `--astc-try <page ids>\|passing` | A trial (F275, a debug build only): the frames of the named `main` atlas pages are packed in cells, as KTX2 and WebP; `passing` takes every `main` page with no frame worse than its WebP by more than the limit. An unknown id and an fx page are problems. `moku-game pack`, `build --debug` and `native build … --debug` pass it; a release or store build refuses it. Needs astcenc. |
| `--astc-edge <n>` | The limit of `--astc-try`, 0.97 by default: how much larger the edge error of a frame may be as ASTC than as WebP (the mean colour error, 0–255, over the pixels with alpha 1 to 246, on the worse of greys 244 and 24). Named pages are taken whatever they measure; their worse frames are printed. |
| `--astc-report` | With `--pack`: prints every main page as ASTC and writes no pack. `moku-game astc` passes it; refused with `--astc-try` and `--no-astc`. |
| `--check` | Refused with `--pack`: `[game] assets: "--pack" writes files; drop "--check".` Exit 1. |
| `--layer <folder>[=<name>]` | Repeatable, goes with every mode. Scans `<root>/<folder>/` like one more feature under `<name>` (`<folder>` alone maps to itself). Refused before anything runs, exit 1: no value, `[game] assets: "--layer" needs "<folder>[=<name>]".`; an empty side or two `=`, `[game] assets: "--layer shared=" needs a folder and a name: "<folder>[=<name>]".`; a folder twice, `[game] assets: "--layer" names the folder "shared" twice.` A folder that is missing is a warning, so a typo does not drop the keys in silence. A folder with `/`, `\` or `.`, the features folder, a name with `.`, a name that is also a feature folder and two layers on one name are scan problems. |

`sharp` is an optional peer dependency: a game that packs runs `bun add -d sharp`; without it the
pack stops with `[game] assets: "--pack" needs sharp.\n  Run "bun add -d sharp".`

| Rule | Value |
|---|---|
| Page | 2048 × 2048 at most with its 2 px border, padding and edge copy counted (the packer is given 2046), as small as its content (not a power of two, not square). A frame is at most 2042 px per side. Every group uses the same page size (F198: the A26 measured a page size chosen per group, 1024, 2048 or 4096, no better than fixed 2048 pages). |
| Padding | 2 px between frames and a 2 px border. Each frame's edge pixels are copied 1 px out into it (extrude), so a picture drawn at a fractional place samples its own edge, never transparent black (F105); the rest stays transparent. |
| Trim | A texture that is not a nine-slice is cut to its visible pixels (alpha above 0), grown by 1 px on each side where the image has room: the margin keeps one transparent row or column at a cut edge, so bilinear sampling at the edge of the sprite reads transparent as before. A fully transparent image keeps a 1×1 frame at 0, 0. The manifest's `atlas` records `offsetX`, `offsetY`, `origWidth`, `origHeight`, only when the cut is smaller than the image. A texture with `nine` is never trimmed, and a loose file is not trimmed. |
| Same pictures | Two textures of one group whose cuts hold the same pixels are laid out once: each key gets a frame on the same rectangle of the page, with its own trim fields and its own `nine`, and the pixels are drawn once. A copy of a picture inside a bundle costs no page area. Loose files are not compared. |
| Same files | A texture file read with the same bytes under two or more keys, in one bundle or in several, is named in a note after the summary line of `--pack`: its keys, its bundles, its size and the MB of one copy (`PackResult.notes`). The pack does not fail on it: a copy in another bundle is still packed there, and the game decides which key to keep. Two copies inside one atlas group share a frame (the row above) and are still named. |
| Rotation | Never. |
| Loose by size | A `main` texture with a header side above `LOOSE_SIDE` (1018 px) stays a file of its own and is not laid out; the cap is far below a page (2042 px), so a `main` texture always fits one. The header size decides the group, so a cache hit decodes nothing. |
| Loose by mipmaps | A texture with `mips` stays a file of its own, whatever its key or size: Pixi builds the full chain, and from the second level on the neighbours on a page would bleed into it. The pack check refuses a mipmapped frame. The packed bundle keeps `parent`, `dir` and `release`; a loose mipmapped file keeps `mips` and its chain `mb`. |
| Groups | Per bundle: `fx` holds the textures whose key's last segment starts with `fx-` (`ui.fx-spark`) or that lie in an `fx` folder (`ui.fx.leaf` from `assets/fx/leaf.webp`), whatever their size (a particle emitter binds one page); `main` holds the other textures. The frames of an animation in `fx/` (`ui.fx.coin-spin.0`) go to `fx` too. A stem named `fx` with no folder (`ui.fx`) is not an fx folder. |
| Loose by ASTC | A picture marked by `astc` stays a file of its own whatever its size, also with `--no-astc`: its KTX2 cannot be cut from a page. Marking a small picture takes it off its atlas page. |
| Group of one | Stays loose: an atlas of one file is one request either way. |
| `fx` pages | Exactly one; more is a problem naming the bundle and the count. |
| Oversized | A texture that fits no page is a problem naming the key and `2048×2048`, never loose and never a silent drop. A `main` texture above `LOOSE_SIDE` is out of the group before the layout (see "Loose by size"); an `fx` texture is never loose, since an emitter binds one page and a loose `fx` texture would sample the wrong page in silence. |
| Pages | WebP, `quality: 80, alphaQuality: 80`, composed from the sources decoded to RGBA. |
| Loose textures | A `.webp` source is copied byte for byte; a `.png` source is encoded to WebP q80. A texture the pack shrinks is decoded, resized and encoded to WebP, also when its source is a `.webp`. |
| Fonts | The pages are copied byte for byte and stay PNG (MSDF needs lossless); the `.fnt` is rewritten to name the hashed pages, then hashed. |
| Audio | Copied byte for byte, with the extension of its source. |
| Hash | The first 10 hex characters of the SHA-256 of the written bytes, in every file name. |
| Prune | After writing, every file under `<dir>` the manifest does not reference, except `manifest.json`, is deleted. |
| Determinism | Inputs sorted by key, fixed packer options, `maxrects-packer` pinned: two runs on the same tree and the same `sharp` write the same bytes. |

Before anything is written, the pack checks that every key of the scan landed exactly once (a page
frame or a loose file), that every `atlas.page` names a page of its own bundle, that every frame
lies inside its page and that its original (`origWidth × origHeight`, else the frame's own size)
has the size of its source (so `nine` stays valid). A trimmed frame must lie inside its original
(`offsetX + width ≤ origWidth`, same for y), and a file with `nine` whose frame carries the trim
fields is a problem: `the texture "ui.panel" has nine-slice borders, so it must not be trimmed.`
Every problem goes into one error, then `Fix them and run "bun run assets:pack" again.`, exit 1.

The output folder:

```
dist/assets/
  manifest.json                         # version 2
  ui/fx-0-2a7f9c04e1.webp               # page <bundle>/<group>-<index>-<hash>.webp
  ui/main-0-3b1d55a0c9.webp
  ui/ui.bg-splash-5e0a71bd42.webp       # loose <bundle>/<key>-<hash>.webp
  ui/ui.font-body-7d2c90f1ab.fnt        # font <bundle>/<key>-<hash>.fnt
  ui/ui.font-body-0-c81f3e2d55.png      #   its pages <bundle>/<key>-<n>-<hash>.png
  ui/ui.click-9c4e2b7a10.mp3            # audio <bundle>/<key>-<hash>.mp3, or .m4a for an .m4a
  album/album.card-01-3b1d55a0c9.webp   # a picture marked by astc: its WebP
  album/album.card-01-8e41c07d2a.ktx2   #   and its KTX2 <bundle>/<key>-<hash>.ktx2
```

The cache lives in `node_modules/.cache/moku-game-pack/` under the working directory: one entry
per atlas group and per encoded loose PNG, keyed by the versions of `sharp` and `maxrects-packer`,
the packing constants (the page size, the loose side, the trim margin, padding,
border, extrude, WebP quality) and the members (key, SHA-256 of the source, nine). A hit replays the
frames, with their trim fields, and the bytes with no decode and no encode; a changed source repacks only its group. A miss
decodes every member of the group once. Copies are not
cached. The cache is content-addressed and never pruned.

The command prints one line per bundle and a closing line through the branded console:

```
› packed ui: 2 pages, 0 loose, 2 fonts, 4 sounds, 8.814 MB
› wrote "dist/assets/manifest.json": 3 pages, 8 loose files, 2 fonts, 7 sounds, 2398 KB. cache: 3 of 3 pages.
```

`packAssets({ root, manifest, out, manifestFile, cache })` is the same packer as a function on the
door, for the editor and for tests: it takes the manifest of `scanAssets` and resolves
`{ manifest, pages, loose, bytes, cacheHits, notes, shrunk, savedMb, astc }`. `density`, `astc: false` and an
`astcEncoder` of its own (`AstcEncoder` of the door; without its optional `decode` pages are packed with no comparison),
`astcTry: { pages, edge }` and `dry: true` (nothing is written) are optional. The result also carries `astcTry` and
`astcAtlas`, one report per page. The manifest is the one `scanAssets` gives in memory: the `astcAtlas` marks are not
written to a manifest file, so one read back from disk packs plain.

## Drawn size

A picture is often drawn far smaller than its file. The pack can write it at the size it is drawn at, so the
atlas page and the GPU hold fewer pixels, and every texture still answers the size of its source: a
screen, a `nine` border, a `"cover"` crop and a hit box work as before. The files of the repository are never
written, and `moku-game dev` serves the sources. Two inputs say what is drawn at what size, and one number
says how large a unit is.

**1. Per bundle, in `defineBundles`.** `drawn` maps globs relative to `assets/` to a size in units of the
longer side, or `{ perUnit: p }` for a picture drawn at its own size, `p` source px a unit:

```ts
export const boardAssets = defineBundles({
  "board.family.echo": {
    tier: "lazy",
    drawn: {
      "items/*-dull.png": 42, // the first glob that matches a file wins, in written order
      "items/*.png": 128,
      "panels/frame.png": { perUnit: 4 }
    }
  }
});
```

**2. In the file name.** `{max=N}` is the same as `drawn: N`, written next to the picture, with the same tag form as
`{nine=…}`: `items/bow{max=56}.png`. The key does not include the tag (`….items.bow`), so adding or
changing it never changes a key or `generated/assets.ts`. It sits next to a nine-slice tag in either order
(`panel{nine=24}{max=56}.png`). There is no file-name form of `perUnit`. When both name the same picture,
**the file name wins** over the glob, with no note.

**3. Once, in the game config.** `assets: { density: 3 }` is how many canvas px a unit the pack is made for
(`moku-game` passes it as `--density`). With no `density` nothing is shrunk: pages and loose files are the
bytes they were, and a pack run that finds `drawn` (a glob or a `{max}`) prints one note: `drawn is read only
with assets.density.` A `density` that is not a number above 0 is a config error.

What the pack does with `drawn` and `density` (`D`), for a picture of `w × h` source px:

| Rule | Value |
|---|---|
| Scale | `drawn: n` gives `s = n × D / max(w, h)`; `{ perUnit: p }` gives `s = D / p`. The target is `round(w × s) × round(h × s)`, at least 1 px a side. |
| `SHRINK_AT` | The picture shrinks only when `s ≤ 0.95`: a resample that saves under about a tenth of the pixels costs sharpness for nothing. Otherwise `s = 1`. Never enlarged. |
| `fx` never | A member of the `fx` group (particles) is never shrunk: an emitter sizes its particles by the texture. |
| Order | Decode, trim at the source resolution (with a margin of `ceil(1 / s)` source px, so one transparent atlas px survives), resize (sharp, `lanczos3`, alpha premultiplied: no dark fringe), lay out, compose, extrude. A nine-slice is not trimmed; its whole image is resized and its `nine` stays in source px. |
| Groups | `main`, `fx` and the loose side (`LOOSE_SIDE`) read the target size: a 1600 px background shrunk to 600 joins the atlas. |
| Loose | A shrunk loose texture is written as WebP at the target size; its `mb` is the cost of the target. |
| Cache | The scale is part of a cache entry, so a changed `drawn` or `density` repacks only its group. |
| Summary | The closing line of a pack ends `, shrunk N (−X MB)` when anything was shrunk: `PackResult.shrunk` and `savedMb` (the decoded cost the pictures no longer have; page packing is not in it). |

**What the manifest keeps.** A shrunk picture's frame (`width`, `height`) is in atlas px, and the entry says
what it holds: `atlas.sourceWidth` and `sourceHeight` in source px (see "Manifest v2"); the trim fields stay in
source px; a loose texture's `width` and `height` stay the source size. At runtime a texture answers its source
size (`orig`), whatever size its pixels have: `textureOptionsOf` passes the file's `width × height` as `size` for a
loose file, and a frame with `sourceWidth` gives Pixi that `orig`. The entry also keeps `drawn`, for the
dev warning and the next pack.

**The dev warning.** In a dev build (`__MOKU_GAME_DEV__`; the code is gone from a release build), the renderer checks
the pictures on the stage about once a second. A picture drawn more than 5 % larger than its `drawn`
(a view not on the stage, a hidden one and a held one are skipped) logs once per key:
`renderer: a picture is drawn larger than its drawn size`, with `key`, `drawn` and `onScreen`. It is how an
animated picture or a larger screen shows that `drawn` is too small.

**Limits.** `drawn` is a number the game states, and the pack believes it.

- The visual baselines show screens at rest: a picture that grows in an animation, or that is drawn larger on a screen
  with no visual test, gets a size that is too small. The dev warning catches it when it happens in a dev run; the
  animated and the unseen pictures want an eye check.
- Pixels a unit differ per device. `density` is one number; a phone with more px a unit than it shows the pack at a
  slightly lower sharpness.

`moku-game sizes` prints a `drawn` block per bundle from the visual baselines, ready to paste.

### Two sizes of one picture

A picture drawn small in one place (an item on the board, 42 units) and large in another (the same item in its
window, 128 units) declares both sizes as a pair `[small, large]`, and the screen code keeps one key:

```ts
export const boardAssets = defineBundles({
  board: { tier: "scene", drawn: { "items/*.png": [42, 128] } }
});
// or in the file name: items/bow{max=42,128}.png
```

| Rule | Value |
|---|---|
| Pair | Exactly two finite numbers, `0 < small < large`. Anything else is a scan problem that names the bundle: `the bundle "board" has the drawn size [128,42] for "items/*.png": a pair needs 0 < small < large.` A bad `{max=N,M}` keeps the whole name with a note, as every malformed tag. A name wins over a glob, as for one size. |
| Refused | A pair on a nine-slice (`a nine-slice has one drawn size`) and on a picture marked for ASTC (`a picture with two sizes is not packed as ASTC yet`): both are scan problems. |
| Scan | The entry gets `drawn` (the small size) and `drawnLarge`. Every bundle with a pair gets a generated bundle `<bundle>@large`: tier `lazy`, the same `feature`, `parent`, `dir` and `release` as its bundle (absent: the budget), no files in the dev manifest. `BundleKey` names it, so a scene can write `load("board@large")`. |
| Pack | The small copy is packed exactly as one size `drawn: small` packs, and keeps `drawnLarge`. The large copy is written under the internal key `<key>#large` into `<bundle>@large`, on pages of its own (`board@large/main-0`) or loose, at the scale of `drawn: large` (the source when that scale is above `SHRINK_AT`). It answers the same source size as the small copy, so swapping the two changes no bounds. A loose large copy writes `#` as `~` in its file name (`board@large/board.items.bow~large-<hash>.webp`): a `#` in a URL starts a fragment. Every `#` of a loose file's key is written as `~`, not only the one of `#large`: a key with a `#` of its own (legal) was cut at the fragment and could not be fetched before. |
| No large copy | When the small copy is not shrunk (no `density`, or the picture is no larger than the small size) no large copy is written and the small entry drops `drawnLarge`. `<bundle>@large` is still in the packed manifest, with `files: []` and `mb: 0`, so a scene that names it never meets a missing bundle. |
| Keys | `<key>#large` is never in `generated/assets.ts`: a game names the picture by `<key>`. |
| Notes | A large copy is no "same file" note (one source under two keys is the point) and is not counted as shrunk. |
| Summary | The closing line of a pack ends `, large copies N (X MB)` when it wrote any: `PackResult.large` and `largeMb` (the decoded MB of the large copies at the size they were written). |
| Check | The pack checks that `<key>#large` lies in `<bundle>@large` of its picture's bundle, lands once while the small copy keeps `drawnLarge`, answers the source size, and that `<key>` is in `<bundle>`; a `<bundle>@large` holds large copies only. |

Without a pair, packs, manifests, keys and the CLI output are byte for byte what they were.

#### At run time

| Rule | Value |
|---|---|
| One index | `<key>#large` belongs to `<bundle>@large` in dev and packed alike. A packed manifest lists it; a dev manifest serves the sources and lists no file in `<bundle>@large`, so the plugin adds the key when it reads the manifest (for every file with `drawnLarge`, built once). `renderer.sync.textures.used` and the `"leave"` release read the same keys in both builds. |
| No load on a miss | `texture("<key>#large")` while `<bundle>@large` is not loaded answers `undefined` and does nothing else: it starts no load, never arms the hold of a bundle the budget unloaded, and never warns per key. A large copy is drawn only while the game names its bundle; the view draws the small copy meanwhile. |
| Dev warning | A dev build warns once per bundle when a large copy is wanted and nobody named its bundle: `assets:large-not-loaded` with `{ bundle: "board@large" }`: name that bundle in the window's bundles. A running load of it is no miss to warn about. A dev `<bundle>@large` that is loaded holds no texture (dev draws the source) and stays silent. |
| Large alone (F262) | A window may name only `<bundle>@large`. While `<bundle>` is not loaded, `texture("<key>")` answers the large copy when `<bundle>@large` holds it, and while `<bundle>@large` loads it answers `undefined` and starts no load of `<bundle>`, so the window never holds the small pages too. A dev `<bundle>@large` holds no texture, so in dev the miss loads `<bundle>` as before. A load or an unload of `<bundle>@large` invalidates the keys of `<bundle>` that have a large copy as well, and while `<bundle>` is not loaded a view of one of those keys holds `<bundle>@large` against the release and the budget. The key-to-large-copy map is built once with the manifest: the miss allocates nothing (`lookup.perf.ts`). |
| Texture option | The small copy of every picture with `drawnLarge` is made with `pair: { small: drawn, large: "<key>#large" }` (`CreateTextureOptions.pair`), in dev and release builds. |
| Release | `<bundle>@large` takes the release of its bundle. On the budget (no `release`) it stays loaded like its bundle, so a window opened again over it is warm; the budget takes it as any other bundle. With `release: "leave"` its feature on the flow stack never holds it: it goes at the next rest once no view draws one of its `<key>#large` and no scene, `ready` or node bundle names it. The budget never takes it while a view draws a large copy of it. `assets:bundle-unloaded` names its `<key>#large` keys in `keys`. |
| Read as `<key>` | Particles, filter inputs, inline images of a text and the leave loader read the picture by `<key>`: they get the small copy. |

**Opening a window does not wait for `@large`.** The screen is a projection of the committed state, so a window draws
in the frame after the tap with its small copies, whatever loads behind it, and sharpens once `<bundle>@large` lands.
Name the bundle for a window in one of two ways:

```ts
// The window's scene names it from the committed state: the re-read at the node awaits it, but the window is
// already on screen with the small copies.
defineScene("board", {
  bundle: "board",
  bundles: ({ session }) => (session.window === undefined ? [] : ["board@large"]),
  layers: { cells: {}, window: {} },
  projections: [cells, itemWindow]
});

// Or start the load without awaiting it.
void app.assets.load("board@large");
```

A flow node that lists `<bundle>@large` in its own bundles waits for it before it is entered: do not do that for a
window.

## ASTC 4×4

A large picture costs four bytes a pixel on the GPU as a WebP. Marked for ASTC 4×4, it costs one: the pack writes a
KTX2 file beside its WebP, and a device that draws ASTC (an Android phone or an iPhone under WebGPU) loads the KTX2.
Every other device loads the WebP, so WebGL, a desktop without ASTC and a broken file keep working.

**Marking.** `astc` of a bundle in `defineBundles` is `true` (every picture of the bundle) or globs relative to
`assets/`, read like `mipmaps` (the claiming bundle's rule only; `false` and `[]` are no ASTC):

```ts
export const albumAssets = defineBundles({
  "album.art.romance-01": { tier: "scene", release: "leave", files: ["art/romance-01/**"], astc: true }
});
```

"Large art only" is the game's choice of what it marks (album cards, memory panoramas): a marked picture is always
packed loose, so a small one marked leaves its atlas page. An fx texture is never marked: `astc: true` skips it, a glob
that matches it gives the note `the astc glob "<glob>" matches the fx texture "<key>": fx textures stay WebP.`. A glob
that matches no texture of its bundle is noted as for `mipmaps`. A value that is neither `true`, `false` nor a list of
globs is a scan problem: `the bundle "<name>" has astc <json>: use true or a list of globs relative to assets/.` The
scanned manifest marks the file with `astc: true`.

**Atlas pages (F275).** `astcAtlas` of a bundle compresses its `main` textures. They are laid out in cells: a frame with
its 1 px ring, rounded up to whole 4×4 blocks and filled with the frame's nearest pixel, side by side on pages of at most
2048 px. The blocks of a frame then depend on the frame alone, so excepting a picture changes no other one. The WebP of
such a page has the same layout; a plain page and a bundle without the option keep the plain one. The KTX2 is made from
the composed page, not from its WebP; the manifest page gets `astc: { path, mb, width, height }` (`mb` the block MB). A
device with ASTC loads the KTX2 and cuts every frame from it; any other device, or a KTX2 that does not load (one
warning), uses the WebP. The unload frees the page, and `usage()` and the budget count its block MB. `--no-astc` packs
the bundle as if the option were absent. The pack compares every frame with the WebP of the plain layout, which is what players saw before
the bundle had the option, and warns, never stops. That is not the WebP that ships beside the KTX2: that one has the
layout in cells too, so it is encoded again and a frame of it may be a little better or worse at its edge than before. A
player without ASTC (WebGL) sees that one; the pack does not compare it.

```
"album/main-0" as ASTC: 4 frames are worse than its WebP by more than 0.97.
  album.kit.star-gold  edge 1.18 → 3.20
  To keep one plain, add it to astcAtlas.except of "album".
```

`moku-game astc [--astc-edge n]` prints one row per main page of the game (MB, MB as ASTC, compressed pages, frames, worse
frames, the worst edge, whether it passes, whether `astcAtlas` is on) and, for a page that does not pass, the `except` of
its worse frames that makes it pass. It writes no pack. `--astc-try` compresses pages of a debug build without touching
the game: the frames of each named page in cells of their own, the first page under the old id, the next ones `<id>.1` and
so on. `astcAtlas` lays the whole bundle out at once, so it may need fewer pages.

**The encoder.** The pack needs ARM astcenc
([releases](https://github.com/ARM-software/astc-encoder/releases), not an npm package) on `PATH`: the first of
`astcenc`, `astcenc-neon`, `astcenc-avx2`, `astcenc-sse4.1`. A pack with a marked picture and no astcenc fails before
it writes anything:

```
[game] assets: "astc" in bundle "album.art.romance-01" needs ARM astcenc.
  Install it from https://github.com/ARM-software/astc-encoder/releases onto PATH, or build with --no-astc.
```

A pack with no marked picture never looks for it. `--no-astc` (`moku-game pack|build --no-astc`, `astc: false` of
`packAssets`) writes marked pictures as WebP only, for a machine without astcenc, such as a web deploy.

| Rule | Value |
|---|---|
| Levels | The straight pixels the WebP is made from (the shrunk ones when drawn-size shrank the picture), level 0 padded to a multiple of 4 on each side by repeating its last column and row (WebGPU refuses a compressed level 0 that is not), with `mips` the chain down to 1×1 resized by sharp from the straight padded level 0, then every level premultiplied (`c × a / 255`): resizing after the premultiply would brighten soft edges. |
| Encode | One `astcenc -cl <in.png> <out.astc> 4x4 -thorough -silent` per level, one at a time across the whole pack, in a temp folder removed at the end of the pack. A failing level is a pack problem: `astcenc failed on "<key>" level <i>: <first stderr line>. Check the picture opens, or leave it out of "astc".` |
| File | KTX2, `vkFormat` 157 (`astc-4x4-unorm`), premultiplied alpha, every level, no supercompression (zstd measured 5 % smaller only), `<bundle>/<key>-<hash>.ktx2`. |
| Manifest | `astc: { path, mb, width, height }` on the packed file: `mb` is the block bytes of every level (the real GPU cost), `width × height` the encoded content, smaller than the file's own size when drawn-size shrank it. The file's `mb` stays its RGBA size. |
| Cache | An entry of its own per marked picture (kind `"astc"`), keyed by the versions of sharp and astcenc, the preset, the block, the chain, the scale and the source: a second pack encodes nothing. Unmarked pictures keep their keys. |
| Summary | `astc: 54 pictures, 41.207 MB of KTX2` after the closing line; with `--no-astc`: `astc: off (--no-astc), 54 marked pictures packed as WebP only`. `PackResult.astc` is `{ pictures, ktx2Mb }`. |
| Disk | Two files per marked picture: the WebP and the KTX2 (about a byte a pixel). |

**At run time.** The browser io answers `compressed()` from the WebGPU device's `texture-compression-astc`, asked once
per load. With it, a packed file with `astc` loads its KTX2 through `renderer.sync.textures.createCompressed` (Pixi's
own `CompressedSource`; the level bytes are freed after the upload); the texture draws the content frame and answers
the file's source size, exactly as its WebP. Without it, or when the KTX2 is missing, refused by the reader or by the
renderer, the WebP loads instead; a dev or agent build warns once per key:
`assets:astc-fallback` with `{ key, reason }` (the file of `<key>` did not load; it uses WebP). A cancelled load is not a fallback. An io of
its own (`AssetsIo`) without `compressed` and `createCompressedTexture` loads WebP, as before. The KTX2 is recognised
by its identifier, not its content type (a native asset server may serve it as `text/html`); an HTML page served for
its path is refused by the reader and falls back to the WebP. Dev (`moku-game dev`, the editor, the hot swap) serves
the sources and never sees a KTX2.

**The budget.** File and bundle `mb` in the manifest stay RGBA sizes, and so do the `mb` of the bundle events. The
budget and `usage()` count what each load uploaded (F273): a marked picture that went up as its KTX2 counts its
`astc.mb`, a picture loaded as WebP (a device without ASTC, a KTX2 that fell back, the dev hot swap) its RGBA `mb`. The
renderer's `stats().textureMb` remains the measured GPU size.

## Strings from the command line

The same command runs the string tools of i18n. The shape of the string files and of the exchange
files is in the i18n README, sections "Pseudo-locale" and "Export and import".

```jsonc
// game package.json
"assets:keys": "bun node_modules/@moku-labs/game/dist/assets.mjs --root src --manifest public/assets/manifest.json --keys src/generated/assets.ts --pseudo",
"assets:export": "bun node_modules/@moku-labs/game/dist/assets.mjs --root src --export translations",
"assets:import": "bun node_modules/@moku-labs/game/dist/assets.mjs --root src --keys src/generated/assets.ts --import translations"
// a game on the layered layout adds the layer to each
"assets:export": "moku-game-assets --root src --export translations --layer shared=ui",
"assets:import": "moku-game-assets --root src --keys src/generated/assets.ts --import translations --layer shared=ui"
```

| Flag | Rule |
|---|---|
| `--pseudo` | Dev run and `--check` only. The compile writes `generated/strings.en-XA.ts` too, and `--check --pseudo` checks it. With `--pack`: `[game] assets: "--pseudo" is for a dev run; drop it from "--pack".` Exit 1. |
| `--export <dir>` | Writes `<dir>/<locale>.json` for every locale, and nothing else: no asset scan, no generated module. `<dir>` is resolved against the working directory and created. One line per locale: `exported "<dir>/ru.json": 3 missing.` |
| `--import <dir>` | Writes the translated texts of `<dir>/*.json` into the string files of the features, then compiles into the folder of `--keys` (`<root>/generated` by default). One line for the whole run: `imported "<dir>" (ru): 3 keys into 2 files.` A problem is one error, exit 1. |
| `--source <locale>` | The locale translators read from, `"en"` by default. Only with `--export` or `--import`; elsewhere `[game] assets: "--source" goes with "--export" or "--import".` |
| `--layer <folder>[=<name>]` | The compile, the export and the import walk `<folder>/strings/<locale>.json` too. An imported text of a layer key lands in the layer's own file, `shared/strings/ru.json`. The same three refusals as in "Production packing". A folder with `/`, `\` or `.` is refused before a string file is read or written: `[game] i18n: the layer "../other" is not a folder name.` |

`--export` and `--import` run alone. With each other, with `--check` or with `--pack` the run stops
with `[game] assets: "--export" and "--import" run alone; drop the other flags.` `--pseudo` may join
`--import` (the compile after the import writes `en-XA` too); with `--export` it gets the same
refusal.

`runCli(argv, { compile, exportStrings, importStrings })` takes the three tools as a parameter:
i18n sits above assets, so the door `src/assets.ts` hands over `compileStrings`, `exportStrings`
and `importStrings`, and `scan/cli.ts` imports nothing from `i18n/`.

## Doors

`inspect.ts` holds `game.assets` (key `assets` in `sources`) of the editor's read door,
`@moku-labs/game/inspect`, safe in a production build. No input. It reads `usage()` and is read
again every frame (`changes: "frame"`), because a bundle loads without a model commit.

`game.warming` (key `warming` in `sources`, F248) answers what the warms in flight still wait for:
`{ loading, uploading, posting }`. `loading` names the bundles whose warm still loads (fetch, decode,
companions: real time, no frame needed), `uploading` the bundles whose warm loaded and whose textures
wait for `renderer.uploads` a drawn frame, both sorted by name; `posting` is true while a `ready`
waits for the warm view in work before its post (F202). A gate that rests on `ready` takes its edge
only once all three are empty. The pixel leg of `moku-game visual` reads it at every settle: it waits
in real time while a warm loads and steps frames while one uploads or posts. Dev builds only: the
API factory shares the reader behind `__MOKU_GAME_DEV__`, so a release build, like a game without
assets, answers that nothing waits.

## Dependencies

- `flowPlugin` — `onEnter("load")`, `fx.handle("load", …, { runInFast: true })`,
  `fx.handle("ready", …, { runInFast: true })`, `inbox.post({ type: "ready" })`, `features.all()`,
  `describe()` (also the node owners of the release), `state()` (also the stack and the mode).
- `rendererPlugin` — `sync.textures.provide / create / slice / destroy / invalidate / upload`,
  `host.ready()`.
- `timePlugin` — `wake()` when a load settles or a dev hot swap replaced files, so the idle frame
  cap lifts as the picture changes.
- `modelPlugin` — `store.snapshot()`: the committed `player` and `session` a scene's `bundles`
  reads for the node being entered and for the preload.
- `worldPlugin` — `ecs.onAdded(Exiting)` and `ecs.onRemoved(Exiting)` count what leaves;
  `ecs.system` registers `assets.leave` (phase `sync`), where the bundles a leaving scene named go
  once its elements played their exit, and `assets.ready` (phase `sync`), where a `ready` that waits
  for a warm view posts once `projection.left()` turns infinite, or at the cap (F202).
- Module import, not a plugin dependency: `namedBundles` and `isSceneDefinition` of
  `scenes/bundles.ts`. `scenes` calls `sceneBundles` and `sceneComing`; `i18n` calls `companions.add`, `has` and
  `isLoaded`, only when `assets` is composed.

The global `ui:hot-swap` is hooked with no `depends` on `ui`.
