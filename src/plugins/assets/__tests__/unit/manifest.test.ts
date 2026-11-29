import { afterEach, describe, expect, it, vi } from "vitest";
import {
  emptyManifest,
  fileUrl,
  indexKeys,
  keysOfBundles,
  kindOf,
  parseManifest,
  resolveBaseUrl,
  sliceOptionsOf,
  sourceOptionsOf,
  sumMb,
  textureMb,
  textureOptionsOf
} from "../../manifest";
import type { ManifestFile } from "../../types";

const raw = {
  version: 1,
  bundles: {
    ui: {
      feature: "ui",
      tier: "core",
      mb: 0.188,
      files: [
        {
          key: "ui.button.primary",
          path: "features/ui/assets/button/primary.png",
          width: 128,
          height: 128,
          mb: 0.063
        },
        {
          key: "ui.panel",
          path: "features/ui/assets/panel{nine=48}.png",
          width: 256,
          height: 128,
          mb: 0.125,
          nine: { left: 48, top: 48, right: 48, bottom: 48 }
        }
      ]
    }
  }
};

describe("emptyManifest", () => {
  it("is version 1 with no bundles", () => {
    expect(emptyManifest()).toEqual({ version: 1, bundles: {} });
  });
});

describe("kinds", () => {
  it("reads a font with its pages and an audio file", () => {
    const manifest = parseManifest({
      version: 1,
      bundles: {
        ui: {
          feature: "ui",
          tier: "core",
          mb: 0.079,
          files: [
            {
              key: "ui.body",
              path: "features/ui/assets/body.fnt",
              kind: "font",
              mb: 0.063,
              pages: [{ path: "features/ui/assets/body_0.png", width: 128, height: 128, mb: 0.063 }]
            },
            {
              key: "ui.click",
              path: "features/ui/assets/click.mp3",
              kind: "audio",
              mb: 0.016
            }
          ]
        }
      }
    });
    const [font, audio] = manifest.bundles.ui?.files ?? [];

    expect(font?.kind).toBe("font");
    expect(font?.pages).toEqual([
      { path: "features/ui/assets/body_0.png", width: 128, height: 128, mb: 0.063 }
    ]);
    expect(kindOf(font as ManifestFile)).toBe("font");
    expect(kindOf(audio as ManifestFile)).toBe("audio");
  });

  it("treats a file without a kind as a texture, so an older manifest still loads", () => {
    const manifest = parseManifest(raw);
    const file = manifest.bundles.ui?.files[0] as ManifestFile;

    expect(file.kind).toBeUndefined();
    expect(kindOf(file)).toBe("texture");
  });

  it("drops an unknown kind and a pages field that is not a list", () => {
    const manifest = parseManifest({
      version: 1,
      bundles: {
        ui: {
          feature: "ui",
          tier: "core",
          mb: 0,
          files: [{ key: "ui.a", path: "a.png", width: 1, height: 1, mb: 0, kind: "video" }]
        }
      }
    });

    expect(manifest.bundles.ui?.files[0]).toEqual({
      key: "ui.a",
      path: "a.png",
      width: 1,
      height: 1,
      mb: 0
    });
  });
});

describe("parseManifest", () => {
  it("reads a manifest and keeps the nine-slice metadata", () => {
    const manifest = parseManifest(raw);

    expect(Object.keys(manifest.bundles)).toEqual(["ui"]);
    expect(manifest.bundles.ui?.files[1]?.nine).toEqual({
      left: 48,
      top: 48,
      right: 48,
      bottom: 48
    });
  });

  it("ignores unknown fields", () => {
    const manifest = parseManifest({
      version: 1,
      extra: true,
      bundles: { ui: { feature: "ui", tier: "core", mb: 0, files: [], sprites: 4 } }
    });

    expect(manifest.bundles.ui).toEqual({ feature: "ui", tier: "core", mb: 0, files: [] });
  });

  it("refuses another version", () => {
    expect(() => parseManifest({ version: 3, bundles: {} })).toThrow(
      "[game] assets: manifest version 3 is not supported (expected 1 or 2)."
    );
  });

  it("refuses a value that is not a manifest", () => {
    expect(() => parseManifest("nope")).toThrow("[game] assets: the manifest is not an object.");
  });

  it("refuses an unknown tier", () => {
    expect(() =>
      parseManifest({
        version: 1,
        bundles: { ui: { feature: "ui", tier: "huge", mb: 0, files: [] } }
      })
    ).toThrow('[game] assets: bundle "ui" has the unknown tier "huge".');
  });

  it("sorts bundles by name and files by key", () => {
    const manifest = parseManifest({
      version: 1,
      bundles: {
        ui: {
          feature: "ui",
          tier: "core",
          mb: 0,
          files: [
            { key: "ui.b", path: "b.png", width: 1, height: 1, mb: 0 },
            { key: "ui.a", path: "a.png", width: 1, height: 1, mb: 0 }
          ]
        },
        board: { feature: "board", tier: "scene", mb: 0, files: [] }
      }
    });

    expect(Object.keys(manifest.bundles)).toEqual(["board", "ui"]);
    expect(manifest.bundles.ui?.files.map(file => file.key)).toEqual(["ui.a", "ui.b"]);
  });
});

describe("indexKeys", () => {
  it("maps every asset key to its bundle", () => {
    const index = indexKeys(parseManifest(raw));

    expect(index.get("ui.panel")).toBe("ui");
    expect(index.get("ui.button.primary")).toBe("ui");
    expect(index.get("board.cell")).toBeUndefined();
  });
});

describe("keysOfBundles", () => {
  // Bug: a list built per call or left writable; the budget and an unload read it on every pass (F184).
  it("lists the keys of every bundle in manifest order, frozen", () => {
    const keys = keysOfBundles(parseManifest(raw)).get("ui");

    expect(keys).toEqual(["ui.button.primary", "ui.panel"]);
    expect(Object.isFrozen(keys)).toBe(true);
  });
});

describe("resolveBaseUrl", () => {
  it("uses the configured prefix as it is", () => {
    expect(resolveBaseUrl("https://cdn.example/v3/", "/assets/manifest.json")).toBe(
      "https://cdn.example/v3/"
    );
  });

  it("adds the missing slash to the configured prefix", () => {
    expect(resolveBaseUrl("https://cdn.example/v3", undefined)).toBe("https://cdn.example/v3/");
  });

  it("falls back to the folder of the manifest URL", () => {
    expect(resolveBaseUrl(undefined, "/assets/manifest.json")).toBe("/assets/");
  });

  it("falls back to the root for an inline manifest", () => {
    expect(resolveBaseUrl(undefined, emptyManifest())).toBe("/");
  });
});

describe("fileUrl", () => {
  it("joins the base and the path", () => {
    expect(fileUrl("/assets/", "features/ui/assets/panel.png")).toBe(
      "/assets/features/ui/assets/panel.png"
    );
  });

  it("does not double the slash", () => {
    expect(fileUrl("/assets/", "/features/ui/panel.png")).toBe("/assets/features/ui/panel.png");
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("sliceOptionsOf", () => {
  it("turns the four numbers into the tuple the renderer takes", () => {
    const file = parseManifest(raw).bundles.ui?.files[1] as ManifestFile;

    expect(sliceOptionsOf(file)).toEqual({ nine: [48, 48, 48, 48] });
  });

  it("is undefined for a plain file", () => {
    const file = parseManifest(raw).bundles.ui?.files[0] as ManifestFile;

    expect(sliceOptionsOf(file)).toBeUndefined();
  });

  // Bug: the `drawn` limit rides into a release build, where the dev warning that reads it is gone.
  it("passes `drawn` next to the borders in a dev build only", () => {
    const file: ManifestFile = {
      key: "ui.panel",
      width: 256,
      height: 128,
      mb: 0,
      drawn: 64,
      nine: { left: 4, top: 4, right: 4, bottom: 4 }
    };

    expect(sliceOptionsOf(file)).toEqual({ nine: [4, 4, 4, 4] });

    vi.stubGlobal("__MOKU_GAME_DEV__", false);
    expect(sliceOptionsOf(file)).toEqual({ nine: [4, 4, 4, 4] });

    vi.stubGlobal("__MOKU_GAME_DEV__", true);
    expect(sliceOptionsOf(file)).toEqual({ nine: [4, 4, 4, 4], drawn: 64 });
    // A frame with no borders still carries its limit.
    const bare: ManifestFile = { key: "ui.room", width: 256, height: 128, mb: 0, drawn: 64 };

    expect(sliceOptionsOf(bare)).toEqual({ drawn: 64 });
  });
});

/** The packed manifest of the spec (09-assets Delta 8), as the packer writes it. */
const packed = {
  version: 2,
  bundles: {
    ui: {
      feature: "ui",
      tier: "core",
      mb: 8.865,
      pages: [
        { id: "ui/main-0", path: "ui/main-0-3b1d55a0c9.webp", width: 966, height: 1365, mb: 5.03 },
        { id: "ui/fx-0", path: "ui/fx-0-2a7f9c04e1.webp", width: 595, height: 516, mb: 1.171 }
      ],
      files: [
        {
          key: "ui.panel",
          width: 256,
          height: 128,
          mb: 0,
          nine: { left: 48, top: 48, right: 48, bottom: 48 },
          atlas: { page: "ui/main-0", x: 583, y: 595, width: 256, height: 128 }
        },
        {
          key: "ui.bg-splash",
          path: "ui/ui.bg-splash-5e0a71bd42.webp",
          width: 1024,
          height: 1536,
          mb: 6
        }
      ]
    }
  }
};

describe("manifest v2", () => {
  it("keeps version 2, the pages sorted by id and a packed file without a path", () => {
    const manifest = parseManifest(packed);
    const ui = manifest.bundles.ui;

    expect(manifest.version).toBe(2);
    expect(ui?.pages?.map(page => page.id)).toEqual(["ui/fx-0", "ui/main-0"]);
    expect(ui?.pages?.[1]).toEqual({
      id: "ui/main-0",
      path: "ui/main-0-3b1d55a0c9.webp",
      width: 966,
      height: 1365,
      mb: 5.03
    });
    expect(ui?.files.map(file => file.key)).toEqual(["ui.bg-splash", "ui.panel"]);
    expect(ui?.files[1]).toEqual({
      key: "ui.panel",
      width: 256,
      height: 128,
      mb: 0,
      nine: { left: 48, top: 48, right: 48, bottom: 48 },
      atlas: { page: "ui/main-0", x: 583, y: 595, width: 256, height: 128 }
    });
    expect(ui?.files[1]).not.toHaveProperty("path");
  });

  it("indexes a packed key like a loose one", () => {
    expect(indexKeys(parseManifest(packed)).get("ui.panel")).toBe("ui");
  });

  it("reads a v1 bundle with no pages field", () => {
    expect(parseManifest(raw).bundles.ui).not.toHaveProperty("pages");
  });

  it("drops a page that is not an object and fills the missing fields of one that is", () => {
    const manifest = parseManifest({
      version: 2,
      bundles: { ui: { feature: "ui", tier: "core", mb: 0, pages: ["nope", {}], files: [] } }
    });

    expect(manifest.bundles.ui?.pages).toEqual([{ id: "", path: "", width: 0, height: 0, mb: 0 }]);
  });

  it("reads a pages field that is not an array as no pages", () => {
    const manifest = parseManifest({
      version: 2,
      bundles: { ui: { feature: "ui", tier: "core", mb: 0, pages: "nope", files: [] } }
    });

    expect(manifest.bundles.ui).not.toHaveProperty("pages");
  });
});

/** The atlas of a packed file as the manifest carries it, with the given extra fields. */
function atlasWith(extra: Record<string, unknown>): unknown {
  return {
    version: 2,
    bundles: {
      ui: {
        feature: "ui",
        tier: "core",
        mb: 0,
        pages: [],
        files: [
          {
            key: "ui.a",
            width: 40,
            height: 30,
            mb: 0,
            atlas: { page: "ui/main-0", x: 2, y: 2, width: 22, height: 12, ...extra }
          }
        ]
      }
    }
  };
}

describe("manifest atlas trim fields (F198)", () => {
  it("reads the four trim fields of a trimmed frame as they are", () => {
    // Bug caught: a parser that drops the fields gives the loader a cut with no place to draw it.
    const manifest = parseManifest(
      atlasWith({ offsetX: 9, offsetY: 7, origWidth: 40, origHeight: 30 })
    );

    expect(manifest.bundles.ui?.files[0]?.atlas).toEqual({
      page: "ui/main-0",
      x: 2,
      y: 2,
      width: 22,
      height: 12,
      offsetX: 9,
      offsetY: 7,
      origWidth: 40,
      origHeight: 30
    });
  });

  it("drops all four when one is missing or not a number of 0 or more", () => {
    // Bug caught: a half set read as zeros draws the cut at the corner of an original of size 0.
    const three = { offsetX: 9, offsetY: 7, origWidth: 40 };
    const negative = { offsetX: -1, offsetY: 7, origWidth: 40, origHeight: 30 };
    const text = { offsetX: "9", offsetY: 7, origWidth: 40, origHeight: 30 };
    const infinite = {
      offsetX: 9,
      offsetY: 7,
      origWidth: 40,
      origHeight: Number.POSITIVE_INFINITY
    };

    for (const extra of [three, negative, text, infinite]) {
      expect(parseManifest(atlasWith(extra)).bundles.ui?.files[0]?.atlas).toEqual({
        page: "ui/main-0",
        x: 2,
        y: 2,
        width: 22,
        height: 12
      });
    }
  });

  it("keeps an offset of 0", () => {
    // Bug caught: reading the fields with numberAt, or a truthy test, drops a cut that starts at
    // the corner of its original.
    const manifest = parseManifest(
      atlasWith({ offsetX: 0, offsetY: 0, origWidth: 40, origHeight: 30 })
    );

    expect(manifest.bundles.ui?.files[0]?.atlas).toMatchObject({ offsetX: 0, offsetY: 0 });
  });
});

describe("manifest atlas source size of a shrunk frame (R6)", () => {
  /** The frame `atlasWith` writes: 22×12 on the page. */
  const frame = { page: "ui/main-0", x: 2, y: 2, width: 22, height: 12 };

  it("keeps sourceWidth and sourceHeight of a shrunk frame, next to its trim", () => {
    // Bug caught: a parser that drops the pair gives the loader a frame it draws at the shrunk size.
    const trim = { offsetX: 9, offsetY: 7, origWidth: 40, origHeight: 30 };
    const plain = parseManifest(atlasWith({ sourceWidth: 44, sourceHeight: 24 }));
    const trimmed = parseManifest(atlasWith({ ...trim, sourceWidth: 22, sourceHeight: 12 }));

    expect(plain.bundles.ui?.files[0]?.atlas).toEqual({
      ...frame,
      sourceWidth: 44,
      sourceHeight: 24
    });
    expect(trimmed.bundles.ui?.files[0]?.atlas).toEqual({
      ...frame,
      ...trim,
      sourceWidth: 22,
      sourceHeight: 12
    });
  });

  it("drops both when one is missing, not a whole number above 0, or smaller than the frame", () => {
    // Bug caught: half a pair, a 0 or a size below the frame gives Pixi an orig it cannot hold.
    const broken = [
      { sourceWidth: 44 },
      { sourceWidth: 20, sourceHeight: 24 },
      { sourceWidth: 44, sourceHeight: 11 },
      { sourceWidth: 44.5, sourceHeight: 24 },
      { sourceWidth: 0, sourceHeight: 24 },
      { sourceWidth: "44", sourceHeight: 24 }
    ];

    for (const extra of broken) {
      expect(parseManifest(atlasWith(extra)).bundles.ui?.files[0]?.atlas).toEqual(frame);
    }
  });
});

describe("parseManifest tolerates broken entries", () => {
  it("refuses a bundle that is not an object", () => {
    expect(() => parseManifest({ version: 1, bundles: { ui: "nope" } })).toThrow(
      '[game] assets: bundle "ui" of the manifest is not an object.'
    );
  });

  it("drops a file entry that is not an object", () => {
    const manifest = parseManifest({
      version: 1,
      bundles: { ui: { feature: "ui", tier: "core", mb: 0, files: ["nope", true, 7] } }
    });

    expect(manifest.bundles.ui?.files).toEqual([]);
  });

  it("treats a missing `bundles` key as no bundles", () => {
    expect(parseManifest({ version: 1 }).bundles).toEqual({});
  });

  it("replaces a missing or broken field with a neutral value", () => {
    const manifest = parseManifest({
      version: 1,
      bundles: {
        ui: {
          tier: "core",
          files: [{ key: 4, path: undefined, width: "128", height: Number.NaN, mb: "0.5" }]
        }
      }
    });

    expect(manifest.bundles.ui?.feature).toBe("");
    expect(manifest.bundles.ui?.mb).toBe(0);
    expect(manifest.bundles.ui?.files[0]).toEqual({
      key: "",
      width: 0,
      height: 0,
      mb: 0
    });
  });

  it("ignores a `nine` and an `atlas` that are not objects", () => {
    const manifest = parseManifest({
      version: 1,
      bundles: {
        ui: {
          feature: "ui",
          tier: "core",
          mb: 0,
          files: [{ key: "ui.a", path: "a.png", width: 1, height: 1, mb: 0, nine: 48, atlas: "x" }]
        }
      }
    });

    expect(manifest.bundles.ui?.files[0]).toEqual({
      key: "ui.a",
      path: "a.png",
      width: 1,
      height: 1,
      mb: 0
    });
  });

  it("fills the missing fields of an atlas frame", () => {
    const manifest = parseManifest({
      version: 1,
      bundles: {
        ui: {
          feature: "ui",
          tier: "core",
          mb: 0,
          files: [{ key: "ui.a", path: "a.png", width: 1, height: 1, mb: 0, atlas: {} }]
        }
      }
    });

    expect(manifest.bundles.ui?.files[0]?.atlas).toEqual({
      page: "",
      x: 0,
      y: 0,
      width: 0,
      height: 0
    });
  });
});

describe("resolveBaseUrl without a folder", () => {
  it("falls back to the root when the manifest URL has no slash", () => {
    expect(resolveBaseUrl(undefined, "manifest.json")).toBe("/");
  });
});

describe("textureMb", () => {
  it("is width × height × 4 bytes as megabytes, rounded to 3 decimals", () => {
    expect(textureMb(256, 128)).toBe(0.125);
    expect(textureMb(1024, 1536)).toBe(6);
    // 65 536 bytes are 0.0625 MB: the scanner rounds that up, and so does the runtime.
    expect(textureMb(128, 128)).toBe(0.063);
    expect(textureMb(85, 96)).toBe(0.031);
  });

  it("is zero for an image with no pixels", () => {
    expect(textureMb(0, 128)).toBe(0);
  });
});

describe("sumMb", () => {
  it("adds the megabytes of its parts, rounded to 3 decimals", () => {
    expect(sumMb([{ mb: 0.125 }, { mb: 0.063 }, { mb: 0.021 }])).toBe(0.209);
    // 0.1 + 0.2 is 0.30000000000000004 in floating point: the sum is rounded, not the parts.
    expect(sumMb([{ mb: 0.1 }, { mb: 0.2 }])).toBe(0.3);
  });

  it("is zero for nothing", () => {
    expect(sumMb([])).toBe(0);
  });
});

describe("parseManifest of a sub-feature's bundle", () => {
  it("keeps parent, dir, release leave and a file's mips", () => {
    const cup = {
      key: "ep01.items.cup",
      path: "features/episodes/ep01/assets/items/cup.png",
      width: 336,
      height: 288,
      mb: 0.492,
      mips: true
    };
    const manifest = parseManifest({
      version: 1,
      bundles: {
        ep01: {
          feature: "ep01",
          parent: "episodes",
          dir: "features/episodes/ep01",
          tier: "lazy",
          release: "leave",
          mb: 0.492,
          files: [cup]
        }
      }
    });

    expect(manifest.bundles.ep01).toEqual({
      feature: "ep01",
      parent: "episodes",
      dir: "features/episodes/ep01",
      tier: "lazy",
      release: "leave",
      mb: 0.492,
      files: [cup]
    });
  });

  it("reads another release, an empty or a non-string parent and dir, and a mips that is not true as absent", () => {
    const file = { key: "a.x", path: "p.png", width: 1, height: 1, mb: 0 };
    const manifest = parseManifest({
      version: 1,
      bundles: {
        a: { feature: "a", parent: "", dir: 7, tier: "lazy", release: "budget", mb: 0, files: [] },
        b: {
          feature: "b",
          tier: "lazy",
          release: "other",
          mb: 0,
          files: [{ ...file, mips: "yes" }]
        }
      }
    });

    expect(manifest.bundles.a).toEqual({ feature: "a", tier: "lazy", mb: 0, files: [] });
    expect(manifest.bundles.b).toEqual({ feature: "b", tier: "lazy", mb: 0, files: [file] });
  });
});

describe("textureMb of the plugin with mipmaps", () => {
  it("counts the same chain as the scanner", () => {
    expect(textureMb(256, 128, true)).toBe(0.167);
    expect(textureMb(4096, 1, true)).toBe(0.031);
  });
});

describe("textureOptionsOf", () => {
  const plain: ManifestFile = {
    key: "ep01.cup",
    path: "p.png",
    width: 336,
    height: 288,
    mb: 0.375
  };
  const nine = { left: 4, top: 4, right: 4, bottom: 4 };

  const size = { width: 336, height: 288 };

  it("gives the size it answers, the borders and the mip chain a loose texture asks for", () => {
    expect(textureOptionsOf({ ...plain, nine, mips: true })).toEqual({
      nine: [4, 4, 4, 4],
      mips: true,
      size
    });
    expect(textureOptionsOf({ ...plain, mips: true })).toEqual({ mips: true, size });
    expect(textureOptionsOf({ ...plain, nine })).toEqual({ nine: [4, 4, 4, 4], size });
    expect(textureOptionsOf(plain)).toEqual({ size });
  });

  // Bug: the texture of a shrunk loose file answers the packed size, so the screen loses its layout (R7).
  it("takes `size` from the file, not from the image", () => {
    expect(textureOptionsOf({ ...plain, width: 1024, height: 768 })).toEqual({
      size: { width: 1024, height: 768 }
    });
  });

  // Bug: the hot swap passes the size of the file before the save, so a smaller source keeps the old size.
  it("gives a source load the same options without `size`", () => {
    expect(sourceOptionsOf({ ...plain, nine, mips: true })).toEqual({
      nine: [4, 4, 4, 4],
      mips: true
    });
    expect(sourceOptionsOf(plain)).toEqual({});
  });

  // Bug: `drawn` is passed in a release build too (R9: the dev warning is gone from it).
  it("passes `drawn` in a dev build only", () => {
    const drawn = { ...plain, drawn: 168 };

    expect(textureOptionsOf(drawn)).toEqual({ size });

    vi.stubGlobal("__MOKU_GAME_DEV__", false);
    expect(textureOptionsOf(drawn)).toEqual({ size });

    vi.stubGlobal("__MOKU_GAME_DEV__", true);
    expect(textureOptionsOf(drawn)).toEqual({ size, drawn: 168 });
    expect(textureOptionsOf(plain)).toEqual({ size });
  });
});
