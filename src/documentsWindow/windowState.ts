import { createStore, type StoreApi } from "zustand/vanilla";
import {
  changeAlwaysOnTop,
  closeWindow,
  type WindowLink,
  type WindowNotices,
} from "../windows/secondaryWindow";
import { followAgents } from "../state/agents";
import type { DocumentsWindowEvent, SideProject } from "../ipc/types";

type WindowStateEvent = Extract<DocumentsWindowEvent, { kind: "state" }>;

interface DocumentsWindowServices {
  setAlwaysOnTop(on: boolean): Promise<void>;
  close(): Promise<void>;
}

export interface DocumentsWindowState extends WindowNotices {
  link: WindowLink;
  projects: readonly SideProject[];
  active: string | null;
  /** The project whose unsaved documents the close question asks about now. */
  asking: string | null;
  panelTabs: Readonly<Record<string, readonly string[]>>;
  alwaysOnTop: boolean;
  linked(ok: boolean, message?: string): void;
  apply(event: WindowStateEvent): void;
  ask(projectId: string | null): void;
  setAlwaysOnTop(on: boolean): Promise<void>;
  close(): void;
}

export type DocumentsWindowStore = StoreApi<DocumentsWindowState>;

export const shownProject = (s: DocumentsWindowState): SideProject | null =>
  s.projects.find((p) => p.id === s.asking) ?? s.projects.find((p) => p.id === s.active) ?? null;

export function createDocumentsWindowState(
  services: DocumentsWindowServices,
): DocumentsWindowStore {
  const store: DocumentsWindowStore = createStore<DocumentsWindowState>()((set, get) => ({
    link: { kind: "connecting" },
    projects: [],
    active: null,
    asking: null,
    panelTabs: {},
    alwaysOnTop: false,
    notice: null,
    linked(ok, message) {
      set({ link: ok ? { kind: "live" } : { kind: "failed", message: message ?? "" } });
    },
    apply(event) {
      followAgents(event.projects);
      const active = event.projects.some((p) => p.id === event.active) ? event.active : null;
      const asking = event.projects.some((p) => p.id === get().asking) ? get().asking : null;
      set({
        projects: event.projects,
        active,
        asking,
        panelTabs: event.panelTabs,
        alwaysOnTop: event.alwaysOnTop,
      });
    },
    ask(projectId) {
      set({ asking: projectId });
    },
    setAlwaysOnTop: (on) => changeAlwaysOnTop(store, (v) => services.setAlwaysOnTop(v), on),
    notify: (text, level = "warning", action) => set({ notice: { text, level, action } }),
    close: () => closeWindow(() => services.close(), get().notify),
  }));
  return store;
}
