import type { RootKind } from "./files";
import type { AgentId } from "./terminal";

export interface SideProject {
  /** Session id. */
  id: string;
  /** The tab label. */
  name: string;
  /** Canonical. */
  root: string;
  /** Of its upper terminal. */
  agent: AgentId;
  /** That one can be told nothing now, although Kodare could. */
  deaf?: boolean;
}

/** "Show this project" (the widget's button, `kodare --decisions [dir]`): acted on once per `seq`. */
export interface InboxRequest {
  seq: number;
  projectId: string | null;
  /** From the command line; matched once that project is open. */
  root: string | null;
  /** The decision to select. */
  decisionId: string | null;
}

/** What the Decision Inbox and Tasks windows are both sent, whole on every change. */
export interface SideSnapshot<Q> {
  /** In tab order. */
  projects: SideProject[];
  active: string | null;
  request: Q | null;
  alwaysOnTop: boolean;
  /** Grows each time closing the window waits for the user: ask once per value. */
  closeAsked: number;
  /** Half-written text is kept as drafts. */
  keepDrafts: boolean;
  /** The latest: answered once per `seq` (`sideWindowKept`). */
  keepAsked: KeepAsk | null;
}

export type InboxSnapshot = SideSnapshot<InboxRequest>;

/** "Write what you hold of this project as a draft." */
export interface KeepAsk {
  seq: number;
  projectId: string;
  /** The user gave up what was asked about: only the rest is written. */
  discard: boolean;
}

/** A project's half-written text in the Decision Inbox or Tasks window. */
export interface FormDraft {
  projectId: string;
  /** Of its draft, whether or not it is written yet. */
  key: string;
  /** The page may go: it is written as it is now, or nothing that a close asks about. */
  settled: boolean;
}

/** The window, by its label. */
export type FormWindow = "decisions" | "tasks";

/** A decision with an unsent answer. */
export interface InboxDraft {
  projectId: string;
  decisionId: string;
  title: string;
}

export type MainWindowEvent =
  | { kind: "drafts"; drafts: InboxDraft[] }
  /** The window's page ended: what it had half-written, for this window to take over. */
  | { kind: "formsLeft"; window: FormWindow; drafts: FormDraft[] }
  | { kind: "openFile"; projectId: string; path: string; line: number | null }
  | { kind: "openDecision"; projectId: string; decisionId: string }
  /** A clicked notification that Claude Code asks or waits. */
  | { kind: "showProject"; projectId: string }
  | { kind: "openTask"; projectId: string; taskId: string }
  /** The whole list. */
  | { kind: "taskEdits"; edits: TaskEditRef[] };

export interface TaskEditRef {
  projectId: string;
  taskId: string;
}

/** As `InboxRequest`, from `kodare --tasks [dir]`. */
export interface TasksWindowRequest {
  seq: number;
  projectId: string | null;
  root: string | null;
}

export type TasksWindowSnapshot = SideSnapshot<TasksWindowRequest>;

export interface WindowTab {
  id: string;
  /** Null for an untitled document or a view. */
  path: string | null;
  root: RootKind;
  unsaved: boolean;
  /** To open it again: how it is shown, and whether it is the window's active tab. */
  mode: string;
  active: boolean;
  /** The key its draft has while it is unsaved; null for a view. */
  draft: string | null;
}

/** A message's body is checked by the page that takes it (src/documentsWindow/messages.ts). */
export type DocumentsWindowEvent =
  | {
      kind: "state";
      /** In tab order. */
      projects: SideProject[];
      active: string | null;
      /** Per project. */
      panelTabs: Record<string, string[]>;
      alwaysOnTop: boolean;
      /** Grows each time closing the window waits for the user: ask once per value. */
      closeAsked: number;
    }
  | { kind: "message"; projectId: string; body: unknown }
  /** Hand the unsaved documents of these projects back (`documentsWindowReturned` with `seq`). */
  | { kind: "return"; seq: number; projectIds: string[] }
  /** The user trusted the project or revoked it in the main window. */
  | { kind: "trust"; projectId: string; trusted: boolean }
  /** Nobody can answer: the window flushes its drafts and reports what is lost. */
  | { kind: "sessionEnd" };

export type DocumentsMainEvent =
  | { kind: "tabs"; projectId: string; tabs: WindowTab[] }
  | { kind: "open"; open: boolean }
  | { kind: "message"; projectId: string; body: unknown };
