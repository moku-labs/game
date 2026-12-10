# Events

Every event a plugin emits, and how a game listens.

One event is global: `ui:hot-swap`, so `effects` and `assets` can hook it with no `depends` on `ui`. Every other event belongs to a plugin. `time` and `clock` emit nothing.

| Event | Emitted by | Payload | When |
|---|---|---|---|
| `lifecycle:changed` | `lifecycle` | `{ reason: PauseReason; action: "push" \| "pop"; reasons: readonly PauseReason[]; paused: boolean; resumed: boolean }` | The pause stack really changed. `resumed` is true only on the change that emptied the stack |
| `model:committed` | `model` | `{ roots: readonly Root[]; cause: "edge" \| "rollback" \| "restore" \| "load" }` | Committed state changed. `Root` is `"player" \| "session" \| "rng"` |
| `flow:edge` | `flow` | `{ flow: string; node: string; outcome: string; payload: Json; next: string; patches: { doc: Patch[]; session: Patch[] }; index: number; now: number }` | After the commit of an edge |
| `flow:rest` | `flow` | `{ path: string; checkpoint: boolean }` | The graph entered a rest node. Also once when `flow.restore` enters the node of a bookmark, for a transit node too: `path` is then no rest node and `checkpoint` is false |
| `flow:error` | `flow` | `{ path: string; error: unknown; rolledBackTo: string; retry: boolean }` | A node failed and the graph rolled back. The engine also writes it into the log as an `error` entry `flow:error` with `{ path, rolledBackTo, retry, error }` |
| `world:reconciled` | `world` | counts per reconcile | Dev only, behind `reconciledEvent` |
| `time:thermal` | `time` | `ThermalReading` (`{ status, headroom, at, android }`, a missing field `null`) | The native shell's thermal reading (`moku-native:thermal`), on the shell in an agent build or with `adaptive`. Never per frame |
| `time:rate` | `time` | `RateChange` (`{ from, to, reason, mode, displayHz, thermal, window, dwellMs }`) | The loop's frame rate or its mode changed: the adaptive rule, the display, the heat or `setRate`. Never per frame, never at start |
| `renderer:device-lost` | `renderer` | `{ kind, reason, lossId? }` | The GPU device or context was lost; `lifecycle` is pushed |
| `assets:bundle-loaded`, `assets:bundle-unloaded` | `assets` | `{ bundle, tier, mb, reason }`; unloaded adds `keys` | A bundle entered or left memory, with its companions (a sub-feature's strings). The unload `reason` is `"budget"`, `"request"` or `"leave"`: its feature left and its bundle has `release: "leave"` |
| `assets:replaced` | `assets` | `{ bundle: string; keys: readonly string[] }` | Dev only: a hot swap replaced files of one loaded bundle. One event per bundle per swap. `keys` are the asset keys with new bytes: each answers a new texture, font or sound, and the old textures are destroyed. See [Hot swap](./hot-swap.md) |
| `scenes:changed` | `scenes` | `{ from, to, music }` | The scene switched on entering a node |
| `anim:mark` | `anim` | `{ animation, mark }` | A `mark` step was reached, or jumped by `finish()` |
| `anim:started` | `anim` | `{ animation, timeline }` | A timeline started: it is in `anim.timelines()` and `play` has not returned |
| `anim:cancelled` | `anim` | `{ animation, timeline }` | A timeline was cancelled with `handle.cancel()` |
| `anim:finished` | `anim` | `{ animation, timeline, reason }` | A timeline ended or was finished. `reason` is `"ended"` (the tree ran through) or `"finished"` (`finish()`, `finishAll()`, the abort of its node). Never on `cancel()` |
| `i18n:locale-changed` | `i18n` | `{ locale }` | The module of the new locale is loaded, `replace` swapped messages of the current locale or the fallback, or the strings of a bundle arrived for a key shown missing; `text` re-resolves. Never at start |
| `ui:hot-swap` | `ui`, global | `{ file: string; module: Readonly<Record<string, unknown>> }` | Dev only: a saved view module was swapped, `module` is its new exports. `effects` replaces its emitters. For `.moku/assets-stamp.ts` it is only forwarded, with no repaint: `module.default` is the `AssetStamps`, and `assets` replaces the changed files. See [Hot swap](./hot-swap.md) |

`text`, `audio`, `effects` and `platform` emit nothing, and `ui` only the dev `ui:hot-swap`; the `effects` budgets are log warnings.

```ts
import { createPlugin, flowPlugin } from "@moku-labs/game";

export const edgeLog = createPlugin("edgeLog", {
  depends: [flowPlugin],
  hooks: ctx => ({
    "flow:edge": payload => {
      ctx.log.info("edge", { node: payload.node, outcome: payload.outcome });
    }
  })
});
```
