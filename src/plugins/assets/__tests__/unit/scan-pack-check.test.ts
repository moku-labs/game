import { describe, expect, it } from "vitest";
import { checkPacked } from "../../scan/pack/pack";
import type { AtlasFrame, AtlasPage, Manifest, ManifestFile } from "../../types";

/** A loose texture of the scan. */
function scanned(key: string, width = 32, height = 16): ManifestFile {
  return { key, path: `features/ui/assets/${key.slice(3)}.png`, width, height, mb: 0.002 };
}

/** The scan of the examples: two textures and a sound. */
const source: Manifest = {
  version: 1,
  bundles: {
    ui: {
      feature: "ui",
      tier: "core",
      mb: 0.006,
      files: [
        scanned("ui.a"),
        scanned("ui.b"),
        {
          key: "ui.click",
          path: "features/ui/assets/click.mp3",
          kind: "audio",
          width: 0,
          height: 0,
          mb: 0.002
        }
      ]
    }
  }
};

/** A packed texture on the page "ui/main-0". */
function packed(key: string, x: number, width = 32, height = 16): ManifestFile {
  return { key, width, height, mb: 0, atlas: { page: "ui/main-0", x, y: 2, width, height } };
}

/** Builds a packed manifest with the files given and one 72×20 page. */
function packOf(files: readonly ManifestFile[]): Manifest {
  return {
    version: 2,
    bundles: {
      ui: {
        feature: "ui",
        tier: "core",
        mb: 0.008,
        pages: [
          { id: "ui/main-0", path: "ui/main-0-0123456789.webp", width: 72, height: 20, mb: 0.005 }
        ],
        files
      }
    }
  };
}

const click: ManifestFile = {
  key: "ui.click",
  path: "ui/ui.click-0123456789.mp3",
  kind: "audio",
  width: 0,
  height: 0,
  mb: 0.002
};

describe("checkPacked", () => {
  it("finds nothing wrong with a right pack", () => {
    expect(checkPacked(source, packOf([packed("ui.a", 2), packed("ui.b", 36), click]))).toEqual([]);
  });

  it("names a key that did not land, one that landed twice and one the scan never had", () => {
    expect(
      checkPacked(
        source,
        packOf([packed("ui.a", 2), packed("ui.a", 36), packed("ui.zz", 2), click])
      )
    ).toEqual([
      'the frame of "ui.zz" is 32×16, its source 0×0.',
      'the key "ui.a" landed 2 times, not once.',
      'the key "ui.b" landed 0 times, not once.',
      'the key "ui.zz" is in the pack but not in the scan.'
    ]);
  });

  it("names a texture with both a path and a frame, and one with neither", () => {
    const both = { ...packed("ui.a", 2), path: "ui/ui.a-0123456789.webp" };
    const neither: ManifestFile = { key: "ui.b", width: 32, height: 16, mb: 0 };

    expect(checkPacked(source, packOf([both, neither, click]))).toEqual([
      'the texture "ui.a" must have either a path or an atlas frame.',
      'the texture "ui.b" must have either a path or an atlas frame.'
    ]);
  });

  it("names a mipmapped texture that lies on a page", () => {
    const mipmapped: ManifestFile = { ...packed("ui.a", 2), mips: true };

    expect(checkPacked(source, packOf([mipmapped, packed("ui.b", 36), click]))).toEqual([
      'the texture "ui.a" has mipmaps, so it must stay loose, but lies on page "ui/main-0".'
    ]);
  });

  it("names a frame on a page its bundle does not list, outside its page or of another size", () => {
    const elsewhere = {
      ...packed("ui.a", 2),
      atlas: { page: "board/main-0", x: 2, y: 2, width: 32, height: 16 }
    };
    const outside = packed("ui.b", 60);
    const resized = packed("ui.b", 36, 30, 16);

    expect(checkPacked(source, packOf([elsewhere, outside, click]))).toEqual([
      'the texture "ui.a" names page "board/main-0", which bundle "ui" does not list.',
      'the frame of "ui.b" lies outside page "ui/main-0" (72×20).'
    ]);
    expect(checkPacked(source, packOf([packed("ui.a", 2), resized, click]))).toEqual([
      'the frame of "ui.b" is 30×16, its source 32×16.'
    ]);
  });
});

/** A trimmed texture on the page: a 20×10 cut of a 32×16 original that started at (6, 3). */
function trimmed(key: string, x: number, trim: Partial<AtlasFrame> = {}): ManifestFile {
  const atlas: AtlasFrame = {
    page: "ui/main-0",
    x,
    y: 2,
    width: 20,
    height: 10,
    offsetX: 6,
    offsetY: 3,
    origWidth: 32,
    origHeight: 16,
    ...trim
  };

  return { key, width: 32, height: 16, mb: 0, atlas };
}

describe("checkPacked of a trimmed frame", () => {
  it("accepts a trimmed frame whose original is the size of its source and holds the cut", () => {
    expect(checkPacked(source, packOf([trimmed("ui.a", 2), packed("ui.b", 36), click]))).toEqual(
      []
    );
  });

  it("names a trimmed frame whose original size differs from its source", () => {
    // Bug caught: comparing the cut's size to the source passes a trimmed frame as a resized one,
    // and comparing nothing passes a texture repacked from another image.
    const wrong = trimmed("ui.a", 2, { origWidth: 30 });

    expect(checkPacked(source, packOf([wrong, packed("ui.b", 36), click]))).toEqual([
      'the frame of "ui.a" is 30×16, its source 32×16.'
    ]);
  });

  it("names a trimmed frame that does not lie inside its original", () => {
    // Bug caught: a cut that leaves its original draws outside the sprite's size.
    const outside = trimmed("ui.a", 2, { offsetX: 14 });

    expect(checkPacked(source, packOf([outside, packed("ui.b", 36), click]))).toEqual([
      'the frame of "ui.a" lies outside its original (32×16).'
    ]);
  });

  it("names a nine-slice texture that carries trim fields", () => {
    // Bug caught: a trimmed nine-slice loses the borders that sit in the cut-off margin.
    const nine = { left: 4, top: 4, right: 4, bottom: 4 };
    const slice: ManifestFile = { ...trimmed("ui.a", 2), nine };

    expect(checkPacked(source, packOf([slice, packed("ui.b", 36), click]))).toEqual([
      'the texture "ui.a" has nine-slice borders, so it must not be trimmed.'
    ]);
  });
});

/** A shrunk texture on the page: the frame in atlas px with what it holds, in source px. */
function shrunk(key: string, atlas: Partial<AtlasFrame>): ManifestFile {
  return {
    key,
    width: 32,
    height: 16,
    mb: 0,
    atlas: { page: "ui/main-0", x: 2, y: 2, width: 16, height: 8, ...atlas }
  };
}

describe("checkPacked of a shrunk frame (R6)", () => {
  it("accepts a shrunk whole frame and a shrunk trimmed one", () => {
    // Bug caught: comparing the atlas size with the source refuses every shrunk picture.
    const whole = shrunk("ui.a", { sourceWidth: 32, sourceHeight: 16 });
    const cut = shrunk("ui.a", {
      width: 10,
      height: 5,
      offsetX: 6,
      offsetY: 3,
      origWidth: 32,
      origHeight: 16,
      sourceWidth: 20,
      sourceHeight: 10
    });

    for (const file of [whole, cut]) {
      expect(checkPacked(source, packOf([file, packed("ui.b", 36), click]))).toEqual([]);
    }
  });

  it("names a frame larger than what it holds", () => {
    // Bug caught: an upscaled frame passes, and the page carries more pixels than the source has.
    const larger = shrunk("ui.a", { width: 34, height: 16, sourceWidth: 32, sourceHeight: 16 });

    expect(checkPacked(source, packOf([larger, packed("ui.b", 36), click]))).toEqual([
      'the frame of "ui.a" is 34×16, larger than the 32×16 it holds.'
    ]);
  });

  it("names a source size or an original that differs from the source", () => {
    // Bug caught: a shrunk frame read from another picture, or from a stale cache entry, passes.
    const wrongSource = shrunk("ui.a", { width: 15, sourceWidth: 30, sourceHeight: 16 });
    const wrongOriginal = shrunk("ui.a", {
      width: 10,
      height: 5,
      offsetX: 6,
      offsetY: 3,
      origWidth: 30,
      origHeight: 16,
      sourceWidth: 20,
      sourceHeight: 10
    });

    expect(checkPacked(source, packOf([wrongSource, packed("ui.b", 36), click]))).toEqual([
      'the frame of "ui.a" is 30×16, its source 32×16.'
    ]);
    expect(checkPacked(source, packOf([wrongOriginal, packed("ui.b", 36), click]))).toEqual([
      'the frame of "ui.a" is 30×16, its source 32×16.'
    ]);
  });

  it("names a shrunk trimmed frame whose cut in source px leaves its original", () => {
    // Bug caught: the cut is measured in atlas px, and a cut past the original's edge passes.
    const outside = shrunk("ui.a", {
      width: 10,
      height: 5,
      offsetX: 14,
      offsetY: 3,
      origWidth: 32,
      origHeight: 16,
      sourceWidth: 20,
      sourceHeight: 10
    });

    expect(checkPacked(source, packOf([outside, packed("ui.b", 36), click]))).toEqual([
      'the frame of "ui.a" lies outside its original (32×16).'
    ]);
  });
});

/** The scan of a picture with two sizes: `ui.bow` 512×512 drawn [42, 128], a plain `ui.a`, and `ui@large`. */
const pairSource: Manifest = {
  version: 1,
  bundles: {
    ui: {
      feature: "ui",
      tier: "core",
      mb: 1.002,
      files: [
        scanned("ui.a"),
        { ...scanned("ui.bow", 512, 512), mb: 1, drawn: 42, drawnLarge: 128 }
      ]
    },
    "ui@large": { feature: "ui", tier: "lazy", release: "leave", mb: 0, files: [] }
  }
};

/** The small copy of `ui.bow` at density 3: 126 px on the page "ui/main-0", keeping drawnLarge. */
const smallBow: ManifestFile = {
  key: "ui.bow",
  width: 512,
  height: 512,
  mb: 0,
  drawn: 42,
  drawnLarge: 128,
  atlas: {
    page: "ui/main-0",
    x: 36,
    y: 2,
    width: 126,
    height: 126,
    sourceWidth: 512,
    sourceHeight: 512
  }
};

/** The large copy of `ui.bow` at density 3: 384 px on the page "ui@large/main-0". */
const largeBow: ManifestFile = {
  key: "ui.bow#large",
  width: 512,
  height: 512,
  mb: 0,
  drawn: 128,
  atlas: {
    page: "ui@large/main-0",
    x: 2,
    y: 2,
    width: 384,
    height: 384,
    sourceWidth: 512,
    sourceHeight: 512
  }
};

/** The same large copy as a loose file of the source size. */
const looseBow: ManifestFile = {
  key: "ui.bow#large",
  path: "ui@large/ui.bow~large-0123456789.webp",
  width: 512,
  height: 512,
  mb: 1,
  drawn: 128
};

/**
 * Makes a square atlas page.
 *
 * @param id - The id of the page.
 * @param side - Its width and height.
 * @returns The page.
 */
function squarePage(id: string, side: number): AtlasPage {
  return { id, path: `${id}-0123456789.webp`, width: side, height: side, mb: 0.1 };
}

/**
 * Copies an entry without one of its fields.
 *
 * @param file - The entry.
 * @param field - The field to leave out.
 * @returns The copy.
 */
function without(file: ManifestFile, field: "atlas" | "drawnLarge"): ManifestFile {
  const copy: ManifestFile = { ...file };

  delete copy[field];

  return copy;
}

/**
 * Builds the packed manifest of the pair scan with the files given in each bundle.
 *
 * @param small - The files of `ui`.
 * @param large - The files of `ui@large`.
 * @returns The packed manifest, with one page in each bundle.
 */
function pairPack(small: readonly ManifestFile[], large: readonly ManifestFile[]): Manifest {
  return {
    version: 2,
    bundles: {
      ui: {
        feature: "ui",
        tier: "core",
        mb: 0.1,
        pages: [squarePage("ui/main-0", 200)],
        files: small
      },
      "ui@large": {
        feature: "ui",
        tier: "lazy",
        release: "leave",
        mb: 0.1,
        pages: [squarePage("ui@large/main-0", 400)],
        files: large
      }
    }
  };
}

describe("T7: checkPacked of a picture with two sizes (R4)", () => {
  it("accepts the large copy on a page of ui@large, shrunk or not, and as a loose file", () => {
    // Bug caught: the large copy is checked against a scan key "ui.bow#large" that does not exist, so every pair fails.
    expect(checkPacked(pairSource, pairPack([packed("ui.a", 2), smallBow], [largeBow]))).toEqual(
      []
    );
    expect(checkPacked(pairSource, pairPack([packed("ui.a", 2), smallBow], [looseBow]))).toEqual(
      []
    );
  });

  it("refuses a large copy that answers another source size, on a page or loose", () => {
    // Bug caught: the swap between the copies changes the bounds of the view (spike S1 needs the same size).
    const page = { ...largeBow, atlas: { ...largeBow.atlas, sourceWidth: 500 } } as ManifestFile;
    const loose = { ...looseBow, width: 500 };

    expect(checkPacked(pairSource, pairPack([packed("ui.a", 2), smallBow], [page]))).toEqual([
      'the frame of "ui.bow#large" is 500×512, its source 512×512.'
    ]);
    expect(checkPacked(pairSource, pairPack([packed("ui.a", 2), smallBow], [loose]))).toEqual([
      'the large copy "ui.bow#large" is 500×512, its source 512×512.'
    ]);
  });

  it("refuses a large copy that lands twice, or that the small copy does not announce", () => {
    // Bug caught: two copies under one key, or a large copy whose small entry lost drawnLarge (stage 2 never picks it).
    const plainBow = without(smallBow, "drawnLarge");

    expect(
      checkPacked(pairSource, pairPack([packed("ui.a", 2), smallBow], [looseBow, looseBow]))
    ).toEqual(['the key "ui.bow#large" landed 2 times, not once.']);
    expect(checkPacked(pairSource, pairPack([packed("ui.a", 2), smallBow], []))).toEqual([
      'the key "ui.bow#large" landed 0 times, not once.'
    ]);
    expect(checkPacked(pairSource, pairPack([packed("ui.a", 2), plainBow], [looseBow]))).toEqual([
      'the large copy "ui.bow#large" landed, but "ui.bow" keeps no drawnLarge.'
    ]);
  });

  it("refuses a large copy without its small copy in ui, and one of a picture with no pair", () => {
    // Bug caught: a large copy whose small one went elsewhere is never reached by the renderer's fallback.
    const moved = pairPack([packed("ui.a", 2)], [looseBow]);
    const loneBow: ManifestFile = {
      ...without(smallBow, "atlas"),
      path: "board/ui.bow-0123456789.webp"
    };
    const elsewhere: Manifest = {
      ...moved,
      bundles: {
        ...moved.bundles,
        board: { feature: "board", tier: "core", mb: 1, files: [loneBow] }
      }
    };
    const stray = { ...looseBow, key: "ui.a#large" };

    expect(checkPacked(pairSource, elsewhere)).toEqual([
      'the large copy "ui.bow#large" has no "ui.bow" in bundle "ui".'
    ]);
    expect(
      checkPacked(pairSource, pairPack([packed("ui.a", 2), smallBow], [looseBow, stray]))
    ).toEqual([
      'the large copy "ui.a#large" has no picture "ui.a" with two drawn sizes in the scan.'
    ]);
  });

  it("refuses a large copy inside ui, a plain key inside ui@large and an @large bundle the scan lacks", () => {
    // Bug caught: the small bundle carries the large pixels, or ui@large holds a picture nothing asks it for.
    const inside = pairPack([packed("ui.a", 2), smallBow, looseBow], []);
    const plain = pairPack(
      [smallBow],
      [{ ...scanned("ui.a"), path: "ui@large/ui.a-0123456789.webp" }, looseBow]
    );
    const extra = pairPack([packed("ui.a", 2), smallBow], [looseBow]);
    const unknown: Manifest = {
      ...extra,
      bundles: {
        ...extra.bundles,
        "board@large": { feature: "board", tier: "lazy", mb: 0, files: [] }
      }
    };

    expect(checkPacked(pairSource, inside)).toEqual([
      'the large copy "ui.bow#large" lies in bundle "ui", not in "ui@large".'
    ]);
    expect(checkPacked(pairSource, plain)).toEqual([
      'the bundle "ui@large" holds "ui.a", which is not a large copy.'
    ]);
    expect(checkPacked(pairSource, unknown)).toEqual([
      'the bundle "board@large" is in the pack but not in the scan.'
    ]);
  });
});
