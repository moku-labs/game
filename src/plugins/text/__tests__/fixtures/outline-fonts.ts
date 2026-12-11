/**
 * @file text plugin — the fixture fonts of the outline tests (F-TEXT-OUTLINE): Montserrat ExtraBold, digits, `/`, `×`
 * and `+`, exported at 48 px as MSDF with a `distanceRange` of 20 and of 6 (`tests/fixtures/outline-fonts`). At 13 px
 * the first holds an outline of 0.4 × 20 × 13 / 48 = 2.17, the second 0.65.
 */
import { readFileSync } from "node:fs";

/**
 * Reads one `.fnt` of the fixture folder.
 *
 * @param name - The file name.
 * @returns Its BMFont XML.
 */
function readFont(name: string): string {
  return readFileSync(
    new URL(`../../../../../tests/fixtures/outline-fonts/${name}`, import.meta.url),
    "utf8"
  );
}

/** The fixture font with a `distanceRange` of 20. */
export const outlineFontR20 = readFont("font-outline-r20.fnt");

/** The same face with a `distanceRange` of 6, as the game ships its fonts today. */
export const outlineFontR6 = readFont("font-outline-r6.fnt");
