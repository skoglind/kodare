// The main window's side of the Decision Inbox window (T-M7-06, AC-M7-12): its open projects in tab order and the
// active tab go to the backend (`inbox_sync`) on every change, so the Inbox window follows the project tab and offers
// only open projects. Sent whether or not the window is open: the backend keeps the latest for when it opens.
import type { StoreApi } from "zustand/vanilla";
import type { InboxProject } from "../ipc/types";
import type { OpenProject } from "../state/projects";

interface ProjectsView {
  projects: readonly OpenProject[];
  activeId: string | null;
}

/** What the Inbox window is told; equal values are not sent again. */
const key = (projects: InboxProject[], active: string | null) =>
  JSON.stringify([projects.map((p) => [p.id, p.name, p.root]), active]);

/**
 * Sends the projects now — or, with `ready`, once the page's start-up projects are open — and after every change of
 * the tabs, their names or the active one; returns the unsubscribe. `ready` matters after a reload of the main page:
 * its store starts empty, and an empty list would make the Inbox window drop its unsent answers, pin and selection
 * (T-INV-07, WB-41).
 */
export function syncInboxProjects<S extends ProjectsView>(
  store: StoreApi<S>,
  send: (projects: InboxProject[], active: string | null) => Promise<void>,
  ready?: Promise<unknown>,
): () => void {
  if (ready) {
    let stop: (() => void) | null = null;
    let stopped = false;
    void ready
      .catch(() => undefined)
      .then(() => {
        if (!stopped) stop = syncInboxProjects(store, send);
      });
    return () => {
      stopped = true;
      stop?.();
    };
  }
  let sent: string | null = null;
  const push = (s: ProjectsView) => {
    const projects = s.projects.map((p) => ({ id: p.id, name: p.name, root: p.root }));
    const k = key(projects, s.activeId);
    if (k === sent) return;
    sent = k;
    // A failure only means the Inbox window does not follow (nothing else depends on it).
    Promise.resolve()
      .then(() => send(projects, s.activeId))
      .catch(() => undefined);
  };
  push(store.getState());
  return store.subscribe((s, before) => {
    if (s.projects !== before.projects || s.activeId !== before.activeId) push(s);
  });
}
