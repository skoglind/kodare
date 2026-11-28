// The JavaScript formatter's client (REQ-DOC-22, D-059, T-M4-13): one Web Worker (formatWorker.ts), started on first
// use and ended after a minute without work. Requests run one at a time, in order; one no longer wanted (its tab left,
// its text changed) is dropped before it starts. The time limit counts from when a request starts, and a request
// over it ends the worker (started again for the next one) without failing the others, which run on the new one
// (F-T-M4-13-02). Results are kept in a small cache bounded by size (F-T-M4-13-06).

export interface FormatRequest {
  id: number;
  text: string;
}

export type FormatResponse =
  | { id: number; ok: true; text: string }
  | { id: number; ok: false; message: string; line: number | null };

export type FormatResult =
  { ok: true; text: string } | { ok: false; message: string; line: number | null };

/** Larger files are not formatted (shown as written, with a note). */
export const FORMAT_MAX = 2 * 1024 * 1024;
/** A format that runs longer than this is given up. */
export const FORMAT_TIMEOUT_MS = 15_000;
/** The worker ends after this long without work. */
export const FORMAT_IDLE_MS = 60_000;
/** The cache keeps results up to this many characters of input and output together. */
const CACHE_CHARS = 8 * 1024 * 1024;

export type FormatJs = (text: string, signal?: AbortSignal) => Promise<FormatResult>;

export interface WorkerLike {
  postMessage(message: FormatRequest): void;
  terminate(): void;
  onmessage: ((e: MessageEvent<FormatResponse>) => void) | null;
  onerror: ((e: ErrorEvent) => void) | null;
}

/** The result when a request was dropped before it ran (its caller no longer wants it). */
export const DROPPED: FormatResult = { ok: false, message: "no longer needed", line: null };

interface Job {
  text: string;
  /**
   * The signals of everyone waiting for it; null when one of them cannot cancel. It is dropped only when all of them
   * have aborted: a tab shown again asks for the same text while its earlier request is aborted (F-M4-Q-07).
   */
  signals: AbortSignal[] | null;
  resolve(r: FormatResult): void;
}

const unwanted = (job: Job): boolean => job.signals !== null && job.signals.every((s) => s.aborted);

export function createFormatter(
  makeWorker: () => WorkerLike,
  timeoutMs = FORMAT_TIMEOUT_MS,
  idleMs = FORMAT_IDLE_MS,
): FormatJs {
  let worker: WorkerLike | null = null;
  let next = 1;
  const queue: Job[] = [];
  let running: { id: number; job: Job; timer: ReturnType<typeof setTimeout> } | null = null;
  let idle: ReturnType<typeof setTimeout> | undefined;
  const cache = new Map<string, FormatResult>();
  let cached = 0;

  const remember = (text: string, r: FormatResult) => {
    // Interrupted runs and dropped requests are not remembered (the next view tries again).
    if (!r.ok && r.line === null) return;
    const size = text.length + (r.ok ? r.text.length : 0);
    if (size > CACHE_CHARS) return;
    cache.set(text, r);
    cached += size;
    for (const [k, v] of cache) {
      if (cached <= CACHE_CHARS) break;
      cache.delete(k);
      cached -= k.length + (v.ok ? v.text.length : 0);
    }
  };

  const stop = () => {
    worker?.terminate();
    worker = null;
  };

  const finish = (r: FormatResult) => {
    if (!running) return;
    clearTimeout(running.timer);
    const { job } = running;
    running = null;
    remember(job.text, r);
    job.resolve(r);
    pump();
  };

  const start = (): WorkerLike => {
    const w = makeWorker();
    w.onmessage = (e) => {
      const r = e.data;
      if (w !== worker || running?.id !== r.id) return;
      finish(r.ok ? { ok: true, text: r.text } : { ok: false, message: r.message, line: r.line });
    };
    // The worker failed as a whole (it could not load): the running request ends, the next gets a new worker.
    w.onerror = (e) => {
      if (w !== worker) return;
      stop();
      finish({ ok: false, message: e.message || "the formatter failed", line: null });
    };
    return w;
  };

  function pump() {
    if (running) return;
    let job: Job | undefined;
    while ((job = queue.shift())) {
      if (!unwanted(job)) break;
      job.resolve(DROPPED);
    }
    if (!job) {
      clearTimeout(idle);
      idle = setTimeout(stop, idleMs);
      return;
    }
    clearTimeout(idle);
    worker ??= start();
    const id = next++;
    const timer = setTimeout(() => {
      // Stuck on this one: the worker is replaced; the queue goes on with a new one.
      stop();
      finish({ ok: false, message: "formatting took too long", line: null });
    }, timeoutMs);
    running = { id, job, timer };
    worker.postMessage({ id, text: job.text });
  }

  return (text, signal) => {
    if (text.length > FORMAT_MAX)
      return Promise.resolve({
        ok: false,
        message: "the file is too large to format (over 2 MB)",
        line: null,
      });
    const hit = cache.get(text);
    if (hit) {
      // Most recently used last.
      cache.delete(text);
      cache.set(text, hit);
      return Promise.resolve(hit);
    }
    // The same text already waiting or running: share its answer.
    const same = running?.job.text === text ? running.job : queue.find((j) => j.text === text);
    return new Promise<FormatResult>((resolve) => {
      if (same) {
        const before = same.resolve;
        same.resolve = (r) => {
          before(r);
          resolve(r);
        };
        // Wanted again: no longer droppable by the earlier caller alone.
        same.signals = signal && same.signals ? [...same.signals, signal] : null;
        return;
      }
      queue.push({ text, signals: signal ? [signal] : null, resolve });
      pump();
    });
  };
}

/** The app's formatter: a module worker bundled by Vite. */
export const formatJs: FormatJs = createFormatter(
  () =>
    new Worker(new URL("./formatWorker.ts", import.meta.url), {
      type: "module",
    }) as unknown as WorkerLike,
);
