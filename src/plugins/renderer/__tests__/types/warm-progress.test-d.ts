import { expectTypeOf } from "vitest";
import { createPlugin } from "../../../../config";
import { rendererPlugin } from "../../index";
import type { Events } from "../../types";

// ---------------------------------------------------------------------------
// Type-level only: what a game can get wrong about `renderer:warm-progress`
// (F258). `tsc --noEmit` is the runner.
// ---------------------------------------------------------------------------

expectTypeOf<Events["renderer:warm-progress"]>().toEqualTypeOf<{ done: number; total: number }>();

// A game's loading bar hears the two numbers.
createPlugin("splashBar", {
  depends: [rendererPlugin],
  createState: () => ({ share: 0 }),
  hooks: ctx => ({
    "renderer:warm-progress": ({ done, total }) => {
      ctx.state.share = total === 0 ? 1 : done / total;
    }
  })
});

createPlugin("wrongBar", {
  depends: [rendererPlugin],
  // @ts-expect-error — the payload carries `done` and `total`, no `share`
  hooks: () => ({
    "renderer:warm-progress": ({ share }: { share: number }) => share
  })
});
