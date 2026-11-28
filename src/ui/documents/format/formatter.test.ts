// T-M4-13 — the JavaScript formatter's client, with the real Prettier run in-process behind a fake worker.
import { afterEach, describe, expect, it, vi } from "vitest";
import * as prettier from "prettier/standalone";
import * as babel from "prettier/plugins/babel";
import * as estree from "prettier/plugins/estree";
import {
  createFormatter,
  DROPPED,
  FORMAT_MAX,
  type FormatRequest,
  type FormatResponse,
  type WorkerLike,
} from "./formatter";

/** A worker that formats like formatWorker.ts, optionally never answering. */
function fakeWorker(stuck = false) {
  const made: WorkerLike[] = [];
  const make = (): WorkerLike => {
    const w: WorkerLike = {
      onmessage: null,
      onerror: null,
      terminate: vi.fn(),
      postMessage: ({ id, text }: FormatRequest) => {
        if (stuck) return;
        void prettier
          .format(text, { parser: "babel", plugins: [babel, estree], printWidth: 100 })
          .then(
            (t): FormatResponse => ({ id, ok: true, text: t }),
            (err: { message: string; loc?: { start?: { line?: number } } }): FormatResponse => ({
              id,
              ok: false,
              message: err.message.split("\n")[0]!,
              line: err.loc?.start?.line ?? null,
            }),
          )
          .then((data) => w.onmessage?.({ data } as MessageEvent<FormatResponse>));
      },
    };
    made.push(w);
    return w;
  };
  return { make, made };
}

afterEach(() => vi.useRealTimers());

describe("formatter", () => {
  it("formats minified code into indented lines", async () => {
    const format = createFormatter(fakeWorker().make);
    const r = await format("function f(a,b){if(a){return b}else{return [1,2,3].map(x=>x*2)}}");
    expect(r).toEqual({
      ok: true,
      text: "function f(a, b) {\n  if (a) {\n    return b;\n  } else {\n    return [1, 2, 3].map((x) => x * 2);\n  }\n}\n",
    });
  });

  it("reports a syntax error with its line", async () => {
    const format = createFormatter(fakeWorker().make);
    const r = await format("let a = 1;\nlet b = ;\n");
    expect(r.ok).toBe(false);
    expect(r.ok === false && r.line).toBe(2);
  });

  it("shares a waiting request for the same text, caches results, and refuses very large files", async () => {
    const w = fakeWorker();
    const format = createFormatter(w.make);
    const [a, b] = await Promise.all([format("a=1"), format("a=1")]);
    expect(a).toEqual(b);
    const posted = vi.spyOn(w.made[0]!, "postMessage");
    expect(await format("a=1")).toEqual(a); // from the cache
    expect(posted).not.toHaveBeenCalled();
    expect(w.made).toHaveLength(1);
    expect(await format("x".repeat(FORMAT_MAX + 1))).toMatchObject({ ok: false, line: null });
  });

  it("runs one request at a time; one no longer wanted is dropped before it starts (F-T-M4-13-02)", async () => {
    const w = fakeWorker();
    const format = createFormatter(w.make);
    const abort = new AbortController();
    const first = format("a=1");
    const dropped = format("b=2", abort.signal);
    abort.abort();
    expect((await first).ok).toBe(true);
    expect(await dropped).toBe(DROPPED);
  });

  it("a request aborted and asked for again (a tab shown again) still gets its result (F-M4-Q-07)", async () => {
    const w = fakeWorker();
    const format = createFormatter(w.make);
    const first = format("a=1");
    const gone = new AbortController();
    const earlier = format("b=2", gone.signal); // queued behind the first
    gone.abort(); // the tab was hidden
    const again = format("b=2", new AbortController().signal); // and shown again
    expect((await first).ok).toBe(true);
    expect((await again).ok).toBe(true);
    expect((await earlier).ok).toBe(true); // shared: the job ran
  });

  it("gives up after the timeout counted from its start; the queue goes on with a new worker", async () => {
    vi.useFakeTimers();
    let stuck = true;
    const made: WorkerLike[] = [];
    const make = (): WorkerLike => {
      const real = fakeWorker().make();
      const w: WorkerLike = {
        ...real,
        terminate: vi.fn(),
        postMessage: (m) => {
          if (!stuck) {
            real.onmessage = (e) => w.onmessage?.(e);
            real.postMessage(m);
          }
        },
      };
      made.push(w);
      return w;
    };
    const format = createFormatter(make, 1000);
    const slow = format("slow()");
    const next = format("next()");
    await vi.advanceTimersByTimeAsync(999);
    stuck = false;
    await vi.advanceTimersByTimeAsync(1);
    expect(await slow).toEqual({ ok: false, message: "formatting took too long", line: null });
    expect(made[0]!.terminate).toHaveBeenCalled();
    vi.useRealTimers();
    expect((await next).ok).toBe(true); // on a new worker, not failed with the stuck one
    expect(made).toHaveLength(2);
  });

  it("ends the worker after a while without work, and starts a new one when needed", async () => {
    vi.useFakeTimers();
    const made: WorkerLike[] = [];
    const make = (): WorkerLike => {
      const w: WorkerLike = {
        onmessage: null,
        onerror: null,
        terminate: vi.fn(),
        postMessage: ({ id, text }) =>
          queueMicrotask(() =>
            w.onmessage?.({ data: { id, ok: true, text } } as MessageEvent<FormatResponse>),
          ),
      };
      made.push(w);
      return w;
    };
    const format = createFormatter(make, 15_000, 1000);
    await format("a");
    await vi.advanceTimersByTimeAsync(999);
    expect(made[0]!.terminate).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(made[0]!.terminate).toHaveBeenCalled();
    await format("b");
    expect(made).toHaveLength(2);
  });
});
