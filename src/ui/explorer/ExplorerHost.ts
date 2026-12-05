// Services the Explorer needs, provided by the composition root (src/bootstrap.ts). Without a provider (shell tests)
// the Explorer panel shows a placeholder, as the terminals do without a TerminalHost.
import { createContext } from "react";
import type { Ipc } from "../../ipc/commands";
import type { DropMessage, RootKind, SearchHit, WorktreeList } from "../../ipc/types";
import type { AiwsServices } from "../../session/aiwsActions";
import type { NoticeLevel } from "../../state/notices";
import type { UnsavedText } from "../../state/search";

/** Native drag-and-drop messages for the window (one backend channel, fanned out). */
export interface DropSource {
  subscribe(listener: (m: DropMessage) => void): () => void;
}

/** Folders whose contents may have changed outside the tree: a document saved as a new file (AC-M3-43) and paths the
 * watcher reported (T-M4-03: each path's folder and the path itself, which may be a file — the tree re-lists only
 * folders it has listed). */
export interface FolderChanges {
  subscribe(projectId: string, listener: (dir: string) => void): () => void;
}

/** The project repository's worktrees (T-UX-02, D-195): the list, its changes and the group's actions. */
export interface WorktreeServices {
  list(projectId: string): Promise<WorktreeList>;
  /** The repository's state may have changed (a `.git` entry the watcher reported, a rescan). */
  changes(projectId: string, listener: () => void): () => void;
  reveal(projectId: string, worktree: string, path: string): Promise<void>;
  /** Opens a folder as a project tab (or activates its tab). */
  openProject(path: string): void;
}

export interface ExplorerServices {
  changes?: FolderChanges;
  /** The repository's worktrees; without it there is no "Worktrees" group (T-UX-02). */
  worktrees?: WorktreeServices;
  /** The same for the AI workspace outside the project (its node, T-M5-07). */
  aiwsChanges?: FolderChanges;
  /** The project's AI workspace: its status and actions (T-M5-07); without it there is no AI workspace node. */
  aiws?: AiwsServices;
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
    /** The search scope picker's folders (TASK-000102). */
    | "fsListFiles"
  >;
  drops: DropSource;
  notify(text: string, level?: NoticeLevel): void;
  /** Opens a file in Documents or activates its tab (AC-M3-11); `preview` as in REQ-DOC-18 (a single click previews,
   * a double click or Enter keeps). */
  openFile(projectId: string, path: string, options?: { preview?: boolean; root?: RootKind }): void;
  /** Opens the Git history of a project file or folder ("" for the project folder) in Documents (T-INV-36); without
   * it the menu has no "Show Git history". */
  openHistory?(projectId: string, path: string): void;
  /** The active document's file (null for an untitled document or none): its row is selected when visible (D-038). */
  activeFiles?: {
    subscribe(projectId: string, listener: (path: string | null) => void): () => void;
  };
  /** Reveal requests from outside the panel (Ctrl+P, D-038); a request made while no panel listens is delivered on
   * subscribe. */
  reveals?: { subscribe(projectId: string, listener: (path: string) => void): () => void };
  /** Opens a search hit: its file in a text mode at the line with the match selected, Documents shown; a file that
   * is gone is reported instead (AC-M3-39). Resolves to whether it was opened. */
  openHit(projectId: string, hit: SearchHit): Promise<boolean>;
  /** The selected row changed (the save dialog starts in its folder, AC-M3-43). */
  selected(projectId: string, path: string | null, isDir: boolean): void;
  /** An entry was renamed or moved: open documents at or below `from` follow it (AC-M3-15, AC-M3-34). */
  pathMoved(projectId: string, from: string, to: string, root?: RootKind): void;
  /**
   * The project's files open with unsaved changes and their text (T-INV-65, DOC-29): a search looks in that text
   * instead of the file on disk.
   */
  unsavedTexts?(projectId: string): UnsavedText[];
  /** Refresh (F5) re-checks the open documents against the disk too (T-INV-65, DOC-28). */
  recheckDocuments?(projectId: string): void;
}

export const ExplorerHost = createContext<ExplorerServices | null>(null);
