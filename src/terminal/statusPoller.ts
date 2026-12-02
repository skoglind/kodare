// One status poller for all terminals (F-M2-A-02): every tick asks the backend about every watched session in a single
// `pty_status` call, instead of two timers per terminal. It pauses while the window is hidden — unless
// `pollWhileHidden` says otherwise (the opt-in notification that Claude Code waits, T-INV-19: then every
// HIDDEN_POLL_MS) — and never starts a call while the previous one is pending. Results go to the session's
// watcher: what runs in the foreground (tab marker, AC-M2-24) and the directory (project.json, REQ-TERM-11).
import type { Ipc } from "../ipc/commands";
import type { SessionStatus, TerminalRole } from "../ipc/types";

/** Whose terminal a session is (for the close questions, T-M4-06). */
export interface SessionOwner {
  projectId: string;
  role: TerminalRole;
}

/** How often terminal status is checked while the window is visible (D-022). */
export const STATUS_POLL_MS = 1000;
/** How often while the window is hidden, when `pollWhileHidden` is true (T-INV-19). */
export const HIDDEN_POLL_MS = 5000;

export interface StatusPoller {
  /** Reports `sessionId`'s status to `onStatus` on every tick until the returned function is called. */
  watch(sessionId: string, onStatus: (s: SessionStatus) => void, owner?: SessionOwner): () => void;
  /**
   * The status of every live session of `projectIds` now (also reported to their watchers, so directories are
   * recorded). Rejects when the backend cannot answer: a close must not take that for "nothing runs" (F-T-M4-06-06).
   */
  check(projectIds: readonly string[]): Promise<(SessionStatus & SessionOwner)[]>;
  /** Stops all timers and listeners (tests, teardown). */
  dispose(): void;
}

export interface StatusPollerOptions {
  intervalMs?: number;
  /** Whether the window is visible; ticks are skipped while it is not. */
  isVisible?: () => boolean;
  /** Called with a function to run when visibility changes (returns an unsubscribe function). */
  onVisibilityChange?: (run: () => void) => () => void;
  /** Whether to go on (every HIDDEN_POLL_MS) while the window is hidden; default never. */
  pollWhileHidden?: () => boolean;
  now?: () => number;
}

const documentVisible = () =>
  typeof document === "undefined" || document.visibilityState !== "hidden";

const documentVisibilityChange = (run: () => void) => {
  if (typeof document === "undefined") return () => undefined;
  document.addEventListener("visibilitychange", run);
  return () => document.removeEventListener("visibilitychange", run);
};

export function createStatusPoller(
  ipc: Pick<Ipc, "ptyStatus">,
  {
    intervalMs = STATUS_POLL_MS,
    isVisible = documentVisible,
    onVisibilityChange = documentVisibilityChange,
    pollWhileHidden = () => false,
    now = Date.now,
  }: StatusPollerOptions = {},
): StatusPoller {
  const watchers = new Map<string, (s: SessionStatus) => void>();
  const owners = new Map<string, SessionOwner>();
  let timer: ReturnType<typeof setInterval> | undefined;
  let pending = false;
  /** When the last call started. */
  let lastAt = -Infinity;

  const tick = () => {
    if (pending || watchers.size === 0) return;
    if (!isVisible() && (!pollWhileHidden() || now() - lastAt < HIDDEN_POLL_MS)) return;
    pending = true;
    lastAt = now();
    ipc
      .ptyStatus([...watchers.keys()])
      .then((list) => {
        for (const s of list) watchers.get(s.sessionId)?.(s);
      })
      .catch(() => undefined)
      .finally(() => {
        pending = false;
      });
  };

  // Shown again: report at once instead of waiting for the next tick.
  const unsubscribe = onVisibilityChange(() => {
    if (isVisible()) tick();
  });

  const stopIfIdle = () => {
    if (watchers.size === 0 && timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
  };

  return {
    watch(sessionId, onStatus, owner) {
      watchers.set(sessionId, onStatus);
      if (owner) owners.set(sessionId, owner);
      timer ??= setInterval(tick, intervalMs);
      return () => {
        if (watchers.get(sessionId) === onStatus) {
          watchers.delete(sessionId);
          owners.delete(sessionId);
        }
        stopIfIdle();
      };
    },
    async check(projectIds) {
      const wanted = new Set(projectIds);
      const ids = [...owners].filter(([, o]) => wanted.has(o.projectId)).map(([id]) => id);
      if (ids.length === 0) return [];
      const list = await ipc.ptyStatus(ids);
      return list.flatMap((s) => {
        watchers.get(s.sessionId)?.(s);
        const owner = owners.get(s.sessionId);
        return owner ? [{ ...s, ...owner }] : [];
      });
    },
    dispose() {
      watchers.clear();
      owners.clear();
      stopIfIdle();
      unsubscribe();
    },
  };
}
