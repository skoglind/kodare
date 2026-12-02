// The Tasks window's own state (T-TASK-e; like the Decision Inbox window's, inboxState.ts): which project it shows.
// The main window reports its open projects and its active tab through the backend (`inbox_sync`, one report for
// both secondary windows → this window's `tasks_window_listen` channel, as a whole snapshot each time).
//
// - **Follow** (the default): the window shows the main window's active project and switches with the project tab.
//   **Pinned**: it stays on its project whatever tab is active. Choosing another project in the switcher pins it;
//   turning "Follow the active tab" on again shows the active one at once.
// - An **open request** (the widget's or tab's "Open Tasks window" names its project; `kodare --tasks <dir>` a root)
//   is acted on once per `seq`: the window shows that project. A root waits until that project is open in the main
//   window (the same command line opens it there).
// - Only open projects: when the shown project closes, the window shows the active one (and follows again), or none.
// The rule is the Inbox window's own (../inbox/follow.ts, shared since T-TASK-g).
import { createStore, type StoreApi } from "zustand/vanilla";
import { followProject, newFollowMemory } from "../inbox/follow";
import { toIpcError } from "../ipc/errors";
import type { InboxProject, TasksWindowSnapshot } from "../ipc/types";

export interface TasksWindowServices {
  listen(onChange: (snapshot: TasksWindowSnapshot) => void): Promise<void>;
  setOptions(alwaysOnTop: boolean, reopenAtStart: boolean): Promise<void>;
  close(): Promise<void>;
  /** A card's task, opened as its document in the main window. */
  openTask(projectId: string, taskId: string): Promise<void>;
}

export type TasksWindowLink =
  | { kind: "connecting" }
  | { kind: "live" }
  /** The channel could not be set up: the window cannot know the open projects. */
  | { kind: "failed"; message: string };

export interface TasksWindowState {
  link: TasksWindowLink;
  /** The main window's open projects in tab order. */
  projects: readonly InboxProject[];
  /** The main window's active project. */
  active: string | null;
  /** The project shown; null when none is open. */
  current: string | null;
  /** Stays on `current` instead of following the active tab. */
  pinned: boolean;
  alwaysOnTop: boolean;
  reopenAtStart: boolean;
  /** Why the last change of an option failed. */
  optionsError: string | null;
  /** Why the last task could not be opened in the main window. */
  openError: string | null;
  /** Subscribes to the backend's channel (once). */
  start(): Promise<void>;
  /** A snapshot from the backend (exposed for tests). */
  apply(snapshot: TasksWindowSnapshot): void;
  /** The project switcher: shows `projectId` (pinned when it is not the active one). */
  choose(projectId: string): void;
  /** Follow the active tab (false) or stay on the shown project (true). */
  setPinned(pinned: boolean): void;
  setOptions(change: { alwaysOnTop?: boolean; reopenAtStart?: boolean }): Promise<void>;
  close(): void;
  /** Opens a task of the shown project in the main window; a failure is kept in `openError`. */
  openTask(taskId: string): Promise<void>;
}

export type TasksWindowStore = StoreApi<TasksWindowState>;

export function createTasksWindowState(services: TasksWindowServices): TasksWindowStore {
  let started: Promise<void> | null = null;
  /** The last request acted on and a command-line root not open yet. */
  const follow = newFollowMemory();

  return createStore<TasksWindowState>()((set, get) => {
    return {
      link: { kind: "connecting" },
      projects: [],
      active: null,
      current: null,
      pinned: false,
      alwaysOnTop: false,
      reopenAtStart: false,
      optionsError: null,
      openError: null,
      start() {
        started ??= Promise.resolve()
          .then(() => services.listen((s) => get().apply(s)))
          .then(
            () => set({ link: { kind: "live" } }),
            (e: unknown) => set({ link: { kind: "failed", message: toIpcError(e).message } }),
          );
        return started;
      },
      apply(snapshot) {
        const { active, current, pinned } = followProject(snapshot, get(), follow);
        set({
          projects: snapshot.projects,
          active,
          current,
          pinned,
          alwaysOnTop: snapshot.alwaysOnTop,
          reopenAtStart: snapshot.reopenAtStart,
        });
      },
      choose(projectId) {
        const s = get();
        if (!s.projects.some((p) => p.id === projectId)) return;
        set({ current: projectId, pinned: s.pinned || projectId !== s.active, openError: null });
      },
      setPinned(pinned) {
        const s = get();
        if (pinned) set({ pinned: true });
        else set({ pinned: false, current: s.active ?? s.current });
      },
      async setOptions(change) {
        const s = get();
        const alwaysOnTop = change.alwaysOnTop ?? s.alwaysOnTop;
        const reopenAtStart = change.reopenAtStart ?? s.reopenAtStart;
        set({ alwaysOnTop, reopenAtStart, optionsError: null });
        try {
          await services.setOptions(alwaysOnTop, reopenAtStart);
        } catch (e) {
          // Back to what the backend has.
          set({
            alwaysOnTop: s.alwaysOnTop,
            reopenAtStart: s.reopenAtStart,
            optionsError: toIpcError(e).message,
          });
        }
      },
      close() {
        Promise.resolve()
          .then(() => services.close())
          .catch(() => undefined);
      },
      async openTask(taskId) {
        const projectId = get().current;
        if (projectId === null) return;
        set({ openError: null });
        try {
          await services.openTask(projectId, taskId);
        } catch (e) {
          set({ openError: `Could not open ${taskId} in Kodare: ${toIpcError(e).message}` });
        }
      },
    };
  });
}

/** The shown project, when one is. */
export const currentProject = (s: TasksWindowState): InboxProject | null =>
  s.projects.find((p) => p.id === s.current) ?? null;
