// Local diagnostics in the window (REQ-DIAG-01, D-131 J10, D-154): an unhandled error or rejected promise is written
// to Kodare's local log (the backend redacts it) and shown as a notice that points to "Copy diagnostics" in About
// Kodare. Nothing is sent anywhere.

/** How many entries one window writes per hour at most: a loop of errors cannot fill the log, and in a session of
 * days the newest errors still reach it (STAB-04: this was a lifetime cap of 50). */
export const MAX_ENTRIES = 50;
/** The window of {@link MAX_ENTRIES}. */
export const ENTRIES_WINDOW_MS = 3_600_000;
/** The shortest time between two notices about errors. */
export const NOTICE_GAP_MS = 10_000;

export const ERROR_NOTICE =
  "Kodare ran into an unexpected error. It is recorded in the local log; About Kodare › Copy diagnostics shows what to add to a bug report.";

/** The parts of `window` this needs (tests pass their own). */
export type ErrorTarget = Pick<Window, "addEventListener" | "removeEventListener">;

/** The text of a thrown value: its stack when it has one (which starts with the message), else its message. */
export function describe(value: unknown): string {
  if (value instanceof Error) {
    const head = `${value.name}: ${value.message}`;
    return value.stack?.includes(value.message)
      ? value.stack
      : `${head}\n${value.stack ?? ""}`.trim();
  }
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

/**
 * Logs unhandled errors and rejections of `target` through `log` and calls `notify` (at most once per
 * {@link NOTICE_GAP_MS}). The same message twice in a row is logged once. Returns the uninstaller.
 */
export function installErrorReporting(
  target: ErrorTarget,
  log: (message: string) => Promise<void>,
  notify: (text: string) => void,
  now: () => number = Date.now,
): () => void {
  let written = 0;
  let windowStart = -Infinity;
  let last = "";
  let noticeAt = -Infinity;
  const report = (message: string) => {
    const at = now();
    if (at - windowStart >= ENTRIES_WINDOW_MS) {
      windowStart = at;
      written = 0;
    }
    if (message !== last && written < MAX_ENTRIES) {
      last = message;
      written++;
      // The log is best effort: a failure here must not raise another unhandled rejection.
      log(message).catch(() => undefined);
    }
    const t = now();
    if (t - noticeAt >= NOTICE_GAP_MS) {
      noticeAt = t;
      notify(ERROR_NOTICE);
    }
  };
  const onError = (e: Event) => {
    const ev = e as ErrorEvent;
    const where = ev.filename ? ` (${ev.filename}:${ev.lineno}:${ev.colno})` : "";
    report(
      ev.error !== undefined && ev.error !== null ? describe(ev.error) : `${ev.message}${where}`,
    );
  };
  const onRejection = (e: Event) => {
    report(`Unhandled rejection: ${describe((e as PromiseRejectionEvent).reason)}`);
  };
  target.addEventListener("error", onError);
  target.addEventListener("unhandledrejection", onRejection);
  return () => {
    target.removeEventListener("error", onError);
    target.removeEventListener("unhandledrejection", onRejection);
  };
}
