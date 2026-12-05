import { expectTypeOf } from "vitest";
import { createApp } from "../../../../index";
import type { Json } from "../../../model/types";
import type { Events, ResetAnswer, ResetInput } from "../../types";

// ---------------------------------------------------------------------------
// Type-level only. This file is not collected by vitest: `tsc --noEmit` is the
// runner, and every `@ts-expect-error` below fails the build when it stops
// being an error.
// ---------------------------------------------------------------------------

const app = createApp();

// Bug caught: `reset` widens to `Promise<string>` or `Promise<any>`, and a game's `switch` over the
// answer stops being checked for `"handed"` and `"waiting"`.
expectTypeOf(app.save.reset()).toEqualTypeOf<Promise<"handed" | "waiting">>();
expectTypeOf<ResetAnswer>().toEqualTypeOf<"handed" | "waiting">();

// Bug caught: the event payload loses its literal cause, and a handler cannot narrow on it.
expectTypeOf<Events["save:replaced"]>().toEqualTypeOf<{ cause: "reset" }>();

// Bug caught: the input gets a required `player`, and `reset({})` stops compiling.
expectTypeOf<ResetInput>().toEqualTypeOf<{ player?: (id: string) => Json }>();

// @ts-expect-error — the builder takes the new player's id, a string: a number id is a wrong call.
app.save.reset({ player: (id: number) => ({ id }) });

// @ts-expect-error — `player` is a builder function, not the player itself.
app.save.reset({ player: {} });
