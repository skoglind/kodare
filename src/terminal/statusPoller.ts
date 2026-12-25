// One `pty_status` call per tick for all terminals; paused while the window is hidden, never overlapping.
import type { Ipc } from "../ipc/commands";
import type { SessionStatus, TerminalRole } from "../ipc/types";
import {
  documentVisible,
  onVisibilityChange as documentVisibilityChange,
} from "../state/visibility";

export interface SessionOwner {
  projectId: string;
  role: TerminalRole;
}

const STATUS_POLL_MS = 1000;

export interface StatusPoller {
  /** Returns the function that stops the watch. */
  watch(sessionId: string, onStatus: (s: SessionStatus) => void, owner?: SessionOwner): () => void;
  /**
   * The status now, also reported to the watchers. Rejects when the backend cannot answer: a close must not take
   * that for "nothing runs".
   */
  check(projectIds: readonly string[]): Promise<(SessionStatus & SessionOwner)[]>;
  dispose(): void;
}

interface StatusPollerOptions {
  intervalMs?: number;
  isVisible?: () => boolean;
  /** Returns an unsubscribe function. */
  onVisibilityChange?: (run: () => void) => () => void;
}

export function createStatusPoller(
  ipc: Pick<Ipc, "ptyStatus">,
  {
    intervalMs = STATUS_POLL_MS,
    isVisible = documentVisible,
    onVisibilityChange = documentVisibilityChange,
  }: StatusPollerOptions = {},
): StatusPoller {
  const watchers = new Map<string, (s: SessionStatus) => void>();
  const owners = new Map<string, SessionOwner>();
  let timer: ReturnType<typeof setInterval> | undefined;
  let pending = false;

  const tick = () => {
    if (pending || watchers.size === 0 || !isVisible()) return;
    pending = true;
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
