// Application store for open projects: wires the pure transitions in ./projects to the backend.
// IPC is injected so the store can be tested without Tauri. Persistence effects (debounced saves, restore) are
// attached in ./persistence through `beforeRelease` and a store subscription.
import { createStore, type StoreApi } from "zustand/vanilla";
import type { Ipc } from "../ipc/commands";
import type { ProjectState } from "../ipc/types";
import { toIpcError } from "../ipc/errors";
import type { Layout, TerminalRole } from "./layout";
import * as P from "./projects";

export interface Notice {
  id: number;
  text: string;
}

export interface ProjectStore extends P.ProjectsModel {
  notices: Notice[];
  /**
   * Opens `path` (absolute) or activates it if already open. Resolves to the project's id, or null when it could
   * not be opened (the reason is shown as a notice).
   */
  open(path: string): Promise<string | null>;
  activate(id: string): void;
  switchRelative(delta: -1 | 1): void;
  /** Removes the tab immediately, then (queued: `beforeRelease`, then release) releases it in the backend. */
  close(id: string): Promise<void>;
  updateLayout(id: string, fn: (l: Layout) => Layout): void;
  /** Explorer state saved to project.json: expanded directories, "Show excluded". */
  updateExplorer(id: string, fn: (e: P.ExplorerState) => P.ExplorerState): void;
  /** Open file tabs and Ctrl+P recents saved to project.json (AC-M3-27). */
  setDocuments(id: string, documents: ProjectState["documents"]): void;
  setRecents(id: string, recents: string[]): void;
  /** The left panel's tab and collapsed widgets, saved to project.json (AC-M9-04, REQ-WS-02). */
  setLeftTab(id: string, tab: P.LeftTab): void;
  setWidgetCollapsed(id: string, widget: string, collapsed: boolean): void;
  /** Records a terminal's working directory (saved to project.json, used by the next session). */
  setTerminalCwd(id: string, role: TerminalRole, cwd: string): void;
  notify(text: string): void;
  dismissNotice(id: number): void;
}

export type ProjectStoreApi = StoreApi<ProjectStore>;

export interface ProjectStoreOptions {
  /**
   * Awaited after a tab is removed and before the backend releases the project, e.g. to flush a pending save
   * (the backend rejects saves for released projects). Errors become notices; the release still happens.
   */
  beforeRelease?: (project: P.OpenProject) => Promise<void>;
}

export function createProjectStore(
  ipc: Pick<Ipc, "projectOpen" | "projectClose">,
  options: ProjectStoreOptions = {},
): ProjectStoreApi {
  let nextNoticeId = 1;
  // Opens and backend releases run one at a time, so an "already open" answer always refers to a project whose
  // tab the store shows, and a release never races an open of the same root. (A backend call that never returns
  // would hold the queue; accepted, see findings F-T-M1-05-08.)
  let queue: Promise<unknown> = Promise.resolve();
  const enqueue = <T>(job: () => Promise<T>): Promise<T> => {
    const run = queue.then(job);
    queue = run.catch(() => undefined);
    return run;
  };

  return createStore<ProjectStore>()((set, get) => {
    const model = (): P.ProjectsModel => ({
      projects: get().projects,
      activeId: get().activeId,
    });
    /** Commits a transition; unchanged models do not notify subscribers. */
    const apply = (m: P.ProjectsModel) => {
      const s = get();
      if (m.projects !== s.projects || m.activeId !== s.activeId) {
        set({ projects: m.projects, activeId: m.activeId });
      }
    };
    // A notice already on screen is not added again (e.g. one per terminal of many restored projects).
    const notify = (text: string) =>
      set((s) =>
        s.notices.some((n) => n.text === text)
          ? s
          : { notices: [...s.notices, { id: nextNoticeId++, text }] },
      );
    const known = (id: string) => get().projects.some((p) => p.id === id);

    /** Releases a project in the backend; a project that is already gone counts as released. */
    const release = async (id: string) => {
      try {
        await ipc.projectClose(id);
      } catch (e) {
        const err = toIpcError(e);
        if (err.kind !== "UnknownProject") throw err;
      }
    };

    const openNow = async (path: string): Promise<string | null> => {
      let result = await ipc.projectOpen(path);
      if (result.alreadyOpen && !known(result.id)) {
        // The backend still holds a project the UI no longer shows (e.g. after a failed release): release, reopen.
        await release(result.id);
        result = await ipc.projectOpen(path);
      }
      result.notices.forEach(notify);
      if (result.alreadyOpen && !known(result.id)) {
        notify(`Could not open ${path}: the backend still holds it; try again.`);
        return null;
      }
      apply(P.addOpened(model(), result));
      return result.id;
    };

    return {
      ...P.EMPTY_PROJECTS,
      notices: [],

      open: (path) =>
        enqueue(() =>
          openNow(path).catch((e) => {
            notify(`Could not open ${path}: ${toIpcError(e).message}`);
            return null;
          }),
        ),

      activate: (id) => apply(P.activate(model(), id)),
      switchRelative: (delta) => apply(P.switchRelative(model(), delta)),

      async close(id) {
        const project = get().projects.find((p) => p.id === id);
        if (!project) return;
        apply(P.remove(model(), id));
        // `beforeRelease` runs inside the queue, so a reopen of the same root (whose self-heal releases the old
        // session) cannot release the project while its final save is still pending (F-T-M1-07-01).
        await enqueue(async () => {
          if (options.beforeRelease) {
            try {
              await options.beforeRelease(project);
            } catch (e) {
              notify(`Could not save ${project.root} before closing: ${toIpcError(e).message}`);
            }
          }
          await release(id).catch((e) =>
            notify(`Could not close ${project.root} cleanly: ${toIpcError(e).message}`),
          );
        });
      },

      updateLayout: (id, fn) => apply(P.updateLayout(model(), id, fn)),
      updateExplorer: (id, fn) => apply(P.updateExplorer(model(), id, fn)),
      setDocuments: (id, documents) => apply(P.setDocuments(model(), id, documents)),
      setRecents: (id, recents) => apply(P.setRecents(model(), id, recents)),
      setLeftTab: (id, tab) => apply(P.setLeftTab(model(), id, tab)),
      setWidgetCollapsed: (id, widget, collapsed) =>
        apply(P.setWidgetCollapsed(model(), id, widget, collapsed)),
      setTerminalCwd: (id, role, cwd) => apply(P.setTerminalCwd(model(), id, role, cwd)),
      notify,
      dismissNotice: (id) => set((s) => ({ notices: s.notices.filter((n) => n.id !== id) })),
    };
  });
}
