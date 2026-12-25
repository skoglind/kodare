import type { DecisionProblem, DecisionsUnavailable } from "./decisions";

export type TaskStatus = "todo" | "in_progress" | "in_review" | "blocked" | "done";
export type TaskAssignee = "claude" | "user" | "none";
export type TaskActor = "user" | "claude";

/** `- 2026-11-29 15:40 claude: started.`; `at` and `by` are null for a line in another shape. */
export interface TaskLogEntry {
  /** Local time, `YYYY-MM-DD HH:MM`. */
  at: string | null;
  /** `claude`, `user`, or what a hand-written line names. */
  by: string | null;
  text: string;
}

/** A `##` section other than Description, Done when and Log (kept as it is). */
export interface TaskSection {
  heading: string | null;
  text: string;
}

export interface TaskCounts {
  todo: number;
  inProgress: number;
  inReview: number;
  blocked: number;
  done: number;
  invalid: number;
  /** Being written (younger than 2 s): not reported invalid. */
  incomplete: number;
  /** Listed by `tasks_archived`, not in `entries`. */
  archived: number;
}

/** Without what comes with `task_show`. */
export interface TaskEntry {
  id: string;
  title: string;
  status: TaskStatus;
  assignee: TaskAssignee;
  /** The parallel agent of Claude Code's that has it, by its worktree's name; null: the main session, the user or nobody. */
  agent: string | null;
  labels: string[];
  blockedReason: string | null;
  refs: string[];
  createdBy: TaskActor;
  createdAt: string;
  updatedAt: string;
  lastLog: TaskLogEntry | null;
  /** The place in the backlog's order (0 = top); null for a done one. */
  rank: number | null;
  /** The version an edit starts from. */
  sha256: string;
}

export interface TaskFileProblem {
  name: string;
  status: "invalid" | "incomplete" | "unreadable";
  problems: DecisionProblem[];
  detail: string | null;
}

/** `noFolder`: there is no `tasks/` yet; the first task creates it. */
export interface TasksSummary {
  /** Grows with every change. */
  revision: number;
  unavailable: DecisionsUnavailable | null;
  counts: TaskCounts;
  /** The open ones in the backlog's order, then the done ones newest first. */
  entries: TaskEntry[];
  files: TaskFileProblem[];
  /** Its usable entries still count. */
  backlogProblems: DecisionProblem[];
}

/** `id`: the session id. */
export interface TasksUpdate {
  id: string;
  summary: TasksSummary;
}

/** Task text is untrusted: render it as sanitised Markdown. */
export interface TaskDetail {
  revision: number;
  /** Read-only. */
  archived: boolean;
  /** As in `TaskEntry`. */
  agent: string | null;
  /** Relative to `tasks/`. */
  file: string;
  /** Pass back with `task_update`. */
  sha256: string;
  schemaVersion: number;
  id: string;
  title: string;
  status: TaskStatus;
  createdAt: string;
  updatedAt: string;
  createdBy: TaskActor;
  assignee: TaskAssignee;
  labels: string[];
  /** Set exactly while blocked. */
  blockedReason: string | null;
  /** The status `unblock` returns to. */
  blockedFrom: TaskStatus | null;
  refs: string[];
  description: string;
  doneWhen: string;
  sections: TaskSection[];
  log: TaskLogEntry[];
}

/** A missing field stays as it is. */
export interface TaskFields {
  title?: string;
  assignee?: TaskAssignee;
  labels?: string[];
  refs?: string[];
  /** Only for a blocked task. */
  blockedReason?: string;
  description?: string;
  doneWhen?: string;
}

/** `queued`: Claude Code will be told; false: it will not, though the task was sent back. */
export interface SentBack {
  task: TaskDetail;
  queued: boolean;
}

/** `todo`: the n-th place of the Todo list. */
export type TaskPosition = { to: "top" } | { to: "bottom" } | { to: "todo"; index: number };
