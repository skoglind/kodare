// The user's unsaved edits of task documents (T-TASK-e), kept per task outside the view so they survive switching
// tabs (a hidden tab's view is unmounted) and the task changing on disk meanwhile: only the fields the user touched are
// held; the others always show the task as it is now. Saving sends the touched fields that differ from the task now,
// checked against the version shown (`task_update`'s `expectedSha256`).
import { createStore, type StoreApi } from "zustand/vanilla";
import type { TaskAssignee, TaskDetail, TaskFields } from "../../../ipc/types";
import { taskKey, type TaskDetailState, type TasksStore } from "../../../state/tasks";

/** The task's editable fields as the form shows them (lists as comma-separated text). */
export interface TaskForm {
  title: string;
  assignee: TaskAssignee;
  labels: string;
  refs: string;
  blockedReason: string;
  description: string;
  doneWhen: string;
}

/** The fields one task's form changed, and the version (`sha256`) shown when the first change was made. */
export interface TaskEdit {
  base: string;
  fields: Partial<TaskForm>;
}

export interface TaskEditsState {
  /** Keyed by `taskKey(projectId, taskId)`. */
  edits: Readonly<Record<string, TaskEdit>>;
  /** The user changed a field of task `detail` (a value equal to the task's own drops the change). */
  change(projectId: string, detail: TaskDetail, change: Partial<TaskForm>): void;
  /** Drops a task's edits (saved, or discarded by the user). */
  discard(projectId: string, taskId: string): void;
  /** Drops every edit of a project (it closed). */
  forget(projectId: string): void;
}

export type TaskEditsStore = StoreApi<TaskEditsState>;

/** A comma-separated list as the protocol's list: trimmed, empty items dropped. */
export function parseList(text: string): string[] {
  return text
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "");
}

/** The form of a task as it is. */
export function formOf(detail: TaskDetail): TaskForm {
  return {
    title: detail.title,
    assignee: detail.assignee,
    labels: detail.labels.join(", "),
    refs: detail.refs.join(", "),
    blockedReason: detail.blockedReason ?? "",
    description: detail.description,
    doneWhen: detail.doneWhen,
  };
}

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((x, i) => x === b[i]);

/** Whether a form value says the same as the task's own (lists compared as lists, the title trimmed). */
function same<K extends keyof TaskForm>(key: K, value: TaskForm[K], detail: TaskDetail): boolean {
  if (key === "labels") return sameList(parseList(value as string), detail.labels);
  if (key === "refs") return sameList(parseList(value as string), detail.refs);
  if (key === "title") return (value as string).trim() === detail.title;
  return value === formOf(detail)[key];
}

/** What a save sends: the edited fields that differ from the task now (a blocked reason only while blocked). */
export function changedFields(edit: TaskEdit | undefined, detail: TaskDetail): TaskFields {
  const fields: TaskFields = {};
  if (!edit) return fields;
  const f = edit.fields;
  if (f.title !== undefined && !same("title", f.title, detail)) fields.title = f.title.trim();
  if (f.assignee !== undefined && f.assignee !== detail.assignee) fields.assignee = f.assignee;
  if (f.labels !== undefined && !same("labels", f.labels, detail))
    fields.labels = parseList(f.labels);
  if (f.refs !== undefined && !same("refs", f.refs, detail)) fields.refs = parseList(f.refs);
  if (
    f.blockedReason !== undefined &&
    detail.status === "blocked" &&
    f.blockedReason.trim() !== (detail.blockedReason ?? "")
  )
    fields.blockedReason = f.blockedReason.trim();
  if (f.description !== undefined && f.description !== detail.description)
    fields.description = f.description;
  if (f.doneWhen !== undefined && f.doneWhen !== detail.doneWhen) fields.doneWhen = f.doneWhen;
  return fields;
}

/** The form as shown: the task now, with the user's edits on top. */
export function shownForm(edit: TaskEdit | undefined, detail: TaskDetail): TaskForm {
  return { ...formOf(detail), ...edit?.fields };
}

export function createTaskEdits(): TaskEditsStore {
  return createStore<TaskEditsState>()((set) => ({
    edits: {},
    change(projectId, detail, change) {
      const key = taskKey(projectId, detail.id);
      set((s) => {
        const held = s.edits[key];
        const fields: Partial<TaskForm> = { ...held?.fields };
        for (const [k, v] of Object.entries(change) as [keyof TaskForm, string][]) {
          if (same(k, v as never, detail)) delete fields[k];
          else (fields as Record<string, string>)[k] = v;
        }
        const edits = { ...s.edits };
        if (Object.keys(fields).length === 0) delete edits[key];
        else edits[key] = { base: held?.base ?? detail.sha256, fields };
        return { edits };
      });
    },
    discard(projectId, taskId) {
      const key = taskKey(projectId, taskId);
      set((s) => {
        if (!(key in s.edits)) return s;
        const edits = { ...s.edits };
        delete edits[key];
        return { edits };
      });
    },
    forget(projectId) {
      const prefix = taskKey(projectId, "");
      set((s) => {
        const kept = Object.entries(s.edits).filter(([key]) => !key.startsWith(prefix));
        return kept.length === Object.keys(s.edits).length
          ? s
          : { edits: Object.fromEntries(kept) };
      });
    },
  }));
}

/** The page's task edits (the main window's task documents). */
export const taskEdits: TaskEditsStore = createTaskEdits();

/** Whether task `taskId` of the project holds unsaved edits (its tab's dot). */
export const hasTaskEdits = (s: TaskEditsState, projectId: string, taskId: string): boolean =>
  taskKey(projectId, taskId) in s.edits;

/** The tasks of a project that hold unsaved edits, by ID (the close questions, T-TASK-g). */
export const taskIdsWithEdits = (s: TaskEditsState, projectId: string): string[] => {
  const prefix = taskKey(projectId, "");
  return Object.keys(s.edits)
    .filter((key) => key.startsWith(prefix))
    .map((key) => key.slice(prefix.length));
};

/** How long a save from outside the view waits for the task to load (ms). */
const LOAD_WAIT = 10_000;

/** Whether a detail's state is settled: loaded (not being read again), missing or failed. */
const settled = (d: TaskDetailState | undefined): d is TaskDetailState =>
  d !== undefined && d.kind !== "loading" && !(d.kind === "loaded" && d.refreshing);

export type TaskSaveResult = "saved" | "unchanged" | { failed: string };

/**
 * Saves a task's held edits from outside its view (the close questions, T-TASK-g) as the view's Save does: the task is
 * loaded (watched for the while), the touched fields that differ from it now are sent against the version loaded, and
 * the edits are dropped once saved — or when nothing differs any more. `failed` says why it was not saved (the edits
 * are kept).
 */
export async function saveTaskEdit(
  tasks: TasksStore,
  edits: TaskEditsStore,
  projectId: string,
  taskId: string,
): Promise<TaskSaveResult> {
  if (!hasTaskEdits(edits.getState(), projectId, taskId)) return "unchanged";
  const project = tasks.getState().byProject[projectId];
  if (project?.kind === "ready" && project.summary.unavailable)
    return { failed: "the project's tasks/ folder cannot be used right now." };
  const key = taskKey(projectId, taskId);
  const stop = tasks.getState().watchDetail(projectId, taskId);
  try {
    const state = await new Promise<TaskDetailState | undefined>((resolve) => {
      const now = tasks.getState().details[key];
      if (settled(now)) {
        resolve(now);
        return;
      }
      const timer = setTimeout(() => {
        unsubscribe();
        resolve(tasks.getState().details[key]);
      }, LOAD_WAIT);
      const unsubscribe = tasks.subscribe((s) => {
        const d = s.details[key];
        if (!settled(d)) return;
        clearTimeout(timer);
        unsubscribe();
        resolve(d);
      });
    });
    if (state?.kind === "missing") return { failed: `${taskId} no longer exists.` };
    if (state?.kind === "error") return { failed: state.message };
    if (state?.kind !== "loaded") return { failed: `${taskId} could not be read in time.` };
    const detail = state.detail;
    const fields = changedFields(edits.getState().edits[key], detail);
    if (Object.keys(fields).length === 0) {
      edits.getState().discard(projectId, taskId);
      return "unchanged";
    }
    if (fields.title !== undefined && fields.title === "")
      return { failed: "a task needs a title." };
    await tasks.getState().update(projectId, taskId, detail.sha256, fields);
    edits.getState().discard(projectId, taskId);
    return "saved";
  } catch (e) {
    return { failed: e instanceof Error ? e.message : String(e) };
  } finally {
    stop();
  }
}
