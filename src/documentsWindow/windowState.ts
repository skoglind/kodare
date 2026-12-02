// The Documents window's own state (TASK-000090, DEC-000042 `scope`): which project it shows. The main window reports
// its open projects and its active tab through the backend (`inbox_sync`, one report for every secondary window →
// this window's `documents_window_listen` channel).
//
// - It always **follows** the main window's active project: switching the project tab switches the window to that
//   project's document tabs. With no project open it shows none.
// - While the window asks about unsaved documents before it closes, it shows the project it asks about (`asking`).
// - `panelTabs`: the panel's tab ids per project, so an open of a document that is open there goes there.
import { createStore, type StoreApi } from "zustand/vanilla";
import { toIpcError } from "../ipc/errors";
import type { DocumentsWindowEvent, InboxProject } from "../ipc/types";

export type WindowStateEvent = Extract<DocumentsWindowEvent, { kind: "state" }>;

export interface DocumentsWindowServices {
  setOptions(alwaysOnTop: boolean, reopenAtStart: boolean): Promise<void>;
  close(): Promise<void>;
}

export type DocumentsWindowLinkState =
  | { kind: "connecting" }
  | { kind: "live" }
  /** The channel could not be set up: the window cannot know the open projects. */
  | { kind: "failed"; message: string };

export interface DocumentsWindowState {
  link: DocumentsWindowLinkState;
  /** The main window's open projects in tab order. */
  projects: readonly InboxProject[];
  /** The main window's active project (when it is open). */
  active: string | null;
  /** The project shown: the one asked about while closing, else the active one. */
  current: string | null;
  /** The project whose unsaved documents the close question asks about now. */
  asking: string | null;
  panelTabs: Readonly<Record<string, readonly string[]>>;
  alwaysOnTop: boolean;
  reopenAtStart: boolean;
  /** How many times closing was asked for (the backend's counter). */
  closeAsked: number;
  /** Why the last change of an option failed. */
  optionsError: string | null;
  /** A line for the user (a failed move, a file that could not be checked). */
  notice: string | null;
  linked(ok: boolean, message?: string): void;
  /** A state event from the backend. */
  apply(event: WindowStateEvent): void;
  /** The close question shows `projectId` (null: back to the active one). */
  ask(projectId: string | null): void;
  setOptions(change: { alwaysOnTop?: boolean; reopenAtStart?: boolean }): Promise<void>;
  notify(text: string | null): void;
  close(): void;
}

export type DocumentsWindowStore = StoreApi<DocumentsWindowState>;

const shown = (projects: readonly InboxProject[], active: string | null, asking: string | null) => {
  const open = (id: string | null): id is string => !!id && projects.some((p) => p.id === id);
  return open(asking) ? asking : open(active) ? active : null;
};

export function createDocumentsWindowState(
  services: DocumentsWindowServices,
): DocumentsWindowStore {
  return createStore<DocumentsWindowState>()((set, get) => ({
    link: { kind: "connecting" },
    projects: [],
    active: null,
    current: null,
    asking: null,
    panelTabs: {},
    alwaysOnTop: false,
    reopenAtStart: false,
    closeAsked: 0,
    optionsError: null,
    notice: null,
    linked(ok, message) {
      set({ link: ok ? { kind: "live" } : { kind: "failed", message: message ?? "" } });
    },
    apply(event) {
      const active = event.projects.some((p) => p.id === event.active) ? event.active : null;
      const asking = event.projects.some((p) => p.id === get().asking) ? get().asking : null;
      set({
        projects: event.projects,
        active,
        asking,
        current: shown(event.projects, active, asking),
        panelTabs: event.panelTabs,
        alwaysOnTop: event.alwaysOnTop,
        reopenAtStart: event.reopenAtStart,
        closeAsked: event.closeAsked,
      });
    },
    ask(projectId) {
      const s = get();
      set({ asking: projectId, current: shown(s.projects, s.active, projectId) });
    },
    async setOptions(change) {
      const s = get();
      const alwaysOnTop = change.alwaysOnTop ?? s.alwaysOnTop;
      const reopenAtStart = change.reopenAtStart ?? s.reopenAtStart;
      set({ alwaysOnTop, reopenAtStart, optionsError: null });
      try {
        await services.setOptions(alwaysOnTop, reopenAtStart);
      } catch (e) {
        set({
          alwaysOnTop: s.alwaysOnTop,
          reopenAtStart: s.reopenAtStart,
          optionsError: toIpcError(e).message,
        });
      }
    },
    notify: (text) => set({ notice: text }),
    close() {
      Promise.resolve()
        .then(() => services.close())
        .catch(() => undefined);
    },
  }));
}

/** The shown project, when one is. */
export const currentProject = (s: DocumentsWindowState): InboxProject | null =>
  s.projects.find((p) => p.id === s.current) ?? null;
