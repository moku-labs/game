/** @file Mac check of astc.js: a `game` shim over the real Pixi module, then the script as the phone runs it. */
import * as PIXI from "pixi.js";

(globalThis as unknown as { game: unknown }).game = { renderer: { host: { pixi: () => PIXI } } };
const text = await (await fetch("/astc.js")).text();

(0, eval)(text);
(globalThis as unknown as { ready: boolean }).ready = true;
