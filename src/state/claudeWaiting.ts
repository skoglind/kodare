// An episode starts when a project's kind changes and is seen once its project is the active one.
// Its mark stays, quieter, until Claude Code no longer waits (that it has ended is told only until
// then). The next question while one is open is an episode of its own.
import { createStore, type StoreApi } from "zustand/vanilla";
import type { ClaudeStatus } from "../ipc/types";
import { without } from "./perProject";
import { followOpen, type ProjectStoreApi } from "./projectStore";
import type { UpperState } from "../terminal/claudeInput";
import { whenText } from "../text/when";

export type WaitingKind = "asking" | "waiting";
export type MarkKind = WaitingKind | "ended";

/**
 * The `idle` of a session that has only just started is no news; busy, ended, unknown and no hooks
 * are not waiting. `goesOn`: the usage rules stopped it, and it goes on without the user.
 */
function waitingKind(c: ClaudeStatus | null | undefined, goesOn = false): WaitingKind | null {
  if (!c) return null;
  if (c.state === "asking") return "asking";
  if (c.state === "idle" && !goesOn && c.event !== null && c.event !== "SessionStart")
    return "waiting";
  return null;
}

interface WaitingEpisode {
  kind: MarkKind;
  seen: boolean;
  /** ms since the epoch */
  since: number;
  /** When the hooks say the question was put. */
  at: number;
  /** The user answered it in the terminal; the hooks do not say so before the command is done. */
  answered: boolean;
  closed: boolean;
}

export interface ClaudeWaitingState {
  byProject: Record<string, WaitingEpisode>;
  /** Where the terminal offers to go on with a session that was killed, since when (ms since the epoch). */
  interrupted: Record<string, number>;
  setInterrupted(projectId: string, on: boolean): void;
  /** Null: no Claude Code with hooks runs there. */
  report(
    projectId: string,
    status: ClaudeStatus | null,
    answered?: boolean,
    goesOn?: boolean,
  ): void;
  /** What runs in its upper terminal: an end is marked in the background, until it is seen. */
  runs(projectId: string, upper: UpperState): void;
  close(projectId: string): void;
  seen(projectId: string): void;
  forget(projectId: string): void;
}

export type ClaudeWaitingStore = StoreApi<ClaudeWaitingState>;

interface ClaudeWaitingOptions {
  isActive(projectId: string): boolean;
  now?(): number;
}

function changed(
  { byProject }: ClaudeWaitingState,
  projectId: string,
  to: Partial<WaitingEpisode>,
): Partial<ClaudeWaitingState> {
  const current = byProject[projectId];
  return current ? { byProject: { ...byProject, [projectId]: { ...current, ...to } } } : {};
}

export function createClaudeWaiting(options: ClaudeWaitingOptions): ClaudeWaitingStore {
  const now = options.now ?? Date.now;
  /** Claude Code runs there. */
  const running = new Set<string>();
  return createStore<ClaudeWaitingState>()((set, get) => ({
    byProject: {},
    interrupted: {},
    setInterrupted(projectId, on) {
      const { interrupted } = get();
      if (projectId in interrupted === on) return;
      set({
        interrupted: on ? { ...interrupted, [projectId]: now() } : without(interrupted, projectId),
      });
    },
    report(projectId, status, answered = false, goesOn = false) {
      const kind = waitingKind(status, goesOn);
      const current = get().byProject[projectId];
      if (kind === null) {
        if (current && current.kind !== "ended") get().forget(projectId);
        return;
      }
      const at = status?.at ?? 0;
      // A notification only reminds of the question that is open.
      const next = kind === "asking" && status?.event !== "Notification" && at > (current?.at ?? 0);
      if (current?.kind === kind && !next) {
        if (current.answered !== answered) set((s) => changed(s, projectId, { answered }));
        return;
      }
      const seen = options.isActive(projectId);
      const episode: WaitingEpisode = { kind, seen, since: now(), at, answered, closed: false };
      set({ byProject: { ...get().byProject, [projectId]: episode } });
    },
    runs(projectId, upper) {
      if (upper === "claude") {
        running.add(projectId);
        if (get().byProject[projectId]?.kind === "ended") get().forget(projectId);
      } else if (upper === "none") {
        // The terminal starts anew.
        running.delete(projectId);
      } else if (upper === "shell" && running.delete(projectId) && !options.isActive(projectId)) {
        const at = now();
        const episode: WaitingEpisode = {
          kind: "ended",
          seen: false,
          since: at,
          at,
          answered: false,
          closed: false,
        };
        set({ byProject: { ...get().byProject, [projectId]: episode } });
      }
    },
    seen(projectId) {
      const current = get().byProject[projectId];
      if (!current || current.seen) return;
      if (current.kind === "ended") return get().forget(projectId);
      set((s) => changed(s, projectId, { seen: true }));
    },
    close(projectId) {
      set((s) => changed(s, projectId, { closed: true }));
    },
    forget(projectId) {
      if (projectId in get().byProject) set({ byProject: without(get().byProject, projectId) });
    },
  }));
}

export function asksNow(s: Pick<ClaudeWaitingState, "byProject">, projectId: string): boolean {
  const e = s.byProject[projectId];
  return e?.kind === "asking" && !e.answered && !e.closed;
}

export function linkClaudeWaiting(
  waiting: ClaudeWaitingStore,
  projects: ProjectStoreApi,
): () => void {
  return followOpen(projects, (activeId, open) => {
    const w = waiting.getState();
    if (activeId) w.seen(activeId);
    for (const id of Object.keys(w.byProject)) if (!open.has(id)) w.forget(id);
    for (const id of Object.keys(w.interrupted)) if (!open.has(id)) w.setInterrupted(id, false);
  });
}

export type WaitingMark = Pick<WaitingEpisode, "kind" | "seen" | "since">;

export function markerOf(
  s: Pick<ClaudeWaitingState, "byProject">,
  projectId: string,
): WaitingMark | null {
  const e = s.byProject[projectId];
  return e && !e.answered ? { kind: e.kind, seen: e.seen, since: e.since } : null;
}

/** After the agent's name. */
const MARK_TEXT: Record<MarkKind, string> = {
  asking: "is asking you",
  waiting: "is waiting for you",
  ended: "has ended",
};

export const markerTitle = (kind: MarkKind, agent: string): string => `${agent} ${MARK_TEXT[kind]}`;

export const markerLabel = (kind: MarkKind, agent: string, project: string): string =>
  `${markerTitle(kind, agent)} in ${project}`;

export const sinceText = (mark: Pick<WaitingMark, "since">, now = new Date()): string =>
  `since ${whenText(mark.since, now)}`;
