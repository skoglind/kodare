import type { Ipc } from "../ipc/commands";
import { toIpcError } from "../ipc/errors";
import type { AppSession, ProjectState } from "../ipc/types";
import { createProjectStore, type ProjectStoreApi } from "./projectStore";
import type { OpenProject } from "./projects";
import { onViewTouched } from "./keptView";
import { setHomeFolders } from "./homeFolder";

export const SAVE_DELAY_MS = 500;
/** Where the user is changes all the time: at most one write per this for it alone. */
const VIEW_DELAY_MS = 10_000;
/** Project ids are UUIDs, so it cannot clash. */
const APP_STATE_KEY = "app-state";
export const MAX_RECENT = 10;

/** Writes never overlap: async commands may complete out of order. */
interface Saver<T> {
  schedule(value: T): void;
  /** Resolves when no write is in progress or pending. */
  flush(): Promise<void>;
  pending(): boolean;
}

/** `write` must handle its own errors (a rejection is ignored). */
export function createSaver<T>(write: (value: T) => Promise<void>, delayMs: number): Saver<T> {
  let latest: T | undefined;
  let dirty = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let drain: Promise<void> | null = null;

  const flush = (): Promise<void> => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    if (!drain && dirty) {
      drain = (async () => {
        // Yield first, so `drain` is assigned before this body can finish.
        await undefined;
        try {
          while (dirty) {
            dirty = false;
            await write(latest as T).catch(() => undefined);
          }
        } finally {
          // No await between the last `dirty` check and here: a value scheduled later starts a new
          // drain.
          drain = null;
        }
      })();
    }
    return drain ?? Promise.resolve();
  };

  return {
    schedule(value) {
      latest = value;
      dirty = true;
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => void flush(), delayMs);
    },
    flush,
    pending: () => dirty || timer !== undefined || drain !== null,
  };
}

export type PersistenceIpc = Pick<
  Ipc,
  "projectSave" | "appStateLoad" | "appStateSave" | "windowCloseReady"
>;

export interface Persistence {
  /**
   * App state is saved only once this has loaded it, so a failed load never overwrites the user's
   * list.
   */
  restore(): Promise<void>;
  /** Saves fail once the project is released. */
  flushProject(project: OpenProject): Promise<void>;
  flushAll(): Promise<void>;
  closeRequested(): Promise<void>;
}

interface PersistenceOptions {
  /** Read at each write; undefined keeps the one the project opened with. */
  view?(projectId: string): unknown;
}

export function createPersistentStore(
  ipc: Pick<Ipc, "projectOpen" | "projectClose"> & PersistenceIpc,
  options: PersistenceOptions = {},
): { store: ProjectStoreApi; persistence: Persistence } {
  const hooks: { beforeRelease?: (p: OpenProject) => Promise<void> } = {};
  const store = createProjectStore(ipc, {
    beforeRelease: (p) => hooks.beforeRelease?.(p) ?? Promise.resolve(),
  });
  const persistence = attachPersistence(store, ipc, options);
  hooks.beforeRelease = (p) => persistence.flushProject(p);
  return { store, persistence };
}

function attachPersistence(
  store: ProjectStoreApi,
  ipc: PersistenceIpc,
  { view }: PersistenceOptions = {},
): Persistence {
  const notify = (text: string) => store.getState().notify(text);

  /** A project's first state (as opened) is not written back. */
  const seen = new Map<string, ProjectState>();
  const savers = new Map<string, Saver<ProjectState>>();
  /** A failing save during a drag is reported once, not every 500 ms. */
  const lastError = new Map<string, string>();
  /** Of a project being closed: what it is read from goes with the project's session. */
  const left = new Map<string, unknown>();

  const saverFor = (p: OpenProject): Saver<ProjectState> => {
    let saver = savers.get(p.id);
    if (!saver) {
      saver = createSaver(async (state) => {
        const now = left.get(p.id) ?? view?.(p.id);
        try {
          await ipc.projectSave(p.id, now === undefined ? state : { ...state, view: now });
          lastError.delete(p.id);
        } catch (e) {
          const err = toIpcError(e);
          if (err.kind === "UnknownProject") return; // released meanwhile: nothing left to save to
          const text = `Could not save the state of ${p.root}: ${err.message}`;
          if (lastError.get(p.id) !== text) {
            lastError.set(p.id, text);
            notify(text);
          }
        }
      }, SAVE_DELAY_MS);
      savers.set(p.id, saver);
    }
    return saver;
  };

  /** Until app.json has been loaded the app state is never written. */
  let loaded = false;
  let lastSession = "";
  const recentWith = (root: string): string[] => {
    const recent = store.getState().recent;
    return [root, ...recent.filter((r) => r !== root)].slice(0, MAX_RECENT);
  };
  const appSaver = createSaver<AppSession>(async (session) => {
    try {
      await ipc.appStateSave(session);
      lastError.delete(APP_STATE_KEY);
    } catch (e) {
      lastSession = ""; // tried again at the next change of anything
      const text = `Could not save the list of open projects: ${toIpcError(e).message}`;
      if (lastError.get(APP_STATE_KEY) !== text) {
        lastError.set(APP_STATE_KEY, text);
        notify(text);
      }
    }
  }, SAVE_DELAY_MS);

  /**
   * A folder that could not be opened (a drive not mounted yet) stays in the saved session and is
   * tried again at the next start, in its old place, until it opens or the user removes it from the
   * recent list.
   */
  let unavailable: string[] = [];
  /** As restored, for the place of those folders. */
  let order: readonly string[] = [];
  const session = (): AppSession => {
    const { projects, activeId, recent } = store.getState();
    const roots = projects.map((p) => p.root);
    for (const root of unavailable) {
      if (roots.includes(root) || !recent.includes(root)) continue;
      const before = order.slice(0, order.indexOf(root)).reverse();
      const next = before.find((r) => roots.includes(r));
      roots.splice(next === undefined ? 0 : roots.indexOf(next) + 1, 0, root);
    }
    const active = projects.find((p) => p.id === activeId);
    return {
      projects: roots,
      active: active ? roots.indexOf(active.root) : null,
      recent: [...recent],
    };
  };
  const scheduleSession = () => {
    if (!loaded) return;
    const next = session();
    const key = JSON.stringify(next);
    if (key === lastSession) return;
    lastSession = key;
    appSaver.schedule(next);
  };

  // Attached before the one that ends the sessions of closed projects.
  store.subscribe((s, prev) => {
    if (view && s.projects !== prev.projects)
      for (const p of prev.projects)
        if (!s.projects.some((q) => q.id === p.id)) left.set(p.id, view(p.id));
    for (const p of s.projects) {
      const before = seen.get(p.id);
      seen.set(p.id, p.state);
      if (before !== undefined && before !== p.state && p.persistent) saverFor(p).schedule(p.state);
    }
    if (s.projects === prev.projects && s.activeId === prev.activeId && s.recent === prev.recent)
      return;
    if (loaded && s.projects !== prev.projects) {
      // Restored projects were already recorded when first opened.
      const known = new Set(prev.projects.map((p) => p.id));
      for (const p of s.projects) {
        if (!known.has(p.id)) store.getState().setRecent(recentWith(p.root));
      }
    }
    scheduleSession();
  });

  const viewTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const saveView = (
    projectId: string,
    project = store.getState().projects.find((p) => p.id === projectId),
  ) => {
    if (!viewTimers.has(projectId)) return;
    clearTimeout(viewTimers.get(projectId));
    viewTimers.delete(projectId);
    if (project?.persistent) saverFor(project).schedule(project.state);
  };
  onViewTouched((projectId) => {
    if (view && !viewTimers.has(projectId))
      viewTimers.set(
        projectId,
        setTimeout(() => saveView(projectId), VIEW_DELAY_MS),
      );
  });

  const flushProject = async (project: OpenProject) => {
    saveView(project.id, project);
    if (project.persistent && seen.has(project.id) && seen.get(project.id) !== project.state) {
      saverFor(project).schedule(project.state);
    }
    seen.delete(project.id);
    await savers.get(project.id)?.flush();
    savers.delete(project.id);
    left.delete(project.id);
    lastError.delete(project.id);
  };

  const flushAll = async () => {
    for (const projectId of [...viewTimers.keys()]) saveView(projectId);
    await Promise.all([...savers.values()].map((s) => s.flush()));
    await appSaver.flush();
  };

  return {
    async restore() {
      let state;
      try {
        const result = await ipc.appStateLoad();
        result.notices.forEach(notify);
        state = result.state;
        setHomeFolders(result.homes ?? []);
      } catch (e) {
        notify(
          `Could not load the application state; open projects will not be remembered: ${toIpcError(e).message}`,
        );
        return;
      }
      const s = store.getState();
      s.setRecent(state.recent.slice(0, MAX_RECENT));
      // Opens are queued by the store, so tabs appear in the saved order; a missing root resolves
      // to null.
      const ids = await Promise.all(
        state.projects.map((root) =>
          s.open(root, (why) =>
            s.notify(`${why}. Kodare tries again at the next start.`, "warning", undefined, {
              label: "Do not try again",
              run: () => s.forgetRecent(root),
            }),
          ),
        ),
      );
      order = state.projects;
      unavailable = state.projects.filter((_, i) => ids[i] === null);
      // Projects opened by the user during the restore go to the front of "recent", and the newest
      // of them stays active.
      const restored = new Set(ids);
      const opened = store.getState().projects.filter((p) => !restored.has(p.id));
      for (const p of opened) s.setRecent(recentWith(p.root));
      const newest = opened.at(-1);
      if (newest) {
        s.activate(newest.id);
      } else if (state.active !== null) {
        const i = state.active;
        const target =
          ids[i] ??
          ids.slice(i + 1).find((id) => id !== null) ??
          ids
            .slice(0, i)
            .reverse()
            .find((id) => id !== null);
        if (target) s.activate(target);
      }
      loaded = true;
      scheduleSession();
    },
    flushProject,
    flushAll,
    async closeRequested() {
      await flushAll();
      // The backend closes anyway after its timeout: a failure only delays the close.
      await ipc.windowCloseReady().catch(() => undefined);
    },
  };
}
