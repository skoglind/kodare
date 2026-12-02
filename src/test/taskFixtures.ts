// Task fixtures for the tasks store, the Tasks widget and tab tests (T-TASK-d).
import { vi } from "vitest";
import type {
  TaskDetail,
  TaskEntry,
  TaskFields,
  TaskPosition,
  TaskStatus,
  TasksSummary,
  TasksUpdate,
} from "../ipc/types";
import { createTasksStore, type TasksServices } from "../state/tasks";

export const taskEntry = (over: Partial<TaskEntry> = {}): TaskEntry => ({
  id: "TASK-000001",
  title: "A task",
  status: "todo",
  assignee: "claude",
  labels: [],
  blockedReason: null,
  refs: [],
  createdBy: "user",
  createdAt: "2026-11-29T10:00:00+01:00",
  updatedAt: "2026-11-29T10:00:00+01:00",
  lastLog: null,
  rank: null,
  sha256: "sha-1",
  ...over,
});

/** A summary of `entries` as given (open ones first in order, then done): counts and ranks follow. */
export function tasksSummary(entries: TaskEntry[], over: Partial<TasksSummary> = {}): TasksSummary {
  const n = (s: TaskStatus) => entries.filter((e) => e.status === s).length;
  let rank = 0;
  return {
    revision: 1,
    unavailable: null,
    counts: {
      todo: n("todo"),
      inProgress: n("in_progress"),
      inReview: n("in_review"),
      blocked: n("blocked"),
      done: n("done"),
      invalid: 0,
      incomplete: 0,
      archived: 0,
    },
    entries: entries.map((e) => ({ ...e, rank: e.status === "done" ? null : rank++ })),
    files: [],
    backlogProblems: [],
    ...over,
  };
}

/** Task `n`'s id (`TASK-00000n`). */
export const tid = (n: number): string => `TASK-${String(n).padStart(6, "0")}`;

/** Entries with the given statuses, ids TASK-000001… in that order, titled "Task n". */
export const tasksOf = (...statuses: TaskStatus[]): TaskEntry[] =>
  statuses.map((status, i) =>
    taskEntry({
      id: tid(i + 1),
      title: `Task ${i + 1}`,
      status,
      sha256: `sha-${i + 1}`,
      blockedReason: status === "blocked" ? "waiting" : null,
    }),
  );

export const taskDetail = (entry: TaskEntry, over: Partial<TaskDetail> = {}): TaskDetail => ({
  revision: 1,
  archived: false,
  file: `${entry.id}.md`,
  sha256: entry.sha256,
  schemaVersion: 1,
  id: entry.id,
  title: entry.title,
  status: entry.status,
  createdAt: entry.createdAt,
  updatedAt: entry.updatedAt,
  createdBy: entry.createdBy,
  assignee: entry.assignee,
  labels: entry.labels,
  blockedReason: entry.blockedReason,
  blockedFrom: null,
  refs: entry.refs,
  description: "",
  doneWhen: "",
  sections: [],
  log: [],
  ...over,
});

/** A tasks store over fake services: project "p1" lists `first`; `push` sends a newer summary over the channel.
 * `show` answers a task the latest summary lists (or any task before a second summary), else NotFound — or, when
 * `archived` holds it, the task as archived (TASK-000050). */
export function fakeTasks(first: TasksSummary) {
  let onUpdate: ((u: TasksUpdate) => void) | null = null;
  let revision = first.revision;
  let latest: TasksSummary | null = null;
  const archived: TaskEntry[] = [];
  const services = {
    listen: vi.fn(async (cb: (u: TasksUpdate) => void) => {
      onUpdate = cb;
    }),
    list: vi.fn(async (): Promise<TasksSummary> => first),
    show: vi.fn(async (_p: string, taskId: string): Promise<TaskDetail> => {
      const old = archived.find((e) => e.id === taskId);
      if (old) return taskDetail(old, { archived: true, file: `archive/2026/${taskId}.md` });
      const listed = (latest ?? first).entries.find((e) => e.id === taskId);
      if (listed) return taskDetail(listed);
      throw { kind: "NotFound", message: `${taskId} does not exist` };
    }),
    update: vi.fn(
      (_p: string, _t: string, _sha: string, _f: TaskFields) =>
        new Promise<TaskDetail>(() => undefined),
    ),
    setStatus: vi.fn(async (_p: string, taskId: string, status: TaskStatus, _reason?: string) =>
      taskDetail(taskEntry({ id: taskId, status })),
    ),
    reorder: vi.fn(
      (_p: string, _t: string, _pos: TaskPosition) => new Promise<TasksSummary>(() => undefined),
    ),
    comment: vi.fn(
      (_p: string, _t: string, _text: string) => new Promise<TaskDetail>(() => undefined),
    ),
    create: vi.fn(async (_p: string, title: string, _top?: boolean) =>
      taskDetail(taskEntry({ title })),
    ),
    archive: vi.fn(async (_p: string, _t: string): Promise<TasksSummary> => ({
      ...(latest ?? first),
      revision: ++revision,
    })),
    delete: vi.fn(async (_p: string, _t: string, _sha?: string): Promise<TasksSummary> => ({
      ...(latest ?? first),
      revision: ++revision,
    })),
    archived: vi.fn(async (_p: string): Promise<TaskEntry[]> => [...archived]),
    now: () => 1000,
  } satisfies TasksServices;
  const tasks = createTasksStore(services);
  const push = (s: TasksSummary, id = "p1") => {
    revision = Math.max(revision, s.revision) + 1;
    latest = s;
    onUpdate?.({ id, summary: { ...s, revision } });
  };
  /** Puts tasks into the fake archive (`show` answers them as archived, `archived` lists them). */
  const archive = (...entries: TaskEntry[]) => archived.push(...entries);
  return { tasks, services, push, archive, revision: () => revision };
}
