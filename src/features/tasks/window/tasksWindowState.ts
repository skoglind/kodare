import { createStore, type StoreApi } from "zustand/vanilla";
import { toIpcError } from "../../../ipc/errors";
import type { TasksWindowRequest } from "../../../ipc/types";
import {
  sideWindow,
  type SideWindowServices,
  type SideWindowState,
} from "../../../windows/sideWindow";

interface TasksWindowServices extends SideWindowServices<TasksWindowRequest> {
  openTask(projectId: string, taskId: string): Promise<void>;
}

export interface TasksWindowState extends SideWindowState<TasksWindowRequest> {
  /** In the main window; a failure is told in this one. */
  openTask(taskId: string): Promise<void>;
}

export type TasksWindowStore = StoreApi<TasksWindowState>;

export function createTasksWindowState(services: TasksWindowServices): TasksWindowStore {
  return createStore<TasksWindowState>()((_set, get, store) => ({
    ...sideWindow(store, services),
    async openTask(taskId) {
      const projectId = get().current;
      if (projectId === null) return;
      try {
        await services.openTask(projectId, taskId);
      } catch (e) {
        get().notify(`Could not open ${taskId} in Kodare: ${toIpcError(e).message}`);
      }
    },
  }));
}
