// The open projects: the pure transitions of ./projects wired to the backend. Saving and restoring is attached in
// ./persistence, through `beforeRelease` and a store subscription.
import { createStore, type StoreApi } from "zustand/vanilla";
import type { Ipc } from "../ipc/commands";
import type { ProjectState } from "../ipc/types";
import { reasonAbout, toIpcError } from "../ipc/errors";
import type { Layout, TerminalRole } from "./layout";
import * as P from "./projects";
import { addNotice, type Notice, type NoticeAction, type NoticeLevel } from "./notices";

export interface ProjectStore extends P.ProjectsModel {
  /** Oldest first. */
  notices: readonly Notice[];
  /** Activates it if already open. Null when it could not be opened; `failed` gets why, a notice unless given. */
  open(path: string, failed?: (why: string) => void): Promise<string | null>;
  activate(id: string): void;
  switchRelative(delta: -1 | 1): void;
  move(id: string, delta: -1 | 1): void;
  /** Newest first. */
  recent: readonly string[];
  setRecent(recent: readonly string[]): void;
  forgetRecent(root: string): void;
  /** Removes the tab at once; the backend's release is queued. */
  close(id: string): Promise<void>;
  updateLayout(id: string, fn: (l: Layout) => Layout): void;
  updateExplorer(id: string, fn: (e: P.ExplorerState) => P.ExplorerState): void;
  setDocuments(id: string, documents: ProjectState["documents"]): void;
  setRecents(id: string, recents: string[]): void;
  setLeftTab(id: string, tab: P.LeftTab): void;
  setWidgetCollapsed(id: string, widget: string, collapsed: boolean): void;
  setSettingsAdvanced(id: string, tab: P.SettingsAdvancedTab, open: boolean): void;
  /** The next session starts there. */
  setTerminalCwd(id: string, role: TerminalRole, cwd: string): void;
  /** `warning` unless given; takes the place of the notice with the same `key`. */
  notify(text: string, level?: NoticeLevel, key?: string, action?: NoticeAction): void;
  dismissNotice(id: number): void;
}

export type ProjectStoreApi = StoreApi<ProjectStore>;

interface ProjectStoreOptions {
  /**
   * Awaited before the backend releases the project, e.g. to flush a pending save: the backend refuses saves for
   * released projects. Errors become notices; the release still happens.
   */
  beforeRelease?: (project: P.OpenProject) => Promise<void>;
}

export function createProjectStore(
  ipc: Pick<Ipc, "projectOpen" | "projectClose">,
  options: ProjectStoreOptions = {},
): ProjectStoreApi {
  let nextNoticeId = 1;
  // Opens and releases run one at a time, so an "already open" answer always refers to a project whose tab is shown,
  // and a release never races an open of the same root. A backend call that never returns would hold the queue:
  // accepted.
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
    /** Unchanged models do not notify subscribers. */
    const apply = (m: P.ProjectsModel) => {
      const s = get();
      if (m.projects !== s.projects || m.activeId !== s.activeId) {
        set({ projects: m.projects, activeId: m.activeId });
      }
    };
    const notify = (
      text: string,
      level: NoticeLevel = "warning",
      key?: string,
      action?: NoticeAction,
    ) =>
      set((s) => {
        const notices = addNotice(s.notices, {
          id: nextNoticeId++,
          text,
          level,
          ...(key !== undefined && { key }),
          ...(action !== undefined && { action }),
        });
        return notices === s.notices ? s : { notices };
      });

    /** A project that is already gone counts as released. */
    const release = async (id: string) => {
      try {
        await ipc.projectClose(id);
      } catch (e) {
        const err = toIpcError(e);
        if (err.kind !== "UnknownProject") throw err;
      }
    };

    // A project the backend already holds (a reloaded page, a failed release) is taken over with its id: the other
    // windows key their state by it.
    const openNow = async (path: string): Promise<string> => {
      const result = await ipc.projectOpen(path);
      result.notices.forEach((n) => notify(n));
      apply(P.addOpened(model(), result));
      return result.id;
    };

    return {
      ...P.EMPTY_PROJECTS,
      notices: [],

      open: (path, failed = notify) =>
        enqueue(() =>
          openNow(path).catch((e) => {
            failed(`Could not open ${path}: ${reasonAbout(toIpcError(e).message, path)}`);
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
        // Inside the queue, so a reopen of the same root cannot release the project while its final save is pending.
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
      setSettingsAdvanced: (id, tab, open) => apply(P.setSettingsAdvanced(model(), id, tab, open)),
      setTerminalCwd: (id, role, cwd) => apply(P.setTerminalCwd(model(), id, role, cwd)),
      notify,
      dismissNotice: (id) => set((s) => ({ notices: s.notices.filter((n) => n.id !== id) })),
    };
  });
}

/** `sync` runs now, and again when the active project or the open ones change. */
export function followOpen(
  projects: ProjectStoreApi,
  sync: (activeId: string | null, open: ReadonlySet<string>) => void,
): () => void {
  const run = (s: ProjectStore) => sync(s.activeId, new Set(s.projects.map((p) => p.id)));
  run(projects.getState());
  return projects.subscribe((next, prev) => {
    if (next.activeId !== prev.activeId || next.projects !== prev.projects) run(next);
  });
}
