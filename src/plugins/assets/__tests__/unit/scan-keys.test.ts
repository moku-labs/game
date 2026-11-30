import { describe, expect, it } from "vitest";
import { LARGE_BUNDLE as RUN_LARGE_BUNDLE, LARGE_KEY as RUN_LARGE_KEY } from "../../manifest";
import {
  assetKindOf,
  isAssetFile,
  keyOf,
  LARGE_BUNDLE,
  LARGE_KEY,
  parseTags
} from "../../scan/keys";

describe("isAssetFile", () => {
  it("takes PNG and WebP", () => {
    expect(isAssetFile("cell.png")).toBe(true);
    expect(isAssetFile("star-on.webp")).toBe(true);
  });

  it("takes an upper-case extension", () => {
    expect(isAssetFile("cell.PNG")).toBe(true);
  });

  it("refuses anything else", () => {
    expect(isAssetFile("notes.md")).toBe(false);
    expect(isAssetFile("sheet.jpg")).toBe(false);
    expect(isAssetFile("LICENSE")).toBe(false);
  });
});

describe("assetKindOf", () => {
  it("reads an .mp3 and an .m4a as audio, in any case", () => {
    expect(assetKindOf("click.mp3")).toBe("audio");
    expect(assetKindOf("theme.m4a")).toBe("audio");
    expect(assetKindOf("theme.M4A")).toBe("audio");
  });

  it("leaves raw AAC and the other audio formats out", () => {
    for (const name of ["theme.aac", "theme.ogg", "theme.opus", "click.wav", "theme.flac"]) {
      expect(assetKindOf(name)).toBeUndefined();
    }
  });
});

describe("parseTags", () => {
  it("returns the plain name of a file without tags", () => {
    expect(parseTags("primary.png", "features/ui/assets/button/primary.png")).toEqual({
      stem: "primary",
      nine: undefined
    });
  });

  it("reads {nine=48} as four borders and drops it from the stem", () => {
    expect(parseTags("panel{nine=48}.png", "features/ui/assets/panel{nine=48}.png")).toEqual({
      stem: "panel",
      nine: { left: 48, top: 48, right: 48, bottom: 48 }
    });
  });

  it("reads a zero border", () => {
    expect(parseTags("panel{nine=0}.webp", "features/ui/assets/panel{nine=0}.webp").nine).toEqual({
      left: 0,
      top: 0,
      right: 0,
      bottom: 0
    });
  });

  it("refuses an unknown tag and names the file", () => {
    expect(() =>
      parseTags("panel{atlas=ui}.png", "features/ui/assets/panel{atlas=ui}.png")
    ).toThrow(
      /\[game] assets: .*"features\/ui\/assets\/panel\{atlas=ui\}\.png".*unknown tag "atlas"/
    );
  });

  it("reads {nine=H,V} as left and right H, top and bottom V", () => {
    expect(parseTags("bar{nine=24,12}.png", "features/ui/assets/bar{nine=24,12}.png")).toEqual({
      stem: "bar",
      nine: { left: 24, top: 12, right: 24, bottom: 12 },
      note: undefined
    });
  });

  it("reads {nine=L,T,R,B} in the order textures.create takes", () => {
    expect(
      parseTags("sign{nine=30,10,40,20}.webp", "features/ui/assets/sign{nine=30,10,40,20}.webp")
    ).toEqual({
      stem: "sign",
      nine: { left: 30, top: 10, right: 40, bottom: 20 },
      note: undefined
    });
  });

  it("keeps the whole name of a nine tag with three numbers and adds one note", () => {
    expect(parseTags("panel{nine=4,5,6}.png", "features/ui/assets/panel{nine=4,5,6}.png")).toEqual({
      stem: "panel{nine=4,5,6}",
      nine: undefined,
      note:
        'kept the whole name of "features/ui/assets/panel{nine=4,5,6}.png": the tag ' +
        '"{nine=4,5,6}" is not {nine=N}, {nine=H,V}, {nine=L,T,R,B}, {max=N} or {max=N,M}.'
    });
  });

  it("keeps the whole name of a tag that is not name=value", () => {
    const parsed = parseTags("panel{nine}.png", "features/ui/assets/panel{nine}.png");

    expect(parsed.stem).toBe("panel{nine}");
    expect(parsed.nine).toBeUndefined();
    expect(parsed.note).toContain('the tag "{nine}" is not');
  });

  it("keeps the whole name of a nine value that is not a number", () => {
    const parsed = parseTags("panel{nine=wide}.png", "features/ui/assets/panel{nine=wide}.png");

    expect(parsed.stem).toBe("panel{nine=wide}");
    expect(parsed.nine).toBeUndefined();
    expect(parsed.note).toContain('the tag "{nine=wide}" is not');
  });

  it("drops a good nine tag too when another tag of the name is malformed", () => {
    const parsed = parseTags(
      "panel{nine=8}{nine=1,2,3}.png",
      "features/ui/assets/panel{nine=8}{nine=1,2,3}.png"
    );

    expect(parsed.stem).toBe("panel{nine=8}{nine=1,2,3}");
    expect(parsed.nine).toBeUndefined();
    expect(parsed.note).toContain('the tag "{nine=1,2,3}" is not');
  });

  it("refuses a fractional nine value and names the bad tag, not a fake folder", () => {
    expect(() => parseTags("bar{nine=12.5}.png", "features/ui/assets/bar{nine=12.5}.png")).toThrow(
      '[game] assets: "features/ui/assets/bar{nine=12.5}.png" has the malformed tag ' +
        '"{nine=12.5}", whose "." cannot stay in a key. Use {nine=N}, {nine=H,V}, ' +
        "{nine=L,T,R,B}, {max=N} or {max=N,M} with whole numbers."
    );
  });

  it("still names the fake folder when the dot stands before a malformed tag", () => {
    expect(() =>
      parseTags("panel.v2{nine=x}.png", "features/ui/assets/panel.v2{nine=x}.png")
    ).toThrow(/"\." in "panel\.v2", which would fake a folder/);
  });

  it("refuses a brace that is not a trailing tag group", () => {
    expect(() => parseTags("pa{nel.png", "features/ui/assets/pa{nel.png")).toThrow(
      /\[game] assets: .*"features\/ui\/assets\/pa\{nel\.png"/
    );
  });

  it("takes a name without an extension as it stands", () => {
    expect(parseTags("LICENSE", "features/ui/assets/LICENSE")).toEqual({
      stem: "LICENSE",
      nine: undefined
    });
  });

  it("refuses a closing brace without a group", () => {
    expect(() => parseTags("pa}nel.png", "features/ui/assets/pa}nel.png")).toThrow(
      /has a brace that is not a tag group/
    );
  });

  it("refuses a name that is only tags", () => {
    expect(() => parseTags("{nine=4}.png", "features/ui/assets/{nine=4}.png")).toThrow(
      /has no name before its tags/
    );
  });

  it("refuses a dot inside the name", () => {
    expect(() => parseTags("panel.v2.png", "features/ui/assets/panel.v2.png")).toThrow(
      /"\." in "panel\.v2"/
    );
  });
});

describe("keyOf", () => {
  it("joins the feature and the path inside assets/", () => {
    expect(keyOf("board", "item-a-1.png", "features/board/assets/item-a-1.png")).toBe(
      "board.item-a-1"
    );
    expect(keyOf("reward-popup", "star-on.webp", "features/reward-popup/assets/star-on.webp")).toBe(
      "reward-popup.star-on"
    );
  });

  it("turns a folder into a dot", () => {
    expect(keyOf("ui", "button/primary.png", "features/ui/assets/button/primary.png")).toBe(
      "ui.button.primary"
    );
  });

  it("drops the tags", () => {
    expect(keyOf("ui", "panel{nine=48}.png", "features/ui/assets/panel{nine=48}.png")).toBe(
      "ui.panel"
    );
  });

  it("drops the two-number and the four-number nine tags", () => {
    expect(keyOf("ui", "bar{nine=24,12}.png", "features/ui/assets/bar{nine=24,12}.png")).toBe(
      "ui.bar"
    );
    expect(
      keyOf("ui", "sign{nine=30,10,40,20}.webp", "features/ui/assets/sign{nine=30,10,40,20}.webp")
    ).toBe("ui.sign");
  });

  it("keeps the whole name when the tag is malformed", () => {
    expect(keyOf("ui", "panel{nine=4,5,6}.png", "features/ui/assets/panel{nine=4,5,6}.png")).toBe(
      "ui.panel{nine=4,5,6}"
    );
  });

  it("drops the .m4a extension like any other", () => {
    expect(keyOf("ui", "music/theme.m4a", "features/ui/assets/music/theme.m4a")).toBe(
      "ui.music.theme"
    );
  });

  it("refuses a dot inside a folder name", () => {
    expect(() => keyOf("ui", "v2.old/panel.png", "features/ui/assets/v2.old/panel.png")).toThrow(
      /"\." in "v2\.old"/
    );
  });
});

/** Parses one name of `features/ui/assets/`. */
function parsed(fileName: string): ReturnType<typeof parseTags> {
  return parseTags(fileName, `features/ui/assets/${fileName}`);
}

describe("parseTags {max=N} (R12)", () => {
  it("reads {max=56} as the drawn size and drops it from the stem", () => {
    // Bug caught: the tag stays in the stem, so a name with a drawn size changes its key.
    expect(parsed("bow{max=56}.png")).toEqual({
      stem: "bow",
      nine: undefined,
      max: 56,
      note: undefined
    });
  });

  it("reads {nine} and {max} together, in either order", () => {
    // Bug caught: the last tag of the name wins, so one of the two is lost.
    const nine = { left: 24, top: 24, right: 24, bottom: 24 };

    for (const name of ["panel{nine=24}{max=56}.png", "panel{max=56}{nine=24}.png"]) {
      expect(parsed(name)).toEqual({ stem: "panel", nine, max: 56, note: undefined });
    }
  });

  it("keeps the whole name of a malformed max with the note that lists {max=N}", () => {
    // Bug caught: a {max=0} read as a drawn size of 0 packs the picture at 1 px.
    // `max=1,2` became the pair form in 2026-11-30-two-sizes; three numbers are still no form.
    for (const tag of ["max=", "max=0", "max=1,2,3"]) {
      expect(parsed(`bow{${tag}}.png`)).toEqual({
        stem: `bow{${tag}}`,
        nine: undefined,
        max: undefined,
        note:
          `kept the whole name of "features/ui/assets/bow{${tag}}.png": the tag "{${tag}}" is ` +
          "not {nine=N}, {nine=H,V}, {nine=L,T,R,B}, {max=N} or {max=N,M}."
      });
    }
  });

  it("refuses a decimal max with the advice that names {max=N}", () => {
    // Bug caught: the "." of the whole name would fake a folder in the key.
    expect(() => parsed("bow{max=1.5}.png")).toThrow(
      '[game] assets: "features/ui/assets/bow{max=1.5}.png" has the malformed tag "{max=1.5}", ' +
        'whose "." cannot stay in a key. Use {nine=N}, {nine=H,V}, {nine=L,T,R,B}, {max=N} or ' +
        "{max=N,M} with whole numbers."
    );
  });

  it("keeps the whole name of a max written twice, with its own note", () => {
    // Bug caught: one of two limits wins in silence, and the artist never learns which.
    expect(parsed("bow{max=5}{max=6}.png")).toEqual({
      stem: "bow{max=5}{max=6}",
      nine: undefined,
      max: undefined,
      note: 'kept the whole name of "features/ui/assets/bow{max=5}{max=6}.png": the tag {max} is written twice.'
    });
  });

  it("still refuses any other tag name", () => {
    // Bug caught: a reader that accepts every name turns a typo into a silent no-op.
    expect(() => parsed("bow{size=4}.png")).toThrow(/unknown tag "size"/);
  });
});

describe("parseTags {max=N,M} (T1, change 2026-11-30-two-sizes)", () => {
  it("reads {max=42,128} as the pair [42, 128] and drops it from the stem", () => {
    // Bug caught: the pair kept in the stem renames the key, or only one of its sizes reaches the scan.
    expect(parsed("bow{max=42,128}.png")).toEqual({
      stem: "bow",
      nine: undefined,
      max: [42, 128],
      note: undefined
    });
  });

  it("keeps the whole name of a pair out of order, with a 0, equal or missing a number", () => {
    // Bug caught: [128, 42] packs the large copy smaller than the small one; [0, 5] packs at 1 px; "4," reads as 4.
    for (const tag of ["max=128,42", "max=0,5", "max=42,42", "max=4,"]) {
      expect(parsed(`bow{${tag}}.png`)).toEqual({
        stem: `bow{${tag}}`,
        nine: undefined,
        max: undefined,
        note:
          `kept the whole name of "features/ui/assets/bow{${tag}}.png": the tag "{${tag}}" is ` +
          "not {nine=N}, {nine=H,V}, {nine=L,T,R,B}, {max=N} or {max=N,M}."
      });
    }
  });
});

describe("keyOf with {max=N} (R12)", () => {
  it("gives a name with a drawn size the key of the same name without it", () => {
    // Bug caught: adding the tag renames the key, and every Sprite of the game stops compiling.
    expect(keyOf("ui", "items/bow{max=56}.png", "features/ui/assets/items/bow{max=56}.png")).toBe(
      keyOf("ui", "items/bow.png", "features/ui/assets/items/bow.png")
    );
  });
});

describe("the large suffixes of the build side and the run side", () => {
  it("are the same pair in scan/keys.ts and manifest.ts", () => {
    // Bug caught: one side changes its suffix, so the pack writes `<key>#large` into `<bundle>@large` while the
    // runtime looks for another name, and no large copy is ever found.
    expect({ bundle: LARGE_BUNDLE, key: LARGE_KEY }).toEqual({
      bundle: RUN_LARGE_BUNDLE,
      key: RUN_LARGE_KEY
    });
  });
});
