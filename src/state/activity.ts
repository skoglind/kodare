// Apart from the project store: it changes often and is never persisted.
import { createStore, type StoreApi } from "zustand/vanilla";
import { without } from "./perProject";
import type { TerminalRole } from "./layout";
import { followOpen, type ProjectStoreApi } from "./projectStore";

export interface ActivityState {
  busy: Record<string, Partial<Record<TerminalRole, true>>>;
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

export function linkActivity(activity: ActivityStoreApi, projects: ProjectStoreApi): () => void {
  return followOpen(projects, (activeId, open) => {
    const a = activity.getState();
    if (activeId) a.clearUnseen(activeId);
    for (const id of new Set([...Object.keys(a.busy), ...Object.keys(a.unseen)])) {
      if (!open.has(id)) a.forget(id);
    }
  });
}
