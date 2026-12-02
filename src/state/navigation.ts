// Opening a file from elsewhere in the app (F-M3-A-02): Ctrl+P choices and search hits share one path — the file is
// checked first (a list or a hit may be older than the disk: a file gone meanwhile is reported, not opened as an
// error tab; AC-M3-39, F-T-M3-12-11), the needed panels are shown, the tab opens (at a line, with a range) and, when
// asked, the file is revealed in the Explorer (D-038). A project closed during the check gets nothing (F-M3-Q-03).
import type { Ipc } from "../ipc/commands";
import { reasonAbout, toIpcError } from "../ipc/errors";
import type { DocumentsStoreApi } from "./documentsStore";
import type { GoTo } from "./documents";
import type { ProjectStoreApi } from "./projectStore";
import { exactPath, shownPath } from "./wirePath";

export interface NavigationDeps {
  ipc: Pick<Ipc, "fsStat">;
  store: ProjectStoreApi;
  /** The project's documents if it is still open (never creates one). */
  documents(projectId: string): DocumentsStoreApi | undefined;
  notify(text: string): void;
  reveal(projectId: string, path: string): void;
  /** Whether the file opens in the Documents window (TASK-000090): then the panel is not shown for it. */
  inWindow?(projectId: string, path: string): boolean;
}

export interface OpenAtOptions {
  goto?: GoTo;
  /** Also show the Explorer and reveal the file there (Ctrl+P, REQ-NAV-04). */
  reveal?: boolean;
  /** Move the keyboard focus into the document (a choice without a line). */
  focus?: boolean;
  /** Open as the preview tab (REQ-DOC-18, D-056). */
  preview?: boolean;
}

export function createNavigation(deps: NavigationDeps) {
  return {
    /** Resolves to whether the file was opened. */
    async openAt(projectId: string, path: string, options: OpenAtOptions = {}): Promise<boolean> {
      try {
        await deps.ipc.fsStat(projectId, path);
      } catch (e) {
        const err = toIpcError(e);
        const shown = shownPath(path);
        deps.notify(
          err.kind === "NotFound"
            ? `File no longer exists: ${shown}`
            : `Could not open ${shown}: ${reasonAbout(err.message, exactPath(path))}`,
        );
        return false;
      }
      const docs = deps.documents(projectId);
      if (!docs) return false;
      const inPanel = !deps.inWindow?.(projectId, path);
      deps.store.getState().updateLayout(projectId, (l) => {
        const explorerVisible = l.explorerVisible || options.reveal === true;
        const documentsVisible = l.documentsVisible || inPanel;
        return documentsVisible === l.documentsVisible && explorerVisible === l.explorerVisible
          ? l
          : { ...l, documentsVisible, explorerVisible };
      });
      docs.getState().open(path, {
        ...(options.goto ? { goto: options.goto } : {}),
        ...(options.preview ? { preview: true } : {}),
      });
      if (options.focus && inPanel) docs.setState({ focusRequest: docs.getState().activeId });
      if (options.reveal) deps.reveal(projectId, path);
      return true;
    },
  };
}
