// A Claude Code that waits for the user in a background project is visible (T-INV-19; WB-01, WB-08; DEC-000014
// `claude_waiting`: a marker on the project tab and in the statusbar, a desktop notification as an opt-in setting).
//
// Fed by the Claude terminals' hook state (`ClaudeStatus` from the status poller, via claudeWorklog.ts):
// - `asking`: a permission or elicitation dialog is open (hook state `asking`);
// - `waiting`: Claude Code finished a turn and is idle at its prompt (hook state `idle` after `Stop` / `StopFailure`;
//   not the `idle` of a session that has only just started, which is no news).
// Anything else (busy, ended, unknown after Esc / Ctrl+C, no hooks, Claude Code not running) is not waiting.
//
// An episode starts when a project's kind changes (none → waiting, waiting → asking, …) and ends when Claude Code
// goes on (busy, ended, …). An episode is seen once its project is the active one (activated during it, or active
// as it started); the tab marker and the statusbar show only the unseen episodes of background projects, so the
// marker clears when the project is activated or Claude continues. Each new episode is offered to `onEpisode` (the
// desktop notification, `createWaitingNotifier`), whatever project it is in.
//
// No React here: ProjectTabs and the StatusBar render what `markerOf` / `backgroundWaiting` return.
import { createStore, type StoreApi } from "zustand/vanilla";
import type { ClaudeStatus } from "../ipc/types";
import type { ProjectStoreApi } from "./projectStore";

export type WaitingKind = "asking" | "waiting";

/** What Claude Code's hook status says about waiting for the user; null when it does not wait. */
export function waitingKind(c: ClaudeStatus | null | undefined): WaitingKind | null {
  if (!c) return null;
  if (c.state === "asking") return "asking";
  if (c.state === "idle" && c.event !== null && c.event !== "SessionStart") return "waiting";
  return null;
}

export interface WaitingEpisode {
  kind: WaitingKind;
  /** Its project was the active one at some point during it. */
  seen: boolean;
  /** When it started (ms since the epoch). */
  since: number;
}

export interface ClaudeWaitingState {
  /** Per project with Claude Code waiting: its current episode. */
  byProject: Record<string, WaitingEpisode>;
  /** The project's Claude hook status now (null: no Claude Code with hooks runs there). */
  report(projectId: string, status: ClaudeStatus | null): void;
  /** The project is the active one: its episode is seen. */
  seen(projectId: string): void;
  /** The project closed. */
  forget(projectId: string): void;
}

export type ClaudeWaitingStore = StoreApi<ClaudeWaitingState>;

export interface ClaudeWaitingOptions {
  /** Whether the project is the active one now (an episode that starts there is seen at once). */
  isActive(projectId: string): boolean;
  /** A new episode started (for the desktop notification). */
  onEpisode?(projectId: string, kind: WaitingKind): void;
  now?(): number;
}

const without = <T>(record: Record<string, T>, key: string): Record<string, T> => {
  const { [key]: _, ...rest } = record;
  return rest;
};

export function createClaudeWaiting(options: ClaudeWaitingOptions): ClaudeWaitingStore {
  const now = options.now ?? Date.now;
  return createStore<ClaudeWaitingState>()((set, get) => ({
    byProject: {},
    report(projectId, status) {
      const kind = waitingKind(status);
      const current = get().byProject[projectId];
      if (kind === null) {
        if (current) set({ byProject: without(get().byProject, projectId) });
        return;
      }
      if (current?.kind === kind) return;
      const episode: WaitingEpisode = { kind, seen: options.isActive(projectId), since: now() };
      set({ byProject: { ...get().byProject, [projectId]: episode } });
      options.onEpisode?.(projectId, kind);
    },
    seen(projectId) {
      const current = get().byProject[projectId];
      if (!current || current.seen) return;
      set({ byProject: { ...get().byProject, [projectId]: { ...current, seen: true } } });
    },
    forget(projectId) {
      if (projectId in get().byProject) set({ byProject: without(get().byProject, projectId) });
    },
  }));
}

/**
 * Keeps the store in step with the projects: the active project's episode is seen (now and whenever a project is
 * activated), and closed projects are forgotten. Returns the unsubscribe function.
 */
export function linkClaudeWaiting(
  waiting: ClaudeWaitingStore,
  projects: ProjectStoreApi,
): () => void {
  const sync = (activeId: string | null, open: Set<string>) => {
    const w = waiting.getState();
    if (activeId) w.seen(activeId);
    for (const id of Object.keys(w.byProject)) if (!open.has(id)) w.forget(id);
  };
  const s = projects.getState();
  sync(s.activeId, new Set(s.projects.map((p) => p.id)));
  return projects.subscribe((next, prev) => {
    if (next.activeId === prev.activeId && next.projects === prev.projects) return;
    sync(next.activeId, new Set(next.projects.map((p) => p.id)));
  });
}

/** The tab marker of `projectId`: its unseen episode, while it is not the active project; else null. */
export function markerOf(
  s: Pick<ClaudeWaitingState, "byProject">,
  projectId: string,
  activeId: string | null,
): WaitingKind | null {
  const e = s.byProject[projectId];
  return e && !e.seen && projectId !== activeId ? e.kind : null;
}

/** The background projects with a marker, asking first, then oldest first (the statusbar's order). */
export function backgroundWaiting<P extends { id: string }>(
  s: Pick<ClaudeWaitingState, "byProject">,
  projects: readonly P[],
  activeId: string | null,
): { project: P; kind: WaitingKind }[] {
  return projects
    .flatMap((project) => {
      const kind = markerOf(s, project.id, activeId);
      return kind ? [{ project, kind, since: s.byProject[project.id]!.since }] : [];
    })
    .sort((a, b) => (a.kind === b.kind ? a.since - b.since : a.kind === "asking" ? -1 : 1))
    .map(({ project, kind }) => ({ project, kind }));
}

// The words, the same on the tab marker, in the statusbar, in the Claude widget's state pill and in the desktop
// notification (WB-08): "asking" for a question or permission, "waiting" for a finished turn.

/** The tab marker's accessible name. */
export const markerLabel = (kind: WaitingKind, project: string): string =>
  kind === "asking"
    ? `Claude Code is asking you in ${project}`
    : `Claude Code is waiting for you in ${project}`;

/** The tab marker's hover text. */
export const markerTitle = (kind: WaitingKind): string =>
  kind === "asking"
    ? "Claude Code is asking you (a question or a permission)"
    : "Claude Code is waiting for you (it finished)";

/** How many projects the statusbar names before "+N more". */
export const STATUS_NAMED = 2;

/** The statusbar's Claude field for background projects: "Claude: asking in a · waiting in b · +1 more"; null for
 * none. */
export function waitingStatusText(
  list: readonly { name: string; kind: WaitingKind }[],
): string | null {
  if (list.length === 0) return null;
  const named = list.slice(0, STATUS_NAMED).map((w) => `${w.kind} in ${w.name}`);
  const more = list.length - STATUS_NAMED;
  return `Claude: ${[...named, ...(more > 0 ? [`+${more} more`] : [])].join(" · ")}`;
}

/** The least time between two desktop notifications of one project (ms). */
export const NOTIFY_GAP_MS = 30_000;

export interface WaitingNotifierOptions {
  /** `claude.notifyWaiting` now. */
  enabled(): boolean;
  /** Asks the backend to show it (shown only while no Kodare window has the focus). */
  send(projectId: string, kind: WaitingKind): void;
  now?(): number;
}

/**
 * The desktop notification of a new episode (opt-in, `claude.notifyWaiting`): one per episode at most, and at most one
 * per project per NOTIFY_GAP_MS (Claude Code that asks again and again within seconds gets one).
 */
export function createWaitingNotifier(
  options: WaitingNotifierOptions,
): (projectId: string, kind: WaitingKind) => void {
  const now = options.now ?? Date.now;
  const last = new Map<string, number>();
  return (projectId, kind) => {
    if (!options.enabled()) return;
    const t = now();
    const before = last.get(projectId);
    if (before !== undefined && t - before < NOTIFY_GAP_MS) return;
    last.set(projectId, t);
    options.send(projectId, kind);
  };
}
