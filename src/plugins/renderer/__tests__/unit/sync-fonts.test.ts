import { afterEach, describe, expect, it, vi } from "vitest";
import type { PixiTexture } from "../../types";
import { FakeBitmapFont, FakeTexture, fakeCache } from "../fake-pixi";
import { createMockRenderer, type MockRenderer } from "../mock-renderer";

afterEach(() => {
  vi.unstubAllGlobals();
});

const bmfontText = "info face=Hud\nchar id=65";
const bmfontXml = '<font><info face="Hud" /></font>';

async function started(): Promise<MockRenderer> {
  const mock = createMockRenderer();

  await mock.start();

  return mock;
}

function texture(): PixiTexture {
  return new FakeTexture({}) as unknown as PixiTexture;
}

describe("sync fonts", () => {
  // Bug (F-UNLOAD-DRAWN): a label built after its font's bundle went took glyphs of the freed page from Pixi's cache.
  it("forgets a font whose page is destroyed, and no other", async () => {
    const mock = await started();
    const page = texture();

    mock.api.sync.fonts.install("hud.body", bmfontText, page);
    mock.api.sync.fonts.install("hud.digits", bmfontText, texture());
    mock.api.sync.textures.destroy(page);

    expect(mock.api.sync.fonts.installed("hud.body")).toBe(false);
    expect(fakeCache.entries.has("hud.body-bitmap")).toBe(false);
    expect(mock.api.sync.fonts.installed("hud.digits")).toBe(true);
  });

  it("installs a BMFont text file under its asset key", async () => {
    const mock = await started();
    const page = texture();

    expect(mock.api.sync.fonts.installed("hud.body")).toBe(false);

    mock.api.sync.fonts.install("hud.body", bmfontText, page);

    expect(mock.api.sync.fonts.installed("hud.body")).toBe(true);
    expect(FakeBitmapFont.made).toHaveLength(1);
    expect(FakeBitmapFont.made[0]?.data).toEqual({
      chars: { text: true },
      pages: ["page.png"],
      fontFamily: "face=Hud"
    });
    expect(FakeBitmapFont.made[0]?.textures).toEqual([page]);
    expect(fakeCache.entries.get("hud.body-bitmap")).toBe(FakeBitmapFont.made[0]);
  });

  it("draws a loaded font from the line top, where BMFont measures yoffset from", async () => {
    const mock = await started();
    const fnt = JSON.stringify({
      chars: { A: {} },
      pages: [{ id: 0 }],
      fontSize: 48,
      lineHeight: 57,
      baseLineOffset: 12
    });

    mock.api.sync.fonts.install("ui.font-display", fnt, texture());

    const font = FakeBitmapFont.made[0];

    // Pixi would start the line 57 - 45 = 12 units low and centre it by (57 - 48) / 2 more.
    expect(font?.baseLineOffset).toBe(0);
    expect(font?.fontMetrics.fontSize).toBe(57);
    expect(font?.lineHeight).toBe(57);
  });

  it("reads a BMFont XML file and a BMFont JSON file", async () => {
    const mock = await started();

    mock.api.sync.fonts.install("hud.xml", bmfontXml, texture());
    mock.api.sync.fonts.install(
      "hud.json",
      '{ "chars": { "A": {} }, "pages": [{ "id": 0 }] }',
      texture()
    );

    expect(FakeBitmapFont.made[0]?.data).toEqual({
      chars: { xml: true },
      pages: ["page.png"],
      fontFamily: "<font>"
    });
    expect(FakeBitmapFont.made[1]?.data).toEqual({ chars: { A: {} }, pages: [{ id: 0 }] });
    expect(mock.api.sync.fonts.installed("hud.json")).toBe(true);
  });

  it("replaces a font that was installed under the same key", async () => {
    const mock = await started();

    mock.api.sync.fonts.install("hud.body", bmfontText, texture());
    mock.api.sync.fonts.install("hud.body", bmfontXml, texture());

    expect(FakeBitmapFont.made).toHaveLength(2);
    expect(fakeCache.entries.get("hud.body-bitmap")).toBe(FakeBitmapFont.made[1]);
  });

  it("refuses a file that is neither BMFont text, XML nor JSON", async () => {
    const mock = await started();

    expect(() => mock.api.sync.fonts.install("hud.body", "nonsense", texture())).toThrow(
      '[game] Font "hud.body" is not a BMFont file.\n' +
        "  Export it as .fnt (BMFont text or XML) or as BMFont JSON."
    );
  });

  it("refuses to install a font while nothing can draw", async () => {
    const mock = createMockRenderer({ dom: false });

    await mock.start();

    expect(() => mock.api.sync.fonts.install("hud.body", bmfontText, texture())).toThrow(
      "[game] Fonts need a renderer.\n  Call fonts.install after renderer.host.ready()."
    );
    expect(mock.api.sync.fonts.installed("hud.body")).toBe(false);
  });

  it("forgets the installed fonts when the renderer stops", async () => {
    const mock = await started();

    mock.api.sync.fonts.install("hud.body", bmfontText, texture());
    mock.stop();

    expect(mock.api.sync.fonts.installed("hud.body")).toBe(false);
    expect(fakeCache.has("hud.body-bitmap")).toBe(false);
    expect(FakeBitmapFont.made.at(-1)?.destroyed).toBe(true);
  });
});
