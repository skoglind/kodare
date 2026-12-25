// The window has its own store over the same backend as the main window.
import type { Ipc } from "../../../ipc/commands";
import { taskEdits, taskIdsWithEdits } from "../taskEdits";
import { createTasksStore, type TasksStore } from "../store";
import { trackProjects } from "../../../windows/secondaryWindow";
import { createWindowForms } from "../../../windows/windowForms";
import { createTasksWindowState, type TasksWindowStore } from "./tasksWindowState";

/** Only commands its capability grants (capabilities/tasks-window.json). */
type TasksWindowIpc = Pick<
  Ipc,
  | "tasksListen"
  | "tasksList"
  | "taskShow"
  | "taskSetStatus"
  | "taskReorder"
  | "taskUpdate"
  | "taskComment"
  | "taskSendBack"
  | "taskArchive"
  | "taskDelete"
  | "tasksWindowListen"
  | "tasksWindowOptionsSet"
  | "tasksWindowClose"
  | "sideWindowCloseHeard"
  | "sideWindowForms"
  | "sideWindowKept"
  | "draftsWrite"
  | "draftsDelete"
  | "tasksWindowEdited"
  | "tasksWindowOpenTask"
  | "clipboardWrite"
>;

export interface TasksWindowApp {
  window: TasksWindowStore;
  tasks: TasksStore;
  copy(text: string): Promise<void>;
}

/** Tasks are created in the main window. */
const elsewhere = () =>
  Promise.reject(new Error("create tasks in the Tasks tab of Kodare's main window"));

export function bootstrapTasksWindow(ipc: TasksWindowIpc): TasksWindowApp {
  const tasks = createTasksStore({
    listen: (onUpdate) => ipc.tasksListen(onUpdate),
    list: (id, fresh) => ipc.tasksList(id, fresh),
    show: (id, taskId) => ipc.taskShow(id, taskId),
    setStatus: (id, taskId, status, reason) => ipc.taskSetStatus(id, taskId, status, reason),
    reorder: (id, taskId, position) => ipc.taskReorder(id, taskId, position),
    update: (id, taskId, sha, fields) => ipc.taskUpdate(id, taskId, sha, fields),
    comment: (id, taskId, text) => ipc.taskComment(id, taskId, text),
    sendBack: (id, taskId, comment) => ipc.taskSendBack(id, taskId, comment),
    // The Archived list stays the main window's Tasks tab.
    archive: (id, taskId, undo) => ipc.taskArchive(id, taskId, undo),
    delete: (id, taskId, sha) => ipc.taskDelete(id, taskId, sha),
    create: elsewhere,
  });
  const forms = createWindowForms({
    ipc,
    kinds: { tasks: taskEdits },
    notify: (text) => window.getState().notify(text),
  });
  const window: TasksWindowStore = createTasksWindowState({
    listen: (onChange) =>
      ipc.tasksWindowListen((snapshot) => {
        onChange(snapshot);
        forms.follow(snapshot);
      }),
    setAlwaysOnTop: (on) => ipc.tasksWindowOptionsSet(on),
    close: () => ipc.tasksWindowClose(),
    closeHeard: () => ipc.sideWindowCloseHeard(),
    settle: () => forms.settle(),
    openTask: (projectId, taskId) => ipc.tasksWindowOpenTask(projectId, taskId),
  });

  // The switcher shows every open project's counts.
  trackProjects(
    window,
    (id) => {
      tasks.getState().track(id);
      forms.open(id);
    },
    (id) => {
      forms.close(id);
      tasks.getState().forget(id);
      taskEdits.getState().forget(id);
    },
  );

  // For the close questions.
  taskEdits.subscribe((s, prev) => {
    if (Object.keys(s.edits).join() === Object.keys(prev.edits).join()) return;
    void ipc
      .tasksWindowEdited(
        window
          .getState()
          .projects.flatMap((p) =>
            taskIdsWithEdits(s, p.id).map((taskId) => ({ projectId: p.id, taskId })),
          ),
      )
      .catch(() => undefined);
  });

  void tasks.getState().start();
  void window.getState().start();
  return { window, tasks, copy: (text) => ipc.clipboardWrite("clipboard", text) };
}
