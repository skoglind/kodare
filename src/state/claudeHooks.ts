// Each project's Claude Code hook status, as a store (T-INV-53, WB-11): the Agents widget and the statusbar overlay
// the project's own Claude terminal on the `claude agents` list with it, so the list, the header count and the
// statusbar say what the Claude widget says (the hooks report within 1–2 s; the CLI poll runs every 15–60 s).
//
// Fed from the status poller through claudeWorklog.ts's `changed` (the same feed as claudeWaiting.ts). The poller
// reports every tick; the store changes only when something shown changes (state, event, detail, session, background
// tasks), so its subscribers render on a change, not on each tick.
import { createStore, type StoreApi } from "zustand/vanilla";
import type { ClaudeStatus } from "../ipc/types";

export interface ClaudeHooksState {
  /** Per project whose Claude terminal runs Claude Code with Kodare's hooks: its last status. */
  byProject: Record<string, ClaudeStatus>;
  /** The project's hook status now (null: no Claude Code with hooks runs there). */
  report(projectId: string, status: ClaudeStatus | null): void;
}

export type ClaudeHooksStore = StoreApi<ClaudeHooksState>;

/** Whether two statuses differ in what is shown (the time and the usage snapshot are not). */
export const sameHook = (a: ClaudeStatus, b: ClaudeStatus): boolean =>
  a.state === b.state &&
  a.event === b.event &&
  a.detail === b.detail &&
  a.sessionId === b.sessionId &&
  a.backgroundTasks === b.backgroundTasks;

export function createClaudeHooks(): ClaudeHooksStore {
  return createStore<ClaudeHooksState>()((set, get) => ({
    byProject: {},
    report(projectId, status) {
      const current = get().byProject[projectId];
      if (status === null) {
        if (!current) return;
        const { [projectId]: _, ...rest } = get().byProject;
        set({ byProject: rest });
        return;
      }
      if (current && sameHook(current, status)) return;
      set({ byProject: { ...get().byProject, [projectId]: status } });
    },
  }));
}
