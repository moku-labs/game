# save

> Standard plugin — the save as a whole: `reset` starts the game over on a new player, with a fresh seed and a fresh id, on every platform, with no cloud.

Every app has it, headless and screen: it is one of the default plugins of `createCore`, after `flow`.
The first slice of cloud save (E15). Later slices add the cloud, the reset mark and the merge to
this plugin.

## API

| Method | Behaviour |
|---|---|
| `reset(input?: { player?: (id: string) => Json }): Promise<"handed" \| "waiting">` | Starts the game over on a new player. Before `flow.run()`, or after `app.stop()` finished, it rejects with `save.reset() needs a running game` and builds nothing. While another reset runs it rejects at once with `save.reset() is already running` and builds nothing. Otherwise: `model.store.fresh(input)` builds the trees of a new player (the player of `input.player(id)`, else the game's `player`; a fresh seed and id; the initial session), and `flow.restore` enters the start of the main flow with them. The running node is aborted with reason `"restore"` and nothing it wrote commits, also what it writes after an effect whose handler called `reset`. The loop hands the whole new document to the provider as it enters; a transit start plays to its first gate or rest point first. When the loop ended instead of entering, by a stop or a fatal error during the reset or before it (a provider that threw on the new document too), it rejects with `save.reset() did not finish` and emits nothing; the new player was built by then. Then `model.store.flush()`, `save:replaced { cause: "reset" }`, and the answer `"handed"`. This slice has no cloud: the answer is always `"handed"`; `"waiting"` is for a cloud save that waits for the network. |

```ts
// A game plugin, depends: [savePlugin]. The effect handler of the «Reset progress» popup keeps
// the music switch and starts over.
const answer = await ctx.require(savePlugin).reset({
  player: id => ({ ...startingPlayer, music: current.music, analyticsId: id })
}); // "handed"
```

`reset` does not preload the bundles the mounted scene names for the new state, as the dev door
`game.saveImport` does: a mounted scene that draws player data from bundles it never loaded could
draw one frame without them, until the start node's own scene stage. A settings screen that shows
settings only is not affected.

Whether the loop entered the start is what `flow.restore` answers: `true` when the loop entered
it, `false` when the loop ended first. Not a `flow:rest`: an edge committed before the reset (a
purchase whose barrier waits for the disk) still arrives at its own rest point and announces it.
Not `flow.state().running` either: that stays true until the stop of the app has finished, after the
loop already ended. The loop enters the start only after the provider took the new document, so a
provider that throws on it ends the loop and the reset rejects, with the old save still in the
provider.

## The new player's seed and id

| Where | Seed | Id |
|---|---|---|
| Headless, tests, `?player=` scenario pages, the visual leg | 42, or the game's or the seam's number | `00000000-0000-4000-8000-` + the seed in 8 hex digits + the count of new players this app made in 4 (`…-0000002a0000`, then `…-0000002a0001`) |
| The real page (`startPage` passes `seed: "from-save"`) | drawn from `crypto.getRandomValues`, or the game's pinned seed | a random UUID v4 from `crypto.getRandomValues` (model `ids: "random"`) |

A game that pins `seed` in `defineGameApp` keeps the seed everywhere, but not the id: on the real
page every install still gets a random one. `crypto.randomUUID` is never used:
it is missing outside a secure context, and the dev page on a phone over the LAN is plain http.

A game passes `player` to `defineGameApp` as an object, or as `id => player` to put the id into
the player (an analytics id, a support code). A stored save never calls the function.

## Configuration

None.

## Events

| Event | Payload | Emitted when |
|---|---|---|
| `save:replaced` | `{ cause: "reset" }` | after a reset entered the start and the store flushed |

No engine plugin listens to it: it is a notification for a game plugin with `depends: [savePlugin]`.

## Hooks

None.

## Dependencies

`depends: [modelPlugin, flowPlugin]`: `model.store.fresh`, `flush`, `schemaVersion`; `flow.state`,
`describe`, `restore`. The pure `graphHash` comes from `flow/runner/registry`.

## Testing

`__tests__/unit/api.test.ts` covers the refusal before `flow.run()`. `__tests__/types/save.test-d.ts`
pins the answer type and rejects a wrong `player` argument (`tsc --noEmit` runs it). `__tests__/integration/save.test.ts`
resets the mini game headless: a played save replaced and handed over, the argument's player, a stop
before the start was entered, a second reset while the first runs, a provider that throws on the new
document, a reset after a fatal loop error, a reset from the effect handler of a transit node
that waits, and a reset while a purchase's durable write is held (then a stop, or a provider that
throws on the new document): the edge's own rest point does not count as the start.
