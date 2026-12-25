// The file is checked first: a list or a hit may be older than the disk, and a missing file is
// reported, not opened as an error tab.
import type { Ipc } from "../ipc/commands";
import { reasonAbout, toIpcError } from "../ipc/errors";
import type { DocumentsStoreApi } from "./documentsStore";
import type { GoTo } from "./documents";
import type { ProjectStoreApi } from "./projectStore";
import { exactPath, shownPath } from "./wirePath";

interface NavigationDeps {
  ipc: Pick<Ipc, "fsStat">;
  store: ProjectStoreApi;
  /** Never creates one: undefined when the project is closed. */
  documents(projectId: string): DocumentsStoreApi | undefined;
  notify(text: string): void;
  reveal(projectId: string, path: string): void;
  /** The panel is not shown for it then. */
  inWindow?(projectId: string, path: string): boolean;
}

interface OpenAtOptions {
  goto?: GoTo;
  reveal?: boolean;
  focus?: boolean;
  preview?: boolean;
}

export function createNavigation(deps: NavigationDeps) {
  return {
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
      const active = docs.getState().activeId;
      if (options.focus && inPanel && active !== null) docs.getState().requestFocus(active);
      if (options.reveal) deps.reveal(projectId, path);
      return true;
    },
  };
}
