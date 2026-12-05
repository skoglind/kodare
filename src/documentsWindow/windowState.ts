// The Documents window's own state (TASK-000090, DEC-000042 `scope`): which project it shows. The main window reports
// its open projects and its active tab through the backend (`inbox_sync`, one report for every secondary window →
// this window's `documents_window_listen` channel).
//
// - It always **follows** the main window's active project: switching the project tab switches the window to that
//   project's document tabs. With no project open it shows none.
// - While the window asks about unsaved documents before it closes, it shows the project it asks about (`asking`).
// - `panelTabs`: the panel's tab ids per project, so an open of a document that is open there goes there.
// - `terminal`: its terminal pane (TASK-000100), shown or not and its share of the height; taken from the backend once
//   (app.json), then this page's own: a change is saved at once, a drag of its edge after a pause.
import { createStore, type StoreApi } from "zustand/vanilla";
import { toIpcError } from "../ipc/errors";
import type { DocumentsTerminalState, DocumentsWindowEvent, InboxProject } from "../ipc/types";
import { createSaver } from "../state/persistence";

export type WindowStateEvent = Extract<DocumentsWindowEvent, { kind: "state" }>;

export interface DocumentsWindowServices {
  setOptions(alwaysOnTop: boolean, reopenAtStart: boolean): Promise<void>;
  /** `jobsConfirmed`: the user confirmed ending the commands running in its terminals (TASK-000117). */
  close(jobsConfirmed: boolean): Promise<void>;
  /** Keeps the terminal pane's state in app.json (TASK-000100). */
  setTerminal?(terminal: DocumentsTerminalState): Promise<void>;
}

/** The terminal pane's share of the body's height: its bounds and default (as the backend's `DocumentsTerminal`). */
export const TERMINAL_SPLIT_MIN = 0.1;
export const TERMINAL_SPLIT_MAX = 0.9;
export const TERMINAL_SPLIT_DEFAULT = 0.35;
/** How long a drag of the pane's edge pauses before its height is saved. */
export const TERMINAL_SAVE_MS = 400;

/** A share within the bounds (not a number: the default). */
export const clampSplit = (split: number): number =>
  Number.isFinite(split)
    ? Math.min(TERMINAL_SPLIT_MAX, Math.max(TERMINAL_SPLIT_MIN, split))
    : TERMINAL_SPLIT_DEFAULT;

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
  /** Its terminal pane (TASK-000100). */
  terminal: DocumentsTerminalState;
  linked(ok: boolean, message?: string): void;
  /** A state event from the backend. */
  apply(event: WindowStateEvent): void;
  /** The close question shows `projectId` (null: back to the active one). */
  ask(projectId: string | null): void;
  setOptions(change: { alwaysOnTop?: boolean; reopenAtStart?: boolean }): Promise<void>;
  notify(text: string | null): void;
  /** Closes the window; `jobsConfirmed` as the service's. */
  close(jobsConfirmed?: boolean): void;
  /** Shows or hides the terminal pane, or sets its share of the height (saved once a drag pauses). */
  setTerminal(change: Partial<DocumentsTerminalState>): void;
}

export type DocumentsWindowStore = StoreApi<DocumentsWindowState>;

const shown = (projects: readonly InboxProject[], active: string | null, asking: string | null) => {
  const open = (id: string | null): id is string => !!id && projects.some((p) => p.id === id);
  return open(asking) ? asking : open(active) ? active : null;
};

export function createDocumentsWindowState(
  services: DocumentsWindowServices,
): DocumentsWindowStore {
  /** The terminal pane's state was taken from the backend (only the first state event brings it). */
  let terminalTaken = false;
  const terminalSaver = createSaver(
    (t: DocumentsTerminalState) => services.setTerminal?.(t) ?? Promise.resolve(),
    TERMINAL_SAVE_MS,
  );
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
    terminal: { visible: false, split: TERMINAL_SPLIT_DEFAULT },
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
      if (!terminalTaken && event.terminal) {
        terminalTaken = true;
        set({
          terminal: { visible: event.terminal.visible, split: clampSplit(event.terminal.split) },
        });
      }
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
    setTerminal(change) {
      terminalTaken = true;
      const before = get().terminal;
      const terminal = {
        visible: change.visible ?? before.visible,
        split: clampSplit(change.split ?? before.split),
      };
      if (terminal.visible === before.visible && terminal.split === before.split) return;
      set({ terminal });
      terminalSaver.schedule(terminal);
      // Shown or hidden: saved at once; a new height after the drag pauses.
      if (terminal.visible !== before.visible) void terminalSaver.flush();
    },
    close(jobsConfirmed = false) {
      Promise.resolve()
        .then(() => services.close(jobsConfirmed))
        .catch(() => undefined);
    },
  }));
}

/** The shown project, when one is. */
export const currentProject = (s: DocumentsWindowState): InboxProject | null =>
  s.projects.find((p) => p.id === s.current) ?? null;
