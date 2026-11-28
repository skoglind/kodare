// Services the Documents panel needs, provided by the composition root (src/bootstrap.ts). Without a provider (shell
// tests) the panel shows a placeholder.
import type { FormatJs } from "./format/formatter";
import { createContext } from "react";
import type { Ipc } from "../../ipc/commands";
import type { DocumentsStoreApi } from "../../state/documentsStore";
import type { EditorCache } from "./CodeView";
import type { SettingsViewServices } from "../settings/SettingsView";
import type { JiraIssueServices } from "./JiraIssueView";
import type { PullRequestServices } from "./PullRequestView";
import type { ProjectTrustStore } from "../../state/projectTrust";
import type { DraftsStoreApi } from "../../state/drafts";
import type { DecisionsStore } from "../../state/decisions";
import type { DecisionAnswering } from "./decision/DecisionView";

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
    | "gitDiff"
    | "gitBlame"
  >;
  notify(text: string): void;
  /** The folder the save dialog starts in: the Explorer's selected folder (or a selected file's folder), else "". */
  explorerFolder(projectId: string): string;
  /** Git changed in the project (index, HEAD, refs): the inline blame is read again (D-097). */
  gitChanges?(projectId: string, listener: () => void): () => void;
  /** Formats JavaScript for the View (REQ-DOC-22); without it JavaScript is shown as written. */
  formatJs?: FormatJs;
  /** The project's kept editor states (undo, caret), outliving the panel while Documents is hidden (F-M3-A-04). */
  editorsFor?(projectId: string): EditorCache;
  /** The Settings view's data and write (T-M9-06); without it the view says it is not available. */
  settingsView?: SettingsViewServices;
  /** Jira issue documents (T-M11-04). */
  jira?: JiraIssueServices;
  /** GitHub pull-request documents (T-CHG-13). */
  github?: PullRequestServices;
  /** Whether the user trusts each project (D-135); without it every project is untrusted and nothing asks. */
  trust?: ProjectTrustStore;
  /** Each open project's decisions (T-M7-01): `decision:` tabs' titles, status markers and content. */
  decisions?: DecisionsStore;
  /** Answering decisions in their tabs (T-M7-04): drafts and auto mode; without it decision tabs are read-only. */
  decisionAnswering?: DecisionAnswering;
  /** The project's drafts of unsaved documents found when it opened (J12, D-144), for the recovery card. */
  drafts?(projectId: string): DraftsStoreApi | undefined;
}

export interface DocumentsHostValue extends DocumentsServices {
  /** The project's documents (created on first use). */
  storeFor(projectId: string): DocumentsStoreApi;
}

export const DocumentsHost = createContext<DocumentsHostValue | null>(null);
