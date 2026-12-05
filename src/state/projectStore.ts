// Application store for open projects: wires the pure transitions in ./projects to the backend.
// IPC is injected so the store can be tested without Tauri. Persistence effects (debounced saves, restore) are
// attached in ./persistence through `beforeRelease` and a store subscription.
import { createStore, type StoreApi } from "zustand/vanilla";
import type { Ipc } from "../ipc/commands";
import type { ProjectState } from "../ipc/types";
import { reasonAbout, toIpcError } from "../ipc/errors";
import type { Layout, TerminalRole } from "./layout";
import * as P from "./projects";
import { addNotice, type Notice, type NoticeLevel } from "./notices";

export type { Notice, NoticeLevel } from "./notices";

export interface ProjectStore extends P.ProjectsModel {
  /** The text notices, oldest first (bounded, T-INV-59). */
  notices: readonly Notice[];
  /**
   * Opens `path` (absolute) or activates it if already open. Resolves to the project's id, or null when it could
   * not be opened (the reason is shown as a notice).
   */
  open(path: string): Promise<string | null>;
  activate(id: string): void;
  switchRelative(delta: -1 | 1): void;
  /** Moves a tab one place left or right (the tab menu, T-INV-57). */
  move(id: string, delta: -1 | 1): void;
  /** Recently opened roots, newest first (saved to app.json by ./persistence; T-INV-57 shows them). */
  recent: readonly string[];
  setRecent(recent: readonly string[]): void;
  /** Drops a root from the recent list ("Remove from list" on the start screen). */
  forgetRecent(root: string): void;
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
  /** The Activity widget's source choice, saved to project.json (null: all; T-INV-54). */
  setActivityShown(id: string, shown: string | null): void;
  /** Opens or closes a Settings tab's Advanced group, saved to project.json (TASK-000112). */
  setSettingsAdvanced(id: string, tab: P.SettingsAdvancedTab, open: boolean): void;
  /** Records a terminal's working directory (saved to project.json, used by the next session). */
  setTerminalCwd(id: string, role: TerminalRole, cwd: string): void;
  /** Shows a text notice (level `warning` unless given; T-INV-59). */
  notify(text: string, level?: NoticeLevel): void;
  dismissNotice(id: number): void;
  /** Dismisses every text notice (the notice area's "Dismiss all"). */
  dismissAllNotices(): void;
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
    // A notice already on screen is not added again (e.g. one per terminal of many restored projects); the list is
    // bounded (`addNotice`, T-INV-59).
    const notify = (text: string, level: NoticeLevel = "warning") =>
      set((s) => {
        const notices = addNotice(s.notices, { id: nextNoticeId++, text, level });
        return notices === s.notices ? s : { notices };
      });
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
      result.notices.forEach((n) => notify(n));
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
            // A folder named by the notice is not named again by the reason (F-T-M4-07-02).
            notify(`Could not open ${path}: ${reasonAbout(toIpcError(e).message, path)}`);
            return null;
          }),
        ),

      activate: (id) => apply(P.activate(model(), id)),
      switchRelative: (delta) => apply(P.switchRelative(model(), delta)),
      move: (id, delta) => apply(P.move(model(), id, delta)),
      recent: [],
      setRecent: (recent) =>
        set((s) =>
          s.recent.length === recent.length && s.recent.every((r, i) => r === recent[i])
            ? s
            : { recent },
        ),
      forgetRecent: (root) =>
        set((s) => (s.recent.includes(root) ? { recent: s.recent.filter((r) => r !== root) } : s)),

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
              notify(
                `Could not save ${project.root} before closing: ${toIpcError(e).message}`,
                "error",
              );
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
      setActivityShown: (id, shown) => apply(P.setActivityShown(model(), id, shown)),
      setSettingsAdvanced: (id, tab, open) => apply(P.setSettingsAdvanced(model(), id, tab, open)),
      setTerminalCwd: (id, role, cwd) => apply(P.setTerminalCwd(model(), id, role, cwd)),
      notify,
      dismissNotice: (id) => set((s) => ({ notices: s.notices.filter((n) => n.id !== id) })),
      dismissAllNotices: () => set((s) => (s.notices.length === 0 ? s : { notices: [] })),
    };
  });
}
