#!/usr/bin/env bun
/**
 * @file Atlas analysis on the A26: `bun a26-run.ts <out-dir> <apk>`. Installs the throwaway build
 * (studio.kitto.memorymissing.assets.debug), forwards DevTools on tcp:9444, injects `bench.js`, runs every variant in
 * three alternating rounds with the GPU clock read before each, takes the shots, then uninstalls and removes the
 * forward. Stops at once when another session's forward or app is in the way.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const SERIAL = "R5CY32V0J9M";
const PORT = 9444;
const APP = "studio.kitto.memorymissing.assets.debug";
const [out, apk] = process.argv.slice(2);
const ROUNDS = Number(process.env.ROUNDS ?? 3);
const RUN_MS = Number(process.env.RUN_MS ?? 7000);
const COOL = 33.5;

if (out === undefined || apk === undefined) {
  console.error("Usage: bun a26-run.ts <out-dir> <apk>");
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
  if (/memorymissing|ticktoe/.test(focus) && !focus.includes(APP)) throw new Error("another game is in front: not free");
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

const results: Record<string, unknown> = { started: new Date().toISOString(), rounds: [] as unknown[], thermal: [] as unknown[] };
const save = (): void => writeFileSync(path.join(out, "run.json"), JSON.stringify(results, null, 1));
let waker: ReturnType<typeof setInterval> | undefined;

try {
  await guard();
  results.thermalStart = await thermal();
  log(`thermal ${JSON.stringify(results.thermalStart).slice(0, 80)}`);

  log((await adb("install", "-r", apk)).trim().split("\n").pop() ?? "");
  await adb("shell", "input", "keyevent", "KEYCODE_WAKEUP");
  await adb("shell", "monkey", "-p", APP, "-c", "android.intent.category.LAUNCHER", "1");
  waker = setInterval(() => void adb("shell", "input", "keyevent", "KEYCODE_WAKEUP"), 50_000);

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
  log(`path ${await js<string>(page, "game.flow.state().path")}`);
  // The splash waits for a tap.
  await adb("shell", "input", "tap", "540", "1300");
  await sleep(25_000);
  log(`path ${await js<string>(page, "game.flow.state().path")}`);

  await js(page, readFileSync(path.join(import.meta.dir, "bench.js"), "utf8"));
  results.factsBefore = await js(page, "__ab.findEntity(), __ab.facts()");
  results.meminfoBefore = await meminfo();
  results.usageBefore = await js(page, "JSON.parse(JSON.stringify(game.assets.usage()))").catch(error => String(error));
  results.built = await js(page, "__ab.build({ layers: 4 })");
  results.astc = await js(page, "(() => { try { return __ab.astc(); } catch (e) { return String(e); } })()");
  results.factsAfterBuild = await js(page, "__ab.facts()");
  log(`built ${Object.keys(results.built as object).length} variants; astc ${JSON.stringify(results.astc)}`);
  save();

  // Cool down before measuring.
  await js(page, "__ab.hide()");
  // The app goes to the background while the phone cools, so nothing draws; the launcher is in front meanwhile.
  await adb("shell", "input", "keyevent", "KEYCODE_HOME");
  for (let wait = 0; wait < 50; wait += 1) {
    const now = await thermal();

    if (now.ap <= COOL || Number.isNaN(now.ap)) break;
    log(`cooling: AP ${now.ap} skin ${now.skin}`);
    await sleep(30_000);
  }
  await adb("shell", "monkey", "-p", APP, "-c", "android.intent.category.LAUNCHER", "1");
  await sleep(6000);
  if ((await adb("shell", "pidof", APP)).trim() !== pid) throw new Error("the app was restarted while cooling");
  log(`back in front: path ${await js<string>(page, "game.flow.state().path")}`);

  const names = ["", ...Object.keys(results.built as object), ...((results.astc as { ok?: boolean }).ok ? ["tex-rgba8", "tex-astc4x4"] : [])];
  // The GPU clock, sampled all through the run on the phone's own wall clock.
  const samples: Array<[number, number, number]> = [];
  const sampler = Bun.spawn(
    ["adb", "-s", SERIAL, "shell", 'while true; do echo "$(date +%s%N) $(cat /sys/kernel/gpu/gpu_clock) $(cat /sys/kernel/gpu/gpu_busy)"; sleep 0.03; done'],
    { stdout: "pipe" }
  );

  void (async () => {
    let rest = "";

    for await (const chunk of sampler.stdout as unknown as AsyncIterable<Uint8Array>) {
      rest += new TextDecoder().decode(chunk);

      const lines = rest.split("\n");

      rest = lines.pop() ?? "";
      for (const line of lines) {
        const [ns, khz, busy] = line.trim().split(/\s+/);

        if (ns !== undefined && khz !== undefined) samples.push([Number(ns.slice(0, -6)), Number(khz) / 1000, Number.parseInt(busy ?? "0", 10)]);
      }
    }
  })();

  /** The clock sample in force at a wall-clock time, MHz. */
  const clockAt = (time: number, from: { at: number }): number => {
    while (from.at + 1 < samples.length && (samples[from.at + 1]?.[0] ?? Infinity) <= time) from.at += 1;

    return samples[from.at]?.[1] ?? Number.NaN;
  };
  const median = (list: number[]): number => {
    const sorted = [...list].sort((a, b) => a - b);

    return Math.round((sorted[Math.floor(sorted.length / 2)] ?? Number.NaN) * 100) / 100;
  };

  for (let round = 0; round < ROUNDS; round += 1) {
    const order = round % 2 === 0 ? names : [...names].reverse();
    const temp = await thermal();
    const rows: unknown[] = [];

    (results.thermal as unknown[]).push({ round, ap: temp.ap, skin: temp.skin, battery: temp.battery });
    log(`round ${round}: AP ${temp.ap} skin ${temp.skin}`);

    for (const name of order) {
      const run = await js<{ t: number[]; gpu: number[]; work: number[]; draws: number[]; ticks: number }>(page, `__ab.runFor(${JSON.stringify(name)}, ${RUN_MS})`);

      await sleep(300);

      const cursor = { at: 0 };
      const tail = Math.floor(run.gpu.length * 0.4);
      const frames = run.gpu.map((gpu, index) => ({ gpu, mhz: clockAt(run.t[index] ?? 0, cursor), work: run.work[index] ?? 0 })).slice(tail).filter(frame => frame.gpu >= 0 && frame.mhz > 0);
      const row = {
        name,
        frames: frames.length,
        gpu: median(frames.map(frame => frame.gpu)),
        mhz: median(frames.map(frame => frame.mhz)),
        norm: median(frames.map(frame => (frame.gpu * frame.mhz) / 949)),
        work: median(frames.map(frame => frame.work)),
        draws: median(run.draws.slice(tail)),
        fps: Math.round((run.gpu.length / RUN_MS) * 1000)
      };

      rows.push({ ...row, raw: { t0: run.t[0], gpu: run.gpu, dt: run.t.map((time, index) => time - (run.t[index - 1] ?? time)) } });
      log(`  ${name.padEnd(20)} norm ${row.norm} gpu ${row.gpu} @ ${row.mhz} MHz work ${row.work} draws ${row.draws} fps ${row.fps} n ${row.frames}`);
    }

    (results.rounds as unknown[]).push(rows);
    save();
    await js(page, "__ab.hide()");
    await sleep(4000);
  }

  sampler.kill();
  results.clockSamples = samples.length;

  results.thermalEnd = await thermal();
  results.factsEnd = await js(page, "__ab.facts()");

  for (const name of names.filter(entry => entry !== "")) {
    const url = await js<string>(page, `__ab.shot(${JSON.stringify(name)}, [0, 0, 768, 900])`);

    if (url === "") log(`  shot ${name}: empty`);

    writeFileSync(path.join(out, `a26-${name}.png`), Buffer.from(url.slice(url.indexOf(",") + 1), "base64"));
  }

  await js(page, "__ab.hide(), __ab.backdrop(false)");
  log("shots saved");

  // Memory as the device reports it: 4 textures of each kind, read after a 4 s gap without frames.
  const memory: unknown[] = [];
  const read = async (label: string, extra: object = {}): Promise<void> => {
    await sleep(4000);

    const row = { label, ...(await meminfo()), engine: await js<number>(page as Socket, "game.renderer.stats().textureMb"), ...extra };

    memory.push(row);
    log(`  mem ${JSON.stringify(row)}`);
  };

  await read("base");
  for (const kind of ["rgba8-2048", "rgba8-1024", "astc4x4-2048", "rgba8-1024", "astc4x4-2048", "rgba8-2048"]) {
    const made = await js<object>(page, `__ab.memMake(${JSON.stringify(kind)}, 4)`);

    await read(`4 x ${kind}`, { made });
    await js(page, "__ab.memFree()");
    await read(`freed ${kind}`);
  }

  results.memory = memory;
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
