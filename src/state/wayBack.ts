// The project the user was in before Kodare led them to something in another one.
import { createStore, type StoreApi } from "zustand/vanilla";

interface Project {
  id: string;
  name: string;
}

interface WayBackState {
  from: Project | null;
  /** What was led to has the way back in its own view; else the statusbar has it. */
  inView: boolean;
}

export interface WayBack {
  store: StoreApi<WayBackState>;
  /** `show` makes its project the active one. */
  lead(show: () => void, inView?: boolean): void;
  go(): void;
}

export function createWayBack(
  projects: StoreApi<{
    projects: readonly Project[];
    activeId: string | null;
    activate(id: string): void;
  }>,
  returnFocus: (projectId: string) => void,
): WayBack {
  const store = createStore<WayBackState>(() => ({ from: null, inView: false }));
  const projectOf = (id: string | null) => projects.getState().projects.find((p) => p.id === id);
  let leading = false;
  // The user went to another project, or closed the one to go back to.
  projects.subscribe((s, prev) => {
    const { from } = store.getState();
    if (!from || leading) return;
    if (s.activeId !== prev.activeId || !projectOf(from.id)) store.setState({ from: null });
  });
  return {
    store,
    lead(show, inView = false) {
      const from = store.getState().from ?? projectOf(projects.getState().activeId);
      leading = true;
      try {
        show();
      } finally {
        leading = false;
      }
      const { activeId } = projects.getState();
      store.setState({
        from: from && from.id !== activeId ? { id: from.id, name: from.name } : null,
        inView,
      });
    },
    go() {
      const { from } = store.getState();
      if (!from) return;
      projects.getState().activate(from.id);
      returnFocus(from.id);
    },
  };
}
