// Without a provider (shell tests) the panel shows a placeholder.
import { createContext } from "react";
import type { Ipc } from "../../ipc/commands";
import type { DropMessage, RootKind, SearchHit, WorktreeList, UnsavedText } from "../../ipc/types";
import type { AiwsServices } from "../../session/aiwsActions";
import type { NoticeLevel } from "../../state/notices";
import type { ProjectTrustStore } from "../../state/projectTrust";
import type { DeliverServices } from "../integration/DeliverLine";

export interface DropSource {
  subscribe(listener: (m: DropMessage) => void): () => void;
}

/**
 * Folders whose contents may have changed outside the tree. A path may be a file: the tree re-lists
 * only folders it has listed.
 */
export interface FolderChanges {
  subscribe(projectId: string, listener: (dir: string) => void): () => void;
}

export interface WorktreeServices {
  list(projectId: string): Promise<WorktreeList>;
  /** The repository's state may have changed (a `.git` entry the watcher reported, a rescan). */
  changes(projectId: string, listener: () => void): () => void;
  reveal(projectId: string, worktree: string, path: string): Promise<void>;
  /** Without it Claude Code cannot be asked to clean one up. */
  claude?: DeliverServices;
}

export interface ExplorerServices {
  changes?: FolderChanges;
  /** Without it there is no "Worktrees" group. */
  worktrees?: WorktreeServices;
  /** The same for the AI workspace outside the project. */
  aiwsChanges?: FolderChanges;
  /** Without it there is no AI workspace node. */
  aiws?: AiwsServices;
  /** Without it the AI workspace node cannot ask whether the project is trusted. */
  trust: ProjectTrustStore;
  ipc: Pick<
    Ipc,
    | "fsListDir"
    | "fsRename"
    | "fsImportDrop"
    | "dropDiscard"
    | "fsCreateFile"
    | "fsCreateDir"
    | "fsTrash"
    | "fsMove"
    | "fsCopy"
    | "fsDuplicate"
    | "revealInFileManager"
    | "terminalCd"
    | "clipboardWrite"
    | "searchStart"
    | "searchCancel"
    | "fsListFiles"
  >;
  drops: DropSource;
  notify(text: string, level?: NoticeLevel): void;
  /** `preview`: a single click previews, a double click or Enter keeps the tab. */
  openFile(projectId: string, path: string, options?: { preview?: boolean; root?: RootKind }): void;
  /** "" for the project folder; without it the menu has no "Show history". */
  openHistory?(projectId: string, path: string): void;
  /** Null for an untitled document or none. */
  activeFiles?: {
    subscribe(projectId: string, listener: (path: string | null) => void): () => void;
  };
  /** A request made while no panel listens is delivered on subscribe. */
  reveals?: { subscribe(projectId: string, listener: (path: string) => void): () => void };
  /** A file that is gone is reported instead. Resolves to whether it was opened. */
  openHit(projectId: string, hit: SearchHit): Promise<boolean>;
  /** The save dialog starts in this folder. */
  selected(projectId: string, path: string | null, isDir: boolean): void;
  /** Open documents at or below `from` follow it. */
  pathMoved(projectId: string, from: string, to: string, root?: RootKind): void;
  /** A search looks in this text instead of the file on disk. */
  unsavedTexts?(projectId: string): UnsavedText[];
  /** Refresh (F5) re-checks the open documents against the disk too. */
  recheckDocuments?(projectId: string): void;
}

export const ExplorerHost = createContext<ExplorerServices | null>(null);
