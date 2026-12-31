# renderer

> Very Complex plugin — pixels. One Pixi v8 application on one canvas. Game code never touches
> Pixi: it writes components, and this plugin owns every display object.

Four modules do the work and the plugin root composes them, in the injection order
`host → viewport → sync → monitor`: `host` creates the application and survives a lost device and a hidden
tab; `viewport` maps the window to the reference space, fitting `referenceSide` across and
`referenceLong` along inside the safe area; `sync`
is the ONE system that builds display objects from components, puts them in the named layers that
`world.projection.layers()` lists, pools them, labels them and answers hit tests; `monitor` keeps
the frame counters and takes a picture of a frame for the editor. `shots` keeps a small soft picture of a drawn frame
under an asset key (see "Shots of the frame").

```ts
app.renderer.host.canvas();                      // host
app.renderer.viewport.toReference(960, 540);     // viewport
app.renderer.sync.hitTest(540, 300, isLive);     // sync
app.renderer.stats();                            // monitor
```

No module imports a sibling's run-time code: `api.ts` injects `host` into `viewport`, both into
`sync`, and all three into `monitor`, which places a legend through `viewport`. `api.ts` also injects `installDrawCounting` of
`monitor/draw-calls.ts` into `host` in a dev build, already bound to the draw counter in
`state.monitor`, because `host/init.ts` must put the counter in Pixi's registry before
`new Application()`, before `monitor` exists. `host` never reads the monitor branch of the state. No file imports `pixi.js` as a value; the module object arrives from `config.loadPixi()`
and lives in `state.host.pixi`, so a game without `...screen` carries no Pixi in its bundle.

## Components

Pure, made with the `component()` helper of `world`, exported from the package root.

| Component | Defaults | Meaning |
|---|---|---|
| `Transform({ x, y, rotation, scale, pivot })` | `0, 0, 0, 1, { x: 0, y: 0 }` | Reference units, radians, uniform scale. Relative to the `Parent` when there is one. `pivot` is the local point the view turns and scales around; `x`, `y` is where it lands. Optional `scaleX`, `scaleY` stretch one axis on top of `scale` (drawn `scale × scaleX` wide); they are not in the defaults, so a view that sets neither has no key for them in a snapshot, and a missing factor counts as 1 (`Transform({ scaleX: 0.01 })` is a ribbon that starts flat). A negative factor mirrors the view. |
| `Sprite({ texture, tint, alpha, anchor, width, height, fit, blend?, detail? })` | `"", 0xffffff, 1, { x: 0.5, y: 0.5 }, 0, 0, "fill"`; `blend` absent (read as `"normal"`), `detail` absent (the renderer picks) | `texture` is an asset key. `width`/`height` are the box in reference units; 0 keeps the texture's own size on that axis. `fit` is `"fill"`, `"contain"` or `"cover"`. `alpha` fades the quad and the entity's children. `blend: "add"` or `"screen"` lays the quad over what is under it (see "Blend"). `detail: "small"` or `"large"` picks the copy of a picture with two drawn sizes (see "Two sizes of one picture"). |
| `NineSlice({ texture, width, height, alpha, tint, debug, clip, hollow?, blend? })` | `"", 0, 0, 1, 0xffffff, false, false`; `hollow` and `blend` absent (read as `false` and `"normal"`) | Size in reference units; the borders come with the texture (`defaultBorders`, copied on every write, 0 when the texture has none). `debug: true` draws the slice outline over it. `clip: true` masks the children of the entity to the `width × height` box, as `Shape.clip` does: a filled rectangle in the wrapper, never drawn, redrawn on a size change. The panel itself is never masked. `alpha` fades the panel and the entity's children. `hollow: true` draws the rim alone, the eight border cells and never the centre (see "Hollow nine-slices"); the hit box stays the whole panel. `blend: "add"` or `"screen"` lays the panel, filled or hollow, over what is under it (see "Blend"). |
| `Parent({ entity })` | `0` | "Moves with its parent". It never decides draw order between layers. |
| `Display({ object })` | `undefined` | The game owns a Pixi object. Never pooled, never destroyed by `sync`. `effects` places its particle containers through it, on entities it owns. |
| `Overlay({ dim, dimColor, cover, hud, hudInert, fade, hold, hudReturn? })` | `0, 0x000000, "none", "all", false, 250, false`, `hudReturn` absent | Marks the view an overlay is drawn from: what is drawn before its root is kept as one picture, never stale, and not drawn at all under `cover: "opaque"`; the engine draws its dim and fades the HUD parts `hud` does not keep, or with `hud: "under"` draws the whole HUD under its dim. `hold: true` holds the endless loops under it while it stands. `hudReturn: { delayMs, fadeMs, ease?, keyframes?, parts? }` brings the parts it hid back on their own clock after it leaves, on a curve and a walk of `Transform` keys when given. See "Overlays and the HUD". |
| `HudPart({ key })` | `""` | A view of the HUD layer an overlay keeps shown or lets fade, by `key`. |
| `Source({ scale })` | `0.25` | Marks the view a frosted window reads in place of the canvas (F126 stage 5): the view and its subtree are drawn ahead of the canvas pass into a texture the screen's size at `scale` of the canvas resolution (`0.5` or `0.25`; another value draws at `0.25`, and a dev build warns `renderer:source-scale` `{ entity, scale }` once), kept until something under it changes. The view still draws on the canvas as before. See "Sources". |
| `Shape({ kind, w, h, fill, fillAlpha, alpha, radius, stroke, strokeWidth, dash, clip, sweep?, cap? })` | `"rect", 0, 0, 0xffffff, 1, 1, 0, 0x000000, 0, 0, false`; `sweep` and `cap` absent (an arc reads them as `1` and `"round"`, `arcDefaults`) | A filled rounded rectangle, or with `kind: "triangle"` a triangle that fills its `w × h` box pointing right (rotate the element for another direction; `radius` is ignored), drawn with `Graphics`, anchored top left. With `kind: "arc"` a stroke on the circle inscribed in the box, `min(w, h) − strokeWidth` across and centred, so the stroke stays inside the box: from 12 o'clock clockwise over `sweep` of the circle (clamped to 0..1; 0 draws nothing and leaves the build, 1 is a closed ring with no ends), ended by `cap` (`"round"` or `"butt"`), in `stroke`, `strokeWidth` and `alpha`; `sweep` and `cap` are optional: only an arc reads them; a rectangle or a triangle ignores them. It is stroked in segments as many as its angle needs (48 for a ring). An arc draws no fill and ignores `radius` and `dash`; its `clip` masks the children to its box. `fillAlpha` is the alpha of the fill alone: `0` draws only the stroke, a ring. `alpha` fades the whole shape and the entity's children (see the alpha rule under "Layers, sort and lift"). `dash` above 0 dashes the stroke: dashes of `dash` reference units, gaps of half a dash, walking the straight edges and the rounded corners sampled as arcs (`sync/shape-path.ts`). `clip: true` masks the children of the entity to the shape, never the shape itself, so its stroke is drawn whole; the mask is always filled and never dashed. The path is built again only when a field it is drawn from changed: a still arc costs nothing a frame, a new `sweep` builds it once, a new `fill` does not build it. Motions tween only the numeric fields (`sweep` among them), never `kind` or `cap`. |

```ts
sprite({ texture: "board.cell", at: { x: 540, y: 300 } });
// [Sprite({ texture: "board.cell", tint: 0xffffff, alpha: 1, anchor: { x: 0.5, y: 0.5 },
//   width: 0, height: 0, fit: "fill" }),
//  Transform({ x: 540, y: 300, rotation: 0, scale: 1, pivot: { x: 0, y: 0 } })]
```

### Sprite size and fit

A sprite without a size is drawn at its texture's size. With a box, `fit` decides how the texture
fills it:

| `fit` | Drawn |
|---|---|
| `"fill"` | Stretched to the box on both axes. |
| `"contain"` | Scaled uniformly to fit inside the box, centred in it. |
| `"cover"` | Scaled uniformly to cover the box; the overflow is cropped through a sub-frame texture, never stretched. |

```ts
// A full-bleed background: the box is the screen, the anchor its top left corner.
Sprite({ texture: "board.bg-forest-meadow", anchor: { x: 0, y: 0 }, width: 1080, height: 1920, fit: "cover" });
```

`anchor` names a point of the box, and the hit box is the box, whatever part of it the picture
covers. The crop of a `"cover"` sprite is cached by texture key and box size and shared by every
sprite that shows it. It is freed when the last of them lets go (it leaves, or its key, box or
`fit` changes), with its base texture (`textures.destroy`), or when the renderer stops. A resized
cover sprite therefore keeps one crop, not one per size. A key without a texture draws the magenta
placeholder at the box, 64 x 64 on an axis without a size.

### Two sizes of one picture

A picture a game declares with two drawn sizes (`drawn: { "items/*.png": [42, 128] }`, see the assets README) has a
small copy under its key `<k>` and a large copy under the internal key `<k>#large` in the lazy bundle `<b>@large`. The
assets plugin makes the small copy with `textures.create(image, { pair: { small, large: "<k>#large" } })` (or
`slice`); the renderer keeps the pair beside the texture and picks, per `Sprite` view, which copy it draws (spec 37):

- `detail: "large"` draws the large copy, `detail: "small"` the small one.
- Without `detail`, the size the view is drawn at rest decides: its rest box (`projection.restOf(entity, Sprite)`,
  else its `Sprite`) laid out over the texture as `fit` lays it, the longer side times the larger stretch
  (`max(width, height) × max(sx, sy)`), times the rest scale `max(|scale × scaleX|, |scale × scaleY|)` of the view
  and of each `Parent` ancestor (`projection.restOf(…, Transform)`, else its `Transform`; at most 60 links). The
  viewport's scale is not counted: the size is in units. Above 1.1 times the small size the view wants the large
  copy: with small 42, a view at 46.2 units draws the small copy and one at 46.3 the large. A 200 x 100 picture
  covering a 44 x 44 box is drawn 88 units wide.

The pick runs when the view is built, when its key resolves again (a bundle loads or unloads, a hot swap), when its
`texture` or its `detail` changes and when it is hung under another parent; never per frame, and it allocates nothing.
A view whose rest size changes later keeps its copy until one of these. A `NineSlice` never picks, and a key with one
size ignores `detail`.

A view that wants the large copy draws the small one until `<b>@large` is loaded, with no placeholder and no warning,
then sharpens in the pass of the load: both copies answer the same source size, so the box, the anchor and the hit box
stay as they were. A view is tracked under `<k>` always and under `<k>#large` only while it wants the large copy, so
`textures.used(["<k>#large"])` is true while a window shows it and false once only board items draw the small copies:
the assets plugin then lets `<b>@large` go. The crop of a `"cover"` sprite is cached under the key of the copy it is
cut from. The dev check of the drawn size measures each view against the copy it draws (the small one against its
small size, the large one against its own `drawn`) and skips a view that draws the small copy in place of the large
one. What reads `<k>` directly (particles, filter inputs, images inside a text, the leave loader) gets the small copy.

```tsx
// The item window always shows the sharp bow; the board's items pick by their size.
world.ecs.spawn(owner, [Layer({ name: "ui" }), Transform(), Sprite({ texture: "board.items.bow", width: 56, height: 56, detail: "large" })]);
<image texture={keys.items.bow} detail="large" />
```

### Blend

`blend` on a `Sprite` or a `NineSlice` (F68) says how its own pixels lie over what is drawn under it:

| `blend` | Drawn | Pixi |
|---|---|---|
| absent, `"normal"` | Covers by alpha, as before the field existed. | `"inherit"` |
| `"screen"` | Lightens what is under it; on a dark background it matches CSS `mix-blend-mode: screen`. | `"screen"` |
| `"add"` | Adds its colours to what is under it: brighter than `"screen"`. | `"add"` |

```ts
world.ecs.spawn(owner, [Layer({ name: "fx" }), Transform({ x: 540, y: 960 }), Sprite({ texture: "fx.glow", alpha: 0.8, blend: "screen" })]);
```

The field is optional and in no defaults object: a view that never sets it is described and saved as before. `"normal"`
is there so a patch can turn a glow off (`ui` writes it when a variant drops `style.blend`). Any other string, Pixi's
advanced modes and `"multiply"` included, is never handed to Pixi: the view draws normally and
`renderer:blend-unknown` (`{ blend }`) is warned once per value per run. The blend goes on the view's own object, never
on its wrapper, so a glow's children draw normally. It is written only when it differs from what Pixi holds, the entity
marked before: Pixi rebuilds the instructions of the render group on a new blend, and a blend that stands costs a
string compare a sync.

Cost. Both are native blends of Pixi 8.22's sprite batch: no render pass, no filter. Sprites of equal blend next to each
other in draw order share a draw call; each switch between blends in draw order costs one more (normal, add, add,
normal, screen, screen, normal draws five batches; measured on Pixi's own `BatcherPipe`, `SpritePipe` and
`BlendModePipe` in `__tests__/unit/sync-blend-pixi.test.ts`). The warm-up draws a white probe sprite with each blend
(`sprite-add`, `sprite-screen`), so a glow's pipelines are made while the game loads. A pooled object comes back
blending `"inherit"`. A filtered view with a blended node inside is never kept as a picture (see "Kept pictures").

### Pivot

`pivot` is in the view's own local units. The renderer writes it on the Pixi container, so
`position` is where the pivot lands and rotation and scale turn around it. The default pivot keeps
every pose as it was. A parent's wrapper carries the pivot; the parent's own visual sits unmoved
inside it, and the children are placed in the wrapper's local space.

An entity has one visual: `Sprite`, `NineSlice`, `Shape`, `Display`, or a component a plugin above
registered with `displays.provide`. Two on one entity: the first in that order wins and
`ctx.log.warn` names the entity. A `Shape` is redrawn only when its value changed, never per frame.
`Layer`, `Order` and `Exiting` belong to `world`.

## API

### `host` — `app.renderer.host`

| Method | Behaviour |
|---|---|
| `ready(): boolean` | True after a successful init. False while inert, while the device is lost and on the unsupported screen. |
| `kind(): "webgpu" \| "webgl" \| "none"` | The backend Pixi chose, read once after init. `"none"` while inert or unsupported. |
| `canvas(): HTMLCanvasElement \| undefined` | A WebGPU restore makes a NEW canvas: a caller that holds listeners compares it with its own every frame. |
| `pixi(): PixiModule \| undefined` | The lazily loaded Pixi module once `ready()`, so a plugin above draws with the same Pixi and imports none of it. `undefined` while inert, lost or unsupported. |
| `device(): GPUDevice \| undefined` | The GPU device of the live WebGPU application, read at call time: a restore makes a new one. `effects` checks a custom filter's WGSL with it in a dev build. `undefined` while inert, before `ready()`, while lost, on the unsupported screen and on WebGL. |
| `gl(): WebGL2RenderingContext \| undefined` | The WebGL2 context of the live WebGL application, read at call time like `device()`: Pixi restores a lost context itself. `effects` compiles a custom filter's GLSL with it in a dev build. `undefined` while inert, before `ready()`, while the context is lost, on the unsupported screen and on WebGPU. |
| `resolution(): number` | The resolution the application draws at now: device pixels per CSS pixel, capped by `maxResolution`, or set by `monitor.setResolution`. 1 while inert. |

### Resolution

The drawing resolution has four sources and one rule: `override ?? min(devicePixelRatio, maxResolution) × scale`.

- `devicePixelRatio` is followed in every build: a `matchMedia("(resolution: <dpr>dppx)")` query,
  armed again for the new ratio after every change, so a window moved to a screen of another ratio,
  or a browser zoom, draws sharp from the next frame. No window or no `matchMedia`: nothing is armed.
- `maxResolution` is a number of the config (memory grows with its square).
- `scale` is the render scale of the adaptive frame rate (`time.adaptive` on, `adaptiveScale` of the config): 1, or
  on a GPU-bound screen 0.85, then 0.75, down to the floor, before the frame rate drops. `time:rate` carries it; the
  renderer draws at it from the next frame, reason `"rate"`. The default, `{ floor: 0.75, devices: "phone" }`, applies
  on a phone only (a coarse pointer and a short side of at most 820 CSS px, read at start), so a phone at resolution 2
  draws the memory screen at 1.5 before it drops to 60 fps. Every change redraws the canvas. A kept picture keeps its
  textures: a step down retakes nothing, a step back finds it at its resolution, and a step up past it is paid at most
  four pictures a frame (see "Kept pictures"); the rule holds a lower scale at least twice its dwell.
- `app.renderer.monitor.setResolution(n)` overrides them all, in every build: a player's graphics
  setting is applied by it from an effect, and the A/B runs of a debug build switch with it.
  `undefined` hands the choice back. Outside 0.5 to 4 it throws a `RangeError`. While it holds the
  adaptive frame rate gets no scale (`time.allowScale(1)`); after it, the floor again.

Every change goes through one mechanism: it is remembered, and the next frame applies it on the
resize path (`viewport` lays out, `host.resize(w, h)` calls Pixi's `renderer.resize(w, h, r)`), so
a burst of changes costs one resize, the CSS size, the frame and the scale stay, only the backing
store changes. The CSS size is the mount's border box with its fractions (`getBoundingClientRect`):
the canvas box is set to it, and the backing store is rounded up to whole device pixels, so the
canvas covers the mount to its last device pixel at a fractional `devicePixelRatio` (F116). A restore after a lost device comes back at the current target, override
included. `host.onResolution(fn)` (internal) hears every applied change with `(from, to, reason)`, the reason
`"dpr"`, `"setting"`, `"debug"` or `"rate"`;
the monitor writes it into the log, and B1, F12, C14 and PX1 subscribe in later blocks.

### `viewport` — `app.renderer.viewport`

| Method | Behaviour |
|---|---|
| `toReference(clientX, clientY)` | `(client − canvas rect − frame offset) / scale`. The rectangle is read at call time. Inert: the input unchanged. |
| `toScreen({ x, y })` | The inverse: reference units to client CSS pixels, `canvas rect + frame offset + point × scale`. The `game.locate` source places an element or a view on the page with it. Inert: the same numbers, a fresh object. |
| `size()` | Reference units, one frozen object, replaced only when the frame changes (a resize, a rotation, new insets, a new scale); compare with `===`, and never write into it: a write throws. A layout that gives the same frame (the observer's first echo, a resolution change with the same CSS size) keeps the object. `scale = min(short / referenceSide, (long − safe insets) / referenceLong)`: the short side is at least `referenceSide` and grows on a wide screen, the long side inside the safe area is at least `referenceLong`. Inert (before the first measurement, headless): the `aspect.min` frame fitted by the same rule with zero safe insets, so it is the frame of a page of that shape with no insets: 1440 × 1920 with the defaults, 429.39 × 763 for `referenceSide` 390, `referenceLong` 763 and an aspect of 693 / 390. Its `scale` is 1: with no canvas one unit is one CSS pixel, as `toReference` and `toScreen` answer. One frozen object too. |

### Safe area

`viewport` measures the safe area with two hidden probes on the body: `start` is the left inset wide
and the top inset tall, `end` the right inset wide and the bottom inset tall. One element padded by
all four would measure `left + right` by `top + bottom`, so a rotation that swaps the left and the
right inset would change nothing a `ResizeObserver` sees; with one inset per axis every change of an
inset is a change of size. Each size is a CSS custom property that falls back to the page's
`env()` value:

| Inset | Declared as |
|---|---|
| top | `var(--moku-safe-top, var(--moku-device-safe-top, env(safe-area-inset-top, 0px)))` |
| right | `var(--moku-safe-right, var(--moku-device-safe-right, env(safe-area-inset-right, 0px)))` |
| bottom | `var(--moku-safe-bottom, var(--moku-device-safe-bottom, env(safe-area-inset-bottom, 0px)))` |
| left | `var(--moku-safe-left, var(--moku-device-safe-left, env(safe-area-inset-left, 0px)))` |

A page, a game or the native shell sets `--moku-safe-*` on `:root`; any CSS length works, `env()`,
`max()` and `calc()` included, in CSS pixels of the page. A negative value counts as 0. The editor
sets `--moku-device-safe-*` from the device preset it shows the game in, so a notch of a preset
reaches the layout; a page's own `--moku-safe-*` still wins over it. With neither property set the
insets are `env(safe-area-inset-*)`.

```css
/* The game's page or @moku-labs/native: keep 24 px clear at the top on a phone that reports no notch. */
:root {
  --moku-safe-top: max(env(safe-area-inset-top, 0px), 24px);
  --moku-safe-bottom: max(env(safe-area-inset-bottom, 0px), 48px);
}
```

One observer watches both probes, and the window event `moku-native:insets` (the native shell sends
it when it sets the properties or its insets change) does the same; its `detail` is not read. Both
only raise the resize flag, so an inset that arrives late (an Android WebView), a rotation that keeps
the container's size, or a shell that sets its own insets is laid out at the next frame, once per
frame at most. There is no `setInsets`: a number a game stores is stale after the next rotation,
while a CSS value is worked out by the browser at the moment the engine reads it. The probes are
internal markup: select them by nothing, set the properties instead.

### `sync` — `app.renderer.sync`

| Method | Behaviour |
|---|---|
| `hitTest(x, y, accept)` | Reference coordinates, topmost first. Component math, never a Pixi world matrix. Inert: `undefined`. |
| `hitAll(x, y)` | Every entity whose hit box holds the point, topmost first, with the walk and the skip rules of `hitTest` and no filter: the caller filters. `hitTest` stays the per-pointer fast path that stops at the first accepted hit. A fresh array. Inert: `[]`. The `game.at` source reads it. |
| `boundsOf(entity)` | The axis-aligned bounds, in reference units, of the four corners of the view's hit box brought through its `Transform` and `Parent` chain, rotation included. `undefined` without a view, for a view in no tree, hidden or at an effective alpha of 0.01 or less, and for bounds without area (a scale of 0 too), so a located element is one the player sees. A fresh object. Inert: `undefined`. The `game.locate` source of `ui` and the legend of `capture()` read it. |
| `hitBoxOf(entity)` | The very box `hitTest` tests for the view, in the entity's own units, before the `Transform` and the `Parent` chain: `{ x: -32, y: -32, width: 64, height: 64 }` for a 64 x 64 `Sprite` with the default anchor, `{ x: 0, y: 0, width: w, height: h }` for a `Shape`. A fresh object; `undefined` without a view. `input` fits the circle of a trace in it. |
| `textures.provide(fn)` | Adds a provider to the chain; the newest is asked first. Returns the remover. Works while inert. A key no provider answers warns once (`renderer: no texture for asset key`), except a key `assets` latched through `sync/asks.ts`, a package-internal channel keyed by this `textures` object (not public): a key whose bundle already loads (F-GATE-MISS). Through the same channel `assets` reads whether an ask is quiet: the large copy a held view wants (a warm window kept built, a scene built aside; dev builds only) and the asks of the dev check of the drawn size, for which it warns of no missing `@large` bundle (F-WARM-LARGE). |
| `textures.create(image, { nine?, mips?, size?, drawn?, pair? })` | Makes a Pixi texture, so `assets` never imports Pixi. `nine` is left, top, right, bottom in pixels. `size` is the size it answers when the packer wrote the image smaller; `drawn` feeds the dev warning of the drawn size (see "Slices of an atlas page"); `pair` marks the small copy of a picture with two drawn sizes (see "Two sizes of one picture"). `mips: true` uploads it with its full mip chain (`Texture.from({ resource, autoGenerateMipmaps: true })`), for a texture its bundle's `mipmaps` selects; it costs about a third more. Once uploaded it stays on the GPU until `textures.destroy`: Pixi's collector leaves it alone (F129). An `ImageBitmap` is closed once Pixi has it on the GPU (see "Decoded images"): the caller must not use it after the first drawn frame. Throws while the renderer does not draw. |
| `textures.createCompressed({ width, height, levels, frameWidth, frameHeight }, { nine?, mips?, size?, drawn? })` | Makes a texture from ASTC 4×4 levels (`CompressedFile`, a root type): `width` × `height` is the padded level 0 (a multiple of 4), `levels[0]` the largest, each `ceil(w/4) × ceil(h/4) × 16` bytes, `frameWidth` × `frameHeight` the picture inside it. Pixi's own `CompressedSource` (`astc-4x4-unorm`, premultiplied alpha, level count from `levels.length`), which Pixi 8.22 uploads as it is: no uploader is replaced and no Pixi table is written. The texture draws the frame `(0, 0, frameWidth, frameHeight)`; `nine` and `size` as in `create`, the frame kept (`size` larger than the frame makes it answer `size`, so a picture drawn-size shrank answers its source size). The source counts as art, the collector leaves it alone, and its level bytes are freed after the first upload (see "Decoded images"). `mips` is not read: the chain is the `levels` themselves. Throws while the renderer does not draw. |
| `textures.slice(page, { x, y, width, height, offsetX?, offsetY?, origWidth?, origHeight?, sourceWidth?, sourceHeight? }, { nine?, drawn?, pair? })` | Cuts a texture out of an atlas page for `assets`: a wrapper over the page's source, its frame in page pixels offset by the page's own frame, `nine`, `drawn` and `pair` as in `create`. A trimmed frame (all four of `offsetX`, `offsetY`, `origWidth`, `origHeight`; an incomplete set counts as none) gets `orig = (0, 0, origWidth, origHeight)` and `trim = (offsetX, offsetY, width, height)`: `width`/`height` answer the original size (F198). A frame packed smaller (`sourceWidth`, `sourceHeight`) answers its source size. Throws while the renderer does not draw, when the frame does not fit in the page, and when a trimmed frame does not fit in its original. See "Slices of an atlas page". |
| `textures.destroy(texture)` | `texture.destroy(true)`; a slice `destroy(false)`, the wrapper only. The crops cut from it go too. Twice is a no-op. A texture on the screen stays for who draws it now and is freed at the end of the frame in which the last of them let go (see "A texture destroyed while it is drawn"); any other goes at once between frames, and inside a frame at its end (F-UNLOAD-DRAWN). Before a source goes, the `change` listeners of the source and of its style are removed: Pixi 8.22 keeps batch bind groups forever, and each would warn `[BindGroup] ... destroyed while still bound to a shader`. |
| `textures.invalidate(keys)` | Every view with one of these keys resolves again in the next pass; the pooled objects of these keys are destroyed at once (sprites, nine-slices, hollow nine-slices). No-op while inert. |
| `textures.used(keys)` | `true` when a view draws at least one of these asset keys (F184): the table `invalidate` reads, every sprite and nine-slice view with a texture key, shown or hidden, the magenta placeholder of an unanswered key included. `assets` asks before the budget unloads a bundle. `false` for `[]` and while inert. Reads by index, allocates nothing. Particles, filter inputs, inline images in text and the leave loader take textures without a view of this table: they do not count. |
| `textures.upload(textures)` | Puts the textures' sources on the GPU before a screen shows them, `renderer.uploads` a drawn frame (see "Uploading textures before they show"). Answers `true` once every source went through Pixi's `initSource`, at once when they all did on this device; `false` at once while nothing draws (headless, a lost device) or with `uploads: 0`, and `false` when the renderer stops or the device is lost first. `assets.warm` calls it. |
| `displays.provide(Component, adapter)` | A plugin above says how its own component becomes a display object: `create` on the first pass after it appeared, `update` on every change, `destroy` when it leaves. Stored while inert, never called there. Returns the remover. |
| `fonts.install(key, fnt, texture)` | Installs a BMFont file (text, XML or JSON) and its page texture under an asset key. Throws while the renderer does not draw. |
| `fonts.installed(key)` | Whether that font key is installed in this application. |
| `displayOf(entity)` | The Pixi object of the entity, for debugging. |
| `loopsHeld(entity, reveals?)` | The seam of `anim`: whether an endless loop of the entity writes nothing now: its view lies under an opaque cover or in a blurred kept picture of an overlay, or nobody sees it (it or a view above it is at alpha 0, or it is a leaf wholly off the screen). `reveals` says what the loop writes that could show the view again (`"alpha"`, `"place"`, `"both"`): such a loop is not held for its own alpha 0 or for being off the screen. Its clock runs on. Inert, and without a view: `false`. See "What is not drawn". |
| `debug.overlays()` | Every overlay, bottom first: `{ entity, label, phase, mode, level, range, kept, hudReturn? }`, a fresh array; `[]` with none. `hudReturn: { delayMs, fadeMs, elapsed }` is on the line of an overlay whose return of the HUD runs (from its first exit frame until its record goes). |
| `debug.hudReturns()` | Every return of the HUD parts in progress, in the order the runs started: `{ owner, label, delayMs, fadeMs, elapsed }`, a fresh array, also after its overlay is gone (`overlays()` has no line for it then); `fadeMs` is 0 under reduced motion. Dev and agent builds only: every other build answers a frozen `[]`, an inert renderer `[]`. |
| `debug.nineSlice(on)` | Outlines every nine-slice (next pass). A nine-slice with its own `debug: true` keeps its outline while the switch is off. Works while inert. |
| `debug.overdraw(on)` | Dev and debug builds: draws every frame as the overdraw heat map (see "Overdraw heat map"); off draws the game again from the next frame. Elsewhere the switch stays off. |
| `debug.why()` | Agent builds: why every view with an enabled filter is drawn as it is, in draw order: `{ view, mode, reason, calmIn, retake }`, a fresh array, built when called. Every other build, and while inert: a frozen `[]`. See "Why a view is drawn live". |
| `debug.state()` | `{ nineSlice, verifyFrames, kept, overdraw }`, a fresh object. |
| `filters.set(entity, slots)` | The filters drawn on the entity's view, in order: `slots` is `{ filter, passes }[]`, a Pixi filter instance `effects` built and the render passes one apply costs; `[]` clears. See "Filters". Works while inert: stored, nothing applied. |
| `filters.area(entity, area)` | The rectangle `[x, y, width, height]`, in the entity's own units, outside of which the view's filters draw nothing; `undefined` goes back to the view's bounds. Kept per entity like its filters. See "Filter area". |
| `filters.warm(filter, quad?)` | Creates the GPU pipelines of a filter before a screen needs them, and of its body on its `quad` when it has one: drawn invisibly before a frame (see "Pipeline warm-up"). Answers `true` once drawn, `false` at once with nothing to warm (no device, headless, `warm: 0`), and `false` when the renderer stops first or a probe's render threw. Never destroys the filter. |
| `leave.show(look)` | `scenes` at the start of a live switch: a veil over the whole canvas fading in, and a loader that waits for its `afterMs`, drawn above every layer; replaces a look that runs. See "The picture of a scene being left". Inert: nothing. |
| `leave.land()` | `scenes` after the swap: the veil fades out over its `outMs` and leaves the stage; a ring or a texture loader goes at once, a layer loader that shows fades out with the veil. Nothing runs: nothing. |
| `leave.drop()` | `scenes` on an abort or a throw: the veil and the loader go at once, a lifted layer back under the root, a transition's picture freed. Nothing runs: nothing. |
| `leave.capture()` | `scenes`' swap gate for a look with `transition`: `"wait"` until the next drawn frame copied the canvas (the first call asks for it), `"ready"` then, `"none"` when no picture can be taken (no transition, reduced motion cut it, after the swap, WebGL, no device). See "The transition". |
| `leave.play()` | `scenes` right after `swapIn` once `capture()` answered `"ready"`: the picture is drawn over the next scene for the transition's `ms`, then freed; the veil and the loader leave at once. No picture: nothing. |
| `leave.body(kind, quad, member)` | `effects` at start: the body of a listed `RevealLine` (`"wipe"`), `RevealRound` (`"iris"`) or `Dissolve` (`"dissolve"`) to draw that kind on. Answers the take-back, which `effects` calls at stop. |
| `leave.setReducedMotion(on)` | `anim` at start and on every `setReducedMotion`: a look shown while it is on drops a transition with `reduced: "cut"`. |
| `renderPasses()` | The render passes of the frame, the number `stats().renderPasses` reports, read from the filter slots at call time with no allocation. `effects` reads it once per frame for its pass budget. See "Render passes". Inert: 0. |
| `filters.expect()` | `effects` at start, before its shader checks: opens a hand-over token and answers its release. `warming()` stays true while a token is open. The release closes its own token once (a second call, or one after the renderer stopped, does nothing). Counts nothing while the renderer cannot warm. See "Pipeline warm-up". |
| `warming()` | `assets`' `ready`: true while probes are queued and not drawn, or a token of `filters.expect` is open, on a renderer that can warm; false with `warm: 0`, headless, on a lost device and after a probe threw. A few field reads, 0 B. See "Pipeline warm-up". |

There is no `sync.layers`: layers are declared by the scene, through `world.projection.setLayers`.
An adapter object is parented, sorted and freed like a sprite; its hit box is `getLocalBounds()`
read at attach, as a `Display` object's is. A point outside the rectangle of a `clip: true` ancestor
(a `Shape` or a `NineSlice`) hits nothing inside it. The hit test moves the point into the view's local space through the pose
helpers below, pivot included. A box without area holds no point: a particle container measures
`0 × 0` and is never hit, not even at its origin.

The hit test runs on every pointer move, the hover of a mouse and the drop lookup of a drag, so it
allocates nothing (F118): it walks the layer containers in draw order without a sorted copy (children
Pixi left in `zIndex` order are walked as they stand, others through a stable index order kept per
depth), carries the alpha down the walk instead of walking up from each view, and writes its poses
into pooled scratch; an accept function that asks again gets a walk of its own. The renderer also
turns Pixi's own event handling off at `app.init` (`eventMode: "none"`, every `eventFeatures` flag
false): no engine part listens to a Pixi event, and Pixi would hit-test every move again. `input`
owns the pointer listeners, the cursor, `touch-action` and `preventDefault`.

### Filters

`effects` builds, writes and destroys the filter instances; `sync` only hangs them on a view and
counts their passes. `set` keeps the list per entity, view or not, so a call made before the first
pass built the view lands when it is built. The Pixi target is `view.wrapper ?? view.object`: the
filters cover the entity's subtree, so a glow on a button glows its label too, and they move from
the object to a wrapper made later. Pixi copies and freezes the list on every assignment and
rebuilds the render group when a view goes from no filter to some, so `sync` writes only when the
instances differ from what the target holds. Pixi is handed only the enabled filters of a view, and none when all of
them are disabled: a filter Pixi holds is pushed and popped around its view every frame, two batch breaks, even
switched off (a button's press dim waits switched off). A filter switched on or off is handed over again by the draw
callback's first step (`sync.stepFilters`), before anything reads the tree, so the switch is drawn in the frame it was
made; uniform writes and `enabled` flips need no call. The render passes and the kept pictures read the slots, enabled
or not, as before. A slot of `effects` may carry a `quad`: the filter's body built as a program for a mesh, one object per
instance, which a kept view whose numbers change draws through (see "Kept pictures"). A game's own slot leaves it out.

The filters come off the object and its wrapper when the view lets its object go: a pooled sprite
never carries one into its next life, and a `Display` object leaves without them, on despawn as at
stop. The entry is forgotten when the entity despawned, read with `ecs.ownerOf` in the pass where its
visual left, and when the renderer stops. Each pass also sweeps the entries of entities that have
no view and whose `ecs.ownerOf` is `undefined`, so an entity that despawned after its visual had
already left is forgotten too. A live entity keeps its filters for its next visual, in
the same frame (a `ui` element that trades its shape for a nine-slice keeps its glow) or later. A `rebuildAll` after a restore applies them again. The renderer never destroys a filter.

### Filter area

`filters.area(entity, [x, y, width, height])` (spec 27 B4) sets the rectangle outside of which the
view's filters draw nothing, in the entity's own units; `effects` hands it the union of the areas its
enabled filters declare (`defineFilter(id, { area })`). Pixi then sizes the filter's textures and its
fill to that rectangle, transformed by the view's world transform, instead of the view's bounds: a
lens that shows a 176 × 176 disc on a full-screen cover fills 0.24 MPx, not 1.67–2.5. Outside it Pixi
draws nothing of the view at all, neither the filter nor the view's own content.

The area is kept per entity like the filters (a view built later, pooled or rebuilt gets it again;
it is forgotten when the entity despawns) and written into one Pixi `Rectangle` per entity, in
place, as the `filterArea` of the view's top (`view.wrapper ?? view.object`), in the top's own
units: without a wrapper the visual's stretch (`drawScale`) is folded into the object's scale, so
the numbers are divided by it; a wrapper carries the pose alone. The entity is marked before every
write, and nothing is written when the top already holds the same four numbers. It moves to a
wrapper made later, follows a new stretch of a sprite, and comes off with the filters when the view
lets its object go. While a view is drawn from its kept picture its filters hang on the picture's
stand-in, which draws without an area (the kept output covers the view's bounds: the same pixels,
by the area's contract); the top keeps it, inert, until the filters come back. The pass count is
unchanged: an area changes the size of the passes, not their number.

### Pipeline warm-up

WebGPU creates a pipeline at the first draw that needs it, inside the frame, and keys it by the
bound target (its formats and stencil state), the geometry layout, the program and the blend. The
measured cost on the phone was a 283 ms splash frame and a 33 ms first shop. The renderer creates
them while the game loads (spec 27 F4): a drawn frame first draws `renderer.warm` invisible probe
draws (default 1), then the kept pictures, then the stage pass, which clears the canvas, in the same
task, so a probe never shows. One probe draw is one subject in one target:

- the subjects: a 4 × 4 sprite of `Texture.WHITE` (the batch pipeline of sprites, nine-slices and
  plain bitmap text), the same sprite blending `"add"` and `"screen"` (`sprite-add`, `sprite-screen`: a glow's
  pipelines, see "Blend"), a `Graphics` with `batchMode: "no-batch"`, a `ParticleContainer` with the
  normal and the add blend, a `BitmapText` in the first font installed (queued when it arrives,
  right after the sprite), every filter handed to `filters.warm` (`effects` hands it
  every checked definition, every stage of its inputs and every Pixi-core kind once the shader
  checks settled), and on WebGPU the quad a filter was handed over with: a mesh of its program on a
  unit square of the module's own, drawn after the filter in the first target of the device, and in the
  same frame into a texture no clip ever draws into, so a view's first frame on its own shader (see
  "Kept pictures") compiles nothing on the canvas, under a filter or inside an outer picture. The texture
  of the targets below keeps the stencil of its first clip, so it would hit the canvas's pipeline again.
  On WebGPU a filter's body and the text are also drawn once into that texture with no stencil, in the
  frame of their last variant: a kept picture runs a body, or draws text, into a target with no stencil,
  another pipeline (PromoSweep and PromoMirror compiled in the promo on the A26 before this);
- the targets on WebGPU: the canvas and a texture (a 4 × 4 render texture the module owns, cleared
  at each draw), each with and without a stencil clip, as `sync` hangs clips; on WebGL one draw, the
  program does not depend on the target. A canvas the stage pass does not clear
  (`background.clearBeforeRender` false) gets the texture targets alone (`renderer:warm-canvas-off`,
  once).
- a filter probe is the one filter of its render: a texture draw renders into the module's texture,
  never through a filter of its own, so the warm-up never opens a second level of Pixi's filter
  stack. Pixi 8.21 reads the input texture of such a level as it last left it at its next push, and a
  pool trim destroys that texture in between: the push throws inside Pixi's render, and the stack it
  leaves unbalanced breaks every filter of the frames after it.
- a quad's draw runs in a `device.pushErrorScope("validation")`: a program that does not fit its
  pipeline fails asynchronously, as a blank view with nothing in the logs. An error logs
  `renderer:warm-invalid` at error level with `program`, the message of the error as the third argument, and the warm-up goes on: the
  draw failed, not Pixi's filter stack.

The probes hang in a tree of their own, never in the stage, and only during their own render. The
queue asks `demand` for the next frame (`"request"`), so a renderer drawing on demand draws through
it; a draw is counted only after its render call ran in a drawn frame. A probe whose render throws
ends the warm-up of the application: Pixi's filter stack may be left unbalanced, which no public API
rebalances, so no probe is drawn after it. It is logged once at error level (`renderer:warm-failed`
with `subject`, `variant` and, for a filter, `filter`: its program's name or its class; the error is the third argument),
every waiting promise answers `false` and its filter is forgotten (its caller may destroy it); a
new application after a restore warms again. A Pixi that cannot build the probe tree ends the
warm-up of the device too (`renderer:warm-failed`, `subject: "probes"`, a warning: nothing was
drawn). A frame that drew probes is told to `time` with `frameProbed()`: it
is drawn but never a sample of the adaptive rate. A restore queues everything again on the new
device; `onStop` answers waiting promises `false` and destroys the probe tree, never a filter it was
handed. In an agent build the end of a run writes a `warm` event line (`{ draws }`); a run a throw ended writes none. Not warmed: a
game's own `Display` objects with custom shaders (hand their filters to `filters.warm`; their
meshes are not covered), blend modes other than normal, add and screen (a particle container: normal and add),
MSAA. `renderer.warm: 0` turns it
off: every pipeline is created in the first frame that draws with it, as before.

**The build pause (F258).** No probe is drawn while world builds a scene or a warm window
(`world.projection.left()` is finite), nor in the first drawn frame after a scene build
(`world.projection.building()` turned false): that frame is the scene's first, the one the player sees the new
screen in. A warm window that turns ready skips nothing: its held view hangs nowhere yet, so back-to-back warm
windows lose no probe frame. Paused frames keep asking for the next frame while probes wait, so under `onDemand` a
long build draws every frame until it ends or its probes are drawn, and a build that ends with no visible change
still resumes the probes. Whether a scene build runs is read at every step, an empty queue too, so a filter handed
over in the frame the build ends waits for the frame after. The probe frames of `app.start`, before the first
node's scene build, keep drawing the sprite and the text.

**The wait for the first screen (F281).** Until the first screen stood only the sprite and the text are drawn; every
other subject waits in the queue, counted in `total`, so `warming()`, the progress and `ready` end where they ended
before. It stood when a scene build ended, when a view is on the stage outside one, when the graph
rests live at a node that names no scene (no screen comes by itself, and the rest may wait for `ready`), or after 120
drawn frames of waiting. A `ready` asked on the way to a scene ends nothing: the scene comes. The frame it stood in
draws no probe. It stays so until the stop: a restore warms
everything at once. Why: a cold program holds the GPU queue of an iPhone about 0.6 s, one at a time, whether it is
made sync or async, so graphics and particles stood before the splash. `shots` waits for the same moment
(`sync.holding()`); with `warm: 0` nothing waits.

**Progress and the wait of `ready` (F258).** A device run counts `done`, the probe draws made (one per entry taken
off the queue, the plain draw of a quad with it), and `total`, the draws queued (the content subjects, the text
when a font is installed, every filter handed over). `total` grows when a font or `filters.warm` adds entries and
never shrinks within a run; a restore starts a new run at 0. A run that fails (a probe threw, a probe tree Pixi
could not build) counts `done = total`. `sync.warming()` is true while `done < total` or a token of
`filters.expect` is open, on a renderer that can warm: `effects` opens one before its shader checks and releases it
after the hand-over, so `assets`' `ready` waits for filters not handed over yet. A token released after a stop
releases nothing (the stop moves a generation).

The step sends `renderer:warm-progress { done, total }` at most once a drawn frame, when a number differs from the
last pair sent: none while both stand, none with `warm: 0`, and a failed or abandoned run still sends its final
`done === total`. The payload is a fresh object (core awaits the handlers in order); a frame with nothing new sends
nothing and allocates nothing (`__tests__/perf/warm-step.perf.ts`: an empty queue, a paused queue, a run that
ended, and `warming()`, 0 B a call).

```ts
// A splash bar, from a game plugin:
hooks: ctx => ({
  "renderer:warm-progress": ({ done, total }) => {
    ctx.state.share = total === 0 ? 1 : done / total; // { done: 12, total: 158 }: 0.076
  }
})
```

#### Compiled in a Worker (F258)

A game that ships a `pipelines.json` next to its page (the file of the GPU programs a recorded run made) gets them
compiled in a Worker during the start, on a device of its own: WebKit caches WebGPU programs by their code, so the
page's later compile of the same program finds it. Measured:

| Where | Run | Result |
| --- | --- | --- |
| iPhone 13 Pro Max (spike D) | Worker, 119 programs | 22.3 s at 60 fps; the page then 0–4 ms a program, 0 errors |
| iPhone (spike D) | no Worker | 21.5 s at 4.9 fps |
| Mac WKWebView (S1, the real game) | today | promo 29.2 s |
| Mac (S1) | Worker and the probes as before | promo 27.7 s: the probes overtake the Worker |
| Mac (S1) | Worker, the probes held | promo 11.5 s |
| A26 Chrome (S2) | no Worker | all 119 cold in 481 ms: no Worker needed |
| A26 (S2) | the Mac file | 9 of 119 invalid: 22 samplers a stage in the file, 16 on the A26 |

**The file** (`pipelines/format.ts`): `{ version: 1, stamp, prefix, modules, bindGroupLayouts, pipelineLayouts,
pipelines }`. The stamp holds the engine id, Pixi's version, the sampler limit, the canvas format and an FNV-1a hash
of the module codes; `prefix` counts the pipelines the first screen needs. Every index is checked; a file that fails
any check is dropped whole, never thrown on.

**The runner** (`pipelines/runner.ts`) starts with `renderer`'s start, before Pixi's init. It tries only on a WebGPU
preference with a DOM, `navigator.gpu`, `Worker`, a mount, `warm > 0`, the engine id and no `?record-pipelines` in
the URL; else its state is `"none"`. It fetches `new URL("pipelines.json", document.baseURI)` (a game under a sub-path
finds its own) within 5 s. A missing, broken or stale file (another engine id, another canvas format) ends `"none"`;
another Pixi version, or a host that came up on WebGL, ends `"failed"`. The Worker is made from a Blob URL of
`worker-source.generated.ts` (`bun scripts/build-pipelines-worker.ts`, run by `bun run build`) and gets the file once.
It compiles the pipelines in file order, one at a time, and posts `{ prefix: true }` once the first `prefix` settled;
a compile WebKit refuses is counted and the run goes on. It skips an adapter whose sampler limit is not the file's
(the A26 case) and a canvas format that is not the file's. States: `"starting"` (fetch), `"compiling"`, `"prefix"`,
then `"done"` or `"failed"`. No prefix within 30 s or no end within 120 s of visible time ends `"failed"`: a hidden
page pauses both caps. A run ends once, terminates the Worker, revokes the URL, logs
`renderer:pipelines { state, reason?, total, failed, prefixMs, endMs }` (info; warn when `"failed"`) and asks for one
frame. A start that throws or a host that stays inert ends `"none"`; the stop ends the run with no log.

**The hold.** While the state is `"starting"`, `"compiling"` or `"prefix"` the warm step draws no probe and asks for
no frame (S1: the probes overtook the Worker). At the end the probes go on as before: after `"done"` they find the
programs cached, after `"failed"` or `"none"` they are the fallback.

**`warming()` and the prefix.** While the run is starting or compiling `warming()` is true. Once the Worker posted
the prefix (or ended `"done"`) it waits only for the `filters.expect` tokens, also after a failure that comes later:
`ready` posts with the probes still queued, and the first screen's programs are cached. A run that failed before
the prefix, or none, answers by the probes as before. The monitor's `renderer:late-pipeline` uses the same rule and
adds `recorded`: whether both shader modules of the late pipeline are in the file (`null` with no file). The held
warm step and `warming()` allocate nothing in each run state (`__tests__/perf/warm-step.perf.ts`).

**The recording** (`pipelines/record.ts`, `pipelines/recording.ts`, PR 1b). `moku-game pipelines` opens the game's
dev page with `?record-pipelines` in WebKit on a Mac. On such a page of an agent build the runner stays `"none"` and the
state is `"recording"`: `initTimed` puts own-property wraps on the engine's own device before `app.init`
(`createShaderModule`, `createBindGroupLayout`, `createPipelineLayout`, `createRenderPipeline(Async)`,
`createComputePipeline(Async)`); each object becomes an index, each record is kept once, in call order. The monitor's
compile count wraps the same device: each remover puts back the own property it found, so both live in either order.
The warm step holds every probe until the mark, 600 drawn frames after the first scene build that ends after a
`ready` went through (`warming()` answered false), asking for each of those frames; the pipelines recorded by then are
the prefix. Without such a build in 120 s the first take sets the mark and answers `tap: true`. Then the probes go,
and the run is complete once every probe was drawn and no hand-over token is open, after the first screen stood. The
door command `pipelinesTake` answers `{ state: "recording" | "ready", file, tap }`; the file puts Pixi's `batch` and the
engine's `moku-sdf-batch` pipelines first (they draw the splash). No device: `"ready"` with no file. Nothing of it
runs in a release build: every call sits behind the agent guard, and the late-pipeline warning is off while recording.

### Uploading textures before they show

A texture reaches the GPU at its first draw: Pixi makes its GPU texture and uploads the pixels inside
that frame. On a Galaxy A26 (Chrome, WebGPU, Pixi 8.22) one upload costs about 9 ms whatever its size
(median; 41 ms at worst), so the frame that first showed the 6 textures (9.4 MB) of the memory screen
took 55 ms, and 8 ms once they were on the GPU before. `sync.textures.upload(textures)` (F60) moves
that work into the frames before the screen mounts: each texture's source is queued once (the slices
of one atlas page share its source, so the page goes once), and the render phase of a drawn frame
hands up to `renderer.uploads` of them to Pixi's public `renderer.texture.initSource`, right after
the warm-up's probes and before the stage pass. While sources wait it asks for the next frame, so a
screen drawing on demand keeps drawing until the queue is empty; an empty queue costs one compare a
frame and allocates nothing. Each call answers `true` after its last source, at once when every
source is on this device already; a source that left the GPU since is queued again. A source whose upload throws is logged once
(`renderer:upload-failed`, a warning) and counted done: its first draw uploads it, as before. A
source destroyed while it waits is skipped. A stop or a lost WebGPU device answers every waiting call
`false` and forgets what was uploaded: the new device holds none of it.

A texture of `textures.create` stays uploaded until its owner calls `textures.destroy`. Pixi's collector
(60 s unused, checked every 30 s) would take an `ImageSource` off the GPU with no event, so its first
draw would upload it again (F129). The collector stays on for everything else: buffers, render targets
and every source that does not opt out.

```ts
// `assets.warm("ep01.memory")`: the bundle is loaded, its textures go up one a drawn frame.
const renderer = ctx.require(rendererPlugin);
await renderer.sync.textures.upload(record.textures); // true 6 drawn frames later (uploads: 1)
await renderer.sync.textures.upload(record.textures); // true at once: they are on this device
```

#### Decoded images

A WebKit page holds every open `ImageBitmap` as graphics memory of its own, `width × height × 4` bytes, next to the
GPU copy (F189: in WebKit 26.4, 30 images of A Memory Missing held open added 208 MB of "owned physical footprint
(graphics)" and `close()` gave it back at once; on an iPhone 16 Pro Max the page reached iOS's 2048 MB limit). A texture
of `textures.create` made from an `ImageBitmap` keeps its bitmap only until Pixi has the source on the GPU of the
drawing renderer, at its first draw or through `textures.upload`. The step after the stage pass of a drawn frame then
calls `close()` and gives the source a transparent 1x1 `OffscreenCanvas`: a later upload reads that, never the closed
bitmap (WebGPU throws on a closed bitmap; WebGL draws the 1x1 into a texture of the full size). A texture destroyed
before its upload closes its bitmap at once. The step reads Pixi's per-renderer slot of each waiting source and
allocates nothing (0 B with nothing waiting and with 40 waiting). An `<img>` element, or a runtime without
`OffscreenCanvas`, keeps its image.

**A lost device reloads the page.** A freed texture cannot be uploaded to a new device. So at a loss (a lost WebGPU
device or a lost WebGL context) with at least one freed texture alive, the renderer restores nothing and reloads the
page; the save is flushed on `pagehide`. A loss with nothing freed restores as before. Every loss is logged
(`ctx.log.error("renderer:gpu-lost", record)`) and kept in `localStorage` under `moku-game:gpu-losses`, the ten
newest: `{ lossId, at, uptimeS, kind, reason, path, textureMb, heapMb, freed, reloaded, reported, restoreFailed? }`, where
`lossId` is the key of the loss (`"<wall ms>-<n>"`, `n` counting the losses of the page; `renderer:device-lost` carries the
same one, so a reload is matched to its own loss), `at` is the wall clock in
ms, `path` the flow
path, `textureMb` what the lost application held, `heapMb` the JS heap where the browser tells it (Chromium; absent on
WebKit). The next start logs each record no start reported yet, once (`ctx.log.warn("renderer:gpu-lost-before",
record)`), so a loss a reload took away still reaches the log the editor shows.

**A loss always ends in a drawing game (F293).** The reload may not happen (an iOS webview kept the page) and the
browser may never send `webglcontextrestored`: before F293 the game then stood paused on its last frame, often the dim
of a window, until a relaunch. `LOSS_RECOVER_MS` (3000, page ms) after a loss that is still waiting, the renderer
logs `renderer:loss-recover` (`{ kind, reloaded }`), stops waiting for the reload and builds a new application, a
rebuild as for WebGPU. `assets` loads every loaded bundle with pictures again once the renderer draws (its freed images could not
go onto the new device). A restore that landed in time, a later loss and a stop cancel the timer's work. A WebGPU loss
with nothing freed restores at once, as before. A build that threw is tried again at the next deadline, twice at most;
when the last try throws too, or no application can be made at all, the loss is given up (F-LOSS-MARK):
`ctx.log.error("renderer:restore-gave-up", { kind, lossId, attempts })`, and the kept record gets `restoreFailed: true`,
so the next start's `renderer:gpu-lost-before` tells a game that stood stuck from one that came back (`reloaded` only says
the reload was decided). The upload queue answers every call even when something throws past
`initSource` in its step, and the source leaves the waiting map, so a later call queues it again.

Measured headless in Chromium on the A Memory Missing DEV build from a cold boot: decoded bitmaps still open after 30 s
159 MB (WebGL) and 166 MB (WebGPU) before, 22 MB and 21 MB after; after 90 s on WebGPU 235 MB (83 bitmaps) before,
66 MB (21) after: the images of bundles loaded ahead and not drawn yet. The JS heap is flat and the same, ~42 MB.
WebGPU textures of the same run: 138 MB of art, 30 MB of render targets.

**ASTC levels are freed the same way.** A texture of `textures.createCompressed` holds the block bytes of its levels
(2 MB for a 2048 × 1024 picture) only until Pixi has its source on the GPU. The same step after the stage pass then
overwrites the levels of the source's own array with one shared zero-length `Uint8Array`, the same count (Pixi reads `resource` only when it uploads,
and the engine never updates a compressed source again), and the source counts in `release.freed` like a closed
bitmap, so a lost device with such a texture alive reloads the page as it does for WebP. The source keeps its size and
its level count, so the memory counter is the same before and after. A texture destroyed before its upload leaves the
waiting list. No stand-in is needed, so this works without `OffscreenCanvas`. The array the caller handed in is never
written into: the source holds a copy of the list.

### `shots` — `app.renderer.shots`

| Method | Behaviour |
|---|---|
| `take(key: string): void` | Keeps what the next drawn frame shows under `key`, replacing a shot of that key, and asks for that frame. Two keys taken before a frame is drawn get the same picture; a key taken twice is kept once. Does nothing, and warns nothing, without `shots` in the config, while the renderer does not draw, on WebGL, before the pipelines compiled, and while `world.ecs.mode()` is not `"live"`. |
| `has(key: string): boolean` | A shot stands under the key. False before its frame was drawn, after the oldest went for a newer key, and after a lost device. |

See "Shots of the frame".

### `invalidate` — `app.renderer.invalidate(entity)`

| Method | Behaviour |
|---|---|
| `invalidate(entity)` | Tells the renderer, **before** the write, that the Pixi object of an entity's view is about to change in a way it cannot see: a game's own `Display` object, a filter value of `effects`, a particle step. With `onDemand` the frame is drawn when the view was or will be seen (see "Render on demand"); without it nothing changes. No whole-frame form: whole frames come from the renderer's own reasons. Inert, and for an entity without a view: a no-op. |

### `monitor` — `app.renderer.stats()`, `app.renderer.capture()`, `app.renderer.monitor`

| Method | Behaviour |
|---|---|
| `stats()` | `{ fps, drawn, frameMs, textures, textureMb, textureMbSplit: { art, text, targets, kept, other, idle: { targets, kept } }, views, pooled, renderPasses, renderPassesMax, canvasPasses, canvasPassesMax, kept, sources }`, plus `drawCalls`, `redraws` and `rebuilds` in a dev or debug build, and `counts` (the live object counts, see "Live object counts") in an agent build, a fresh object. Inert: all 0, `kept` `{ pictures: 0, mb: 0, retakes: 0, evicted: 0, refused: 0 }`, `sources` `{ count: 0, takes: 0, mb: 0, mpx: 0 }` (also for a game without a `Source`). |
| `monitor.stream(listener)` | Agent builds: the performance log, line by line (see "The log"). The unsubscribe; a second call does nothing. Without the flag the listener is never called. |
| `monitor.frames()` | The frame ring: typed-array columns written in place, the same object every call; `ring.read(into, cursor)` copies the new frames into the caller's arrays without allocating. Capacity 0 without the flag. |
| `monitor.mark(label)`, `monitor.event(name, detail?)` | Agent builds: a mark, an event at the frame it happens in (`scene`, `scene:build` at the start of a scene built aside, `bundle`, `switch`, the editor's `command`, `recorder`, `devtools`, …). A `bundle` event with `action: "file"` (one file of a load, see the assets README) marks no frame and gets `boot` from the monitor: `true` before the first drawn frame. Nothing otherwise. |
| `monitor.beginAgent()`, `monitor.endAgent()` | For engine plugins and the editor's page agent. Agent builds: bracket the agent's own work, measured as the `agent` phase, left out of the spike rule and handed to `time.chargeAgent`. A nested begin and a lone end are ignored. |
| `monitor.setResolution(n \| undefined)` | Every build: draws at `n` from the next frame; `undefined` goes back to the policy (see "Resolution"). Answers the resolution of the next frame. |
| `monitor.counts.register(name, read)` | Agent builds: adds a count to the live object counts, read once a second (see "Live object counts"). A name registered again gets the new reader. At most 16: the 17th throws `[game] Monitor count table is full (16).` The remover; the renderer's `onStop` drops every count. Nothing kept without the flag. |
| `monitor.sections(next?)` | Agent builds: which sections of the monitor run (see "Sections"), one frozen `MonitorSections` until a switch. With `next` it switches the sections named, from the next frame on, and writes a `sections` event; a write needs control (a dev page or `--debug`): on a `--debug=read` page a switch that would change a section throws an `Error` with `reason: "read-only"`, and the sections stay. Without the flag every section answers on. |
| `capture(options?)` | Dev builds only. `{ png }`: a PNG data URL of the whole canvas, bars included, taken right after the next frame is drawn; at once while the clock is paused. `{ png, legend }` with `legend: true`. `undefined` in a production build, while inert, lost or unsupported, and when Pixi cannot read the frame (logged). Options: `legend`, `layers`, `sheet`, `against`; see "Capture". |

`frameAt(ring, age)` (root export) turns one slot into a plain record: NaN as `null`, bits as
names, the path id as the flow path. A reader of the columns names the bits itself with two root exports:
`PERF_CAUSES[i]` is bit `1 << i` of `causes` (a gap spike after a compile reads 9, `["gap", "compile"]`), and
`DEMAND_REASONS[reason]` is the draw reason of `reason` (255: no decision). Both only ever grow at the end.

`textureMbSplit` splits `textureMb` five ways (F236):
`art`, the sources made by `sync.textures.create` (the bundles of `assets`), font pages left out; `text`, the font pages
installed by `sync.fonts.install`; `targets`, the render targets Pixi draws into (filters, effects, transitions);
`kept`, the pictures the engine keeps (`host.keep`, from F12/C14); `other`, every other live source, what Pixi made
itself (gradients, its white texture). A source counts once, the first that fits of kept, target, text, art, other, so
the five add up to `textureMb` up to the rounding. `idle: { targets, kept }` is the share of `targets` and of `kept`
waiting in a pool for reuse: the idle textures of Pixi's `TexturePool` with the targets the trim holds, and the kept
pool (F119) of pictures whose views left. MiB with 2 decimals, all 0 while inert.

- `fps` counts the frames of the loop, drawn or not, over one second of `clock` time; 0 before the
  first full second and when no frame ran in the last second. A gap over one second, a pause or a
  hidden tab, restarts the window instead of reading as one slow frame.
- `drawn` counts the frames really drawn over the same second: equal to `fps` without `onDemand`,
  0 on a screen at rest with it. `drawCalls` is the count of the last drawn frame: a skipped frame
  keeps it.
- `redraws` (dev and debug builds) counts the `Graphics` paths the engine drew per second over the same window:
  shapes, clip masks, nine-slice outlines. A still screen draws none; a fill-only shape whose colour changes draws
  none (its colour is a tint). `rebuilds` counts the times Pixi rebuilt a render group's instruction list per second:
  a still screen rebuilds none, a fade to 0 and back rebuilds at its start and its end. The redraws are one integer
  increment in every build, taken by `end()`; the rebuilds come from a seventh counting class, a `BatcherPipe`
  subclass whose `buildStart` Pixi calls once per rebuild (see "Draw calls").
- `frameMs` is the mean CPU work of a frame over the same second: from the renderer's callback in
  phase `input` to the end of `render`. The clock is the `clock` plugin's: lint L3 keeps the device
  clock out of the renderer. `clock.now()` is whole milliseconds, so one frame reads 3 or 4 ms and
  the mean over a second is exact enough.
- `textures` counts the live sources in Pixi's `renderer.texture.managedTextures`, on WebGPU and
  WebGL alike. Pixi 8.22 builds that list with `Object.values` of a `GCManagedHash`, which keeps a
  `null` slot for every unloaded source, so the `null` slots are skipped for the count and the bytes.
- `managedTextures` is deprecated since Pixi 8.15. Pixi 8.22 has no public replacement: the
  `GCSystem` keeps its resource hashes private.
  `textureMb` estimates their memory: 4 bytes per pixel (PNG and WebP decode to RGBA8), every mip
  level, in MiB. A compressed source (Pixi's `uploadMethodId` `"compressed"`, the ASTC 4×4 pictures of
  `textures.createCompressed`) counts at its real size: 16 bytes per 4×4 block, each level rounded up to whole blocks
  (`Σ ceil(w/4) × ceil(h/4) × 16` over its `mipLevelCount` levels, from `pixelWidth` and `pixelHeight`; a 2048 × 1024
  picture is 2 MiB, not 8). It reads the source's size fields, never its level bytes, so the count stays right after
  the bytes are freed, and the walk allocates nothing. `host.textures()` and the budget `assets` keeps read the same
  rule through `sourceBytes`; the `drawCalls` upload byte count of the monitor stays as it was.
- `views` and `pooled` are read from the `sync` state. `renderPasses` is the measured count of the last drawn frame,
  `renderPassesMax` the most of one drawn frame in the last full second (see "Render passes"). `canvasPasses` and
  `canvasPassesMax` are the same two numbers for the passes on the canvas alone (see "Canvas passes"). `kept` reports
  the kept pictures (see "Kept pictures"): the quads drawn in the last drawn frame, the MiB their textures hold, and
  in the last full second the pictures taken, the pictures the budget evicted and the takes it refused.
- The frame timing costs two `clock.now()` calls and a few number writes per frame; no allocation.
  The rest is read only when `stats()` is called.

#### Render passes

`stats().renderPasses` is measured in every build (F8): on WebGPU an encoder subclass counts every
`beginRenderPass` inside a frame (the seven counting classes of a dev or debug build count it too; a
production build swaps the encoder alone, one boolean test and one typed-array increment per pass);
on WebGL the public runners count a bound target (count-only items in a production build). A frame
that is not drawn counts nothing and keeps the number of the last drawn frame; `renderPassesMax` is
the most of one drawn frame in the last full second, so the frame that took a picture shows there.
Where nothing counts (headless, a test stage, a fake application) both report the estimate below.

`sync.renderPasses()` is the estimate, computed from the filter slots `sync` holds, never asked of the GPU, at call time:
0 while inert; otherwise `1 + Σ over views drawn under the root with an enabled filter (1 + Σ passes of the
enabled slots)`; a view drawn from its kept picture costs nothing, nor does a view inside one or under any node that
is not drawn (an empty or alpha-0 view, a hidden layer: `visible` or `renderable` false up to the root), and the
passes the last flush of the kept pictures made are added (1 per subtree picture, 1 + the slots' passes per filter output, 1 per range picture). A view on its own shader (see "Kept pictures"), a `cache: false` one included, is no pass: its body runs on a mesh in the pass that draws the canvas, and only the copy of its padded picture counts, 1, when the picture, the padding or the resolution changed. A filtered view costs one pass for its content and one per filter apply (spike
P10); a disabled filter costs nothing, and a view whose filters are all disabled counts 0. A view
out of the tree (an unknown layer) counts 0. The pins from P10: no filter `1`; one glow of 1 pass
on a button `3`; one full-screen blur of quality 4 (8 applies) `10`; a glow and a tint on ten
buttons `31`. The renderer is the one owner of this number; `effects` declares the passes per kind
and reads `sync.renderPasses()` for its budget warnings: the same number, without the texture walk
and the fresh object of `stats()`.

#### Canvas passes

`renderPasses` counts every pass; `stats().canvasPasses` counts the passes on the canvas, in every build. Each one
after the first is a break of the canvas: on a tiled GPU a store and a reload of the whole canvas, so breaks =
`canvasPasses - 1`. On WebGPU the lazy canvas pass tells the monitor at every real begin, through `host.onCanvasPass`
(`host/render-pass.ts` never imports the monitor): one typed-array increment, inside a frame only. On WebGL the runners
of `renderPasses` count a bind of the canvas. `canvasPassesMax` is the most of one drawn frame in the last full second,
and a frame that is not drawn keeps the numbers of the last drawn one, as for `renderPasses`.

Where nothing counts (headless, a test stage, a fake application, and a canvas with multisampling, which is left to
Pixi: see "The canvas pass on WebGPU") both report the estimate: 0 while inert, otherwise 1 + the views drawn live
under the root with an enabled filter, by the walk of `sync.renderPasses()`. A kept view, a stack of alphas drawn by
its quad, a view inside a picture and a view not drawn add 0; a view drawn live adds 1 however many applies it has. The
pins: no filter `1`; one view drawn live `2`; ten `11`; a kept view `1`. It is counted at every read, so a take shows at
once.

#### Draw calls

`drawCalls` is counted in dev and debug builds only, on WebGPU. Under WebGPU three Pixi 8.22 classes issue
every draw of the scene: `GpuBatchAdaptor.execute` (one `drawIndexed` per batch),
`GpuGraphicsAdaptor.execute` (one per instruction of the graphics context) and
`GpuEncoderSystem.draw` / `drawIndirect` (meshes, tiling sprites, particles, filters).
`monitor/draw-calls.ts` builds counting subclasses of them from the module object, each with the base's `static extension` object, and `host/init.ts` swaps them in
through `pixi.extensions.remove` and `add` after `loadPixi()` and before `new Application()`,
because Pixi builds its systems and adaptors inside `init`. No native prototype and no Pixi
instance is patched. The swap happens once per host state: a restore after a lost device reuses the
classes. `onStop` swaps Pixi's own classes back, so a second `createApp` on the page (HMR) starts
from them. A Pixi module without the three classes draws on uncounted, with `ctx.log.warn`.

The install sits behind the inline dev or agent guard (a dev page and a debug page count draws)
and logs `"moku:dev"` with `{ command: "renderer.monitor" }`, so a production `define` folds it
and the counter leaves the bundle; `stats()` then has no `drawCalls`, `redraws` or `rebuilds` field. The guard is the one of
`capture()` written as a positive branch (`(typeof __MOKU_GAME_DEV__ !== "undefined" &&
__MOKU_GAME_DEV__) || (typeof __MOKU_GAME_AGENT__ !== "undefined" && __MOKU_GAME_AGENT__)`): Bun 1.3.14 drops
code used only inside a folded `if`, but keeps code used after a folded early `return`. `api.ts`
hands `host` the counter under the same guard, so a production build drops the counter module. `begin()` starts the count of a frame at 0 and
`end()` closes it, so a draw between frames, as a capture's extract, is not counted. The WebGL
fallback reads 0: the three classes are WebGPU ones. Known misses: Pixi 8.22 issues two kinds of
native draws outside the three classes, and no subclass sees them. The MSAA restore
(`GpuMsaaRestore`) draws the kept colour of a multisampled target back in, one `pass.draw(3)` per
colour attachment, each time a pass reopens that target, as the screen after a filter. It runs
only with `antialias: true`, whose default is false, and then only on a tile-based GPU (Apple, ARM,
Qualcomm, Imagination) or on a target marked `transient`. The mipmap generator
(`GpuMipmapGenerator`) draws every level below the first with one `draw(3)`, each time a source
with `autoGenerateMipmaps` is uploaded or updated. The project pins 8.22.0, and a unit test against
the real module pins the three names, their `extension` metadata and their methods.

#### Measuring frames (agent builds)

In an agent build (`__MOKU_GAME_AGENT__`: dev pages and `--debug` builds) the monitor attaches at
the first ready and after every restore. `time.measure` hands it every frame (the gap, the ticks the
cap skipped, the six phases, the start delay, the work, one frame of the loop's rate); the commit
writes one slot of the ring from it and from what the counting classes saw: render passes where
Pixi begins them (stencil passes on WebGPU), draws, filter applies with their pixels and the four
filter kinds with the most, uploads with their bytes, pipeline compiles, the five slowest world
systems (`world.systemTimes()`), the flow path, the flow edges taken before it (`flow.edgeTimes()`, see "Flow
edges"), the changes of the frame (resize, resolution,
scene, bundle, restore). The counting is seven subclasses swapped in through `extensions`
(`BatcherPipe`, `GpuBatchAdaptor`, `GpuGraphicsAdaptor`, `GpuEncoderSystem`, `FilterSystem`, `GpuTextureSystem`,
`GlTextureSystem`); on WebGL a pass is a bound target, seen on Pixi's public runners. Compiles are
counted on GPU objects of this application only: own properties on the engine's own device and
`linkProgram` on this app's WebGL context. A pass's kind is `canvas` for the canvas, `filter` while a filter applies,
`texture` otherwise (a kept picture's take); on WebGPU the canvas is the view's render target, kept at attach and
compared by identity, because Pixi 8.22 marks every WebGPU target `isRoot` when it first binds it. Long Animation
Frames come from a `PerformanceObserver`
(long tasks where the browser has no LoAF, none on WebKit), the heap from Chromium's
`performance.memory`. The per-frame path allocates nothing: indexed stores into typed arrays
allocated once; a dev-only probe (`monitor-alloc.test.ts`, under Node's heap sampler) checks it, and the `alloc` gates
of `__tests__/perf/` (`bun run test:perf`) check the frame (with and without flow edges), the sections and the sync
pass in bytes per call.
`monitor/clock.ts` is the one renderer file that reads the page clock (lint L3 ignores it).

**The spike rule.** The budget of a frame is one frame of the rate the loop can reach (`monitor.budgetMs: "rate"`,
the default): `max(1000 / rate.fps, 1000 / displayHz)`, since a loop runs no faster than its panel. 8.33 ms at the
120 fps target on a 120 Hz panel, 16.7 ms at the 60 fps fallback, and 16.7 ms at the 120 fps target on a 60 Hz panel.
While `time` does not know the display yet (`FrameMeasure.displayMs` NaN), the display is guessed from the ticks: the
median of the last nine tick intervals of 50 ms or less (a frame's gap over the ticks it spans), snapped to a display
rate within 5 %; a median that matches none leaves the rate's budget. A number is a fixed line. The ring's `budgetMs`
column keeps the budget each frame was judged by. A frame is a spike when its gap, the agent's work left out, is over
`1.5 × max(budget, cap, the previous frame's cap)` (`gap`: the gap of a wake frame is an interval of the idle cap),
when its work, the agent's left out, is over the budget (`js`), or when its GPU time lands over the budget (`gpu`).
With `budgetMs: 16.7`: a gap of 25.0 ms is no spike, 25.1 ms is; at the idle cap of 30 fps the line is 50 ms, also
for the frame that wakes. A gap that says nothing is not judged: on a hidden page, on a throttled one (this gap and
the previous one over 500 ms, with work under half the budget), and between two frames that drew nothing (the ticks
of a still screen); the frame that draws again is judged. A spike is annotated with `compile` (a compile in the frame
or, for a gap spike, in one of the 4 frames before it: the stall comes after the compile), `upload` (1 MB or more),
`longFrame` (an overlapping Long Animation Frame) and the hint `gc?` (a gap of 500 ms at most with work under half the
budget, after the heap dropped by 0.5 MB or more: Chromium only, a hint, never a certainty). A stepped frame is never
a spike. A sample's `gaps.missed` counts the frames with the `gap` cause: the same line and the same exceptions, one
rule for both (a 120 fps loop on a 60 Hz panel misses none).

#### Sections

The monitor's per-frame work is eight sections (`MONITOR_SECTIONS`, root export; the names of the editor's contract),
each on unless `renderer.monitor.sections` or `monitor.sections({ … })` switches it off: `gpu` (the GPU timer),
`passes` (the pass ring and its stencil count, and the draws, filter applies, uploads, instruction rebuilds and render
targets the counting classes count, and the uploads one by one, see "Upload events"), `shaders` (the pipeline compiles and shader modules), `problems` (the problem
rules' accumulators and their judgment), `memory` (the heap read of every frame and its `gc?` hint), `systems` (the time
of every world system), `nodes` (the change marks of the frame and its draw reason) and `longFrames` (the long frames the
browser reports). A section off skips its part of the commit and its counting increments (one bit test each); its ring
columns read NaN and its sample fields `null`, as on a build that cannot measure them, and while `passes` is off
`stats().drawCalls` and `rebuilds` read 0. The header's `sections` is the object `monitor.sections()` answers, so a
switched-off section differs from one `measured` does not list; a `sections` event names the sections `{ on, off }`.
Every `sample` carries `sectionsMs`: the page-clock ms of the second each section's part of the commits took, 0 for one
that is off, and `base`, the rest of the commits; a commit reads the clock once per section that runs. Pixi-side
counting is not timed. An Android WebView's clock is coarse, 0.1 ms: a part shorter than that adds 0 or 0.1 ms at a
time, so read the sum over the second, never a single frame.

#### Flow edges

In an agent build the flow times every edge into a ring of the last 256 (`flow.edgeTimes()`, see the flow README, "The
edge timer"). Every commit, in no section, takes the edges timed since the previous commit: they were taken before the
frame started or inside it, so they count in this frame. While none came that is one read and one compare; nothing
allocates either way (the `alloc` gates of `monitor-commit.perf.ts`). The commit runs after the flush, as the systems:
the edges of the frame that flushes belong to the next second. Four ring columns hold them:

| Column | What |
|---|---|
| `edges` | `Uint16Array`: the edges taken before the frame. |
| `edgeMs` | `Float32Array`: their whole-edge ms summed (`EdgeTiming.ms`: the commit, the journal and the `flow:edge` emit). |
| `edgeMaxMs` | `Float32Array`: the costliest of them. |
| `edgePath` | `Uint16Array`: the path id in `frames().paths` of the node that took the costliest one; the same table as `path`. |

A frame without an edge reads 0 in all four, a page whose flow does not time edges (no `time.agentClock()`) reads NaN
in `edgeMs` and `edgeMaxMs`. `frameAt(ring, age).edges` is `{ count, ms, maxMs, maxNode }`, `null` without an edge.

The log gets them at the flush, built only there and only with a listener, frozen like every line:

- one `edge` line per edge: `{ v, kind: "edge", t, build, frame, node, outcome, next, ms, commitMs, hooksMs, bodyMs,
  wallMs }`, oldest first. `t` is the page epoch ms of the edge's start, `frame` the frame it counts in, the times in
  ms with 2 decimals. `bodyMs` is the node body's first synchronous slice, `null` when no body ran (a node without
  `run`, a slot, a substituted sub-flow, a recovery, an inbox event); `wallMs` runs from the node's entry to the edge,
  `null` for an edge no node entry led to. The event bus awaits its listeners in turn, so `commitMs` and `hooksMs`
  hold only the first listener of `model:committed` and of `flow:edge` up to its first `await`.
- `sample.edges`: `{ count, ms, bodyMs, maxMs, maxNode, lost }` of the second, `bodyMs` the sum of the bodies that ran
  and `maxNode` `null` without an edge. `lost` counts the edges the flow's ring overwrote before the flush could write
  their lines (more than 256 in a second), each once. A flush without a listener passes the edges of its second: a
  listener that comes later gets none of them, and they are not lost.
- `spike.edges`: the edges counted in the spike frame that the flow's ring still holds, as the `edge` line without
  `v`, `kind`, `t` and `build`.

All three are `null` where edges are not timed. `PERF_LOG_VERSION` stays 1: a reader skips a kind it does not know.

#### The log

`monitor.stream(listener)` hands a listener one JSON object per line, every one with `v: 1`
(`PERF_LOG_VERSION`), `kind`, `t` (page epoch ms, `performance.timeOrigin + performance.now()`) and
`build` (spec 10's build id, `null` on a page without one). Every line is a fresh object, frozen all
the way down: a listener may keep it. A reader skips a kind or a field it does not know; "not
measured on this build or backend" is `null`, never 0.

| Kind | When |
|---|---|
| `header` | At once to each new subscriber: the device (`model` from the native shell as it gives it, trimmed, case kept, else the Android user agent, with `modelFrom`; `memoryGb` the shell's installed RAM, else the browser's coarse `navigator.deviceMemory`, with `memoryFrom`, `"shell" | "browser" | null`; the same reader as `app.platform.device()`; `webview` the Chrome major of an Android WebView, `; wv)` in the user agent, or of the page in the native shell, else `null`; `browser` the Chrome major of any Chromium page), the GPU and its timer, the display, the shell's thermal reading, the loop's frame rate (`rate`, `time.rate()`), the config (`budgetMs`: the newest frame's budget), what is measured (`targets` where render targets are counted), the app id (`app: { id }`, `__MOKU_GAME_APP__`: `"com.mokulabs.timber.debug"` in a native debug build, `null` without one), the debug drawing (`debug: { overdraw }`) and the sections of the monitor (`sections`, as `monitor.sections()` answers them). On the native shell it waits for `__MOKU_NATIVE__.ready`, 500 ms at most. |
| `startup` | Once, at the first flush after the first drawn frame, and to every later subscriber after its header: HTML, the bundle's download, parse, evaluate, the Pixi chunk, `app.init`, the first frame, the boot long frames. |
| `sample` | Once a second of page clock (and on a pause, for the partial second): counts, gaps with their histogram (`PERF_GAP_BUCKETS`), work, phases, systems, GPU time, passes, draws, filters, uploads, compiles, long frames, heap, textures, what measuring cost, the live object counts (`counts`), the render targets made and dropped (`targets: { created, destroyed }`, WebGPU; `null` elsewhere; not the memory of `textures.targets`), what each section of the monitor cost (`sectionsMs`, see "Sections") and the flow edges of the second (`edges`, see "Flow edges"). |
| `edge` | At a flush, after the sample: one per flow edge the frames of the second took (see "Flow edges"). |
| `spike` | At a flush, once its GPU time landed or a flush later: the frame's record, systems, compiles, filters per kind, passes with GPU time, kind and label and their detail (see "Pass detail"), the flow edges counted in the frame (`edges`), the long frames around it. |
| `longFrame` | When the observer delivers one. |
| `event` | As it happens: `resolution`, `device-lost`, `device-restored`, `pause`, `resume`, `display` (a resize, a restore, a turn, or a display rate `time` learned: the `PerfDisplay` of the moment, with `hz`, `time.rate().displayHz` or `null`), `compile`/`upload` (at a flush), `shader`, `upload` per texture upload and `problem` (at a flush, see below), `debug` (`{ overdraw }`, when the overdraw switch moves), `sections` (`{ on, off }`, when a switch changes them), `rate` (every `time:rate`, the payload as its detail), `scale` (a `time:rate` that moved the render scale: `{ from, to, reason, fps }`), and every `monitor.event` call. |
| `mark` | `monitor.mark(label)`, an auto mark when the flow rests on a new path, and once each the auto boot marks `boot:<phase>` (see "Boot marks"). |
| `thermal` | Every `time:thermal` reading of the native shell. |

The engine sends nothing anywhere: the listener decides (the editor's page agent posts the lines to
its collector). Without a listener no line is built; the ring records anyway. The editor's collector
writes two kinds of its own into its copy of a log, `gap` (lines a device lost) and `telemetry` (wired
device telemetry); the engine never writes them (`PerfGapLine`, `PerfTelemetryLine`).

#### Pass detail

Each render pass of the pass ring (`frames().passes`, `capacity × 4` of them) carries, beside its
frame, index, kind (`PASS_KINDS[kind]`), stencil, size, GPU time and label:

| Column | What |
|---|---|
| `owner` | The entity whose filter drew the pass (sync notes it per Pixi filter in `filters.set`: the filter, the stages of its inputs and a blur's two pass filters); 0 for the canvas, a texture pass and a filter no view hangs. |
| `kind2` | The filter's kind, **1-based** into `frames().kindNames` (`kindNames[kind2 - 1]`, `"other"` first), 0 for none: the rule of the frame's `fltKind` column too. |
| `drawsAt` | The frame's draws when the pass began (WebGPU; draws are not counted on WebGL): a pass drew up to the next pass's `drawsAt`, the last one up to the frame's `draws`. |
| `format`, `resolution` | The target's texture format (by reference) and resolution; `null` / NaN when unknown. |
| `restart` | Why a canvas pass began, an index into the root export `CANVAS_RESTARTS` (append-only): `"first"` the first begin of a render call, `"filter"` a begin after a pass into another target, `"mask"` a restart for a stencil push, `"depth"` a restart for the first depth use, `"empty"` an owed clear or a settle with no draw. 0, `"none"`, for any other pass and on WebGL. A verify draw inside a frame is a render call of its own: it may add a second `"first"`. |

A spike's `passes[]` reads the same: `owner` and `view` (the owner's view label when the line is
built), `filter` (the kind id), `draws` (`null` where draws are not counted; they add up to the
frame's draws), `format`, `resolution`, `kept: true` for the take of a kept picture (its label
starts with `kept:`), and `restart` as its name, no key for `"none"`. A filter chain is the passes of one owner in a row. `frames().systemNames` names
`sysIdx`; a world that registers a system makes a new array, so a reader sees the growth by identity.

#### Shader events

Every pipeline the engine's device creates (WebGPU) or program it links (WebGL), and every WebGPU
shader module, is kept in a ring of 64 records with its frame, label, CPU time and where it happened:
the index of the pass of the frame, and the filter kind and its owner while a filter applies (a
compile of a plain batch has none). At each flush with a listener, every record not sent yet becomes
one `shader` event, `ShaderEventDetail`: `{ what: "compile" | "module", label, ms, frame, boot,
during: { pass, filter, owner, view } }`, `boot: true` up to the first drawn frame (a listener that
comes after the boot still gets the records the ring holds). `SHADER_WHATS` lists the values of `what`;
`variant` and `relink` come later. The `compile { frame, count }` event stays as it was.

On WebGPU a pipeline costs its frame on the GPU queue, not in its call (F258: a cold pipeline waited ~370 ms on the
queue of an iPhone while its JS call took 0–1 ms). A pipeline made inside a frame, on a device whose queue has
`onSubmittedWorkDone`, waits: at the end of that drawn frame the monitor asks the queue once, and the answer sets
`ms` to the time from the pipeline's call to the moment the frame's work was done. A rejection, a frame that was not
drawn, a pipeline made outside a frame or a device without the call give `ms` the call's time. The `shader` events
stop at the first record still waiting, until its answer lands; one that waited 2 s, and every waiting record at a
detach, a restore and the stop, takes the call's time. A spike line written while its record waits carries the
call's time. **The records of one frame share one wait: never sum the `ms` of one frame's records.**

`renderer:late-pipeline` (a warning, `{ label, filter, recorded }`): a WebGPU pipeline made inside a frame whose
warm-up step drew no probe, while the warm-up is not warming (the rule of `warming()`, the pipeline Worker's run
included): one the warm-up missed, compiled in play. `filter` is the kind of the filter applying then, or `null`.
`recorded` says whether both its shader modules are in the game's `pipelines.json` (`null` with no file; see
"Compiled in a Worker"). Once per `label|filter`, forgotten at the stop; never with `warm: 0` or on a
renderer that cannot warm. Agent builds only.

#### Upload events

In an agent build the counting texture systems (both backends) time each `onSourceUpdate` with two reads of the page
clock while the `passes` section is on, and keep one record in a pre-made ring of 512 (typed columns, the key and the
format by reference; 0 B per upload, `upload-record.perf.ts`). At each flush with a listener every record not sent
yet becomes one `upload` event, boot frames included:
`{ key, mb, ms, width, height, format, frame, boot }`. `key` is the source's `label`, which `assets` sets to the
asset key (the page id for an atlas page); `"target"` for a render target (`mb` 0: it sends no pixels), `"text"` for
a page `sync` marked as text without a label, `"other"` for the rest (Pixi's own canvases among them). `mb` as the
per-frame count reckons it (4 bytes a pixel, a compressed source by its levels), `ms` the CPU time of Pixi's
upload, `frame` the frame it ran in (between frames: the next one), `boot` true up to the first drawn frame, as for
`shader`. When the ring overwrote records no flush had sent, one `upload` event `{ lost }` comes first. The per-frame
`upload { frame, mb }` event stays as it was.

#### Boot marks

Each boot phase is written once as an auto `mark` line `boot:<phase>`, its `t` the epoch of the phase, at the first
flush with a listener after the first scene frame (a phase that never came is never written):

| Label | The moment |
|---|---|
| `boot:page` | The page's `moku:script` mark, else `moku:main`. |
| `boot:engine-start` | `moku:init-start`, before `app.init`. |
| `boot:assets-ready` | `moku:assets-ready`: `assets` marks it once its `boot` tier is in. |
| `boot:first-scene-frame` | The end of the first drawn frame after the first `scene` event. |
| `boot:first-input` | The end of the first drawn frame, from the first scene frame on, at which the flow rests at a gate (`flow:rest`) and took no edge since: the first frame a tap can be answered. A guide's input lock is not read. |

There is no `boot:webview`: the native shell gives the page no WebView-ready time. Once both frame phases are known
the commit checks one flag a frame.

#### Problems

Once a second the flush judges three rules from accumulators the frames fill without allocating, and
writes a `problem` event once per crossing (`ProblemEventDetail`, rules `PROBLEM_RULES`): `{ rule,
severity, owner, view, filter, value, threshold, since, frames, reason? }`, and `{ rule, cleared: true,
owner, view }` when the condition stops.

| Rule | When | `value` |
|---|---|---|
| `filter-still` (warn) | A filtered view whose kept record is live while kept pictures are on stood still (no stage-1 change) for `stillFrames` drawn frames, its filter applied in every one of them over `stillMpx` a frame. `reason: "budget"` when its take was refused for the kept budget, `"not-eligible"` otherwise. A view without a kept record (a filter that reads the screen) is not judged. | Still frames |
| `target-churn` (warn) | Render targets made and dropped `churnPerSecond` a second for `churnSeconds` seconds in a row (`reason: "rate"`), a target made in an idle frame (`"idle"`), or made within `churnAfterTrimMs` after a pool trim (`"after-trim"`). WebGPU. | Targets made and dropped in the second |
| `retakes` (info) | A kept view taken again 3 times or more in 2 seconds, its first take left out. | Takes per second |

#### Live object counts

The leak detector of a debug build: `sample.counts` and `stats().counts` read, once a second and at
call time, `entities` (`world.ecs.count()`), `views` (the views of `sync`), `timers`
(`clock.pending()`), `frameListeners` (`time.onFrame` callbacks) and `clockListeners`
(`clock.onElapsed` listeners), and every count a plugin registered with `monitor.counts.register`:
`input`, which depends on the renderer and cannot be read by it, registers `inputListeners` in
`onStart`. A screen entered and left brings every count back to where it was; a count that grows by
one a visit is a listener or a timer the screen leaves behind.

#### Overdraw heat map

`sync.debug.overdraw(true)` (or the door `game.debug { overdraw: true }`) draws every frame so that a
pixel's brightness counts the layers drawn there: 1/16 white a layer, white at sixteen and more. Only
the stage pass changes: right before it every node under the root blends `"add-npm"` (alpha adds up),
every layer draws at alpha 1/16 and every node under it at 1 (0 stays 0), filters are off, kept pictures
draw live (`kept.live`: every record bypassed, the entries of every range picture lifted), and one
`ColorMatrixFilter` on the root turns the frame's alpha into grey; right after it every node gets its
own alpha, blend mode and filters back. Between frames the tree is the game's, so the oracles, a
capture and the editor read the game, and off draws it again from the next frame. While on, every frame
is asked for, also with `onDemand`. A texel a texture leaves transparent adds nothing; outside the
root's bounds the background shows. Public Pixi API only. The frames are marked in the log (`debug`
event, `header.debug.overdraw`). Dev and debug builds only. The browser leg
`bun tests/visual/overdraw.visual.ts` checks it on the GPU.

#### GPU time

On WebGPU with the engine's own device (agent builds request it with Pixi's features plus
`"timestamp-query"`, handed to Pixi as `webgpu.gpu`), the first 32 passes of a frame carry
timestamp writes, resolved into Pixi's own command buffer and read back per batch of up to eight
drawn frames. A late time is written into the slot of its frame and clears `gpuPartial`; a 33rd
pass or a busy batch keeps the flag. On WebGL the disjoint timer query times each render call
where the browser has it (no time per pass). Chrome rounds stamps to 0.1 ms unless its flag is set.
Compare frame pacing and late frames across rates, never raw GPU ms: the A26's GPU clocks down at
60 fps and its ms rise.

#### What is not counted

Passes Pixi opens on command encoders of its own (a stand-alone clear between frames, the mipmap
generator, the MSAA restore), a pass outside a frame (an extract, a capture), and an upload between
two frames (zeroed by the next frame's start; Pixi uploads lazily at the first draw, inside a frame).
The passes of the kept pictures are counted: they are rendered inside the frame, before the stage
pass (`kept:<label>#1|#2.<k>|#3` and `freeze:<id>` name them in an agent build's pass records). A
WebGL pass has no stencil count and no GPU time of its own. A WebKit page reports no long frames.

#### Capture

- `capture()` guards with the dev or agent refusal `(typeof __MOKU_GAME_DEV__ === "undefined" ||
  !__MOKU_GAME_DEV__) && (typeof __MOKU_GAME_AGENT__ === "undefined" || !__MOKU_GAME_AGENT__)`
  inline, not with `isDev()`: Bun does not inline a function across modules, and the inline guard
  folds under a production `define`, so the capture code leaves the bundle; a debug page keeps it.
  `game.capture` with `diff` writes the state, so on a `--debug=read` page it throws `controlReadOnly`. The dev branch logs `"moku:dev"`
  with `{ command: "renderer.capture" }` at debug level, plus `options: [...]` with the names of the
  options given (`legend` counts when true). `renderer.extract.base64` exists on the
  shared systems of both backends (8.22); it draws the stage into a texture over `app.screen`,
  cleared with `config.background`. The captures due on one frame with the same layers and legend
  share one extract. `onStop` answers a capture still waiting with `undefined`.
- **Timing.** A picture is of the next drawn frame: `monitor.end()` decides which captures are due
  and reads what they keep of the frame (the legend, the game time); the extract runs in a task of
  its own right after that frame (`setTimeout` 0), before the next frame changes the stage, inside
  the agent span (`beginAgent`/`endAgent`), so its draw and read-back are the agent's phase and
  never game frame time (F62). At once while the clock is paused. A capture still waiting when the game pauses is served by the
  `lifecycle:changed` hook (`paused: true`) one microtask later, so a pause inside a frame lets
  that frame end first: a plain capture is taken at once, a running sheet steps what is left of its
  spacing, or nothing when an earlier sheet served on the same pause stepped past it. The hook
  carries the same positive dev or agent guard as the draw-call counter, so a production build drops it with
  the capture code. A clock that runs again by then leaves it to the next frame. The legend is measured on that same frame; the extract's
  synchronous render follows right after it, and only the PNG encode comes later. Every option draws on the picture after the
  extract, on an `OffscreenCanvas` 2D context (`monitor/picture.ts`): the player never sees a toggle
  or a badge.
- **`layers`** draws only these layers of the scene. Every name must be in
  `world.projection.layers()`, else `[game] game.capture: layer "sky" is not in the scene.` with the
  names to use; `[]` throws `[game] game.capture takes at least one layer.` `host.extract(hidden)`
  sets `visible = false` on the containers of the other layers (`sync.layerContainer`) around the
  synchronous `extract.base64` call and sets them back right after it returns its promise, also when
  it throws; a container hidden already stays hidden. A `Parent` child follows its parent's layer.
- **`legend`** numbers every entity of `world.ecs.snapshot().entities` that has a
  `projection.keyOf` address and a `sync.boundsOf` box, in a layer drawn: a ui element with a visual,
  a board view. A bare button without a fill has no box and no number. `rect` is the box through
  `viewport.toScreen`, minus the canvas's `getBoundingClientRect` origin, times the Pixi resolution,
  rounded: picture pixels. Entries are sorted by `rect.y`, then `rect.x`; `n` counts from 1 in that
  order. A badge sits at each rect's top-left corner: the number in a `12 × resolution` px
  sans-serif, white on a black box with 2 px padding. Without the option the answer has no `legend`.
- **`sheet: { frames, everyMs }`** takes 2 to 12 whole frames, `everyMs` above 0 and at most 5000,
  else `[game] game.capture takes a sheet of 2 to 12 frames, every 1 to 5000 ms.` Frame 1 is taken as
  above. Between frames, a paused clock runs `time.step(everyMs)` once, what `game.step` does, with
  a `moku:dev` entry `{ command: "renderer.capture", step: everyMs }`; this is the only thing a
  capture does to the game, dev only. A running clock is waited for until `time.snapshot().elapsed`
  grew by `everyMs` (scaled game time, so `game.timeScale` stretches a sheet), and the frame drawn
  then is taken; after 600 drawn frames without that, `[game] game.capture sheet: game time did not
  advance.` The sheet has `ceil(sqrt(frames))` columns and as many rows as needed; every cell is the
  picture scaled by `min(1, 2048 / (columns × width))`, aspect kept, with an 8 px gutter around and
  between the cells on `#202020`, left to right and top to bottom, and a badge with the frame number
  at each cell's top-left corner. The answer is `{ png }` of the sheet.
- **`against`** is a PNG data URL of an earlier capture. Both pictures are decoded with
  `createImageBitmap`; different sizes throw `[game] game.capture: the pictures differ in size.` A
  pixel differs when one RGBA channel differs by more than 24, the visual runner's default. The
  answer shows `#ff0000` where pixels differ and the current picture faded elsewhere: its grey
  (`0.299 r + 0.587 g + 0.114 b`), then `255 - (255 - grey) × 0.4`. `monitor/picture.ts` has its
  own compare: `src/visual/page-script.ts` keeps its copy, since Playwright serialises that file's
  functions and lint L12 keeps `src/visual/**` out of the plugins.
- **Combinations.** `layers` combines with everything. `legend` combines with `against`: the badges
  of the current frame on the diff picture. `sheet` with `legend` or `against` throws
  `[game] game.capture takes a sheet on its own.`
- **No 2D canvas.** Where `OffscreenCanvas` is missing, a capture with no option still answers
  `{ png }`; one with an option throws `[game] game.capture needs OffscreenCanvas for legend.` with
  the first option given. While inert the answer is `undefined` before that check; the values of
  the options are checked first, in every state.

### Pose helpers (engine-internal)

`sync/pose.ts` exports pure functions over `world.ecs`. They are not root exports: `input`,
`anim` and `ui` import `rootPoseOf` and `localPoseOf` from `../renderer/sync/pose` and never walk
the `Parent` chain themselves; `sync` places the corners of a box with `rootPointOf`.

| Function | Answers |
|---|---|
| `rootPoseOf(ecs, entity, own?)` | The entity's `Transform` composed through its `Parent` chain, every pivot applied: where it really is in reference space. `own` replaces its own `Transform` (the rest pose, for `anim.at`). The answer keeps the entity's pivot, so writing it into the `Transform` of an entity without a parent does not move the view. |
| `rootPoseInto(ecs, entity, out, own?)` | The same pose written into `out` (its `pivot` object too) and answered: no object of its own, for a reader that asks every frame (`effects`' following emitters, `ui` anchors). `out` is an `AxisPose`, a `TransformValue` with `scaleX` and `scaleY` required: both are written on every call, 1 for an entity without them, so a reused `out` never keeps the factor of the entity before. |
| `localPoseOf(ecs, parent, root)` | The inverse: the local pose under `parent` that lands on `root`, per axis. `parent` 0 answers `root` itself. A parent collapsed to scale 0, or to a factor of 0, counts as 1. |
| `poseUnder(above, local)`, `applyPose(pose, point)` | The two steps of the walk, pure: a local pose placed under its parent's, and a local point moved one space up. Both multiply the factors per axis. |
| `rootPointOf(ecs, entity, point)` | Where a local point of the entity lands in reference space: the point through the entity's `Transform` and its `Parent` chain, with the real scale. `boundsOf` brings the four corners of a hit box through it. |

A pose that may reach the ECS (`rootPoseOf`, `localPoseOf`, `poseUnder`, and the drag lift of `input`) has `scaleX` / `scaleY` only where the factor is not 1 or the stored value already has the key, so lifting a plain view adds no key to `ecs.snapshot()`. The shear of a rotated child under a non-uniform parent is not represented in a pose: a pose is a position, a rotation, a uniform scale and two factors, applied scale first, then rotation.

```ts
// A board cell at (100, 200) inside a slot at (40, 60) scaled 0.5.
const world = ctx.require(worldPlugin);
rootPoseOf(world.ecs, cell); // { x: 90, y: 160, rotation: 0, scale: 0.5, pivot: { x: 0, y: 0 } }
localPoseOf(world.ecs, slot, { x: 90, y: 160, rotation: 0, scale: 0.5, pivot: { x: 0, y: 0 } });
// { x: 100, y: 200, rotation: 0, scale: 1, pivot: { x: 0, y: 0 } }
```

## Configuration

| Key | Type | Default | Meaning |
|---|---|---|---|
| `mount` | `string \| HTMLElement \| undefined` | `undefined` | Where the canvas goes. `undefined` keeps the plugin inert. |
| `background` | `number` | `0x000000` | Clear colour, and the colour of the bars around the frame. |
| `antialias` | `boolean` | `false` | Antialias the whole canvas. |
| `maxResolution` | `number` | `2` | Cap of `devicePixelRatio`. Memory grows with its square. A player's graphics setting is applied by `monitor.setResolution`. |
| `preference` | `"webgpu" \| "webgl"` | `"webgpu"` | Passed to Pixi. Pixi falls back to WebGL by itself. A game whose features bring a backdrop filter (`defineFilter({ backdrop: true })`) also gets Pixi's `useBackBuffer`: on WebGL every frame is drawn into a back buffer and copied to the canvas, which such a filter reads under its view; WebGPU ignores it. On WebGPU the canvas takes the platform's preferred format (`rgba8unorm` on Android) instead of Pixi's `bgra8unorm`: in another format Chromium keeps a converted copy while frames are drawn, about +10 MB of GPU memory on the A26 (F226). A backdrop game keeps `bgra8unorm`, because Pixi copies its canvas into a pool texture of that format. |
| `aspect` | `{ min, max }` | `{ 4 / 3, 21 / 9 }` | Allowed long side / short side. A window outside it gets bars. |
| `poolLimit` | `number` | `1024` | Display objects kept in all pools together, the wrappers of parent views among them. A dropped view gives its object and its wrapper back, and the next view with the same look takes them instead of a new one: a closing window feeds the next window (hot path 2в; A26: slowest frame of the shop open over the board 62.9 → 56.2 ms, album set page 45.4 → 43.3 ms). Past the limit the oldest is destroyed. Measured on the A26: about 1.2 KB of JS heap per pooled object, so about 1.2 MB when full. |
| `unsupportedMessage` | `string` | `"This device cannot run the game."` | Text of the unsupported-device screen. |
| `loadPixi` | `() => Promise<PixiModule>` | `() => import("pixi.js")` | Loader seam. Tests pass a fake module. |
| `debug` | `{ nineSlice?, verifyFrames?, kept?, overdraw? }` | `{ nineSlice: false, verifyFrames: false, kept: true, overdraw: false }` | Debug drawing and checks at start, a switch left out is off (`kept` left out is on); `sync.debug.nineSlice(on)`, `sync.debug.verifyFrames(on)`, `sync.debug.kept(on)` and `sync.debug.overdraw(on)` switch them at run time. `verifyFrames` and `overdraw` work in dev and debug builds only. |
| `onDemand` | `boolean` | `false` | Draw a frame only when something on the screen changed (see "Render on demand"). Off: every frame is drawn, as before. |
| `monitor` | `{ budgetMs, frames, stillFrames?, stillMpx?, churnPerSecond?, churnSeconds?, churnAfterTrimMs?, sections? }` | `{ budgetMs: "rate", frames: 1024, stillFrames: 60, stillMpx: 0.25, churnPerSecond: 4, churnSeconds: 3, churnAfterTrimMs: 1000 }` | Agent builds: a frame over `budgetMs` is a spike (`"rate"`: one frame of the rate the loop can reach, the frame's rate or the display's when slower, 8.33 ms at 120 fps on a 120 Hz panel, 16.7 ms at 60 or on a 60 Hz panel); the ring keeps `frames` (64 to 16384), render passes 4x as many. The other keys are the thresholds of the `problem` rules (see "Problems") and `sections`, the sections a debug build starts with (see "Sections"); a key left out keeps its default, a section left out is on. |
| `keptMb` | `number` | `64` | MiB the kept pictures may hold (see "Kept pictures"); the least recently drawn goes first when it is full. `0` keeps none. Not a finite number of at least 0 throws at `createApp`. |
| `poolTrim` | `{ restMs, aboveMb } \| false` | `{ restMs: 1000, aboveMb: 16 }` | Gives back the render targets Pixi's pool keeps between frames: at rest, `restMs` after a window closed (any growth), after a scene change, on a pause (see "Render targets and memory"). `false` keeps them until the app stops. Neither `false` nor two finite numbers of at least 0 throws at `createApp`. |
| `warm` | `number` | `1` | Probe draws per drawn frame that create the GPU pipelines the game will need while it loads (see "Pipeline warm-up"). `0` turns the warm-up off. Not a whole number from 0 to 16 throws at `createApp`. |
| `uploads` | `number` | `1` | Texture sources `sync.textures.upload` puts on the GPU per drawn frame (see "Uploading textures before they show"). One upload costs about 9 ms on a Galaxy A26 whatever its size, so the budget counts textures, not bytes. `0` turns the queue off: `upload` answers `false` and the first draw uploads, as before. Not a whole number from 0 to 8 throws at `createApp`. |
| `shots` | `{ width, height, blur, keep? } \| undefined` | `undefined` | The size in texels (whole numbers from 1 to 512), the softness (sigma in reference units of the frame's width, finite, 0 or more, 0 is no blur) and the number of pictures `shots.take` keeps (a whole number of at least 1, 8 by default). `undefined`: no pipeline is made and `take` does nothing. A bad value throws at `createApp`. See "Shots of the frame". |
| `adaptiveScale` | `{ floor, devices } \| false` | `{ floor: 0.75, devices: "phone" }` | The render scale of the adaptive frame rate on a GPU-bound screen (see "Resolution"): the steps 1, 0.85, 0.75, 0.6 and 0.5 down to `floor` (one of them; 1 allows none), on `"phone"` only or on `"all"` devices. Needs `time.adaptive`. `false` keeps the resolution. Shallow merge: a game that sets it gives both fields. Anything else throws at `createApp`. |

```ts
const app = createApp({
  plugins: [...screen, boardFeature],
  pluginConfigs: { renderer: { mount: "#game", background: 0x101018 } }
});
```

`orientation`, `referenceSide` and `referenceLong` are read from the framework config, not from
here. `referenceLong` (default 1920) is the long side the layout needs inside the safe area: a
768×1024 tablet then gets 1440×1920 units instead of 1080×1440, so the whole UI scales together.

## The frame

| `time` phase | What `renderer` does |
|---|---|
| `sync` | The `renderer.sync` system runs one pass: removed views, layers, the held views world released (a committed scene build, an opened warm window), added views, changed components, invalidated texture keys; then, while a scene or a warm window is built aside, the views of its aside queue under the build budget (see "The next scene built aside"). |
| `input` | `monitor` marks the frame start for `stats()` and starts the draw count of the frame at 0. |
| `render` | A pending resize is applied, then the overlay step (spec 22), then the step of the picture of a scene being left (spec 33 A2), then `kept` reads the marks, `demand` decides whether the frame is drawn; a drawn frame draws the warm-up's probes, then uploads up to `uploads` queued texture sources, then renders the kept pictures (`kept.flush`), then `app.renderer.render(app.stage)` when `ready`, then a shot of that frame while the canvas texture holds it (`shots.after`, one length read with no key waiting), then the copy of a transition's picture asked for (`sync.leaveAfter`, spec 36, one field read with none asked), then the pixel leg of the kept oracle; then `demand` settles it (the dev check, the pixel check) and `monitor` closes the frame, its draw count and its pass count and hands a drawn one to the `capture()` calls due on it; last, `host` trims Pixi's texture pool when a rest or a scene change is due (see "Render targets and memory"). |

Pixi's own ticker never starts: `time` owns the one loop. The pass touches only what changed, and a
throw costs one entity, not the frame: it is reported with `ctx.log.error` and the label of the view.

## The next scene built aside

On a live switch with a drawing renderer, `scenes` builds the next scene while the old one stays
current, drawn and alive (spec 31, F61 S2), and `world` flags its entities as building
(`world.projection.isBuilding`). The renderer's part:

- **Aside queue.** World flags a view before the `onAdded` hooks of its components, and the pass
  sorts the building entities out of its added set (one `isBuilding` lookup each) into an aside queue. After the live half of the pass, their views are made in chunks while
  `world.projection.left()` is above 0, at least one a frame, the clock read after the first view and
  every 2 after it. A chunk carries the queued parents of its views first, as the one-block build
  does (U2.3), so a child made in a later frame still hangs under its parent.
- **Held views.** A made view of the build with no parent, or with a live parent (a kept projection,
  a `ui` slot host), is held: it hangs nowhere in the stage, its live parent gets no wrapper for it,
  and it waits in the held list, in the order it was made. A building view under a building parent
  hangs in the parent's tree, which is held as a whole. Layer containers the coming scene declares
  are made only by the commit's layer list. The hit test walks the stage, so it never finds a held
  view: a tap during the build hits the old scene, and the pass estimate (`sync.renderPasses()`) never
  counts one. Nothing draws a held view before the swap: its first draw is in the swap frame.
- **Still frames.** `still()` does not read the aside queue, and the aside work leaves
  `passesVersion` where it was: the held views are drawn nowhere, so the live scene's unseen walks
  (E4) and render passes (Q2) are not taken again in every build frame.
- **Frames.** While views wait to be made, or held views wait for a build that runs (`left()` is
  finite), the renderer asks for the next frame (`"request"`), and a frame that made views is told to
  `time` with `frameProbed()`: load work, never a sample of the adaptive rate.
- **Readiness.** The renderer registers its part of `world.projection.built()` with `onBuild` at
  start: no building entity waits in the added set or the aside queue.
- **The swap.** The held list is looked at again only when `world.projection.membershipVersion()`
  moved since its last scan: every end of a build moves it (a commit, a discard, the open of a warm
  window). In that pass the coming layer list is applied first, then every held top that is no
  longer building is attached in one block, in the order it was made, and sorted by the rule of its
  layer: the tree is the one a one-block build of the same scene makes. The views of that build still
  waiting in the aside queue join the added set of the same pass and are made there, parents first,
  so the scene is whole in the frame it is attached: never a top without its children. The tops still
  building stay held and move to the front of the list, in their order, with no new array; so do the
  queued entities still building. A discard despawns the build: its held views are dropped and pooled
  like any removed view, their slots leave the list, and none is attached.
- **Held views of warm windows** (spec 33, slice B+D). A projection with `warm` has world build the
  view of a closed window in idle frames, flagged building for as long as the window stays closed,
  possibly the whole session. The renderer makes its views through the same aside queue while the
  window is in work, and holds its top as it holds a scene build's: off the stage, never drawn,
  never hit, never counted. At rest (`left()` is `Infinity`) a held window asks for no frame and the
  pass stays still: the build step returns after a few field reads, 0 B a frame
  (`__tests__/perf/warm-held.perf.ts`). When `from` shows the window, world adopts the held view and
  moves its membership version: the pass of that same frame attaches the top in its layer, so the
  window shows in the frame of the reconcile. A window opened while it is still being built shows
  whole in that frame too: the views still in the aside queue are made by that pass, parents first,
  under the top it attaches. A held list may mix both kinds: a scene build's tops
  attach at its commit while a resting window stays held, and a window opened during a build
  attaches alone.
- **Dev check.** In a dev or agent build every frame with aside work (views to make, or held views
  while a build runs) checks that no view of a building entity hangs under the stage; one that does
  is warned once per build, `renderer:building-drawn` with the entities. A frame of resting windows
  runs no check: the walk of every view would cost each frame of the scene.

Headless, fast mode and a renderer without a device keep the one-block switch: `scenes` takes it
when `host.ready()` is false.

## The picture of a scene being left

From the start of a live switch to its swap, `scenes` has the renderer draw a veil over the scene being left and, when
the switch is slow, a loader above the veil (spec 33, slice A2; the look, its defaults and its merge are in the scenes
README). The renderer's part, `sync.leave`:

- **Where.** One container of the engine, `renderer.leave`, hangs last on the stage while a look runs: above the root,
  so above every layer, overlay and HUD layer of the scene, whatever layer list comes. It holds the veil (the white
  texture, tinted, scaled to the canvas from `host.screen()`, so the bars of a wide screen are dimmed too) and a frame
  with the root's transform, in which the loader sits at the centre of the reference frame.
- **The clock.** Every render phase steps the look on `clock.now()`, before the draw decision: the veil's level rises by
  the clock milliseconds since the last step over `inMs` and, after `land`, falls over `outMs` from where it stands;
  at 0 the container leaves the stage. A look shown while the last one still fades out starts from that level. The
  loader shows once `clock.now()` is `afterMs` past `show`, until `land`; a layer loader that shows then stays through
  the fade-out (below).
- **The loader.** `texture` resolves the key through the texture providers at `show` and turns the texture at the
  centre, one turn a second; a key nothing answers is warned once (`renderer: no texture for asset key`) and draws the
  ring. Neither: a white three-quarter ring 96 u across, 10 u wide, drawn once and turned the same way. `due`: called
  once, in the first frame the loader is due and before it is drawn (never for a switch done sooner), it makes what the
  loader draws (`scenes` mounts its loader projection there) and answers a layer of the scene; that layer's container
  is moved into the look, above the veil, from that frame on. No layer, or a throw (logged,
  `renderer: the loader of a scene being left threw`), draws the ring. Its views stay views of the scene: their own
  motions run, and a hidden or shown loader moves the walks of `shown`, so their loops run while it shows.
- **The loader at the swap (F107).** A ring or a texture goes at `land`. A layer loader that shows stays above the veil
  and fades out with it: every step writes the veil's level over its level at the swap as the alpha of its layer's
  container, so the loader goes from whole to nothing on the veil's curve, also when the veil was not full at the swap. The look keeps that container whatever layer list the next scene brings: one that
  declares the layer does not take it back under the root, one that does not let it go and names none of its views as
  left without a layer. When the veil is gone the layer goes back under the root at alpha 1, at its place in the layer
  list as it stands then (let go when that list does not declare it), but only once no view hangs in it: `scenes`
  unmounts the loader projection in the first frame `outMs` has passed in, which can come a frame after the veil is
  gone, and under the root the layer would draw the loader whole for that frame. Until then it waits above the veil at
  alpha 0, unseen; a look with `outMs: 0`, or no veil, leaves it waiting the same at `land`. The wait is bounded:
  `outMs` of the frames' unscaled game time, the time `scenes` counts the fade in, and 2 frames more (F301b: a frame
  count missed it under a visual test's hold, whose clock stands and whose frames are 1000/60 ms), and a frame is
  asked for each of them. Views another owner draws in that layer, the scene that stands or a loader the game mounted, never
  leave it: after the bound the layer goes back whole, views and all. One layer waits at a time
  (an older one goes back when another starts waiting), a look shown meanwhile whose `due` answers that layer takes it
  over at alpha 1, and a lost device or a stop forgets it. `drop` puts a lifted layer back at once, views and all:
  `scenes` unmounts the loader at once then.
- **No tap.** The hit test walks the layers of the root only, and a lifted layer is not under the root: neither the
  veil nor the loader takes a tap.
- **Frames.** A step asks for a frame (`"request"`) while the veil's level moves, when the loader comes or goes, and
  every frame a ring or a texture turns; a veil that stands asks for none, so a still screen under it draws nothing
  with `onDemand`.
- **Objects.** The container, the veil, the frame, the ring, the spinner and the holder of a lifted layer are made at
  the first step that needs them and kept for the life of the application: a switch makes no Pixi object. A lost
  device takes them with its stage; the step makes them again on the restored one, and a look that ran on goes on. A
  stop frees them; the game's texture and a lifted layer are not freed with them. With no look running a step reads
  three fields: 0 B a frame, and 0 B a frame of the fade-out and of the wait too (`leave.perf.ts`).

### The transition (spec 36)

A look may carry `transition` (`LeaveTransition`, resolved by `scenes`: `fade`, `slide`, `wipe`, `iris`, `dissolve`
with every field filled). The switch then plays the picture of the last frame of the scene being left over the next
scene for `ms` from the swap. WebGPU only: elsewhere the switch is as without it.

- **Capture.** `scenes` holds the swap on `sync.leave.capture()`. The first call marks the picture asked for and asks
  for a frame: `"wait"`. Right after the stage render of the next drawn frame (`sync.leaveAfter`, beside
  `shots.after`, same task, never the heat map), the canvas texture is copied into the picture: one command encoder,
  one `copyTextureToTexture`, one submit, no render pass. The look is not hidden for that frame (unlike a shot): the
  picture holds the veil and the loader as drawn. The next call answers `"ready"`. `"none"`: no transition, the swap
  came already, WebGL or no device, or a drawn frame with no canvas texture to copy (the transition is given up).
- **Play.** `sync.leave.play()`, right after `swapIn` in the same phase: the veil and a ring or texture loader leave at
  once (they are in the picture), a layer loader's layer waits unseen as after `outMs: 0`, and the look's run ends, so
  `land` after it changes nothing. The picture hangs in `renderer.leave` (the veil and the frame hidden), last on the
  stage, from the swap frame on; `playStartedAt` is `clock.now()`.
- **Frames.** Each render phase: `t = clamp((now - playStartedAt) / ms, 0, 1)`, `e` the ease of `t` (`easeCell` of
  `world/projection/easing.ts`, a pure import), a frame asked for. `fade`: a sprite over the canvas (`host.screen()`), alpha
  `1 - e`. `slide`: the same sprite moved by `e` × the width (or the height) towards `to`. `wipe`, `iris`, `dissolve`:
  the unit quad as a mesh over the canvas with the set body `effects` handed (`sync.leave.body`), the picture bound as
  its input, the global filter numbers of a pass over the whole canvas, and the body's uniforms written by name: wipe
  `progress = 1 - e`, `angle`, `soft`; iris `radius` from the distance of (`x`, `y`) to the farthest corner plus `soft`
  down to 0, `x`, `y`, `soft`; dissolve `progress = e`, `scale`, `edge`, and `edgeColor` into the three channels of the
  colour uniform's own array. At `t = 1` the picture leaves the stage and its texture is destroyed.
- **Bodies.** `wipe` draws on `RevealLine`, `iris` on `RevealRound`, `dissolve` on `Dissolve`; `effects` hands each
  listed member's body under its kind at start and takes it back at stop. A kind with no body plays as `fade`, and a
  dev or agent build warns once per kind: `renderer:transition-body-missing`, its hint naming the member to list.
- **Reduced motion.** `anim` tells `sync.leave.setReducedMotion(on)`. A look shown while it is on drops a transition with
  `reduced: "cut"` (`capture()` answers `"none"`); `"keep"` plays as written.
- **Runs that meet.** `land` after a capture that was not played (the gate gave up, the world not live) frees the
  picture. `show` during a transition ends it at once, picture freed; the new look's own capture copies the screen as
  it stands, the old picture's frame included. `drop`, a lost device and a stop end the transition and free the
  picture. The picture takes no tap: it is not under the root.
- **Memory.** The picture is a `RenderTexture` of the canvas's pixel size and format, resolution 1, linear, clamped,
  `autoGarbageCollect: false`, counted as kept (`host.keep`) and put on the GPU at once: width × height × 4 B of the
  canvas while a transition runs (about 10 MB for a 1080 × 2340 canvas, by arithmetic), 0 B at rest. The sprite, the mesh, its geometry, its global numbers and one shader
  per body kind are made at the first transition that needs them and kept for the life of the application.
- **Cost.** The capture frame adds one texture copy and no pass; a frame of a transition draws one more sprite or mesh
  in the stage pass. A step while it plays (`transition.perf.ts`, real Pixi objects and effects' bodies): 0 B a frame
  for every kind (`budgets.ts`). On a Galaxy A26 (Chrome 158, bench `trans-*` arms, 18–24 switches a kind, medians):
  the frames of a transition draw 1 canvas pass, as the same rooms at rest; GPU 13.1–14.0 ms against 10.7–11.3 ms at
  rest, +2.0 ms (slide, wipe, iris), +2.2 (dissolve), +3.3 (fade): the fill of one full-screen picture for `ms`.

## Shots of the frame

`renderer.shots` (F134, spec 35) keeps what stood on the screen as a small soft texture under an asset key: the picture
of the place the player left, ready before the frame that asks for it. A game declares the size once and takes from a
live node at the start of a switch.

```ts
createApp({ pluginConfigs: { renderer: { mount: "#game", shots: { width: 96, height: 208, blur: 22 } } } });

app.renderer.shots.take("shot.panorama.bolt"); // at the start of the switch, in a live node
app.renderer.shots.has("shot.panorama.bolt"); // true once the next frame was drawn
```

- **What it holds.** The frame as drawn on the canvas, HUD included, read after the stage render of that frame and
  before the task ends, while the canvas texture still holds it. No new pass of the scene. The heat map of `overdraw`
  is never kept: its frame takes nothing and lets the request go, as a frame Pixi did not render does.
- **The look is not in it.** While a key waits, the step of `sync.leave` hides the container of the look, so the frame a
  take waits for shows none, and the look shows from the next frame on its own clock. `take` asked for that frame and
  a shot asks for one more, so `onDemand` draws both. The swap, `holdMs` and input do not change.
- **A key.** It resolves like any asset key through the texture providers: `image`, `Sprite`. `leave.loader.texture` reads its key once, as the look shows, so it needs a shot that already stands, and it holds that texture for the whole look.
  A view that names it before the shot, or whose key went, looks again in the next pass. A retake draws into the same
  texture. With no shot under it a key is a missing texture like any other: the placeholder and one warning, which is
  why a game asks `has` and draws its baked picture otherwise.
- **How many.** `keep`, 8 by default. The oldest taken goes first and a new key takes its texture, so a game holds at
  most `keep` textures of `width x height x 4` bytes, counted as `kept` in `host.textures()`. A retake counts as new.
- **The chain.** One command encoder, submitted once. The canvas is divided by 4, rounding up, while that stays at least
  twice the shot's size, and the last hop ends at the shot (`hopsOf`). A hop of 4 takes 2 x 2 bilinear taps at +-1 source
  pixel: its output texel centre falls on a corner of source pixels, so that is an exact box of 4 x 4. The last hop
  takes 3 x 3 taps, a third of the ratio apart. Then, with `blur` above 0, a horizontal and a vertical Gaussian at the
  shot's size, through one extra texture of that size, neighbouring weights paired into bilinear taps, at most 16 a
  side: `blur * width / viewport.size().width` texels, 10 at most, so the softness is the same on every screen. Two
  keys of one frame cost one chain and a copy. Hop textures and uniforms live for the take: at rest nothing runs.
- **The texture.** A Pixi `RenderTexture` of its own, no atlas, no mipmaps: resolution 1, linear, clamped at the edge,
  `bgra8unorm`, out of Pixi's collector.
- **The cost.** On a Galaxy A26 (spike, 1080 x 2340, 96 x 208): GPU 1.8 ms median, 2.9 ms p90, main thread 1.5 ms, once
  a take. In Chrome on a Mac, against the exact area average and Gaussian of the same frame, on a test scene of 700
  sharp white squares: 0.31 of 255 RMSE at sigma 4.8. Per frame `after` reads a flag and a length: 0 B (`shots.perf.ts`). A game
  without `shots` compiles no pipeline.
- **The pipelines.** Both compile with `createRenderPipelineAsync`, off the main thread, right after the first
  screen's frame (see "The wait for the first screen"; when the renderer comes up with `warm: 0`) and only with
  `shots` set: 43 ms on the A26. A take before they are ready takes no shot and waits for no frame: a game draws its
  baked picture, never a sync compile in the tap frame. A failed compile logs `renderer:shots-unavailable` once and
  leaves `take` a no-op. A compile that ends on a device that went is dropped.
- **A lost device** loses the shots and the waiting takes, silently: `has` answers false, and the pipelines compile
  again on the new device. A view that still names a key gets the placeholder and its warning, as for any key nothing
  answers. A shot is not saved.
- **WebGPU only.** On WebGL nothing compiles and `take` does nothing.

## Render on demand

`pluginConfigs: { renderer: { onDemand: true } }` draws a frame only when the player could see a
difference; the loop keeps its rate, so input, systems and `sync` run every frame. Off by default:
every frame is drawn, as before. `stats().drawn` counts the frames really drawn.

A frame is drawn for a counted change mark, a resize or a new resolution, a device restore, a new
list of layers from the scene, the nine-slice switch, a wake of `time` since the last frame
(`time.wakes()`), a waiting `capture()`, a frame the engine asks for itself, and the first frame
after the host came up. Otherwise `app.renderer.render` is skipped and the canvas keeps its last
picture.

Where the marks come from. `sync` is the only writer of Pixi for the engine's views: every write
site compares the new value with what Pixi holds (or, for the path of a `Shape` and the mask of a
clip, with what the engine drew last) and marks the entity before the first write that differs, so
an equal write writes and marks nothing; a structural write (attach, detach, a wrapper, a new
filter list, a new or pooled view, a Display swap, a texture key resolved again) always marks. A
plugin's display adapter reports its own write by answering anything but `false` from `update`
(`text` answers `false` for a label it left as it was). Everything else calls
`renderer.invalidate(entity)` **before** its write: `effects` before it writes a filter value, the
particle system around a step, a game before it writes into its own `Display` object. From a world
system, which has no plugin context, write the component again
(`world.set(entity, Display, { object })`): the renderer attaches and measures it again, a
structural write.

Which marks count. A mark counts only when its view is drawn now or was at the last drawn frame
(F6): a loop under a hidden ancestor (alpha 0, `visible` or `renderable` false) asks for nothing,
and the frame a view hides or shows is drawn, because a mark is judged before its write and again
when the frame is decided. A leaf fully off the screen, the padding of every filter on its chain
included, is not drawn (F18a); a view with children is never exempt.

Pixi's change lists are never read to decide. A dev build reads them on a skipped frame only to
warn: `renderer:missed-mark` names a view written without a mark, once per entity (the fix: call
`renderer.invalidate(entity)` before writing into the `Display` object). `sync.debug.verifyFrames(true)`
(dev and debug builds, door `game.debug { verifyFrames: true }`) compares every skipped frame with
the same frame drawn live, by pixels at half resolution: a difference logs `renderer:missed-frame`
with the views marked since the last drawn frame and draws the frame at once. With `onDemand` off it
runs in shadow, so a game can be checked before it turns `onDemand` on. It costs one read-back per
frame. The visual runner's browser leg turns it on for every test (`--no-verify-frames` leaves it
off).

## Render targets and memory

Pixi keeps every render target a filter pass asked for (one per filtered container, one ping-pong
texture per chain of two or more filters, a blur's passes) in its one global `TexturePool`, idle
between frames, until the page closes: Pixi's own garbage collector never frees a pooled texture, and
a power-of-two bucket lives forever. After a walk through every screen of a game that is tens of MiB
(about 90 MB of the 202 MB of GPU textures of A Memory Missing on a Galaxy A26).

The renderer gives them back strictly between frames (after `host.render()` returned, or from a hook
outside the render phase), never inside a frame and never while the host is not ready or restores a
lost device. An idle target no shader binds is destroyed at once. One a bind group still holds (the
last input of Pixi's filter pass, an effect's input) is taken out of the pool and destroyed after the
first frame that ends with nothing bound to it (F187): Pixi warns, and empties the binding, when a
bound texture is destroyed. Pixi then forgets every idle target with `TexturePool.clear(false)`. A
Pixi without the pool's buckets is trimmed with `TexturePool.clear(true)`, as before.

| Trim | When | Floor |
|---|---|---|
| rest | the screen drew nothing for `restMs` (`onDemand`'s skipped frames), once per rest | the targets grew by `aboveMb` MiB since the last trim; none for a rest after a window or overlay closed (below) |
| window closed | `restMs` after a window or overlay closed, also while every frame is drawn; a second close moves the moment | none: whatever grew goes (reason `"rest"`) |
| scene | `restMs` after a scene change (a new layer list from the scene), also while every frame is drawn; a second change moves the moment | `aboveMb` |
| pause | `lifecycle:changed` with `paused` (the page in the background, a game's `pause()`) | none: whatever grew goes |

`poolTrim: { restMs: 1000, aboveMb: 16 }` by default. One second is a screen the player reads, not
the gap between two taps, and spec 21's settle time at start. 16 MiB is about one screen's working set
at the shipping resolution (a full-screen target on the A26 at resolution 2 is 4.9 MiB, a frost's
three passes ~15 MiB): a still shop keeps its own targets, so its taps never re-allocate. A rest or a
scene change judged not worth it is not looked at again until the next one. `poolTrim: false` never
touches the pool: exactly the behaviour before. `stats().textureMb` and `textureMbSplit.targets` show
the drop; every trim logs `renderer:pool-trim` (debug) with its reason and the MiB freed, and an agent
build writes a `pool-trim` event line (`{ reason, freedMb }`).

**After a window closed (F255).** A window or overlay (an entity with `Overlay`) that is gone leaves its
filter targets idle in the pool, often under `aboveMb`: on a Galaxy A26 a closed window left +9.8 MiB of
targets and +33 MiB of Graphics memory that a rest never gave back, while a pause did. The moment `sync`
drops the record of an overlay (the `"gone"` line of the `overlay` event; a warm window closes the same way,
its view leaves with its exit and is despawned) it stamps the pool with the clock. `restMs` after the stamp,
drawn frames or not (a ward that animates never rests; a rest that a scene change judged already is spent),
the trim takes any growth since the last trim, like a pause, and spends the stamp. A later close moves the
moment. The trim is a `"rest"` (the reasons of `PoolTrimDetail` are public and unchanged). Idle targets
only: a target a bind group holds waits for its frame (F187), and a kept picture is a `host.keep` render
texture, never in the pool. With no close, growth under `aboveMb` still waits as before. The stamp is a
number write and a comparison in `afterFrame`: no allocation.

What a trim costs: the next drawn frame that applies a filter takes new targets, only the ones it
uses (one per filtered container on its stack, `effects.maxPasses` caps the applies). A render target
has no upload (a texture, a view and a bind group on WebGPU; a texture and a framebuffer on WebGL) and
pipelines are keyed by format, so no shader recompiles. It lands on a frame after a rest, a second
after a scene change, or after a resume, never on a running motion.

What a trim never touches: a texture handed out and not yet returned survives and is destroyed when it
comes back (`cacheAsTexture`, canvas `Text`); the kept pictures are engine-owned `RenderTexture`s
registered with `host.keep`, never taken from the pool; art is never pooled. A trim draws no frame and
skips none: it changes no pixel.

With `time: { idleFps: 0 }` the loop itself stops at rest: the rest trim waits for the next frame of
the loop (the next wake); the pause and the scene rules still apply. The pool is module-global: two
apps on one page (the editor's preview and a test page) trim each other's idle targets, and each takes
new ones at its next filtered frame. The renderer does not clear the pool on stop, since another app
may be drawing.

## Kept pictures

A view whose filters allow it is kept as a picture while nothing it depends on changes: its subtree is
rendered once into an engine-owned texture (stage 1, `kept:<label>#1`), the pre-pass of its first
enabled filter with inputs runs once over that picture into engine-owned targets (stage 2,
`#2.<k>`, spec 24's `FilterSlotInputs`), and the filter stack runs once over both into a third
texture (stage 3, `#3`). The stage pass then draws one sprite, the quad, in the view's place, while
the view itself is hidden (`renderable = false`, reason `"kept"` of `sync/hidden.ts`, swapped
without a mark: both draw the same pixels). Every render happens in a flush before the stage pass,
so the canvas stays one pass. In a drawn frame with no mark and no whole-frame reason (a calm frame) a kept record
that owes nothing (no retake, no refresh, no settle, no churn to reset) is drawn from its picture as it stands, without
its step. A picture's render makes the top a render group while it is kept; a
top drawn live again stops being one (drawn with its filters inside a parent's filter pass, a render
group draws other pixels than the container did: found by the browser leg), and the colour of its
subtree is worked out again: Pixi's `disableRenderGroup` leaves the children with the colour they had
inside the group, without the top's own alpha and tint, so a top at alpha 0.5 would draw its subtree
at 1 (an alpha written away and back through Pixi's setter flags it). On by default
(`renderer.keptMb: 64`); `keptMb: 0` turns it off and the renderer draws as before.

The root of a picture's render is always a plain `Container` (spec 23 D4). A bare view (a sprite, a
nine-slice, a shape or a game's own view that draws itself, without children) gets its wrapper just
before its first take, the way a parent does: the pose, the filters, the filter area and a built-in
visual's alpha move up to the wrapper, and the visual inside keeps its stretch and its tint. A view
that draws itself made the root of a render group draws other pixels than live: Pixi's sprite pipe
keeps the group transform it cached before, so a sprite landed outside its picture (an empty
picture), and the root's own tint and alpha were applied twice. The wrapper carries the view's own
label, so the pictures and their passes still name the view, and it is made without a mark (it draws
the same pixels): no extra frame, no retake. It stays with the view until the view leaves, also
while the view is drawn live, so a view that pulses wraps once. A filtered view that never stands
still gets none. A visual that blends otherwise than normally keeps its view live, as a top does.

What a picture holds. Only what Pixi draws of the subtree: a node with `renderable = false` (hidden at
alpha 0, by a cover, by an overlay's range, a kept child's own top) and its subtree add nothing to the
bounds, masks cut them, as in Pixi's live filter bounds (F58). The box is cut to the canvas and the
padding of the filters around it, as Pixi's live pass cuts its target to the viewport (F53): a view
wider than the screen keeps the part on it. A picture cut so is taken again when its view moves or the
canvas changes size, so what it left out never shows; as any churn, the third such change in a row draws
it live until it stood still for 8 frames.

A stack of alphas draws direct (F54): when every enabled filter is an `AlphaFilter` (an `Alpha`) at
the renderer's resolution, the quad draws the subtree picture itself at the product of their alphas,
as Pixi's alpha pass draws its input. There is no filter output (half the bytes) and no stage 3: a fade
writes the quad's alpha and renders nothing, where it cost a pass into the output every frame. An
`Alpha` with a `resolution` of its own, or any other filter beside it, keeps the filter output.

What each stage depends on, and the only stage redone when it changes:

| Change | Redone |
|---|---|
| A mark under the view, its own alpha or tint, a `Display` or adapter view's own `invalidate`, a filter that writes its own `resolution` | stages 1, 2, 3 |
| A step of the renderer resolution down, or back to the resolution of the picture | nothing: the quad draws its picture resampled; a picture cut to the canvas or with a `"placed"` filter: stages 1, 2, 3, or stage 3 on a stack of a fixed resolution |
| A step of the renderer resolution up, past the resolution of the picture | at most four pictures a frame: stages 1, 2, 3, or stage 3 on a stack of a fixed resolution |
| Its world scale or rotation (an ancestor's zoom) | nothing: the quad is drawn scaled within 2× of the take either way, past it stages 1, 2, 3, and once at rest |
| An ancestor's alpha | nothing: the quad hangs in the view's parent and is faded with it |
| What the chain of the first filter with inputs draws (`inputs.version()`) | stages 2, 3 |
| A filter value (`effects` calls `invalidate` before the write), the padding, a `"placed"` filter's move | stage 3; on a stack whose resolution followed a step stages 1, 2, 3, so a picture is never a mix of two; for a stack of alphas nothing: the quad's alpha; for a view on its own shader nothing: the mesh reads the number (see below) |
| A move of the view itself | nothing: the quad moves; a picture cut to the canvas: stages 1, 2, 3 |
| The canvas size, for a picture cut to it | stages 1, 2, 3 |

Moving and changing. A view that moves keeps its picture: only the quad's position is written. A move
of a fraction of a texel draws the quad off its grid (sampled linearly) while it moves; at rest it is
taken once more at its new phase (a settle retake, for which one frame is asked), at most two pictures
a frame, the others in the next frames: forty pictures that stop together refine over twenty frames. Adaptivity: a view
is taken after it stood still for 2 drawn frames; a kept view whose subtree changes in 3 drawn frames
in a row goes back to drawing live until it stood still for 8 (a picture that churns costs one pass
more than live). A kept view inside another is rendered first; its change retakes the outer one too.

A step of the renderer resolution (F126). A step is neither a move nor a change of a picture: a picture drawn at a
higher or equal resolution than the canvas stays as it is, drawn as a sprite resampled, and a step back finds it current.
A picture drawn lower is taken again, also while it moves: at most two takes a frame, shared with the settle retakes
above, each frame with a debt asking for the next. A picture on a stack of a fixed resolution only redoes its output. A
kept view around refined ones waits for them and is taken once, when it is itself coarser and takes a new stack
resolution; any other outer view is marked as above, which does not count as churn. A settle waits for the end of a step, except after a zoom. Pictures
cut to the canvas or with a `"placed"` filter keep their retake, as does a mixed stack whose fixed resolution the step
crosses. Overlay range pictures are retaken on a step, one render each.

First takes in a frame (F114). A view whose filters are all alphas is taken in its first frame unchanged (the first
frame it is drawn counts as unchanged): its picture costs one pass, live costs two. Any other view takes its first
picture at most one per frame, in drawing order, and none in a frame where an alpha may be taken; the others wait one
more frame each, drawn live as before (never hidden), so a whole board that appears at once spreads its take passes
over several frames. An alpha that may be taken but is not (cut to the canvas under a zoom) holds the others back once.
A crowd is spread less (F119): while four or more views with a filter are drawn live, not yet kept, up to ten of the
views drawn live are first taken in a frame, so a board of forty shadows is taken in four frames instead of forty. Waiting,
each live filter breaks the canvas pass every frame; its take renders into small targets before the stage pass. A view
under a range picture or a kept picture is not drawn live, and its take keeps the spread. A first take inside a kept
picture does not count as churn of the outer one. A
take that renders nothing (a view off the canvas, empty, too large) is not offered again until the view moves or
changes.

The view's own alpha (F120). A kept view that fades keeps its picture: the picture is taken without the alpha of the
view's top (Pixi applies a root's own alpha to its render), and its quad draws it at that alpha, as it draws it at
another place when the view moves. An alpha write is marked as a move of the view: no stage is redone, and the picture
around the view (a kept parent, a range) is retaken as for any change inside it. As under a fading ancestor, the
picture is drawn at `A·F(x)` where live draws `F(A·x)`. A move, a scale or a turn is drawn from the picture too, and
taken once more only when the view comes to rest off the grid of its take (a nudge or a pulse that returns costs none).

Under a fading or zooming ancestor (F113). A view that stands still is taken while an ancestor fades or zooms, as in
the entry of a screen, after 2 drawn frames as anywhere: an ancestor's alpha is not read, and a change of the view's
world scale or rotation does not count as a change of the view. Its quad is faded with the ancestor and drawn scaled
(within 2× of the take, as under a camera zoom), and taken once more at rest. The picture is drawn at `A·F(x)` where
live draws `F(A·x)`: the same for a filter that is linear in alpha (a blur, a colour matrix that keeps alpha, a shadow
made of the input's alpha), the whole picture faded for one that is not (an outline thins as the content fades live,
it fades whole from the picture). At an ancestor the engine fades to alpha 0 the subtree is not drawn at all: the view is live, draws
nothing, and is taken again 2 frames after it shows. Not taken under a zoom: a `"placed"` filter (never drawn scaled),
a picture cut to the canvas (it is taken again on every move), and a view that churned (it waits for real rest). A
view under an ancestor that pulses or spins for ever is drawn scaled for ever, never taken again at rest.

Not kept: a filter output of category `"screen"`, whose view is kept only on its own shader (see "A view on its own shader" and the effects README,
"Filters that are kept"), a slot of a game that names no category, a filter that blends with the backdrop (`blendRequired`) or a blend
mode other than normal, a top that blends otherwise, an ancestor that is tinted or blends otherwise, a
`"placed"` filter
under a filtered ancestor that cannot run on its own shader, a view hidden for the player, a picture over 4096 device pixels on a side,
and without `onDemand` a subtree holding a `Display` view: a game that never turned `onDemand` on
never promised to call `renderer.invalidate` before writing into its own Pixi objects.

A node under the top that blends otherwise than normally (a `Sprite` or `NineSlice` glow, F68, or any Pixi blend of a
game's own object) is not kept either: rendered into the picture it would blend with the picture's empty texture, not
with what is drawn under the view, and the glow would cover the board instead of lighting it. The view is drawn live,
its first refusal warned once per top (`renderer:kept-blend`, `{ picture: label }`), and a kept view whose child turns
to a glow goes live in that frame instead of being retaken. The walk over the subtree is made at a take, by index, and
allocates nothing; a refusal is remembered on the record until something under the top changes, so a view that stays
refused walks nothing a frame (0 B a frame, `kept-flush.perf.ts`).

The grid. Every texture works on the pixel grid of Pixi's live filter pass: the subtree picture on the
grid of the stack's resolution (`min` of the enabled filters', `"inherit"` the renderer's), the
output at the renderer's. When the renderer resolution over the stack resolution (`r / rs`) is a whole
number the quad reproduces the live frame texel for texel at rest; otherwise (the owner's phone at
2.8125 under a `Blur` of 0.5) it is up to one device pixel off the canvas grid and sampled linearly,
which a blurred output does not show and the oracle's tolerance covers; `cache: false` on that filter
or `keptMb: 0` draws it live.

Budget. `renderer.keptMb` MiB at 4 bytes a texel. A view whose filters declare an `area` is taken at that
area, cut from its bounds: its filters draw nothing outside it, so a full-screen lens with a disc area
costs the disc, not the screen. A take that would pass it evicts the pictures not
drawn in this frame, the least recently drawn first; an evicted view draws live and its textures are
destroyed. A take that still does not fit is refused, the view drawn live, `renderer:kept-budget`
logged once per run, and it is not offered again until it fits. The textures of a view that leaves wait in a pool
(F119), counted in the budget, and the next take of the same size takes them: a scene that leaves and comes back makes
no render target. A take of a size the pool does not hold resizes one of them (F132), so a view that leaves at one size
and comes back at another does not pile textures up. The pool is emptied first when a take needs room. Every texture is registered with
`host.keep` (`textureMbSplit.kept`) and destroyed explicitly: on an eviction, a device loss, a rebuild and
at `onStop`, as `textures.destroy` frees a source, its `change` listeners removed first, so the bind
groups Pixi keeps over a drawn picture print no `[BindGroup]` warning. The warm-up's probe target
goes the same way. `stats().kept` is `{ pictures, mb, retakes, evicted, refused }`: `evicted` the pictures the budget
evicted and `refused` the takes it refused in the last full second, drained with the takes; a refusal that holds for
many frames counts once, a range's take that evicts a picture counts in `evicted`.

`sync.debug.kept(false)` (door `game.debug { kept: false }`) draws every filtered view live from the
next drawn frame, `true` lets them be taken again: the A/B switch of a measurement, in every build.
A call without a boolean switches nothing and warns `renderer:debug-kept-needs-boolean`; `sync.debug.state().kept`
reads the switch.
With `debug.verifyFrames` on (dev and debug builds), every drawn frame in which a picture stood is
read twice, as drawn and with every picture drawn live, and compared; a difference logs
`renderer:stale-picture` and draws every view live until the policy takes it again. A frame with a picture drawn at
another resolution than the canvas (F126) is resampled, not stale: it is skipped and counted. A frame in which a picture
moves off its grid or hangs under a translucent ancestor is skipped and counted, not compared: a fading ancestor fades
the picture after its filters, which a filter that is not alpha-linear draws otherwise live, by design. A frame in which a
placed view on its own shader hangs under a filter whose pass starts off the canvas origin is skipped and counted too: it
differs from live by that origin on purpose (see "A view on its own shader"). Two known limits. Under a rotated ancestor
the box is looser than Pixi's. A view on its shader under a filter off the origin skips the whole frame's compare.

### A view on its own shader

A kept view whose filter numbers change would pay a stage 3 pass in every frame, 1.9 ms on the A26 at 221 MHz, and a live
one a canvas break. From its third output in a row the engine draws such a view through the filter's own body instead (F126
stage 2): a `Mesh` over the view's picture runs it in the pass that draws the canvas, and a new number is read by the mesh
as it stands, with no pass and no take. On the A26, 8 small rows cost 34.4 ms live, 38.5 ms kept with a pass a frame and
23.0 ms on the mesh (spike, GPU time at 221 MHz, whole frame), their pixels within 1/255 of live. A game does nothing:
`cache` keeps its meaning, the mode enters and leaves by itself, and WebGL keeps stage 3.

A record fits when it is on WebGPU with exactly one enabled filter, of `effects` (the slot has a `quad`), on
`resolution: "inherit"`, and does not draw direct. An `Alpha` beside the filter does not fit: stage 3 draws `F(A·x)` in stack
order, the mesh would draw `A·F(x)`, and a body that is not alpha-linear would pop at every entry. `s3` then holds the padded
picture, the subtree picture copied at `translate(Ps, Ps)` with no filter: one pass, only when the picture, the padding or the
resolution changed, so a retake on the mesh costs stage 1 and that copy. The one sprite of the run that copies lets the
picture go after each copy (F288): a picture pooled and taken again at another size is the same texture, which the sprite
still holding it would draw at its old size, stretched. The mesh stands on one unit square of the run,
scaled by the output's CSS size, and `uOutputFrame.xy` holds the picture's canvas place, so `keptOrigin` is 0 in the mode and
`canvasPixel` answers what it answers live.

A filter with inputs (a `Bloom`) fits too, while its quad names each input's texture and sampler
(`FilterSlotQuad.inputNames`), the record holds the current stage 2 result of each and stage 3 drew over them last: the
filter's apply in that pass wrote each input's scale and clamp for those results into the instance's numbers, which the
mesh reads as they stand (F126 stage 4). The mesh binds the held results under the input's names, written only when they
differ. A moving `strength` so rides the mesh. A change of the chain (a new `threshold` or `radius`, a new subtree picture)
leaves the mesh in its frame and draws stages 2 and 3, and the view comes back by the count below; a retake under a
filtered ancestor draws its frame through stage 3 and goes back on the mesh the frame after. A quad that names inputs on a
slot without them does not fit, and neither does a body that reads the screen with inputs.

It enters at the third output owed without a gap of more than `CALM_AFTER` frames (`QUAD_AFTER` = 2): a tween that writes every
second frame reaches it, a write now and then does not. It goes back to a sprite after `QUAD_CALM` (30) drawn frames without
a change, about a second on the A26: a resting mesh costs 0.08 ms GPU and 0.03 ms CPU a frame on a small body and the whole
fill of a heavy one, where going back costs one stage 3 pass and a rebuild of the render group's instructions. Leaving at
rest shares the limit of the refining and the settle, two a flush: forty views leave over twenty frames. It counts as a refresh
(`"filter"`) and marks nothing above: the pixels stand. Every other way out goes through `goLive` or `goDirect`, which leave
first, so a mesh never outlives its binding: an eviction, a churn, an ineligible frame, a stack that stopped fitting (in the
frame it stopped, with its stage 3), a stack reduced to an `Alpha`. The mesh, its shader and the spare sprite stay with the
record, so an entry after the first makes nothing; another instance of the filter builds the shader again. The record frees
them, its group's uniform buffer first, before its textures; the geometry and the one sprite that copies go at a device loss
and at `onStop`.

A change on the mesh marks the pictures above it and the ranges that hold it, as a pass would. It counts as no take and as no
refresh. `debug.verifyFrames` compares the mesh with the live filter from its first frame on, as any picture, except for a
placed view under a filter whose pass starts off the canvas origin (below). Off the padding
grid (a fractional resolution) a body's frame is up to one device pixel wider than live: nothing visible, and no more
difference from live than a stage 3 picture has.

A `cache: false` view, or one whose body reads the screen (category `"screen"`), is kept only on its shader too: no filter
output of it is ever kept, since stage 3 would read the picture's target, not the canvas. Its subtree picture is, when every
`"screen"` slot of the view carries a `quad`, and its body runs on the mesh in every frame, the canvas place in
`uOutputFrame.xy`, `uOutputTexture` the canvas and `uGlobalFrame` as a pass on the canvas writes it. It enters at its first
take and never leaves at rest: a resting one costs a mesh frame, never a step. It moves, scales and steps as a placed view
does: a move is a refresh with no pass, a new scale takes it again, never drawn scaled. A change under its top retakes it,
and three in a row draw it live, calm, as any view; the next take puts it on its mesh again. Where it does not fit (WebGL, an
`Alpha` beside it, a fixed resolution, a second filter, inputs) it is drawn live, and `why()` says `"cache-false"`; a slot
without a quad (a body that reads `@builtin(position)`, a broken kind's stand-in) keeps no record at all.
On the A26 (Chrome, 221 MHz, the bench's 8 `rows-live` rows with `cache: false`, 2026-11-04): 22.5 ms of GPU a frame and
1 canvas pass, against 27.6 ms and 9 passes drawn live.

A `"placed"` view under a filtered ancestor, live or kept, is kept only on its shader: a stage 3 picture would hold the
wrong place. It fits the mode as any view does, one enabled filter of ours with a quad; a view that does not fit stays live,
and `why()` says `"placed-under-filter"`. It enters at its first take, a sprite that comes under a filter enters in that
frame, and it does not leave while the filter stands: `QUAD_AFTER` and `QUAD_CALM` do not apply, and it leaves at rest
only after the filter is gone. A change under its top retakes it in every frame: stage 1 and one copy, never to live, so a
glow does not jump. Only a refused take, an eviction, or a frame in which it may not be kept at all goes live. The place
comes from the view's world transform, whatever target the ancestor renders into: a move of the ancestor is a refresh with
no pass, and marks the pictures above, so a kept ancestor takes its picture again.

Live under a filter whose bounds start off the canvas origin, Pixi's `uOutputFrame.xy` is relative to that filter's texture;
on the mesh `canvasPixel` answers the canvas position there too (spec 23 P8.3). The two differ by that origin on purpose:
the view jumps by it once, at its first take. The pass starts where Pixi says: the bounds, or the filter area in their
place, cut to the canvas while every enabled filter of the stack has `clipToViewport` on, floored to the pass's grid,
padded, so a padded filter at the corner starts off the origin. `debug.verifyFrames` skips and counts such a frame; for a
view whose closest filter pass starts at the origin it compares as usual. The take makes no mark, so with `onDemand` off
the oracle in shadow names it once as `renderer:missed-frame`.

A mesh draws onto the canvas, whose target holds a stencil, or inside a filter pass or an outer picture, whose target does
not: two pipelines (measured on Chrome, 2026-11-01: one of each per program). The warm-up draws a quad in both, the second
into a texture of its own, in the frame of the first: 2 draws a quad, no frame more, and no pipeline in the first frame of
a view on its shader in any of the three places.

### Sources

A frosted window reads the picture under it from a `Source` instead of a copy of the canvas (F126 stage 5, change
2026-11-25-f126-s5-source). A slot whose quad names a `back` (the set's `Frost`, any backdrop with inputs that all read
`from: "back"`; a backdrop without inputs gets no quad and keeps the backdrop path) finds the nearest `Source` drawn before its view: from its top up the parents to the stage, at each
level the earlier siblings, last first, each subtree depth first, last child first. A `Source` on an ancestor of the
window never counts (it would read itself). The find is cached on the window and done again only when
`sync.structureVersion` moves: a view hung, re-hung or gone, a wrapper made, a `Source` added or removed, or a depth
written in a container that holds a `Source` (a character walking in a y-sorted layer with no `Source` in it moves
nothing). A window whose filter is switched off forgets its find, and finds again when it is back.

In the flush of a drawn frame: every window finds its `Source` and is counted as a reader while its last step was
eligible with it (WebGPU, one enabled filter, ancestors that draw it as a picture would); the records that read no
`Source` step first, so a kept picture inside a `Source` is taken again before the `Source` is (a record whose drawing
changes marks the `Source`s above it, as it marks the pictures above it); then every dirty `Source` with a reader is
taken (`renderTo` of its top at its canvas transform into a texture the screen's size at
`resolution × scale`, rounded up; the take makes the top a render group, undone when the `Source` lets its texture go);
then every reader's chain is brought up to that take: drawn from the `Source`'s texture, at its resolution, into results
the `Source` holds, keyed by the filter kind and `FilterSlotInputs.key` (the steps of the chain there), so windows of
equal keys share one result. A chain whose steps change (a tweened `blur`) runs again without a take. The window then
steps as a kept view on its quad: its own pixels in its picture, the `Source` and the results bound under
`quad.back`'s names, and the placement uniforms (`scale` 1 / the frame, `offset` the window's picture origin over it,
`clamp` half a texel in) written in place, compare-then-write. A moving window writes only these numbers.

- A `Source` is dirty when it is made, when its texture went, after a mark inside its subtree (the same walk that marks
  pictures), when its top stands elsewhere on the canvas than at its take (a node above it moved: its world transform
  is compared in every drawn frame it is read, into a scratch matrix), and on a resize (also a resolution step), a
  restore and a debug switch. A mark outside it and a moving window do not touch it. A take happens only in the flush of a drawn frame: a take in an undrawn frame shows an empty
  canvas on WebGPU.
- A `Source` no window reads holds no texture and is never taken. The last reader gone, a removed component, the kept
  switch off and WebGL (no quad twin there: the backdrop path) all let its texture and results go.
- A window that becomes eligible draws its first frame on the backdrop path; its `Source` is taken in the next drawn
  flush and it goes on its quad from then. A window whose `Source` is removed is on the backdrop path the next frame.
- A hidden or transparent `Source` is taken as drawn: a transparent picture. A `Source` whose top is itself kept is taken
  live from its subtree. A `Source` on a bare view that draws itself (an image with no child) gets its wrapper before its
  first take, as a picture does (D4): the root of the take is a plain container, and the image keeps its own transform,
  tint and alpha.
- A take that redraws its texture in place, at its size, leaves the windows as they stand (their meshes bind that
  texture); the result windows of equal steps share is drawn again in place, its label and size made only for a new
  texture. The engine's part of a take, its chains and the steps of its windows allocates nothing; the renders do
  (`host.renderTo` hands Pixi a fresh options object, as every take of a picture does, and Pixi's render its own).
- `stats().sources` is `{ count, takes, mb, mpx }`: the views that carry `Source`, the takes of the last drawn frame, the
  MiB of their textures and results, and the device Mpx the takes and their chains drew off the canvas in that frame. A
  take counts as an off-canvas pass in `renderPasses`, never as a canvas pass.
- `sync.filters.onUnserved(listener)`: a dev build on WebGPU tells, once per window, of a slot with a `back` that stays on
  the backdrop path because no `Source` is drawn before it; `effects` logs it as `effects:frost-no-source`.

### Why a view is drawn live

`sync.debug.why()` (agent builds; every other build answers a frozen `[]`) answers one entry per view with an enabled
filter, in draw order, built when called:

```ts
app.renderer.sync.debug.why();
// [
//   { view: "Shape#1048590 board:bottom", mode: "live", reason: "churn", calmIn: 6, retake: { why: "mark", by: "Text#1048612 tags:timer" } },
//   { view: "Sprite#1048633 ward:glow3", mode: "live", reason: "placed-under-filter", calmIn: 0, retake: null },
//   { view: "Sprite#1048640 board:g1", mode: "kept", reason: null, calmIn: 0, retake: { why: "resolution", by: null } }
// ]
```

`view` is the label the monitor names the view by. `mode` is `"kept"`, `"direct"` (a stack of alphas drawn by its quad)
or `"live"`. `calmIn` is the still frames left before a take, 0 when it waits for none. `retake` is the view's last
take when it fell in the last full second. `quad: true` is there on a kept view that runs on its own shader, and on no other.
The step keeps numbers on the record, no string per frame; the names come
from two append-only lists.

`reason`, `null` unless the view is live. The checks of a record's frame in their order, the first that fails names it:

| `reason` | Why it is drawn live |
|---|---|
| `"off"` | The switch `sync.debug.kept` is off, `keptMb` is 0, or the frame draws everything live for a check. |
| `"backdrop"` | A filter reads what is under it. Also a view without a record. |
| `"filter-blend"` | A filter blends otherwise than normally. |
| `"cache-false"` | The cache may not keep a slot (a slot that names no category, a `cache: false` slot without a quad): the view has no record; or a `cache: false` view does not fit its quad in this frame (WebGL, an `Alpha` beside it, a fixed resolution, a second filter, inputs). |
| `"faded-out"` | The top is at alpha 0 or invisible. |
| `"top-blend"` | The top or its visual blends otherwise. |
| `"hidden"` | A cover or a hidden reason of the top holds it. |
| `"ancestor-hidden"`, `"ancestor-tint"`, `"ancestor-blend"` | An ancestor is not drawn, is tinted, or blends otherwise. |
| `"placed-under-filter"` | A `"placed"` filter under a filtered ancestor that cannot run on its own shader: no quad, a stack of more than one, a resolution of its own, WebGL, inputs whose results the record does not hold and place yet. |
| `"idle"` | A take had nothing to render (empty, off the canvas, too big), or would be cut to the canvas under a zoom. |
| `"display"` | A `Display` hangs under the top without `onDemand`. |
| `"budget"` | The budget refused its take, and the refusal holds. |
| `"blend-below"` | A node under the top blends otherwise (F68). |
| `"churn"` | It changed in 3 drawn frames in a row: `calmIn` is 8 less the still frames since. |
| `"waiting"` | `calmIn` still frames left, or `calmIn` 0: the first takes of this frame went to others (F114, F119). |
| `"alpha-due"` | A stack of alphas goes first in this frame (F114). |

`retake.why`, what the last take was for; `by` is the label of the view that caused it, `null` for none:

| `why` | The take |
|---|---|
| `"first"` | Taken from live. |
| `"mark"` | Its subtree changed: `by` the marked view, or the inner kept view whose drawing changed. |
| `"inner-first"` | A view inside it took its first picture (F114), or was settled or refined (F126): `by` the view of the mark, not counted as churn. |
| `"resolution"` | The stack's resolution moved by a filter of its own, or a step up, or a step over a picture that keeps no step (cut to the canvas, `"placed"`, a mixed stack). |
| `"settle"` | It came to rest off its picture's grid, at most four a frame. |
| `"scale-limit"` | A zoom past 2× from the take. |
| `"placed-move"` | A zoom on a picture that is not drawn scaled: `"placed"`, or cut to the canvas. |
| `"canvas"` | A picture cut to the canvas moved, or the canvas changed size. |
| `"filter"` | Stage 3 alone; a whole take on a stack whose resolution followed a step. |
| `"chain"` | Stages 2 and 3; a whole take on a stack whose resolution followed a step. |

### Range pictures

The same machinery renders the canvas-sized picture of an overlay's range that
`Overlay` (spec 22) asks for (`take`, `retake`, `move`, `release`): one render of the stage root with
only the range drawn, shown by a sprite placed before the overlay, kept in the same budget. A kept
view inside a range that switches between its picture and live takes the range's picture again in
the same flush.

## Overlays and the HUD

A game marks the view an overlay is drawn from with `Overlay({ dim, dimColor, cover, hud, hudInert, fade, hold })`
(and the optional `hudReturn`) in its `components`, and tags the views of its HUD with `HudPart({ key })`. A scene declares its HUD
layer with `{ above: "overlays" }` (`scenes`). `Overlay`, `HudPart` and `OverlayLevel` are engine
component names: a game component of the same name is the kernel's duplicate-name error. Only an
element `ui` owns is honoured.

```tsx
// The shop: its root is the overlay; the sheet above the dim is its child and stays live.
<stack key="shopDimLayer" components={[Overlay({ dim: 0.56, dimColor: 0x1b1430, hud: ["energy", "gems"], fade: 270 })]}>
  <button key="shopDim" intent="close" escape style={fullScreen} />
  <panel key="shopSheet" motion={sheetRise}>…</panel>
</stack>
// The case file: opaque once it has faded in.
<panel key="caseSheet" motion={sheetFade} components={[Overlay({ cover: "opaque" })]} />
```

**The range.** Everything drawn before the overlay's root is its range: the layers below its layer,
then the roots of its layer that draw under it (by `zIndex`, then insertion), bottom first:

```
scene layer      ← range
ui:  board root  ← range
ui:  dim         ← the engine's quad, right under the root
ui:  shop root   ← the overlay and its children, live
ui:  roots above ← live
hud layer        ← live, never in a picture
```

**The three modes.** `freeze` (any overlay, and an opaque one on its way in): the range is drawn as
one picture taken in the overlay's first frame. `cover` (`cover: "opaque"`, landed, not leaving and
drawn at alpha 1, an `AlphaFilter` included): the range is not drawn at all. `live`: an opaque
overlay from its first exit frame, so the scene is drawn again as the sheet leaves. One picture at a
time, the top overlay's: an overlay over an overlay keeps everything under the top one, the lower
overlay and its dim inside the picture; when the top one goes, the one below takes its own picture
in the same frame.

**Never stale for state (K1).** A kept picture is a cache: any change mark of a view in the range
(adapter marks included), a view that moves out of it or goes, a resize, a restore, the outline
switch, takes it again in the same frame, and that frame is drawn. A change above the overlay or in
the HUD takes nothing. A range that changes in three frames in a row is drawn live, and kept again
after eight calm frames. Endless loops are held only under an opaque cover, a blurred picture or an
overlay with `hold: true` (a blurred picture: a filter with `blurs` on an entry or on a view in it that covers the viewport frame, so a window
wider or taller than the frame answers as the phone does; measured at every take, and in every
frame the fallback draws the range live, so a frost that comes on later is seen): they write nothing,
their phase follows time, and they write once in the frame after landing and after the first exit
frame, which takes the picture again with them. A blurred range the fallback draws live keeps its
loops held until its overlay leaves, so only a real change counts against the eight calm frames
(a frost that moved, a resize) and the picture comes back while the loops run on; the loops of a
sharp range are not held unless its overlay has `hold`, and keep it live.

**Holding the loops (`hold`).** A dimmed sheet over a sharp scene (a frost baked into a picture, say)
is not blurred, so the loops under it write and the scene is drawn under the resting sheet.
`Overlay({ dim: 0.56, hold: true })` holds the endless loops of its range as a blurred picture does:
they write nothing while it stands, their phase follows time, and they write once after landing and
at the first exit frame, so nothing jumps when it leaves. Only the `hold` of the overlay that owns
the range, the top one, counts. Finite tracks, motions, flights and new views under it still write
and take the picture again. It is off by default: under a light dim a frozen scene can be seen, so a
game asks for it. `tests/integration/overlay-sheets.test.ts` holds it: a shop over a sharp ward
draws 0 of 125 frames at rest with `hold`, and every frame without.

**A backdrop in the range.** A `backdrop: true` filter (effects README, "Backdrop") inside a range that is
shown as its picture runs no pass in a drawn frame: its view lies under a node `"freeze"` hides, so Pixi
copies nothing under it and runs neither its chain nor its composite. What it drew is in the picture: it runs
once in the frame the picture is taken, and again in a retake. A range drawn live (a sharp range whose loops
keep changing it, a refused picture) draws it in every frame, as any live view. In the frame the overlay is gone
and the range goes live, it is drawn again. `effects/__tests__/integration/backdrop-overlay.test.tsx` holds it.

**The dim** is the engine's: one quad of `dimColor` at `dim × level`, right under the overlay's
root, the size of the canvas; none under its own cover, gone with the overlay. A filter that painted
a glass tint under a panel draws it above the dim now, on the panel.

**Level and landing.** `level` goes from 0 to 1 with the overlay's root's own enter motion (its
longest timed track), and back to 0 with its exit motion; `fade` (default 250 ms) times it only when
the root plays none. A `fade` starts in the frame the overlay mounts, that frame's time into it: the
mount frame draws the dim at the level the fade has after one frame (`fade: 120`, a 10 ms frame:
0.16), and the level lands `fade` after the mount; a mount frame as long as `fade` draws it at 1
(F205). `landed` turns true when the enter motion is over; leaving is the `Exiting` of
the root. Neither is a field of the marker: they are the engine's state (`OverlayLevel`, written by
`ui`), read through `app.renderer.sync.debug.overlays()`.

**HUD parts.** A part of the HUD layer is drawn at a factor the overlays give it, bottom first, each
overlay blending its keep (1 for `hud: "all"`, 0 for `"none"`, whether its list holds the key) by
its own level, written in the same step as the level: the top overlay decides. A part that is
leaving, or not fully back, takes no tap. A text part fades through a wrapper. A HUD view without
`HudPart` is never faded. `HudPart({ key })` and the `hud` list are typed by the game's `hud` keys
through `defineGame`.

**Parts that only show (`hudInert`).** `Overlay({ dim: 0.7, hud: ["energy", "gems"], hudInert: true })`, the daily
suitcase: the energy and the gems stay bright above the dim, and take no tap while the overlay is there, entering
and leaving included. Such a part is drawn like every kept part (factor 1) and joins the set of parts that take no tap
(the one a fading part is in): no press, no `Pressed`, no press pose, no intent, and a tap on it goes where a tap
beside it goes (the dim's catcher, or what lies beneath). `hud: "all"` makes the whole HUD inert; with a list, the
listed parts are inert and the rest fade and take no tap as without it. A part is inert while any overlay of the
order that keeps it says `hudInert`, whatever its phase: a top overlay without it does not make the part tappable
again. It is tappable again in the frame the overlay is gone. `hud: "none"` and `"under"` ignore it, with the
warning `renderer:hud-inert-unused`. A part outside the HUD layer is warned and drawn as before, not made inert.
`sync.hitAll` answers what takes a tap, so an inert part is not in it, nor in `game.at` or the inspect source,
as a fading part is not. The set changes only when its members change; the step at rest allocates nothing.
A press already down on a part when the overlay arrives is not cancelled, as for a part that starts to fade: the
part keeps its `Pressed`, and the release sends its intent (the release does no hit test).

**The HUD's own return (`hudReturn`, F240).** Without it, the parts an overlay hid come back with its own leave, as
its level falls. With it, they come back on a clock of their own, counted from the overlay's first exit frame:

```tsx
// The splash fades out over 800 ms; the pills: none at 800 ms, half at 1450 ms, all at 1800 ms.
<stack key="splash" components={[Overlay({ cover: "opaque", hud: "none", hudReturn: { delayMs: 1100, fadeMs: 700 } })]} />
// One pill after the other, each over 400 ms: energy at 1100, gems at 1250, stars at 1400.
Overlay({ hud: "none", hudReturn: { delayMs: 1100, fadeMs: 400, parts: { gems: { delayMs: 1250 }, stars: { delayMs: 1400 } } } })
```

- **Which parts.** Only the parts this overlay hid wait: every part with `hud: "none"`, the parts not in the list
  with a list. `"all"` and `"under"` hide none, and start no return.
- **The clock.** Game time: the frame deltas the render phase receives, as the overlay's own `fade` (a `ui` tween)
  counts. A part's return is 0 until its delay, then rises to 1 over its fade, linearly without an `ease` (below); a fade of 0 shows it at
  once. A paused game holds it, `time.setScale(0.5)` takes it twice as long. A key of `parts` takes its own
  `delayMs` or `fadeMs`; a key not listed takes the overlay's, and a key the overlay keeps changes nothing.
- **Together with the overlay.** A part is drawn at the overlays' factor times every return in progress: while the
  splash still leaves, both hold the pill down. An overlay opened during a return hides the parts as usual and the
  return runs on under it; once that one is gone, a part is drawn at the return's factor (1 when it is over). Two
  returns that hid the same part multiply. A part below 1 takes no tap, also with no overlay open.
- **Its end.** The return outlives the overlay's record and ends at the last delay plus fade over the parts it holds,
  chosen when it starts. It ends at once when the same overlay shows again (its leave cancelled), and on new layers
  (a scene change). An overlay removed with no exit frame starts none.
- **Reduced motion.** On when the leave starts (`sync.leave.setReducedMotion`): the delay is kept, the fade is cut.
- **Cost.** One reference compare a frame for the value. A new reference with the same times (an inline literal a
  render writes again) is compared field by field and keeps the copy; only new times are copied and clamped. Hoist
  the value into a constant (`const SPLASH_RETURN: HudReturn<"energy" | "gems"> = { delayMs: 1100, fadeMs: 700 };`): the
  compare stays one reference and `ui` writes nothing on a render that changes nothing else. Per part per frame one
  walk of the returns in progress by index, normally none or one; the returns are pooled, so a frame allocates nothing
  (`__tests__/perf/hud-return.perf.ts`). A delay draws no frame while nothing changes; in a frame the clock marks idle,
  a return that counted game time in it wakes the clock, so the loop never drops to its idle rate mid-return. A paused
  game (or `time.setScale(0)`) counts nothing and wakes nothing.
- **A dropped field.** A render that leaves `hudReturn` out of a live overlay's `Overlay` clears it on the entity
  (ui stores the value again without the key, see ui's "Extra components"): the next leave starts no return, and the
  `Overlay` stays in `world.ecs.snapshot()`.

**Its motion (`ease`, `keyframes`, F245).** Two optional fields, at the top and in each key of `parts`, shape the
return. `ease` is the curve of the fade: a name of `world`'s curves (`"out"`, `"inOutCubic"`, `"outBack"`, …) or a
CSS `cubic-bezier` as four numbers. `keyframes` move the part over the same fade, from its first key to its rest pose,
in the `Transform` keys of `defineMotion` (`dx`, `dy`, `rotation`, `scale`, `scaleX`, `scaleY`):

```tsx
// exam-in: the pills slide down 8 units to their place as they fade in.
// alpha 0.596, 0.884, 0.979, 1 and y -3.23, -0.93, -0.17, 0 (from rest) at 1275, 1450, 1625, 1800 ms.
Overlay({
  hud: "none",
  hudReturn: { delayMs: 1100, fadeMs: 700, ease: [0.25, 0.6, 0.3, 1], keyframes: [{ at: 0, Transform: { dy: -8 } }] }
})
```

- **The curve.** Without `ease` the fade is linear: every number of F240 stays. The factor is an alpha, kept within
  0..1: `inBack` starts below 0 and stands at 0, `outBack` is 1 early. A tuple is solved once by `world`'s
  `cubicBezier`, when the value changes; a frame reads its table. A curve that cannot be read (an unknown name, a
  tuple that is not four finite numbers or with x1 or x2 outside 0..1, a number, an object, a function written from
  JS) is linear; the rest of the value holds.
- **The walk.** The part is posed at `u = (elapsed − delay) / fade`, as an enter of `defineMotion` walks its keys
  (anim's "Keyframe motions"): before the first key's `at` it stands on the first key; between two keys it moves on
  the curve of the key it goes to (the return's without one; the first key's own `ease` is never used); the last
  segment runs from the last key to rest at `u = 1`. A key at `at: 1` only gives that segment its curve; its fields
  are no pose. A field a key leaves out holds the previous key's value; a field a later key names first stands at
  rest before it; a field no key names stays at rest. `dx`, `dy` (reference units) and `rotation` (radians) add to the
  part's pose, `scale`, `scaleX`, `scaleY` multiply it. Before the delay the part holds the first key (at factor 0);
  from `u = 1` on it is at rest exactly. An overshooting curve carries the pose past rest; only the alpha is clamped.
  A fade of 0, and reduced motion, put the part at rest from its delay.
- **Where it is drawn.** On the part's top display object (its wrapper when it has one), after its own `Transform`.
  The ECS `Transform` is never written: layout, `rootPoseOf`, the game's hit boxes and snapshots never see the pose.
  The part is at rest again at once when the walk ends, when the run ends or is cut (the same overlay showing
  again, new layers), when the part leaves the HUD layer, and when its `HudPart` is removed.
- **Bad keys.** `keyframes: []`, an `at` outside 0..1, keys not strictly ascending, a field that is no finite
  number, or a key that is no object: no walk for that value (the top, or that key of `parts`); the fade still
  runs. A part opts out of the overlay's walk only by its own keyframes.
- **Inheritance.** A key of `parts` takes its own `ease` and `keyframes` when given, else the overlay's, each on its
  own.
- **Taps.** A part takes no tap while its factor is below 1 or while its walk still moves it: with `outBack` the
  factor is 1 early, and the part takes a tap only once it stands at rest.
- **No function.** `ease` takes no function and `keyframes` no `defineMotion` object: an `Overlay` is a component value
  stored in the world, and the ECS snapshot and the frame history are JSON. The type refuses a function `ease`.
- **Cost.** The same compare as the times: a new value equal to the old one, its curves and keys included, keeps the
  copy. The curves are solved and the keys flattened only when the value changes; a frame of a walk samples the keys
  by index into numbers and allocates nothing (`__tests__/perf/hud-return.perf.ts`, `walking` and `walkRewritten`).

**The HUD under the veil (`hud: "under"`).** `Overlay({ dim: 0.82, dimColor: 0x1e161a, hud: "under" })`
draws the whole HUD layer under the overlay's own dim, dimmed with everything else, every part kept
at 1. The engine attaches the HUD layer container to one Pixi `RenderLayer` the overlay owns, placed
right before its dim at the dim's depth, and the range's picture stands right before that layer:

```
ui:  picture        ← the range, one sprite
ui:  render layer   ← draws the HUD layer here while the overlay holds it
ui:  dim
ui:  overlay root   ← live
hud layer           ← its own place, skipped while held
```

Nothing is drawn twice: the HUD once and the veil once, as with `"all"`, so the fill is the same. The
HUD takes no tap while it is held, a view without `HudPart` included: it lies under the veil, and the
HUD layer is hit-tested before every overlay, so a sheet's own full-screen button could not catch it.
The holder is the topmost overlay with `"under"`, a dim above 0 and a level above 0, looked for from
the top down to the overlay that owns the range: an overlay inside another one's picture holds
nothing, so a sheet without `"under"` opened over one with it shows the HUD in its own place, above
everything, until it goes, and the HUD goes back under the lower dim in the frame it leaves. Every
hand-over draws the frame; a frame where the holder stands compares references and makes nothing. A
dim of 0 is `"all"`: no render layer. The render layer is never an entry of a range, goes with its
overlay, and is made again after new layers and a restore; nothing is left attached.
`bun tests/visual/hud-under.visual.ts` checks it on the GPU, on WebGPU and on WebGL: a white HUD
square reads `rgb(71, 64, 67)` under `dim: 0.82, dimColor: 0x1e161a` (white × 0.18 + the dim's
colour × 0.82, as the veiled scene beside it), `rgb(255, 255, 255)` with `"all"`, and the panel of
the overlay keeps its own colour.

**The one owner of `renderable`.** `sync/hidden.ts` is the only writer of Pixi's `renderable` in the
engine: a view is drawn when no reason (`empty`, `alpha`, `cover`, `freeze`, `kept`) holds. A game
never writes `renderable` on an engine view. The hit test never reads it: a view under a picture is
hit as before.

**Warnings** (dev, once per entity): `renderer:overlay-ignored` (a view `ui` does not own),
`renderer:overlay-above-hud` (an overlay in or above the HUD layer), `renderer:hud-part-outside` (a
`HudPart` outside the HUD layer), `renderer:hud-inert-unused` (`hudInert: true` with `hud: "none"` or
`"under"`, kept and without effect), `renderer:overlay-value` (a value out of range, clamped; a `hold` or a
`hudInert` that is no boolean reads as `false`; a value stored without `hudInert` is quiet),
`renderer:overlay-hud-return-ignored` (a `hudReturn` that is no object of finite `delayMs` and `fadeMs`, or whose
`parts` hold a value that is not, is read as absent; a negative time is clamped to 0 quietly),
`renderer:hud-return-ease` (an `ease` of `hudReturn` that cannot be read, drawn linear; `{ entity, label, part }`,
`part` the key of `parts` it is in or `undefined` for the overlay's own), `renderer:hud-return-keys` (`keyframes`
that cannot be read, no walk, the fade kept; the same fields), each once per overlay entity. A refused
picture logs `renderer:overlay-live` at debug level and draws the range live. An agent build writes
the `overlay` event line (`OverlayEventDetail`: `what` ∈ `open`, `landed`, `leave`, `gone`, `live`,
`kept`).

`app.renderer.sync.debug.overlays()` reports every overlay, bottom first:
`[{ entity, label, phase: "shown", mode: "freeze", level: 1, range: 2, kept: true }]`. The line of an overlay whose
HUD return runs carries `hudReturn: { delayMs: 1100, fadeMs: 700, elapsed: 480 }` (its fade 0 under reduced motion);
a return whose record is gone is in no line of `overlays()`; it is read through `debug.hudReturns()` (dev and agent
builds): `[{ owner: 1_048_590, label: "Shape#1048590 splash", delayMs: 1100, fadeMs: 700, elapsed: 1450 }]`, one entry
per return in progress, in the order they started, a fresh array; every other build answers a frozen `[]`.

## Layers, sort and lift

`scenes` calls `world.projection.setLayers(list)`. Every pass compares `world.projection.layers()`
with the list it last saw, by reference. A new reference rebuilds: one `Container` per entry under
the root, label `layer:items`, children of the root in list order, first is the bottom. A name that
stays keeps its container and its views.

| Sort | `zIndex` of a child | Resort happens |
|---|---|---|
| `"none"` | not used; `sortableChildren = false` | never |
| `"y"` | `Transform.y` | only when a member's `y` changed, or a member joined |
| `"order"` | `Order.value` (0 without `Order`) | only when `Order` changed, or a member joined |

`zIndex` is written only when the number differs, and Pixi's sort is stable, so ties keep insertion
order. A lift changes `Layer`; `sync` moves the SAME display object, with no pool round trip and no
jump, because `Transform` is in reference space on every layer. The first time an entity is named as
a parent it gets a wrapper `Container` (a v8 sprite takes no children); its own visual becomes child
0 and the transform moves to the wrapper. A wrapper sorts its children: a parented entity takes
`zIndex` from its `Order` (0 without one) when it is attached and when `Order` changes, whatever
layer its parent is in. The parent's own visual has depth −0.5, so a child at `Order` 0 or more
draws above it, a child at −1 or less below it, and a `ui` child at `zIndex` 0 (an `Order` between
−0.5 and 0) above it too. A layer container keeps its own sort rule.
A clipping parent (`Shape.clip`, `NineSlice.clip`) masks only its children. Its wrapper holds the
parent's own visual, a sortable `Container` labelled `children#<entity>` that the children hang in,
and the mask `Graphics` (`clip#<entity>`) beside it, so the mask never cuts the parent's stroke or
its corners. The children keep their `Order` inside that container, which draws above the visual:
under a clipping parent a negative `Order` sorts among the children, never below the parent. Filters
stay on the wrapper and cover the visual and the children; the debug outline stays outside the
mask. Turning `clip` off moves the children back into the wrapper and frees the container and the
mask.

The alpha of an entity fades its whole subtree. `Sprite.alpha`, `NineSlice.alpha` and
`Shape.alpha` are written on the wrapper when the entity has one, and the visual inside it stays at
1, so the alpha is applied once: a disabled button at 0.6 draws its disc, its icon and its label at
0.6, and a popup that fades to 0 takes its board with it. A view without a wrapper keeps the alpha
on its own object, so an entity without children draws the same pixels as before. The alpha moves
up when the wrapper is made, with the filters, and it reaches the hit test too: a child of a parent
at alpha 0 is not hit. Pixi multiplies the alpha into every child, so overlapping children show
through each other; the `effects` `Alpha` filter fades the subtree as one layer instead. A
`Display` object and an adapter object keep their own alpha: the game and the plugin that draws
them own it (`Text.alpha` is the alpha of the text's container).

### What is not drawn

An empty `Shape` (no stroke, and no fill alpha or no area: the `stack`, `row` and `column` boxes of `ui` without a
fill) and any built-in view or text at alpha 0 are not drawn, not measured and not filtered: the one owner of
`renderable` (`sync/hidden.ts`) hides them with the reasons `"empty"` and `"alpha"` (spec 26). A Shape view is in one
of three states (spec 26 R1.3a):

| State | Its objects | When |
|---|---|---|
| blank | one plain `Container` out of the wrapper pool: the pose, the alpha, the filters, the clip and the children; no `Graphics` | built while the shape is empty, and never drawn since |
| drawn, bare | its `Graphics` (or shape view) alone | built not empty, no child and no clip yet |
| drawn, wrapped | its `Graphics` (or shape view), child 0 of a wrapper that holds the children | a parent or a clip; and a blank after its first fill |

A blank's container is drawn exactly when a wrapper would be: hidden by `"empty"` while it hosts nothing, drawn from
its first child or its first clip on, and never hidden by `"empty"` again. The first write that draws gives it its
`Graphics` once (`fillBlank`): the container becomes the wrapper and stays the view's top, so nothing moves, and keeps
the view's own label (the drawing object gets the same string; a fill builds none, so the wrapper of a filled blank is
not labelled `parent#<entity>`); the step is one way. A view that was drawn and is empty again keeps its object, and that object alone is hidden: its children
hang in its wrapper and its clip mask is a `Graphics` of its own, so both are drawn; so a filter over a strip of empty
boxes measures the strip, not the screen's corner. `sync.displayOf` answers a blank's container, and its drawing
object after the fill. A blank leaves through the wrapper pool. A built-in view (Sprite,
NineSlice, Shape) at alpha 0, the HUD factor of an overlay counted, hides its whole subtree; a text or another
adapter's object at alpha 0 hides only its own object, since its adapter writes its own alpha. Both stay hit-testable
as before: an empty box takes presses, a blank in the order of a drawn box (after its children at `Order` 0 and
above, before those at −1 and below), and an alpha below 0.01 does not. A view at alpha 0.005 is still drawn. A game
hides a view by alpha 0 and needs no flag; a `Display` object is the game's and is never hidden for its alpha. They
leave the bounds Pixi draws and filters with (the fast global bounds of a filter's area, the renderable bounds), so a
`Dim` over a strip of empty boxes measures the strip; Pixi 8.22's `Container.getBounds()` checks only `visible` and
still counts them. A pooled object comes back drawable, blending `"inherit"` and, for a `Graphics`, white: a fill-only
shape is drawn white and coloured
by its tint, so a colour change rewrites the tint, never the path (a shape with a stroke is painted in its colours).

Endless loops of a view the player cannot see — at alpha 0, under a view at alpha 0, or a leaf wholly off the screen
— write nothing; their phase follows time (`sync.loopsHeld`, asked by `anim`). The walk of an entity is kept with the
`passesVersion` it was taken at and taken again only once the version moved: every write that can change where it
stops moves it (a pass that did work, a hidden reason, a filter set or switched, a HUD factor, a resize, an
`invalidate`), so the loops of a still board are answered without a walk. A walk reads whether a node is faded from the
engine's records (the `"alpha"` reason of a built-in visual or an adapter's object), not from Pixi's `alpha`, whose
getter boxes its double at every read; only a game's object and an adapter's wrapper are read from Pixi. A loop that
writes the view's own alpha or place keeps writing: it may bring the view back. In the frame a view comes back a held
loop shows its old phase once.

Removing `Parent` puts the view back in the layer its `Layer` names, at its own pose, in the same
pass: `world` records no change for a removed component, so `sync` watches `onRemoved(Parent)`.

A pass builds every parent before its child when both wait in it. A view whose `Parent` has no view
yet (its parent comes in a later pass, or carries no visual yet, or left and comes back) is an
orphan: detached and drawn nowhere, never in its layer while its parent waits. The pass that builds
the parent's view hangs every orphan of it at the end, placed and sorted there, so a view a game
hosts under a root spawned after it is drawn inside that root from the root's first frame, on start,
on a node entry, after a restore and after a lost device. `"renderer: parent draws nothing"` is
logged only for a parent that carries no visual component at all, once per orphan.

A dev or agent build checks the tree after every pass: every view the pass built, hung again or took
out of the orphans must hang under its parent's child container, or in its layer without a parent.
One that does not is logged once, `ctx.log.error("renderer:tree-mismatch", { entity, parent })`:
the hit test maps a point through the ECS `Parent` chain and finds its candidates in the Pixi tree,
so a mismatch is a press that misses. Read it first in the log of a debug build when a phone run
takes no input. A production build checks nothing.

## Textures

`resolve(key)` asks the providers from the newest to the oldest; the first non-`undefined` wins.
Nothing answers: the view draws `Texture.WHITE` at 64×64 with tint `0xff00ff`, and `ctx.log.warn`
reports the key once. The key is not asked again per frame — only `invalidate(keys)` makes it
resolve again. `assets` owns texture lifetime: it calls `create` (or `slice` for a packed file),
answers through its provider, and calls `invalidate` then `destroy` on unload. The renderer never destroys a texture by itself; the
crops it cuts for `"cover"` sprites share the base's source. A crop is freed when its last sprite
lets go, with its base (`destroy`), when its key answers a new texture, and when the renderer stops.

### A texture destroyed while it is drawn

`assets.unload` can come while a scene still draws the bundle: its fade runs on, and on a slow phone for longer. The
picture stays as it is for who draws it at that moment (F-UNLOAD-DRAWN), so **the memory of a picture on the screen comes
back when the picture leaves the screen**, not at the unload.

- **Who keeps it.** A sprite (also a `"cover"` crop, a slice, the large copy of a pair) and a nine-slice; the labels of
  `text`, their fonts and inline icons; the live particles and `Displacement` maps of `effects`; the texture of the leave
  loader. The page of an atlas goes once, after the last drawer of any of its slices.
- **Who does not.** A new view of the key, and a view that changes to it: the missing-texture path, as for any bundle
  that is not loaded. An object a game builds itself (`Display`, an adapter of its own) is not known to the renderer: its
  texture is freed at the end of the frame of the unload, so the game takes such an object off first.
- **The bundle is back.** Every drawer moves to the new texture, and the old one is freed.
- **A stop and a lost device** free everything that waits.
- **A view that never lets go** keeps the picture and its memory. A dev build says so once per bundle after ten seconds of
  game time: `renderer: a view still draws a texture of an unloaded bundle; its memory is not freed`, `{ key, bundle }`.
  A scene change with a load, also a slow one, ends sooner.

Nobody counts drawers: while a texture waits, the end of each frame asks who draws (`sync/going.ts`), one walk over the
views and labels. While nothing waits that is one compare, and nothing is allocated.

### A render that threw

A throw inside Pixi's render reaches `time`, which logs it. Pixi 8.22 cleans nothing up after one: its render group
keeps half-made instructions marked as built, so every later frame threw at `renderPipeId`. `host/recover.ts` puts the
renderer back through Pixi's public surface: every render group is built whole again (one cached as a texture draws it again), the filters left pushed are
popped without a draw, masks and the colour mask are reset, the open pass is ended, a WebGPU canvas pass nothing was drawn into is
forgotten (the canvas gives no texture, so the picture of the frame before stays on the screen), the frame's uniforms are dropped,
`renderer.resetState()` runs, and the container hangs where it hung. The first failure of a run also asks for one whole
frame after it (`restore`), so a still screen does not stand half drawn. A frame that did not throw runs none of it.

### Slices of an atlas page

A packed bundle of `assets` loads one page per atlas, makes it with `create`, and cuts each file
out of it with `slice(page, frame, { nine })`, the frame of the manifest `atlas` field. The slice is
a new Pixi texture over the page's source: no pixel is copied, `width` and `height` are the frame's,
and `nine` becomes its `defaultBorders`. The frame is offset by the page's own frame, so a slice of
a slice lands right; a page is a full-source texture, so the offset is 0 today.

```ts
// `assets`: the page "ui/main-0" landed; the packed button is cut out of it with its borders.
const renderer = ctx.require(rendererPlugin);
const button = renderer.sync.textures.slice(page, { x: 583, y: 595, width: 256, height: 128 }, { nine: [24, 24, 24, 24] });
button.width; // 256
button.defaultBorders; // { left: 24, top: 24, right: 24, bottom: 24 }
renderer.sync.textures.destroy(button); // the wrapper goes, the page's source stays
```

The renderer marks every slice (`state.sync.slices`, a `WeakSet`). `destroy(slice)` frees only the
wrapper; `destroy(page)` frees the source, as for any texture. `assets` releases slices first, then
pages. A slice destroyed after its page frees its wrapper and never asks for the source again;
destroyed twice, it is a no-op. The mark outlives `onStop`, so a release after the renderer stopped
still keeps the page's source. A frame outside the page, or with a negative number, throws
`[game] renderer.sync.textures.slice: frame 583,595 256x128 is outside page 512x512.` with the hint
`Run "bun run assets:pack".`: the packer checks it, so this catches a stale manifest.

**Trimmed frames (F198).** The packer crops a texture that is not a nine-slice to its visible pixels
and records where the crop lies in the original: `offsetX`, `offsetY`, `origWidth`, `origHeight`.
With all four, the slice gets Pixi's `orig = (0, 0, origWidth, origHeight)` and
`trim = (offsetX, offsetY, width, height)`; its frame stays the page pixels. `width` and `height`
then answer the original size, and Pixi sizes a sprite by `orig` and draws its quad over `trim`, so
every sprite keeps its size and place. An incomplete set counts as none (every older manifest has
none). A trimmed frame must also lie inside its original (`offsetX + width ≤ origWidth`, the same
for y, no negative offset), else the same error as above.

```ts
// A 300 x 200 leaf packed without its transparent margin: 256 x 128 of it lie on the page.
const leaf = renderer.sync.textures.slice(page, {
  x: 0, y: 0, width: 256, height: 128, offsetX: 9, offsetY: 9, origWidth: 300, origHeight: 200
});
leaf.width; // 300
leaf.trim; // Rectangle { x: 9, y: 9, width: 256, height: 128 }
```

To `sync` a slice is one texture like any other: providers answer it by key, `invalidate`, pools
and `byKey` work by key. A `NineSlice` drawn from it copies the slice's borders on every write, and
Pixi cuts them against the slice's frame. A `"cover"` sprite crops relative to the texture's frame,
so its crop stays inside the slice and is freed with it. On a trimmed texture the crop `C` is in
original pixels: the crop draws `I = C ∩ trim` (not rounded) at its place in `C`, with
`orig = (0, 0, C.width, C.height)`, so it keeps the box's size; a crop that misses the trim draws
nothing (`trim = (0, 0, 0, 0)` over one pixel of the base's frame) and never shows a neighbour on
the page.

**Frames packed smaller (change 2026-11-29-pack-drawn-size).** The packer may write a picture smaller
than its source, down to the size the game draws it at (`drawn` of `defineBundles`). Such a frame
carries `sourceWidth` and `sourceHeight`, both or none: the source size of what it holds. Its `width`
and `height` are then atlas pixels; the offsets and the original's size stay source pixels. An
untrimmed frame gets `orig = (0, 0, sourceWidth, sourceHeight)` and no trim; a trimmed one gets
`trim = (offsetX, offsetY, sourceWidth, sourceHeight)` and must fit its original with
`offsetX + sourceWidth ≤ origWidth`. Either way the slice answers the source size, and Pixi draws the
atlas pixels over it (spike P21: the quad comes from `orig`/`trim`, the uvs from the frame, the
nine-slice geometry and the hollow mesh from ratios). A loose texture packed smaller is made with
`textures.create(image, { size: { width, height } })`: an image smaller than `size` gets a wrapper
whose `orig` is `size`, together with the borders of `nine`. A `"cover"` crop stays in source pixels
and is scaled to the base's frame by `frame / (trim ?? orig)`, not rounded; an unshrunk base gets the
numbers it always got.

```ts
// A 1024 x 768 background packed at 384 x 288.
const backdrop = renderer.sync.textures.slice(page, {
  x: 0, y: 0, width: 384, height: 288, sourceWidth: 1024, sourceHeight: 768
});
backdrop.width; // 1024
```

**The drawn-size warning (dev builds).** `create` and `slice` take `drawn`, the largest size in units
of its longer side the picture is drawn at (`assets` passes it in a dev build). The texture may then
be drawn at `drawn / max(width, height)` units per source pixel. Once a second, after a drawn frame,
every view on the stage of a key with such a texture is measured from Pixi's world transform (fresh
after the render) over the viewport's CSS px a unit; a view held, built aside, under a detached
subtree or hidden is skipped. A key drawn more than 5 % above its limit warns once:
`renderer: a picture is drawn larger than its drawn size` with `{ key, drawn, onScreen }`, both in
units at one decimal. The walk allocates nothing while no key warns, and a release build has no walk.

### Nine-slice borders and the debug outline

Pixi reads a texture's `defaultBorders` only in the `NineSliceSprite` constructor, so every write
of a `NineSlice` copies them into `leftWidth`, `topHeight`, `rightWidth` and `bottomHeight`, divided
by `source.resolution` when it is not 1. A texture without borders gets 0, never Pixi's 10.

With `NineSlice.debug` or the global switch on, the view's wrapper gets a `Graphics` child at the top
`zIndex` (label `outline#<entity>`, `pixelLine: true`). It strokes the bounds and the four cut lines
at `L·s`, `w − R·s`, `T·s`, `h − B·s`, where `s = min(1, w / (L + R), h / (T + B))` is the factor Pixi
shrinks overlapping corners by. Cyan normally, red when `s < 1` or the texture is missing. It is
destroyed when debug goes off, when the view returns to the pool and when the renderer stops.

### Hollow nine-slices

`NineSlice({ hollow: true })` (F59) draws a frame or a glass panel whose centre is empty without
filling the centre: `ui` maps `style.hollow` to it. It is drawn by the engine's own class over Pixi's
public `Mesh` and `MeshGeometry` (`sync/hollow.ts`): the 16 vertices of the 4 × 4 grid of the cut
lines and a static buffer of 48 indices, the eight border cells with the centre cell left out. It
takes the numbers of a `NineSliceSprite` (the four slice widths, `width`, `height`, `tint`,
`texture`), so the write of a `NineSlice` drives either object, and it computes its positions and
uvs as Pixi's `NineSliceGeometry` does for a filled panel: corners that would overlap shrink by the
same factor `s` as the outline shows, the uvs cut the texture's frame (its trim) at the unscaled
borders. A size or a border that changes rewrites the positions in the geometry's own array, a
border or a texture the uvs; a still panel writes nothing and a resize allocates nothing. A mesh of 16
vertices batches with the sprites around it: one draw, and the centre's pixels are never filled.

The hit box, the debug outline and the clip are a filled panel's: a tap in the empty centre lands on
the panel. A hollow panel is pooled apart from the filled ones (`NineSlice.hollow:<key>`), and an
unloaded key destroys both pools with their geometry. A live view whose `hollow` flips swaps its
object on that write: the view gets its wrapper, the other kind takes the old object's place in it,
out of its pool or new, and the old object goes back to its own pool; the pose, the alpha, the
filters, the clip, the outline and the children stay with the view.

```tsx
<stack key="memFrost" style={{ nineSlice: "glass.frost", hollow: true, width: 960, height: 1400 }} />
```

### Bitmap-font baseline

A BMFont `yoffset` is measured from the line top, but Pixi v8 draws a line `lineHeight − base` lower
and then centres it by `(lineHeight − fontMetrics.fontSize) / 2`. `fonts.install` sets
`baseLineOffset = 0` and `fontMetrics.fontSize = lineHeight`, so glyphs are drawn in the box `text`
measures (the fixture's display font was 12.9 u low at 54 u without it; both lines are needed).

### Distance-field text

Pixi 8.22 draws every distance-field (MSDF, SDF) bitmap label with a shader of its own: the custom shader of the
label's graphics context makes the context unbatchable, so every label is one draw through the graphics adaptor with a
uniform bind group of its own, and it breaks the batch around it (the A26 board: about 20 draws a frame, 538 KB/s of
garbage). Pixi's SDF shader also applies the alpha twice: its fragment step hands `calculateMSDFAlpha` the vertex
colour, which is premultiplied, the function raises `vColor.a × coverage` to a gamma that leans on the luma of the
premultiplied colour, and the template multiplies the result by `vColor` again. A label at alpha 0.5 drew at about
0.25.

The renderer draws distance-field text in a batch, through Pixi's public extension points, in every build. Three
pieces go into Pixi's extension registry before `new Application()` (`host/init.ts`, once per host state, swapped back
at stop), with the base classes' own `static extension` objects; no Pixi prototype and no Pixi instance is patched:

- **The text pipe** (`host/sdf-text.ts`), a subclass of `BitmapTextPipe`. `getSdfShader()` answers `null`, so Pixi
  gives the label's context no shader and it stays batchable. `initGpuText` sets the context's `batchMode` to
  `"batch"` (Pixi's `"auto"` gives a context of 50 glyphs or more up, and a context without a shader would then draw
  the glyph atlas as a plain texture) and keeps the edge of the label's glyphs on its proxy graphics under a symbol,
  one shape for every proxy: Pixi's distance at scale 1 (`range × fontSize / baseRenderedFontSize`, Pixi's own formula
  from `_updateDistanceField`), 0 for a font without a distance field. `addRenderable` and `updateRenderable` bring it
  up to date before Pixi's own; it is measured again only when the font family or size changes, so a text update
  makes no cache key. A text that carries a gradient in its paint (`SDF_PAINT`) is cut after Pixi laid it out, see
  Gradients below.
- **The batcher** (`host/sdf-batcher.ts`), a subclass of Pixi's `Batcher` under the name `moku-sdf`: Pixi's default
  vertex (position, uv, colour, texture id and rounding) and one float more, the label's edge width; its geometry is
  Pixi's batch geometry with `aSdfDistance` after the texture id, 7 floats a vertex. Its packing is Pixi's
  `DefaultBatcher` loop with the distance written after the texture id: Pixi's distance at the label's scale in its
  render group (its group transform) times the renderer's resolution. An upright label is spared the two square roots
  of the scale: the root of a square is the number itself, bit for bit. Its shader is Pixi's five SDF bits with the local
  uniforms replaced by the renderer's piece, made once per batch texture limit and shared by every batcher: the vertex
  stage multiplies the distance by the scale of the render group's world transform, a global uniform, and the fragment
  step hands `calculateMSDFAlpha` the colour un-premultiplied at alpha 1,
  `vec4<f32>(vColor.rgb / max(vColor.a, 1e-4), 1.0)`, so the template's `outColor * vColor` applies every alpha once:
  the label's (`Text.alpha` is the alpha of its container), a parent's (a disabled button, a popup fade) and the
  world's. The shader reads bind groups 0 and 1 alone, the two Pixi's batch adaptor binds. On WebGL the GLSL twin of
  the same piece; Pixi compiles its batch programs as GLSL ES 1.00, so the distance is a plain varying there.
- **The batch pipe**, a subclass of `BatcherPipe`. `addToBatch` names an element's batcher before Pixi adds it: the
  glyphs of a distance-field label go to `moku-sdf`; a pooled element that carried that name before, now another
  graphics' or a plain font's, goes back to Pixi's `default`. `execute` packs the distances of an SDF batcher again,
  before Pixi binds its geometry, when the renderer's resolution changed since it last drew: two compares per batch
  run otherwise. The counting batch pipe of a dev or debug build extends this pipe (the plugin root hands it to
  `monitor`), and is installed after it, in its place.

**Gradients (F286).** Who builds a bitmap text may put a paint on it under `SDF_PAINT` before its first draw:
`{ soft, stops }`. `stops` are the two or three of a gradient, each a place down the em box of the line and a colour;
`undefined` draws the label in its one colour, uncut. The text pipe copies the paint into the glyph record, next
to the em box it measures with the edge: the font size high, in the middle of the font's line. The colours are the
vertex colours of the batch, so there is no new program, no new pipeline, no new byte of vertex and no new draw: after
the plain loop of the pack a painted element's colours are written over, the gradient at the vertex's height times the
group colour channel by channel (tint and group tint), the alpha as it is. The fill is replaced, so a Pixi without
the SDF pieces draws the label flat in it (and a blurred shadow hard), after the warning of `host/init.ts`. A plain label pays one read and one
compare a glyph. A vertex colour is linear through its quad, so a glyph that a stop passes through is cut there, the
ends of the em box included (descenders and the page's padding reach past it): after Pixi's layout its texture
instruction becomes one a piece, each piece the same page with a part of the glyph's frame. Pieces are kept per glyph
texture and cut, rounded to 1/256 of an atlas px so that labels of every size share them; a cut nearer than half an
atlas px to the edge of the quad is not made. A retext of a label no stop cuts allocates what a plain one does, a cut
glyph 128 B a piece more; packs, moves and still frames allocate nothing.

**Soft edges (F286).** `soft` of a paint is how wide the edge of the glyphs is, px of the text's own space; 0 is the
sharp edge of a plain label. It takes no byte of the vertex and no program: the one float of the edge carries two
numbers for a soft glyph, `−(round(min(K, 63.75) × 32) × 8192 + round(min(D, 511) × 16))`, under 2^24 and so exact in
a float32. `D` is the distance a plain glyph of the label carries, `K` the slope of the soft ramp,
`max(1, perScale / soft)`: at 1 the ramp spans the font's whole distance field, and a wider `soft` draws that. The sign
tells a soft glyph from a plain one. The vertex stage takes the two apart and hands on
`−min(D × the render group's scale, K)`: a label scaled far down has the ordinary edge of one device px, one scaled up
grows soft in proportion. The fragment stage draws a negative distance as the straight ramp
`clamp(k × (median − 0.5) + 0.5, 0, 1)`, 0 under a median of 0.01, without the gamma by luma Pixi raises a text's
coverage by: a shadow of any colour fades as a black one does. The ordinary path's arithmetic is Pixi's, unchanged. The
number is written over the plain ones after the pack's loop, as the colours of a gradient are, so a resolution change
packs it again too; packs, moves and still frames allocate nothing. Plain, gradient and soft labels of one page share
one draw. Who builds the paint is `text` (its `shadow.blur`).

**Outlines (F-TEXT-OUTLINE).** `outline` of a paint is how far the edge of the glyphs is pushed out, px of the text's
own space; 0 for none, and a paint with an outline has `soft` 0. The text draws its outline as one more layer of its
glyphs under the run, tinted the stroke colour, with this paint. The one float of the edge carries one of three words:
a plain glyph's distance, capped at 1023 device px so it stays under 1024 (no real label reaches it); a soft glyph's,
negative; an outline glyph's, `S × 1024 + min(D, 511)`, 1024 or more. `S = max(1, round(min(outline / perScale,
255/512) × 512))` is the share of the font's field the edge moves by, in steps of 1/512, at most just under half the
field; `D` the plain distance, unquantised (a float32 keeps 1/64 device px at the largest word, 261631). The share
needs no scale: the outline and `perScale` scale alike, so a scaled render group needs no new word. The vertex stage
takes the two apart (`floor(word / 1024)`), hands on `D` times the render group's scale as for a plain glyph and the
share `S / 512` in a varying of its own (`flat` on WGSL, plain on GLSL ES 1.00, the same at the three vertices). The
fragment stage draws an outline glyph with Pixi's coverage, the edge moved out by the share:
`clamp(d × (median − 0.5 + share) + 0.5, 0, 1)`, 0 under a median of 0.01, 1 above 0.99, raised by Pixi's gamma by the
luma of the colour, as the copies of the old outline were. The word is written after the pack's loop as the soft one
is, and the gradient after it; packs allocate nothing, and outline labels share the one draw of their page.

Consecutive labels share one draw. Text never joins a batch of sprites: Pixi hands sprites to its default batcher by
name, so draws fall where labels follow each other in the draw order. A Pixi module without the pieces draws on with
its own pipes, with `ctx.log.warn`.

The edge is measured in device pixels (PX1): Pixi writes its distance in CSS pixels, while the shader spreads the glyph
edge over that many device pixels, so on a phone at resolution 2.8 the edge was smeared over three pixels. The
renderer's resolution is used, also for a label inside a filter or a kept picture of another resolution, as before the
batch. The scale of the edge is the label's world scale (K5): the label's scale in its render group, packed, times the
render group's own scale, read by the shader at the draw. A kept picture renders its view as a render group of its own
with the view's world transform, so its labels draw with the edges they have live, and a render group that scales (a
camera's, a popup's) needs no new vertices; a label whose view scaled is packed again by Pixi's own update of the
label. Inside a group cached as a texture, the group's own scale is used, the scale its texture is drawn at.

Measured on the mini and sheets visual legs and a fixture of labels (alpha 0.5, a tint with a faded parent, a
0.25-scaled render group and container, rotation, `roundPixels`, a filter, 60 glyphs, a cached group, a kept-like
render), WebGPU and WebGL, resolutions 2.8 and 1: every capture equal to the per-label shader's, except edge pixels of
the rotated label at 2.8 (at most 2/255 on WebGPU and 7/255 at one pixel on WebGL), where the glyph's corners are now
transformed on the CPU in doubles, as Pixi's batch does for every sprite. Ten consecutive labels draw in one batch where
they were ten graphics draws. Unit tests against the real module pin the names and members of the pieces, Pixi's batch
vertex layout, Pixi's coverage function and Pixi's distance formula, so a Pixi that moves them fails in CI.

### A cached group inside a filter

A game's `Display` object may cache a group as a texture (`cacheAsTexture`). Pixi 8.22's
`FilterSystem` binds a filter's input with `renderTarget.bind`, which is not on the target stack, and
`RenderGroupPipe` refreshes a cached group with `push` … `pop`: the pop binds the canvas, and what
the filter draws after it goes to the canvas (A Memory Missing's black memory screen). The renderer
installs a subclass of `RenderGroupPipe` the same way as the text pipe (`host/render-group.ts`, every
build, once per host state, swapped back at stop): around a refresh of a cached group it reads the
bind state (`getBindState`) and, when Pixi's pop left another surface bound, binds it again with no
clear. Nothing else changes; the engine never caches a group itself (its kept pictures are its own
textures). A unit test against the real module pins the bug: it fails the day Pixi restores the
bind itself, and the subclass may go. Reported upstream.

### A filter whose area is off its target

A filter with an area (`filterArea`, from a kind's `area` in `effects`) draws only inside that area. Pixi 8.22's
`FilterSystem.push` skips a filter whose bounds on the target come out empty and leaves the target bound, so when the
area lies wholly off the target the content between push and pop draws unfiltered: a lens window whose area stood off
the screen showed its whole sharp picture for the frames before the game placed it (F252, the splash of A Memory
Missing). The renderer installs a subclass of `FilterSystem` the same way as the render-group pipe
(`host/filter-skip.ts`, every build, once per host state, swapped back at stop): when Pixi skipped a filter that has an
area and would otherwise run, its content goes to a 1 × 1 scratch target and the target found at the push is bound
again at the pop, so the filter draws nothing, as its area on the target would. Pixi's way stays for a filter with no
area (its bounds are its content's), every filter off, a filter the renderer cannot run, and a blend filter without a
back buffer. It goes in before the counting classes of a dev or agent build, whose counting filter system extends it,
so a counted build draws as a release one. A diverted filter costs one switch of target and back; nothing is
allocated (alloc test, bench). A unit
test against the real module pins Pixi's skip: it fails the day Pixi draws nothing there itself, and the subclass may
go.

### The canvas pass on WebGPU

Pixi 8.22 begins the canvas's render pass when a render starts, with a clear and a store. A frame
whose first instruction is a filter ends that pass at once with no draw in it, and the filter's apply
begins it again with a load: on a tiled phone GPU (the Mali of a Galaxy A26) the memory screen paid
1.6 ms for that empty pass. And Pixi stores and reloads the canvas's depth-stencil attachment, which
the canvas has from its first stencil mask on, around every filter break. The renderer swaps Pixi's
WebGPU render target system and pipeline system for subclasses, the same way as the text pipe
(`host/render-pass.ts`, every build, once per host state, swapped back at stop; the stencil system is
registered again after them, as it subscribes to the render target system when it is made). No
encoder is swapped: the counting encoders count the passes that really begin.

- **The canvas pass begins at its first draw.** A bind of the canvas with no pass open on it begins
  nothing and keeps its clear owed; the first draw (the pipeline system is asked for a pipeline, a
  vertex buffer layout or a stencil mode before every command of a pass) begins the pass with that
  clear. A frame clears its canvas exactly once, in the pass that draws first. A read of the canvas (a
  backdrop filter's copy) pays the owed clear first. At the end of a render an owed clear is paid, and
  a canvas that saw no pass gets one, so a frame that draws nothing still clears and presents it. A
  canvas with multisampling is left to Pixi.
- **Stencil, the rule.** Pixi's masks count: a push draws the mask with `increment` where the stencil
  equals the depth of the mask stack, its pop draws it again with `decrement`, so with no mask open
  the stencil is 0 wherever a draw tests it. A canvas pass loads the stencil only while a mask is open
  on the canvas and clears it to 0 otherwise. It stores the stencil while a mask is open, or when a
  mask was pushed on the canvas in this frame or the one before; otherwise it discards it. A mask
  pushed into a pass that discards (the first mask after frames without one) begins the pass again
  first, the stencil cleared and stored, so a mask that spans a filter break never loses what it drew.
- **Depth, the rule.** Depth is read only by a pipeline that tests it and written only by one that
  writes it; Pixi's 2D pipes draw with `State.for2d()`, which does neither. Until a pipeline asks for
  either, the canvas clears and discards its depth. The first one begins the pass again (depth cleared,
  as nothing wrote it, and stored) and the canvas keeps its depth from then on; a copy of the canvas's
  depth does the same.

`stats().renderPasses` counts the passes that ran: a frame that opens with a filter now measures one
pass fewer than `sync.renderPasses()` estimates.

## Device loss and the hidden tab

| Step | WebGPU | WebGL |
|---|---|---|
| Detect | the `renderer.gpu.device.lost` promise | the canvas event `webglcontextlost`, with `preventDefault()` |
| On loss | `ready` false → `lifecycle.push("device-lost")` → `renderer:device-lost` | the same |
| Restore | destroy the application, init again, new canvas, then `viewport.apply` and `sync.rebuildAll()`; the next frame is drawn whole (`restore`) | Pixi restores on `webglcontextrestored`; the tree stands, but the canvas and every render texture came back empty, so the next frame is drawn whole (`restore`) and takes every kept picture and range picture again |
| After | `ready` true → `lifecycle.pop("device-lost")` | the same |
| Restore fails | the unsupported-device screen; the pause reason stays | the same |

A hidden tab is `lifecycle.push("background")`, a visible one `pop`. Textures are not reloaded by
the renderer: a texture source keeps its CPU image and Pixi uploads it again. A shot of `renderer.shots` has no CPU
image: it goes with the device, and `has` answers false.

## The trail of the run

iOS may end the page's WebContent process in the middle of play (its memory limit, F175), and the game starts
again at the splash with nothing that says why. On a page with a document, a mount and a `localStorage`, the renderer
keeps one record of the run under `moku-game:last-run` (`trail.ts`):

| Field | What it holds |
|---|---|
| `startedAt`, `at`, `uptimeS` | the wall clock of the start and of the last write, the seconds since the page started |
| `state` | `"visible"`, `"hidden"` (the page in the background) or `"closed"` (`pagehide`, or the renderer stopped) |
| `path`, `paths` | the flow path at the last write, and the last 8 rest paths with their `atS` |
| `kind`, `textureMb` | the backend, and the megabytes of the textures Pixi manages |
| `heapMb` | the JS heap where the browser tells it (Chromium); left out on WebKit |
| `fps`, `uploadFrames` | drawn frames per second, and frames that uploaded textures, since the write before |
| `writes` | how many writes the run made |

It is written at start, once the application is up, every 2 s by the page's own timer, in the page task right after a
new rest path (`flow:rest`, never inside the emit), on `visibilitychange`, on `pagehide` (`"closed"`), on a `pageshow`
from the back/forward cache, and when the renderer stops (`"closed"`, from the record's own state only: its numbers are
those of the last write, at most 2 s old). The frames per
second are measured on the page clock. An inert renderer (no document, no mount) and a page without `localStorage`
start no trail. A frame only adds to two counters: nothing is read, written or made in it
(`__tests__/perf/trail.perf.ts`). A storage that refuses a write keeps nothing; the run goes on.

At the next start a record that is not `"closed"` is a run cut short: `"visible"` is logged as
`ctx.log.warn("renderer:run-cut-short", record)` (killed in play), `"hidden"` as `ctx.log.info` with the same name
(reclaimed in the background, or swiped away), and the record is kept in `moku-game:cut-runs`, the newest ten.

## Events

| Event | Payload | When |
|---|---|---|
| `renderer:device-lost` | `{ kind, reason, lossId? }` | `lossId`, always set by the engine, is the key of the loss its kept record carries. The GPU device or the WebGL context went away. Rare; the restore is visible as `lifecycle:changed` with `reason: "device-lost"`, `action: "pop"`. |
| `renderer:warm-progress` | `{ done, total }` | The pipeline warm-up moved: at most once a drawn frame, when a number changed; never with `warm: 0`. A failed or abandoned run sends `done === total`; a restore sends the new run's numbers. See "Pipeline warm-up". |

## Lifecycle

- **onStart** `startRenderer` resolves the mount, loads Pixi, in a dev build swaps in the
  draw-counting classes, in every build the bitmap text and render-group pipes, the filter system and the lazy canvas
  pass's render target and pipeline systems, creates the
  application and appends the canvas; then, in the `onReady` callback, `viewport` creates the two safe-area probes, the
  two resize observers and the `moku-native:insets` listener, `sync` creates the root, the world hooks and the `renderer.sync` system, and the
  `render` frame callback is registered, and the warm-up queues its probes; with `shots` set the texture provider goes in
  once and the pipelines compile (again after every rebuilt restore); in an agent build the monitor then attaches (and again
  after every restore). Inert without a document or without a mount: nothing is created and nothing
  is registered.
- **onStop** `({ config, state }) => stopRenderer({ config, state })` answers a waiting capture
  with `undefined` and forgets the frame counters, destroys the kept pictures and the shots and removes the shots'
  provider, then runs the cleanups of `sync`,
  `viewport` and `host` in that order, destroys the pooled objects and the application
  (`{ removeView: true }`, `{ children: true, texture: false }`), swaps Pixi's own draw classes
  back, removes the two safe-area probes and the unsupported element and clears every map, the filter slots too, and
  drops the look of a scene being left and frees its objects. It runs before `world` stops, so the world hooks are
  removed while `world` is alive. Textures are left to `assets`; a `Display` object is detached,
  never destroyed. The pool trim starts over and its listeners go, and both `viewport.size()`
  objects are dropped; Pixi's texture pool itself is left alone, since it is module-global and
  another app on the page may be drawing.

## Doors

`inspect.ts` holds two sources of the editor's read door, `@moku-labs/game/inspect`, safe in a
production build. Both are read again every frame (`changes: "frame"`).

| Key in `sources` | id | Input | Reads |
|---|---|---|---|
| `render` | `game.render` | none | `stats()`: `renderPasses` and `drawn` always, `drawCalls` in a dev build |
| `at` | `game.at` | `{ x: "number", y: "number" }`, page CSS px in client coordinates | What lies under the point, topmost first: `viewport.toReference(x, y)`, then `sync.hitAll`, each entity named `{ entity, owner, key, layer }` (`Under`): `world.ecs.ownerOf`, `world.projection.keyOf`, and `Layer.name` of its own `Layer` (`undefined` for a `Parent` child). An entity that despawned this frame is left out. `[]` while inert |

`control.ts` holds two commands of the editor's write door, `@moku-labs/game/control`, dev builds
only. Each logs a `moku:dev` debug entry; the one of `game.capture` lists the option names given.

| Key in `commands` | id | Input | Effect | Does |
|---|---|---|---|---|
| `capture` | `game.capture` | `{ legend: "boolean?", layers: "json?", sheet: "json?", diff: "json?" }` | read | `capture(options)`: `{ png, legend? }` of the canvas after the next drawn frame. `undefined` while inert |
| `debug` | `game.debug` | `{ nineSlice: "boolean?", verifyFrames: "boolean?", kept: "boolean?", overdraw: "boolean?" }` | cosmetic | `sync.debug.nineSlice(on)`, `sync.debug.verifyFrames(on)`, `sync.debug.kept(on)`, `sync.debug.overdraw(on)`, each field given; `{ kept: false }` alone is the editor's A/B switch, `{ overdraw: true }` Mission control's heat map. Answers `sync.debug.state()` |

`game.capture` checks the shapes, `renderer.capture()` the values: `layers` must be a JSON array of
strings, `sheet` an object of two numbers `{ frames, everyMs }`, `diff` a bookmark (`readBookmark`
of `flow/json.ts`); a wrong shape throws `[game] game.capture: sheet has the wrong shape.` with what
to pass, before anything runs, and so does `diff` with `sheet`. `legend`, `layers` and `sheet` go to
`renderer.capture()` as they are.

`diff` is the one option the command runs itself, because it needs `flow`. While the renderer is
inert it answers `undefined` and touches nothing. Otherwise: the graph must wait at a gate with no
effect pending, else `[game] game.capture diff needs the game at rest.`; the command journals
itself, `recordCheat(app, "game.capture", { diff }, frame)` of `flow/doors/session.ts`, so
`tainted` turns true; it takes `flow.bookmark()`, restores `diff` and waits on drawn frames until the
graph rests at a gate again (at most 600, else `[game] game.capture diff: the bookmark did not come
to rest in 600 frames.`), then two drawn frames more; while the clock is paused, each frame it waits
on is a `time.step(1000 / 60)` of its own, as `game.step` does; takes `capture({ layers })`; restores where it
started and waits the same way, also when something failed; and answers
`capture({ layers, legend, against })` with the first picture as `against`. Every restore reconciles
in direct mode, so motions in flight when the command started are finished afterwards.

## Dependencies

`time` for `onFrame("input")` and `onFrame("render")`, `isPaused()` (a capture on a paused
clock), and `snapshot()` and `step()` (the frames of a sheet), `lifecycle` for `push`/`pop` of
`"background"` and `"device-lost"` and for the `lifecycle:changed` hook that serves the captures a
pause left waiting, `clock` for `now()`, the time source of the frame counters,
`world` for `ecs.system`, `ecs.onAdded`/`onRemoved`/`changed`/`get`/`query`/`snapshot`, `ecs.mode` (a take of `shots`
keeps to a world that runs live),
`projection.layers`/`keyOf` and, in an agent build, `systemTimes()`, `flow` for the flow path of
the frames in the performance log (`state()`, `edgeTimes()` for the flow edges of every frame, and the
`flow:edge`/`flow:rest` hooks), `time` also
for `frameDrawn()` (every build: the render phase reports a frame Pixi drew, for the adaptive frame
rate) and `rate()` (the header), and for `measure`, `chargeAgent` and the `time:thermal`/`time:rate`
hooks in an agent build. The doors read `world.ecs.ownerOf` and, for `game.capture` with
`diff`, the app's `flow`. Core APIs: `ctx.log`. `pixi.js` is a peer dependency, reached only
through `config.loadPixi`.

## What the unit tests cannot see

The tests run in plain Bun against a fake Pixi module and a fake DOM, so these belong to the e2e
station in a real browser: that `kind()` is `webgpu` in Chrome and `webgl` with
`preference: "webgl"`, that the board is visible and sorted on a screenshot, a real resize and a
device rotation, the safe area on a mobile profile, a real device loss through `device.destroy()`
and `WEBGL_lose_context`, a really hidden tab, the labels in the Pixi DevTools tree, and that the
bundle of a game without `...screen` carries no Pixi import. Also for the e2e station: `stats()` on
a real frame loop (fps near the cap, a real `managedTextures` list), and `capture()` giving a PNG
that shows the board, under WebGPU and WebGL. The unit tests draw the options on a fake 2D canvas;
the real `OffscreenCanvas`, `createImageBitmap` and PNG encode, the badges on the picture, a sheet
and a diff picture, and a `layers` capture that leaves the drawn frame pixel-identical for the
player, belong to the e2e station too. The real `drawCalls` number needs a GPU: it is pinned once
measured on the board screen of the merge game in moku-labs/demos, which has no filter and no
emitter, and `renderPasses` reads 1 there. CI pins only the class names and their metadata.
A shot needs a GPU too: its WGSL, that the canvas texture holds the frame after `render`, the result against the exact
area average and Gaussian, and a real `device.destroy()`: the throwaway page of the design folder drives them in Chrome.
How distance-field text draws needs a GPU too: a 0.5 label measured at 0.5, a 0.55 shadow at 0.55,
a label under a 0.6 parent at 0.6, and the same pixels as the per-label shader drew, in the browser, under
WebGPU and under WebGL. So does the alpha of a parent: the icon of a disabled round button measured
at 0.6 in the browser. The canvas count and `passes.restart` are tested over Pixi's real systems on a stand-in of the
GPU; `canvasPasses` on a real frame loop, and that it matches the passes a device really began, belong to the phone run.
