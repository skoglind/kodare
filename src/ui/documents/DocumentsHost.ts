import type { GitChanges } from "../../ipc/types";
import type { Source } from "../../state/sources";
// Without a provider (shell tests) the panel shows a placeholder.
import type { GiveLine } from "../integration/initDelivery";
import type { PictureReviews } from "../../features/pictures";
import { createContext } from "react";
import type { Ipc } from "../../ipc/commands";
import type { DocumentsStoreApi } from "../../state/documentsStore";
import type { EditorCache } from "./CodeView";
import type { SettingsViewServices } from "../settings/services";
import type { JiraIssueServices } from "../../features/jira";
import type { PullRequestServices } from "../../features/github";
import type { TerminalGateStore } from "../../state/terminalGate";
import type { ProjectTrustStore } from "../../state/projectTrust";
import type { DraftsStoreApi } from "../../state/drafts";
import type { DecisionsStore } from "../../state/decisions";
import type { TasksStore } from "../../features/tasks";
import type { DecisionAnswering, Elsewhere } from "../../features/decisions";
import type { DiffPlace } from "../../state/diffComment";
import type { NoticeLevel } from "../../state/notices";
import type { EditorConfig, RootKind } from "../../ipc/types";

export interface DocumentsServices {
  ipc: Pick<
    Ipc,
    | "fsListDir"
    | "fsReadImage"
    | "openUrl"
    | "clipboardWrite"
    | "fsBackups"
    | "fsBackupRead"
    | "pageToken"
    | "pageOpenExternal"
    | "revealInFileManager"
    | "gitDiff"
    | "gitBlame"
    | "gitCommit"
    | "gitCommitDiff"
    | "gitHistory"
  >;
  notify(text: string, level?: NoticeLevel): void;
  /** The Explorer's selected folder, else "". */
  explorerFolder(projectId: string): string;
  gitChanges?(projectId: string, listener: () => void): () => void;
  /** Every changed file; the main window only. */
  gitChangedFiles?(projectId: string): Source<GitChanges> | null;
  /** Outlives the panel while Documents is hidden. */
  editorsFor?(projectId: string): EditorCache;
  settingsView?: SettingsViewServices;
  jira?: JiraIssueServices;
  github?: PullRequestServices;
  /** Without it every project is untrusted and nothing asks. */
  trust: ProjectTrustStore;
  /** Whether its terminals run already, for the words of the question. */
  gate: TerminalGateStore;
  decisions?: DecisionsStore;
  /** On `decisionId` when given; the main window only. */
  openInbox?(projectId: string, decisionId?: string): void;
  /** The other open projects' decisions; the main window only. */
  elsewhere?: Elsewhere;
  /** Without it decision tabs are read-only. */
  decisionAnswering?: DecisionAnswering;
  tasks?: TasksStore;
  editorConfig?(projectId: string, path: string, root: RootKind): Promise<EditorConfig>;
  drafts?(projectId: string): DraftsStoreApi | undefined;
  /** The tab goes there with its unsaved changes. */
  otherPlace?: { label: string; move(projectId: string, id: string): void };
  openWindow?(): void;
  copy?(text: string): Promise<void>;
  /** Absent where Claude Code's terminal is not at hand. */
  giveLine?: GiveLine;
  /** To judge the pictures Claude Code saves. */
  pictureReviews?: PictureReviews;
  /** "Comment for Claude Code…" on a line of a diff; the question is asked in the main window. */
  commentDiff?(projectId: string, place: DiffPlace): void;
  /**
   * Types `cd` into the project's idle Personal terminal. Absent in the Documents window, which has
   * no terminal.
   */
  openInTerminal?(projectId: string, folder: string): Promise<void>;
}

export interface DocumentsHostValue extends DocumentsServices {
  /** Created on first use. */
  storeFor(projectId: string): DocumentsStoreApi;
}

export const DocumentsHost = createContext<DocumentsHostValue | null>(null);
