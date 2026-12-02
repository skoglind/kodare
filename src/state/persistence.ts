// Persistence effects (T-M1-07): debounced saves of project state and app state, flush before a project is
// released and before the window closes, and restore of the projects open at last shutdown.
//
// REQ-PER-01 / AC-M1-14: a change is written 500 ms after the last change. AC-M1-20: pending state is written
// before the window closes. AC-M1-18 / REQ-PRJ-08: projects are reopened in order with the same active tab.
import type { Ipc } from "../ipc/commands";
import { toIpcError } from "../ipc/errors";
import type { AppSession, ProjectState } from "../ipc/types";
import { createProjectStore, type ProjectStoreApi } from "./projectStore";
import type { OpenProject } from "./projects";
import { setHomeFolders } from "./homeFolder";

export const SAVE_DELAY_MS = 500;
/** Key of the app-state saver's last error notice (project ids are UUIDs, so it cannot clash). */
const APP_STATE_KEY = "app-state";
export const MAX_RECENT = 10;

/**
 * Debounced writer of the latest value. Writes never overlap (async commands may complete out of order, so a
 * second write is only issued after the first settles), and `flush` writes the pending value at once.
 */
export interface Saver<T> {
  schedule(value: T): void;
  /** Writes the pending value now (if any) and resolves when no write is in progress or pending. */
  flush(): Promise<void>;
  /** Whether a value is scheduled or being written. */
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
          // No await between the last `dirty` check and here: a value scheduled later starts a new drain.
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
   * Reopens the projects of the last session in order and activates the saved active tab (or its nearest
   * restored neighbour). App state is saved only once this has loaded it, so a failed load never overwrites the
   * user's list.
   */
  restore(): Promise<void>;
  /** For the store's `beforeRelease` hook: writes the project's pending state (saves fail once released). */
  flushProject(project: OpenProject): Promise<void>;
  /** Writes all pending project and app state. */
  flushAll(): Promise<void>;
  /** The window was asked to close: flush, then let the backend close it. */
  closeRequested(): Promise<void>;
}

export interface PersistenceOptions {
  delayMs?: number;
}

/** Creates the project store with persistence attached (the store's `beforeRelease` flushes the project). */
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

export function attachPersistence(
  store: ProjectStoreApi,
  ipc: PersistenceIpc,
  { delayMs = SAVE_DELAY_MS }: PersistenceOptions = {},
): Persistence {
  const notify = (text: string) => store.getState().notify(text);

  // --- Project state -------------------------------------------------------------------------------------------
  /** Last state seen per open project; a project's first state (as opened) is not written back. */
  const seen = new Map<string, ProjectState>();
  const savers = new Map<string, Saver<ProjectState>>();
  /** Last error notice per project, so a failing save during a drag is reported once, not every 500 ms. */
  const lastError = new Map<string, string>();

  const saverFor = (p: OpenProject): Saver<ProjectState> => {
    let saver = savers.get(p.id);
    if (!saver) {
      saver = createSaver(async (state) => {
        try {
          await ipc.projectSave(p.id, state);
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
      }, delayMs);
      savers.set(p.id, saver);
    }
    return saver;
  };

  // --- App state -----------------------------------------------------------------------------------------------
  /** Set once app.json has been loaded; until then the app state is never written. */
  let loaded = false;
  let lastSession = "";
  /** The store's recent list with `root` first (T-INV-57: the list lives in the store, so the start screen shows it). */
  const recentWith = (root: string): string[] => {
    const recent = store.getState().recent;
    return [root, ...recent.filter((r) => r !== root)].slice(0, MAX_RECENT);
  };
  const appSaver = createSaver<AppSession>(async (session) => {
    try {
      await ipc.appStateSave(session);
    } catch (e) {
      const text = `Could not save the list of open projects: ${toIpcError(e).message}`;
      if (lastError.get(APP_STATE_KEY) !== text) {
        lastError.set(APP_STATE_KEY, text);
        notify(text);
      }
    }
  }, delayMs);

  /**
   * Saved projects whose folder could not be opened at the restore (STAB-15: a drive not mounted yet at login). They
   * stay in the saved session — after the open ones — and are tried again at the next start, until they open or the
   * user removes them from the recent list (×).
   */
  let unavailable: string[] = [];
  const session = (): AppSession => {
    const { projects, activeId, recent } = store.getState();
    const active = projects.findIndex((p) => p.id === activeId);
    const open = new Set(projects.map((p) => p.root));
    const kept = unavailable.filter((root) => !open.has(root) && recent.includes(root));
    return {
      projects: [...projects.map((p) => p.root), ...kept],
      active: active < 0 ? null : active,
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

  store.subscribe((s, prev) => {
    for (const p of s.projects) {
      const before = seen.get(p.id);
      seen.set(p.id, p.state);
      if (before !== undefined && before !== p.state && p.persistent) saverFor(p).schedule(p.state);
    }
    if (s.projects === prev.projects && s.activeId === prev.activeId && s.recent === prev.recent)
      return;
    if (loaded && s.projects !== prev.projects) {
      // Projects opened from now on are "recent" (restored ones were already recorded when first opened).
      const known = new Set(prev.projects.map((p) => p.id));
      for (const p of s.projects) {
        if (!known.has(p.id)) store.getState().setRecent(recentWith(p.root));
      }
    }
    scheduleSession();
  });

  const flushProject = async (project: OpenProject) => {
    if (project.persistent && seen.has(project.id) && seen.get(project.id) !== project.state) {
      saverFor(project).schedule(project.state);
    }
    seen.delete(project.id);
    await savers.get(project.id)?.flush();
    savers.delete(project.id);
    lastError.delete(project.id);
  };

  const flushAll = async () => {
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
        // The terminal header's `~` (T-INV-57, UX-07); the backend names the home folder.
        setHomeFolders(result.homes ?? []);
      } catch (e) {
        notify(
          `Could not load the application state; open projects will not be remembered: ${toIpcError(e).message}`,
        );
        return;
      }
      const s = store.getState();
      s.setRecent(state.recent.slice(0, MAX_RECENT));
      // Opens are queued by the store, so tabs appear in the saved order. Missing roots resolve to null (with a
      // notice from `open`).
      const ids = await Promise.all(state.projects.map((root) => s.open(root)));
      unavailable = state.projects.filter((_, i) => ids[i] === null);
      if (unavailable.length > 0)
        notify(
          `${unavailable.length === 1 ? "A project folder was" : `${unavailable.length} project folders were`} not available; Kodare opens ${unavailable.length === 1 ? "it" : "them"} again at the next start. Remove ${unavailable.length === 1 ? "it" : "them"} from the recent list on the start screen (×) to forget ${unavailable.length === 1 ? "it" : "them"}.`,
        );
      // Projects the user (or later the CLI) opened before or during the restore are new: they go to the front of
      // "recent" and the newest of them stays active instead of the restored active tab (F-T-M1-07-02).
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
      // The backend closes anyway after its timeout, so a failure here only delays the close.
      await ipc.windowCloseReady().catch(() => undefined);
    },
  };
}
