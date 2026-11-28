// Automatic shell restart with a crash-loop guard (REQ-TERM-12, AC-M2-22): a shell that exits is restarted, unless
// it exited twice within 2 seconds — then restarting stops until the user asks (Enter).
export const LOOP_WINDOW_MS = 2000;

export interface RestartGuard {
  /** Records an exit at `now` (ms); returns whether to restart automatically. */
  exited(now: number): "restart" | "stop";
  /** The user asked to retry: forget earlier exits. */
  reset(): void;
}

export function createRestartGuard(windowMs = LOOP_WINDOW_MS): RestartGuard {
  let last: number | null = null;
  return {
    exited(now) {
      const loop = last !== null && now - last < windowMs;
      last = now;
      return loop ? "stop" : "restart";
    },
    reset() {
      last = null;
    },
  };
}

export const STOPPED_TEXT = "\r\n\x1b[33mShell keeps exiting — press Enter to retry.\x1b[0m\r\n";
