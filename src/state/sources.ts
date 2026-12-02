// Data sources for the Workspace widgets and the statusbar (REQ-WS-03, REQ-WS-05, AC-M9-07, AC-M9-08). A source
// fetches one thing (the Git status of a project, the agent list, …) and keeps the last good result for everyone
// who shows it. Its scheduler:
// - never runs two fetches at once; a trigger (a file event, a manual refresh) arriving during a fetch is coalesced
//   into one follow-up fetch;
// - runs only while something shows it (`show()` per consumer: an expanded widget, a statusbar field); a trigger
//   while nothing shows it is remembered and runs when it is shown again;
// - refreshes on an interval while shown (if it has one), longer while the window is not focused;
// - with a `backgroundInterval`, also refreshes slowly while only a background consumer shows it (a collapsed widget's
//   header count: GitHub, Jira; T-INV-45, DEC-000014 `collapsed_poll`, amends REQ-WS-05);
// - keeps the last data after a failure, marked stale with its age; with no data a failure is the error.
import { createStore, type StoreApi } from "zustand/vanilla";

export interface SourceState<T> {
  /** The last good result (null before the first success). */
  data: T | null;
  /** When `data` was fetched (ms, the source's clock); null before the first success. */
  updatedAt: number | null;
  /** The last fetch failed: why (cleared by the next success). */
  error: string | null;
  /** The last failure as the fetch threw it (cleared by the next success): a widget may offer an action for it (an
   * "Open Jira settings" button after a refused token, T-INV-38, WA-29). */
  failure?: unknown;
  /** A fetch is running. */
  loading: boolean;
}

/** What a widget shows for a source (AC-M9-07). */
export type SourceView<T> =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "data"; data: T; stale: boolean; updatedAt: number; refreshing: boolean };

export function viewOf<T>(s: SourceState<T>): SourceView<T> {
  if (s.data !== null && s.updatedAt !== null)
    return {
      kind: "data",
      data: s.data,
      stale: s.error !== null,
      updatedAt: s.updatedAt,
      refreshing: s.loading,
    };
  if (s.error !== null && !s.loading) return { kind: "error", message: s.error };
  return { kind: "loading" };
}

export interface SourceOptions<T> {
  /** Fetches the data; a rejection is the error shown. Aborted when the source is disposed. */
  fetch(signal: AbortSignal): Promise<T>;
  /** Refresh interval while shown and the window is focused (ms); null: only on triggers. A function is asked each
   * time (an interval from the settings). */
  interval: number | null | (() => number | null);
  /** Interval while the window is not focused; default four times `interval`. */
  unfocusedInterval?: number | null | (() => number | null);
  /** Interval while only background consumers show it (a collapsed widget's count, T-INV-45): at least the interval
   * in use otherwise. Without it a background consumer starts nothing. */
  backgroundInterval?: number | (() => number);
  /** Backs off while there is nothing to watch (J14, AC-M10-10'): after `after` answers in a row for which `idle`
   * holds, the interval in use (focused or not) is `factor` times longer. An answer that is not idle, a trigger (a
   * manual refresh) and a further consumer (a widget expanded) return to the normal interval. A failure changes
   * nothing. */
  backoff?: { idle(data: T): boolean; after: number; factor: number };
  /** The clock (tests). */
  now?: () => number;
  /** How an error is said (default: its message). */
  describe?(e: unknown): string;
}

export interface Source<T> {
  readonly store: StoreApi<SourceState<T>>;
  /** A consumer shows the source; the returned function hides it again. The first one starts it. A `background`
   * consumer (a collapsed widget's header count) keeps it refreshing on the slow `backgroundInterval` only, and
   * nothing for a source without one (T-INV-45). */
  show(options?: { background?: boolean }): () => void;
  /** Something changed (an event): fetch now if shown, after the running fetch if one runs, or when next shown. */
  trigger(): void;
  /**
   * What the fetch asks about changed (another `claude`, another account): a running fetch is abandoned — its answer,
   * for the old setting, is never shown — and a new one starts now if shown, else when next shown (the m10 Agents
   * race, TASK-000057).
   */
  restart(): void;
  /** The window's focus: the interval in use follows it. */
  setFocused(focused: boolean): void;
  /** Stops timers and the running fetch; the source does nothing afterwards. */
  dispose(): void;
  /** How old the data may get before it is overdue (ms): the interval in use now, the background one while only a
   * background consumer shows it; null for a source refreshed only on triggers. Absent for a pushed source, whose data
   * is always current (no age is shown for it, T-INV-45). */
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
  /** Background consumers (T-INV-45); they count only with a `backgroundInterval`. */
  let background = 0;
  /** Something keeps the source refreshing: a consumer, or a background one with a background interval. */
  const active = () =>
    consumers > 0 || (background > 0 && options.backgroundInterval !== undefined);
  let focused = true;
  let running: AbortController | null = null;
  /** A trigger came while fetching (run once more after) or while hidden (run when shown). */
  let pending = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;
  /** When the last fetch ended (success or failure): the interval counts from it (F-M9-R-01). */
  let lastEnded: number | null = null;
  /** Answers in a row with nothing to watch (`backoff.idle`). */
  let idleRun = 0;
  const backedOff = () => options.backoff !== undefined && idleRun >= options.backoff.after;

  const intervalNow = (): number | null => {
    const read = (v: number | null | (() => number | null)) => (typeof v === "function" ? v() : v);
    const interval = read(options.interval);
    if (interval === null) return null;
    const every = focused
      ? interval
      : options.unfocusedInterval === undefined
        ? interval * 4
        : read(options.unfocusedInterval);
    const used = every !== null && backedOff() ? every * options.backoff!.factor : every;
    // Only a background consumer: the slow interval, never faster than the one in use otherwise.
    const bg = options.backgroundInterval;
    if (consumers === 0 && background > 0 && bg !== undefined) {
      const slow = typeof bg === "function" ? bg() : bg;
      return used === null ? slow : Math.max(slow, used);
    }
    return used;
  };
  /** Back to the normal interval (a trigger, a further consumer). */
  const resetBackoff = () => {
    idleRun = 0;
  };
  const clearTimer = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  /** The next interval refresh, counted from the last fetch's end (or now, without one): a failure waits a full
   * interval too, never a loop of immediate retries (F-M9-R-01). */
  const schedule = () => {
    clearTimer();
    const every = intervalNow();
    if (disposed || !active() || running || every === null) return;
    const wait = lastEnded === null ? every : Math.max(0, lastEnded + every - now());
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
    const abort = new AbortController();
    running = abort;
    store.setState({ loading: true });
    options
      .fetch(abort.signal)
      .then(
        (data) => {
          if (abort.signal.aborted) return;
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
          if (abort.signal.aborted) return;
          store.setState({ error: describe(e), failure: e, loading: false });
        },
      )
      .finally(() => {
        if (running !== abort) return;
        running = null;
        lastEnded = now();
        if (disposed) return;
        // Coalesced triggers: one more fetch, if still shown (else when next shown).
        if (pending && active()) run();
        else schedule();
      });
  };

  /** Shown again (or for the first time): fetch when it never ran, a trigger waits, or the data is due. */
  const wake = () => {
    const { error } = store.getState();
    const every = intervalNow();
    // Due: never fetched, or the last fetch ended an interval ago (a source without an interval: after a failure).
    const due =
      lastEnded === null || (every !== null ? now() - lastEnded >= every : error !== null);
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
        // The first background consumer of a source nothing else shows: due by the slow interval, or scheduled.
        if (background === 1 && consumers === 0 && active() && !running) wake();
      } else {
        consumers += 1;
        if (consumers === 1) {
          // Also from background refreshing: the shorter interval decides whether the data is due now.
          if (!running) wake();
        } else if (backedOff()) {
          // A further consumer (a widget expanded) wants current data: the normal interval again.
          resetBackoff();
          if (!running) wake();
        }
      }
      return () => {
        if (!shown) return;
        shown = false;
        if (slow) background -= 1;
        else consumers -= 1;
        // Nothing shows it: no interval refreshes (a running fetch finishes and is kept). Only background consumers
        // left: the slow interval.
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
    restart() {
      if (disposed) return;
      resetBackoff();
      if (running) {
        running.abort();
        running = null;
        store.setState({ loading: false });
      }
      if (!active()) pending = true;
      else run();
    },
    setFocused(next) {
      if (next === focused) return;
      focused = next;
      // Back in focus with the data due by the shorter interval: refreshed now.
      if (active() && !running) {
        if (next) wake();
        else schedule();
      }
    },
    dispose() {
      disposed = true;
      clearTimer();
      running?.abort();
      running = null;
    },
    overdueAfter: intervalNow,
  };
}
