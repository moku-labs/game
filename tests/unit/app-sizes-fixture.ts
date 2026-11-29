/**
 * @file The fixture game of `moku-game sizes`: a manifest as the scan answers it and two
 * `describe.json` baselines, each view built to meet one rule of R10 (the world scale up the Parent
 * chain, one-axis sprites, the three fits, a nine-slice, the skipped views, the ui tree).
 */
import type { Manifest, ManifestFile } from "../../src/plugins/assets/types";

/** A view of the fixture: its projection, key and components, as `describe.json` keeps them. */
type View = {
  projection: string;
  key: string;
  components: Record<string, unknown>;
};

/** The projection every view of the fixture belongs to. */
const PROJECTION = "play.screen";

/**
 * A texture entry of the dev manifest.
 *
 * @param key - The asset key.
 * @param file - The path under the scan root.
 * @param width - The source width.
 * @param height - The source height.
 * @returns The entry.
 */
function texture(key: string, file: string, width: number, height: number): ManifestFile {
  return { key, path: file, width, height, mb: 0 };
}

/**
 * A sound entry of the dev manifest: no size, so `sizes` never reads it as a picture.
 *
 * @param key - The asset key.
 * @param file - The path under the scan root.
 * @returns The entry.
 */
function audio(key: string, file: string): ManifestFile {
  return { key, path: file, kind: "audio", width: 0, height: 0, mb: 0.1 };
}

/**
 * A `Sprite` component with the defaults of the component.
 *
 * @param key - The asset key.
 * @param change - The fields to set.
 * @returns The component.
 */
function sprite(key: string, change: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    texture: key,
    tint: 16_777_215,
    alpha: 1,
    anchor: { x: 0, y: 0 },
    width: 0,
    height: 0,
    fit: "fill",
    ...change
  };
}

/**
 * A `NineSlice` component.
 *
 * @param key - The asset key.
 * @returns The component.
 */
function nine(key: string): Record<string, unknown> {
  return {
    texture: key,
    width: 100,
    height: 100,
    alpha: 1,
    tint: 16_777_215,
    debug: false,
    clip: false
  };
}

/**
 * A `Transform` component.
 *
 * @param scale - The uniform scale.
 * @param change - The fields to set over it.
 * @returns The component.
 */
function transform(scale: number, change: Record<string, unknown> = {}): Record<string, unknown> {
  return { x: 0, y: 0, rotation: 0, scale, pivot: { x: 0, y: 0 }, ...change };
}

/**
 * The address of a view of the fixture, as a `Parent` component keeps it.
 *
 * @param key - The key of the parent.
 * @returns The address.
 */
function under(key: string): Record<string, unknown> {
  return { projection: PROJECTION, key };
}

/**
 * One view of the fixture.
 *
 * @param key - The key of the view.
 * @param components - Its components.
 * @returns The view.
 */
function view(key: string, components: Record<string, unknown>): View {
  return { projection: PROJECTION, key, components };
}

/**
 * The text of a `describe.json`.
 *
 * @param views - The views of the checkpoint.
 * @param uiChildren - The children of the ui root.
 * @returns The file text.
 */
function describeText(views: readonly View[], uiChildren: readonly unknown[]): string {
  const state = { active: false, hover: false };
  const ui = {
    key: "playScreen",
    type: "stack",
    rect: { x: 0, y: 0, w: 1080, h: 1440 },
    style: {},
    state,
    children: uiChildren
  };

  return `${JSON.stringify({ ui, views }, undefined, 2)}\n`;
}

/** The manifest the scan answers for the fixture game, no file of it on disk. */
export const FIXTURE_MANIFEST: Manifest = {
  version: 1,
  bundles: {
    board: {
      feature: "board",
      tier: "scene",
      mb: 0,
      files: [
        texture("board.echo", "features/board/assets/items/echo.png", 200, 100),
        texture("board.nested", "features/board/assets/items/nested.png", 100, 100),
        texture("board.half", "features/board/assets/items/half.png", 101, 50),
        texture("board.wide", "features/board/assets/items/wide.png", 80, 40),
        texture("board.loose", "features/board/assets/items/loose.png", 64, 64),
        texture("board.axis", "features/board/assets/items/axis.png", 200, 100),
        texture("board.fill", "features/board/assets/items/fill.png", 100, 50),
        texture("board.contain", "features/board/assets/items/contain.png", 100, 50),
        texture("board.cover", "features/board/assets/items/cover.png", 100, 50),
        texture("board.panel", "features/board/assets/panels/panel.png", 256, 128),
        texture("board.ribbon", "features/board/assets/panels/ribbon.png", 300, 60),
        texture("board.frame", "features/board/assets/panels/frame.png", 64, 64),
        texture("board.hidden", "features/board/assets/items/hidden.png", 50, 50),
        texture("board.flat", "features/board/assets/items/flat.png", 50, 50),
        texture("board.tiny", "features/board/assets/items/tiny.png", 50, 50),
        texture("board.icon", "features/board/assets/items/icon.png", 64, 64),
        texture("board.never", "features/board/assets/items/never.png", 50, 50),
        audio("board.tick", "features/board/assets/tick.mp3")
      ]
    },
    "board.family.echo": {
      feature: "echo",
      parent: "family",
      dir: "features/family/echo",
      tier: "lazy",
      mb: 0,
      files: [texture("echo.dull", "features/family/echo/assets/items/dull.png", 50, 50)]
    },
    sounds: {
      feature: "sounds",
      tier: "core",
      mb: 0,
      files: [audio("sounds.chime", "features/sounds/assets/chime.mp3")]
    }
  }
};

/** The `describe.json` of `play/rest`: one view per rule of R10. */
const REST = describeText(
  [
    view("echo", { Sprite: sprite("board.echo"), Transform: transform(0.5) }),
    view("root", { Transform: transform(3) }),
    view("group", { Transform: transform(2), Parent: under("root") }),
    view("nested", {
      Sprite: sprite("board.nested"),
      Transform: transform(1),
      Parent: under("group")
    }),
    view("half", { Sprite: sprite("board.half"), Transform: transform(0.5) }),
    view("wide", { Sprite: sprite("board.wide"), Transform: transform(1, { scaleX: 1.25 }) }),
    view("loose", { Sprite: sprite("board.loose"), Transform: transform(2), Parent: {} }),
    view("axis", { Sprite: sprite("board.axis", { width: 400 }), Transform: transform(1) }),
    view("fill", {
      Sprite: sprite("board.fill", { width: 100, height: 200, fit: "fill" }),
      Transform: transform(1)
    }),
    view("contain", {
      Sprite: sprite("board.contain", { width: 100, height: 200, fit: "contain" }),
      Transform: transform(1)
    }),
    view("cover", {
      Sprite: sprite("board.cover", { width: 100, height: 200, fit: "cover" }),
      Transform: transform(1)
    }),
    view("panel", { NineSlice: nine("board.panel"), Transform: transform(0.5) }),
    view("ribbon", { NineSlice: nine("board.ribbon"), Transform: transform(0.3) }),
    view("frame", { NineSlice: nine("board.frame"), Transform: transform(4) }),
    view("hidden", { Sprite: sprite("board.hidden", { alpha: 0 }), Transform: transform(1) }),
    view("tiny", { Sprite: sprite("board.tiny"), Transform: transform(0.01) }),
    view("flat", { Sprite: sprite("board.flat"), Transform: transform(1, { scaleY: 0.01 }) }),
    view("icon", { Sprite: sprite("board.icon"), Transform: transform(1) }),
    view("ghost", { Sprite: sprite("fx.nowhere"), Transform: transform(9) })
  ],
  [
    {
      key: "picture",
      type: "image",
      rect: { x: 0, y: 0, w: 64, h: 64 },
      style: { image: "board.icon", width: 64 },
      state: {},
      children: []
    }
  ]
);

/** The `describe.json` of `play/late`: the same pictures at other sizes, and a second bundle. */
const LATE = describeText(
  [
    view("echo", { Sprite: sprite("board.echo"), Transform: transform(0.3) }),
    view("panel", { NineSlice: nine("board.panel"), Transform: transform(0.25) }),
    view("panelPicture", { Sprite: sprite("board.panel"), Transform: transform(1) }),
    view("dull", { Sprite: sprite("echo.dull"), Transform: transform(1) })
  ],
  []
);

/** The files of the fixture game's two baselines, by path under the game folder. */
export const FIXTURE_BASELINES: Record<string, string> = {
  "tests/visual/baselines/play/rest/describe.json": REST,
  "tests/visual/baselines/play/late/describe.json": LATE,
  // A checkpoint folder with no describe.json is not a checkpoint.
  "tests/visual/baselines/play/late/screen.webp": "not a describe"
};

/** What `moku-game sizes` prints for the fixture game: two blocks with a blank line between. */
export const FIXTURE_LINES: readonly string[] = [
  "// board — 12 drawn, 1 seen in the ui (no size), 4 never seen",
  "drawn: {",
  '  "items/axis.png": 400,',
  '  "items/contain.png": 100,',
  '  "items/cover.png": 400,',
  '  "items/echo.png": 100,',
  '  "items/fill.png": 200,',
  '  "items/half.png": 51,',
  '  "items/loose.png": 128,',
  '  "items/nested.png": 600,',
  '  "items/wide.png": 100,',
  '  "panels/frame.png": { perUnit: 1 },',
  '  "panels/panel.png": { perUnit: 2 },',
  '  "panels/ribbon.png": { perUnit: 3 }',
  "},",
  "",
  "// board.family.echo — 1 drawn, 0 seen in the ui (no size), 0 never seen",
  "drawn: {",
  '  "items/dull.png": 50',
  "},"
];
