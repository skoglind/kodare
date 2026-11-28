// Terminal activity per project, shown as markers on the project tabs (REQ-PRJ-06, AC-M2-24):
// - busy: a foreground job runs in one of the project's terminals (polled `pty_busy`);
// - unseen: a terminal of a background project printed output since the project was last shown.
// Kept apart from the project store: it changes often and is never persisted.
import { createStore, type StoreApi } from "zustand/vanilla";
import type { TerminalRole } from "./layout";
import type { ProjectStoreApi } from "./projectStore";

export interface ActivityState {
  /** Per project, the roles whose terminal runs a foreground job. */
  busy: Record<string, Partial<Record<TerminalRole, true>>>;
  /** Projects with output not yet seen. */
  unseen: Record<string, true>;
  setBusy(projectId: string, role: TerminalRole, busy: boolean): void;
  markUnseen(projectId: string): void;
  clearUnseen(projectId: string): void;
  forget(projectId: string): void;
}

export type ActivityStoreApi = StoreApi<ActivityState>;

export interface ProjectActivity {
  busy: boolean;
  unseen: boolean;
}

export function projectActivity(s: ActivityState, projectId: string): ProjectActivity {
  const roles = s.busy[projectId];
  return {
    busy: roles !== undefined && Object.keys(roles).length > 0,
    unseen: s.unseen[projectId] === true,
  };
}

const without = <T>(record: Record<string, T>, key: string): Record<string, T> => {
  const { [key]: _, ...rest } = record;
  return rest;
};

export function createActivityStore(): ActivityStoreApi {
  return createStore<ActivityState>()((set, get) => ({
    busy: {},
    unseen: {},
    setBusy(projectId, role, busy) {
      const roles = get().busy[projectId] ?? {};
      if ((roles[role] === true) === busy) return;
      const next = busy
        ? { ...roles, [role]: true as const }
        : (without(roles, role) as Partial<Record<TerminalRole, true>>);
      set({ busy: { ...get().busy, [projectId]: next } });
    },
    markUnseen(projectId) {
      if (get().unseen[projectId]) return;
      set({ unseen: { ...get().unseen, [projectId]: true } });
    },
    clearUnseen(projectId) {
      if (!get().unseen[projectId]) return;
      set({ unseen: without(get().unseen, projectId) });
    },
    forget(projectId) {
      const s = get();
      if (!(projectId in s.busy) && !(projectId in s.unseen)) return;
      set({ busy: without(s.busy, projectId), unseen: without(s.unseen, projectId) });
    },
  }));
}

/**
 * Keeps activity in step with the projects: the active project never shows "unseen" (cleared when it is
 * activated), and closed projects are forgotten. Returns the unsubscribe function.
 */
export function linkActivity(activity: ActivityStoreApi, projects: ProjectStoreApi): () => void {
  const sync = (activeId: string | null, open: Set<string>) => {
    const a = activity.getState();
    if (activeId) a.clearUnseen(activeId);
    for (const id of new Set([...Object.keys(a.busy), ...Object.keys(a.unseen)])) {
      if (!open.has(id)) a.forget(id);
    }
  };
  const s = projects.getState();
  sync(s.activeId, new Set(s.projects.map((p) => p.id)));
  return projects.subscribe((next, prev) => {
    if (next.activeId === prev.activeId && next.projects === prev.projects) return;
    sync(next.activeId, new Set(next.projects.map((p) => p.id)));
  });
}
