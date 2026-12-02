// The Tasks window's composition root (T-TASK-e): its own tasks store over the same backend as the main window (its
// own channel, `tasks_listen` per webview) and the window state (`tasks_window_listen`). Every open project of the
// main window is tracked, for the switcher's counts; a closed one is forgotten. The window changes a task's status and
// the backlog's order on the board, and a task's fields and comments, Archive and Delete… in its task pane (TASK-000053,
// D-249; TASK-000050); it creates no task (that is the main window's Tasks widget and tab).
import type { Ipc } from "../ipc/commands";
import { createTasksStore, type TasksStore } from "../state/tasks";
import { createTasksWindowState, type TasksWindowStore } from "./tasksWindowState";

/** What the Tasks window calls: only commands its capability grants (capabilities/tasks-window.json). */
export type TasksWindowIpc = Pick<
  Ipc,
  | "tasksListen"
  | "tasksList"
  | "taskShow"
  | "taskSetStatus"
  | "taskReorder"
  | "taskUpdate"
  | "taskComment"
  | "taskArchive"
  | "taskDelete"
  | "tasksWindowListen"
  | "tasksWindowOptionsSet"
  | "tasksWindowClose"
  | "tasksWindowOpenTask"
>;

export interface TasksWindowApp {
  window: TasksWindowStore;
  tasks: TasksStore;
}

/** A change this window does not make: tasks are created in the main window. */
const elsewhere = () =>
  Promise.reject(new Error("create tasks in the Tasks widget or tab of Kodare's main window"));

export function bootstrapTasksWindow(ipc: TasksWindowIpc): TasksWindowApp {
  const tasks = createTasksStore({
    listen: (onUpdate) => ipc.tasksListen(onUpdate),
    list: (id, fresh) => ipc.tasksList(id, fresh),
    show: (id, taskId) => ipc.taskShow(id, taskId),
    setStatus: (id, taskId, status, reason) => ipc.taskSetStatus(id, taskId, status, reason),
    reorder: (id, taskId, position) => ipc.taskReorder(id, taskId, position),
    update: (id, taskId, sha, fields) => ipc.taskUpdate(id, taskId, sha, fields),
    comment: (id, taskId, text) => ipc.taskComment(id, taskId, text),
    // The task pane's Archive and Delete… (TASK-000050); the Archived list stays the main window's Tasks tab.
    archive: (id, taskId) => ipc.taskArchive(id, taskId),
    delete: (id, taskId, sha) => ipc.taskDelete(id, taskId, sha),
    create: elsewhere,
  });
  const window = createTasksWindowState({
    listen: (onChange) => ipc.tasksWindowListen(onChange),
    setOptions: (alwaysOnTop, reopen) => ipc.tasksWindowOptionsSet(alwaysOnTop, reopen),
    close: () => ipc.tasksWindowClose(),
    openTask: (projectId, taskId) => ipc.tasksWindowOpenTask(projectId, taskId),
  });

  // The tasks of every open project of the main window (the switcher shows their counts).
  const tracked = new Set<string>();
  window.subscribe((s, prev) => {
    if (s.projects === prev.projects) return;
    const open = new Set(s.projects.map((p) => p.id));
    for (const id of open)
      if (!tracked.has(id)) {
        tracked.add(id);
        tasks.getState().track(id);
      }
    for (const id of [...tracked])
      if (!open.has(id)) {
        tracked.delete(id);
        tasks.getState().forget(id);
      }
  });

  void tasks.getState().start();
  void window.getState().start();
  return { window, tasks };
}
