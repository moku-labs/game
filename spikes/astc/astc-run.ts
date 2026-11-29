#!/usr/bin/env bun
/**
 * @file Atlas analysis on the A26: `bun astc-run.ts <out-dir> <apk> <data-dir>`. Installs the throwaway build
 * (studio.kitto.memorymissing.assets.debug), forwards DevTools on tcp:9444, injects `astc.js` (ASTC pass 2026-11-29:
 * block sizes, memory of screen art sets, load time, look), then uninstalls and removes the forward. Stops at once when another session's forward or app is in the way.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const SERIAL = "R5CY32V0J9M";
const PORT = 9444;
const APP = "studio.kitto.memorymissing.assets.debug";
const [out, apk, data] = process.argv.slice(2);
const ROUNDS = Number(process.env.ROUNDS ?? 3);
const RUN_MS = Number(process.env.RUN_MS ?? 7000);
const COOL = 33.5;
// ONLY=blocks,look runs those parts alone (a second pass after a fix)
const ONLY = new Set((process.env.ONLY ?? "blocks,memory,cold,load,look").split(","));

if (out === undefined || apk === undefined || data === undefined) {
  console.error("Usage: bun astc-run.ts <out-dir> <apk> <data-dir>");
  process.exit(2);
}

mkdirSync(out, { recursive: true });

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
const log = (line: string): void => {
  console.log(`${new Date().toISOString().slice(11, 19)} ${line}`);
};

async function adb(...words: string[]): Promise<string> {
  const child = Bun.spawn(["adb", "-s", SERIAL, ...words], { stderr: "pipe" });
  const text = await new Response(child.stdout).text();

  await child.exited;

  return text;
}

/** The AP, skin and battery temperatures, °C, as the thermal service reports them. */
async function thermal(): Promise<{ ap: number; skin: number; battery: number; raw: string }> {
  const text = await adb("shell", "dumpsys", "thermalservice");
  const current = text.slice(text.indexOf("Current temperatures from HAL"));
  const read = (name: string): number => Number(new RegExp(`mValue=([\\d.]+), mType=\\d+, mName=${name}`).exec(current)?.[1] ?? Number.NaN);

  return { ap: read("AP"), skin: read("SKIN"), battery: read("BAT"), raw: current.slice(0, 600) };
}

/** The app's memory as Android reports it, MB: total PSS, the GL and EGL trackers, the Graphics line of the summary. */
async function meminfo(): Promise<Record<string, number>> {
  const text = await adb("shell", "dumpsys", "meminfo", APP);
  const mb = (pattern: RegExp): number => Math.round((Number(pattern.exec(text)?.[1] ?? Number.NaN) / 1024) * 10) / 10;

  return {
    pss: mb(/TOTAL PSS:\s+(\d+)/),
    gl: mb(/GL mtrack\s+(\d+)/),
    egl: mb(/EGL mtrack\s+(\d+)/),
    graphics: mb(/Graphics:\s+(\d+)/),
    nativeHeap: mb(/Native Heap:\s+(\d+)/)
  };
}

const clock = async (): Promise<string> => (await adb("shell", "cat /sys/kernel/gpu/gpu_clock /sys/kernel/gpu/gpu_busy")).trim().replaceAll("\n", " ");

type Socket = { ws: WebSocket; next: number; waiting: Map<number, (m: Record<string, unknown>) => void> };

async function connect(): Promise<Socket> {
  const pages = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()) as Array<{ type: string; webSocketDebuggerUrl: string }>;
  const target = pages.find(entry => entry.type === "page");

  if (target === undefined) throw new Error("no page on 9444");

  const socket: Socket = { ws: new WebSocket(target.webSocketDebuggerUrl), next: 0, waiting: new Map() };

  socket.ws.addEventListener("message", event => {
    const message = JSON.parse(String(event.data)) as Record<string, unknown>;

    if (typeof message.id === "number") {
      socket.waiting.get(message.id)?.(message);
      socket.waiting.delete(message.id);
    }
  });
  await new Promise(resolve => socket.ws.addEventListener("open", resolve, { once: true }));

  return socket;
}

function send(socket: Socket, method: string, params: object = {}): Promise<Record<string, unknown>> {
  socket.next += 1;

  const id = socket.next;

  return new Promise(resolve => {
    socket.waiting.set(id, resolve);
    socket.ws.send(JSON.stringify({ id, method, params }));
  });
}

async function js<T>(socket: Socket, expression: string): Promise<T> {
  const answer = (await send(socket, "Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })) as {
    result?: { result?: { value?: T }; exceptionDetails?: unknown };
  };

  if (answer.result?.exceptionDetails !== undefined) throw new Error(JSON.stringify(answer.result.exceptionDetails).slice(0, 800));

  return answer.result?.result?.value as T;
}

/** Stops the run when the phone is not free: a forward of someone else, or a foreign app in front. */
async function guard(): Promise<void> {
  const child = Bun.spawn(["adb", "forward", "--list"]);
  const forwards = (await new Response(child.stdout).text()).trim();
  const reverse = (await adb("reverse", "--list")).trim();
  const focus = (await adb("shell", "dumpsys window | grep mCurrentFocus")).trim();

  log(`forwards: [${forwards}] reverse: [${reverse}] focus: ${focus}`);

  if (forwards !== "" || reverse !== "") throw new Error("the phone has a forward or a reverse: not free");
  // FRONT_OK=1: the coordinator said another game may stand in front and this pass only launches its own app over it.
  if (process.env.FRONT_OK !== "1" && /memorymissing|ticktoe/.test(focus) && !focus.includes(APP)) throw new Error("another game is in front: not free");
  if (/NotificationShade|Bouncer|Keyguard/i.test(focus)) throw new Error("the phone is locked");
}

async function cleanup(): Promise<void> {
  await adb("uninstall", APP);
  Bun.spawnSync(["adb", "-s", SERIAL, "forward", "--remove", `tcp:${PORT}`]);

  const child = Bun.spawn(["adb", "forward", "--list"]);
  const forwards = (await new Response(child.stdout).text()).trim();
  const packages = (await adb("shell", "pm list packages | grep -i -E 'kitto|moku'")).trim().replaceAll("\n", " ");

  log(`cleanup: forwards [${forwards}] packages [${packages}]`);
  await adb("shell", "input", "keyevent", "KEYCODE_HOME");
}

/** Starts the app cold, forwards its DevTools, taps the splash, waits on the home screen; answers the page. */
async function launch(): Promise<Socket> {
    await adb("shell", "input", "keyevent", "KEYCODE_WAKEUP");
    await adb("shell", "monkey", "-p", APP, "-c", "android.intent.category.LAUNCHER", "1");

    let pid = "";

    for (let attempt = 0; attempt < 30 && pid === ""; attempt += 1) {
      await sleep(1000);
      pid = (await adb("shell", "pidof", APP)).trim();
    }

    if (pid === "") throw new Error("the app did not start");

    await sleep(3000);
    await adb("forward", `tcp:${PORT}`, `localabstract:webview_devtools_remote_${pid}`);

    let page: Socket | undefined;

    for (let attempt = 0; attempt < 30 && page === undefined; attempt += 1) {
      try {
        page = await connect();
      } catch {
        await sleep(1000);
      }
    }

    if (page === undefined) throw new Error("no DevTools page");

    for (let attempt = 0; attempt < 60; attempt += 1) {
      if (await js<boolean>(page, "typeof game === 'object' && game.renderer.host.ready()")) break;
      await sleep(1000);
    }

    await sleep(8000);
    // The splash waits for a tap.
    await adb("shell", "input", "tap", "540", "1300");
    await sleep(20_000);
    log(`path ${await js<string>(page, "game.flow.state().path")}`);

    return page;
}

const results: Record<string, unknown> = { started: new Date().toISOString() };
const save = (): void => writeFileSync(path.join(out, `astc${process.env.ONLY ? "-" + process.env.ONLY.replaceAll(",", "-") : ""}.json`), JSON.stringify(results, null, 1));
let waker: ReturnType<typeof setInterval> | undefined;

try {
  await guard();
  results.thermalStart = await thermal();
  log(`thermal AP ${(results.thermalStart as { ap: number }).ap}`);

  // Timing needs a cool phone: cool with the app closed, before it starts.
  for (let wait = 0; ONLY.has("load") && wait < 60; wait += 1) {
    const t = await thermal();

    if (t.ap <= COOL) break;
    if (wait === 59) throw new Error(`did not cool: AP ${t.ap}`);
    log(`cooling: AP ${t.ap}`);
    await sleep(15_000);
  }
  log((await adb("install", "-r", apk)).trim().split("\n").pop() ?? "");
  waker = setInterval(() => void adb("shell", "input", "keyevent", "KEYCODE_WAKEUP"), 15_000);
  let page = await launch();

  await js(page, readFileSync(path.join(import.meta.dir, "astc.js"), "utf8"));
  results.facts = await js(page, "({ path: game.flow.state().path, stats: game.renderer.stats() })");
  results.blocks = await js(page, ONLY.has("blocks") ? "__astc.blocks()" : "__astc.blocks().then(() => 'skipped')");
  log(`blocks ${JSON.stringify(results.blocks).slice(0, 400)}`);
  save();

  // Memory: each screen's art set allocated on its own, in each format; Graphics before and after.
  const sets = JSON.parse(readFileSync(path.join(data, "sets.json"), "utf8")) as Record<string, { set: number[][] }>;
  const memory: unknown[] = (results.memory = []);
  const kinds = ["rgba8", "astc4", "astc6", "astc8"];

  for (let round = 0; round < (ONLY.has("memory") ? 2 : 0); round += 1)
    for (const state of ["ward", "memory1", "album27"])
      for (let k = 0; k < kinds.length; k += 1) {
        const kind = kinds[(k + round * 2) % kinds.length] as string;

        await sleep(2500);
        const before = await meminfo();
        const made = await js(page, `__astc.alloc(${JSON.stringify(sets[state]?.set)}, "${kind}")`);

        await sleep(2500);
        const after = await meminfo();

        await js(page, "__astc.free()");
        memory.push({ round, state, kind, made, before, after, graphics: Math.round((after.graphics - before.graphics) * 10) / 10, gl: Math.round(((after.gl ?? 0) - (before.gl ?? 0)) * 10) / 10 });
        log(`mem ${round} ${state} ${kind}: ${JSON.stringify(made)} Graphics ${before.graphics} -> ${after.graphics}`);
        save();
      }

  // Cold: one fresh process per format, the album set (27 cards) alone; Graphics before and after.
  const cold: unknown[] = (results.cold = []);

  for (const kind of ONLY.has("cold") ? ["astc4", "rgba8", "astc6", "astc8"] : []) {
    await adb("shell", "am", "force-stop", APP);
    Bun.spawnSync(["adb", "-s", SERIAL, "forward", "--remove", `tcp:${PORT}`]);
    page.ws.close();
    page = await launch();
    await js(page, readFileSync(path.join(import.meta.dir, "astc.js"), "utf8"));
    await js(page, "__astc.blocks().then(() => true)");
    await sleep(3000);
    const before = await meminfo();
    const made = await js(page, `__astc.alloc(${JSON.stringify(sets.album27?.set)}, "${kind}")`);

    await sleep(3000);
    const after = await meminfo();

    await sleep(3000);
    const later = await meminfo();

    cold.push({ kind, made, before, after, later, graphics: Math.round((after.graphics - before.graphics) * 10) / 10, graphicsLater: Math.round((later.graphics - before.graphics) * 10) / 10 });
    log(`cold ${kind}: ${JSON.stringify(made)} Graphics ${before.graphics} -> ${after.graphics} -> ${later.graphics}`);
    save();
  }

  // Load time: cool first, then alternate WebP decode + upload and ASTC upload.
  results.thermalLoad = await thermal();
  if (ONLY.has("load") && (results.thermalLoad as { ap: number }).ap > COOL + 1.5) throw new Error(`too warm for timing: AP ${(results.thermalLoad as { ap: number }).ap}`);

  const items = JSON.parse(readFileSync(path.join(data, "load.json"), "utf8")) as Array<{ id: string }>;
  const load: Record<string, Record<string, number[]>> = (results.load = {});

  for (const item of ONLY.has("load") ? items : []) {
    await js(page, `__astc.put(${JSON.stringify(item.id)}, ${JSON.stringify(item)})`);
    load[item.id] = { webp: [], astc: [] };
    for (let i = 0; i < 7; i += 1)
      for (const kind of i % 2 === 0 ? ["webp", "astc"] : ["astc", "webp"]) {
        load[item.id]?.[kind]?.push(await js<number>(page, `__astc.load(${JSON.stringify(item.id)}, "${kind}")`));
        await sleep(300);
      }
    log(`load ${item.id}: ${JSON.stringify(load[item.id])}`);
    save();
  }

  // Look: every crop 1:1 over grey and over dark, as the phone's GPU decodes it.
  const crops = JSON.parse(readFileSync(path.join(data, "look.json"), "utf8")) as Array<{ id: string }>;

  for (const crop of ONLY.has("look") ? crops : [])
    for (const kind of ["png", "astc4", "astc8"]) {
      const url = await js<string>(page, `__astc.look(${JSON.stringify(crop)}, "${kind}")`);

      writeFileSync(path.join(out, `a26-${crop.id}-${kind}.png`), Buffer.from(url.slice(url.indexOf(",") + 1), "base64"));
    }
  log("look shots saved");

  results.thermalEnd = await thermal();
  results.meminfo = await meminfo();
  save();
} catch (error) {
  log(`FAILED: ${String(error)}`);
  results.error = String(error);
  save();
} finally {
  if (waker !== undefined) clearInterval(waker);
  if (results.error === undefined || !String(results.error).includes("not free")) await cleanup();
  process.exit(results.error === undefined ? 0 : 1);
}
