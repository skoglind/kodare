import { createStore } from "zustand/vanilla";
import { monotonic } from "./text/when";

/**
 * A rate, not a lifetime cap: a loop of errors cannot fill the log, and the newest errors of a long
 * session still reach it.
 */
export const MAX_ENTRIES = 50;
export const ENTRIES_WINDOW_MS = 3_600_000;
export const NOTICE_GAP_MS = 10_000;

const ERROR_NOTICE = "Unexpected error in Kodare";

/** The dialog of the main window: asked for in About Kodare and by the notice. */
export const diagnosticsDialog = createStore<{ open: boolean }>(() => ({ open: false }));

type ErrorTarget = Pick<Window, "addEventListener" | "removeEventListener">;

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

export function installErrorReporting(
  target: ErrorTarget,
  log: (message: string) => Promise<void>,
  notify: (text: string) => void,
  now: () => number = monotonic,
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
      // A failure here must not raise another unhandled rejection.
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
