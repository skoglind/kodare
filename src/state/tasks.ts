// Each open project's tasks as the frontend knows them (T-TASK-d; D-200, ADR-0016): the one data layer of the Tasks
// widget, the Tasks tab, the task document and the Tasks window (T-TASK-e). The backend derives the AI workspace's
// `tasks/` folder and pushes a project's new summary over one channel for all projects (`tasks_listen`, routed here
// by the project's session id); `tasks_list` gives the first summary (and a re-sync), `task_show` one task in full.
//
// - A summary replaces the one held only when its `revision` is newer: a list answer that comes after a pushed update
//   is not taken back.
// - The user's reorders are shown at once (optimistic): each one waiting for its answer is applied on top of every
//   summary taken meanwhile, so neither a pushed summary nor the answer of an earlier move takes a later move back.
//   Reorders of a project run one at a time, in order. A refused one lists the project again.
// - The other changes (status, fields, comment, quick-add) go to the backend; their result comes back as a pushed
//   summary (and the answered detail, for a task something shows). Without a live channel the project is listed
//   again after each change.
// - A task's detail is loaded only while something shows it (`watchDetail`: the task document, a board's card in
//   T-TASK-e) and loaded again when the summary lists the task with another SHA-256; a task the summary no longer
//   lists is asked for once more — the backend answers an archived one from `tasks/archive/` (`archived`, read-only,
//   TASK-000050) — else it is "missing".
// - Archive and delete (TASK-000050) answer the new summary, taken like a pushed one; `archived()` reads the archive
//   now (the Tasks tab's Archived list) and is not kept here.
// - The summary is also each project's widget source (`sourceOf`, the M9 scheduler's interface): pushed, so nothing
//   polls; `trigger()` lists again from the folder.
// - `start()` subscribes once per page; `forget()` with the project session: late answers and updates are ignored.
import { createStore, type StoreApi } from "zustand/vanilla";
import { toIpcError } from "../ipc/errors";
import type {
  TaskDetail,
  TaskEntry,
  TaskFields,
  TaskPosition,
  TaskStatus,
  TasksSummary,
  TasksUpdate,
} from "../ipc/types";
import type { Source, SourceState } from "./sources";

export interface TasksServices {
  listen(onUpdate: (update: TasksUpdate) => void): Promise<void>;
  /** `fresh`: read the folder now instead of the latest derivation (the user's Refresh). */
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
  create(projectId: string, title: string, top?: boolean): Promise<TaskDetail>;
  /** TASK-000050 (optional: a page without them refuses these changes). A done task into the archive. */
  archive?(projectId: string, taskId: string): Promise<TasksSummary>;
  /** A task deleted; `expectedSha256`: the version the user confirmed. */
  delete?(projectId: string, taskId: string, expectedSha256?: string): Promise<TasksSummary>;
  /** The archived tasks, newest first. */
  archived?(projectId: string): Promise<TaskEntry[]>;
  /** The clock (tests). */
  now?(): number;
}

/** A project's summary: loading (first list), failed with no summary yet, or known (`error`: the last re-list
 * failed, the summary shown is the last good one). */
export type ProjectTasks =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | {
      kind: "ready";
      summary: TasksSummary;
      /** When the summary arrived (ms). */
      receivedAt: number;
      error: string | null;
      /** A re-list runs. */
      refreshing: boolean;
    };

/** One task in full, as loaded for whoever shows it. */
export type TaskDetailState =
  | { kind: "loading" }
  | { kind: "loaded"; detail: TaskDetail; refreshing: boolean; error: string | null }
  /** The folder has no such valid task (any more). */
  | { kind: "missing" }
  | { kind: "error"; message: string };

/** Whether the channel is in place: before `start()`, live, or it could not be set up (the summaries still load,
 * but do not follow changes made outside Kodare). */
export type TasksLive = { kind: "idle" } | { kind: "live" } | { kind: "failed"; message: string };

export interface TasksState {
  byProject: Readonly<Record<string, ProjectTasks>>;
  /** Keyed by `taskKey(projectId, taskId)`; only tasks something shows. */
  details: Readonly<Record<string, TaskDetailState>>;
  live: TasksLive;
  /** Subscribes to the backend's channel (once per page) and lists every tracked project again. */
  start(): Promise<void>;
  /** A project opened: its summary is listed (again). */
  track(projectId: string): void;
  /** Lists the project's summary again from the folder (a manual refresh, the widget source's trigger). */
  refresh(projectId: string): void;
  /** Task `taskId` is shown: loaded now and whenever the summary lists another version; the returned function ends
   * it. */
  watchDetail(projectId: string, taskId: string): () => void;
  /** Loads a shown task again now (a "Retry"). */
  reloadDetail(projectId: string, taskId: string): void;
  /** The user moves an open task in the backlog's order (shown at once; rejects with the reason when refused). */
  reorder(projectId: string, taskId: string, position: TaskPosition): Promise<void>;
  /** The user moves a task to `status` (`reason` needed for `blocked`). */
  setStatus(
    projectId: string,
    taskId: string,
    status: TaskStatus,
    reason?: string,
  ): Promise<TaskDetail>;
  /** The user's edit of a task's fields from the version `expectedSha256` (refused when the file changed since). */
  update(
    projectId: string,
    taskId: string,
    expectedSha256: string,
    fields: TaskFields,
  ): Promise<TaskDetail>;
  /** The user's comment, appended to the task's log. */
  comment(projectId: string, taskId: string, text: string): Promise<TaskDetail>;
  /** Quick-add: a new todo task assigned to Claude, at the bottom of the backlog (`top`: at the top). */
  create(projectId: string, title: string, top?: boolean): Promise<TaskDetail>;
  /** The user moves a done task into `tasks/archive/` (TASK-000050); rejects with the reason when refused. */
  archive(projectId: string, taskId: string): Promise<void>;
  /** The user deletes a task (confirmed first; `expectedSha256`: the version confirmed). Its ID is never used
   * again. */
  delete(projectId: string, taskId: string, expectedSha256?: string): Promise<void>;
  /** The archived tasks, read now (newest change first). */
  archived(projectId: string): Promise<TaskEntry[]>;
  /** The project closed: its summary, details and source go; late answers for it are ignored. */
  forget(projectId: string): void;
  /** The project's summary as a widget source (one per project, kept until `forget`). */
  sourceOf(projectId: string): Source<TasksSummary>;
}

export type TasksStore = StoreApi<TasksState>;

/** Why archive, delete or the archive list is refused on a page that was not given them. */
const NOT_HERE = "This window cannot archive or delete tasks.";

/** The key of a task's detail. */
export const taskKey = (projectId: string, taskId: string): string => `${projectId}\n${taskId}`;

/** A task id the protocol allows (`TASK-` and six digits, not all zero). */
export const validTaskId = (id: string): boolean => /^TASK-(?!000000)[0-9]{6}$/.test(id);

/** The statuses in the order the tab and the board show them. */
export const STATUS_ORDER: readonly TaskStatus[] = [
  "in_progress",
  "blocked",
  "in_review",
  "todo",
  "done",
];

/** A status in words. */
export const STATUS_LABEL: Record<TaskStatus, string> = {
  todo: "Todo",
  in_progress: "In Progress",
  in_review: "In Review",
  blocked: "Blocked",
  done: "Done",
};

/** How many done tasks the tab and the board show (the latest). */
export const DONE_SHOWN = 20;

/** The project's summary, when one is known. */
export const tasksSummaryOf = (s: TasksState, projectId: string): TasksSummary | null => {
  const p = s.byProject[projectId];
  return p?.kind === "ready" ? p.summary : null;
};

/** The summary's entry for a task, when the summary lists it. */
export const taskEntryOf = (s: TasksState, projectId: string, taskId: string): TaskEntry | null =>
  tasksSummaryOf(s, projectId)?.entries.find((e) => e.id === taskId) ?? null;

/** The number of tasks in progress (the Tasks tab's badge); 0 while nothing is known or the folder is unavailable. */
export const inProgressOf = (s: TasksState, projectId: string): number => {
  const summary = tasksSummaryOf(s, projectId);
  return summary && !summary.unavailable ? summary.counts.inProgress : 0;
};

/**
 * Whether the project's Tasks widget and tab are shown (when the setting shows them): once the AI workspace has a
 * `tasks/` folder (D-200: "default on when `tasks/` exists"). Hidden while the first summary loads, without an AI
 * workspace and without the folder; shown when the folder cannot be read or listing failed (so the reason shows).
 */
export const tasksAvailable = (s: TasksState, projectId: string): boolean => {
  const p = s.byProject[projectId];
  if (!p || p.kind === "loading") return false;
  if (p.kind === "error") return true;
  const why = p.summary.unavailable?.reason;
  return why === undefined || why === "unreadable";
};

/** The open and done tasks by status, each in the summary's order (the backlog's order; done newest first). */
export interface TaskGroups {
  inProgress: TaskEntry[];
  blocked: TaskEntry[];
  inReview: TaskEntry[];
  /** The sorted backlog: the top one is the next. */
  todo: TaskEntry[];
  /** Newest first, all of them (show the first DONE_SHOWN). */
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
 * The entries with open task `taskId` moved to `position`, as the backend moves it (`backlog::moved`): the open tasks
 * keep the backlog's order, `todo.index` is the task's place among the todo tasks after the move (past the end: after
 * the last todo task). Done tasks stay after the open ones; ranks follow. Unchanged when `taskId` is not open.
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

/** The project's summary with the user's waiting reorders applied (same revision). */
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

interface DetailTrack {
  consumers: number;
  running: boolean;
  /** Another version was listed during the fetch: one more after it. */
  pending: boolean;
  /** Increments with every fetch; an answer of an earlier one (or after the last consumer left) is ignored. */
  gen: number;
}

export function createTasksStore(services: TasksServices): TasksStore {
  const now = services.now ?? Date.now;
  /** The latest list request per project: an older answer is ignored. */
  const lists = new Map<string, number>();
  const tracked = new Set<string>();
  /** Closed projects: their late answers and updates are ignored. */
  const forgotten = new Set<string>();
  const tracks = new Map<string, DetailTrack>();
  const sources = new Map<string, Source<TasksSummary>>();
  /** Per project: the summary as the backend last gave it, and the user's reorders not answered yet. */
  const base = new Map<string, TasksSummary>();
  const moves = new Map<string, Move[]>();
  /** Per project: the end of the reorder queue (one at a time, in order). */
  const queues = new Map<string, Promise<unknown>>();
  let started: Promise<void> | null = null;

  const store = createStore<TasksState>()((set, get) => {
    const putProject = (projectId: string, p: ProjectTasks) =>
      set((s) => ({ byProject: { ...s.byProject, [projectId]: p } }));
    const putDetail = (key: string, d: TaskDetailState | undefined) =>
      set((s) => {
        const details = { ...s.details };
        if (d) details[key] = d;
        else delete details[key];
        return { details };
      });

    /** Shows the backend's summary with the waiting reorders on top. */
    const show = (projectId: string, summary: TasksSummary, receivedAt: number) => {
      putProject(projectId, {
        kind: "ready",
        summary: withMoves(summary, moves.get(projectId) ?? []),
        receivedAt,
        error: null,
        refreshing: false,
      });
    };

    /** Takes `summary` for the project when it is newer than the one held; then shown tasks follow it. */
    const accept = (projectId: string, summary: TasksSummary) => {
      if (forgotten.has(projectId)) return;
      const held = base.get(projectId);
      if (held && held.revision >= summary.revision) {
        const p = get().byProject[projectId];
        if (p?.kind === "ready" && (p.refreshing || p.error))
          putProject(projectId, { ...p, refreshing: false, error: null });
        return;
      }
      base.set(projectId, summary);
      show(projectId, summary, now());
      for (const [key, t] of tracks) {
        const [pid, taskId] = splitKey(key);
        if (pid !== projectId || t.consumers === 0) continue;
        follow(projectId, taskId, summary);
      }
    };

    /** A shown task after a new summary: loaded again when listed in another version; when not listed, asked for
     * once more (an archived task comes from the archive), else missing. */
    const follow = (projectId: string, taskId: string, summary: TasksSummary) => {
      if (summary.unavailable) return;
      const key = taskKey(projectId, taskId);
      const entry = summary.entries.find((e) => e.id === taskId);
      if (!entry) {
        const d = get().details[key];
        // Already known to be archived or gone: nothing changes it but the summary listing it again.
        if ((d?.kind === "loaded" && d.detail.archived) || d?.kind === "missing") return;
        load(projectId, taskId);
        return;
      }
      const d = get().details[key];
      if (d?.kind === "loaded" && d.detail.sha256 === entry.sha256) return;
      load(projectId, taskId);
    };

    const load = (projectId: string, taskId: string) => {
      const key = taskKey(projectId, taskId);
      const t = tracks.get(key);
      if (!t || t.consumers === 0 || forgotten.has(projectId)) return;
      if (t.running) {
        t.pending = true;
        return;
      }
      t.running = true;
      t.pending = false;
      const gen = ++t.gen;
      const d = get().details[key];
      putDetail(key, d?.kind === "loaded" ? { ...d, refreshing: true } : { kind: "loading" });
      const current = () => tracks.get(key) === t && t.gen === gen;
      Promise.resolve()
        .then(() => services.show(projectId, taskId))
        .then(
          (detail) => {
            if (current())
              putDetail(key, { kind: "loaded", detail, refreshing: false, error: null });
          },
          (e: unknown) => {
            if (!current()) return;
            const err = toIpcError(e);
            const was = get().details[key];
            putDetail(
              key,
              err.kind === "NotFound"
                ? { kind: "missing" }
                : was?.kind === "loaded"
                  ? { ...was, refreshing: false, error: err.message }
                  : { kind: "error", message: err.message },
            );
          },
        )
        .finally(() => {
          if (!current()) return;
          t.running = false;
          if (t.pending && t.consumers > 0) load(projectId, taskId);
        });
    };

    /** A changed task's answer: shown at once where something shows the task (unless an older version). */
    const answered = (projectId: string, detail: TaskDetail) => {
      if (forgotten.has(projectId)) return;
      const key = taskKey(projectId, detail.id);
      const t = tracks.get(key);
      if (!t || t.consumers === 0) return;
      const d = get().details[key];
      if (d?.kind === "loaded" && d.detail.revision > detail.revision) return;
      t.gen += 1;
      t.running = false;
      t.pending = false;
      putDetail(key, { kind: "loaded", detail, refreshing: false, error: null });
    };

    /** After a change: without a live channel the summary would not follow, so list it. */
    const changed = (projectId: string) => {
      if (get().live.kind !== "live") list(projectId);
    };

    const list = (projectId: string, fresh = false) => {
      if (forgotten.has(projectId)) return;
      const n = (lists.get(projectId) ?? 0) + 1;
      lists.set(projectId, n);
      const held = get().byProject[projectId];
      if (!held || held.kind === "error") putProject(projectId, { kind: "loading" });
      else if (held.kind === "ready") putProject(projectId, { ...held, refreshing: true });
      // A synchronous failure is an answer too: it never breaks the caller (a project open).
      Promise.resolve()
        .then(() => (fresh ? services.list(projectId, true) : services.list(projectId)))
        .then(
          (summary) => {
            if (lists.get(projectId) === n) accept(projectId, summary);
          },
          (e: unknown) => {
            if (lists.get(projectId) !== n || forgotten.has(projectId)) return;
            const message = toIpcError(e).message;
            const was = get().byProject[projectId];
            putProject(
              projectId,
              was?.kind === "ready"
                ? { ...was, refreshing: false, error: message }
                : { kind: "error", message },
            );
          },
        );
    };

    /** Runs a change of the user's; a refusal rejects with the backend's reason. */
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

    return {
      byProject: {},
      details: {},
      live: { kind: "idle" },
      start() {
        started ??= Promise.resolve()
          .then(() => services.listen((u) => accept(u.id, u.summary)))
          .then(
            () => {
              set({ live: { kind: "live" } });
              // Updates sent before the channel was in place are lost: every tracked project is listed again.
              for (const id of tracked) list(id);
            },
            (e: unknown) => set({ live: { kind: "failed", message: toIpcError(e).message } }),
          );
        return started;
      },
      track(projectId) {
        forgotten.delete(projectId);
        tracked.add(projectId);
        list(projectId);
      },
      refresh(projectId) {
        if (tracked.has(projectId)) list(projectId, true);
      },
      watchDetail(projectId, taskId) {
        const key = taskKey(projectId, taskId);
        let t = tracks.get(key);
        if (!t) {
          t = { consumers: 0, running: false, pending: false, gen: 0 };
          tracks.set(key, t);
        }
        const track = t;
        track.consumers += 1;
        if (track.consumers === 1) {
          const summary = base.get(projectId);
          // Before the summary is known the detail loads anyway (a restored tab); it is checked against the summary
          // when that arrives.
          if (summary) follow(projectId, taskId, summary);
          else load(projectId, taskId);
        }
        let shown = true;
        return () => {
          if (!shown) return;
          shown = false;
          track.consumers -= 1;
          if (track.consumers > 0 || tracks.get(key) !== track) return;
          tracks.delete(key);
          track.gen += 1;
          putDetail(key, undefined);
        };
      },
      reloadDetail(projectId, taskId) {
        load(projectId, taskId);
      },
      reorder(projectId, taskId, position) {
        if (forgotten.has(projectId)) return Promise.resolve();
        const move: Move = { taskId, position };
        const waiting = [...(moves.get(projectId) ?? []), move];
        moves.set(projectId, waiting);
        const held = base.get(projectId);
        if (held) {
          const p = get().byProject[projectId];
          show(projectId, held, p?.kind === "ready" ? p.receivedAt : now());
        }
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
              if (forgotten.has(projectId)) return;
              const before = base.get(projectId);
              accept(projectId, summary);
              // Not newer than the summary held (a pushed one came first): show it without this move.
              if (base.get(projectId) === before && before) {
                const p = get().byProject[projectId];
                show(projectId, before, p?.kind === "ready" ? p.receivedAt : now());
              }
              changed(projectId);
            },
            (e: unknown) => {
              settle();
              if (!forgotten.has(projectId)) {
                const held = base.get(projectId);
                const p = get().byProject[projectId];
                if (held) show(projectId, held, p?.kind === "ready" ? p.receivedAt : now());
                list(projectId);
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
      create(projectId, title, top) {
        return run(projectId, () =>
          top ? services.create(projectId, title, true) : services.create(projectId, title),
        );
      },
      archive(projectId, taskId) {
        const archive = services.archive;
        if (!archive) return Promise.reject(new Error(NOT_HERE));
        return run(projectId, () => archive(projectId, taskId)).then((summary) =>
          accept(projectId, summary),
        );
      },
      delete(projectId, taskId, expectedSha256) {
        const remove = services.delete;
        if (!remove) return Promise.reject(new Error(NOT_HERE));
        return run(projectId, () =>
          expectedSha256 === undefined
            ? remove(projectId, taskId)
            : remove(projectId, taskId, expectedSha256),
        ).then((summary) => accept(projectId, summary));
      },
      archived(projectId) {
        const archived = services.archived;
        if (!archived) return Promise.reject(new Error(NOT_HERE));
        return Promise.resolve()
          .then(() => archived(projectId))
          .catch((e: unknown) => {
            throw new Error(toIpcError(e).message);
          });
      },
      forget(projectId) {
        forgotten.add(projectId);
        tracked.delete(projectId);
        lists.delete(projectId);
        base.delete(projectId);
        moves.delete(projectId);
        queues.delete(projectId);
        for (const [key, t] of tracks) {
          if (splitKey(key)[0] !== projectId) continue;
          t.gen += 1;
          tracks.delete(key);
        }
        sources.get(projectId)?.dispose();
        sources.delete(projectId);
        set((s) => {
          const byProject = { ...s.byProject };
          delete byProject[projectId];
          const details = Object.fromEntries(
            Object.entries(s.details).filter(([k]) => splitKey(k)[0] !== projectId),
          );
          return { byProject, details };
        });
      },
      sourceOf(projectId) {
        let source = sources.get(projectId);
        if (!source) {
          source = summarySource(store, projectId);
          if (!forgotten.has(projectId)) sources.set(projectId, source);
        }
        return source;
      },
    };
  });
  return store;
}

function splitKey(key: string): [string, string] {
  const i = key.indexOf("\n");
  return [key.slice(0, i), key.slice(i + 1)];
}

/** The source state a project's summary stands for. */
function sourceState(p: ProjectTasks | undefined): SourceState<TasksSummary> {
  if (!p || p.kind === "loading")
    return { data: null, updatedAt: null, error: null, loading: true };
  if (p.kind === "error") return { data: null, updatedAt: null, error: p.message, loading: false };
  return { data: p.summary, updatedAt: p.receivedAt, error: p.error, loading: p.refreshing };
}

/**
 * The project's summary as a widget source (the M9 scheduler's interface): the data is pushed, so `show()` starts
 * nothing and there is no interval; `trigger()` lists again; `dispose()` stops following the store.
 */
function summarySource(tasks: TasksStore, projectId: string): Source<TasksSummary> {
  let held = tasks.getState().byProject[projectId];
  const store = createStore<SourceState<TasksSummary>>(() => sourceState(held));
  const unsubscribe = tasks.subscribe((s) => {
    const p = s.byProject[projectId];
    if (p === held) return;
    held = p;
    store.setState(sourceState(p));
  });
  let disposed = false;
  return {
    store,
    show: () => () => undefined,
    trigger: () => {
      if (!disposed) tasks.getState().refresh(projectId);
    },
    // Pushed by the backend: no fetch of its own to abandon.
    restart: () => {
      if (!disposed) tasks.getState().refresh(projectId);
    },
    setFocused: () => undefined,
    dispose: () => {
      disposed = true;
      unsubscribe();
    },
  };
}

/** A store without a backend: every project loading for ever (views rendered without a host). */
export const NO_TASKS: TasksStore = createTasksStore({
  listen: () => new Promise(() => undefined),
  list: () => new Promise(() => undefined),
  show: () => new Promise(() => undefined),
  update: () => new Promise(() => undefined),
  setStatus: () => new Promise(() => undefined),
  reorder: () => new Promise(() => undefined),
  comment: () => new Promise(() => undefined),
  create: () => new Promise(() => undefined),
});
