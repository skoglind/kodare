// Crash-loop guard: a shell that exited twice within this time is not restarted until the user asks.
const LOOP_WINDOW_MS = 2000;

interface RestartGuard {
  exited(now: number): "restart" | "stop";
  reset(): void;
}

export function createRestartGuard(): RestartGuard {
  let last: number | null = null;
  return {
    exited(now) {
      const loop = last !== null && now - last < LOOP_WINDOW_MS;
      last = now;
      return loop ? "stop" : "restart";
    },
    reset() {
      last = null;
    },
  };
}

export const STOPPED_TEXT = "\r\n\x1b[33mShell keeps exiting — press Enter to retry.\x1b[0m\r\n";
