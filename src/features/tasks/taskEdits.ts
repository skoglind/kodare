// Kept outside the view, so edits survive a tab switch and the task changing on disk: only the
// fields the user touched are held, the others show the task as it is now.
import { errorText } from "../../ipc/errors";
import { createStore, type StoreApi } from "zustand/vanilla";
import type { TaskDetail, TaskFields } from "../../ipc/types";
import { isRecord } from "../../state/keptView";
import { taskKey, type TaskDetailState, type TasksStore } from "./store";

type Value = string | string[];
interface Field {
  name: string;
  read(detail: TaskDetail): Value;
  /** What is saved of the typed text. */
  parse(text: string): Value;
  /** Whether a task as it is now has it. */
  when?(detail: TaskDetail): boolean;
}

const trimmed = (text: string) => text.trim();
const asTyped = (text: string) => text;

/** Trimmed, empty items dropped. */
function parseList(text: string): string[] {
  return text
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "");
}

/** All that is said of a field of the form, but its place in it. */
export const FIELD = {
  title: { name: "Title", read: (d) => d.title, parse: trimmed },
  labels: { name: "Labels", read: (d) => d.labels, parse: parseList },
  refs: { name: "References", read: (d) => d.refs, parse: parseList },
  blockedReason: {
    name: "Blocked because",
    read: (d) => d.blockedReason ?? "",
    parse: trimmed,
    when: (d) => d.status === "blocked",
  },
  description: { name: "Description", read: (d) => d.description, parse: asTyped },
  doneWhen: { name: "Done when", read: (d) => d.doneWhen, parse: asTyped },
} satisfies { [K in Exclude<keyof TaskFields, "assignee">]-?: Field };

type FieldKey = keyof typeof FIELD;
export const FIELD_KEYS = Object.keys(FIELD) as FieldKey[];
const field = (key: FieldKey): Field => FIELD[key];

/** As the form shows them (lists as comma-separated text). */
export type TaskForm = Record<FieldKey, string>;

const textOf = (value: Value): string => (Array.isArray(value) ? value.join(", ") : value);
const saysSame = (key: FieldKey, typed: string, value: Value): boolean =>
  textOf(field(key).parse(typed)) === textOf(value);
const keysOf = (form: Partial<TaskForm>) => FIELD_KEYS.filter((k) => form[k] !== undefined);

interface TaskEdit {
  /** Each held field's value when it was first changed or last saved. */
  origin: Partial<TaskForm>;
  fields: Partial<TaskForm>;
}

export interface TaskEditsState {
  /** Keyed by `taskKey(projectId, taskId)`. */
  edits: Readonly<Record<string, TaskEdit>>;
  /** A value equal to the task's own drops the change. */
  change(projectId: string, detail: TaskDetail, change: Partial<TaskForm>): void;
  discard(projectId: string, taskId: string): void;
  /**
   * `now`: the task written. Drops the held fields that still say what was sent, and all when none
   * is a change to it any more; words typed while the write ran stay.
   */
  saved(projectId: string, taskId: string, sent: TaskFields, now: TaskDetail): void;
  forget(projectId: string): void;
  /** What a restart keeps, by task. */
  keep(projectId: string): Record<string, TaskEdit>;
  /** Changes the user has started meanwhile stay. */
  restore(projectId: string, saved: unknown): void;
  /** The task (`taskKey`) whose view opens next in Edit, in its description. */
  describing: string | null;
  describe(projectId: string, taskId: string): void;
  describeDone(): void;
}

function keptForm(saved: unknown): Partial<TaskForm> {
  const out: Partial<TaskForm> = {};
  if (!isRecord(saved)) return out;
  for (const k of FIELD_KEYS) {
    const v = saved[k];
    if (typeof v === "string") out[k] = v;
  }
  return out;
}

export type TaskEditsStore = StoreApi<TaskEditsState>;

export const formOf = (detail: TaskDetail): TaskForm =>
  Object.fromEntries(FIELD_KEYS.map((k) => [k, textOf(field(k).read(detail))])) as TaskForm;

/** The edited fields that differ from the task now (a blocked reason only while blocked). */
export function changedFields(edit: TaskEdit | undefined, detail: TaskDetail): TaskFields {
  const typed = edit?.fields ?? {};
  return Object.fromEntries(
    keysOf(typed)
      .filter((k) => field(k).when?.(detail) ?? true)
      .filter((k) => !saysSame(k, typed[k]!, field(k).read(detail)))
      .map((k) => [k, field(k).parse(typed[k]!)]),
  );
}

/**
 * The held fields whose value changed on disk since the edit began: saving them would replace the
 * newer text.
 */
export function conflictingFields(edit: TaskEdit | undefined, detail: TaskDetail): FieldKey[] {
  if (!edit) return [];
  const now = formOf(detail);
  const changed = changedFields(edit, detail);
  return keysOf(edit.fields).filter(
    (k) => k in changed && edit.origin[k] !== undefined && edit.origin[k] !== now[k],
  );
}

/** The task now, with the user's edits on top. */
export function shownForm(edit: TaskEdit | undefined, detail: TaskDetail): TaskForm {
  return { ...formOf(detail), ...edit?.fields };
}

export function createTaskEdits(): TaskEditsStore {
  return createStore<TaskEditsState>()((set, get) => ({
    edits: {},
    describing: null,
    describe: (projectId, taskId) => set({ describing: taskKey(projectId, taskId) }),
    describeDone: () => set({ describing: null }),
    change(projectId, detail, change) {
      const key = taskKey(projectId, detail.id);
      set((s) => {
        const held = s.edits[key];
        const fields: Partial<TaskForm> = { ...held?.fields };
        for (const k of keysOf(change)) {
          if (saysSame(k, change[k]!, field(k).read(detail))) delete fields[k];
          else fields[k] = change[k];
        }
        const origin = { ...held?.origin };
        const now = formOf(detail);
        for (const k of keysOf(fields)) origin[k] ??= now[k];
        const edits = { ...s.edits };
        if (Object.keys(fields).length === 0) delete edits[key];
        else edits[key] = { origin, fields };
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
    saved(projectId, taskId, sent, now) {
      const key = taskKey(projectId, taskId);
      set((s) => {
        const held = s.edits[key];
        if (!held) return s;
        const fields: Partial<TaskForm> = {};
        // The task on disk now holds what was sent: a field typed on top of it began from that.
        const origin: Partial<TaskForm> = {};
        for (const k of keysOf(held.fields)) {
          const written = sent[k];
          if (written !== undefined && saysSame(k, held.fields[k]!, written)) continue;
          fields[k] = held.fields[k];
          origin[k] = written === undefined ? held.origin[k] : textOf(written);
        }
        const edits = { ...s.edits };
        const left: TaskEdit = { origin, fields };
        if (Object.keys(changedFields(left, now)).length === 0) delete edits[key];
        else edits[key] = left;
        return { edits };
      });
    },
    keep(projectId) {
      const prefix = taskKey(projectId, "");
      return Object.fromEntries(
        Object.entries(get().edits)
          .filter(([key]) => key.startsWith(prefix))
          .map(([key, edit]) => [key.slice(prefix.length), edit]),
      );
    },
    restore(projectId, saved) {
      if (!isRecord(saved)) return;
      const edits: Record<string, TaskEdit> = {};
      for (const [id, value] of Object.entries(saved)) {
        if (!isRecord(value)) continue;
        const fields = keptForm(value.fields);
        if (Object.keys(fields).length > 0)
          edits[taskKey(projectId, id)] = {
            origin: keptForm(value.origin),
            fields,
          };
      }
      set((s) => ({ edits: { ...edits, ...s.edits } }));
    },
    forget(projectId) {
      const prefix = taskKey(projectId, "");
      set((s) => {
        const kept = Object.entries(s.edits).filter(([key]) => !key.startsWith(prefix));
        return {
          edits: kept.length === Object.keys(s.edits).length ? s.edits : Object.fromEntries(kept),
          describing: s.describing?.startsWith(prefix) ? null : s.describing,
        };
      });
    },
  }));
}

export const taskEdits: TaskEditsStore = createTaskEdits();

/** For the tab's dot. */
export const hasTaskEdits = (s: TaskEditsState, projectId: string, taskId: string): boolean =>
  taskKey(projectId, taskId) in s.edits;

/** For the close questions. */
export const taskIdsWithEdits = (s: TaskEditsState, projectId: string): string[] => {
  const prefix = taskKey(projectId, "");
  return Object.keys(s.edits)
    .filter((key) => key.startsWith(prefix))
    .map((key) => key.slice(prefix.length));
};

/** ms; how long a save from outside the view waits for the task to load. */
const LOAD_WAIT = 10_000;

/** Loaded (not being read again), missing or failed. */
const settled = (d: TaskDetailState | undefined): d is TaskDetailState =>
  d !== undefined && d.kind !== "loading" && !(d.kind === "loaded" && d.refreshing);

type TaskSaveResult = "saved" | "unchanged" | { failed: string };

/**
 * For the close questions, as the view's Save does. `failed` says why it was not saved (the edits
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
    const edit = edits.getState().edits[key];
    const fields = changedFields(edit, detail);
    const conflicts = conflictingFields(edit, detail);
    if (conflicts.length > 0)
      return {
        failed: `${conflicts.map((k) => FIELD[k].name).join(", ")} changed in the task's file too; open the task to see both and choose.`,
      };
    if (Object.keys(fields).length === 0) {
      edits.getState().discard(projectId, taskId);
      return "unchanged";
    }
    if (fields.title !== undefined && fields.title === "")
      return { failed: "a task needs a title." };
    const saved = await tasks.getState().update(projectId, taskId, detail.sha256, fields);
    edits.getState().saved(projectId, taskId, fields, saved);
    return "saved";
  } catch (e) {
    return { failed: errorText(e) };
  } finally {
    stop();
  }
}
