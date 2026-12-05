/**
 * @file renderer plugin — the harness of the pipeline Worker tests (F258). Not a test file. It gives the page what the
 * runner needs to try a run: an engine id, `navigator.gpu`, a fake `Worker` that records what it is sent and lets the
 * test answer for it, a fake `fetch` that serves `pipelines.json` (or holds it, or 404s), and the document's base URL.
 * `vi.unstubAllGlobals()` takes it all down again.
 */
import { vi } from "vitest";
import type { WorkerMessage } from "../pipelines/types";
import s1 from "./fixtures/pipelines-s1.json";
import type { MockRenderer } from "./mock-renderer";

/** The engine id the fixture was stamped with. */
export const ENGINE = "0.15.231+9c41e0";

/** A fake Worker: what it was made from, what it was sent, whether it was terminated; the test answers for it. */
export class FakeWorker extends EventTarget {
  public readonly posted: unknown[] = [];
  public terminated = false;

  public constructor(public readonly url: string) {
    super();
  }

  public postMessage(message: unknown): void {
    this.posted.push(message);
  }

  public terminate(): void {
    this.terminated = true;
  }

  /**
   * Answers as the Worker would.
   *
   * @param message - The message.
   */
  public send(message: WorkerMessage): void {
    this.dispatchEvent(new MessageEvent("message", { data: message }));
  }

  /**
   * Fires an event of the Worker itself: `"error"` or `"messageerror"`.
   *
   * @param type - The event.
   */
  public fire(type: "error" | "messageerror"): void {
    this.dispatchEvent(new Event(type));
  }
}

/** What the page serves and has, and the handles a test drives. */
export type PipelinesPage = {
  /** Every Worker made, in order. */
  workers: FakeWorker[];
  /** The last Worker made. */
  worker(): FakeWorker;
  /** Every URL fetched. */
  fetched: string[];
  /** Answers a held fetch. */
  release(): void;
};

/** What a test changes of the page. */
export type PageOptions = {
  /** The JSON served; `"missing"` for a 404, `"broken"` for a body that is no JSON. The fixture when left out. */
  file?: unknown;
  /** The fetch waits for `release()` or the abort. */
  hold?: boolean;
  /** The engine id; `undefined` for a page without one. */
  engine?: string | undefined;
  /** `__MOKU_GAME_PIPELINES__`: the page ships the file. Default true. */
  ships?: boolean;
  /** `navigator.gpu` is there. Default true. */
  gpu?: boolean;
  /** `"throws"`: `new Worker` throws; `"none"`: no `Worker` at all. */
  worker?: "ok" | "throws" | "none";
  /** The document's base URL. */
  base?: string;
  /** The page's `location.search`. */
  search?: string;
  /** What `getPreferredCanvasFormat()` answers. Default `"bgra8unorm"`. */
  format?: GPUTextureFormat;
};

/**
 * A copy of the fixture file.
 *
 * @returns The parsed JSON of `fixtures/pipelines-s1.json`.
 */
export function fixtureFile(): typeof s1 {
  return structuredClone(s1);
}

/** What the runner reads of a response. */
type FakeResponse = { ok: boolean; json(): Promise<unknown> };

/**
 * The response of the fake fetch: settled in microtasks, so a test's fake timers never hold it.
 *
 * @param file - What the page serves.
 * @returns The response.
 */
function responseOf(file: unknown): FakeResponse {
  if (file === "missing") return { ok: false, json: () => Promise.reject(new Error("404")) };
  if (file === "broken") return { ok: true, json: () => Promise.reject(new SyntaxError("<html>")) };

  return { ok: true, json: () => Promise.resolve(structuredClone(file)) };
}

/**
 * Gives the page of a mock renderer (made, not started) what the runner of the pipeline Worker needs.
 *
 * @param mock - The mock renderer.
 * @param options - What the page serves and has.
 * @returns The handles.
 */
export function pipelinesPage(mock: MockRenderer, options: PageOptions = {}): PipelinesPage {
  const workers: FakeWorker[] = [];
  const fetched: string[] = [];
  const held = { release: (): void => undefined };
  const file = "file" in options ? options.file : fixtureFile();

  if (mock.dom !== undefined) {
    Object.assign(mock.dom.document, { baseURI: options.base ?? "https://game.test/index.html" });
  }

  vi.stubGlobal("__MOKU_GAME_ENGINE__", "engine" in options ? options.engine : ENGINE);
  vi.stubGlobal("__MOKU_GAME_PIPELINES__", options.ships ?? true);
  vi.stubGlobal("location", { search: options.search ?? "" });
  vi.stubGlobal(
    "navigator",
    options.gpu === false
      ? {}
      : { gpu: { getPreferredCanvasFormat: () => options.format ?? "bgra8unorm" } }
  );
  vi.stubGlobal(
    "Worker",
    options.worker === "none"
      ? undefined
      : class extends FakeWorker {
          public constructor(url: string) {
            if (options.worker === "throws") throw new Error("Worker blocked by the page's CSP");

            super(url);
            workers.push(this);
          }
        }
  );
  vi.stubGlobal("fetch", (url: URL, init: { signal: AbortSignal }): Promise<FakeResponse> => {
    fetched.push(url.href);

    if (options.hold !== true) return Promise.resolve(responseOf(file));

    return new Promise((resolve, reject) => {
      held.release = () => resolve(responseOf(file));
      init.signal.addEventListener("abort", () => reject(new Error("aborted")));
    });
  });
  // The fake Pixi's module has no version; the real one's is the fixture's.
  Object.assign(mock.pixi.module, { VERSION: "8.22.0" });

  return {
    workers,
    worker: () => {
      const worker = workers.at(-1);

      if (worker === undefined) throw new Error("no Worker was made");

      return worker;
    },
    fetched,
    release: () => held.release()
  };
}

/** Lets the runner's promises (the fetch, the parse) and the host's init run. */
export async function settlePage(): Promise<void> {
  for (let index = 0; index < 40; index += 1) await Promise.resolve();
}
