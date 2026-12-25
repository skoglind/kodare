// A summary replaces the one held only when its `revision` is newer. The user's reorders are shown
// at once: each one waiting for its answer is applied on top of every summary taken meanwhile, so
// nothing late takes a later move back. After `forget()` late answers are ignored.
import type { StoreApi } from "zustand/vanilla";
import { toIpcError } from "../../ipc/errors";
import type {
  SentBack,
  TaskDetail,
  TaskEntry,
  TaskFields,
  TaskPosition,
  TaskStatus,
  TasksSummary,
  TasksUpdate,
} from "../../ipc/types";
import {
  createFolderStore,
  type DetailState,
  type FolderApi,
  type ProjectState,
} from "../../state/folderStore";

export interface TasksServices {
  listen(onUpdate: (update: TasksUpdate) => void): Promise<void>;
  /** `fresh`: read the folder now instead of the latest derivation. */
  list(projectId: string, fresh?: boolean): Promise<TasksSummary>;
  show(projectId: string, taskId: string): Promise<TaskDetail>;
  update(
    projectId: string,
    taskId: string,
    expectedSha256: string,
    fields: TaskFields,
  ): Promise<TaskDetail>;
  setStatus(
    projectId: string,
    taskId: string,
    status: TaskStatus,
    reason?: string,
  ): Promise<TaskDetail>;
  reorder(projectId: string, taskId: string, position: TaskPosition): Promise<TasksSummary>;
  comment(projectId: string, taskId: string, text: string): Promise<TaskDetail>;
  sendBack(projectId: string, taskId: string, comment: string): Promise<SentBack>;
  create(projectId: string, title: string): Promise<TaskDetail>;
  /** The optional ones: a page without them refuses these changes. */
  archive?(projectId: string, taskId: string, undo?: boolean): Promise<TasksSummary>;
  /** `expectedSha256`: the version the user confirmed. */
  delete?(projectId: string, taskId: string, expectedSha256?: string): Promise<TasksSummary>;
  /** Newest first. */
  archived?(projectId: string): Promise<TaskEntry[]>;
  /** For tests. */
  now?(): number;
}

export type ProjectTasks = ProjectState<TasksSummary>;
export type TaskDetailState = DetailState<TaskDetail>;

export interface TasksState extends FolderApi<TasksSummary, TaskDetail> {
  /** Shown at once; rejects with the reason when refused. */
  reorder(projectId: string, taskId: string, position: TaskPosition): Promise<void>;
  /** `reason` is needed for `blocked`. */
  setStatus(
    projectId: string,
    taskId: string,
    status: TaskStatus,
    reason?: string,
  ): Promise<TaskDetail>;
  /** Refused when the file changed since the version `expectedSha256`. */
  update(
    projectId: string,
    taskId: string,
    expectedSha256: string,
    fields: TaskFields,
  ): Promise<TaskDetail>;
  /** Appended to the task's log. */
  comment(projectId: string, taskId: string, text: string): Promise<TaskDetail>;
  /**
   * To in progress with the comment (needed, at most COMMENT_MAX), in one write; then Claude Code is
   * told once it is idle. Rejects with the reason when nothing was written, so a new try writes the
   * comment once.
   */
  sendBack(projectId: string, taskId: string, comment: string): Promise<SentBack>;
  /** Assigned to Claude, at the bottom of the backlog. */
  create(projectId: string, title: string): Promise<TaskDetail>;
  /** A done task, or with `undo` an archived one back; rejects with the reason when refused. */
  archive(projectId: string, taskId: string, undo?: boolean): Promise<void>;
  /** `expectedSha256`: the version confirmed. The ID is never used again. */
  delete(projectId: string, taskId: string, expectedSha256?: string): Promise<void>;
  /** Read now, newest change first. */
  archived(projectId: string): Promise<TaskEntry[]>;
}

export type TasksStore = StoreApi<TasksState>;

/** Why a page that was not given them refuses these. */
const NOT_HERE = "This window cannot archive or delete tasks.";

export const taskKey = (projectId: string, taskId: string): string => `${projectId}\n${taskId}`;

export const STATUS_LABEL: Record<TaskStatus, string> = {
  todo: "Todo",
  in_progress: "In Progress",
  in_review: "In Review",
  blocked: "Blocked",
  done: "Done",
};

/** In every list, menu and choice; left to right on the board. */
export const STATUS_ORDER: readonly TaskStatus[] = [
  "todo",
  "in_progress",
  "blocked",
  "in_review",
  "done",
];

/** Null past either end. */
export function nextStatus(status: TaskStatus, by: -1 | 1): TaskStatus | null {
  return STATUS_ORDER[STATUS_ORDER.indexOf(status) + by] ?? null;
}

/** The protocol's limits, enforced as you type (the backend checks them all). */
export const TITLE_MAX = 200;
export const REASON_MAX = 1000;
export const COMMENT_MAX = 2000;

/** The latest done tasks the tab and the board show, until all are asked for. */
export const DONE_SHOWN = 20;

export const tasksSummaryOf = (s: TasksState, projectId: string): TasksSummary | null => {
  const p = s.byProject[projectId];
  return p?.kind === "ready" ? p.summary : null;
};

export const taskEntryOf = (s: TasksState, projectId: string, taskId: string): TaskEntry | null =>
  tasksSummaryOf(s, projectId)?.entries.find((e) => e.id === taskId) ?? null;

/** What waits for the user; 0 while nothing is known or the folder is unavailable. */
export const inReviewOf = (s: TasksState, projectId: string): number => {
  const summary = tasksSummaryOf(s, projectId);
  return summary && !summary.unavailable ? summary.counts.inReview : 0;
};

/**
 * Once the AI workspace has a `tasks/` folder. Hidden while the first summary loads; shown when the
 * folder cannot be read or listing failed, so the reason shows.
 */
export const tasksAvailable = (s: TasksState, projectId: string): boolean => {
  const p = s.byProject[projectId];
  if (!p || p.kind === "loading") return false;
  if (p.kind === "error") return true;
  const why = p.summary.unavailable?.reason;
  return why === undefined || why === "unreadable";
};

/** Each in the summary's order. */
interface TaskGroups {
  inProgress: TaskEntry[];
  blocked: TaskEntry[];
  inReview: TaskEntry[];
  /** In the backlog's order: the top one is the next. */
  todo: TaskEntry[];
  /** Newest first. */
  done: TaskEntry[];
}

export function groupTasks(entries: readonly TaskEntry[]): TaskGroups {
  const groups: TaskGroups = { inProgress: [], blocked: [], inReview: [], todo: [], done: [] };
  for (const e of entries) {
    if (e.status === "in_progress") groups.inProgress.push(e);
    else if (e.status === "blocked") groups.blocked.push(e);
    else if (e.status === "in_review") groups.inReview.push(e);
    else if (e.status === "todo") groups.todo.push(e);
    else groups.done.push(e);
  }
  return groups;
}

/**
 * As the backend moves it (`backlog::moved`): `todo.index` is the place among the todo tasks after
 * the move (past the end: after the last one). Done tasks stay after the open ones. Unchanged when
 * `taskId` is not open.
 */
export function movedEntries(
  entries: readonly TaskEntry[],
  taskId: string,
  position: TaskPosition,
): TaskEntry[] {
  const moving = entries.find((e) => e.id === taskId);
  if (!moving || moving.status === "done") return [...entries];
  const open = entries.filter((e) => e.status !== "done" && e.id !== taskId);
  const done = entries.filter((e) => e.status === "done");
  let at: number;
  if (position.to === "top") at = 0;
  else if (position.to === "bottom") at = open.length;
  else {
    const todos = open.flatMap((e, k) => (e.status === "todo" ? [k] : []));
    const k = todos[Math.max(0, position.index)];
    at = k !== undefined ? k : todos.length > 0 ? todos[todos.length - 1]! + 1 : open.length;
  }
  open.splice(at, 0, moving);
  return [...open.map((e, rank) => (e.rank === rank ? e : { ...e, rank })), ...done];
}

/** The same revision, with the waiting reorders applied. */
function withMoves(summary: TasksSummary, moves: readonly Move[]): TasksSummary {
  if (moves.length === 0 || summary.unavailable) return summary;
  let entries = summary.entries;
  for (const m of moves) entries = movedEntries(entries, m.taskId, m.position);
  return { ...summary, entries };
}

interface Move {
  taskId: string;
  position: TaskPosition;
}

export function createTasksStore(services: TasksServices): TasksStore {
  /** Per project: the user's reorders not answered yet. */
  const moves = new Map<string, Move[]>();
  /** Per project: the end of the reorder queue (one at a time, in order). */
  const queues = new Map<string, Promise<unknown>>();

  return createFolderStore<TasksSummary, TaskDetail, TasksState>(
    {
      services,
      display: (projectId, summary) => withMoves(summary, moves.get(projectId) ?? []),
      /**
       * A task the summary no longer lists is asked for once more (an archived one comes from the
       * archive), else it is missing.
       */
      follow(core, projectId, taskId, summary) {
        if (summary.unavailable) return;
        const entry = summary.entries.find((e) => e.id === taskId);
        const d = core.get().details[taskKey(projectId, taskId)];
        if (!entry) {
          // Already known to be archived or gone: nothing changes it but the summary listing it
          // again.
          if ((d?.kind === "loaded" && d.detail.archived) || d?.kind === "missing") return;
        } else if (d?.kind === "loaded" && !d.detail.archived && d.detail.sha256 === entry.sha256)
          return;
        core.load(projectId, taskId);
      },
      onForget(projectId) {
        moves.delete(projectId);
        queues.delete(projectId);
      },
    },
    (core) => {
      /** Shown at once where something shows the task (unless an older version). */
      const answered = (projectId: string, detail: TaskDetail) => {
        if (core.forgotten.has(projectId)) return;
        const key = taskKey(projectId, detail.id);
        const t = core.tracks.get(key);
        if (!t || t.consumers === 0) return;
        const d = core.get().details[key];
        if (d?.kind === "loaded" && d.detail.revision > detail.revision) return;
        t.gen += 1;
        t.running = false;
        t.pending = false;
        core.putDetail(key, { kind: "loaded", detail, refreshing: false, error: null });
      };

      /** Without a live channel the summary would not follow, so list it. */
      const changed = (projectId: string) => {
        if (core.get().live.kind !== "live") core.list(projectId);
      };

      /** A refusal rejects with the backend's reason. */
      const run = <T>(projectId: string, fn: () => Promise<T>): Promise<T> =>
        Promise.resolve()
          .then(fn)
          .then(
            (result) => {
              changed(projectId);
              return result;
            },
            (e: unknown) => {
              throw new Error(toIpcError(e).message);
            },
          );

      const showHeld = (projectId: string) => {
        const held = core.base.get(projectId);
        if (!held) return;
        const p = core.get().byProject[projectId];
        core.show(
          projectId,
          held,
          p?.kind === "ready" ? p.receivedAt : (services.now ?? Date.now)(),
        );
      };

      return {
        reorder(projectId, taskId, position) {
          if (core.forgotten.has(projectId)) return Promise.resolve();
          const move: Move = { taskId, position };
          moves.set(projectId, [...(moves.get(projectId) ?? []), move]);
          showHeld(projectId);
          const settle = () => {
            const left = (moves.get(projectId) ?? []).filter((m) => m !== move);
            if (left.length > 0) moves.set(projectId, left);
            else moves.delete(projectId);
          };
          const previous = queues.get(projectId) ?? Promise.resolve();
          const done = previous
            .catch(() => undefined)
            .then(() => services.reorder(projectId, taskId, position))
            .then(
              (summary) => {
                settle();
                if (core.forgotten.has(projectId)) return;
                const before = core.base.get(projectId);
                core.accept(projectId, summary);
                // Not newer than the summary held (a pushed one came first): show it without this
                // move.
                if (core.base.get(projectId) === before && before) showHeld(projectId);
                changed(projectId);
              },
              (e: unknown) => {
                settle();
                if (!core.forgotten.has(projectId)) {
                  showHeld(projectId);
                  core.list(projectId);
                }
                throw new Error(toIpcError(e).message);
              },
            );
          queues.set(projectId, done);
          void done
            .finally(() => {
              if (queues.get(projectId) === done) queues.delete(projectId);
            })
            .catch(() => undefined);
          return done;
        },
        setStatus(projectId, taskId, status, reason) {
          return run(projectId, () =>
            reason === undefined
              ? services.setStatus(projectId, taskId, status)
              : services.setStatus(projectId, taskId, status, reason),
          ).then((detail) => {
            answered(projectId, detail);
            return detail;
          });
        },
        update(projectId, taskId, expectedSha256, fields) {
          return run(projectId, () =>
            services.update(projectId, taskId, expectedSha256, fields),
          ).then((detail) => {
            answered(projectId, detail);
            return detail;
          });
        },
        comment(projectId, taskId, text) {
          return run(projectId, () => services.comment(projectId, taskId, text)).then((detail) => {
            answered(projectId, detail);
            return detail;
          });
        },
        sendBack(projectId, taskId, comment) {
          return run(projectId, () => services.sendBack(projectId, taskId, comment)).then(
            (sent) => {
              answered(projectId, sent.task);
              return sent;
            },
          );
        },
        create(projectId, title) {
          return run(projectId, () => services.create(projectId, title));
        },
        archive(projectId, taskId, undo) {
          const archive = services.archive;
          if (!archive) return Promise.reject(new Error(NOT_HERE));
          return run(projectId, () =>
            undo ? archive(projectId, taskId, true) : archive(projectId, taskId),
          ).then((summary) => core.accept(projectId, summary));
        },
        delete(projectId, taskId, expectedSha256) {
          const remove = services.delete;
          if (!remove) return Promise.reject(new Error(NOT_HERE));
          return run(projectId, () =>
            expectedSha256 === undefined
              ? remove(projectId, taskId)
              : remove(projectId, taskId, expectedSha256),
          ).then((summary) => core.accept(projectId, summary));
        },
        archived(projectId) {
          const archived = services.archived;
          if (!archived) return Promise.reject(new Error(NOT_HERE));
          return archived(projectId).catch((e: unknown) => {
            throw new Error(toIpcError(e).message);
          });
        },
      };
    },
  );
}

/** Without a backend: every project loading for ever (views rendered without a host). */
export const NO_TASKS: TasksStore = createTasksStore({
  listen: () => new Promise(() => undefined),
  list: () => new Promise(() => undefined),
  show: () => new Promise(() => undefined),
  update: () => new Promise(() => undefined),
  setStatus: () => new Promise(() => undefined),
  reorder: () => new Promise(() => undefined),
  comment: () => new Promise(() => undefined),
  sendBack: () => new Promise(() => undefined),
  create: () => new Promise(() => undefined),
});
