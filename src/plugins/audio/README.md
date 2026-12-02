# audio

> Standard plugin — sound is never an object a node holds. A sound is a descriptor a node awaits, music is a declaration of the scene, and the volumes are what the player committed. Opt-in: a game composes `[...screen, audio]`.

```ts
// features/orders/deliver.ts — the sound sits on the edge, next to the commit
export const deliver = defineNode({
  scene: "board",
  outcomes: { claimed: type<{ orderId: string }>() },
  run: async ({ fx, out, input }) => {
    fx(sfx("orders.complete")); // resolves when the sound STARTED, not when it ended
    await fx(popup(RewardPopup, { reward }));

    return out.claimed({ orderId: input.orderId });
  }
});

// features/board/view/scene.ts — music is declared, never started by a call
export const boardScene = defineScene("board", { bundle: "board", music: "board.theme", layers: {}, projections: [] });

// web/main.ts — the buses follow the committed player
// `volumes` comes from the game's `defineGame` kit, so `player` is the game's Player.
createApp({
  plugins: [...screen, audio, settingsFeature],
  pluginConfigs: { audio: { volumes: volumes(player => player.settings.audio) } }
});
```

## The four effect kinds

| Kind | Built by | Behaviour |
|---|---|---|
| `sfx` | `anim`'s `sfx(key, { bus?, id?, fadeMs?, loop? })` | A new `AudioBufferSourceNode` per play into its bus. Two plays in one frame are heard twice. The promise resolves when `start()` was called; the handler's `signal` is ignored, because a sound that began plays to its end. With `id` the sound is named (see Named sounds): it plays through a gain of its own, and it fades out the sound that had its `id`, over `fadeMs`, else `sfxFadeMs`. With `id` and `loop: true` it loops until it is stopped or its scene leaves (see Loops). Without `id` nothing of that happens |
| `stopSfx` | `anim`'s `stopSfx(id, { fadeMs? })` | Fades out and ends the sound named `id`, over `fadeMs`, else `sfxFadeMs`. A sound with that `id` still decoding never starts, one waiting for the unlock is dropped. An `id` nothing plays under changes nothing |
| `music` | `music(key \| null, { fadeMs? })` of this plugin | One looping track on its own gain into the `music` bus: a buffer source at `music: "decode"`, an `<audio>` element at `music: "stream"`. The same key does nothing, a new key cross-fades, `null` fades out. A key still on its way counts as the same key; any other request replaces it, and the replaced switch starts nothing |
| `cue` | `cue(key)` of this plugin | Decodes the track ahead and plays nothing, so a later `music(key)` starts with no decode wait. Resolves when the decode did. Works on a locked context; headless, in a fast walk and for a track that will stream it resolves at once and decodes nothing. Writes no journal entry. See Cue a track |

All four handlers are registered with `{ runInFast: false }`: a fast walk never waits for a sound. A game without `audio` has no handler for any of the kinds, and `flow` resolves the effect with `undefined` at once — so the same node code runs in a game that carries no audio at all. A handler serves an awaited effect, `fx.start`, an animation step (`AnimPlayer` hands its steps to `fx.dispatch`) and a released hint (`fx.emit(hint("stopSfx", { id }))`) alike.

## Cue a track

A track decodes on its first `music`, and a long one takes a moment. `cue(key)` moves that wait
earlier: a node that knows the track is coming starts the decode while something else shows.

```ts
// features/splash/show.ts — the logo shows while the theme decodes
fx.start(cue("splash.theme")); // decodes ahead, plays nothing

// features/splash/enter-menu.ts — the next node: no decode wait
fx.start(music("splash.theme"));
```

- **Same cache as `music`.** `cue` fills the decode cache that `music` reads, so the track decodes
  once. A `music` that finds the buffer there starts at once.
- **Locked context.** The decode needs no unlock: a cue before the first gesture decodes, and the
  first `music` after it starts with no wait. A cue is not a sound, so it is not remembered, queued
  or written to the journal.
- **Nothing to decode.** Headless, in a fast walk (`runInFast: false`), and at `music: "stream"`
  with a media element (the track will stream, not decode) the effect resolves at once.
- **Missing file.** One warning per key, like every sound; the effect resolves.

## Named sounds

A sound that has to end before its end — the narrator's line, a looped hum — gets an `id`. The next
sound with that `id` replaces it with a fade, and `stopSfx` or `app.audio.stop` ends it.

```ts
// features/story/lines.ts — one narrator: a new line fades the old one out over 150 ms
const lineSound = (key: AssetKey) => sfx(key, { id: "voice", fadeMs: 150 });

// a node: the player skipped the scene, the narrator stops over 200 ms
fx.start(stopSfx("voice", { fadeMs: 200 }));

// a test: cut the line at once
app.audio.stop("voice", { fadeMs: 0 });
```

- The fade is the gain ramp the music uses, on the context clock: the gain of the sound goes to 0
  over the fade and its source stops at the end of it. A sound replaced or stopped while its file
  still decodes never starts, as a replaced music switch.
- While the unlock resumes the context, one sound per `id` waits (the latest), next to one per key for
  the sounds without one; a stop of the `id` drops the waiting one.
- A scene change and a restore leave named sounds alone: a line plays on into the next scene until a
  sound with its `id` or a stop ends it. A loop is the one exception (below). `onStop` stops every
  named sound at once.
- Cost: one `GainNode` per named sound, made when it starts and disconnected when it ends or its fade
  is over; nothing per frame. A sound without an `id` costs what it cost before.

### Loops

A named sound with `loop: true` is an ambient bed under the scene's music: rain, a hum, a crowd. It
loops without a seam until a stop, a sound with its `id`, the leave of its scene or `onStop` ends it.
`loop` needs an `id`: `sfx(key, { loop: true })` without one does not compile, since nothing could stop it.

```ts
// The ward: a node on entering the scene
fx.start(sfx("room-rain", { id: "rain", loop: true, fadeMs: 800 }));

// A panorama inside the memory scene, and its leave
fx.start(sfx("rain-car", { id: "rain", loop: true, fadeMs: 600 }));
fx.start(stopSfx("rain", { fadeMs: 600 }));

// Leaving the scene: the loop fades out by itself
```

- **Fade-in.** A loop starts at gain 0 and rises to 1 over its `fadeMs`, else `sfxFadeMs`; the sound
  it replaces under its `id` fades out over the same time. A sound that plays once still starts at 1.
- **The same loop again.** A request for the loop that already holds its `id` with the same key,
  playing, decoding or waiting for the unlock, changes nothing: no restart, no second source, no
  journal entry, and the loop keeps the scene it belongs to. Another key under the `id` cross-fades;
  a sound that plays once under the `id` replaces the loop and forgets it.
- **Scene leave.** On `scenes:changed` every loop asked for while the scene that leaves was mounted
  fades out over `musicFadeMs` and frees its `id`. A loop fired by the first node of a scene belongs
  to that scene: `scenes` mounts the scene before the node's body runs. A loop asked for before any
  scene belongs to none and only a stop ends it.
- **Unlock.** A loop asked for while the context is locked is remembered, not queued, whether a
  gesture is resuming it or not, and starts once the context runs. It drops a sound that plays once
  waiting for the unlock under its `id`: the latest request for an `id` wins. A stop of its `id`
  forgets it.
- **iOS renewal.** The renewal drops every sound in flight, the loops too, and keeps them
  remembered: the unlock of the new context starts each again at its bus, like the scene's music. A
  loop asked for while the old context closes starts there too. A stopped loop does not come back.
- **Bus.** `"sfx"` by default; `bus: "music"` puts the bed under the music slider and mute.
- **Pause.** Like decoded music: the buses are held at zero and the loop runs on silent, the same source.
- **Fast mode.** The `sfx` handler does not run in a fast walk, so a walk starts no loop and remembers none.
- **Stream mode.** A loop always decodes into a looping `AudioBufferSourceNode`, so its seam is
  gapless at `music: "stream"` too.
- **Missing file.** One warning, like every named sound; the loop is forgotten, so no unlock tries it again.
- **Memory.** A loop's buffer stays decoded while it plays (its source holds it), and in the cache
  until its bundle unloads, as every sound's. An 8 s stereo bed at 48 kHz is
  8 × 48 000 × 2 channels × 4 bytes ≈ 3 MB decoded (a calculation, not a measurement): keep beds short.

## Volumes come from the player, not from a call

The settings node commits `player.settings.audio`; on every `model:committed` this plugin reads `config.volumes(player)` and applies the buses it names. There is no intent plumbing and no `audio` in a node's context: what the player chose is saved with the player, and a reload applies it before the first scene.

The kit of `defineGame` hands `volumes`, which types the player the callback reads, so a game needs
no cast. At run time it returns the callback as it is (`Audio.VolumesFor<Player>`):

```ts
// index.ts of a game: `volumes` comes from the kit, `player` is the game's Player.
pluginConfigs: { audio: { volumes: volumes(player => ({ music: player.settings.music, sfx: player.settings.sfx })) } }
```

`setVolume`, `volume`, `mute`, `muted` and `stop` stay for tests and dev tools. `muted(bus)` answers the stored flag; a pause does not change it. With `volumes` configured, the next commit overwrites what `setVolume` set.

## Config

| Key | Default | Meaning |
|---|---|---|
| `buses` | `{ master: 1, music: 0.6, sfx: 1 }` | Start gain of each bus, 0..1 |
| `musicFadeMs` | `600` | Cross-fade of a music switch, in real milliseconds |
| `sfxFadeMs` | `120` | Fade of a named sound, in real milliseconds: when a sound with its `id` replaces it, or a stop ends it, and neither names `fadeMs` |
| `volumes` | `undefined` | Reads the player's choice from the committed player. Absent: the buses stay at `buses` |
| `context` | `undefined` | Context factory, the test seam. Absent: `new AudioContext()` where the global exists. Called again by the iOS renewal: return a new context each call |
| `journal` | `0` | How many started sounds `journal()` keeps. `0`: off |
| `music` | `"decode"` | How music plays: `"decode"` (one buffer per track, gapless) or `"stream"` (a media element, far less memory, a gap at every loop). See Memory |
| `session` | `"ambient"` | What the page asks iOS for: `"ambient"`, `"playback"` or `"auto"`. See The audio session |

## The graph and the clock

`master` goes into `context.destination`, `music` and `sfx` into `master`, a music track has its own gain into `music`, and a named sound its own gain into its bus. Every change is `gain.setValueAtTime(current, now)` then `gain.linearRampToValueAtTime(target, now + seconds)` on the **context** clock, never on `time`: a paused game must not freeze a fade-out, and a fade is not game state. The one edge to `time` is the stamp of the journal.

## The journal

With `journal` above 0 every sound that started is kept in a ring of that size: each `sfx` play and each music track that began, as `{ key, bus, kind, at }`, where `at` is `app.time.snapshot().elapsed`. A named sound adds its `id`; every other entry has no `id` key at all. A loop adds `loop: true` and has one entry, written when it really starts (at the unlock for a loop asked for before it); the start again after an iOS renewal adds none. A sound dropped before the unlock, a missing file and a switch to the track that already plays leave no entry. `app.audio.journal()` returns the list itself, oldest first: it is frozen, and every new sound replaces it with a new frozen list, so a list read earlier never changes. `onStop` resets it to a frozen empty list. Tests and the dev page set `journal: 200`.

```ts
app.audio.journal();
// [{ key: "orders.complete", bus: "sfx", kind: "sfx", at: 1600 },
//  { key: "story.line1", bus: "sfx", kind: "sfx", id: "voice", at: 2400 }]
```

## The unlock

A browser starts a context suspended and lets it run after a user gesture. Some shells ask for no gesture, such as a native webview with the requirement switched off. `onStart` serves both: it asks the context to run at once, and it waits for a gesture where the answer is no. `unlocked()` turns true only when the context really reached `"running"`.

**The start attempt.** `onStart` reads the state of the new context.

- `"running"`: the context is unlocked at once. No listener is installed. Chrome 148 creates the context this way when it asks for no gesture.
- Any other state: the two listeners are installed, then `resume()` is called once.
  - The promise fulfils and the context runs: the listeners are removed and `unlocked()` is true with no touch. Music a scene declared in the meantime starts.
  - The promise stays pending: nothing happens. Chrome 148 does this where it wants a gesture. The listeners wait.
  - The promise rejects, or fulfils on a context that does not run: nothing happens and nothing is logged. The listeners wait.

A sound fired while the start attempt is pending is dropped, not queued: that promise may never settle. The attempt needs no `window`, so a context given through `config.context` in a runtime without a DOM unlocks the same way. An attempt that fulfils after `onStop` changes nothing.

**The gesture.** `onStart` puts one `pointerdown` and one `touchend` listener on `window` (`once`, `passive`); the first of them removes both and resumes the context. A refused resume warns once and puts the listeners back, so the next gesture tries again. The listeners sit on `window`, not on the canvas: the gesture may as well be a button of the game's loading page, which `input` never sees. Music a scene declared while the context was locked is remembered and started by that first gesture. When the same tap also enters a scene with the same track, the track starts once: the second request finds the first still decoding and does nothing. A sound effect requested while that resume is still pending — the click of the very button that unlocks the context — is queued, one per key, and played as soon as the context runs; a refused resume drops the queue.

A gesture and the start attempt that settle together start the music once: the second request finds the track on its way and does nothing.

## Pause and iOS

`lifecycle:changed` holds every bus at zero on a push and puts the stored volumes back on a pop — a bus muted by `mute` stays muted. When the pause ends and the context is `"suspended"` or `"interrupted"` (Safari, after a call, a screenshot, Control Center or the lock screen), it is resumed, and the unlock listeners go on before that resume: WebKit holds it pending for as long as iOS keeps the audio session away. They come off only once the context runs, so every touch until then tries again. A touch whose own resume hangs puts them back the same way.

**The renewal after the background (iOS).** With `ambient`, a short trip to the background leaves WebKit silent for good: iOS deactivates the session, WebKit drops iOS's end of the interruption as spurious and keeps a stale "active" flag, so it never asks iOS again. A new context alone does not help; a closed last context does. So on the pop of the `"background"` reason the plugin renews its context: `navigator.audioSession.type = "auto"`, the old context closed, `session` written again, a new context from the same factory (`config.context` is called again: return a new context each call), the graph rebuilt at the same volumes and mutes, the unlock started on it. Decoded buffers are kept (an AudioBuffer is bound to no context); the music the scene wants starts again once the new context runs; sounds in flight are dropped. While the old context closes the plugin is headless for a moment: a sound is dropped and a music switch is remembered.

It runs one second after the return, or at the first touch before that. `visibilitychange` fires about 0.3–0.7 s before iOS makes the app active, and iOS refuses an activation before that with no retry; a touch reaches only an active app. A new push of `"background"` cancels a renewal that waits. It runs only where WebKit has `navigator.audioSession`, the screen takes touches (iOS, iPadOS; not Safari on a Mac) and `session` is not `"playback"`, which iOS keeps active in the background. On a healthy session it costs the sounds in flight and starts the track from its beginning. A factory that hands back the closed context is one warning, and the game stays silent.

At `music: "stream"` the push also pauses the playing element once the gains are at zero, so a backgrounded game burns no decoder and shows no Now Playing card. The pop that ends the pause plays it again; a refused `play()` is one warning per key and the track stays as it is, the next switch replaces it. A track still fading out is left to its timer.

## The audio session

`onStart` writes `session` on `navigator.audioSession.type` first, before the context exists, and `onStop` writes `"auto"` back. Only WebKit has the object (Safari and Tauri iOS); everywhere else nothing happens and nothing is logged. A setter that refuses the type is one `ctx.log.warn`.

| `session` | Other apps (Spotify) | Silent switch |
|---|---|---|
| `"ambient"` | keep playing, mixed | mutes the game |
| `"playback"` | stop | the game plays through it |
| `"auto"` | WebKit picks: Web Audio alone is ambient, an audible element is playback | as picked |

Why it is set at all: WebKit moves a page to the playback category the moment an audible element plays, so streamed music would stop the player's own music and ignore the switch. The default `"ambient"` keeps today's behaviour for both modes. In Tauri iOS it is the only lever that reaches page audio: the app's own `AVAudioSession` does not govern the web view.

## Memory

`assets.audio(key)` gives the undecoded bytes and their MIME type; this plugin decodes once per key with `decodeAudioData` and caches the promise, so two plays in flight decode a single time. `assets:bundle-unloaded` names its keys, and exactly those are evicted. `assets:replaced` (dev hot swap) evicts its keys the same way, so the next play of a swapped sound decodes the new bytes; a sound or a track that is playing is not stopped and keeps the old ones. A missing or undecodable key is one `ctx.log.warn` per key and the effect resolves: a broken sound never stops the graph. Sounds always decode; `music` picks how a music track plays.

At `music: "decode"` only the track that plays stays decoded. A switch to another track, `null`, or a switch that a later request replaced while it decoded, drops the left key's buffer from the cache. The source that fades out keeps its own buffer until it stops. A switch back decodes the track again while the current one plays on, so the switch waits for that decode before the cross-fade starts. A track `cue` decoded ahead is held too, until its bundle unloads or a switch replaces it, whether it ever plays or not: cue only what will play soon (a 60 s stereo track at 48 kHz is about 22 MB, a calculation, not a measurement). On an A26 a 60 s stereo track is about 22 MB decoded, and a game that switches between three such tracks keeps about 22 MB instead of about 57 (F198).

| | `music: "decode"` (default) | `music: "stream"` |
|---|---|---|
| What plays | one `AudioBufferSourceNode`, `loop = true` | one `<audio>` element on a `blob:` URL of the bytes, through `createMediaElementSource` into the track gain |
| Memory per 150 s track at 48 kHz | about 58 MB decoded for the track that plays, plus about 60 MB once for the first | about 12 MB |
| Cross-fade | two decoded buffers | two elements, about +6 MB |
| Loop | gapless | a gap at every loop: 5 to 49 ms in Chromium, about 0.4 s in WebKit |
| iOS silent switch under `session: "auto"` | respects it | ignores it; the default `"ambient"` makes it respect it |
| Formats | every format the browser decodes | MP3 or AAC (`.mp3`, `.m4a`) only: WebM Opus is silent through a media element in WebKit (bug 276813) |

A game with a tight loop keeps `"decode"`; a game with a three-minute track takes `"stream"` and a track that tolerates a seam. A runtime with WebAudio but no `Audio` constructor plays the track by the decode path and warns once per key.

At `"stream"` every level goes through the track gain, never `element.volume`, which iOS ignores. The fades start when `play()` fulfilled; a refused `play()` (autoplay policy, decoder error) is one warning per key, the old track plays on, and the key is tried again on the next switch. An element has no `stop(when)` on the context clock, so a fading track is freed by a timer when its fade ends: paused, disconnected, unloaded and its URL revoked. A playing streamed track survives `assets:bundle-unloaded`: the Blob copied the bytes, and its URL is revoked when the track is freed, not at unload.

## Headless

Without a context (plain Bun, no `AudioContext`) no element and no URL is ever made, and the four handlers are still registered, so every `await fx(sfx(…))`, `await fx(stopSfx(…))` and `await fx(cue(…))` resolves at once. Every member keeps its state and does nothing: `setVolume` stores, `volume` reads it back, `mute` stores the flag, `muted` reads it back, `stop` does nothing, `unlocked()` is `false`. The hooks write state only — `model:committed` still updates the stored volumes, and the scene's music key is still remembered.

## Doors

`inspect.ts` holds `game.sounds` (key `sounds` in `sources`) of the editor's read door,
`@moku-labs/game/inspect`, safe in a production build. Input `{ last: "number?" }`: it reads
`journal()`, all of it or the last `last` entries, and is read again every frame
(`changes: "frame"`). Empty unless `journal` is above 0.
Without `audioPlugin` in the app it throws `[game] The source game.sounds needs audioPlugin.`

`inspect.ts` also holds `game.audioMuted` (key `audioMuted` in `sources`). No input, read every
frame: it answers `muted("master")`. Without `audioPlugin` it throws
`[game] The source game.audioMuted needs audioPlugin.`

`control.ts` holds `game.mute` (key `mute` in `commands`) of the editor's control door,
`@moku-labs/game/control`, dev builds only. Input `{ muted: "boolean" }`, effect `cosmetic`: it
calls `mute("master", muted)`, so music and sfx both go silent and the stored volumes stay. Value:
`muted("master")` after the write. Without `audioPlugin` it throws
`[game] The command game.mute needs audioPlugin.`

## Events

None. `audio` answers descriptors and hooks; nothing above it needs to know that a sound played.
