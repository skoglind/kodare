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

/** Sends the projects now and after every change of the tabs, their names or the active one; returns the unsubscribe. */
export function syncInboxProjects<S extends ProjectsView>(
  store: StoreApi<S>,
  send: (projects: InboxProject[], active: string | null) => Promise<void>,
): () => void {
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
