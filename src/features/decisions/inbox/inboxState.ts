import { createStore, type StoreApi } from "zustand/vanilla";
import { toIpcError } from "../../../ipc/errors";
import type { InboxRequest } from "../../../ipc/types";
import {
  sideWindow,
  type SideWindowServices,
  type SideWindowState,
} from "../../../windows/sideWindow";

export interface InboxServices extends SideWindowServices<InboxRequest> {
  /** In the main window's Documents. */
  openFile(projectId: string, path: string, line: number | null): Promise<void>;
}

export interface InboxState extends SideWindowState<InboxRequest> {
  /** The decision, per project. */
  selected: Readonly<Record<string, string>>;
  /** Null: none. */
  select(decisionId: string | null): void;
  /** A failure is told in the window. */
  openFile(projectId: string, path: string, line: number | null): Promise<void>;
}

export type InboxStore = StoreApi<InboxState>;

export function createInboxState(services: InboxServices): InboxStore {
  return createStore<InboxState>()((set, get, store) => {
    const side = sideWindow(store, services);
    return {
      ...side,
      selected: {},
      apply(snapshot) {
        const requested = side.apply(snapshot);
        const selected = { ...get().selected };
        const decisionId = snapshot.request?.decisionId;
        if (requested !== null && decisionId) selected[requested] = decisionId;
        for (const id of Object.keys(selected))
          if (!snapshot.projects.some((p) => p.id === id)) delete selected[id];
        set({ selected });
        return requested;
      },
      select(decisionId) {
        const { current, selected } = get();
        if (current === null) return;
        const next = { ...selected };
        if (decisionId === null) delete next[current];
        else next[current] = decisionId;
        set({ selected: next });
      },
      async openFile(projectId, path, line) {
        try {
          await services.openFile(projectId, path, line);
        } catch (e) {
          get().notify(`Could not open ${path} in Kodare: ${toIpcError(e).message}`);
        }
      },
    };
  });
}
