// A source fetches one thing and keeps the last good result for everyone who shows it. It never runs two fetches at
// once (triggers during a fetch become one follow-up) and runs only while something shows it. A `background` consumer
// (a collapsed widget's count) keeps it on the slow `backgroundInterval` only. After a failure the old data stays,
// marked stale.
import { createStore, type StoreApi } from "zustand/vanilla";

export interface SourceState<T> {
  /** Null before the first success. */
  data: T | null;
  /** In ms, by the source's clock. */
  updatedAt: number | null;
  /** Cleared by the next success. */
  error: string | null;
  /** As the fetch threw it, so a widget may offer an action for it. */
  failure?: unknown;
  loading: boolean;
}

type SourceView<T> =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "data"; data: T; stale: boolean; updatedAt: number };

export function viewOf<T>(s: SourceState<T>): SourceView<T> {
  if (s.data !== null && s.updatedAt !== null)
    return {
      kind: "data",
      data: s.data,
      stale: s.error !== null,
      updatedAt: s.updatedAt,
    };
  if (s.error !== null && !s.loading) return { kind: "error", message: s.error };
  return { kind: "loading" };
}

interface SourceOptions<T> {
  /** A rejection is the error shown. */
  fetch(): Promise<T>;
  /** While shown and the window is focused, in ms; null: only on triggers. A function is asked each time. */
  interval: number | null | (() => number | null);
  /** Default: four times `interval`. */
  unfocusedInterval?: number;
  /** At least the interval in use otherwise. Without it a background consumer starts nothing. */
  backgroundInterval?: number | (() => number);
  /**
   * After `after` answers in a row for which `idle` holds, the interval is `factor` times longer. An answer that
   * is not idle, a trigger or a further consumer ends that; a failure changes nothing.
   */
  backoff?: { idle(data: T): boolean; after: number; factor: number };
  now?: () => number;
  /** Default: its message. */
  describe?(e: unknown): string;
}

export interface Source<T> {
  readonly store: StoreApi<SourceState<T>>;
  /** Returns the function that hides it again. */
  show(options?: { background?: boolean }): () => void;
  /** Fetches now if shown, after the running fetch if one runs, or when next shown. */
  trigger(): void;
  setFocused(focused: boolean): void;
  /** False: the window is hidden. Nothing is fetched until it is seen again. */
  setSeen(seen: boolean): void;
  /** A running fetch's answer is dropped. */
  dispose(): void;
  /**
   * How old the data may get, in ms; null for a source refreshed only on triggers. Absent for a pushed source,
   * whose data is always current.
   */
  overdueAfter?(): number | null;
}

const describeError = (e: unknown): string =>
  e instanceof Error
    ? e.message
    : typeof e === "object" && e && "message" in e
      ? String((e as { message: unknown }).message)
      : String(e);

export function createSource<T>(options: SourceOptions<T>): Source<T> {
  const now = options.now ?? Date.now;
  const describe = options.describe ?? describeError;
  const store = createStore<SourceState<T>>(() => ({
    data: null,
    updatedAt: null,
    error: null,
    loading: false,
  }));
  let consumers = 0;
  /** They count only with a `backgroundInterval`. */
  let background = 0;
  let seen = true;
  const active = () =>
    seen && (consumers > 0 || (background > 0 && options.backgroundInterval !== undefined));
  let focused = true;
  let running = false;
  /** A trigger came while fetching (run once more after) or while hidden (run when shown). */
  let pending = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;
  /** Success or failure: the interval counts from it. */
  let lastEnded: number | null = null;
  /** By the wall clock, so that a sleep counts; a clock set back counts as far as it went. */
  const sinceEnded = (ended: number) => Math.abs(now() - ended);
  let idleRun = 0;
  const backedOff = () => options.backoff !== undefined && idleRun >= options.backoff.after;

  const intervalNow = (): number | null => {
    const interval = typeof options.interval === "function" ? options.interval() : options.interval;
    if (interval === null) return null;
    const every = focused ? interval : (options.unfocusedInterval ?? interval * 4);
    const used = backedOff() ? every * options.backoff!.factor : every;
    // The slow interval, never faster than the one in use otherwise.
    const bg = options.backgroundInterval;
    if (consumers === 0 && background > 0 && bg !== undefined) {
      const slow = typeof bg === "function" ? bg() : bg;
      return Math.max(slow, used);
    }
    return used;
  };
  const resetBackoff = () => {
    idleRun = 0;
  };
  const clearTimer = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  /** A failure waits a full interval too, never a loop of immediate retries. */
  const schedule = () => {
    clearTimer();
    const every = intervalNow();
    if (disposed || !active() || running || every === null) return;
    const wait = lastEnded === null ? every : Math.max(0, every - sinceEnded(lastEnded));
    timer = setTimeout(() => {
      timer = null;
      run();
    }, wait);
  };

  const run = () => {
    if (disposed) return;
    if (running) {
      pending = true;
      return;
    }
    clearTimer();
    pending = false;
    running = true;
    store.setState({ loading: true });
    options
      .fetch()
      .then(
        (data) => {
          if (disposed) return;
          if (options.backoff) idleRun = options.backoff.idle(data) ? idleRun + 1 : 0;
          store.setState({
            data,
            updatedAt: now(),
            error: null,
            failure: undefined,
            loading: false,
          });
        },
        (e: unknown) => {
          if (disposed) return;
          store.setState({ error: describe(e), failure: e, loading: false });
        },
      )
      .finally(() => {
        running = false;
        lastEnded = now();
        if (disposed) return;
        if (pending && active()) run();
        else schedule();
      });
  };

  const wake = () => {
    if (!active() || running) return;
    const { error } = store.getState();
    const every = intervalNow();
    // A source without an interval is due after a failure.
    const due =
      lastEnded === null || (every !== null ? sinceEnded(lastEnded) >= every : error !== null);
    if (pending || due) run();
    else schedule();
  };

  return {
    store,
    show(opts) {
      let shown = true;
      const slow = opts?.background === true;
      if (slow) {
        background += 1;
        if (background === 1 && consumers === 0) wake();
      } else {
        consumers += 1;
        if (consumers === 1) {
          // Also from background refreshing: the shorter interval decides whether the data is due now.
          wake();
        } else if (backedOff()) {
          // A widget expanded wants current data.
          resetBackoff();
          wake();
        }
      }
      return () => {
        if (!shown) return;
        shown = false;
        if (slow) background -= 1;
        else consumers -= 1;
        // A running fetch finishes and is kept.
        if (!active()) clearTimer();
        else if (!slow && consumers === 0 && !running) schedule();
      };
    },
    trigger() {
      if (disposed) return;
      resetBackoff();
      if (!active() || running) pending = true;
      else run();
    },
    setFocused(next) {
      if (next === focused) return;
      focused = next;
      if (next) wake();
      else schedule();
    },
    setSeen(next) {
      if (next === seen) return;
      seen = next;
      if (next) wake();
      else clearTimer();
    },
    dispose() {
      disposed = true;
      clearTimer();
    },
    overdueAfter: intervalNow,
  };
}
